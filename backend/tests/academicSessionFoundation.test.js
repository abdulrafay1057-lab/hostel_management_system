'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const AcademicSession = require('../models/AcademicSession');
const HostelApplication = require('../models/HostelApplication');
const Allotment = require('../models/Allotment');
const RenewalRequest = require('../models/RenewalRequest');
const { REQUIRED_INDEXES, hasRequiredIndex } = require('../config/indexReadiness');
const { REQUIRED_TEST_INDEXES } = require('./integration/helpers/testDatabase');
const { CORE_COLLECTIONS, identityFingerprint } = require('../utils/identityMigration');
const { HOUSING_INDEXES, LEGACY_DATA_COLLECTIONS } = require('../scripts/migrateHousing');
const {
    buildAcademicSessionTransition,
    normalizeAcademicSessionName,
    normalizeSessionDate,
    validateAcademicSession
} = require('../utils/academicSessionLifecycle');

const actor = () => new mongoose.Types.ObjectId();
const fields = (overrides = {}) => ({
    name: 'Spring 2027', semester: 'Spring', year: 2027,
    startDate: '2027-01-01', endDate: '2027-06-30', createdBy: actor(), updatedBy: actor(),
    ...overrides
});

test('AcademicSession stores canonical fields, required lifecycle actors and UTC calendar dates', async () => {
    const doc = new AcademicSession(fields({ name: ' spring 2027 ' }));
    await doc.validate();
    assert.equal(doc.name, 'Spring 2027');
    assert.equal(doc.semester, 'Spring');
    assert.equal(doc.year, 2027);
    assert.equal(doc.startDate.toISOString(), '2027-01-01T00:00:00.000Z');
    assert.equal(doc.endDate.toISOString(), '2027-06-30T00:00:00.000Z');
    assert.equal(doc.status, 'Draft');
    assert.equal(AcademicSession.schema.path('createdBy').options.ref, 'User');
    assert.equal(AcademicSession.schema.path('updatedBy').options.ref, 'User');
    assert.equal(AcademicSession.schema.options.timestamps, true);
});

test('canonical session name, semester/year consistency, date validity and inclusive ordering are validated', () => {
    assert.deepEqual(normalizeAcademicSessionName(' fAlL  2028 '), { name: 'Fall 2028', semester: 'Fall', year: 2028 });
    assert.throws(() => normalizeAcademicSessionName('2027-2028'), /Spring or Fall/);
    assert.throws(() => normalizeAcademicSessionName('Spring 0000'), /between 1000 and 9999/);
    assert.throws(() => validateAcademicSession(fields({ semester: 'Fall' })), /Semester must match/);
    assert.throws(() => validateAcademicSession(fields({ year: 2028 })), /Year must match/);
    assert.throws(() => validateAcademicSession(fields({ startDate: '2027-02-30' })), /valid YYYY-MM-DD/);
    assert.throws(() => validateAcademicSession(fields({ startDate: '2027-06-30', endDate: '2027-06-29' })), /cannot precede/);
    assert.throws(() => normalizeSessionDate(new Date('2027-01-01T12:00:00Z'), 'startDate'), /UTC-midnight/);
    assert.equal(normalizeSessionDate('2027-06-30', 'endDate').toISOString(), '2027-06-30T00:00:00.000Z');
});

test('AcademicSession declares exact unique name and one-Active partial unique indexes for readiness and guarded migration', () => {
    const schemaIndexes = AcademicSession.schema.indexes();
    assert.deepEqual(schemaIndexes, [
        [{ name: 1 }, { name: 'academic_session_name_unique', unique: true }],
        [{ status: 1 }, { name: 'academic_session_single_active_unique', unique: true, partialFilterExpression: { status: 'Active' } }]
    ]);
    const readiness = REQUIRED_INDEXES.filter((item) => item.model === 'AcademicSession');
    const integrationPreparation = REQUIRED_TEST_INDEXES.filter((item) => item.model === 'AcademicSession');
    assert.equal(readiness.length, 2);
    assert.deepEqual(integrationPreparation, readiness,
        'guarded integration preparation must create the exact same session indexes as startup readiness');
    assert.ok(readiness.every((item) => HOUSING_INDEXES.includes(item)));
    for (let index = 0; index < readiness.length; index += 1) {
        assert.equal(hasRequiredIndex([{ key: schemaIndexes[index][0], ...schemaIndexes[index][1] }], readiness[index]), true);
    }
    assert.equal(hasRequiredIndex([{ key: { status: 1 }, unique: true }], readiness[1]), false);
    assert.deepEqual(CORE_COLLECTIONS.AcademicSession, 'academicsessions');
});

test('session lifecycle permits Draft to Active and Active to Closed, and makes Closed terminal', () => {
    const createdBy = actor();
    const firstActor = actor();
    const closeActor = actor();
    const now = new Date('2026-12-10T12:00:00Z');
    const draft = { status: 'Draft', activatedBy: null, activatedAt: null, closedBy: null, closedAt: null };
    const activation = buildAcademicSessionTransition({ session: draft, targetStatus: 'Active', actorId: firstActor, now });
    assert.deepEqual(activation, { status: 'Active', activatedBy: firstActor, activatedAt: now, updatedBy: firstActor });
    const active = { status: 'Active', activatedBy: firstActor, activatedAt: now, closedBy: null, closedAt: null };
    const closure = buildAcademicSessionTransition({ session: active, targetStatus: 'Closed', actorId: closeActor, now: new Date(now.getTime() + 1) });
    assert.deepEqual(closure, { status: 'Closed', closedBy: closeActor, closedAt: new Date(now.getTime() + 1), updatedBy: closeActor });
    assert.ok(createdBy);
    assert.throws(() => buildAcademicSessionTransition({ session: draft, targetStatus: 'Closed', actorId: closeActor }), /Only Draft sessions/);
    assert.throws(() => buildAcademicSessionTransition({ session: { status: 'Closed' }, targetStatus: 'Active', actorId: firstActor }), /Closed sessions cannot be reopened/);
    assert.throws(() => buildAcademicSessionTransition({ session: active, targetStatus: 'Closed', actorId: closeActor, now: new Date(now.getTime() - 1) }), /cannot precede activation/);
    assert.throws(() => buildAcademicSessionTransition({ session: draft, targetStatus: 'Active' }), /authenticated lifecycle actor/);
});

test('historical application, allotment and renewal session strings remain backward-compatible and unmapped', () => {
    assert.equal(HostelApplication.schema.path('academicSessionId').options.ref, 'AcademicSession');
    assert.equal(HostelApplication.schema.path('academicSessionId').options.immutable, true);
    assert.equal(Allotment.schema.path('academicSessionId').options.ref, 'AcademicSession');
    assert.equal(RenewalRequest.schema.path('academicSessionId').options.ref, 'AcademicSession');
    assert.equal(HostelApplication.schema.path('academicSession').instance, 'String');
    assert.equal(Allotment.schema.path('academicSession').instance, 'String');
    assert.equal(RenewalRequest.schema.path('requestedSession').instance, 'String');
    const legacy = '  fall 2024-2025  ';
    const fingerprint = identityFingerprint({ students: [], users: [], applications: [{ _id: '1', academicSession: legacy }], claims: [] });
    assert.equal(HostelApplication.schema.path('academicSession').options.trim, true);
    assert.equal(typeof fingerprint, 'string');
    assert.equal(legacy, '  fall 2024-2025  ');
    const sessionInventory = { students: [], users: [], applications: [], claims: [], academicSessions: [{ _id: 'session-1', name: 'Fall 2027', status: 'Draft' }] };
    assert.notEqual(identityFingerprint(sessionInventory), identityFingerprint({ ...sessionInventory, academicSessions: [] }));
    assert.ok(LEGACY_DATA_COLLECTIONS.includes('AcademicSession'));
});

test('model validation enforces lifecycle metadata consistency', async () => {
    const draftWithActivation = new AcademicSession(fields({ activatedBy: actor(), activatedAt: new Date() }));
    await assert.rejects(draftWithActivation.validate(), (error) => Boolean(error.errors.status));
    const activeWithoutActor = new AcademicSession(fields({
        status: 'Active', activatedAt: new Date('2026-12-10T12:00:00Z')
    }));
    await assert.rejects(activeWithoutActor.validate(), (error) => Boolean(error.errors.activatedAt));
    const closedWithoutClosure = new AcademicSession(fields({
        status: 'Closed', activatedBy: actor(), activatedAt: new Date('2026-12-10T12:00:00Z')
    }));
    await assert.rejects(closedWithoutClosure.validate(), (error) => Boolean(error.errors.closedAt));
});
