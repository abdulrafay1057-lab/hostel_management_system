'use strict';

const mongoose = require('mongoose');

const COMPLAINT_CATEGORIES = Object.freeze([
    'Safety and Security', 'Conduct and Interpersonal', 'Student Welfare',
    'Hostel Administration', 'Other'
]);
const COMPLAINT_STATUSES = Object.freeze([
    'Submitted', 'In Progress', 'Awaiting Student', 'Resolved', 'Closed', 'Cancelled', 'Rejected'
]);
const COMPLAINT_FIELD_LIMITS = Object.freeze({ subject: 160, description: 10_000, location: 240, response: 4_000, internalNote: 4_000, reason: 1_000, resolutionNotes: 4_000 });
const COMPLAINT_HISTORY_LIMITS = Object.freeze({ statusHistory: 100, assignmentHistory: 100, responses: 500, internalNotes: 500, resolutionHistory: 100 });
const MANAGEMENT_ROLES = Object.freeze(['admin', 'warden']);
const DEFAULT_COMPLAINT_DEADLINE_HOURS = 48;
const COMPLAINT_DEADLINE_HISTORY_LIMIT = 100;
const complaintError = (message, status = 400) => Object.assign(new Error(message), { status });

const plainText = (value, field, max, { optional = false } = {}) => {
    if (optional && (value === undefined || value === null || value === '')) return undefined;
    if (typeof value !== 'string') throw complaintError(typeof value === 'undefined' ? `${field} is required.` : `${field} must be plain text.`);
    const text = value.trim();
    if (!text && !optional) throw complaintError(`${field} is required.`);
    if ([...text].length > max) throw complaintError(`${field} must not exceed ${max} characters.`);
    if (/<\/?[a-z][^>]*>/i.test(text)) throw complaintError(`${field} must be plain text.`);
    return text;
};
const validDate = (value) => value instanceof Date && Number.isFinite(value.getTime());
const requireActor = (actorId, actorRole) => {
    if (!mongoose.Types.ObjectId.isValid(actorId)) throw complaintError('A valid authenticated actor ID is required.', 401);
    if (typeof actorRole !== 'string') throw complaintError('A valid actor role is required.');
};
const historyEntry = (fromStatus, toStatus, actorId, actorRole, at, details = {}) => ({
    fromStatus, toStatus, actorId, actorRole, at, ...details
});
const appendBounded = (existing, item, limit, label) => {
    if (!Array.isArray(existing)) throw complaintError(`${label} history is invalid; existing history was preserved.`, 409);
    const values = existing;
    if (values.length >= limit) throw complaintError(`${label} history limit reached; existing history was preserved.`, 409);
    return [...values, item];
};
const normalizeId = (value, field) => {
    if (!mongoose.Types.ObjectId.isValid(value)) throw complaintError(`${field} must be a valid ObjectId.`);
    return value;
};

const complaintDeadlineHours = (value = process.env.COMPLAINT_DEADLINE_HOURS) => {
    if (value === undefined || value === '') return DEFAULT_COMPLAINT_DEADLINE_HOURS;
    if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 8760) {
        throw complaintError('Complaint deadline hours must be an integer from 1 to 8760.', 500);
    }
    return Number(value);
};

const buildComplaintDeadlineExtension = ({ complaint, actorId, actorRole, dueAt, reason, now = new Date() } = {}) => {
    if (!complaint) throw complaintError('Complaint not found.', 404);
    requireActor(actorId, actorRole);
    if (!MANAGEMENT_ROLES.includes(actorRole)) throw complaintError('Only Admin or Warden may extend deadlines.', 403);
    if (!['Submitted', 'In Progress', 'Awaiting Student'].includes(complaint.status)) throw complaintError('Only unresolved complaints may have their deadlines extended.', 409);
    if (!validDate(now) || !validDate(complaint.resolutionDueAt)) throw complaintError('This complaint has no recorded deadline to extend.', 409);
    if (typeof dueAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(dueAt)) throw complaintError('A UTC deadline timestamp is required.');
    const next = new Date(dueAt);
    if (!validDate(next) || next.toISOString() !== (dueAt.includes('.') ? dueAt : dueAt.replace('Z', '.000Z'))
        || next <= complaint.resolutionDueAt || next <= now) throw complaintError('The new deadline must be later than the existing deadline and current time.');
    const explanation = plainText(reason, 'Deadline extension reason', COMPLAINT_FIELD_LIMITS.reason);
    const entry = { previousDueAt: complaint.resolutionDueAt, dueAt: next, reason: explanation, changedBy: actorId, changedAt: now };
    return { resolutionDueAt: next, deadlineHistory: appendBounded(complaint.deadlineHistory, entry, COMPLAINT_DEADLINE_HISTORY_LIMIT, 'Deadline'), updatedBy: actorId };
};

const validateComplaintSubmission = ({ studentId, createdBy, subject, description, category, location, now = new Date() } = {}) => {
    if (!COMPLAINT_CATEGORIES.includes(category)) throw complaintError('A valid complaint category is required.');
    if (!validDate(now)) throw complaintError('A valid submission time is required.');
    const student = normalizeId(studentId, 'Student');
    const actor = normalizeId(createdBy, 'Submitting actor');
    const resolutionDueAt = new Date(now.getTime() + complaintDeadlineHours() * 60 * 60 * 1000);
    return Object.freeze({
        studentId: student, createdBy: actor, updatedBy: actor,
        subject: plainText(subject, 'Subject', COMPLAINT_FIELD_LIMITS.subject),
        description: plainText(description, 'Description', COMPLAINT_FIELD_LIMITS.description),
        category,
        ...(location === undefined || location === null || location === '' ? {} : { location: plainText(location, 'Location', COMPLAINT_FIELD_LIMITS.location) }),
        status: 'Submitted', resolutionDueAt, deadlineHistory: [],
        assignmentHistory: [], responses: [], internalNotes: [], resolutionHistory: [],
        statusHistory: [historyEntry(null, 'Submitted', actor, 'student', now)]
    });
};

const validateComplaintTransition = ({ complaint, targetStatus, actorId, actorRole, isOwner = false, content, reason, resolutionNotes, now = new Date() } = {}) => {
    if (!complaint) throw complaintError('Complaint not found.', 404);
    requireActor(actorId, actorRole);
    if (!validDate(now)) throw complaintError('A valid transition time is required.');
    if (!COMPLAINT_STATUSES.includes(targetStatus)) throw complaintError('A valid complaint status is required.');
    const current = complaint.status;
    const isStudent = actorRole === 'student' && isOwner === true;
    const isManagement = MANAGEMENT_ROLES.includes(actorRole);
    const transitions = {
        Submitted: ['In Progress', 'Cancelled', 'Rejected'],
        'In Progress': ['Awaiting Student', 'Resolved', 'Rejected'],
        'Awaiting Student': ['In Progress', 'Rejected'],
        Resolved: ['Closed', 'In Progress']
    };
    if (!(transitions[current] || []).includes(targetStatus)) throw complaintError('The requested complaint lifecycle transition is not permitted.', 409);
    if (targetStatus === 'Cancelled' || targetStatus === 'Closed' || (current === 'Resolved' && targetStatus === 'In Progress')
        || (current === 'Awaiting Student' && targetStatus === 'In Progress')) {
        if (!isStudent) throw complaintError('Only the owning Student may perform this transition.', 403);
    } else if (!isManagement) throw complaintError('Only Admin or Warden may perform this transition.', 403);
    const patch = { status: targetStatus, updatedBy: actorId };
    let details = {};
    if (targetStatus === 'Cancelled') {
        patch.cancelledAt = now; patch.cancelledBy = actorId;
        if (reason !== undefined) {
            patch.cancellationReason = plainText(reason, 'Cancellation reason', COMPLAINT_FIELD_LIMITS.reason);
            details.reason = patch.cancellationReason;
        }
    }
    if (targetStatus === 'Rejected') {
        patch.rejectionReason = plainText(reason, 'Rejection reason', COMPLAINT_FIELD_LIMITS.reason);
        patch.rejectedAt = now; patch.rejectedBy = actorId;
        details.reason = patch.rejectionReason;
        if (current === 'Awaiting Student') {
            patch.informationRequest = null; patch.informationRequestedAt = null; patch.informationRequestedBy = null;
        }
    }
    if (targetStatus === 'Awaiting Student') {
        patch.informationRequest = plainText(content, 'Information request', COMPLAINT_FIELD_LIMITS.response);
        patch.informationRequestedAt = now; patch.informationRequestedBy = actorId;
        details.content = patch.informationRequest;
    }
    if (current === 'Awaiting Student' && targetStatus === 'In Progress') {
        const response = plainText(content, 'Student response', COMPLAINT_FIELD_LIMITS.response);
        patch.responses = appendBounded(complaint.responses, { authorId: actorId, authorRole: actorRole, content: response, createdAt: now }, COMPLAINT_HISTORY_LIMITS.responses, 'Response');
        details.content = response;
        patch.informationRequest = null; patch.informationRequestedAt = null; patch.informationRequestedBy = null;
    }
    if (targetStatus === 'Resolved') {
        patch.resolutionNotes = plainText(resolutionNotes, 'Resolution notes', COMPLAINT_FIELD_LIMITS.resolutionNotes);
        patch.resolvedAt = now; patch.resolvedBy = actorId;
        patch.resolutionHistory = appendBounded(complaint.resolutionHistory, { notes: patch.resolutionNotes, resolvedBy: actorId, resolvedAt: now }, COMPLAINT_HISTORY_LIMITS.resolutionHistory, 'Resolution');
        details.resolutionNotes = patch.resolutionNotes;
    }
    if (targetStatus === 'Closed') { patch.closedAt = now; patch.closedBy = actorId; }
    if (current === 'Resolved' && targetStatus === 'In Progress') {
        patch.reopeningReason = plainText(reason, 'Reopening reason', COMPLAINT_FIELD_LIMITS.reason);
        patch.resolvedAt = null; patch.resolvedBy = null; patch.resolutionNotes = null;
        details.reason = patch.reopeningReason;
    }
    patch.statusHistory = appendBounded(complaint.statusHistory, historyEntry(current, targetStatus, actorId, actorRole, now, details), COMPLAINT_HISTORY_LIMITS.statusHistory, 'Status');
    return patch;
};

const buildComplaintAssignment = ({ complaint, assigneeId, actorId, actorRole, now = new Date() } = {}) => {
    if (!complaint) throw complaintError('Complaint not found.', 404);
    requireActor(actorId, actorRole);
    if (!MANAGEMENT_ROLES.includes(actorRole)) throw complaintError('Only Admin or Warden may assign complaints.', 403);
    normalizeId(assigneeId, 'Assignee');
    if (!validDate(now)) throw complaintError('A valid assignment time is required.');
    if (!['Submitted', 'In Progress', 'Awaiting Student'].includes(complaint.status)) throw complaintError('This complaint cannot be assigned in its current status.', 409);
    return {
        assignedTo: assigneeId, assignedBy: actorId, assignedAt: now, updatedBy: actorId,
        assignmentHistory: appendBounded(complaint.assignmentHistory, { assigneeId, assignedBy: actorId, assignedAt: now }, COMPLAINT_HISTORY_LIMITS.assignmentHistory, 'Assignment')
    };
};

const buildComplaintResponse = ({ complaint, actorId, actorRole, isOwner = false, content, now = new Date() } = {}) => {
    if (!complaint) throw complaintError('Complaint not found.', 404);
    requireActor(actorId, actorRole);
    if (actorRole !== 'student' || isOwner !== true) throw complaintError('Only the owning Student may respond.', 403);
    if (!validDate(now)) throw complaintError('A valid response time is required.');
    if (complaint.status !== 'Awaiting Student') throw complaintError('Student responses are permitted only when information was requested.', 409);
    return validateComplaintTransition({ complaint, targetStatus: 'In Progress', actorId, actorRole, isOwner, content, now });
};

const buildComplaintInternalNote = ({ complaint, actorId, actorRole, content, now = new Date() } = {}) => {
    if (!complaint) throw complaintError('Complaint not found.', 404);
    requireActor(actorId, actorRole);
    if (!MANAGEMENT_ROLES.includes(actorRole)) throw complaintError('Only Admin or Warden may add internal notes.', 403);
    if (['Closed', 'Cancelled', 'Rejected'].includes(complaint.status)) throw complaintError('Terminal complaints cannot be changed.', 409);
    if (!validDate(now)) throw complaintError('A valid note time is required.');
    return { internalNotes: appendBounded(complaint.internalNotes, { authorId: actorId, authorRole: actorRole, content: plainText(content, 'Internal note', COMPLAINT_FIELD_LIMITS.internalNote), createdAt: now }, COMPLAINT_HISTORY_LIMITS.internalNotes, 'Internal note'), updatedBy: actorId };
};

module.exports = { COMPLAINT_CATEGORIES, COMPLAINT_FIELD_LIMITS, COMPLAINT_HISTORY_LIMITS, COMPLAINT_STATUSES, MANAGEMENT_ROLES, COMPLAINT_DEADLINE_HISTORY_LIMIT, complaintDeadlineHours, buildComplaintDeadlineExtension, buildComplaintAssignment, buildComplaintInternalNote, buildComplaintResponse, complaintError, validateComplaintSubmission, validateComplaintTransition };
