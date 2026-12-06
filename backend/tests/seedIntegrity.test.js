const assert = require('node:assert/strict');
const test = require('node:test');
const seedDatabase = require('../seed');

const collectionNames = ['Hostel', 'Student', 'Room', 'Bed', 'Allotment', 'Payment', 'MaintenanceTicket', 'Activity'];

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
            assert.deepEqual(filter, {});
            assert.equal(options.session, session);
            events.push(`count-start:${name}`);
            activeCountQueries += 1;
            maxConcurrentCountQueries = Math.max(maxConcurrentCountQueries, activeCountQueries);
            await Promise.resolve();
            activeCountQueries -= 1;
            events.push(`count-end:${name}`);
            return state[name].length + staged[name].length;
        },
        async insertMany(rows, options) {
            assert.equal(options.session, session, `${name} insert uses transaction session`);
            calls.push(name);
            events.push(`insert:${name}`);
            if (failOnInsert === name) throw new Error(`controlled ${name} write failure`);
            staged[name].push(...rows.map((row) => ({ ...row })));
            if (name === 'Student') {
                staged[name] = staged[name].map((row, index) => ({
                    ...row,
                    _id: `student-${index + 1}`
                }));
                return staged[name];
            }
            return staged[name];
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

    return { state, staged, models, calls, events, runTransaction, allocate, get maxConcurrentCountQueries() { return maxConcurrentCountQueries; } };
};

const seed = async (harness, nodeEnv = 'development') => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = nodeEnv;
    try {
        return await seedDatabase({
            models: harness.models,
            runTransaction: harness.runTransaction,
            allocate: harness.allocate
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
    assert.deepEqual(harness.events.slice(0, collectionNames.length * 2), collectionNames.flatMap((name) => [`count-start:${name}`, `count-end:${name}`]));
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
