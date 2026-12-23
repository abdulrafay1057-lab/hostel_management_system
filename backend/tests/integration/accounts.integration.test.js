'use strict';

const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const PASSWORD = 'Account-integration-password-2026';
const CASE_TIMEOUT_MS = 30_000;

test('real HTTP account administration and role permission boundaries', { timeout: 180_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, request }) => {
        const { hashPassword, signToken: signJwtToken, verifyPassword } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const uniqueEmail = (role) => `${database.uniqueTestIdentifier(`account-${role}`)}@integration.invalid`;
        const ownedEmails = new Set();
        const actorIds = [];
        const ownedTokens = [];

        const trackOwnedRecords = async () => {
            const emailList = [...ownedEmails];
            const users = emailList.length
                ? await models.User.find({ email: { $in: emailList } }).select('_id').lean()
                : [];
            const userIds = users.map((user) => String(user._id));
            for (const user of users) fixtures.track('User', user._id);

            const activityClauses = [];
            if (actorIds.length) activityClauses.push({ actorId: { $in: actorIds } });
            if (userIds.length) activityClauses.push({ resourceType: 'user', resourceId: { $in: userIds } });
            if (activityClauses.length) {
                const activities = await models.Activity.find({ $or: activityClauses }).select('_id').lean();
                for (const activity of activities) fixtures.track('Activity', activity._id);
            }
        };
        const api = async (path, options = {}) => {
            try {
                return await request(path, options);
            } finally {
                await trackOwnedRecords();
            }
        };
        const makeUser = async (role, { studentId, isActive = true, emailLabel = role } = {}) => {
            const linkedStudent = studentId
                ? await models.Student.findById(studentId).select('email').lean()
                : null;
            if (studentId && !linkedStudent) throw new Error('A linked integration User requires its exact Student fixture.');
            const email = linkedStudent?.email || uniqueEmail(emailLabel);
            ownedEmails.add(email);
            const user = await fixtures.create('User', {
                name: `Integration ${role}`,
                email,
                passwordHash: await hashPassword(PASSWORD),
                role,
                isActive,
                ...(studentId ? { studentId } : {})
            });
            actorIds.push(user._id);
            const token = signToken({ id: String(user._id), role });
            ownedTokens.push(token);
            return { user, token };
        };
        const countActivity = (actorId, action) => models.Activity.countDocuments({ actorId, action });
        const activityFor = (actorId, action, resourceId) => models.Activity.findOne({
            actorId,
            action,
            resourceType: 'user',
            resourceId: String(resourceId)
        }).lean();
        const counterSnapshot = async () => {
            const [payment, maintenance] = await Promise.all([
                models.IdentifierCounter.findById('payment').lean(),
                models.IdentifierCounter.findById('maintenance').lean()
            ]);
            assert.ok(payment && maintenance, 'The guarded harness must prepare both identifier counters.');
            return { payment: payment.sequence, maintenance: maintenance.sequence };
        };

        const student = await fixtures.create('Student', {
            name: 'Account Policy Student',
            registrationNumber: database.uniqueTestIdentifier('account-student'),
            email: uniqueEmail('student-record'),
            phone: '03000000000',
            department: 'Integration Testing',
            roomNumber: null
        });
        const deletionStudent = await fixtures.create('Student', {
            name: 'Admin Deletion Boundary Student',
            registrationNumber: database.uniqueTestIdentifier('account-delete-student'),
            email: uniqueEmail('delete-student-record'),
            phone: '03000000001',
            department: 'Integration Testing',
            roomNumber: null
        });
        const admin = await makeUser('admin');
        const otherAdmin = await makeUser('admin', { emailLabel: 'other-admin' });
        const staff = await makeUser('staff');
        const linkedStudent = await makeUser('student', { studentId: student._id });
        const deletionStudentUser = await makeUser('student', { studentId: deletionStudent._id, emailLabel: 'deletion-student' });
        const countersBefore = await counterSnapshot();

        let createdStaff;
        let createdStaffToken;
        let raceCreatedEmail;
        let staffSnapshotBeforeDisable;

        await t.test('Admin creates a secure Office Staff account that can authenticate', { timeout: CASE_TIMEOUT_MS }, async () => {
            const email = uniqueEmail('created-staff');
            ownedEmails.add(email);
            const response = await api('/api/accounts/staff', {
                method: 'POST',
                token: admin.token,
                body: {
                    name: '  Integration Staff  ',
                    email: `  ${email.toUpperCase()}  `,
                    password: PASSWORD,
                    role: 'office_staff'
                }
            });

            assert.equal(response.status, 201, JSON.stringify(response.body));
            assert.equal(response.body.success, true);
            assert.deepEqual(Object.keys(response.body.data).sort(), ['_id', 'createdAt', 'email', 'institutionalPosition', 'isActive', 'name', 'role'].sort());
            assert.equal(response.body.data.institutionalPosition, null);
            createdStaff = await models.User.findById(response.body.data._id).lean();
            assert.ok(createdStaff);
            fixtures.track('User', createdStaff._id);
            assert.equal(response.body.data.name, 'Integration Staff');
            assert.equal(response.body.data.email, email.toLowerCase());
            assert.equal(response.body.data.role, 'office_staff');
            assert.equal(response.body.data.isActive, true);
            assert.equal(createdStaff.role, 'office_staff');
            assert.equal(createdStaff.isActive, true);
            assert.equal(createdStaff.email, email.toLowerCase());
            assert.equal(createdStaff.studentId, undefined);
            assert.notEqual(createdStaff.passwordHash, PASSWORD);
            assert.equal(await verifyPassword(PASSWORD, createdStaff.passwordHash), true);
            assert.equal(JSON.stringify(response.body).includes(PASSWORD), false);
            assert.equal(JSON.stringify(response.body).includes(createdStaff.passwordHash), false);
            assert.equal(Object.hasOwn(response.body, 'token'), false);

            const creationActivity = await activityFor(admin.user._id, 'institutional_account.create', createdStaff._id);
            assert.ok(creationActivity);
            assert.equal(creationActivity.actorRole, 'admin');
            assert.equal(String(creationActivity.actorId), String(admin.user._id));
            const activityText = JSON.stringify(creationActivity);
            for (const secret of [PASSWORD, createdStaff.passwordHash, admin.token, ...ownedTokens]) {
                assert.equal(activityText.includes(secret), false);
            }

            const login = await api('/api/auth/login', {
                method: 'POST',
                body: { email: ` ${email.toUpperCase()} `, password: PASSWORD }
            });
            assert.equal(login.status, 200, JSON.stringify(login.body));
            assert.equal(login.body.user.role, 'office_staff');
            assert.equal(login.body.user.email, email.toLowerCase());
            assert.equal(Object.hasOwn(login.body.user, 'passwordHash'), false);
            assert.equal(JSON.stringify(login.body).includes(PASSWORD), false);
            assert.equal(JSON.stringify(login.body).includes(createdStaff.passwordHash), false);
            createdStaffToken = login.body.token;
            ownedTokens.push(createdStaffToken);
            const identity = await api('/api/auth/me', { token: createdStaffToken });
            assert.equal(identity.status, 200);
            assert.equal(identity.body.user.role, 'office_staff');
            assert.equal(String(identity.body.user._id), String(createdStaff._id));
            assert.equal(Object.hasOwn(identity.body.user, 'passwordHash'), false);
        });

        await t.test('invalid, privileged, and duplicate create requests leave existing accounts and Activity unchanged', { timeout: CASE_TIMEOUT_MS }, async () => {
            const existingBefore = await models.User.findById(createdStaff._id).lean();
            const userCountBeforeInvalid = await models.User.countDocuments({});
            const activityBefore = await countActivity(admin.user._id, 'institutional_account.create');
            const invalidBodies = [
                {},
                { name: '   ', email: uniqueEmail('blank-name'), password: PASSWORD },
                { name: 'Name', email: ' ', password: PASSWORD },
                { name: 'Name', email: uniqueEmail('blank-password'), password: '' },
                { name: 'Name', email: 'invalid-email', password: PASSWORD },
                { name: 'Name', email: uniqueEmail('short-password'), password: '12345' },
                { name: 'Name', email: uniqueEmail('fourteen-character-password'), password: 'a'.repeat(14) },
                { name: 'Name', email: uniqueEmail('long-password'), password: 'a'.repeat(129) },
                { name: 42, email: uniqueEmail('number-name'), password: PASSWORD },
                { name: true, email: uniqueEmail('boolean-name'), password: PASSWORD },
                { name: [], email: uniqueEmail('array-name'), password: PASSWORD },
                { name: {}, email: uniqueEmail('object-name'), password: PASSWORD },
                { name: null, email: uniqueEmail('null-name'), password: PASSWORD },
                { name: 'Name', email: 123, password: PASSWORD },
                { name: 'Name', email: true, password: PASSWORD },
                { name: 'Name', email: [], password: PASSWORD },
                { name: 'Name', email: {}, password: PASSWORD },
                { name: 'Name', email: null, password: PASSWORD },
                { name: 'Name', email: uniqueEmail('number-password'), password: 123456 },
                { name: 'Name', email: uniqueEmail('boolean-password'), password: true },
                { name: 'Name', email: uniqueEmail('array-password'), password: [] },
                { name: 'Name', email: uniqueEmail('object-password'), password: {} },
                { name: 'Name', email: uniqueEmail('null-password'), password: null },
                { name: 'Name', email: uniqueEmail('admin-role'), password: PASSWORD, role: 'admin' },
                { name: 'Name', email: uniqueEmail('student-role'), password: PASSWORD, role: 'student' },
                { name: 'Name', email: uniqueEmail('student-link'), password: PASSWORD, studentId: String(student._id) },
                { name: 'Name', email: uniqueEmail('forged-id'), password: PASSWORD, role: 'office_staff', _id: String(new mongoose.Types.ObjectId()) },
                { name: 'Name', email: uniqueEmail('forged-active'), password: PASSWORD, role: 'office_staff', isActive: false },
                { name: 'Name', email: uniqueEmail('forged-hash'), password: PASSWORD, role: 'office_staff', passwordHash: 'attacker-controlled-hash' },
                { name: 'Name', email: uniqueEmail('forged-date'), password: PASSWORD, role: 'office_staff', createdAt: '2000-01-01T00:00:00.000Z' }
            ];

            for (const body of invalidBodies) {
                if (typeof body.email === 'string') ownedEmails.add(body.email.trim().toLowerCase());
                const response = await api('/api/accounts/staff', { method: 'POST', token: admin.token, body });
                assert.equal(response.status, 400, `Expected 400 for payload ${JSON.stringify(body)}`);
                assert.equal(JSON.stringify(response.body).includes(PASSWORD), false);
            }
            assert.equal(await models.User.countDocuments({}), userCountBeforeInvalid,
                'Rejected invalid and privileged create requests must not persist any User.');

            const duplicate = await api('/api/accounts/staff', {
                method: 'POST', token: admin.token,
                body: { name: 'Changed Name', email: createdStaff.email, password: PASSWORD, role: 'office_staff' }
            });
            assert.equal(duplicate.status, 409);
            assert.equal(JSON.stringify(duplicate.body).includes(PASSWORD), false);
            assert.deepEqual(await models.User.findById(createdStaff._id).lean(), existingBefore);
            assert.equal(await models.User.countDocuments({}), userCountBeforeInvalid,
                'A duplicate email request must not create or mutate an account.');
            assert.equal(await countActivity(admin.user._id, 'institutional_account.create'), activityBefore);

            raceCreatedEmail = uniqueEmail('duplicate-race');
            ownedEmails.add(raceCreatedEmail);
            const raceBody = { name: 'Concurrent Staff', email: raceCreatedEmail, password: PASSWORD, role: 'office_staff' };
            const concurrent = await Promise.all([
                api('/api/accounts/staff', { method: 'POST', token: admin.token, body: raceBody }),
                api('/api/accounts/staff', { method: 'POST', token: admin.token, body: raceBody })
            ]);
            assert.deepEqual(concurrent.map((item) => item.status).sort(), [201, 409]);
            const racedUsers = await models.User.find({ email: raceCreatedEmail }).select('_id role isActive passwordHash').lean();
            assert.equal(racedUsers.length, 1);
            assert.equal(racedUsers[0].role, 'office_staff');
            assert.equal(racedUsers[0].isActive, true);
            assert.equal(await verifyPassword(PASSWORD, racedUsers[0].passwordHash), true);
            const raceActivities = await models.Activity.find({
                actorId: admin.user._id,
                action: 'institutional_account.create',
                resourceId: String(racedUsers[0]._id)
            }).select('_id').lean();
            assert.equal(raceActivities.length, 1);
            await trackOwnedRecords();
        });

        await t.test('Admin listing returns only safe Staff fields and denies other callers', { timeout: CASE_TIMEOUT_MS }, async () => {
            const listing = await api('/api/accounts/staff', { token: admin.token });
            assert.equal(listing.status, 200, JSON.stringify(listing.body));
            assert.equal(listing.body.success, true);
            assert.ok(Array.isArray(listing.body.data));
            const listed = listing.body.data;
            assert.ok(listed.some((account) => String(account._id) === String(createdStaff._id)));
            assert.ok(listed.some((account) => String(account._id) === String(staff.user._id)));
            assert.equal(listed.some((account) => String(account._id) === String(admin.user._id)), false);
            assert.equal(listed.some((account) => String(account._id) === String(otherAdmin.user._id)), false);
            assert.equal(listed.some((account) => String(account._id) === String(linkedStudent.user._id)), false);
            assert.ok(listed.every((account) => ['staff', 'warden', 'office_staff', 'security_staff', 'university_management'].includes(account.role)));
            for (const account of listed) {
                assert.deepEqual(Object.keys(account).sort(), ['_id', 'name', 'email', 'role', 'institutionalPosition', 'isActive', 'createdAt'].sort());
                assert.equal(JSON.stringify(account).includes(PASSWORD), false);
                assert.equal(Object.hasOwn(account, 'passwordHash'), false);
            }

            const unauthenticated = await api('/api/accounts/staff');
            const staffDenied = await api('/api/accounts/staff', { token: staff.token });
            const studentDenied = await api('/api/accounts/staff', { token: linkedStudent.token });
            assert.equal(unauthenticated.status, 401);
            assert.equal(staffDenied.status, 403);
            assert.equal(studentDenied.status, 403);
        });

        await t.test('Admin disables only the target Staff account and invalidates login and existing tokens', { timeout: CASE_TIMEOUT_MS }, async () => {
            const beforeTarget = await models.User.findById(createdStaff._id).lean();
            const beforeOtherStaff = await models.User.findById(staff.user._id).lean();
            const beforeOtherAdmin = await models.User.findById(otherAdmin.user._id).lean();
            const beforeStudent = await models.User.findById(linkedStudent.user._id).lean();
            const activityBefore = await countActivity(admin.user._id, 'institutional_account.disable');
            const malformed = await api('/api/accounts/staff/not-an-object-id/disable', { method: 'PATCH', token: admin.token });
            const missing = await api(`/api/accounts/staff/${new mongoose.Types.ObjectId()}/disable`, { method: 'PATCH', token: admin.token });
            const adminTarget = await api(`/api/accounts/staff/${otherAdmin.user._id}/disable`, { method: 'PATCH', token: admin.token });
            const studentTarget = await api(`/api/accounts/staff/${linkedStudent.user._id}/disable`, { method: 'PATCH', token: admin.token });
            const selfTarget = await api(`/api/accounts/staff/${admin.user._id}/disable`, { method: 'PATCH', token: admin.token });
            assert.equal(malformed.status, 400);
            assert.equal(missing.status, 404);
            assert.equal(adminTarget.status, 404);
            assert.equal(studentTarget.status, 404);
            assert.equal(selfTarget.status, 400);
            assert.deepEqual(await models.User.findById(otherAdmin.user._id).lean(), beforeOtherAdmin);
            assert.deepEqual(await models.User.findById(linkedStudent.user._id).lean(), beforeStudent);
            assert.deepEqual(await models.User.findById(createdStaff._id).lean(), beforeTarget);
            assert.deepEqual(await models.User.findById(staff.user._id).lean(), beforeOtherStaff);
            assert.equal(await countActivity(admin.user._id, 'institutional_account.disable'), activityBefore);

            const disabled = await api(`/api/accounts/staff/${createdStaff._id}/disable`, { method: 'PATCH', token: admin.token });
            assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
            assert.deepEqual(Object.keys(disabled.body.data).sort(), ['_id', 'createdAt', 'email', 'institutionalPosition', 'isActive', 'name', 'role'].sort());
            assert.equal(disabled.body.data.role, 'office_staff');
            assert.equal(disabled.body.data.isActive, false);
            const afterTarget = await models.User.findById(createdStaff._id).lean();
            assert.equal(afterTarget.isActive, false);
            const protectedFields = ({ isActive, updatedAt, ...fields }) => fields;
            assert.deepEqual(protectedFields(afterTarget), protectedFields(beforeTarget), 'Identity and authentication fields remain unchanged.');
            staffSnapshotBeforeDisable = afterTarget;
            assert.equal((await models.User.findById(staff.user._id).lean()).isActive, beforeOtherStaff.isActive);
            assert.ok(await activityFor(admin.user._id, 'institutional_account.disable', createdStaff._id));
            assert.equal(await countActivity(admin.user._id, 'institutional_account.disable'), activityBefore + 1);

            const oldToken = await api('/api/auth/me', { token: createdStaffToken });
            const disabledLogin = await api('/api/auth/login', {
                method: 'POST', body: { email: createdStaff.email, password: PASSWORD }
            });
            assert.equal(oldToken.status, 401);
            assert.equal(disabledLogin.status, 401);
            assert.equal(disabledLogin.body.token, undefined);

            const repeated = await api(`/api/accounts/staff/${createdStaff._id}/disable`, { method: 'PATCH', token: admin.token });
            assert.equal(repeated.status, 404, 'An already-disabled account is no longer an eligible disable target.');
            const afterRepeated = await models.User.findById(createdStaff._id).lean();
            assert.equal(afterRepeated.isActive, false);
            assert.deepEqual(protectedFields(afterRepeated), protectedFields(staffSnapshotBeforeDisable));
            assert.equal(await countActivity(admin.user._id, 'institutional_account.disable'), activityBefore + 1);

            const listingAfterDisable = await api('/api/accounts/staff', { token: admin.token });
            const disabledListed = listingAfterDisable.body.data.find((account) => String(account._id) === String(createdStaff._id));
            assert.ok(disabledListed, 'Disabled Staff accounts remain in the Admin listing.');
            assert.equal(disabledListed.isActive, false);
            assert.equal(listingAfterDisable.body.data.find((account) => String(account._id) === String(staff.user._id)).isActive, true);
        });

        await t.test('role boundaries, Activity privacy, Student deletion policy, and identifier counters hold', { timeout: CASE_TIMEOUT_MS }, async () => {
            const blockedAccountEmail = uniqueEmail('blocked');
            ownedEmails.add(blockedAccountEmail);
            const accountRequests = [
                ['/api/accounts/staff', { method: 'GET' }],
                ['/api/accounts/staff', { method: 'POST', body: { name: 'Blocked', email: blockedAccountEmail, password: PASSWORD, role: 'office_staff' } }],
                [`/api/accounts/staff/${staff.user._id}/disable`, { method: 'PATCH' }]
            ];
            for (const [path, options] of accountRequests) {
                assert.equal((await api(path, options)).status, 401);
                assert.equal((await api(path, { ...options, token: staff.token })).status, 403);
                assert.equal((await api(path, { ...options, token: linkedStudent.token })).status, 403);
            }

            const adminActivity = await api('/api/activity', { token: admin.token });
            const staffActivity = await api('/api/activity', { token: staff.token });
            const studentActivity = await api('/api/activity', { token: linkedStudent.token });
            const anonymousActivity = await api('/api/activity');
            assert.equal(adminActivity.status, 200);
            assert.ok(adminActivity.body.data.some((item) => item.action === 'institutional_account.create'));
            assert.ok(adminActivity.body.data.some((item) => item.action === 'institutional_account.disable'));
            assert.equal(staffActivity.status, 403);
            assert.equal(studentActivity.status, 403);
            assert.equal(anonymousActivity.status, 401);
            const safeActivityFields = new Set(['_id', 'text', 'tone', 'actorId', 'actorType', 'actorName', 'actorRole', 'action', 'resourceType', 'resourceId', 'createdAt']);
            const testUsers = await models.User.find({ email: { $in: [...ownedEmails] } }).select('passwordHash').lean();
            for (const item of adminActivity.body.data) {
                assert.deepEqual(Object.keys(item).filter((key) => !safeActivityFields.has(key)), []);
                const serialized = JSON.stringify(item);
                for (const secret of [PASSWORD, ...ownedTokens, ...testUsers.map((user) => user.passwordHash)]) {
                    assert.equal(serialized.includes(secret), false);
                }
            }

            const staffRooms = await api('/api/rooms', { token: staff.token });
            assert.equal(staffRooms.status, 200, 'Staff retain permitted operational list access.');
            const staffDeleteDenied = await api(`/api/students/${deletionStudent._id}`, { method: 'DELETE', token: staff.token });
            const studentDeleteDenied = await api(`/api/students/${deletionStudent._id}`, { method: 'DELETE', token: linkedStudent.token });
            const studentRoomCreateDenied = await api('/api/rooms', {
                method: 'POST', token: linkedStudent.token,
                body: { number: database.uniqueTestIdentifier('blocked-room'), type: 'Single', floor: 1, capacity: 1 }
            });
            assert.equal(staffDeleteDenied.status, 403);
            assert.equal(studentDeleteDenied.status, 403);
            assert.equal(studentRoomCreateDenied.status, 403);
            assert.equal(await models.User.countDocuments({ email: blockedAccountEmail }), 0);
            assert.equal(await countActivity(staff.user._id, 'institutional_account.create'), 0);
            assert.equal(await countActivity(linkedStudent.user._id, 'institutional_account.create'), 0);
            assert.ok(await models.Student.findById(deletionStudent._id));

            const adminDelete = await api(`/api/students/${deletionStudent._id}`, { method: 'DELETE', token: admin.token });
            assert.equal(adminDelete.status, 200, JSON.stringify(adminDelete.body));
            const archivedStudent = await models.Student.findById(deletionStudent._id).lean();
            assert.ok(archivedStudent);
            assert.equal(archivedStudent.isArchived, true);
            assert.ok(archivedStudent.archivedAt instanceof Date);
            const unlinkedDeletedAccount = await models.User.findById(deletionStudentUser.user._id).lean();
            assert.equal(unlinkedDeletedAccount.isActive, false);
            assert.equal(unlinkedDeletedAccount.studentId, undefined);
            const deletionActivity = await models.Activity.findOne({
                actorId: admin.user._id,
                action: 'student.archive',
                resourceId: String(deletionStudent._id)
            });
            assert.ok(deletionActivity);

            const countersAfter = await counterSnapshot();
            assert.deepEqual(countersAfter, countersBefore, 'Account and permission operations do not allocate Payment or Maintenance IDs.');
        });
    });
});
