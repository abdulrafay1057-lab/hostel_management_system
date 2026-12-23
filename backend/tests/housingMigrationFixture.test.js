'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const migration = require('../scripts/migrateHousing');
const fixtureApi = require('./integration/helpers/housingMigrationFixture');

const makeModels = () => Object.fromEntries([
    'User', 'RegistrationCode', 'Student', 'Room', 'Payment', 'MaintenanceTicket',
    'CheckInRecord', 'Activity', 'Hostel', 'Bed', 'Allotment', 'RenewalRequest',
    'TransferRequest', 'VisitorVisit', 'Notice', 'Complaint', 'AcademicSession', 'FeeStructure', 'FeeLiability', 'HostelService', 'ServiceRequest', 'IdentifierCounter'
].map((name) => [name, { collection: { collectionName: `fixture_${name.toLowerCase()}` } }]));

const compatibleIndex = (requirement) => ({
    key: requirement.keys, name: `${requirement.model}_${Object.keys(requirement.keys).join('_')}`,
    unique: requirement.unique, ...(requirement.sparse ? { sparse: true } : {}),
    ...(requirement.partialFilterExpression ? { partialFilterExpression: requirement.partialFilterExpression } : {})
});

const makeIndexDb = (models, incompatible = false) => {
    const names = new Set();
    const indexMap = new Map();
    const operations = [];
    for (const requirement of migration.ORIGINAL_INDEXES) {
        const name = models[requirement.model].collection.collectionName;
        names.add(name);
        if (!indexMap.has(name)) indexMap.set(name, []);
        if (incompatible && requirement.model === 'User' && requirement.keys.email) {
            indexMap.get(name).push({ ...compatibleIndex(requirement), unique: false });
        }
    }
    const db = {
        listCollections: () => ({ toArray: async () => [...names].map((name) => ({ name })) }),
        async createCollection(name) { operations.push(['createCollection', name]); names.add(name); },
        collection(name) {
            return {
                listIndexes: () => ({ toArray: async () => indexMap.get(name) || [] }),
                async createIndex(keys, options) {
                    operations.push(['createIndex', name, keys, options]);
                    if (!indexMap.has(name)) indexMap.set(name, []);
                    indexMap.get(name).push({ key: keys, ...options });
                }
            };
        }
    };
    return { db, operations, indexMap };
};

test('fixture environment accepts only test mode and the exact dedicated rehearsal URI', () => {
    assert.equal(fixtureApi.assertApprovedEnvironment({
        NODE_ENV: 'test', HMS_HOUSING_MIGRATION_URI: fixtureApi.APPROVED_URI
    }).database, 'hms_test_housing_migration');
    for (const env of [
        { NODE_ENV: 'development', HMS_HOUSING_MIGRATION_URI: fixtureApi.APPROVED_URI },
        { NODE_ENV: 'test', HMS_HOUSING_MIGRATION_URI: 'mongodb://127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs' },
        { NODE_ENV: 'test', HMS_HOUSING_MIGRATION_URI: 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs' },
        { NODE_ENV: 'test', HMS_HOUSING_MIGRATION_URI: 'mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs&directConnection=true' }
    ]) assert.throws(() => fixtureApi.assertApprovedEnvironment(env), /migration target|approved/i);
});

test('synthetic fixtures match approved inventory counts and satisfy legacy projections without canonical data', () => {
    const fixtures = fixtureApi.buildSyntheticLegacyFixtures();
    assert.deepEqual(Object.fromEntries(Object.entries(fixtures).map(([name, rows]) => [name, rows.length])), fixtureApi.FIXTURE_COUNTS);
    assert.equal(fixtures.Room.reduce((sum, room) => sum + room.capacity, 0), 27);
    assert.equal(fixtures.Room.reduce((sum, room) => sum + room.occupied, 0), 9);
    assert.equal(fixtures.Room.reduce((sum, room) => sum + room.unavailable, 0), 0);
    assert.ok(fixtures.Room.every((room) => !Object.hasOwn(room, 'hostelId')));
    assert.deepEqual(fixtures.Room.map((room) => room.occupants[0]), fixtures.Student.map((student) => student.name));
    assert.equal(fixtures.Payment.at(-1).transactionId, 'TX-1044');
    assert.equal(fixtures.MaintenanceTicket.at(-1).ticketId, 'MR-34');
    assert.deepEqual(fixtures.IdentifierCounter, [{ _id: 'payment', sequence: 2 }, { _id: 'maintenance', sequence: 3 }]);
    assert.equal(new Set(fixtures.Student.map((student) => student._id.toString())).size, 9);
    assert.equal(new Set(fixtures.Room.map((room) => room._id.toString())).size, 9);
    assert.equal(fixtures.Hostel.length + fixtures.Bed.length + fixtures.Allotment.length, 0);
    assert.equal(fixtures.RenewalRequest.length, 0);
    assert.equal(fixtures.TransferRequest.length, 0);
    assert.equal(fixtures.Complaint.length, 0);
    for (const doc of [...fixtures.Student, ...fixtures.User, ...fixtures.Room, ...fixtures.Payment,
        ...fixtures.MaintenanceTicket, ...fixtures.CheckInRecord, ...fixtures.RegistrationCode,
        ...fixtures.Activity]) assert.ok(doc._id instanceof mongoose.Types.ObjectId);
});

test('empty inventory guard blocks every collection with records, including unknown collections', async () => {
    const models = makeModels();
    const collections = new Map();
    const db = {
        listCollections: () => ({ toArray: async () => [{ name: 'custom_records' }] }),
        collection(name) { return { countDocuments: async () => collections.get(name) || 0 }; }
    };
    assert.equal(await fixtureApi.assertEmptyInventory(db, models), true);
    collections.set('custom_records', 1);
    await assert.rejects(fixtureApi.assertEmptyInventory(db, models), /empty business inventory/);
});

test('original index preparation is additive and rejects incompatibility before any write', async () => {
    const models = makeModels();
    const missing = makeIndexDb(models);
    const prepared = await fixtureApi.prepareOriginalIndexes(missing.db, models);
    assert.equal(prepared.length, 8);
    assert.equal(missing.operations.filter(([kind]) => kind === 'createIndex').length, 8);
    assert.ok(missing.operations.every(([kind]) => ['createIndex', 'createCollection'].includes(kind)));
    assert.equal(await fixtureApi.verifyOriginalIndexes(missing.db, models), true);

    const incompatible = makeIndexDb(models, true);
    await assert.rejects(fixtureApi.prepareOriginalIndexes(incompatible.db, models), /incompatible original index/);
    assert.deepEqual(incompatible.operations, []);
});

test('fixture transaction uses one session sequentially and tracks IDs before inserts', async () => {
    const models = makeModels();
    const fixtures = fixtureApi.buildSyntheticLegacyFixtures();
    const ledger = fixtureApi.createOwnershipLedger(fixtures);
    assert.equal(ledger.entries().length, Object.values(fixtures).reduce((sum, rows) => sum + rows.length, 0));
    const calls = [];
    const session = { withTransaction: async (callback, options) => { calls.push(['transaction', options]); await callback(); }, endSession: async () => calls.push(['end']) };
    const db = {
        collection(name) {
            return {
                countDocuments: async (filter, options) => { calls.push(['count', name, options.session]); return 0; },
                insertMany: async (rows, options) => { calls.push(['insert', name, rows.length, options.session]); }
            };
        }
    };
    await fixtureApi.insertSyntheticFixtures({ connection: { startSession: async () => session }, db, models, fixtures, ledger });
    const writes = calls.filter(([kind]) => kind === 'insert');
    assert.equal(writes.length, 9);
    assert.ok(writes.every(([, , , usedSession]) => usedSession === session));
    assert.ok(calls.filter(([kind]) => kind === 'count').every(([, , usedSession]) => usedSession === session));
    assert.equal(calls.filter(([kind]) => kind === 'transaction').length, 1);
    assert.deepEqual(calls.at(-1), ['end']);
});

test('migration ID capture and cleanup use exact owned IDs and preserve unrelated records', async () => {
    const models = makeModels();
    const fixtureStudentId = new mongoose.Types.ObjectId();
    const fixtureRoomId = new mongoose.Types.ObjectId();
    const fixtureHostelId = new mongoose.Types.ObjectId();
    const fixtureBedId = new mongoose.Types.ObjectId();
    const fixtureAllotmentId = new mongoose.Types.ObjectId();
    const unrelatedActivityId = new mongoose.Types.ObjectId();
    const fixture = {
        User: [{ _id: new mongoose.Types.ObjectId() }],
        Student: [{ _id: fixtureStudentId }],
        Room: [{ _id: fixtureRoomId }],
        IdentifierCounter: [{ _id: 'payment' }],
        Hostel: [], Bed: [], Allotment: []
    };
    const ledger = fixtureApi.createOwnershipLedger(fixture);
    const docs = new Map();
    docs.set(models.Hostel.collection.collectionName, [{ _id: fixtureHostelId, code: 'H01' }]);
    docs.set(models.Bed.collection.collectionName, [{ _id: fixtureBedId, roomId: fixtureRoomId }]);
    docs.set(models.Allotment.collection.collectionName, [{
        _id: fixtureAllotmentId, roomId: fixtureRoomId, studentId: fixtureStudentId,
        status: 'active', assignmentResolution: 'legacy-unresolved'
    }]);
    docs.set(models.Activity.collection.collectionName, [{ _id: unrelatedActivityId, unowned: true }]);
    for (const entry of ledger.entries()) {
        const name = models[entry.modelName].collection.collectionName;
        if (!docs.has(name)) docs.set(name, []);
        docs.get(name).push({ _id: entry.id, owned: true });
    }
    const operations = [];
    const db = {
        collection(name) {
            return {
                find(filter) {
                    const matches = (docs.get(name) || []).filter((item) => {
                        if (filter.code) return item.code === filter.code;
                        const roomMatches = filter.roomId?.$in?.some((id) => String(id) === String(item.roomId));
                        if (filter.studentId) return roomMatches && filter.studentId.$in.some((id) => String(id) === String(item.studentId));
                        return roomMatches;
                    });
                    return { toArray: async () => matches.map(({ _id }) => ({ _id })) };
                },
                async deleteOne(filter) {
                    operations.push(['deleteOne', name, filter]);
                    const records = docs.get(name) || [];
                    const index = records.findIndex((item) => String(item._id) === String(filter._id));
                    if (index !== -1) records.splice(index, 1);
                    return { deletedCount: index === -1 ? 0 : 1 };
                },
                async findOne(filter) { return (docs.get(name) || []).find((item) => String(item._id) === String(filter._id)) || null; }
            };
        }
    };
    const captured = await fixtureApi.captureMigrationOwnedIds({
        db, models, ledger, fixtureRoomIds: [fixtureRoomId], fixtureStudentIds: [fixtureStudentId]
    });
    assert.deepEqual(captured.Hostel, [fixtureHostelId]);
    assert.deepEqual(captured.Bed, [fixtureBedId]);
    assert.deepEqual(captured.Allotment, [fixtureAllotmentId]);
    await fixtureApi.cleanupOwnedFixtures({ db, models, ledger });
    assert.equal(operations.every(([kind, , filter]) => kind === 'deleteOne' && Object.keys(filter).length === 1 && Object.hasOwn(filter, '_id')), true);
    assert.equal(operations.some(([kind]) => kind === 'deleteMany'), false);
    assert.equal(docs.get(models.Hostel.collection.collectionName).length, 0);
    assert.equal(docs.get(models.Bed.collection.collectionName).length, 0);
    assert.equal(docs.get(models.Allotment.collection.collectionName).length, 0);
    assert.equal(docs.get(models.Activity.collection.collectionName).length, 1);
    assert.equal(String(docs.get(models.Activity.collection.collectionName)[0]._id), String(unrelatedActivityId));
});
