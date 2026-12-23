'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const ServiceRequest = require('../models/ServiceRequest');
const { REQUIRED_INDEXES, hasRequiredIndex } = require('../config/indexReadiness');
const { createServiceRequestController } = require('../controllers/serviceRequestController');
const { SERVICE_REQUEST_TRANSITIONS, validateRequestTransition, validateRequestSubmission } = require('../utils/hostelServicesDomain');
const oid = () => new mongoose.Types.ObjectId().toString();
const student = { _id: oid(), studentId: oid(), role: 'student' };
const admin = { _id: oid(), role: 'admin' };
const serviceId = oid(), hostelId = oid(), requestId = oid();
const at = new Date('2026-01-01T12:00:00Z');
const response = () => ({ statusCode: 200, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; return this; } });
const invoke = async (fn, req) => { const res = response(); await fn(req, res); return res; };

test('transitions are bounded, rejection requires plain text, and forged fields are rejected', () => {
    for (const [from, targets] of Object.entries(SERVICE_REQUEST_TRANSITIONS)) {
        for (const target of Object.keys(SERVICE_REQUEST_TRANSITIONS)) {
            const body = target === 'Rejected' ? { reason: 'Not available' } : {};
            if (targets.includes(target)) assert.doesNotThrow(() => validateRequestTransition(from, target, body));
            else assert.throws(() => validateRequestTransition(from, target, body));
        }
    }
    assert.throws(() => validateRequestTransition('Pending', 'Rejected', {}));
    assert.throws(() => validateRequestTransition('Pending', 'Rejected', { reason: '<b>bad</b>' }));
    assert.throws(() => validateRequestTransition('Pending', 'Approved', { actorId: admin._id }));
    for (const body of [{ serviceId, description: '' }, { serviceId, description: 'x', studentId: student.studentId },
        { serviceId: 'bad', description: 'x' }, { serviceId, description: 'x'.repeat(4001) }]) {
        assert.throws(() => validateRequestSubmission(body));
    }
});

test('active uniqueness is partial and history validates chronology and rejection reasons', async () => {
    const requirement = REQUIRED_INDEXES.find((r) => r.model === 'ServiceRequest' && r.unique);
    assert.deepEqual(requirement.partialFilterExpression, { status: { $in: ['Pending', 'Approved', 'In Progress'] } });
    assert.ok(hasRequiredIndex(ServiceRequest.schema.indexes().map(([key, options]) => ({ key, ...options })), requirement));
    const initial = { status: 'Pending', actorId: student._id, at };
    const doc = { studentId: student.studentId, serviceId, description: 'Laundry', statusHistory: [initial] };
    await new ServiceRequest(doc).validate();
    await assert.rejects(new ServiceRequest({ ...doc, status: 'Rejected', statusHistory: [initial, { status: 'Rejected', actorId: admin._id, at }] }).validate());
    await assert.rejects(new ServiceRequest({ ...doc, status: 'Approved', statusHistory: [initial, { status: 'Approved', actorId: admin._id, at: new Date(0) }] }).validate());
});

test('submission fences availability, handles duplicate keys and rolls back required audit failures', async () => {
    let rows = [], auditFails = true, available = true;
    const session = {};
    const controller = createServiceRequestController({
        studentHostel: async (user, s, lock) => { assert.equal(user, student); assert.equal(s, session); assert.equal(lock, true); return hostelId; },
        withTransaction: async (work) => {
            const before = [...rows];
            try { return await work(session); } catch (error) { rows = before; throw error; }
        },
        HostelService: { findOneAndUpdate: async (filter, update, options) => {
            assert.deepEqual(filter, { _id: serviceId, hostelId, availability: 'Available' });
            assert.equal(options.session, session);
            return available ? {} : null;
        } },
        ServiceRequest: { create: async ([row], options) => {
            assert.equal(options.session, session);
            if (rows.length) throw Object.assign(new Error('duplicate'), { code: 11000 });
            const created = { ...row, _id: requestId }; rows.push(created); return [created];
        } },
        logActivity: async (_, __, options) => {
            assert.equal(options.session, session); assert.equal(options.required, true);
            if (auditFails) throw new Error('audit failed');
        }, now: () => at
    });
    const req = { user: student, body: { serviceId, description: 'Wash clothes' } };
    assert.equal((await invoke(controller.submit, req)).statusCode, 500);
    assert.equal(rows.length, 0);
    auditFails = false; available = false;
    assert.equal((await invoke(controller.submit, req)).statusCode, 409);
    available = true;
    assert.equal((await invoke(controller.submit, req)).statusCode, 201);
    assert.equal((await invoke(controller.submit, req)).statusCode, 409);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].statusHistory[0].actorId, student._id);
});

test('permissions, owner filtering and bounded list filters prevent cross-student access', async () => {
    let filter;
    const query = { sort() { return this; }, skip() { return this; }, limit() { return this; }, lean: async () => [] };
    const controller = createServiceRequestController({ ServiceRequest: {
        find(q) { filter = q; return query; }, countDocuments: async () => 0,
        findOne(q) { filter = q; return { session: async () => null }; }
    }, withTransaction: async (work) => work({}) });
    assert.equal((await invoke(controller.list, { user: student, query: { status: 'Pending' } })).statusCode, 200);
    assert.equal(filter.studentId, student.studentId);
    assert.equal((await invoke(controller.list, { user: student, query: { hostelId } })).statusCode, 403);
    assert.equal((await invoke(controller.list, { user: admin, query: { from: '2026-02-30T00:00:00Z' } })).statusCode, 400);
    assert.equal((await invoke(controller.list, { user: admin, query: { limit: 101 } })).statusCode, 400);
    assert.equal((await invoke(controller.approve, { user: student, params: { id: requestId } })).statusCode, 403);
    assert.equal((await invoke(controller.cancel, { user: student, params: { id: requestId } })).statusCode, 404);
    assert.equal(filter.studentId, student.studentId);
    for (const role of ['office_staff', 'security_staff', 'staff', 'university_management']) {
        assert.equal((await invoke(controller.list, { user: { role } })).statusCode, 403);
    }
});

test('conditional transitions reject competing updates and roll back failed Activity', async () => {
    let row = { _id: requestId, studentId: student.studentId, status: 'Pending',
        statusHistory: [{ status: 'Pending', actorId: student._id, at }] };
    let failAudit = true, conflict = false;
    const controller = createServiceRequestController({
        withTransaction: async (work) => {
            const before = structuredClone(row);
            try { return await work({}); } catch (error) { row = before; throw error; }
        },
        ServiceRequest: {
            findOne: () => ({ session: async () => structuredClone(row) }),
            findOneAndUpdate: async (filter, update) => {
                if (conflict || row.status !== filter.status) return null;
                row = { ...row, ...update.$set, statusHistory: [...row.statusHistory, update.$push.statusHistory] };
                return row;
            }
        }, logActivity: async () => { if (failAudit) throw new Error('audit'); }, now: () => at
    });
    const req = { user: admin, params: { id: requestId }, body: {} };
    assert.equal((await invoke(controller.approve, req)).statusCode, 500);
    assert.equal(row.status, 'Pending');
    failAudit = false; conflict = true;
    assert.equal((await invoke(controller.approve, req)).statusCode, 409);
    conflict = false;
    assert.equal((await invoke(controller.approve, req)).statusCode, 200);
    assert.equal((await invoke(controller.approve, req)).statusCode, 409);
    assert.equal((await invoke(controller.start, req)).statusCode, 200);
    assert.equal((await invoke(controller.complete, req)).statusCode, 200);
    assert.deepEqual(row.statusHistory.map((entry) => entry.status), ['Pending', 'Approved', 'In Progress', 'Completed']);
    assert.equal((await invoke(controller.reject, { ...req, body: { reason: 'No' } })).statusCode, 409);
});

test('concurrent submissions retain one active request and surface duplicate conflicts', async () => {
    const rows = [];
    const controller = createServiceRequestController({
        studentHostel: async () => hostelId,
        withTransaction: async (work) => work({}),
        HostelService: { findOneAndUpdate: async () => ({}) },
        ServiceRequest: { create: async ([row]) => {
            if (rows.some((r) => r.studentId === row.studentId && r.serviceId === row.serviceId)) {
                throw Object.assign(new Error('duplicate'), { code: 11000 });
            }
            const created = { ...row, _id: requestId }; rows.push(created); return [created];
        } }, logActivity: async () => {}
    });
    const req = { user: student, body: { serviceId, description: 'Laundry' } };
    const results = await Promise.all([invoke(controller.submit, req), invoke(controller.submit, req)]);
    assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 409]);
    assert.equal(rows.length, 1);
});
