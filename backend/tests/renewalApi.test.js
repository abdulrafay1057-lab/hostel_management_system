'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const express = require('express');
const { createRenewalController } = require('../controllers/renewalController');
const { createRenewalRouter } = require('../routes/renewalRoutes');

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
    }
    return same(actual, value);
});
const query = (value) => {
    const q = {
        session: () => q, sort: () => q, limit: () => q, skip: () => q, lean: () => q,
        then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); }
    };
    return q;
};

const fixture = ({ activityFailure = false, activeSession = true } = {}) => {
    const student = { _id: oid(), isArchived: false };
    const allotment = {
        _id: oid(), studentId: student._id, status: 'active', assignmentResolution: 'verified',
        roomId: oid(), bedId: oid()
    };
    const state = { students: [student], allotments: [allotment], requests: [], activities: [], academicSession: activeSession ? { _id: oid(), name: 'Fall 2026', status: 'Active', submissionFence: 0 } : null };
    const Student = { findById: (id) => query(state.students.find((item) => same(item._id, id)) || null) };
    const Allotment = {
        findOne: (filter) => query(state.allotments.find((item) => matches(item, filter)) || null),
        findOneAndUpdate: async (filter, update) => {
            const record = state.allotments.find((item) => matches(item, filter));
            if (!record) return null;
            Object.assign(record, update.$set);
            return { ...record };
        }
    };
    const Request = {
        exists: (filter) => query(state.requests.some((item) => matches(item, filter)) ? { _id: oid() } : null),
        create: async (records) => {
            if (state.requests.some((item) => same(item.studentId, records[0].studentId) && item.status === 'Pending')) {
                const error = new Error('duplicate'); error.code = 11000; throw error;
            }
            const record = { _id: oid(), ...records[0], status: 'Pending', createdAt: new Date(), updatedAt: new Date() };
            state.requests.push(record);
            return [record];
        },
        find: (filter) => query(state.requests.filter((item) => matches(item, filter))),
        countDocuments: async (filter) => state.requests.filter((item) => matches(item, filter)).length,
        findOne: (filter) => query(state.requests.find((item) => matches(item, filter)) || null),
        findOneAndUpdate: async (filter, update) => {
            const record = state.requests.find((item) => matches(item, filter));
            if (!record) return null;
            Object.assign(record, update.$set, { updatedAt: new Date() });
            return { ...record };
        }
    };
    const AcademicSession = {
        findOneAndUpdate: async (filter, update) => {
            if (filter.status !== 'Active' || state.academicSession?.status !== 'Active') return null;
            state.academicSession.submissionFence += update.$inc.submissionFence;
            return state.academicSession;
        }
    };
    let failActivity = activityFailure;
    const logActivity = async (text, tone, options) => {
        assert.ok(options.session, 'activity write receives the transaction session');
        assert.equal(options.required, true);
        if (failActivity) throw new Error('activity failure');
        state.activities.push({ text, tone, ...options });
    };
    const withTransaction = async (work) => {
        const before = clone(state);
        try { return await work({ transaction: true }); }
        catch (error) { Object.assign(state, before); throw error; }
    };
    const controller = createRenewalController({ RenewalRequest: Request, Allotment, Student, AcademicSession, logActivity, withTransaction });
    const invoke = async (handler, user, body = {}, params = {}, queryParams = {}) => {
        const res = {
            statusCode: 200, payload: undefined,
            status(code) { this.statusCode = code; return this; },
            json(payload) { this.payload = payload; return this; }
        };
        await handler({ user, body, params, query: queryParams }, res);
        return res;
    };
    return { state, student, allotment, controller, invoke, setActivityFailure: (value) => { failActivity = value; } };
};

test('renewal API submission derives identity and allotment from the authenticated Student', async () => {
    const f = fixture();
    const studentActor = { _id: oid(), role: 'student', studentId: f.student._id };
    const forged = await f.invoke(f.controller.submit, studentActor, {
        requestedSession: 'Spring 2027', proposedAccommodationEndDate: '2027-06-30', studentId: String(oid())
    });
    assert.equal(forged.statusCode, 400);
    assert.equal(f.state.requests.length, 0);
    const created = await f.invoke(f.controller.submit, studentActor, {
        requestedSession: ' Spring 2027 ', proposedAccommodationEndDate: '2027-06-30'
    });
    assert.equal(created.statusCode, 201);
    assert.equal(String(created.payload.data.studentId), String(f.student._id));
    assert.equal(String(created.payload.data.allotmentId), String(f.allotment._id));
    assert.equal(String(created.payload.data.academicSessionId), String(f.state.academicSession._id));
    assert.equal(created.payload.data.requestedSession, 'Spring 2027');
    assert.equal(f.state.academicSession.submissionFence, 1);
    assert.equal(f.state.activities[0].action, 'renewal.submit');
});

test('renewal API scopes Student history and detail while operational roles may list', async () => {
    const f = fixture();
    const own = { _id: oid(), studentId: f.student._id, allotmentId: f.allotment._id, requestedSession: 'Fall 2027', proposedAccommodationEndDate: new Date('2027-12-31'), status: 'Pending' };
    const other = { ...own, _id: oid(), studentId: oid() };
    f.state.requests.push(own, other);
    const studentActor = { _id: oid(), role: 'student', studentId: f.student._id };
    const history = await f.invoke(f.controller.listOwn, studentActor);
    assert.equal(history.payload.count, 1);
    assert.equal(String(history.payload.data[0].studentId), String(f.student._id));
    const deniedDetail = await f.invoke(f.controller.detail, studentActor, {}, { renewalId: String(other._id) });
    assert.equal(deniedDetail.statusCode, 404);
    const staffList = await f.invoke(f.controller.list, { _id: oid(), role: 'office_staff' });
    assert.equal(staffList.statusCode, 200);
    const studentList = await f.invoke(f.controller.list, studentActor);
    assert.equal(studentList.statusCode, 403);
});

test('renewal submission requires the Active session and rejects client-supplied session references', async () => {
    const absent = fixture({ activeSession: false });
    const noActive = await absent.invoke(absent.controller.submit, { _id: oid(), role: 'student', studentId: absent.student._id }, {
        requestedSession: 'Spring 2027', proposedAccommodationEndDate: '2027-06-30'
    });
    assert.equal(noActive.statusCode, 409);
    assert.match(noActive.payload.message, /No Active academic session/);

    const active = fixture();
    const forged = await active.invoke(active.controller.submit, { _id: oid(), role: 'student', studentId: active.student._id }, {
        requestedSession: 'Spring 2027', proposedAccommodationEndDate: '2027-06-30', academicSessionId: String(oid())
    });
    assert.equal(forged.statusCode, 400);
    assert.equal(active.state.academicSession.submissionFence, 0);
});

test('renewal HTTP routes enforce the Admin, Warden, Office Staff, and Student role matrix', async () => {
    const f = fixture();
    const router = createRenewalRouter({
        controller: f.controller,
        authenticate: (req, _res, next) => {
            const role = req.get('x-test-role');
            if (role) req.user = { _id: oid(), role, studentId: role === 'student' ? f.student._id : undefined };
            next();
        }
    });
    const app = express();
    app.use(express.json());
    app.use('/api/renewals', router);
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve) => server.once('listening', resolve));
        const root = `http://127.0.0.1:${server.address().port}/api/renewals`;
        const call = (role) => fetch(root, { headers: role ? { 'x-test-role': role } : {} });
        assert.equal((await call()).status, 401);
        assert.equal((await call('student')).status, 403);
        assert.equal((await call('office_staff')).status, 200);
        assert.equal((await call('warden')).status, 200);
        assert.equal((await call('staff')).status, 403);
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
});

test('renewal decisions enforce role and reason, and approval extends the same active Bed', async () => {
    const f = fixture();
    const created = await f.invoke(f.controller.submit, { _id: oid(), role: 'student', studentId: f.student._id }, {
        requestedSession: 'Spring 2027', proposedAccommodationEndDate: '2027-06-30'
    });
    const requestId = String(created.payload.data._id);
    const office = await f.invoke(f.controller.approve, { _id: oid(), role: 'office_staff' }, {}, { renewalId: requestId });
    assert.equal(office.statusCode, 403);
    const admin = { _id: oid(), role: 'admin' };
    const beforeBed = f.allotment.bedId;
    const approved = await f.invoke(f.controller.approve, admin, {}, { renewalId: requestId });
    assert.equal(approved.statusCode, 200);
    assert.equal(approved.payload.data.status, 'Approved');
    assert.equal(String(f.state.allotments[0].academicSessionId), String(f.state.academicSession._id));
    assert.equal(String(f.state.allotments[0].bedId), String(beforeBed));
    assert.equal(f.state.allotments[0].accommodationEndDate.toISOString(), '2027-06-30T00:00:00.000Z');
    assert.equal(f.state.activities.at(-1).action, 'renewal.approve');
});

test('renewal rejection requires reason, duplicate pending is conflict, and cancellation is owner-only', async () => {
    const f = fixture();
    const studentActor = { _id: oid(), role: 'student', studentId: f.student._id };
    const created = await f.invoke(f.controller.submit, studentActor, { requestedSession: 'Fall 2027', proposedAccommodationEndDate: '2027-12-31' });
    const renewalId = String(created.payload.data._id);
    const duplicate = await f.invoke(f.controller.submit, studentActor, { requestedSession: 'Spring 2028', proposedAccommodationEndDate: '2028-06-30' });
    assert.equal(duplicate.statusCode, 409);
    const noReason = await f.invoke(f.controller.reject, { _id: oid(), role: 'admin' }, {}, { renewalId });
    assert.equal(noReason.statusCode, 400);
    const otherStudent = await f.invoke(f.controller.cancel, { _id: oid(), role: 'student', studentId: oid() }, {}, { renewalId });
    assert.equal(otherStudent.statusCode, 404);
    const cancelled = await f.invoke(f.controller.cancel, studentActor, {}, { renewalId });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.payload.data.status, 'Cancelled');
});

test('required renewal Activity failure rolls back request transition and allotment extension', async () => {
    const f = fixture();
    const studentActor = { _id: oid(), role: 'student', studentId: f.student._id };
    const created = await f.invoke(f.controller.submit, studentActor, { requestedSession: 'Spring 2027', proposedAccommodationEndDate: '2027-06-30' });
    const requestId = String(created.payload.data._id);
    f.setActivityFailure(true);
    const failed = await f.invoke(f.controller.approve, { _id: oid(), role: 'warden' }, {}, { renewalId: requestId });
    assert.equal(failed.statusCode, 500);
    assert.equal(f.state.requests[0].status, 'Pending');
    assert.equal(f.state.allotments[0].accommodationEndDate, undefined);
    assert.equal(f.state.academicSession.submissionFence, 1, 'failed decision rolls back only its own transaction and preserves the committed submission fence');
});

test('renewal approval cannot shorten an existing accommodation period', async () => {
    const f = fixture();
    f.allotment.accommodationEndDate = new Date('2028-06-30T00:00:00.000Z');
    const studentActor = { _id: oid(), role: 'student', studentId: f.student._id };
    const created = await f.invoke(f.controller.submit, studentActor, { requestedSession: 'Spring 2027', proposedAccommodationEndDate: '2027-06-30' });
    const response = await f.invoke(f.controller.approve, { _id: oid(), role: 'admin' }, {}, { renewalId: String(created.payload.data._id) });
    assert.equal(response.statusCode, 409);
    assert.equal(f.state.requests[0].status, 'Pending');
    assert.equal(f.state.allotments[0].accommodationEndDate.toISOString(), '2028-06-30T00:00:00.000Z');
});
