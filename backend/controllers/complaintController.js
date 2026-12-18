'use strict';

const mongoose = require('mongoose');
const Complaint = require('../models/Complaint');
const Student = require('../models/Student');
const User = require('../models/User');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const {
    COMPLAINT_CATEGORIES, COMPLAINT_STATUSES, MANAGEMENT_ROLES,
    buildComplaintAssignment, buildComplaintDeadlineExtension, buildComplaintInternalNote, buildComplaintResponse,
    validateComplaintSubmission, validateComplaintTransition
} = require('../utils/complaintLifecycle');

const STUDENT = Object.freeze(['student']);
const MANAGERS = MANAGEMENT_ROLES;
const ROLES = Object.freeze([...STUDENT, ...MANAGERS]);
const PAGE_MAX = 100;
const ID_PATTERN = /^[a-f\d]{24}$/i;
const STUDENT_SELECT = 'subject description category location status createdAt updatedAt responses statusHistory resolutionNotes resolutionHistory rejectionReason cancellationReason reopeningReason cancelledAt closedAt resolvedAt informationRequest informationRequestedAt resolutionDueAt';
const MANAGER_SELECT = 'studentId subject description category location status createdBy updatedBy assignedTo assignedBy assignedAt assignmentHistory responses internalNotes statusHistory resolutionHistory informationRequest informationRequestedBy informationRequestedAt resolutionNotes resolvedBy resolvedAt rejectionReason rejectedBy rejectedAt cancellationReason cancelledBy cancelledAt reopeningReason closedBy closedAt createdAt updatedAt resolutionDueAt deadlineHistory';
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const idValid = (value) => typeof value === 'string' && ID_PATTERN.test(value) && mongoose.Types.ObjectId.isValid(value);
const deny = (req, res, ...roles) => denyUnlessRole(req, res, ...roles);
const isQuery = (value) => value && typeof value.session === 'function';
const inSession = (query, session) => isQuery(query) ? query.session(session) : query;
const asPlain = (record) => typeof record?.toObject === 'function' ? record.toObject() : record;
const ownFields = (record, fields) => {
    const source = asPlain(record) || {};
    return Object.fromEntries(fields.filter((field) => source[field] !== undefined).map((field) => [field, source[field]]));
};
const safeStudentComplaint = (record) => {
    const source = asPlain(record) || {};
    const result = ownFields(source, [
        '_id', 'subject', 'description', 'category', 'location', 'status', 'createdAt', 'updatedAt',
        'informationRequest', 'informationRequestedAt', 'resolutionNotes', 'resolvedAt', 'rejectionReason',
        'cancellationReason', 'cancelledAt', 'reopeningReason', 'closedAt', 'resolutionDueAt'
    ]);
    result.responses = (source.responses || []).map((entry) => ownFields(entry, ['authorRole', 'content', 'createdAt']));
    result.statusHistory = (source.statusHistory || []).map((entry) => ownFields(entry, ['fromStatus', 'toStatus', 'actorRole', 'at', 'reason', 'content', 'resolutionNotes']));
    result.resolutionHistory = (source.resolutionHistory || []).map((entry) => ownFields(entry, ['notes', 'resolvedAt']));
    return result;
};
const safeManagerComplaint = (record) => {
    const source = asPlain(record) || {};
    const result = ownFields(source, [
        '_id', 'studentId', 'subject', 'description', 'category', 'location', 'status', 'createdBy', 'updatedBy',
        'assignedTo', 'assignedBy', 'assignedAt', 'assignmentHistory', 'responses', 'internalNotes', 'statusHistory', 'resolutionDueAt', 'deadlineHistory',
        'resolutionHistory', 'informationRequest', 'informationRequestedBy', 'informationRequestedAt', 'resolutionNotes',
        'resolvedBy', 'resolvedAt', 'rejectionReason', 'rejectedBy', 'rejectedAt', 'cancellationReason',
        'cancelledBy', 'cancelledAt', 'reopeningReason', 'closedBy', 'closedAt', 'createdAt', 'updatedAt'
    ]);
    return result;
};
const pageArgs = (query = {}) => {
    const page = query.page === undefined ? 1 : Number(query.page);
    const limit = query.limit === undefined ? 25 : Number(query.limit);
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_MAX) {
        throw fail(`Page must be positive and limit must be between 1 and ${PAGE_MAX}.`);
    }
    return { page, limit };
};
const validateBody = (body, allowed, label) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some((key) => !allowed.includes(key))) throw fail(`Unsupported ${label} fields were supplied.`);
};
const linkedStudent = async (req, StudentModel, session) => {
    if (!req.user?.studentId) throw fail('This account is not linked to a Student record.', 409);
    const student = await inSession(StudentModel.findOne({
        _id: req.user.studentId, isArchived: { $ne: true }, archivedAt: null
    }), session);
    if (!student) throw fail('The linked Student record is unavailable or archived.', 409);
    return student;
};
const safeReadError = (res, error, fallback) => {
    if (Number.isInteger(error?.status) && error.status < 500) return res.status(error.status).json({ success: false, message: error.message });
    return res.status(500).json({ success: false, message: fallback });
};
const safeMutationError = (res, error, fallback) => sendTransactionError(res, error, fallback);

const createComplaintController = (dependencies = {}) => {
    const Model = dependencies.Complaint || Complaint;
    const StudentModel = dependencies.Student || Student;
    const UserModel = dependencies.User || User;
    const activity = dependencies.logActivity || logActivity;
    const transact = dependencies.withTransaction || withTransaction;
    const now = dependencies.now || (() => new Date());

    const submit = async (req, res) => {
        if (deny(req, res, ...STUDENT)) return;
        try {
            validateBody(req.body, ['subject', 'description', 'category', 'location'], 'complaint');
            const created = await transact(async (session) => {
                const student = await linkedStudent(req, StudentModel, session);
                const values = validateComplaintSubmission({
                    studentId: student._id, createdBy: req.user._id,
                    subject: req.body.subject, description: req.body.description,
                    category: req.body.category, location: req.body.location, now: now()
                });
                const [record] = await Model.create([values], { session });
                await activity('Student submitted a complaint', 'brand', {
                    session, required: true, actor: req.user, action: 'complaint.submit',
                    resourceType: 'complaint', resourceId: record._id
                });
                return record;
            });
            return res.status(201).json({ success: true, data: safeStudentComplaint(created) });
        } catch (error) {
            return safeMutationError(res, error, 'Unable to submit the complaint.');
        }
    };

    const listOwn = async (req, res) => {
        if (deny(req, res, ...STUDENT)) return;
        try {
            if (Object.keys(req.query || {}).some((key) => !['page', 'limit'].includes(key))) throw fail('Student complaint history supports only pagination filters.');
            const paging = pageArgs(req.query);
            await linkedStudent(req, StudentModel);
            const filter = { studentId: req.user.studentId };
            const [records, total] = await Promise.all([
                Model.find(filter).select(STUDENT_SELECT).sort({ createdAt: -1, _id: -1 }).skip((paging.page - 1) * paging.limit).limit(paging.limit).lean(),
                Model.countDocuments(filter)
            ]);
            return res.json({ success: true, count: records.length, total, page: paging.page, limit: paging.limit, data: records.map(safeStudentComplaint) });
        } catch (error) {
            return safeReadError(res, error, 'Unable to load complaints.');
        }
    };

    const listManaged = async (req, res) => {
        if (deny(req, res, ...MANAGERS)) return;
        try {
            const paging = pageArgs(req.query);
            const allowedFilters = ['page', 'limit', 'status', 'category', 'studentId', 'assignedTo'];
            if (Object.keys(req.query || {}).some((key) => !allowedFilters.includes(key))) throw fail('Unsupported complaint filter was supplied.');
            const filter = {};
            if (req.query.status !== undefined) {
                if (!COMPLAINT_STATUSES.includes(req.query.status)) throw fail('Invalid complaint status filter.');
                filter.status = req.query.status;
            }
            if (req.query.category !== undefined) {
                if (!COMPLAINT_CATEGORIES.includes(req.query.category)) throw fail('Invalid complaint category filter.');
                filter.category = req.query.category;
            }
            for (const key of ['studentId', 'assignedTo']) {
                if (req.query[key] !== undefined) {
                    if (!idValid(req.query[key])) throw fail(`A valid ${key === 'studentId' ? 'Student' : 'assignee'} ID is required.`);
                    filter[key] = new mongoose.Types.ObjectId(req.query[key]);
                }
            }
            const [records, total] = await Promise.all([
                Model.find(filter).select(MANAGER_SELECT).sort({ createdAt: -1, _id: -1 }).skip((paging.page - 1) * paging.limit).limit(paging.limit).lean(),
                Model.countDocuments(filter)
            ]);
            return res.json({ success: true, count: records.length, total, page: paging.page, limit: paging.limit, data: records.map(safeManagerComplaint) });
        } catch (error) {
            return safeReadError(res, error, 'Unable to load complaint queue.');
        }
    };

    const eligibleAssignees = async (req, res) => {
        if (deny(req, res, ...MANAGERS)) return;
        try {
            const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
            if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || Object.keys(req.query || {}).some((key) => key !== 'limit')) {
                throw fail('Assignee limit must be between 1 and 100.');
            }
            const records = await UserModel.find({ role: { $in: MANAGERS }, isActive: { $ne: false } })
                .select('_id name email role').sort({ name: 1, _id: 1 }).limit(limit).lean();
            return res.json({ success: true, count: records.length, data: records.map((record) => ownFields(record, ['_id', 'name', 'email', 'role'])) });
        } catch (error) {
            return safeReadError(res, error, 'Unable to load eligible complaint assignees.');
        }
    };

    const detail = async (req, res) => {
        if (deny(req, res, ...ROLES)) return;
        if (!idValid(req.params.complaintId)) return res.status(400).json({ success: false, message: 'A valid complaint ID is required.' });
        try {
            let filter = { _id: req.params.complaintId };
            if (req.user.role === 'student') {
                await linkedStudent(req, StudentModel);
                filter = { ...filter, studentId: req.user.studentId };
            }
            const projection = req.user.role === 'student' ? STUDENT_SELECT : MANAGER_SELECT;
            const record = await Model.findOne(filter).select(projection).lean();
            if (!record) throw fail('Complaint not found.', 404);
            const data = req.user.role === 'student' ? safeStudentComplaint(record) : safeManagerComplaint(record);
            return res.json({ success: true, data });
        } catch (error) {
            return safeReadError(res, error, 'Unable to load the complaint.');
        }
    };

    const mutate = ({ req, res, allowedRoles, allowedBody, studentOnly = false, prepare, activityAction, activityText }) => {
        if (deny(req, res, ...allowedRoles)) return;
        if (!idValid(req.params.complaintId)) return res.status(400).json({ success: false, message: 'A valid complaint ID is required.' });
        try { validateBody(req.body || {}, allowedBody, 'complaint action'); }
        catch (error) { return res.status(error.status || 400).json({ success: false, message: error.message }); }
        return (async () => {
            const updated = await transact(async (session) => {
                if (studentOnly) await linkedStudent(req, StudentModel, session);
                const filter = { _id: new mongoose.Types.ObjectId(req.params.complaintId) };
                if (studentOnly) filter.studentId = req.user.studentId;
                const current = await inSession(Model.findOne(filter), session);
                if (!current) throw fail('Complaint not found.', 404);
                const patch = await prepare({ current, session });
                const changed = await Model.findOneAndUpdate(
                    { _id: current._id, status: current.status, __v: current.__v },
                    { $set: patch, $inc: { __v: 1 } },
                    { new: true, runValidators: true, session }
                );
                if (!changed) throw fail('The complaint changed concurrently. Refresh and retry.', 409);
                await activity(activityText, 'brand', {
                    session, required: true, actor: req.user, action: activityAction,
                    resourceType: 'complaint', resourceId: changed._id
                });
                return changed;
            });
            const data = studentOnly ? safeStudentComplaint(updated) : safeManagerComplaint(updated);
            return res.json({ success: true, data });
        })().catch((error) => safeMutationError(res, error, 'Unable to update the complaint.'));
    };

    const transition = ({ targetStatus, activityAction, activityText, bodyKeys = [], studentOnly = false, reasonKey, contentKey, notesKey }) => (req, res) => mutate({
        req, res, allowedRoles: studentOnly ? STUDENT : MANAGERS, allowedBody: bodyKeys, studentOnly,
        activityAction, activityText,
        prepare: ({ current }) => validateComplaintTransition({
            complaint: current, targetStatus, actorId: req.user._id, actorRole: req.user.role,
            isOwner: studentOnly, ...(reasonKey ? { reason: req.body?.[reasonKey] } : {}),
            ...(contentKey ? { content: req.body?.[contentKey] } : {}),
            ...(notesKey ? { resolutionNotes: req.body?.[notesKey] } : {}), now: now()
        })
    });

    const assign = (req, res) => mutate({
        req, res, allowedRoles: MANAGERS, allowedBody: ['assigneeId'], activityAction: 'complaint.assign', activityText: 'Complaint assignment updated',
        prepare: async ({ current, session }) => {
            if (!idValid(req.body.assigneeId)) throw fail('A valid assignee ID is required.');
            const assignee = await inSession(UserModel.findOne({ _id: req.body.assigneeId, role: { $in: MANAGERS }, isActive: { $ne: false } }), session);
            if (!assignee) throw fail('Assignee must be an active Admin or Warden account.', 400);
            return buildComplaintAssignment({ complaint: current, assigneeId: assignee._id, actorId: req.user._id, actorRole: req.user.role, now: now() });
        }
    });

    const addInternalNote = (req, res) => mutate({
        req, res, allowedRoles: MANAGERS, allowedBody: ['content'], activityAction: 'complaint.internal_note', activityText: 'Confidential complaint note added',
        prepare: ({ current }) => buildComplaintInternalNote({ complaint: current, actorId: req.user._id, actorRole: req.user.role, content: req.body.content, now: now() })
    });

    const extendDeadline = (req, res) => mutate({
        req, res, allowedRoles: MANAGERS, allowedBody: ['dueAt', 'reason'],
        activityAction: 'complaint.deadline_extend', activityText: 'Complaint resolution deadline extended',
        prepare: ({ current }) => buildComplaintDeadlineExtension({ complaint: current, actorId: req.user._id,
            actorRole: req.user.role, dueAt: req.body?.dueAt, reason: req.body?.reason, now: now() })
    });

    return {
        submit, listOwn, listManaged, eligibleAssignees, detail,
        start: transition({ targetStatus: 'In Progress', activityAction: 'complaint.start', activityText: 'Complaint investigation started' }),
        requestInformation: transition({ targetStatus: 'Awaiting Student', bodyKeys: ['content'], contentKey: 'content', activityAction: 'complaint.request_information', activityText: 'Additional information requested for complaint' }),
        respond: transition({ targetStatus: 'In Progress', studentOnly: true, bodyKeys: ['content'], contentKey: 'content', activityAction: 'complaint.respond', activityText: 'Student responded to a complaint information request' }),
        cancel: transition({ targetStatus: 'Cancelled', studentOnly: true, bodyKeys: ['reason'], reasonKey: 'reason', activityAction: 'complaint.cancel', activityText: 'Student cancelled a complaint' }),
        acceptResolution: transition({ targetStatus: 'Closed', studentOnly: true, activityAction: 'complaint.accept_resolution', activityText: 'Student accepted complaint resolution' }),
        reopen: transition({ targetStatus: 'In Progress', studentOnly: true, bodyKeys: ['reason'], reasonKey: 'reason', activityAction: 'complaint.reopen', activityText: 'Student reopened a resolved complaint' }),
        resolve: transition({ targetStatus: 'Resolved', bodyKeys: ['resolutionNotes'], notesKey: 'resolutionNotes', activityAction: 'complaint.resolve', activityText: 'Complaint resolved' }),
        reject: transition({ targetStatus: 'Rejected', bodyKeys: ['reason'], reasonKey: 'reason', activityAction: 'complaint.reject', activityText: 'Complaint rejected' }),
        assign, addInternalNote, extendDeadline
    };
};

module.exports = { createComplaintController, safeManagerComplaint, safeStudentComplaint, STUDENT_SELECT, MANAGER_SELECT };
