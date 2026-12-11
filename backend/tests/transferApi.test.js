'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const express = require('express');
const { createTransferController } = require('../controllers/transferController');
const { createTransferRouter } = require('../routes/transferRoutes');

const oid = () => new mongoose.Types.ObjectId();
const same = (a, b) => String(a) === String(b);
const clone = (value) => {
    if (value instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(String(value));
    if (value instanceof Date) return new Date(value);
    if (Array.isArray(value)) return value.map(clone);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clone(entry)]));
    return value;
};
const matches = (record, filter = {}) => Object.entries(filter).every(([key, value]) => {
    const actual = record?.[key];
    if (value && typeof value === 'object' && !(value instanceof mongoose.Types.ObjectId)) {
        if ('$exists' in value) return (actual !== undefined) === value.$exists;
        if ('$in' in value) return value.$in.some((entry) => same(actual, entry));
        if ('$ne' in value) return !same(actual, value.$ne);
    }
    return same(actual, value);
});
const query = (resolve) => {
    const q = {
        session: () => q, sort: () => q, limit: () => q, skip: () => q, lean: () => q, select: () => q,
        then(resolveResult, reject) { return Promise.resolve().then(resolve).then(resolveResult, reject); }
    };
    return q;
};

const makeFixture = ({ failActivity = false } = {}) => {
    let shouldFailActivity = failActivity;
    const actor = { _id: oid(), role: 'student', studentId: oid() };
    const student = { _id: actor.studentId, isArchived: false, name: 'Transfer Student', roomNumber: '101', save: async () => {} };
    const hostel = { _id: oid(), status: 'Active', archivedAt: null, name: 'Fixture Hostel' };
    const sourceRoom = { _id: oid(), hostelId: hostel._id, number: '101', capacity: 2, occupied: 1, unavailable: 0, status: 'Available', archivedAt: null };
    const destinationRoom = { _id: oid(), hostelId: hostel._id, number: '202', capacity: 2, occupied: 0, unavailable: 0, status: 'Available', archivedAt: null };
    const sourceBed = { _id: oid(), roomId: sourceRoom._id, operationalState: 'Occupied', archivedAt: null, label: 'A' };
    const destinationBed = { _id: oid(), roomId: destinationRoom._id, operationalState: 'Available', archivedAt: null, label: 'A' };
    const allotment = {
        _id: oid(), studentId: student._id, roomId: sourceRoom._id, bedId: sourceBed._id,
        status: 'active', assignmentResolution: 'verified', academicSession: 'Fall 2026',
        academicSessionId: oid(),
        accommodationEndDate: new Date('2027-06-30T00:00:00Z')
    };
    const state = { students: [student], hostels: [hostel], rooms: [sourceRoom, destinationRoom], beds: [sourceBed, destinationBed], allotments: [allotment], requests: [], activities: [] };
    const findById = (items, id) => items.find((item) => same(item._id, id)) || null;
    const Student = { findById: (id) => query(() => findById(state.students, id)) };
    const Allotment = {
        findOne: (filter) => query(() => state.allotments.find((item) => matches(item, filter)) || null),
        exists: (filter) => query(() => state.allotments.some((item) => matches(item, filter)) ? { _id: oid() } : null),
        find: (filter) => query(() => state.allotments.filter((item) => matches(item, filter))),
        countDocuments: async (filter) => state.allotments.filter((item) => matches(item, filter)).length
    };
    const Bed = { findOne: (filter) => query(() => state.beds.find((item) => matches(item, filter)) || null) };
    const Room = {
        findOne: (filter) => query(() => state.rooms.find((item) => matches(item, filter)) || null),
        find: (filter) => query(() => state.rooms.filter((item) => !filter.hostelId?.$in || filter.hostelId.$in.some((id) => same(id, item.hostelId))))
    };
    const Hostel = { findOne: (filter) => query(() => state.hostels.find((item) => matches(item, filter)) || null),
        find: () => query(() => state.hostels) };
    const bedFilterMatch = (bed, filter) => Object.entries(filter).every(([key, value]) => {
        if (key === 'roomId' && value?.$in) return value.$in.some((id) => same(id, bed.roomId));
        return matches(bed, { [key]: value });
    });
    Bed.find = (filter) => {
        let selected = state.beds.filter((bed) => bedFilterMatch(bed, filter));
        const q = query(() => selected);
        q.sort = () => q;
        q.limit = (n) => { selected = selected.slice(0, n); return q; };
        return q;
    };
    const Request = {
        exists: (filter) => query(() => state.requests.some((item) => matches(item, filter)) ? { _id: oid() } : null),
        create: async (documents, options) => {
            assert.ok(options.session, 'request creation uses the transaction session');
            const record = { _id: oid(), ...documents[0], status: 'Pending', createdAt: new Date(), updatedAt: new Date() };
            state.requests.push(record);
            return [record];
        },
        find: (filter) => query(() => state.requests.filter((item) => matches(item, filter))),
        countDocuments: async (filter) => state.requests.filter((item) => matches(item, filter)).length,
        findOne: (filter) => query(() => state.requests.find((item) => matches(item, filter)) || null),
        findOneAndUpdate: (filter, update) => query(() => {
            const record = state.requests.find((item) => matches(item, filter));
            if (!record) return null;
            Object.assign(record, update.$set, { updatedAt: new Date() });
            return { ...record };
        })
    };
    const calls = { transfers: [] };
    const transferStudentAllotment = async (args) => {
        calls.transfers.push(args);
        assert.ok(args.session, 'canonical transfer uses the same transaction session');
        const current = state.allotments.find((item) => same(item._id, args.expectedSourceAllotmentId) && item.status === 'active');
        if (!current) throw Object.assign(new Error('stale source'), { status: 409 });
        current.status = 'transferred';
        state.allotments.push({ _id: oid(), studentId: current.studentId, roomId: args.roomId, bedId: args.bedId,
            status: 'active', assignmentResolution: 'verified', accommodationEndDate: args.accommodationEndDate,
            academicSession: args.academicSession, academicSessionId: args.academicSessionId });
        return { allotment: state.allotments.at(-1) };
    };
    const logActivity = async (description, tone, options) => {
        assert.ok(options.session, 'Activity is part of the transaction');
        assert.equal(options.required, true);
        if (shouldFailActivity) throw new Error('controlled Activity failure');
        state.activities.push({ description, tone, ...options });
    };
    const withTransaction = async (work) => {
        const before = clone(state);
        const session = { withTransaction() {} };
        try { return await work(session); }
        catch (error) {
            for (const key of Object.keys(state)) state[key] = before[key];
            throw error;
        }
    };
    const controller = require('../controllers/transferController').createTransferController({
        TransferRequest: Request, Allotment, Student, Bed, Room, Hostel,
        logActivity, withTransaction, transferStudentAllotment
    });
    const invoke = async (handler, user, body = {}, params = {}, queryParams = {}) => {
        const response = { statusCode: 200, payload: undefined, status(code) { this.statusCode = code; return this; }, json(value) { this.payload = value; return this; } };
        await handler({ user, body, params, query: queryParams }, response);
        return response;
    };
    return { actor, student, sourceRoom, destinationRoom, sourceBed, destinationBed, allotment, state, calls, controller, invoke,
        setActivityFailure: (value) => { shouldFailActivity = value; } };
};

test('transfer submission uses authenticated ownership and only the requested canonical destination Bed', async () => {
    const f = makeFixture();
    const forged = await f.invoke(f.controller.submit, f.actor, { destinationBedId: String(f.destinationBed._id), studentId: String(oid()) });
    assert.equal(forged.statusCode, 400);
    assert.equal(f.state.requests.length, 0);
    const submitted = await f.invoke(f.controller.submit, f.actor, { destinationBedId: String(f.destinationBed._id) });
    assert.equal(submitted.statusCode, 201);
    assert.equal(String(submitted.payload.data.studentId), String(f.student._id));
    assert.equal(String(submitted.payload.data.sourceAllotmentId), String(f.allotment._id));
    assert.equal(String(submitted.payload.data.destinationBedId), String(f.destinationBed._id));
    assert.equal(f.state.activities[0].action, 'transfer.submit');
    assert.deepEqual(Object.keys(submitted.payload.data).sort(), [
        '_id', 'cancelledAt', 'cancelledBy', 'createdAt', 'decidedAt', 'decidedBy', 'decisionReason',
        'destinationBedId', 'sourceAllotmentId', 'status', 'studentId', 'updatedAt'
    ].sort());
});

test('transfer approval uses one transaction for atomic transfer, preserved accommodation/session, and Activity', async () => {
    const f = makeFixture();
    const submitted = await f.invoke(f.controller.submit, f.actor, { destinationBedId: String(f.destinationBed._id) });
    const transferId = String(submitted.payload.data._id);
    const approved = await f.invoke(f.controller.approve, { _id: oid(), role: 'warden' }, {}, { transferId });
    assert.equal(approved.statusCode, 200);
    assert.equal(approved.payload.data.status, 'Approved');
    assert.equal(f.state.allotments[0].status, 'transferred');
    assert.equal(f.state.allotments.filter((item) => item.status === 'active').length, 1);
    assert.equal(f.state.allotments[1].accommodationEndDate.toISOString(), '2027-06-30T00:00:00.000Z');
    assert.equal(f.state.allotments[1].academicSession, 'Fall 2026');
    assert.equal(String(f.state.allotments[1].academicSessionId), String(f.allotment.academicSessionId));
    assert.equal(String(f.calls.transfers[0].academicSessionId), String(f.allotment.academicSessionId));
    assert.equal(f.calls.transfers.length, 1);
    assert.equal(String(f.calls.transfers[0].expectedSourceAllotmentId), String(f.allotment._id));
    assert.equal(f.calls.transfers[0].session, f.state.activities.at(-1).session);
    assert.equal(f.state.activities.at(-1).action, 'transfer.approve');
});

test('failed required approval Activity rolls back request and allotment transfer state', async () => {
    const f = makeFixture();
    const submitted = await f.invoke(f.controller.submit, f.actor, { destinationBedId: String(f.destinationBed._id) });
    // Allow submit Activity, then fail the decision event.
    f.setActivityFailure(true);
    const controller = f.controller;
    const transferId = String(submitted.payload.data._id);
    const failed = await f.invoke(controller.approve, { _id: oid(), role: 'admin' }, {}, { transferId });
    assert.equal(failed.statusCode, 500);
    assert.equal(f.state.requests[0].status, 'Pending');
    assert.equal(f.state.allotments[0].status, 'active');
    assert.equal(f.state.allotments.length, 1);
    assert.equal(f.state.activities.length, 1);
});

test('destination, source, and transition conflicts are rejected without success responses', async () => {
    const f = makeFixture();
    const sameBed = await f.invoke(f.controller.submit, f.actor, { destinationBedId: String(f.sourceBed._id) });
    assert.equal(sameBed.statusCode, 400);
    f.state.beds.find((item) => same(item._id, f.destinationBed._id)).operationalState = 'Maintenance';
    const unavailable = await f.invoke(f.controller.submit, f.actor, { destinationBedId: String(f.destinationBed._id) });
    assert.equal(unavailable.statusCode, 409);
    f.state.beds.find((item) => same(item._id, f.destinationBed._id)).operationalState = 'Available';
    const submitted = await f.invoke(f.controller.submit, f.actor, { destinationBedId: String(f.destinationBed._id) });
    const id = String(submitted.payload.data._id);
    f.state.allotments.find((item) => same(item._id, f.allotment._id)).status = 'transferred';
    const stale = await f.invoke(f.controller.approve, { _id: oid(), role: 'admin' }, {}, { transferId: id });
    assert.equal(stale.statusCode, 409);
    assert.equal(f.state.requests[0].status, 'Pending');
});

test('transfer listing is role-scoped and Student detail/history remain owner-only', async () => {
    const f = makeFixture();
    const created = await f.invoke(f.controller.submit, f.actor, { destinationBedId: String(f.destinationBed._id) });
    const transferId = String(created.payload.data._id);
    assert.equal((await f.invoke(f.controller.list, { role: 'office_staff' })).statusCode, 200);
    assert.equal((await f.invoke(f.controller.list, { role: 'student', studentId: f.student._id })).statusCode, 403);
    assert.equal((await f.invoke(f.controller.listOwn, f.actor)).payload.count, 1);
    assert.equal((await f.invoke(f.controller.detail, f.actor, {}, { transferId })).statusCode, 200);
    assert.equal((await f.invoke(f.controller.detail, { role: 'student', studentId: oid() }, {}, { transferId })).statusCode, 404);
});

test('transfer cancellation is owner-only while Pending and rejection requires a reason', async () => {
    const f = makeFixture();
    const submitted = await f.invoke(f.controller.submit, f.actor, { destinationBedId: String(f.destinationBed._id) });
    const transferId = String(submitted.payload.data._id);
    assert.equal((await f.invoke(f.controller.reject, { _id: oid(), role: 'warden' }, {}, { transferId })).statusCode, 400);
    assert.equal(f.state.requests[0].status, 'Pending');
    const rejected = await f.invoke(f.controller.reject, { _id: oid(), role: 'warden' }, { reason: 'Destination does not meet eligibility.' }, { transferId });
    assert.equal(rejected.statusCode, 200);
    assert.equal(rejected.payload.data.decisionReason, 'Destination does not meet eligibility.');

    const next = await f.invoke(f.controller.submit, f.actor, { destinationBedId: String(f.destinationBed._id) });
    assert.equal(next.statusCode, 201, 'a new request is permitted once the prior request is no longer Pending');
    const nextId = String(next.payload.data._id);
    const other = await f.invoke(f.controller.cancel, { _id: oid(), role: 'student', studentId: oid() }, {}, { transferId: nextId });
    assert.equal(other.statusCode, 404);
    const cancelled = await f.invoke(f.controller.cancel, f.actor, {}, { transferId: nextId });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.payload.data.status, 'Cancelled');
    assert.equal(f.state.activities.filter((event) => event.action === 'transfer.cancel').length, 1);
    assert.equal(f.state.activities.filter((event) => event.action === 'transfer.reject').length, 1);
});

test('transfer routes require authentication and separate operational viewing from decision rights', async () => {
    const f = makeFixture();
    const router = createTransferRouter({
        controller: f.controller,
        authenticate: (req, _res, next) => {
            const role = req.get('x-test-role');
            if (role) req.user = { _id: oid(), role, studentId: role === 'student' ? f.student._id : undefined };
            next();
        }
    });
    const app = express();
    app.use(express.json());
    app.use('/api/transfers', router);
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve) => server.once('listening', resolve));
        const root = `http://127.0.0.1:${server.address().port}/api/transfers`;
        const call = (path, role, method = 'GET') => fetch(`${root}${path}`, { method, headers: role ? { 'x-test-role': role } : {} });
        assert.equal((await call('/', null)).status, 401);
        assert.equal((await call('/', 'office_staff')).status, 200);
        assert.equal((await call('/', 'staff')).status, 403);
        assert.equal((await call('/available-beds', 'student')).status, 200);
        assert.equal((await call('/available-beds', 'office_staff')).status, 403);
        assert.equal((await call('/000000000000000000000000/approve', 'office_staff', 'POST')).status, 403);
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
});
