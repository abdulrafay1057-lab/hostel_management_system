'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

test('supervisor enhancements on the guarded integration replica set', { timeout: 180_000 }, async (t) => {
    let baseline;
    let counters;
    let metadata;
    await withTestServer(async ({ db, models, fixtures, request }) => {
        const before = await database.inspectTestDatabase(db);
        baseline = Object.fromEntries(before.collections.map(({ name, count }) => [name, count]));
        baseline.hostels = (baseline.hostels || 0) - 1;
        counters = await models.IdentifierCounter.find({}).sort('_id').lean();
        metadata = await db.collection('identitymigrationmetadata').find({}).toArray();
        const unique = (label) => database.uniqueTestIdentifier('supervisor-' + label);
        const { hashPassword } = require('../../utils/auth');
        const passwordHash = await hashPassword('Supervisor-fixture-password-2026');
        const users = {};
        const tokens = {};
        const addUser = async (role, studentId, label = role, email) => {
            const user = await fixtures.create('User', {
                name: 'Supervisor ' + label, email: email || unique(label) + '@integration.invalid',
                passwordHash, role, isActive: true, ...(studentId ? { studentId } : {})
            });
            users[label] = user;
            tokens[label] = await fixtures.issueToken(user);
            return user;
        };
        for (const role of ['admin', 'warden', 'office_staff']) await addUser(role);
        const host = async (label) => {
            const student = await fixtures.create('Student', {
                name: 'Supervisor ' + label, registrationNumber: unique('reg'),
                email: unique('student') + '@integration.invalid', phone: '03000000000',
                department: 'Integration Testing', roomNumber: null
            });
            await addUser('student', student._id, label, student.email);
            return student;
        };
        const student = await host('student');
        const other = await host('other');
        const call = (path, role, method = 'GET', body) => request(path, { token: tokens[role], method, body });
        const expect = (response, status) => {
            assert.equal(response.status, status, JSON.stringify(response.body && { message: response.body.message }));
            return response.body?.data;
        };
        const failActivity = async (work) => {
            const original = models.Activity.create;
            try {
                models.Activity.create = async () => { throw new Error('controlled audit failure'); };
                return await work();
            } finally { models.Activity.create = original; }
        };
        await t.test('complaint deadlines, extensions, legacy and resolved records', async () => {
            const previous = process.env.COMPLAINT_DEADLINE_HOURS;
            const input = { subject: 'Fixture concern', description: 'Synthetic description', category: 'Student Welfare' };
            try {
                delete process.env.COMPLAINT_DEADLINE_HOURS;
                const start = Date.now();
                const created = expect(await call('/api/complaints', 'student', 'POST', input), 201);
                const due = new Date(created.resolutionDueAt).getTime();
                assert.ok(due >= start + 48 * 3600000 && due <= Date.now() + 48 * 3600000);
                process.env.COMPLAINT_DEADLINE_HOURS = '2';
                const configured = expect(await call('/api/complaints', 'student', 'POST', input), 201);
                assert.equal(new Date(configured.resolutionDueAt) - new Date(configured.statusHistory[0].at), 7200000);
                const path = '/api/complaints/manage/' + created._id + '/extend-deadline';
                const next = new Date(due + 3600000).toISOString();
                expect(await call(path, 'student', 'POST', { dueAt: next, reason: 'Review' }), 403);
                expect(await call(path, 'warden', 'POST', { dueAt: next }), 400);
                expect(await call(path, 'warden', 'POST', { dueAt: next, reason: 'Review' }), 200);
                const saved = await models.Complaint.findById(created._id).lean();
                assert.equal(saved.deadlineHistory.length, 1);
                assert.equal(String(saved.deadlineHistory[0].changedBy), String(users.warden._id));
                assert.equal(await models.Activity.countDocuments({ action: 'complaint.deadline_extend', resourceId: String(created._id) }), 1);
                // An owned legacy fixture has no deadline; an overdue unresolved fixture retains its deadline.
                const configuredId = new (require('mongoose').Types.ObjectId)(configured._id);
                await models.Complaint.collection.updateOne({ _id: configuredId }, { $unset: { resolutionDueAt: '' } });
                expect(await call('/api/complaints/manage/' + configured._id + '/extend-deadline', 'admin', 'POST', { dueAt: next, reason: 'Review' }), 409);
                assert.equal((await models.Complaint.collection.findOne({ _id: configuredId })).resolutionDueAt, undefined);
                await models.Complaint.collection.updateOne({ _id: new (require('mongoose').Types.ObjectId)(created._id) }, { $set: { resolutionDueAt: new Date(0) }, $unset: { deadlineHistory: '' } });
                expect(await call('/api/complaints/manage/' + created._id + '/start', 'admin', 'POST', {}), 200);
                expect(await call('/api/complaints/manage/' + created._id + '/resolve', 'admin', 'POST', { resolutionNotes: 'Resolved fixture' }), 200);
                expect(await call(path, 'admin', 'POST', { dueAt: next, reason: 'Review' }), 409);
            } finally {
                if (previous === undefined) delete process.env.COMPLAINT_DEADLINE_HOURS;
                else process.env.COMPLAINT_DEADLINE_HOURS = previous;
            }
        });
        await t.test('precise notice expiry and management history', async () => {
            const expiresAt = new Date(Date.now() + 3600000).toISOString();
            const draft = expect(await call('/api/notices', 'admin', 'POST', {
                title: 'Fixture notice', body: 'Synthetic notice', category: 'General', expiresAt
            }), 201);
            const path = '/api/notices/' + draft._id;
            expect(await call(path + '/publish', 'warden', 'POST', {}), 200);
            const row = await models.Notice.findById(draft._id).lean();
            assert.equal(row.expiresAt.toISOString(), expiresAt);
            expect(await call(path, 'student'), 200);
            // Set only the owned fixture's timestamps to the expiration boundary.
            const boundary = new Date();
            await models.Notice.collection.updateOne({ _id: row._id }, { $set: { publishedAt: new Date(boundary - 3600000), expiresAt: boundary } });
            expect(await call(path, 'student'), 404);
            const list = expect(await call('/api/notices', 'student'), 200);
            assert.ok(!list.some((notice) => String(notice._id) === String(row._id)));
            expect(await call('/api/notices/manage/' + row._id, 'warden'), 200);
            const legacy = expect(await call('/api/notices', 'warden', 'POST', { title: 'Legacy notice', body: 'No expiry', category: 'General' }), 201);
            expect(await call('/api/notices/' + legacy._id + '/publish', 'admin', 'POST', {}), 200);
            assert.equal(expect(await call('/api/notices/' + legacy._id, 'student'), 200).expiresAt, null);
        });
        await t.test('catalogue isolation, lifecycle, unique active requests and rollback', async () => {
            const physical = await models.ServiceRequest.collection.listIndexes().toArray();
            const uniqueIndex = physical.find((index) => index.unique && JSON.stringify(index.key) === JSON.stringify({ studentId: 1, serviceId: 1 }));
            assert.deepEqual(uniqueIndex?.partialFilterExpression, { status: { $in: ['Pending', 'Approved', 'In Progress'] } });
            const hostel = await models.Hostel.findOne({ code: 'H01' }).lean();
            const secondHostel = await fixtures.create('Hostel', { code: unique('hostel'), name: 'Other fixture hostel' });
            const room = await fixtures.create('Room', { hostelId: hostel._id, number: unique('room'), type: 'Single', floor: 1, capacity: 1, occupied: 1, unavailable: 0, status: 'Full', occupants: [student.name] });
            assert.ok(await models.Allotment.findOne({ studentId: student._id, roomId: room._id, status: 'active' }));
            const service = async (hostelId) => expect(await call('/api/hostel-services', 'warden', 'POST', {
                name: 'Fixture laundry', category: 'Laundry', description: 'Fictional service',
                hostelId: String(hostelId), opensAt: '08:00', closesAt: '18:00', pricePaisa: 250000
            }), 201);
            const local = await service(hostel._id);
            const remote = await service(secondHostel._id);
            const list = expect(await call('/api/hostel-services', 'student'), 200);
            assert.ok(list.some((s) => String(s._id) === String(local._id)));
            assert.ok(!list.some((s) => String(s._id) === String(remote._id)));
            const submit = (serviceId) => call('/api/service-requests', 'student', 'POST', { serviceId: String(serviceId), description: 'Fixture request' });
            expect(await submit(remote._id), 409);
            const paymentsBefore = await models.Payment.countDocuments({});
            const liabilitiesBefore = await models.FeeLiability.countDocuments({});
            const race = await Promise.all([submit(local._id), submit(local._id)]);
            assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
            const created = race.find((r) => r.status === 201).body.data;
            const raw = await models.ServiceRequest.findById(created._id).lean();
            await assert.rejects(models.ServiceRequest.collection.insertOne({ ...raw, _id: new (require('mongoose').Types.ObjectId)() }), (error) => error.code === 11000);
            const path = '/api/service-requests/' + created._id;
            const own = expect(await call('/api/service-requests', 'other'), 200);
            assert.ok(!own.some((r) => String(r._id) === String(created._id)));
            expect(await call(path + '/cancel', 'other', 'POST', {}), 404);
            expect(await call(path + '/approve', 'warden', 'POST', {}), 200);
            expect(await call(path + '/cancel', 'student', 'POST', {}), 409);
            expect(await call(path + '/start', 'admin', 'POST', {}), 200);
            expect(await call(path + '/complete', 'warden', 'POST', {}), 200);
            assert.equal((await models.ServiceRequest.findById(created._id).lean()).status, 'Completed');
            assert.equal(await models.Payment.countDocuments({}), paymentsBefore);
            assert.equal(await models.FeeLiability.countDocuments({}), liabilitiesBefore);
            const rejected = expect(await submit(local._id), 201);
            expect(await call('/api/service-requests/' + rejected._id + '/reject', 'warden', 'POST', {}), 400);
            expect(await call('/api/service-requests/' + rejected._id + '/reject', 'warden', 'POST', { reason: 'Unavailable today' }), 200);
            const cancelled = expect(await submit(local._id), 201);
            expect(await call('/api/service-requests/' + cancelled._id + '/cancel', 'student', 'POST', {}), 200);
            const pending = expect(await submit(local._id), 201);
            await failActivity(async () => expect(await call('/api/service-requests/' + pending._id + '/approve', 'warden', 'POST', {}), 500));
            assert.equal((await models.ServiceRequest.findById(pending._id).lean()).status, 'Pending');
            expect(await call('/api/hostel-services/' + local._id, 'admin', 'PATCH', { availability: 'Unavailable' }), 200);
            expect(await submit(local._id), 409);
            const beforeCount = await models.HostelService.countDocuments({});
            await failActivity(async () => expect(await call('/api/hostel-services', 'admin', 'POST', {
                name: 'Rollback fixture', category: 'Mess', description: 'Rollback', hostelId: String(hostel._id), opensAt: '08:00', closesAt: '18:00'
            }), 500));
            assert.equal(await models.HostelService.countDocuments({}), beforeCount);
        });
        await t.test('positions remain separate from roles and audit failures roll back', async () => {
            const path = '/api/accounts/staff/' + users.warden._id + '/position';
            expect(await call(path, 'warden', 'PATCH', { institutionalPosition: 'Senior Warden' }), 403);
            expect(await call(path, 'admin', 'PATCH', { institutionalPosition: 'Senior Warden' }), 200);
            const filtered = expect(await call('/api/accounts/staff?role=warden&institutionalPosition=Senior%20Warden', 'admin'), 200);
            assert.ok(filtered.some((u) => String(u._id) === String(users.warden._id)));
            await failActivity(async () => expect(await call(path, 'admin', 'PATCH', { institutionalPosition: 'Provost' }), 500));
            const saved = await models.User.findById(users.warden._id).lean();
            assert.equal(saved.institutionalPosition, 'Senior Warden');
            assert.equal(saved.role, 'warden');
            const profile = await call('/api/auth/me', 'warden');
            assert.equal(profile.status, 200);
            assert.equal(profile.body.user.role, 'warden');
            assert.equal(profile.body.user.institutionalPosition, 'Senior Warden');
            expect(await call(path, 'admin', 'PATCH', { institutionalPosition: null }), 200);
            assert.equal((await models.User.findById(users.warden._id).lean()).institutionalPosition, null);
            expect(await call('/api/notices/manage', 'warden'), 200);
            assert.equal(await models.Activity.countDocuments({ action: 'institutional_account.position', resourceId: String(users.warden._id) }), 2);
        });
    });
    await database.withTestDatabase(async ({ db, models }) => {
        const after = await database.inspectTestDatabase(db);
        assert.deepEqual(Object.fromEntries(after.collections.map(({ name, count }) => [name, count])), baseline);
        assert.deepEqual(await models.IdentifierCounter.find({}).sort('_id').lean(), counters);
        assert.deepEqual(await db.collection('identitymigrationmetadata').find({}).toArray(), metadata);
        assert.equal((await database.verifyRequiredIndexes(db)).available.length, 39);
    });
});
