'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const { APPROVED_URI, CONFIRMATION, REQUIREMENTS, ensureComplaintIndexes, parseArgs, validateConfig } = require('../scripts/prepareDemoComplaintIndexes');

test('Complaint demo-index guard requires the exact URI, test mode, operator confirmation and quiesced writers', () => {
    assert.equal(validateConfig({ uri: APPROVED_URI, nodeEnv: 'test', confirmTarget: CONFIRMATION, writesQuiesced: true }), true);
    for (const input of [
        { uri: 'mongodb://127.0.0.1:27018/hms_demo?replicaSet=hmsTestRs', nodeEnv: 'test', confirmTarget: CONFIRMATION, writesQuiesced: true },
        { uri: APPROVED_URI.replace('27018', '27019'), nodeEnv: 'test', confirmTarget: CONFIRMATION, writesQuiesced: true },
        { uri: APPROVED_URI, nodeEnv: 'development', confirmTarget: CONFIRMATION, writesQuiesced: true },
        { uri: APPROVED_URI, nodeEnv: 'test', confirmTarget: 'hms_demo_v2', writesQuiesced: true },
        { uri: APPROVED_URI, nodeEnv: 'test', confirmTarget: CONFIRMATION, writesQuiesced: false }
    ]) assert.throws(() => validateConfig(input), { name: 'DemoComplaintIndexSafetyError' });
    assert.throws(() => parseArgs([]), /confirm-target/);
    assert.doesNotThrow(() => parseArgs([`--confirm-target=${CONFIRMATION}`, '--writes-quiesced-confirmed']));
});

test('only the three predefined non-unique Complaint indexes can be created', () => {
    assert.equal(mongoose.get('autoIndex'), false);
    assert.equal(mongoose.get('autoCreate'), false);
    assert.equal(REQUIREMENTS.length, 3);
    assert.ok(REQUIREMENTS.every((item) => item.model === 'Complaint' && item.unique === false && !item.partialFilterExpression));
});

function makeDb({ name = 'hms_demo_v2', setName = 'hmsTestRs', primary = '127.0.0.1:27018', writable = true, hosts = ['127.0.0.1:27018'], collections = [], indexes = [], count = 0 } = {}) {
    const writes = [];
    const created = [...indexes];
    const db = {
        databaseName: name,
        admin: () => ({ command: async () => ({ setName, primary, isWritablePrimary: writable, hosts }) }),
        listCollections: (_filter, options) => ({ toArray: async () => { assert.equal(options.nameOnly, false); return collections } }),
        collection: () => ({
            countDocuments: async () => count,
            listIndexes: () => ({ toArray: async () => created }),
            createIndex: async (keys, options) => { writes.push({ keys, options }); created.push({ key: keys, ...options }); return options.name },
        }),
    };
    return { db, writes };
}

test('preparation rejects wrong database, topology, namespace and nonempty collection without writes', async () => {
    for (const options of [
        { name: 'hms_demo' }, { setName: 'wrongRs' }, { primary: 'localhost:27018' },
        { writable: false }, { hosts: ['127.0.0.1:27019'] },
        { collections: [{ name: 'complaints', type: 'view' }] },
        { collections: [{ name: 'complaints', type: 'collection' }], count: 1 },
    ]) {
        const fixture = makeDb(options);
        await assert.rejects(ensureComplaintIndexes(fixture.db));
        assert.deepEqual(fixture.writes, []);
    }
});

test('preparation adds only missing compatible indexes to an empty collection and preserves existing indexes', async () => {
    const existing = { name: 'existing_complaint_index', key: REQUIREMENTS[0].keys, unique: false };
    const fixture = makeDb({ collections: [{ name: 'complaints', type: 'collection' }], indexes: [{ name: '_id_', key: { _id: 1 } }, existing] });
    assert.equal(await ensureComplaintIndexes(fixture.db), true);
    assert.equal(fixture.writes.length, 2);
    assert.ok(fixture.writes.every(({ options }) => options.unique === false && typeof options.name === 'string'));
    assert.ok(fixture.writes.every(({ keys }) => REQUIREMENTS.some((item) => JSON.stringify(item.keys) === JSON.stringify(keys))));
    assert.equal(fixture.writes.some(({ keys }) => JSON.stringify(keys) === JSON.stringify(existing.key)), false);
});

test('preparation rejects incompatible same-key indexes without replacing or adding any index', async () => {
    const incompatible = { key: REQUIREMENTS[0].keys, unique: true };
    const fixture = makeDb({ collections: [{ name: 'complaints', type: 'collection' }], indexes: [incompatible] });
    await assert.rejects(ensureComplaintIndexes(fixture.db), /incompatible Complaint index/);
    assert.deepEqual(fixture.writes, []);
});

test('preparation preflights generated index-name collisions before adding any index', async () => {
    const desiredName = 'complaint_status_created_at__id_lookup';
    const fixture = makeDb({ collections: [{ name: 'complaints', type: 'collection' }], indexes: [{ name: desiredName, key: { unrelated: 1 }, unique: false }] });
    await assert.rejects(ensureComplaintIndexes(fixture.db), /incompatible Complaint index name/);
    assert.deepEqual(fixture.writes, []);
});

test('an absent Complaint collection is initialized only by the three additive index creations', async () => {
    const fixture = makeDb();
    assert.equal(await ensureComplaintIndexes(fixture.db), true);
    assert.equal(fixture.writes.length, 3);
    assert.ok(fixture.writes.every(({ options }) => options.unique === false));
});
