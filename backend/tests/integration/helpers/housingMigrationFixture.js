'use strict';

const crypto = require('node:crypto');
const mongoose = require('mongoose');
const migration = require('../../../scripts/migrateHousing');
const { hasRequiredIndex } = require('../../../config/indexReadiness');

const APPROVED_URI = 'mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs';
const INDEXED_MODEL_NAMES = Object.freeze(['User', 'RegistrationCode', 'Student', 'Room', 'Payment', 'MaintenanceTicket']);
const MODEL_NAMES = Object.freeze([
    'User', 'RegistrationCode', 'Student', 'Room', 'Payment', 'MaintenanceTicket',
    'CheckInRecord', 'Activity', 'Hostel', 'Bed', 'Allotment', 'RenewalRequest', 'TransferRequest', 'VisitorVisit', 'Notice', 'Complaint', 'AcademicSession', 'FeeStructure', 'FeeLiability', 'HostelService', 'ServiceRequest', 'IdentifierCounter'
]);
const FIXTURE_INSERT_ORDER = Object.freeze([
    'Student', 'User', 'Room', 'Payment', 'MaintenanceTicket', 'CheckInRecord',
    'RegistrationCode', 'Activity', 'IdentifierCounter'
]);
const FIXTURE_CLEANUP_ORDER = Object.freeze([
    'ServiceRequest', 'HostelService', 'Complaint', 'Activity', 'CheckInRecord', 'Payment', 'MaintenanceTicket', 'RegistrationCode', 'RenewalRequest', 'TransferRequest',
    'FeeLiability', 'FeeStructure', 'Allotment', 'Bed', 'User', 'Room', 'Student', 'Hostel', 'AcademicSession', 'IdentifierCounter'
]);
const FIXTURE_COUNTS = Object.freeze({
    Student: 9, Room: 9, User: 5, Payment: 10, MaintenanceTicket: 8,
    CheckInRecord: 2, RegistrationCode: 3, Activity: 44,
    IdentifierCounter: 2, Hostel: 0, Bed: 0, Allotment: 0, RenewalRequest: 0, TransferRequest: 0, VisitorVisit: 0, Notice: 0, Complaint: 0, AcademicSession: 0, FeeStructure: 0, FeeLiability: 0, HostelService: 0, ServiceRequest: 0
});
const HASH = (value) => crypto.createHash('sha256').update(value).digest('hex');
const sameOrderedObject = (left, right) => {
    const a = Object.entries(left || {});
    const b = Object.entries(right || {});
    return a.length === b.length && a.every(([key, value], index) => key === b[index][0]
        && JSON.stringify(value) === JSON.stringify(b[index][1]));
};
const safetyError = (message) => Object.assign(new Error(message), { name: 'HousingMigrationFixtureSafetyError' });
const newId = () => new mongoose.Types.ObjectId();
const sharedDates = Object.freeze({
    createdAt: new Date('2020-01-01T00:00:00.000Z'),
    updatedAt: new Date('2020-01-01T00:00:00.000Z')
});

const assertApprovedEnvironment = (env = process.env, uri = env.HMS_HOUSING_MIGRATION_URI) => {
    const target = migration.validateTarget({ targetName: 'rehearsal', mode: 'dry-run', uri, env });
    if (target.uri !== APPROVED_URI) throw safetyError('Only the approved housing migration rehearsal database is permitted.');
    return target;
};

const collectionNameFor = (models, modelName) => {
    const name = models?.[modelName]?.collection?.collectionName;
    if (typeof name !== 'string' || !name) throw safetyError(`The ${modelName} collection is unavailable for guarded fixture handling.`);
    return name;
};

const assertEmptyInventory = async (db, models, { session } = {}) => {
    const collectionNames = new Set(MODEL_NAMES.map((name) => collectionNameFor(models, name)));
    if (!session) {
        const actual = await db.listCollections({}, { nameOnly: true }).toArray();
        for (const collection of actual) {
            if (!collection.name.startsWith('system.')) collectionNames.add(collection.name);
        }
    }

    for (const name of collectionNames) {
        const count = await db.collection(name).countDocuments({}, session ? { session } : {});
        if (count !== 0) {
            throw safetyError('The dedicated rehearsal database must have an empty business inventory before fixture setup. No records were changed.');
        }
    }
    return true;
};

const originalIndexOptions = (requirement) => ({
    unique: true,
    ...(requirement.sparse ? { sparse: true } : {})
});

const readIndexDefinitions = async (db, models) => {
    const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name));
    const indexes = {};
    for (const requirement of migration.ORIGINAL_INDEXES) {
        const collectionName = collectionNameFor(models, requirement.model);
        if (!existing.has(collectionName)) {
            indexes[requirement.model] ||= [];
            continue;
        }
        try {
            indexes[requirement.model] = await db.collection(collectionName).listIndexes().toArray();
        } catch (error) {
            if (error?.code === 26 || error?.codeName === 'NamespaceNotFound') indexes[requirement.model] = [];
            else throw safetyError('Original unique indexes could not be inspected; fixture preparation stopped.');
        }
    }
    return { existing, indexes };
};

const prepareOriginalIndexes = async (db, models) => {
    const { existing, indexes } = await readIndexDefinitions(db, models);
    const planned = [];
    for (const requirement of migration.ORIGINAL_INDEXES) {
        const current = indexes[requirement.model] || [];
        const sameKey = current.filter((index) => sameOrderedObject(index.key, requirement.keys));
        if (sameKey.some((index) => !hasRequiredIndex([index], requirement))) {
            throw safetyError(`An incompatible original index exists for ${requirement.model}; no index was changed.`);
        }
        if (!sameKey.some((index) => hasRequiredIndex([index], requirement))) planned.push(requirement);
    }

    const collectionsToCreate = [...new Set(planned.map((requirement) => collectionNameFor(models, requirement.model)))];
    for (const name of collectionsToCreate) {
        if (existing.has(name)) continue;
        try {
            await db.createCollection(name);
            existing.add(name);
        } catch (error) {
            if (error?.code !== 48 && error?.codeName !== 'NamespaceExists') {
                throw safetyError('An original index collection could not be prepared; existing collections were not replaced.');
            }
        }
    }
    for (const requirement of planned) {
        try {
            await db.collection(collectionNameFor(models, requirement.model))
                .createIndex(requirement.keys, originalIndexOptions(requirement));
        } catch {
            throw safetyError(`An original unique index could not be prepared for ${requirement.model}; no existing index was dropped or replaced.`);
        }
    }

    const verified = await readIndexDefinitions(db, models);
    for (const requirement of migration.ORIGINAL_INDEXES) {
        if (!hasRequiredIndex(verified.indexes[requirement.model] || [], requirement)) {
            throw safetyError(`The original unique index for ${requirement.model} was not verified after preparation.`);
        }
    }
    return Object.freeze(planned.map((requirement) => `${requirement.model}.${Object.keys(requirement.keys).join('+')}`));
};

const buildSyntheticLegacyFixtures = () => {
    const students = Array.from({ length: 9 }, (_, index) => ({
        _id: newId(),
        name: `Migration Fixture Student ${String(index + 1).padStart(2, '0')}`,
        registrationNumber: `HMS-MIG-REG-${String(index + 1).padStart(2, '0')}`,
        email: `hms-mig-student-${String(index + 1).padStart(2, '0')}@integration.invalid`,
        phone: `0300000${String(index + 1).padStart(4, '0')}`,
        department: 'Synthetic Integration Department',
        roomNumber: `HMS-MIG-${101 + index}`,
        isArchived: false,
        archivedAt: null,
        ...sharedDates
    }));
    const users = Array.from({ length: 5 }, (_, index) => ({
        _id: newId(),
        name: `Migration Fixture User ${index + 1}`,
        email: `hms-mig-user-${index + 1}@integration.invalid`,
        passwordHash: 'NOT_A_VALID_CREDENTIAL_HASH_FIXTURE_ONLY',
        role: ['admin', 'staff', 'staff', 'office_staff', 'student'][index],
        isActive: true,
        ...(index === 4 ? { studentId: students[0]._id } : {}),
        ...sharedDates
    }));
    const rooms = students.map((student, index) => ({
        _id: newId(),
        number: student.roomNumber,
        type: 'Dorm',
        floor: Math.floor(index / 3) + 1,
        capacity: 3,
        occupied: 1,
        unavailable: 0,
        status: 'Available',
        occupants: [student.name],
        allocationVersion: 0,
        archivedAt: null,
        ...sharedDates
    }));
    const payments = Array.from({ length: 10 }, (_, index) => ({
        _id: newId(),
        transactionId: `TX-${1035 + index}`,
        student: students[index % students.length].name,
        reg: students[index % students.length].registrationNumber,
        description: `Synthetic migration payment ${index + 1}`,
        amount: 10_000 + index,
        date: '2020-01-01',
        status: 'Paid',
        ...sharedDates
    }));
    const maintenanceTickets = Array.from({ length: 8 }, (_, index) => ({
        _id: newId(),
        ticketId: `MR-${27 + index}`,
        room: rooms[index % rooms.length].number,
        issue: `Synthetic migration maintenance issue ${index + 1}`,
        priority: 'Medium',
        date: '2020-01-02',
        status: 'Resolved',
        notes: '',
        ...sharedDates
    }));
    const checkInRecords = [0, 1].map((index) => ({
        _id: newId(), studentId: students[index]._id, allotmentId: null, bedId: null,
        studentName: students[index].name, type: 'checkin', date: '2020-01-03',
        roomNumber: rooms[index].number, bed: 'Historical label not used for migration',
        idDocument: 'SYNTHETIC-ONLY', keysReturned: false, condition: '', notes: '',
        ...sharedDates
    }));
    const registrationCodes = Array.from({ length: 3 }, (_, index) => ({
        _id: newId(), studentId: students[index]._id,
        codeHash: HASH(`hms-migration-fixture-code-hash-${index + 1}`),
        createdBy: users[0]._id,
        expiresAt: new Date('2099-01-01T00:00:00.000Z'), consumedAt: null,
        ...sharedDates
    }));
    const activities = Array.from({ length: 44 }, (_, index) => ({
        _id: newId(), text: `Synthetic migration activity ${index + 1}`, tone: 'brand',
        actorId: users[index % users.length]._id, actorName: users[index % users.length].name,
        actorRole: users[index % users.length].role, action: 'migration.fixture.snapshot',
        resourceType: 'fixture', resourceId: `fixture-${index + 1}`,
        ...sharedDates
    }));
    const identifierCounters = [
        { _id: 'payment', sequence: 2 },
        { _id: 'maintenance', sequence: 3 }
    ];

    return Object.freeze({
        User: users,
        Student: students,
        Room: rooms,
        Payment: payments,
        MaintenanceTicket: maintenanceTickets,
        CheckInRecord: checkInRecords,
        RegistrationCode: registrationCodes,
        Activity: activities,
        IdentifierCounter: identifierCounters,
        Hostel: [], Bed: [], Allotment: [], RenewalRequest: [], TransferRequest: [], VisitorVisit: [], Notice: [], Complaint: [], AcademicSession: [], FeeStructure: [], FeeLiability: [], HostelService: [], ServiceRequest: []
    });
};

const createOwnershipLedger = (fixtures = {}) => {
    const owned = new Map();
    const track = (modelName, id) => {
        if (!MODEL_NAMES.includes(modelName) || (id === undefined || id === null)) {
            throw safetyError('Fixture ownership requires a known collection and exact document ID.');
        }
        if (modelName !== 'IdentifierCounter' && !mongoose.isValidObjectId(id)) {
            throw safetyError('Fixture ownership requires a valid ObjectId for business documents.');
        }
        if (!owned.has(modelName)) owned.set(modelName, new Map());
        owned.get(modelName).set(String(id), id);
    };
    for (const [modelName, documents] of Object.entries(fixtures)) {
        for (const document of documents) track(modelName, document._id);
    }
    return Object.freeze({
        track,
        ids(modelName) { return [...(owned.get(modelName)?.values() || [])]; },
        entries() { return [...owned.entries()].flatMap(([modelName, ids]) => [...ids.values()].map((id) => ({ modelName, id }))); }
    });
};

const insertSyntheticFixtures = async ({ connection, db, models, fixtures, ledger }) => {
    const session = await connection.startSession();
    let operationError;
    try {
        await session.withTransaction(async () => {
            await assertEmptyInventory(db, models, { session });
            for (const modelName of FIXTURE_INSERT_ORDER) {
                const documents = fixtures[modelName] || [];
                if (!documents.length) continue;
                await db.collection(collectionNameFor(models, modelName)).insertMany(documents, { session, ordered: true });
            }
        }, {
            readPreference: 'primary', readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' }, maxCommitTimeMS: 10_000
        });
    } catch (error) {
        operationError = error;
        throw error;
    } finally {
        try {
            await session.endSession();
        } catch {
            const cleanupError = safetyError('The fixture transaction session could not be closed.');
            if (operationError) throw new AggregateError([operationError, cleanupError], 'Fixture setup and transaction cleanup both failed.');
            throw cleanupError;
        }
    }
    return ledger.entries().length;
};

const captureMigrationOwnedIds = async ({ db, models, ledger, fixtureRoomIds, fixtureStudentIds, baselineCanonicalIds = {} }) => {
    const baseline = Object.fromEntries(['Hostel', 'Bed', 'Allotment'].map((name) => [
        name, new Set((baselineCanonicalIds[name] || []).map(String))
    ]));
    const collect = async (modelName, filter) => {
        const rows = await db.collection(collectionNameFor(models, modelName))
            .find(filter, { projection: { _id: 1 } }).toArray();
        for (const row of rows) {
            if (!baseline[modelName].has(String(row._id))) ledger.track(modelName, row._id);
        }
    };
    await collect('Hostel', { code: 'H01' });
    if (fixtureRoomIds.length) {
        await collect('Bed', { roomId: { $in: fixtureRoomIds } });
    }
    if (fixtureRoomIds.length && fixtureStudentIds.length) {
        await collect('Allotment', {
            roomId: { $in: fixtureRoomIds }, studentId: { $in: fixtureStudentIds },
            status: 'active', assignmentResolution: 'legacy-unresolved'
        });
    }
    return Object.freeze({
        Hostel: ledger.ids('Hostel'), Bed: ledger.ids('Bed'), Allotment: ledger.ids('Allotment')
    });
};

const cleanupOwnedFixtures = async ({ db, models, ledger }) => {
    const failures = [];
    for (const modelName of FIXTURE_CLEANUP_ORDER) {
        for (const id of ledger.ids(modelName)) {
            const collection = db.collection(collectionNameFor(models, modelName));
            try {
                await collection.deleteOne({ _id: id });
                const remaining = await collection.findOne({ _id: id }, { projection: { _id: 1 } });
                if (remaining) failures.push(`${modelName}:${String(id)}`);
            } catch {
                failures.push(`${modelName}:${String(id)}`);
            }
        }
    }
    if (failures.length) throw safetyError(`Exact fixture cleanup or verification failed for ${failures.length} tracked document(s).`);
    return true;
};

const verifyOriginalIndexes = async (db, models) => {
    const { indexes } = await readIndexDefinitions(db, models);
    for (const requirement of migration.ORIGINAL_INDEXES) {
        if (!hasRequiredIndex(indexes[requirement.model] || [], requirement)) {
            throw safetyError(`Cleanup verification found an original index missing for ${requirement.model}.`);
        }
    }
    return true;
};

const verifyAllIndexes = async (db, models) => {
    const { indexes } = await readIndexDefinitions(db, models);
    const { REQUIRED_INDEXES } = require('../../../config/indexReadiness');
    for (const requirement of REQUIRED_INDEXES) {
        const collectionName = collectionNameFor(models, requirement.model);
        let actual = indexes[requirement.model];
        if (!actual && models[requirement.model]) {
            actual = await db.collection(collectionName).listIndexes().toArray();
        }
        if (!hasRequiredIndex(actual || [], requirement)) {
            throw safetyError(`Cleanup verification found a required index missing for ${requirement.model}.`);
        }
    }
    return true;
};

module.exports = {
    APPROVED_URI,
    FIXTURE_CLEANUP_ORDER,
    FIXTURE_COUNTS,
    FIXTURE_INSERT_ORDER,
    INDEXED_MODEL_NAMES,
    MODEL_NAMES,
    assertApprovedEnvironment,
    assertEmptyInventory,
    buildSyntheticLegacyFixtures,
    captureMigrationOwnedIds,
    cleanupOwnedFixtures,
    collectionNameFor,
    createOwnershipLedger,
    insertSyntheticFixtures,
    prepareOriginalIndexes,
    verifyAllIndexes,
    verifyOriginalIndexes
};
