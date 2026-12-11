'use strict';

const mongoose = require('mongoose');
const AcademicSession = require('../models/AcademicSession');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const {
    buildAcademicSessionTransition,
    normalizeAcademicSessionChanges
} = require('../utils/academicSessionLifecycle');

const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null));
const hasOnlyKeys = (value, allowed) => isPlainObject(value) && Object.keys(value).every((key) => allowed.includes(key));
const validId = (value) => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value) && mongoose.Types.ObjectId.isValid(value);
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const MANAGEMENT = Object.freeze(['admin']);
const setNoStore = (res) => res.set('Cache-Control', 'no-store');
const MANAGEMENT_FIELDS = '_id name semester year startDate endDate status createdBy updatedBy activatedBy activatedAt closedBy closedAt createdAt updatedAt';
const CURRENT_FIELDS = '_id name semester year startDate endDate status';
const safeCurrent = (record) => record ? Object.fromEntries(CURRENT_FIELDS.split(' ').filter((field) => record[field] !== undefined).map((field) => [field, record[field]])) : null;
const safeManagement = (record) => record ? Object.fromEntries(MANAGEMENT_FIELDS.split(' ').filter((field) => record[field] !== undefined).map((field) => [field, record[field]])) : null;
const inSession = (query, session) => query && typeof query.session === 'function' ? query.session(session) : query;

const createAcademicSessionController = ({
    SessionModel = AcademicSession,
    transaction = withTransaction,
    activityLogger = logActivity,
    now = () => new Date()
} = {}) => {
    const current = async (_req, res) => {
        setNoStore(res);
        try {
            const record = await SessionModel.findOne({ status: 'Active' }).select(CURRENT_FIELDS).lean();
            if (!record) return res.status(404).json({ success: false, message: 'No Active academic session is configured.' });
            return res.status(200).json({ success: true, data: safeCurrent(record) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load the current academic session.' });
        }
    };

    const list = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...MANAGEMENT)) return;
        try {
            const records = await SessionModel.find({}).select(MANAGEMENT_FIELDS).sort({ year: -1, semester: 1, _id: 1 }).lean();
            return res.status(200).json({ success: true, count: records.length, data: records.map(safeManagement) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load academic sessions.' });
        }
    };

    const detail = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...MANAGEMENT)) return;
        if (!validId(req.params.sessionId)) return res.status(400).json({ success: false, message: 'A valid academic session ID is required.' });
        try {
            const record = await SessionModel.findById(req.params.sessionId).select(MANAGEMENT_FIELDS).lean();
            if (!record) return res.status(404).json({ success: false, message: 'Academic session not found.' });
            return res.status(200).json({ success: true, data: safeManagement(record) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load the academic session.' });
        }
    };

    const create = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...MANAGEMENT)) return;
        if (!hasOnlyKeys(req.body, ['name', 'startDate', 'endDate'])
            || !Object.hasOwn(req.body, 'name') || !Object.hasOwn(req.body, 'startDate') || !Object.hasOwn(req.body, 'endDate')) {
            return res.status(400).json({ success: false, message: 'Only canonical session name, start date, and end date may be supplied.' });
        }
        let values;
        try {
            values = normalizeAcademicSessionChanges({ current: {}, changes: req.body });
        } catch (error) {
            return res.status(400).json({ success: false, message: error.message });
        }
        try {
            const record = await transaction(async (session) => {
                const created = new SessionModel({
                    ...values, status: 'Draft', submissionFence: 0,
                    createdBy: req.user._id, updatedBy: req.user._id
                });
                await created.save({ session, validateBeforeSave: true });
                await activityLogger('Academic session draft created', 'brand', {
                    session, required: true, actor: req.user,
                    action: 'academic_session.create', resourceType: 'academic_session', resourceId: created._id
                });
                return created;
            });
            return res.status(201).json({ success: true, data: safeManagement(record) });
        } catch (error) {
            if (error?.code === 11000) return res.status(409).json({ success: false, message: 'A session with this name, or an Active session, already exists.' });
            if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) {
                return res.status(400).json({ success: false, message: 'Academic session details are invalid.' });
            }
            return sendTransactionError(res, error, 'Unable to create the academic session.');
        }
    };

    const edit = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...MANAGEMENT)) return;
        if (!validId(req.params.sessionId)) return res.status(400).json({ success: false, message: 'A valid academic session ID is required.' });
        if (!hasOnlyKeys(req.body, ['name', 'startDate', 'endDate']) || !Object.keys(req.body).length) {
            return res.status(400).json({ success: false, message: 'Only session name, start date, and end date may be edited.' });
        }
        try {
            const updated = await transaction(async (session) => {
                const filter = { _id: req.params.sessionId, status: 'Draft' };
                const current = await inSession(SessionModel.findOne(filter), session);
                if (!current) throw fail('Only a Draft academic session may be edited.', 409);
                const values = normalizeAcademicSessionChanges({ current, changes: req.body });
                const changed = await SessionModel.findOneAndUpdate(
                    { ...filter, updatedAt: current.updatedAt },
                    { $set: { ...values, updatedBy: req.user._id } },
                    { new: true, runValidators: true, session }
                );
                if (!changed) throw fail('The Draft session changed concurrently; refresh and retry.');
                await activityLogger('Academic session draft edited', 'brand', {
                    session, required: true, actor: req.user,
                    action: 'academic_session.edit', resourceType: 'academic_session', resourceId: changed._id
                });
                return changed;
            });
            return res.status(200).json({ success: true, data: safeManagement(updated) });
        } catch (error) {
            if (error?.code === 11000) return res.status(409).json({ success: false, message: 'The session name conflicts with an existing session.' });
            if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) {
                return res.status(400).json({ success: false, message: 'Academic session details are invalid.' });
            }
            return sendTransactionError(res, error, 'Unable to edit the academic session.');
        }
    };

    const transition = async (req, res, targetStatus) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...MANAGEMENT)) return;
        if (!validId(req.params.sessionId)) return res.status(400).json({ success: false, message: 'A valid academic session ID is required.' });
        if (!hasOnlyKeys(req.body || {}, [])) return res.status(400).json({ success: false, message: 'Session transitions do not accept request fields.' });
        try {
            const updated = await transaction(async (session) => {
                const requiredStatus = targetStatus === 'Active' ? 'Draft' : 'Active';
                const filter = { _id: req.params.sessionId, status: requiredStatus };
                const existing = await inSession(SessionModel.findOne(filter), session);
                if (!existing) throw fail(targetStatus === 'Active' ? 'Only a Draft session can be activated.' : 'Only an Active session can be closed.');
                const changes = buildAcademicSessionTransition({ session: existing, targetStatus, actorId: req.user._id, now: now() });
                const changed = await SessionModel.findOneAndUpdate(filter, { $set: changes }, { new: true, runValidators: true, session });
                if (!changed) throw fail('The academic session changed concurrently; refresh and retry.');
                await activityLogger(targetStatus === 'Active' ? 'Academic session activated' : 'Academic session closed',
                    targetStatus === 'Active' ? 'green' : 'slate', {
                        session, required: true, actor: req.user,
                        action: targetStatus === 'Active' ? 'academic_session.activate' : 'academic_session.close',
                        resourceType: 'academic_session', resourceId: changed._id
                    });
                return changed;
            });
            return res.status(200).json({ success: true, data: safeManagement(updated) });
        } catch (error) {
            if (error?.code === 11000) return res.status(409).json({ success: false, message: 'Another Academic Session is already Active.' });
            if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) {
                return res.status(400).json({ success: false, message: 'Academic session transition is invalid.' });
            }
            return sendTransactionError(res, error, 'Unable to update the academic session.');
        }
    };

    return {
        current, list, detail, create, edit,
        activate: (req, res) => transition(req, res, 'Active'),
        close: (req, res) => transition(req, res, 'Closed')
    };
};

module.exports = { createAcademicSessionController, safeCurrent, safeManagement };
