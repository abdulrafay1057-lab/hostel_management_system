'use strict';

// This persistent migration exercise is intentionally isolated from the ordinary
// integration database. It prepares and removes only its own synthetic records.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const migration = require('../../scripts/migrateHousing');
const fixturesApi = require('./helpers/housingMigrationFixture');
const models = {
    User: require('../../models/User'),
    RegistrationCode: require('../../models/RegistrationCode'),
    Student: require('../../models/Student'),
    Room: require('../../models/Room'),
    Payment: require('../../models/Payment'),
    MaintenanceTicket: require('../../models/MaintenanceTicket'),
    CheckInRecord: require('../../models/CheckInRecord'),
    Activity: require('../../models/Activity'),
    Hostel: require('../../models/Hostel'),
    Bed: require('../../models/Bed'),
    Allotment: require('../../models/Allotment'),
    RenewalRequest: require('../../models/RenewalRequest'),
    TransferRequest: require('../../models/TransferRequest'),
    IdentifierCounter: require('../../models/IdentifierCounter')
};

const { APPROVED_URI, FIXTURE_COUNTS } = fixturesApi;
const protectedModelNames = ['User', 'Student', 'Payment', 'MaintenanceTicket', 'CheckInRecord', 'RegistrationCode', 'Activity', 'IdentifierCounter'];
const digestRecords = (records) => crypto.createHash('sha256')
    .update(JSON.stringify([...records].sort((a, b) => String(a._id).localeCompare(String(b._id)))))
    .digest('hex');

const readSnapshot = async (db) => {
    const protectedDigests = {};
    for (const name of protectedModelNames) {
        const collectionName = models[name].collection.collectionName;
        const records = await db.collection(collectionName).find({}).sort({ _id: 1 }).toArray();
        protectedDigests[name] = digestRecords(records);
    }
    const canonicalDigests = {};
    for (const name of ['Hostel', 'Bed', 'Allotment']) {
        const collectionName = models[name].collection.collectionName;
        const records = await db.collection(collectionName).find({}).sort({ _id: 1 }).toArray();
        canonicalDigests[name] = digestRecords(records);
    }
    const rooms = await db.collection(models.Room.collection.collectionName).find({}).sort({ _id: 1 }).toArray();
    const normalizedRooms = rooms.map((room) => {
        const copy = { ...room };
        delete copy.hostelId;
        return copy;
    });
    return { protectedDigests, canonicalDigests, roomDigest: digestRecords(normalizedRooms), rooms };
};

const collectError = (errors, error, label) => {
    errors.push(Object.assign(new Error(label), { cause: error }));
};

test('isolated rehearsal prepares, migrates, verifies, and removes only its synthetic fixtures', { timeout: 180_000 }, async () => {
    const env = process.env;
    fixturesApi.assertApprovedEnvironment(env, env.HMS_HOUSING_MIGRATION_URI);

    mongoose.set('autoIndex', false);
    mongoose.set('autoCreate', false);
    for (const model of Object.values(models)) {
        model.schema.options.autoIndex = false;
        model.schema.options.autoCreate = false;
    }

    let connection;
    let db;
    let connected = false;
    let fixtures;
    let ledger;
    let migrationStarted = false;
    let primaryError;
    try {
        await mongoose.connect(APPROVED_URI, {
            autoIndex: false, autoCreate: false,
            serverSelectionTimeoutMS: 10_000, connectTimeoutMS: 5_000,
            socketTimeoutMS: 30_000, readPreference: 'primary'
        });
        connected = true;
        connection = mongoose.connection;
        await migration.verifyTargetTopology(connection, migration.TARGETS.rehearsal);
        assert.equal(connection.name, 'hms_test_housing_migration');
        assert.equal(connection.host, '127.0.0.1');
        assert.equal(Number(connection.port), 27018);
        db = connection.db;

        // This full-database check happens before collection/index creation or
        // fixture writes. Unknown non-system collections with documents block.
        await fixturesApi.assertEmptyInventory(db, models);
        await fixturesApi.prepareOriginalIndexes(db, models);
        await fixturesApi.verifyOriginalIndexes(db, models);

        fixtures = fixturesApi.buildSyntheticLegacyFixtures();
        ledger = fixturesApi.createOwnershipLedger(fixtures); // IDs tracked before the first insert.
        await fixturesApi.insertSyntheticFixtures({ connection, db, models, fixtures, ledger });

        const before = await migration.inspectPreflight(db, { models });
        assert.equal(before.classification.state, 'legacy');
        assert.deepEqual(before.inventory.protectedCounts, {
            User: FIXTURE_COUNTS.User,
            Student: FIXTURE_COUNTS.Student,
            Room: FIXTURE_COUNTS.Room,
            Payment: FIXTURE_COUNTS.Payment,
            MaintenanceTicket: FIXTURE_COUNTS.MaintenanceTicket,
            CheckInRecord: FIXTURE_COUNTS.CheckInRecord,
            RegistrationCode: FIXTURE_COUNTS.RegistrationCode,
            Activity: FIXTURE_COUNTS.Activity
        });
        assert.equal(before.inventory.rooms.reduce((total, room) => total + room.capacity, 0), 27);
        assert.equal(before.inventory.rooms.reduce((total, room) => total + room.occupied, 0), 9);
        assert.equal(before.inventory.rooms.reduce((total, room) => total + room.unavailable, 0), 0);
        assert.equal(before.inventory.students.filter((student) => student.roomNumber).length, 9);
        assert.equal(before.inventory.hostels.length + before.inventory.beds.length + before.inventory.allotments.length, 0);
        assert.equal(before.inventory.counterReadiness.payment.sequence, 2);
        assert.equal(before.inventory.counterReadiness.maintenance.sequence, 3);

        const initialSnapshot = await readSnapshot(db);
        const initialCounters = before.inventory.counterReadiness;
        const initialProtectedCounts = before.inventory.protectedCounts;
        const baselineCanonicalIds = { Hostel: [], Bed: [], Allotment: [] };

        const dryRun = await migration.runMigration({
            connection, targetName: 'rehearsal', mode: 'dry-run', uri: APPROVED_URI,
            env, models
        });
        assert.equal(dryRun.writesPerformed, false);
        assert.deepEqual(await readSnapshot(db), initialSnapshot);

        assert.ok(before.classification.activeRoomCount > 0);
        const originalInsertMany = models.Bed.insertMany;
        let injectionReached = false;
        migrationStarted = true;
        models.Bed.insertMany = async function failAfterHostelAndRoomWrites() {
            injectionReached = true;
            throw new Error('controlled integration rollback');
        };
        try {
            await assert.rejects(migration.runMigration({
                connection, targetName: 'rehearsal', mode: 'apply', uri: APPROVED_URI,
                env, confirmations: { target: 'REHEARSAL:hms_test_housing_migration' }, models
            }), /transaction failed/i);
        } finally {
            models.Bed.insertMany = originalInsertMany;
        }
        assert.equal(injectionReached, true);
        const afterRollback = await migration.inspectPreflight(db, { models });
        assert.equal(afterRollback.classification.state, 'legacy');
        assert.deepEqual(await readSnapshot(db), initialSnapshot);

        const applied = await migration.runMigration({
            connection, targetName: 'rehearsal', mode: 'apply', uri: APPROVED_URI,
            env, confirmations: { target: 'REHEARSAL:hms_test_housing_migration' }, models
        });
        const migrationOwnedIds = await fixturesApi.captureMigrationOwnedIds({
            db, models, ledger,
            fixtureRoomIds: fixtures.Room.map((room) => room._id),
            fixtureStudentIds: fixtures.Student.map((student) => student._id),
            baselineCanonicalIds
        });
        assert.equal(applied.state, 'applied');
        const after = await migration.inspectPreflight(db, { models });
        assert.equal(after.classification.state, 'complete');
        assert.equal(after.indexPlan.create.length, 0);
        assert.deepEqual(after.inventory.counterReadiness, initialCounters);
        assert.deepEqual(after.inventory.protectedCounts, initialProtectedCounts);
        const finalSnapshot = await readSnapshot(db);
        assert.deepEqual(finalSnapshot.protectedDigests, initialSnapshot.protectedDigests);
        assert.equal(finalSnapshot.roomDigest, initialSnapshot.roomDigest, 'migration may add only each Room hostelId relationship');
        assert.equal(finalSnapshot.rooms.length, initialSnapshot.rooms.length);

        const expectedBedCount = before.inventory.rooms.reduce((total, room) => total + room.capacity, 0);
        const assignedStudents = before.inventory.students.filter((student) => !student.isArchived
            && !student.archivedAt && typeof student.roomNumber === 'string' && student.roomNumber.length > 0);
        assert.equal(after.inventory.hostels.length, 1);
        assert.equal(after.inventory.hostels[0].code, 'H01');
        assert.equal(after.inventory.hostels[0].name, 'Harbor Hostel');
        assert.equal(after.inventory.beds.length, expectedBedCount);
        assert.equal(after.inventory.allotments.length, assignedStudents.length);
        assert.equal(migrationOwnedIds.Hostel.length, 1);
        assert.equal(migrationOwnedIds.Bed.length, expectedBedCount);
        assert.equal(migrationOwnedIds.Allotment.length, assignedStudents.length);
        for (const student of assignedStudents) {
            const room = before.inventory.rooms.find((item) => item.number === student.roomNumber);
            const allotments = after.inventory.allotments.filter((item) => String(item.studentId) === String(student._id));
            assert.equal(allotments.length, 1);
            assert.equal(String(allotments[0].roomId), String(room._id));
            assert.equal(allotments[0].assignmentResolution, 'legacy-unresolved');
            assert.equal(allotments[0].bedId, undefined);
            assert.equal(allotments[0].assignedAt, undefined);
            assert.equal(allotments[0].academicSession, null);
        }

        const repeated = await migration.runMigration({
            connection, targetName: 'rehearsal', mode: 'apply', uri: APPROVED_URI,
            env, confirmations: { target: 'REHEARSAL:hms_test_housing_migration' }, models
        });
        assert.equal(repeated.state, 'no-op');
        assert.equal(repeated.businessRecordWrites, 0);
        assert.deepEqual(await readSnapshot(db), finalSnapshot);
    } catch (error) {
        primaryError = error;
        throw error;
    } finally {
        const cleanupErrors = [];
        if (db && ledger) {
            if (migrationStarted && fixtures) {
                try {
                    await fixturesApi.captureMigrationOwnedIds({
                        db, models, ledger,
                        fixtureRoomIds: fixtures.Room.map((room) => room._id),
                        fixtureStudentIds: fixtures.Student.map((student) => student._id),
                        baselineCanonicalIds: { Hostel: [], Bed: [], Allotment: [] }
                    });
                } catch (error) {
                    collectError(cleanupErrors, error, 'Could not discover migration-created exact IDs for cleanup.');
                }
            }
            try {
                await fixturesApi.cleanupOwnedFixtures({ db, models, ledger });
            } catch (error) {
                collectError(cleanupErrors, error, 'Exact fixture cleanup failed.');
            }
            try {
                await fixturesApi.verifyOriginalIndexes(db, models);
                if (migrationStarted) await fixturesApi.verifyAllIndexes(db, models);
            } catch (error) {
                collectError(cleanupErrors, error, 'Persistent required indexes did not survive fixture cleanup.');
            }
        }
        if (connected) {
            try {
                await mongoose.disconnect();
            } catch (error) {
                collectError(cleanupErrors, error, 'The rehearsal MongoDB connection did not close cleanly.');
            }
        }
        if (cleanupErrors.length) {
            if (primaryError) throw new AggregateError([primaryError, ...cleanupErrors], 'Rehearsal failed and exact cleanup also reported an error.');
            throw new AggregateError(cleanupErrors, 'Rehearsal cleanup verification failed.');
        }
    }
});
