'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const { createVisitorController, escapeRegex } = require('../controllers/visitorController');
const { createVisitorRouter } = require('../routes/visitorRoutes');

const id = () => new mongoose.Types.ObjectId();
const requestQuery = (value, calls = []) => ({
    session: async (session) => { calls.push(['session', session]); return value; },
    populate(option) { calls.push(['populate', option]); return this; },
    sort(sort) { calls.push(['sort', sort]); return this; },
    skip(skip) { calls.push(['skip', skip]); return this; },
    limit(limit) { calls.push(['limit', limit]); return this; },
    lean: async () => value
});
const response = () => ({
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
});
const invoke = async (handler, req) => {
    const res = response();
    await handler(req, res);
    return res;
};
const baseRecord = (overrides = {}) => ({
    _id: id(), studentId: id(), registeredBy: id(), visitorName: 'Visitor One', visitorPhone: '+92 300 1234567',
    purpose: 'Family visit', registrationType: 'pre_registered', status: 'Pending',
    expectedArrivalAt: new Date('2027-01-02T10:00:00.000Z'), expectedDepartureAt: null,
    checkedInAt: null, checkedInBy: null, checkedOutAt: null, checkedOutBy: null,
    deniedBy: null, deniedAt: null, denialReason: null, cancelledBy: null, cancelledAt: null,
    createdAt: new Date('2027-01-01T00:00:00.000Z'), updatedAt: new Date('2027-01-01T00:00:00.000Z'),
    ...overrides
});

const makeController = (overrides = {}) => {
    const calls = [];
    const session = { marker: 'visitor-session' };
    const studentId = id();
    const actorId = id();
    const student = { _id: studentId, name: 'Host Student', isArchived: false, archivedAt: null };
    const allotment = { _id: id(), studentId, roomId: id(), bedId: id(), status: 'active', assignmentResolution: 'verified' };
    const bed = { _id: allotment.bedId, roomId: allotment.roomId, archivedAt: null };
    const room = { _id: allotment.roomId, archivedAt: null };
    let record = baseRecord({ studentId });
    let createCall;
    let updateCall;
    let activityCalls = [];
    let hostCalls = [];
    let activityError;
    let updateResult;
    let bedLockResult;
    const deps = {
        VisitorVisit: {
            create: async (documents, options) => {
                createCall = { documents, options };
                calls.push(['create', documents, options]);
                return [{ ...documents[0], _id: id(), status: 'Pending' }];
            },
            find(filter) { calls.push(['find', filter]); return requestQuery([record]); },
            findOne(filter) { calls.push(['findOne', filter]); return requestQuery(record, calls); },
            findOneAndUpdate(filter, update, options) {
                updateCall = { filter, update, options };
                calls.push(['update', filter, update, options]);
                return Promise.resolve(updateResult === undefined ? { ...record, ...update.$set } : updateResult);
            },
            countDocuments: async (filter) => { calls.push(['count', filter]); return 1; }
        },
        Student: { findById(value) { hostCalls.push(['student', value]); return requestQuery(student, calls); } },
        Allotment: { findOne(filter) { hostCalls.push(['allotment', filter]); return requestQuery(allotment, calls); } },
        Bed: {
            findOne(filter) { hostCalls.push(['bed', filter]); return requestQuery(bed, calls); },
            async findOneAndUpdate(filter, update, options) {
                calls.push(['bed-lock', filter, update, options]);
                return bedLockResult === undefined ? bed : bedLockResult;
            }
        },
        Room: { findOne(filter) { hostCalls.push(['room', filter]); return requestQuery(room, calls); } },
        async withTransaction(work) { calls.push(['transaction']); return work(session); },
        async logActivity(...args) {
            activityCalls.push(args);
            if (activityError) throw activityError;
        },
        now: () => new Date('2027-01-02T10:00:00.000Z'),
        ...overrides
    };
    const controller = createVisitorController(deps);
    return {
        controller, calls, session, studentId, actorId, student, allotment, bed, room,
        get createCall() { return createCall; }, get updateCall() { return updateCall; }, get record() { return record; },
        get activityCalls() { return activityCalls; }, set activityError(value) { activityError = value; },
        set updateResult(value) { updateResult = value; }, set record(value) { record = value; },
        set bedLockResult(value) { bedLockResult = value; },
        hostCalls
    };
};

test('Student registration derives host, registration type, and actor from the authenticated account', async () => {
    const harness = makeController();
    const res = await invoke(harness.controller.register, {
        user: { _id: harness.actorId, name: 'Host', role: 'student', studentId: harness.studentId },
        body: {
            visitorName: ' Visitor One ', visitorPhone: '+92 300 1234567', purpose: ' Family visit ',
            expectedArrivalAt: '2027-01-02T10:00:00.000Z'
        }
    });

    assert.equal(res.statusCode, 201);
    const [created] = harness.createCall.documents;
    assert.equal(String(created.studentId), String(harness.studentId));
    assert.equal(String(created.registeredBy), String(harness.actorId));
    assert.equal(created.registrationType, 'pre_registered');
    assert.equal(created.status, undefined, 'the model supplies Pending; clients cannot choose status');
    assert.equal(harness.createCall.options.session, harness.session);
    assert.deepEqual(harness.hostCalls.map(([kind]) => kind), ['student', 'allotment', 'bed', 'room']);
    const sessionCalls = harness.calls.filter(([kind]) => kind === 'session');
    assert.equal(sessionCalls.length, 4);
    assert.ok(sessionCalls.every(([, usedSession]) => usedSession === harness.session));
    assert.equal(harness.activityCalls.length, 1);
    assert.equal(harness.activityCalls[0][2].session, harness.session);
    assert.equal(harness.activityCalls[0][2].required, true);
    assert.equal(harness.activityCalls[0][2].action, 'visitor.register');
    assert.equal(res.body.data.visitorPhone, '+92 300 1234567');
});

test('eligible host lookup is bounded, search-only, canonical, and limited to eligible accommodation projections', async () => {
    const hostId = id();
    const fixture = {
        studentId: String(hostId), name: 'Host Student', registrationNumber: 'REG-2042',
        accommodation: { hostelName: 'Harbor Hostel', hostelCode: 'H01', roomNumber: 'R-204', bedLabel: 'B' }
    };
    let pipeline;
    const controller = createVisitorController({
        Student: { aggregate(value) { pipeline = value; return { exec: async () => [fixture] }; } }
    });
    const res = await invoke(controller.searchEligibleHosts, {
        user: { role: 'security_staff' }, query: { q: 'REG-2042' }
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { success: true, count: 1, data: [fixture] });
    assert.equal(pipeline.at(-2).$limit, 20);
    assert.deepEqual(pipeline[0].$match.$or, [
        { name: { $regex: 'REG-2042', $options: 'i' } },
        { registrationNumber: { $regex: 'REG-2042', $options: 'i' } }
    ]);
    assert.equal(pipeline[2].$lookup.from, 'allotments');
    assert.equal(pipeline[2].$lookup.pipeline[0].$match.assignmentResolution, 'verified');
    assert.equal(pipeline[2].$lookup.pipeline[0].$match.status, 'active');
    assert.deepEqual(Object.keys(res.body.data[0]).sort(), ['accommodation', 'name', 'registrationNumber', 'studentId']);
    assert.equal(Object.hasOwn(res.body.data[0], 'email'), false);
    assert.equal(Object.hasOwn(res.body.data[0], 'phone'), false);

    const badQuery = await invoke(controller.searchEligibleHosts, { user: { role: 'admin' }, query: { q: 'x' } });
    assert.equal(badQuery.statusCode, 400);
    assert.equal(escapeRegex('a.*[b]'), 'a\\.\\*\\[b\\]');
});

test('Student cannot override ownership or lifecycle fields and an unlinked account cannot register', async () => {
    const harness = makeController();
    const user = { _id: harness.actorId, role: 'student', studentId: harness.studentId };
    const invalid = await invoke(harness.controller.register, {
        user, body: { visitorName: 'Visitor One', purpose: 'Visit', expectedArrivalAt: '2027-01-02', status: 'Checked In' }
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(harness.calls.some(([kind]) => kind === 'transaction'), false);

    const unlinked = await invoke(harness.controller.register, {
        user: { _id: harness.actorId, role: 'student' },
        body: { visitorName: 'Visitor One', purpose: 'Visit', expectedArrivalAt: '2027-01-02' }
    });
    assert.equal(unlinked.statusCode, 409);
    assert.equal(harness.createCall, undefined);
});

test('walk-in registration is server-classified and rejects an ineligible or unresolved host', async () => {
    const harness = makeController();
    const res = await invoke(harness.controller.register, {
        user: { _id: harness.actorId, role: 'security_staff' },
        body: { studentId: String(harness.studentId), visitorName: 'Visitor One', purpose: 'Delivery' }
    });
    assert.equal(res.statusCode, 201);
    assert.equal(harness.createCall.documents[0].registrationType, 'walk_in');
    assert.equal(Object.hasOwn(harness.createCall.documents[0], 'expectedArrivalAt'), false);

    const ineligible = makeController({ Allotment: { findOne() { return requestQuery(null); } } });
    const failed = await invoke(ineligible.controller.register, {
        user: { _id: ineligible.actorId, role: 'warden' },
        body: { studentId: String(ineligible.studentId), visitorName: 'Visitor One', purpose: 'Delivery' }
    });
    assert.equal(failed.statusCode, 409);
    assert.equal(ineligible.createCall, undefined);
    assert.equal(ineligible.activityCalls.length, 0);
});

test('check-in revalidates the active verified host inside the transaction and uses conditional status update', async () => {
    const harness = makeController();
    const res = await invoke(harness.controller.checkIn, {
        user: { _id: harness.actorId, role: 'security_staff' }, params: { id: String(harness.record._id) }, body: {}
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(harness.hostCalls.map(([kind]) => kind), ['student', 'allotment', 'bed', 'room']);
    const sessionCalls = harness.calls.filter(([kind]) => kind === 'session');
    assert.equal(sessionCalls.length, 5);
    assert.ok(sessionCalls.every(([, usedSession]) => usedSession === harness.session));
    const bedLock = harness.calls.find(([kind]) => kind === 'bed-lock');
    assert.ok(bedLock, 'check-in writes an eligibility fence to the host Bed');
    assert.equal(bedLock[2].$inc.allocationVersion, 1);
    assert.equal(bedLock[3].session, harness.session);
    assert.equal(harness.updateCall.filter.status, 'Pending');
    assert.equal(harness.updateCall.options.session, harness.session);
    assert.equal(harness.updateCall.update.$set.status, 'Checked In');
    assert.equal(harness.updateCall.update.$set.checkedInAt.toISOString(), '2027-01-02T10:00:00.000Z');
    assert.equal(String(harness.updateCall.update.$set.checkedInBy), String(harness.actorId));
    assert.equal(harness.activityCalls[0][2].action, 'visitor.check_in');
});

test('a concurrent host eligibility change that defeats the Bed fence prevents check-in and Activity', async () => {
    const harness = makeController();
    harness.bedLockResult = null;
    const res = await invoke(harness.controller.checkIn, {
        user: { _id: harness.actorId, role: 'security_staff' }, params: { id: String(harness.record._id) }, body: {}
    });
    assert.equal(res.statusCode, 409);
    assert.equal(harness.calls.some(([kind]) => kind === 'update'), false);
    assert.equal(harness.activityCalls.length, 0);
});

test('check-in refuses an unresolved or expired host assignment without transitioning or logging Activity', async () => {
    const harness = makeController({ Allotment: { findOne() { return requestQuery(null); } } });
    const res = await invoke(harness.controller.checkIn, {
        user: { _id: harness.actorId, role: 'warden' }, params: { id: String(harness.record._id) }, body: {}
    });
    assert.equal(res.statusCode, 409);
    assert.equal(harness.calls.some(([kind]) => kind === 'update'), false);
    assert.equal(harness.activityCalls.length, 0);
});

test('checkout does not require current host eligibility and competing transitions return conflict', async () => {
    const harness = makeController();
    harness.record = baseRecord({ status: 'Checked In', checkedInAt: new Date('2027-01-02T10:00:00.000Z'), checkedInBy: id() });
    const res = await invoke(harness.controller.checkOut, {
        user: { _id: harness.actorId, role: 'admin' }, params: { id: String(harness.record._id) }, body: {}
    });
    assert.equal(res.statusCode, 200);
    assert.equal(harness.hostCalls.length, 0);
    assert.equal(harness.updateCall.filter.status, 'Checked In');
    assert.equal(harness.updateCall.update.$set.status, 'Checked Out');
    assert.equal(harness.activityCalls[0][2].action, 'visitor.check_out');

    const conflict = makeController();
    conflict.updateResult = null;
    const failed = await invoke(conflict.controller.checkIn, {
        user: { _id: conflict.actorId, role: 'warden' }, params: { id: String(conflict.record._id) }, body: {}
    });
    assert.equal(failed.statusCode, 409);
    assert.equal(conflict.activityCalls.length, 0);
});

test('denial requires a reason and transition endpoints reject client actor, status, and timestamp overrides', async () => {
    const harness = makeController();
    const user = { _id: harness.actorId, role: 'security_staff' };
    const idValue = String(harness.record._id);
    const noReason = await invoke(harness.controller.deny, { user, params: { id: idValue }, body: {} });
    assert.equal(noReason.statusCode, 400);
    assert.equal(harness.calls.some(([kind]) => kind === 'transaction'), false);

    const override = await invoke(harness.controller.checkIn, {
        user, params: { id: idValue }, body: { status: 'Checked In', checkedInAt: '2027-01-02', checkedInBy: idValue }
    });
    assert.equal(override.statusCode, 400);
    assert.equal(harness.calls.some(([kind]) => kind === 'transaction'), false);

    const denied = await invoke(harness.controller.deny, { user, params: { id: idValue }, body: { reason: 'Not authorized' } });
    assert.equal(denied.statusCode, 200);
    assert.equal(harness.updateCall.update.$set.denialReason, 'Not authorized');
    assert.equal(harness.updateCall.update.$set.deniedAt.toISOString(), '2027-01-02T10:00:00.000Z');
});

test('Student cancellation is owner-scoped; unrelated Student cannot read or cancel the visit', async () => {
    const otherStudent = id();
    const harness = makeController({
        VisitorVisit: {
            findOne(filter) { harnessFilter = filter; return requestQuery(null); }
        }
    });
    let harnessFilter;
    const req = { user: { _id: id(), role: 'student', studentId: otherStudent }, params: { id: String(harness.record._id) }, body: {} };
    const detail = await invoke(harness.controller.detail, req);
    assert.equal(detail.statusCode, 404);
    assert.equal(Object.hasOwn(detail.body, 'data'), false);
    assert.equal(String(harnessFilter.studentId), String(otherStudent));
    const cancelled = await invoke(harness.controller.cancel, req);
    assert.equal(cancelled.statusCode, 404);
    assert.equal(String(harnessFilter.studentId), String(otherStudent));
    assert.equal(harness.activityCalls.length, 0);
});

test('Student can read their own visit history and cancel their own Pending visit', async () => {
    const harness = makeController();
    harness.record = baseRecord({ studentId: harness.studentId });
    const user = { _id: harness.actorId, role: 'student', studentId: harness.studentId };
    let historyFilter;
    harness.controller = createVisitorController({
        VisitorVisit: {
            find(filter) { historyFilter = filter; return requestQuery([harness.record]); },
            findOne(filter) { return requestQuery({ ...harness.record, ...filter }); },
            findOneAndUpdate(filter, update) {
                harnessUpdate = { filter, update };
                return Promise.resolve({ ...harness.record, ...update.$set });
            }
        },
        withTransaction: async (work) => work(harness.session),
        logActivity: async (...args) => { activityArgs = args; }
    });
    let harnessUpdate;
    let activityArgs;
    const history = await invoke(harness.controller.listOwn, { user });
    assert.equal(history.statusCode, 200);
    assert.equal(String(historyFilter.studentId), String(harness.studentId));
    assert.equal(history.body.data[0].visitorPhone, '+92 300 1234567');

    const cancelled = await invoke(harness.controller.cancel, {
        user, params: { id: String(harness.record._id) }, body: {}
    });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(String(harnessUpdate.filter.studentId), String(harness.studentId));
    assert.equal(harnessUpdate.update.$set.status, 'Cancelled');
    assert.equal(activityArgs[2].action, 'visitor.cancel');
    assert.equal(activityArgs[2].actor, user);
});

test('Admin and Warden may cancel a Pending visit while other roles cannot', async () => {
    for (const role of ['admin', 'warden']) {
        const harness = makeController();
        const res = await invoke(harness.controller.cancel, {
            user: { _id: harness.actorId, role }, params: { id: String(harness.record._id) }, body: {}
        });
        assert.equal(res.statusCode, 200, role);
        assert.equal(harness.updateCall.update.$set.status, 'Cancelled');
    }
});

test('queue pagination, filters, and role projections are bounded and hide phone from Office Staff', async () => {
    const office = makeController();
    let requestedFilter;
    office.controller = createVisitorController({
        VisitorVisit: {
            find(filter) { requestedFilter = filter; return requestQuery([baseRecord()]); },
            countDocuments: async () => 12
        },
        withTransaction: async (work) => work(office.session)
    });
    const officeRes = await invoke(office.controller.list, {
        user: { _id: office.actorId, role: 'office_staff' },
        query: { page: '2', limit: '5', status: 'Pending', studentId: String(office.studentId), from: '2027-01-01' }
    });
    assert.equal(officeRes.statusCode, 200);
    assert.equal(officeRes.body.total, 12);
    assert.equal(requestedFilter.status, 'Pending');
    assert.deepEqual(requestedFilter.expectedArrivalAt, { $gte: new Date('2027-01-01') });
    assert.equal(Object.hasOwn(officeRes.body.data[0], 'visitorPhone'), false);
    assert.equal(Object.hasOwn(officeRes.body.data[0], 'registeredBy'), false);

    const security = makeController();
    security.controller = createVisitorController({
        VisitorVisit: {
            find(filter) { requestedFilter = filter; return requestQuery([baseRecord()]); },
            countDocuments: async () => 1
        }
    });
    const securityRes = await invoke(security.controller.list, { user: { role: 'security_staff' }, query: {} });
    assert.deepEqual(requestedFilter.status, { $in: ['Pending', 'Checked In'] });
    assert.equal(securityRes.body.data[0].visitorPhone, '+92 300 1234567');
    assert.equal(Object.hasOwn(securityRes.body.data[0], 'registeredBy'), false);
    const badPage = await invoke(security.controller.list, { user: { role: 'security_staff' }, query: { limit: '101' } });
    assert.equal(badPage.statusCode, 400);
    const badFilter = await invoke(security.controller.list, { user: { role: 'security_staff' }, query: { status: 'Denied' } });
    assert.equal(badFilter.statusCode, 403);
});

test('authorized queues include only the host Student name and registration number', async () => {
    const host = {
        _id: id(), name: 'Host Student', registrationNumber: 'REG-2042',
        email: 'private@example.test', phone: 'private-phone', department: 'private-department'
    };
    const record = baseRecord({ studentId: host });
    for (const role of ['admin', 'warden', 'office_staff', 'security_staff']) {
        const calls = [];
        const controller = createVisitorController({
            VisitorVisit: {
                find() { return requestQuery([record], calls); },
                countDocuments: async () => 1
            }
        });
        const response = await invoke(controller.list, { user: { role }, query: {} });
        assert.equal(response.statusCode, 200, role);
        assert.deepEqual(calls.find(([kind]) => kind === 'populate')[1], {
            path: 'studentId', select: 'name registrationNumber'
        }, role);
        const queueRecord = response.body.data[0];
        assert.equal(String(queueRecord.studentId), String(host._id));
        assert.deepEqual(queueRecord.hostStudent, { name: host.name, registrationNumber: host.registrationNumber });
        assert.equal(JSON.stringify(queueRecord).includes(host.email), false, role);
        assert.equal(JSON.stringify(queueRecord).includes(host.phone), false, role);
        assert.equal(JSON.stringify(queueRecord).includes(host.department), false, role);
        if (role === 'office_staff') assert.equal(Object.hasOwn(queueRecord, 'visitorPhone'), false);
    }
});

test('required Activity failure aborts visitor creation and transition transactions', async () => {
    const persisted = [];
    const harness = makeController({
        VisitorVisit: {
            async create(documents) { persisted.push(documents[0]); return [{ ...documents[0], _id: id(), status: 'Pending' }]; },
            findOne() { return requestQuery(baseRecord()); },
            async findOneAndUpdate(_filter, update) { persisted.push(update.$set); return { ...baseRecord(), ...update.$set }; }
        },
        async withTransaction(work) {
            const start = persisted.length;
            try { return await work(harnessSession); }
            catch (error) { persisted.splice(start); throw error; }
        }
    });
    const harnessSession = harness.session;
    harness.activityError = new Error('private activity failure');
    const create = await invoke(harness.controller.register, {
        user: { _id: harness.actorId, role: 'admin' },
        body: { studentId: String(harness.studentId), visitorName: 'Visitor One', purpose: 'Delivery' }
    });
    assert.equal(create.statusCode, 500);
    assert.equal(JSON.stringify(create.body).includes('private activity failure'), false);
    assert.equal(persisted.length, 0);

    const transition = await invoke(harness.controller.deny, {
        user: { _id: harness.actorId, role: 'admin' }, params: { id: String(id()) }, body: { reason: 'No authorization' }
    });
    assert.equal(transition.statusCode, 500);
    assert.equal(persisted.length, 0);
});

test('visitor routes enforce the approved role matrix and authenticate every operation', async (t) => {
    const app = express();
    app.use(express.json());
    const controller = Object.fromEntries(['register', 'listOwn', 'searchEligibleHosts', 'list', 'detail', 'checkIn', 'checkOut', 'deny', 'cancel'].map((name) => [
        name, (_req, res) => res.status(200).json({ success: true, operation: name })
    ]));
    app.use('/api/visitors', createVisitorRouter({
        controller,
        authenticate: (req, res, next) => {
            const role = req.get('x-test-role');
            if (!role) return res.status(401).json({ success: false });
            req.user = { role, _id: id(), studentId: id() };
            return next();
        },
        roleGuard: (...roles) => (req, res, next) => roles.includes(req.user.role)
            ? next() : res.status(403).json({ success: false })
    }));
    const server = await new Promise((resolve, reject) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        listening.once('error', reject);
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const call = (role, path, method = 'GET') => fetch(`http://127.0.0.1:${server.address().port}/api/visitors${path}`, {
        method, headers: { ...(role ? { 'x-test-role': role } : {}), 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}'
    });

    assert.equal((await call(null, '/')).status, 401);
    assert.equal((await call(null, '/eligible-hosts?q=host')).status, 401);
    assert.equal((await call('staff', '/', 'POST')).status, 403);
    assert.equal((await call('staff', '/eligible-hosts?q=host')).status, 403);
    assert.equal((await call('university_management', '/')).status, 403);
    assert.equal((await call('university_management', '/eligible-hosts?q=host')).status, 403);
    assert.equal((await call('student', '/', 'POST')).status, 200);
    assert.equal((await call('student', '/me')).status, 200);
    assert.equal((await call('student', '/', 'GET')).status, 403);
    assert.equal((await call('student', '/eligible-hosts?q=host')).status, 403);
    const adminSearch = await call('admin', '/eligible-hosts?q=host');
    assert.equal(adminSearch.status, 200);
    assert.equal((await adminSearch.json()).operation, 'searchEligibleHosts');
    const wardenSearch = await call('warden', '/eligible-hosts?q=host');
    assert.equal(wardenSearch.status, 200);
    assert.equal((await wardenSearch.json()).operation, 'searchEligibleHosts');
    const securitySearch = await call('security_staff', '/eligible-hosts?q=host');
    assert.equal(securitySearch.status, 200);
    assert.equal((await securitySearch.json()).operation, 'searchEligibleHosts');
    assert.equal((await call('security_staff', '/', 'GET')).status, 200);
    assert.equal((await call('security_staff', '/abc/check-in', 'POST')).status, 200);
    assert.equal((await call('security_staff', '/abc/cancel', 'POST')).status, 403);
    assert.equal((await call('office_staff', '/', 'GET')).status, 200);
    assert.equal((await call('office_staff', '/abc/deny', 'POST')).status, 403);
    assert.equal((await call('warden', '/abc/check-out', 'POST')).status, 200);
});
