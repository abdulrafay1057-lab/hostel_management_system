'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const Allotment = require('../models/Allotment');
const RenewalRequest = require('../models/RenewalRequest');
const { REQUIRED_INDEXES, hasRequiredIndex } = require('../config/indexReadiness');
const { buildRenewalTransition, validateRenewalSubmission } = require('../utils/renewalLifecycle');

const id = () => new mongoose.Types.ObjectId();
const pendingRequest = (overrides = {}) => ({ _id: id(), studentId: id(), allotmentId: id(), status: 'Pending', ...overrides });
const actor = (role, studentId) => ({ _id: id(), role, ...(studentId ? { studentId } : {}) });

test('renewal schema relates the request to its Student and Allotment and declares the pending-only unique index', () => {
    assert.equal(RenewalRequest.schema.path('studentId').options.ref, 'Student');
    assert.equal(RenewalRequest.schema.path('allotmentId').options.ref, 'Allotment');
    assert.equal(RenewalRequest.schema.path('academicSessionId').options.ref, 'AcademicSession');
    assert.equal(RenewalRequest.schema.path('academicSessionId').options.immutable, true);
    assert.equal(RenewalRequest.schema.path('requestedSession').options.required, true);
    assert.equal(RenewalRequest.schema.path('proposedAccommodationEndDate').options.required, true);
    assert.deepEqual(RenewalRequest.schema.path('status').enumValues, ['Pending', 'Approved', 'Rejected', 'Cancelled']);
    assert.equal(RenewalRequest.schema.options.timestamps, true);
    const partial = RenewalRequest.schema.indexes().find(([keys]) => keys.studentId === 1);
    assert.deepEqual(partial, [{ studentId: 1 }, {
        name: 'renewal_pending_student_unique', unique: true, partialFilterExpression: { status: 'Pending' }
    }]);
    const readiness = REQUIRED_INDEXES.filter((item) => item.model === 'RenewalRequest');
    assert.equal(readiness.length, 1);
    assert.equal(hasRequiredIndex([{ key: partial[0], ...partial[1] }], readiness[0]), true);
    assert.equal(hasRequiredIndex([{ key: { studentId: 1 }, unique: true }], readiness[0]), false);
    assert.equal(hasRequiredIndex([{ key: { studentId: 1 }, unique: true, partialFilterExpression: { status: 'Approved' } }], readiness[0]), false);
});

test('legacy Allotments validate without accommodation end dates while new date values remain optional', async () => {
    const allotment = new Allotment({
        studentId: id(), roomId: id(), bedId: id(), status: 'active', assignmentResolution: 'verified'
    });
    await allotment.validate();
    assert.equal(allotment.accommodationEndDate, undefined);
});

test('renewal submission binds an active allotment to the authenticated non-archived Student', () => {
    const student = { _id: id(), isArchived: false };
    const allotment = { _id: id(), studentId: student._id, status: 'active' };
    const result = validateRenewalSubmission({
        authenticatedStudentId: student._id, student, allotment, academicSessionId: id(),
        requestedSession: '  Spring 2027  ', proposedAccommodationEndDate: '2027-06-30T00:00:00.000Z'
    });
    assert.equal(result.studentId, student._id);
    assert.equal(result.allotmentId, allotment._id);
    assert.ok(result.academicSessionId);
    assert.equal(result.requestedSession, 'Spring 2027');
    assert.equal(result.proposedAccommodationEndDate.toISOString(), '2027-06-30T00:00:00.000Z');
    assert.throws(() => validateRenewalSubmission({
        authenticatedStudentId: id(), student, allotment, academicSessionId: id(), requestedSession: 'Spring 2027', proposedAccommodationEndDate: new Date()
    }), { status: 403 });
    assert.throws(() => validateRenewalSubmission({
        authenticatedStudentId: student._id, student: { ...student, isArchived: true }, allotment, academicSessionId: id(),
        requestedSession: 'Spring 2027', proposedAccommodationEndDate: new Date()
    }), { status: 409 });
    assert.throws(() => validateRenewalSubmission({
        authenticatedStudentId: student._id, student, allotment: { ...allotment, status: 'released' }, academicSessionId: id(),
        requestedSession: 'Spring 2027', proposedAccommodationEndDate: new Date()
    }), { status: 409 });
    assert.throws(() => validateRenewalSubmission({
        authenticatedStudentId: student._id, student, allotment, academicSessionId: id(), requestedSession: ' ', proposedAccommodationEndDate: new Date()
    }), { status: 400 });
    assert.throws(() => validateRenewalSubmission({
        authenticatedStudentId: student._id, student, allotment, academicSessionId: id(), requestedSession: 'Spring 2027', proposedAccommodationEndDate: 'not-a-date'
    }), { status: 400 });
    assert.throws(() => validateRenewalSubmission({
        authenticatedStudentId: student._id, student, allotment, academicSessionId: id(), requestedSession: 'Spring 2027', proposedAccommodationEndDate: null
    }), { status: 400 });
});

test('renewal lifecycle permits only own pending Student cancellation and Admin/Warden decisions', () => {
    const request = pendingRequest();
    const now = new Date('2026-12-08T12:00:00Z');
    const ownStudent = { ...actor('student', request.studentId), studentId: request.studentId };
    const cancelled = buildRenewalTransition({ request, targetStatus: 'Cancelled', actor: ownStudent, now });
    assert.equal(cancelled.status, 'Cancelled');
    assert.equal(cancelled.cancelledBy, ownStudent._id);
    assert.equal(cancelled.cancelledAt, now);
    for (const role of ['admin', 'warden']) {
        assert.equal(buildRenewalTransition({ request, targetStatus: 'Approved', actor: actor(role), now }).status, 'Approved');
    }
    const rejected = buildRenewalTransition({ request, targetStatus: 'Rejected', actor: actor('warden'), reason: 'Eligibility was not met.', now });
    assert.equal(rejected.decisionReason, 'Eligibility was not met.');
});

test('renewal lifecycle rejects unauthorized, cross-owner, reasonless, and terminal transitions', () => {
    const request = pendingRequest();
    assert.throws(() => buildRenewalTransition({ request, targetStatus: 'Cancelled', actor: actor('student', id()) }), { status: 403 });
    assert.throws(() => buildRenewalTransition({ request, targetStatus: 'Approved', actor: actor('office_staff') }), { status: 403 });
    assert.throws(() => buildRenewalTransition({ request, targetStatus: 'Approved', actor: actor('student', request.studentId) }), { status: 403 });
    assert.throws(() => buildRenewalTransition({ request, targetStatus: 'Rejected', actor: actor('admin'), reason: '   ' }), { status: 400 });
    assert.throws(() => buildRenewalTransition({ request, targetStatus: 'Pending', actor: actor('admin') }), { status: 400 });
    assert.throws(() => buildRenewalTransition({ request: { ...request, status: 'Approved' }, targetStatus: 'Rejected', actor: actor('admin'), reason: 'No.' }), { status: 409 });
});

test('renewal schema enforces decision and cancellation metadata consistency', async () => {
    const request = pendingRequest();
    const base = {
        studentId: request.studentId, allotmentId: request.allotmentId,
        requestedSession: 'Spring 2027', proposedAccommodationEndDate: new Date('2027-06-30T00:00:00Z')
    };
    await new RenewalRequest(base).validate();
    const rejectedWithoutReason = new RenewalRequest({ ...base, status: 'Rejected', decidedBy: id(), decidedAt: new Date() });
    await assert.rejects(rejectedWithoutReason.validate(), (error) => Boolean(error.errors.decisionReason));
    const cancelledWithoutActor = new RenewalRequest({ ...base, status: 'Cancelled', cancelledAt: new Date() });
    await assert.rejects(cancelledWithoutActor.validate(), (error) => Boolean(error.errors.cancelledAt));
    const pendingWithDecision = new RenewalRequest({ ...base, decidedBy: id(), decidedAt: new Date() });
    await assert.rejects(pendingWithDecision.validate(), (error) => Boolean(error.errors.status));
});
