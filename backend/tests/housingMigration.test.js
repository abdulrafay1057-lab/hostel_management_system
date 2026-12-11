'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { REQUIRED_INDEXES } = require('../config/indexReadiness');
const { IDENTIFIERS } = require('../utils/identifiers');
const {
    HOUSING_INDEXES,
    ORIGINAL_INDEXES,
    MigrationSafetyError,
    classifyInventory,
    executeTransaction,
    indexOptions,
    inspectRequiredIndexPlan,
    inspectPreflight,
    prepareHousingIndexes,
    requireValidCounterState,
    runMigration,
    validateTarget,
    verifyTargetTopology,
    TARGETS
} = require('../scripts/migrateHousing');

const oid = () => new mongoose.Types.ObjectId();
const legacyInventory = (overrides = {}) => ({
    hostels: [], beds: [], allotments: [],
    rooms: [{
        _id: oid(), number: '101', hostelId: null, type: 'Double', floor: 1,
        capacity: 2, occupied: 1, unavailable: 0, status: 'Available', occupants: ['Legacy Student'], archivedAt: null
    }],
    students: [{ _id: oid(), name: 'Legacy Student', roomNumber: '101', isArchived: false, archivedAt: null }],
    counters: [
        { _id: IDENTIFIERS.payment.counterId, sequence: 1 },
        { _id: IDENTIFIERS.maintenance.counterId, sequence: 3 }
    ],
    payments: [{ transactionId: 'TX-1043' }], maintenance: [{ ticketId: 'MR-34' }],
    protectedCounts: {}, collections: new Set(), names: {}
    , ...overrides
});

const compatibleIndex = (requirement) => ({
    key: requirement.keys,
    name: `test_${requirement.model}_${Object.keys(requirement.keys).join('_')}`,
    ...(requirement.unique ? { unique: true } : {}),
    ...(requirement.sparse ? { sparse: true } : {}),
    ...(requirement.partialFilterExpression ? { partialFilterExpression: requirement.partialFilterExpression } : {})
});

const makeDryRunHarness = ({ complete = false } = {}) => {
    const modelNames = ['User', 'RegistrationCode', 'Student', 'Room', 'Payment', 'MaintenanceTicket', 'CheckInRecord', 'Activity', 'Hostel', 'Bed', 'Allotment', 'RenewalRequest', 'TransferRequest', 'VisitorVisit', 'Notice', 'Complaint', 'AcademicSession', 'FeeStructure', 'FeeLiability', 'IdentifierCounter'];
    const models = Object.fromEntries(modelNames.map((name) => [name, {
        schema: { options: { autoIndex: true, autoCreate: true } },
        collection: { collectionName: `test_${name.toLowerCase()}` }
    }]));
    const legacyNames = new Set(['User', 'RegistrationCode', 'Student', 'Room', 'Payment', 'MaintenanceTicket', 'CheckInRecord', 'Activity', 'IdentifierCounter', 'Complaint'].map((name) => models[name].collection.collectionName));
    const docs = new Map([...legacyNames].map((name) => [name, []]));
    docs.set(models.IdentifierCounter.collection.collectionName, [
        { _id: 'payment', sequence: 0 }, { _id: 'maintenance', sequence: 0 }
    ]);
    const indexes = new Map();
    for (const requirement of ORIGINAL_INDEXES) {
        const name = models[requirement.model].collection.collectionName;
        if (!indexes.has(name)) indexes.set(name, []);
        indexes.get(name).push(compatibleIndex(requirement));
    }
    if (complete) {
        const hostelId = oid();
        const roomId = oid();
        legacyNames.add(models.Hostel.collection.collectionName);
        legacyNames.add(models.Bed.collection.collectionName);
        legacyNames.add(models.Allotment.collection.collectionName);
        legacyNames.add(models.VisitorVisit.collection.collectionName);
        legacyNames.add(models.Notice.collection.collectionName);
        legacyNames.add(models.FeeStructure.collection.collectionName);
        legacyNames.add(models.FeeLiability.collection.collectionName);
        docs.set(models.Hostel.collection.collectionName, [{ _id: hostelId, code: 'H01', name: 'Harbor Hostel', status: 'Active', archivedAt: null }]);
        docs.set(models.Room.collection.collectionName, [{ _id: roomId, number: '201', hostelId, type: 'Single', floor: 1, capacity: 1, occupied: 0, unavailable: 0, status: 'Available', occupants: [], archivedAt: null }]);
        docs.set(models.Bed.collection.collectionName, [{ _id: oid(), roomId, label: 'A', operationalState: 'Available', archivedAt: null }]);
        docs.set(models.Allotment.collection.collectionName, []);
        docs.set(models.VisitorVisit.collection.collectionName, []);
        docs.set(models.Notice.collection.collectionName, []);
        docs.set(models.Complaint.collection.collectionName, []);
        docs.set(models.FeeStructure.collection.collectionName, []);
        docs.set(models.FeeLiability.collection.collectionName, []);
        for (const requirement of HOUSING_INDEXES) {
            const name = models[requirement.model].collection.collectionName;
            if (!indexes.has(name)) indexes.set(name, []);
            indexes.get(name).push(compatibleIndex(requirement));
        }
    }
    const writeAttempts = [];
    const db = {
        listCollections: () => ({ toArray: async () => [...legacyNames].map((name) => ({ name })) }),
        createCollection: async (name) => {
            writeAttempts.push({ kind: 'collection', collection: name });
            legacyNames.add(name);
            if (!docs.has(name)) docs.set(name, []);
        },
        collection(name) {
            return {
                find: () => ({ toArray: async () => docs.get(name) || [] }),
                countDocuments: async () => (docs.get(name) || []).length,
                listIndexes: () => ({ toArray: async () => indexes.get(name) || [] }),
                createIndex: async (keys, options) => {
                    writeAttempts.push({ kind: 'index', collection: name, keys, options });
                    if (!indexes.has(name)) indexes.set(name, []);
                    indexes.get(name).push({ key: keys, ...options });
                },
                createCollection: async () => {
                    writeAttempts.push({ kind: 'collection', collection: name });
                    legacyNames.add(name);
                    if (!docs.has(name)) docs.set(name, []);
                },
                findOne: async () => null
            };
        },
        admin: () => ({ command: async (command) => command.hello
            ? { setName: 'hmsTestRs', isWritablePrimary: true }
            : { set: 'hmsTestRs', members: [{ health: 1, state: 1, self: true }] } })
    };
    const connection = {
        db, name: 'hms_test_housing_migration', host: '127.0.0.1', port: 27018,
        base: { set() {} }, startSession: async () => ({
            withTransaction: async (callback) => callback(), endSession: async () => {}
        })
    };
    return { models, connection, db, writeAttempts };
};

test('migration target guard accepts only explicit development or rehearsal identities', () => {
    const env = { NODE_ENV: 'test' };
    const rehearsalUri = 'mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs';
    assert.equal(validateTarget({ targetName: 'rehearsal', mode: 'dry-run', uri: rehearsalUri, env }).database, 'hms_test_housing_migration');
    for (const uri of [
        'mongodb://127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs',
        'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs',
        'mongodb://localhost:27018/hms_test_housing_migration?replicaSet=hmsTestRs',
        `${rehearsalUri}&directConnection=true`,
        'mongodb://user:pass@127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs'
    ]) {
        assert.throws(() => validateTarget({ targetName: 'rehearsal', mode: 'dry-run', uri, env }), MigrationSafetyError);
    }
    assert.throws(() => validateTarget({ targetName: 'development', mode: 'dry-run', uri: rehearsalUri, env: { NODE_ENV: 'development' } }), MigrationSafetyError);
    assert.throws(() => validateTarget({ targetName: 'rehearsal', mode: 'apply', uri: rehearsalUri, env, confirmations: {} }), MigrationSafetyError);
});

test('migration requires original indexes and plans additive housing, renewal, transfer, and complaint indexes', () => {
    assert.equal(REQUIRED_INDEXES.length, 33);
    assert.equal(ORIGINAL_INDEXES.length, 8);
    assert.equal(HOUSING_INDEXES.length, 25);
    const all = Object.fromEntries([...new Set(REQUIRED_INDEXES.map((item) => item.model))].map((model) => [model, []]));
    for (const requirement of ORIGINAL_INDEXES) all[requirement.model].push(compatibleIndex(requirement));
    const plan = inspectRequiredIndexPlan(all);
    assert.equal(plan.create.length, HOUSING_INDEXES.length);
    const expectedHousingIndexes = [
        ['Hostel', { code: 1 }, { unique: true }],
        ['Room', { hostelId: 1, number: 1 }, { unique: true }],
        ['Bed', { roomId: 1, label: 1 }, { unique: true }],
        ['Allotment', { studentId: 1 }, { unique: true, partialFilterExpression: { status: 'active' } }],
        ['Allotment', { bedId: 1 }, { unique: true, partialFilterExpression: { status: 'active', bedId: { $type: 'objectId' } } }],
        ['Payment', { idempotencyKey: 1 }, { unique: true, partialFilterExpression: { recordType: 'fee_settlement' } }],
        ['Payment', { bankReferenceNormalized: 1 }, { unique: true, partialFilterExpression: { recordType: 'fee_settlement', bankReferenceNormalized: { $type: 'string' } } }],
        ['Payment', { studentId: 1, recordType: 1, createdAt: -1, _id: -1 }, {}],
        ['Payment', { feeLiabilityId: 1, createdAt: -1, _id: -1 }, {}],
        ['RenewalRequest', { studentId: 1 }, { unique: true, partialFilterExpression: { status: 'Pending' } }],
        ['TransferRequest', { studentId: 1 }, { unique: true, partialFilterExpression: { status: 'Pending' } }],
        ['VisitorVisit', { studentId: 1, createdAt: -1, _id: -1 }, {}],
        ['VisitorVisit', { status: 1, expectedArrivalAt: 1, createdAt: 1 }, {}],
        ['VisitorVisit', { createdAt: -1, _id: -1 }, {}],
        ['Notice', { status: 1, createdAt: -1, _id: -1 }, {}],
        ['Notice', { status: 1, audienceType: 1, audienceRoles: 1, publishedAt: -1, _id: -1 }, {}],
        ['Complaint', { studentId: 1, createdAt: -1, _id: -1 }, {}],
        ['Complaint', { status: 1, createdAt: -1, _id: -1 }, {}],
        ['Complaint', { assignedTo: 1, status: 1, createdAt: -1, _id: -1 }, {}],
        ['AcademicSession', { name: 1 }, { unique: true }],
        ['AcademicSession', { status: 1 }, { unique: true, partialFilterExpression: { status: 'Active' } }],
        ['FeeStructure', { academicSessionId: 1, isActive: 1, dueDate: 1, _id: -1 }, {}],
        ['FeeLiability', { studentId: 1, academicSessionId: 1, feeStructureId: 1 }, { unique: true }],
        ['FeeLiability', { studentId: 1, dueDate: 1, _id: -1 }, {}],
        ['FeeLiability', { academicSessionId: 1, dueDate: 1, _id: -1 }, {}]
    ];
    assert.deepEqual(HOUSING_INDEXES.map((item) => [item.model, item.keys, indexOptions(item)]), expectedHousingIndexes);
    assert.deepEqual(indexOptions(HOUSING_INDEXES.find((item) => item.model === 'Allotment' && item.keys.studentId)), {
        unique: true, partialFilterExpression: { status: 'active' }
    });
    const missingGlobalRoomIndex = structuredClone(all);
    missingGlobalRoomIndex.Room = missingGlobalRoomIndex.Room.filter((item) => item.key.number !== 1);
    assert.throws(() => inspectRequiredIndexPlan(missingGlobalRoomIndex), /required existing index/);
    const incompatible = structuredClone(all);
    const requirement = HOUSING_INDEXES[0];
    incompatible[requirement.model].push({ ...compatibleIndex(requirement), unique: false });
    assert.throws(() => inspectRequiredIndexPlan(incompatible), /incompatible index/);
});

test('dry-run performs only reads and reports planned migration work', async () => {
    const { models, connection, writeAttempts } = makeDryRunHarness();
    const result = await runMigration({
        connection, models, targetName: 'rehearsal', mode: 'dry-run',
        uri: 'mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs',
        env: { NODE_ENV: 'test' }
    });
    assert.equal(result.writesPerformed, false);
    assert.equal(result.preflight.state, 'legacy');
    assert.equal(result.preflight.housingIndexesToCreate.length, 25);
    assert.deepEqual(writeAttempts, []);
});

test('housing migration index preparation additively creates missing housing, renewal, and transfer indexes', async () => {
    const { models, db, writeAttempts } = makeDryRunHarness();
    const preflight = await inspectPreflight(db, { models });
    const added = await prepareHousingIndexes(db, preflight);
    assert.equal(added.length, 25);
    assert.equal(writeAttempts.filter((item) => item.kind === 'index').length, 25);
    assert.deepEqual(writeAttempts.filter((item) => item.kind === 'index').map((item) => item.keys), HOUSING_INDEXES.map((item) => item.keys));
    assert.equal(writeAttempts.filter((item) => item.kind === 'collection').length, 10);
    const after = await inspectPreflight(db, { models });
    assert.equal(after.indexPlan.create.length, 0);
    assert.equal(after.classification.state, 'legacy');
});

test('fully migrated state prepares the request indexes and returns a no-op without business writes', async () => {
    const { models, connection, writeAttempts } = makeDryRunHarness({ complete: true });
    const result = await runMigration({
        connection, models, targetName: 'rehearsal', mode: 'apply',
        uri: 'mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs',
        env: { NODE_ENV: 'test' }, confirmations: { target: 'REHEARSAL:hms_test_housing_migration' }
    });
    assert.equal(result.state, 'no-op');
    assert.equal(result.businessRecordWrites, 0);
    assert.deepEqual(writeAttempts, [
        { kind: 'collection', collection: 'test_renewalrequest' },
        { kind: 'collection', collection: 'test_transferrequest' },
        { kind: 'collection', collection: 'test_academicsession' },
        {
            kind: 'index', collection: 'test_renewalrequest', keys: { studentId: 1 },
            options: { unique: true, partialFilterExpression: { status: 'Pending' } }
        },
        {
            kind: 'index', collection: 'test_transferrequest', keys: { studentId: 1 },
            options: { unique: true, partialFilterExpression: { status: 'Pending' } }
        },
        {
            kind: 'index', collection: 'test_academicsession', keys: { name: 1 },
            options: { unique: true }
        },
        {
            kind: 'index', collection: 'test_academicsession', keys: { status: 1 },
            options: { unique: true, partialFilterExpression: { status: 'Active' } }
        }
    ]);
});

test('legacy preflight accepts consistent inventory and rejects ambiguous or contradictory states', () => {
    const legacy = legacyInventory();
    assert.equal(classifyInventory(legacy).state, 'legacy');
    assert.equal(classifyInventory({ ...legacy, collections: new Set(['hostels', 'beds', 'allotments']) }).state, 'legacy', 'empty canonical collections from additive preparation are accepted');
    const duplicateRoom = legacyInventory({ rooms: [legacyInventory().rooms[0], { ...legacyInventory().rooms[0], _id: oid() }] });
    assert.throws(() => classifyInventory(duplicateRoom), /Duplicate Room numbers/);
    const mismatch = legacyInventory({ rooms: [{ ...legacyInventory().rooms[0], occupants: [] }] });
    assert.throws(() => classifyInventory(mismatch), /contradict each other/);
    const emptyStringLink = legacyInventory({ rooms: [{ ...legacyInventory().rooms[0], hostelId: '' }] });
    assert.throws(() => classifyInventory(emptyStringLink), /partial or inconsistent|active H01/);
    const unavailable = legacyInventory({ rooms: [{ ...legacyInventory().rooms[0], unavailable: 1, status: 'Available' }] });
    assert.throws(() => classifyInventory(unavailable), /Unavailable Bed identities/);
    const partial = legacyInventory({ hostels: [{ _id: oid(), code: 'H01', name: 'Wrong label', status: 'Active' }] });
    assert.throws(() => classifyInventory(partial), /partial or inconsistent|partial|canonical/i);
    const archivedWithAssignment = legacyInventory({ students: [{ ...legacyInventory().students[0], isArchived: true }] });
    assert.throws(() => classifyInventory(archivedWithAssignment), /archived Student still has a Room assignment/);
    const archivedRoom = legacyInventory({ rooms: [{ ...legacyInventory().rooms[0], status: 'Archived' }] });
    assert.throws(() => classifyInventory(archivedRoom), /Archived Rooms require separate reconciliation/);
});

test('complete canonical state allows no active allotments and preserves unresolved assignment semantics', () => {
    const hostelId = oid();
    const roomId = oid();
    const emptyRoomState = {
        hostels: [{ _id: hostelId, code: 'H01', name: 'Harbor Hostel', status: 'Active', archivedAt: null }],
        rooms: [{ _id: roomId, number: '201', hostelId, capacity: 2, occupied: 0, unavailable: 0, status: 'Available', occupants: [], archivedAt: null }],
        beds: ['A', 'B'].map((label) => ({ _id: oid(), roomId, label, operationalState: 'Available', archivedAt: null })),
        allotments: [], students: [], counters: [], payments: [], maintenance: []
    };
    assert.equal(classifyInventory(emptyRoomState).state, 'complete');
    assert.throws(() => classifyInventory({ ...emptyRoomState, hostels: [{ ...emptyRoomState.hostels[0], status: 'Inactive' }] }), /exactly one active H01/);
    const unresolved = {
        ...emptyRoomState,
        rooms: [{ ...emptyRoomState.rooms[0], occupied: 1, occupants: ['Unresolved'] }],
        students: [{ _id: oid(), name: 'Unresolved', roomNumber: '201', isArchived: false }]
    };
    unresolved.allotments = [{ studentId: unresolved.students[0]._id, roomId, status: 'active', assignmentResolution: 'legacy-unresolved' }];
    assert.equal(classifyInventory(unresolved).state, 'complete');
    assert.throws(() => classifyInventory({ ...unresolved, allotments: [{ ...unresolved.allotments[0], bedId: oid() }] }), /must not claim a physical Bed/);
    assert.throws(() => classifyInventory({ ...emptyRoomState, beds: [{ ...emptyRoomState.beds[0], label: 'Z' }, emptyRoomState.beds[1]] }), /Bed labels do not match/);
});

test('identifier counters preserve ahead sequences and compare suffixes numerically', () => {
    const counters = [
        { _id: 'payment', sequence: 110 },
        { _id: 'maintenance', sequence: 30 }
    ];
    const result = requireValidCounterState(counters, [{ transactionId: 'TX-1143' }, { transactionId: 'TX-1100' }], [{ ticketId: 'MR-54' }]);
    assert.deepEqual(result.payment, { sequence: 110, minimumSequence: 101 });
    assert.throws(() => requireValidCounterState([{ _id: 'payment', sequence: 57 }, counters[1]], [{ transactionId: 'TX-1100' }], []), /behind an existing identifier/);
    assert.throws(() => requireValidCounterState([{ _id: 'payment', sequence: Number.MAX_SAFE_INTEGER }, counters[1]], [], []), /outside the safe allocation range/);
    assert.throws(() => requireValidCounterState([counters[0]], [], []), /counter is missing/);
    assert.throws(() => requireValidCounterState([{ _id: 'payment', sequence: -1 }, counters[1]], [], []), /counter is invalid/);
});

test('migration transaction uses bounded majority options and always closes its session', async () => {
    let options;
    let ended = 0;
    const session = {
        async withTransaction(callback, suppliedOptions) { options = suppliedOptions; await callback(); },
        async endSession() { ended += 1; }
    };
    await executeTransaction({ startSession: async () => session }, async () => 'done');
    assert.deepEqual(options, {
        readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' },
        readPreference: 'primary', maxCommitTimeMS: 10_000
    });
    assert.equal(ended, 1);

    let attempts = 0;
    const uncertainSession = {
        async withTransaction(callback) {
            attempts += 1;
            await callback();
            throw Object.assign(new Error('private'), { hasErrorLabel: (label) => label === 'UnknownTransactionCommitResult' });
        },
        async endSession() {}
    };
    await assert.rejects(executeTransaction({ startSession: async () => uncertainSession }, async () => undefined), (error) => error.name === 'MigrationOutcomeUncertainError');
    assert.equal(attempts, 1, 'uncertain commit outcomes are never blindly retried');
});

test('topology verification requires the sole approved writable replica-set primary and closes probe sessions', async () => {
    let ended = 0;
    const commands = [];
    const connection = {
        db: {
            admin: () => ({ command: async (command) => {
                commands.push(command);
                return command.hello
                    ? { setName: 'hmsTestRs', isWritablePrimary: true }
                    : { set: 'hmsTestRs', members: [{ health: 1, state: 1, self: true }] };
            } }),
            collection: () => ({ findOne: async () => null })
        },
        name: 'hms_test_housing_migration', host: '127.0.0.1', port: 27018,
        startSession: async () => ({
            withTransaction: async (callback) => callback(),
            endSession: async () => { ended += 1; }
        })
    };
    assert.equal(await verifyTargetTopology(connection, TARGETS.rehearsal), true);
    assert.deepEqual(commands, [{ hello: 1 }, { replSetGetStatus: 1 }]);
    assert.equal(ended, 1);
    await assert.rejects(verifyTargetTopology({ ...connection, port: 27017 }, TARGETS.rehearsal), /Connected MongoDB identity/);
});

test('failed transaction capability probe closes its session and blocks readiness', async () => {
    let ended = 0;
    const connection = {
        db: { admin: () => ({ command: async (command) => command.hello
            ? { setName: 'hmsTestRs', isWritablePrimary: true }
            : { set: 'hmsTestRs', members: [{ health: 1, state: 1, self: true }] } }),
        collection: () => ({ findOne: async () => null }) },
        name: 'hms_test_housing_migration', host: '127.0.0.1', port: 27018,
        startSession: async () => ({
            withTransaction: async () => { throw new Error('private probe detail'); },
            endSession: async () => { ended += 1; }
        })
    };
    await assert.rejects(verifyTargetTopology(connection, TARGETS.rehearsal), /read-only transaction capability probe failed/);
    assert.equal(ended, 1);
});

test('invalid runMigration target is rejected before touching a connection', async () => {
    let touched = false;
    await assert.rejects(runMigration({
        connection: { get db() { touched = true; throw new Error('must not connect'); } },
        targetName: 'rehearsal', mode: 'dry-run', uri: '', env: { NODE_ENV: 'test' }
    }), /Supply the target URI/);
    assert.equal(touched, false);
});
