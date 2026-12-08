'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const rehearsal = require('./helpers/identityMigrationFixture');
const migration = require('../../scripts/migrateIdentity');
const identity = require('../../utils/identityMigration');
const { normalizeEmailKey, normalizeRegistrationNumberKey, normalizeApplicationIdentitySessionKey } = require('../../utils/canonicalIdentity');

const TIMEOUT_MS = 180_000;
const APPLY_CONFIRMATIONS = Object.freeze({
    target: 'REHEARSAL:hms_test_identity_migration',
    backup: true,
    quiescent: true,
    applicationTrafficDisabled: true
});
const MIGRATION_ENV = Object.freeze({ NODE_ENV: 'test', APPLICATIONS_ENABLED: 'false' });
const legacyApplicationIndexes = migration.MODELS.HostelApplication.schema.indexes();
const sameKey = (left, right) => JSON.stringify(Object.entries(left || {})) === JSON.stringify(Object.entries(right || {}));

const runMigration = (connection, mode) => migration.runIdentityMigration({
    connection,
    targetName: 'rehearsal',
    mode,
    uri: rehearsal.APPROVED_URI,
    env: MIGRATION_ENV,
    confirmations: mode === 'apply' ? APPLY_CONFIRMATIONS : {}
});

const removeExact = async (connection, collectionName, id, filter = {}) => {
    await rehearsal.assertTarget(connection);
    await connection.db.collection(collectionName).deleteOne({ _id: id, ...filter });
    if (await connection.db.collection(collectionName).findOne({ _id: id }, { projection: { _id: 1 } })) {
        throw new Error('The exact temporary identity rehearsal record could not be removed.');
    }
};

const assertNoTargetWrites = async (connection, before, beforeIndexes, message) => {
    assert.deepEqual(await rehearsal.snapshotDatabase(connection), before, message);
    assert.deepEqual(await rehearsal.indexSnapshot(connection.db), beforeIndexes, 'dry-run and blocked apply preserve physical index definitions');
};

const assertCompletedRehearsalIntegrity = async ({ connection, db, models }) => {
    await rehearsal.assertTarget(connection);
    const metadataRows = await db.collection(identity.METADATA_COLLECTION).find({}).toArray();
    assert.equal(metadataRows.length, 1, 'completed rehearsal has exactly one migration metadata record');
    const metadata = metadataRows[0];
    assert.equal(metadata._id, identity.IDENTITY_MIGRATION_ID);
    assert.equal(metadata.version, 1);
    assert.equal(metadata.state, 'complete');
    assert.ok(metadata.activityId);

    for (const modelName of rehearsal.MODEL_NAMES) {
        if (modelName === 'Activity' || modelName === 'IdentifierCounter') continue;
        assert.equal(await models[modelName].countDocuments({}), 0, `${modelName} has no leftover rehearsal fixtures`);
    }
    const activities = await models.Activity.find({}).select('_id action resourceType resourceId').lean();
    assert.equal(activities.length, 1, 'only the durable migration Activity remains');
    assert.equal(String(activities[0]._id), String(metadata.activityId));
    assert.equal(activities[0].action, 'identity.migration.complete');
    assert.equal(activities[0].resourceType, 'identity_migration');
    assert.equal(activities[0].resourceId, identity.IDENTITY_MIGRATION_ID);

    const counters = await models.IdentifierCounter.find({}).sort({ _id: 1 }).lean();
    assert.deepEqual(counters.map(({ _id, sequence }) => ({ _id, sequence })), [
        { _id: 'maintenance', sequence: rehearsal.SYNTHETIC_COUNTER_SEQUENCES.maintenance },
        { _id: 'payment', sequence: rehearsal.SYNTHETIC_COUNTER_SEQUENCES.payment }
    ], 'the two exact synthetic counter documents persist unchanged');

    const knownCollections = new Set([
        ...rehearsal.collectionNames(db, models).values(), identity.METADATA_COLLECTION
    ]);
    for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
        if (name.startsWith('system.') || knownCollections.has(name)) continue;
        assert.equal(await db.collection(name).countDocuments({}), 0, `unexpected collection ${name} is empty`);
    }
    const indexResult = await identity.inspectIdentityIndexes(db, models);
    assert.equal(indexResult.missing.length, 0);
    assert.equal(indexResult.obsolete.length, 0);
    await identity.verifyIdentityDatabaseReadiness({ db, models });
    return true;
};

const createIndexFailure = (db, targetCollection, targetKey) => {
    const originalCollection = db.collection;
    let injected = false;
    db.collection = function guardedCollection(name, ...args) {
        const collection = originalCollection.call(this, name, ...args);
        if (name === targetCollection) {
            const originalCreateIndex = collection.createIndex;
            collection.createIndex = function failOneApprovedIndex(keys, ...createArgs) {
                if (!injected && sameKey(keys, targetKey)) {
                    injected = true;
                    throw new Error('C5.1 controlled index preparation failure');
                }
                return originalCreateIndex.call(this, keys, ...createArgs);
            };
        }
        return collection;
    };
    return {
        wasInjected: () => injected,
        restore() { db.collection = originalCollection; }
    };
};

const withIdentityDatabase = async (work) => {
    rehearsal.assertApprovedEnvironment();
    if (mongoose.connection.readyState !== 0) {
        throw new Error('Identity rehearsal requires an otherwise disconnected Mongoose process.');
    }
    mongoose.set('autoIndex', false);
    mongoose.set('autoCreate', false);
    await mongoose.connect(rehearsal.APPROVED_URI, {
        autoIndex: false,
        autoCreate: false,
        serverSelectionTimeoutMS: 10_000,
        connectTimeoutMS: 5_000,
        socketTimeoutMS: 30_000,
        readPreference: 'primary'
    });
    const connection = mongoose.connection;
    let failure;
    try {
        await rehearsal.assertTarget(connection);
        return await work({ connection, db: connection.db, models: rehearsal.models() });
    } catch (error) {
        failure = error;
        throw error;
    } finally {
        if (mongoose.connection.readyState !== 0) {
            try { await mongoose.disconnect(); }
            catch (cleanupError) {
                if (failure) throw new AggregateError([failure, cleanupError], 'Identity rehearsal and connection cleanup failed.', { cause: failure });
                throw new Error('Identity rehearsal finished but the approved test database connection could not be closed.', { cause: cleanupError });
            }
        }
    }
};

test('canonical identity migration rehearsal is isolated, conflict-safe, atomic, and repeatable', { timeout: TIMEOUT_MS }, async (t) => {
    await withIdentityDatabase(async ({ connection, db, models }) => {
        const inventory = await identity.loadIdentityInventory(db);
        const state = identity.classifyIdentityMigrationState(inventory);

        if (state === 'complete') {
            await assertCompletedRehearsalIntegrity({ connection, db, models });
            await t.test('completed rehearsal verifies as a read-only no-op on repeated dry-run and apply', async () => {
                const before = await rehearsal.snapshotDatabase(connection);
                const beforeIndexes = await rehearsal.indexSnapshot(db);
                const activitiesBefore = await models.Activity.countDocuments({ action: 'identity.migration.complete' });
                const dry = await runMigration(connection, 'dry-run');
                const apply = await runMigration(connection, 'apply');
                assert.equal(dry.state, 'verified-no-op');
                assert.equal(apply.state, 'verified-no-op');
                assert.equal(dry.writesPerformed, false);
                assert.equal(apply.writesPerformed, false);
                assert.deepEqual(await rehearsal.snapshotDatabase(connection), before);
                assert.deepEqual(await rehearsal.indexSnapshot(db), beforeIndexes);
                assert.equal(await models.Activity.countDocuments({ action: 'identity.migration.complete' }), activitiesBefore);
                await assertCompletedRehearsalIntegrity({ connection, db, models });
            });
            return;
        }

        assert.equal(state, 'legacy', 'unknown or partially migrated state is a blocker, not a rehearsal reset target');
        await rehearsal.assertEmptyInventory(connection, models);
        await rehearsal.prepareLegacyIndexes(connection, models);
        const legacyIndexes = await rehearsal.indexSnapshot(db, models);

        await t.test('dry-run and conflict apply report normalized identity conflicts without changing records or indexes', async () => {
            const documents = rehearsal.buildConflictFixtures();
            const ownership = rehearsal.createLedger(documents);
            try {
                await rehearsal.insertFixtureSet({ connection, db, documents, ownership });
                const before = await rehearsal.snapshotDatabase(connection);
                const beforeIndexes = await rehearsal.indexSnapshot(db, models);
                const dry = await runMigration(connection, 'dry-run');
                const applied = await runMigration(connection, 'apply');
                assert.equal(dry.state, 'blocked');
                assert.equal(dry.writesPerformed, false);
                assert.ok(dry.conflicts.some((item) => item.code === 'duplicate-student-registration'));
                assert.ok(dry.conflicts.some((item) => item.code === 'unrelated-cross-collection-email-conflict'));
                assert.ok(dry.conflicts.some((item) => item.code === 'duplicate-verified-application-identity'));
                assert.equal(applied.state, 'blocked');
                assert.equal(applied.writesPerformed, false);
                await assertNoTargetWrites(connection, before, beforeIndexes, 'conflict apply is read-only');
                assert.equal(await db.collection(identity.METADATA_COLLECTION).countDocuments({}), 0);
            } finally {
                await rehearsal.cleanupOwned({ connection, db, ownership });
            }
        });

        await t.test('unknown, duplicate, incomplete metadata and unsupported claim state fail closed without repair', async () => {
            const metadataCollection = db.collection(identity.METADATA_COLLECTION);
            const rows = [
                [{ _id: 'c51-unknown-metadata', version: 1, state: 'complete' }],
                [{ _id: identity.IDENTITY_MIGRATION_ID, version: 1, state: 'applying' }],
                [
                    { _id: identity.IDENTITY_MIGRATION_ID, version: 1, state: 'complete' },
                    { _id: 'c51-duplicate-metadata', version: 1, state: 'complete' }
                ]
            ];
            let unsupportedClaim;
            try {
                for (const metadataRows of rows) {
                    await rehearsal.assertTarget(connection);
                    await metadataCollection.insertMany(metadataRows, { ordered: true });
                    await assert.rejects(runMigration(connection, 'dry-run'));
                    for (const row of metadataRows) {
                        await removeExact(connection, identity.METADATA_COLLECTION, row._id, { version: row.version, state: row.state });
                    }
                }

                unsupportedClaim = {
                    _id: new mongoose.Types.ObjectId(), kind: 'email', normalizedValue: 'orphan@integration.invalid',
                    ownerType: 'user', ownerId: new mongoose.Types.ObjectId(), state: 'released',
                    isRegistrationAlias: false
                };
                await rehearsal.assertTarget(connection);
                await db.collection(models.IdentityClaim.collection.collectionName).insertOne(unsupportedClaim);
                await assert.rejects(runMigration(connection, 'apply'));
                await removeExact(connection, models.IdentityClaim.collection.collectionName, unsupportedClaim._id);
                assert.equal(await db.collection(identity.METADATA_COLLECTION).countDocuments({}), 0);
            } finally {
                if (unsupportedClaim) {
                    await removeExact(connection, models.IdentityClaim.collection.collectionName, unsupportedClaim._id);
                }
                for (const metadataRows of rows) {
                    for (const row of metadataRows) {
                        await removeExact(connection, identity.METADATA_COLLECTION, row._id, { version: row.version, state: row.state });
                    }
                }
            }
        });

        const documents = rehearsal.buildSuccessfulFixtures();
        const ownership = rehearsal.createLedger(documents.documents);
        const protectedCollections = ['hostels', 'rooms', 'beds', 'allotments', 'payments', 'maintenancetickets', 'checkinrecords', 'registrationcodes', 'identifiercounters'];
        let fixtureBefore;
        let controlledFailurePending = false;
        let migrationApplied = false;
        let completionMarkerRestorePending = false;
        let dependentRehearsalBlocked = false;
        try {
            await rehearsal.insertFixtureSet({ connection, db, documents: documents.documents, ownership });
            fixtureBefore = await rehearsal.snapshotDatabase(connection);
            const protectedBefore = Object.fromEntries(protectedCollections.map((name) => [name, fixtureBefore[name]]));

            await t.test('dry-run reports a valid synthetic legacy inventory without writing documents or indexes', async () => {
                const before = await rehearsal.snapshotDatabase(connection);
                const beforeIndexes = await rehearsal.indexSnapshot(db, models);
            const readinessIndexes = await identity.inspectIdentityIndexes(db, models);
            assert.ok(readinessIndexes.missing.length > 0, 'a legacy target is missing canonical identity indexes before migration');
            await assert.rejects(identity.verifyIdentityDatabaseReadiness({ db, models }),
                /identity indexes|incomplete|unavailable/i, 'the unmigrated legacy database is not application-ready');
                const result = await runMigration(connection, 'dry-run');
                assert.equal(result.mode, 'dry-run');
                assert.equal(result.writesPerformed, false);
                assert.equal(result.conflictCount, 0);
                assert.equal(result.inventory.students, documents.documents.Student.length);
                assert.equal(result.inventory.users, documents.documents.User.length);
                assert.equal(result.inventory.applications, documents.documents.HostelApplication.length);
                assert.deepEqual(await rehearsal.snapshotDatabase(connection), before);
                assert.deepEqual(await rehearsal.indexSnapshot(db, models), beforeIndexes);
            });

        await t.test('real readiness rejects incompatible indexes and partial index preparation restores exact rehearsal changes', async (t) => {
                if (dependentRehearsalBlocked) {
                    t.skip('A prior unexpected migration state prevented safe continuation.');
                    return;
                }
                const before = await rehearsal.snapshotDatabase(connection);
                const studentCollection = db.collection(models.Student.collection.collectionName);
                const incompatibleIndexName = 'c51_incompatible_registration_key_' + new mongoose.Types.ObjectId().toString();
                let incompatibleIndexCreated = false;
                try {
                    await rehearsal.assertTarget(connection);
                    await studentCollection.createIndex({ registrationNumberKey: 1 }, { name: incompatibleIndexName });
                    incompatibleIndexCreated = true;
                    const actual = (await studentCollection.listIndexes().toArray()).filter((index) => index.name === incompatibleIndexName);
                    assert.equal(actual.length, 1);
                    assert.equal(sameKey(actual[0].key, { registrationNumberKey: 1 }), true);
                    assert.notEqual(actual[0].unique, true);
                    await assert.rejects(identity.verifyIdentityIndexes(db, models), /incompatible index/i,
                        'readiness rejects the real physical index because it lacks unique enforcement');
                    await assert.rejects(identity.verifyIdentityDatabaseReadiness({ db, models }), /incompatible index/i,
                        'database readiness rejects incorrect physical index options');
                } finally {
                    if (incompatibleIndexCreated) {
                        await rehearsal.assertTarget(connection);
                        const current = (await studentCollection.listIndexes().toArray()).filter((index) => index.name === incompatibleIndexName);
                        assert.equal(current.length, 1, 'only the exact temporary test index may be removed');
                        assert.equal(sameKey(current[0].key, { registrationNumberKey: 1 }), true);
                        assert.notEqual(current[0].unique, true);
                        await studentCollection.dropIndex(incompatibleIndexName);
                        assert.equal((await studentCollection.listIndexes().toArray()).some((index) => index.name === incompatibleIndexName), false);
                    }
                }
                assert.deepEqual(await rehearsal.indexSnapshot(db, models), legacyIndexes,
                    'the temporary incompatible index is removed and all pre-existing definitions remain intact');

                const fault = createIndexFailure(db, models.IdentityClaim.collection.collectionName,
                    { ownerType: 1, ownerId: 1, kind: 1, createdAt: -1 });
                try {
                    try {
                        await assert.rejects(runMigration(connection, 'apply'), /Additive identity index preparation failed/i);
                        assert.equal(fault.wasInjected(), true, 'the requested index failure injection was reached');
                        controlledFailurePending = true;
                    } catch (error) {
                        dependentRehearsalBlocked = true;
                        throw error;
                    }
                } finally { fault.restore(); }
                const marker = await db.collection(identity.METADATA_COLLECTION).findOne({ _id: identity.IDENTITY_MIGRATION_ID });
                assert.equal(marker?.state, 'applying');
                await assert.rejects(identity.verifyIdentityDatabaseReadiness({ db, models }));
                assert.equal(await db.collection(models.IdentityClaim.collection.collectionName).countDocuments({}), 0);
                await rehearsal.restoreLegacyIndexesAfterControlledFailure({ connection, db, baseline: legacyIndexes });
                controlledFailurePending = false;
                assert.deepEqual(await rehearsal.snapshotDatabase(connection), before);
                assert.deepEqual(await rehearsal.indexSnapshot(db, models), legacyIndexes);
            });

            await t.test('required Activity failure rolls back the identity document transaction and leaves readiness closed', async (t) => {
                if (dependentRehearsalBlocked) {
                    t.skip('A prior unexpected migration state prevented safe continuation.');
                    return;
                }
                const before = await rehearsal.snapshotDatabase(connection);
                const beforeIndexes = await rehearsal.indexSnapshot(db, models);
                const originalCreate = migration.MODELS.Activity.create;
                let activityFailureInjected = false;
                migration.MODELS.Activity.create = async function injectedRequiredActivityFailure() {
                    activityFailureInjected = true;
                    throw new Error('C5.1 controlled required Activity failure');
                };
                let applyError;
                try {
                    try { await runMigration(connection, 'apply'); }
                    catch (error) { applyError = error; }
                    if (!activityFailureInjected) {
                        dependentRehearsalBlocked = true;
                        if (applyError) throw applyError;
                        throw new Error('Migration unexpectedly completed before the transactional Activity failure injection.');
                    }
                    assert.ok(applyError, 'the injected transactional Activity failure rejects migration apply');
                    controlledFailurePending = true;
                } catch (error) {
                    dependentRehearsalBlocked = true;
                    throw error;
                } finally { migration.MODELS.Activity.create = originalCreate; }
                const marker = await db.collection(identity.METADATA_COLLECTION).findOne({ _id: identity.IDENTITY_MIGRATION_ID });
                assert.equal(marker?.state, 'applying');
                assert.equal(await db.collection(models.IdentityClaim.collection.collectionName).countDocuments({}), 0);
                const untouchedStudent = await models.Student.findById(documents.linkedStudent._id).lean();
                assert.equal(untouchedStudent.registrationNumberKey, undefined);
                assert.equal(untouchedStudent.email, documents.linkedStudent.email);
                await assert.rejects(identity.verifyIdentityDatabaseReadiness({ db, models }));
                await rehearsal.restoreLegacyIndexesAfterControlledFailure({ connection, db, baseline: legacyIndexes });
                controlledFailurePending = false;
                assert.deepEqual(await rehearsal.snapshotDatabase(connection), before);
                assert.deepEqual(await rehearsal.indexSnapshot(db, models), beforeIndexes);
            });

            await t.test('successful migration preserves identities, legacy claims, protected data, and counter values', async (t) => {
                if (dependentRehearsalBlocked) {
                    t.skip('A prior unexpected migration state prevented safe continuation.');
                    return;
                }
                let result;
                try { result = await runMigration(connection, 'apply'); }
                catch (error) { dependentRehearsalBlocked = true; throw error; }
                migrationApplied = result.state === 'applied-and-verified';
                assert.equal(result.state, 'applied-and-verified');
                assert.equal(result.ready.ready, true);

                const student = await models.Student.findById(documents.linkedStudent._id).lean();
                const user = await models.User.findById(documents.linked._id).lean();
                const archived = await models.Student.findById(documents.archivedStudent._id).lean();
                assert.equal(student.registrationNumberKey, normalizeRegistrationNumberKey(documents.linkedStudent.registrationNumber));
                assert.equal(student.email, normalizeEmailKey(documents.linkedStudent.email));
                assert.equal(user.email, normalizeEmailKey(documents.linked.email));
                assert.equal(user.studentId.toString(), student._id.toString());
                assert.equal(archived.isArchived, true);
                assert.equal(archived.registrationNumberKey, normalizeRegistrationNumberKey(archived.registrationNumber));

                const claims = await models.IdentityClaim.find({}).lean();
                const claimFor = (kind, ownerType, ownerId) => claims.find((claim) => claim.kind === kind
                    && claim.ownerType === ownerType && String(claim.ownerId) === String(ownerId) && claim.state === 'reserved');
                assert.ok(claimFor('student_registration', 'student', student._id));
                assert.equal(claimFor('email', 'student', student._id)?.linkedUserId?.toString(), user._id.toString());
                assert.ok(claimFor('email', 'user', documents.admin._id));
                assert.ok(claimFor('email', 'user', documents.office._id));
                assert.ok(claimFor('email', 'user', documents.disabled._id));
                assert.ok(claimFor('student_registration', 'student', archived._id));
                assert.ok(claimFor('email', 'student', archived._id));
                for (const app of [documents.rejected, documents.approved]) {
                    const expected = normalizeApplicationIdentitySessionKey(app.registrationNumber, app.academicSession);
                    assert.equal(claimFor('verified_application', 'hostel_application', app._id)?.normalizedValue, expected);
                }
                assert.equal(claims.some((claim) => String(claim.ownerId) === String(documents.pending._id)), false,
                    'unverified applications do not reserve identity');
                assert.equal(await models.IdentityClaim.countDocuments({ ownerId: documents.linkedStudent._id, kind: 'email' }), 1,
                    'linked Student/User has one shared email ownership claim');

                const metadata = await db.collection(identity.METADATA_COLLECTION).findOne({ _id: identity.IDENTITY_MIGRATION_ID });
                assert.equal(metadata?.version, 1);
                assert.equal(metadata?.state, 'complete');
                assert.ok(metadata?.activityId);
                assert.equal(await models.Activity.countDocuments({ action: 'identity.migration.complete' }), 1);

                const preservedHostel = await models.Hostel.findById(documents.hostel._id).lean();
                const preservedRoom = await models.Room.findById(documents.room._id).lean();
                const preservedBeds = await models.Bed.find({ roomId: documents.room._id }).sort({ label: 1 }).lean();
                const preservedAllotment = await models.Allotment.findById(documents.allotment._id).lean();
                assert.equal(String(preservedRoom.hostelId), String(preservedHostel._id));
                assert.deepEqual(preservedBeds.map(({ label }) => label), ['A', 'B', 'C']);
                assert.equal(String(preservedAllotment.studentId), String(student._id));
                assert.equal(String(preservedAllotment.roomId), String(preservedRoom._id));
                assert.equal(String(preservedAllotment.bedId), String(preservedBeds[0]._id));
                assert.equal(preservedAllotment.status, 'active');
                assert.equal(preservedAllotment.assignmentResolution, 'verified');

                const counters = await models.IdentifierCounter.find({ _id: { $in: ['payment', 'maintenance'] } }).sort({ _id: 1 }).lean();
                assert.deepEqual(counters.map(({ _id, sequence }) => ({ _id, sequence })), [
                    { _id: 'maintenance', sequence: 19 }, { _id: 'payment', sequence: 12 }
                ]);
                const protectedAfter = {};
                for (const name of protectedCollections) {
                    protectedAfter[name] = rehearsal.digest(await db.collection(name).find({}).sort({ _id: 1 }).toArray());
                }
                assert.deepEqual(protectedAfter, protectedBefore, 'housing, payment, maintenance, check-in, registration-code and counter records are preserved');

                const indexResult = await identity.inspectIdentityIndexes(db, migration.MODELS);
                assert.equal(indexResult.missing.length, 0);
                assert.equal(indexResult.obsolete.length, 0);
                const allIndexes = await db.collection(models.Payment.collection.collectionName).listIndexes().toArray();
                assert.ok(allIndexes.some((index) => index.name === 'c5_unrelated_payment_description'), 'unrelated payment index remains');
                const appIndexes = await db.collection(models.HostelApplication.collection.collectionName).listIndexes().toArray();
                for (const old of [
                    { registrationNumber: 1, academicSession: 1 },
                    { registrationNumberKey: 1, academicSessionKey: 1 }
                ]) assert.equal(appIndexes.some((index) => index.unique === true && sameKey(index.key, old)), false,
                    'only the two obsolete unconditional application indexes are removed');
                for (const [keys, options] of legacyApplicationIndexes) {
                    const expectedUnique = options.unique === true;
                    assert.ok(appIndexes.some((index) => sameKey(index.key, keys)
                        && (index.unique === true) === expectedUnique
                        && (index.sparse === true) === (options.sparse === true)
                        && JSON.stringify(index.partialFilterExpression) === JSON.stringify(options.partialFilterExpression)
                        && index.expireAfterSeconds === undefined),
                    'every current application index and option is preserved');
                }
                assert.equal(await db.collection(models.Room.collection.collectionName).listIndexes().toArray()
                    .then((items) => items.some((index) => sameKey(index.key, { number: 1 }) && index.unique === true)), true,
                'the global Room.number unique index remains');

                const migrationMetadata = db.collection(identity.METADATA_COLLECTION);
                const markedApplying = await migrationMetadata.updateOne(
                    { _id: identity.IDENTITY_MIGRATION_ID, version: 1, state: 'complete' }, { $set: { state: 'applying' } }
                );
                assert.equal(markedApplying.matchedCount, 1);
                completionMarkerRestorePending = true;
                try {
                    await assert.rejects(identity.verifyIdentityDatabaseReadiness({ db, models }), /migration is incomplete/i,
                        'real readiness rejects an incomplete persisted migration marker');
                } finally {
                    const restored = await migrationMetadata.updateOne(
                        { _id: identity.IDENTITY_MIGRATION_ID, version: 1, state: 'applying' }, { $set: { state: 'complete' } }
                    );
                    assert.equal(restored.matchedCount, 1, 'the exact migration marker is restored after the negative readiness check');
                    completionMarkerRestorePending = false;
                }
                await identity.verifyIdentityDatabaseReadiness({ db, models });

                const orphanId = new mongoose.Types.ObjectId();
                const orphanRegistration = 'C5-READINESS-ORPHAN-' + orphanId.toString();
                const orphanStudent = {
                    _id: orphanId, name: 'Synthetic readiness probe', registrationNumber: orphanRegistration,
                    registrationNumberKey: orphanRegistration.toLowerCase(), email: orphanId.toString() + '@integration.invalid',
                    phone: '03001234567', department: 'Integration Testing', roomNumber: null,
                    isArchived: false, archivedAt: null, createdAt: new Date(), updatedAt: new Date()
                };
                ownership.track('Student', orphanId);
                try {
                    await rehearsal.assertTarget(connection);
                    await db.collection(models.Student.collection.collectionName).insertOne(orphanStudent);
                    await assert.rejects(identity.verifyIdentityDatabaseReadiness({ db, models }), /consistency verification found/i,
                        'real readiness rejects an identity record whose ownership claims are missing');
                } finally {
                    await removeExact(connection, models.Student.collection.collectionName, orphanId, { registrationNumber: orphanRegistration });
                }
                await identity.verifyIdentityDatabaseReadiness({ db, models });

                const duplicateCanonicalKey = {
                    _id: new mongoose.Types.ObjectId(), name: 'Synthetic duplicate-key probe',
                    registrationNumber: 'C5-MIG-INDEX-PROBE-' + new mongoose.Types.ObjectId().toString(),
                    registrationNumberKey: student.registrationNumberKey,
                    email: new mongoose.Types.ObjectId().toString() + '@integration.invalid',
                    phone: '03001234567', department: 'Integration Testing', roomNumber: null,
                    isArchived: false, archivedAt: null, createdAt: new Date(), updatedAt: new Date()
                };
                ownership.track('Student', duplicateCanonicalKey._id);
                await rehearsal.assertTarget(connection);
                await assert.rejects(db.collection(models.Student.collection.collectionName).insertOne(duplicateCanonicalKey),
                    (error) => error?.code === 11000 && error?.keyPattern?.registrationNumberKey === 1,
                    'the physical partial unique Student.registrationNumberKey index rejects duplicates');
                assert.equal(await models.Student.countDocuments({ registrationNumberKey: student.registrationNumberKey }), 1,
                    'the rejected duplicate insert leaves exactly one canonical Student key');
            });

            await t.test('repeated dry-run and apply are verified no-ops with no duplicate claim or Activity writes', async (t) => {
                if (dependentRehearsalBlocked) {
                    t.skip('A prior unexpected migration state prevented safe continuation.');
                    return;
                }
                const before = await rehearsal.snapshotDatabase(connection);
                const beforeIndexes = await rehearsal.indexSnapshot(db, models);
                const claimCount = await models.IdentityClaim.countDocuments({});
                const activityCount = await models.Activity.countDocuments({ action: 'identity.migration.complete' });
                const dry = await runMigration(connection, 'dry-run');
                const apply = await runMigration(connection, 'apply');
                assert.equal(dry.state, 'verified-no-op');
                assert.equal(apply.state, 'verified-no-op');
                assert.equal(dry.writesPerformed, false);
                assert.equal(apply.writesPerformed, false);
                assert.equal(await models.IdentityClaim.countDocuments({}), claimCount);
                assert.equal(await models.Activity.countDocuments({ action: 'identity.migration.complete' }), activityCount);
                assert.deepEqual(await rehearsal.snapshotDatabase(connection), before);
                assert.deepEqual(await rehearsal.indexSnapshot(db, models), beforeIndexes);
            });
        } finally {
            if (completionMarkerRestorePending && migrationApplied) {
                const restored = await db.collection(identity.METADATA_COLLECTION).updateOne(
                    { _id: identity.IDENTITY_MIGRATION_ID, version: 1, state: 'applying' }, { $set: { state: 'complete' } }
                );
                if (restored.matchedCount === 1) completionMarkerRestorePending = false;
            }
            const applying = await db.collection(identity.METADATA_COLLECTION).findOne({
                _id: identity.IDENTITY_MIGRATION_ID, version: 1, state: 'applying'
            });
            if (applying) {
                if (!rehearsal.shouldRestoreLegacyAfterControlledFailure({
                    markerState: applying.state,
                    controlledFailureConfirmed: controlledFailurePending,
                    migrationApplied
                })) {
                    throw new Error('An unexpected or uncertain applying migration state remains; preserve all rehearsal data and indexes for read-only investigation.');
                }
                await rehearsal.restoreLegacyIndexesAfterControlledFailure({ connection, db, baseline: legacyIndexes });
                controlledFailurePending = false;
            }
            const stateBeforeCleanup = identity.classifyIdentityMigrationState(await identity.loadIdentityInventory(db));
            if (!['legacy', 'complete'].includes(stateBeforeCleanup)) {
                throw new Error('Identity rehearsal cleanup refused an unknown or partial state; preserve it for read-only investigation.');
            }
            const completed = await db.collection(identity.METADATA_COLLECTION).findOne({
                _id: identity.IDENTITY_MIGRATION_ID, version: 1, state: 'complete'
            });
            await rehearsal.cleanupOwned({
                connection, db, ownership,
                ...(completed ? { preserveCounterSequences: rehearsal.SYNTHETIC_COUNTER_SEQUENCES } : {})
            });
        }

        const finalInventory = await identity.loadIdentityInventory(db);
        const finalState = identity.classifyIdentityMigrationState(finalInventory);
        assert.equal(finalState, 'complete', 'successful rehearsal keeps only its verified completion metadata');
        assert.deepEqual(await identity.verifyIdentityDatabaseReadiness({ db, models }).then(() => true), true);
        const remainingFixtureCounts = await Promise.all([
            models.Student.countDocuments({}), models.User.countDocuments({}), models.HostelApplication.countDocuments({}),
            models.IdentityClaim.countDocuments({})
        ]);
        assert.deepEqual(remainingFixtureCounts, [0, 0, 0, 0], 'all exact fixture-owned records and migration-generated claims were cleaned');
        assert.equal(await models.Activity.countDocuments({ action: 'identity.migration.complete' }), 1,
            'the single system migration Activity record remains as durable migration history');
        await assertCompletedRehearsalIntegrity({ connection, db, models });
    });
});
