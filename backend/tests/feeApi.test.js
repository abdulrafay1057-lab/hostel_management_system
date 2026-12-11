'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const { createFeeController } = require('../controllers/feeController');
const { createFeeRouter } = require('../routes/feeRoutes');

const oid = () => new mongoose.Types.ObjectId();
const same = (a, b) => String(a) === String(b);
const copy = (value) => {
    if (value instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(String(value));
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(copy);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, copy(entry)]));
    return value;
};
const query = (resolver) => {
    const q = {
        session: () => q, select: () => q, sort: () => q, skip: () => q, limit: () => q, lean: () => q,
        then(resolve, reject) { return Promise.resolve().then(resolver).then(resolve, reject); }
    };
    return q;
};

const fixture = ({ failActivity = false, activeSession = true, linked = true } = {}) => {
    const student = { _id: oid(), name: 'Fictional Student', isArchived: false };
    const academicSession = activeSession ? { _id: oid(), name: 'Spring 2027', status: 'Active', submissionFence: 0 } : null;
    const state = { students: [student], sessions: academicSession ? [academicSession] : [], structures: [], liabilities: [], users: linked ? [{ _id: oid(), role: 'student', studentId: student._id }] : [], activities: [], failActivity };
    const transaction = async (work) => {
        const snapshot = copy({ sessions: state.sessions, structures: state.structures, liabilities: state.liabilities, activities: state.activities });
        try { return await work({ transaction: true }); }
        catch (error) { Object.assign(state, snapshot); throw error; }
    };
    const finder = (rows, filter) => rows.find((record) => Object.entries(filter || {}).every(([key, value]) => same(record[key], value))) || null;
    class Structure {
        constructor(values) { Object.assign(this, values, { _id: oid(), createdAt: new Date(), updatedAt: new Date() }); }
        async save(options) { assert.ok(options.session); state.structures.push(this); }
        static find(filter) { return query(() => state.structures.filter((row) => Object.entries(filter).every(([key, value]) => same(row[key], value)))); }
        static countDocuments(filter) { return query(() => state.structures.filter((row) => Object.entries(filter).every(([key, value]) => same(row[key], value))).length); }
        static findById(id) { return query(() => finder(state.structures, { _id: id })); }
        static async findOneAndUpdate(filter, update) {
            const record = finder(state.structures, filter);
            if (!record) return null;
            for (const [key, amount] of Object.entries(update.$inc || {})) record[key] = (record[key] || 0) + amount;
            Object.assign(record, update.$set || {});
            return record;
        }
    }
    class Liability {
        static find(filter) { return query(() => state.liabilities.filter((row) => Object.entries(filter).every(([key, value]) => same(row[key], value)))); }
        static countDocuments(filter) { return query(() => state.liabilities.filter((row) => Object.entries(filter).every(([key, value]) => same(row[key], value))).length); }
        static exists(filter) { return query(() => state.liabilities.some((row) => Object.entries(filter).every(([key, value]) => same(row[key], value))) ? { _id: oid() } : null); }
        static findOne(filter) { return query(() => finder(state.liabilities, filter)); }
        static async create(rows, options) {
            assert.ok(options.session);
            if (state.liabilities.some((record) => ['studentId', 'academicSessionId', 'feeStructureId'].every((key) => same(record[key], rows[0][key])))) {
                const error = new Error('duplicate key'); error.code = 11000; throw error;
            }
            const record = { ...rows[0], _id: oid(), createdAt: new Date(), updatedAt: new Date() };
            state.liabilities.push(record);
            return [record];
        }
    }
    const sessionQuery = (record) => query(() => record);
    const Session = {
        findOneAndUpdate(filter, update) {
            const record = state.sessions.find((item) => item.status === filter.status);
            if (record) for (const [key, amount] of Object.entries(update.$inc)) record[key] += amount;
            return sessionQuery(record || null);
        },
        findById(id) { return sessionQuery(finder(state.sessions, { _id: id })); }
    };
    const Student = { findById: (id) => sessionQuery(finder(state.students, { _id: id })) };
    const User = { findOne: (filter) => {
        let result = query(() => finder(state.users, filter));
        result.select = () => result;
        return result;
    } };
    const activity = async (_text, _tone, options) => {
        assert.ok(options.session);
        assert.equal(options.required, true);
        if (state.failActivity) throw new Error('activity failure');
        state.activities.push(options);
    };
    const controller = createFeeController({ FeeStructure: Structure, FeeLiability: Liability, AcademicSession: Session, Student, User, withTransaction: transaction, logActivity: activity, now: () => new Date('2027-01-01T12:00:00Z') });
    const invoke = async (handler, user, body = {}, params = {}, queryParams = {}) => {
        const res = { statusCode: 200, payload: null, headers: {}, set(key, value) { this.headers[key] = value; return this; }, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
        await handler({ user, body, params, query: queryParams }, res);
        return res;
    };
    return { state, controller, invoke };
};

const actor = (role) => ({ _id: oid(), role });
const structureBody = (academicSessionId) => ({ academicSessionId: String(academicSessionId), name: 'Spring Accommodation', category: 'Hostel Accommodation Fee', amount: '25000.00', dueDate: '2027-02-01' });

test('Admin manages structures and assesses only linked non-archived Students in an Active session', async () => {
    const f = fixture();
    const studentId = f.state.students[0]._id;
    const admin = actor('admin');
    const denied = await f.invoke(f.controller.createStructure, actor('warden'), structureBody(f.state.sessions[0]._id));
    assert.equal(denied.statusCode, 403);
    const created = await f.invoke(f.controller.createStructure, admin, structureBody(f.state.sessions[0]._id));
    assert.equal(created.statusCode, 201);
    assert.equal(created.payload.data.amountPaisa, 2500000);
    assert.equal(f.state.activities[0].action, 'fee_structure.create');

    const forged = await f.invoke(f.controller.assessLiability, admin, { studentId: String(studentId), feeStructureId: String(created.payload.data._id), settledAmountPaisa: 2500000, assessedAmountPaisa: 1, assessedBy: String(actor('admin')._id) });
    assert.equal(forged.statusCode, 400);
    const assessed = await f.invoke(f.controller.assessLiability, admin, { studentId: String(studentId), feeStructureId: String(created.payload.data._id) });
    assert.equal(assessed.statusCode, 201);
    assert.equal(assessed.payload.data.settledAmountPaisa, 0);
    assert.equal(assessed.payload.data.outstandingAmountPaisa, 2500000);
    assert.equal(f.state.activities.at(-1).action, 'fee_liability.assess');
    assert.equal(f.state.sessions[0].submissionFence, 1);
    assert.equal(f.state.structures[0].assessmentFence, 1);
    const edited = await f.invoke(f.controller.editStructure, admin, { amount: '30000.00', isActive: false }, { structureId: String(created.payload.data._id) });
    assert.equal(edited.statusCode, 200);
    assert.equal(f.state.structures[0].amountPaisa, 3000000);
    assert.equal(f.state.liabilities[0].assessedAmountPaisa, 2500000);
    assert.equal(f.state.liabilities[0].settledAmountPaisa, 0);
    const duplicate = await f.invoke(f.controller.assessLiability, admin, { studentId: String(studentId), feeStructureId: String(created.payload.data._id) });
    assert.equal(duplicate.statusCode, 409);
    assert.equal(f.state.liabilities.length, 1);
});

test('assessment fails closed without Active session, linked account or eligible Student', async () => {
    for (const options of [{ activeSession: false }, { linked: false }]) {
        const f = fixture(options);
        const sessionId = f.state.sessions[0]?._id || oid();
        const structure = { _id: oid(), academicSessionId: sessionId, isActive: true, amountPaisa: 100, category: 'Other', name: 'Other', dueDate: new Date('2027-02-01T00:00:00Z') };
        f.state.structures.push(structure);
        const response = await f.invoke(f.controller.assessLiability, actor('admin'), { studentId: String(f.state.students[0]._id), feeStructureId: String(structure._id) });
        assert.equal(response.statusCode, 409);
        assert.equal(f.state.liabilities.length, 0);
    }
    const archived = fixture();
    archived.state.students[0].isArchived = true;
    const structure = { _id: oid(), academicSessionId: archived.state.sessions[0]._id, isActive: true, amountPaisa: 100, category: 'Other', name: 'Other', dueDate: new Date('2027-02-01T00:00:00Z') };
    archived.state.structures.push(structure);
    const response = await archived.invoke(archived.controller.assessLiability, actor('admin'), { studentId: String(archived.state.students[0]._id), feeStructureId: String(structure._id) });
    assert.equal(response.statusCode, 409);
});

test('Admin and Office Staff can read; Students are scoped to their own liabilities; other roles are denied', async () => {
    const f = fixture();
    const student = actor('student'); student.studentId = f.state.students[0]._id;
    f.state.liabilities.push({ _id: oid(), studentId: student.studentId, assessedAmountPaisa: 500, settledAmountPaisa: 0, dueDate: new Date('2027-02-01T00:00:00Z'), currency: 'PKR', assessedBy: oid() });
    f.state.liabilities.push({ _id: oid(), studentId: oid(), assessedAmountPaisa: 700, settledAmountPaisa: 0, dueDate: new Date('2027-02-01T00:00:00Z'), currency: 'PKR', assessedBy: oid() });
    assert.equal((await f.invoke(f.controller.listLiabilities, actor('office_staff'))).statusCode, 200);
    const own = await f.invoke(f.controller.listOwnLiabilities, student);
    assert.equal(own.statusCode, 200);
    assert.equal(own.payload.total, 1);
    assert.equal((await f.invoke(f.controller.listLiabilities, actor('warden'))).statusCode, 403);
    const otherStudent = actor('student'); otherStudent.studentId = oid();
    const foreign = await f.invoke(f.controller.detailLiability, otherStudent, {}, { liabilityId: String(f.state.liabilities[0]._id) });
    assert.equal(foreign.statusCode, 404);
    assert.equal(Object.hasOwn(own.payload.data[0], 'assessedBy'), true);
});

test('required Activity failure rolls back assessment and structure writes', async () => {
    const f = fixture({ failActivity: true });
    const failedStructure = await f.invoke(f.controller.createStructure, actor('admin'), structureBody(f.state.sessions[0]._id));
    assert.equal(failedStructure.statusCode, 500);
    assert.equal(f.state.structures.length, 0);

    f.state.failActivity = false;
    const created = await f.invoke(f.controller.createStructure, actor('admin'), structureBody(f.state.sessions[0]._id));
    f.state.failActivity = true;
    const failedAssessment = await f.invoke(f.controller.assessLiability, actor('admin'), { studentId: String(f.state.students[0]._id), feeStructureId: String(created.payload.data._id) });
    assert.equal(failedAssessment.statusCode, 500);
    assert.equal(f.state.liabilities.length, 0);
    assert.equal(f.state.sessions[0].submissionFence, 0);
    assert.equal(f.state.structures[0].assessmentFence, 0);
});

test('fee routes require authentication and keep Student-only list route ahead of liability ID route', async () => {
    const f = fixture();
    const router = createFeeRouter({
        controller: f.controller,
        authenticate: (req, res, next) => { const role = req.get('x-role'); if (!role) return res.status(401).json({ success: false }); req.user = { _id: oid(), role, studentId: role === 'student' ? f.state.students[0]._id : undefined }; return next(); },
        roleGuard: (...roles) => (req, res, next) => roles.includes(req.user?.role) ? next() : res.status(403).json({ success: false })
    });
    const app = express(); app.use(express.json()); app.use('/api/fees', router);
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve) => server.once('listening', resolve));
        const root = `http://127.0.0.1:${server.address().port}/api/fees`;
        assert.equal((await fetch(`${root}/liabilities/me`)).status, 401);
        assert.equal((await fetch(`${root}/liabilities/me`, { headers: { 'x-role': 'student' } })).status, 200);
        assert.equal((await fetch(`${root}/liabilities`, { headers: { 'x-role': 'student' } })).status, 403);
        assert.equal((await fetch(`${root}/liabilities`, { headers: { 'x-role': 'office_staff' } })).status, 200);
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
});
