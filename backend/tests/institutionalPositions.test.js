'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../models/User');
const { INSTITUTIONAL_POSITIONS, positionForUser } = require('../utils/institutionalPositions');
const { createAccountController, accountView } = require('../controllers/accountController');
const { denyUnlessRole } = require('../utils/accessControl');
const id = () => new mongoose.Types.ObjectId().toString();
const response = () => ({ statusCode: 200, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; return this; } });

test('positions are optional, role-limited labels and never authorization roles', async () => {
    const base = { name: 'Test', email: 'test@example.test', passwordHash: 'test', role: 'warden' };
    for (const institutionalPosition of INSTITUTIONAL_POSITIONS) await new User({ ...base, institutionalPosition }).validate();
    await new User(base).validate();
    await assert.rejects(new User({ ...base, institutionalPosition: 'Director' }).validate());
    for (const role of ['student', 'staff', 'office_staff', 'security_staff', 'university_management']) {
        await assert.rejects(new User({ ...base, role, institutionalPosition: 'Provost' }).validate());
        assert.equal(positionForUser({ role, institutionalPosition: 'Provost' }), null);
    }
    const res = response();
    assert.equal(denyUnlessRole({ user: { role: 'warden', institutionalPosition: 'Provost' } }, res, 'admin'), true);
    assert.equal(res.statusCode, 403);
    assert.equal(accountView({ _id: id(), role: 'warden' }).institutionalPosition, null);
});

test('Admin assignment and removal are guarded, conditional and audited transactionally', async () => {
    const targetId = id(), actor = { _id: id(), role: 'admin' };
    let stored = { _id: targetId, role: 'warden', institutionalPosition: null }, failAudit = false, audits = 0;
    const session = {};
    const controller = createAccountController({
        assertIdentityReady() {},
        transaction: async work => {
            const before = { ...stored };
            try { return await work(session); } catch (error) { stored = before; throw error; }
        },
        UserModel: {
            findOne: filter => ({ session: async () => filter.role.$in.includes(stored.role) ? { ...stored } : null }),
            findOneAndUpdate: (filter, update, options) => {
                assert.equal(options.session, session);
                assert.equal(filter.role, stored.role);
                return { select: async () => {
                    if (filter.institutionalPosition !== stored.institutionalPosition) return null;
                    Object.assign(stored, update.$set);
                    return { ...stored };
                } };
            }
        },
        activityLogger: async (_, __, options) => {
            assert.equal(options.session, session); assert.equal(options.required, true);
            audits++;
            if (failAudit) throw new Error('audit unavailable');
        }
    });
    const invoke = async (user, body) => { const res = response(); await controller.updateInstitutionalPosition({ user, params: { id: targetId }, body }, res); return res; };
    assert.equal((await invoke({ role: 'warden', institutionalPosition: 'Provost' }, { institutionalPosition: 'Warden' })).statusCode, 403);
    assert.equal((await invoke(actor, { institutionalPosition: 'Provost', role: 'admin' })).statusCode, 400);
    assert.equal((await invoke(actor, { institutionalPosition: 'Director' })).statusCode, 400);
    assert.equal((await invoke(actor, { institutionalPosition: 'Senior Warden' })).statusCode, 200);
    assert.equal(stored.role, 'warden');
    failAudit = true;
    assert.equal((await invoke(actor, { institutionalPosition: null })).statusCode, 500);
    assert.equal(stored.institutionalPosition, 'Senior Warden');
    failAudit = false;
    assert.equal((await invoke(actor, { institutionalPosition: null })).statusCode, 200);
    assert.equal(stored.institutionalPosition, null);
    stored.role = 'office_staff';
    assert.equal((await invoke(actor, { institutionalPosition: 'Provost' })).statusCode, 404);
    assert.equal(audits, 3);
});

test('creation rejects positions on noneligible roles and filters reject invalid values', async () => {
    const controller = createAccountController({ assertIdentityReady() {} });
    const res = response();
    await controller.createStaffAccount({ user: { role: 'admin' }, body: {
        name: 'Test', email: 'test@example.test', password: 'a sufficiently long password', role: 'office_staff', institutionalPosition: 'Provost'
    } }, res);
    assert.equal(res.statusCode, 400);
    const invalid = response();
    await controller.listStaffAccounts({ user: { role: 'admin' }, query: { institutionalPosition: 'Director' } }, invalid);
    assert.equal(invalid.statusCode, 400);
});
