'use strict';

const mongoose = require('mongoose');
const RenewalRequest = require('../models/RenewalRequest');
const Allotment = require('../models/Allotment');
const Student = require('../models/Student');
const AcademicSession = require('../models/AcademicSession');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const { buildRenewalTransition, validateRenewalSubmission } = require('../utils/renewalLifecycle');

const STUDENT = ['student'];
const OPERATIONS = ['admin', 'warden', 'office_staff'];
const DECIDERS = ['admin', 'warden'];
const ID_PATTERN = /^[a-f\d]{24}$/i;
const fail = (message, status) => Object.assign(new Error(message), { status });

const assertId = (value, label) => {
    if (typeof value !== 'string' || !ID_PATTERN.test(value) || !mongoose.Types.ObjectId.isValid(value)) {
        throw fail(`A valid ${label} ID is required.`, 400);
    }
};

const normalizeError = (res, error) => {
    if (error?.code === 11000) {
        return res.status(409).json({ success: false, message: 'A pending renewal request already exists for this Student.' });
    }
    return sendTransactionError(res, error, 'Unable to process the renewal request.');
};

const safeRequest = (record) => ({
    _id: record._id,
    studentId: record.studentId,
    allotmentId: record.allotmentId,
    academicSessionId: record.academicSessionId || null,
    requestedSession: record.requestedSession,
    proposedAccommodationEndDate: record.proposedAccommodationEndDate,
    status: record.status,
    decidedBy: record.decidedBy || null,
    decidedAt: record.decidedAt || null,
    decisionReason: record.decisionReason || null,
    cancelledBy: record.cancelledBy || null,
    cancelledAt: record.cancelledAt || null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
});

const isQuery = (value) => value && typeof value.session === 'function';
const inSession = (query, session) => isQuery(query) ? query.session(session) : query;

const createRenewalController = (dependencies = {}) => {
    const Request = dependencies.RenewalRequest || RenewalRequest;
    const AllotmentModel = dependencies.Allotment || Allotment;
    const StudentModel = dependencies.Student || Student;
    const AcademicSessionModel = dependencies.AcademicSession || AcademicSession;
    const activity = dependencies.logActivity || logActivity;
    const transact = dependencies.withTransaction || withTransaction;
    const now = dependencies.now || (() => new Date());

    const submit = async (req, res) => {
        if (denyUnlessRole(req, res, ...STUDENT)) return;
        const body = req.body || {};
        const unexpected = Object.keys(body).filter((key) => !['requestedSession', 'proposedAccommodationEndDate'].includes(key));
        if (unexpected.length) return res.status(400).json({ success: false, message: 'Only requestedSession and proposedAccommodationEndDate may be supplied.' });
        if (!req.user.studentId) return res.status(409).json({ success: false, message: 'This account is not linked to a Student record.' });
        try {
            const created = await transact(async (session) => {
                const activeSession = await AcademicSessionModel.findOneAndUpdate(
                    { status: 'Active' },
                    { $inc: { submissionFence: 1 } },
                    { new: true, session }
                );
                if (!activeSession) throw fail('No Active academic session is configured; contact Admin.', 409);
                const student = await inSession(StudentModel.findById(req.user.studentId), session);
                const allotment = await inSession(AllotmentModel.findOne({
                    studentId: req.user.studentId,
                    status: 'active',
                    assignmentResolution: 'verified'
                }), session);
                const values = validateRenewalSubmission({
                    authenticatedStudentId: req.user.studentId,
                    student,
                    allotment,
                    academicSessionId: activeSession._id,
                    requestedSession: body.requestedSession,
                    proposedAccommodationEndDate: body.proposedAccommodationEndDate
                });
                if (await Request.exists({ studentId: values.studentId, status: 'Pending' }).session(session)) {
                    throw fail('A pending renewal request already exists for this Student.', 409);
                }
                const [record] = await Request.create([values], { session });
                await activity('Student submitted an accommodation renewal request', 'brand', {
                    session, required: true, actor: req.user,
                    action: 'renewal.submit', resourceType: 'renewal_request', resourceId: record._id
                });
                return record;
            });
            return res.status(201).json({ success: true, data: safeRequest(created) });
        } catch (error) {
            return normalizeError(res, error);
        }
    };

    const listOwn = async (req, res) => {
        if (denyUnlessRole(req, res, ...STUDENT)) return;
        if (!req.user.studentId) return res.json({ success: true, count: 0, data: [] });
        try {
            const records = await Request.find({ studentId: req.user.studentId }).sort({ createdAt: -1, _id: -1 }).limit(100).lean();
            const data = records.map(safeRequest);
            return res.json({ success: true, count: data.length, data });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load renewal requests.' });
        }
    };

    const list = async (req, res) => {
        if (denyUnlessRole(req, res, ...OPERATIONS)) return;
        const page = req.query.page === undefined ? 1 : Number(req.query.page);
        const limit = req.query.limit === undefined ? 25 : Number(req.query.limit);
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
            return res.status(400).json({ success: false, message: 'Page must be positive and limit must be between 1 and 100.' });
        }
        const filter = {};
        if (req.query.status !== undefined) {
            if (!['Pending', 'Approved', 'Rejected', 'Cancelled'].includes(req.query.status)) {
                return res.status(400).json({ success: false, message: 'Invalid renewal status filter.' });
            }
            filter.status = req.query.status;
        }
        if (req.query.studentId !== undefined) {
            try { assertId(req.query.studentId, 'Student'); } catch (error) { return res.status(error.status).json({ success: false, message: error.message }); }
            filter.studentId = req.query.studentId;
        }
        try {
            const [records, total] = await Promise.all([
                Request.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
                Request.countDocuments(filter)
            ]);
            return res.json({ success: true, count: records.length, total, page, limit, data: records.map(safeRequest) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load renewal requests.' });
        }
    };

    const detail = async (req, res) => {
        if (denyUnlessRole(req, res, ...[...OPERATIONS, ...STUDENT])) return;
        try { assertId(req.params.renewalId, 'renewal request'); } catch (error) { return res.status(error.status).json({ success: false, message: error.message }); }
        try {
            const filter = { _id: req.params.renewalId };
            if (req.user.role === 'student') filter.studentId = req.user.studentId || null;
            const record = await Request.findOne(filter).lean();
            if (!record) return res.status(404).json({ success: false, message: 'Renewal request not found.' });
            return res.json({ success: true, data: safeRequest(record) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load the renewal request.' });
        }
    };

    const transition = async (req, res, targetStatus) => {
        const allowed = targetStatus === 'Cancelled' ? STUDENT : DECIDERS;
        if (denyUnlessRole(req, res, ...allowed)) return;
        const body = req.body || {};
        const allowedKeys = targetStatus === 'Rejected' ? ['reason'] : [];
        if (Object.keys(body).some((key) => !allowedKeys.includes(key))) {
            return res.status(400).json({ success: false, message: targetStatus === 'Cancelled' ? 'Cancellation does not accept request fields.' : 'Only a rejection reason may be supplied.' });
        }
        try { assertId(req.params.renewalId, 'renewal request'); } catch (error) { return res.status(error.status).json({ success: false, message: error.message }); }
        try {
            const updated = await transact(async (session) => {
                const filter = { _id: req.params.renewalId, status: 'Pending' };
                if (targetStatus === 'Cancelled') filter.studentId = req.user.studentId || null;
                const existing = await inSession(Request.findOne(filter), session);
                if (!existing) throw fail('Pending renewal request not found.', 404);
                const patch = buildRenewalTransition({ request: existing, targetStatus, actor: req.user, reason: body.reason, now: now() });

                if (targetStatus === 'Approved') {
                    const requestedEnd = new Date(existing.proposedAccommodationEndDate);
                    const student = await inSession(StudentModel.findById(existing.studentId), session);
                    if (!student || student.isArchived) throw fail('The Student is no longer eligible for renewal.', 409);
                    const current = await inSession(AllotmentModel.findOne({
                        _id: existing.allotmentId,
                        studentId: existing.studentId,
                        status: 'active',
                        assignmentResolution: 'verified'
                    }), session);
                    if (!current) throw fail('The original active allotment is no longer eligible for renewal.', 409);
                    if (current.accommodationEndDate && requestedEnd <= new Date(current.accommodationEndDate)) {
                        throw fail('Renewal must extend, and cannot shorten, the existing accommodation period.', 409);
                    }
                    const allotmentUpdate = { $set: { accommodationEndDate: requestedEnd } };
                    if (existing.academicSessionId) allotmentUpdate.$set.academicSessionId = existing.academicSessionId;
                    const changedAllotment = await AllotmentModel.findOneAndUpdate({
                        _id: current._id,
                        studentId: existing.studentId,
                        status: 'active',
                        assignmentResolution: 'verified',
                        ...(current.accommodationEndDate !== undefined
                            ? { accommodationEndDate: current.accommodationEndDate }
                            : { accommodationEndDate: { $exists: false } })
                    }, allotmentUpdate, { new: true, runValidators: true, session });
                    if (!changedAllotment) throw fail('The active allotment changed concurrently; refresh and retry.', 409);
                    // bedId and roomId are deliberately not modified.
                }

                const changed = await Request.findOneAndUpdate(filter, { $set: patch }, { new: true, runValidators: true, session });
                if (!changed) throw fail('The renewal request changed concurrently; refresh and retry.', 409);
                const action = targetStatus === 'Cancelled' ? 'renewal.cancel'
                    : targetStatus === 'Approved' ? 'renewal.approve' : 'renewal.reject';
                const text = targetStatus === 'Approved' ? 'Renewal request approved'
                    : targetStatus === 'Rejected' ? 'Renewal request rejected' : 'Student cancelled a renewal request';
                await activity(text, targetStatus === 'Rejected' ? 'amber' : targetStatus === 'Cancelled' ? 'slate' : 'green', {
                    session, required: true, actor: req.user,
                    action, resourceType: 'renewal_request', resourceId: changed._id
                });
                return changed;
            });
            return res.json({ success: true, data: safeRequest(updated) });
        } catch (error) {
            return normalizeError(res, error);
        }
    };

    return {
        submit,
        listOwn,
        list,
        detail,
        approve: (req, res) => transition(req, res, 'Approved'),
        reject: (req, res) => transition(req, res, 'Rejected'),
        cancel: (req, res) => transition(req, res, 'Cancelled')
    };
};

module.exports = { createRenewalController, safeRequest };
