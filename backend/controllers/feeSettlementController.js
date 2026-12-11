'use strict';

const mongoose = require('mongoose');
const Payment = require('../models/Payment');
const FeeLiability = require('../models/FeeLiability');
const Student = require('../models/Student');
const AcademicSession = require('../models/AcademicSession');
const logActivity = require('../utils/logActivity');
const { allocateIdentifier } = require('../utils/identifiers');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const { calculateFeeBalance, parsePkrAmountToPaisa, validateFeeText } = require('../utils/feeDomain');

const STAFF_SETTLEMENT_ROLES = Object.freeze(['admin', 'office_staff']);
const RECEIPT_ROLES = Object.freeze(['admin', 'office_staff', 'student']);
const METHODS = Object.freeze(['Cash', 'Bank Transfer', 'Bank Deposit']);
const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null));
const hasOnlyKeys = (value, allowed) => isPlainObject(value) && Object.keys(value).every((key) => allowed.includes(key));
const objectId = (value) => value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(String(value));
const sameId = (left, right) => String(left) === String(right);
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const inSession = (query, session) => query && typeof query.session === 'function' ? query.session(session) : query;
const idempotencyPattern = /^[A-Za-z0-9._:-]{8,128}$/;

const normalizeBankReference = (value) => {
    if (typeof value !== 'string') throw fail('A bank reference is required for bank payments.', 400);
    const normalized = value.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
    if (!normalized || normalized.length > 120 || /[\u0000-\u001F\u007F]/.test(normalized)) {
        throw fail('Bank reference must be valid text of at most 120 characters.', 400);
    }
    return normalized;
};

const dateOnly = (value) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(value);
    const fields = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map(({ type, value: text }) => [type, text]));
    return `${fields.year}-${fields.month}-${fields.day}`;
};

const queryFor = (query, { session, select, sort, skip, limit } = {}) => {
    let result = query;
    if (session && result?.session) result = result.session(session);
    if (select && result?.select) result = result.select(select);
    if (sort && result?.sort) result = result.sort(sort);
    if (skip !== undefined && result?.skip) result = result.skip(skip);
    if (limit !== undefined && result?.limit) result = result.limit(limit);
    if (result?.lean) result = result.lean();
    return result;
};

const createFeeSettlementController = (dependencies = {}) => {
    const PaymentModel = dependencies.Payment || Payment;
    const LiabilityModel = dependencies.FeeLiability || FeeLiability;
    const StudentModel = dependencies.Student || Student;
    const SessionModel = dependencies.AcademicSession || AcademicSession;
    const transact = dependencies.withTransaction || withTransaction;
    const activity = dependencies.logActivity || logActivity;
    const allocate = dependencies.allocateIdentifier || allocateIdentifier;
    const now = dependencies.now || (() => new Date());

    const handleError = (res, error, fallback) => {
        if (error?.code === 11000) return res.status(409).json({ success: false, message: 'This settlement conflicts with an existing idempotency key, bank reference, or transaction identifier.' });
        if (error?.code === 'IDENTIFIER_COUNTER_UNAVAILABLE') return res.status(503).json({ success: false, message: 'Payment identifiers are unavailable. Contact the system administrator.' });
        if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) {
            return res.status(400).json({ success: false, message: 'Settlement details are invalid.' });
        }
        return sendTransactionError(res, error, fallback);
    };

    const receiptFor = async (payment, { session } = {}) => {
        const [liability, student, academicSession] = await Promise.all([
            queryFor(LiabilityModel.findById(payment.feeLiabilityId), { session, select: '_id category description' }),
            queryFor(StudentModel.findById(payment.studentId), { session, select: '_id name registrationNumber' }),
            queryFor(SessionModel.findById(payment.academicSessionId), { session, select: '_id name' })
        ]);
        if (!liability || !student || !academicSession) throw fail('Settlement receipt references could not be verified.', 409);
        const result = {
            transactionId: payment.transactionId,
            recordType: 'fee_settlement',
            student: { id: student._id, name: student.name, registrationNumber: student.registrationNumber },
            fee: { category: liability.category, description: liability.description },
            academicSession: { id: academicSession._id, name: academicSession.name },
            amountPaisa: payment.amountPaisa,
            currency: payment.currency,
            method: payment.method,
            date: payment.date,
            receivedAt: payment.receivedAt,
            status: payment.status
        };
        if (payment.bankReferenceNormalized) result.bankReference = payment.bankReferenceNormalized;
        return result;
    };

    const recordSettlement = async (req, res) => {
        if (denyUnlessRole(req, res, ...STAFF_SETTLEMENT_ROLES)) return;
        if (!mongoose.Types.ObjectId.isValid(req.user?._id) || !mongoose.Types.ObjectId.isValid(req.params.liabilityId)) {
            return res.status(400).json({ success: false, message: 'A valid fee liability ID is required.' });
        }
        const body = req.body;
        if (!hasOnlyKeys(body, ['amount', 'method', 'bankReference']) || !Object.hasOwn(body, 'amount') || !METHODS.includes(body.method)) {
            return res.status(400).json({ success: false, message: 'Supply only a positive amount, payment method, and applicable bank reference.' });
        }
        let amountPaisa; let bankReferenceNormalized;
        try {
            amountPaisa = parsePkrAmountToPaisa(body.amount);
            if (body.method === 'Cash') {
                if (Object.hasOwn(body, 'bankReference')) throw fail('Cash settlements cannot include a bank reference.', 400);
            } else bankReferenceNormalized = normalizeBankReference(body.bankReference);
        } catch (error) { return res.status(error.status || 400).json({ success: false, message: error.message }); }
        const key = req.get?.('Idempotency-Key') ?? req.headers?.['idempotency-key'];
        if (typeof key !== 'string' || !idempotencyPattern.test(key)) {
            return res.status(400).json({ success: false, message: 'A valid Idempotency-Key header is required.' });
        }

        try {
            const outcome = await transact(async (session) => {
                const idempotent = await queryFor(PaymentModel.findOne({ recordType: 'fee_settlement', idempotencyKey: key }), {
                    session, select: '_id transactionId studentId feeLiabilityId academicSessionId feeStructureId amountPaisa currency method bankReferenceNormalized date receivedAt status reversal createdAt'
                });
                if (idempotent) {
                    const sameDetails = sameId(idempotent.feeLiabilityId, req.params.liabilityId)
                        && idempotent.amountPaisa === amountPaisa && idempotent.method === body.method
                        && (idempotent.bankReferenceNormalized || undefined) === bankReferenceNormalized;
                    if (!sameDetails) throw fail('The idempotency key was already used with different settlement details.', 409);
                    return { payment: idempotent, replayed: true };
                }

                const liability = await queryFor(LiabilityModel.findById(req.params.liabilityId), { session });
                if (!liability) throw fail('Fee liability not found.', 404);
                const { outstandingAmountPaisa } = calculateFeeBalance(liability, now());
                if (amountPaisa > outstandingAmountPaisa) throw fail('Settlement amount cannot exceed the outstanding liability.', 409);
                const student = await queryFor(StudentModel.findById(liability.studentId), { session });
                const academicSession = await queryFor(SessionModel.findById(liability.academicSessionId), { session });
                if (!student || !academicSession) throw fail('The liability owner or academic session could not be verified.', 409);

                const updatedLiability = await LiabilityModel.findOneAndUpdate(
                    { _id: liability._id, settledAmountPaisa: liability.settledAmountPaisa, assessedAmountPaisa: liability.assessedAmountPaisa },
                    { $inc: { settledAmountPaisa: amountPaisa } },
                    { new: true, runValidators: true, session }
                );
                if (!updatedLiability) throw fail('The liability changed concurrently; refresh and retry.', 409);
                const transactionId = await allocate('payment', { session });
                const receivedAt = now();
                const [payment] = await PaymentModel.create([{
                    recordType: 'fee_settlement', transactionId,
                    student: student.name, studentId: student._id,
                    reg: student.registrationNumber, description: validateFeeText(liability.description, 'Description', 620),
                    amountPaisa, currency: 'PKR', feeLiabilityId: liability._id,
                    academicSessionId: liability.academicSessionId, feeStructureId: liability.feeStructureId,
                    method: body.method, ...(bankReferenceNormalized ? { bankReferenceNormalized } : {}),
                    idempotencyKey: key, receivedAt, receivedBy: objectId(req.user._id), date: dateOnly(receivedAt), status: 'Paid'
                }], { session });
                await activity('Fee settlement recorded', 'green', {
                    session, required: true, actor: req.user, action: 'fee_settlement.record',
                    resourceType: 'payment', resourceId: payment._id
                });
                return { payment, replayed: false };
            });
            return res.status(outcome.replayed ? 200 : 201).json({ success: true, replayed: outcome.replayed, data: await receiptFor(outcome.payment) });
        } catch (error) { return handleError(res, error, 'Unable to record the fee settlement.'); }
    };

    const reverseSettlement = async (req, res) => {
        if (denyUnlessRole(req, res, 'admin')) return;
        if (typeof req.params.transactionId !== 'string' || !/^TX-\d+$/.test(req.params.transactionId)) {
            return res.status(400).json({ success: false, message: 'A valid settlement transaction ID is required.' });
        }
        if (!isPlainObject(req.body) || Object.keys(req.body).length !== 1 || typeof req.body.reason !== 'string') {
            return res.status(400).json({ success: false, message: 'A reversal reason is required.' });
        }
        let reason;
        try { reason = validateFeeText(req.body.reason, 'Reversal reason', 500); }
        catch (error) { return res.status(400).json({ success: false, message: error.message }); }
        try {
            const payment = await transact(async (session) => {
                const current = await queryFor(PaymentModel.findOne({ transactionId: req.params.transactionId, recordType: 'fee_settlement' }), { session });
                if (!current) throw fail('Fee settlement not found.', 404);
                if (current.status === 'Reversed' || current.reversal) throw fail('This settlement has already been reversed.', 409);
                const liability = await queryFor(LiabilityModel.findById(current.feeLiabilityId), { session });
                if (!liability || liability.settledAmountPaisa < current.amountPaisa) throw fail('The liability balance is inconsistent; reversal was not applied.', 409);
                const updatedLiability = await LiabilityModel.findOneAndUpdate(
                    { _id: liability._id, settledAmountPaisa: liability.settledAmountPaisa },
                    { $inc: { settledAmountPaisa: -current.amountPaisa } },
                    { new: true, runValidators: true, session }
                );
                if (!updatedLiability) throw fail('The liability changed concurrently; refresh and retry.', 409);
                const reversedAt = now();
                const reversed = await PaymentModel.findOneAndUpdate(
                    { _id: current._id, recordType: 'fee_settlement', status: 'Paid', reversal: { $exists: false } },
                    { $set: { status: 'Reversed', reversal: { reversedAt, reversedBy: objectId(req.user._id), reason } } },
                    { new: true, runValidators: true, session }
                );
                if (!reversed) throw fail('This settlement changed concurrently; refresh and retry.', 409);
                await activity('Fee settlement reversed', 'red', {
                    session, required: true, actor: req.user, action: 'fee_settlement.reverse',
                    resourceType: 'payment', resourceId: reversed._id
                });
                return reversed;
            });
            return res.status(200).json({ success: true, data: await receiptFor(payment) });
        } catch (error) { return handleError(res, error, 'Unable to reverse the fee settlement.'); }
    };

    const listReceipts = async (req, res, own = false) => {
        const roles = own ? ['student'] : STAFF_SETTLEMENT_ROLES;
        if (denyUnlessRole(req, res, ...roles)) return;
        const page = req.query?.page === undefined ? 1 : Number(req.query.page);
        const limit = req.query?.limit === undefined ? 25 : Number(req.query.limit);
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100
            || Object.keys(req.query || {}).some((key) => !['page', 'limit'].includes(key))) {
            return res.status(400).json({ success: false, message: 'Page must be positive and limit must be between 1 and 100.' });
        }
        if (own && !req.user.studentId) return res.status(200).json({ success: true, count: 0, total: 0, page, limit, data: [] });
        const filter = { recordType: 'fee_settlement', ...(own ? { studentId: req.user.studentId } : {}) };
        try {
            const [payments, total] = await Promise.all([
                queryFor(PaymentModel.find(filter), {
                    select: '_id transactionId studentId feeLiabilityId academicSessionId feeStructureId amountPaisa currency method bankReferenceNormalized date receivedAt status reversal createdAt',
                    sort: { createdAt: -1, _id: -1 }, skip: (page - 1) * limit, limit
                }),
                PaymentModel.countDocuments(filter)
            ]);
            const data = await Promise.all(payments.map((payment) => receiptFor(payment)));
            return res.status(200).json({ success: true, count: data.length, total, page, limit, data });
        } catch { return res.status(500).json({ success: false, message: 'Unable to load fee receipts.' }); }
    };

    const listOwnReceipts = (req, res) => listReceipts(req, res, true);
    const listAuthorizedReceipts = (req, res) => listReceipts(req, res, false);

    const getReceipt = async (req, res) => {
        if (denyUnlessRole(req, res, ...RECEIPT_ROLES)) return;
        const transactionId = req.params.transactionId;
        if (typeof transactionId !== 'string' || !/^TX-\d+$/.test(transactionId)) return res.status(400).json({ success: false, message: 'A valid transaction ID is required.' });
        const filter = { transactionId, recordType: 'fee_settlement' };
        if (req.user.role === 'student') {
            if (!req.user.studentId) return res.status(404).json({ success: false, message: 'Receipt not found.' });
            filter.studentId = req.user.studentId;
        }
        try {
            const payment = await PaymentModel.findOne(filter)
                .select('_id transactionId studentId feeLiabilityId academicSessionId feeStructureId amountPaisa currency method bankReferenceNormalized date receivedAt status reversal createdAt')
                .lean();
            if (!payment) return res.status(404).json({ success: false, message: 'Receipt not found.' });
            return res.status(200).json({ success: true, data: await receiptFor(payment) });
        } catch { return res.status(500).json({ success: false, message: 'Unable to load the receipt.' }); }
    };

    return { recordSettlement, reverseSettlement, listOwnReceipts, listAuthorizedReceipts, getReceipt };
};

module.exports = { createFeeSettlementController, normalizeBankReference };
