'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'session-security-test-secret-at-least-32-characters';
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/hms_test_auth_sessions';

const AuthSession = require('../models/AuthSession');
const Activity = require('../models/Activity');
const User = require('../models/User');
const Student = require('../models/Student');
const Allotment = require('../models/Allotment');
const identityReadiness = require('../config/identityReadiness');
identityReadiness.assertIdentityReady = () => true;
const identityClaims = require('../utils/identityClaims');
const authController = require('../controllers/authController');
const { signToken, verifyToken } = require('../utils/auth');
const {
    ABSOLUTE_EXPIRY_SECONDS, INACTIVITY_TIMEOUT_MS, createAuthenticatedSession,
    hashSessionIdentifier, revokeCurrentSession, revokeUserSessions, touchActiveSession
} = require('../utils/authSessions');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { REQUIRED_INDEXES, hasRequiredIndex, verifyIndexReadiness } = require('../config/indexReadiness');

const objectId = () => new mongoose.Types.ObjectId();
const tokenRequest = (token) => ({ headers: { authorization: `Bearer ${token}` } });
const response = () => ({ statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test('AuthSession stores only a hashed random identifier and declares guarded indexes', async () => {
    const now = new Date();
    const user = { _id: objectId(), name: 'Session Owner', email: 'private@example.test', role: 'student' };
    let stored;
    let activity;
    const session = { marker: 'transaction' };
    const issued = await createAuthenticatedSession({
        user, session, now,
        AuthSessionModel: { async create(documents, options) { assert.equal(options.session, session); [stored] = documents; return [{ _id: objectId(), ...stored }]; } },
        activityLogger: async (text, tone, options) => { activity = { text, tone, ...options }; }
    });
    const decoded = verifyToken(issued.token);
    assert.equal(decoded.id, String(user._id));
    assert.equal(decoded.sid.length, 43);
    assert.equal(decoded.exp, Math.floor(now.getTime() / 1000) + ABSOLUTE_EXPIRY_SECONDS);
    assert.equal(stored.sessionIdHash, hashSessionIdentifier(decoded.sid));
    assert.notEqual(stored.sessionIdHash, decoded.sid);
    assert.equal(stored.absoluteExpiresAt.getTime(), decoded.exp * 1000);
    assert.equal(activity.session, session);
    assert.equal(activity.action, 'auth.session.create');
    assert.doesNotMatch(JSON.stringify(activity), new RegExp(decoded.sid));
    const indexes = AuthSession.schema.indexes();
    const requirements = REQUIRED_INDEXES.filter((item) => item.model === 'AuthSession');
    assert.equal(requirements.length, 2);
    assert.equal(indexes.length, 2);
    assert.ok(requirements.every((requirement) => hasRequiredIndex(indexes.map(([keys, options]) => ({ key: keys, ...options })), requirement)));
    assert.equal(AuthSession.schema.options.autoIndex, false);
    assert.equal(AuthSession.schema.options.autoCreate, false);
});

test('expired JWTs are rejected at the absolute expiry boundary', () => {
    const expiry = Math.floor(Date.now() / 1000) * 1000;
    const token = signToken({ id: String(objectId()), sid: 'A'.repeat(43) }, ABSOLUTE_EXPIRY_SECONDS,
        expiry - ABSOLUTE_EXPIRY_SECONDS * 1000);
    assert.equal(verifyToken(token), null);
});

test('startup refuses to listen until both AuthSession indexes are physically present', async () => {
    const collections = {};
    for (const requirement of REQUIRED_INDEXES) {
        collections[requirement.model] ||= [];
        collections[requirement.model].push({
            key: requirement.keys,
            unique: requirement.unique,
            sparse: requirement.sparse,
            ...(requirement.partialFilterExpression ? { partialFilterExpression: requirement.partialFilterExpression } : {})
        });
    }
    const adapters = Object.fromEntries(Object.entries(collections).map(([name, indexes]) => [name, {
        listIndexes: () => ({ toArray: async () => indexes })
    }]));

    const completeAuthIndexes = collections.AuthSession;
    adapters.AuthSession.listIndexes = () => ({ toArray: async () => completeAuthIndexes.slice(1) });
    await assert.rejects(verifyIndexReadiness(adapters), /AuthSession\.sessionIdHash/);

    let listenCalled = false;
    const { startServer } = require('../server');
    await assert.rejects(startServer({
        connect: async () => {},
        verifyTransactions: async () => true,
        verifyIndexes: () => verifyIndexReadiness(adapters),
        verifyCounters: async () => true,
        verifyHousing: async () => true,
        verifyIdentity: async () => true,
        disconnect: async () => {},
        listen: async () => { listenCalled = true; },
        port: 0
    }), /AuthSession\.sessionIdHash/);
    assert.equal(listenCalled, false);

    adapters.AuthSession.listIndexes = () => ({ toArray: async () => completeAuthIndexes });
    assert.equal(await verifyIndexReadiness(adapters), true);
});

test('separate sign-ins receive independent session identifiers and records', async () => {
    const user = { _id: objectId(), name: 'Concurrent Owner', role: 'student' };
    const records = [];
    const AuthSessionModel = { async create(documents) { records.push(documents[0]); return [{ _id: objectId(), ...documents[0] }]; } };
    const activityLogger = async () => {};
    const [first, second] = await Promise.all([
        createAuthenticatedSession({ user, session: {}, AuthSessionModel, activityLogger }),
        createAuthenticatedSession({ user, session: {}, AuthSessionModel, activityLogger })
    ]);
    const firstIdentifier = verifyToken(first.token).sid;
    const secondIdentifier = verifyToken(second.token).sid;
    assert.notEqual(firstIdentifier, secondIdentifier);
    assert.equal(records.length, 2);
    assert.notEqual(records[0].sessionIdHash, records[1].sessionIdHash);
});

test('session activity uses a monotonic conditional update and expires at the 30-minute boundary', async () => {
    const userId = objectId();
    const now = new Date('2026-12-11T12:00:00.000Z');
    const identifier = 'A'.repeat(43);
    let call;
    const Model = { async updateOne(filter, update) { call = { filter, update }; return { matchedCount: 1 }; } };
    assert.equal(await touchActiveSession({ userId, identifier, now, AuthSessionModel: Model }), true);
    assert.deepEqual(call.filter, {
        userId, sessionIdHash: hashSessionIdentifier(identifier), revokedAt: null,
        absoluteExpiresAt: { $gt: now }, lastActivityAt: { $gt: new Date(now.getTime() - INACTIVITY_TIMEOUT_MS) }
    });
    assert.deepEqual(call.update, { $max: { lastActivityAt: now } });
    Model.updateOne = async () => ({ matchedCount: 0 });
    assert.equal(await touchActiveSession({ userId, identifier, now, AuthSessionModel: Model }), false);
    assert.equal(await touchActiveSession({ userId, identifier: 'short', now, AuthSessionModel: Model }), false);
});

test('middleware rejects legacy JWTs, revoked/idle sessions and fails closed on session storage errors', async () => {
    const userId = '507f1f77bcf86cd799439011';
    const user = { _id: userId, name: 'Current Name', role: 'warden', isActive: true };
    let touched = 0;
    const auth = createAuthMiddleware({
        UserModel: { findById(id) { assert.equal(id, userId); return { select: async () => user }; } },
        tokenVerifier: (token) => token === 'legacy' ? { id: userId } : token === 'current' ? { id: userId, sid: 'B'.repeat(43), role: 'admin' } : null,
        touchSession: async () => { touched += 1; return true; }
    });
    const legacy = response();
    await auth.requireAuth(tokenRequest('legacy'), legacy, () => assert.fail('legacy JWT must not authorize'));
    assert.equal(legacy.statusCode, 401);
    assert.equal(touched, 0);
    const accepted = response();
    const req = tokenRequest('current');
    await auth.requireAuth(req, accepted, () => {});
    assert.equal(req.user, user);
    assert.equal(req.user.role, 'warden', 'the current database role remains authoritative');
    const failed = createAuthMiddleware({
        tokenVerifier: () => ({ id: userId, sid: 'C'.repeat(43) }),
        touchSession: async () => { throw new Error('database unavailable'); }
    });
    const unavailable = response();
    await failed.requireAuth(tokenRequest('current'), unavailable, () => assert.fail('storage errors fail closed'));
    assert.equal(unavailable.statusCode, 503);
    assert.equal(unavailable.body.message, 'Authentication services are temporarily unavailable.');
    const revoked = createAuthMiddleware({
        tokenVerifier: () => ({ id: userId, sid: 'J'.repeat(43) }),
        touchSession: async () => false
    });
    const revokedResponse = response();
    await revoked.requireAuth(tokenRequest('current'), revokedResponse, () => assert.fail('revoked sessions must not authorize'));
    assert.equal(revokedResponse.statusCode, 401);
});

test('logout is idempotent and logs only the first successful revocation transactionally', async () => {
    const userId = objectId();
    const identifier = 'D'.repeat(43);
    const session = { marker: 'transaction' };
    const record = { _id: objectId() };
    let active = true;
    const audits = [];
    const AuthSessionModel = {
        async findOneAndUpdate(filter, update, options) {
            assert.deepEqual(filter, { userId, sessionIdHash: hashSessionIdentifier(identifier), revokedAt: null });
            assert.equal(options.session, session);
            assert.equal(update.$set.revocationReason, 'logout');
            if (!active) return null;
            active = false;
            return record;
        }
    };
    const dependencies = {
        userId, identifier, session, AuthSessionModel,
        UserModel: { findById(id) { assert.equal(id, userId); return { session: async (received) => { assert.equal(received, session); return { _id: userId, name: 'Owner', role: 'student' }; } }; } },
        activityLogger: async (text, tone, options) => audits.push({ text, tone, ...options })
    };
    assert.equal(await revokeCurrentSession(dependencies), true);
    assert.equal(await revokeCurrentSession(dependencies), false);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'auth.logout');
    assert.equal(audits[0].resourceId, record._id);
    assert.equal(JSON.stringify(audits).includes(identifier), false);
});

test('session creation and current-session revocation propagate mandatory audit failures', async () => {
    const session = { marker: 'transaction' };
    await assert.rejects(createAuthenticatedSession({
        user: { _id: objectId(), name: 'Owner', role: 'admin' }, session,
        AuthSessionModel: { create: async (_documents, options) => { assert.equal(options.session, session); return [{ _id: objectId() }]; } },
        activityLogger: async (_text, _tone, options) => { assert.equal(options.session, session); throw new Error('audit failed'); }
    }), /audit failed/);
    const id = objectId();
    await assert.rejects(revokeCurrentSession({
        userId: id, identifier: 'E'.repeat(43), session,
        AuthSessionModel: { findOneAndUpdate: async () => ({ _id: objectId() }) },
        UserModel: { findById: () => ({ session: async () => ({ _id: id, role: 'admin' }) }) },
        activityLogger: async () => { throw new Error('audit failed'); }
    }), /audit failed/);
});

test('account disable revokes every active session in the same transaction without automatic expiry deletion', async () => {
    const userId = objectId();
    const session = { marker: 'transaction' };
    let call;
    await revokeUserSessions({ userId, session, AuthSessionModel: { async updateMany(filter, update, options) { call = { filter, update, options }; } } });
    assert.deepEqual(call.filter, { userId, revokedAt: null });
    assert.equal(call.update.$set.revocationReason, 'account_disabled');
    assert.equal(call.options.session, session);
    assert.equal(AuthSession.schema.indexes().some(([, options]) => options.expireAfterSeconds !== undefined), false);
});

test('Student archival disables the linked account and revokes its sessions in the archival transaction', async () => {
    const originals = {
        startSession: mongoose.startSession, studentFind: Student.findById, userFind: User.findOne,
        userUpdate: User.findOneAndUpdate, allotmentFind: Allotment.findOne,
        sessionUpdate: AuthSession.updateMany, activityCreate: Activity.create,
        registrationCheck: identityClaims.validateRegistrationOwnership, emailCheck: identityClaims.validateEmailOwnership
    };
    const studentId = objectId();
    const userId = objectId();
    const session = { marker: 'student-archive-transaction', async withTransaction(callback) { return callback(); }, async endSession() {} };
    const student = { _id: studentId, name: 'Archive Fixture', email: 'private@example.test', registrationNumber: 'REG-1', roomNumber: null, isArchived: false, async save(options) { assert.equal(options.session, session); } };
    const user = { _id: userId, role: 'student', studentId };
    let userUpdate;
    let revocation;
    let audit;
    mongoose.startSession = async () => session;
    Student.findById = () => ({ session: async () => student });
    User.findOne = () => ({ session: async () => user });
    Allotment.findOne = () => ({ session: async () => null });
    User.findOneAndUpdate = async (filter, update, options) => { userUpdate = { filter, update, options }; return { _id: userId }; };
    AuthSession.updateMany = async (filter, update, options) => { revocation = { filter, update, options }; return { matchedCount: 2 }; };
    Activity.create = async (documents, options) => { audit = { document: documents[0], options }; return documents; };
    identityClaims.validateRegistrationOwnership = async () => {};
    identityClaims.validateEmailOwnership = async () => {};
    try {
        const res = response();
        await require('../controllers/studentController').deleteStudent({
            user: { _id: objectId(), role: 'admin', name: 'Admin' }, params: { id: String(studentId) }
        }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(userUpdate.update.$inc.authSessionFence, 1);
        assert.equal(userUpdate.options.session, session);
        assert.deepEqual(revocation.filter, { userId, revokedAt: null });
        assert.equal(revocation.update.$set.revocationReason, 'account_disabled');
        assert.equal(revocation.options.session, session);
        assert.equal(audit.document.action, 'student.archive');
        assert.equal(audit.options.session, session);
    } finally {
        mongoose.startSession = originals.startSession;
        Student.findById = originals.studentFind;
        User.findOne = originals.userFind;
        User.findOneAndUpdate = originals.userUpdate;
        Allotment.findOne = originals.allotmentFind;
        AuthSession.updateMany = originals.sessionUpdate;
        Activity.create = originals.activityCreate;
        identityClaims.validateRegistrationOwnership = originals.registrationCheck;
        identityClaims.validateEmailOwnership = originals.emailCheck;
    }
});

test('failed-login audit is generic and does not persist attempted credentials or email', async () => {
    const originalCreate = Activity.create;
    let entry;
    Activity.create = async (document) => { entry = document; return document; };
    try {
        const res = response();
        await authController.failedLogin(res);
        assert.equal(res.statusCode, 401);
        assert.deepEqual(entry, {
            text: 'Authentication attempt failed', tone: 'amber', actorType: 'system',
            action: 'auth.login.failure', resourceType: 'authentication'
        });
        assert.doesNotMatch(JSON.stringify(entry), /@|password|token|session/i);
        Activity.create = async () => { throw new Error('audit unavailable'); };
        const unavailable = response();
        await authController.failedLogin(unavailable);
        assert.equal(unavailable.statusCode, 503);
        assert.equal(unavailable.body.message, 'Authentication services are temporarily unavailable.');
    } finally {
        Activity.create = originalCreate;
    }
});

test('successful login creates its session and success Activity in one transaction and returns no token on audit failure', async () => {
    const originals = {
        startSession: mongoose.startSession, userFind: User.findOne, userUpdate: User.findOneAndUpdate,
        sessionCreate: AuthSession.create, activityCreate: Activity.create, claimCheck: identityClaims.verifyLoginEmailOwnership
    };
    const user = { _id: objectId(), name: 'Login Owner', email: 'owner@example.test', role: 'admin', isActive: true, passwordHash: await require('../utils/auth').hashPassword('correct-long-passphrase') };
    let activeTransaction = null;
    let failAudit = false;
    let sessionDocuments = [];
    let activityDocuments = [];
    const transaction = { async withTransaction(callback) { activeTransaction = transaction; try { return await callback(); } finally { activeTransaction = null; } }, async endSession() {} };
    mongoose.startSession = async () => transaction;
    User.findOne = async (filter) => { assert.equal(filter.email, user.email); return user; };
    User.findOneAndUpdate = async (filter, update, options) => {
        assert.equal(activeTransaction, transaction);
        assert.equal(options.session, transaction);
        assert.equal(filter.passwordHash, user.passwordHash);
        assert.equal(filter.isActive.$ne, false);
        assert.equal(update.$inc.authSessionFence, 1);
        return user;
    };
    AuthSession.create = async (documents, options) => {
        assert.equal(activeTransaction, transaction);
        assert.equal(options.session, transaction);
        sessionDocuments = documents;
        return documents.map((document) => ({ ...document, _id: objectId() }));
    };
    Activity.create = async (documents, options) => {
        assert.equal(options.session, transaction);
        activityDocuments.push(...documents);
        if (failAudit) throw new Error('audit unavailable');
        return documents;
    };
    identityClaims.verifyLoginEmailOwnership = async ({ email, user: linked }) => { assert.equal(email, user.email); assert.equal(linked, user); };
    try {
        const success = response();
        await authController.login({ body: { email: user.email, password: 'correct-long-passphrase' } }, success);
        assert.equal(success.statusCode, 200);
        assert.equal(verifyToken(success.body.token).sid.length, 43);
        assert.equal(sessionDocuments.length, 1);
        assert.equal(activityDocuments[0].action, 'auth.login.success');
        assert.equal(JSON.stringify(activityDocuments).includes(user.email), false);
        failAudit = true;
        const failed = response();
        await authController.login({ body: { email: user.email, password: 'correct-long-passphrase' } }, failed);
        assert.equal(failed.statusCode, 503);
        assert.equal(Object.hasOwn(failed.body, 'token'), false);
    } finally {
        mongoose.startSession = originals.startSession;
        User.findOne = originals.userFind;
        User.findOneAndUpdate = originals.userUpdate;
        AuthSession.create = originals.sessionCreate;
        Activity.create = originals.activityCreate;
        identityClaims.verifyLoginEmailOwnership = originals.claimCheck;
    }
});
