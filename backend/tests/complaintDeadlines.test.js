'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { complaintDeadlineHours, validateComplaintSubmission, buildComplaintDeadlineExtension } = require('../utils/complaintLifecycle');

const id = () => new mongoose.Types.ObjectId();
const now = new Date('2026-12-18T00:00:00.000Z');
const submission = () => validateComplaintSubmission({ studentId: id(), createdBy: id(), subject: 'Light', description: 'Light is out.', category: 'Hostel Administration', now });

test('new complaints receive a server deadline and legacy records are not backfilled', () => {
    const previous = process.env.COMPLAINT_DEADLINE_HOURS;
    try {
        delete process.env.COMPLAINT_DEADLINE_HOURS;
        assert.equal(submission().resolutionDueAt.toISOString(), '2026-12-20T00:00:00.000Z');
        process.env.COMPLAINT_DEADLINE_HOURS = '12';
        assert.equal(submission().resolutionDueAt.toISOString(), '2026-12-18T12:00:00.000Z');
        assert.equal(require('../models/Complaint').schema.path('resolutionDueAt').defaultValue, undefined);
        for (const value of ['0', '-1', '1.5', '8761', 'abc']) assert.throws(() => complaintDeadlineHours(value));
    } finally {
        if (previous === undefined) delete process.env.COMPLAINT_DEADLINE_HOURS;
        else process.env.COMPLAINT_DEADLINE_HOURS = previous;
    }
});

test('only managers can extend unresolved deadlines with a reason and continuous history', () => {
    const complaint = { ...submission(), status: 'Awaiting Student' };
    const input = { complaint, actorId: id(), actorRole: 'warden', dueAt: '2026-12-22T00:00:00.000Z', reason: 'Parts are delayed.', now };
    const patch = buildComplaintDeadlineExtension(input);
    assert.equal(patch.deadlineHistory[0].previousDueAt.toISOString(), complaint.resolutionDueAt.toISOString());
    assert.equal(patch.resolutionDueAt.toISOString(), input.dueAt);
    assert.equal(complaint.deadlineHistory.length, 0);
    assert.throws(() => buildComplaintDeadlineExtension({ ...input, actorRole: 'student' }), /Only Admin or Warden/);
    assert.throws(() => buildComplaintDeadlineExtension({ ...input, reason: '' }), /reason is required/);
    assert.throws(() => buildComplaintDeadlineExtension({ ...input, dueAt: '2026-12-19T00:00:00Z' }), /later/);
    assert.throws(() => buildComplaintDeadlineExtension({ ...input, complaint: { ...complaint, status: 'Resolved' } }), /unresolved/);
    assert.throws(() => buildComplaintDeadlineExtension({ ...input, complaint: { status: 'Submitted' } }), /no recorded deadline/);
});
