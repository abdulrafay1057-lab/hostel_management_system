'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const HostelService = require('../models/HostelService');
const ServiceRequest = require('../models/ServiceRequest');
const { REQUIRED_INDEXES, hasRequiredIndex } = require('../config/indexReadiness');
const { validateServiceChanges, SERVICE_CATEGORIES } = require('../utils/hostelServicesDomain');
const { createHostelServiceController } = require('../controllers/hostelServiceController');

const oid = () => new mongoose.Types.ObjectId().toString();
const hostelId = oid();
const actor = { _id: oid(), role: 'warden' };
const input = { name: 'Laundry', category: 'Laundry', description: 'Shared laundry', hostelId,
    opensAt: '08:00', closesAt: '18:00', pricePaisa: 25000 };
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; } });

test('catalogue validates bounded plain text, hours, availability and integer PKR paisa', async () => {
    assert.deepEqual(validateServiceChanges(input, true), input);
    assert.equal(SERVICE_CATEGORIES.length, 10);
    for (const change of [{ pricePaisa: -1 }, { pricePaisa: 1.5 }, { pricePaisa: Number.MAX_SAFE_INTEGER + 1 },
        { pricePaisa: '100' }, { opensAt: '24:00' }, { category: 'Unknown' }, { name: '<b>name</b>' },
        { createdBy: oid() }, { currency: 'USD' }, { availability: 'Deleted' }]) {
        assert.throws(() => validateServiceChanges({ ...input, ...change }, true));
    }
    const service = new HostelService({ ...input, createdBy: actor._id, updatedBy: actor._id });
    await service.validate();
    const request = new ServiceRequest({ studentId: oid(), serviceId: oid(), description: 'Wash clothes',
        statusHistory: [{ status: 'Pending', actorId: actor._id, at: new Date() }] });
    await request.validate();
    assert.equal(request.status, 'Pending');
    assert.equal(request.statusHistory.length, 1);
    await assert.rejects(new ServiceRequest({ studentId: oid(), serviceId: oid(), description: 'x', status: 'Deleted' }).validate());
});

test('service indexes match the schemas and readiness definitions', () => {
    const requirements = REQUIRED_INDEXES.filter(({ model }) => ['HostelService', 'ServiceRequest'].includes(model));
    assert.equal(requirements.length, 4);
    for (const requirement of requirements) {
        const model = requirement.model === 'HostelService' ? HostelService : ServiceRequest;
        const definitions = model.schema.indexes().map(([key, options]) => ({ key, ...options }));
        assert.ok(hasRequiredIndex(definitions, requirement));
    }
});

test('catalogue management is restricted and Student filters cannot override their hostel', async () => {
    const controller = createHostelServiceController();
    for (const role of ['student', 'office_staff', 'security_staff', 'university_management']) {
        const res = response();
        await controller.create({ user: { role }, body: input }, res);
        assert.equal(res.statusCode, 403);
    }
    const res = response();
    await controller.list({ user: { role: 'student', studentId: oid() }, query: { hostelId } }, res);
    assert.equal(res.statusCode, 403);
    const invalid = response();
    await controller.list({ user: actor, query: { limit: '101' } }, invalid);
    assert.equal(invalid.statusCode, 400);
});

test('Student catalogue uses the verified assigned hostel and only available services', async () => {
    const studentId = oid(), roomId = oid(), bedId = oid();
    let filter;
    const query = { sort() { return this; }, skip() { return this; }, limit() { return this; }, async lean() { return []; } };
    const deps = {
        Student: { findOne: async () => ({ _id: studentId }) },
        Allotment: { findOne: async (q) => { assert.equal(q.assignmentResolution, 'verified'); return { roomId, bedId }; } },
        Room: { findOne: async () => ({ hostelId }) },
        Bed: { findOne: async (q) => { assert.equal(q.operationalState, 'Available'); return { _id: bedId }; } },
        Hostel: { findOne: async () => ({ _id: hostelId }) },
        HostelService: { find(q) { filter = q; return query; }, countDocuments: async () => 0 }
    };
    const res = response();
    await createHostelServiceController(deps).list({ user: { role: 'student', studentId }, query: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(filter, { hostelId, availability: 'Available' });
    deps.Allotment.findOne = async () => null;
    const missing = response();
    await createHostelServiceController(deps).list({ user: { role: 'student', studentId }, query: {} }, missing);
    assert.equal(missing.statusCode, 409);
});

test('deactivation retains the record, uses a revision fence and rolls back on audit failure', async () => {
    const serviceId = oid();
    let persisted = { _id: serviceId, hostelId, availability: 'Available', revision: 0 };
    let failAudit = true;
    const session = {};
    const controller = createHostelServiceController({
        withTransaction: async (work) => {
            const before = { ...persisted };
            try { return await work(session); } catch (error) { persisted = before; throw error; }
        },
        HostelService: {
            findById: () => ({ session: () => ({ ...persisted }) }),
            findOneAndUpdate: async (filter, update, options) => {
                assert.equal(options.session, session);
                if (filter.revision !== persisted.revision) return null;
                persisted = { ...persisted, ...update.$set, revision: persisted.revision + update.$inc.revision };
                return persisted;
            }
        },
        logActivity: async (_, __, options) => {
            assert.equal(options.session, session);
            assert.equal(options.required, true);
            if (failAudit) throw new Error('audit unavailable');
        }
    });
    const req = { user: actor, params: { id: serviceId }, body: { availability: 'Unavailable' } };
    const failed = response();
    await controller.edit(req, failed);
    assert.equal(failed.statusCode, 500);
    assert.equal(persisted.availability, 'Available');
    failAudit = false;
    const ok = response();
    await controller.edit(req, ok);
    assert.equal(ok.statusCode, 200);
    assert.equal(persisted.availability, 'Unavailable');
    assert.equal(persisted.revision, 1);
});
