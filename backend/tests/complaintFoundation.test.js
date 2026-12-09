'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Complaint = require('../models/Complaint');
const {
    COMPLAINT_CATEGORIES, COMPLAINT_HISTORY_LIMITS, buildComplaintAssignment,
    buildComplaintInternalNote, buildComplaintResponse, validateComplaintSubmission,
    validateComplaintTransition
} = require('../utils/complaintLifecycle');

const oid = () => new mongoose.Types.ObjectId();
const ids = { student: oid(), studentUser: oid(), admin: oid(), warden: oid(), assignee: oid() };
const at = (day) => new Date(`2026-12-${String(day).padStart(2, '0')}T06:00:00.000Z`);
const submitted = () => validateComplaintSubmission({
    studentId: ids.student, createdBy: ids.studentUser, subject: 'Room light is broken',
    description: 'The ceiling light stopped working.', category: 'Hostel Administration', location: 'Room 12', now: at(1)
});
const complaintFrom = (fields = {}) => new Complaint({ ...submitted(), ...fields });
const progress = () => {
    const base = submitted();
    return { ...base, ...validateComplaintTransition({ complaint: base, targetStatus: 'In Progress', actorId: ids.admin, actorRole: 'admin', now: at(2) }) };
};

test('Complaint schema has bounded plain-text fields, canonical references, separate communication histories and three non-unique indexes', () => {
    assert.deepEqual(COMPLAINT_CATEGORIES, ['Safety and Security', 'Conduct and Interpersonal', 'Student Welfare', 'Hostel Administration', 'Other']);
    assert.equal(Complaint.schema.path('studentId').options.ref, 'Student');
    assert.equal(Complaint.schema.path('createdBy').options.ref, 'User');
    assert.equal(Complaint.schema.path('subject').options.maxlength, 160);
    assert.equal(Complaint.schema.path('description').options.maxlength, 10_000);
    assert.equal(Complaint.schema.path('responses').schema.path('content').options.maxlength, 4_000);
    assert.equal(Complaint.schema.path('internalNotes').schema.path('content').options.maxlength, 4_000);
    assert.deepEqual(Complaint.schema.indexes().map(([keys, options]) => [keys, options.unique || false]), [
        [{ studentId: 1, createdAt: -1, _id: -1 }, false],
        [{ status: 1, createdAt: -1, _id: -1 }, false],
        [{ assignedTo: 1, status: 1, createdAt: -1, _id: -1 }, false]
    ]);
});

test('submission requires valid references, required bounded plain text and a category, without requiring an allotment', async () => {
    const result = submitted();
    assert.equal(result.status, 'Submitted');
    assert.equal(result.studentId, ids.student);
    assert.equal(result.statusHistory.length, 1);
    await complaintFrom().validate();
    assert.throws(() => validateComplaintSubmission({ ...result, studentId: 'bad-id' }), /valid ObjectId/);
    assert.throws(() => validateComplaintSubmission({ ...result, category: 'Other-ish' }), /category/);
    assert.throws(() => validateComplaintSubmission({ ...result, subject: '   ' }), /Subject is required/);
    assert.throws(() => validateComplaintSubmission({ ...result, description: '<b>unsafe</b>' }), /plain text/);
    await assert.rejects(complaintFrom({ subject: '<b>unsafe</b>' }).validate(), /plain text/);
    const oversizedResponses = Array.from({ length: COMPLAINT_HISTORY_LIMITS.responses + 1 }, () => ({ authorId: ids.studentUser, authorRole: 'student', content: 'detail', createdAt: at(2) }));
    await assert.rejects(complaintFrom({ responses: oversizedResponses }).validate(), /responses/);
});

test('approved transitions enforce roles, required reasons and content, and terminal statuses', () => {
    const base = submitted();
    assert.throws(() => validateComplaintTransition({ complaint: base, targetStatus: 'In Progress', actorId: ids.studentUser, actorRole: 'student', isOwner: true, now: at(2) }), /Admin or Warden/);
    assert.throws(() => validateComplaintTransition({ complaint: base, targetStatus: 'Cancelled', actorId: ids.studentUser, actorRole: 'student', now: at(2) }), /owning Student/);
    const cancelled = validateComplaintTransition({ complaint: base, targetStatus: 'Cancelled', actorId: ids.studentUser, actorRole: 'student', isOwner: true, now: at(2) });
    assert.equal(cancelled.status, 'Cancelled');
    assert.throws(() => validateComplaintTransition({ complaint: base, targetStatus: 'Rejected', actorId: ids.admin, actorRole: 'admin', now: at(2) }), /Rejection reason is required/);
    assert.throws(() => validateComplaintTransition({ complaint: progress(), targetStatus: 'Awaiting Student', actorId: ids.warden, actorRole: 'warden', now: at(3) }), /Information request is required/);
    assert.throws(() => validateComplaintTransition({ complaint: { ...base, status: 'Closed' }, targetStatus: 'In Progress', actorId: ids.admin, actorRole: 'admin', now: at(2) }), /not permitted/);
});

test('information request, student response, resolution, acceptance and reopening preserve resolution history', async () => {
    const base = progress();
    const awaiting = validateComplaintTransition({ complaint: base, targetStatus: 'Awaiting Student', actorId: ids.warden, actorRole: 'warden', content: 'Please provide the fixture number.', now: at(3) });
    const awaitingDoc = { ...base, ...awaiting };
    assert.equal(awaitingDoc.informationRequest, 'Please provide the fixture number.');
    const response = validateComplaintTransition({ complaint: awaitingDoc, targetStatus: 'In Progress', actorId: ids.studentUser, actorRole: 'student', isOwner: true, content: 'The label is L-12.', now: at(4) });
    const inProgress = { ...awaitingDoc, ...response };
    assert.equal(inProgress.responses.length, 1);
    assert.equal(inProgress.informationRequest, null);
    const resolution = validateComplaintTransition({ complaint: inProgress, targetStatus: 'Resolved', actorId: ids.admin, actorRole: 'admin', resolutionNotes: 'Replaced the light.', now: at(5) });
    const resolved = { ...inProgress, ...resolution };
    await complaintFrom(resolved).validate();
    assert.equal(resolved.resolutionHistory.length, 1);
    const reopened = validateComplaintTransition({ complaint: resolved, targetStatus: 'In Progress', actorId: ids.studentUser, actorRole: 'student', isOwner: true, reason: 'The replacement stopped working.', now: at(6) });
    const reopenedState = { ...resolved, ...reopened };
    assert.equal(reopenedState.resolutionHistory.length, 1);
    assert.equal(reopenedState.resolutionNotes, null);
    const resolvedAgain = validateComplaintTransition({ complaint: reopenedState, targetStatus: 'Resolved', actorId: ids.warden, actorRole: 'warden', resolutionNotes: 'Replaced the fixture.', now: at(7) });
    assert.equal(resolvedAgain.resolutionHistory.length, 2);
    const closed = validateComplaintTransition({ complaint: { ...reopenedState, ...resolvedAgain }, targetStatus: 'Closed', actorId: ids.studentUser, actorRole: 'student', isOwner: true, now: at(8) });
    assert.equal(closed.status, 'Closed');
    await complaintFrom({ ...reopenedState, ...resolvedAgain, ...closed }).validate();
});

test('assignment, student-visible responses and internal notes have separate role-scoped metadata', async () => {
    const base = submitted();
    const assignment = buildComplaintAssignment({ complaint: base, assigneeId: ids.assignee, actorId: ids.admin, actorRole: 'admin', now: at(2) });
    assert.equal(assignment.assignedTo, ids.assignee);
    assert.equal(assignment.assignmentHistory.length, 1);
    await complaintFrom({ ...base, ...assignment }).validate();
    const note = buildComplaintInternalNote({ complaint: base, actorId: ids.warden, actorRole: 'warden', content: 'Coordinate with facilities.', now: at(2) });
    assert.equal(note.internalNotes.length, 1);
    assert.throws(() => buildComplaintInternalNote({ complaint: base, actorId: ids.studentUser, actorRole: 'student', content: 'private', now: at(2) }), /Only Admin or Warden/);
    assert.throws(() => buildComplaintResponse({ complaint: base, actorId: ids.studentUser, actorRole: 'student', content: 'response', now: at(2) }), /owning Student/);
    const awaiting = { ...progress(), ...validateComplaintTransition({ complaint: progress(), targetStatus: 'Awaiting Student', actorId: ids.warden, actorRole: 'warden', content: 'Need more information.', now: at(3) }) };
    const response = buildComplaintResponse({ complaint: awaiting, actorId: ids.studentUser, actorRole: 'student', isOwner: true, content: 'More detail.', now: at(4) });
    assert.equal(response.responses[0].content, 'More detail.');
    assert.equal(response.status, 'In Progress');
});

test('bounded history rejects append without truncating prior records', () => {
    const base = submitted();
    const full = { ...base, statusHistory: Array(COMPLAINT_HISTORY_LIMITS.statusHistory).fill(base.statusHistory[0]) };
    assert.throws(() => validateComplaintTransition({ complaint: full, targetStatus: 'In Progress', actorId: ids.admin, actorRole: 'admin', now: at(2) }), /history limit reached/);
    assert.equal(full.statusHistory.length, COMPLAINT_HISTORY_LIMITS.statusHistory);
});
