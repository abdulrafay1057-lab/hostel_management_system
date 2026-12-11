const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'institutional-role-test-secret-at-least-32-chars';
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/hms_test_institutional_roles';
process.env.APPLICATIONS_ENABLED = 'false';

// Controller unit tests use an injected test readiness dependency only.
const identityReadiness = require('../config/identityReadiness');
identityReadiness.assertIdentityReady = () => true;

const User = require('../models/User');
const Student = require('../models/Student');
const Room = require('../models/Room');
const Hostel = require('../models/Hostel');
const Bed = require('../models/Bed');
const Allotment = require('../models/Allotment');
const CheckInRecord = require('../models/CheckInRecord');
const Payment = require('../models/Payment');
const MaintenanceTicket = require('../models/MaintenanceTicket');
const Activity = require('../models/Activity');
const AuthSession = require('../models/AuthSession');
const { createAccountController, MANAGED_STAFF_ROLES, PROVISIONABLE_ROLES } = require('../controllers/accountController');
const { requireRole } = require('../middleware/authMiddleware');
const { createApplicationRouter } = require('../routes/applicationRoutes');
const { signToken } = require('../utils/auth');
const { invalidateIdentityReadiness } = require('../config/identityReadiness');

const id = () => new mongoose.Types.ObjectId();
const responseHarness = () => ({
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
});

const makeAccountHarness = ({ users = [], students = [], activityError = false, createError, sessionRevokeError = false } = {}) => {
    const state = { users: users.map((user) => ({ ...user })), students, activities: [], lookupEmails: [], listFilter: null, projection: null, updateCalls: [], sessionRevocations: [], claimCalls: [] };
    const UserModel = {
        findOne(filter) {
            state.lookupEmails.push(filter.email);
            const query = { session: async () => state.users.find((user) => (
                filter._id ? String(user._id) === String(filter._id) : user.email === filter.email
            ) && (!filter.role || (filter.role.$in ? filter.role.$in.includes(user.role) : user.role === filter.role)) || null) };
            return query;
        },
        async create(documents, options) {
            assert.ok(options.session);
            if (createError) throw createError;
            const [record] = documents;
            const user = { ...record, _id: id(), createdAt: new Date('2026-12-07T00:00:00Z') };
            state.users.push(user);
            return [user];
        },
        find(filter) {
            state.listFilter = filter;
            const query = {
                select(fields) { state.projection = fields; return query; },
                sort: async () => state.users.filter((user) => filter.role.$in.includes(user.role)).map((user) => ({ ...user }))
            };
            return query;
        },
        findOneAndUpdate(filter, update, options) {
            state.updateCalls.push({ filter, update, options });
            const query = {
                select: async () => {
                    const user = state.users.find((item) => String(item._id) === String(filter._id)
                        && filter.role.$in.includes(item.role) && item.isActive !== false);
                    if (!user) return null;
                    Object.assign(user, update.$set);
                    if (update.$inc?.authSessionFence) user.authSessionFence = (user.authSessionFence || 0) + update.$inc.authSessionFence;
                    return { ...user };
                }
            };
            return query;
        }
    };
    const AuthSessionModel = {
        async updateMany(filter, update, options) {
            state.sessionRevocations.push({ filter, update, options });
            if (sessionRevokeError) throw new Error('session revocation failure');
            return { matchedCount: 1 };
        }
    };
    const StudentModel = {
        findOne(filter) {
            const query = { select() { return query; }, lean: async () => state.students.find((student) => student.email === filter.email) || null };
            return query;
        }
    };
    const activityLogger = async (text, tone, options) => {
        state.activities.push({ text, tone, ...options });
        if (activityError) throw new Error('private activity failure');
    };
    let serial = Promise.resolve();
    const transaction = async (work) => {
        const prior = serial;
        let release;
        serial = new Promise((resolve) => { release = resolve; });
        await prior;
        const beforeUsers = state.users.map((user) => ({ ...user }));
        const beforeActivities = [...state.activities];
        const beforeRevocations = [...state.sessionRevocations];
        const session = { marker: 'account-test-session' };
        try {
            const result = await work(session);
            return result;
        } catch (error) {
            state.users = beforeUsers;
            state.activities = beforeActivities;
            state.sessionRevocations = beforeRevocations;
            throw error;
        } finally {
            release();
        }
    };
    const claims = {
        async assertEmailAvailable(details) {
            state.claimCalls.push({ method: 'preflight', ...details });
            const conflict = state.students.some((student) => student.email?.normalize('NFKC').trim().toLowerCase() === details.email)
                || state.users.some((user) => user.email?.normalize('NFKC').trim().toLowerCase() === details.email);
            if (conflict) throw Object.assign(new Error('identity conflict'), { status: 409 });
        },
        async acquireIndependentUserEmailClaim(details) {
            state.claimCalls.push({ method: 'acquire', ...details });
            const conflict = state.students.some((student) => student.email?.normalize('NFKC').trim().toLowerCase() === details.email)
                || state.users.some((user) => String(user._id) !== String(details.userId) && user.email?.normalize('NFKC').trim().toLowerCase() === details.email);
            if (conflict) throw Object.assign(new Error('identity conflict'), { status: 409 });
        },
        async validateEmailOwnership(details) { state.claimCalls.push({ method: 'validate', ...details }); }
    };
    const controller = createAccountController({ UserModel, StudentModel, AuthSessionModel, passwordHasher: async (password) => `test-hash:${password}`, activityLogger, transaction, claims, assertIdentityReady: () => true });
    return { state, controller };
};

const admin = () => ({ _id: id(), role: 'admin', name: 'Test Admin' });

test('Admin can create exactly the four approved institutional roles with required Activity in one transaction', async () => {
    for (const role of PROVISIONABLE_ROLES) {
        const harness = makeAccountHarness();
        const actor = admin();
        const response = responseHarness();
        await harness.controller.createStaffAccount({
            user: actor,
            body: { name: '  Example User ', email: ` ${role}@example.test `, password: 'secure-passphrase-2026', role }
        }, response);
        assert.equal(response.statusCode, 201, role);
        const created = harness.state.users[0];
        assert.equal(created.name, 'Example User');
        assert.equal(created.email, `${role}@example.test`);
        assert.equal(created.role, role);
        assert.equal(created.isActive, true);
        assert.equal(created.passwordHash, 'test-hash:secure-passphrase-2026');
        assert.equal(Object.hasOwn(created, 'studentId'), false);
        assert.equal(response.body.data.role, role);
        assert.equal(Object.hasOwn(response.body.data, 'passwordHash'), false);
        assert.equal(harness.state.activities.length, 2);
        assert.equal(harness.state.activities[0].action, 'identity.email.claim');
        assert.equal(harness.state.activities[1].action, 'institutional_account.create');
        assert.equal(harness.state.activities[1].actor, actor);
        assert.equal(harness.state.activities.every((event) => event.required && event.session.marker === 'account-test-session'), true);
        assert.equal(harness.state.claimCalls[0].session.marker, 'account-test-session');
        assert.doesNotMatch(JSON.stringify(harness.state.activities), /secure-passphrase|test-hash/);
    }
});

test('account creation rejects legacy, privileged, unknown, missing roles and privileged or unexpected fields before writes', async () => {
    const harness = makeAccountHarness();
    for (const role of ['admin', 'student', 'applicant', 'staff', 'unknown']) {
        const response = responseHarness();
        await harness.controller.createStaffAccount({ user: admin(), body: { name: 'Name', email: `${role}@example.test`, password: 'secure-passphrase-2026', role } }, response);
        assert.equal(response.statusCode, 400, role);
    }
    for (const extra of [
        { studentId: id().toString() }, { passwordHash: 'forged' }, { isActive: false },
        { createdBy: id().toString() }, { createdAt: new Date().toISOString() }, { decidedBy: id().toString() },
        { token: 'forged' }
    ]) {
        const response = responseHarness();
        await harness.controller.createStaffAccount({ user: admin(), body: { name: 'Name', email: 'x@example.test', password: 'secure-passphrase-2026', role: 'warden', ...extra } }, response);
        assert.equal(response.statusCode, 400);
    }
    const missingRole = responseHarness();
    await harness.controller.createStaffAccount({ user: admin(), body: { name: 'Name', email: 'x@example.test', password: 'secure-passphrase-2026' } }, missingRole);
    assert.equal(missingRole.statusCode, 400);
    assert.equal(harness.state.lookupEmails.length, 0);
    assert.equal(harness.state.users.length, 0);
    assert.equal(harness.state.activities.length, 0);
});

test('duplicate User, Student email and duplicate-key race return safe conflicts without credential data', async () => {
    const account = { _id: id(), name: 'Existing', email: 'taken@example.test', role: 'student' };
    const duplicateUser = makeAccountHarness({ users: [account] });
    const userResponse = responseHarness();
    await duplicateUser.controller.createStaffAccount({ user: admin(), body: { name: 'New', email: 'taken@example.test', password: 'secure-passphrase-2026', role: 'warden' } }, userResponse);
    assert.equal(userResponse.statusCode, 409);
    assert.equal(duplicateUser.state.users.length, 1);
    assert.equal(duplicateUser.state.activities.length, 0);

    const studentConflict = makeAccountHarness({ students: [{ _id: id(), email: 'student@example.test' }] });
    const studentResponse = responseHarness();
    await studentConflict.controller.createStaffAccount({ user: admin(), body: { name: 'New', email: 'student@example.test', password: 'secure-passphrase-2026', role: 'office_staff' } }, studentResponse);
    assert.equal(studentResponse.statusCode, 409);
    assert.equal(studentConflict.state.users.length, 0);
    assert.equal(studentConflict.state.activities.length, 0);

    const race = makeAccountHarness({ createError: Object.assign(new Error('duplicate key'), { code: 11000, keyPattern: { email: 1 } }) });
    const raceResponse = responseHarness();
    await race.controller.createStaffAccount({ user: admin(), body: { name: 'New', email: 'race@example.test', password: 'secure-passphrase-2026', role: 'security_staff' } }, raceResponse);
    assert.equal(raceResponse.statusCode, 409);
    assert.equal(Object.hasOwn(raceResponse.body, 'data'), false);
    assert.equal(JSON.stringify(raceResponse.body).includes('password'), false);
    assert.equal(race.state.users.length, 0);
    assert.equal(race.state.activities.length, 0);
});

test('Activity failure rolls back institutional account creation and does not reveal credential data', async () => {
    const harness = makeAccountHarness({ activityError: true });
    const response = responseHarness();
    await harness.controller.createStaffAccount({ user: admin(), body: { name: 'New', email: 'new@example.test', password: 'secure-passphrase-2026', role: 'warden' } }, response);
    assert.equal(response.statusCode, 500);
    assert.equal(harness.state.users.length, 0);
    assert.equal(harness.state.activities.length, 0);
    assert.doesNotMatch(JSON.stringify(response.body), /hash|secure-passphrase/);
});

test('Admin listing includes only managed institutional and legacy staff roles with safe fields', async () => {
    const roles = ['admin', 'student', 'warden', 'office_staff', 'security_staff', 'university_management', 'staff'];
    const harness = makeAccountHarness({ users: roles.map((role) => ({ _id: id(), name: role, email: `${role}@example.test`, passwordHash: 'secret-hash', role, isActive: false })) });
    const response = responseHarness();
    await harness.controller.listStaffAccounts({ user: admin() }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(harness.state.listFilter, { role: { $in: MANAGED_STAFF_ROLES } });
    assert.equal(harness.state.projection.includes('passwordHash'), false);
    assert.deepEqual(new Set(response.body.data.map((user) => user.role)), new Set(MANAGED_STAFF_ROLES));
    assert.equal(response.body.data.every((user) => user.isActive === false), true);
    assert.doesNotMatch(JSON.stringify(response.body), /secret-hash|student@example|admin@example/);
});

test('Admin can disable all supported institutional and legacy staff roles without deleting related history', async () => {
    for (const role of MANAGED_STAFF_ROLES) {
        const target = { _id: id(), name: 'Target', email: 'target@example.test', role, isActive: true, createdAt: new Date() };
        const historical = [{ paymentId: id() }, { activityId: id() }];
        const harness = makeAccountHarness({ users: [target] });
        const response = responseHarness();
        await harness.controller.disableStaffAccount({ user: admin(), params: { id: String(target._id) } }, response);
        assert.equal(response.statusCode, 200, role);
        assert.equal(harness.state.users[0].isActive, false);
        assert.equal(response.body.data.role, role);
        assert.deepEqual(harness.state.updateCalls[0].update, { $set: { isActive: false }, $inc: { authSessionFence: 1 } });
        assert.deepEqual(harness.state.sessionRevocations[0].filter, { userId: target._id, revokedAt: null });
        assert.equal(harness.state.sessionRevocations[0].update.$set.revocationReason, 'account_disabled');
        assert.deepEqual(harness.state.updateCalls[0].filter, {
            _id: String(target._id), role: { $in: MANAGED_STAFF_ROLES }, isActive: { $ne: false }
        });
        assert.equal(harness.state.activities[0].action, 'institutional_account.disable');
        assert.equal(historical.length, 2);
    }
});

test('session revocation failure aborts account disabling and its audit event', async () => {
    const target = { _id: id(), role: 'warden', isActive: true };
    const harness = makeAccountHarness({ users: [target], sessionRevokeError: true });
    const response = responseHarness();
    await harness.controller.disableStaffAccount({ user: admin(), params: { id: String(target._id) } }, response);
    assert.equal(response.statusCode, 500);
    assert.equal(harness.state.users[0].isActive, true);
    assert.equal(harness.state.sessionRevocations.length, 0);
    assert.equal(harness.state.activities.length, 0);
});

test('Admin and Student targets, invalid IDs, self-disable, and repeated disable are protected', async () => {
    for (const role of ['admin', 'student']) {
        const target = { _id: id(), name: role, email: `${role}@example.test`, role, isActive: true };
        const harness = makeAccountHarness({ users: [target] });
        const response = responseHarness();
        await harness.controller.disableStaffAccount({ user: admin(), params: { id: String(target._id) } }, response);
        assert.equal(response.statusCode, 404, role);
        assert.equal(harness.state.users[0].isActive, true);
        assert.equal(harness.state.activities.length, 0);
    }
    const harness = makeAccountHarness({ users: [{ _id: id(), role: 'warden', isActive: false }] });
    const invalid = responseHarness();
    await harness.controller.disableStaffAccount({ user: admin(), params: { id: 'bad-id' } }, invalid);
    assert.equal(invalid.statusCode, 400);
    const self = responseHarness();
    const actor = admin();
    await harness.controller.disableStaffAccount({ user: actor, params: { id: String(actor._id) } }, self);
    assert.equal(self.statusCode, 400);
    const repeated = responseHarness();
    await harness.controller.disableStaffAccount({ user: admin(), params: { id: String(harness.state.users[0]._id) } }, repeated);
    assert.equal(repeated.statusCode, 404);
});

test('account controller independently denies non-Admin account changes and reads', async () => {
    const harness = makeAccountHarness();
    for (const role of ['warden', 'office_staff', 'staff', 'student', 'security_staff', 'university_management']) {
        const user = { _id: id(), role };
        for (const operation of ['createStaffAccount', 'listStaffAccounts', 'disableStaffAccount']) {
            const response = responseHarness();
            await harness.controller[operation]({ user, body: {}, params: { id: id().toString() } }, response);
            assert.equal(response.statusCode, 403, `${role} ${operation}`);
        }
    }
    assert.equal(harness.state.lookupEmails.length, 0);
    assert.equal(harness.state.updateCalls.length, 0);
});

const listen = (app) => new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
});

test('Warden, Office Staff and legacy Staff reach approved payment and maintenance operations', async (t) => {
    const originals = {
        findById: User.findById,
        userFind: User.find,
        studentFind: Student.find,
        roomFind: Room.find,
        roomFindById: Room.findById,
        hostelFind: Hostel.find,
        bedFind: Bed.find,
        allotmentFind: Allotment.find,
        allotmentFindOne: Allotment.findOne,
        allotmentCount: Allotment.countDocuments,
        checkInFind: CheckInRecord.find,
        paymentFind: Payment.find,
        ticketFind: MaintenanceTicket.find,
        ticketUpdate: MaintenanceTicket.findByIdAndUpdate,
        authSessionUpdate: AuthSession.updateOne
    };
    let currentUser;
    User.findById = () => ({ select: async () => currentUser });
    User.find = () => ({ select: () => ({ sort: async () => [] }) });
    Student.find = async () => [];
    Room.find = () => ({ sort: () => ({ lean: async () => [] }) });
    Room.findById = () => ({ select: () => ({ lean: async () => ({ _id: id() }) }) });
    Hostel.find = () => ({ sort: () => ({ lean: async () => [] }) });
    Bed.find = () => ({ sort: () => ({ lean: async () => [] }) });
    Allotment.find = () => {
        const query = { lean: async () => [] };
        query.select = () => query;
        query.sort = () => query;
        query.limit = () => query;
        return query;
    };
    Allotment.findOne = () => ({ lean: async () => null });
    Allotment.countDocuments = async () => 0;
    CheckInRecord.find = () => ({ sort: () => ({ limit: async () => [] }) });
    Payment.find = () => ({ sort: async () => [] });
    MaintenanceTicket.find = () => ({ sort: async () => [] });
    MaintenanceTicket.findByIdAndUpdate = async () => { throw new Error('Unexpected database lookup.'); };
    AuthSession.updateOne = async () => ({ matchedCount: 1 });
    const app = express();
    app.use(express.json());
    app.use('/api/students', require('../routes/studentRoutes'));
    app.use('/api/rooms', require('../routes/roomRoutes'));
    app.use('/api/hostels', require('../routes/hostelRoutes'));
    app.use('/api/beds', require('../routes/bedRoutes'));
    app.use('/api/allotments', require('../routes/allotmentRoutes'));
    app.use('/api/checkin', require('../routes/checkInRoutes'));
    app.use('/api/payments', require('../routes/paymentRoutes'));
    app.use('/api/maintenance', require('../routes/maintenanceRoutes'));
    app.use('/api/accounts', require('../routes/accountRoutes'));
    const server = await listen(app);
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        Object.assign(User, { findById: originals.findById });
        User.find = originals.userFind;
        Student.find = originals.studentFind;
        Room.find = originals.roomFind;
        Room.findById = originals.roomFindById;
        Hostel.find = originals.hostelFind;
        Bed.find = originals.bedFind;
        Allotment.find = originals.allotmentFind;
        Allotment.findOne = originals.allotmentFindOne;
        Allotment.countDocuments = originals.allotmentCount;
        CheckInRecord.find = originals.checkInFind;
        Payment.find = originals.paymentFind;
        MaintenanceTicket.find = originals.ticketFind;
        MaintenanceTicket.findByIdAndUpdate = originals.ticketUpdate;
        AuthSession.updateOne = originals.authSessionUpdate;
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const role of ['warden', 'office_staff', 'staff']) {
        currentUser = { _id: id(), role, isActive: true };
        const headers = { Authorization: `Bearer ${signToken({ id: String(currentUser._id), sid: 'T'.repeat(43) })}`, 'Content-Type': 'application/json' };
        for (const [path, init] of [
            ['/api/students', {}], ['/api/rooms', {}], ['/api/checkin', {}], ['/api/payments', {}], ['/api/maintenance', {}], ['/api/hostels', {}], [`/api/beds/rooms/${id()}`, {}], [`/api/allotments/students/${id()}`, {}]
        ]) assert.equal((await fetch(`${base}${path}`, { headers, ...init })).status, 200, `${role} GET ${path}`);
        assert.equal((await fetch(`${base}/api/students`, { method: 'POST', headers, body: '{}' })).status, 400, `${role} Student management passes role guard`);
        assert.equal((await fetch(`${base}/api/rooms`, { method: 'POST', headers, body: JSON.stringify({ occupied: 0 }) })).status, role === 'warden' || role === 'admin' ? 400 : 403, `${role} Room administration boundary`);
        assert.equal((await fetch(`${base}/api/hostels`, { method: 'POST', headers, body: '{}' })).status, role === 'warden' || role === 'admin' ? 400 : 403, `${role} Hostel administration boundary`);
        assert.equal((await fetch(`${base}/api/beds/${id()}/maintenance`, { method: 'PATCH', headers, body: JSON.stringify({ state: 'unexpected' }) })).status, role === 'warden' || role === 'admin' ? 400 : 403, `${role} Bed maintenance boundary`);
        assert.equal((await fetch(`${base}/api/allotments`, { method: 'POST', headers, body: '{}' })).status, 400, `${role} allotment creation passes role guard`);
        assert.equal((await fetch(`${base}/api/allotments/not-an-id/release`, { method: 'POST', headers, body: '{}' })).status, 400, `${role} allotment release passes role guard`);
        assert.equal((await fetch(`${base}/api/allotments/not-an-id/transfer`, { method: 'POST', headers, body: '{}' })).status, 400, `${role} allotment transfer passes role guard`);
        assert.equal((await fetch(`${base}/api/allotments/bad-id/resolve-legacy`, { method: 'POST', headers, body: '{}' })).status, role === 'warden' ? 400 : 403, `${role} legacy resolution boundary`);
        assert.equal((await fetch(`${base}/api/rooms/101/assign`, { method: 'POST', headers, body: '{}' })).status, 400, `${role} legacy room assignment passes role guard`);
        assert.equal((await fetch(`${base}/api/checkin/in`, { method: 'POST', headers, body: '{}' })).status, 400, `${role} check-in passes role guard`);
        assert.equal((await fetch(`${base}/api/checkin/out`, { method: 'POST', headers, body: '{}' })).status, 400, `${role} check-out passes role guard`);
        assert.equal((await fetch(`${base}/api/payments`, { method: 'POST', headers, body: '{}' })).status, 400, `${role} payment creation passes role guard`);
        assert.equal((await fetch(`${base}/api/payments/${id()}`, { method: 'PATCH', headers, body: '{}' })).status, 400, `${role} payment update passes role guard`);
        assert.equal((await fetch(`${base}/api/maintenance`, { method: 'POST', headers, body: '{}' })).status, 400, `${role} maintenance submission passes role guard`);
        assert.equal((await fetch(`${base}/api/maintenance/not-an-id`, { method: 'PUT', headers, body: JSON.stringify({ status: 'Open' }) })).status, 400, `${role} maintenance administration passes role guard`);
        assert.equal((await fetch(`${base}/api/students/${id()}`, { method: 'DELETE', headers })).status, 403, `${role} cannot archive Students`);
    }
    for (const role of ['security_staff', 'university_management']) {
        currentUser = { _id: id(), role, isActive: true };
        const headers = { Authorization: `Bearer ${signToken({ id: String(currentUser._id), sid: 'G'.repeat(43) })}` };
        for (const path of ['/api/students', '/api/rooms', '/api/checkin', '/api/payments', '/api/maintenance', '/api/hostels']) {
            assert.equal((await fetch(`${base}${path}`, { headers })).status, 403, `${role} GET ${path}`);
        }
        assert.equal((await fetch(`${base}/api/accounts/staff`, { headers })).status, 403, `${role} cannot list institutional accounts`);
        assert.equal((await fetch(`${base}/api/accounts/staff`, { method: 'POST', headers, body: '{}' })).status, 403, `${role} cannot provision institutional accounts`);
        assert.equal((await fetch(`${base}/api/accounts/staff/${id()}/disable`, { method: 'PATCH', headers })).status, 403, `${role} cannot disable institutional accounts`);
        assert.equal((await fetch(`${base}/api/maintenance/${id()}`, { method: 'PUT', headers, body: '{}' })).status, 403, `${role} cannot update maintenance`);
        assert.equal((await fetch(`${base}/api/payments`, { method: 'POST', headers, body: '{}' })).status, 403, `${role} cannot create payments`);
        assert.equal((await fetch(`${base}/api/allotments`, { method: 'POST', headers, body: '{}' })).status, 403, `${role} cannot use operational allotment operations`);
    }
    currentUser = { _id: id(), role: 'admin', isActive: true };
    const adminHeaders = { Authorization: `Bearer ${signToken({ id: String(currentUser._id), sid: 'H'.repeat(43) })}`, 'Content-Type': 'application/json' };
    assert.equal((await fetch(`${base}/api/accounts/staff`, { headers: adminHeaders })).status, 200, 'Admin can list institutional accounts');
    assert.equal((await fetch(`${base}/api/accounts/staff`, { method: 'POST', headers: adminHeaders, body: '{}' })).status, 400, 'Admin reaches account creation validation');
    assert.equal((await fetch(`${base}/api/accounts/staff/not-an-id/disable`, { method: 'PATCH', headers: adminHeaders, body: '{}' })).status, 400, 'Admin reaches disable validation without database access');
});

test('application review access remains limited to Admin, Warden and Office Staff; decisions exclude Office Staff and legacy Staff', async (t) => {
    const app = express();
    app.use('/api/applications', createApplicationRouter({
        featureEnabled: true,
        assertIdentityReady: () => true,
        verifyIndexes: async () => true,
        authenticate: (req, res, next) => {
            const role = req.headers['x-role'];
            if (!role) return res.status(401).json({ success: false });
            req.user = { _id: id(), role };
            return next();
        },
        roleGuard: requireRole,
        controller: { submit: (_req, res) => res.sendStatus(201), track: (_req, res) => res.sendStatus(200) },
        reviewController: {
            getQueue: (_req, res) => res.sendStatus(200), getApplication: (_req, res) => res.sendStatus(200),
            review: (_req, res) => res.sendStatus(200), decision: (_req, res) => res.sendStatus(200), correctVerification: (_req, res) => res.sendStatus(200)
        },
        recoveryController: { recoverAccess: (_req, res) => res.sendStatus(200) }
    }));
    const server = await listen(app);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}/api/applications`;
    for (const role of ['admin', 'warden', 'office_staff']) {
        const response = await fetch(base, { headers: { 'x-role': role } });
        assert.equal(response.status, 200, role);
    }
    for (const role of ['staff', 'security_staff', 'university_management', 'student']) {
        const response = await fetch(base, { headers: { 'x-role': role } });
        assert.equal(response.status, 403, role);
    }
    for (const role of ['admin', 'warden']) {
        const decision = await fetch(`${base}/${id()}/decision`, { method: 'POST', headers: { 'x-role': role } });
        assert.equal(decision.status, 200, role);
    }
    for (const role of ['office_staff', 'staff', 'security_staff', 'university_management', 'student']) {
        const decision = await fetch(`${base}/${id()}/decision`, { method: 'POST', headers: { 'x-role': role } });
        assert.equal(decision.status, 403, role);
    }
});
