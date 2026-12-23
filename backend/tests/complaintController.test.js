'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Route construction imports authentication middleware, which validates the
// process environment at module load. Keep this offline test self-contained.
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'complaint-controller-offline-test-secret-32-bytes';
process.env.MONGO_URI = 'mongodb://127.0.0.1:27018/complaint_controller_offline?replicaSet=hmsTestRs';
process.env.APPLICATIONS_ENABLED = 'false';

const { createComplaintController } = require('../controllers/complaintController');
const { createComplaintRouter } = require('../routes/complaintRoutes');

const oid = () => new mongoose.Types.ObjectId();
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
const cloneRecord = (record) => ({
    ...record,
    statusHistory: (record.statusHistory || []).map((entry) => ({ ...entry })),
    responses: (record.responses || []).map((entry) => ({ ...entry })),
    internalNotes: (record.internalNotes || []).map((entry) => ({ ...entry })),
    assignmentHistory: (record.assignmentHistory || []).map((entry) => ({ ...entry })),
    resolutionHistory: (record.resolutionHistory || []).map((entry) => ({ ...entry }))
});
const makeQuery = (read) => {
    let skip = 0;
    let limit = Number.MAX_SAFE_INTEGER;
    const query = {
        session() { return query; }, select() { return query; }, sort() { return query; },
        skip(value) { skip = value; return query; }, limit(value) { limit = value; return query; },
        async lean() { return read().slice?.(skip, skip + limit) ?? read(); },
        then(resolve, reject) { return Promise.resolve(read()).then(resolve, reject); }
    };
    return query;
};
const matches = (record, filter) => Object.entries(filter).every(([key, expected]) => {
    const actual = record[key];
    if (expected && typeof expected === 'object' && !(expected instanceof mongoose.Types.ObjectId)) {
        if ('$in' in expected && !expected.$in.some((value) => String(value) === String(actual))) return false;
        if ('$ne' in expected && actual === expected.$ne) return false;
        return true;
    }
    return String(actual) === String(expected);
});
const makeHarness = ({ seed = [], students = [], users = [], failActivity = false, beforeUpdate, beforeRead, transaction } = {}) => {
    const state = { records: seed.map(cloneRecord), activities: [], updateFilters: [], users: users.map((user) => ({ ...user })) };
    const Model = {
        create: async (documents, options) => {
            assert.ok(options.session);
            const created = documents.map((document) => ({
                ...document, _id: oid(), __v: 0, createdAt: document.createdAt || new Date(), updatedAt: new Date(),
                responses: document.responses || [], internalNotes: [], assignmentHistory: [], resolutionHistory: []
            }));
            state.records.push(...created);
            return created;
        },
        findOne(filter) { return makeQuery(async () => {
            const record = state.records.find((item) => matches(item, filter)) || null;
            if (beforeRead) await beforeRead(record, filter);
            return record ? cloneRecord(record) : null;
        }); },
        find(filter) { return makeQuery(() => state.records.filter((record) => matches(record, filter))); },
        countDocuments: async (filter) => state.records.filter((record) => matches(record, filter)).length,
        findOneAndUpdate: async (filter, update, options) => {
            assert.ok(options.session);
            state.updateFilters.push(filter);
            if (beforeUpdate) await beforeUpdate(filter, state);
            const record = state.records.find((item) => matches(item, filter));
            if (!record) return null;
            Object.assign(record, update.$set);
            record.__v += update.$inc.__v;
            record.updatedAt = new Date();
            return record;
        }
    };
    const StudentModel = {
        findOne(filter) { return makeQuery(() => students.find((student) => matches(student, filter)) || null); }
    };
    const UserModel = {
        findOne(filter) { return makeQuery(() => state.users.find((user) => matches(user, filter)) || null); },
        find(filter) { return makeQuery(() => state.users.filter((user) => matches(user, filter))); }
    };
    const controller = createComplaintController({
        Complaint: Model, Student: StudentModel, User: UserModel,
        now: () => new Date('2026-12-09T06:00:00.000Z'),
        withTransaction: transaction || (async (work) => {
            const snapshot = state.records.map(cloneRecord);
            try { return await work({ transaction: true }); }
            catch (error) { state.records = snapshot; throw error; }
        }),
        logActivity: async (text, tone, options) => {
            assert.ok(options.session);
            assert.equal(options.required, true);
            if (failActivity) throw new Error('private details must never escape');
            state.activities.push({ text, tone, ...options });
        }
    });
    return { controller, state };
};
const actor = (role, values = {}) => ({ _id: oid(), role, name: `${role} actor`, ...values });
const req = (user, options = {}) => ({ user, body: {}, params: {}, query: {}, ...options });
const seedComplaint = ({ studentId, status = 'Submitted', overrides = {} } = {}) => ({
    _id: oid(), __v: 0, studentId, createdBy: oid(), updatedBy: oid(), subject: 'Broken light', description: 'The light is broken.',
    category: 'Hostel Administration', status, createdAt: new Date('2026-12-01T00:00:00.000Z'), updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    responses: [], internalNotes: [], assignmentHistory: [], resolutionHistory: [],
    statusHistory: [{ fromStatus: null, toStatus: 'Submitted', actorId: oid(), actorRole: 'student', at: new Date('2026-12-01T00:00:00.000Z') }],
    ...overrides
});

test('complaint routes authenticate first, place static paths before IDs, and deny all non-approved roles', () => {
    const names = ['submit', 'listOwn', 'listManaged', 'eligibleAssignees', 'assign', 'start', 'requestInformation', 'addInternalNote', 'extendDeadline', 'resolve', 'reject', 'detail', 'respond', 'cancel', 'acceptResolution', 'reopen'];
    const handlers = Object.fromEntries(names.map((name) => [name, () => {}]));
    const router = createComplaintRouter({ controller: handlers, authenticate: Object.assign((req, res, next) => next(), { marker: 'auth' }), roleGuard: (...roles) => Object.assign((req, res, next) => next(), { roles }) });
    const routes = router.stack.filter((layer) => layer.route);
    assert.equal(router.stack[0].route, undefined, 'authentication is installed as router-wide middleware before routes');
    assert.deepEqual(routes.slice(0, 4).map((layer) => layer.route.path), ['/', '/me', '/manage', '/manage/assignees']);
    assert.ok(routes.findIndex((layer) => layer.route.path === '/manage/assignees') < routes.findIndex((layer) => layer.route.path === '/:complaintId'));
    assert.deepEqual(routes[2].route.stack[0].handle.roles, ['admin', 'warden']);
    assert.deepEqual(routes[3].route.stack[0].handle.roles, ['admin', 'warden']);
    assert.deepEqual(routes.find((layer) => layer.route.path === '/:complaintId').route.stack[0].handle.roles, ['student', 'admin', 'warden']);
    assert.ok(routes.every((layer) => layer.route.stack.length >= 2));
});

test('deadline extension is manager-only, audited and rolls back if Activity fails', async () => {
    const student = { _id: oid(), isArchived: false, archivedAt: null };
    const complaint = seedComplaint({ studentId: student._id, overrides: { resolutionDueAt: new Date('2026-12-10T00:00:00Z'), deadlineHistory: [] } });
    const body = { dueAt: '2026-12-11T00:00:00.000Z', reason: 'Further investigation needed.' };
    const { controller, state } = makeHarness({ seed: [complaint] });
    const params = { complaintId: String(complaint._id) };
    const denied = response();
    await controller.extendDeadline(req(actor('student', { studentId: student._id }), { params, body }), denied);
    assert.equal(denied.statusCode, 403);
    const success = response();
    await controller.extendDeadline(req(actor('warden'), { params, body }), success);
    assert.equal(success.statusCode, 200);
    assert.equal(state.records[0].deadlineHistory.length, 1);
    assert.equal(state.activities[0].action, 'complaint.deadline_extend');
    assert.equal(JSON.stringify(state.activities).includes(body.reason), false);
    const failed = makeHarness({ seed: [complaint], failActivity: true });
    await failed.controller.extendDeadline(req(actor('admin'), { params, body }), response());
    assert.equal(failed.state.records[0].deadlineHistory.length, 0);
    assert.equal(failed.state.records[0].resolutionDueAt.toISOString(), complaint.resolutionDueAt.toISOString());
});

test('Student submission derives ownership from the authenticated link, permits unassigned Students and logs no complaint content', async () => {
    const student = { _id: oid(), isArchived: false, archivedAt: null, roomNumber: null };
    const user = actor('student', { studentId: student._id });
    const { controller, state } = makeHarness({ students: [student] });
    const res = response();
    await controller.submit(req(user, { body: { subject: 'Broken light', description: 'It failed again.', category: 'Student Welfare' } }), res);
    assert.equal(res.statusCode, 201);
    assert.equal(state.records.length, 1);
    assert.equal(String(state.records[0].studentId), String(student._id));
    assert.equal(state.records[0].status, 'Submitted');
    assert.equal(state.activities[0].action, 'complaint.submit');
    assert.equal(state.activities[0].text.includes('It failed again.'), false);
    assert.equal(res.body.data.internalNotes, undefined);
    assert.equal(res.body.data.responses.length, 0);
    const forged = response();
    await controller.submit(req(user, { body: { subject: 'Test', description: 'Details', category: 'Other', studentId: oid(), status: 'Resolved' } }), forged);
    assert.equal(forged.statusCode, 400);
    assert.equal(state.records.length, 1);
});

test('submission rejects unlinked or archived Students and other roles before persistence', async () => {
    const linked = actor('student', { studentId: oid() });
    const { controller, state } = makeHarness({ students: [{ _id: linked.studentId, isArchived: true, archivedAt: new Date() }] });
    const archived = response();
    await controller.submit(req(linked, { body: { subject: 'Issue', description: 'Detail', category: 'Other' } }), archived);
    assert.equal(archived.statusCode, 409);
    const unlinked = response();
    await controller.submit(req(actor('student'), { body: { subject: 'Issue', description: 'Detail', category: 'Other' } }), unlinked);
    assert.equal(unlinked.statusCode, 409);
    const staff = response();
    await controller.submit(req(actor('staff'), { body: { subject: 'Issue', description: 'Detail', category: 'Other' } }), staff);
    assert.equal(staff.statusCode, 403);
    assert.equal(state.records.length, 0);
});

test('Student lists and details are ownership-filtered and explicit projections never return internal notes or actor IDs', async () => {
    const studentId = oid();
    const otherStudentId = oid();
    const complaint = seedComplaint({ studentId, overrides: {
        internalNotes: [{ authorId: oid(), authorRole: 'warden', content: 'confidential', createdAt: new Date() }],
        statusHistory: [{ fromStatus: null, toStatus: 'Submitted', actorId: oid(), actorRole: 'student', at: new Date() }]
    } });
    const { controller } = makeHarness({ seed: [complaint], students: [studentId, otherStudentId].map((_id) => ({ _id, isArchived: false, archivedAt: null })) });
    const user = actor('student', { studentId });
    const list = response();
    await controller.listOwn(req(user), list);
    assert.equal(list.statusCode, 200);
    assert.equal(list.body.data[0].internalNotes, undefined);
    assert.equal(list.body.data[0].statusHistory[0].actorId, undefined);
    const own = response();
    await controller.detail(req(user, { params: { complaintId: String(complaint._id) } }), own);
    assert.equal(own.statusCode, 200);
    assert.equal(own.body.data.internalNotes, undefined);
    const other = response();
    await controller.detail(req(actor('student', { studentId: otherStudentId }), { params: { complaintId: String(complaint._id) } }), other);
    assert.equal(other.statusCode, 404);
});

test('management listing is paginated and filtered; all other roles are denied', async () => {
    const manager = actor('warden');
    const first = seedComplaint({ studentId: oid() });
    const second = seedComplaint({ studentId: oid(), status: 'Resolved' });
    const { controller } = makeHarness({ seed: [first, second] });
    const res = response();
    await controller.listManaged(req(manager, { query: { status: 'Submitted', page: '1', limit: '1' } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.total, 1);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].internalNotes.length, 0);
    const invalid = response();
    await controller.listManaged(req(manager, { query: { status: 'Wrong' } }), invalid);
    assert.equal(invalid.statusCode, 400);
    const unauthorized = response();
    await controller.listManaged(req(actor('office_staff')), unauthorized);
    assert.equal(unauthorized.statusCode, 403);
});

test('eligible assignee lookup returns only active Admin and Warden account fields', async () => {
    const admin = { _id: oid(), name: 'Active admin', email: 'admin@example.test', role: 'admin', isActive: true, passwordHash: 'hidden' };
    const warden = { _id: oid(), name: 'Active warden', email: 'warden@example.test', role: 'warden', isActive: undefined };
    const inactive = { _id: oid(), name: 'Disabled', email: 'off@example.test', role: 'warden', isActive: false };
    const staff = { _id: oid(), name: 'Staff', email: 'staff@example.test', role: 'staff', isActive: true };
    const { controller } = makeHarness({ users: [admin, warden, inactive, staff] });
    const res = response();
    await controller.eligibleAssignees(req(actor('admin')), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data.map((item) => item.role).sort(), ['admin', 'warden']);
    assert.equal(res.body.data[0].passwordHash, undefined);
    const forbidden = response();
    await controller.eligibleAssignees(req(actor('student')), forbidden);
    assert.equal(forbidden.statusCode, 403);
});

test('assignment verifies active Admin/Warden accounts and atomically appends assignment metadata', async () => {
    const studentId = oid();
    const assignee = { _id: oid(), role: 'warden', isActive: true };
    const complaint = seedComplaint({ studentId });
    const { controller, state } = makeHarness({ seed: [complaint], users: [assignee] });
    const res = response();
    await controller.assign(req(actor('admin'), { params: { complaintId: String(complaint._id) }, body: { assigneeId: String(assignee._id) } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(String(state.records[0].assignedTo), String(assignee._id));
    assert.equal(state.records[0].assignmentHistory.length, 1);
    assert.equal(state.records[0].__v, 1);
    assert.equal(state.activities[0].action, 'complaint.assign');
    const staffTarget = { _id: oid(), role: 'staff', isActive: true };
    state.users.push(staffTarget);
    const deniedTarget = response();
    await controller.assign(req(actor('warden'), { params: { complaintId: String(complaint._id) }, body: { assigneeId: String(staffTarget._id) } }), deniedTarget);
    assert.equal(deniedTarget.statusCode, 400);
    assert.equal(state.records[0].__v, 1);
});

test('workflow actions enforce lifecycle, required information, resolution and rejection reasons', async () => {
    const studentId = oid();
    const complaint = seedComplaint({ studentId });
    const { controller, state } = makeHarness({ seed: [complaint], students: [{ _id: studentId, isArchived: false, archivedAt: null }] });
    const admin = actor('admin');
    const route = (method, user, body = {}) => {
        const res = response();
        return controller[method](req(user, { params: { complaintId: String(complaint._id) }, body }), res).then(() => res);
    };
    assert.equal((await route('start', admin)).statusCode, 200);
    assert.equal((await route('requestInformation', admin)).statusCode, 400);
    assert.equal((await route('requestInformation', admin, { content: 'Please provide the room number.' })).statusCode, 200);
    const owner = actor('student', { studentId });
    assert.equal((await route('respond', owner, { content: 'Room 5.' })).statusCode, 200);
    assert.equal(state.records[0].status, 'In Progress');
    assert.equal((await route('resolve', admin)).statusCode, 400);
    assert.equal((await route('resolve', admin, { resolutionNotes: 'The issue was repaired.' })).statusCode, 200);
    assert.equal((await route('acceptResolution', owner)).statusCode, 200);
    assert.equal(state.records[0].status, 'Closed');
    assert.equal((await route('reopen', owner, { reason: 'The issue returned.' })).statusCode, 409);
    const rejectable = seedComplaint({ studentId, overrides: { _id: oid() } });
    state.records.push(rejectable);
    const rejectMissingReason = response();
    await controller.reject(req(admin, { params: { complaintId: String(rejectable._id) }, body: {} }), rejectMissingReason);
    assert.equal(rejectMissingReason.statusCode, 400);
    const rejected = response();
    await controller.reject(req(admin, { params: { complaintId: String(rejectable._id) }, body: { reason: 'Insufficient information.' } }), rejected);
    assert.equal(rejected.statusCode, 200);
    assert.equal(state.records.find((record) => String(record._id) === String(rejectable._id)).status, 'Rejected');
});

test('Student can cancel only own Submitted complaint and can reopen a Resolved complaint with a reason', async () => {
    const studentId = oid();
    const submitted = seedComplaint({ studentId });
    const resolvedAt = new Date('2026-12-02T00:00:00.000Z');
    const resolved = seedComplaint({ studentId, status: 'Resolved', overrides: {
        _id: oid(), resolvedBy: oid(), resolvedAt, resolutionNotes: 'Fixed.',
        resolutionHistory: [{ resolvedBy: oid(), resolvedAt, notes: 'Fixed.' }],
        statusHistory: [
            { fromStatus: null, toStatus: 'Submitted', actorId: oid(), actorRole: 'student', at: new Date('2026-12-01T00:00:00.000Z') },
            { fromStatus: 'Submitted', toStatus: 'In Progress', actorId: oid(), actorRole: 'admin', at: new Date('2026-12-01T01:00:00.000Z') },
            { fromStatus: 'In Progress', toStatus: 'Resolved', actorId: oid(), actorRole: 'admin', at: resolvedAt }
        ]
    } });
    resolved.resolutionHistory[0].resolvedBy = resolved.resolvedBy;
    const { controller, state } = makeHarness({ seed: [submitted, resolved], students: [{ _id: studentId, isArchived: false, archivedAt: null }] });
    const owner = actor('student', { studentId });
    const cancel = response();
    await controller.cancel(req(owner, { params: { complaintId: String(submitted._id) }, body: {} }), cancel);
    assert.equal(cancel.statusCode, 200);
    assert.equal(state.records[0].status, 'Cancelled');
    const missingReason = response();
    await controller.reopen(req(owner, { params: { complaintId: String(resolved._id) }, body: {} }), missingReason);
    assert.equal(missingReason.statusCode, 400);
    const reopen = response();
    await controller.reopen(req(owner, { params: { complaintId: String(resolved._id) }, body: { reason: 'Problem returned.' } }), reopen);
    assert.equal(reopen.statusCode, 200);
    const persisted = state.records.find((record) => String(record._id) === String(resolved._id));
    assert.equal(persisted.status, 'In Progress');
    assert.equal(persisted.resolutionNotes, null);
    assert.equal(persisted.resolutionHistory.length, 1);
});

test('all complaint mutations reject forged lifecycle fields and terminal-state changes', async () => {
    const studentId = oid();
    const complaint = seedComplaint({ studentId, status: 'Cancelled', overrides: { cancelledBy: oid(), cancelledAt: new Date() } });
    const { controller, state } = makeHarness({ seed: [complaint] });
    const res = response();
    await controller.start(req(actor('admin'), { params: { complaintId: String(complaint._id) }, body: { status: 'In Progress', updatedBy: oid(), createdAt: new Date() } }), res);
    assert.equal(res.statusCode, 400);
    const terminal = response();
    await controller.resolve(req(actor('warden'), { params: { complaintId: String(complaint._id) }, body: { resolutionNotes: 'No' } }), terminal);
    assert.equal(terminal.statusCode, 409);
    assert.equal(state.records[0].status, 'Cancelled');
    assert.equal(state.activities.length, 0);
});

test('internal notes remain management-only, are absent from Student views, and cannot mutate terminal complaints', async () => {
    const studentId = oid();
    const active = seedComplaint({ studentId });
    const terminal = seedComplaint({ studentId, status: 'Rejected', overrides: {
        _id: oid(), rejectionReason: 'Not eligible.', rejectedBy: oid(), rejectedAt: new Date()
    } });
    const { controller, state } = makeHarness({ seed: [active, terminal], students: [{ _id: studentId, isArchived: false, archivedAt: null }] });
    const manager = response();
    await controller.addInternalNote(req(actor('warden'), { params: { complaintId: String(active._id) }, body: { content: 'Confidential staff discussion.' } }), manager);
    assert.equal(manager.statusCode, 200);
    assert.equal(state.records[0].internalNotes[0].content, 'Confidential staff discussion.');
    assert.equal(state.activities[0].text.includes('Confidential staff discussion.'), false);
    const studentView = response();
    await controller.detail(req(actor('student', { studentId }), { params: { complaintId: String(active._id) } }), studentView);
    assert.equal(studentView.statusCode, 200);
    assert.equal(studentView.body.data.internalNotes, undefined);
    const terminalNote = response();
    await controller.addInternalNote(req(actor('admin'), { params: { complaintId: String(terminal._id) }, body: { content: 'Cannot append.' } }), terminalNote);
    assert.equal(terminalNote.statusCode, 409);
});

test('history limit conflicts and transaction-unavailable errors preserve records', async () => {
    const studentId = oid();
    const event = { fromStatus: null, toStatus: 'Submitted', actorId: oid(), actorRole: 'student', at: new Date() };
    const complaint = seedComplaint({ studentId, overrides: { statusHistory: Array(100).fill(event) } });
    const { controller, state } = makeHarness({ seed: [complaint] });
    const limited = response();
    await controller.start(req(actor('admin'), { params: { complaintId: String(complaint._id) }, body: {} }), limited);
    assert.equal(limited.statusCode, 409);
    assert.equal(state.records[0].__v, 0);
    assert.equal(state.activities.length, 0);
    const unavailable = response();
    const failedController = createComplaintController({
        Complaint: { findOne: () => makeQuery(() => complaint), findOneAndUpdate: async () => null },
        withTransaction: async () => { throw Object.assign(new Error('transaction numbers are only allowed on a replica set member or mongos'), { code: 20 }); }
    });
    await failedController.start(req(actor('admin'), { params: { complaintId: String(complaint._id) }, body: {} }), unavailable);
    assert.equal(unavailable.statusCode, 503);
    assert.equal(complaint.status, 'Submitted');
});

test('version and status compare-and-set admits one concurrent transition and rejects its stale competitor', async () => {
    const studentId = oid();
    const complaint = seedComplaint({ studentId });
    let reads = 0;
    let releaseReads;
    const rendezvous = new Promise((resolve) => { releaseReads = resolve; });
    const { controller, state } = makeHarness({
        seed: [complaint], transaction: async (work) => work({ transaction: true }),
        beforeRead: async () => { reads += 1; if (reads === 2) releaseReads(); await rendezvous; }
    });
    const makeRequest = () => {
        const res = response();
        return controller.start(req(actor('admin'), { params: { complaintId: String(complaint._id) }, body: {} }), res).then(() => res);
    };
    const results = await Promise.all([makeRequest(), makeRequest()]);
    assert.deepEqual(results.map((item) => item.statusCode).sort(), [200, 409]);
    assert.equal(state.records[0].status, 'In Progress');
    assert.equal(state.records[0].__v, 1);
    assert.equal(state.activities.length, 1);
    assert.ok(state.updateFilters.every((filter) => filter.status === 'Submitted' && filter.__v === 0));
});

test('version compare-and-set prevents concurrent assignment history loss', async () => {
    const complaint = seedComplaint({ studentId: oid() });
    const firstAssignee = { _id: oid(), role: 'admin', isActive: true };
    const secondAssignee = { _id: oid(), role: 'warden', isActive: true };
    let reads = 0;
    let releaseReads;
    const rendezvous = new Promise((resolve) => { releaseReads = resolve; });
    const { controller, state } = makeHarness({
        seed: [complaint], users: [firstAssignee, secondAssignee], transaction: async (work) => work({ transaction: true }),
        beforeRead: async (_record, filter) => {
            if (!filter._id) return;
            reads += 1; if (reads === 2) releaseReads(); await rendezvous;
        }
    });
    const submit = (assignee) => {
        const res = response();
        return controller.assign(req(actor('admin'), { params: { complaintId: String(complaint._id) }, body: { assigneeId: String(assignee._id) } }), res).then(() => res);
    };
    const results = await Promise.all([submit(firstAssignee), submit(secondAssignee)]);
    assert.deepEqual(results.map((item) => item.statusCode).sort(), [200, 409]);
    assert.equal(state.records[0].assignmentHistory.length, 1);
    assert.equal(state.records[0].__v, 1);
});

test('required Activity failures roll back complaint creation and lifecycle updates', async () => {
    const studentId = oid();
    const initial = seedComplaint({ studentId });
    const { controller, state } = makeHarness({
        seed: [initial], students: [{ _id: studentId, isArchived: false, archivedAt: null }], failActivity: true
    });
    const user = actor('student', { studentId });
    const submit = response();
    await controller.submit(req(user, { body: { subject: 'Private subject', description: 'private body', category: 'Other' } }), submit);
    assert.equal(submit.statusCode, 500);
    assert.equal(state.records.length, 1);
    const start = response();
    await controller.start(req(actor('admin'), { params: { complaintId: String(initial._id) }, body: {} }), start);
    assert.equal(start.statusCode, 500);
    assert.equal(state.records[0].status, 'Submitted');
    assert.equal(state.records[0].__v, 0);
    assert.equal(state.activities.length, 0);
    assert.equal(start.body.message.includes('private'), false);
});
