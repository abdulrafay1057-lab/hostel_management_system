'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');

const IdentityClaim = require('../models/IdentityClaim');
const Student = require('../models/Student');
const {
    normalizeAcademicSessionKey,
    normalizeApplicationIdentitySessionKey,
    normalizeEmailKey,
    normalizeRegistrationNumberKey
} = require('../utils/canonicalIdentity');
const { createIdentityClaimService } = require('../utils/identityClaims');

const id = () => new mongoose.Types.ObjectId();
const activeSession = () => ({ inTransaction: () => true });

const query = (value, state) => ({
    session(session) { state?.sessions.push(session); return this; },
    collation(value) { state?.collations.push(value); return this; },
    select() { return this; },
    then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); }
});

const matches = (document, filter) => Object.entries(filter).every(([key, expected]) => {
    const actual = document[key];
    if (expected && typeof expected === 'object' && !(expected instanceof mongoose.Types.ObjectId)) {
        if (Object.hasOwn(expected, '$exists')) return (actual !== undefined) === expected.$exists;
        if (Object.hasOwn(expected, '$in')) return expected.$in.some((item) => String(item) === String(actual));
        if (Object.hasOwn(expected, '$ne')) return String(actual) !== String(expected.$ne);
    }
    return String(actual) === String(expected);
});
const memoryHarness = ({ students = [], users = [], applications = [], duplicateOnCreate = false, writeConflictOnCreate = false } = {}) => {
    const state = { claims: [], students, users, applications, sessions: [], collations: [], operations: [] };
    const writeConflict = Object.assign(new Error('controlled transient transaction conflict'), {
        code: 112, codeName: 'WriteConflict', hasErrorLabel: (label) => label === 'TransientTransactionError'
    });
    const ClaimModel = {
        findOne(filter) {
            state.operations.push({ method: 'findOne', filter });
            return query(state.claims.find((claim) => matches(claim, filter)) || null, state);
        },
        async create(documents, options) {
            state.sessions.push(options.session);
            state.operations.push({ method: 'create', documents });
            if (writeConflictOnCreate) throw writeConflict;
            if (duplicateOnCreate) { const error = new Error('duplicate'); error.code = 11000; throw error; }
            for (const document of documents) {
                if (state.claims.some((claim) => claim.kind === document.kind
                    && claim.normalizedValue === document.normalizedValue && claim.state === 'reserved')) {
                    const error = new Error('duplicate'); error.code = 11000; throw error;
                }
                const record = { state: 'reserved', isRegistrationAlias: false, ...document, _id: id() };
                state.claims.push(record);
            }
            return documents.map((document) => state.claims.find((claim) => claim.normalizedValue === document.normalizedValue
                && claim.kind === document.kind && String(claim.ownerId) === String(document.ownerId)));
        },
        findOneAndUpdate(filter, update, options) {
            state.sessions.push(options.session);
            state.operations.push({ method: 'findOneAndUpdate', filter, update, options });
            const record = state.claims.find((claim) => matches(claim, filter));
            if (!record) return query(null, state);
            Object.assign(record, update.$set);
            return query(record, state);
        }
    };
    const StudentModel = {
        findById(studentId) { return query(state.students.find((student) => String(student._id) === String(studentId)) || null, state); }
    };
    const UserModel = {
        findById(userId) { return query(state.users.find((user) => String(user._id) === String(userId)) || null, state); },
        findOne(filter) { return query(state.users.find((user) => matches(user, filter)) || null, state); }
    };
    const ApplicationModel = {
        findById(applicationId) { return query(state.applications.find((app) => String(app._id) === String(applicationId)) || null, state); }
    };
    const service = createIdentityClaimService({
        IdentityClaimModel: ClaimModel,
        StudentModel,
        UserModel,
        ApplicationModel,
        assertIdentityReady: () => true
    });
    return { service, state, writeConflict };
};

test('canonical registration keys normalize case, NFKC, and surrounding whitespace without inventing a format', () => {
    assert.equal(normalizeRegistrationNumberKey('  ＲＥＧ-Ａ  '), 'reg-a');
    assert.equal(normalizeRegistrationNumberKey('ReG-1001'), normalizeRegistrationNumberKey('reg-1001'));
    assert.equal(normalizeRegistrationNumberKey('ID/§ 7'), 'id/§ 7');
    for (const value of [undefined, null, 42, '', '   ', 'A\u0000B', 'x'.repeat(101), '\ud800']) {
        assert.throws(() => normalizeRegistrationNumberKey(value), { status: 400 });
    }
});

test('canonical email keys use NFKC, trim and lowercase while preserving plus-addressing and dots', () => {
    assert.equal(normalizeEmailKey('  Ａlice.Dot+Hostel@Example.Test  '), 'alice.dot+hostel@example.test');
    assert.equal(normalizeEmailKey('a.b+c@example.test'), 'a.b+c@example.test');
    for (const value of [undefined, 4, '', 'no-at-sign', 'x@y', 'a@\nb.test', 'x'.repeat(250) + '@a.test']) {
        assert.throws(() => normalizeEmailKey(value), { status: 400 });
    }
});

test('academic session and application composite keys reuse Fall/Spring policy and cannot concatenate ambiguously', () => {
    assert.equal(normalizeAcademicSessionKey(' fAlL   2026 '), 'fall 2026');
    assert.equal(normalizeAcademicSessionKey('SPRING 2027'), 'spring 2027');
    assert.throws(() => normalizeAcademicSessionKey('2026-2027'), { status: 400 });
    const first = normalizeApplicationIdentitySessionKey('A|B', 'Fall 2026');
    const second = normalizeApplicationIdentitySessionKey('a', 'Spring 2027');
    assert.notEqual(first, second);
    assert.deepEqual(JSON.parse(first), ['a|b', 'fall 2026']);
});

test('IdentityClaim validates Student registration, Student email, independent User email, and verified application ownership', async () => {
    const studentId = id();
    const userId = id();
    const appId = id();
    const actorId = id();
    const valid = [
        new IdentityClaim({ kind: 'student_registration', normalizedValue: 'reg-1', ownerType: 'student', ownerId: studentId }),
        new IdentityClaim({ kind: 'email', normalizedValue: 'student@example.test', ownerType: 'student', ownerId: studentId, linkedUserId: userId }),
        new IdentityClaim({ kind: 'email', normalizedValue: 'staff@example.test', ownerType: 'user', ownerId: userId }),
        new IdentityClaim({ kind: 'verified_application', normalizedValue: normalizeApplicationIdentitySessionKey('reg-1', 'Fall 2026'), ownerType: 'hostel_application', ownerId: appId, createdBy: actorId })
    ];
    for (const claim of valid) await claim.validate();

    const invalid = [
        new IdentityClaim({ kind: 'student_registration', normalizedValue: 'reg-2', ownerType: 'user', ownerId: userId }),
        new IdentityClaim({ kind: 'email', normalizedValue: 'staff@example.test', ownerType: 'user', ownerId: userId, linkedUserId: studentId }),
        new IdentityClaim({ kind: 'verified_application', normalizedValue: 'reg-1|fall 2026', ownerType: 'hostel_application', ownerId: appId, createdBy: actorId }),
        new IdentityClaim({ kind: 'student_registration', normalizedValue: 'old-reg', ownerType: 'student', ownerId: studentId, isRegistrationAlias: true }),
        new IdentityClaim({ kind: 'student_registration', normalizedValue: 'reg-3', ownerType: 'student', ownerId: studentId, state: 'released', releasedAt: new Date(), releasedBy: actorId, releaseReason: 'authorized_email_change' })
    ];
    for (const claim of invalid) await assert.rejects(claim.validate(), { name: 'ValidationError' });
    const malformedLink = new IdentityClaim({ kind: 'email', normalizedValue: 'bad@example.test', ownerType: 'student', ownerId: studentId, linkedUserId: 'not-an-object-id' });
    await assert.rejects(malformedLink.validate(), /Cast to ObjectId failed/);
});

test('IdentityClaim declares exact reserved-key, owner, history, and link indexes without TTL', () => {
    const indexes = IdentityClaim.schema.indexes();
    assert.deepEqual(indexes, [
        [{ kind: 1, normalizedValue: 1 }, { name: 'identity_claim_reserved_key_unique', unique: true, partialFilterExpression: { state: 'reserved' }, collation: { locale: 'simple' } }],
        [{ kind: 1, ownerType: 1, ownerId: 1 }, { name: 'identity_claim_current_owner_unique', unique: true, partialFilterExpression: { state: 'reserved', kind: { $in: ['email', 'verified_application'] } }, collation: { locale: 'simple' } }],
        [{ ownerType: 1, ownerId: 1, kind: 1, createdAt: -1 }, { name: 'identity_claim_owner_history', collation: { locale: 'simple' } }],
        [{ kind: 1, normalizedValue: 1, state: 1, createdAt: -1 }, { name: 'identity_claim_key_history', collation: { locale: 'simple' } }],
        [{ linkedUserId: 1, kind: 1, state: 1 }, { name: 'identity_claim_linked_user', partialFilterExpression: { linkedUserId: { $type: 'objectId' } }, collation: { locale: 'simple' } }]
    ]);
    assert.equal(indexes.some(([, options]) => Object.hasOwn(options, 'expireAfterSeconds')), false);
    assert.equal(IdentityClaim.schema.path('passwordHash'), undefined);
    assert.equal(IdentityClaim.schema.path('accessSecretHash'), undefined);
    const studentIndexes = Student.schema.indexes();
    assert.ok(studentIndexes.some(([keys, options]) => keys.registrationNumberKey === 1 && options.unique === true
        && options.partialFilterExpression.registrationNumberKey.$type === 'string'));
    const { REQUIRED_INDEXES } = require('../config/indexReadiness');
    assert.equal(REQUIRED_INDEXES.some((index) => index.model === 'Student' && index.keys.registrationNumberKey), false);
});

test('Student canonical registration key is derived for new/changed identity but omitted legacy values remain optional', async () => {
    const student = new Student({ name: 'Example', registrationNumber: ' ＲＥＧ-1 ', email: 'example@test.test', phone: '1', department: 'Test' });
    await student.validate();
    assert.equal(student.registrationNumber, 'ＲＥＧ-1');
    assert.equal(student.registrationNumberKey, 'reg-1');

    const legacy = new Student({ name: 'Legacy', registrationNumber: 'LEGACY-2', email: 'legacy@test.test', phone: '2', department: 'Test' });
    legacy.isNew = false;
    legacy.$__reset();
    await legacy.validate();
    assert.equal(legacy.registrationNumberKey, undefined);
    assert.equal(Student.schema.path('registrationNumberKey').options.required, undefined);
});

test('IdentityClaim lifecycle middleware rejects reactivation, broad release, unrelated update, and deletion paths', () => {
    const updateHook = IdentityClaim.schema.s.hooks._pres.get('findOneAndUpdate')
        .find((entry) => entry.fn.name === 'validateClaimLifecycleUpdate').fn;
    const actorId = id();
    const ownerId = id();
    const claimId = id();
    const base = { _id: claimId, kind: 'email', normalizedValue: 'a@example.test', ownerType: 'user', ownerId, state: 'reserved' };
    const run = (filter, update) => updateHook.call({ getFilter: () => filter, getUpdate: () => update });
    assert.doesNotThrow(() => run(base, { $set: { state: 'released', releasedAt: new Date(), releasedBy: actorId, releaseReason: 'authorized_email_change' } }));
    assert.throws(() => run({ ...base, state: 'released' }, { $set: { state: 'reserved' } }), /not allowed|approved lifecycle transitions/);
    assert.throws(() => run({ kind: 'email', state: 'reserved' }, { $set: { state: 'released', releasedAt: new Date(), releasedBy: actorId, releaseReason: 'authorized_email_change' } }), /not allowed|approved lifecycle transitions/);
    const applicationClaimFilter = {
        _id: claimId, kind: 'verified_application', normalizedValue: normalizeApplicationIdentitySessionKey('REG-1', 'Fall 2026'),
        ownerType: 'hostel_application', ownerId, state: 'reserved'
    };
    assert.doesNotThrow(() => run(applicationClaimFilter, { $set: { state: 'released', releasedAt: new Date(), releasedBy: actorId, releaseReason: 'verified_application_correction' } }));
    assert.throws(() => run({ ...applicationClaimFilter, normalizedValue: undefined }, { $set: { state: 'released', releasedAt: new Date(), releasedBy: actorId, releaseReason: 'verified_application_correction' } }), /not allowed/);
    assert.throws(() => run({ ...applicationClaimFilter, ownerType: 'student' }, { $set: { state: 'released', releasedAt: new Date(), releasedBy: actorId, releaseReason: 'verified_application_correction' } }), /not allowed/);
    assert.throws(() => run(base, { $set: { state: 'released', releasedAt: new Date(), releasedBy: actorId, releaseReason: 'authorized_email_change' }, $unset: { ownerId: 1 } }), /approved lifecycle transitions/);
    assert.throws(() => run(applicationClaimFilter, { $set: { state: 'released', releasedAt: new Date(), releasedBy: actorId, releaseReason: 'authorized_email_change' } }), /not allowed/);
    assert.ok(IdentityClaim.schema.s.hooks._pres.get('deleteMany').some((entry) => entry.fn.name === 'rejectDirectIdentityClaimMutation'));
    assert.ok(IdentityClaim.schema.s.hooks._pres.get('deleteOne').some((entry) => entry.fn.name === 'rejectDirectIdentityClaimMutation'));
});

test('registration claim acquisition is transaction-only, idempotent for its owner, and rejects unrelated owners', async () => {
    const studentId = id();
    const otherId = id();
    const { service, state } = memoryHarness({ students: [{ _id: studentId, registrationNumber: ' ＲＥＧ-44 ', registrationNumberKey: 'reg-44' }] });
    await assert.rejects(service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'REG-44' }), { code: 'IDENTITY_SESSION_REQUIRED' });
    const first = await service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'reg-44', session: activeSession() });
    const repeated = await service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'ＲＥＧ-44', session: activeSession() });
    assert.equal(String(first._id), String(repeated._id));
    assert.equal(state.claims.length, 1);
    await assert.rejects(service.validateRegistrationOwnership({ registrationNumber: 'REG-44', studentId: otherId, session: activeSession() }), (error) => error.code === 'IDENTITY_OWNERSHIP_CONFLICT'
        && error.status === 409 && !error.message.includes('reg-44') && !error.message.includes(String(studentId)));
    assert.ok(state.sessions.every((session) => session.inTransaction()));
    assert.ok(state.collations.every((collation) => collation.locale === 'simple'));
});

test('every claim mutation requires an active caller transaction before any database access', async () => {
    const studentId = id();
    const userId = id();
    const appId = id();
    const actorId = id();
    const { service, state } = memoryHarness();
    const operations = [
        () => service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'REG-1' }),
        () => service.retainStudentRegistrationAlias({ studentId, previousRegistrationNumber: 'REG-1', actorId }),
        () => service.acquireStudentEmailClaim({ studentId, email: 'student@example.test' }),
        () => service.attachStudentUserToEmailClaim({ studentId, userId, email: 'student@example.test' }),
        () => service.acquireIndependentUserEmailClaim({ userId, email: 'user@example.test' }),
        () => service.replaceEmailClaim({ ownerType: 'user', ownerId: userId, currentEmail: 'a@example.test', nextEmail: 'b@example.test', actorId }),
        () => service.acquireVerifiedApplicationIdentityClaim({ applicationId: appId }),
        () => service.releaseVerifiedApplicationClaim({ applicationId: appId, actorId })
    ];
    for (const operation of operations) await assert.rejects(operation(), { code: 'IDENTITY_SESSION_REQUIRED', status: 500 });
    assert.equal(state.operations.length, 0);
    assert.equal(state.claims.length, 0);
});

test('verified application claim correction release is owner-bound, audited, and uses the active session', async () => {
    const appId = id();
    const actorId = id();
    const session = activeSession();
    const application = {
        _id: appId, registrationNumber: 'REG-50', academicSession: 'Fall 2026', status: 'Rejected',
        identityVerifiedBy: id(), identityVerifiedAt: new Date(), identityVerificationDescription: 'Registrar archive checked.',
        identityVerificationState: 'verified'
    };
    const key = normalizeApplicationIdentitySessionKey(application.registrationNumber, application.academicSession);
    const harness = memoryHarness({ applications: [application] });
    harness.state.claims.push({
        _id: id(), kind: 'verified_application', normalizedValue: key, ownerType: 'hostel_application',
        ownerId: appId, createdBy: application.identityVerifiedBy, state: 'reserved'
    });
    const releasedAt = new Date('2026-12-06T12:00:00Z');
    const released = await harness.service.releaseVerifiedApplicationClaim({ applicationId: appId, actorId, releasedAt, session });
    assert.equal(released.state, 'released');
    assert.equal(released.releaseReason, 'verified_application_correction');
    assert.equal(released.releasedAt, releasedAt);
    assert.equal(String(released.releasedBy), String(actorId));
    assert.equal(String(released.ownerId), String(appId));
    const write = harness.state.operations.find((operation) => operation.method === 'findOneAndUpdate');
    assert.deepEqual(write.filter, {
        _id: released._id, kind: 'verified_application', normalizedValue: key,
        ownerType: 'hostel_application', ownerId: appId, state: 'reserved'
    });
    assert.equal(write.options.session, session);
    assert.ok(harness.state.sessions.includes(session));
});

test('registration key changes retain the previous key as an audited permanent alias', async () => {
    const studentId = id();
    const actorId = id();
    const { service, state } = memoryHarness({ students: [{ _id: studentId, registrationNumber: 'REG-OLD', registrationNumberKey: 'reg-old' }] });
    await service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'REG-OLD', session: activeSession() });
    const alias = await service.retainStudentRegistrationAlias({ studentId, previousRegistrationNumber: 'REG-OLD', actorId, session: activeSession() });
    assert.equal(alias.isRegistrationAlias, true);
    assert.equal(String(alias.aliasRecordedBy), String(actorId));
    assert.equal(alias.aliasReason, 'registration_number_change');
    state.students[0].registrationNumber = 'REG-NEW';
    state.students[0].registrationNumberKey = 'reg-new';
    const current = await service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'REG-NEW', session: activeSession() });
    assert.equal(current.isRegistrationAlias, false);
    assert.equal(state.claims.length, 2);
    assert.equal(state.claims.find((claim) => claim.normalizedValue === 'reg-old').state, 'reserved');
    await assert.rejects(service.retainStudentRegistrationAlias({ studentId, previousRegistrationNumber: 'NOT-HISTORIC', actorId, session: activeSession() }), { code: 'IDENTITY_CLAIM_MISSING' });
});

test('a Student may return to their own historical registration alias without releasing or transferring either key', async () => {
    const studentId = id();
    const actorId = id();
    const { service, state } = memoryHarness({ students: [{ _id: studentId, registrationNumber: 'REG-A', registrationNumberKey: 'reg-a' }] });
    await service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'REG-A', session: activeSession() });

    await service.retainStudentRegistrationAlias({ studentId, previousRegistrationNumber: 'REG-A', actorId, session: activeSession() });
    state.students[0].registrationNumber = 'REG-B';
    state.students[0].registrationNumberKey = 'reg-b';
    await service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'REG-B', session: activeSession() });

    await service.retainStudentRegistrationAlias({ studentId, previousRegistrationNumber: 'REG-B', actorId, session: activeSession() });
    state.students[0].registrationNumber = 'REG-A';
    state.students[0].registrationNumberKey = 'reg-a';
    const returned = await service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'REG-A', session: activeSession() });

    assert.equal(state.claims.length, 2);
    assert.equal(returned.state, 'reserved');
    assert.equal(returned.isRegistrationAlias, true, 'historical alias audit is retained when it becomes current again');
    assert.deepEqual(state.claims.map((claim) => [claim.normalizedValue, claim.state, String(claim.ownerId)]).sort(), [
        ['reg-a', 'reserved', String(studentId)], ['reg-b', 'reserved', String(studentId)]
    ]);
});

test('Student email claim permits only a verified linked Student User and preserves the shared owner', async () => {
    const studentId = id();
    const userId = id();
    const { service, state } = memoryHarness({
        students: [{ _id: studentId, email: 'person+room@example.test' }],
        users: [{ _id: userId, studentId, role: 'student', email: 'PERSON+ROOM@example.test', isActive: false }]
    });
    const claim = await service.acquireStudentEmailClaim({ studentId, email: 'person+room@example.test', session: activeSession() });
    assert.equal(claim.ownerType, 'student');
    assert.equal(String(claim.ownerId), String(studentId));
    assert.equal(String(claim.linkedUserId), String(userId));
    const attached = await service.attachStudentUserToEmailClaim({ studentId, userId, email: 'person+room@example.test', session: activeSession() });
    assert.equal(String(attached._id), String(claim._id));
    const unrelatedStudentId = id();
    const unrelatedUserId = id();
    state.users.push({ _id: unrelatedUserId, studentId: unrelatedStudentId, role: 'student', email: 'person+room@example.test' });
    await assert.rejects(service.attachStudentUserToEmailClaim({ studentId, userId: unrelatedUserId, email: 'person+room@example.test', session: activeSession() }), { code: 'IDENTITY_OWNERSHIP_CONFLICT', status: 409 });
    assert.equal(state.claims.length, 1);
});

test('login ownership verification accepts only the matching current claim owner and linked Student account', async () => {
    const studentId = id();
    const studentUserId = id();
    const independentUserId = id();
    const student = { _id: studentId, email: 'student@example.test', isArchived: false };
    const users = [
        { _id: studentUserId, studentId, role: 'student', email: student.email },
        { _id: independentUserId, role: 'admin', email: 'admin@example.test' }
    ];
    const { service, state } = memoryHarness({ students: [student], users });
    state.claims.push(
        { _id: id(), kind: 'email', normalizedValue: 'student@example.test', ownerType: 'student', ownerId: studentId, linkedUserId: studentUserId, state: 'reserved' },
        { _id: id(), kind: 'email', normalizedValue: 'admin@example.test', ownerType: 'user', ownerId: independentUserId, state: 'reserved' }
    );
    assert.equal(await service.verifyLoginEmailOwnership({ email: ' STUDENT@example.test ', user: users[0] }), true);
    assert.equal(await service.verifyLoginEmailOwnership({ email: 'admin@example.test', user: users[1] }), true);
    await assert.rejects(service.verifyLoginEmailOwnership({ email: 'student@example.test', user: { ...users[0], _id: independentUserId } }), { code: 'IDENTITY_OWNERSHIP_CONFLICT' });
    await assert.rejects(service.verifyLoginEmailOwnership({ email: 'admin@example.test', user: { ...users[1], studentId } }), { code: 'IDENTITY_OWNERSHIP_CONFLICT' });
});

test('independent User claims reject linked Students and duplicate-key races become generic conflicts', async () => {
    const userA = id();
    const userB = id();
    const studentId = id();
    const independent = memoryHarness({ users: [{ _id: userA, email: 'staff@example.test' }, { _id: userB, email: 'staff@example.test' }] });
    await independent.service.acquireIndependentUserEmailClaim({ userId: userA, email: 'staff@example.test', session: activeSession() });
    await assert.rejects(independent.service.acquireIndependentUserEmailClaim({ userId: userB, email: 'staff@example.test', session: activeSession() }), { code: 'IDENTITY_OWNERSHIP_CONFLICT', status: 409 });

    const linked = memoryHarness({ users: [{ _id: userA, studentId, email: 'student@example.test' }] });
    await assert.rejects(linked.service.acquireIndependentUserEmailClaim({ userId: userA, email: 'student@example.test', session: activeSession() }), { code: 'IDENTITY_CLAIM_INCONSISTENT' });

    const sameOwner = memoryHarness({ users: [{ _id: userA, email: 'first@example.test' }] });
    await sameOwner.service.acquireIndependentUserEmailClaim({ userId: userA, email: 'first@example.test', session: activeSession() });
    sameOwner.state.users[0].email = 'second@example.test';
    await assert.rejects(sameOwner.service.acquireIndependentUserEmailClaim({ userId: userA, email: 'second@example.test', session: activeSession() }), { code: 'IDENTITY_OWNERSHIP_CONFLICT', status: 409 });
    assert.equal(sameOwner.state.claims.length, 1);

    const racing = memoryHarness({ students: [{ _id: studentId, registrationNumber: 'REG-9', registrationNumberKey: 'reg-9' }], duplicateOnCreate: true });
    await assert.rejects(racing.service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'REG-9', session: activeSession() }), { code: 'IDENTITY_OWNERSHIP_CONFLICT', status: 409 });
    assert.equal(typeof independent.service.releaseEmailClaim, 'undefined');
});

test('email availability preflight requires a caller transaction and rejects any retained owner claim', async () => {
    const userId = id();
    const available = memoryHarness({ users: [{ _id: userId, email: 'staff@example.test' }] });
    await assert.rejects(available.service.assertEmailAvailable({ email: 'staff@example.test' }), { code: 'IDENTITY_SESSION_REQUIRED' });
    assert.equal(await available.service.assertEmailAvailable({ email: 'new@example.test', session: activeSession() }), true);
    await available.service.acquireIndependentUserEmailClaim({ userId, email: 'staff@example.test', session: activeSession() });
    await assert.rejects(available.service.assertEmailAvailable({ email: 'STAFF@example.test', session: activeSession() }), {
        code: 'IDENTITY_OWNERSHIP_CONFLICT', status: 409
    });
});

test('database and transaction failures receive a distinct sanitized domain error', async () => {
    const studentId = id();
    const failure = new Error('private database diagnostic');
    const service = createIdentityClaimService({
        IdentityClaimModel: {},
        StudentModel: { findById() { throw failure; } },
        UserModel: {},
        ApplicationModel: {},
        assertIdentityReady: () => true
    });
    await assert.rejects(
        service.acquireStudentRegistrationClaim({ studentId, registrationNumber: 'REG-FAIL', session: activeSession() }),
        (error) => error.code === 'IDENTITY_DATABASE_FAILURE' && error.status === 500
            && !error.message.includes('private database diagnostic') && !Object.hasOwn(error, 'cause')
    );
});

test('email replacement releases only the prior claim with audit metadata and keeps its history', async () => {
    const studentId = id();
    const actorId = id();
    const { service, state } = memoryHarness({ students: [{ _id: studentId, email: 'old@example.test', isArchived: false }] });
    await service.acquireStudentEmailClaim({ studentId, email: 'old@example.test', session: activeSession() });
    const replacement = await service.replaceEmailClaim({ ownerType: 'student', ownerId: studentId, currentEmail: 'old@example.test', nextEmail: 'new+alias@example.test', actorId, session: activeSession() });
    assert.equal(replacement.normalizedValue, 'new+alias@example.test');
    assert.equal(state.claims.length, 2);
    const old = state.claims.find((claim) => claim.normalizedValue === 'old@example.test');
    assert.equal(old.state, 'released');
    assert.equal(old.releaseReason, 'authorized_email_change');
    assert.equal(String(old.releasedBy), String(actorId));
    assert.ok(old.releasedAt instanceof Date);
});

test('verified application claims require recorded institutional verification and remain owner-specific', async () => {
    const appId = id();
    const actorId = id();
    const { service, state } = memoryHarness({ applications: [{
        _id: appId, registrationNumber: ' ＲＥＧ-1 ', academicSession: ' fAlL   2026 ', status: 'Rejected',
        identityVerifiedBy: actorId, identityVerifiedAt: new Date(), identityVerificationDescription: 'Registrar record checked.', identityVerificationState: 'verified'
    }] });
    const claim = await service.acquireVerifiedApplicationIdentityClaim({ applicationId: appId, session: activeSession() });
    assert.equal(claim.normalizedValue, '["reg-1","fall 2026"]');
    assert.equal(String(claim.ownerId), String(appId));
    assert.equal(String(claim.createdBy), String(actorId));
    assert.equal(String((await service.validateVerifiedApplicationClaimOwnership({ applicationId: appId, session: activeSession() }))._id), String(claim._id));
    state.applications[0].status = 'Pending';
    await assert.rejects(service.acquireVerifiedApplicationIdentityClaim({ applicationId: appId, session: activeSession() }), { code: 'IDENTITY_CLAIM_INCONSISTENT', status: 409 });
});

test('retryable MongoDB transaction conflicts remain identifiable to the caller transaction', async () => {
    const appId = id();
    const actorId = id();
    const racing = memoryHarness({
        applications: [{
            _id: appId, registrationNumber: 'REG-RACE', academicSession: 'Fall 2026', status: 'Under Review',
            identityVerifiedBy: actorId, identityVerifiedAt: new Date(),
            identityVerificationDescription: 'Registrar record checked.', identityVerificationState: 'verified'
        }],
        writeConflictOnCreate: true
    });

    await assert.rejects(
        racing.service.acquireVerifiedApplicationIdentityClaim({ applicationId: appId, session: activeSession() }),
        (error) => error === racing.writeConflict && error.code === 112 && error.codeName === 'WriteConflict'
    );
});
