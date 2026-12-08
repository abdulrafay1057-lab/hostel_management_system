const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const mongoose = require('mongoose');

const { createApplicationReviewController, parsePagination } = require('../controllers/applicationReviewController');
const { createApplicationRouter } = require('../routes/applicationRoutes');
const { requireRole } = require('../middleware/authMiddleware');
const { normalizeInstitutionalAcademicSession } = require('../utils/applicationValidation');
const { normalizeEmailKey, normalizeRegistrationNumberKey, normalizeApplicationIdentitySessionKey } = require('../utils/canonicalIdentity');

const id = () => new mongoose.Types.ObjectId();
const responseHarness = () => ({
    statusCode: 200,
    headers: {},
    body: undefined,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
});

const baseApplication = (overrides = {}) => ({
    _id: id(),
    applicationReference: `HMA-${'A'.repeat(32)}`,
    accessSecretHash: 'sha256:private',
    applicantName: 'Example Applicant',
    registrationNumber: 'REG-2026',
    email: 'applicant@example.test',
    phone: '0300 1234567',
    department: 'Computer Science',
    academicSession: 'Fall 2026',
    academicSessionKey: 'fall 2026',
    status: 'Pending',
    submittedAt: new Date('2026-12-01T00:00:00Z'),
    reviewedBy: null,
    reviewedAt: null,
    reviewNotes: [],
    decidedBy: null,
    decidedAt: null,
    rejectionReason: null,
    studentId: null,
    identityVerifiedBy: null,
    identityVerifiedAt: null,
    identityVerificationDescription: null,
    identityVerificationState: 'unverified',
    identityVerificationHistory: [],
    ...overrides
});

const verifiedApplication = (overrides = {}) => baseApplication({
    status: 'Under Review',
    reviewedBy: id(),
    reviewedAt: new Date('2026-12-02T00:00:00Z'),
    identityVerifiedBy: id(),
    identityVerifiedAt: new Date('2026-12-03T00:00:00Z'),
    identityVerificationDescription: 'University registrar record checked.',
    identityVerificationState: 'verified',
    identityVerificationHistory: [{ eventType: 'verified', actorId: id(), occurredAt: new Date('2026-12-03T00:00:00Z'), evidenceDescription: 'University registrar record checked.', correctionReason: null, previousVerifierId: null, previousVerifiedAt: null }],
    ...overrides
});

const copyRecord = (record) => ({ ...record, reviewNotes: [...(record.reviewNotes || [])], identityVerificationHistory: [...(record.identityVerificationHistory || [])] });

const makeHarness = ({ applications = [baseApplication()], students = [], users = [], activityError = false, studentSaveError, transactionError, uncertainCommit = false, retryOnce = false, conditionalWriteConflict = false } = {}) => {
    const state = {
        applications: applications.map(copyRecord),
        students: students.map((student) => ({ ...student })),
        users: users.map((user) => ({ ...user })),
        claims: applications.filter((app) => app.identityVerificationState === 'verified').map((app) => ({
            _id: id(), kind: 'verified_application',
            normalizedValue: normalizeApplicationIdentitySessionKey(app.registrationNumber, app.academicSession),
            ownerType: 'hostel_application', ownerId: app._id, state: 'reserved', createdBy: app.identityVerifiedBy
        })),
        activities: [],
        findCalls: [],
        queueQueryCount: 0,
        updateCalls: [],
        studentFindCalls: 0,
        userFindCalls: 0,
        sessions: [],
        claimSessions: [],
        transactionAttempts: 0
    };

    const applicationMatches = (record, filter) => {
        if (String(record._id) !== String(filter._id) || record.status !== filter.status) return false;
        if (Object.hasOwn(filter, 'identityVerifiedAt')) {
            if (filter.identityVerifiedAt === null && record.identityVerifiedAt) return false;
            if (filter.identityVerifiedAt?.$ne === null && !record.identityVerifiedAt) return false;
        }
        if (Object.hasOwn(filter, 'identityVerificationState')) {
            const expected = filter.identityVerificationState;
            if (expected && typeof expected === 'object' && expected.$in) {
                if (!expected.$in.includes(record.identityVerificationState || null)) return false;
            } else if ((record.identityVerificationState || 'unverified') !== expected) return false;
        }
        for (const field of ['identityVerifiedBy', 'studentId']) {
            if (Object.hasOwn(filter, field)) {
                const expected = filter[field];
                if (expected === null && record[field]) return false;
                if (expected?.$ne === null && !record[field]) return false;
                if (expected && typeof expected !== 'object' && String(record[field]) !== String(expected)) return false;
            }
        }
        if (filter.$expr && record.reviewNotes.length >= 20) return false;
        return true;
    };

    const ApplicationModel = {
        countDocuments(filter) { state.queueQueryCount += 1; return Promise.resolve(state.applications.filter((app) => Object.entries(filter).every(([key, value]) => app[key] === value)).length); },
        find(filter) {
            state.queueQueryCount += 1;
            const query = { select() { return query; }, sort(sort) { state.sort = sort; return query; }, skip(skip) { state.skip = skip; return query; }, limit(limit) { state.limit = limit; return query; }, lean: async () => state.applications.filter((app) => Object.entries(filter).every(([key, value]) => app[key] === value)).slice(state.skip || 0, (state.skip || 0) + (state.limit || 100)).map(copyRecord) };
            return query;
        },
        findById(value) {
            state.findCalls.push(value);
            const query = {
                select() { return query; },
                session: async (session) => { state.readSession = session; return state.applications.find((app) => String(app._id) === String(value)) || null; },
                lean: async () => state.applications.find((app) => String(app._id) === String(value)) || null
            };
            return query;
        },
        async findOneAndUpdate(filter, update, options) {
            state.updateCalls.push({ filter, update, options });
            if (conditionalWriteConflict) return null;
            const index = state.applications.findIndex((app) => applicationMatches(app, filter));
            if (index < 0) return null;
            const next = copyRecord(state.applications[index]);
            Object.assign(next, update.$set || {});
            if (update.$push?.reviewNotes) next.reviewNotes.push(update.$push.reviewNotes);
            if (update.$push?.identityVerificationHistory) next.identityVerificationHistory.push(update.$push.identityVerificationHistory);
            state.applications[index] = next;
            return copyRecord(next);
        }
    };

    class FakeStudent {
        constructor(fields) { Object.assign(this, fields, { _id: id() }); }
        async save({ session }) {
            state.studentSaveSession = session;
            if (studentSaveError) throw studentSaveError;
            state.students.push({ ...this });
        }
    }
    FakeStudent.find = () => {
        state.studentFindCalls += 1;
        const query = { select() { return query; }, session(session) { state.studentReadSession = session; return query; }, lean: async () => state.students.map((student) => ({ ...student })) };
        return query;
    };
    FakeStudent.findById = (studentId) => ({
        session: async (session) => {
            state.studentReadSession = session;
            return state.students.find((student) => String(student._id) === String(studentId)) || null;
        }
    });

    const UserModel = {
        findOne(filter) {
            return { session: async (session) => {
                state.userReadSession = session;
                return state.users.find((user) => String(user.studentId) === String(filter.studentId)
                    && (!filter.role || user.role === filter.role)) || null;
            } };
        },
        find(filter) {
            state.userFindCalls += 1;
            const matches = (user) => filter.email
                ? user.email === filter.email
                : filter.$or
                    ? filter.$or.some((condition) => condition.email ? user.email === condition.email : String(user.studentId) === String(condition.studentId))
                    : true;
            const query = { select() { return query; }, session(session) { state.userReadSession = session; return query; }, lean: async () => state.users.filter(matches) };
            return query;
        }
    };

    const activityLogger = async (text, tone, options) => {
        state.activities.push({ text, tone, ...options });
        if (activityError) throw new Error('Activity write failed.');
    };

    const claims = {
        async acquireVerifiedApplicationIdentityClaim({ applicationId, session }) {
            const application = state.applications.find((app) => String(app._id) === String(applicationId));
            const key = normalizeApplicationIdentitySessionKey(application.registrationNumber, application.academicSession);
            const existing = state.claims.find((claim) => claim.kind === 'verified_application' && claim.normalizedValue === key && claim.state === 'reserved');
            if (existing && String(existing.ownerId) !== String(applicationId)) throw Object.assign(new Error('identity conflict'), { status: 409, code: 'IDENTITY_OWNERSHIP_CONFLICT' });
            if (existing) return existing;
            const claim = { _id: id(), kind: 'verified_application', normalizedValue: key, ownerType: 'hostel_application', ownerId: applicationId, createdBy: application.identityVerifiedBy, state: 'reserved', session };
            state.claims.push(claim);
            state.claimSessions.push(session);
            return claim;
        },
        async validateVerifiedApplicationClaimOwnership({ applicationId, session }) {
            const application = state.applications.find((app) => String(app._id) === String(applicationId));
            const key = normalizeApplicationIdentitySessionKey(application.registrationNumber, application.academicSession);
            const claim = state.claims.find((item) => item.kind === 'verified_application' && item.normalizedValue === key && item.state === 'reserved');
            if (!claim || String(claim.ownerId) !== String(applicationId)) throw Object.assign(new Error('missing or inconsistent claim'), { status: 409, code: 'IDENTITY_CLAIM_MISSING' });
            state.claimSessions.push(session);
            return claim;
        },
        async releaseVerifiedApplicationClaim({ applicationId, actorId, releasedAt, session }) {
            const application = state.applications.find((app) => String(app._id) === String(applicationId));
            const key = normalizeApplicationIdentitySessionKey(application.registrationNumber, application.academicSession);
            const claim = state.claims.find((item) => item.kind === 'verified_application' && item.normalizedValue === key && item.state === 'reserved');
            if (!claim || String(claim.ownerId) !== String(applicationId)) throw Object.assign(new Error('missing or inconsistent claim'), { status: 409, code: 'IDENTITY_CLAIM_MISSING' });
            Object.assign(claim, { state: 'released', releasedAt, releasedBy: actorId, releaseReason: 'verified_application_correction' });
            state.claimSessions.push(session);
            return claim;
        },
        async acquireStudentRegistrationClaim({ studentId, registrationNumber, session }) {
            const key = normalizeRegistrationNumberKey(registrationNumber);
            const conflict = state.students.some((student) => String(student._id) !== String(studentId)
                && normalizeRegistrationNumberKey(student.registrationNumber) === key)
                || state.claims.some((claim) => claim.kind === 'registration' && claim.key === key && String(claim.ownerId) !== String(studentId));
            if (conflict) throw Object.assign(new Error('identity conflict'), { status: 409 });
            const claim = { _id: id(), kind: 'registration', key, ownerId: studentId, session };
            state.claims.push(claim);
            return claim;
        },
        async acquireStudentEmailClaim({ studentId, email, session }) {
            const key = normalizeEmailKey(email);
            const conflict = state.students.some((student) => String(student._id) !== String(studentId)
                && normalizeEmailKey(student.email) === key)
                || state.users.some((user) => normalizeEmailKey(user.email) === key && String(user.studentId) !== String(studentId))
                || state.claims.some((claim) => claim.kind === 'email' && claim.key === key && String(claim.ownerId) !== String(studentId));
            if (conflict) throw Object.assign(new Error('identity conflict'), { status: 409 });
            const claim = { _id: id(), kind: 'email', key, ownerId: studentId, session };
            state.claims.push(claim);
            return claim;
        },
        async validateRegistrationOwnership({ registrationNumber, studentId }) {
            const key = normalizeRegistrationNumberKey(registrationNumber);
            if (!state.claims.some((claim) => claim.kind === 'registration' && claim.key === key && String(claim.ownerId) === String(studentId))) {
                throw Object.assign(new Error('missing claim'), { status: 409 });
            }
        },
        async validateEmailOwnership({ email, ownerId, linkedUserId }) {
            const key = normalizeEmailKey(email);
            const claim = state.claims.find((item) => item.kind === 'email' && item.key === key && String(item.ownerId) === String(ownerId));
            if (!claim) throw Object.assign(new Error('missing claim'), { status: 409 });
            if (linkedUserId && String(linkedUserId) !== String(claim.linkedUserId)) {
                throw Object.assign(new Error('link mismatch'), { status: 409 });
            }
            if (linkedUserId === null && claim.linkedUserId) throw Object.assign(new Error('unexpected link'), { status: 409 });
        }
    };

    const transaction = async (work) => {
        const session = { id: id() };
        state.sessions.push(session);
        if (transactionError) throw transactionError;
        const before = {
            applications: state.applications.map(copyRecord),
            students: state.students.map((student) => ({ ...student })),
            claims: state.claims.map((claim) => ({ ...claim })),
            activities: [...state.activities]
        };
        try {
            const result = await work(session);
            state.transactionAttempts += 1;
            if (retryOnce && state.transactionAttempts === 1) {
                state.applications = before.applications;
                state.students = before.students;
                state.claims = before.claims;
                state.activities = before.activities;
                state.transactionAttempts += 1;
                return await work(session);
            }
            if (uncertainCommit) {
                const error = new Error('Commit outcome could not be confirmed.');
                error.codeName = 'UnknownTransactionCommitResult';
                throw error;
            }
            return result;
        } catch (error) {
            if (uncertainCommit && error.codeName === 'UnknownTransactionCommitResult') throw error;
            state.applications = before.applications;
            state.students = before.students;
            state.claims = before.claims;
            state.activities = before.activities;
            throw error;
        }
    };

    const controller = createApplicationReviewController({
        ApplicationModel,
        StudentModel: FakeStudent,
        UserModel,
        activityLogger,
        transaction,
        claims,
        assertIdentityReady: () => true,
        now: () => new Date('2026-12-06T12:00:00Z')
    });
    return { state, controller, FakeStudent, claims };
};

const reviewer = (role = 'admin', overrides = {}) => ({ _id: id(), role, name: 'Reviewer Example', ...overrides });

const addStudentClaims = (harness, student, user) => {
    harness.state.claims.push(
        { _id: id(), kind: 'registration', key: normalizeRegistrationNumberKey(student.registrationNumber), ownerId: student._id },
        { _id: id(), kind: 'email', key: normalizeEmailKey(student.email), ownerId: student._id, ...(user ? { linkedUserId: user._id } : {}) }
    );
};

test('academic sessions normalize Fall/Spring case and whitespace and reject ambiguous formats', () => {
    assert.equal(normalizeInstitutionalAcademicSession(' fAlL   2026 '), 'Fall 2026');
    assert.equal(normalizeInstitutionalAcademicSession('SPRING 2027'), 'Spring 2027');
    for (const value of ['Summer 2027', 'AY 2026-27', '2026-2027', 'Fall 26', 'Fall 0000', 'Fall 2026/2027']) {
        assert.throws(() => normalizeInstitutionalAcademicSession(value), { status: 400 }, value);
    }
    assert.deepEqual(parsePagination({}), { page: 1, limit: 25, skip: 0 });
    assert.equal(parsePagination({ page: '1e2' }), null);
    assert.equal(parsePagination({ limit: '101' }), null);
});

test('review queue applies bounded pagination, allowlisted filters, deterministic ordering, and reviewer-only projection', async () => {
    const applications = Array.from({ length: 12 }, () => baseApplication());
    const { state, controller } = makeHarness({ applications });
    const response = responseHarness();
    await controller.getQueue({ user: reviewer('warden'), query: { page: '2', limit: '10', status: 'Pending', academicSession: ' fALL   2026 ' } }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(state.sort, { submittedAt: -1, _id: -1 });
    assert.equal(state.skip, 10);
    assert.equal(state.limit, 10);
    assert.equal(response.body.data.length, 2);
    assert.equal(Object.hasOwn(response.body.data[0], 'accessSecretHash'), false);
    const invalid = responseHarness();
    const callsBeforeInvalidFilter = state.queueQueryCount;
    await controller.getQueue({ user: reviewer(), query: { status: { $ne: 'Rejected' } } }, invalid);
    assert.equal(invalid.statusCode, 400);
    assert.equal(state.queueQueryCount, callsBeforeInvalidFilter);
});

test('review detail validates IDs before database access and omits credential fields', async () => {
    const { state, controller } = makeHarness();
    const malformed = responseHarness();
    await controller.getApplication({ user: reviewer(), params: { id: 'not-an-object-id' } }, malformed);
    assert.equal(malformed.statusCode, 400);
    assert.equal(state.findCalls.length, 0);
    const missing = responseHarness();
    await controller.getApplication({ user: reviewer(), params: { id: id().toString() } }, missing);
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.headers['Cache-Control'], 'no-store');
});

test('Pending application moves to Under Review once and preserves its first reviewer and timestamp', async () => {
    const application = baseApplication();
    const { state, controller } = makeHarness({ applications: [application] });
    const actor = reviewer('office_staff');
    const response = responseHarness();
    await controller.review({ user: actor, params: { id: String(application._id) }, body: { status: 'Under Review', note: 'Eligibility details checked.' } }, response);
    assert.equal(response.statusCode, 200);
    const saved = state.applications[0];
    assert.equal(saved.status, 'Under Review');
    assert.equal(String(saved.reviewedBy), String(actor._id));
    assert.equal(saved.reviewedAt.toISOString(), '2026-12-06T12:00:00.000Z');
    assert.equal(saved.reviewNotes.length, 1);
    assert.equal(String(saved.reviewNotes[0].authorId), String(actor._id));
    assert.equal(saved.reviewNotes[0].createdAt.toISOString(), saved.reviewedAt.toISOString());
    assert.equal(state.activities.length, 2);
    assert.ok(state.activities.every((event) => event.required && event.session === state.sessions[0]));
    assert.equal(state.updateCalls[0].options.runValidators, true);

    const second = responseHarness();
    const otherActor = reviewer('admin');
    await controller.review({ user: otherActor, params: { id: String(application._id) }, body: { note: 'Second review note.' } }, second);
    assert.equal(second.statusCode, 200);
    assert.equal(String(state.applications[0].reviewedBy), String(actor._id));
    assert.equal(state.applications[0].reviewNotes.length, 2);
    assert.equal(String(state.applications[0].reviewNotes[1].authorId), String(otherActor._id));
    const updateCount = state.updateCalls.length;
    const noOp = responseHarness();
    await controller.review({ user: otherActor, params: { id: String(application._id) }, body: { status: 'Under Review' } }, noOp);
    assert.equal(noOp.statusCode, 409);
    assert.equal(state.updateCalls.length, updateCount);
});

test('review notes are capped without dropping history and concurrent writes use an atomic bounded filter', async () => {
    const notes = Array.from({ length: 20 }, (_, index) => ({ authorId: id(), text: `Note ${index}`, createdAt: new Date() }));
    const application = baseApplication({ status: 'Under Review', reviewedBy: id(), reviewedAt: new Date(), reviewNotes: notes });
    const { state, controller } = makeHarness({ applications: [application] });
    const response = responseHarness();
    await controller.review({ user: reviewer(), params: { id: String(application._id) }, body: { note: 'Must not replace notes.' } }, response);
    assert.equal(response.statusCode, 409);
    assert.equal(state.applications[0].reviewNotes.length, 20);
    assert.equal(state.applications[0].reviewNotes[0].text, 'Note 0');
    assert.deepEqual(state.updateCalls[0].filter.$expr, { $lt: [{ $size: { $ifNull: ['$reviewNotes', []] } }, 20] });
    assert.equal(state.activities.length, 0);
});

test('identity verification requires explicit confirmation and non-sensitive evidence and is immutable once recorded', async () => {
    const application = baseApplication({ status: 'Under Review', reviewedBy: id(), reviewedAt: new Date() });
    const { state, controller } = makeHarness({ applications: [application] });
    const actor = reviewer('warden');
    const invalid = responseHarness();
    await controller.review({ user: actor, params: { id: String(application._id) }, body: { identityVerification: { confirmed: false, evidenceDescription: 'Record checked.' } } }, invalid);
    assert.equal(invalid.statusCode, 400);
    assert.equal(state.updateCalls.length, 0);
    const pii = responseHarness();
    await controller.review({ user: actor, params: { id: String(application._id) }, body: { identityVerification: { confirmed: true, evidenceDescription: 'Student phone 03001234567 checked.' } } }, pii);
    assert.equal(pii.statusCode, 400);
    const response = responseHarness();
    await controller.review({ user: actor, params: { id: String(application._id) }, body: { identityVerification: { confirmed: true, evidenceDescription: 'University registrar record checked.' } } }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(String(state.applications[0].identityVerifiedBy), String(actor._id));
    assert.equal(state.applications[0].identityVerifiedAt.toISOString(), '2026-12-06T12:00:00.000Z');
    assert.equal(state.applications[0].identityVerificationDescription, 'University registrar record checked.');
    assert.equal(state.updateCalls[0].filter.identityVerifiedAt, null);
    assert.deepEqual(state.updateCalls[0].filter.identityVerificationState, { $in: [null, 'unverified'] });
    assert.equal(state.updateCalls[0].options.session, state.sessions[0]);
    assert.equal(state.activities[0].session, state.sessions[0]);
    const again = responseHarness();
    await controller.review({ user: reviewer(), params: { id: String(application._id) }, body: { identityVerification: { confirmed: true, evidenceDescription: 'Another check.' } } }, again);
    assert.equal(again.statusCode, 200, 'same-owner repeat verification is an idempotent success');
    assert.equal(state.applications[0].identityVerificationDescription, 'University registrar record checked.');
    assert.equal(state.applications[0].identityVerificationHistory.length, 1);
    assert.equal(state.claims.filter((claim) => claim.kind === 'verified_application' && claim.state === 'reserved').length, 1);
    assert.equal(state.activities.length, 2, 'verification and reservation each create a required Activity event');
});

test('Admin, Warden, and Office Staff may verify; other roles cannot reserve application identity', async () => {
    for (const role of ['admin', 'warden', 'office_staff']) {
        const application = baseApplication({ status: 'Under Review', reviewedBy: id(), reviewedAt: new Date() });
        const harness = makeHarness({ applications: [application] });
        const response = responseHarness();
        await harness.controller.review({ user: reviewer(role), params: { id: String(application._id) }, body: {
            identityVerification: { confirmed: true, evidenceDescription: 'Registrar archive checked.' }
        } }, response);
        assert.equal(response.statusCode, 200, role);
        const claim = harness.state.claims.find((item) => item.kind === 'verified_application');
        assert.equal(String(claim.ownerId), String(application._id));
        assert.equal(claim.state, 'reserved');
        assert.ok(harness.state.claimSessions.every((session) => session === harness.state.sessions[0]));
        assert.ok(harness.state.activities.every((event) => event.session === harness.state.sessions[0]));
    }
    for (const role of ['staff', 'student', 'security_staff', 'university_management']) {
        const application = baseApplication({ status: 'Under Review', reviewedBy: id(), reviewedAt: new Date() });
        const harness = makeHarness({ applications: [application] });
        const response = responseHarness();
        await harness.controller.review({ user: reviewer(role), params: { id: String(application._id) }, body: {
            identityVerification: { confirmed: true, evidenceDescription: 'Registrar archive checked.' }
        } }, response);
        assert.equal(response.statusCode, 403, role);
        assert.equal(harness.state.claims.length, 0);
        assert.equal(harness.state.activities.length, 0);
    }
});

test('transient callback retry leaves one verified claim, one history event, and only committed Activity', async () => {
    const application = baseApplication({ status: 'Under Review', reviewedBy: id(), reviewedAt: new Date() });
    const harness = makeHarness({ applications: [application], retryOnce: true });
    const response = responseHarness();
    await harness.controller.review({ user: reviewer('admin'), params: { id: String(application._id) }, body: {
        identityVerification: { confirmed: true, evidenceDescription: 'Registrar archive checked.' }
    } }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(harness.state.transactionAttempts, 2);
    assert.equal(harness.state.updateCalls.length, 2);
    assert.equal(harness.state.applications[0].identityVerificationHistory.length, 1);
    assert.equal(harness.state.claims.filter((claim) => claim.kind === 'verified_application' && claim.state === 'reserved').length, 1);
    assert.equal(harness.state.activities.length, 2);
    assert.ok(harness.state.activities.every((event) => event.required && event.session === harness.state.sessions[0]));
});

test('conditional verification and correction conflicts do not leave partial claim or application changes', async () => {
    const unverified = baseApplication({ status: 'Under Review', reviewedBy: id(), reviewedAt: new Date() });
    const verification = makeHarness({ applications: [unverified], conditionalWriteConflict: true });
    const verificationResponse = responseHarness();
    await verification.controller.review({ user: reviewer(), params: { id: String(unverified._id) }, body: {
        identityVerification: { confirmed: true, evidenceDescription: 'Registrar archive checked.' }
    } }, verificationResponse);
    assert.equal(verificationResponse.statusCode, 409);
    assert.equal(verification.state.applications[0].identityVerificationState, 'unverified');
    assert.equal(verification.state.claims.length, 0);
    assert.equal(verification.state.activities.length, 0);

    const alreadyVerified = verifiedApplication();
    const correction = makeHarness({ applications: [alreadyVerified], conditionalWriteConflict: true });
    const correctionResponse = responseHarness();
    await correction.controller.correctVerification({ user: reviewer('admin'), params: { id: String(alreadyVerified._id) }, body: correctionBody() }, correctionResponse);
    assert.equal(correctionResponse.statusCode, 409);
    assert.equal(correction.state.applications[0].identityVerificationState, 'verified');
    assert.equal(correction.state.applications[0].identityVerificationHistory.length, 1);
    assert.equal(correction.state.claims[0].state, 'reserved');
    assert.equal(correction.state.activities.length, 0);
});

test('verified identity conflict preserves both applications and the existing owner without disclosure', async () => {
    const verified = verifiedApplication({ registrationNumber: 'REG-CONFLICT', academicSession: 'Fall 2026' });
    const pendingConflict = baseApplication({ status: 'Under Review', reviewedBy: id(), reviewedAt: new Date(), registrationNumber: 'reg-conflict' });
    const harness = makeHarness({ applications: [verified, pendingConflict] });
    const existingClaim = { ...harness.state.claims[0] };
    const response = responseHarness();
    await harness.controller.review({ user: reviewer('office_staff'), params: { id: String(pendingConflict._id) }, body: {
        identityVerification: { confirmed: true, evidenceDescription: 'Separate registrar archive checked.' }
    } }, response);
    assert.equal(response.statusCode, 409);
    assert.equal(response.body.code, 'VERIFIED_IDENTITY_CONFLICT');
    assert.doesNotMatch(JSON.stringify(response.body), new RegExp(String(verified._id)));
    assert.equal(harness.state.applications[0].identityVerificationState, 'verified');
    assert.equal(harness.state.applications[1].identityVerificationState, 'unverified');
    assert.equal(harness.state.applications[1].status, 'Under Review');
    assert.equal(harness.state.claims.length, 1);
    assert.deepEqual(harness.state.claims[0], existingClaim);
    assert.equal(harness.state.activities.length, 0);
});

test('review endpoint rejects forged status decisions, actors, timestamps, and student/housing fields', async () => {
    const application = baseApplication();
    const { state, controller } = makeHarness({ applications: [application] });
    for (const body of [
        { status: 'Approved' }, { status: 'Rejected' }, { reviewedBy: id().toString() }, { reviewedAt: new Date().toISOString() },
        { studentId: id().toString() }, { bedId: id().toString() }, { role: 'admin' }, { identityVerifiedBy: id().toString() }
    ]) {
        const response = responseHarness();
        await controller.review({ user: reviewer(), params: { id: String(application._id) }, body }, response);
        assert.equal(response.statusCode, 400);
    }
    assert.equal(state.updateCalls.length, 0);
});

test('review Activity failure rolls back status, notes, and verification together', async () => {
    const application = baseApplication();
    const { state, controller } = makeHarness({ applications: [application], activityError: true });
    const response = responseHarness();
    await controller.review({ user: reviewer(), params: { id: String(application._id) }, body: { status: 'Under Review', note: 'Check completed.' } }, response);
    assert.equal(response.statusCode, 500);
    assert.equal(state.applications[0].status, 'Pending');
    assert.equal(state.applications[0].reviewNotes.length, 0);
    assert.equal(state.activities.length, 0);

    const underReview = baseApplication({ status: 'Under Review', reviewedBy: id(), reviewedAt: new Date() });
    const verificationHarness = makeHarness({ applications: [underReview], activityError: true });
    const verificationResponse = responseHarness();
    await verificationHarness.controller.review({
        user: reviewer(), params: { id: String(underReview._id) },
        body: { identityVerification: { confirmed: true, evidenceDescription: 'Registrar record checked.' } }
    }, verificationResponse);
    assert.equal(verificationResponse.statusCode, 500);
    assert.equal(verificationHarness.state.applications[0].identityVerifiedAt, null);
    assert.equal(verificationHarness.state.applications[0].identityVerifiedBy, null);
    assert.equal(verificationHarness.state.applications[0].identityVerificationDescription, null);
    assert.equal(verificationHarness.state.activities.length, 0);
    assert.equal(verificationHarness.state.claims.length, 0, 'failed required Activity rolls back the newly acquired verified claim');
});

test('legacy Under Review applications without stored state remain verifiable and full history fails closed', async () => {
    const legacy = baseApplication({ status: 'Under Review', reviewedBy: id(), reviewedAt: new Date() });
    delete legacy.identityVerificationState;
    delete legacy.identityVerificationHistory;
    const harness = makeHarness({ applications: [legacy] });
    const response = responseHarness();
    await harness.controller.review({ user: reviewer('warden'), params: { id: String(legacy._id) }, body: {
        identityVerification: { confirmed: true, evidenceDescription: 'Registrar archive checked.' }
    } }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(harness.state.updateCalls[0].filter.identityVerificationState, { $in: [null, 'unverified'] });

    const full = baseApplication({
        status: 'Under Review', reviewedBy: id(), reviewedAt: new Date(),
        identityVerificationHistory: Array.from({ length: 50 }, () => ({ eventType: 'corrected', actorId: id(), occurredAt: new Date(), evidenceDescription: 'Registrar archive checked.' }))
    });
    const fullHarness = makeHarness({ applications: [full] });
    const fullResponse = responseHarness();
    await fullHarness.controller.review({ user: reviewer(), params: { id: String(full._id) }, body: {
        identityVerification: { confirmed: true, evidenceDescription: 'Registrar archive checked.' }
    } }, fullResponse);
    assert.equal(fullResponse.statusCode, 409);
    assert.equal(fullHarness.state.applications[0].identityVerificationHistory.length, 50);
    assert.equal(fullHarness.state.claims.length, 0);
});

test('Office Staff cannot decide; Pending decisions and approval without verification are rejected', async () => {
    const pending = baseApplication();
    const review = verifiedApplication({ status: 'Under Review', identityVerifiedBy: null, identityVerifiedAt: null, identityVerificationDescription: null });
    const { state, controller } = makeHarness({ applications: [pending, review] });
    const officeDenied = responseHarness();
    await controller.decision({ user: reviewer('office_staff'), params: { id: String(pending._id) }, body: { decision: 'reject', rejectionReason: 'Not eligible.' } }, officeDenied);
    assert.equal(officeDenied.statusCode, 403);
    const pendingDecision = responseHarness();
    await controller.decision({ user: reviewer(), params: { id: String(pending._id) }, body: { decision: 'reject', rejectionReason: 'Not eligible.' } }, pendingDecision);
    assert.equal(pendingDecision.statusCode, 409);
    const unverified = responseHarness();
    await controller.decision({ user: reviewer(), params: { id: String(review._id) }, body: { decision: 'approve' } }, unverified);
    assert.equal(unverified.statusCode, 409);
    assert.equal(state.students.length, 0);
    assert.equal(state.activities.length, 0);
});

test('valid rejection is terminal, stores bounded applicant reason, and creates no Student or account', async () => {
    const application = baseApplication({ status: 'Under Review', reviewedBy: id(), reviewedAt: new Date() });
    const { state, controller } = makeHarness({ applications: [application] });
    const response = responseHarness();
    const actor = reviewer('warden');
    await controller.decision({ user: actor, params: { id: String(application._id) }, body: { decision: 'reject', rejectionReason: 'Application does not meet the published eligibility requirements.' } }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(state.applications[0].status, 'Rejected');
    assert.equal(state.applications[0].rejectionReason, 'Application does not meet the published eligibility requirements.');
    assert.equal(String(state.applications[0].decidedBy), String(actor._id));
    assert.equal(state.students.length, 0);
    assert.equal(state.userFindCalls, 0);
    assert.equal(state.activities.length, 1);
    assert.equal(state.claims.some((claim) => claim.kind === 'verified_application'), false);
});

test('verified rejection retains its claim; approval fails closed when its claim is missing', async () => {
    const rejected = verifiedApplication();
    const harness = makeHarness({ applications: [rejected] });
    const response = responseHarness();
    await harness.controller.decision({ user: reviewer('warden'), params: { id: String(rejected._id) }, body: {
        decision: 'reject', rejectionReason: 'Eligibility requirements were not met.'
    } }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(harness.state.applications[0].status, 'Rejected');
    assert.equal(harness.state.claims[0].state, 'reserved');
    assert.equal(String(harness.state.claims[0].ownerId), String(rejected._id));

    const missingApp = verifiedApplication();
    const missing = makeHarness({ applications: [missingApp] });
    missing.state.claims.length = 0;
    const missingResponse = responseHarness();
    await missing.controller.decision({ user: reviewer(), params: { id: String(missingApp._id) }, body: { decision: 'approve' } }, missingResponse);
    assert.equal(missingResponse.statusCode, 409);
    assert.equal(missing.state.applications[0].status, 'Under Review');
    assert.equal(missing.state.students.length, 0);
});

const correctionBody = () => ({
    confirmedPreviousVerificationErroneous: true,
    correctionReason: 'The source record was attributed to the wrong application.',
    freshEvidenceDescription: 'Independent registrar archive rechecked.'
});

test('Admin correction releases only its claim and preserves Under Review history and lifecycle', async () => {
    const application = verifiedApplication();
    const harness = makeHarness({ applications: [application] });
    const actor = reviewer('admin');
    const response = responseHarness();
    await harness.controller.correctVerification({ user: actor, params: { id: String(application._id) }, body: correctionBody() }, response);
    assert.equal(response.statusCode, 200);
    const saved = harness.state.applications[0];
    assert.equal(saved.status, 'Under Review');
    assert.equal(saved.identityVerificationState, 'corrected');
    assert.equal(saved.identityVerifiedBy, null);
    assert.equal(saved.identityVerifiedAt, null);
    assert.equal(saved.identityVerificationDescription, null);
    assert.equal(saved.identityVerificationHistory.length, 2);
    assert.equal(saved.identityVerificationHistory[0].eventType, 'verified');
    assert.equal(saved.identityVerificationHistory[1].eventType, 'corrected');
    assert.equal(String(saved.identityVerificationHistory[1].actorId), String(actor._id));
    assert.equal(harness.state.claims[0].state, 'released');
    assert.equal(harness.state.claims[0].releaseReason, 'verified_application_correction');
    assert.equal(String(harness.state.claims[0].releasedBy), String(actor._id));
    assert.equal(harness.state.activities.length, 2);
    assert.ok(harness.state.activities.every((event) => event.required && event.session === harness.state.sessions[0]));
    assert.ok(harness.state.claimSessions.every((session) => session === harness.state.sessions[0]));
});

test('Rejected correction preserves terminal decision, original verifier, rejection and Student link', async () => {
    const application = verifiedApplication({ status: 'Rejected', decidedBy: id(), decidedAt: new Date(), rejectionReason: 'Original decision.', studentId: id() });
    const harness = makeHarness({ applications: [application] });
    const before = { decidedBy: application.decidedBy, decidedAt: application.decidedAt, studentId: application.studentId, verifier: application.identityVerifiedBy, verifiedAt: application.identityVerifiedAt };
    const response = responseHarness();
    await harness.controller.correctVerification({ user: reviewer('admin'), params: { id: String(application._id) }, body: correctionBody() }, response);
    assert.equal(response.statusCode, 200);
    const saved = harness.state.applications[0];
    assert.equal(saved.status, 'Rejected');
    assert.equal(saved.identityVerificationState, 'corrected');
    assert.equal(saved.identityVerifiedBy, before.verifier);
    assert.equal(saved.identityVerifiedAt, before.verifiedAt);
    assert.equal(saved.decidedBy, before.decidedBy);
    assert.equal(saved.decidedAt, before.decidedAt);
    assert.equal(saved.studentId, before.studentId);
    assert.equal(saved.rejectionReason, 'Original decision.');
    assert.equal(saved.identityVerificationHistory.length, 2);
    assert.equal(harness.state.claims[0].state, 'released');
});

test('correction is Admin-only, strictly validated, and fails closed for Approved or mismatched claims', async () => {
    const application = verifiedApplication();
    const harness = makeHarness({ applications: [application] });
    for (const role of ['warden', 'office_staff', 'staff', 'student']) {
        const response = responseHarness();
        await harness.controller.correctVerification({ user: reviewer(role), params: { id: String(application._id) }, body: correctionBody() }, response);
        assert.equal(response.statusCode, 403, role);
    }
    for (const body of [
        { ...correctionBody(), additional: 'forbidden' },
        { ...correctionBody(), confirmedPreviousVerificationErroneous: false },
        { ...correctionBody(), freshEvidenceDescription: 'person@example.test' }
    ]) {
        const response = responseHarness();
        await harness.controller.correctVerification({ user: reviewer('admin'), params: { id: String(application._id) }, body }, response);
        assert.equal(response.statusCode, 400);
    }
    assert.equal(harness.state.sessions.length, 0);

    const approved = verifiedApplication({ status: 'Approved', decidedBy: id(), decidedAt: new Date(), studentId: id() });
    const approvedHarness = makeHarness({ applications: [approved] });
    const approvedResponse = responseHarness();
    await approvedHarness.controller.correctVerification({ user: reviewer('admin'), params: { id: String(approved._id) }, body: correctionBody() }, approvedResponse);
    assert.equal(approvedResponse.statusCode, 409);
    assert.equal(approvedHarness.state.applications[0].status, 'Approved');
    assert.equal(approvedHarness.state.claims[0].state, 'reserved');
    assert.equal(approvedHarness.state.activities.length, 0);

    const other = verifiedApplication({ registrationNumber: application.registrationNumber, academicSession: application.academicSession });
    const mismatch = makeHarness({ applications: [application, other] });
    mismatch.state.claims[0].ownerId = other._id;
    const mismatchResponse = responseHarness();
    await mismatch.controller.correctVerification({ user: reviewer('admin'), params: { id: String(application._id) }, body: correctionBody() }, mismatchResponse);
    assert.equal(mismatchResponse.statusCode, 409);
    assert.equal(mismatch.state.applications[0].identityVerificationState, 'verified');
    assert.equal(mismatch.state.claims[0].state, 'reserved');
});

test('required correction Activity failure rolls back verification and claim release', async () => {
    const application = verifiedApplication();
    const harness = makeHarness({ applications: [application], activityError: true });
    const response = responseHarness();
    await harness.controller.correctVerification({ user: reviewer('admin'), params: { id: String(application._id) }, body: correctionBody() }, response);
    assert.equal(response.statusCode, 500);
    assert.equal(harness.state.applications[0].identityVerificationState, 'verified');
    assert.equal(harness.state.applications[0].identityVerificationHistory.length, 1);
    assert.equal(harness.state.claims[0].state, 'reserved');
    assert.equal(harness.state.activities.length, 0);
});

test('verified approval creates an unassigned Student and links it without creating a User or housing records', async () => {
    const application = verifiedApplication();
    const { state, controller } = makeHarness({ applications: [application] });
    const response = responseHarness();
    const actor = reviewer('admin');
    await controller.decision({ user: actor, params: { id: String(application._id) }, body: { decision: 'approve' } }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(state.students.length, 1);
    assert.equal(state.students[0].name, application.applicantName);
    assert.equal(state.students[0].registrationNumber, application.registrationNumber);
    assert.equal(state.students[0].email, application.email);
    assert.equal(state.students[0].roomNumber, null);
    assert.equal(state.students[0].isArchived, false);
    assert.equal(state.applications[0].status, 'Approved');
    assert.equal(String(state.applications[0].studentId), String(state.students[0]._id));
    assert.equal(String(state.applications[0].decidedBy), String(actor._id));
    assert.equal(state.studentSaveSession, state.sessions[0]);
    assert.equal(state.studentReadSession, undefined, 'new Student claims do not require a collection-wide identity scan');
    assert.equal(state.userReadSession, undefined);
    assert.equal(state.userFindCalls, 0, 'new Student claims are indexed identity writes and do not scan accounts');
    assert.equal(state.claims.length, 3);
    assert.equal(state.activities.length, 4, 'approval test begins with an already-verified fixture and covers decision-time events');
    assert.ok(state.activities.every((event) => event.required && event.session === state.sessions[0]));
    assert.equal(state.activities.some((event) => /application\.approve/.test(event.action)), true);
    assert.equal(state.activities.some((event) => event.action === 'student.create'), true);
    assert.equal(state.activities.some((event) => event.action === 'identity.registration.claim'), true);
    assert.equal(state.activities.some((event) => event.action === 'identity.email.claim'), true);
    assert.equal(Object.hasOwn(response.body.data, 'accessSecretHash'), false);
    assert.equal(state.updateCalls[0].filter.status, 'Under Review');
    assert.equal(String(state.updateCalls[0].filter.identityVerifiedBy), String(application.identityVerifiedBy));
    assert.equal(state.updateCalls[0].filter.identityVerifiedAt, application.identityVerifiedAt);
    assert.equal(state.updateCalls[0].filter.studentId, null);
    assert.equal(state.updateCalls[0].options.session, state.sessions[0]);
    assert.equal(state.users.length, 0);
    const repeated = responseHarness();
    await controller.decision({ user: reviewer('warden'), params: { id: String(application._id) }, body: { decision: 'approve' } }, repeated);
    assert.equal(repeated.statusCode, 409);
    assert.equal(state.students.length, 1);
    assert.equal(state.activities.length, 4);
});

test('explicit existing Student link preserves its fields and permits only its already-linked Student account', async () => {
    const application = verifiedApplication();
    const studentId = id();
    const existing = {
        _id: studentId, name: application.applicantName, registrationNumber: application.registrationNumber,
        registrationNumberKey: normalizeRegistrationNumberKey(application.registrationNumber),
        email: application.email, phone: application.phone, department: application.department,
        roomNumber: 'H01-101', isArchived: false
    };
    const user = { _id: id(), email: application.email, role: 'student', studentId };
    const { state, controller } = makeHarness({ applications: [application], students: [existing], users: [user] });
    addStudentClaims({ state }, existing, user);
    const beforeStudent = { ...state.students[0] };
    const response = responseHarness();
    await controller.decision({ user: reviewer('warden'), params: { id: String(application._id) }, body: { decision: 'approve', studentId: String(studentId) } }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(state.students[0], beforeStudent);
    assert.equal(String(state.applications[0].studentId), String(studentId));
    assert.equal(state.activities.some((event) => event.action === 'application.student.link'), true);
});

test('existing linked User email conflicts block Student linking without silently changing the account', async () => {
    const application = verifiedApplication();
    const studentId = id();
    const existing = {
        _id: studentId, name: application.applicantName, registrationNumber: application.registrationNumber,
        email: application.email, phone: application.phone, department: application.department,
        roomNumber: null, isArchived: false
    };
    const user = { _id: id(), email: 'old-address@example.test', role: 'student', studentId };
    const { state, controller } = makeHarness({ applications: [application], students: [existing], users: [user] });
    const response = responseHarness();
    await controller.decision({ user: reviewer(), params: { id: String(application._id) }, body: { decision: 'approve', studentId: String(studentId) } }, response);
    assert.equal(response.statusCode, 409);
    assert.equal(state.applications[0].status, 'Under Review');
    assert.equal(state.users[0].email, 'old-address@example.test');
    assert.equal(state.students.length, 1);
});

test('archived or conflicting Student identities block approval without modifying existing records', async () => {
    const appA = verifiedApplication();
    const archivedId = id();
    const archived = { _id: archivedId, name: appA.applicantName, registrationNumber: appA.registrationNumber, email: appA.email, phone: appA.phone, department: appA.department, isArchived: true };
    const archivedHarness = makeHarness({ applications: [appA], students: [archived] });
    const archivedResponse = responseHarness();
    await archivedHarness.controller.decision({ user: reviewer(), params: { id: String(appA._id) }, body: { decision: 'approve', studentId: String(archivedId) } }, archivedResponse);
    assert.equal(archivedResponse.statusCode, 409);
    assert.equal(archivedHarness.state.applications[0].status, 'Under Review');
    assert.equal(archivedHarness.state.students[0].isArchived, true);

    const appB = verifiedApplication();
    const conflict = { _id: id(), registrationNumber: appB.registrationNumber.toLowerCase(), email: 'different@example.test', isArchived: false };
    const conflictHarness = makeHarness({ applications: [appB], students: [conflict] });
    const conflictResponse = responseHarness();
    await conflictHarness.controller.decision({ user: reviewer(), params: { id: String(appB._id) }, body: { decision: 'approve' } }, conflictResponse);
    assert.equal(conflictResponse.statusCode, 409);
    assert.equal(conflictHarness.state.students.length, 1);
    assert.equal(conflictHarness.state.applications[0].status, 'Under Review');

    const appC = verifiedApplication();
    const accountConflict = makeHarness({ applications: [appC], users: [{ _id: id(), email: appC.email, role: 'admin', studentId: null }] });
    const accountConflictResponse = responseHarness();
    await accountConflict.controller.decision({ user: reviewer(), params: { id: String(appC._id) }, body: { decision: 'approve' } }, accountConflictResponse);
    assert.equal(accountConflictResponse.statusCode, 409);
    assert.equal(accountConflict.state.students.length, 0);
    assert.equal(accountConflict.state.applications[0].status, 'Under Review');
});

test('Student creation failure and required Activity failure leave application and Student unmodified', async () => {
    const appA = verifiedApplication();
    const creationFailure = makeHarness({ applications: [appA], studentSaveError: Object.assign(new Error('duplicate'), { code: 11000 }) });
    const failedCreate = responseHarness();
    await creationFailure.controller.decision({ user: reviewer(), params: { id: String(appA._id) }, body: { decision: 'approve' } }, failedCreate);
    assert.equal(failedCreate.statusCode, 409);
    assert.equal(creationFailure.state.applications[0].status, 'Under Review');
    assert.equal(creationFailure.state.students.length, 0);

    const appB = verifiedApplication();
    const activityFailure = makeHarness({ applications: [appB], activityError: true });
    const failedActivity = responseHarness();
    await activityFailure.controller.decision({ user: reviewer(), params: { id: String(appB._id) }, body: { decision: 'approve' } }, failedActivity);
    assert.equal(failedActivity.statusCode, 500);
    assert.equal(activityFailure.state.applications[0].status, 'Under Review');
    assert.equal(activityFailure.state.students.length, 0);
    assert.equal(activityFailure.state.activities.length, 0);
});

test('transaction unavailability and uncertain commits are not reported as success; terminal decisions cannot reopen', async () => {
    const application = verifiedApplication();
    const unavailable = makeHarness({ applications: [application], transactionError: Object.assign(new Error('transactions are not supported'), { code: 20 }) });
    const unavailableResponse = responseHarness();
    await unavailable.controller.decision({ user: reviewer(), params: { id: String(application._id) }, body: { decision: 'approve' } }, unavailableResponse);
    assert.equal(unavailableResponse.statusCode, 503);
    assert.equal(unavailable.state.students.length, 0);

    const uncertainApp = verifiedApplication();
    const uncertain = makeHarness({ applications: [uncertainApp], uncertainCommit: true });
    const uncertainResponse = responseHarness();
    await uncertain.controller.decision({ user: reviewer(), params: { id: String(uncertainApp._id) }, body: { decision: 'approve' } }, uncertainResponse);
    assert.equal(uncertainResponse.statusCode, 500);
    assert.doesNotMatch(uncertainResponse.body.message, /committed|rolled back/i);
    assert.equal(uncertain.state.applications[0].status, 'Approved');
    assert.equal(uncertain.state.students.length, 1);

    const approved = baseApplication({ status: 'Approved', reviewedBy: id(), reviewedAt: new Date(), decidedBy: id(), decidedAt: new Date(), studentId: id(), identityVerifiedBy: id(), identityVerifiedAt: new Date(), identityVerificationDescription: 'Registrar record checked.' });
    const terminal = makeHarness({ applications: [approved] });
    const response = responseHarness();
    await terminal.controller.decision({ user: reviewer(), params: { id: String(approved._id) }, body: { decision: 'reject', rejectionReason: 'Reopen attempt.' } }, response);
    assert.equal(response.statusCode, 409);
    assert.equal(terminal.state.applications[0].status, 'Approved');
});

const listen = (app) => new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
});

test('actual role middleware limits the review queue and decisions to their approved roles', async (t) => {
    const { controller } = makeHarness();
    const authenticate = (req, res, next) => {
        if (!req.headers['x-test-role']) return res.status(401).json({ success: false });
        req.user = { _id: id(), role: req.headers['x-test-role'] };
        return next();
    };
    const app = express();
    app.use(express.json());
    const routeController = { ...controller, correctVerification: (_req, res) => res.sendStatus(204) };
    app.use('/api/applications', createApplicationRouter({
        featureEnabled: true,
        verifyIndexes: async () => true,
        assertIdentityReady: () => true,
        controller: { submit: (_req, res) => res.sendStatus(201), track: (_req, res) => res.sendStatus(200) },
        reviewController: routeController,
        authenticate,
        roleGuard: requireRole
    }));
    const server = await listen(app);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}/api/applications`;
    for (const role of ['admin', 'warden', 'office_staff']) {
        const response = await fetch(url, { headers: { 'x-test-role': role } });
        assert.equal(response.status, 200, role);
    }
    for (const role of ['staff', 'student', 'security_staff', 'university_management']) {
        const response = await fetch(url, { headers: { 'x-test-role': role } });
        assert.equal(response.status, 403, role);
        const detail = await fetch(`${url}/${id()}`, { headers: { 'x-test-role': role } });
        assert.equal(detail.status, 403, `${role} detail`);
        const review = await fetch(`${url}/${id()}/review`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-test-role': role }, body: JSON.stringify({ status: 'Under Review' })
        });
        assert.equal(review.status, 403, `${role} review`);
        const correction = await fetch(`${url}/${id()}/correct-verification`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-role': role }, body: JSON.stringify(correctionBody())
        });
        assert.equal(correction.status, 403, `${role} correction`);
    }
    const noAuth = await fetch(url);
    assert.equal(noAuth.status, 401);
    const officeDecision = await fetch(`${url}/${id()}/decision`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-role': 'office_staff' }, body: JSON.stringify({ decision: 'reject', rejectionReason: 'No.' })
    });
    assert.equal(officeDecision.status, 403);
    for (const role of ['warden', 'office_staff']) {
        const correction = await fetch(`${url}/${id()}/correct-verification`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-role': role }, body: JSON.stringify(correctionBody())
        });
        assert.equal(correction.status, 403, `${role} correction`);
    }
    const adminCorrection = await fetch(`${url}/${id()}/correct-verification`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-role': 'admin' }, body: JSON.stringify(correctionBody())
    });
    assert.equal(adminCorrection.status, 204);
});
