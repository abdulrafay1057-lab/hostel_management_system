const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const express = require('express');
const mongoose = require('mongoose');

const TEST_SECRET = 'test-only-secret-with-at-least-32-characters';
const TEST_MONGO_URI = 'mongodb://127.0.0.1:27017/hms_test_only';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = TEST_SECRET;
process.env.MONGO_URI = TEST_MONGO_URI;
process.env.CORS_ORIGINS = 'http://localhost:5173';
process.env.TRUSTED_PROXY_CIDRS = '';
process.env.REGISTRATION_CODE_TTL_HOURS = '24';

// Unit tests inject a passing readiness dependency; production readiness is database-verified.
const identityReadiness = require('../config/identityReadiness');
identityReadiness.assertIdentityReady = () => true;

const { validateEnvironment } = require('../config/env');
const { REQUIRED_INDEXES, verifyIndexReadiness } = require('../config/indexReadiness');
const { numericSuffixSequence, verifyIdentifierCounterReadiness, verifyTransactionReadiness } = require('../config/databaseReadiness');
const { hashPassword, signToken, verifyPassword, verifyToken } = require('../utils/auth');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const Student = require('../models/Student');
const RegistrationCode = require('../models/RegistrationCode');
const Activity = require('../models/Activity');
const Room = require('../models/Room');
const Hostel = require('../models/Hostel');
const Bed = require('../models/Bed');
const Allotment = require('../models/Allotment');
const CheckInRecord = require('../models/CheckInRecord');
const Payment = require('../models/Payment');
const MaintenanceTicket = require('../models/MaintenanceTicket');
const IdentifierCounter = require('../models/IdentifierCounter');
const authController = require('../controllers/authController');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createRateLimiter } = require('../middleware/securityMiddleware');
const { app, startServer } = require('../server');

// Controller unit tests keep session creation offline; focused session semantics
// are covered separately in authSessions.test.js.
AuthSession.create = async (documents, options) => {
    assert.ok(options?.session, 'authentication sessions must be created transactionally');
    return documents.map((document) => ({ ...document, _id: new mongoose.Types.ObjectId() }));
};
AuthSession.updateOne = async () => ({ matchedCount: 1 });
const { provisionAdmin } = require('../provisionAdmin');
const seedDatabase = require('../seed');
const { hashRegistrationCode } = require('../utils/registrationCode');
const paymentController = require('../controllers/paymentController');
const maintenanceController = require('../controllers/maintenanceController');
const accountController = require('../controllers/accountController');
const allotmentController = require('../controllers/allotmentController');
const bedController = require('../controllers/bedController');
const connectDB = require('../config/db');
const { allocateIdentifier } = require('../utils/identifiers');
const { todayInCampusTimeZone } = require('../utils/campusDate');
const { isDateOnly, isObjectIdString } = require('../utils/schemaValidators');
const { createGracefulShutdown } = require('../utils/shutdown');
const { isNewPasswordValid, isLoginPasswordValid, passwordCharacterCount } = require('../utils/passwordPolicy');
const identityClaims = require('../utils/identityClaims');
const identityCalls = [];
identityClaims.acquireStudentRegistrationClaim = async (details) => { identityCalls.push({ method: 'registration', ...details }); return { _id: 'mock-registration-claim' }; };
identityClaims.acquireStudentEmailClaim = async (details) => { identityCalls.push({ method: 'email', ...details }); return { _id: 'mock-email-claim', ...(details.userId ? { linkedUserId: details.userId } : {}) }; };
identityClaims.retainStudentRegistrationAlias = async (details) => { identityCalls.push({ method: 'alias', ...details }); return { _id: 'mock-alias-claim' }; };
identityClaims.validateRegistrationOwnership = async (details) => { identityCalls.push({ method: 'registration-validate', ...details }); return true; };
identityClaims.validateEmailOwnership = async (details) => { identityCalls.push({ method: 'email-validate', ...details }); return { _id: 'mock-email-claim' }; };
identityClaims.replaceEmailClaim = async (details) => { identityCalls.push({ method: 'email-replace', ...details }); return { _id: 'mock-email-claim', ...(details.ownerType === 'student' ? { linkedUserId: details.actorId } : {}) }; };
identityClaims.attachStudentUserToEmailClaim = async (details) => { identityCalls.push({ method: 'email-attach', ...details }); return { _id: 'mock-email-claim' }; };
identityClaims.acquireIndependentUserEmailClaim = async (details) => { identityCalls.push({ method: 'independent-email', ...details }); return { _id: 'mock-email-claim' }; };
identityClaims.assertEmailAvailable = async (details) => { identityCalls.push({ method: 'email-available', ...details }); return true; };
identityClaims.verifyLoginEmailOwnership = async (details) => { identityCalls.push({ method: 'login-verify', ...details }); return true; };

const responseHarness = () => ({
    statusCode: 200,
    body: undefined,
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    }
});

const runLoginWithSessionMocks = async (user, body, response) => {
    const originals = { startSession: mongoose.startSession, update: User.findOneAndUpdate, activity: Activity.create };
    const transactionSession = {
        async withTransaction(callback) { return callback(); },
        async endSession() {}
    };
    mongoose.startSession = async () => transactionSession;
    User.findOneAndUpdate = async (filter, update, options) => {
        assert.equal(options.session, transactionSession);
        assert.equal(String(filter._id), String(user._id));
        assert.equal(update.$inc.authSessionFence, 1);
        return user.isActive === false ? null : user;
    };
    Activity.create = async (documents, options) => {
        const entries = Array.isArray(documents) ? documents : [documents];
        if (entries[0]?.action === 'auth.login.success') assert.equal(options.session, transactionSession);
        const created = entries.map((document) => ({ ...document, _id: new mongoose.Types.ObjectId() }));
        return Array.isArray(documents) ? created : created[0];
    };
    try {
        await authController.login({ body }, response);
    } finally {
        mongoose.startSession = originals.startSession;
        User.findOneAndUpdate = originals.update;
        Activity.create = originals.activity;
    }
};

// These session/model doubles exercise controller flow only; they are not MongoDB transaction tests.
const makeTransactionSession = ({ onCommit, onRollback, transactionError } = {}) => ({
    async withTransaction(callback) {
        if (transactionError) throw transactionError;
        try {
            const result = await callback();
            if (onCommit) await onCommit();
            return result;
        } catch (error) {
            if (onRollback) await onRollback(error);
            throw error;
        }
    },
    async endSession() {}
});

const mockSessionQuery = (result) => ({ session: async () => result });

const indexCollection = (indexes) => ({
    listIndexes() {
        return { toArray: async () => indexes };
    }
});

const completeIndexCollections = () => ({
    User: indexCollection([
        { key: { email: 1 }, unique: true },
        { key: { studentId: 1 }, unique: true, sparse: true }
    ]),
    RegistrationCode: indexCollection([{ key: { codeHash: 1 }, unique: true }]),
    Student: indexCollection([
        { key: { email: 1 }, unique: true },
        { key: { registrationNumber: 1 }, unique: true }
    ]),
    Hostel: indexCollection([{ key: { code: 1 }, unique: true }]),
    Room: indexCollection([
        { key: { number: 1 }, unique: true },
        { key: { hostelId: 1, number: 1 }, unique: true }
    ]),
    Bed: indexCollection([{ key: { roomId: 1, label: 1 }, unique: true }]),
    Allotment: indexCollection([
        { key: { studentId: 1 }, unique: true, partialFilterExpression: { status: 'active' } },
        { key: { bedId: 1 }, unique: true, partialFilterExpression: { status: 'active', bedId: { $type: 'objectId' } } }
    ]),
    RenewalRequest: indexCollection([{ key: { studentId: 1 }, unique: true, partialFilterExpression: { status: 'Pending' } }]),
    TransferRequest: indexCollection([{ key: { studentId: 1 }, unique: true, partialFilterExpression: { status: 'Pending' } }]),
    VisitorVisit: indexCollection([
        { key: { studentId: 1, createdAt: -1, _id: -1 } },
        { key: { status: 1, expectedArrivalAt: 1, createdAt: 1 } },
        { key: { createdAt: -1, _id: -1 } }
    ]),
    Notice: indexCollection([
        { key: { status: 1, createdAt: -1, _id: -1 } },
        { key: { status: 1, audienceType: 1, audienceRoles: 1, publishedAt: -1, _id: -1 } }
    ]),
    Complaint: indexCollection([
        { key: { studentId: 1, createdAt: -1, _id: -1 } },
        { key: { status: 1, createdAt: -1, _id: -1 } },
        { key: { assignedTo: 1, status: 1, createdAt: -1, _id: -1 } }
    ]),
    AcademicSession: indexCollection([
        { key: { name: 1 }, unique: true },
        { key: { status: 1 }, unique: true, partialFilterExpression: { status: 'Active' } }
    ]),
    FeeStructure: indexCollection([{ key: { academicSessionId: 1, isActive: 1, dueDate: 1, _id: -1 } }]),
    FeeLiability: indexCollection([
        { key: { studentId: 1, academicSessionId: 1, feeStructureId: 1 }, unique: true },
        { key: { studentId: 1, dueDate: 1, _id: -1 } },
        { key: { academicSessionId: 1, dueDate: 1, _id: -1 } }
    ]),
    Payment: indexCollection([
        { key: { transactionId: 1 }, unique: true },
        { key: { idempotencyKey: 1 }, unique: true, partialFilterExpression: { recordType: 'fee_settlement' } },
        { key: { bankReferenceNormalized: 1 }, unique: true, partialFilterExpression: { recordType: 'fee_settlement', bankReferenceNormalized: { $type: 'string' } } },
        { key: { studentId: 1, recordType: 1, createdAt: -1, _id: -1 } },
        { key: { feeLiabilityId: 1, createdAt: -1, _id: -1 } }
    ]),
    AuthSession: indexCollection([
        { key: { sessionIdHash: 1 }, unique: true },
        { key: { userId: 1, revokedAt: 1, lastActivityAt: -1 } }
    ]),
    HostelService: indexCollection([{ key: { hostelId: 1, availability: 1, category: 1, _id: 1 } }]),
    ServiceRequest: indexCollection([
        { key: { studentId: 1, createdAt: -1, _id: -1 } },
        { key: { serviceId: 1, status: 1, createdAt: -1, _id: -1 } },
        { key: { studentId: 1, serviceId: 1 }, unique: true, partialFilterExpression: { status: { $in: ['Pending', 'Approved', 'In Progress'] } } }
    ]),
    MaintenanceTicket: indexCollection([{ key: { ticketId: 1 }, unique: true }])
});

test('server fails clearly when JWT_SECRET is missing', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-config-test-'));
    const serverPath = path.resolve(__dirname, '../server.js');

    try {
        const result = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(serverPath)})`], {
            cwd,
            encoding: 'utf8',
            env: {
                PATH: process.env.PATH,
                SYSTEMROOT: process.env.SYSTEMROOT,
                JWT_SECRET: '',
                MONGO_URI: TEST_MONGO_URI
            }
        });
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /JWT_SECRET must be configured/);
        assert.doesNotMatch(result.stderr, /mongodb:\/\//i);
    } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
    }
});

test('valid dedicated test authentication configuration is accepted', () => {
    const config = validateEnvironment({ JWT_SECRET: TEST_SECRET, MONGO_URI: TEST_MONGO_URI });
    assert.equal(config.jwtSecret, TEST_SECRET);
    assert.equal(config.mongoUri, TEST_MONGO_URI);
    assert.equal(config.registrationCodeTtlHours, 24);
    assert.equal(validateEnvironment({ JWT_SECRET: TEST_SECRET, MONGO_URI: TEST_MONGO_URI, REGISTRATION_CODE_TTL_HOURS: '48' }).registrationCodeTtlHours, 48);
    assert.throws(() => validateEnvironment({ JWT_SECRET: 'short', MONGO_URI: TEST_MONGO_URI }), /JWT_SECRET/);
    assert.throws(() => validateEnvironment({ JWT_SECRET: TEST_SECRET, MONGO_URI: TEST_MONGO_URI, REGISTRATION_CODE_TTL_HOURS: '0' }), /REGISTRATION_CODE_TTL_HOURS/);
});

test('environment configuration validates runtime, production origins, and explicit proxy trust', () => {
    const base = { JWT_SECRET: TEST_SECRET, MONGO_URI: TEST_MONGO_URI };
    assert.equal(validateEnvironment(base).nodeEnv, 'development');
    assert.equal(validateEnvironment(base).applicationsEnabled, false);
    assert.equal(validateEnvironment({ ...base, APPLICATIONS_ENABLED: 'true' }).applicationsEnabled, true);
    assert.equal(validateEnvironment(base).port, 5000);
    assert.deepEqual(validateEnvironment(base).corsOrigins, ['http://localhost:5173', 'http://localhost:8443']);
    assert.deepEqual(validateEnvironment({ ...base, CORS_ORIGINS: '' }).corsOrigins, ['http://localhost:5173', 'http://localhost:8443']);
    const production = validateEnvironment({
        ...base, NODE_ENV: 'production', PORT: '8443',
        CORS_ORIGINS: 'https://hms.example.test,https://admin.example.test',
        TRUSTED_PROXY_CIDRS: '127.0.0.1,10.20.0.0/16'
    });
    assert.equal(production.port, 8443);
    assert.deepEqual(production.corsOrigins, ['https://hms.example.test', 'https://admin.example.test']);
    assert.deepEqual(production.trustedProxies, ['127.0.0.1', '10.20.0.0/16']);
    for (const CORS_ORIGINS of [
        undefined, '', '*', 'https://*.example.test', 'https://hms?.example.test',
        'https://hms.example.test/path', 'https://user:pass@example.test', 'http://hms.example.test', 'https://hms.example.test?x=1'
    ]) {
        assert.throws(() => validateEnvironment({ ...base, NODE_ENV: 'production', CORS_ORIGINS }), /CORS_ORIGINS/);
    }
    for (const [key, value, pattern] of [
        ['NODE_ENV', 'staging', /NODE_ENV/], ['PORT', '0', /PORT/], ['PORT', '70000', /PORT/],
        ['APPLICATIONS_ENABLED', 'yes', /APPLICATIONS_ENABLED/],
        ['TRUSTED_PROXY_CIDRS', 'all', /TRUSTED_PROXY_CIDRS/], ['TRUSTED_PROXY_CIDRS', '10.0.0.0/99', /TRUSTED_PROXY_CIDRS/],
        ['TRUSTED_PROXY_CIDRS', '0.0.0.0/0', /TRUSTED_PROXY_CIDRS/], ['TRUSTED_PROXY_CIDRS', '::/0', /TRUSTED_PROXY_CIDRS/]
    ]) assert.throws(() => validateEnvironment({ ...base, [key]: value }), pattern);
});

test('new password policy uses Unicode code points and bounds both registration and login input', () => {
    assert.equal(passwordCharacterCount('🔐'.repeat(15)), 15);
    assert.equal(isNewPasswordValid('a'.repeat(14)), false);
    assert.equal(isNewPasswordValid('a'.repeat(15)), true);
    assert.equal(isNewPasswordValid('a'.repeat(128)), true);
    assert.equal(isNewPasswordValid('a'.repeat(129)), false);
    assert.equal(isNewPasswordValid(new String('a'.repeat(20))), false);
    assert.equal(isLoginPasswordValid('legacy-short'), true);
    assert.equal(isLoginPasswordValid('a'.repeat(1024)), true);
    assert.equal(isLoginPasswordValid('a'.repeat(1025)), false);
    assert.equal(isLoginPasswordValid(123456789012345), false);
});

test('async scrypt preserves compatible stored hashes and rejects malformed hash encodings', async () => {
    const hash = await hashPassword('legacy-short');
    assert.match(hash, /^[a-f0-9]{32}:[a-f0-9]{128}$/);
    assert.equal(await verifyPassword('legacy-short', hash), true);
    const legacySalt = '0123456789abcdef0123456789abcdef';
    const legacyHash = `${legacySalt}:${crypto.scryptSync('legacy-short', legacySalt, 64).toString('hex')}`;
    assert.equal(await verifyPassword('legacy-short', legacyHash), true);
    assert.equal(await verifyPassword('incorrect', hash), false);
    for (const malformed of ['', 'salt:key', `${'a'.repeat(32)}:${'z'.repeat(128)}`, `${'a'.repeat(31)}:${'a'.repeat(128)}`, `${'a'.repeat(32)}:${'a'.repeat(126)}`]) {
        assert.equal(await verifyPassword('legacy-short', malformed), false);
    }
    await assert.rejects(hashPassword(123), /Password must be a string/);
    assert.equal(await verifyPassword(123, hash), false);
});

test('provisioning creates an administrator even when unrelated student accounts exist', async () => {
    let created;
    const existingStudents = [{ email: 'student@example.test', role: 'student' }];
    const UserModel = {
        async findOne(query) { return existingStudents.find((user) => query.email.test(user.email)) || null; },
        async create(documents, options) { assert.ok(options.session); created = documents[0]; const user = { _id: 'new-admin-id', ...created }; existingStudents.push(user); return [user]; }
    };

    const result = await provisionAdmin({
        UserModel,
        passwordHasher: (password) => `test-hash:${password}`,
        env: { INITIAL_ADMIN_EMAIL: 'WARDEN@example.test', INITIAL_ADMIN_PASSWORD: 'long-enough-test-password' },
        transaction: async (work) => work({ inTransaction: () => true }),
        claims: {
            assertEmailAvailable: async (details) => identityCalls.push({ method: 'email-available', ...details }),
            acquireIndependentUserEmailClaim: async (details) => identityCalls.push({ method: 'admin-claim', ...details })
        },
        activityLogger: async (_text, _tone, details) => { assert.equal(details.required, true); assert.equal(details.actorType, 'system'); },
        assertIdentityReady: () => true
    });

    assert.equal(result.created, true);
    assert.equal(created.email, 'warden@example.test');
    assert.equal(created.role, 'admin');
    assert.equal(created.passwordHash, 'test-hash:long-enough-test-password');
    assert.equal(existingStudents[0].role, 'student');
    assert.equal(existingStudents[1].role, 'admin');
});

test('provisioning refuses an email that already belongs to a student without changing it', async () => {
    const existingUser = { _id: 'existing-student-id', role: 'student', email: 'student@example.test' };
    let createCalled = false;
    const UserModel = { async create() { createCalled = true; throw new Error('Must not create or promote.'); } };

    const result = await provisionAdmin({
        UserModel,
        passwordHasher: () => 'unused',
        env: { INITIAL_ADMIN_EMAIL: 'STUDENT@example.test', INITIAL_ADMIN_PASSWORD: 'long-enough-test-password' },
        transaction: async (work) => work({ inTransaction: () => true }),
        claims: { assertEmailAvailable: async () => { throw Object.assign(new Error('owned'), { status: 409 }); } },
        assertIdentityReady: () => true
    });

    assert.deepEqual(result, { created: false, reason: 'account-exists' });
    assert.equal(existingUser.role, 'student');
    assert.equal(createCalled, false);
});

test('administrator provisioning requires explicit email and a long password', async () => {
    let lookups = 0;
    const UserModel = { findOne() { lookups += 1; throw new Error('Database must not be queried.'); } };
    await assert.rejects(provisionAdmin({ UserModel, passwordHasher: () => '', env: {} }), /INITIAL_ADMIN_EMAIL/);
    for (const INITIAL_ADMIN_PASSWORD of ['short', 'a'.repeat(14), 'a'.repeat(129), 123456789012345]) {
        await assert.rejects(provisionAdmin({
            UserModel,
            passwordHasher: () => '',
            env: { INITIAL_ADMIN_EMAIL: 'admin@example.test', INITIAL_ADMIN_PASSWORD }
        }), /INITIAL_ADMIN_PASSWORD/);
    }
    assert.equal(lookups, 0);
});

test('sample seeding refuses non-development environments before database access', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
        await assert.rejects(seedDatabase(), /restricted to NODE_ENV=development/);
    } finally {
        if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = originalNodeEnv;
    }
});

test('legacy users without isActive can still log in', async () => {
    const originalFindOne = User.findOne;
    const user = {
        _id: 'test-user-id',
        name: 'Test Student',
        email: 'student@example.test',
        role: 'student',
        passwordHash: await hashPassword('legacy-pass')
    };
    User.findOne = async (filter) => { assert.equal(filter.email, 'student@example.test'); return user; };

    try {
        identityCalls.length = 0;
        const res = responseHarness();
        await runLoginWithSessionMocks(user, { email: '  ＳＴＵＤＥＮＴ@Example.Test ', password: 'legacy-pass' }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.success, true);
        assert.equal(res.body.user.role, 'student');
        assert.ok(verifyToken(res.body.token));
        assert.equal(Object.hasOwn(res.body.user, 'passwordHash'), false);
        assert.equal(identityCalls.some((call) => call.method === 'login-verify' && call.email === 'student@example.test'), true);
    } finally {
        User.findOne = originalFindOne;
    }
});

test('active users can still log in', async () => {
    const originalFindOne = User.findOne;
    const user = {
        _id: 'active-user-id',
        name: 'Active Student',
        email: 'active@example.test',
        role: 'student',
        isActive: true,
        passwordHash: await hashPassword('correct-password')
    };
    User.findOne = async () => user;

    try {
        const res = responseHarness();
        await runLoginWithSessionMocks(user, { email: user.email, password: 'correct-password' }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.success, true);
        assert.ok(res.body.token);
    } finally {
        User.findOne = originalFindOne;
    }
});

test('disabled users cannot log in and receive no token', async () => {
    const originalFindOne = User.findOne;
    User.findOne = async () => ({
        _id: 'disabled-user-id',
        email: 'disabled@example.test',
        role: 'student',
        isActive: false,
        passwordHash: await hashPassword('correct-password')
    });

    try {
        identityCalls.length = 0;
        const res = responseHarness();
        await runLoginWithSessionMocks({ email: 'disabled@example.test', passwordHash: await hashPassword('correct-password'), isActive: false }, { email: 'disabled@example.test', password: 'correct-password' }, res);
        assert.equal(res.statusCode, 401);
        assert.deepEqual(res.body, { success: false, message: 'Invalid email or password.' });
        assert.equal(Object.hasOwn(res.body, 'token'), false);
        assert.equal(identityCalls.some((call) => call.method === 'login-verify'), false);
    } finally {
        User.findOne = originalFindOne;
    }
});

test('login rejects an incorrect password for an existing account', async () => {
    const originalFindOne = User.findOne;
    User.findOne = async () => ({
        email: 'student@example.test',
        passwordHash: await hashPassword('correct-password')
    });

    try {
        const res = responseHarness();
        await runLoginWithSessionMocks({ email: 'student@example.test', passwordHash: await hashPassword('correct-password') }, { email: 'student@example.test', password: 'wrong-password' }, res);
        assert.equal(res.statusCode, 401);
        assert.deepEqual(res.body, { success: false, message: 'Invalid email or password.' });
    } finally {
        User.findOne = originalFindOne;
    }
});

test('/auth/me includes only the linked Student document ID for Student accounts', async () => {
    const originals = { userFind: User.findById, studentExists: Student.exists };
    const studentId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    User.findById = async (id) => {
        assert.equal(String(id), String(userId));
        return { _id: userId, name: 'Student Example', email: 'student@example.test', role: 'student', studentId };
    };
    Student.exists = async (filter) => {
        assert.equal(String(filter._id), String(studentId));
        return { _id: studentId };
    };

    try {
        const res = responseHarness();
        await authController.me({ user: { id: String(userId) } }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(Object.keys(res.body.user).sort(), ['_id', 'email', 'institutionalPosition', 'name', 'role', 'studentId']);
        assert.equal(res.body.user.studentId, String(studentId));
        assert.equal(res.body.user.role, 'student');
    } finally {
        User.findById = originals.userFind;
        Student.exists = originals.studentExists;
    }
});

test('/auth/me preserves Admin and Staff user fields without adding studentId', async () => {
    const originals = { userFind: User.findById, studentExists: Student.exists };
    let role = 'admin';
    User.findById = async () => ({ _id: new mongoose.Types.ObjectId(), name: 'Operator', email: 'operator@example.test', role });
    Student.exists = async () => { throw new Error('Non-student accounts must not check a Student link.'); };

    try {
        for (role of ['admin', 'staff']) {
            const res = responseHarness();
            await authController.me({ user: { id: 'user-id' } }, res);
            assert.equal(res.statusCode, 200);
            assert.deepEqual(Object.keys(res.body.user).sort(), ['_id', 'email', 'institutionalPosition', 'name', 'role']);
            assert.equal(res.body.user.role, role);
        }
    } finally {
        User.findById = originals.userFind;
        Student.exists = originals.studentExists;
    }
});

test('/auth/me omits missing, invalid, or deleted Student links without querying invalid IDs', async () => {
    const originals = { userFind: User.findById, studentExists: Student.exists };
    let currentUser;
    let existsCalls = 0;
    User.findById = async () => currentUser;
    Student.exists = async (filter) => {
        existsCalls += 1;
        assert.equal(String(filter._id), String(currentUser.studentId));
        return null;
    };

    try {
        for (const studentId of [undefined, 'not-a-mongodb-id']) {
            currentUser = { _id: new mongoose.Types.ObjectId(), name: 'Unlinked', email: 'student@example.test', role: 'student', studentId };
            const res = responseHarness();
            await authController.me({ user: { id: 'user-id' } }, res);
            assert.equal(res.statusCode, 200);
            assert.equal(Object.hasOwn(res.body.user, 'studentId'), false);
        }
        assert.equal(existsCalls, 0);

        const deletedStudentId = new mongoose.Types.ObjectId();
        currentUser = { _id: new mongoose.Types.ObjectId(), name: 'Orphaned', email: 'student@example.test', role: 'student', studentId: deletedStudentId };
        const missingRecord = responseHarness();
        await authController.me({ user: { id: 'user-id' } }, missingRecord);
        assert.equal(missingRecord.statusCode, 200);
        assert.equal(Object.hasOwn(missingRecord.body.user, 'studentId'), false);
        assert.equal(existsCalls, 1);
    } finally {
        User.findById = originals.userFind;
        Student.exists = originals.studentExists;
    }
});

test('JWT verification accepts signed tokens and rejects tampered or expired tokens', () => {
    const token = signToken({ id: 'test-user-id', role: 'student' }, 60);
    assert.equal(verifyToken(token).id, 'test-user-id');
    assert.equal(verifyToken(`${token.slice(0, -1)}x`), null);
    assert.equal(verifyToken(signToken({ id: 'test-user-id' }, -1)), null);
});

test('auth middleware rejects missing, malformed, invalid and expired bearer tokens', async () => {
    const originalFindById = User.findById;
    let databaseQueried = false;
    User.findById = () => { databaseQueried = true; throw new Error('Invalid tokens must not query users.'); };

    try {
        const expiredToken = signToken({ id: 'test-user-id' }, -1);
        for (const authorization of [undefined, 'Basic abc', 'Bearer', 'Bearer invalid', `Bearer ${expiredToken}`]) {
            const res = responseHarness();
            let continued = false;
            await requireAuth({ headers: { authorization } }, res, () => { continued = true; });
            assert.equal(res.statusCode, 401);
            assert.equal(continued, false);
        }
        assert.equal(databaseQueried, false);
    } finally {
        User.findById = originalFindById;
    }
});

test('auth middleware rejects deleted and disabled accounts', async () => {
    const originalFindById = User.findById;
    const originalSessionUpdate = AuthSession.updateOne;
    let currentUser = null;
    User.findById = () => ({ select: async () => currentUser });
    AuthSession.updateOne = async () => ({ matchedCount: 1 });

    try {
        const token = `Bearer ${signToken({ id: '507f1f77bcf86cd799439011', role: 'admin', sid: 'A'.repeat(43) })}`;
        for (const account of [null, { _id: '507f1f77bcf86cd799439011', role: 'admin', isActive: false }]) {
            currentUser = account;
            const res = responseHarness();
            let continued = false;
            await requireAuth({ headers: { authorization: token } }, res, () => { continued = true; });
            assert.equal(res.statusCode, 401);
            assert.equal(continued, false);
        }
    } finally {
        User.findById = originalFindById;
        AuthSession.updateOne = originalSessionUpdate;
    }
});

test('auth middleware attaches active database user and uses its current role', async () => {
    const originalFindById = User.findById;
    const originalSessionUpdate = AuthSession.updateOne;
    const currentUser = { _id: '507f1f77bcf86cd799439011', name: 'Current User', role: 'staff' };
    let queriedId;
    let selectedFields;
    User.findById = (id) => {
        queriedId = id;
        return { select: async (fields) => { selectedFields = fields; return currentUser; } };
    };
    AuthSession.updateOne = async () => ({ matchedCount: 1 });

    try {
        const req = { headers: { authorization: `Bearer ${signToken({ id: '507f1f77bcf86cd799439011', role: 'admin', sid: 'B'.repeat(43) })}` } };
        const res = responseHarness();
        let continued = false;
        await requireAuth(req, res, () => { continued = true; });

        assert.equal(continued, true);
        assert.equal(queriedId, '507f1f77bcf86cd799439011');
        assert.equal(selectedFields, '_id name email role isActive studentId');
        assert.equal(req.user, currentUser);
        assert.equal(req.user.role, 'staff');
        assert.equal(req.user.isActive, undefined, 'legacy users without isActive remain active');

        const outdatedRoleRes = responseHarness();
        requireRole('admin')(req, outdatedRoleRes, () => {});
        assert.equal(outdatedRoleRes.statusCode, 403);
    } finally {
        User.findById = originalFindById;
        AuthSession.updateOne = originalSessionUpdate;
    }
});

test('auth middleware rejects a signed token with an invalid user ID without querying the database', async () => {
    const originalFindById = User.findById;
    let databaseQueried = false;
    User.findById = () => { databaseQueried = true; throw new Error('Invalid IDs must not query users.'); };

    try {
        const req = { headers: { authorization: `Bearer ${signToken({ id: 'not-an-object-id' })}` } };
        const res = responseHarness();
        let continued = false;
        await requireAuth(req, res, () => { continued = true; });

        assert.equal(res.statusCode, 401);
        assert.equal(continued, false);
        assert.equal(databaseQueried, false);
    } finally {
        User.findById = originalFindById;
    }
});

test('role middleware allows matching roles and denies mismatches or missing users', () => {
    const allowedRes = responseHarness();
    let allowed = false;
    requireRole('admin', 'staff')({ user: { role: 'staff' } }, allowedRes, () => { allowed = true; });
    assert.equal(allowed, true);

    const deniedRes = responseHarness();
    requireRole('admin')({ user: { role: 'student' } }, deniedRes, () => {});
    assert.equal(deniedRes.statusCode, 403);
    assert.deepEqual(deniedRes.body, { success: false, message: 'You do not have permission to perform this action.' });

    const missingRes = responseHarness();
    requireRole('admin')({}, missingRes, () => {});
    assert.equal(missingRes.statusCode, 401);
});

test('public registration rejects staff and admin roles before database access', async () => {
    const originalFindOne = User.findOne;
    let queried = false;
    User.findOne = async () => { queried = true; return null; };

    try {
        for (const role of ['staff', 'admin', 'owner']) {
            const res = responseHarness();
            await authController.register({ body: { name: 'Test User', email: 'test@example.test', password: 'valid-long-password', role } }, res);
            assert.equal(res.statusCode, 400);
            assert.equal(res.body.success, false);
        }
        assert.equal(queried, false);
    } finally {
        User.findOne = originalFindOne;
    }
});

test('public registration requires a registration code', async () => {
    const originalFindOne = User.findOne;
    let databaseQueried = false;
    User.findOne = async () => { databaseQueried = true; return null; };

    try {
        const res = responseHarness();
        await authController.register({
            body: { email: 'new@example.test', password: 'test-password' }
        }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(databaseQueried, false);
    } finally {
        User.findOne = originalFindOne;
    }
});

test('student registration rejects invalid new-password types and lengths before database access', async () => {
    const originalStartSession = mongoose.startSession;
    let sessionCalls = 0;
    mongoose.startSession = async () => { sessionCalls += 1; throw new Error('Invalid passwords must be rejected before database work.'); };
    try {
        for (const password of ['a'.repeat(14), 'a'.repeat(129), 123456789012345, { value: 'a'.repeat(20) }]) {
            const res = responseHarness();
            await authController.register({ body: { registrationCode: 'code', email: 'student@example.test', password } }, res);
            assert.equal(res.statusCode, 400);
            assert.match(res.body.message, /15 to 128/);
        }
        assert.equal(sessionCalls, 0);
    } finally {
        mongoose.startSession = originalStartSession;
    }
});

test('admin can generate codes for an eligible student without invalidating prior codes; only hashes are stored', async (t) => {
    const originals = {
        findStudent: Student.findById,
        findUser: User.findOne,
        createCode: RegistrationCode.create,
        findUserById: User.findById,
        activityCreate: Activity.create,
        startSession: mongoose.startSession
    };
    const studentId = '507f1f77bcf86cd799439011';
    const adminId = '507f1f77bcf86cd799439012';
    const student = { _id: studentId, name: 'Test Student', email: 'student@example.test' };
    const storedCodes = [];
    const activityEntries = [];
    let requestedStudent;
    const session = makeTransactionSession();
    mongoose.startSession = async () => session;
    Student.findById = (id) => ({ session: async (received) => { requestedStudent = id; assert.equal(received, session); return student; } });
    User.findOne = () => mockSessionQuery(null);
    RegistrationCode.create = async (documents, options) => { assert.equal(options.session, session); storedCodes.push(documents[0]); return documents; };
    Activity.create = async (documents, options) => { assert.equal(options.session, session); activityEntries.push(documents[0]); return documents; };
    User.findById = (id) => ({ select: async () => ({ _id: id, role: 'admin', isActive: true }) });

    const appForTest = express();
    appForTest.use('/api/auth', require('../routes/authRoutes'));
    const server = appForTest.listen(0);
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        Student.findById = originals.findStudent;
        User.findOne = originals.findUser;
        RegistrationCode.create = originals.createCode;
        User.findById = originals.findUserById;
        Activity.create = originals.activityCreate;
        mongoose.startSession = originals.startSession;
    });

    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/registration-codes/${studentId}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${signToken({ id: adminId, role: 'admin', sid: 'C'.repeat(43) })}` }
    });
    const body = await response.json();
    const secondResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/registration-codes/${studentId}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${signToken({ id: adminId, role: 'admin', sid: 'D'.repeat(43) })}` }
    });
    const secondBody = await secondResponse.json();

    assert.equal(response.status, 201);
    assert.equal(secondResponse.status, 201);
    assert.equal(requestedStudent, studentId);
    assert.equal(body.student._id, studentId);
    assert.equal(typeof body.registrationCode, 'string');
    assert.equal(storedCodes.length, 2);
    assert.notEqual(body.registrationCode, storedCodes[0].codeHash);
    assert.equal(storedCodes[0].codeHash, hashRegistrationCode(body.registrationCode));
    assert.equal(storedCodes[0].studentId, studentId);
    assert.equal(storedCodes[0].createdBy, adminId);
    assert.equal(storedCodes[0].expiresAt.getTime() - Date.now() <= 24 * 60 * 60 * 1000, true);
    assert.notEqual(body.registrationCode, secondBody.registrationCode);
    assert.equal(storedCodes[1].codeHash, hashRegistrationCode(secondBody.registrationCode));
    assert.equal(Object.hasOwn(body, 'codeHash'), false);
    assert.equal(activityEntries.length, 2);
    assert.equal(activityEntries[0].action, 'registration_code.create');
    assert.equal(activityEntries[0].resourceId, studentId);
    assert.equal(JSON.stringify(activityEntries).includes(body.registrationCode), false);
});

test('registration code hash and student-link schema constraints are unique', () => {
    assert.equal(RegistrationCode.schema.path('codeHash').options.unique, true);
    assert.equal(RegistrationCode.schema.path('codeHash').options.select, false);
    assert.equal(User.schema.path('studentId').options.unique, true);
    assert.equal(User.schema.path('studentId').options.sparse, true);
});

test('index readiness accepts all thirty-nine required index definitions without creating indexes', async () => {
    let createIndexCalls = 0;
    const collections = completeIndexCollections();
    for (const collection of Object.values(collections)) {
        collection.createIndex = async () => { createIndexCalls += 1; };
    }

    assert.equal(REQUIRED_INDEXES.length, 39);
    assert.equal(await verifyIndexReadiness(collections), true);
    assert.equal(createIndexCalls, 0);
});

test('index readiness rejects missing and incompatible required indexes', async () => {
    const collections = completeIndexCollections();
    collections.User = indexCollection([
        { key: { email: 1 }, unique: false },
        { key: { studentId: 1 }, unique: true, sparse: false }
    ]);
    collections.RegistrationCode = indexCollection([]);
    collections.Student = indexCollection([
        { key: { email: 1 }, unique: true, partialFilterExpression: { email: { $exists: true } } },
        { key: { registrationNumber: 1 }, unique: true, expireAfterSeconds: 60 }
    ]);
    collections.Hostel = indexCollection([]);
    collections.Room = indexCollection([{ key: { hostelId: 1, number: 1 }, unique: true, collation: { locale: 'en' } }]);
    collections.Bed = indexCollection([]);
    collections.Allotment = indexCollection([]);
    collections.Payment = indexCollection([]);
    collections.MaintenanceTicket = indexCollection([]);
    collections.VisitorVisit = indexCollection([{ key: { studentId: 1, createdAt: -1, _id: -1 }, unique: true }]);
    collections.Notice = indexCollection([]);
    collections.Complaint = indexCollection([]);

    await assert.rejects(verifyIndexReadiness(collections), (error) => {
        assert.equal(error.name, 'IndexReadinessError');
        assert.match(error.message, /User\.email/);
        assert.match(error.message, /User\.studentId/);
        assert.match(error.message, /RegistrationCode\.codeHash/);
        assert.match(error.message, /Student\.email/);
        assert.match(error.message, /Student\.registrationNumber/);
        assert.match(error.message, /Hostel\.code/);
        assert.match(error.message, /Room\.number/);
        assert.match(error.message, /Room\.hostelId\+number/);
        assert.match(error.message, /Bed\.roomId\+label/);
        assert.match(error.message, /Allotment\.studentId/);
        assert.match(error.message, /Allotment\.bedId/);
        assert.match(error.message, /Payment\.transactionId/);
        assert.match(error.message, /MaintenanceTicket\.ticketId/);
        assert.match(error.message, /VisitorVisit\.studentId\+createdAt\+_id/);
        assert.match(error.message, /VisitorVisit\.status\+expectedArrivalAt\+createdAt/);
        assert.match(error.message, /Notice\.status\+createdAt\+_id/);
        assert.match(error.message, /Notice\.status\+audienceType\+audienceRoles\+publishedAt\+_id/);
        assert.match(error.message, /Complaint\.studentId\+createdAt\+_id/);
        assert.match(error.message, /Complaint\.status\+createdAt\+_id/);
        assert.match(error.message, /Complaint\.assignedTo\+status\+createdAt\+_id/);
        assert.match(error.message, /will not create, replace, or drop indexes/);
        return true;
    });
});

test('index readiness accepts MongoDB metadata that omits unique=false and rejects unique visitor indexes', async () => {
    const collections = completeIndexCollections();
    assert.equal(await verifyIndexReadiness(collections), true);
    collections.VisitorVisit = indexCollection([
        { key: { studentId: 1, createdAt: -1, _id: -1 }, unique: true },
        { key: { status: 1, expectedArrivalAt: 1, createdAt: 1 } },
        { key: { createdAt: -1, _id: -1 } }
    ]);
    await assert.rejects(verifyIndexReadiness(collections), /VisitorVisit\.studentId\+createdAt\+_id/);
});

test('server does not listen or accept registration traffic when index readiness fails', async () => {
    let listenCalled = false;
    let disconnectCalled = false;
    const incompleteCollections = completeIndexCollections();
    incompleteCollections.Room = indexCollection([]);

    await assert.rejects(startServer({
        connect: async () => {},
        verifyTransactions: async () => true,
        verifyIndexes: () => verifyIndexReadiness(incompleteCollections),
        verifyCounters: async () => true,
        verifyHousing: async () => true,
        verifyIdentity: async () => true,
        disconnect: async () => { disconnectCalled = true; },
        listen: async () => { listenCalled = true; },
        port: 0
    }), /Database index readiness failed/);
    assert.equal(listenCalled, false);
    assert.equal(disconnectCalled, true);
});

const transactionReadinessConnection = (hello, { probeError, endError } = {}) => {
    const events = [];
    const session = {
        async withTransaction(work, options) {
            events.push(['transaction', options]);
            if (probeError) throw probeError;
            return work();
        },
        async endSession() {
            events.push(['endSession']);
            if (endError) throw endError;
        }
    };
    const connection = {
        db: {
            admin: () => ({ command: async () => hello }),
            collection: (name) => ({
                findOne: async (_filter, options) => {
                    events.push(['findOne', name, options]);
                    return null;
                }
            })
        },
        startSession: async () => {
            events.push(['startSession']);
            return session;
        }
    };
    return { connection, events };
};

test('transaction readiness accepts writable replica sets and mongos after read-only transaction probes', async () => {
    for (const hello of [
        { setName: 'hmsRs', isWritablePrimary: true },
        { msg: 'isdbgrid', isWritablePrimary: true }
    ]) {
        const { connection, events } = transactionReadinessConnection(hello);
        assert.equal(await verifyTransactionReadiness({ connection }), true);
        assert.deepEqual(events.map(([name]) => name), ['startSession', 'transaction', 'findOne', 'endSession']);
        assert.equal(events[2][1], User.collection.collectionName);
        assert.equal(events[2][2].projection._id, 1);
        assert.equal(events[3][0], 'endSession');
    }
});

test('transaction readiness rejects standalone and non-writable topologies before opening a session', async () => {
    for (const hello of [
        { isWritablePrimary: true },
        { setName: 'hmsRs', isWritablePrimary: false },
        { msg: 'isdbgrid', isWritablePrimary: false }
    ]) {
        const { connection, events } = transactionReadinessConnection(hello);
        await assert.rejects(verifyTransactionReadiness({ connection }), /standalone MongoDB is unsupported/);
        assert.deepEqual(events, []);
    }
});

test('transaction probe failures are sanitized and always close the session', async () => {
    const { connection, events } = transactionReadinessConnection(
        { setName: 'hmsRs', isWritablePrimary: true },
        { probeError: new Error('private database detail') }
    );
    await assert.rejects(verifyTransactionReadiness({ connection }), (error) => {
        assert.equal(error.name, 'DatabaseReadinessError');
        assert.match(error.message, /read-only transaction probe did not complete/);
        assert.doesNotMatch(error.message, /private database detail/);
        return true;
    });
    assert.equal(events.at(-1)[0], 'endSession');

    const cleanupFailure = transactionReadinessConnection(
        { setName: 'hmsRs', isWritablePrimary: true },
        { probeError: new Error('private database detail'), endError: new Error('cleanup detail') }
    );
    await assert.rejects(verifyTransactionReadiness({ connection: cleanupFailure.connection }), (error) => {
        assert.match(error.message, /probe session also could not be closed/);
        assert.doesNotMatch(error.message, /private database detail|cleanup detail/);
        return true;
    });
});

const mockCollection = (records) => ({
    find(_filter, options) {
        const field = Object.keys(options.projection).find((key) => options.projection[key] === 1);
        return {
            async *[Symbol.asyncIterator]() {
                for (const value of records) yield { [field]: value };
            },
            async close() {}
        };
    }
});

const counterReadinessMocks = ({ paymentSequence = 0, maintenanceSequence = 0, payments = [], tickets = [], missingCounter } = {}) => {
    const sequences = { payment: paymentSequence, maintenance: maintenanceSequence };
    return {
        counterCollection: {
            async findOne({ _id }) {
                if (_id === missingCounter) return null;
                return { _id, sequence: sequences[_id] };
            }
        },
        paymentCollection: mockCollection(payments),
        maintenanceCollection: mockCollection(tickets)
    };
};

test('counter readiness requires both documents and valid nonnegative safe-integer sequences', async () => {
    await assert.rejects(verifyIdentifierCounterReadiness(counterReadinessMocks({ missingCounter: 'payment' })), /required payment counter is missing/);
    await assert.rejects(verifyIdentifierCounterReadiness(counterReadinessMocks({ missingCounter: 'maintenance' })), /required maintenance counter is missing/);
    for (const invalidSequence of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '4']) {
        await assert.rejects(
            verifyIdentifierCounterReadiness(counterReadinessMocks({ paymentSequence: invalidSequence })),
            /nonnegative safe integer/
        );
    }
    await assert.rejects(
        verifyIdentifierCounterReadiness(counterReadinessMocks({ maintenanceSequence: -1 })),
        /maintenance counter sequence must be a nonnegative safe integer/
    );
});

test('counter readiness rejects lagging counters and unsafe existing identifier suffixes', async () => {
    await assert.rejects(
        verifyIdentifierCounterReadiness(counterReadinessMocks({ paymentSequence: 8957, payments: ['TX-10000'] })),
        /payment counter is behind existing TX- identifiers/
    );
    await assert.rejects(
        verifyIdentifierCounterReadiness(counterReadinessMocks({ payments: ['TX-9007199254740992'] })),
        /unsafe numeric suffix/
    );
});

test('counter readiness compares numeric suffixes and preserves valid counters ahead of existing identifiers', async () => {
    assert.ok(numericSuffixSequence('TX-11000', { prefix: 'TX-', offset: 1042 })
        > numericSuffixSequence('TX-9999', { prefix: 'TX-', offset: 1042 }));
    const result = await verifyIdentifierCounterReadiness(counterReadinessMocks({
        paymentSequence: 9000,
        maintenanceSequence: 80,
        payments: ['TX-9999', 'TX-10000'],
        tickets: ['MR-99', 'MR-100']
    }));
    assert.equal(result.payment.sequence, 9000);
    assert.equal(result.payment.minimumSequence, 8958);
    assert.equal(result.payment.nextIdentifier, 'TX-10043');
    assert.equal(result.maintenance.sequence, 80);
    assert.equal(result.maintenance.minimumSequence, 69);
    assert.equal(result.maintenance.nextIdentifier, 'MR-112');
});

test('server verifies readiness in order and never listens after a failed prerequisite', async () => {
    const events = [];
    await startServer({
        connect: async () => { events.push('connect'); },
        verifyTransactions: async () => { events.push('transactions'); },
        verifyIndexes: async () => { events.push('indexes'); },
        verifyCounters: async () => { events.push('counters'); },
        verifyHousing: async () => { events.push('housing'); },
        verifyIdentity: async () => { events.push('identity'); },
        listen: async () => { events.push('listen'); return 'server'; },
        port: 0
    });
    assert.deepEqual(events, ['connect', 'transactions', 'indexes', 'counters', 'housing', 'identity', 'listen']);

    for (const failureAt of ['transactions', 'indexes', 'counters', 'housing', 'identity']) {
        const failedEvents = [];
        await assert.rejects(startServer({
            connect: async () => { failedEvents.push('connect'); },
            verifyTransactions: async () => {
                failedEvents.push('transactions');
                if (failureAt === 'transactions') throw new Error('transaction readiness failed safely');
            },
            verifyIndexes: async () => {
                failedEvents.push('indexes');
                if (failureAt === 'indexes') throw new Error('index readiness failed safely');
            },
            verifyCounters: async () => {
                failedEvents.push('counters');
                if (failureAt === 'counters') throw new Error('counter readiness failed safely');
            },
            verifyHousing: async () => {
                failedEvents.push('housing');
                if (failureAt === 'housing') throw new Error('housing readiness failed safely');
            },
            verifyIdentity: async () => {
                failedEvents.push('identity');
                if (failureAt === 'identity') throw new Error('identity readiness failed safely');
            },
            disconnect: async () => { failedEvents.push('disconnect'); },
            listen: async () => { failedEvents.push('listen'); },
            port: 0
        }), /readiness failed safely/);
        assert.equal(failedEvents.includes('listen'), false);
        assert.equal(failedEvents.at(-1), 'disconnect');
    }
});

test('staff and students receive 403 when attempting to generate registration codes', async (t) => {
    const originalFindById = User.findById;
    const originalStudentFind = Student.findById;
    let studentLookups = 0;
    User.findById = (id) => ({
        select: async () => ({ _id: id, role: id.endsWith('013') ? 'staff' : 'student', isActive: true })
    });
    Student.findById = async () => { studentLookups += 1; return null; };

    const appForTest = express();
    appForTest.use('/api/auth', require('../routes/authRoutes'));
    const server = appForTest.listen(0);
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        User.findById = originalFindById;
        Student.findById = originalStudentFind;
    });

    const studentId = '507f1f77bcf86cd799439011';
    for (const [id, role] of [['507f1f77bcf86cd799439013', 'staff'], ['507f1f77bcf86cd799439014', 'student']]) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/registration-codes/${studentId}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${signToken({ id, role, sid: 'E'.repeat(43) })}` }
        });
        assert.equal(response.status, 403);
    }
    assert.equal(studentLookups, 0);
});

test('registration-code generation rejects nonexistent and already-linked students', async () => {
    const originals = { findStudent: Student.findById, findUser: User.findOne, createCode: RegistrationCode.create, startSession: mongoose.startSession };
    let currentStudent = null;
    let codeCreated = false;
    mongoose.startSession = async () => makeTransactionSession();
    Student.findById = () => mockSessionQuery(currentStudent);
    User.findOne = () => mockSessionQuery({ _id: 'linked-user' });
    RegistrationCode.create = async () => { codeCreated = true; };

    try {
        const missingRes = responseHarness();
        await authController.createRegistrationCode({ params: { studentId: '507f1f77bcf86cd799439011' }, user: { _id: 'admin-id' } }, missingRes);
        assert.equal(missingRes.statusCode, 404);

        currentStudent = { _id: '507f1f77bcf86cd799439011', name: 'Student', email: 'student@example.test' };
        const linkedRes = responseHarness();
        await authController.createRegistrationCode({ params: { studentId: currentStudent._id }, user: { _id: 'admin-id' } }, linkedRes);
        assert.equal(linkedRes.statusCode, 409);
        assert.equal(codeCreated, false);
    } finally {
        Student.findById = originals.findStudent;
        User.findOne = originals.findUser;
        RegistrationCode.create = originals.createCode;
        mongoose.startSession = originals.startSession;
    }
});

test('valid registration code creates a student account linked to its associated student', async () => {
    const originals = {
        userFindOne: User.findOne,
        userCreate: User.create,
        studentFind: Student.findById,
        codeFind: RegistrationCode.findOne,
        codeConsume: RegistrationCode.findOneAndUpdate,
        activityCreate: Activity.create,
        startSession: mongoose.startSession
    };
    const student = { _id: '507f1f77bcf86cd799439011', name: 'Linked Student', email: 'linked@example.test' };
    const code = { _id: 'code-record-id', studentId: student._id, expiresAt: new Date(Date.now() + 60_000) };
    const plaintext = 'valid-registration-code';
    let created;
    const activityDocuments = [];
    let activityOptions;
    const session = makeTransactionSession();
    mongoose.startSession = async () => session;
    User.findOne = () => mockSessionQuery(null);
    User.create = async (documents, options) => {
        assert.equal(options.session, session);
        created = documents[0];
        return [{ _id: 'new-user-id', ...created }];
    };
    Student.findById = () => mockSessionQuery(student);
    RegistrationCode.findOne = (query) => ({
        select() { return this; },
        async session(receivedSession) {
            assert.equal(receivedSession, session);
            assert.equal(query.codeHash, hashRegistrationCode(plaintext));
            assert.equal(query.consumedAt, null);
            assert.ok(query.expiresAt.$gt instanceof Date);
            return code;
        }
    });
    RegistrationCode.findOneAndUpdate = (query, update) => ({
        async session(receivedSession) {
            assert.equal(receivedSession, session);
            assert.equal(query._id, code._id);
            assert.equal(update.$set.consumedAt instanceof Date, true);
            return code;
        }
    });
    Activity.create = async (documents, options) => { activityDocuments.push(...documents); activityOptions = options; return documents; };

    try {
        identityCalls.length = 0;
        const res = responseHarness();
        await authController.register({ body: { registrationCode: plaintext, email: student.email, password: 'strong-passphrase' } }, res);
        assert.equal(res.statusCode, 201);
        assert.equal(created.name, student.name);
        assert.equal(created.email, student.email);
        assert.equal(created.role, 'student');
        assert.equal(created.studentId, student._id);
        assert.ok(res.body.token);
        assert.equal(activityOptions.session, session);
        const activityDocument = activityDocuments.find((entry) => entry.action === 'account.register');
        const sessionActivity = activityDocuments.find((entry) => entry.action === 'auth.session.create');
        assert.ok(activityDocument);
        assert.ok(sessionActivity);
        assert.equal(activityDocument.actorId, 'new-user-id');
        assert.equal(activityDocument.actorRole, 'student');
        assert.equal(activityDocument.resourceType, 'user');
        assert.equal(activityDocument.resourceId, 'new-user-id');
        assert.equal(sessionActivity.resourceType, 'auth_session');
        assert.doesNotMatch(JSON.stringify(activityDocuments), /strong-passphrase|valid-registration-code/);
        assert.equal(identityCalls.some((call) => call.method === 'email-validate' && call.session === session), true);
        assert.equal(identityCalls.some((call) => call.method === 'email-attach' && call.session === session && String(call.userId) === 'new-user-id'), true);
    } finally {
        User.findOne = originals.userFindOne;
        User.create = originals.userCreate;
        Student.findById = originals.studentFind;
        RegistrationCode.findOne = originals.codeFind;
        RegistrationCode.findOneAndUpdate = originals.codeConsume;
        Activity.create = originals.activityCreate;
        mongoose.startSession = originals.startSession;
    }
});

test('invalid, expired, and reused registration codes are rejected', async () => {
    const originals = { codeFind: RegistrationCode.findOne, startSession: mongoose.startSession };
    let lookupCount = 0;
    const session = makeTransactionSession();
    mongoose.startSession = async () => session;
    RegistrationCode.findOne = (query) => ({
        select() { return this; },
        async session(receivedSession) {
            lookupCount += 1;
            assert.equal(receivedSession, session);
            assert.equal(query.consumedAt, null);
            assert.ok(query.expiresAt.$gt instanceof Date);
            return null;
        }
    });

    try {
        for (const registrationCode of ['invalid-code', 'expired-code', 'used-code']) {
            const res = responseHarness();
        await authController.register({ body: { registrationCode, email: 'student@example.test', password: 'valid-long-password' } }, res);
            assert.equal(res.statusCode, 400);
            assert.match(res.body.message, /invalid, expired, or already used/);
        }
        assert.equal(lookupCount, 3);
    } finally {
        RegistrationCode.findOne = originals.codeFind;
        mongoose.startSession = originals.startSession;
    }
});

test('registration rejects duplicate email, missing fields, submitted student IDs, and privileged roles', async () => {
    const originals = {
        userFindOne: User.findOne,
        studentFind: Student.findById,
        codeFind: RegistrationCode.findOne,
        codeConsume: RegistrationCode.findOneAndUpdate,
        startSession: mongoose.startSession,
        validateEmailOwnership: identityClaims.validateEmailOwnership
    };
    const student = { _id: '507f1f77bcf86cd799439011', name: 'Student', email: 'student@example.test' };
    const code = { _id: 'code-record-id', studentId: student._id };
    let consumeCalls = 0;
    const session = makeTransactionSession();
    mongoose.startSession = async () => session;
    RegistrationCode.findOne = () => ({ select() { return this; }, session: async () => code });
    Student.findById = () => mockSessionQuery(student);
    User.findOne = () => mockSessionQuery(null);
    identityClaims.validateEmailOwnership = async ({ linkedUserId }) => {
        if (linkedUserId === null) throw Object.assign(new Error('identity already owned'), { status: 409 });
        return true;
    };
    RegistrationCode.findOneAndUpdate = () => ({ session: async () => { consumeCalls += 1; return code; } });

    try {
        const missing = responseHarness();
        await authController.register({ body: { email: 'student@example.test', password: 'valid-long-password' } }, missing);
        assert.equal(missing.statusCode, 400);

        for (const body of [
            { registrationCode: 'valid', email: 'student@example.test', password: 'valid-long-password', studentId: '507f1f77bcf86cd799439099' },
            { registrationCode: 'valid', email: 'student@example.test', password: 'valid-long-password', role: 'staff' },
            { registrationCode: 'valid', email: 'student@example.test', password: 'valid-long-password', role: 'admin' }
        ]) {
            const res = responseHarness();
            await authController.register({ body }, res);
            assert.equal(res.statusCode, 400);
        }

        const duplicate = responseHarness();
        await authController.register({ body: { registrationCode: 'valid', email: 'student@example.test', password: 'valid-long-password' } }, duplicate);
        assert.equal(duplicate.statusCode, 409);
        assert.equal(consumeCalls, 0);
    } finally {
        User.findOne = originals.userFindOne;
        Student.findById = originals.studentFind;
        RegistrationCode.findOne = originals.codeFind;
        RegistrationCode.findOneAndUpdate = originals.codeConsume;
        mongoose.startSession = originals.startSession;
        identityClaims.validateEmailOwnership = originals.validateEmailOwnership;
    }
});

test('concurrent registration attempts cannot consume the same code successfully', async () => {
    const originals = {
        userFindOne: User.findOne,
        userCreate: User.create,
        studentFind: Student.findById,
        codeFind: RegistrationCode.findOne,
        codeConsume: RegistrationCode.findOneAndUpdate,
        activityCreate: Activity.create,
        startSession: mongoose.startSession
    };
    const student = { _id: '507f1f77bcf86cd799439011', name: 'Concurrent Student', email: 'concurrent@example.test' };
    const code = { _id: 'one-code-record', studentId: student._id };
    let consumed = false;
    let createCalls = 0;
    mongoose.startSession = async () => makeTransactionSession();
    User.findOne = () => mockSessionQuery(null);
    User.create = async (documents) => {
        createCalls += 1;
        return [{ _id: `user-${createCalls}`, ...documents[0] }];
    };
    Student.findById = () => mockSessionQuery(student);
    RegistrationCode.findOne = () => ({ select() { return this; }, session: async () => code });
    RegistrationCode.findOneAndUpdate = () => ({
        session: async () => {
            if (consumed) return null;
            consumed = true;
            return code;
        }
    });
    Activity.create = async () => ({});

    try {
        const requests = [1, 2].map(() => {
            const res = responseHarness();
            return authController.register({ body: { registrationCode: 'same-code', email: student.email, password: 'valid-long-password' } }, res)
                .then(() => res);
        });
        const responses = await Promise.all(requests);
        assert.deepEqual(responses.map((res) => res.statusCode).sort(), [201, 400]);
        assert.equal(createCalls, 1);
    } finally {
        User.findOne = originals.userFindOne;
        User.create = originals.userCreate;
        Student.findById = originals.studentFind;
        RegistrationCode.findOne = originals.codeFind;
        RegistrationCode.findOneAndUpdate = originals.codeConsume;
        Activity.create = originals.activityCreate;
        mongoose.startSession = originals.startSession;
    }
});

test('User creation failure rolls back registration-code consumption', async () => {
    const originals = {
        userFindOne: User.findOne,
        userCreate: User.create,
        studentFind: Student.findById,
        codeFind: RegistrationCode.findOne,
        codeConsume: RegistrationCode.findOneAndUpdate,
        startSession: mongoose.startSession
    };
    const student = { _id: '507f1f77bcf86cd799439011', name: 'Rollback Student', email: 'rollback@example.test' };
    const code = { _id: 'rollback-code', studentId: student._id };
    let consumed = false;
    let rolledBack = false;
    const session = makeTransactionSession({ onRollback: () => { rolledBack = true; consumed = false; } });
    mongoose.startSession = async () => session;
    RegistrationCode.findOne = () => ({ select() { return this; }, session: async () => code });
    Student.findById = () => mockSessionQuery(student);
    User.findOne = () => mockSessionQuery(null);
    RegistrationCode.findOneAndUpdate = () => ({ session: async () => { consumed = true; return code; } });
    User.create = async () => { throw new Error('Simulated User insert failure.'); };

    try {
        const res = responseHarness();
        await authController.register({ body: { registrationCode: 'rollback-code', email: student.email, password: 'valid-long-password' } }, res);
        assert.equal(res.statusCode, 503);
        assert.equal(rolledBack, true);
        assert.equal(consumed, false);
    } finally {
        User.findOne = originals.userFindOne;
        User.create = originals.userCreate;
        Student.findById = originals.studentFind;
        RegistrationCode.findOne = originals.codeFind;
        RegistrationCode.findOneAndUpdate = originals.codeConsume;
        mongoose.startSession = originals.startSession;
    }
});

test('duplicate email and studentId insert errors return 409 and roll back code consumption', async () => {
    const originals = {
        userFindOne: User.findOne,
        userCreate: User.create,
        studentFind: Student.findById,
        codeFind: RegistrationCode.findOne,
        codeConsume: RegistrationCode.findOneAndUpdate,
        startSession: mongoose.startSession
    };
    const student = { _id: '507f1f77bcf86cd799439011', name: 'Duplicate Student', email: 'duplicate@example.test' };

    try {
        for (const duplicateField of ['email', 'studentId']) {
            const code = { _id: `duplicate-${duplicateField}`, studentId: student._id };
            let consumed = false;
            let rolledBack = false;
            mongoose.startSession = async () => makeTransactionSession({ onRollback: () => { rolledBack = true; consumed = false; } });
            RegistrationCode.findOne = () => ({ select() { return this; }, session: async () => code });
            Student.findById = () => mockSessionQuery(student);
            User.findOne = () => mockSessionQuery(null);
            RegistrationCode.findOneAndUpdate = () => ({ session: async () => { consumed = true; return code; } });
            User.create = async () => {
                const error = new Error('Simulated duplicate key.');
                error.code = 11000;
                error.keyPattern = { [duplicateField]: 1 };
                throw error;
            };

            const res = responseHarness();
            await authController.register({ body: { registrationCode: `code-${duplicateField}`, email: student.email, password: 'valid-long-password' } }, res);
            assert.equal(res.statusCode, 409);
            assert.deepEqual(res.body, { success: false, message: 'An account already exists for this email or student.' });
            assert.equal(rolledBack, true);
            assert.equal(consumed, false);
        }
    } finally {
        User.findOne = originals.userFindOne;
        User.create = originals.userCreate;
        Student.findById = originals.studentFind;
        RegistrationCode.findOne = originals.codeFind;
        RegistrationCode.findOneAndUpdate = originals.codeConsume;
        mongoose.startSession = originals.startSession;
    }
});

test('different codes for the same student redeem concurrently with at most one account', async () => {
    const originals = {
        userFindOne: User.findOne,
        userCreate: User.create,
        studentFind: Student.findById,
        codeFind: RegistrationCode.findOne,
        codeConsume: RegistrationCode.findOneAndUpdate,
        activityCreate: Activity.create,
        startSession: mongoose.startSession
    };
    const student = { _id: '507f1f77bcf86cd799439011', name: 'Two Codes Student', email: 'two-codes@example.test' };
    const records = new Map([
        [hashRegistrationCode('code-one'), { _id: 'code-one-id', studentId: student._id, consumed: false }],
        [hashRegistrationCode('code-two'), { _id: 'code-two-id', studentId: student._id, consumed: false }]
    ]);
    const users = [];
    let nextUserId = 0;
    mongoose.startSession = async () => {
        const session = makeTransactionSession({
            onRollback: () => {
                if (session.codeRecord) session.codeRecord.consumed = false;
                if (session.insertedUser) users.splice(users.indexOf(session.insertedUser), 1);
            }
        });
        return session;
    };
    RegistrationCode.findOne = (query) => ({
        select() { return this; },
        async session(session) {
            const record = records.get(query.codeHash);
            session.codeRecord = record;
            return record && !record.consumed ? record : null;
        }
    });
    RegistrationCode.findOneAndUpdate = (query) => ({
        async session(session) {
            const record = Array.from(records.values()).find((item) => item._id === query._id);
            if (!record || record.consumed) return null;
            record.consumed = true;
            session.codeRecord = record;
            return record;
        }
    });
    Student.findById = () => mockSessionQuery(student);
    User.findOne = () => mockSessionQuery(null);
    User.create = async (documents, { session }) => {
        const document = documents[0];
        if (users.some((user) => user.email === document.email || String(user.studentId) === String(document.studentId))) {
            const error = new Error('Mock unique index violation.');
            error.code = 11000;
            throw error;
        }
        const createdUser = { _id: `linked-${++nextUserId}`, ...document };
        users.push(createdUser);
        session.insertedUser = createdUser;
        return [createdUser];
    };
    Activity.create = async () => ({});

    try {
        const results = await Promise.all(['code-one', 'code-two'].map((registrationCode) => {
            const res = responseHarness();
            return authController.register({ body: { registrationCode, email: student.email, password: 'valid-long-password' } }, res)
                .then(() => res);
        }));

        assert.deepEqual(results.map((res) => res.statusCode).sort(), [201, 409]);
        assert.equal(users.length, 1);
        assert.equal(Array.from(records.values()).filter((record) => record.consumed).length, 1);
    } finally {
        User.findOne = originals.userFindOne;
        User.create = originals.userCreate;
        Student.findById = originals.studentFind;
        RegistrationCode.findOne = originals.codeFind;
        RegistrationCode.findOneAndUpdate = originals.codeConsume;
        Activity.create = originals.activityCreate;
        mongoose.startSession = originals.startSession;
    }
});

test('transaction-unavailable errors return 503 without a non-transactional fallback', async () => {
    const originals = {
        startSession: mongoose.startSession,
        codeFind: RegistrationCode.findOne,
        userCreate: User.create
    };
    let codeLookupCalls = 0;
    let userCreateCalls = 0;
    const unavailable = Object.assign(new Error('Transaction numbers are only allowed on a replica set member or mongos'), {
        code: 20,
        codeName: 'IllegalOperation'
    });
    mongoose.startSession = async () => makeTransactionSession({ transactionError: unavailable });
    RegistrationCode.findOne = () => { codeLookupCalls += 1; throw new Error('No fallback query expected.'); };
    User.create = async () => { userCreateCalls += 1; };

    try {
        const res = responseHarness();
        await authController.register({ body: { registrationCode: 'valid-code', email: 'student@example.test', password: 'valid-long-password' } }, res);
        assert.equal(res.statusCode, 503);
        assert.match(res.body.message, /replica set or sharded deployment/);
        assert.equal(codeLookupCalls, 0);
        assert.equal(userCreateCalls, 0);
    } finally {
        mongoose.startSession = originals.startSession;
        RegistrationCode.findOne = originals.codeFind;
        User.create = originals.userCreate;
    }
});

test('authentication rate limiter rejects requests beyond its configured window limit', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1 });
    let continued = 0;
    const req = { ip: 'test-client', socket: { remoteAddress: 'test-client' } };
    const res = {
        statusCode: 200,
        headers: {},
        set(name, value) { this.headers[name] = value; return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };

    limiter(req, res, () => { continued += 1; });
    limiter(req, res, () => { continued += 1; });

    assert.equal(continued, 1);
    assert.equal(res.statusCode, 429);
    assert.ok(res.headers['Retry-After']);
});

test('authentication rate limiter cleans expired entries and caps unique addresses', async () => {
    const cleanupLimiter = createRateLimiter({ windowMs: 5, max: 1, maxEntries: 1, cleanupIntervalMs: 0 });
    const invoke = (limiter, ip) => {
        const res = {
            statusCode: 200,
            set() { return this; },
            status(code) { this.statusCode = code; return this; },
            json() { return this; }
        };
        limiter({ ip, socket: { remoteAddress: ip } }, res, () => {});
        return res.statusCode;
    };

    assert.equal(invoke(cleanupLimiter, 'first-client'), 200);
    assert.equal(cleanupLimiter.entryCount(), 1);
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(invoke(cleanupLimiter, 'second-client'), 200);
    assert.equal(cleanupLimiter.entryCount(), 1);

    const boundedLimiter = createRateLimiter({ windowMs: 60_000, max: 1, maxEntries: 1 });
    assert.equal(invoke(boundedLimiter, 'known-client'), 200);
    assert.equal(invoke(boundedLimiter, 'new-client'), 429);
    assert.equal(boundedLimiter.entryCount(), 1);
});

test('forwarded client addresses affect rate limiting only when an explicit proxy is trusted', async (t) => {
    const makeProxyApp = (trustedProxy) => {
        const application = express();
        application.set('trust proxy', trustedProxy);
        const limiter = createRateLimiter({ windowMs: 60_000, max: 1 });
        application.get('/', limiter, (_req, res) => res.sendStatus(200));
        return application.listen(0);
    };
    const untrusted = makeProxyApp(false);
    const trusted = makeProxyApp(['127.0.0.1']);
    t.after(async () => {
        await Promise.all([untrusted, trusted].map((server) => new Promise((resolve) => server.close(resolve))));
    });
    const call = (server, address) => fetch(`http://127.0.0.1:${server.address().port}/`, { headers: { 'X-Forwarded-For': address } });
    assert.equal((await call(untrusted, '198.51.100.10')).status, 200);
    assert.equal((await call(untrusted, '198.51.100.11')).status, 429);
    assert.equal((await call(trusted, '198.51.100.20')).status, 200);
    assert.equal((await call(trusted, '198.51.100.21')).status, 200);
});

test('graceful shutdown drains once, bounds the wait, and reports failures without details', async () => {
    const originalExitCode = process.exitCode;
    try {
        let closeCalls = 0;
        let disconnectCalls = 0;
        const successMessages = [];
        const shutdown = createGracefulShutdown({
            server: { listening: true, close(callback) { closeCalls += 1; setImmediate(() => callback()); } },
            disconnect: async () => { disconnectCalls += 1; },
            log: (message) => successMessages.push(message)
        });
        const first = shutdown('SIGTERM');
        const second = shutdown('SIGINT');
        assert.equal(first, second);
        await first;
        assert.equal(closeCalls, 1);
        assert.equal(disconnectCalls, 1);
        assert.ok(successMessages.some((message) => message.includes('SIGTERM')));

        let forcedClose = 0;
        let timedOutDisconnect = 0;
        await createGracefulShutdown({
            server: { listening: true, close() {}, closeAllConnections() { forcedClose += 1; } },
            disconnect: async () => { timedOutDisconnect += 1; },
            httpTimeoutMs: 5,
            log: () => {}
        })('SIGTERM');
        assert.equal(forcedClose, 1);
        assert.equal(timedOutDisconnect, 1);

        process.exitCode = 0;
        const messages = [];
        await createGracefulShutdown({
            server: { listening: false },
            disconnect: async () => { throw new Error('credential-bearing internal detail'); },
            log: (message) => messages.push(message)
        })('SIGINT');
        assert.equal(process.exitCode, 1);
        assert.ok(messages.some((message) => message.includes('could not close the MongoDB connection cleanly')));
        assert.doesNotMatch(messages.join(' '), /credential-bearing/);

        process.exitCode = 0;
        let closedConnection = false;
        const closeMessages = [];
        await createGracefulShutdown({
            server: { listening: true, close(callback) { setImmediate(() => callback(new Error('private HTTP detail'))); } },
            disconnect: async () => { closedConnection = true; },
            log: (message) => closeMessages.push(message)
        })('SIGTERM');
        assert.equal(closedConnection, true);
        assert.equal(process.exitCode, 1);
        assert.doesNotMatch(closeMessages.join(' '), /private HTTP detail/);
        assert.ok(closeMessages.some((message) => message.includes('HTTP server close error')));
    } finally {
        process.exitCode = originalExitCode;
    }
});

test('shutdown bounds a stalled MongoDB disconnect and keeps CLI deadline idempotent', async () => {
    const originalExitCode = process.exitCode;
    const messages = [];
    let disconnectCalls = 0;
    let forcedExits = 0;
    const shutdown = createGracefulShutdown({
        server: { listening: false },
        disconnect: () => { disconnectCalls += 1; return new Promise(() => {}); },
        disconnectTimeoutMs: 5,
        overallTimeoutMs: 30,
        forceExit: () => { forcedExits += 1; },
        log: (message) => messages.push(message)
    });
    try {
        const first = shutdown('SIGTERM');
        const repeated = shutdown('SIGINT');
        assert.equal(first, repeated);
        await first;
        assert.equal(disconnectCalls, 1);
        assert.equal(forcedExits, 0, 'The overall CLI deadline remains active after the MongoDB timeout.');
        await new Promise((resolve) => setTimeout(resolve, 35));
        assert.equal(forcedExits, 1);
        assert.ok(messages.some((message) => message.includes('could not close the MongoDB connection cleanly')));
        assert.ok(messages.some((message) => message.includes('overall deadline')));
        assert.doesNotMatch(messages.join(' '), /credential|password|mongodb:|secret/i);
    } finally {
        process.exitCode = originalExitCode;
    }
});

test('API app protects routes and applies the configured CORS policy without connecting to MongoDB', async (t) => {
    assert.equal(app.get('trust proxy'), false);
    const server = app.listen(0);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const unauthorized = await fetch(`${baseUrl}/api/students`);
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(unauthorized.headers.get('content-security-policy'), "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");

    const allowed = await fetch(`${baseUrl}/api/test`, { headers: { Origin: 'http://localhost:5173' } });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:5173');

    const rejected = await fetch(`${baseUrl}/api/test`, { headers: { Origin: 'https://untrusted.example' } });
    assert.equal(rejected.status, 403);
    assert.deepEqual(await rejected.json(), { success: false, message: 'Origin is not allowed.' });

    const oversized = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: 'x'.repeat(33 * 1024) })
    });
    assert.equal(oversized.status, 413);
    assert.deepEqual(await oversized.json(), { success: false, message: 'Request body is too large.' });

    const malformed = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{'
    });
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { success: false, message: 'Invalid JSON request body.' });

    for (let attempt = 0; attempt < 10; attempt += 1) {
        const response = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Forwarded-For': `198.51.100.${attempt + 1}`
            },
            body: JSON.stringify({ email: '', password: '' })
        });
        assert.equal(response.status, 400);
    }
    const limited = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.99' },
        body: JSON.stringify({ email: '', password: '' })
    });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));

    const missingRoute = await fetch(`${baseUrl}/not-a-route`);
    assert.equal(missingRoute.status, 404);
    assert.deepEqual(await missingRoute.json(), { success: false, message: 'Route not found.' });
    assert.equal(Object.hasOwn(require('../server'), 'config'), false);
});

test('database schemas enforce required values, references, date formats, and room capacity', async () => {
    assert.equal(User.schema.path('studentId').options.ref, 'Student');
    assert.equal(Payment.schema.path('studentId').options.ref, 'Student');
    assert.equal(Payment.schema.path('studentId').options.default, undefined);
    assert.equal(MaintenanceTicket.schema.path('studentId').options.ref, 'Student');
    assert.equal(MaintenanceTicket.schema.path('studentId').options.default, undefined);
    assert.equal(CheckInRecord.schema.path('studentId').options.ref, 'Student');

    const missingStudent = new Student({ email: 'x@example.test' });
    await assert.rejects(missingStudent.validate(), (error) => Boolean(error.errors.name && error.errors.registrationNumber && error.errors.phone && error.errors.department));

    const invalidDate = new Payment({ transactionId: 'TX-test', student: 'Test', reg: 'REG-test', description: 'Rent', amount: 10, date: '2025-02-30' });
    await assert.rejects(invalidDate.validate(), (error) => Boolean(error.errors.date));
    const invalidAmount = new Payment({ transactionId: 'TX-test2', student: 'Test', reg: 'REG-test', description: 'Rent', amount: Infinity, date: '2025-02-28' });
    await assert.rejects(invalidAmount.validate(), (error) => Boolean(error.errors.amount));

    const missingCheckInDetails = new CheckInRecord({ studentId: new mongoose.Types.ObjectId(), studentName: 'Test', type: 'checkin', date: '2025-02-28', roomNumber: '101' });
    await assert.rejects(missingCheckInDetails.validate(), (error) => Boolean(error.errors.bed && error.errors.idDocument));
    const invalidCheckout = new CheckInRecord({ studentId: new mongoose.Types.ObjectId(), studentName: 'Test', type: 'checkout', date: '2025-02-28', roomNumber: '101' });
    await assert.rejects(invalidCheckout.validate(), (error) => Boolean(error.errors.keysReturned));

    const overfull = new Room({ number: 'T-1', type: 'Double', floor: 1, capacity: 2, occupied: 2, unavailable: 1 });
    await assert.rejects(overfull.validate(), (error) => Boolean(error.errors.occupied));
    const nonIntegerFloor = new Room({ number: 'T-2', type: 'Single', floor: 1.5, capacity: 1 });
    await assert.rejects(nonIntegerFloor.validate(), (error) => Boolean(error.errors.floor));
});

test('database schemas declare canonical housing references and query-supporting indexes', () => {
    const keysOf = (model) => model.schema.indexes().map(([keys, options]) => ({ keys, options }));
    assert.ok(keysOf(Student).some(({ keys, options }) => keys.email === 1 && options.unique));
    assert.ok(keysOf(Student).some(({ keys, options }) => keys.registrationNumber === 1 && options.unique));
    assert.ok(keysOf(Room).some(({ keys, options }) => Object.keys(keys).length === 1 && keys.number === 1 && options.unique));
    assert.ok(keysOf(Room).some(({ keys, options }) => keys.hostelId === 1 && keys.number === 1 && options.unique));
    assert.ok(keysOf(Bed).some(({ keys, options }) => keys.roomId === 1 && keys.label === 1 && options.unique));
    assert.ok(keysOf(Allotment).some(({ keys, options }) => keys.studentId === 1 && options.unique && options.partialFilterExpression?.status === 'active'));
    assert.equal(Room.schema.path('hostelId').options.ref, 'Hostel');
    assert.equal(Bed.schema.path('roomId').options.ref, 'Room');
    assert.equal(Allotment.schema.path('studentId').options.ref, 'Student');
    assert.equal(Allotment.schema.path('roomId').options.ref, 'Room');
    assert.equal(Allotment.schema.path('bedId').options.ref, 'Bed');
    assert.ok(keysOf(Payment).some(({ keys }) => keys.studentId === 1 && keys.createdAt === -1));
    assert.ok(keysOf(MaintenanceTicket).some(({ keys }) => keys.studentId === 1 && keys.createdAt === -1));
    assert.ok(keysOf(CheckInRecord).some(({ keys }) => keys.studentId === 1 && keys.createdAt === -1));
    assert.ok(keysOf(Activity).some(({ keys }) => keys.createdAt === -1));
    assert.equal(User.schema.path('studentId').options.unique, true);
    assert.equal(User.schema.path('studentId').options.sparse, true);
    assert.equal(RegistrationCode.schema.path('codeHash').options.unique, true);
    assert.equal(Student.schema.path('roomNumber').instance, 'String');
    assert.equal(Room.schema.path('occupants').instance, 'Array');
});

test('development seed rejects partially populated collections before making writes', async () => {
    const models = { Hostel, Student, Room, Bed, Allotment, Payment, MaintenanceTicket, Activity, IdentityClaim: require('../models/IdentityClaim') };
    const originals = {
        nodeEnv: process.env.NODE_ENV,
        methods: Object.fromEntries(Object.values(models).map((model) => [model.modelName, model.countDocuments]))
    };
    const writes = [];
    const mockSession = { mocked: true };
    process.env.NODE_ENV = 'development';
    Object.values(models).forEach((model, index) => {
        model.countDocuments = async (_filter, options) => {
            assert.equal(options.session, mockSession);
            return index === 0 ? 1 : 0;
        };
        model.insertMany = async (...args) => writes.push([model.modelName, args]);
    });
    try {
        await assert.rejects(seedDatabase({
            models,
            runTransaction: async (work) => work(mockSession)
        }), (error) => error.code === 'HMS_SEED_UNSAFE_STATE');
        assert.equal(writes.length, 0);
    } finally {
        if (originals.nodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = originals.nodeEnv;
        Object.values(models).forEach((model) => { model.countDocuments = originals.methods[model.modelName]; });
    }
});

test('database connection errors are sanitized and do not expose the configured URI', async () => {
    const originalConnect = mongoose.connect;
    const secretUri = 'mongodb://private-user:private-password@example.invalid:27017/private-db';
    mongoose.connect = async () => { throw new Error(`Connection rejected: ${secretUri}`); };
    try {
        await assert.rejects(connectDB(), (error) => {
            assert.match(error.message, /Verify MONGO_URI and database availability/);
            assert.doesNotMatch(error.message, /private-user|private-password|example\.invalid/);
            return true;
        });
    } finally {
        mongoose.connect = originalConnect;
    }
});

test('payment creation stores the canonical Student reference and legacy string fields', async () => {
    const originals = { findOne: Student.findOne, count: Payment.countDocuments, counter: IdentifierCounter.findOneAndUpdate, create: Payment.create, activity: Activity.create };
    const student = { _id: new mongoose.Types.ObjectId(), name: 'Canonical Student', registrationNumber: 'REG-1' };
    let inserted;
    let activity;
    let countCalls = 0;
    Student.findOne = async () => student;
    Payment.countDocuments = async () => { countCalls += 1; throw new Error('count-based fallback must not run'); };
    IdentifierCounter.findOneAndUpdate = async (filter, update) => {
        assert.deepEqual(filter, { _id: 'payment' });
        assert.deepEqual(update, { $inc: { sequence: 1 } });
        return { sequence: 1 };
    };
    Payment.create = async (document) => { inserted = document; return document; };
    Activity.create = async (document) => { activity = document; };
    try {
        const res = responseHarness();
        await paymentController.createPayment({ user: { _id: new mongoose.Types.ObjectId(), name: 'Staff User', role: 'staff' }, body: { student: 'untrusted display', reg: ' REG-1 ', description: 'Rent', amount: 50, date: '2025-06-01' } }, res);
        assert.equal(res.statusCode, 201);
        assert.equal(countCalls, 0);
        assert.equal(String(inserted.studentId), String(student._id));
        assert.equal(inserted.student, student.name);
        assert.equal(inserted.reg, student.registrationNumber);
        assert.equal(inserted.transactionId, 'TX-1043');
        assert.equal(activity.action, 'payment.create');
        assert.equal(activity.actorRole, 'staff');
        assert.equal(String(activity.resourceId), String(inserted._id));
        assert.equal(Object.hasOwn(activity, 'amount'), false);
        assert.equal(JSON.stringify(activity).includes('Canonical Student'), false);
    } finally {
        Student.findOne = originals.findOne;
        Payment.countDocuments = originals.count;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        Payment.create = originals.create;
        Activity.create = originals.activity;
    }
});

test('payment creation rejects malformed deterministic inputs before lookup, allocation, persistence, or activity', async () => {
    const originals = { findOne: Student.findOne, counter: IdentifierCounter.findOneAndUpdate, create: Payment.create, activity: Activity.create };
    let lookupCalls = 0;
    let allocationCalls = 0;
    let createCalls = 0;
    let activityCalls = 0;
    Student.findOne = async () => { lookupCalls += 1; return { _id: new mongoose.Types.ObjectId(), name: 'Student', registrationNumber: 'REG-1' }; };
    IdentifierCounter.findOneAndUpdate = async () => { allocationCalls += 1; return { sequence: allocationCalls }; };
    Payment.create = async () => { createCalls += 1; return { _id: new mongoose.Types.ObjectId() }; };
    Activity.create = async () => { activityCalls += 1; };
    try {
        const base = { student: 'Student', reg: 'REG-1', description: 'Rent', amount: 10, date: '2024-02-29' };
        const invalidAmounts = [true, false, '', '   ', '10', '1e3', '0x10', null, [], {}, -1, NaN, Infinity, -Infinity];
        for (const amount of invalidAmounts) {
            const res = responseHarness();
            await paymentController.createPayment({ user: { role: 'staff' }, body: { ...base, amount } }, res);
            assert.equal(res.statusCode, 400, `Expected amount ${String(amount)} to be rejected.`);
            assert.equal(res.body.message, 'Amount must be a finite non-negative number.');
        }

        for (const date of ['2023-02-29', '2024-02-30', 'not-a-date', 20240229, null]) {
            const res = responseHarness();
            await paymentController.createPayment({ user: { role: 'staff' }, body: { ...base, date } }, res);
            assert.equal(res.statusCode, 400, `Expected date ${String(date)} to be rejected.`);
        }

        for (const status of ['Cancelled', '', null, 1, {}]) {
            const res = responseHarness();
            await paymentController.createPayment({ user: { role: 'staff' }, body: { ...base, status } }, res);
            assert.equal(res.statusCode, 400, `Expected status ${String(status)} to be rejected.`);
        }

        for (const override of [
            { student: 42 }, { reg: ['REG-1'] }, { description: {} },
            { student: '   ' }, { reg: '   ' }, { description: '   ' }
        ]) {
            const res = responseHarness();
            await paymentController.createPayment({ user: { role: 'staff' }, body: { ...base, ...override } }, res);
            assert.equal(res.statusCode, 400);
            assert.equal(res.body.message, 'All payment fields are required.');
        }

        const missingAmount = responseHarness();
        await paymentController.createPayment({ user: { role: 'staff' }, body: { ...base, amount: undefined } }, missingAmount);
        assert.equal(missingAmount.statusCode, 400);
        assert.equal(lookupCalls, 0);
        assert.equal(allocationCalls, 0);
        assert.equal(createCalls, 0);
        assert.equal(activityCalls, 0);
    } finally {
        Student.findOne = originals.findOne;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        Payment.create = originals.create;
        Activity.create = originals.activity;
    }
});

test('payment creation accepts zero, integer, and decimal numbers with valid calendar dates and default status', async () => {
    const originals = { findOne: Student.findOne, counter: IdentifierCounter.findOneAndUpdate, create: Payment.create, activity: Activity.create };
    const student = { _id: new mongoose.Types.ObjectId(), name: 'Canonical Student', registrationNumber: 'REG-1' };
    const stored = [];
    let sequence = 0;
    Student.findOne = async (filter) => { assert.deepEqual(filter, { registrationNumber: 'REG-1' }); return student; };
    IdentifierCounter.findOneAndUpdate = async () => ({ sequence: ++sequence });
    Payment.create = async (document) => { stored.push(document); return { ...document, _id: new mongoose.Types.ObjectId() }; };
    Activity.create = async () => {};
    try {
        for (const amount of [0, 7, 12.75]) {
            const res = responseHarness();
            await paymentController.createPayment({
                user: { role: 'staff' },
                body: { student: 'Student', reg: ' REG-1 ', description: ' Rent ', amount, date: '2024-02-29' }
            }, res);
            assert.equal(res.statusCode, 201);
            assert.equal(res.body.data.amount, amount);
            assert.equal(res.body.data.status, 'Upcoming');
            assert.equal(res.body.data.date, '2024-02-29');
        }
        assert.deepEqual(stored.map((payment) => payment.amount), [0, 7, 12.75]);
        assert.equal(sequence, 3);
    } finally {
        Student.findOne = originals.findOne;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        Payment.create = originals.create;
        Activity.create = originals.activity;
    }
});

test('payment creation maps unexpected lookup and persistence failures to sanitized 500 responses', async () => {
    const originals = { findOne: Student.findOne, counter: IdentifierCounter.findOneAndUpdate, create: Payment.create, activity: Activity.create };
    const secret = 'private database diagnostic';
    const payload = { student: 'Student', reg: 'REG-1', description: 'Rent', amount: 10, date: '2024-02-29' };
    let allocationCalls = 0;
    let activityCalls = 0;
    try {
        Student.findOne = async () => { throw new Error(secret); };
        IdentifierCounter.findOneAndUpdate = async () => { allocationCalls += 1; return { sequence: allocationCalls }; };
        Payment.create = async () => { throw new Error('must not persist after lookup failure'); };
        Activity.create = async () => { activityCalls += 1; };
        const lookupFailure = responseHarness();
        await paymentController.createPayment({ user: { role: 'staff' }, body: payload }, lookupFailure);
        assert.equal(lookupFailure.statusCode, 500);
        assert.equal(JSON.stringify(lookupFailure.body).includes(secret), false);
        assert.equal(allocationCalls, 0);

        Student.findOne = async () => ({ _id: new mongoose.Types.ObjectId(), name: 'Student', registrationNumber: 'REG-1' });
        for (const makeError of [
            () => new Error(secret),
            () => { const error = new Error(secret); error.code = 11000; return error; }
        ]) {
            const persistenceError = makeError();
            Payment.create = async () => { throw persistenceError; };
            const persistenceFailure = responseHarness();
            await paymentController.createPayment({ user: { role: 'staff' }, body: payload }, persistenceFailure);
            assert.equal(persistenceFailure.statusCode, 500);
            assert.equal(JSON.stringify(persistenceFailure.body).includes(secret), false);
            assert.equal(JSON.stringify(persistenceFailure.body).includes('11000'), false);
        }
        assert.equal(activityCalls, 0);
    } finally {
        Student.findOne = originals.findOne;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        Payment.create = originals.create;
        Activity.create = originals.activity;
    }
});

test('payment status update rejects malformed ObjectIds before querying and keeps valid missing IDs at 404', async () => {
    const originals = { find: Payment.findOneAndUpdate, activity: Activity.create };
    let queries = 0;
    let updateCall;
    let activityCalls = 0;
    const updatedPayment = { _id: new mongoose.Types.ObjectId(), transactionId: 'TX-original' };
    Payment.findOneAndUpdate = async (...args) => {
        queries += 1;
        updateCall = args;
        return queries === 1 ? null : updatedPayment;
    };
    Activity.create = async () => { activityCalls += 1; };
    try {
        const malformed = responseHarness();
        await paymentController.updatePaymentStatus({ user: { role: 'staff' }, params: { id: 'not-an-object-id' }, body: { status: 'Paid' } }, malformed);
        assert.equal(malformed.statusCode, 400);
        assert.equal(queries, 0);

        const nonexistent = responseHarness();
        await paymentController.updatePaymentStatus({ user: { role: 'staff' }, params: { id: new mongoose.Types.ObjectId().toString() }, body: { status: 'Paid' } }, nonexistent);
        assert.equal(nonexistent.statusCode, 404);
        assert.equal(queries, 1);

        const valid = responseHarness();
        const id = new mongoose.Types.ObjectId().toString();
        await paymentController.updatePaymentStatus({
            user: { _id: new mongoose.Types.ObjectId(), role: 'staff' },
            params: { id },
            body: { status: 'Paid', transactionId: 'TX-forged', amount: 1, studentId: new mongoose.Types.ObjectId() }
        }, valid);
        assert.equal(valid.statusCode, 200);
        assert.equal(queries, 2);
        assert.deepEqual(updateCall[0], { _id: id, recordType: { $ne: 'fee_settlement' } });
        assert.deepEqual(updateCall[1], { status: 'Paid' });
        assert.deepEqual(updateCall[2], { new: true, runValidators: true });
        assert.equal(activityCalls, 1);
    } finally {
        Payment.findOneAndUpdate = originals.find;
        Activity.create = originals.activity;
    }
});

test('payment creation keeps Activity logging best-effort after persistence', async () => {
    const originals = { findOne: Student.findOne, counter: IdentifierCounter.findOneAndUpdate, create: Payment.create, activity: Activity.create };
    Student.findOne = async () => ({ _id: new mongoose.Types.ObjectId(), name: 'Student', registrationNumber: 'REG-1' });
    IdentifierCounter.findOneAndUpdate = async () => ({ sequence: 1 });
    Payment.create = async (document) => ({ ...document, _id: new mongoose.Types.ObjectId() });
    Activity.create = async () => { throw new Error('activity unavailable'); };
    try {
        const res = responseHarness();
        await paymentController.createPayment({
            user: { _id: new mongoose.Types.ObjectId(), role: 'staff' },
            body: { student: 'Student', reg: 'REG-1', description: 'Rent', amount: 0, date: '2024-02-29' }
        }, res);
        assert.equal(res.statusCode, 201);
        assert.ok(res.body.data.transactionId);
    } finally {
        Student.findOne = originals.findOne;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        Payment.create = originals.create;
        Activity.create = originals.activity;
    }
});

test('payment creation rejects a client-supplied transaction ID without creating a record', async () => {
    const originals = { findOne: Student.findOne, counter: IdentifierCounter.findOneAndUpdate, create: Payment.create, activity: Activity.create };
    let studentLookupCalls = 0;
    let counterCalls = 0;
    let paymentCreateCalls = 0;
    let activityCalls = 0;
    Student.findOne = async () => { studentLookupCalls += 1; return { _id: new mongoose.Types.ObjectId(), name: 'Student', registrationNumber: 'REG-1' }; };
    IdentifierCounter.findOneAndUpdate = async () => { counterCalls += 1; return { sequence: 1 }; };
    Payment.create = async () => { paymentCreateCalls += 1; };
    Activity.create = async () => { activityCalls += 1; };
    try {
        const res = responseHarness();
        await paymentController.createPayment({
            user: { _id: new mongoose.Types.ObjectId(), role: 'staff' },
            body: { student: 'Student', reg: 'REG-1', description: 'Rent', amount: 50, date: '2025-06-01', transactionId: 'TX-client' }
        }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.message, 'Transaction IDs are assigned by the server.');
        assert.equal(studentLookupCalls, 0);
        assert.equal(counterCalls, 0);
        assert.equal(paymentCreateCalls, 0);
        assert.equal(activityCalls, 0);
    } finally {
        Student.findOne = originals.findOne;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        Payment.create = originals.create;
        Activity.create = originals.activity;
    }
});

test('payment creation does not create a record when transaction ID allocation fails', async () => {
    const originals = { findOne: Student.findOne, counter: IdentifierCounter.findOneAndUpdate, create: Payment.create };
    const student = { _id: new mongoose.Types.ObjectId(), name: 'Student', registrationNumber: 'REG-1' };
    let paymentCreateCalls = 0;
    Student.findOne = async () => student;
    IdentifierCounter.findOneAndUpdate = async () => null;
    Payment.create = async () => { paymentCreateCalls += 1; };
    try {
        const res = responseHarness();
        await paymentController.createPayment({
            user: { _id: new mongoose.Types.ObjectId(), role: 'staff' },
            body: { student: 'Student', reg: 'REG-1', description: 'Rent', amount: 50, date: '2025-06-01' }
        }, res);
        assert.equal(res.statusCode, 503);
        assert.equal(paymentCreateCalls, 0);
    } finally {
        Student.findOne = originals.findOne;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        Payment.create = originals.create;
    }
});

test('payment creation retains role authorization and required-field validation', async () => {
    const originals = { findOne: Student.findOne, counter: IdentifierCounter.findOneAndUpdate, create: Payment.create };
    let studentLookupCalls = 0;
    let paymentCreateCalls = 0;
    Student.findOne = async () => { studentLookupCalls += 1; return null; };
    IdentifierCounter.findOneAndUpdate = async () => ({ sequence: 1 });
    Payment.create = async () => { paymentCreateCalls += 1; };
    try {
        const forbiddenResponse = responseHarness();
        await paymentController.createPayment({
            user: { _id: new mongoose.Types.ObjectId(), role: 'student' },
            body: { student: 'Student', reg: 'REG-1', description: 'Rent', amount: 50, date: '2025-06-01' }
        }, forbiddenResponse);
        assert.equal(forbiddenResponse.statusCode, 403);
        assert.equal(studentLookupCalls, 0);

        const invalidResponse = responseHarness();
        await paymentController.createPayment({
            user: { _id: new mongoose.Types.ObjectId(), role: 'staff' },
            body: {}
        }, invalidResponse);
        assert.equal(invalidResponse.statusCode, 400);
        assert.equal(invalidResponse.body.message, 'All payment fields are required.');
        assert.equal(studentLookupCalls, 0);
        assert.equal(paymentCreateCalls, 0);
    } finally {
        Student.findOne = originals.findOne;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        Payment.create = originals.create;
    }
});

test('student maintenance creation takes its optional Student reference from authenticated user context', async () => {
    const originals = { count: MaintenanceTicket.countDocuments, counter: IdentifierCounter.findOneAndUpdate, create: MaintenanceTicket.create, activity: Activity.create, studentExists: Student.exists };
    const studentId = new mongoose.Types.ObjectId();
    let inserted;
    let countCalls = 0;
    MaintenanceTicket.countDocuments = async () => { countCalls += 1; throw new Error('count-based fallback must not run'); };
    IdentifierCounter.findOneAndUpdate = async (filter) => { assert.deepEqual(filter, { _id: 'maintenance' }); return { sequence: 1 }; };
    MaintenanceTicket.create = async (document) => { inserted = document; return document; };
    Activity.create = async () => ({});
    Student.exists = async () => true;
    try {
        const res = responseHarness();
        await maintenanceController.createTicket({
            user: { role: 'student', studentId },
            body: { room: '101', issue: 'Light', studentId: new mongoose.Types.ObjectId() }
        }, res);
        assert.equal(res.statusCode, 201);
        assert.equal(countCalls, 0);
        assert.equal(String(inserted.studentId), String(studentId));
        assert.equal(inserted.ticketId, 'MR-32');
        assert.equal(inserted.priority, 'Medium');
        assert.equal(inserted.status, 'Open');
    } finally {
        MaintenanceTicket.countDocuments = originals.count;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        MaintenanceTicket.create = originals.create;
        Activity.create = originals.activity;
        Student.exists = originals.studentExists;
    }
});

test('student maintenance creation rejects client-supplied priority and status without writing', async () => {
    const originals = { counter: IdentifierCounter.findOneAndUpdate, create: MaintenanceTicket.create, activity: Activity.create, studentExists: Student.exists };
    let createCalls = 0;
    IdentifierCounter.findOneAndUpdate = async () => ({ sequence: 1 });
    MaintenanceTicket.create = async () => { createCalls += 1; return {}; };
    Activity.create = async () => ({});
    Student.exists = async () => true;
    try {
        for (const unauthorizedField of [{ priority: 'High' }, { status: 'Resolved' }, { priority: 'Low', status: 'Cancelled' }]) {
            const res = responseHarness();
            await maintenanceController.createTicket({
                user: { role: 'student', studentId: new mongoose.Types.ObjectId() },
                body: { room: '101', issue: 'Light is broken', ...unauthorizedField }
            }, res);
            assert.equal(res.statusCode, 400);
            assert.match(res.body.message, /cannot set maintenance priority or status/i);
        }
        assert.equal(createCalls, 0);
    } finally {
        IdentifierCounter.findOneAndUpdate = originals.counter;
        MaintenanceTicket.create = originals.create;
        Activity.create = originals.activity;
        Student.exists = originals.studentExists;
    }
});

test('admin and staff may still choose maintenance priority on creation', async () => {
    const originals = { count: MaintenanceTicket.countDocuments, counter: IdentifierCounter.findOneAndUpdate, create: MaintenanceTicket.create, activity: Activity.create };
    let inserted;
    let sequence = 0;
    let countCalls = 0;
    MaintenanceTicket.countDocuments = async () => { countCalls += 1; throw new Error('count-based fallback must not run'); };
    IdentifierCounter.findOneAndUpdate = async () => ({ sequence: ++sequence });
    MaintenanceTicket.create = async (document) => { inserted = document; return document; };
    Activity.create = async () => ({});
    try {
        for (const role of ['admin', 'staff']) {
            const res = responseHarness();
            await maintenanceController.createTicket({
                user: { role },
                body: { room: '101', issue: 'Light is broken', priority: 'High' }
            }, res);
            assert.equal(res.statusCode, 201);
            assert.equal(countCalls, 0);
            assert.equal(inserted.priority, 'High');
            assert.equal(inserted.status, 'Open');
        }
    } finally {
        MaintenanceTicket.countDocuments = originals.count;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        MaintenanceTicket.create = originals.create;
        Activity.create = originals.activity;
    }
});

test('maintenance creation rejects deterministic invalid fields before lookup, allocation, persistence, or activity', async () => {
    const originals = {
        exists: Student.exists,
        counter: IdentifierCounter.findOneAndUpdate,
        create: MaintenanceTicket.create,
        activity: Activity.create
    };
    let lookupCalls = 0;
    let allocationCalls = 0;
    let createCalls = 0;
    let activityCalls = 0;
    Student.exists = async () => { lookupCalls += 1; return true; };
    IdentifierCounter.findOneAndUpdate = async () => { allocationCalls += 1; return { sequence: allocationCalls }; };
    MaintenanceTicket.create = async () => { createCalls += 1; return {}; };
    Activity.create = async () => { activityCalls += 1; };
    try {
        const base = { room: '101', issue: 'Light broken' };
        const invalidPayloads = [
            ...[123, true, [], {}, null, '   '].map((room) => ({ ...base, room })),
            ...[123, false, [], {}, null, ' \t '].map((issue) => ({ ...base, issue })),
            ...[123, false, [], {}, null].map((notes) => ({ ...base, notes })),
            ...['', null, false, 0, [], {}, '2024-02-30', '2023-02-29'].map((date) => ({ ...base, date })),
            ...['Urgent', '', null, true, [], {}].map((priority) => ({ ...base, priority }))
        ];

        for (const body of invalidPayloads) {
            const res = responseHarness();
            await maintenanceController.createTicket({ user: { role: 'staff' }, body }, res);
            assert.equal(res.statusCode, 400, `Expected invalid payload to be rejected: ${JSON.stringify(body)}`);
        }

        for (const body of [{ issue: 'Missing room' }, { room: '101' }, null, []]) {
            const res = responseHarness();
            await maintenanceController.createTicket({ user: { role: 'staff' }, body }, res);
            assert.equal(res.statusCode, 400);
        }

        assert.equal(lookupCalls, 0);
        assert.equal(allocationCalls, 0);
        assert.equal(createCalls, 0);
        assert.equal(activityCalls, 0);
    } finally {
        Student.exists = originals.exists;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        MaintenanceTicket.create = originals.create;
        Activity.create = originals.activity;
    }
});

test('maintenance creation preserves default values, trimming, leap dates, ignored IDs, and allowed priority', async () => {
    const originals = {
        counter: IdentifierCounter.findOneAndUpdate,
        create: MaintenanceTicket.create,
        activity: Activity.create
    };
    const inserted = [];
    let sequence = 0;
    IdentifierCounter.findOneAndUpdate = async () => ({ sequence: ++sequence });
    MaintenanceTicket.create = async (document) => {
        inserted.push(document);
        return { ...document, _id: new mongoose.Types.ObjectId() };
    };
    Activity.create = async () => {};
    try {
        const admin = responseHarness();
        const forgedStudentId = new mongoose.Types.ObjectId();
        await maintenanceController.createTicket({
            user: { role: 'admin', _id: new mongoose.Types.ObjectId() },
            body: {
                room: ' Laundry ', issue: ' Broken light ', priority: 'High', status: 'Resolved',
                date: '2024-02-29', notes: ' note ', ticketId: 'MR-client', studentId: forgedStudentId
            }
        }, admin);
        assert.equal(admin.statusCode, 201);
        assert.equal(inserted[0].room, 'Laundry');
        assert.equal(inserted[0].issue, 'Broken light');
        assert.equal(inserted[0].priority, 'High');
        assert.equal(inserted[0].status, 'Open');
        assert.equal(inserted[0].date, '2024-02-29');
        assert.equal(inserted[0].notes, 'note');
        assert.equal(inserted[0].ticketId, 'MR-32');
        assert.equal(inserted[0].studentId, undefined);

        const expectedToday = todayInCampusTimeZone();
        const staff = responseHarness();
        await maintenanceController.createTicket({
            user: { role: 'staff', _id: new mongoose.Types.ObjectId() },
            body: { room: 'Kitchen', issue: 'Fan noise', notes: '' }
        }, staff);
        assert.equal(staff.statusCode, 201);
        assert.equal(inserted[1].priority, 'Medium');
        assert.equal(inserted[1].status, 'Open');
        assert.equal(inserted[1].date, expectedToday);
        assert.equal(inserted[1].notes, '');
        assert.equal(sequence, 2);
    } finally {
        IdentifierCounter.findOneAndUpdate = originals.counter;
        MaintenanceTicket.create = originals.create;
        Activity.create = originals.activity;
    }
});

test('maintenance creation distinguishes missing Student links from lookup failures and internal persistence errors', async () => {
    const originals = {
        exists: Student.exists,
        counter: IdentifierCounter.findOneAndUpdate,
        create: MaintenanceTicket.create,
        activity: Activity.create
    };
    const studentId = new mongoose.Types.ObjectId();
    const secret = 'private database diagnostic';
    const body = { room: '101', issue: 'Light broken' };
    let allocationCalls = 0;
    let createCalls = 0;
    let activityCalls = 0;
    Student.exists = async () => false;
    IdentifierCounter.findOneAndUpdate = async () => ({ sequence: ++allocationCalls });
    MaintenanceTicket.create = async () => { createCalls += 1; return {}; };
    Activity.create = async () => { activityCalls += 1; };
    try {
        const missingLink = responseHarness();
        await maintenanceController.createTicket({ user: { role: 'student' }, body }, missingLink);
        assert.equal(missingLink.statusCode, 403);
        const missingStudent = responseHarness();
        await maintenanceController.createTicket({ user: { role: 'student', studentId }, body }, missingStudent);
        assert.equal(missingStudent.statusCode, 403);
        assert.equal(allocationCalls, 0);

        Student.exists = async () => { throw new Error(secret); };
        const lookupFailure = responseHarness();
        await maintenanceController.createTicket({ user: { role: 'student', studentId }, body }, lookupFailure);
        assert.equal(lookupFailure.statusCode, 500);
        assert.equal(JSON.stringify(lookupFailure.body).includes(secret), false);
        assert.equal(allocationCalls, 0);

        Student.exists = async () => true;
        const persistenceErrors = [
            Object.assign(new Error(secret), { code: 11000 }),
            Object.assign(new Error(secret), { name: 'ValidationError' }),
            new Error(secret)
        ];
        for (const error of persistenceErrors) {
            MaintenanceTicket.create = async () => { throw error; };
            const failure = responseHarness();
            await maintenanceController.createTicket({ user: { role: 'student', studentId }, body }, failure);
            assert.equal(failure.statusCode, 500);
            assert.equal(JSON.stringify(failure.body).includes(secret), false);
            assert.equal(JSON.stringify(failure.body).includes('11000'), false);
        }
        assert.equal(allocationCalls, persistenceErrors.length);
        assert.equal(createCalls, 0);
        assert.equal(activityCalls, 0);

        IdentifierCounter.findOneAndUpdate = async () => null;
        const unavailableCounter = responseHarness();
        await maintenanceController.createTicket({ user: { role: 'staff' }, body }, unavailableCounter);
        assert.equal(unavailableCounter.statusCode, 503);
        assert.equal(createCalls, 0);
        assert.equal(activityCalls, 0);
    } finally {
        Student.exists = originals.exists;
        IdentifierCounter.findOneAndUpdate = originals.counter;
        MaintenanceTicket.create = originals.create;
        Activity.create = originals.activity;
    }
});

test('maintenance updates validate IDs and fields before query and preserve the mutable-field whitelist', async () => {
    const originals = { update: MaintenanceTicket.findByIdAndUpdate, activity: Activity.create };
    const validId = new mongoose.Types.ObjectId().toString();
    const protectedStudentId = new mongoose.Types.ObjectId();
    const ticket = {
        _id: validId,
        ticketId: 'MR-original',
        studentId: protectedStudentId,
        date: '2024-02-29',
        room: '101',
        issue: 'Light broken',
        priority: 'Medium',
        status: 'Open',
        notes: 'Original note'
    };
    const queries = [];
    let result = null;
    let activityCalls = 0;
    MaintenanceTicket.findByIdAndUpdate = async (...args) => { queries.push(args); return result; };
    Activity.create = async () => { activityCalls += 1; };
    try {
        const malformedId = responseHarness();
        await maintenanceController.updateTicket({ user: { role: 'admin' }, params: { id: 'bad-id' }, body: { room: '102' } }, malformedId);
        assert.equal(malformedId.statusCode, 400);

        const invalidBodies = [
            { room: 102 }, { room: '   ' }, { issue: [] }, { issue: null },
            { priority: 'Urgent' }, { priority: 1 }, { status: 'Unknown' },
            { status: null }, { notes: 42 }, { notes: {} }, null, []
        ];
        for (const body of invalidBodies) {
            const res = responseHarness();
            await maintenanceController.updateTicket({ user: { role: 'staff' }, params: { id: validId }, body }, res);
            assert.equal(res.statusCode, 400, `Expected invalid update body to be rejected: ${JSON.stringify(body)}`);
        }
        assert.equal(queries.length, 0);

        const missing = responseHarness();
        await maintenanceController.updateTicket({ user: { role: 'admin' }, params: { id: validId }, body: { status: 'Open' } }, missing);
        assert.equal(missing.statusCode, 404);
        assert.equal(queries.length, 1);

        result = ticket;
        const partial = responseHarness();
        await maintenanceController.updateTicket({
            user: { _id: new mongoose.Types.ObjectId(), role: 'admin' },
            params: { id: validId },
            body: {
                room: ' 102 ', ticketId: 'MR-forged', studentId: new mongoose.Types.ObjectId(),
                date: 'not-a-date', password: 'ignored'
            }
        }, partial);
        assert.equal(partial.statusCode, 200);
        assert.deepEqual(queries[1][1], { room: '102' });
        assert.deepEqual(queries[1][2], { new: true, runValidators: true });
        assert.equal(ticket.ticketId, 'MR-original');
        assert.equal(ticket.studentId, protectedStudentId);
        assert.equal(ticket.date, '2024-02-29');
        assert.equal(activityCalls, 1);

        result = null;
        MaintenanceTicket.findByIdAndUpdate = async () => { throw new Error('private update diagnostic'); };
        const persistenceFailure = responseHarness();
        await maintenanceController.updateTicket({ user: { role: 'staff' }, params: { id: validId }, body: { notes: 'updated' } }, persistenceFailure);
        assert.equal(persistenceFailure.statusCode, 500);
        assert.equal(JSON.stringify(persistenceFailure.body).includes('private update diagnostic'), false);
    } finally {
        MaintenanceTicket.findByIdAndUpdate = originals.update;
        Activity.create = originals.activity;
    }
});

test('Student maintenance cancellation rejects malformed IDs before transactions and preserves transaction error handling', async () => {
    const originals = {
        startSession: mongoose.startSession,
        update: MaintenanceTicket.findOneAndUpdate,
        activity: Activity.create
    };
    const studentId = new mongoose.Types.ObjectId();
    const validTicketId = new mongoose.Types.ObjectId().toString();
    let sessionStarts = 0;
    let query;
    let sessionsEnded = 0;
    let activityCalls = 0;
    mongoose.startSession = async () => {
        sessionStarts += 1;
        return { sessionId: sessionStarts, withTransaction: async (callback) => callback(), endSession: async () => { sessionsEnded += 1; } };
    };
    MaintenanceTicket.findOneAndUpdate = async (filter, update, options) => {
        query = { filter, update, options };
        return null;
    };
    Activity.create = async () => { activityCalls += 1; };
    try {
        const malformed = responseHarness();
        await maintenanceController.cancelOwnTicket({ user: { role: 'student', studentId }, params: { id: 'bad-id' } }, malformed);
        assert.equal(malformed.statusCode, 400);
        assert.equal(sessionStarts, 0);
        assert.equal(query, undefined);

        const notFound = responseHarness();
        await maintenanceController.cancelOwnTicket({ user: { role: 'student', studentId }, params: { id: validTicketId } }, notFound);
        assert.equal(notFound.statusCode, 404);
        assert.equal(String(query.filter._id), validTicketId);
        assert.equal(String(query.filter.studentId), String(studentId));
        assert.equal(query.filter.status, 'Open');
        assert.deepEqual(query.update, { $set: { status: 'Cancelled' } });
        assert.equal(query.options.session.sessionId, 1);
        assert.equal(sessionsEnded, 1);
        assert.equal(activityCalls, 0);

        const unavailable = responseHarness();
        mongoose.startSession = async () => { throw Object.assign(new Error('transactions unsupported'), { code: 20 }); };
        await maintenanceController.cancelOwnTicket({ user: { role: 'student', studentId }, params: { id: validTicketId } }, unavailable);
        assert.equal(unavailable.statusCode, 503);
        assert.equal(JSON.stringify(unavailable.body).includes('transactions unsupported'), false);
    } finally {
        mongoose.startSession = originals.startSession;
        MaintenanceTicket.findOneAndUpdate = originals.update;
        Activity.create = originals.activity;
    }
});

test('required cancellation Activity failures propagate as sanitized transaction failures (mocked rollback only)', async () => {
    const originals = { startSession: mongoose.startSession, update: MaintenanceTicket.findOneAndUpdate, activity: Activity.create };
    const ticket = { _id: new mongoose.Types.ObjectId(), status: 'Open' };
    let aborted = false;
    let ended = false;
    const session = {
        async withTransaction(callback) {
            const previousStatus = ticket.status;
            try {
                return await callback(session);
            } catch (error) {
                ticket.status = previousStatus;
                aborted = true;
                throw error;
            }
        },
        async endSession() { ended = true; }
    };
    mongoose.startSession = async () => session;
    MaintenanceTicket.findOneAndUpdate = async (filter, update, options) => {
        assert.equal(options.session, session);
        ticket.status = update.$set.status;
        return ticket;
    };
    Activity.create = async (_documents, options) => {
        assert.equal(options.session, session);
        throw new Error('private activity diagnostic');
    };
    try {
        const res = responseHarness();
        await maintenanceController.cancelOwnTicket({
            user: { _id: new mongoose.Types.ObjectId(), role: 'student', studentId: new mongoose.Types.ObjectId() },
            params: { id: ticket._id.toString() }
        }, res);
        assert.equal(res.statusCode, 500);
        assert.equal(JSON.stringify(res.body).includes('private activity diagnostic'), false);
        assert.equal(ticket.status, 'Open');
        assert.equal(aborted, true);
        assert.equal(ended, true);
    } finally {
        mongoose.startSession = originals.startSession;
        MaintenanceTicket.findOneAndUpdate = originals.update;
        Activity.create = originals.activity;
    }
});

test('ordinary maintenance creation and administrative updates keep Activity logging best-effort', async () => {
    const originals = {
        counter: IdentifierCounter.findOneAndUpdate,
        create: MaintenanceTicket.create,
        update: MaintenanceTicket.findByIdAndUpdate,
        activity: Activity.create
    };
    IdentifierCounter.findOneAndUpdate = async () => ({ sequence: 1 });
    MaintenanceTicket.create = async (document) => ({ ...document, _id: new mongoose.Types.ObjectId() });
    MaintenanceTicket.findByIdAndUpdate = async () => ({ _id: new mongoose.Types.ObjectId(), status: 'Open' });
    Activity.create = async () => { throw new Error('activity store unavailable'); };
    try {
        const created = responseHarness();
        await maintenanceController.createTicket({
            user: { _id: new mongoose.Types.ObjectId(), role: 'staff' },
            body: { room: '101', issue: 'Light broken' }
        }, created);
        assert.equal(created.statusCode, 201);

        const updated = responseHarness();
        await maintenanceController.updateTicket({
            user: { _id: new mongoose.Types.ObjectId(), role: 'admin' },
            params: { id: new mongoose.Types.ObjectId().toString() },
            body: { notes: 'Updated note' }
        }, updated);
        assert.equal(updated.statusCode, 200);
    } finally {
        IdentifierCounter.findOneAndUpdate = originals.counter;
        MaintenanceTicket.create = originals.create;
        MaintenanceTicket.findByIdAndUpdate = originals.update;
        Activity.create = originals.activity;
    }
});

test('atomic identifier allocator returns unique formatted values and propagates the supplied session', async () => {
    const original = IdentifierCounter.findOneAndUpdate;
    const sequences = { payment: 0, maintenance: 0 };
    const calls = [];
    IdentifierCounter.findOneAndUpdate = async (filter, update, options) => {
        calls.push({ filter, update, options });
        sequences[filter._id] += 1;
        return { sequence: sequences[filter._id] };
    };
    const session = { marker: 'same-session' };
    try {
        const allocations = await Promise.all([
            allocateIdentifier('payment'),
            allocateIdentifier('payment'),
            allocateIdentifier('maintenance', { session }),
            allocateIdentifier('maintenance', { session })
        ]);
        assert.deepEqual(allocations, ['TX-1043', 'TX-1044', 'MR-32', 'MR-33']);
        assert.equal(new Set(allocations).size, allocations.length);
        assert.deepEqual(calls[0].update, { $inc: { sequence: 1 } });
        assert.equal(calls.some(({ options }) => options.upsert === true), false);
        assert.equal(calls[2].options.session, session);
        assert.equal(calls[3].options.session, session);
    } finally {
        IdentifierCounter.findOneAndUpdate = original;
    }
});

test('missing identifier counter fails safely without a count fallback', async () => {
    const original = IdentifierCounter.findOneAndUpdate;
    let allocationCalls = 0;
    IdentifierCounter.findOneAndUpdate = async () => { allocationCalls += 1; return null; };
    try {
        await assert.rejects(allocateIdentifier('payment'), (error) => {
            assert.equal(error.code, 'IDENTIFIER_COUNTER_UNAVAILABLE');
            assert.equal(error.status, 503);
            return true;
        });
        assert.equal(allocationCalls, 1);
        const transientConflict = Object.assign(new Error('write conflict detail'), { code: 112 });
        IdentifierCounter.findOneAndUpdate = async () => { throw transientConflict; };
        await assert.rejects(allocateIdentifier('payment', { session: { marker: 'retryable' } }), (error) => {
            assert.equal(error, transientConflict, 'retryable write conflicts reach withTransaction unchanged');
            return true;
        });
        IdentifierCounter.findOneAndUpdate = async () => { throw new Error('internal database detail'); };
        await assert.rejects(allocateIdentifier('payment'), (error) => {
            assert.equal(error.code, 'IDENTIFIER_COUNTER_UNAVAILABLE');
            assert.equal(error.status, 503);
            assert.doesNotMatch(error.message, /internal database detail/);
            return true;
        });
    } finally {
        IdentifierCounter.findOneAndUpdate = original;
    }
});

test('new Room creation initializes occupancy fields and rejects client occupancy snapshots', async () => {
    const originals = {
        startSession: mongoose.startSession, save: Room.prototype.save, activity: Activity.create,
        hostelFind: Hostel.findOne, bedCreate: Bed.create
    };
    const session = makeTransactionSession();
    const hostel = { _id: new mongoose.Types.ObjectId() };
    let createdBedRows = [];
    const createdRooms = [];
    let saveFailure;
    mongoose.startSession = async () => session;
    Hostel.findOne = () => ({ session: async (provided) => { assert.equal(provided, session); return hostel; } });
    Room.prototype.save = async function save(options) {
        assert.equal(options.session, session);
        if (saveFailure) throw saveFailure;
        await this.validate();
        createdRooms.push(this.toObject());
        return this;
    };
    Bed.create = async (rows, options) => {
        assert.equal(options.session, session);
        assert.equal(options.ordered, true, 'Mongoose 9 requires ordered inserts for multi-document create inside a transaction.');
        createdBedRows = rows.map((row) => ({ ...row, _id: new mongoose.Types.ObjectId() }));
        return createdBedRows;
    };
    Activity.create = async (_documents, options) => { assert.equal(options.session, session); };
    try {
        const createRoom = require('../controllers/roomController').createRoom;
        const valid = responseHarness();
        await createRoom({ user: { role: 'warden' }, body: { number: '901', type: 'Double', floor: 9, capacity: 2 } }, valid);
        assert.equal(valid.statusCode, 201);
        assert.equal(createdRooms.length, 1);
        assert.equal(createdRooms[0].occupied, 0);
        assert.equal(createdRooms[0].unavailable, 0);
        assert.deepEqual(createdRooms[0].occupants, []);
        assert.equal(createdRooms[0].hostelId.toString(), hostel._id.toString());
        assert.deepEqual(createdBedRows.map((bed) => bed.label), ['A', 'B']);

        for (const fieldValue of [{ occupied: 1 }, { unavailable: 1 }, { occupants: ['Fabricated Resident'] }]) {
            const rejected = responseHarness();
            await createRoom({ user: { role: 'warden' }, body: { number: '902', type: 'Double', floor: 9, capacity: 2, ...fieldValue } }, rejected);
            assert.equal(rejected.statusCode, 400);
            assert.equal(createdRooms.length, 1);
        }

        for (const [index, invalidCase] of [
            { body: { number: '903', type: 'Double', floor: 9, capacity: 0 }, message: 'Room capacity must be a positive whole number.' },
            { body: { number: '904', floor: 9, capacity: 2 }, message: 'Room details are invalid.' }
        ].entries()) {
            const invalid = responseHarness();
            await createRoom({ user: { role: 'warden' }, body: invalidCase.body }, invalid);
            assert.equal(invalid.statusCode, 400, `invalid Room case ${index}`);
            assert.equal(invalid.body.message, invalidCase.message);
            assert.equal(createdRooms.length, 1);
        }

        saveFailure = Object.assign(new Error('duplicate room'), { code: 11000 });
        const duplicate = responseHarness();
        await createRoom({ user: { role: 'warden' }, body: { number: '905', type: 'Double', floor: 9, capacity: 2 } }, duplicate);
        assert.equal(duplicate.statusCode, 409);

        saveFailure = new Error('private database detail');
        const unexpected = responseHarness();
        await createRoom({ user: { role: 'warden' }, body: { number: '906', type: 'Double', floor: 9, capacity: 2 } }, unexpected);
        assert.equal(unexpected.statusCode, 500);
        assert.equal(unexpected.body.message, 'Unable to process the room request.');
        assert.doesNotMatch(JSON.stringify(unexpected.body), /private database detail/);
    } finally {
        mongoose.startSession = originals.startSession;
        Room.prototype.save = originals.save;
        Activity.create = originals.activity;
        Hostel.findOne = originals.hostelFind;
        Bed.create = originals.bedCreate;
    }
});

test('Mongoose 9 accepts multi-Bed transactional creation only with ordered inserts (offline)', async () => {
    const originalSave = Bed.prototype.$save;
    const session = { marker: 'offline-session' };
    const saves = [];
    Bed.prototype.$save = async function save(options) {
        saves.push({ label: this.label, session: options.session, ordered: options.ordered });
        return this;
    };
    try {
        const rows = [
            { roomId: new mongoose.Types.ObjectId(), label: 'A', operationalState: 'Available' },
            { roomId: new mongoose.Types.ObjectId(), label: 'B', operationalState: 'Available' }
        ];
        await assert.rejects(
            Bed.create(rows, { session }),
            /Cannot call `create\(\)` with a session and multiple documents unless `ordered: true` is set/
        );
        assert.equal(saves.length, 0, 'Mongoose must reject the invalid call before attempting document saves.');

        const created = await Bed.create(rows, { session, ordered: true });
        assert.equal(created.length, 2);
        assert.deepEqual(saves.map((entry) => entry.label), ['A', 'B']);
        assert.ok(saves.every((entry) => entry.session === session && entry.ordered === true));
    } finally {
        Bed.prototype.$save = originalSave;
    }
});

test('Admin and Staff Student creation rejects malformed emails and stores normalized valid emails', async () => {
    const originals = { save: Student.prototype.save, activity: Activity.create, startSession: mongoose.startSession };
    const session = makeTransactionSession();
    mongoose.startSession = async () => session;
    const savedStudents = [];
    Student.prototype.save = async function save(options) {
        assert.equal(options.session, session);
        savedStudents.push(this.toObject());
        return this;
    };
    Activity.create = async () => [];
    try {
        const createStudent = require('../controllers/studentController').createStudent;
        const valid = responseHarness();
        await createStudent({
            user: { _id: new mongoose.Types.ObjectId(), role: 'staff' },
            body: {
                name: 'Email Validation Student',
                registrationNumber: 'EMAIL-VALID-1',
                email: '  Mixed.Case@Example.Test  ',
                phone: '03000000000',
                department: 'Testing'
            }
        }, valid);
        assert.equal(valid.statusCode, 201);
        assert.equal(savedStudents.length, 1);
        assert.equal(savedStudents[0].email, 'mixed.case@example.test');
        assert.equal(savedStudents[0].registrationNumberKey, 'email-valid-1');
        assert.equal(identityCalls.some((call) => call.method === 'registration' && call.session === session), true);
        assert.equal(identityCalls.some((call) => call.method === 'email' && call.session === session), true);

        for (const [index, email] of ['not-an-email', 'has space@example.test', 'name@invalid', '', null].entries()) {
            const invalid = responseHarness();
            await createStudent({
                user: { role: 'admin' },
                body: {
                    name: 'Invalid Email Student',
                    registrationNumber: `EMAIL-INVALID-${index}`,
                    email,
                    phone: '03000000000',
                    department: 'Testing'
                }
            }, invalid);
            assert.equal(invalid.statusCode, 400);
            assert.equal(invalid.body.message, 'A valid email address is required.');
        }
        assert.equal(savedStudents.length, 1);
    } finally {
        Student.prototype.save = originals.save;
        Activity.create = originals.activity;
        mongoose.startSession = originals.startSession;
    }
});

const createRoleApi = (t, role, studentId) => {
    const originalFindById = User.findById;
    const user = { _id: new mongoose.Types.ObjectId(), role, isActive: true, studentId };
    User.findById = () => ({ select: async () => user });
    const api = express();
    api.use(express.json());
    api.use('/api/students', require('../routes/studentRoutes'));
    api.use('/api/rooms', require('../routes/roomRoutes'));
    api.use('/api/checkin', require('../routes/checkInRoutes'));
    api.use('/api/payments', require('../routes/paymentRoutes'));
    api.use('/api/maintenance', require('../routes/maintenanceRoutes'));
    api.use('/api/accounts', require('../routes/accountRoutes'));
    api.use('/api/activity', require('../routes/activityRoutes'));
    const server = api.listen(0);
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        User.findById = originalFindById;
    });
    return {
        user,
        request: (path, options = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
            ...options,
            headers: {
                Authorization: `Bearer ${signToken({ id: String(user._id), sid: 'F'.repeat(43) })}`,
                ...(options.body ? { 'Content-Type': 'application/json' } : {}),
                ...(options.headers || {})
            }
        })
    };
};

const installMockTransaction = (state) => {
    const originalStartSession = mongoose.startSession;
    const session = {
        async withTransaction(callback) {
            const before = structuredClone(state);
            try {
                return await callback(session);
            } catch (error) {
                for (const key of Object.keys(state)) delete state[key];
                Object.assign(state, before);
                throw error;
            }
        },
        async endSession() {}
    };
    mongoose.startSession = async () => session;
    return () => { mongoose.startSession = originalStartSession; };
};

const valueQuery = (value) => ({ session: async () => value });

test('student role cannot assign rooms or invoke check-in/check-out operations', async (t) => {
    const api = createRoleApi(t, 'student', new mongoose.Types.ObjectId());
    const [assignment, checkIn, checkOut] = await Promise.all([
        api.request('/api/rooms/101/assign', { method: 'POST', body: JSON.stringify({ studentId: new mongoose.Types.ObjectId() }) }),
        api.request('/api/checkin/in', { method: 'POST', body: JSON.stringify({ studentId: new mongoose.Types.ObjectId() }) }),
        api.request('/api/checkin/out', { method: 'POST', body: JSON.stringify({ studentId: new mongoose.Types.ObjectId() }) })
    ]);
    assert.deepEqual([assignment.status, checkIn.status, checkOut.status], [403, 403, 403]);
});

test('student reads are filtered by linked Student ID and cannot edit another Student', async (t) => {
    const studentId = new mongoose.Types.ObjectId();
    const api = createRoleApi(t, 'student', studentId);
    const originals = { paymentFind: Payment.find, ticketFind: MaintenanceTicket.find, recordFind: CheckInRecord.find, studentFind: Student.findById, studentUpdate: Student.findOneAndUpdate };
    const filters = {};
    const emptySorted = () => ({ sort: async () => [] });
    Payment.find = (filter) => { filters.payments = filter; return emptySorted(); };
    MaintenanceTicket.find = (filter) => { filters.tickets = filter; return emptySorted(); };
    CheckInRecord.find = (filter) => ({ sort: () => ({ limit: async () => { filters.checkins = filter; return []; } }) });
    let crossStudentLookup = 0;
    Student.findById = () => { crossStudentLookup += 1; throw new Error('Cross-student lookup should not happen.'); };
    Student.findOneAndUpdate = async () => { throw new Error('Cross-student update should not happen.'); };
    try {
        assert.equal((await api.request('/api/payments')).status, 200);
        assert.equal((await api.request('/api/maintenance')).status, 200);
        assert.equal((await api.request('/api/checkin')).status, 200);
        assert.equal((await api.request(`/api/students/${new mongoose.Types.ObjectId()}`)).status, 404);
        assert.equal((await api.request(`/api/students/${new mongoose.Types.ObjectId()}`, { method: 'PUT', body: JSON.stringify({ phone: '555-0100' }) })).status, 404);
        const protectedUpdate = await api.request(`/api/students/${studentId}`, { method: 'PUT', body: JSON.stringify({ name: 'Changed Name', roomNumber: '999', role: 'admin' }) });
        assert.equal(protectedUpdate.status, 400);
        assert.equal(crossStudentLookup, 0);
        for (const filter of Object.values(filters)) assert.equal(String(filter.studentId), String(studentId));
    } finally {
        Payment.find = originals.paymentFind;
        MaintenanceTicket.find = originals.ticketFind;
        CheckInRecord.find = originals.recordFind;
        Student.findById = originals.studentFind;
        Student.findOneAndUpdate = originals.studentUpdate;
    }
});

test('student room view is limited to the assigned room and redacts occupant names', async (t) => {
    const studentId = new mongoose.Types.ObjectId();
    const api = createRoleApi(t, 'student', studentId);
    const originals = { allotmentFind: Allotment.findOne, roomFind: Room.findById, bedFind: Bed.findById };
    const roomId = new mongoose.Types.ObjectId();
    const bedId = new mongoose.Types.ObjectId();
    Allotment.findOne = async (filter) => {
        assert.deepEqual(filter, { studentId, status: 'active' });
        return { roomId, bedId, assignmentResolution: 'verified' };
    };
    Room.findById = async (id) => {
        assert.equal(String(id), String(roomId));
        return { toObject: () => ({ number: '101', capacity: 2, occupants: ['Other Student'] }) };
    };
    Bed.findById = () => ({ select: async () => ({ _id: bedId, label: 'A', operationalState: 'Occupied' }) });
    try {
        const response = await api.request('/api/rooms');
        const body = await response.json();
        assert.equal(response.status, 200);
        assert.deepEqual(body.data, [{ number: '101', capacity: 2, assignmentResolution: 'verified', assignedBed: { _id: String(bedId), label: 'A', state: 'Occupied' } }]);
    } finally {
        Allotment.findOne = originals.allotmentFind;
        Room.findById = originals.roomFind;
        Bed.findById = originals.bedFind;
    }
});

test('student maintenance cancellation query is bound to their Student ID and pending state', async (t) => {
    const studentId = new mongoose.Types.ObjectId();
    const api = createRoleApi(t, 'student', studentId);
    const originalStartSession = mongoose.startSession;
    const originalFindOneAndUpdate = MaintenanceTicket.findOneAndUpdate;
    mongoose.startSession = async () => ({ withTransaction: async (callback) => callback({}), endSession: async () => {} });
    let filter;
    MaintenanceTicket.findOneAndUpdate = async (query) => { filter = query; return null; };
    try {
        const response = await api.request(`/api/maintenance/${new mongoose.Types.ObjectId()}/cancel`, { method: 'PATCH' });
        assert.equal(response.status, 404);
        assert.equal(String(filter.studentId), String(studentId));
        assert.equal(filter.status, 'Open');
    } finally {
        mongoose.startSession = originalStartSession;
        MaintenanceTicket.findOneAndUpdate = originalFindOneAndUpdate;
    }
});

test('staff cannot delete students or read activity logs; reports remain unavailable', async (t) => {
    const api = createRoleApi(t, 'staff');
    assert.equal((await api.request(`/api/students/${new mongoose.Types.ObjectId()}`, { method: 'DELETE' })).status, 403);
    assert.equal((await api.request('/api/activity')).status, 403);
    assert.equal((await api.request('/api/reports')).status, 404);
});

test('Admin activity retrieval applies a bounded limit, descending order, and a safe projection', async (t) => {
    const api = createRoleApi(t, 'admin');
    const originalFind = Activity.find;
    let projection;
    let sort;
    let limit;
    const rows = [{
        _id: 'activity-id', text: 'Staff account created', tone: 'brand', actorId: 'actor-id', actorName: 'Admin',
        actorRole: 'admin', action: 'staff_account.create', resourceType: 'user', resourceId: 'target-id',
        createdAt: new Date('2025-01-01T00:00:00Z'), passwordHash: 'must-not-leak', token: 'must-not-leak', registrationCode: 'must-not-leak'
    }];
    Activity.find = () => ({
        select(fields) { projection = fields; return this; },
        sort(value) { sort = value; return this; },
        limit(value) { limit = value; return Promise.resolve(rows); }
    });
    try {
        const response = await api.request('/api/activity?limit=5000');
        const body = await response.json();
        assert.equal(response.status, 200);
        assert.equal(limit, 100);
        assert.deepEqual(sort, { createdAt: -1, _id: -1 });
        assert.equal(projection.includes('passwordHash'), false);
        assert.equal(body.data[0].action, 'staff_account.create');
        assert.equal(body.data[0].actorName, 'Admin');
        assert.equal(body.data[0].resourceId, 'target-id');
        assert.equal(JSON.stringify(body).includes('must-not-leak'), false);
    } finally {
        Activity.find = originalFind;
    }
});

test('Staff, Students, and unauthenticated requests cannot retrieve activity history', async (t) => {
    for (const role of ['staff', 'student']) {
        const api = createRoleApi(t, role, role === 'student' ? new mongoose.Types.ObjectId() : undefined);
        assert.equal((await api.request('/api/activity')).status, 403);
    }
    const api = createRoleApi(t, 'admin');
    assert.equal((await api.request('/api/activity', { headers: { Authorization: '' } })).status, 401);
});

test('activity logger stores safe event metadata with the supplied transaction session', async () => {
    const logActivity = require('../utils/logActivity');
    const originalCreate = Activity.create;
    const session = { id: 'activity-session' };
    let document;
    let options;
    Activity.create = async (documents, receivedOptions) => { document = documents[0]; options = receivedOptions; };
    try {
        await logActivity('Student contact details updated', 'brand', {
            session, required: true, actor: { _id: 'actor-id', name: 'Student', role: 'student' },
            action: 'student.contact.update', resourceType: 'student', resourceId: 'student-id'
        });
        assert.equal(options.session, session);
        assert.deepEqual(document, {
            text: 'Student contact details updated', tone: 'brand', actorId: 'actor-id', actorName: 'Student',
            actorRole: 'student', action: 'student.contact.update', resourceType: 'student', resourceId: 'student-id'
        });
        assert.equal(JSON.stringify(document).includes('password'), false);
        assert.equal(JSON.stringify(document).includes('token'), false);
    } finally {
        Activity.create = originalCreate;
    }
});

test('admin and staff retain access to operational list reads', async (t) => {
    const originals = {
        studentFind: Student.find,
        roomFind: Room.find,
        checkinFind: CheckInRecord.find,
        paymentFind: Payment.find,
        ticketFind: MaintenanceTicket.find
    };
    Student.find = async () => [];
    Room.find = () => ({ sort: async () => [] });
    CheckInRecord.find = () => ({ sort: () => ({ limit: async () => [] }) });
    Payment.find = () => ({ sort: async () => [] });
    MaintenanceTicket.find = () => ({ sort: async () => [] });
    try {
        for (const role of ['admin', 'staff']) {
            const api = createRoleApi(t, role);
            for (const path of ['/api/students', '/api/rooms', '/api/checkin', '/api/payments', '/api/maintenance']) {
                assert.equal((await api.request(path)).status, 200, `${role} should retain ${path} read access`);
            }
            assert.equal((await api.request('/api/checkin/in', { method: 'POST', body: '{}' })).status, 400, `${role} should pass the check-in role gate`);
            assert.equal((await api.request('/api/payments', { method: 'POST', body: '{}' })).status, 400, `${role} should pass the payment role gate`);
            assert.equal((await api.request('/api/maintenance', { method: 'POST', body: '{}' })).status, 400, `${role} should pass the maintenance role gate`);
            assert.equal((await api.request('/api/students', { method: 'POST', body: '{}' })).status, 400, `${role} should pass the student-create role gate`);
        }
    } finally {
        Student.find = originals.studentFind;
        Room.find = originals.roomFind;
        CheckInRecord.find = originals.checkinFind;
        Payment.find = originals.paymentFind;
        MaintenanceTicket.find = originals.ticketFind;
    }
});

test('admin can create an explicitly selected institutional role with a hashed password and no credential fields', async (t) => {
    const api = createRoleApi(t, 'admin');
    const originals = { findOne: User.findOne, studentFindOne: Student.findOne, create: User.create, activity: Activity.create, startSession: mongoose.startSession };
    const id = new mongoose.Types.ObjectId();
    let inserted;
    let activity;
    User.findOne = async (filter) => { assert.equal(filter.email, 'new.staff@example.com'); return null; };
    Student.findOne = () => ({ select: () => ({ lean: async () => null }) });
    User.create = async (documents, options) => {
        assert.equal(options.session.marker, 'account-create');
        inserted = documents[0];
        return [{ _id: id, ...inserted, createdAt: new Date('2025-01-01T00:00:00Z') }];
    };
    Activity.create = async (documents, options) => { assert.equal(options.session.marker, 'account-create'); activity = documents[0]; };
    mongoose.startSession = async () => ({ ...makeTransactionSession({}), marker: 'account-create' });
    try {
        const response = await api.request('/api/accounts/staff', {
            method: 'POST',
            body: JSON.stringify({ name: 'New Warden', email: ' New.Staff@Example.com ', password: 'secure-passphrase-2026', role: 'warden' })
        });
        const body = await response.json();
        assert.equal(response.status, 201);
        assert.equal(inserted.role, 'warden');
        assert.equal(inserted.isActive, true);
        assert.notEqual(inserted.passwordHash, 'secure-passphrase-2026');
        assert.equal(await verifyPassword('secure-passphrase-2026', inserted.passwordHash), true);
        assert.deepEqual(body.data, {
            _id: String(id), name: 'New Warden', email: 'new.staff@example.com', role: 'warden',
            institutionalPosition: null, isActive: true, createdAt: '2025-01-01T00:00:00.000Z'
        });
        assert.equal(JSON.stringify(body).includes('passwordHash'), false);
        assert.equal(JSON.stringify(body).includes('secure-passphrase-2026'), false);
        assert.equal(activity.action, 'institutional_account.create');
        assert.equal(activity.actorRole, 'admin');
        assert.equal(String(activity.resourceId), String(id));
        assert.equal(activity.required, undefined);
        assert.equal(JSON.stringify(activity).includes('secure-passphrase-2026'), false);
    } finally {
        User.findOne = originals.findOne;
        Student.findOne = originals.studentFindOne;
        User.create = originals.create;
        Activity.create = originals.activity;
        mongoose.startSession = originals.startSession;
    }
});

test('staff creation rejects non-string and out-of-range new passwords before account lookup', async (t) => {
    const api = createRoleApi(t, 'admin');
    const originalFindOne = User.findOne;
    let lookupCalls = 0;
    User.findOne = async () => { lookupCalls += 1; return null; };
    try {
        for (const password of ['a'.repeat(14), 'a'.repeat(129), 123456789012345, { value: 'a'.repeat(20) }]) {
            const response = await api.request('/api/accounts/staff', {
                method: 'POST',
                body: JSON.stringify({ name: 'New Staff', email: 'new@example.com', password, role: 'warden' })
            });
            assert.equal(response.status, 400);
            assert.match((await response.json()).message, /15 to 128/);
        }
        assert.equal(lookupCalls, 0);
    } finally {
        User.findOne = originalFindOne;
    }
});

test('Staff and Students cannot create, list, or disable accounts; unauthenticated access is denied', async (t) => {
    const staffApi = createRoleApi(t, 'staff');
    const studentApi = createRoleApi(t, 'student', new mongoose.Types.ObjectId());
    const paths = [
        ['/api/accounts/staff', { method: 'GET' }],
        ['/api/accounts/staff', { method: 'POST', body: JSON.stringify({ name: 'X', email: 'x@example.com', password: 'abcdef' }) }],
        [`/api/accounts/staff/${new mongoose.Types.ObjectId()}/disable`, { method: 'PATCH' }]
    ];
    for (const api of [staffApi, studentApi]) {
        for (const [path, options] of paths) {
            assert.equal((await api.request(path, options)).status, 403);
        }
    }
    const unauthenticated = await staffApi.request('/api/accounts/staff', { headers: { Authorization: '' } });
    assert.equal(unauthenticated.status, 401);
});

test('institutional account creation rejects unsupported roles and duplicate email addresses', async (t) => {
    const api = createRoleApi(t, 'admin');
    const originals = { findOne: User.findOne, studentFindOne: Student.findOne, create: User.create, assertEmailAvailable: identityClaims.assertEmailAvailable, startSession: mongoose.startSession };
    mongoose.startSession = async () => makeTransactionSession();
    let createCalls = 0;
    identityClaims.assertEmailAvailable = async ({ email }) => {
        if (email === 'taken@example.com') throw Object.assign(new Error('reserved'), { status: 409 });
        return true;
    };
    User.create = async () => { createCalls += 1; return [{ _id: new mongoose.Types.ObjectId(), email: 'ok@example.test' }]; };
    try {
        const escalation = await api.request('/api/accounts/staff', {
            method: 'POST', body: JSON.stringify({ name: 'Admin Try', email: 'admin.try@example.com', password: 'secure-passphrase-2026', role: 'admin' })
        });
        assert.equal(escalation.status, 400);
        for (const role of ['student', 'applicant', 'staff', 'unknown']) {
            const rejectedRole = await api.request('/api/accounts/staff', {
                method: 'POST', body: JSON.stringify({ name: 'Role Try', email: `${role}@example.test`, password: 'secure-passphrase-2026', role })
            });
            assert.equal(rejectedRole.status, 400, role);
        }
        const duplicate = await api.request('/api/accounts/staff', {
            method: 'POST', body: JSON.stringify({ name: 'Taken', email: 'taken@example.com', password: 'secure-passphrase-2026', role: 'office_staff' })
        });
        assert.equal(duplicate.status, 409);
        assert.equal(createCalls, 0);
    } finally {
        User.findOne = originals.findOne;
        Student.findOne = originals.studentFindOne;
        User.create = originals.create;
        identityClaims.assertEmailAvailable = originals.assertEmailAvailable;
        mongoose.startSession = originals.startSession;
    }
});

test('Staff creation returns 409 when User.create encounters a duplicate-key race', async (t) => {
    const api = createRoleApi(t, 'admin');
    const originals = {
        findOne: User.findOne,
        studentFindOne: Student.findOne,
        startSession: mongoose.startSession,
        create: User.create,
        findOneAndUpdate: User.findOneAndUpdate,
        updateOne: User.updateOne,
        deleteOne: User.deleteOne,
        deleteMany: User.deleteMany
    };
    mongoose.startSession = async () => makeTransactionSession();
    let lookupCalls = 0;
    let createCalls = 0;
    let unintendedWrites = 0;
    User.findOne = async () => { lookupCalls += 1; return null; };
    Student.findOne = () => ({ select: () => ({ lean: async () => null }) });
    User.create = async (documents, options) => {
        createCalls += 1;
        assert.equal(documents[0].role, 'office_staff');
        assert.ok(options.session);
        throw Object.assign(new Error('duplicate key'), { code: 11000 });
    };
    User.findOneAndUpdate = User.updateOne = User.deleteOne = User.deleteMany = async () => {
        unintendedWrites += 1;
    };
    try {
        const response = await api.request('/api/accounts/staff', {
            method: 'POST',
            body: JSON.stringify({ name: 'Race Staff', email: 'Race@Example.com', password: 'secure-passphrase-2026', role: 'office_staff' })
        });
        const body = await response.json();
        assert.equal(response.status, 409);
        assert.equal(lookupCalls, 0);
        assert.equal(createCalls, 1);
        assert.equal(unintendedWrites, 0);
        const serialized = JSON.stringify(body);
        assert.equal(Object.hasOwn(body, 'data'), false);
        assert.equal(Object.hasOwn(body, 'token'), false);
        assert.equal(serialized.includes('passwordHash'), false);
        assert.equal(serialized.includes('secure-passphrase-2026'), false);
    } finally {
        User.findOne = originals.findOne;
        Student.findOne = originals.studentFindOne;
        mongoose.startSession = originals.startSession;
        User.create = originals.create;
        User.findOneAndUpdate = originals.findOneAndUpdate;
        User.updateOne = originals.updateOne;
        User.deleteOne = originals.deleteOne;
        User.deleteMany = originals.deleteMany;
    }
});

test('admin can list only safe institutional staff roles and active status', async (t) => {
    const api = createRoleApi(t, 'admin');
    const originalFind = User.find;
    let filter;
    let projection;
    const rows = [
        { _id: new mongoose.Types.ObjectId(), name: 'Legacy Staff', email: 'legacy@example.com', passwordHash: 'secret-hash', role: 'staff', isActive: false },
        { _id: new mongoose.Types.ObjectId(), name: 'Warden One', email: 'warden@example.com', passwordHash: 'secret-hash', role: 'warden', isActive: true },
        { _id: new mongoose.Types.ObjectId(), name: 'Office One', email: 'office@example.com', passwordHash: 'secret-hash', role: 'office_staff', isActive: false },
        { _id: new mongoose.Types.ObjectId(), name: 'Security One', email: 'security@example.com', passwordHash: 'secret-hash', role: 'security_staff', isActive: true },
        { _id: new mongoose.Types.ObjectId(), name: 'Management One', email: 'management@example.com', passwordHash: 'secret-hash', role: 'university_management', isActive: true }
    ];
    User.find = (query) => {
        filter = query;
        return { select(fields) { projection = fields; return { sort: async () => rows }; } };
    };
    try {
        const response = await api.request('/api/accounts/staff');
        const body = await response.json();
        assert.equal(response.status, 200);
        assert.deepEqual(filter, { role: { $in: ['warden', 'office_staff', 'security_staff', 'university_management', 'staff'] } });
        assert.equal(projection.includes('passwordHash'), false);
        assert.equal(body.data.length, 5);
        assert.deepEqual(new Set(body.data.map(({ role }) => role)), new Set(['staff', 'warden', 'office_staff', 'security_staff', 'university_management']));
        assert.equal(body.data[0].isActive, false);
        assert.equal(JSON.stringify(body).includes('secret-hash'), false);
    } finally {
        User.find = originalFind;
    }
});

test('admin can disable institutional and legacy staff without deleting history or changing Admin accounts', async (t) => {
    const api = createRoleApi(t, 'admin');
    const originals = { startSession: mongoose.startSession, findOne: User.findOne, findOneAndUpdate: User.findOneAndUpdate, authSessionUpdateMany: AuthSession.updateMany, validateEmailOwnership: identityClaims.validateEmailOwnership, studentDelete: Student.deleteMany, checkInDelete: CheckInRecord.deleteMany, paymentDelete: Payment.deleteMany, ticketDelete: MaintenanceTicket.deleteMany, activity: Activity.create };
    const targetId = new mongoose.Types.ObjectId();
    let filter;
    let update;
    let options;
    const history = { students: [{ id: 's1' }], checkIns: [{ id: 'c1' }], payments: [{ id: 'p1' }], tickets: [{ id: 'm1' }] };
    let historyDeleteCalls = 0;
    let sessionRevocationCalls = 0;
    let activity;
    const session = { ...makeTransactionSession({}), marker: 'account-disable' };
    mongoose.startSession = async () => session;
    User.findOne = () => mockSessionQuery({ _id: targetId, email: 'one@example.com', role: 'warden' });
    identityClaims.validateEmailOwnership = async ({ session: received }) => { assert.equal(received, session); };
    Activity.create = async (documents, options) => { assert.equal(options.session, session); activity = documents[0]; };
    AuthSession.updateMany = async (query, change, opts) => {
        assert.deepEqual(query, { userId: targetId, revokedAt: null });
        assert.ok(change.$set.revokedAt instanceof Date);
        assert.equal(change.$set.revocationReason, 'account_disabled');
        assert.equal(opts.session, session);
        sessionRevocationCalls += 1;
        return { acknowledged: true, modifiedCount: 0 };
    };
    User.findOneAndUpdate = (query, change, opts) => {
        filter = query; update = change; options = opts;
        assert.equal(opts.session, session);
        return { select: async () => ({ _id: targetId, name: 'Warden One', email: 'one@example.com', role: 'warden', isActive: false }) };
    };
    Student.deleteMany = CheckInRecord.deleteMany = Payment.deleteMany = MaintenanceTicket.deleteMany = async () => { historyDeleteCalls += 1; };
    try {
        const response = await api.request(`/api/accounts/staff/${targetId}/disable`, { method: 'PATCH' });
        const body = await response.json();
        assert.equal(response.status, 200);
        assert.deepEqual(filter, { _id: String(targetId), role: { $in: ['warden', 'office_staff', 'security_staff', 'university_management', 'staff'] }, isActive: { $ne: false } });
        assert.deepEqual(update, { $set: { isActive: false }, $inc: { authSessionFence: 1 } });
        assert.equal(options.new, true);
        assert.equal(body.data.isActive, false);
        assert.equal(body.data.role, 'warden');
        assert.equal(activity.action, 'institutional_account.disable');
        assert.equal(activity.required, undefined);
        assert.equal(sessionRevocationCalls, 1);
        assert.equal(historyDeleteCalls, 0);
        assert.equal(Object.values(history).flat().length, 4);

        const selfDisable = await api.request(`/api/accounts/staff/${api.user._id}/disable`, { method: 'PATCH' });
        assert.equal(selfDisable.status, 400);
    } finally {
        User.findOneAndUpdate = originals.findOneAndUpdate;
        User.findOne = originals.findOne;
        AuthSession.updateMany = originals.authSessionUpdateMany;
        identityClaims.validateEmailOwnership = originals.validateEmailOwnership;
        mongoose.startSession = originals.startSession;
        Student.deleteMany = originals.studentDelete;
        CheckInRecord.deleteMany = originals.checkInDelete;
        Payment.deleteMany = originals.paymentDelete;
        MaintenanceTicket.deleteMany = originals.ticketDelete;
        Activity.create = originals.activity;
    }
});

test('disabled accounts cannot access authenticated account-management APIs', async (t) => {
    const api = createRoleApi(t, 'admin');
    api.user.isActive = false;
    assert.equal((await api.request('/api/accounts/staff')).status, 401);
});

test('room bed claim uses a conditional capacity update under the supplied session', async () => {
    const { claimRoomBed } = require('../utils/roomHelpers');
    const originalFindOneAndUpdate = Room.findOneAndUpdate;
    const originalActivityCreate = Activity.create;
    const state = { capacity: 1, occupied: 0, unavailable: 0, occupants: [] };
    const session = { id: 'mock-session' };
    let observedFilter;
    let observedOptions;
    let activityDocument;
    let activityOptions;
    Activity.create = async (documents, options) => { activityDocument = documents[0]; activityOptions = options; return []; };
    Room.findOneAndUpdate = async (filter, pipeline, options) => {
        observedFilter = filter;
        observedOptions = options;
        if (state.occupied + state.unavailable >= state.capacity) return null;
        state.occupied += 1;
        state.occupants.push('Student');
        return { _id: 'room-record-id', number: '101', ...state };
    };
    try {
        const results = await Promise.all([
            claimRoomBed('101', { name: 'Student' }, { session, actor: { _id: 'actor-id', name: 'Staff', role: 'staff' } }),
            claimRoomBed('101', { name: 'Student' }, { session, actor: { _id: 'actor-id', name: 'Staff', role: 'staff' } })
        ]);
        assert.equal(results.filter(Boolean).length, 1);
        assert.equal(state.occupied, 1);
        assert.equal(observedFilter.number, '101');
        assert.ok(observedFilter.$expr.$lt);
        assert.equal(observedOptions.session, session);
        assert.equal(activityOptions.session, session);
        assert.equal(activityDocument.action, 'room.student_assign');
        assert.equal(activityDocument.actorRole, 'staff');
        assert.equal(activityDocument.resourceId, 'room-record-id');
        assert.ok(Array.isArray(Room.schema.path('occupants').options.type));
    } finally {
        Room.findOneAndUpdate = originalFindOneAndUpdate;
        Activity.create = originalActivityCreate;
    }
});

test('all five Room aggregation helpers pass the Mongoose 9 updatePipeline option and session', async () => {
    const {
        blockRoomBed,
        claimRoomBed,
        releaseStudentFromCurrentRoom,
        releaseUnavailableBed,
        updateStudentNameInCurrentRoom
    } = require('../utils/roomHelpers');
    const originalFindOneAndUpdate = Room.findOneAndUpdate;
    const originalActivityCreate = Activity.create;
    const session = { id: 'room-pipeline-session' };
    const calls = [];
    const activities = [];
    Room.findOneAndUpdate = async (filter, pipeline, options) => {
        calls.push({ filter, pipeline, options });
        return { _id: 'room-record-id', number: '101' };
    };
    Activity.create = async (documents, options) => { activities.push({ documents, options }); return []; };
    try {
        await releaseStudentFromCurrentRoom({ roomNumber: '101', name: '$Student' }, { session });
        await updateStudentNameInCurrentRoom({ roomNumber: '101', name: '$Renamed Student' }, '$Student', { session });
        await claimRoomBed('101', { name: '$Student' }, { session, actor: { _id: 'actor-id', role: 'staff' } });
        await blockRoomBed('101', { session });
        await releaseUnavailableBed('101', { session });

        assert.equal(calls.length, 5);
        for (const { pipeline, options } of calls) {
            assert.ok(Array.isArray(pipeline));
            assert.equal(options.updatePipeline, true);
            assert.equal(options.session, session);
            assert.equal(options.new, true);
        }
        assert.deepEqual(calls[0].filter, { number: '101', occupied: { $gt: 0 }, occupants: '$Student' });
        assert.deepEqual(calls[1].filter, { number: '101', occupied: { $gt: 0 }, occupants: '$Student' });
        const releaseOccupants = calls[0].pipeline[0].$set.occupants.$let;
        assert.deepEqual(releaseOccupants.vars.index.$indexOfArray[1], { $literal: '$Student' });
        const releasePrefix = releaseOccupants.in.$cond[1].$concatArrays[0].$cond;
        assert.deepEqual(releasePrefix[1], { $slice: ['$$names', 0, '$$index'] });
        assert.deepEqual(releasePrefix[2], []);
        assert.equal(releasePrefix[0].$gt[1], 0);
        assert.deepEqual(calls[0].pipeline[0].$set.occupied, { $max: [0, { $subtract: ['$occupied', 1] }] });
        assert.equal(Object.hasOwn(calls[0].pipeline[0].$set, 'unavailable'), false);
        const renameOccupants = calls[1].pipeline[0].$set.occupants.$let;
        assert.deepEqual(renameOccupants.vars.index.$indexOfArray[1], { $literal: '$Student' });
        const renamePrefix = renameOccupants.in.$cond[1].$concatArrays[0].$cond;
        assert.deepEqual(renamePrefix[1], { $slice: ['$$names', 0, '$$index'] });
        assert.deepEqual(renamePrefix[2], []);
        assert.equal(renamePrefix[0].$gt[1], 0);
        assert.deepEqual(renameOccupants.in.$cond[1].$concatArrays[1], [{ $literal: '$Renamed Student' }]);
        assert.deepEqual(calls[2].pipeline[0].$set.occupants.$concatArrays[1], [{ $literal: '$Student' }]);
        assert.equal(calls[2].filter.number, '101');
        assert.ok(calls[2].filter.$expr.$lt);
        assert.equal(calls[3].filter.number, '101');
        assert.ok(calls[3].filter.$expr.$lt);
        assert.deepEqual(calls[4].filter, { number: '101', unavailable: { $gt: 0 } });
        assert.equal(activities.length, 2);
        assert.ok(activities.every(({ options }) => options.session === session));
        assert.equal(activities[0].documents[0].action, 'room.student_release');
        assert.equal(activities[1].documents[0].action, 'room.student_assign');
    } finally {
        Room.findOneAndUpdate = originalFindOneAndUpdate;
        Activity.create = originalActivityCreate;
    }
});

const evaluateRoomAggregationExpression = (expression, context, sliceCounts = []) => {
    if (Array.isArray(expression)) return expression.map((entry) => evaluateRoomAggregationExpression(entry, context, sliceCounts));
    if (typeof expression === 'string') {
        if (expression.startsWith('$$')) return context.variables[expression.slice(2)];
        if (expression.startsWith('$')) return context.document[expression.slice(1)];
        return expression;
    }
    if (!expression || typeof expression !== 'object') return expression;
    if (Object.hasOwn(expression, '$literal')) return expression.$literal;
    if (Object.hasOwn(expression, '$let')) {
        const variables = { ...context.variables };
        for (const [name, value] of Object.entries(expression.$let.vars)) {
            variables[name] = evaluateRoomAggregationExpression(value, context, sliceCounts);
        }
        return evaluateRoomAggregationExpression(expression.$let.in, { ...context, variables }, sliceCounts);
    }
    if (Object.hasOwn(expression, '$ifNull')) {
        const [candidate, fallback] = expression.$ifNull.map((value) => evaluateRoomAggregationExpression(value, context, sliceCounts));
        return candidate === null || candidate === undefined ? fallback : candidate;
    }
    if (Object.hasOwn(expression, '$indexOfArray')) {
        const [array, value] = expression.$indexOfArray.map((item) => evaluateRoomAggregationExpression(item, context, sliceCounts));
        return array.indexOf(value);
    }
    if (Object.hasOwn(expression, '$gte')) {
        const [left, right] = expression.$gte.map((item) => evaluateRoomAggregationExpression(item, context, sliceCounts));
        return left >= right;
    }
    if (Object.hasOwn(expression, '$gt')) {
        const [left, right] = expression.$gt.map((item) => evaluateRoomAggregationExpression(item, context, sliceCounts));
        return left > right;
    }
    if (Object.hasOwn(expression, '$cond')) {
        const [condition, whenTrue, whenFalse] = expression.$cond;
        return evaluateRoomAggregationExpression(condition, context, sliceCounts)
            ? evaluateRoomAggregationExpression(whenTrue, context, sliceCounts)
            : evaluateRoomAggregationExpression(whenFalse, context, sliceCounts);
    }
    if (Object.hasOwn(expression, '$slice')) {
        const [array, position, count] = expression.$slice.map((item) => evaluateRoomAggregationExpression(item, context, sliceCounts));
        assert.ok(count > 0, `Three-argument $slice count must be positive; received ${count}.`);
        sliceCounts.push({ position, count });
        return array.slice(position, position + count);
    }
    if (Object.hasOwn(expression, '$size')) {
        return evaluateRoomAggregationExpression(expression.$size, context, sliceCounts).length;
    }
    if (Object.hasOwn(expression, '$add')) {
        return expression.$add.map((item) => evaluateRoomAggregationExpression(item, context, sliceCounts)).reduce((sum, value) => sum + value, 0);
    }
    if (Object.hasOwn(expression, '$concatArrays')) {
        return expression.$concatArrays.flatMap((item) => evaluateRoomAggregationExpression(item, context, sliceCounts));
    }
    throw new Error(`Unsupported expression in offline room-pipeline evaluator: ${Object.keys(expression)[0]}`);
};

test('room release pipeline handles first, last, middle, only, and duplicate occupants (mocked expression evaluation)', async () => {
    const { releaseStudentFromCurrentRoom, updateStudentNameInCurrentRoom } = require('../utils/roomHelpers');
    const originalFindOneAndUpdate = Room.findOneAndUpdate;
    const originalActivityCreate = Activity.create;
    const calls = [];
    const activities = [];
    const session = { id: 'slice-boundary-session' };
    Room.findOneAndUpdate = async (filter, pipeline, options) => {
        calls.push({ filter, pipeline, options });
        return { _id: 'room-record-id', number: filter.number };
    };
    Activity.create = async (documents, options) => { activities.push({ documents, options }); return []; };
    try {
        await releaseStudentFromCurrentRoom({ roomNumber: '101', name: '$Target' }, { session });
        const pipeline = calls[0].pipeline;
        const occupantsExpression = pipeline[0].$set.occupants;
        const removeOne = (occupants) => {
            const sliceCounts = [];
            const result = evaluateRoomAggregationExpression(occupantsExpression, {
                document: { occupants },
                variables: {}
            }, sliceCounts);
            return { result, sliceCounts };
        };
        const cases = [
            { label: 'only occupant', occupants: ['$Target'], expected: [], slices: [{ position: 1, count: 1 }] },
            { label: 'first occupant', occupants: ['$Target', 'Second', 'Third'], expected: ['Second', 'Third'], slices: [{ position: 1, count: 3 }] },
            { label: 'last occupant', occupants: ['First', 'Second', '$Target'], expected: ['First', 'Second'], slices: [{ position: 0, count: 2 }, { position: 3, count: 3 }] },
            { label: 'middle occupant', occupants: ['First', '$Target', 'Last'], expected: ['First', 'Last'], slices: [{ position: 0, count: 1 }, { position: 2, count: 3 }] },
            { label: 'one duplicated name', occupants: ['First', '$Target', '$Target', 'Last'], expected: ['First', '$Target', 'Last'], slices: [{ position: 0, count: 1 }, { position: 2, count: 4 }] }
        ];

        for (const { label, occupants, expected, slices: expectedSlices } of cases) {
            const { result, sliceCounts } = removeOne(occupants);
            assert.deepEqual(result, expected, `${label} removal must preserve order and remove one matching occurrence.`);
            assert.deepEqual(sliceCounts, expectedSlices, `${label} must use the expected prefix/suffix slice positions and counts.`);
            assert.ok(sliceCounts.every(({ count }) => count > 0), `${label} removal must never evaluate a nonpositive $slice count.`);
        }

        await updateStudentNameInCurrentRoom({ roomNumber: '101', name: '$Renamed' }, '$Target', { session });
        const renamePipeline = calls[1].pipeline;
        const renameOccupantsExpression = renamePipeline[0].$set.occupants;
        assert.deepEqual(renameOccupantsExpression.$let.vars.index.$indexOfArray[1], { $literal: '$Target' });
        const renameSlices = [];
        const renamedOnly = evaluateRoomAggregationExpression(renameOccupantsExpression, {
            document: { occupants: ['$Target'] }, variables: {}
        }, renameSlices);
        assert.deepEqual(renamedOnly, ['$Renamed']);
        assert.deepEqual(renameSlices, [{ position: 1, count: 1 }]);
        const renameCases = [
            { label: 'only', occupants: ['$Target'], expected: ['$Renamed'], slices: [{ position: 1, count: 1 }] },
            { label: 'first', occupants: ['$Target', 'Second', 'Third'], expected: ['$Renamed', 'Second', 'Third'], slices: [{ position: 1, count: 3 }] },
            { label: 'last', occupants: ['First', 'Second', '$Target'], expected: ['First', 'Second', '$Renamed'], slices: [{ position: 0, count: 2 }, { position: 3, count: 3 }] },
            { label: 'middle', occupants: ['First', '$Target', 'Last'], expected: ['First', '$Renamed', 'Last'], slices: [{ position: 0, count: 1 }, { position: 2, count: 3 }] },
            { label: 'first duplicate', occupants: ['First', '$Target', '$Target', 'Last'], expected: ['First', '$Renamed', '$Target', 'Last'], slices: [{ position: 0, count: 1 }, { position: 2, count: 4 }] }
        ];
        for (const { label, occupants, expected, slices } of renameCases) {
            const evaluatedSlices = [];
            const result = evaluateRoomAggregationExpression(renameOccupantsExpression, {
                document: { occupants }, variables: {}
            }, evaluatedSlices);
            assert.deepEqual(result, expected, `${label} rename must preserve order and replace one occurrence.`);
            assert.deepEqual(evaluatedSlices, slices);
            assert.ok(evaluatedSlices.every(({ count }) => count > 0));
        }
        for (const call of calls) {
            assert.equal(call.options.updatePipeline, true);
            assert.equal(call.options.session, session);
        }
        assert.deepEqual(calls[0].pipeline[0].$set.occupied, { $max: [0, { $subtract: ['$occupied', 1] }] });
        assert.equal(Object.hasOwn(calls[0].pipeline[0].$set, 'unavailable'), false);
        assert.ok(calls[0].pipeline[1].$set.status.$cond);
        assert.equal(activities.length, 1);
        assert.equal(activities[0].documents[0].action, 'room.student_release');
        assert.equal(activities[0].options.session, session);
    } finally {
        Room.findOneAndUpdate = originalFindOneAndUpdate;
        Activity.create = originalActivityCreate;
    }
});

test('Mongoose accepts a Room update pipeline only when updatePipeline is enabled (offline)', () => {
    const pipeline = [{ $set: { occupied: 1 } }];
    const session = { id: 'offline-query-session' };
    assert.throws(
        () => Room.findOneAndUpdate({ number: 'offline' }, pipeline, { new: true, session }),
        /Cannot pass an array to query updates unless the `updatePipeline` option is set/
    );

    const query = Room.findOneAndUpdate(
        { number: 'offline' }, pipeline, { new: true, session, updatePipeline: true }
    );
    assert.ok(query instanceof mongoose.Query);
    assert.equal(query.op, 'findOneAndUpdate');
    assert.equal(query._mongooseOptions.updatePipeline, true);
    assert.equal(query.getOptions().session.id, session.id);
    assert.equal(query.getOptions().new, true);
});

test('room assignment rejects missing, empty, or malformed canonical Student IDs before database work', async () => {
    const originals = { startSession: mongoose.startSession, studentFindById: Student.findById, studentFindOne: Student.findOne };
    let sessionCalls = 0;
    let idLookupCalls = 0;
    let nameLookupCalls = 0;
    mongoose.startSession = async () => { sessionCalls += 1; throw new Error('Invalid IDs must be rejected before starting a transaction.'); };
    Student.findById = () => { idLookupCalls += 1; throw new Error('Invalid IDs must not query Students.'); };
    Student.findOne = () => { nameLookupCalls += 1; throw new Error('Name lookup must not be used.'); };
    try {
        for (const body of [{}, { studentId: '' }, { studentId: '   ' }, { studentId: 'not-an-object-id' }, { studentId: '123' }]) {
            const response = responseHarness();
            await require('../controllers/roomController').assignStudentToRoom({
                user: { role: 'staff' }, params: { number: '101' }, body
            }, response);
            assert.equal(response.statusCode, 400);
            assert.equal(response.body.message, 'A valid student ID is required.');
        }
        assert.equal(sessionCalls, 0);
        assert.equal(idLookupCalls, 0);
        assert.equal(nameLookupCalls, 0);
    } finally {
        mongoose.startSession = originals.startSession;
        Student.findById = originals.studentFindById;
        Student.findOne = originals.studentFindOne;
    }
});

test('room assignment resolves only the canonical Student ID and preserves capacity, session, and activity behavior', async () => {
    const originals = {
        startSession: mongoose.startSession,
        studentFindById: Student.findById,
        studentFindOne: Student.findOne,
        roomFind: Room.find,
        roomUpdate: Room.findOneAndUpdate,
        activity: Activity.create,
        hostelFind: Hostel.findOne,
        bedFind: Bed.find,
        bedUpdate: Bed.findOneAndUpdate,
        allotmentFind: Allotment.findOne,
        allotmentList: Allotment.find,
        allotmentExists: Allotment.exists,
        allotmentSave: Allotment.prototype.save
    };
    const expectedStudentId = new mongoose.Types.ObjectId();
    const state = { roomNumber: null, occupied: 0, unavailable: 0, capacity: 1, occupants: [] };
    const room = { _id: new mongoose.Types.ObjectId(), number: '101' };
    const student = {
        _id: expectedStudentId,
        name: 'Canonical Student',
        roomNumber: null,
        async save({ session }) { assert.equal(session, transactionSession); }
    };
    let idLookup;
    let nameLookupCalls = 0;
    let assignmentOptions;
    let activityOptions;
    const bedId = new mongoose.Types.ObjectId();
    const bed = { _id: bedId, roomId: room._id, label: 'A', operationalState: 'Available' };
    const transactionSession = {
        async withTransaction(callback) { return callback(transactionSession); },
        async endSession() {}
    };
    mongoose.startSession = async () => transactionSession;
    Student.findById = (id) => {
        idLookup = id;
        return { session: async (session) => { assert.equal(session, transactionSession); return student; } };
    };
    Student.findOne = () => { nameLookupCalls += 1; throw new Error('Name-based fallback must not be used.'); };
    Room.find = (filter) => {
        assert.deepEqual(filter, { number: '101', archivedAt: null });
        return { limit: () => ({ session: async (session) => { assert.equal(session, transactionSession); return [room]; } }) };
    };
    Hostel.findOne = () => ({ session: async (session) => { assert.equal(session, transactionSession); return { _id: room.hostelId || new mongoose.Types.ObjectId() }; } });
    room.hostelId = new mongoose.Types.ObjectId();
    Allotment.findOne = () => ({ session: async (session) => { assert.equal(session, transactionSession); return null; } });
    Allotment.find = () => ({ select() { return this; }, session: async (session) => { assert.equal(session, transactionSession); return []; } });
    Allotment.exists = () => {
        const query = {
            session(session) { assert.equal(session, transactionSession); return query; },
            then(resolve, reject) { return Promise.resolve(null).then(resolve, reject); }
        };
        return query;
    };
    Allotment.prototype.save = async function save({ session }) { assert.equal(session, transactionSession); };
    Bed.find = () => ({ sort: () => ({ session: async (session) => { assert.equal(session, transactionSession); return [bed]; } }) });
    Bed.findOneAndUpdate = async (_filter, _update, options) => { assert.equal(options.session, transactionSession); return bed; };
    Room.findOneAndUpdate = async (filter, _pipeline, options) => {
        assignmentOptions = options;
        assert.equal(options.session, transactionSession);
        assert.equal(String(filter._id), String(room._id));
        assert.ok(filter.$expr.$lt);
        if (state.occupied + state.unavailable >= state.capacity) return null;
        state.occupied += 1;
        state.occupants.push(student.name);
        return { ...room, ...state };
    };
    Activity.create = async (_documents, options) => { activityOptions = options; return []; };
    try {
        const response = responseHarness();
        await require('../controllers/roomController').assignStudentToRoom({
            user: { _id: new mongoose.Types.ObjectId(), role: 'staff' },
            params: { number: '101' },
            body: { studentId: String(expectedStudentId), studentName: 'Different Student' }
        }, response);

        assert.equal(response.statusCode, 200);
        assert.equal(idLookup, String(expectedStudentId));
        assert.equal(nameLookupCalls, 0);
        assert.equal(student.roomNumber, '101');
        assert.equal(state.occupied, 1);
        assert.deepEqual(state.occupants, ['Canonical Student']);
        assert.equal(assignmentOptions.session, transactionSession);
        assert.equal(activityOptions.session, transactionSession);
    } finally {
        mongoose.startSession = originals.startSession;
        Student.findById = originals.studentFindById;
        Student.findOne = originals.studentFindOne;
        Room.find = originals.roomFind;
        Room.findOneAndUpdate = originals.roomUpdate;
        Activity.create = originals.activity;
        Hostel.findOne = originals.hostelFind;
        Bed.find = originals.bedFind;
        Bed.findOneAndUpdate = originals.bedUpdate;
        Allotment.findOne = originals.allotmentFind;
        Allotment.find = originals.allotmentList;
        Allotment.exists = originals.allotmentExists;
        Allotment.prototype.save = originals.allotmentSave;
    }
});

test('room and check-in operations return safe service-unavailable errors when transactions are unsupported', async () => {
    const originalStartSession = mongoose.startSession;
    const unsupported = Object.assign(new Error('transactions are not supported'), { code: 20 });
    mongoose.startSession = async () => { throw unsupported; };
    try {
        const roomResponse = responseHarness();
        await require('../controllers/roomController').assignStudentToRoom({
            user: { role: 'staff' }, params: { number: '101' }, body: { studentId: '507f1f77bcf86cd799439011' }
        }, roomResponse);
        const checkInResponse = responseHarness();
        await require('../controllers/checkInController').processCheckIn({
            user: { role: 'staff' },
            body: { studentId: '507f1f77bcf86cd799439011', date: '2025-06-01', idDocument: 'ID', roomNumber: '101', bed: 'A' }
        }, checkInResponse);
        for (const response of [roomResponse, checkInResponse]) {
            assert.equal(response.statusCode, 503);
            assert.match(response.body.message, /replica set or sharded deployment/);
            assert.doesNotMatch(response.body.message, /transactions are not supported/);
        }
    } finally {
        mongoose.startSession = originalStartSession;
    }
});

test('room assignment rolls back prior-room release, target claim, Student change, and activity on failure (mocked)', async () => {
    const state = {
        studentRoom: '100', oldOccupied: 1, oldOccupants: ['Alex'],
        targetOccupied: 0, targetOccupants: [], targetCapacity: 1
    };
    const restoreSession = installMockTransaction(state);
    const originals = { studentFind: Student.findById, roomFind: Room.findOne, roomUpdate: Room.findOneAndUpdate, activity: Activity.create };
    const student = {
        _id: new mongoose.Types.ObjectId(), name: 'Alex', roomNumber: state.studentRoom,
        async save({ session }) { assert.ok(session); state.studentRoom = this.roomNumber; }
    };
    Student.findById = () => valueQuery(student);
    Room.findOne = () => valueQuery({ number: '101' });
    Room.findOneAndUpdate = async (filter, pipeline, options) => {
        assert.ok(options.session);
        if (filter.$expr) {
            if (state.targetOccupied + state.targetUnavailable >= state.targetCapacity) return null;
            state.targetOccupied += 1;
            state.targetOccupants.push('Alex');
            return { number: '101', occupied: state.targetOccupied };
        }
        state.oldOccupied -= 1;
        state.oldOccupants = [];
        return { number: '100' };
    };
    Activity.create = async (_documents, options) => { assert.ok(options.session); throw new Error('simulated later write failure'); };
    try {
        const res = responseHarness();
        await require('../controllers/roomController').assignStudentToRoom({
            user: { role: 'staff' }, params: { number: '101' }, body: { studentId: String(student._id) }
        }, res);
        assert.equal(res.statusCode, 500);
        assert.deepEqual(state, { studentRoom: '100', oldOccupied: 1, oldOccupants: ['Alex'], targetOccupied: 0, targetOccupants: [], targetCapacity: 1 });
    } finally {
        restoreSession();
        Student.findById = originals.studentFind; Room.findOne = originals.roomFind;
        Room.findOneAndUpdate = originals.roomUpdate; Activity.create = originals.activity;
    }
});

test('serialized transaction mock keeps one Student assigned to one Room during concurrent moves (mocked)', async () => {
    const hostelId = new mongoose.Types.ObjectId();
    const roomIdA = new mongoose.Types.ObjectId();
    const roomIdB = new mongoose.Types.ObjectId();
    const bedIdA = new mongoose.Types.ObjectId();
    const bedIdB = new mongoose.Types.ObjectId();
    const state = {
        studentRoom: null,
        rooms: {
            A: { _id: roomIdA, hostelId, number: 'A', capacity: 1, occupied: 0, unavailable: 0, occupants: [], beds: [{ _id: bedIdA, operationalState: 'Available' }] },
            B: { _id: roomIdB, hostelId, number: 'B', capacity: 1, occupied: 0, unavailable: 0, occupants: [], beds: [{ _id: bedIdB, operationalState: 'Available' }] }
        },
        activeAllotment: null
    };
    const originalStartSession = mongoose.startSession;
    const originals = {
        studentFind: Student.findById, roomFind: Room.find, roomFindById: Room.findById, roomUpdate: Room.findOneAndUpdate,
        hostelFind: Hostel.findOne, bedFind: Bed.find, bedUpdate: Bed.findOneAndUpdate,
        allotmentFind: Allotment.findOne, allotmentList: Allotment.find, allotmentExists: Allotment.exists,
        allotmentSave: Allotment.prototype.save, activity: Activity.create
    };
    let transactionQueue = Promise.resolve();
    mongoose.startSession = async () => ({
        async withTransaction(callback) {
            const previous = transactionQueue;
            let release;
            transactionQueue = new Promise((resolve) => { release = resolve; });
            await previous;
            try { return await callback(this); } finally { release(); }
        },
        async endSession() {}
    });
    const studentId = new mongoose.Types.ObjectId();
    Student.findById = () => ({ session: async () => ({
        _id: studentId,
        name: 'Concurrent Student',
        get roomNumber() { return state.studentRoom; },
        set roomNumber(value) { state.studentRoom = value; },
        async save({ session }) { assert.ok(session); }
    }) });
    Room.find = (filter) => ({ limit: () => ({ session: async () => Object.values(state.rooms).filter((room) => room.number === filter.number) }) });
    Room.findById = (id) => ({ session: async () => Object.values(state.rooms).find((room) => String(room._id) === String(id)) || null });
    Hostel.findOne = () => ({ session: async () => ({ _id: hostelId }) });
    Allotment.findOne = () => ({ session: async () => state.activeAllotment?.status === 'active' ? state.activeAllotment : null });
    Allotment.find = (filter) => ({ select() { return this; }, session: async () => state.activeAllotment?.status === 'active' && String(state.activeAllotment.roomId) === String(filter.roomId) ? [state.activeAllotment] : [] });
    Allotment.exists = () => {
        const query = { session() { return query; }, then(resolve, reject) { return Promise.resolve(null).then(resolve, reject); } };
        return query;
    };
    Allotment.prototype.save = async function save({ session }) { assert.ok(session); state.activeAllotment = this; };
    Bed.find = (filter) => ({ sort() { return this; }, session: async () => {
        const room = Object.values(state.rooms).find((item) => String(item._id) === String(filter.roomId));
        return room ? room.beds.filter((bed) => bed.operationalState === 'Available') : [];
    } });
    Bed.findOneAndUpdate = async (filter, _update, options) => {
        assert.ok(options.session);
        const room = Object.values(state.rooms).find((item) => String(item._id) === String(filter.roomId));
        return room?.beds.find((bed) => String(bed._id) === String(filter._id)) || null;
    };
    Room.findOneAndUpdate = async (filter, _pipeline, options) => {
        assert.ok(options.session);
        const room = Object.values(state.rooms).find((item) => String(item._id) === String(filter._id));
        if (!room) return null;
        if (filter.$expr) {
            if (room.occupied + room.unavailable >= room.capacity) return null;
            room.occupied += 1; room.occupants.push('Concurrent Student');
        } else {
            if (!room.occupants.includes(filter.occupants)) return null;
            room.occupied -= 1; room.occupants = [];
        }
        return room;
    };
    Activity.create = async (_documents, options) => { assert.ok(options.session); return []; };
    try {
        const assign = require('../controllers/roomController').assignStudentToRoom;
        const first = responseHarness(); const second = responseHarness();
        await Promise.all([
            assign({ user: { role: 'staff' }, params: { number: 'A' }, body: { studentId: String(studentId) } }, first),
            assign({ user: { role: 'staff' }, params: { number: 'B' }, body: { studentId: String(studentId) } }, second)
        ]);
        assert.deepEqual([first.statusCode, second.statusCode], [200, 200]);
        const occupiedRooms = Object.values(state.rooms).filter((room) => room.occupied === 1);
        assert.equal(occupiedRooms.length, 1);
        assert.equal(state.studentRoom, occupiedRooms[0].number);
        assert.equal(state.activeAllotment.status, 'active');
        assert.equal(String(state.activeAllotment.roomId), String(occupiedRooms[0]._id));
    } finally {
        mongoose.startSession = originalStartSession;
        Student.findById = originals.studentFind; Room.find = originals.roomFind; Room.findById = originals.roomFindById;
        Room.findOneAndUpdate = originals.roomUpdate; Hostel.findOne = originals.hostelFind;
        Bed.find = originals.bedFind; Bed.findOneAndUpdate = originals.bedUpdate;
        Allotment.findOne = originals.allotmentFind; Allotment.find = originals.allotmentList;
        Allotment.exists = originals.allotmentExists; Allotment.prototype.save = originals.allotmentSave;
        Activity.create = originals.activity;
    }
});

test('check-in reuses the authenticated Student\'s existing verified Bed allotment (mocked)', async () => {
    const session = makeTransactionSession();
    const originalStartSession = mongoose.startSession;
    const originals = {
        studentFindById: Student.findById,
        roomFind: Room.find,
        roomFindById: Room.findById,
        bedFindOne: Bed.findOne,
        allotmentFindOne: Allotment.findOne,
        allotmentSave: Allotment.prototype.save,
        roomUpdate: Room.findOneAndUpdate,
        bedUpdate: Bed.findOneAndUpdate,
        checkInCreate: CheckInRecord.create,
        activityCreate: Activity.create
    };
    const studentId = new mongoose.Types.ObjectId();
    const roomId = new mongoose.Types.ObjectId();
    const bedId = new mongoose.Types.ObjectId();
    const allotmentId = new mongoose.Types.ObjectId();
    const student = { _id: studentId, name: 'Verified Allotment Student', roomNumber: '101' };
    const room = { _id: roomId, number: '101' };
    const bed = { _id: bedId, roomId, label: 'A', operationalState: 'Available' };
    const existingAllotment = {
        _id: allotmentId, studentId, roomId, bedId,
        status: 'active', assignmentResolution: 'verified'
    };
    let activeAllotmentLookups = 0;
    let recordsCreated = 0;
    let activitiesCreated = 0;
    mongoose.startSession = async () => session;
    Student.findById = (id) => {
        assert.equal(String(id), String(studentId));
        return valueQuery(student);
    };
    Room.find = (filter) => {
        assert.equal(filter.number, room.number);
        return {
            limit(count) { assert.equal(count, 2); return this; },
            session: async (value) => { assert.equal(value, session); return [room]; }
        };
    };
    Room.findById = (id) => {
        assert.equal(String(id), String(roomId));
        return valueQuery(room);
    };
    Bed.findOne = (filter) => {
        assert.equal(String(filter._id), String(bedId));
        assert.equal(String(filter.roomId), String(roomId));
        return valueQuery(bed);
    };
    Allotment.findOne = (filter) => {
        activeAllotmentLookups += 1;
        assert.equal(String(filter.studentId), String(studentId));
        assert.equal(filter.status, 'active');
        return valueQuery(existingAllotment);
    };
    Allotment.prototype.save = async () => { throw new Error('Existing allotment must not be recreated.'); };
    Room.findOneAndUpdate = async () => { throw new Error('Existing Room projection must not be allocated twice.'); };
    Bed.findOneAndUpdate = async () => { throw new Error('Existing Bed must not be allocated twice.'); };
    CheckInRecord.create = async (documents, options) => {
        assert.equal(options.session, session);
        recordsCreated += 1;
        assert.equal(String(documents[0].allotmentId), String(allotmentId));
        assert.equal(String(documents[0].bedId), String(bedId));
        return [{ _id: new mongoose.Types.ObjectId(), ...documents[0] }];
    };
    Activity.create = async (_documents, options) => {
        assert.equal(options.session, session);
        activitiesCreated += 1;
        return [];
    };
    try {
        const response = responseHarness();
        await require('../controllers/checkInController').processCheckIn({
            user: { _id: new mongoose.Types.ObjectId(), role: 'staff' },
            body: {
                studentId: String(studentId), date: '2026-12-06', idDocument: 'University ID',
                roomNumber: room.number, bedId: String(bedId)
            }
        }, response);
        assert.equal(response.statusCode, 201);
        assert.equal(response.body.data.type, 'checkin');
        assert.equal(String(response.body.data.allotmentId), String(allotmentId));
        assert.equal(activeAllotmentLookups, 1);
        assert.equal(recordsCreated, 1);
        assert.equal(activitiesCreated, 1);
    } finally {
        mongoose.startSession = originalStartSession;
        Student.findById = originals.studentFindById;
        Room.find = originals.roomFind;
        Room.findById = originals.roomFindById;
        Bed.findOne = originals.bedFindOne;
        Allotment.findOne = originals.allotmentFindOne;
        Allotment.prototype.save = originals.allotmentSave;
        Room.findOneAndUpdate = originals.roomUpdate;
        Bed.findOneAndUpdate = originals.bedUpdate;
        CheckInRecord.create = originals.checkInCreate;
        Activity.create = originals.activityCreate;
    }
});

test('check-in and checkout roll back their preceding writes when later writes fail (mocked)', async () => {
    const checkInState = { studentRoom: null, roomOccupied: 0, occupants: [], records: 0 };
    const restoreSession = installMockTransaction(checkInState);
    const originals = {
        studentFind: Student.findById, roomFind: Room.findOne, roomUpdate: Room.findOneAndUpdate,
        checkinCreate: CheckInRecord.create, activity: Activity.create
    };
    const student = {
        _id: new mongoose.Types.ObjectId(), name: 'Alex', roomNumber: null,
        async save({ session }) { assert.ok(session); checkInState.studentRoom = this.roomNumber; }
    };
    Student.findById = () => valueQuery(student);
    Room.findOne = () => valueQuery({ number: '101' });
    Room.findOneAndUpdate = async (filter, pipeline, options) => {
        assert.ok(options.session);
        if (!filter.$expr || checkInState.roomOccupied >= 1) return null;
        checkInState.roomOccupied += 1; checkInState.occupants.push('Alex');
        return { number: '101', occupied: checkInState.roomOccupied };
    };
    CheckInRecord.create = async (_docs, options) => { assert.ok(options.session); throw new Error('simulated check-in record failure'); };
    Activity.create = async () => [];
    try {
        const res = responseHarness();
        await require('../controllers/checkInController').processCheckIn({
            user: { role: 'staff' }, body: { studentId: String(student._id), date: '2025-06-01', idDocument: 'ID', roomNumber: '101', bed: 'A' }
        }, res);
        assert.equal(res.statusCode, 500);
        assert.deepEqual(checkInState, { studentRoom: null, roomOccupied: 0, occupants: [], records: 0 });
    } finally {
        restoreSession(); Student.findById = originals.studentFind; Room.findOne = originals.roomFind;
        Room.findOneAndUpdate = originals.roomUpdate; CheckInRecord.create = originals.checkinCreate; Activity.create = originals.activity;
    }

    const checkOutState = { studentRoom: '101', roomOccupied: 1, occupants: ['Alex'], records: 0 };
    const restoreCheckOut = installMockTransaction(checkOutState);
    const checkOutStudent = {
        _id: new mongoose.Types.ObjectId(), name: 'Alex', roomNumber: '101',
        async save({ session }) { assert.ok(session); checkOutState.studentRoom = this.roomNumber; }
    };
    Student.findById = () => valueQuery(checkOutStudent);
    Room.findOneAndUpdate = async (_filter, _pipeline, options) => {
        assert.ok(options.session); checkOutState.roomOccupied -= 1; checkOutState.occupants = [];
        return { number: '101' };
    };
    CheckInRecord.create = async (_docs, options) => { assert.ok(options.session); checkOutState.records += 1; return [{ _id: 'record' }]; };
    Activity.create = async (_documents, options) => { assert.ok(options.session); throw new Error('simulated activity failure'); };
    try {
        const res = responseHarness();
        await require('../controllers/checkInController').processCheckOut({
            user: { role: 'staff' }, body: { studentId: String(checkOutStudent._id), date: '2025-06-01', keysReturned: true }
        }, res);
        assert.equal(res.statusCode, 500);
        assert.deepEqual(checkOutState, { studentRoom: '101', roomOccupied: 1, occupants: ['Alex'], records: 0 });
    } finally {
        restoreCheckOut(); Student.findById = originals.studentFind; Room.findOneAndUpdate = originals.roomUpdate;
        CheckInRecord.create = originals.checkinCreate; Activity.create = originals.activity;
    }
});

test('checkout damage-ticket identifier allocation failure rolls back prior writes (mocked)', async () => {
    const roomId = new mongoose.Types.ObjectId();
    const bedId = new mongoose.Types.ObjectId();
    const allotmentId = new mongoose.Types.ObjectId();
    const state = { studentRoom: '101', roomOccupied: 1, occupants: ['Alex'], records: 0, tickets: 0, allotmentStatus: 'active' };
    const restoreSession = installMockTransaction(state);
    const originals = {
        studentFind: Student.findById,
        roomFindById: Room.findById,
        roomUpdate: Room.findOneAndUpdate,
        bedUpdate: Bed.findOneAndUpdate,
        allotmentFind: Allotment.findOne,
        allotmentFindById: Allotment.findById,
        allotmentSave: Allotment.prototype.save,
        checkInCreate: CheckInRecord.create,
        ticketCreate: MaintenanceTicket.create,
        ticketCount: MaintenanceTicket.countDocuments,
        counterUpdate: IdentifierCounter.findOneAndUpdate,
        activityCreate: Activity.create
    };
    const session = { marker: 'checkout-session' };
    let countCalls = 0;
    const student = {
        _id: new mongoose.Types.ObjectId(), name: 'Alex',
        get roomNumber() { return state.studentRoom; },
        set roomNumber(value) { state.studentRoom = value; },
        async save(options) { assert.ok(options.session); }
    };
    const allotment = {
        _id: allotmentId, studentId: student._id, roomId, bedId, status: 'active', assignmentResolution: 'verified',
        async save({ session }) { assert.ok(session); state.allotmentStatus = this.status; }
    };
    Student.findById = () => valueQuery(student);
    Room.findById = () => valueQuery({ _id: roomId, number: '101' });
    Allotment.findOne = () => valueQuery(state.allotmentStatus === 'active' ? allotment : null);
    Allotment.findById = () => valueQuery(allotment);
    Bed.findOneAndUpdate = async (_filter, _update, options) => { assert.ok(options.session); return { _id: bedId }; };
    Allotment.prototype.save = async function save({ session }) { assert.ok(session); state.allotmentStatus = this.status; };
    Room.findOneAndUpdate = async (_filter, _pipeline, options) => {
        assert.ok(options.session);
        state.roomOccupied -= 1;
        state.occupants = [];
        return { _id: roomId, number: '101', occupied: 0, unavailable: 0, occupants: [] };
    };
    CheckInRecord.create = async (_documents, options) => {
        assert.ok(options.session);
        state.records += 1;
        return [{ _id: 'checkout-record' }];
    };
    MaintenanceTicket.create = async (_documents, options) => {
        assert.ok(options.session);
        state.tickets += 1;
    };
    MaintenanceTicket.countDocuments = async () => { countCalls += 1; throw new Error('count-based fallback must not run'); };
    IdentifierCounter.findOneAndUpdate = async (filter, update, options) => {
        assert.deepEqual(filter, { _id: 'maintenance' });
        assert.deepEqual(update, { $inc: { sequence: 1 } });
        assert.ok(options.session);
        throw Object.assign(new Error('counter unavailable'), { status: 503 });
    };
    Activity.create = async (_documents, options) => { assert.ok(options.session); };
    try {
        const response = responseHarness();
        await require('../controllers/checkInController').processCheckOut({
            user: { _id: new mongoose.Types.ObjectId(), role: 'staff' },
            body: { studentId: String(student._id), date: '2025-06-01', keysReturned: true, condition: 'Damage to report' }
        }, response);
        assert.equal(response.statusCode, 503);
        assert.deepEqual(state, { studentRoom: '101', roomOccupied: 1, occupants: ['Alex'], records: 0, tickets: 0, allotmentStatus: 'active' });
        assert.equal(countCalls, 0);
    } finally {
        restoreSession();
        Student.findById = originals.studentFind;
        Room.findById = originals.roomFindById;
        Room.findOneAndUpdate = originals.roomUpdate;
        Bed.findOneAndUpdate = originals.bedUpdate;
        Allotment.findOne = originals.allotmentFind;
        Allotment.findById = originals.allotmentFindById;
        Allotment.prototype.save = originals.allotmentSave;
        CheckInRecord.create = originals.checkInCreate;
        MaintenanceTicket.create = originals.ticketCreate;
        MaintenanceTicket.countDocuments = originals.ticketCount;
        IdentifierCounter.findOneAndUpdate = originals.counterUpdate;
        Activity.create = originals.activityCreate;
    }
});

test('check-in and checkout reject malformed IDs, invalid dates, and non-boolean key confirmation before transactions (mocked)', async () => {
    const originalStartSession = mongoose.startSession;
    const originalStudentFindById = Student.findById;
    let sessionStarts = 0;
    mongoose.startSession = async () => { sessionStarts += 1; throw new Error('Invalid request reached transaction startup.'); };
    Student.findById = () => { throw new Error('Invalid request reached database lookup.'); };
    const controller = require('../controllers/checkInController');

    try {
        const validId = '507f1f77bcf86cd799439011';
        const checkInBase = { studentId: validId, date: '2024-02-29', idDocument: 'ID', roomNumber: '101', bed: 'A' };
        const checkOutBase = { studentId: validId, date: '2000-02-29', keysReturned: true };
        const invalidIds = ['', 'not-an-object-id', '507f1f77bcf86cd79943901', '507f1f77bcf86cd7994390111', 123, null, [], {}];
        for (const studentId of invalidIds) {
            const checkIn = responseHarness();
            await controller.processCheckIn({ user: { role: 'staff' }, body: { ...checkInBase, studentId } }, checkIn);
            assert.equal(checkIn.statusCode, 400, `Check-in ID ${JSON.stringify(studentId)}`);
            const checkOut = responseHarness();
            await controller.processCheckOut({ user: { role: 'staff' }, body: { ...checkOutBase, studentId } }, checkOut);
            assert.equal(checkOut.statusCode, 400, `Check-out ID ${JSON.stringify(studentId)}`);
        }

        const missingCheckInId = responseHarness();
        await controller.processCheckIn({ user: { role: 'staff' }, body: { ...checkInBase, studentId: undefined } }, missingCheckInId);
        assert.equal(missingCheckInId.statusCode, 400);
        const missingCheckOutId = responseHarness();
        await controller.processCheckOut({ user: { role: 'staff' }, body: { ...checkOutBase, studentId: undefined } }, missingCheckOutId);
        assert.equal(missingCheckOutId.statusCode, 400);

        const invalidDates = ['2026-02-30', '1900-02-29', '2024-2-09', 'not-a-date', 20240229, null, [], {}];
        for (const date of invalidDates) {
            const checkIn = responseHarness();
            await controller.processCheckIn({ user: { role: 'staff' }, body: { ...checkInBase, date } }, checkIn);
            assert.equal(checkIn.statusCode, 400, `Check-in date ${JSON.stringify(date)}`);
            const checkOut = responseHarness();
            await controller.processCheckOut({ user: { role: 'staff' }, body: { ...checkOutBase, date } }, checkOut);
            assert.equal(checkOut.statusCode, 400, `Check-out date ${JSON.stringify(date)}`);
        }

        for (const keysReturned of [false, 'false', 'true', 0, 1, null, [], {}]) {
            const response = responseHarness();
            await controller.processCheckOut({ user: { role: 'staff' }, body: { ...checkOutBase, keysReturned } }, response);
            assert.equal(response.statusCode, 400, `keysReturned ${JSON.stringify(keysReturned)}`);
        }
        const missingKeys = responseHarness();
        const withoutKeys = { ...checkOutBase };
        delete withoutKeys.keysReturned;
        await controller.processCheckOut({ user: { role: 'staff' }, body: withoutKeys }, missingKeys);
        assert.equal(missingKeys.statusCode, 400);

        assert.equal(sessionStarts, 0, 'All invalid payloads must be rejected before transaction startup.');
        assert.equal(isObjectIdString(validId), true);
        assert.equal(isDateOnly('2000-02-29'), true);
        assert.equal(isDateOnly('2024-02-29'), true);
        assert.equal(isDateOnly('1900-02-28'), true);
        assert.equal(isDateOnly('1900-02-29'), false);
    } finally {
        mongoose.startSession = originalStartSession;
        Student.findById = originalStudentFindById;
    }
});

test('valid nonexistent Student ObjectId retains the not-found response (mocked)', async () => {
    const originalStartSession = mongoose.startSession;
    const originalStudentFindById = Student.findById;
    let lookupId;
    const session = {
        async withTransaction(callback) { return callback(); },
        async endSession() {}
    };
    mongoose.startSession = async () => session;
    Student.findById = (id) => {
        lookupId = id;
        return { session: async (providedSession) => { assert.equal(providedSession, session); return null; } };
    };
    try {
        const id = '507f1f77bcf86cd799439011';
        const response = responseHarness();
        await require('../controllers/checkInController').processCheckIn({
            user: { role: 'staff' },
            body: { studentId: id, date: '2024-02-29', idDocument: 'ID', roomNumber: '101', bed: 'A' }
        }, response);
        assert.equal(response.statusCode, 404);
        assert.equal(lookupId, id);
    } finally {
        mongoose.startSession = originalStartSession;
        Student.findById = originalStudentFindById;
    }
});

test('unexpected transaction/database failures remain generic server errors (mocked)', async () => {
    const originalStartSession = mongoose.startSession;
    mongoose.startSession = async () => { throw new Error('simulated database connection failure'); };
    try {
        const response = responseHarness();
        await require('../controllers/checkInController').processCheckIn({
            user: { role: 'staff' },
            body: { studentId: '507f1f77bcf86cd799439011', date: '2024-02-29', idDocument: 'ID', roomNumber: '101', bed: 'A' }
        }, response);
        assert.equal(response.statusCode, 500);
        assert.equal(response.body.message, 'Unable to process the check-in request.');
    } finally {
        mongoose.startSession = originalStartSession;
    }
});

const runStudentUpdateWithMocks = async ({ student, rooms, body, role = 'staff', userId, userStudentId, roomUpdateError }) => {
    const originals = {
        startSession: mongoose.startSession,
        studentFindById: Student.findById,
        studentFindByIdAndUpdate: Student.findByIdAndUpdate,
        roomFind: Room.find,
        roomFindById: Room.findById,
        roomUpdate: Room.findOneAndUpdate,
        bedFind: Bed.find,
        bedFindOneAndUpdate: Bed.findOneAndUpdate,
        hostelFind: Hostel.findOne,
        allotmentFind: Allotment.findOne,
        allotmentExists: Allotment.exists,
        allotmentSave: Allotment.prototype.save,
        userUpdate: User.updateOne,
        userFindOneAndUpdate: User.findOneAndUpdate,
        activity: Activity.create
    };
    let activeAllotment = student.roomNumber ? {
        _id: new mongoose.Types.ObjectId(), studentId: student._id,
        roomId: rooms.find((room) => room.number === student.roomNumber)?._id,
        bedId: rooms.find((room) => room.number === student.roomNumber)?.beds?.[0]?._id,
        status: 'active', assignmentResolution: 'verified',
        async save() { activeAllotment = this; }
    } : null;
    mongoose.startSession = async () => ({
        async withTransaction(callback) {
            const studentBefore = { ...student };
            const roomsBefore = structuredClone(rooms);
            const allotmentBefore = activeAllotment && { ...activeAllotment };
            try {
                return await callback(this);
            } catch (error) {
                Object.assign(student, studentBefore);
                rooms.splice(0, rooms.length, ...roomsBefore);
                activeAllotment = allotmentBefore;
                throw error;
            }
        },
        async endSession() {}
    });
    Student.findById = () => ({ session: async () => student });
    Student.findByIdAndUpdate = async (_id, updates) => {
        Object.assign(student, updates);
        return student;
    };
    Room.find = (filter) => ({
        limit: () => ({ session: async () => rooms.filter((room) => room.number === filter.number) })
    });
    Room.findById = (id) => ({ session: async () => rooms.find((room) => String(room._id) === String(id)) || null });
    Hostel.findOne = () => ({ session: async () => ({ _id: rooms[0]?.hostelId || new mongoose.Types.ObjectId() }) });
    Allotment.findOne = (filter) => ({
        session: async () => filter.assignmentResolution === 'legacy-unresolved' ? null
            : activeAllotment && activeAllotment.status === 'active' ? activeAllotment : null
    });
    Allotment.find = () => ({ select() { return this; }, session: async () => activeAllotment?.status === 'active' && activeAllotment.bedId ? [activeAllotment] : [] });
    Allotment.exists = () => {
        const query = { session() { return query; }, then(resolve, reject) { return Promise.resolve(null).then(resolve, reject); } };
        return query;
    };
    Allotment.prototype.save = async function save() { activeAllotment = this; };
    Bed.find = (filter) => ({ sort: () => ({ session: async () => {
        const room = rooms.find((item) => String(item._id) === String(filter.roomId));
        return (room?.beds || []).filter((bed) => bed.operationalState === 'Available');
    } }) });
    Bed.findOneAndUpdate = async (filter, update) => {
        const room = rooms.find((item) => String(item._id) === String(filter.roomId));
        const bed = room?.beds?.find((item) => String(item._id) === String(filter._id));
        if (bed) bed.allocationVersion = (bed.allocationVersion || 0) + 1;
        return bed || null;
    };
    Room.findOneAndUpdate = async (filter, pipeline, options) => {
        assert.ok(options.session);
        const room = rooms.find((candidate) => String(candidate._id) === String(filter._id));
        if (!room) return null;
        if (roomUpdateError) throw roomUpdateError;
        if (filter.$expr) {
            if (room.occupied + room.unavailable >= room.capacity) return null;
            room.occupied += 1;
            room.occupants.push(student.name);
            return room;
        }
        if (room.occupied <= 0 || !room.occupants.includes(filter.occupants)) return null;
        const occupantUpdate = pipeline[0]?.$set?.occupants;
        const replacement = occupantUpdate?.$let?.in?.$cond?.[1]?.$concatArrays?.[1];
        const index = room.occupants.indexOf(filter.occupants);
        if (Array.isArray(replacement)) {
            assert.deepEqual(replacement, [{ $literal: student.name }]);
            room.occupants[index] = replacement[0].$literal;
        } else {
            room.occupants.splice(index, 1);
            room.occupied -= 1;
        }
        return room;
    };
    User.updateOne = async (_filter, _update, options) => {
        assert.ok(options.session);
        return { acknowledged: true };
    };
    User.findOneAndUpdate = async (_filter, _update, options) => {
        assert.ok(options.session);
        return { _id: options.session?.mockLinkedUserId || new mongoose.Types.ObjectId(), role: 'student' };
    };
    Activity.create = async () => [];
    student.set = function set(updates) { Object.assign(this, updates); };
    student.save = async ({ session }) => { assert.ok(session); return student; };

    try {
        const response = responseHarness();
        await require('../controllers/studentController').updateStudent({
            user: { _id: userId || new mongoose.Types.ObjectId(), role, studentId: userStudentId || student._id },
            params: { id: String(student._id) },
            body
        }, response);
        return response;
    } finally {
        mongoose.startSession = originals.startSession;
        Student.findById = originals.studentFindById;
        Student.findByIdAndUpdate = originals.studentFindByIdAndUpdate;
        Room.find = originals.roomFind;
        Room.findById = originals.roomFindById;
        Room.findOneAndUpdate = originals.roomUpdate;
        Bed.find = originals.bedFind;
        Bed.findOneAndUpdate = originals.bedFindOneAndUpdate;
        Hostel.findOne = originals.hostelFind;
        Allotment.findOne = originals.allotmentFind;
        Allotment.find = originals.allotmentList;
        Allotment.exists = originals.allotmentExists;
        Allotment.prototype.save = originals.allotmentSave;
        User.updateOne = originals.userUpdate;
        User.findOneAndUpdate = originals.userFindOneAndUpdate;
        Activity.create = originals.activity;
    }
};

const makeStudentRoomFixture = () => {
    const hostelId = new mongoose.Types.ObjectId();
    const firstRoomId = new mongoose.Types.ObjectId();
    const secondRoomId = new mongoose.Types.ObjectId();
    const firstBedId = new mongoose.Types.ObjectId();
    const secondBedId = new mongoose.Types.ObjectId();
    const student = {
        _id: new mongoose.Types.ObjectId(),
        name: 'Alex Student',
        email: 'alex@example.edu',
        phone: '555-0100',
        roomNumber: '101'
    };
    const rooms = [
        { _id: firstRoomId, hostelId, number: '101', capacity: 2, occupied: 1, unavailable: 0, occupants: ['Alex Student'], beds: [{ _id: firstBedId, operationalState: 'Available' }] },
        { _id: secondRoomId, hostelId, number: '102', capacity: 2, occupied: 0, unavailable: 0, occupants: [], beds: [{ _id: secondBedId, operationalState: 'Available' }] }
    ];
    return { student, rooms };
};

test('email-only and contact-only Student updates preserve room assignment and occupants (mocked)', async () => {
    const { student, rooms } = makeStudentRoomFixture();
    const emailResponse = await runStudentUpdateWithMocks({ student, rooms, body: { email: 'alex.new@example.edu' } });
    assert.equal(emailResponse.statusCode, 200, JSON.stringify(emailResponse.body));
    assert.equal(student.roomNumber, '101');
    assert.deepEqual(rooms[0].occupants, ['Alex Student']);

    const phoneResponse = await runStudentUpdateWithMocks({ student, rooms, body: { phone: '555-0101' } });
    assert.equal(phoneResponse.statusCode, 200);
    assert.equal(student.roomNumber, '101');
    assert.deepEqual(rooms[0].occupants, ['Alex Student']);
});

test('name-only Student update changes the room occupant snapshot (mocked)', async () => {
    const { student, rooms } = makeStudentRoomFixture();
    const response = await runStudentUpdateWithMocks({ student, rooms, body: { name: 'Alex Newname' } });
    assert.equal(response.statusCode, 200);
    assert.equal(student.name, 'Alex Newname');
    assert.deepEqual(rooms[0].occupants, ['Alex Newname']);
});

test('renamed Student can subsequently release the room and move rooms (mocked)', async () => {
    const { student, rooms } = makeStudentRoomFixture();
    assert.equal((await runStudentUpdateWithMocks({ student, rooms, body: { name: 'Alex Newname' } })).statusCode, 200);
    const releaseResponse = await runStudentUpdateWithMocks({ student, rooms, body: { roomNumber: null } });
    assert.equal(releaseResponse.statusCode, 200, JSON.stringify(releaseResponse.body));
    assert.equal(student.roomNumber, null);
    assert.equal(rooms[0].occupied, 0);
    assert.deepEqual(rooms[0].occupants, []);

    student.roomNumber = '101';
    rooms[0].occupied = 1;
    rooms[0].occupants = ['Alex Newname'];
    const moveResponse = await runStudentUpdateWithMocks({ student, rooms, body: { roomNumber: '102' } });
    assert.equal(moveResponse.statusCode, 200, JSON.stringify(moveResponse.body));
    assert.equal(student.roomNumber, '102');
    assert.equal(rooms[0].occupied, 0);
    assert.deepEqual(rooms[0].occupants, []);
    assert.equal(rooms[1].occupied, 1);
    assert.deepEqual(rooms[1].occupants, ['Alex Newname']);
});

test('renamed Student moves rooms sequentially with both room snapshots kept consistent (mocked)', async () => {
    const { student, rooms } = makeStudentRoomFixture();
    const renameResponse = await runStudentUpdateWithMocks({ student, rooms, body: { name: 'Alex Newname' } });
    assert.equal(renameResponse.statusCode, 200);
    assert.equal(student.name, 'Alex Newname');
    assert.deepEqual(rooms[0].occupants, ['Alex Newname']);

    const moveResponse = await runStudentUpdateWithMocks({ student, rooms, body: { roomNumber: '102' } });
    assert.equal(moveResponse.statusCode, 200, JSON.stringify(moveResponse.body));
    assert.equal(student.roomNumber, '102');
    assert.equal(rooms[0].occupied, 0);
    assert.deepEqual(rooms[0].occupants, []);
    assert.equal(rooms[1].occupied, 1);
    assert.deepEqual(rooms[1].occupants, ['Alex Newname']);
});

test('name update rejects a missing Room occupant without partially changing data (mocked)', async () => {
    const { student, rooms } = makeStudentRoomFixture();
    rooms[0].occupants = ['Different Student'];
    const roomBefore = structuredClone(rooms[0]);
    const response = await runStudentUpdateWithMocks({ student, rooms, body: { name: 'Alex Newname' } });
    assert.equal(response.statusCode, 409);
    assert.equal(student.name, 'Alex Student');
    assert.deepEqual(rooms[0], roomBefore);
});

test('name beginning with dollar is stored as literal Room occupant text (mocked)', async () => {
    const { student, rooms } = makeStudentRoomFixture();
    const exactName = '$Alex Student';
    const response = await runStudentUpdateWithMocks({ student, rooms, body: { name: exactName } });
    assert.equal(response.statusCode, 200);
    assert.equal(student.name, exactName);
    assert.deepEqual(rooms[0].occupants, [exactName]);
});

test('Student name change rolls back if the Room snapshot update fails (mocked)', async () => {
    const { student, rooms } = makeStudentRoomFixture();
    const response = await runStudentUpdateWithMocks({
        student,
        rooms,
        body: { name: 'Alex Newname' },
        roomUpdateError: new Error('simulated room update failure')
    });
    assert.equal(response.statusCode, 500);
    assert.equal(student.name, 'Alex Student');
    assert.deepEqual(rooms[0].occupants, ['Alex Student']);
});

test('Student update ownership and role restrictions remain enforced (mocked)', async () => {
    const { student, rooms } = makeStudentRoomFixture();
    const otherStudentId = new mongoose.Types.ObjectId();
    const ownerResponse = await runStudentUpdateWithMocks({
        student,
        rooms,
        body: { name: 'Not allowed' },
        role: 'student',
        userId: new mongoose.Types.ObjectId(),
        userStudentId: new mongoose.Types.ObjectId()
    });
    assert.equal(ownerResponse.statusCode, 404);
    const staffRoleResponse = await runStudentUpdateWithMocks({
        student: { ...student, _id: otherStudentId },
        rooms,
        body: { name: 'Not allowed' },
        role: 'guest'
    });
    assert.equal(staffRoleResponse.statusCode, 403);
    const archivalAttempt = await runStudentUpdateWithMocks({
        student,
        rooms,
        body: { isArchived: true, archivedAt: new Date() },
        role: 'staff'
    });
    assert.equal(archivalAttempt.statusCode, 400);
    assert.equal(student.isArchived, undefined);
    assert.equal(student.roomNumber, '101');
});

const runStudentEmailSyncWithMocks = async ({ userUpdateResult = 'matched', userUpdateError } = {}) => {
    const originals = {
        startSession: mongoose.startSession,
        studentFind: Student.findById,
        userUpdate: User.findOneAndUpdate,
        activityCreate: Activity.create
    };
    const studentId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    const state = { studentEmail: 'student@example.test', userEmail: 'student@example.test' };
    let inTransaction = false;
    let studentUpdateSession;
    let userUpdateSession;
    let sessionEnded = false;
    const session = {
        mockLinkedUserId: userId,
        async withTransaction(callback) {
            const before = { ...state };
            inTransaction = true;
            try {
                return await callback(session);
            } catch (error) {
                Object.assign(state, before);
                throw error;
            } finally {
                inTransaction = false;
            }
        },
        async endSession() { sessionEnded = true; }
    };
    const current = {
        _id: studentId,
        email: state.studentEmail,
        isArchived: false,
        async save(options) {
            assert.equal(inTransaction, true);
            assert.equal(options.session, session);
            state.studentEmail = this.email;
            return this;
        }
    };

    mongoose.startSession = async () => session;
    Student.findById = (id) => ({ session: async (receivedSession) => {
        assert.equal(inTransaction, true);
        assert.equal(String(id), String(studentId));
        studentUpdateSession = receivedSession;
        assert.equal(studentUpdateSession, session);
        return current;
    } });
    User.findOneAndUpdate = async (filter, update, options) => {
        assert.equal(inTransaction, true);
        assert.deepEqual(filter, { _id: userId, studentId, role: 'student' });
        assert.deepEqual(update, { $set: { email: 'new.student@example.test' } });
        userUpdateSession = options.session;
        assert.equal(userUpdateSession, session);
        if (userUpdateError) throw userUpdateError;
        if (userUpdateResult === 'missing') return null;
        state.userEmail = update.$set.email;
        return { _id: userId, studentId, role: 'student', email: state.userEmail };
    };
    Activity.create = async (documents, options) => {
        assert.equal(inTransaction, true);
        assert.equal(options.session, session);
        assert.ok(['student.contact.update', 'identity.email.replace'].includes(documents[0].action));
        return [];
    };

    try {
        const response = responseHarness();
        await require('../controllers/studentController').updateStudent({
            user: { _id: userId, role: 'student', studentId },
            params: { id: String(studentId) },
            body: { email: 'NEW.STUDENT@example.test' }
        }, response);
        return { response, state, studentId, userId, studentUpdateSession, userUpdateSession, session, sessionEnded };
    } finally {
        mongoose.startSession = originals.startSession;
        Student.findById = originals.studentFind;
        User.findOneAndUpdate = originals.userUpdate;
        Activity.create = originals.activityCreate;
    }
};

test('Student email update synchronizes Student and linked User in one authenticated transaction (mocked)', async () => {
    const result = await runStudentEmailSyncWithMocks();
    assert.equal(result.response.statusCode, 200, JSON.stringify(result.response.body));
    assert.equal(result.state.studentEmail, 'new.student@example.test');
    assert.equal(result.state.userEmail, 'new.student@example.test');
    assert.equal(result.studentUpdateSession, result.session);
    assert.equal(result.userUpdateSession, result.session);
    assert.equal(result.sessionEnded, true);
});

test('Student email update rolls back Student email when linked User update throws (mocked)', async () => {
    const result = await runStudentEmailSyncWithMocks({ userUpdateError: new Error('simulated User update failure') });
    assert.equal(result.response.statusCode, 500);
    assert.deepEqual(result.state, { studentEmail: 'student@example.test', userEmail: 'student@example.test' });
    assert.equal(result.studentUpdateSession, result.session);
    assert.equal(result.userUpdateSession, result.session);
    assert.equal(result.sessionEnded, true);
});

test('Student email update rolls back when linked User query finds no matching account (mocked)', async () => {
    const result = await runStudentEmailSyncWithMocks({ userUpdateResult: 'missing' });
    assert.equal(result.response.statusCode, 404);
    assert.deepEqual(result.state, { studentEmail: 'student@example.test', userEmail: 'student@example.test' });
    assert.equal(result.studentUpdateSession, result.session);
    assert.equal(result.userUpdateSession, result.session);
    assert.equal(result.sessionEnded, true);
});

test('Student-owned allotment history returns Hostel metadata through linked records, including archived Hostels (mocked)', async () => {
    const originals = {
        allotmentFind: Allotment.find,
        studentFindById: Student.findById,
        roomFindById: Room.findById,
        bedFindById: Bed.findById,
        hostelFindById: Hostel.findById,
        activityFindOne: Activity.findOne
    };
    const studentId = new mongoose.Types.ObjectId();
    const roomId = new mongoose.Types.ObjectId();
    const hostelId = new mongoose.Types.ObjectId();
    const bedId = new mongoose.Types.ObjectId();
    const allotmentId = new mongoose.Types.ObjectId();
    const accommodationEndDate = new Date('2026-12-31T00:00:00.000Z');
    const storedAllotment = {
        _id: allotmentId, studentId, roomId, bedId, status: 'released',
        assignmentResolution: 'verified', assignedAt: new Date('2025-08-01T00:00:00.000Z'),
        releasedAt: new Date('2025-12-01T00:00:00.000Z'), academicSession: '2025-2026', accommodationEndDate
    };
    let seenFilter;
    const chain = (value, expectedSelection) => ({
        select(selection) { assert.equal(selection, expectedSelection); return this; },
        sort(specification) { assert.deepEqual(specification, { createdAt: -1 }); return this; },
        limit(count) { assert.equal(count, 100); return this; },
        lean: async () => value
    });
    Allotment.find = (filter) => {
        seenFilter = filter;
        return chain([storedAllotment]);
    };
    Student.findById = (id) => { assert.equal(String(id), String(studentId)); return chain({ _id: studentId, name: 'Owned Student', registrationNumber: 'OWN-1' }, '_id name registrationNumber'); };
    Room.findById = (id) => { assert.equal(String(id), String(roomId)); return chain({ _id: roomId, number: '204', hostelId }, '_id number hostelId'); };
    Bed.findById = (id) => { assert.equal(String(id), String(bedId)); return chain({ _id: bedId, label: 'A', operationalState: 'Occupied' }, '_id label operationalState'); };
    Hostel.findById = (id) => {
        assert.equal(String(id), String(hostelId));
        return chain({ _id: hostelId, name: 'Archived Harbor Hostel', code: 'H01', archivedAt: new Date() }, '_id name code');
    };
    const resolutionTime = new Date('2026-12-06T10:20:00.000Z');
    Activity.findOne = (filter) => {
        assert.equal(filter.action, 'allotment.resolve_legacy');
        assert.equal(filter.resourceId, String(allotmentId));
        return { sort() { return this; }, select() { return this; }, lean: async () => ({ createdAt: resolutionTime }) };
    };
    try {
        const response = responseHarness();
        await allotmentController.listOwnAllotments({ user: { role: 'student', studentId } }, response);
        assert.equal(response.statusCode, 200);
        assert.equal(String(seenFilter.studentId), String(studentId));
        assert.deepEqual(Object.keys(seenFilter), ['studentId']);
        assert.equal(response.body.data.length, 1);
        assert.equal(response.body.data[0].hostel.name, 'Archived Harbor Hostel');
        assert.equal(response.body.data[0].hostel.code, 'H01');
        assert.equal(response.body.data[0].room.number, '204');
        assert.equal(response.body.data[0].bed.label, 'A');
        assert.equal(response.body.data[0].assignedAt, null);
        assert.equal(response.body.data[0].resolvedAt, resolutionTime);
        assert.equal(response.body.data[0].accommodationEndDate, accommodationEndDate);
        assert.equal('archivedAt' in response.body.data[0].hostel, false);
        assert.equal('address' in response.body.data[0].hostel, false);

        delete storedAllotment.accommodationEndDate;
        const legacyResponse = responseHarness();
        await allotmentController.listOwnAllotments({ user: { role: 'student', studentId } }, legacyResponse);
        assert.equal(legacyResponse.statusCode, 200);
        assert.equal('accommodationEndDate' in legacyResponse.body.data[0], false, 'legacy allotments without an end date remain valid and do not invent one');
    } finally {
        Allotment.find = originals.allotmentFind;
        Student.findById = originals.studentFindById;
        Room.findById = originals.roomFindById;
        Bed.findById = originals.bedFindById;
        Hostel.findById = originals.hostelFindById;
        Activity.findOne = originals.activityFindOne;
    }
});

test('Bed inventory reports unresolved legacy occupancy as unverified instead of a request failure (mocked)', async () => {
    const originals = { roomFindById: Room.findById, bedFind: Bed.find, allotmentFind: Allotment.find, allotmentCount: Allotment.countDocuments };
    const roomId = new mongoose.Types.ObjectId();
    const bedIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    Room.findById = () => ({ select() { return this; }, lean: async () => ({ _id: roomId }) });
    Bed.find = () => ({ sort() { return this; }, lean: async () => [
        { _id: bedIds[0], roomId, label: 'A', operationalState: 'Available' },
        { _id: bedIds[1], roomId, label: 'B', operationalState: 'Maintenance' },
        { _id: bedIds[2], roomId, label: 'C', operationalState: 'Available' }
    ] });
    Allotment.find = () => ({ select() { return this; }, lean: async () => [] });
    Allotment.countDocuments = async (filter) => {
        assert.equal(String(filter.roomId), String(roomId));
        assert.equal(filter.status, 'active');
        assert.equal(filter.assignmentResolution, 'legacy-unresolved');
        return 1;
    };
    try {
        const response = responseHarness();
        await bedController.listRoomBeds({ user: { role: 'admin' }, params: { roomId: String(roomId) } }, response);
        assert.equal(response.statusCode, 200);
        assert.equal(response.body.allocationBlockedByUnresolved, true);
        assert.equal(response.body.unresolvedAssignments, 1);
        assert.deepEqual(response.body.data.map((bed) => bed.state), ['Unverified', 'Maintenance', 'Unverified']);
    } finally {
        Room.findById = originals.roomFindById;
        Bed.find = originals.bedFind;
        Allotment.find = originals.allotmentFind;
        Allotment.countDocuments = originals.allotmentCount;
    }
});

test('resolving a legacy allotment preserves unknown assignment date and records resolution separately (mocked)', async () => {
    const { resolveLegacyAllotment } = require('../utils/allotments');
    const originals = { allotmentFindOne: Allotment.findOne, bedFindOne: Bed.findOne, bedFindOneAndUpdate: Bed.findOneAndUpdate, activityCreate: Activity.create };
    const allotmentId = new mongoose.Types.ObjectId();
    const roomId = new mongoose.Types.ObjectId();
    const bedId = new mongoose.Types.ObjectId();
    let savedOptions;
    let activityOptions;
    const allotment = {
        _id: allotmentId, roomId, status: 'active', assignmentResolution: 'legacy-unresolved',
        assignedAt: undefined, resolvedAt: undefined,
        async save(options) { savedOptions = options; }
    };
    const session = { withTransaction: async (callback) => callback(session) };
    Allotment.findOne = (filter) => ({ session: async (usedSession) => {
        assert.equal(usedSession, session);
        assert.equal(filter.assignmentResolution, 'legacy-unresolved');
        return allotment;
    } });
    Bed.findOne = (filter) => ({ session: async (usedSession) => {
        assert.equal(usedSession, session);
        assert.equal(String(filter.roomId), String(roomId));
        return { _id: bedId, roomId, operationalState: 'Available' };
    } });
    Bed.findOneAndUpdate = async (filter, update, options) => {
        assert.equal(String(filter._id), String(bedId));
        assert.equal(options.session, session);
        return { _id: bedId, roomId, operationalState: 'Available' };
    };
    Activity.create = async (documents, options) => { activityOptions = options; return documents; };
    try {
        const before = Date.now();
        await resolveLegacyAllotment({ allotmentId, bedId, actor: { _id: new mongoose.Types.ObjectId(), role: 'admin' }, session });
        assert.equal(allotment.assignmentResolution, 'verified');
        assert.equal(allotment.bedId, bedId);
        assert.equal(allotment.assignedAt, undefined);
        assert.ok(allotment.resolvedAt instanceof Date);
        assert.ok(allotment.resolvedAt.getTime() >= before);
        assert.equal(savedOptions.session, session);
        assert.equal(activityOptions.session, session);
    } finally {
        Allotment.findOne = originals.allotmentFindOne;
        Bed.findOne = originals.bedFindOne;
        Bed.findOneAndUpdate = originals.bedFindOneAndUpdate;
        Activity.create = originals.activityCreate;
    }
});

test('legacy allotment resolution is authorized for Admin and Warden only (mocked)', async () => {
    const originalStartSession = mongoose.startSession;
    const originalAllotmentFindOne = Allotment.findOne;
    let sessionCount = 0;
    let lookupCount = 0;
    mongoose.startSession = async () => {
        sessionCount += 1;
        const session = { withTransaction: async (callback) => callback(session), endSession: async () => {} };
        return session;
    };
    Allotment.findOne = (filter) => {
        lookupCount += 1;
        assert.equal(filter.status, 'active');
        assert.equal(filter.assignmentResolution, 'legacy-unresolved');
        return { session: async () => null };
    };
    try {
        const allotmentId = new mongoose.Types.ObjectId().toString();
        const bedId = new mongoose.Types.ObjectId().toString();
        for (const role of ['admin', 'warden']) {
            const response = responseHarness();
            await allotmentController.resolveLegacy({ user: { role }, params: { allotmentId }, body: { bedId } }, response);
            assert.equal(response.statusCode, 404, `${role} passed authorization and reached the missing-record result`);
        }
        assert.equal(sessionCount, 2);
        assert.equal(lookupCount, 2);

        for (const role of ['staff', 'office_staff', 'student', 'security_staff', 'university_management']) {
            const response = responseHarness();
            await allotmentController.resolveLegacy({ user: { role }, params: { allotmentId }, body: { bedId } }, response);
            assert.equal(response.statusCode, 403, `${role} must be denied`);
        }
        assert.equal(sessionCount, 2);
        assert.equal(lookupCount, 2);
    } finally {
        mongoose.startSession = originalStartSession;
        Allotment.findOne = originalAllotmentFindOne;
    }
});
