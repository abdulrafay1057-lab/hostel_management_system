'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const VisitorVisit = require('../models/VisitorVisit');
const { REQUIRED_INDEXES, hasRequiredIndex } = require('../config/indexReadiness');
const {
    buildVisitorTransition, validateVisitorRegistration, VISITOR_STATUSES, REGISTRATION_TYPES
} = require('../utils/visitorLifecycle');

const studentId = new mongoose.Types.ObjectId().toString();
const actorId = new mongoose.Types.ObjectId().toString();
const arrival = new Date('2027-01-02T10:00:00.000Z');
const baseRegistration = (overrides = {}) => ({
    studentId, registeredBy: actorId, visitorName: '  Sam Visitor  ', visitorPhone: ' 0300 1234567 ',
    purpose: '  Family visit  ', registrationType: 'pre_registered',
    expectedArrivalAt: arrival, expectedDepartureAt: new Date(arrival.getTime() + 3_600_000),
    ...overrides
});
const pendingVisit = (overrides = {}) => ({
    status: 'Pending', studentId, registeredBy: new mongoose.Types.ObjectId(),
    visitorName: 'Sam Visitor', purpose: 'Family visit', registrationType: 'pre_registered',
    expectedArrivalAt: arrival, ...overrides
});

test('VisitorVisit declares canonical references, bounded fields, lifecycle metadata, and only non-unique indexes', () => {
    assert.deepEqual(VISITOR_STATUSES, ['Pending', 'Checked In', 'Checked Out', 'Denied', 'Cancelled']);
    assert.deepEqual(REGISTRATION_TYPES, ['pre_registered', 'walk_in']);
    const schema = VisitorVisit.schema;
    assert.equal(schema.path('studentId').options.ref, 'Student');
    assert.equal(schema.path('registeredBy').options.ref, 'User');
    assert.equal(schema.path('visitorName').options.maxlength, 120);
    assert.equal(schema.path('visitorPhone').options.maxlength, 32);
    assert.equal(schema.path('purpose').options.maxlength, 500);
    assert.equal(schema.path('denialReason').options.maxlength, 500);
    assert.equal(schema.options.timestamps, true);
    const indexes = schema.indexes();
    assert.deepEqual(indexes.map(([keys]) => keys), [
        { studentId: 1, createdAt: -1, _id: -1 },
        { status: 1, expectedArrivalAt: 1, createdAt: 1 },
        { createdAt: -1, _id: -1 }
    ]);
    assert.ok(indexes.every(([, options]) => options.unique !== true));
    const requirements = REQUIRED_INDEXES.filter(({ model }) => model === 'VisitorVisit');
    assert.equal(requirements.length, 3);
    for (const requirement of requirements) {
        assert.equal(requirement.unique, false);
        assert.equal(hasRequiredIndex([{ key: requirement.keys }], requirement), true);
        assert.equal(hasRequiredIndex([{ key: requirement.keys, unique: true }], requirement), false);
    }
});

test('registration validation requires pre-registration arrival and preserves optional walk-in dates and phone', () => {
    const validated = validateVisitorRegistration(baseRegistration({ visitorPhone: null, requestBody: { password: 'ignored' } }));
    assert.equal(validated.visitorName, 'Sam Visitor');
    assert.equal(validated.purpose, 'Family visit');
    assert.equal(Object.hasOwn(validated, 'visitorPhone'), false);
    assert.equal(Object.hasOwn(validated, 'requestBody'), false);
    assert.equal(validated.expectedArrivalAt.toISOString(), arrival.toISOString());

    const walkIn = validateVisitorRegistration(baseRegistration({
        registrationType: 'walk_in', expectedArrivalAt: undefined, expectedDepartureAt: undefined,
        visitorPhone: undefined
    }));
    assert.equal(Object.hasOwn(walkIn, 'expectedArrivalAt'), false);
    assert.equal(Object.hasOwn(walkIn, 'visitorPhone'), false);
    assert.throws(() => validateVisitorRegistration(baseRegistration({ expectedArrivalAt: undefined })), /Expected arrival is required/);
});

test('registration validation rejects invalid references, missing text, oversized text, and non-chronological dates', () => {
    for (const overrides of [
        { studentId: 'bad-id' }, { registeredBy: 'bad-id' }, { visitorName: '  ' }, { purpose: '' },
        { registrationType: 'unknown' }, { expectedArrivalAt: 'not-a-date' },
        { expectedDepartureAt: new Date(arrival.getTime() - 1) },
        { visitorName: 'n'.repeat(121) }, { purpose: 'p'.repeat(501) }, { visitorPhone: 'p'.repeat(33) }
    ]) assert.throws(() => validateVisitorRegistration(baseRegistration(overrides)), { status: 400 });
});

test('lifecycle permits check-in/check-out, denial with reason, and pending cancellation only', () => {
    const actor = { _id: new mongoose.Types.ObjectId() };
    const checkIn = buildVisitorTransition({ visit: pendingVisit(), targetStatus: 'Checked In', actor, now: arrival });
    assert.deepEqual(checkIn, { status: 'Checked In', checkedInAt: arrival, checkedInBy: actor._id });
    const checkOut = buildVisitorTransition({
        visit: { status: 'Checked In', checkedInAt: arrival }, targetStatus: 'Checked Out', actor,
        now: new Date(arrival.getTime() + 1)
    });
    assert.equal(checkOut.status, 'Checked Out');
    assert.equal(buildVisitorTransition({ visit: pendingVisit(), targetStatus: 'Denied', actor, reason: 'No authorization' }).denialReason, 'No authorization');
    assert.equal(buildVisitorTransition({ visit: pendingVisit(), targetStatus: 'Cancelled', actor }).status, 'Cancelled');
    assert.throws(() => buildVisitorTransition({ visit: pendingVisit(), targetStatus: 'Denied', actor, reason: ' ' }), /Denial reason is required/);
    assert.throws(() => buildVisitorTransition({ visit: pendingVisit(), targetStatus: 'Checked Out', actor }), { status: 409 });
    assert.throws(() => buildVisitorTransition({ visit: { status: 'Checked In', checkedInAt: arrival }, targetStatus: 'Checked Out', actor, now: new Date(arrival.getTime() - 1) }), { status: 409 });
    for (const status of ['Checked Out', 'Denied', 'Cancelled']) {
        assert.throws(() => buildVisitorTransition({ visit: { status }, targetStatus: 'Cancelled', actor }), { status: 409 });
    }
});

test('model validation enforces lifecycle metadata consistency and expected date order', async () => {
    const base = {
        studentId, registeredBy: actorId, visitorName: 'Sam Visitor', purpose: 'Family visit',
        registrationType: 'pre_registered', expectedArrivalAt: arrival
    };
    await assert.rejects(new VisitorVisit({ ...base, expectedDepartureAt: arrival }).validate(), mongoose.Error.ValidationError);
    await assert.rejects(new VisitorVisit({ ...base, status: 'Denied' }).validate(), mongoose.Error.ValidationError);
    await assert.rejects(new VisitorVisit({ ...base, status: 'Pending', deniedAt: arrival, deniedBy: actorId, denialReason: 'Denied' }).validate(), mongoose.Error.ValidationError);
    await assert.rejects(new VisitorVisit({ ...base, status: 'Checked Out', checkedInAt: arrival, checkedInBy: actorId }).validate(), mongoose.Error.ValidationError);
    const pending = new VisitorVisit(base);
    await pending.validate();
    assert.equal(pending.status, 'Pending');
});
