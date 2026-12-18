'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { createNoticeController, readerFilter } = require('../controllers/noticeController');
const { createNoticeRouter } = require('../routes/noticeRoutes');

const id = () => new mongoose.Types.ObjectId();
const query = (value) => ({ sort() { return this; }, skip() { return this; }, limit() { return this; }, lean: async () => value, session() { return this; } });
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test('reader query filters to published, unexpired notices and the authenticated audience', () => {
    const now = new Date();
    assert.deepEqual(readerFilter('student', now), {
        status: 'Published', $and: [
            { $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: now } }] },
            { $or: [{ audienceType: 'all' }, { audienceType: 'roles', audienceRoles: 'student' }] }
        ]
    });
});

test('static management routes precede dynamic reader IDs and management guards are restricted', () => {
    const handlers = Object.fromEntries(['manageList', 'manageDetail', 'list', 'create', 'detail', 'edit', 'publish', 'archive'].map((key) => [key, () => {}]));
    const router = createNoticeRouter({ controller: handlers, authenticate: (req, res, next) => next(), roleGuard: (...roles) => Object.assign((req, res, next) => next(), { roles }) });
    const routes = router.stack.filter((layer) => layer.route).map((layer) => ({ path: layer.route.path, methods: layer.route.methods }));
    assert.deepEqual(routes.slice(0, 4).map((route) => route.path), ['/manage', '/manage/:id', '/', '/']);
    assert.deepEqual(router.stack[1].route.stack[0].handle.roles, ['admin', 'warden']);
    assert.deepEqual(router.stack[2].route.stack[0].handle.roles, ['admin', 'warden']);
});

test('notice reader list applies bounded pagination and returns only safe fields', async () => {
    let findFilter;
    const doc = { _id: id(), title: 'Public', body: 'Body', category: 'General', priority: 'Normal', audienceType: 'all', audienceRoles: [], status: 'Published', createdBy: id(), publishedBy: id(), publishedAt: new Date(), expiresAt: null, __v: 3 };
    const Model = { find(filter) { findFilter = filter; return query([doc]); }, countDocuments: async () => 1 };
    const controller = createNoticeController({ Notice: Model, now: () => new Date() });
    const res = response();
    await controller.list({ user: { role: 'student' }, query: { page: '1', limit: '10' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(findFilter.status, 'Published');
    assert.equal(res.body.data[0].createdBy, undefined);
    assert.equal(res.body.total, 1);
    const invalid = response();
    await controller.list({ user: { role: 'student' }, query: { limit: '1000' } }, invalid);
    assert.equal(invalid.statusCode, 400);
});

test('required Activity failure aborts draft creation transaction', async () => {
    const committed = [];
    const Model = { create: async (docs, options) => { assert.ok(options.session); return docs; } };
    const controller = createNoticeController({
        Notice: Model,
        withTransaction: async (work) => {
            const session = { id: 'session' };
            try { const result = await work(session); committed.push(result); return result; }
            catch (error) { throw error; }
        },
        logActivity: async (_text, _tone, options) => { assert.equal(options.session.id, 'session'); assert.equal(options.required, true); throw new Error('activity failed'); }
    });
    const res = response();
    await controller.create({ user: { _id: id(), role: 'admin' }, body: { title: 'Notice', body: 'Details', category: 'General' } }, res);
    assert.equal(res.statusCode, 500);
    assert.equal(committed.length, 0);
});

test('published edits cannot expire before publication or reactivate expired notices', async () => {
    const now = new Date('2027-01-01T12:00:00Z');
    const current = { _id: id(), status: 'Published', publishedAt: new Date('2027-01-01T10:00:00Z'), expiresAt: new Date('2027-01-01T14:00:00Z') };
    let writes = 0;
    const controller = createNoticeController({ Notice: {
        findById: () => ({ session: async () => current }),
        findOneAndUpdate: async () => { writes += 1; }
    }, now: () => now, withTransaction: async (work) => work({}) });
    const request = { params: { id: String(current._id) }, user: { _id: id(), role: 'warden' },
        body: { title: 'Notice', body: 'Details', category: 'General', expiresAt: '2027-01-01T10:00:00Z' } };
    const invalid = response();
    await controller.edit(request, invalid);
    assert.equal(invalid.statusCode, 400);
    current.expiresAt = now;
    const expired = response();
    await controller.edit({ ...request, body: { ...request.body, expiresAt: null } }, expired);
    assert.equal(expired.statusCode, 409);
    assert.equal(writes, 0);
});
