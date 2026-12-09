'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { APPROVED_URI, REQUIREMENTS, ensureNoticeIndexes, validateConfig } = require('../scripts/prepareDemoNoticeIndexes');

test('demo Notice index guard accepts only exact hms_demo_v2 target and explicit quiescence confirmation', () => {
    assert.equal(validateConfig({ uri: APPROVED_URI, nodeEnv: 'test', confirmTarget: 'DEMO_V2:hms_demo_v2', writesQuiesced: true }), true);
    for (const input of [
        { uri: 'mongodb://127.0.0.1:27018/hms_demo?replicaSet=hmsTestRs', nodeEnv: 'test', confirmTarget: 'DEMO_V2:hms_demo_v2', writesQuiesced: true },
        { uri: APPROVED_URI, nodeEnv: 'development', confirmTarget: 'DEMO_V2:hms_demo_v2', writesQuiesced: true },
        { uri: APPROVED_URI, nodeEnv: 'test', confirmTarget: '', writesQuiesced: true },
        { uri: APPROVED_URI, nodeEnv: 'test', confirmTarget: 'DEMO_V2:hms_demo_v2', writesQuiesced: false }
    ]) assert.throws(() => validateConfig(input), { name: 'DemoNoticeIndexSafetyError' });
});

test('only the two predefined non-unique Notice indexes are eligible', () => {
    assert.equal(REQUIREMENTS.length, 2);
    assert.ok(REQUIREMENTS.every((item) => item.model === 'Notice' && item.unique === false));
});

test('demo index preparation rejects wrong database, topology and nonempty Notice collection before index writes', async () => {
    const calls = [];
    const makeDb = ({ name = 'hms_demo_v2', setName = 'hmsTestRs', primary = true, populated = false } = {}) => ({
        databaseName: name,
        admin: () => ({ command: async () => ({ setName, isWritablePrimary: primary, hosts: ['127.0.0.1:27018'] }) }),
        listCollections: () => ({ toArray: async () => [{ name: 'notices' }] }),
        collection: () => ({ countDocuments: async () => populated ? 1 : 0, listIndexes: () => ({ toArray: async () => [] }), createIndex: async (...args) => calls.push(args) })
    });
    await assert.rejects(ensureNoticeIndexes(makeDb({ name: 'hms_demo' })), /identity/);
    await assert.rejects(ensureNoticeIndexes(makeDb({ setName: 'otherRs' })), /primary/);
    await assert.rejects(ensureNoticeIndexes(makeDb({ populated: true })), /empty notices collection/);
    assert.deepEqual(calls, []);
});

test('demo index preparation never replaces an incompatible same-key index', async () => {
    const calls = [];
    const db = {
        databaseName: 'hms_demo_v2', admin: () => ({ command: async () => ({ setName: 'hmsTestRs', isWritablePrimary: true, hosts: ['127.0.0.1:27018'] }) }),
        listCollections: () => ({ toArray: async () => [{ name: 'notices' }] }),
        collection: () => ({ countDocuments: async () => 0, listIndexes: () => ({ toArray: async () => [{ key: REQUIREMENTS[0].keys, unique: true }] }), createIndex: async (...args) => calls.push(args) })
    };
    await assert.rejects(ensureNoticeIndexes(db), /incompatible Notice index/);
    assert.deepEqual(calls, []);
});
