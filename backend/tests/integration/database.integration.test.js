'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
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

test('guarded additive index preparation precedes identity readiness and fails closed', async () => {
    const order = [];
    await database.runTestDatabaseReadiness({
        db: {},
        prepareIndexes: async () => { order.push('indexes'); },
        verifyIdentity: async () => { order.push('identity'); return true; }
    });
    assert.deepEqual(order, ['indexes', 'identity']);

    order.length = 0;
    await assert.rejects(database.runTestDatabaseReadiness({
        db: {},
        prepareIndexes: async () => { order.push('indexes'); throw new Error('incompatible index'); },
        verifyIdentity: async () => { order.push('identity'); }
    }), /incompatible index/);
    assert.deepEqual(order, ['indexes'], 'identity readiness and fixture setup cannot start after index preparation fails');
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

test('fixture cleanup discovers API-style canonical Beds and Allotments after an assertion failure', { timeout: 120_000 }, async () => {
    const ownedIds = {
        hostel: new mongoose.Types.ObjectId(),
        student: new mongoose.Types.ObjectId(),
        user: new mongoose.Types.ObjectId(),
        room: new mongoose.Types.ObjectId(),
        bed: new mongoose.Types.ObjectId(),
        allotment: new mongoose.Types.ObjectId(),
        payment: new mongoose.Types.ObjectId(),
        maintenance: new mongoose.Types.ObjectId(),
        checkIn: new mongoose.Types.ObjectId()
    };
    await assert.rejects(database.withTestDatabase(async ({ fixtures, models }) => {
        const hostel = await fixtures.create('Hostel', {
            _id: ownedIds.hostel,
            code: database.uniqueTestIdentifier('cleanup-hostel'),
            name: 'Cleanup failure fixture',
            status: 'Active'
        });
        const student = await fixtures.create('Student', {
            _id: ownedIds.student,
            name: 'Cleanup failure fixture Student',
            registrationNumber: database.uniqueTestIdentifier('cleanup-registration'),
            email: `${database.uniqueTestIdentifier('cleanup-email')}@integration.invalid`,
            phone: '03000000000',
            department: 'Integration Testing',
            roomNumber: null
        });
        const user = await fixtures.create('User', {
            _id: ownedIds.user,
            name: 'Cleanup failure fixture User',
            email: `${database.uniqueTestIdentifier('cleanup-user')}@integration.invalid`,
            passwordHash: 'offline-fixture-hash',
            role: 'staff',
            isActive: true
        });
        assert.ok(await models.IdentityClaim.countDocuments({ ownerType: 'student', ownerId: student._id, state: 'reserved' }) === 2);
        assert.equal(await models.IdentityClaim.countDocuments({ ownerType: 'user', ownerId: user._id, state: 'reserved' }), 1);
        const room = await models.Room.create({
            _id: ownedIds.room,
            hostelId: hostel._id,
            number: database.uniqueTestIdentifier('cleanup-room'),
            type: 'Single', floor: 1, capacity: 1, occupied: 1,
            unavailable: 0, status: 'Full', occupants: [student.name],
            allocationVersion: 0, archivedAt: null
        });
        fixtures.track('Room', room._id);
        await models.Bed.create({
            _id: ownedIds.bed, roomId: room._id, label: 'A',
            operationalState: 'Available', archivedAt: null
        });
        await models.Allotment.create({
            _id: ownedIds.allotment, studentId: student._id, roomId: room._id,
            bedId: ownedIds.bed, status: 'active', assignmentResolution: 'verified'
        });
        student.roomNumber = room.number;
        await student.save();
        // Simulate committed API children that might exist even if an HTTP
        // response times out before the request-side tracker can observe it.
        await models.Payment.create({
            _id: ownedIds.payment,
            transactionId: database.uniqueTestIdentifier('cleanup-payment'),
            student: student.name,
            studentId: student._id,
            reg: student.registrationNumber,
            description: 'Fixture cleanup regression payment',
            amount: 1,
            date: '2026-12-08',
            status: 'Paid'
        });
        await models.MaintenanceTicket.create({
            _id: ownedIds.maintenance,
            ticketId: database.uniqueTestIdentifier('cleanup-maintenance'),
            room: room.number,
            studentId: student._id,
            issue: 'Fixture cleanup regression request',
            date: '2026-12-08',
            status: 'Open'
        });
        await models.CheckInRecord.create({
            _id: ownedIds.checkIn,
            studentId: student._id,
            studentName: student.name,
            type: 'checkin',
            date: '2026-12-08',
            roomNumber: room.number,
            bed: 'A',
            idDocument: 'University ID'
        });
        throw new Error('Intentional failure after API-style housing writes.');
    }), /Intentional failure after API-style housing writes/);

    await database.withTestDatabase(async ({ models }) => {
        for (const [modelName, id] of Object.entries({
            Hostel: ownedIds.hostel,
            Student: ownedIds.student,
            User: ownedIds.user,
            Room: ownedIds.room,
            Bed: ownedIds.bed,
            Allotment: ownedIds.allotment,
            Payment: ownedIds.payment,
            MaintenanceTicket: ownedIds.maintenance,
            CheckInRecord: ownedIds.checkIn
        })) {
            assert.equal(await models[modelName].exists({ _id: id }), null, `Exact fixture ${modelName} ID must be cleaned after failure.`);
        }
        assert.equal(await models.IdentityClaim.countDocuments({ ownerType: 'student', ownerId: ownedIds.student }), 0,
            'Identity claims created with a tracked Student must be cleaned by exact owner ID.');
        assert.equal(await models.IdentityClaim.countDocuments({ ownerType: 'user', ownerId: ownedIds.user }), 0,
            'Identity claims created with a tracked User must be cleaned by exact owner ID.');
    });
});

test('required indexes can be prepared and verified in the guarded test database', { timeout: 120_000 }, async () => {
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

test('development seed writes consistent sample records atomically and can be cleaned by exact IDs', { timeout: 120_000 }, async () => {
    await database.withTestDatabase(async ({ db, topology, models, fixtures }) => {
        assert.equal(db.databaseName, database.APPROVED.databaseName);
        assert.equal(topology.databaseName, database.APPROVED.databaseName);
        assert.equal(topology.replicaSetName, database.APPROVED.replicaSet);
        assert.equal(topology.isWritablePrimary, true);
        const sampleCollections = [models.Hostel, models.Student, models.Room, models.Bed, models.Allotment, models.Payment, models.MaintenanceTicket];
        const existingCounts = await Promise.all(sampleCollections.map((model) => model.countDocuments({})));
        assert.deepEqual(existingCounts, [0, 0, 0, 0, 0, 0, 0], 'seed integration requires all housing and sample-data collections empty');
        // Failed-login audit events are intentionally retained by the session
        // authentication policy. Snapshot only non-sensitive Activity metadata
        // and preserve these exact pre-existing records during seed coverage.
        const baselineActivities = await models.Activity.find({})
            .select('_id action actorType resourceType createdAt').lean();
        const migrationActivities = baselineActivities.filter((entry) => entry.action === 'identity.migration.complete');
        assert.equal(migrationActivities.length, 1, 'preserve the single completed identity-migration Activity');
        const failedLoginActivities = baselineActivities.filter((entry) => entry.action === 'auth.login.failure');
        assert.ok(failedLoginActivities.every((entry) => entry.actorType === 'system' && entry.resourceType === 'authentication'),
            'retained failed-login audit events use generic system/authentication metadata');
        assert.equal(baselineActivities.length, migrationActivities.length + failedLoginActivities.length,
            'only the migration completion event and privacy-safe failed-login audit events may pre-exist');
        const baselineActivityIds = baselineActivities.map((entry) => entry._id);

        const { IDENTIFIERS } = require('../../utils/identifiers');
        const beforeCounters = {
            payment: await models.IdentifierCounter.collection.findOne({ _id: IDENTIFIERS.payment.counterId }),
            maintenance: await models.IdentifierCounter.collection.findOne({ _id: IDENTIFIERS.maintenance.counterId })
        };
        assert.ok(beforeCounters.payment && beforeCounters.maintenance, 'pre-provisioned counters must exist');
        await fixtures.captureOwnershipBaseline();
        const priorNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'development';
        let seedResult;
        try {
            const seedDatabase = require('../../seed');
            try {
                seedResult = await seedDatabase();
            } catch (error) {
                for (const [modelName, ids] of Object.entries(error.seedRecoveryIds || {})) {
                    for (const id of ids) fixtures.track(modelName, id);
                }
                throw error;
            }
        } finally {
            if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = priorNodeEnv;
        }
        assert.equal(seedResult.seeded, true);
        assert.ok(await models.Activity.exists({ _id: migrationActivities[0]._id, action: 'identity.migration.complete' }),
            'development seeding preserves the existing migration Activity');
        for (const [modelName, ids] of Object.entries(seedResult.createdIds)) {
            for (const id of ids) fixtures.track(modelName, id);
        }

        const preservedActivities = await models.Activity.find({ _id: { $in: baselineActivityIds } })
            .select('_id action actorType resourceType createdAt').lean();
        const byId = new Map(preservedActivities.map((entry) => [String(entry._id), entry]));
        assert.equal(preservedActivities.length, baselineActivities.length, 'seeding preserves every pre-existing Activity');
        for (const entry of baselineActivities) {
            assert.deepEqual(byId.get(String(entry._id)), entry, 'pre-existing audit metadata remains unchanged');
        }
        assert.equal(await models.Activity.countDocuments({}), baselineActivities.length + seedResult.createdIds.Activity.length,
            'only explicitly tracked seed Activity records are added');

        const [hostels, students, rooms, beds, allotments, payments, tickets, activities] = await Promise.all([
            models.Hostel.find({ _id: { $in: seedResult.createdIds.Hostel } }).lean(),
            models.Student.find({ _id: { $in: seedResult.createdIds.Student } }).lean(),
            models.Room.find({ _id: { $in: seedResult.createdIds.Room } }).lean(),
            models.Bed.find({ _id: { $in: seedResult.createdIds.Bed } }).lean(),
            models.Allotment.find({ _id: { $in: seedResult.createdIds.Allotment } }).lean(),
            models.Payment.find({ _id: { $in: seedResult.createdIds.Payment } }).lean(),
            models.MaintenanceTicket.find({ _id: { $in: seedResult.createdIds.MaintenanceTicket } }).lean(),
            models.Activity.find({ _id: { $in: seedResult.createdIds.Activity } }).lean()
        ]);

        assert.equal(hostels.length, 1);
        assert.equal(hostels[0].code, 'H01');
        assert.equal(students.length, 8);
        assert.equal(rooms.length, 8);
        assert.equal(beds.length, rooms.reduce((total, room) => total + room.capacity, 0));
        assert.equal(allotments.length, 7);
        assert.equal(payments.length, 8);
        assert.equal(tickets.length, 5);
        assert.equal(activities.length, seedResult.createdIds.Activity.length);
        assert.equal(activities.filter((activity) => !activity.action).length, 4, 'all four sample Activity records are present');
        assert.equal(activities.filter((activity) => activity.action?.startsWith('identity.')).length, 16,
            'all Student identity reservation Activity records are present');
        for (const student of students.filter((record) => record.roomNumber)) {
            assert.ok(rooms.find((room) => room.number === student.roomNumber)?.occupants.includes(student.name));
        }
        for (const room of rooms) {
            for (const name of room.occupants) {
                assert.ok(students.some((student) => student.roomNumber === room.number && student.name === name));
            }
        }
        for (const allotment of allotments) {
            const student = students.find((record) => String(record._id) === String(allotment.studentId));
            const room = rooms.find((record) => String(record._id) === String(allotment.roomId));
            const bed = beds.find((record) => String(record._id) === String(allotment.bedId));
            assert.ok(student && room && bed);
            assert.equal(student.roomNumber, room.number);
            assert.equal(String(bed.roomId), String(room._id));
            assert.equal(allotment.assignmentResolution, 'verified');
            assert.equal(allotment.status, 'active');
        }
        assert.ok(payments.every((payment) => students.some((student) => String(student._id) === String(payment.studentId))));
        assert.equal(new Set(payments.map((payment) => payment.transactionId)).size, payments.length);
        assert.equal(new Set(tickets.map((ticket) => ticket.ticketId)).size, tickets.length);
        assert.equal(Number.isSafeInteger(beforeCounters.payment.sequence), true);
        assert.equal(Number.isSafeInteger(beforeCounters.maintenance.sequence), true);
        assert.deepEqual(payments.map((payment) => payment.transactionId), payments.map((_, index) =>
            `${IDENTIFIERS.payment.prefix}${IDENTIFIERS.payment.offset + beforeCounters.payment.sequence + index + 1}`
        ));
        assert.deepEqual(tickets.map((ticket) => ticket.ticketId), tickets.map((_, index) =>
            `${IDENTIFIERS.maintenance.prefix}${IDENTIFIERS.maintenance.offset + beforeCounters.maintenance.sequence + index + 1}`
        ));

        const afterCounters = {
            payment: await models.IdentifierCounter.collection.findOne({ _id: IDENTIFIERS.payment.counterId }),
            maintenance: await models.IdentifierCounter.collection.findOne({ _id: IDENTIFIERS.maintenance.counterId })
        };
        assert.equal(afterCounters.payment.sequence, beforeCounters.payment.sequence + payments.length);
        assert.equal(afterCounters.maintenance.sequence, beforeCounters.maintenance.sequence + tickets.length);
    });
});
