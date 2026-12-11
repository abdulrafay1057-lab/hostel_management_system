const Payment = require('../models/Payment');
const Student = require('../models/Student');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { allocateIdentifier } = require('../utils/identifiers');
const { isDateOnly, isObjectIdString } = require('../utils/schemaValidators');

const getPayments = async (req, res) => {
    try {
        if (req.user?.role === 'student') {
            if (!req.user.studentId) return res.status(200).json({ success: true, count: 0, data: [] });
            const payments = await Payment.find({ studentId: req.user.studentId, recordType: { $ne: 'fee_settlement' } }).sort({ createdAt: -1 });
            return res.status(200).json({ success: true, count: payments.length, data: payments });
        }
        if (denyUnlessRole(req, res, 'admin', 'warden', 'office_staff', 'staff')) return;
        const payments = await Payment.find({ recordType: { $ne: 'fee_settlement' } }).sort({ createdAt: -1 });
        res.status(200).json({ success: true, count: payments.length, data: payments });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the payment request.' });
    }
};

const createPayment = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden', 'office_staff', 'staff')) return;
    try {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        if (['recordType', 'amountPaisa', 'currency', 'feeLiabilityId', 'academicSessionId', 'feeStructureId', 'method', 'bankReferenceNormalized', 'idempotencyKey', 'receivedAt', 'receivedBy', 'reversal'].some((key) => Object.hasOwn(body, key))) {
            return res.status(400).json({ success: false, message: 'Managed fee settlement fields are not accepted by the legacy payment endpoint.' });
        }
        if (Object.prototype.hasOwnProperty.call(body, 'transactionId')) {
            return res.status(400).json({ success: false, message: 'Transaction IDs are assigned by the server.' });
        }
        const { student, reg, description, amount, date } = body;
        const status = body.status === undefined ? 'Upcoming' : body.status;
        if (typeof student !== 'string' || !student.trim()
            || typeof reg !== 'string' || !reg.trim()
            || typeof description !== 'string' || !description.trim()
            || amount === undefined || date === undefined) {
            return res.status(400).json({ success: false, message: 'All payment fields are required.' });
        }
        if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
            return res.status(400).json({ success: false, message: 'Amount must be a finite non-negative number.' });
        }
        if (!isDateOnly(date)) {
            return res.status(400).json({ success: false, message: 'Payment date must be a valid YYYY-MM-DD calendar date.' });
        }
        if (!['Paid', 'Overdue', 'Upcoming'].includes(status)) {
            return res.status(400).json({ success: false, message: 'Invalid payment status.' });
        }

        const studentRecord = await Student.findOne({ registrationNumber: reg.trim() });
        if (!studentRecord) {
            return res.status(404).json({ success: false, message: 'Student not found for the supplied registration number.' });
        }
        const transactionId = await allocateIdentifier('payment');

        const payment = await Payment.create({
            transactionId,
            student: studentRecord.name,
            studentId: studentRecord._id,
            reg: studentRecord.registrationNumber,
            description: description.trim(),
            amount,
            date,
            status
        });

        await logActivity('Payment created', status === 'Paid' ? 'green' : status === 'Overdue' ? 'red' : 'brand', {
            actor: req.user, action: 'payment.create', resourceType: 'payment', resourceId: payment._id
        });

        res.status(201).json({ success: true, data: payment });
    } catch (error) {
        if (error.code === 'IDENTIFIER_COUNTER_UNAVAILABLE') {
            return res.status(503).json({ success: false, message: 'Payment identifiers are unavailable. Contact the system administrator.' });
        }
        res.status(500).json({ success: false, message: 'Unable to process the payment request.' });
    }
};

const updatePaymentStatus = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden', 'office_staff', 'staff')) return;
    try {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        if (['recordType', 'amountPaisa', 'currency', 'feeLiabilityId', 'academicSessionId', 'feeStructureId', 'method', 'bankReferenceNormalized', 'idempotencyKey', 'receivedAt', 'receivedBy', 'reversal'].some((key) => Object.hasOwn(body, key))) {
            return res.status(400).json({ success: false, message: 'Managed fee settlement fields are not accepted by the legacy payment endpoint.' });
        }
        const { status } = body;
        if (!['Paid', 'Overdue', 'Upcoming'].includes(status)) {
            return res.status(400).json({ success: false, message: 'Invalid payment status.' });
        }
        if (!isObjectIdString(req.params.id)) {
            return res.status(400).json({ success: false, message: 'Invalid payment ID.' });
        }
        const payment = await Payment.findOneAndUpdate(
            { _id: req.params.id, recordType: { $ne: 'fee_settlement' } },
            { status },
            { new: true, runValidators: true }
        );
        if (!payment) {
            return res.status(404).json({ success: false, message: 'Payment not found.' });
        }

        await logActivity('Payment status updated', status === 'Paid' ? 'green' : status === 'Overdue' ? 'red' : 'brand', {
            actor: req.user, action: 'payment.status.update', resourceType: 'payment', resourceId: payment._id
        });

        res.status(200).json({ success: true, data: payment });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the payment request.' });
    }
};

module.exports = {
    getPayments,
    createPayment,
    updatePaymentStatus
};
