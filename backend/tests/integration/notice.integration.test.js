'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

test('notice management, audience visibility, lifecycle concurrency, rollback and cleanup', { timeout: 120_000 }, async () => {
    let baseline;
    let counters;
    let metadata;
    await withTestServer(async ({ db, fixtures, models, request }) => {
        const before = await database.inspectTestDatabase(db);
        baseline = Object.fromEntries(before.collections.map(({ name, count }) => [name, count]));
        baseline.hostels = (baseline.hostels || 0) - 1; // The harness owns and removes its temporary H01 Hostel.
        counters = await models.IdentifierCounter.find({ _id: { $in: ['payment', 'maintenance'] } }).sort('_id').select('_id sequence').lean();
        metadata = await db.collection('identitymigrationmetadata').find({}, { projection: { _id: 1, version: 1, state: 1 } }).toArray();
        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const passwordHash = await hashPassword('Notice-integration-password-2026');
        const users = {};
        const tokens = {};
        for (const role of ['admin', 'warden', 'student', 'staff', 'office_staff', 'security_staff', 'university_management']) {
            users[role] = await fixtures.create('User', { name: `Notice ${role}`, email: `${database.uniqueTestIdentifier(`notice-${role}`)}@integration.invalid`, passwordHash, role, isActive: true });
            tokens[role] = signToken({ id: String(users[role]._id), role });
        }
        const call = (path, { method = 'GET', body, role, token } = {}) => request(path, { method, body, token: token || tokens[role] });
        const allDraft = await call('/api/notices', { method: 'POST', role: 'admin', body: { title: 'General notice', body: 'For everyone', category: 'General', audienceType: 'all' } });
        assert.equal(allDraft.status, 201);
        const id = allDraft.body.data._id;
        assert.equal(allDraft.body.data.status, 'Draft');
        const persistedDraft = await models.Notice.findById(id).lean();
        assert.equal(String(persistedDraft.createdBy), String(users.admin._id));
        assert.equal(String(persistedDraft.updatedBy), String(users.admin._id));
        assert.equal((await call('/api/notices', { method: 'POST', role: 'staff', body: { title: 'No', body: 'No', category: 'General' } })).status, 403);
        assert.equal((await call(`/api/notices/${id}`, { role: 'student' })).status, 404);
        const published = await call(`/api/notices/${id}/publish`, { method: 'POST', role: 'warden' });
        assert.equal(published.status, 200);
        assert.equal(published.body.data.status, 'Published');
        const persistedPublished = await models.Notice.findById(id).lean();
        assert.equal(String(persistedPublished.publishedBy), String(users.warden._id));
        assert.ok(persistedPublished.publishedAt instanceof Date);
        assert.equal((await models.Activity.countDocuments({ action: 'notice.publish', resourceId: String(id) })), 1);
        assert.equal((await call('/api/notices', { role: 'student' })).body.total, 1);

        const targeted = await call('/api/notices', { method: 'POST', role: 'admin', body: { title: 'Staff notice', body: 'Staff only', category: 'Fees', audienceType: 'roles', audienceRoles: ['staff'] } });
        assert.equal(targeted.status, 201);
        await call(`/api/notices/${targeted.body.data._id}/publish`, { method: 'POST', role: 'admin' });
        assert.equal((await call(`/api/notices/${targeted.body.data._id}`, { role: 'student' })).status, 404);
        assert.equal((await call(`/api/notices/${targeted.body.data._id}`, { role: 'staff' })).status, 200);

        const expired = await models.Notice.create({ title: 'Expired', body: 'Expired notice', category: 'General', audienceType: 'all', status: 'Published', createdBy: users.admin._id, updatedBy: users.admin._id, publishedBy: users.admin._id, publishedAt: new Date(Date.now() - 10_000), expiresAt: new Date(Date.now() - 1_000) });
        fixtures.track('Notice', expired._id);
        assert.equal((await call(`/api/notices/${expired._id}`, { role: 'student' })).status, 404);
        assert.equal((await call(`/api/notices/${id}`, { role: 'student', token: tokens.staff })).status, 200);
        const archived = await call(`/api/notices/${id}/archive`, { method: 'POST', role: 'admin' });
        assert.equal(archived.status, 200);
        assert.equal((await call(`/api/notices/${id}`, { role: 'student' })).status, 404);

        const race = await call('/api/notices', { method: 'POST', role: 'warden', body: { title: 'Race', body: 'Concurrency', category: 'Emergency' } });
        const raceId = race.body.data._id;
        const outcomes = await Promise.all([
            call(`/api/notices/${raceId}/publish`, { method: 'POST', role: 'admin' }),
            call(`/api/notices/${raceId}/archive`, { method: 'POST', role: 'warden' })
        ]);
        assert.ok(outcomes.filter((result) => result.status === 200).length >= 1);
        assert.ok(outcomes.every((result) => [200, 409].includes(result.status)));
        const finalRace = await models.Notice.findById(raceId).lean();
        assert.ok(['Published', 'Archived'].includes(finalRace.status));

        const editable = await call('/api/notices', { method: 'POST', role: 'admin', body: { title: 'Editable', body: 'Old', category: 'Academic' } });
        const editRace = await Promise.all([
            call(`/api/notices/${editable.body.data._id}`, { method: 'PATCH', role: 'admin', body: { title: 'New', body: 'Updated', category: 'Academic' } }),
            call(`/api/notices/${editable.body.data._id}/archive`, { method: 'POST', role: 'warden' })
        ]);
        assert.equal(editRace.filter((result) => result.status === 200).length, 1);
        assert.ok(editRace.every((result) => [200, 409].includes(result.status)));
        assert.equal((await call('/api/notices/manage?limit=1000', { role: 'admin' })).status, 400);
        const manage = await call('/api/notices/manage?status=Archived', { role: 'warden' });
        assert.equal(manage.status, 200);
        assert.equal((await call('/api/notices/manage', { role: 'office_staff' })).status, 403);
        assert.equal((await call('/api/notices', { role: 'university_management' })).status, 200);

        const noticeCreate = models.Notice.create;
        const originalActivityCreate = models.Activity.create;
        try {
            models.Activity.create = async () => { throw new Error('controlled activity failure'); };
            const beforeFailedCreate = await models.Notice.countDocuments({});
            const failed = await call('/api/notices', { method: 'POST', role: 'admin', body: { title: 'Must rollback', body: 'Activity fails', category: 'General' } });
            assert.equal(failed.status, 500);
            assert.equal(await models.Notice.countDocuments({}), beforeFailedCreate);
        } finally {
            models.Notice.create = noticeCreate;
            models.Activity.create = originalActivityCreate;
        }
    });

    await database.withTestDatabase(async ({ db, models }) => {
        const ready = await database.verifyRequiredIndexes(db);
        assert.equal(ready.ready, true);
        await require('../../config/identityReadiness').verifyIdentityReadiness();
        const after = await database.inspectTestDatabase(db);
        const counts = Object.fromEntries(after.collections.map(({ name, count }) => [name, count]));
        for (const [name, count] of Object.entries(baseline)) assert.equal(counts[name] || 0, count, `${name} returns to baseline`);
        assert.equal(counts.notices || 0, baseline.notices || 0);
        assert.deepEqual(await models.IdentifierCounter.find({ _id: { $in: ['payment', 'maintenance'] } }).sort('_id').select('_id sequence').lean(), counters);
        assert.deepEqual(await db.collection('identitymigrationmetadata').find({}, { projection: { _id: 1, version: 1, state: 1 } }).toArray(), metadata);
    });
});

