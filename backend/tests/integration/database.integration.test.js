'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');

const TEST_URI = database.APPROVED.uri;
const validEnvironment = () => ({ NODE_ENV: 'test', MONGO_URI: TEST_URI });

test('integration configuration guard accepts only the approved isolated test URI', () => {
    assert.deepEqual(database.validateIntegrationConfig(validEnvironment()), database.APPROVED);

    const invalidEnvironments = [
        {},
        { NODE_ENV: 'development', MONGO_URI: TEST_URI },
        { NODE_ENV: 'test' },
        { NODE_ENV: 'test', MONGO_URI: 'not a MongoDB URI' },
        { NODE_ENV: 'test', MONGO_URI: 'mongodb://localhost:27018/hms_test_integration?replicaSet=hmsTestRs' },
        { NODE_ENV: 'test', MONGO_URI: 'mongodb://127.0.0.1:27017/hms_test_integration?replicaSet=hmsTestRs' },
        { NODE_ENV: 'test', MONGO_URI: 'mongodb://127.0.0.1:27018/hms_development?replicaSet=hmsTestRs' },
        { NODE_ENV: 'test', MONGO_URI: 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=other' },
        { NODE_ENV: 'test', MONGO_URI: `${TEST_URI}&retryWrites=true` },
        { NODE_ENV: 'test', MONGO_URI: 'mongodb://user:password@127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs' },
        { NODE_ENV: 'test', MONGO_URI: 'mongodb://127.0.0.1:27018,127.0.0.1:27019/hms_test_integration?replicaSet=hmsTestRs' }
    ];

    for (const environment of invalidEnvironments) {
        assert.throws(() => database.validateIntegrationConfig(environment), /Integration database safety check failed/);
    }
});

test('failed topology verification prevents the guarded operation from starting', async () => {
    let operationStarted = false;
    await assert.rejects(database.performAfterVerification(
        async () => { throw new Error('topology rejected'); },
        async () => { operationStarted = true; }
    ), /topology rejected/);
    assert.equal(operationStarted, false);
});

test('an unverified database cannot start a write transaction or invoke its callback', async () => {
    const mongoose = require('mongoose');
    const originalStartSession = mongoose.startSession;
    let sessionStarted = false;
    let callbackStarted = false;
    mongoose.startSession = async () => {
        sessionStarted = true;
        throw new Error('startSession must not run');
    };
    try {
        await assert.rejects(
            database.withVerifiedTransaction({ databaseName: database.APPROVED.databaseName }, async () => {
                callbackStarted = true;
            }),
            /verified connection to the approved test database/
        );
    } finally {
        mongoose.startSession = originalStartSession;
    }
    assert.equal(sessionStarted, false);
    assert.equal(callbackStarted, false);
});

test('transaction fixture session validation requires the approved active session', () => {
    const client = {};
    const activeSession = { client, hasEnded: false, inTransaction: () => true };
    assert.equal(database.validateTransactionSession(activeSession, client), undefined);
    assert.throws(() => database.validateTransactionSession({ ...activeSession, client: {} }, client), /approved MongoDB connection/);
    assert.throws(() => database.validateTransactionSession({ ...activeSession, hasEnded: true }, client), /approved MongoDB connection/);
    assert.throws(() => database.validateTransactionSession({ ...activeSession, inTransaction: () => false }, client), /approved MongoDB connection/);
});

test('approved isolated replica set is a writable primary and database inventory is read-only', { timeout: 120_000 }, async () => {
    const context = await database.connectTestDatabase();
    try {
        assert.equal(context.db.databaseName, database.APPROVED.databaseName);
        assert.deepEqual(context.topology, {
            databaseName: database.APPROVED.databaseName,
            replicaSetName: database.APPROVED.replicaSet,
            memberAddress: database.APPROVED.memberAddress,
            memberState: 'PRIMARY',
            isWritablePrimary: true
        });
        const summary = await database.inspectTestDatabase(context.db);
        assert.equal(summary.databaseName, database.APPROVED.databaseName);
        assert.ok(Array.isArray(summary.collections));
        assert.ok(summary.collections.every((collection) => Number.isInteger(collection.count) && collection.count >= 0));
    } finally {
        await database.disconnectTestDatabase(context);
    }
});

test('verified test replica set commits and rolls back fixture writes', { timeout: 120_000 }, async () => {
    await database.withTestDatabase(async ({ mongoose, models, fixtures, db }) => {
        await database.ensureTestCollection(db, 'Activity');
        const committedId = new mongoose.Types.ObjectId();
        const rolledBackId = new mongoose.Types.ObjectId();
        await database.withVerifiedTransaction(db, async (session) => {
            await fixtures.create('Activity', {
                _id: committedId,
                text: database.uniqueTestIdentifier('transaction-commit')
            }, { session });
        });
        assert.ok(await models.Activity.exists({ _id: committedId }));

        await assert.rejects(database.withVerifiedTransaction(db, async (session) => {
                await fixtures.create('Activity', {
                    _id: rolledBackId,
                    text: database.uniqueTestIdentifier('transaction-rollback')
                }, { session });
                throw new Error('Intentional integration-test abort.');
        }), /Intentional integration-test abort/);
        assert.equal(await models.Activity.exists({ _id: rolledBackId }), null);
    });
});

test('required unique indexes can be prepared and verified in the guarded test database', { timeout: 120_000 }, async () => {
    await database.withTestDatabase(async ({ db }) => {
        const prepared = await database.prepareRequiredIndexes(db);
        assert.equal(prepared.ready, true);
        assert.equal(prepared.available.length, database.REQUIRED_TEST_INDEXES.length);
        assert.deepEqual(prepared.missing, []);

        const verified = await database.verifyRequiredIndexes(db);
        assert.equal(verified.ready, true);
        assert.deepEqual(verified.missing, []);
    });
});

test('production startup readiness verifies transaction support, all required indexes, and counters read-only', { timeout: 120_000 }, async () => {
    await database.withTestDatabase(async ({ db }) => {
        const readiness = require('../../config/databaseReadiness');
        const { verifyIndexReadiness } = require('../../config/indexReadiness');

        assert.equal(await readiness.verifyTransactionReadiness(), true);
        assert.equal(await verifyIndexReadiness(), true);
        const counters = await readiness.verifyIdentifierCounterReadiness();
        assert.equal(counters.payment.counterId, 'payment');
        assert.equal(counters.maintenance.counterId, 'maintenance');
        assert.ok(counters.payment.sequence >= counters.payment.minimumSequence);
        assert.ok(counters.maintenance.sequence >= counters.maintenance.minimumSequence);
    });
});

test('identifier counters preserve allocations made after initial preparation', { timeout: 120_000 }, async () => {
    await database.withTestDatabase(async ({ db, models }) => {
        await database.prepareRequiredIndexes(db);
        const initial = await database.prepareIdentifierCounters(db);
        const { IDENTIFIERS, allocateIdentifier } = require('../../utils/identifiers');
        const allocated = {};
        const advanced = {};

        for (const kind of ['payment', 'maintenance']) {
            allocated[kind] = await allocateIdentifier(kind);
            advanced[kind] = await models.IdentifierCounter.collection.findOne({ _id: IDENTIFIERS[kind].counterId });
            assert.ok(advanced[kind]);
            assert.ok(advanced[kind].sequence > initial[kind].sequence);
            assert.equal(allocated[kind], `${IDENTIFIERS[kind].prefix}${IDENTIFIERS[kind].offset + advanced[kind].sequence}`);
        }

        const preparedAgain = await database.prepareIdentifierCounters(db);

        for (const kind of ['payment', 'maintenance']) {
            assert.equal(Number.isSafeInteger(initial[kind].sequence), true);
            assert.ok(initial[kind].sequence >= initial[kind].minimumSequence);
            assert.equal(preparedAgain[kind].sequence, advanced[kind].sequence);
            assert.equal(typeof initial[kind].nextIdentifier, 'string');
        }
    });
});
