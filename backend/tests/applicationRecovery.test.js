const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const mongoose = require('mongoose');

const { createApplicationController } = require('../controllers/applicationController');
const { createApplicationRecoveryController } = require('../controllers/applicationRecoveryController');
const { createApplicationRouter } = require('../routes/applicationRoutes');
const { requireRole } = require('../middleware/authMiddleware');
const { createRateLimiter } = require('../middleware/securityMiddleware');
const {
    createApplicationCredentials,
    verifyApplicationAccessSecret
} = require('../utils/applicationCredentials');

const id = () => new mongoose.Types.ObjectId();
const responseHarness = () => ({
    statusCode: 200,
    headers: {},
    body: undefined,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
});

const verification = (overrides = {}) => ({
    identityVerification: {
        confirmed: true,
        applicantMatchConfirmed: true,
        evidenceDescription: 'Matched claimant to a university registrar record.',
        ...overrides
    }
});

const makeApplication = (overrides = {}) => ({
    _id: id(),
    applicationReference: `HMA-${'B'.repeat(32)}`,
    accessSecretHash: createApplicationCredentials().accessSecretHash,
    applicantName: 'Example Applicant',
    registrationNumber: 'REG-2026-001',
    email: 'applicant@example.test',
    phone: '0300 1234567',
    department: 'Computer Science',
    academicSession: 'Fall 2026',
    status: 'Under Review',
    submittedAt: new Date('2026-12-01T00:00:00Z'),
    reviewedBy: id(),
    reviewedAt: new Date('2026-12-02T00:00:00Z'),
    reviewNotes: [{ authorId: id(), text: 'Prior review remains intact.', createdAt: new Date('2026-12-02T01:00:00Z') }],
    decidedBy: null,
    decidedAt: null,
    rejectionReason: null,
    studentId: null,
    identityVerifiedBy: id(),
    identityVerifiedAt: new Date('2026-12-03T00:00:00Z'),
    identityVerificationDescription: 'Earlier review checked a registrar record.',
    credentialRecoveredBy: null,
    credentialRecoveredAt: null,
    credentialRecoveryDescription: null,
    ...overrides
});

const makeHarness = ({ application = makeApplication(), activityError = false, transactionError, uncertainCommit = false, credentialsFactory = createApplicationCredentials, snapshotBarrier } = {}) => {
    const state = {
        application: { ...application },
        activities: [],
        activityAttempts: [],
        sessions: [],
        reads: [],
        updateCalls: [],
        selected: [],
        activityError
    };

    const ApplicationModel = {
        findById(value) {
            state.reads.push(value);
            const query = {
                select(fields) { state.selected.push(fields); return query; },
                lean: async () => {
                    const copy = { ...state.application };
                    if (snapshotBarrier) await snapshotBarrier();
                    return String(copy._id) === String(value) ? copy : null;
                }
            };
            return query;
        },
        async findOneAndUpdate(filter, update, options) {
            state.updateCalls.push({ filter, update, options });
            if (String(state.application._id) !== String(filter._id)
                || state.application.accessSecretHash !== filter.accessSecretHash) return null;
            Object.assign(state.application, update.$set);
            return { ...state.application };
        },
        findOne(filter) {
            const query = {
                select() { return query; },
                lean: async () => state.application.applicationReference === filter.applicationReference
                    ? { ...state.application } : null
            };
            return query;
        }
    };

    const activityLogger = async (text, tone, options) => {
        state.activityAttempts.push({ text, tone, ...options });
        state.activities.push({ text, tone, ...options });
        if (activityError) throw new Error('Required activity write failed.');
    };
    let transactionTail = Promise.resolve();
    const transaction = async (work) => {
        const previous = transactionTail;
        let unlock;
        transactionTail = new Promise((resolve) => { unlock = resolve; });
        await previous;
        const session = { id: id() };
        state.sessions.push(session);
        if (transactionError) {
            unlock();
            throw transactionError;
        }
        const before = { ...state.application };
        const activitiesBefore = [...state.activities];
        try {
            const result = await work(session);
            if (uncertainCommit) {
                const error = new Error('Commit result could not be confirmed.');
                error.codeName = 'UnknownTransactionCommitResult';
                throw error;
            }
            return result;
        } catch (error) {
            if (!uncertainCommit) {
                state.application = before;
                state.activities = activitiesBefore;
            }
            throw error;
        } finally {
            unlock();
        }
    };

    const actor = { _id: id(), name: 'Admin Operator', role: 'admin' };
    const controller = createApplicationRecoveryController({
        ApplicationModel, activityLogger, transaction, credentialsFactory,
        now: () => new Date('2026-12-07T08:00:00Z')
    });
    return { state, actor, controller, ApplicationModel };
};

const recover = async (harness, body = verification(), role = 'admin', applicationId = String(harness.state.application._id)) => {
    const response = responseHarness();
    await harness.controller.recoverAccess({
        user: { ...harness.actor, role }, params: { id: applicationId }, body
    }, response);
    return response;
};

test('Admin recovery rotates only the access hash, preserves application lifecycle, logs the event, and returns the secret once', async () => {
    const harness = makeHarness();
    const before = { ...harness.state.application };
    const response = await recover(harness);

    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['Cache-Control'], 'no-store');
    assert.equal(response.body.applicationReference, before.applicationReference);
    assert.match(response.body.accessSecret, /^hmsa_v1\.[A-Za-z\d_-]{43}$/);
    assert.equal(harness.state.selected[0], '+accessSecretHash');
    assert.notEqual(harness.state.application.accessSecretHash, before.accessSecretHash);
    assert.equal(verifyApplicationAccessSecret(response.body.accessSecret, harness.state.application.accessSecretHash), true);
    assert.equal(verifyApplicationAccessSecret('hmsa_v1.' + 'A'.repeat(43), harness.state.application.accessSecretHash), false);
    for (const field of ['applicationReference', 'applicantName', 'registrationNumber', 'email', 'phone', 'department', 'academicSession', 'status', 'submittedAt', 'reviewedBy', 'reviewedAt', 'reviewNotes', 'decidedBy', 'decidedAt', 'rejectionReason', 'studentId', 'identityVerifiedBy', 'identityVerifiedAt', 'identityVerificationDescription']) {
        assert.deepEqual(harness.state.application[field], before[field], field);
    }
    assert.equal(String(harness.state.application.credentialRecoveredBy), String(harness.actor._id));
    assert.equal(harness.state.application.credentialRecoveredAt.toISOString(), '2026-12-07T08:00:00.000Z');
    assert.equal(harness.state.application.credentialRecoveryDescription, verification().identityVerification.evidenceDescription);
    assert.equal(harness.state.updateCalls[0].filter.accessSecretHash, before.accessSecretHash);
    assert.equal(harness.state.updateCalls[0].options.session, harness.state.sessions[0]);
    assert.equal(harness.state.activities.length, 1);
    assert.equal(harness.state.activities[0].action, 'application.access.recover');
    assert.equal(harness.state.activities[0].resourceId, String(before._id));
    assert.equal(harness.state.activities[0].actor._id, harness.actor._id);
    assert.equal(harness.state.activities[0].session, harness.state.sessions[0]);
    assert.equal(harness.state.activities[0].verificationDescription, verification().identityVerification.evidenceDescription);
    assert.doesNotMatch(JSON.stringify(harness.state.activities), /hmsa_v1\.|sha256:/i);
    assert.equal(Object.hasOwn(harness.state.activities[0], 'accessSecret'), false);
    assert.equal(Object.hasOwn(harness.state.activities[0], 'accessSecretHash'), false);
});

test('recovered credential works through applicant tracking while the previous credential no longer works', async () => {
    const old = createApplicationCredentials();
    const application = makeApplication({ accessSecretHash: old.accessSecretHash });
    const harness = makeHarness({ application });
    const recovery = await recover(harness);
    const tracker = createApplicationController({ ApplicationModel: harness.ApplicationModel });

    const oldResponse = responseHarness();
    await tracker.track({ body: { applicationReference: application.applicationReference, accessSecret: old.accessSecret } }, oldResponse);
    const newResponse = responseHarness();
    await tracker.track({ body: { applicationReference: application.applicationReference, accessSecret: recovery.body.accessSecret } }, newResponse);
    assert.equal(oldResponse.statusCode, 401);
    assert.equal(newResponse.statusCode, 200);
    assert.equal(newResponse.body.data.applicationReference, application.applicationReference);
    assert.equal(Object.hasOwn(newResponse.body.data, 'credentialRecoveryDescription'), false);
});

test('every non-Admin role and applicant capability is denied; Admin authorization is rechecked by controller', async () => {
    const deniedRoles = ['warden', 'office_staff', 'staff', 'student', 'security_staff', 'university_management', 'applicant'];
    const harness = makeHarness();
    for (const role of deniedRoles) {
        const response = await recover(harness, verification(), role);
        assert.equal(response.statusCode, 403, role);
    }
    assert.equal(harness.state.updateCalls.length, 0);
    assert.equal(harness.state.activities.length, 0);
    assert.equal(harness.state.sessions.length, 0);
    assert.equal((await recover(harness, verification(), 'admin')).statusCode, 200);
});

test('invalid identifier, missing application, and malformed or forged confirmation fail before rotation', async () => {
    const harness = makeHarness();
    assert.equal((await recover(harness, verification(), 'admin', 'not-an-object-id')).statusCode, 400);
    const beforeReads = harness.state.reads.length;
    assert.equal(beforeReads, 0);
    const badBodies = [
        {}, { identityVerification: { confirmed: false, applicantMatchConfirmed: true, evidenceDescription: 'Record checked.' } },
        { identityVerification: { confirmed: true, applicantMatchConfirmed: false, evidenceDescription: 'Record checked.' } },
        { identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription: '' } },
        { identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription: 'ab' } },
        { identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription: 'Registrar record applicant@example.test verified.' } },
        { identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription: `Registrar record ${'1'.repeat(7)} verified.` } },
        { identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription: 'Registrar record 0300 123 4567 checked.' } },
        { identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription: 'Registrar record checked.', actor: 'forged' } },
        { ...verification(), actor: String(id()) },
        { ...verification(), role: 'admin' },
        { ...verification(), recoveredAt: new Date().toISOString() }
    ];
    for (const body of badBodies) assert.equal((await recover(harness, body)).statusCode, 400);
    assert.equal(harness.state.reads.length, beforeReads);
    assert.equal(harness.state.updateCalls.length, 0);

    const missing = makeHarness();
    missing.state.application = null;
    const missingId = id();
    const originalFindById = missing.ApplicationModel.findById;
    missing.ApplicationModel.findById = () => ({ select() { return this; }, lean: async () => null });
    const missingResponse = await recover(missing, verification(), 'admin', String(missingId));
    assert.equal(missingResponse.statusCode, 404);
    missing.ApplicationModel.findById = originalFindById;
    assert.equal(missing.state.updateCalls.length, 0);
});

test('recovery works for terminal applications without reopening or changing Student linkage', async () => {
    const application = makeApplication({
        status: 'Rejected', decidedBy: id(), decidedAt: new Date('2026-12-04T00:00:00Z'),
        rejectionReason: 'Eligibility requirements were not met.', studentId: id()
    });
    const harness = makeHarness({ application });
    const response = await recover(harness);
    assert.equal(response.statusCode, 200);
    assert.equal(harness.state.application.status, 'Rejected');
    assert.equal(harness.state.application.rejectionReason, application.rejectionReason);
    assert.equal(String(harness.state.application.studentId), String(application.studentId));
    assert.equal(String(harness.state.application.decidedBy), String(application.decidedBy));
    assert.equal(harness.state.application.decidedAt.toISOString(), application.decidedAt.toISOString());
});

test('concurrent recovery requests using one credential version produce one success and one safe conflict', async () => {
    let arrivals = 0;
    let release;
    const bothRead = new Promise((resolve) => { release = resolve; });
    const harness = makeHarness({ snapshotBarrier: async () => {
        arrivals += 1;
        if (arrivals === 2) release();
        await bothRead;
    } });
    const outcomes = await Promise.all([recover(harness), recover(harness)]);
    assert.deepEqual(outcomes.map((response) => response.statusCode).sort(), [200, 409]);
    assert.equal(harness.state.activities.length, 1);
    assert.equal(harness.state.updateCalls.length, 2);
    assert.ok(harness.state.updateCalls.every((call) => call.filter.accessSecretHash === harness.state.updateCalls[0].filter.accessSecretHash));
    assert.equal(outcomes.filter((response) => Object.hasOwn(response.body, 'accessSecret')).length, 1);
});

test('required Activity failure rolls back hash and recovery metadata without disclosing a secret', async () => {
    const harness = makeHarness({ activityError: true });
    const before = { ...harness.state.application };
    const response = await recover(harness);
    assert.equal(response.statusCode, 500);
    assert.equal(Object.hasOwn(response.body, 'accessSecret'), false);
    assert.deepEqual(harness.state.application, before);
    assert.equal(harness.state.activities.length, 0);
    assert.equal(harness.state.updateCalls[0].options.session, harness.state.activityAttempts[0].session);
});

test('transaction unavailability and uncertain commit never disclose a credential and give safe retry guidance', async () => {
    const unavailable = makeHarness({ transactionError: Object.assign(new Error('unsupported'), { code: 20 }) });
    const unavailableResponse = await recover(unavailable);
    assert.equal(unavailableResponse.statusCode, 503);
    assert.equal(Object.hasOwn(unavailableResponse.body, 'accessSecret'), false);
    assert.equal(unavailable.state.activities.length, 0);

    const credentials = createApplicationCredentials();
    const uncertain = makeHarness({ uncertainCommit: true, credentialsFactory: () => credentials });
    const uncertainResponse = await recover(uncertain);
    assert.equal(uncertainResponse.statusCode, 503);
    assert.equal(Object.hasOwn(uncertainResponse.body, 'accessSecret'), false);
    assert.match(uncertainResponse.body.message, /outcome could not be confirmed/i);
    assert.match(uncertainResponse.body.message, /independently verify.*fresh recovery/i);
    assert.equal(uncertain.state.application.accessSecretHash, credentials.accessSecretHash);
    assert.equal(uncertain.state.activities.length, 1);
});

test('access-secret hash collisions are retried only a bounded number of times', async () => {
    let calls = 0;
    const application = makeApplication();
    const collision = Object.assign(new Error('duplicate key'), { code: 11000, keyPattern: { accessSecretHash: 1 } });
    const harness = makeHarness({ application, credentialsFactory: () => { calls += 1; return createApplicationCredentials(); } });
    harness.ApplicationModel.findOneAndUpdate = async () => { throw collision; };
    const response = await recover(harness);
    assert.equal(calls, 3);
    assert.equal(response.statusCode, 503);
    assert.equal(Object.hasOwn(response.body, 'accessSecret'), false);
    assert.equal(harness.state.activities.length, 0);
});

test('inconsistent generated secret and hash are rejected without rotation or logging', async () => {
    const harness = makeHarness({ credentialsFactory: () => ({
        ...createApplicationCredentials(), accessSecretHash: 'sha256:' + '0'.repeat(64)
    }) });
    const before = { ...harness.state.application };
    const response = await recover(harness);
    assert.equal(response.statusCode, 503);
    assert.equal(Object.hasOwn(response.body, 'accessSecret'), false);
    assert.deepEqual(harness.state.application, before);
    assert.equal(harness.state.sessions.length, 0);
    assert.equal(harness.state.activities.length, 0);
});

const listen = (app) => new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
});

test('recovery route is feature- and index-gated, requires Admin authentication, and has its own rate limit', async (t) => {
    let recoveryCalls = 0;
    let indexChecks = 0;
    const recoveryController = { recoverAccess: (_req, res) => { recoveryCalls += 1; res.status(200).json({ success: true }); } };
    const authenticate = (req, res, next) => {
        const role = req.headers['x-test-role'];
        if (!role) return res.status(401).json({ success: false });
        req.user = { _id: id(), role };
        return next();
    };
    const app = express();
    app.use(express.json());
    app.use('/api/applications', createApplicationRouter({
        featureEnabled: true,
        assertIdentityReady: () => true,
        verifyIndexes: async () => { indexChecks += 1; return true; },
        controller: { submit: (_req, res) => res.sendStatus(201), track: (_req, res) => res.sendStatus(200) },
        reviewController: { getQueue: (_req, res) => res.sendStatus(200), getApplication: (_req, res) => res.sendStatus(200), review: (_req, res) => res.sendStatus(200), decision: (_req, res) => res.sendStatus(200), correctVerification: (_req, res) => res.sendStatus(200) },
        recoveryController,
        authenticate,
        roleGuard: requireRole,
        recoveryLimiter: createRateLimiter({ windowMs: 60_000, max: 1, message: 'Recovery throttled.' })
    }));
    const server = await listen(app);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}/api/applications/${id()}/recover-access`;
    const unauthenticated = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ applicationReference: 'HMA-' + 'C'.repeat(32), accessSecret: createApplicationCredentials().accessSecret }) });
    assert.equal(unauthenticated.status, 401);
    for (const role of ['warden', 'office_staff', 'staff', 'student', 'security_staff', 'university_management', 'applicant']) {
        const denied = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-role': role }, body: JSON.stringify(verification()) });
        assert.equal(denied.status, 403, role);
    }
    assert.equal(recoveryCalls, 0);
    const first = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-role': 'admin' }, body: JSON.stringify(verification()) });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    const throttled = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-role': 'admin' }, body: JSON.stringify(verification()) });
    assert.equal(throttled.status, 429);
    assert.equal(recoveryCalls, 1);
    assert.equal(indexChecks, 1);
});

test('recovery remains disabled behind the existing default-off application feature gate', async (t) => {
    const app = express();
    app.use('/api/applications', createApplicationRouter({
        featureEnabled: false,
        recoveryController: { recoverAccess: (_req, res) => res.sendStatus(200) }
    }));
    const server = await listen(app);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/applications/${id()}/recover-access`, { method: 'POST' });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
});
