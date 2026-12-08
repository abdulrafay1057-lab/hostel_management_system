'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const TransferRequest = require('../models/TransferRequest');
const { REQUIRED_INDEXES, hasRequiredIndex } = require('../config/indexReadiness');
const { buildTransferTransition, validateTransferSubmission } = require('../utils/transferLifecycle');

const id = () => new mongoose.Types.ObjectId();
const actor = (role, studentId) => ({ _id: id(), role, ...(studentId ? { studentId } : {}) });
const pending = (overrides = {}) => ({
    _id: id(), studentId: id(), sourceAllotmentId: id(), destinationBedId: id(), status: 'Pending', ...overrides
});

test('TransferRequest records immutable canonical relationships and declares pending-only uniqueness', () => {
    assert.equal(TransferRequest.schema.path('studentId').options.ref, 'Student');
    assert.equal(TransferRequest.schema.path('sourceAllotmentId').options.ref, 'Allotment');
    assert.equal(TransferRequest.schema.path('destinationBedId').options.ref, 'Bed');
    for (const field of ['studentId', 'sourceAllotmentId', 'destinationBedId']) {
        assert.equal(TransferRequest.schema.path(field).options.immutable, true);
    }
    assert.deepEqual(TransferRequest.schema.path('status').enumValues, ['Pending', 'Approved', 'Rejected', 'Cancelled']);
    assert.equal(TransferRequest.schema.options.timestamps, true);
    const index = TransferRequest.schema.indexes().find(([keys]) => keys.studentId === 1);
    assert.deepEqual(index, [{ studentId: 1 }, {
        name: 'transfer_pending_student_unique', unique: true, partialFilterExpression: { status: 'Pending' }
    }]);
    const readiness = REQUIRED_INDEXES.find((item) => item.model === 'TransferRequest');
    assert.ok(readiness);
    assert.equal(hasRequiredIndex([{ key: index[0], ...index[1] }], readiness), true);
    assert.equal(hasRequiredIndex([{ key: { studentId: 1 }, unique: true }], readiness), false);
    assert.equal(hasRequiredIndex([{ key: { studentId: 1 }, unique: true, partialFilterExpression: { status: 'Approved' } }], readiness), false);
});

test('transfer submission binds the authenticated Student active verified allotment and canonical destination Bed', () => {
    const student = { _id: id(), isArchived: false };
    const sourceAllotment = { _id: id(), studentId: student._id, bedId: id(), status: 'active', assignmentResolution: 'verified' };
    const destinationBed = { _id: id(), operationalState: 'Maintenance' };
    const result = validateTransferSubmission({
        authenticatedStudentId: student._id, student, sourceAllotment, destinationBed
    });
    assert.deepEqual(result, {
        studentId: student._id, sourceAllotmentId: sourceAllotment._id, destinationBedId: destinationBed._id
    });
    assert.throws(() => validateTransferSubmission({
        authenticatedStudentId: id(), student, sourceAllotment, destinationBed
    }), { status: 403 });
    assert.throws(() => validateTransferSubmission({
        authenticatedStudentId: student._id, student: { ...student, isArchived: true }, sourceAllotment, destinationBed
    }), { status: 409 });
    assert.throws(() => validateTransferSubmission({
        authenticatedStudentId: student._id, student, sourceAllotment: { ...sourceAllotment, assignmentResolution: 'legacy-unresolved' }, destinationBed
    }), { status: 409 });
    assert.throws(() => validateTransferSubmission({
        authenticatedStudentId: student._id, student, sourceAllotment: { ...sourceAllotment, studentId: id() }, destinationBed
    }), { status: 409 });
    assert.throws(() => validateTransferSubmission({
        authenticatedStudentId: student._id, student, sourceAllotment: { ...sourceAllotment, _id: undefined }, destinationBed
    }), { status: 409 });
    assert.throws(() => validateTransferSubmission({
        authenticatedStudentId: student._id, student, sourceAllotment, destinationBed: { _id: sourceAllotment.bedId }
    }), { status: 400 });
    assert.throws(() => validateTransferSubmission({
        authenticatedStudentId: student._id, student, sourceAllotment, destinationBed: null
    }), { status: 400 });
});

test('transfer transitions permit Admin/Warden decisions and owner-only pending cancellation', () => {
    const request = pending();
    const now = new Date('2026-12-08T12:00:00Z');
    for (const role of ['admin', 'warden']) {
        const approved = buildTransferTransition({ request, targetStatus: 'Approved', actor: actor(role), now });
        assert.equal(approved.status, 'Approved');
        assert.equal(approved.decidedAt, now);
        assert.equal(approved.decisionReason, null);
        const rejected = buildTransferTransition({ request, targetStatus: 'Rejected', actor: actor(role), reason: 'Destination is not eligible.', now });
        assert.equal(rejected.decisionReason, 'Destination is not eligible.');
    }
    const ownStudent = actor('student', request.studentId);
    const cancelled = buildTransferTransition({ request, targetStatus: 'Cancelled', actor: ownStudent, now });
    assert.equal(cancelled.cancelledBy, ownStudent._id);
    assert.equal(cancelled.cancelledAt, now);
});

test('transfer transitions reject unauthorized, cross-owner, reasonless, and terminal changes', () => {
    const request = pending();
    assert.throws(() => buildTransferTransition({ request, targetStatus: 'Cancelled', actor: actor('student', id()) }), { status: 403 });
    for (const role of ['office_staff', 'staff', 'student']) {
        assert.throws(() => buildTransferTransition({ request, targetStatus: 'Approved', actor: actor(role) }), { status: 403 });
    }
    assert.throws(() => buildTransferTransition({ request, targetStatus: 'Rejected', actor: actor('admin'), reason: '  ' }), { status: 400 });
    assert.throws(() => buildTransferTransition({ request, targetStatus: 'Pending', actor: actor('admin') }), { status: 400 });
    assert.throws(() => buildTransferTransition({ request: { ...request, status: 'Cancelled' }, targetStatus: 'Approved', actor: actor('admin') }), { status: 409 });
    assert.throws(() => buildTransferTransition({ request, targetStatus: 'Approved', actor: actor('admin'), now: 'invalid' }), { status: 400 });
});

test('TransferRequest schema enforces consistent decision and cancellation metadata', async () => {
    const base = { studentId: id(), sourceAllotmentId: id(), destinationBedId: id() };
    await new TransferRequest(base).validate();
    await assert.rejects(new TransferRequest({ ...base, status: 'Rejected', decidedBy: id(), decidedAt: new Date() }).validate(),
        (error) => Boolean(error.errors.decisionReason));
    await assert.rejects(new TransferRequest({ ...base, status: 'Cancelled', cancelledAt: new Date() }).validate(),
        (error) => Boolean(error.errors.cancelledAt));
    await assert.rejects(new TransferRequest({ ...base, decidedBy: id(), decidedAt: new Date() }).validate(),
        (error) => Boolean(error.errors.status));
});
