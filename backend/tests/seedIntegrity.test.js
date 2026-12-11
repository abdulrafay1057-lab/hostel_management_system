const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const seedDatabase = require('../seed');

const collectionNames = ['Hostel', 'Student', 'Room', 'Bed', 'Allotment', 'Payment', 'MaintenanceTicket', 'Activity', 'IdentityClaim'];
const preflightCollectionNames = collectionNames.filter((name) => name !== 'Activity');
const migrationActivity = { _id: 'preserved-migration-activity', action: 'identity.migration.complete' };

const makeHarness = ({ initial = {}, failOnInsert } = {}) => {
    const state = Object.fromEntries(collectionNames.map((name) => [name, [...(initial[name] || [])]]));
    const staged = Object.fromEntries(collectionNames.map((name) => [name, []]));
    const calls = [];
    const events = [];
    let paymentSequence = 0;
    let maintenanceSequence = 0;
    let nextPaymentSequence = 0;
    let nextMaintenanceSequence = 0;
    let session;
    let activeCountQueries = 0;
    let maxConcurrentCountQueries = 0;

    const models = Object.fromEntries(collectionNames.map((name) => [name, {
        async countDocuments(filter, options) {
            assert.equal(options.session, session);
            if (name !== 'Activity') assert.deepEqual(filter, {});
            events.push(`count-start:${name}`);
            activeCountQueries += 1;
            maxConcurrentCountQueries = Math.max(maxConcurrentCountQueries, activeCountQueries);
            await Promise.resolve();
            activeCountQueries -= 1;
            events.push(`count-end:${name}`);
            if (name === 'Activity') {
                const isMigrationEvent = filter.action === 'identity.migration.complete';
                if (isMigrationEvent) return [...state[name], ...staged[name]].filter((row) => row.action === 'identity.migration.complete').length;
                if (filter.$nor) {
                    return [...state[name], ...staged[name]].filter((row) => row.action !== 'identity.migration.complete'
                        && !(row.action === 'auth.login.failure' && row.actorType === 'system' && row.resourceType === 'authentication')).length;
                }
                return [...state[name], ...staged[name]].filter((row) => row.action !== 'identity.migration.complete').length;
            }
            return state[name].length + staged[name].length;
        },
        async insertMany(rows, options) {
            assert.equal(options.session, session, `${name} insert uses transaction session`);
            calls.push(name);
            events.push(`insert:${name}`);
            if (failOnInsert === name) throw new Error(`controlled ${name} write failure`);
            const insertedRows = rows.map((row) => ({ ...row }));
            staged[name].push(...insertedRows);
            if (name === 'Student') {
                staged[name] = staged[name].map((row, index) => ({
                    ...row,
                    _id: `student-${index + 1}`
                }));
                return staged[name];
            }
            return insertedRows;
        }
    }]));
    models.Hostel.create = async (rows, options) => models.Hostel.insertMany(rows, options);

    const runTransaction = async (work) => {
        session = { id: 'test-session' };
        nextPaymentSequence = paymentSequence;
        nextMaintenanceSequence = maintenanceSequence;
        try {
            const result = await work(session);
            for (const name of collectionNames) state[name].push(...staged[name]);
            paymentSequence = nextPaymentSequence;
            maintenanceSequence = nextMaintenanceSequence;
            return result;
        } finally {
            for (const name of collectionNames) staged[name].length = 0;
        }
    };

    const allocate = async (kind, options) => {
        assert.equal(options.session, session);
        if (kind === 'payment') return `TX-${1042 + ++nextPaymentSequence}`;
        if (kind === 'maintenance') return `MR-${31 + ++nextMaintenanceSequence}`;
        throw new TypeError('unexpected identifier kind');
    };

    const claims = {
        async acquireStudentRegistrationClaim({ studentId, registrationNumber, session: claimSession }) {
            assert.equal(claimSession, session);
            const claim = { _id: `reg-claim-${staged.IdentityClaim.length + 1}`, kind: 'student_registration', normalizedValue: registrationNumber.toLowerCase(), ownerType: 'student', ownerId: studentId };
            staged.IdentityClaim.push(claim);
            return claim;
        },
        async acquireStudentEmailClaim({ studentId, email, session: claimSession }) {
            assert.equal(claimSession, session);
            const claim = { _id: `email-claim-${staged.IdentityClaim.length + 1}`, kind: 'email', normalizedValue: email, ownerType: 'student', ownerId: studentId };
            staged.IdentityClaim.push(claim);
            return claim;
        }
    };
    const activityLogger = async (text, tone, options) => {
        assert.equal(options.session, session);
        assert.equal(options.required, true);
        const record = { _id: `activity-${staged.Activity.length + 1}`, text, tone, action: options.action };
        staged.Activity.push(record);
        return record;
    };

    return { state, staged, models, calls, events, runTransaction, allocate, claims, activityLogger, get maxConcurrentCountQueries() { return maxConcurrentCountQueries; } };
};

const seed = async (harness, nodeEnv = 'development') => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = nodeEnv;
    try {
        return await seedDatabase({
            models: harness.models,
            runTransaction: harness.runTransaction,
            allocate: harness.allocate,
            claims: harness.claims,
            activityLogger: harness.activityLogger,
            assertIdentityReady: () => true
        });
    } finally {
        if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousNodeEnv;
    }
};

test('development seeding on an empty database keeps student assignments and room snapshots consistent', async () => {
    const harness = makeHarness();
    const result = await seed(harness);

    assert.equal(result.seeded, true);
    assert.equal(harness.maxConcurrentCountQueries, 1, 'collection preflight reads are sequential on the transaction session');
    const preflightEvents = [
        ...preflightCollectionNames.flatMap((name) => [`count-start:${name}`, `count-end:${name}`]),
        'count-start:Activity', 'count-end:Activity', 'count-start:Activity', 'count-end:Activity'
    ];
    assert.deepEqual(harness.events.slice(0, preflightEvents.length), preflightEvents);
    for (const name of collectionNames) assert.equal(result.createdIds[name].length, harness.state[name].length);
    const students = harness.state.Student;
    const hostel = harness.state.Hostel[0];
    const rooms = new Map(harness.state.Room.map((room) => [room.number, room]));
    assert.equal(hostel.code, 'H01');
    assert.equal(harness.state.Bed.length, harness.state.Room.reduce((sum, room) => sum + room.capacity, 0));
    for (const student of students) {
        if (student.roomNumber) assert.ok(rooms.get(student.roomNumber)?.occupants.includes(student.name));
    }
    for (const room of harness.state.Room) {
        for (const occupant of room.occupants) {
            assert.ok(students.some((student) => student.roomNumber === room.number && student.name === occupant));
        }
    }
    for (const allotment of harness.state.Allotment) {
        const student = students.find((item) => item._id === allotment.studentId);
        const room = harness.state.Room.find((item) => item._id === allotment.roomId);
        const bed = harness.state.Bed.find((item) => item._id === allotment.bedId);
        assert.ok(student && room && bed);
        assert.equal(student.roomNumber, room.number);
        assert.equal(bed.roomId, room._id);
    }
    assert.ok(harness.state.Payment.every((payment) => payment.studentId && students.some((student) => student._id === payment.studentId)));
    assert.deepEqual(harness.state.Payment.map((payment) => payment.transactionId), [
        'TX-1043', 'TX-1044', 'TX-1045', 'TX-1046', 'TX-1047', 'TX-1048', 'TX-1049', 'TX-1050'
    ]);
    assert.deepEqual(harness.state.MaintenanceTicket.map((ticket) => ticket.ticketId), ['MR-32', 'MR-33', 'MR-34', 'MR-35', 'MR-36']);
});

test('empty seeding preserves the single completed identity migration Activity', async () => {
    const harness = makeHarness({ initial: { Activity: [migrationActivity] } });
    const result = await seed(harness);

    assert.equal(result.seeded, true);
    assert.deepEqual(harness.state.Activity.filter((row) => row.action === 'identity.migration.complete'), [migrationActivity]);
    const seededActivities = harness.state.Activity.filter((row) => row.action !== 'identity.migration.complete');
    assert.equal(seededActivities.length, 20);
    assert.equal(seededActivities.filter((row) => !row.action).length, 4);
    assert.equal(seededActivities.filter((row) => row.action?.startsWith('identity.')).length, 16);
    assert.ok(!result.createdIds.Activity.includes(migrationActivity._id));
});

test('empty seeding preserves exact generic failed-login audit records', async () => {
    const failedLogin = {
        _id: 'generic-failed-login', action: 'auth.login.failure', actorType: 'system',
        resourceType: 'authentication', text: 'Authentication attempt failed'
    };
    const harness = makeHarness({ initial: { Activity: [migrationActivity, failedLogin] } });
    const result = await seed(harness);

    assert.equal(result.seeded, true);
    assert.deepEqual(harness.state.Activity.slice(0, 2), [migrationActivity, failedLogin]);
    assert.ok(!result.createdIds.Activity.includes(failedLogin._id));
    assert.equal(harness.state.Activity.filter((row) => row.action === 'auth.login.failure').length, 1);
});

test('seeding rejects unrelated or duplicate migration Activity before writes', async (t) => {
    for (const activityRows of [
        [{ _id: 'unrelated-activity', action: 'room.create' }],
        [{ _id: 'malformed-failed-login', action: 'auth.login.failure', actorType: 'student', resourceType: 'authentication' }],
        [migrationActivity, { _id: 'second-migration-activity', action: 'identity.migration.complete' }]
    ]) {
        await t.test(`rejects ${activityRows.length} pre-existing Activity record(s)`, async () => {
            const harness = makeHarness({ initial: { Activity: activityRows } });
            await assert.rejects(seed(harness), { code: 'HMS_SEED_UNSAFE_STATE' });
            assert.deepEqual(harness.calls, []);
            assert.deepEqual(harness.state.Activity, activityRows);
        });
    }
});

test('partially populated databases are rejected before any seed writes', async () => {
    const existingStudent = { _id: 'existing-student', registrationNumber: 'CUSTOM-1' };
    const harness = makeHarness({ initial: { Student: [existingStudent] } });

    await assert.rejects(seed(harness), { code: 'HMS_SEED_UNSAFE_STATE' });
    assert.deepEqual(harness.calls, []);
    assert.deepEqual(harness.state.Student, [existingStudent]);
    for (const name of collectionNames.filter((collection) => collection !== 'Student')) assert.equal(harness.state[name].length, 0);
});

test('repeated seeding on an already populated database is an idempotent no-op', async () => {
    const harness = makeHarness();
    await seed(harness);
    const before = Object.fromEntries(collectionNames.map((name) => [name, harness.state[name].map((row) => ({ ...row }))]));
    const callsBefore = harness.calls.length;

    assert.deepEqual(await seed(harness), { seeded: false, reason: 'existing-data' });
    assert.equal(harness.calls.length, callsBefore);
    assert.deepEqual(harness.state, before);
});

test('a failure midway through seed writes aborts all staged records and allocations', async () => {
    const harness = makeHarness({ failOnInsert: 'MaintenanceTicket' });

    let failure;
    await assert.rejects(seed(harness), (error) => {
        failure = error;
        assert.match(error.message, /transaction commit outcome may be uncertain/);
        assert.doesNotMatch(error.message, /writes were aborted/);
        return true;
    });
    assert.ok(failure.seedRecoveryIds);
    assert.equal(failure.seedRecoveryIds.Student.length, 8);
    assert.equal(failure.seedRecoveryIds.Bed.length, 25);
    assert.equal(failure.seedRecoveryIds.Allotment.length, 7);
    assert.equal(failure.seedRecoveryIds.Payment.length, 8);
    assert.equal(failure.seedRecoveryIds.MaintenanceTicket.length, 5);
    for (const name of collectionNames) assert.equal(harness.state[name].length, 0);
    assert.deepEqual(harness.staged, Object.fromEntries(collectionNames.map((name) => [name, []])));
});

test('sample seeding remains explicitly development-only', async () => {
    const harness = makeHarness();
    await assert.rejects(seed(harness, 'test'), /restricted to NODE_ENV=development/);
    assert.deepEqual(harness.calls, []);
});

test('development seed CLI accepts only the verified local development database identity', () => {
    const assertTarget = seedDatabase.assertDevelopmentSeedTarget;
    const connection = { name: 'hostel_management_system', host: '127.0.0.1', port: 27017, db: { databaseName: 'hostel_management_system' } };
    assert.equal(assertTarget({
        uri: 'mongodb://127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs',
        env: { NODE_ENV: 'development' }, connection
    }), true);
    for (const uri of [
        'mongodb://127.0.0.1:27018/hostel_management_system?replicaSet=hmsTestRs',
        'mongodb://127.0.0.1:27017/hms_test_integration?replicaSet=hmsDevRs',
        'mongodb://localhost:27017/hostel_management_system?replicaSet=hmsDevRs'
    ]) assert.throws(() => assertTarget({ uri, env: { NODE_ENV: 'development' }, connection }), /target verification failed|restricted/i);
    assert.throws(() => assertTarget({
        uri: 'mongodb://127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs', env: { NODE_ENV: 'test' }, connection
    }), /target verification failed/i);
});

test('development seed CLI rejects an unapproved URI before opening a MongoDB connection', () => {
    const result = spawnSync(process.execPath, ['backend/seed.js'], {
        cwd: require('node:path').resolve(__dirname, '../..'),
        encoding: 'utf8',
        env: {
            ...process.env,
            NODE_ENV: 'development',
            JWT_SECRET: 'offline-seed-test-secret-value-32-bytes',
            MONGO_URI: 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs'
        }
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /restricted to the verified local hmsDevRs development database/i);
    assert.doesNotMatch(result.stdout + result.stderr, /MongoDB connected successfully/i);
});
