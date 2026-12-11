'use strict';

const mongoose = require('mongoose');
const AcademicSession = require('../models/AcademicSession');
const FeeStructure = require('../models/FeeStructure');
const FeeLiability = require('../models/FeeLiability');
const Student = require('../models/Student');
const User = require('../models/User');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const {
    FEE_CURRENCY, calculateFeeBalance, isCanonicalObjectId, normalizeFeeStructureChanges,
    validateFeeText
} = require('../utils/feeDomain');

const ADMIN = Object.freeze(['admin']);
const LIABILITY_READERS = Object.freeze(['admin', 'office_staff']);
const LIABILITY_ROLES = Object.freeze(['admin', 'office_staff', 'student']);
const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null));
const hasOnlyKeys = (value, allowed) => isPlainObject(value) && Object.keys(value).every((key) => allowed.includes(key));
const validActorId = (req) => req.user?._id && mongoose.Types.ObjectId.isValid(req.user._id);
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const inSession = (query, session) => query && typeof query.session === 'function' ? query.session(session) : query;
const setNoStore = (res) => res.set('Cache-Control', 'no-store');
const STRUCTURE_FIELDS = Object.freeze([
    '_id', 'academicSessionId', 'name', 'category', 'description', 'amountPaisa', 'currency', 'dueDate',
    'isActive', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt'
]);
const LIABILITY_FIELDS = Object.freeze([
    '_id', 'studentId', 'academicSessionId', 'feeStructureId', 'assessedAmountPaisa', 'settledAmountPaisa',
    'category', 'description', 'currency', 'dueDate', 'assessedBy', 'assessedAt', 'createdAt', 'updatedAt'
]);
const safeProjection = (record, fields) => record ? Object.fromEntries(fields
    .filter((field) => record[field] !== undefined)
    .map((field) => [field, record[field]])) : null;
const safeStructure = (record) => safeProjection(record, STRUCTURE_FIELDS);
const safeLiability = (record, asOf) => record ? ({
    ...safeProjection(record, LIABILITY_FIELDS),
    ...calculateFeeBalance(record, asOf)
}) : null;

const pagination = (query, allowedFilters = []) => {
    const allowed = new Set(['page', 'limit', ...allowedFilters]);
    if (!isPlainObject(query || {}) || Object.keys(query || {}).some((key) => !allowed.has(key))) {
        throw fail('Unsupported fee list filter.', 400);
    }
    const page = query.page === undefined ? 1 : Number(query.page);
    const limit = query.limit === undefined ? 25 : Number(query.limit);
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw fail('Page must be positive and limit must be between 1 and 100.', 400);
    }
    const filter = {};
    for (const key of allowedFilters) {
        if (query[key] === undefined) continue;
        if (key === 'isActive') {
            if (query[key] !== 'true' && query[key] !== 'false') throw fail('isActive must be true or false.', 400);
            filter.isActive = query[key] === 'true';
        } else if (!isCanonicalObjectId(query[key])) {
            throw fail(`A valid ${key === 'studentId' ? 'Student' : 'Academic Session'} ID is required.`, 400);
        } else filter[key] = new mongoose.Types.ObjectId(query[key]);
    }
    return { page, limit, filter };
};

const handleWriteError = (res, error, fallback) => {
    if (error?.code === 11000) return res.status(409).json({ success: false, message: 'The fee structure or liability conflicts with an existing record.' });
    if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) {
        return res.status(400).json({ success: false, message: 'Fee details are invalid.' });
    }
    return sendTransactionError(res, error, fallback);
};

const createFeeController = (dependencies = {}) => {
    const StructureModel = dependencies.FeeStructure || FeeStructure;
    const LiabilityModel = dependencies.FeeLiability || FeeLiability;
    const SessionModel = dependencies.AcademicSession || AcademicSession;
    const StudentModel = dependencies.Student || Student;
    const UserModel = dependencies.User || User;
    const activity = dependencies.logActivity || logActivity;
    const transact = dependencies.withTransaction || withTransaction;
    const now = dependencies.now || (() => new Date());

    const listStructures = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...ADMIN)) return;
        let page; let limit; let filter;
        try { ({ page, limit, filter } = pagination(req.query, ['academicSessionId', 'isActive'])); }
        catch (error) { return res.status(error.status || 400).json({ success: false, message: error.message }); }
        try {
            const [records, total] = await Promise.all([
                StructureModel.find(filter).sort({ dueDate: 1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
                StructureModel.countDocuments(filter)
            ]);
            return res.status(200).json({ success: true, count: records.length, total, page, limit, data: records.map(safeStructure) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load fee structures.' });
        }
    };

    const createStructure = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...ADMIN)) return;
        if (!validActorId(req) || !hasOnlyKeys(req.body, ['academicSessionId', 'name', 'category', 'description', 'amount', 'dueDate', 'isActive'])
            || !isCanonicalObjectId(req.body.academicSessionId)) {
            return res.status(400).json({ success: false, message: 'Supply a valid session and only approved fee structure fields.' });
        }
        let values;
        try { values = normalizeFeeStructureChanges(req.body, { creating: true }); }
        catch (error) { return res.status(error.status || 400).json({ success: false, message: error.message }); }
        try {
            const created = await transact(async (session) => {
                const academicSession = await inSession(SessionModel.findById(req.body.academicSessionId), session);
                if (!academicSession) throw fail('Academic session was not found.', 404);
                const record = new StructureModel({
                    ...values, academicSessionId: academicSession._id,
                    createdBy: req.user._id, updatedBy: req.user._id, revision: 0, assessmentFence: 0
                });
                await record.save({ session, validateBeforeSave: true });
                await activity('Fee structure created', 'brand', {
                    session, required: true, actor: req.user, action: 'fee_structure.create',
                    resourceType: 'fee_structure', resourceId: record._id
                });
                return record;
            });
            return res.status(201).json({ success: true, data: safeStructure(created) });
        } catch (error) {
            return handleWriteError(res, error, 'Unable to create the fee structure.');
        }
    };

    const editStructure = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...ADMIN)) return;
        if (!validActorId(req) || !isCanonicalObjectId(req.params.structureId)) {
            return res.status(400).json({ success: false, message: 'A valid fee structure ID is required.' });
        }
        const fields = ['name', 'category', 'description', 'amount', 'dueDate', 'isActive'];
        if (!hasOnlyKeys(req.body, fields) || !Object.keys(req.body).length) {
            return res.status(400).json({ success: false, message: 'Only fee structure details may be edited.' });
        }
        let changes;
        try { changes = normalizeFeeStructureChanges(req.body); }
        catch (error) { return res.status(error.status || 400).json({ success: false, message: error.message }); }
        try {
            const updated = await transact(async (session) => {
                const current = await inSession(StructureModel.findById(req.params.structureId), session);
                if (!current) throw fail('Fee structure not found.', 404);
                const record = await StructureModel.findOneAndUpdate(
                    { _id: current._id, revision: current.revision },
                    { $set: { ...changes, updatedBy: req.user._id }, $inc: { revision: 1 } },
                    { new: true, runValidators: true, session }
                );
                if (!record) throw fail('Fee structure changed concurrently; refresh and retry.');
                await activity('Fee structure updated', 'brand', {
                    session, required: true, actor: req.user, action: 'fee_structure.update',
                    resourceType: 'fee_structure', resourceId: record._id
                });
                return record;
            });
            return res.status(200).json({ success: true, data: safeStructure(updated) });
        } catch (error) {
            return handleWriteError(res, error, 'Unable to update the fee structure.');
        }
    };

    const assessLiability = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...ADMIN)) return;
        if (!validActorId(req) || !hasOnlyKeys(req.body, ['studentId', 'feeStructureId'])
            || !isCanonicalObjectId(req.body.studentId) || !isCanonicalObjectId(req.body.feeStructureId)) {
            return res.status(400).json({ success: false, message: 'Valid Student and fee structure IDs are required.' });
        }
        try {
            const created = await transact(async (session) => {
                const activeSession = await SessionModel.findOneAndUpdate(
                    { status: 'Active' }, { $inc: { submissionFence: 1 } }, { new: true, session }
                );
                if (!activeSession) throw fail('No Active academic session is configured; new liabilities cannot be assessed.');
                const student = await inSession(StudentModel.findById(req.body.studentId), session);
                if (!student || student.isArchived === true || student.archivedAt) {
                    throw fail('Only linked, non-archived Students may receive a new liability.', 409);
                }
                const linkedUser = await inSession(UserModel.findOne({ studentId: student._id, role: 'student' }).select('_id'), session);
                if (!linkedUser) throw fail('The Student must have a linked student account before assessment.', 409);
                const structure = await StructureModel.findOneAndUpdate(
                    { _id: req.body.feeStructureId, academicSessionId: activeSession._id, isActive: true },
                    { $inc: { assessmentFence: 1 } },
                    { new: true, session }
                );
                if (!structure) throw fail('Fee structure is unavailable for the current Active session.', 409);
                const duplicateFilter = {
                    studentId: student._id,
                    academicSessionId: activeSession._id,
                    feeStructureId: structure._id
                };
                const existing = await inSession(LiabilityModel.exists(duplicateFilter), session);
                if (existing) throw fail('This fee has already been assessed for the Student and session.', 409);
                const assessedAt = now();
                const [record] = await LiabilityModel.create([{
                    ...duplicateFilter,
                    assessedAmountPaisa: structure.amountPaisa,
                    settledAmountPaisa: 0,
                    category: structure.category,
                    description: validateFeeText(structure.description || structure.name, 'Description', 620),
                    currency: FEE_CURRENCY,
                    dueDate: structure.dueDate,
                    assessedBy: req.user._id,
                    assessedAt
                }], { session });
                await activity('Student fee liability assessed', 'brand', {
                    session, required: true, actor: req.user, action: 'fee_liability.assess',
                    resourceType: 'fee_liability', resourceId: record._id
                });
                return record;
            });
            return res.status(201).json({ success: true, data: safeLiability(created, now()) });
        } catch (error) {
            return handleWriteError(res, error, 'Unable to assess the fee liability.');
        }
    };

    const listLiabilities = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...LIABILITY_READERS)) return;
        let page; let limit; let filter;
        try { ({ page, limit, filter } = pagination(req.query, ['studentId', 'academicSessionId'])); }
        catch (error) { return res.status(error.status || 400).json({ success: false, message: error.message }); }
        try {
            const [records, total] = await Promise.all([
                LiabilityModel.find(filter).sort({ dueDate: 1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
                LiabilityModel.countDocuments(filter)
            ]);
            const asOf = now();
            return res.status(200).json({ success: true, count: records.length, total, page, limit, data: records.map((record) => safeLiability(record, asOf)) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load fee liabilities.' });
        }
    };

    const listOwnLiabilities = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, 'student')) return;
        if (!req.user.studentId) return res.status(200).json({ success: true, count: 0, total: 0, page: 1, limit: 25, data: [] });
        let page; let limit;
        try { ({ page, limit } = pagination(req.query)); }
        catch (error) { return res.status(error.status || 400).json({ success: false, message: error.message }); }
        const filter = { studentId: req.user.studentId };
        try {
            const [records, total] = await Promise.all([
                LiabilityModel.find(filter).sort({ dueDate: 1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
                LiabilityModel.countDocuments(filter)
            ]);
            const asOf = now();
            return res.status(200).json({ success: true, count: records.length, total, page, limit, data: records.map((record) => safeLiability(record, asOf)) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load fee liabilities.' });
        }
    };

    const detailLiability = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...LIABILITY_ROLES)) return;
        if (!isCanonicalObjectId(req.params.liabilityId)) return res.status(400).json({ success: false, message: 'A valid fee liability ID is required.' });
        const filter = { _id: req.params.liabilityId };
        if (req.user.role === 'student') {
            if (!req.user.studentId) return res.status(404).json({ success: false, message: 'Fee liability not found.' });
            filter.studentId = req.user.studentId;
        }
        try {
            const record = await LiabilityModel.findOne(filter).lean();
            if (!record) return res.status(404).json({ success: false, message: 'Fee liability not found.' });
            return res.status(200).json({ success: true, data: safeLiability(record, now()) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load the fee liability.' });
        }
    };

    return { listStructures, createStructure, editStructure, assessLiability, listLiabilities, listOwnLiabilities, detailLiability };
};

module.exports = { createFeeController, safeFeeStructure: safeStructure, safeFeeLiability: safeLiability };
