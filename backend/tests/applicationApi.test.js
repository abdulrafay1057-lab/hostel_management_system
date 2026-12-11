const assert = require('node:assert/strict');
const test = require('node:test');
const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');

const { createApplicationController } = require('../controllers/applicationController');
const { REQUIRED_APPLICATION_INDEXES, REQUIRED_VERIFIED_CLAIM_INDEXES, verifyApplicationIndexReadiness } = require('../config/applicationIndexReadiness');
const { createApplicationRouter } = require('../routes/applicationRoutes');
const { createRateLimiter } = require('../middleware/securityMiddleware');
const {
    createApplicationCredentials,
    hashApplicationAccessSecret
} = require('../utils/applicationCredentials');

const responseHarness = () => ({
    statusCode: 200,
    headers: {},
    body: undefined,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
});

const body = (overrides = {}) => ({
    applicantName: 'Example Applicant',
    registrationNumber: ' ＲＥＧ-1001 ',
    email: ' APPLICANT@EXAMPLE.TEST ',
    phone: ' 0300 000 0000 ',
    department: ' Computer Science ',
    academicSession: 'Spring 2027',
    ...overrides
});

const testSessionPolicy = Object.freeze({
    normalize(value) {
        if (!/^Spring 2027$/.test(value)) throw Object.assign(new Error('Academic session is not configured.'), { status: 400 });
        return value;
    }
});

const makeHarness = ({ saveError, activityError, transactionError, uncertainCommit = false, preferredHostel = true } = {}) => {
    const state = { records: [], staged: [], sessions: [], activity: [], queries: [], hostelQueries: [], academicSession: { _id: new mongoose.Types.ObjectId(), name: 'Spring 2027', status: 'Active', submissionFence: 0 } };
    class FakeApplication {
        constructor(values) { Object.assign(this, values, { _id: new mongoose.Types.ObjectId() }); }
        async save({ session }) {
            if (saveError) throw saveError;
            state.staged.push({ session, record: this });
        }
        static findOne(query) {
            state.queries.push(query);
            return {
                select(fields) {
                    state.selectedFields = fields;
                    return { lean: async () => state.records.find((item) => item.applicationReference === query.applicationReference) };
                }
            };
        }
    }
    const transaction = async (work) => {
        const session = { testId: crypto.randomUUID() };
        state.sessions.push(session);
        if (transactionError) throw transactionError;
        const stagedBefore = state.staged.length;
        const fenceBefore = state.academicSession?.submissionFence;
        try {
            const result = await work(session);
            const owned = state.staged.slice(stagedBefore).filter((item) => item.session === session).map((item) => item.record);
            if (uncertainCommit) {
                state.records.push(...owned);
                const error = new Error('Commit outcome could not be confirmed.');
                error.codeName = 'UnknownTransactionCommitResult';
                throw error;
            }
            state.records.push(...owned);
            return result;
        } catch (error) {
            if (error.code !== 11000 && !uncertainCommit) {
                state.staged = state.staged.slice(0, stagedBefore);
                if (state.academicSession) state.academicSession.submissionFence = fenceBefore;
            }
            throw error;
        }
    };
    const HostelModel = {
        findOne(query) {
            state.hostelQueries.push(query);
            return { session: async () => preferredHostel ? { _id: query._id } : null };
        }
    };
    const AcademicSessionModel = {
        async findOneAndUpdate(filter, update) {
            if (filter.status !== 'Active' || state.academicSession?.status !== 'Active') return null;
            state.academicSession.submissionFence += update.$inc.submissionFence;
            return state.academicSession;
        }
    };
    const activityLogger = async (text, tone, options) => {
        state.activity.push({ text, tone, ...options });
        if (activityError) throw new Error('Unable to record the related activity.');
    };
    const controller = createApplicationController({
        ApplicationModel: FakeApplication,
        HostelModel,
        AcademicSessionModel,
        activityLogger,
        transaction,
        academicSessionPolicy: testSessionPolicy
    });
    return { state, controller, AcademicSessionModel };
};

test('submission commits once and discloses the generated access secret only in its success response', async () => {
    const { state, controller } = makeHarness();
    const response = responseHarness();
    await controller.submit({ body: body() }, response);

    assert.equal(response.statusCode, 201);
    assert.equal(response.headers['Cache-Control'], 'no-store');
    assert.match(response.body.applicationReference, /^HMA-[A-F\d]{32}$/);
    assert.match(response.body.accessSecret, /^hmsa_v1\.[A-Za-z\d_-]{43}$/);
    assert.equal(response.body.status, 'Pending');
    assert.equal(Object.hasOwn(response.body, 'email'), false);
    assert.equal(state.records.length, 1);
    const saved = state.records[0];
    assert.equal(saved.registrationNumber, 'ＲＥＧ-1001');
    assert.equal(saved.registrationNumberKey, 'reg-1001');
    assert.equal(saved.academicSession, 'Spring 2027');
    assert.equal(String(saved.academicSessionId), String(state.academicSession._id));
    assert.equal(saved.accessSecretHash, hashApplicationAccessSecret(response.body.accessSecret));
    assert.equal(Object.hasOwn(saved, 'accessSecret'), false);
    assert.equal(state.activity.length, 1);
    assert.equal(state.activity[0].actorType, 'applicant');
    assert.equal(Object.hasOwn(state.activity[0], 'actorId'), false);
    assert.equal(state.activity[0].action, 'application.submit');
    assert.equal(state.activity[0].resourceId, saved.applicationReference);
    assert.equal(state.activity[0].session, state.sessions[0]);
    assert.doesNotMatch(JSON.stringify(state.activity), /applicant@example|0300 000|hmsa_v1|sha256:/i);
});

test('submission rejects unexpected fields before transaction work and remains closed without an approved session policy', async () => {
    const harness = makeHarness();
    const invalid = responseHarness();
    await harness.controller.submit({ body: body({ role: 'admin' }) }, invalid);
    assert.equal(invalid.statusCode, 400);
    assert.equal(harness.state.sessions.length, 0);

    const disabled = createApplicationController({
        ApplicationModel: class {},
        transaction: async () => { throw new Error('Must not run.'); },
        academicSessionPolicy: null
    });
    const response = responseHarness();
    await disabled.submit({ body: body() }, response);
    assert.equal(response.statusCode, 503);
    assert.match(response.body.message, /academic-session format is approved/);
});

test('submission requires and fences the Active session, rejecting conflicting client session names', async () => {
    const { state, controller } = makeHarness();
    state.academicSession.name = 'Spring 2026';
    const mismatch = responseHarness();
    await controller.submit({ body: body({ academicSession: 'Spring 2027' }) }, mismatch);
    assert.equal(mismatch.statusCode, 409);
    assert.equal(state.records.length, 0);
    assert.equal(state.academicSession.submissionFence, 0, 'a rejected transaction does not retain its session fence');

    state.academicSession.status = 'Closed';
    const absent = responseHarness();
    await controller.submit({ body: body() }, absent);
    assert.equal(absent.statusCode, 409);
    assert.match(absent.body.message, /No Active academic session/);
});

test('an explicitly injected academic-session policy maps aliases before the unique identity key is stored', async () => {
    const aliases = new Map([['AY 2026–27', 'Spring 2027'], ['Spring 2027', 'Spring 2027']]);
    const policy = { normalize: (value) => aliases.get(value) || (() => { throw Object.assign(new Error('Unknown session.'), { status: 400 }); })() };
    const records = [];
    const sessions = makeHarness();
    class FakeApplication {
        constructor(values) { Object.assign(this, values); }
        async save({ session }) { records.push({ record: this, session }); }
    }
    const aliasController = createApplicationController({
        ApplicationModel: FakeApplication,
        AcademicSessionModel: sessions.AcademicSessionModel,
        activityLogger: async () => {},
        transaction: async (work) => work({}),
        academicSessionPolicy: policy
    });
    const response = responseHarness();
    await aliasController.submit({ body: body({ academicSession: ' AY 2026–27 ' }) }, response);
    assert.equal(response.statusCode, 201);
    assert.equal(records[0].record.academicSession, 'Spring 2027');
    assert.equal(records[0].record.academicSessionKey, 'spring 2027');
});

test('inactive or missing preferred Hostels prevent all application and Activity writes', async () => {
    const { state, controller } = makeHarness({ preferredHostel: false });
    const response = responseHarness();
    await controller.submit({ body: body({ preferredHostelId: new mongoose.Types.ObjectId().toString() }) }, response);
    assert.equal(response.statusCode, 400);
    assert.equal(state.records.length, 0);
    assert.equal(state.activity.length, 0);
    assert.deepEqual(state.hostelQueries[0], {
        _id: new mongoose.Types.ObjectId(state.hostelQueries[0]._id), status: 'Active', archivedAt: null
    });
});

test('unverified submissions with the same canonical identity and academic session are both accepted without claim acquisition', async () => {
    const { state, controller } = makeHarness();
    const first = responseHarness();
    const second = responseHarness();
    await controller.submit({ body: body() }, first);
    await controller.submit({ body: body({
        applicantName: 'Different Applicant', registrationNumber: 'reg-1001', email: 'other@example.test',
        academicSession: 'Spring 2027'
    }) }, second);
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 201);
    assert.equal(state.records.length, 2);
    assert.equal(state.records[0].registrationNumberKey, state.records[1].registrationNumberKey);
    assert.equal(state.records[0].academicSessionKey, state.records[1].academicSessionKey);
    assert.equal(state.records.every((record) => record.identityVerificationState === undefined), true);
    assert.equal(state.activity.some((event) => event.action === 'identity.application.verify.claim'), false);
    assert.doesNotMatch(JSON.stringify([first.body, second.body]), /identity|reservation|other applicant/i);
});

test('reference collisions retry only a bounded number of times', async () => {
    const collision = Object.assign(new Error('duplicate key'), { code: 11000, keyPattern: { applicationReference: 1 } });
    let attempt = 0;
    const harness = makeHarness({ saveError: collision });
    const controller = createApplicationController({
        ApplicationModel: class { async save() { attempt += 1; if (attempt <= 2) throw collision; } },
        AcademicSessionModel: harness.AcademicSessionModel,
        transaction: async (work) => work({}),
        activityLogger: async () => {},
        academicSessionPolicy: testSessionPolicy
    });
    const response = responseHarness();
    await controller.submit({ body: body() }, response);
    assert.equal(attempt, 3);
    assert.equal(response.statusCode, 201);
    assert.match(response.body.accessSecret, /^hmsa_v1\.[A-Za-z\d_-]{43}$/);

    let boundedAttempts = 0;
    const boundedController = createApplicationController({
        ApplicationModel: class { async save() { boundedAttempts += 1; throw collision; } },
        AcademicSessionModel: harness.AcademicSessionModel,
        transaction: async (work) => work({}),
        activityLogger: async () => {},
        academicSessionPolicy: testSessionPolicy
    });
    const bounded = responseHarness();
    await boundedController.submit({ body: body() }, bounded);
    assert.equal(boundedAttempts, 3);
    assert.equal(bounded.statusCode, 503);
});

test('required Activity failure rolls back the application and returns no credential', async () => {
    const { state, controller } = makeHarness({ activityError: true });
    const response = responseHarness();
    await controller.submit({ body: body() }, response);
    assert.equal(response.statusCode, 500);
    assert.equal(Object.hasOwn(response.body, 'accessSecret'), false);
    assert.equal(state.records.length, 0);
    assert.equal(state.academicSession.submissionFence, 0);
});

test('transaction-unavailable and uncertain commit failures never disclose an access secret', async () => {
    const unavailable = makeHarness({ transactionError: Object.assign(new Error('unsupported'), { code: 20 }) });
    const unavailableResponse = responseHarness();
    await unavailable.controller.submit({ body: body() }, unavailableResponse);
    assert.equal(unavailableResponse.statusCode, 503);
    assert.equal(Object.hasOwn(unavailableResponse.body, 'accessSecret'), false);

    const uncertain = makeHarness({ uncertainCommit: true });
    const uncertainResponse = responseHarness();
    await uncertain.controller.submit({ body: body() }, uncertainResponse);
    assert.equal(uncertainResponse.statusCode, 500);
    assert.equal(Object.hasOwn(uncertainResponse.body, 'accessSecret'), false);
});

test('tracking accepts only reference and secret, explicitly selects the hash, and returns the applicant DTO', async () => {
    const credential = createApplicationCredentials();
    const stored = {
        _id: new mongoose.Types.ObjectId(),
        applicationReference: credential.applicationReference,
        accessSecretHash: credential.accessSecretHash,
        applicantName: 'Example Applicant', registrationNumber: 'REG-1001', registrationNumberKey: 'reg-1001',
        email: 'applicant@example.test', phone: '0300 000 0000', department: 'Computer Science',
        academicSession: '2026-2027', academicSessionKey: '2026-2027', status: 'Pending', submittedAt: new Date(),
        reviewNotes: [{ text: 'private' }], reviewedBy: new mongoose.Types.ObjectId(), studentId: new mongoose.Types.ObjectId(),
        identityVerificationState: 'corrected', identityVerificationHistory: [{ correctionReason: 'private investigation' }],
        identityVerifiedBy: new mongoose.Types.ObjectId(), identityVerificationDescription: 'private institutional evidence'
    };
    let query;
    let selected;
    const ApplicationModel = { findOne(value) {
        query = value;
        return { select(fields) { selected = fields; return { lean: async () => stored }; } };
    } };
    const controller = createApplicationController({ ApplicationModel });
    const response = responseHarness();
    await controller.track({ body: { applicationReference: credential.applicationReference, accessSecret: credential.accessSecret } }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['Cache-Control'], 'no-store');
    assert.deepEqual(query, { applicationReference: credential.applicationReference });
    assert.equal(selected, '+accessSecretHash');
    assert.equal(response.body.data.applicationReference, credential.applicationReference);
    for (const field of ['accessSecretHash', 'reviewNotes', 'reviewedBy', 'studentId', 'registrationNumberKey', 'academicSessionKey', 'academicSessionId', 'identityVerificationState', 'identityVerificationHistory', 'identityVerifiedBy', 'identityVerificationDescription']) {
        assert.equal(Object.hasOwn(response.body.data, field), false, field);
    }
});

test('wrong secret and unknown reference share a generic tracking failure; malformed credentials do not query', async () => {
    const credential = createApplicationCredentials();
    const calls = [];
    const stored = { applicationReference: credential.applicationReference, accessSecretHash: credential.accessSecretHash };
    const ApplicationModel = { findOne(query) {
        calls.push(query);
        return { select() { return { lean: async () => query.applicationReference === stored.applicationReference ? stored : null }; } };
    } };
    const controller = createApplicationController({ ApplicationModel });
    const wrongSecret = createApplicationCredentials();
    const wrong = responseHarness();
    await controller.track({ body: { applicationReference: credential.applicationReference, accessSecret: wrongSecret.accessSecret } }, wrong);
    const unknown = responseHarness();
    await controller.track({ body: { applicationReference: createApplicationCredentials().applicationReference, accessSecret: credential.accessSecret } }, unknown);
    assert.equal(wrong.statusCode, 401);
    assert.equal(unknown.statusCode, 401);
    assert.deepEqual(wrong.body, unknown.body);

    const count = calls.length;
    const malformed = responseHarness();
    await controller.track({ body: { applicationReference: 'not-an-reference', accessSecret: credential.accessSecret } }, malformed);
    assert.equal(malformed.statusCode, 400);
    assert.equal(calls.length, count);
});

test('application index readiness requires all exact unique and non-unique index definitions', async () => {
    const indexes = REQUIRED_APPLICATION_INDEXES.map((index) => ({ key: index.keys, ...(index.unique ? { unique: true } : {}) }));
    const claimIndexes = REQUIRED_VERIFIED_CLAIM_INDEXES.map((index) => ({
        // MongoDB omits collation from listIndexes when the index uses the default simple collation.
        key: index.keys, unique: true, partialFilterExpression: index.partialFilterExpression
    }));
    let listCalls = 0;
    const collection = { listIndexes() { listCalls += 1; return { toArray: async () => indexes }; } };
    const claimCollection = { listIndexes() { listCalls += 1; return { toArray: async () => claimIndexes }; } };
    assert.equal(await verifyApplicationIndexReadiness({ collection, claimCollection }), true);
    assert.equal(listCalls, 2);
    await assert.rejects(verifyApplicationIndexReadiness({
        collection: { listIndexes: () => ({ toArray: async () => indexes.slice(1) }) }, claimCollection
    }), /indexes are missing/);
    const obsolete = [...indexes, { key: { registrationNumber: 1, academicSession: 1 }, unique: true }];
    await assert.rejects(verifyApplicationIndexReadiness({
        collection: { listIndexes: () => ({ toArray: async () => obsolete }) }, claimCollection
    }), /Obsolete unconditional unique application identity indexes/);
    await assert.rejects(verifyApplicationIndexReadiness({ collection, claimCollection: { listIndexes: () => ({ toArray: async () => claimIndexes.slice(1) }) } }), /verified application identity claim indexes/);
    const incompatibleOptions = [
        { sparse: true },
        { partialFilterExpression: { status: 'Pending' } },
        { expireAfterSeconds: 60 },
        { collation: { locale: 'en' } }
    ];
    for (const requirement of REQUIRED_APPLICATION_INDEXES) {
        const position = REQUIRED_APPLICATION_INDEXES.indexOf(requirement);
        const invalidDefinitions = [
            { key: { ...requirement.keys, unexpected: 1 }, ...(requirement.unique ? { unique: true } : {}) },
            { key: requirement.keys, unique: !requirement.unique }
        ];
        for (const option of incompatibleOptions) invalidDefinitions.push({
            key: requirement.keys,
            ...(requirement.unique ? { unique: true } : {}),
            ...option
        });
        for (const incompatible of invalidDefinitions) {
            const candidate = indexes.slice();
            candidate[position] = incompatible;
            await assert.rejects(
                verifyApplicationIndexReadiness({ collection: { listIndexes: () => ({ toArray: async () => candidate }) }, claimCollection }),
                /(indexes are missing|Obsolete unconditional unique application identity indexes)/
            );
        }
    }
    for (let position = 0; position < REQUIRED_VERIFIED_CLAIM_INDEXES.length; position += 1) {
        const requirement = REQUIRED_VERIFIED_CLAIM_INDEXES[position];
        const invalidClaimDefinitions = [
            { key: requirement.keys, unique: true, partialFilterExpression: { state: 'reserved' }, collation: { locale: 'simple' }, sparse: true },
            { key: requirement.keys, unique: true, partialFilterExpression: { state: 'reserved' }, collation: { locale: 'simple' }, expireAfterSeconds: 60 },
            { key: requirement.keys, unique: true, partialFilterExpression: { state: 'released' }, collation: { locale: 'simple' } },
            { key: requirement.keys, unique: true, partialFilterExpression: requirement.partialFilterExpression, collation: { locale: 'simple', strength: 2 } }
        ];
        for (const incompatible of invalidClaimDefinitions) {
            const candidate = claimIndexes.slice();
            candidate[position] = incompatible;
            await assert.rejects(verifyApplicationIndexReadiness({
                collection,
                claimCollection: { listIndexes: () => ({ toArray: async () => candidate }) }
            }), /verified application identity claim indexes/);
        }
    }
});

const listen = (app) => new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
});

test('application routes stay disabled by default until the explicit feature flag is enabled', async (t) => {
    let readinessCalls = 0;
    let controllerCalls = 0;
    const app = express();
    app.use(express.json());
    app.use('/api/applications', createApplicationRouter({
        featureEnabled: false,
        verifyIndexes: async () => { readinessCalls += 1; return true; },
        controller: {
            submit: (_req, res) => { controllerCalls += 1; res.sendStatus(201); },
            track: (_req, res) => { controllerCalls += 1; res.sendStatus(200); }
        }
    }));
    const server = await listen(app);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}/api/applications`;
    for (const path of ['', '/track']) {
        const response = await fetch(`${url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        assert.equal(response.status, 503);
        assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    assert.equal(readinessCalls, 0);
    assert.equal(controllerCalls, 0);
});

test('public application routes fail closed when application indexes are not ready', async (t) => {
    let controllerCalls = 0;
    const app = express();
    app.use(express.json());
    app.use('/api/applications', createApplicationRouter({
        featureEnabled: true,
        assertIdentityReady: () => true,
        verifyIndexes: async () => { throw new Error('not ready'); },
        controller: {
            submit: (_req, res) => { controllerCalls += 1; res.sendStatus(201); },
            track: (_req, res) => { controllerCalls += 1; res.sendStatus(200); }
        }
    }));
    const server = await listen(app);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}/api/applications`;
    for (const [path, payload] of [['', {}], ['/track', {}]]) {
        const response = await fetch(`${url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        assert.equal(response.status, 503);
        assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    assert.equal(controllerCalls, 0);
});

test('application submission and tracking have separate bounded rate limits', async (t) => {
    let submitCalls = 0;
    let trackCalls = 0;
    const app = express();
    app.use(express.json());
    app.use('/api/applications', createApplicationRouter({
        featureEnabled: true,
        assertIdentityReady: () => true,
        verifyIndexes: async () => true,
        submissionLimiter: createRateLimiter({ windowMs: 60_000, max: 1, message: 'Submission throttled.' }),
        trackingLimiter: createRateLimiter({ windowMs: 60_000, max: 1, message: 'Tracking throttled.' }),
        controller: {
            submit: (_req, res) => { submitCalls += 1; res.sendStatus(201); },
            track: (_req, res) => { trackCalls += 1; res.sendStatus(200); }
        }
    }));
    const server = await listen(app);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}/api/applications`;
    const send = (path) => fetch(`${url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal((await send('')).status, 201);
    assert.equal((await send('')).status, 429);
    assert.equal((await send('/track')).status, 200);
    assert.equal((await send('/track')).status, 429);
    assert.equal(submitCalls, 1);
    assert.equal(trackCalls, 1);
});
