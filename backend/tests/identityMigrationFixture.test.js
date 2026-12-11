'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./integration/helpers/identityMigrationFixture');

const goodEnv = Object.freeze({
    NODE_ENV: 'test',
    HMS_IDENTITY_MIGRATION_URI: fixture.APPROVED_URI
});

test('identity migration rehearsal guard accepts only its explicit dedicated target', () => {
    assert.equal(fixture.assertApprovedEnvironment(goodEnv).name, 'rehearsal');
    for (const uri of [
        'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs',
        'mongodb://127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs',
        'mongodb://127.0.0.1:27018/other?replicaSet=hmsTestRs',
        'mongodb://localhost:27018/hms_test_identity_migration?replicaSet=hmsTestRs',
        'mongodb://127.0.0.1:27018/hms_test_identity_migration?replicaSet=hmsTestRs&retryWrites=true'
    ]) {
        assert.throws(() => fixture.assertApprovedEnvironment({ ...goodEnv, HMS_IDENTITY_MIGRATION_URI: uri }));
    }
    assert.throws(() => fixture.assertApprovedEnvironment({ ...goodEnv, NODE_ENV: 'development' }));
    assert.throws(() => fixture.assertApprovedEnvironment({ NODE_ENV: 'test' }));
});

test('identity rehearsal fixture builders produce disjoint synthetic conflict and migration records', () => {
    const conflicts = fixture.buildConflictFixtures();
    const success = fixture.buildSuccessfulFixtures();
    assert.equal(conflicts.Student.length, 3);
    assert.equal(conflicts.User.length, 2);
    assert.equal(conflicts.HostelApplication.length, 2);
    assert.equal(success.documents.Student.length, 2);
    assert.equal(success.documents.User.length, 4);
    assert.ok(success.documents.User.includes(success.office), 'fixture bundle exposes its Office Staff account for identity assertions');
    assert.ok(success.documents.User.includes(success.disabled), 'fixture bundle exposes its disabled account for identity assertions');
    assert.equal(success.office.role, 'office_staff');
    assert.equal(success.disabled.isActive, false);
    assert.equal(success.documents.HostelApplication.length, 3);
    const applicationIdentityPairs = success.documents.HostelApplication.map(({ registrationNumberKey, academicSessionKey }) =>
        `${registrationNumberKey}:${academicSessionKey}`);
    assert.equal(applicationIdentityPairs.every((pair) => !pair.startsWith('undefined:') && !pair.endsWith(':undefined')), true);
    assert.equal(new Set(applicationIdentityPairs).size, applicationIdentityPairs.length,
        'successful raw-insert fixtures satisfy the prepared legacy compound unique index');
    assert.equal(success.documents.Room.length, 1);
    assert.equal(success.documents.Hostel.length, 1);
    assert.equal(success.documents.Bed.length, 3);
    assert.equal(success.documents.Allotment.length, 1);
    assert.equal(String(success.documents.Room[0].hostelId), String(success.documents.Hostel[0]._id));
    assert.equal(String(success.documents.Allotment[0].studentId), String(success.linkedStudent._id));
    assert.equal(String(success.documents.Allotment[0].roomId), String(success.documents.Room[0]._id));
    assert.equal(String(success.documents.Allotment[0].bedId), String(success.documents.Bed[0]._id));
    assert.equal(success.documents.Room[0].occupied, 1);
    assert.equal(success.documents.Room[0].occupants[0], success.linkedStudent.name);
    assert.equal(success.documents.Payment.length, 1);
    assert.equal(success.documents.MaintenanceTicket.length, 1);
    assert.equal(success.documents.CheckInRecord.length, 1);
    assert.equal(success.documents.RegistrationCode.length, 1);
    assert.equal(success.documents.Activity.length, 1);
    assert.deepEqual(success.documents.IdentifierCounter.map(({ _id, sequence }) => ({ _id, sequence })), [
        { _id: 'payment', sequence: 12 }, { _id: 'maintenance', sequence: 19 }
    ]);
    const ids = [...conflicts.Student, ...conflicts.User, ...conflicts.HostelApplication,
        ...Object.values(success.documents).flat()].map((row) => String(row._id));
    assert.equal(new Set(ids).size, ids.length, 'every synthetic fixture has its own document ID');
    assert.ok(success.linkedStudent.isArchived !== true);
    assert.equal(success.archivedStudent.isArchived, true);
});

test('successful fixture ledger tracks every document from the bundle document map', () => {
    const bundle = fixture.buildSuccessfulFixtures();
    const ownership = fixture.createLedger(bundle.documents);
    const expected = Object.entries(bundle.documents).flatMap(([modelName, rows]) =>
        rows.map((row) => ({ modelName, id: String(row._id) })));

    assert.deepEqual(ownership.entries().map(({ modelName, id }) => ({ modelName, id: String(id) })), expected);
});

test('legacy application index verification accepts prepared non-unique indexes and rejects incompatible options', () => {
    const model = fixture.models().HostelApplication;
    const definitions = model.schema.indexes();
    for (const [keys, schemaOptions] of definitions) {
        const oldUnique = JSON.stringify(Object.entries(keys)) === JSON.stringify(Object.entries({ registrationNumber: 1, academicSession: 1 }))
            || JSON.stringify(Object.entries(keys)) === JSON.stringify(Object.entries({ registrationNumberKey: 1, academicSessionKey: 1 }));
        const options = { ...schemaOptions, ...(oldUnique ? { unique: true } : {}) };
        const preparedIndex = { key: keys, ...(options.unique === true ? { unique: true } : {}) };
        assert.equal(fixture.compatibleLegacyApplicationIndex(preparedIndex, keys, options), true,
            'server index metadata for a prepared schema index remains compatible');
    }

    const ordinary = { key: { status: 1 } };
    assert.equal(fixture.compatibleLegacyApplicationIndex({ ...ordinary, unique: true }, ordinary.key, {}), false,
        'a unique index cannot satisfy a required non-unique index');
    assert.equal(fixture.compatibleLegacyApplicationIndex({ ...ordinary, expireAfterSeconds: 60 }, ordinary.key, {}), false,
        'TTL indexes remain incompatible');
    assert.equal(fixture.compatibleLegacyApplicationIndex({ ...ordinary, partialFilterExpression: { status: 'Pending' } }, ordinary.key, {}), false,
        'partial indexes remain incompatible');
    assert.equal(fixture.compatibleLegacyApplicationIndex({ ...ordinary, collation: { locale: 'en' } }, ordinary.key, {}), false,
        'non-simple collation remains incompatible');
    assert.equal(fixture.compatibleLegacyApplicationIndex({ ...ordinary, key: { status: -1 } }, ordinary.key, {}), false,
        'a different key definition remains incompatible');
});

test('index snapshot comparison is stable when MongoDB returns equivalent index definitions in a different order', async () => {
    const models = fixture.models();
    const data = new Map();
    for (const name of ['Student', 'IdentityClaim', 'HostelApplication']) {
        const collection = models[name].collection.collectionName;
        data.set(collection, [
            { name: 'z_test_index', key: { z: 1 } },
            { name: '_id_', key: { _id: 1 } },
            { name: 'a_test_index', key: { a: 1 } }
        ]);
    }
    const snapshot = await fixture.indexSnapshot({ collection: (name) => ({ listIndexes: () => ({ toArray: async () => data.get(name) }) }) }, models);
    for (const indexes of Object.values(snapshot)) assert.deepEqual(indexes.map((index) => index.name), ['_id_', 'a_test_index', 'z_test_index']);
});

test('fixture insertion rejects bundle-shaped documents and ownership mismatches before opening a transaction', async () => {
    const migration = require('../scripts/migrateIdentity');
    const originalVerify = migration.verifyTargetTopology;
    const db = { databaseName: 'hms_test_identity_migration' };
    let sessionStarts = 0;
    const connection = {
        db, name: 'hms_test_identity_migration', host: '127.0.0.1', port: 27018,
        startSession: async () => { sessionStarts += 1; throw new Error('session must not start'); }
    };
    migration.verifyTargetTopology = async () => true;
    try {
        const bundle = fixture.buildSuccessfulFixtures();
        await assert.rejects(fixture.insertFixtureSet({
            connection, db, documents: bundle, ownership: fixture.createLedger(bundle.documents)
        }), /unknown model or invalid row collection/i);
        await assert.rejects(fixture.insertFixtureSet({
            connection, db, documents: bundle.documents, ownership: fixture.createLedger({})
        }), /exact IDs in their cleanup ownership ledger/i);
        await assert.rejects(fixture.insertFixtureSet({
            connection, db: { databaseName: db.databaseName }, documents: bundle.documents,
            ownership: fixture.createLedger(bundle.documents)
        }), /verified database/i);
        assert.equal(sessionStarts, 0, 'invalid helper arguments are rejected before a transaction can begin');
    } finally {
        migration.verifyTargetTopology = originalVerify;
    }
});

test('fixture insertion maps each model collection and forwards one verified session through commit', async () => {
    const migration = require('../scripts/migrateIdentity');
    const originalVerify = migration.verifyTargetTopology;
    const client = {};
    const persisted = new Map();
    const insertCalls = [];
    let active = false;
    let committed = false;
    let ended = false;
    const session = {
        client,
        hasEnded: false,
        inTransaction: () => active,
        async withTransaction(work) {
            active = true;
            try { await work(); committed = true; }
            finally { active = false; }
        },
        async endSession() { ended = true; this.hasEnded = true; }
    };
    const db = {
        databaseName: 'hms_test_identity_migration',
        collection(name) {
            return {
                async insertMany(rows, options) {
                    assert.equal(active, true);
                    insertCalls.push({ name, rows, options });
                    const values = persisted.get(name) || new Map();
                    for (const row of rows) values.set(String(row._id), row);
                    persisted.set(name, values);
                },
                async findOne(filter) { return persisted.get(name)?.get(String(filter._id)) || null; }
            };
        }
    };
    const connection = {
        db, name: 'hms_test_identity_migration', host: '127.0.0.1', port: 27018,
        getClient: () => client, startSession: async () => session
    };
    const documents = fixture.buildSuccessfulFixtures().documents;
    const ownership = fixture.createLedger(documents);
    migration.verifyTargetTopology = async (actual, target) => {
        assert.equal(actual, connection);
        assert.equal(target.database, 'hms_test_identity_migration');
        return true;
    };
    try {
        assert.equal(await fixture.insertFixtureSet({ connection, db, documents, ownership }), ownership.entries().length);
    } finally {
        migration.verifyTargetTopology = originalVerify;
    }

    assert.equal(committed, true);
    assert.equal(ended, true);
    assert.equal(insertCalls.length, Object.values(documents).filter((rows) => rows.length > 0).length);
    for (const call of insertCalls) {
        assert.equal(call.options.session, session);
        assert.equal(call.options.ordered, true);
        assert.ok(Object.hasOwn(fixture.models(), Object.keys(documents).find((name) =>
            fixture.models()[name].collection.collectionName === call.name)));
    }
    assert.equal([...persisted.values()].reduce((sum, collection) => sum + collection.size, 0), ownership.entries().length);
});

test('all rehearsal write helpers reject an unverified connection before touching its database', async () => {
    let databaseCalls = 0;
    const db = {
        collection() { databaseCalls += 1; throw new Error('database access must not occur'); },
        listCollections() { databaseCalls += 1; throw new Error('database access must not occur'); }
    };
    const unverified = { db, name: 'hms_test_integration', host: '127.0.0.1', port: 27018, startSession() { databaseCalls += 1; } };
    await assert.rejects(fixture.assertTarget(unverified));
    await assert.rejects(fixture.assertEmptyInventory(unverified));
    await assert.rejects(fixture.prepareLegacyIndexes(unverified));
    await assert.rejects(fixture.insertFixtureSet({
        connection: unverified, db, documents: {}, ownership: fixture.createLedger({})
    }));
    await assert.rejects(fixture.cleanupOwned({ connection: unverified, db, ownership: fixture.createLedger({}) }));
    await assert.rejects(fixture.restoreLegacyIndexesAfterControlledFailure({ connection: unverified, db, baseline: {} }));
    assert.equal(databaseCalls, 0);
});

test('legacy index restoration is limited to confirmed controlled failures', () => {
    assert.equal(fixture.shouldRestoreLegacyAfterControlledFailure({
        markerState: 'applying', controlledFailureConfirmed: true, migrationApplied: false
    }), true);
    assert.equal(fixture.shouldRestoreLegacyAfterControlledFailure({
        markerState: 'applying', controlledFailureConfirmed: false, migrationApplied: false
    }), false, 'an unexpected applying marker is preserved for read-only investigation');
    assert.equal(fixture.shouldRestoreLegacyAfterControlledFailure({
        markerState: 'applying', controlledFailureConfirmed: true, migrationApplied: true
    }), false, 'successful migration indexes are never rolled back by outer test cleanup');
    assert.equal(fixture.shouldRestoreLegacyAfterControlledFailure({
        markerState: 'complete', controlledFailureConfirmed: true, migrationApplied: false
    }), false);
});

test('rehearsal cleanup deletes only ledger-owned exact IDs and discovered dependent claims', async () => {
    const migration = require('../scripts/migrateIdentity');
    const mongoose = require('mongoose');
    const originalVerify = migration.verifyTargetTopology;
    const studentId = new mongoose.Types.ObjectId();
    const paymentId = new mongoose.Types.ObjectId();
    const claimId = new mongoose.Types.ObjectId();
    const unrelatedId = new mongoose.Types.ObjectId();
    const paymentCounterId = 'payment';
    const maintenanceCounterId = 'maintenance';
    const deleted = [];
    let claimFilter;
    const db = {
        databaseName: 'hms_test_identity_migration',
        collection(name) {
            return {
                find(filter) {
                    if (name === fixture.models().IdentityClaim.collection.collectionName) claimFilter = filter;
                    return { toArray: async () => name === fixture.models().IdentityClaim.collection.collectionName ? [{ _id: claimId }] : [] };
                },
                async deleteOne(filter) { deleted.push({ name, filter }); return { deletedCount: 1 }; },
                async findOne() { return null; }
            };
        }
    };
    const connection = { name: 'hms_test_identity_migration', host: '127.0.0.1', port: 27018, db };
    const ownership = fixture.createLedger({
        Student: [{ _id: studentId }], Payment: [{ _id: paymentId }],
        IdentifierCounter: [{ _id: paymentCounterId }, { _id: maintenanceCounterId }]
    });

    migration.verifyTargetTopology = async (actual, target) => {
        assert.equal(actual, connection);
        assert.equal(target.database, 'hms_test_identity_migration');
        return true;
    };
    try {
        assert.equal(await fixture.cleanupOwned({ connection, db, ownership }), true);
    } finally {
        migration.verifyTargetTopology = originalVerify;
    }

    assert.ok(claimFilter.$or.some((filter) => String(filter.ownerId.$in[0]) === String(studentId)));
    assert.deepEqual(deleted.map(({ filter }) => Object.keys(filter)), Array.from({ length: 5 }, () => ['_id']));
    assert.deepEqual(new Set(deleted.map(({ filter }) => String(filter._id))),
        new Set([String(studentId), String(paymentId), paymentCounterId, maintenanceCounterId, String(claimId)]));
    assert.equal(deleted.some(({ filter }) => String(filter._id) === String(unrelatedId)), false);
});

test('completed rehearsal cleanup retains only verified synthetic counters linked to completion metadata', async () => {
    const migration = require('../scripts/migrateIdentity');
    const mongoose = require('mongoose');
    const originalVerify = migration.verifyTargetTopology;
    const studentId = new mongoose.Types.ObjectId();
    const activityId = new mongoose.Types.ObjectId();
    const marker = {
        _id: 'canonical-identity-v1', version: 1, state: 'complete', activityId
    };
    const counters = new Map(Object.entries(fixture.SYNTHETIC_COUNTER_SEQUENCES)
        .map(([_id, sequence]) => [_id, { _id, sequence }]));
    const modelSet = fixture.models();
    const names = fixture.collectionNames({}, modelSet);
    const deleted = [];
    const db = {
        databaseName: 'hms_test_identity_migration',
        collection(name) {
            return {
                find: () => ({ toArray: async () => name === 'identitymigrationmetadata' ? [marker] : [] }),
                async findOne(filter) {
                    if (name === modelSet.Activity.collection.collectionName) {
                        return String(filter._id) === String(activityId) && filter.action === 'identity.migration.complete'
                            && filter.resourceId === marker._id
                            ? { _id: activityId, action: 'identity.migration.complete', resourceId: marker._id }
                            : null;
                    }
                    if (name === modelSet.IdentifierCounter.collection.collectionName) {
                        const row = counters.get(String(filter._id));
                        return row?.sequence === filter.sequence ? row : null;
                    }
                    return null;
                },
                async deleteOne(filter) { deleted.push({ name, filter }); return { deletedCount: 1 }; }
            };
        }
    };
    const connection = { name: 'hms_test_identity_migration', host: '127.0.0.1', port: 27018, db };
    const ownership = fixture.createLedger({
        Student: [{ _id: studentId }],
        IdentifierCounter: [{ _id: 'payment' }, { _id: 'maintenance' }]
    });

    migration.verifyTargetTopology = async (actual, target) => {
        assert.equal(actual, connection);
        assert.equal(target.database, 'hms_test_identity_migration');
        return true;
    };
    try {
        assert.deepEqual(names.get('IdentifierCounter'), modelSet.IdentifierCounter.collection.collectionName);
        assert.equal(await fixture.cleanupOwned({
            connection, db, ownership, preserveCounterSequences: fixture.SYNTHETIC_COUNTER_SEQUENCES
        }), true);
    } finally {
        migration.verifyTargetTopology = originalVerify;
    }

    assert.deepEqual(deleted.map(({ filter }) => filter), [{ _id: studentId }]);
    assert.deepEqual([...counters.values()].sort((a, b) => a._id.localeCompare(b._id)), [
        { _id: 'maintenance', sequence: 19 }, { _id: 'payment', sequence: 12 }
    ]);
});
