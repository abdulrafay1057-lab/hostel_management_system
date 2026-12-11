'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const PASSWORD = 'Registration-only-password-2026';
const USER_TIMEOUT_MS = 20_000;

test('real HTTP registration-code issuance and Student account linking', { timeout: 240_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, request }) => {
        const mongoose = require('mongoose');
        const { hashPassword, signToken: signJwtToken, verifyPassword } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const { hashRegistrationCode } = require('../../utils/registrationCode');
        const uniqueEmail = (label) => `${database.uniqueTestIdentifier(label)}@integration.invalid`;
        const makeStudent = (name, email = uniqueEmail('student-email')) => fixtures.create('Student', {
            name,
            registrationNumber: database.uniqueTestIdentifier('registration'),
            email,
            phone: '03000000000',
            department: 'Integration Testing',
            roomNumber: null
        });
        const makeUser = async (name, email, role, { studentId, isActive = true } = {}) => fixtures.create('User', {
            name,
            email,
            passwordHash: await hashPassword(PASSWORD),
            role,
            isActive,
            ...(studentId ? { studentId } : {})
        });
        const trackCodesFor = async (studentId, createdBy) => {
            const codes = await models.RegistrationCode.find({ studentId, createdBy }).select('_id').lean();
            for (const record of codes) fixtures.track('RegistrationCode', record._id);
            return codes;
        };
        const trackActivities = async (filter) => {
            const records = await models.Activity.find(filter).select('_id').lean();
            for (const record of records) fixtures.track('Activity', record._id);
            return records;
        };
        const trackUsersForStudent = async (studentId) => {
            const users = await models.User.find({ studentId }).select('_id').lean();
            for (const user of users) fixtures.track('User', user._id);
            return users;
        };

        const registrationTarget = await makeStudent('Registration Target');
        const studentActorRecord = await makeStudent('Student Actor');
        const expiredTarget = await makeStudent('Expired Code Target');
        const conflictEmail = uniqueEmail('conflict');
        const conflictTarget = await makeStudent('Conflict Target', conflictEmail);
        const identityGuardTarget = await makeStudent('Identity Guard Target');
        const alternateStudent = await makeStudent('Alternate Student');

        const admin = await makeUser('Integration Admin', uniqueEmail('admin'), 'admin');
        const staff = await makeUser('Integration Staff', uniqueEmail('staff'), 'staff');
        const studentActor = await makeUser('Integration Student Actor', studentActorRecord.email, 'student', { studentId: studentActorRecord._id });
        const conflictingExistingUser = await makeUser('Existing Student Account', conflictEmail, 'student', { studentId: conflictTarget._id });
        const adminToken = signToken({ id: String(admin._id), role: 'admin' });
        const staffToken = signToken({ id: String(staff._id), role: 'staff' });
        const studentToken = signToken({ id: String(studentActor._id), role: 'student' });

        let issuedCode;
        let successfulRegistration;
        let successfulUser;
        let expiredCode;
        let conflictCode;
        let identityGuardCode;

        const issueCode = async (studentId, token = adminToken) => {
            let response;
            try {
                response = await request(`/api/auth/registration-codes/${studentId}`, { method: 'POST', token });
                return response;
            } finally {
                if (typeof studentId === 'string' && /^[a-f\d]{24}$/i.test(studentId) && mongoose.Types.ObjectId.isValid(studentId)) {
                    await trackCodesFor(studentId, admin._id);
                    await trackActivities({
                        action: 'registration_code.create',
                        actorId: admin._id,
                        resourceId: studentId
                    });
                }
            }
        };
        const submitRegistration = async (body, expectedStudentId, requestOptions = {}) => {
            try {
                return await request('/api/auth/register', { method: 'POST', body, ...requestOptions });
            } finally {
                const userFilter = expectedStudentId
                    ? { $or: [{ studentId: expectedStudentId }, { email: body?.email }] }
                    : { email: body?.email };
                const users = await models.User.find(userFilter).select('_id').lean();
                for (const user of users) fixtures.track('User', user._id);
                const activities = users.length
                    ? await models.Activity.find({
                        action: 'account.register',
                        resourceId: { $in: users.map((user) => String(user._id)) }
                    }).select('_id').lean()
                    : [];
                for (const activity of activities) fixtures.track('Activity', activity._id);
            }
        };

        await t.test('Admin issues a one-time code; Staff, Students, invalid IDs, and linked Students are denied', { timeout: USER_TIMEOUT_MS }, async () => {
            const issued = await issueCode(registrationTarget._id);
            assert.equal(issued.status, 201);
            assert.equal(issued.body.success, true);
            assert.equal(issued.body.student._id, String(registrationTarget._id));
            assert.equal(typeof issued.body.registrationCode, 'string');
            issuedCode = issued.body.registrationCode;

            const codeRecords = await trackCodesFor(registrationTarget._id, admin._id);
            assert.equal(codeRecords.length, 1);
            const storedCode = await models.RegistrationCode.findById(codeRecords[0]._id).select('+codeHash');
            fixtures.track('RegistrationCode', storedCode._id);
            assert.equal(storedCode.codeHash, hashRegistrationCode(issuedCode));
            assert.notEqual(storedCode.codeHash, issuedCode);
            assert.ok(storedCode.expiresAt instanceof Date);
            assert.ok(storedCode.expiresAt.getTime() > Date.now());
            assert.equal(new Date(issued.body.expiresAt).toISOString(), storedCode.expiresAt.toISOString());
            assert.equal(Object.hasOwn(issued.body, 'codeHash'), false);

            const issueActivity = await models.Activity.findOne({
                action: 'registration_code.create',
                actorId: admin._id,
                resourceId: String(registrationTarget._id)
            });
            assert.ok(issueActivity);
            fixtures.track('Activity', issueActivity._id);
            const issueActivityText = JSON.stringify(issueActivity.toObject());
            assert.equal(issueActivityText.includes(issuedCode), false);
            assert.equal(issueActivityText.includes(PASSWORD), false);
            assert.equal(issueActivityText.includes(storedCode.codeHash), false);

            const staffDenied = await issueCode(registrationTarget._id, staffToken);
            const studentDenied = await issueCode(registrationTarget._id, studentToken);
            const malformedId = await issueCode('not-an-object-id');
            const nonexistentId = await issueCode(new mongoose.Types.ObjectId().toString());
            const linkedStudentDenied = await issueCode(studentActorRecord._id);
            assert.equal(staffDenied.status, 403);
            assert.equal(studentDenied.status, 403);
            assert.equal(malformedId.status, 400);
            assert.equal(nonexistentId.status, 404);
            assert.equal(linkedStudentDenied.status, 409);
            assert.equal((await trackCodesFor(registrationTarget._id, admin._id)).length, 1);
            assert.equal((await trackCodesFor(studentActorRecord._id, admin._id)).length, 0);
        });

        await t.test('concurrent redemption creates one linked account; that Student can log in and access identity', { timeout: USER_TIMEOUT_MS }, async () => {
            const body = { registrationCode: issuedCode, email: registrationTarget.email, password: PASSWORD };
            const outcomes = await Promise.allSettled([
                submitRegistration(body, registrationTarget._id),
                submitRegistration(body, registrationTarget._id)
            ]);
            const createdUsers = await trackUsersForStudent(registrationTarget._id);
            const createdActivities = await models.Activity.find({
                action: 'account.register',
                resourceId: { $in: createdUsers.map((user) => String(user._id)) }
            }).select('_id').lean();
            for (const activity of createdActivities) fixtures.track('Activity', activity._id);
            assert.equal(outcomes.every((outcome) => outcome.status === 'fulfilled'), true);
            const results = outcomes.map((outcome) => outcome.value);
            assert.equal(createdUsers.length, 1);
            assert.equal(results.filter((response) => response.status === 201).length, 1);
            const rejected = results.find((response) => response.status !== 201);
            assert.ok(rejected);
            assert.ok([400, 409].includes(rejected.status), `unexpected concurrent redemption status ${rejected.status}`);

            successfulRegistration = results.find((response) => response.status === 201);
            successfulUser = await models.User.findById(createdUsers[0]._id);
            fixtures.track('User', successfulUser._id);
            assert.equal(successfulRegistration.body.success, true);
            assert.equal(successfulRegistration.body.user.role, 'student');
            assert.equal(String(successfulRegistration.body.user.studentId), String(registrationTarget._id));
            assert.equal(Object.hasOwn(successfulRegistration.body.user, 'passwordHash'), false);
            assert.equal(successfulUser.email, registrationTarget.email);
            assert.equal(String(successfulUser.studentId), String(registrationTarget._id));
            assert.equal(successfulUser.role, 'student');
            assert.notEqual(successfulUser.passwordHash, PASSWORD);
            assert.equal(await verifyPassword(PASSWORD, successfulUser.passwordHash), true);

            const storedCode = await models.RegistrationCode.findOne({ studentId: registrationTarget._id, createdBy: admin._id }).select('+codeHash');
            assert.ok(storedCode.consumedAt instanceof Date);
            assert.equal(storedCode.codeHash, hashRegistrationCode(issuedCode));
            const linkedUserCount = await models.User.countDocuments({ studentId: registrationTarget._id });
            assert.equal(linkedUserCount, 1);

            const registerActivity = await models.Activity.findOne({
                action: 'account.register',
                actorId: successfulUser._id,
                resourceId: String(successfulUser._id)
            });
            assert.ok(registerActivity);
            fixtures.track('Activity', registerActivity._id);
            const registrationActivityText = JSON.stringify(registerActivity.toObject());
            assert.equal(registrationActivityText.includes(issuedCode), false);
            assert.equal(registrationActivityText.includes(PASSWORD), false);
            assert.equal(registrationActivityText.includes(successfulUser.passwordHash), false);

            const login = await request('/api/auth/login', {
                method: 'POST',
                body: { email: registrationTarget.email, password: PASSWORD }
            });
            assert.equal(login.status, 200);
            assert.equal(login.body.user.role, 'student');
            assert.equal(Object.hasOwn(login.body.user, 'passwordHash'), false);
            const me = await request('/api/auth/me', { token: login.body.token });
            assert.equal(me.status, 200);
            assert.equal(String(me.body.user.studentId), String(registrationTarget._id));

            const alreadyLinked = await issueCode(registrationTarget._id);
            assert.equal(alreadyLinked.status, 409);
            assert.equal((await trackCodesFor(registrationTarget._id, admin._id)).length, 1);
        });

        await t.test('invalid, expired, consumed, incomplete, conflicting, and privilege-override registrations do not mutate protected records', { timeout: USER_TIMEOUT_MS }, async () => {
            // The successful and concurrent redemption cases above share the
            // default client address. Use a second real loopback source address
            // so this validation group gets its own production-sized limiter
            // window without changing the limiter or trusting forwarded headers.
            const validationSource = { sourceAddress: '127.0.0.2' };
            const expiredPlaintext = database.uniqueTestIdentifier('expired-code');
            expiredCode = await fixtures.create('RegistrationCode', {
                studentId: expiredTarget._id,
                codeHash: hashRegistrationCode(expiredPlaintext),
                createdBy: admin._id,
                expiresAt: new Date(Date.now() - 60_000),
                consumedAt: null
            });

            const conflictPlaintext = database.uniqueTestIdentifier('conflict-code');
            conflictCode = await fixtures.create('RegistrationCode', {
                studentId: conflictTarget._id,
                codeHash: hashRegistrationCode(conflictPlaintext),
                createdBy: admin._id,
                expiresAt: new Date(Date.now() + 60 * 60_000),
                consumedAt: null
            });

            const identityPlaintext = database.uniqueTestIdentifier('identity-guard-code');
            identityGuardCode = await fixtures.create('RegistrationCode', {
                studentId: identityGuardTarget._id,
                codeHash: hashRegistrationCode(identityPlaintext),
                createdBy: admin._id,
                expiresAt: new Date(Date.now() + 60 * 60_000),
                consumedAt: null
            });

            const invalid = await submitRegistration({ registrationCode: database.uniqueTestIdentifier('invalid-code'), email: registrationTarget.email, password: PASSWORD }, registrationTarget._id, validationSource);
            const expired = await submitRegistration({ registrationCode: expiredPlaintext, email: expiredTarget.email, password: PASSWORD }, expiredTarget._id, validationSource);
            const reused = await submitRegistration({ registrationCode: issuedCode, email: registrationTarget.email, password: PASSWORD }, registrationTarget._id, validationSource);
            const missing = await request('/api/auth/register', { method: 'POST', body: { email: expiredTarget.email, password: PASSWORD }, ...validationSource });
            const conflict = await submitRegistration({ registrationCode: conflictPlaintext, email: conflictTarget.email, password: PASSWORD }, conflictTarget._id, validationSource);
            const roleOverride = await submitRegistration({ registrationCode: identityPlaintext, email: identityGuardTarget.email, password: PASSWORD, role: 'admin' }, identityGuardTarget._id, validationSource);
            const studentIdOverride = await submitRegistration({ registrationCode: identityPlaintext, email: identityGuardTarget.email, password: PASSWORD, studentId: alternateStudent._id }, identityGuardTarget._id, validationSource);
            const shortPassword = await submitRegistration({ registrationCode: identityPlaintext, email: identityGuardTarget.email, password: 'a'.repeat(14) }, identityGuardTarget._id, validationSource);
            const longPassword = await submitRegistration({ registrationCode: identityPlaintext, email: identityGuardTarget.email, password: 'a'.repeat(129) }, identityGuardTarget._id, validationSource);
            const nonStringPassword = await submitRegistration({ registrationCode: identityPlaintext, email: identityGuardTarget.email, password: { value: PASSWORD } }, identityGuardTarget._id, validationSource);

            assert.equal(invalid.status, 400);
            assert.equal(expired.status, 400);
            assert.equal(reused.status, 400);
            assert.equal(missing.status, 400);
            assert.equal(conflict.status, 409);
            assert.equal(roleOverride.status, 400);
            assert.equal(studentIdOverride.status, 400);
            assert.equal(shortPassword.status, 400);
            assert.equal(longPassword.status, 400);
            assert.equal(nonStringPassword.status, 400);

            assert.equal(await models.User.countDocuments({ studentId: expiredTarget._id }), 0);
            assert.equal(await models.User.countDocuments({ studentId: conflictTarget._id }), 1,
                'The pre-existing linked Student account remains unchanged after registration is rejected.');
            assert.equal(await models.User.countDocuments({ studentId: identityGuardTarget._id }), 0);
            assert.equal(String(conflictingExistingUser._id), String(await models.User.findOne({ email: conflictEmail }).select('_id').then((user) => user._id)));

            const expiredPersisted = await models.RegistrationCode.findById(expiredCode._id);
            const conflictPersisted = await models.RegistrationCode.findById(conflictCode._id);
            const identityPersisted = await models.RegistrationCode.findById(identityGuardCode._id);
            assert.equal(expiredPersisted.consumedAt, null);
            assert.equal(conflictPersisted.consumedAt, null);
            assert.equal(identityPersisted.consumedAt, null);
            assert.equal(await models.User.countDocuments({ studentId: registrationTarget._id }), 1);
        });
    });
});
