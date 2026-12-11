'use strict';

const crypto = require('node:crypto');
const mongoose = require('mongoose');
const isDeepStrictEqual = require('node:util').isDeepStrictEqual;
const database = require('./testDatabase');
const migration = require('../../../scripts/migrateIdentity');
const identity = require('../../../utils/identityMigration');
const { normalizeApplicationIdentityKey } = require('../../../utils/applicationValidation');
const { REQUIRED_INDEXES, hasRequiredIndex } = require('../../../config/indexReadiness');

const APPROVED_URI = 'mongodb://127.0.0.1:27018/hms_test_identity_migration?replicaSet=hmsTestRs';
const SYNTHETIC_COUNTER_SEQUENCES = Object.freeze({ payment: 12, maintenance: 19 });
const MODEL_NAMES = Object.freeze([
    'User', 'RegistrationCode', 'Student', 'Room', 'Payment', 'MaintenanceTicket', 'IdentifierCounter', 'AcademicSession',
    'Activity', 'Hostel', 'Bed', 'Allotment', 'RenewalRequest', 'TransferRequest', 'VisitorVisit', 'CheckInRecord', 'HostelApplication', 'IdentityClaim', 'FeeStructure', 'FeeLiability'
]);
const cleanupOrder = Object.freeze([
    'Activity', 'CheckInRecord', 'Payment', 'MaintenanceTicket', 'RegistrationCode', 'RenewalRequest', 'TransferRequest', 'HostelApplication',
    'IdentityClaim', 'VisitorVisit', 'FeeLiability', 'FeeStructure', 'Allotment', 'Bed', 'User', 'Room', 'Student', 'Hostel', 'AcademicSession', 'IdentifierCounter'
]);
const err = (message) => Object.assign(new Error(message), { name: 'IdentityMigrationFixtureSafetyError' });
const id = () => new mongoose.Types.ObjectId();
const assertApprovedEnvironment = (env = process.env, uri = env.HMS_IDENTITY_MIGRATION_URI) => {
    if (env.NODE_ENV !== 'test') throw err('NODE_ENV must be exactly test.');
    if (uri !== APPROVED_URI) throw err('HMS_IDENTITY_MIGRATION_URI must equal the dedicated identity migration rehearsal URI.');
    return identity.validateTarget({
        targetName: 'rehearsal', mode: 'dry-run', uri, env
    });
};

const assertTarget = async (connection) => {
    await migration.verifyTargetTopology(connection, identity.TARGETS.rehearsal);
    if (!connection?.db || connection.name !== 'hms_test_identity_migration'
        || connection.db.databaseName !== 'hms_test_identity_migration'
        || connection.host !== '127.0.0.1' || Number(connection.port) !== 27018) {
        throw err('Connected identity rehearsal database identity did not match the approved loopback target.');
    }
    return true;
};

const models = () => {
    mongoose.set('autoIndex', false);
    mongoose.set('autoCreate', false);
    return { ...database.getModels(), ...migration.MODELS };
};

const collectionNames = (db, modelSet = models()) => new Map(MODEL_NAMES.map((name) => [
    name, modelSet[name]?.collection?.collectionName
]));

const assertEmptyInventory = async (connection, modelSet = models()) => {
    await assertTarget(connection);
    const db = connection.db;
    const names = new Set([...collectionNames(db, modelSet).values(), identity.METADATA_COLLECTION]);
    const existing = await db.listCollections({}, { nameOnly: true }).toArray();
    for (const collection of existing) if (!collection.name.startsWith('system.')) names.add(collection.name);
    for (const name of names) {
        const count = await db.collection(name).countDocuments({});
        if (count !== 0) throw err('Dedicated identity migration rehearsal inventory is not empty; no fixtures were written.');
    }
    return true;
};

const createCollectionIfMissing = async (connection, name) => {
    await assertTarget(connection);
    const db = connection.db;
    const exists = await db.listCollections({ name }, { nameOnly: true }).hasNext();
    if (exists) return;
    try { await db.createCollection(name); }
    catch (error) {
        if (error?.code !== 48 && error?.codeName !== 'NamespaceExists') throw err('A required synthetic fixture collection could not be prepared.');
    }
};

const indexes = async (collection) => {
    try { return await collection.listIndexes().toArray(); }
    catch (error) {
        if (error?.code === 26 || error?.codeName === 'NamespaceNotFound') return [];
        throw err('The rehearsal index inventory could not be read.');
    }
};

const exactKey = (left, right) => JSON.stringify(Object.entries(left || {})) === JSON.stringify(Object.entries(right || {}));
const compatibleLegacyApplicationIndex = (actual, keys, options) => {
    const uniqueMatches = options.unique === true
        ? actual.unique === true
        : actual.unique === undefined || actual.unique === false;
    return exactKey(actual.key, keys) && uniqueMatches && actual.sparse !== true
        && actual.partialFilterExpression === undefined && actual.expireAfterSeconds === undefined
        && (!actual.collation || (actual.collation.locale === 'simple' && Object.keys(actual.collation).length === 1));
};
const ensureIndex = async (connection, collectionName, keys, options, compatible = (actual) =>
    exactKey(actual.key, keys) && Boolean(actual.unique) === Boolean(options.unique)
    && Boolean(actual.sparse) === Boolean(options.sparse)
    && JSON.stringify(actual.partialFilterExpression) === JSON.stringify(options.partialFilterExpression)) => {
    const db = connection.db;
    await createCollectionIfMissing(connection, collectionName);
    const collection = db.collection(collectionName);
    const current = await indexes(collection);
    const same = current.filter((index) => exactKey(index.key, keys));
    if (same.some((index) => !compatible(index))) throw err('An incompatible existing fixture index blocks the rehearsal; no index was replaced.');
    if (same.some(compatible)) return;
    await assertTarget(connection);
    await collection.createIndex(keys, options);
};

const prepareLegacyIndexes = async (connection, modelSet = models()) => {
    await assertTarget(connection);
    const db = connection.db;
    const byModel = Object.fromEntries(Object.entries(modelSet).map(([name, model]) => [name, model.collection.collectionName]));
    for (const requirement of REQUIRED_INDEXES) {
        const name = byModel[requirement.model];
        const options = {
            unique: requirement.unique,
            ...(requirement.sparse ? { sparse: true } : {}),
            ...(requirement.partialFilterExpression ? { partialFilterExpression: requirement.partialFilterExpression } : {}),
            name: 'c5_legacy_' + requirement.model.toLowerCase() + '_' + Object.keys(requirement.keys).join('_')
        };
        await ensureIndex(connection, name, requirement.keys, options, (actual) =>
            hasRequiredIndex([actual], requirement));
    }
    // Prepare the legacy six-index application manifest, retaining the two
    // approved obsolete identity/session unique indexes for the real transition.
    for (const [keys, schemaOptions] of modelSet.HostelApplication.schema.indexes()) {
        const oldUnique = exactKey(keys, { registrationNumber: 1, academicSession: 1 })
            || exactKey(keys, { registrationNumberKey: 1, academicSessionKey: 1 });
        const options = { ...schemaOptions, ...(oldUnique ? { unique: true } : {}) };
        await ensureIndex(connection, byModel.HostelApplication, keys, options,
            (actual) => compatibleLegacyApplicationIndex(actual, keys, options));
    }
    const claimIndexes = await indexes(db.collection(byModel.IdentityClaim));
    if (claimIndexes.some((entry) => entry.name !== '_id_')) throw err('IdentityClaim indexes already exist without migration completion metadata; manual review is required.');
    await ensureIndex(connection, byModel.Payment, { description: 1 }, { name: 'c5_unrelated_payment_description' });
    const roomIndexes = await indexes(db.collection(byModel.Room));
    if (!roomIndexes.some((entry) => exactKey(entry.key, { number: 1 }) && entry.unique === true)) {
        throw err('The existing global Room.number unique index was not preserved.');
    }
    const appIndexes = await indexes(db.collection(byModel.HostelApplication));
    for (const key of [
        { registrationNumber: 1, academicSession: 1 },
        { registrationNumberKey: 1, academicSessionKey: 1 }
    ]) {
        if (!appIndexes.some((entry) => exactKey(entry.key, key) && entry.unique === true
            && entry.partialFilterExpression === undefined && entry.sparse !== true)) {
            throw err('Both exact obsolete application identity/session unique indexes are required for the legacy rehearsal fixture.');
        }
    }
    return true;
};

const ledger = () => {
    const owned = new Map();
    const track = (modelName, documentId) => {
        if (!MODEL_NAMES.includes(modelName) || documentId === undefined || documentId === null) throw err('Fixture ownership requires a known model and exact document ID.');
        if (!owned.has(modelName)) owned.set(modelName, new Map());
        owned.get(modelName).set(String(documentId), documentId);
    };
    return {
        track,
        ids(name) { return [...(owned.get(name)?.values() || [])]; },
        entries() { return [...owned.entries()].flatMap(([name, values]) => [...values.values()].map((value) => ({ modelName: name, id: value }))); }
    };
};

const studentDoc = (label, overrides = {}) => ({
    _id: id(), name: 'Synthetic legacy Student ' + label, registrationNumber: 'C5-MIG-' + label,
    email: 'c5-mig-' + label.toLowerCase() + '@integration.invalid', phone: '03001234567',
    department: 'Synthetic Migration Department', roomNumber: null, isArchived: false, archivedAt: null,
    createdAt: new Date('2020-01-01T00:00:00.000Z'), updatedAt: new Date('2020-01-01T00:00:00.000Z'),
    ...overrides
});
const userDoc = (label, email, role, overrides = {}) => ({
    _id: id(), name: 'Synthetic legacy User ' + label, email, passwordHash: 'TEST_ONLY_SYNTHETIC_HASH',
    role, isActive: true, createdAt: new Date('2020-01-01T00:00:00.000Z'),
    updatedAt: new Date('2020-01-01T00:00:00.000Z'), ...overrides
});
const appDoc = ({ suffix, status = 'Pending', registrationNumber, academicSession = 'Fall 2027', reviewerId, studentId, verified = false }) => ({
    _id: id(), applicationReference: 'HMA-' + String(suffix).repeat(32),
    accessSecretHash: 'sha256:' + String(suffix).repeat(64),
    applicantName: 'Synthetic migration applicant ' + suffix,
    registrationNumber, registrationNumberKey: normalizeApplicationIdentityKey(registrationNumber),
    email: 'c5-migration-app-' + suffix + '@integration.invalid',
    phone: '03000000000', department: 'Synthetic Migration Department',
    academicSession, academicSessionKey: normalizeApplicationIdentityKey(academicSession),
    status, submittedAt: new Date('2020-02-01T00:00:00.000Z'),
    reviewedBy: status === 'Pending' ? null : reviewerId,
    reviewedAt: status === 'Pending' ? null : new Date('2020-02-02T00:00:00.000Z'),
    reviewNotes: [], decidedBy: ['Approved', 'Rejected'].includes(status) ? reviewerId : null,
    decidedAt: ['Approved', 'Rejected'].includes(status) ? new Date('2020-02-03T00:00:00.000Z') : null,
    rejectionReason: status === 'Rejected' ? 'Synthetic legacy rejection reason.' : null,
    studentId: studentId || null,
    identityVerifiedBy: verified ? reviewerId : null,
    identityVerifiedAt: verified ? new Date('2020-02-02T00:00:00.000Z') : null,
    identityVerificationDescription: verified ? 'Synthetic legacy institutional evidence.' : null,
    identityVerificationState: verified ? 'verified' : 'unverified',
    identityVerificationHistory: verified ? [{
        eventType: 'verified', actorId: reviewerId, occurredAt: new Date('2020-02-02T00:00:00.000Z'),
        evidenceDescription: 'Synthetic legacy institutional evidence.', correctionReason: null,
        previousVerifierId: null, previousVerifiedAt: null
    }] : [],
    createdAt: new Date('2020-02-01T00:00:00.000Z'), updatedAt: new Date('2020-02-03T00:00:00.000Z')
});

const buildConflictFixtures = () => {
    const first = studentDoc('conflict-a', { registrationNumber: 'Ｃ５-DUPLICATE', email: 'first@integration.invalid' });
    const second = studentDoc('conflict-b', { registrationNumber: ' c5-duplicate ', email: 'second@integration.invalid' });
    const emailStudent = studentDoc('ambiguous', { registrationNumber: 'C5-AMBIGUOUS-EMAIL', email: 'owner@integration.invalid' });
    const emailUser = userDoc('ambiguous-owner', 'OWNER@integration.invalid', 'office_staff');
    const reviewer = userDoc('reviewer', 'migration-reviewer@integration.invalid', 'admin');
    const verifiedA = appDoc({ suffix: 'A', status: 'Under Review', registrationNumber: 'C5-CONFLICT-APP', reviewerId: reviewer._id, verified: true });
    const verifiedB = appDoc({ suffix: 'B', status: 'Under Review', registrationNumber: ' c5-conflict-app ', academicSession: 'fall 2027', reviewerId: reviewer._id, verified: true });
    verifiedA.registrationNumberKey = 'c5-conflict-app';
    verifiedA.academicSessionKey = 'fall 2027';
    verifiedB.registrationNumberKey = ' c5-conflict-app ';
    verifiedB.academicSessionKey = 'fall 2027';
    return {
        Student: [first, second, emailStudent],
        User: [emailUser, reviewer],
        HostelApplication: [verifiedA, verifiedB]
    };
};

const buildSuccessfulFixtures = () => {
    const linkedStudent = studentDoc('linked', {
        registrationNumber: '  Ｃ５－ＭＩＧ－００１  ',
        email: ' C5.Mig.Linked@integration.invalid ',
        roomNumber: 'C5-MIG-ROOM-1'
    });
    const archivedStudent = studentDoc('archived', {
        registrationNumber: 'C5-MIG-ARCHIVED', email: 'archived@integration.invalid',
        isArchived: true, archivedAt: new Date('2021-01-01T00:00:00.000Z'), roomNumber: null
    });
    const admin = userDoc('admin', 'C5.Admin@integration.invalid', 'admin');
    const linked = userDoc('linked', 'c5.mig.linked@integration.invalid', 'student', { studentId: linkedStudent._id });
    const office = userDoc('office', 'C5.Office@integration.invalid', 'office_staff');
    const disabled = userDoc('disabled', 'disabled@integration.invalid', 'security_staff', { isActive: false });
    const pending = appDoc({ suffix: 'C', registrationNumber: 'C5-MIG-PENDING' });
    const rejected = appDoc({
        suffix: 'D', status: 'Rejected', registrationNumber: 'C5-MIG-REJECTED',
        reviewerId: admin._id, verified: true
    });
    const approved = appDoc({
        suffix: 'E', status: 'Approved', registrationNumber: 'C5-MIG-001',
        reviewerId: admin._id, verified: true, studentId: linkedStudent._id
    });
    const hostel = {
        _id: id(), code: 'C5-MIG-H01', name: 'Synthetic Migration Hostel',
        address: '', status: 'Active', archivedAt: null,
        createdAt: new Date('2020-01-01T00:00:00.000Z'), updatedAt: new Date('2020-01-01T00:00:00.000Z')
    };
    const room = {
        _id: id(), number: 'C5-MIG-ROOM-1', hostelId: hostel._id, type: 'Triple', floor: 1,
        capacity: 3, occupied: 1, unavailable: 0, status: 'Available', occupants: [linkedStudent.name],
        allocationVersion: 1, archivedAt: null,
        createdAt: new Date('2020-01-01T00:00:00.000Z'), updatedAt: new Date('2020-01-01T00:00:00.000Z')
    };
    const beds = ['A', 'B', 'C'].map((label, index) => ({
        _id: id(), roomId: room._id, label, operationalState: 'Available', allocationVersion: index === 0 ? 1 : 0,
        archivedAt: null, createdAt: new Date('2020-01-01T00:00:00.000Z'),
        updatedAt: new Date('2020-01-01T00:00:00.000Z')
    }));
    const allotment = {
        _id: id(), studentId: linkedStudent._id, roomId: room._id, bedId: beds[0]._id,
        status: 'active', assignmentResolution: 'verified', assignedAt: new Date('2020-01-04T00:00:00.000Z'),
        resolvedAt: null, releasedAt: null, createdBy: admin._id, closedBy: null,
        releaseReason: '', academicSession: 'Spring 2020',
        createdAt: new Date('2020-01-04T00:00:00.000Z'), updatedAt: new Date('2020-01-04T00:00:00.000Z')
    };
    const documents = {
        Student: [linkedStudent, archivedStudent],
        User: [admin, linked, office, disabled],
        HostelApplication: [pending, rejected, approved],
        Hostel: [hostel],
        Room: [room],
        Bed: beds,
        Allotment: [allotment],
        Payment: [{
            _id: id(), transactionId: 'C5-TX-001', student: linkedStudent.name,
            reg: linkedStudent.registrationNumber, description: 'Synthetic protected payment',
            amount: 100, date: '2020-01-01', status: 'Paid'
        }],
        MaintenanceTicket: [{
            _id: id(), ticketId: 'C5-MR-001', room: 'C5-MIG-ROOM-1',
            issue: 'Synthetic protected maintenance issue', priority: 'Medium',
            date: '2020-01-02', status: 'Resolved', notes: ''
        }],
        CheckInRecord: [{
            _id: id(), studentId: linkedStudent._id, studentName: linkedStudent.name,
            type: 'checkin', date: '2020-01-03', roomNumber: 'C5-MIG-ROOM-1',
            bed: 'A', keysReturned: false, notes: 'Synthetic historical record'
        }],
        RegistrationCode: [{
            _id: id(), studentId: linkedStudent._id, codeHash: 'C5-SYNTHETIC-CODE-HASH',
            createdBy: admin._id, expiresAt: new Date('2099-01-01T00:00:00.000Z'), consumedAt: null
        }],
        Activity: [{
            _id: id(), text: 'Synthetic pre-migration activity', tone: 'brand',
            actorId: admin._id, actorName: admin.name, actorRole: admin.role,
            action: 'c5.fixture.preserve', resourceType: 'fixture', resourceId: 'identity-migration'
        }],
        IdentifierCounter: Object.entries(SYNTHETIC_COUNTER_SEQUENCES).map(([_id, sequence]) => ({ _id, sequence }))
    };
    return { documents, linkedStudent, archivedStudent, admin, linked, office, disabled, pending, rejected, approved, hostel, room, beds, allotment };
};

const createLedger = (documents) => {
    const result = ledger();
    for (const [name, rows] of Object.entries(documents)) for (const row of rows) result.track(name, row._id);
    return result;
};

const insertFixtureSet = async ({ connection, db, documents, ownership }) => {
    await assertTarget(connection);
    const modelSet = models();
    if (db !== connection.db || !documents || typeof documents !== 'object' || Array.isArray(documents)
        || !ownership || typeof ownership.entries !== 'function') {
        throw err('Synthetic fixture insertion requires the verified database, model-to-row document map, and exact ownership ledger.');
    }
    const expectedIds = new Set();
    for (const [name, rows] of Object.entries(documents)) {
        if (!MODEL_NAMES.includes(name) || !modelSet[name]?.collection?.collectionName || !Array.isArray(rows)) {
            throw err('Synthetic fixture insertion received an unknown model or invalid row collection.');
        }
        for (const row of rows) {
            if (!row || typeof row !== 'object' || row._id === undefined || row._id === null) {
                throw err('Every synthetic fixture row must have an exact document ID before insertion.');
            }
            expectedIds.add(`${name}:${String(row._id)}`);
        }
    }
    const ownedIds = new Set(ownership.entries().map(({ modelName, id: documentId }) => `${modelName}:${String(documentId)}`));
    if (expectedIds.size !== ownedIds.size || [...expectedIds].some((key) => !ownedIds.has(key))) {
        throw err('Synthetic fixture documents must match the exact IDs in their cleanup ownership ledger.');
    }
    const session = await connection.startSession();
    if (session.client !== connection.getClient()) {
        try { await session.endSession(); } catch { /* preserve the safety failure */ }
        throw err('Fixture transaction session does not belong to the verified rehearsal connection.');
    }
    let operationError;
    try {
        await session.withTransaction(async () => {
            if (session.client !== connection.getClient() || session.hasEnded || !session.inTransaction()
                || connection.name !== 'hms_test_identity_migration'
                || connection.db?.databaseName !== 'hms_test_identity_migration'
                || connection.host !== '127.0.0.1' || Number(connection.port) !== 27018) {
                throw err('Synthetic fixture writes require an active transaction on the approved rehearsal connection.');
            }
            for (const [name, rows] of Object.entries(documents)) {
                if (!rows.length) continue;
                await db.collection(modelSet[name].collection.collectionName).insertMany(rows, { session, ordered: true });
            }
        }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary', maxCommitTimeMS: 10_000 });
    } catch (error) {
        operationError = error;
        throw error;
    } finally {
        try { await session.endSession(); }
        catch {
            const cleanupError = err('Fixture transaction session could not be closed.');
            if (operationError) throw new AggregateError([operationError, cleanupError], 'Fixture setup and session cleanup failed.');
            throw cleanupError;
        }
    }
    await assertTarget(connection);
    for (const entry of ownership.entries()) {
        const collectionName = modelSet[entry.modelName].collection.collectionName;
        if (!await db.collection(collectionName).findOne({ _id: entry.id }, { projection: { _id: 1 } })) {
            throw err('A tracked synthetic fixture was not present after its transaction committed.');
        }
    }
    return ownership.entries().length;
};

const digest = (records) => crypto.createHash('sha256')
    .update(JSON.stringify([...records].sort((a, b) => String(a._id).localeCompare(String(b._id)))))
    .digest('hex');

const snapshotDatabase = async (connection, modelSet = models()) => {
    await assertTarget(connection);
    const db = connection.db;
    const names = new Set([...collectionNames(db, modelSet).values(), identity.METADATA_COLLECTION]);
    const existing = await db.listCollections({}, { nameOnly: true }).toArray();
    for (const item of existing) if (!item.name.startsWith('system.')) names.add(item.name);
    const result = {};
    for (const name of [...names].sort()) {
        result[name] = digest(await db.collection(name).find({}).sort({ _id: 1 }).toArray());
    }
    return result;
};

const indexSnapshot = async (db, modelSet = models()) => {
    const result = {};
    for (const name of ['Student', 'IdentityClaim', 'HostelApplication']) {
        result[modelSet[name].collection.collectionName] = (await indexes(db.collection(modelSet[name].collection.collectionName)))
            .sort((left, right) => left.name.localeCompare(right.name));
    }
    return result;
};

const indexSpec = (index) => ({
    name: index.name, key: index.key, unique: index.unique, sparse: index.sparse,
    partialFilterExpression: index.partialFilterExpression,
    expireAfterSeconds: index.expireAfterSeconds, collation: index.collation
});
const sameIndex = (left, right) => JSON.stringify(indexSpec(left)) === JSON.stringify(indexSpec(right));
const appObsoleteIndex = (index) => index.unique === true && (
    exactKey(index.key, { registrationNumber: 1, academicSession: 1 })
    || exactKey(index.key, { registrationNumberKey: 1, academicSessionKey: 1 })
);

const restoreLegacyIndexesAfterControlledFailure = async ({ connection, db, baseline }) => {
    await assertTarget(connection);
    const markerRows = await db.collection(identity.METADATA_COLLECTION).find({}).toArray();
    if (markerRows.length !== 1 || markerRows[0]._id !== identity.IDENTITY_MIGRATION_ID
        || markerRows[0].version !== 1 || markerRows[0].state !== 'applying') {
        throw err('Controlled migration recovery requires the exact test-created applying marker; unknown metadata was preserved.');
    }
    for (const collectionName of Object.keys(baseline)) {
        await assertTarget(connection);
        const collection = db.collection(collectionName);
        const prior = baseline[collectionName];
        const current = await indexes(collection);
        for (const actual of current) {
            if (actual.name === '_id_' || prior.some((expected) => sameIndex(actual, expected))) continue;
            const allowed = collectionName === 'students'
                ? exactKey(actual.key, { registrationNumberKey: 1 })
                : collectionName === 'identityclaims'
                    ? identity.identityIndexRequirements(migration.MODELS)
                        .filter((item) => item.collection === 'identityclaims').some((item) => exactKey(actual.key, item.keys))
                    : identity.identityIndexRequirements(migration.MODELS)
                        .filter((item) => item.collection === 'hostelapplications').some((item) => exactKey(actual.key, item.keys));
            if (!allowed) throw err('Unexpected index changes were found; automatic rehearsal recovery was refused.');
            await collection.dropIndex(actual.name);
        }
        const afterDrop = await indexes(collection);
        for (const expected of prior) {
            if (afterDrop.some((actual) => sameIndex(actual, expected))) continue;
            if (!appObsoleteIndex(expected)) throw err('A non-obsolete pre-existing index is missing; automatic recreation was refused.');
            const options = { name: expected.name, unique: true };
            if (expected.sparse) options.sparse = true;
            if (expected.partialFilterExpression) options.partialFilterExpression = expected.partialFilterExpression;
            if (expected.expireAfterSeconds !== undefined) options.expireAfterSeconds = expected.expireAfterSeconds;
            if (expected.collation) options.collation = expected.collation;
            await collection.createIndex(expected.key, options);
        }
        const restored = await indexes(collection);
        if (prior.some((expected) => !restored.some((actual) => sameIndex(actual, expected)))) {
            throw err('The exact pre-migration index definitions could not be restored.');
        }
    }
    const removed = await db.collection(identity.METADATA_COLLECTION).deleteOne({
        _id: identity.IDENTITY_MIGRATION_ID, version: 1, state: 'applying'
    });
    if (removed.deletedCount !== 1) throw err('The exact test-created applying marker could not be removed.');
    return true;
};

const captureMigrationClaims = async ({ db, ownership }) => {
    const studentIds = ownership.ids('Student');
    const userIds = ownership.ids('User');
    const applicationIds = ownership.ids('HostelApplication');
    const filters = [];
    if (studentIds.length) filters.push({ ownerType: 'student', ownerId: { $in: studentIds } });
    if (userIds.length) filters.push({ ownerType: 'user', ownerId: { $in: userIds } });
    if (applicationIds.length) filters.push({ ownerType: 'hostel_application', ownerId: { $in: applicationIds } });
    if (filters.length) {
        const rows = await db.collection(models().IdentityClaim.collection.collectionName).find({ $or: filters }, { projection: { _id: 1 } }).toArray();
        for (const row of rows) ownership.track('IdentityClaim', row._id);
    }
};

const shouldRestoreLegacyAfterControlledFailure = ({ markerState, controlledFailureConfirmed, migrationApplied }) =>
    markerState === 'applying' && controlledFailureConfirmed === true && migrationApplied !== true;

const cleanupOwned = async ({ connection, db, ownership, preserveCounterSequences }) => {
    await assertTarget(connection);
    if (preserveCounterSequences !== undefined) {
        const expectedCounterIds = Object.keys(SYNTHETIC_COUNTER_SEQUENCES).sort();
        const ownedCounterIds = ownership.ids('IdentifierCounter').map(String).sort();
        const markerRows = await db.collection(identity.METADATA_COLLECTION).find({}).toArray();
        const marker = markerRows.length === 1 ? markerRows[0] : null;
        const activity = marker?.activityId
            ? await db.collection(models().Activity.collection.collectionName).findOne({
                _id: marker.activityId, action: 'identity.migration.complete', resourceId: identity.IDENTITY_MIGRATION_ID
            })
            : null;
        if (!preserveCounterSequences || !isDeepStrictEqual(preserveCounterSequences, SYNTHETIC_COUNTER_SEQUENCES)
            || !isDeepStrictEqual(ownedCounterIds, expectedCounterIds)
            || marker?._id !== identity.IDENTITY_MIGRATION_ID || marker.version !== 1 || marker.state !== 'complete' || !activity) {
            throw err('Synthetic counters may be retained only for the exact completed rehearsal with its linked migration Activity.');
        }
        for (const [counterId, sequence] of Object.entries(SYNTHETIC_COUNTER_SEQUENCES)) {
            await assertTarget(connection);
            if (!await db.collection(models().IdentifierCounter.collection.collectionName).findOne({ _id: counterId, sequence })) {
                throw err('A completed rehearsal counter does not match the exact synthetic fixture sequence.');
            }
        }
    }
    await captureMigrationClaims({ db, ownership });
    const modelSet = models();
    const failures = [];
    for (const name of cleanupOrder) {
        if (name === 'IdentifierCounter' && preserveCounterSequences !== undefined) continue;
        for (const documentId of ownership.ids(name)) {
            await assertTarget(connection);
            try {
                await db.collection(modelSet[name].collection.collectionName).deleteOne({ _id: documentId });
                if (await db.collection(modelSet[name].collection.collectionName).findOne({ _id: documentId }, { projection: { _id: 1 } })) {
                    failures.push(name);
                }
            } catch { failures.push(name); }
        }
    }
    if (preserveCounterSequences !== undefined) {
        for (const [counterId, sequence] of Object.entries(SYNTHETIC_COUNTER_SEQUENCES)) {
            await assertTarget(connection);
            if (!await db.collection(modelSet.IdentifierCounter.collection.collectionName).findOne({ _id: counterId, sequence })) {
                failures.push('IdentifierCounter');
            }
        }
    }
    if (failures.length) throw err('Exact synthetic fixture cleanup did not verify for: ' + [...new Set(failures)].join(', ') + '.');
    return true;
};

module.exports = {
    APPROVED_URI, MODEL_NAMES, appDoc, appObsoleteIndex, assertApprovedEnvironment,
    assertEmptyInventory, assertTarget, buildConflictFixtures, buildSuccessfulFixtures,
    captureMigrationClaims, cleanupOwned, collectionNames, createLedger, digest, SYNTHETIC_COUNTER_SEQUENCES,
    compatibleLegacyApplicationIndex, indexSnapshot, insertFixtureSet, models, prepareLegacyIndexes, shouldRestoreLegacyAfterControlledFailure,
    restoreLegacyIndexesAfterControlledFailure, snapshotDatabase
};
