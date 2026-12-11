'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const PASSWORD = 'Integration-only-password-2026';
const USER_TIMEOUT_MS = 15_000;

test('real HTTP authentication and current account authorization', { timeout: 180_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, request }) => {
        // The application and auth utilities are imported only after the test
        // harness has validated and installed its isolated test environment.
        const { hashPassword, signToken } = require('../../utils/auth');
        const uniqueEmail = (role) => `${database.uniqueTestIdentifier(role)}@integration.invalid`;
        const credentials = Object.freeze({ emailPassword: PASSWORD });

        const studentRecord = await fixtures.create('Student', {
            name: 'HTTP Integration Student',
            registrationNumber: database.uniqueTestIdentifier('registration'),
            email: uniqueEmail('student'),
            phone: '03000000000',
            department: 'Integration Testing',
            roomNumber: null
        });

        const createUser = async (role, { isActive = true, studentId } = {}) => fixtures.create('User', {
            name: `HTTP Integration ${role}`,
            email: studentId ? studentRecord.email : uniqueEmail(role),
            passwordHash: await hashPassword(PASSWORD),
            role,
            isActive,
            ...(studentId ? { studentId } : {})
        });

        const accounts = {
            admin: await createUser('admin'),
            staff: await createUser('staff'),
            student: await createUser('student', { studentId: studentRecord._id }),
            disabled: await createUser('staff', { isActive: false })
        };
        const tokens = {};

        await t.test('Admin, Staff, and Student can log in with usable JWTs and safe user data', { timeout: USER_TIMEOUT_MS }, async () => {
            for (const role of ['admin', 'staff', 'student']) {
                const response = await request('/api/auth/login', {
                    method: 'POST',
                    body: { email: accounts[role].email, password: credentials.emailPassword }
                });
                assert.equal(response.status, 200, `${role} login status`);
                assert.equal(response.body.success, true);
                assert.match(response.body.token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
                assert.equal(response.body.user.role, role);
                assert.equal(response.body.user.email, accounts[role].email);
                assert.equal(Object.hasOwn(response.body.user, 'passwordHash'), false);
                assert.equal(JSON.stringify(response.body).includes(accounts[role].passwordHash), false);
                if (role === 'student') assert.equal(String(response.body.user.studentId), String(studentRecord._id));
                tokens[role] = response.body.token;
            }
        });

        await t.test('wrong password, unknown email, disabled account, and missing fields are rejected', { timeout: USER_TIMEOUT_MS }, async () => {
            // Together with the three successful logins above, this uses seven
            // attempts, below the production auth limiter's ten-attempt window.
            const wrongPassword = await request('/api/auth/login', {
                method: 'POST',
                body: { email: accounts.admin.email, password: 'not-the-test-password' }
            });
            const unknownEmail = await request('/api/auth/login', {
                method: 'POST',
                body: { email: uniqueEmail('unknown'), password: credentials.emailPassword }
            });
            const disabledLogin = await request('/api/auth/login', {
                method: 'POST',
                body: { email: accounts.disabled.email, password: credentials.emailPassword }
            });
            const missingFields = await request('/api/auth/login', {
                method: 'POST',
                body: { email: accounts.admin.email }
            });

            assert.equal(wrongPassword.status, 401);
            assert.equal(unknownEmail.status, 401);
            assert.equal(disabledLogin.status, 401);
            assert.equal(disabledLogin.body.message, wrongPassword.body.message);
            assert.equal(missingFields.status, 400);
            for (const response of [wrongPassword, unknownEmail, disabledLogin, missingFields]) {
                assert.equal(response.body.token, undefined);
            }
        });

        await t.test('GET /api/auth/me enforces tokens and returns the linked Student identity', { timeout: USER_TIMEOUT_MS }, async () => {
            const missing = await request('/api/auth/me');
            const malformed = await request('/api/auth/me', { token: 'not-a-jwt' });
            const finalCharacter = tokens.admin.at(-1);
            const alteredSignature = `${tokens.admin.slice(0, -1)}${finalCharacter === 'a' ? 'b' : 'a'}`;
            const invalid = await request('/api/auth/me', { token: alteredSignature });
            const expiredToken = signToken({ id: String(accounts.admin._id), role: 'admin' }, -1);
            const expired = await request('/api/auth/me', { token: expiredToken });
            const studentMe = await request('/api/auth/me', { token: tokens.student });

            assert.equal(missing.status, 401);
            assert.equal(malformed.status, 401);
            assert.equal(invalid.status, 401);
            assert.equal(expired.status, 401);
            assert.equal(studentMe.status, 200);
            assert.equal(studentMe.body.user.role, 'student');
            assert.equal(String(studentMe.body.user.studentId), String(studentRecord._id));
            assert.equal(Object.hasOwn(studentMe.body.user, 'passwordHash'), false);
        });

        await t.test('only Admin can read the activity endpoint', { timeout: USER_TIMEOUT_MS }, async () => {
            const adminResponse = await request('/api/activity', { token: tokens.admin });
            const staffResponse = await request('/api/activity', { token: tokens.staff });
            const studentResponse = await request('/api/activity', { token: tokens.student });

            assert.equal(adminResponse.status, 200);
            assert.equal(adminResponse.body.success, true);
            assert.ok(Array.isArray(adminResponse.body.data));
            assert.ok(adminResponse.body.data.length <= 100);
            const safeFields = new Set(['_id', 'text', 'tone', 'actorId', 'actorName', 'actorRole', 'actorType', 'action', 'resourceType', 'resourceId', 'createdAt']);
            for (const entry of adminResponse.body.data) {
                assert.deepEqual(Object.keys(entry).filter((key) => !safeFields.has(key)), []);
                assert.equal(Object.hasOwn(entry, 'passwordHash'), false);
            }
            assert.equal(staffResponse.status, 403);
            assert.equal(studentResponse.status, 403);
        });

        await t.test('an issued token is rejected after its account is disabled', { timeout: USER_TIMEOUT_MS }, async () => {
            const update = await models.User.updateOne({ _id: accounts.staff._id }, { $set: { isActive: false } });
            assert.equal(update.matchedCount, 1);
            assert.equal(update.modifiedCount, 1);

            const response = await request('/api/auth/me', { token: tokens.staff });
            assert.equal(response.status, 401);
        });

        await t.test('authorization uses the database role instead of the issued JWT role', { timeout: USER_TIMEOUT_MS }, async () => {
            const update = await models.User.updateOne({ _id: accounts.admin._id }, { $set: { role: 'staff' } });
            assert.equal(update.matchedCount, 1);
            assert.equal(update.modifiedCount, 1);

            const meResponse = await request('/api/auth/me', { token: tokens.admin });
            const activityResponse = await request('/api/activity', { token: tokens.admin });
            assert.equal(meResponse.status, 200);
            assert.equal(meResponse.body.user.role, 'staff');
            assert.equal(activityResponse.status, 403);
        });
    });
});
