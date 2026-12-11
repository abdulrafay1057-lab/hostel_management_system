'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const { createAcademicSessionController } = require('../controllers/academicSessionController');
const { createAcademicSessionRouter } = require('../routes/academicSessionRoutes');

const oid = () => new mongoose.Types.ObjectId();
const clone = (value) => {
    if (value instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(String(value));
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(clone);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clone(entry)]));
    return value;
};
const matches = (record, filter = {}) => Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === 'object' && !(value instanceof Date) && !(value instanceof mongoose.Types.ObjectId)) {
        if ('$exists' in value) return (record[key] !== undefined) === value.$exists;
    }
    return String(record[key]) === String(value);
});
const fixture = ({ activityFailure = false } = {}) => {
    const state = { records: [], activities: [], failActivity: activityFailure };
    const query = (read) => {
        const q = {
            session: () => q,
            select: () => q,
            sort: () => q,
            lean: async () => read(),
            then(resolve, reject) { return Promise.resolve(read()).then(resolve, reject); }
        };
        return q;
    };
    class SessionModel {
        constructor(values) { Object.assign(this, values, { _id: oid(), createdAt: new Date(), updatedAt: new Date() }); }
        async save({ session }) { assert.ok(session); state.records.push(this); }
        static findOne(filter) { return query(() => state.records.find((record) => matches(record, filter)) || null); }
        static findById(id) { return query(() => state.records.find((record) => String(record._id) === String(id)) || null); }
        static find(filter) {
            let rows = state.records.filter((record) => matches(record, filter));
            const q = query(() => rows.slice());
            q.sort = (sort) => { rows = rows.slice().sort((a, b) => (b.year - a.year) || String(a.semester).localeCompare(String(b.semester))); return q; };
            return q;
        }
        static async findOneAndUpdate(filter, update) {
            const record = state.records.find((item) => matches(item, filter));
            if (!record) return null;
            if (update.$inc) {
                for (const [key, amount] of Object.entries(update.$inc)) record[key] = (record[key] || 0) + amount;
            }
            if (update.$set) Object.assign(record, update.$set);
            record.updatedAt = new Date();
            return record;
        }
    }
    const transaction = async (work) => {
        const before = clone(state.records);
        const activityBefore = clone(state.activities);
        try { return await work({ transaction: true }); }
        catch (error) { state.records = before; state.activities = activityBefore; throw error; }
    };
    const activityLogger = async (text, tone, options) => {
        assert.ok(options.session);
        assert.equal(options.required, true);
        if (state.failActivity) throw new Error('activity failure');
        state.activities.push({ text, tone, ...options });
    };
    const controller = createAcademicSessionController({ SessionModel, transaction, activityLogger, now: () => new Date('2026-12-10T10:00:00Z') });
    const invoke = async (handler, user, body = {}, params = {}) => {
        const response = { statusCode: 200, payload: undefined, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
        await handler({ user, body, params }, response);
        return response;
    };
    return { state, controller, invoke, SessionModel };
};

const admin = () => ({ _id: oid(), role: 'admin' });
const draftBody = (name = 'Spring 2027') => ({ name, startDate: '2027-01-01', endDate: '2027-06-30' });

test('Admin creates and edits only Draft sessions with server-owned metadata and transactional Activity', async () => {
    const f = fixture();
    const actor = admin();
    const created = await f.invoke(f.controller.create, actor, draftBody(' spring 2027 '));
    assert.equal(created.statusCode, 201);
    assert.equal(created.payload.data.name, 'Spring 2027');
    assert.equal(created.payload.data.semester, 'Spring');
    assert.equal(created.payload.data.year, 2027);
    assert.equal(String(created.payload.data.createdBy), String(actor._id));
    assert.equal(created.payload.data.status, 'Draft');
    assert.equal(f.state.activities[0].action, 'academic_session.create');

    const edited = await f.invoke(f.controller.edit, actor, { endDate: '2027-07-01' }, { sessionId: String(created.payload.data._id) });
    assert.equal(edited.statusCode, 200);
    assert.equal(edited.payload.data.endDate.toISOString(), '2027-07-01T00:00:00.000Z');
    const forged = await f.invoke(f.controller.edit, actor, { status: 'Active' }, { sessionId: String(created.payload.data._id) });
    assert.equal(forged.statusCode, 400);
});

test('activation is exclusive, closure is terminal, and transitions log atomically', async () => {
    const f = fixture();
    const actor = admin();
    const first = await f.invoke(f.controller.create, actor, draftBody('Spring 2027'));
    const second = await f.invoke(f.controller.create, actor, draftBody('Fall 2027'));
    const active = await f.invoke(f.controller.activate, actor, {}, { sessionId: String(first.payload.data._id) });
    assert.equal(active.statusCode, 200);
    assert.equal(String(active.payload.data.activatedBy), String(actor._id));
    assert.equal(f.state.activities.at(-1).action, 'academic_session.activate');

    // The unique partial index is the authoritative concurrent activation guard.
    f.SessionModel.findOneAndUpdate = async (filter, update) => {
        if (update.$set?.status === 'Active' && f.state.records.some((item) => item.status === 'Active')) {
            const error = new Error('duplicate active session'); error.code = 11000; throw error;
        }
        const record = f.state.records.find((item) => matches(item, filter));
        if (!record) return null;
        Object.assign(record, update.$set);
        return record;
    };
    const competingActivation = await f.invoke(f.controller.activate, actor, {}, { sessionId: String(second.payload.data._id) });
    assert.equal(competingActivation.statusCode, 409);
    assert.equal(f.state.records.filter((item) => item.status === 'Active').length, 1);

    const closed = await f.invoke(f.controller.close, actor, {}, { sessionId: String(first.payload.data._id) });
    assert.equal(closed.statusCode, 200);
    assert.equal(closed.payload.data.status, 'Closed');
    assert.equal(f.state.activities.at(-1).action, 'academic_session.close');
    const reopened = await f.invoke(f.controller.activate, actor, {}, { sessionId: String(first.payload.data._id) });
    assert.equal(reopened.statusCode, 409);
});

test('current-session reader receives a minimal public projection and reports missing Active session clearly', async () => {
    const f = fixture();
    const actor = admin();
    const absent = await f.invoke(f.controller.current, null);
    assert.equal(absent.statusCode, 404);
    assert.match(absent.payload.message, /No Active academic session/);
    const draft = await f.invoke(f.controller.create, actor, draftBody());
    await f.invoke(f.controller.activate, actor, {}, { sessionId: String(draft.payload.data._id) });
    const current = await f.invoke(f.controller.current, null);
    assert.equal(current.statusCode, 200);
    assert.deepEqual(Object.keys(current.payload.data).sort(), ['_id', 'endDate', 'name', 'semester', 'startDate', 'status', 'year'].sort());
    assert.equal(Object.hasOwn(current.payload.data, 'createdBy'), false);
});

test('failed required Activity logging rolls back lifecycle and session fence state', async () => {
    const f = fixture({ activityFailure: true });
    const actor = admin();
    const draft = await f.invoke(f.controller.create, actor, draftBody());
    assert.equal(draft.statusCode, 500);
    assert.equal(f.state.records.length, 0);
});

test('routes keep current session public and restrict management endpoints to Admin', async () => {
    const f = fixture();
    const router = createAcademicSessionRouter({
        controller: f.controller,
        authenticate: (req, res, next) => { if (req.get('x-role')) { req.user = { _id: oid(), role: req.get('x-role') }; return next(); } return res.status(401).json({ success: false }); },
        roleGuard: (...roles) => (req, res, next) => roles.includes(req.user?.role) ? next() : res.status(403).json({ success: false })
    });
    const app = express(); app.use(express.json()); app.use('/api/academic-sessions', router);
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve) => server.once('listening', resolve));
        const root = `http://127.0.0.1:${server.address().port}/api/academic-sessions`;
        assert.equal((await fetch(`${root}/current`)).status, 404);
        assert.equal((await fetch(root, { headers: { 'x-role': 'student' } })).status, 403);
        assert.equal((await fetch(root, { headers: { 'x-role': 'admin' } })).status, 200);
        assert.equal((await fetch(`${root}/current`, { method: 'POST' })).status, 404);
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
});
