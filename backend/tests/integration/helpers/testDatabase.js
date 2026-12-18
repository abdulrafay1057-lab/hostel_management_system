'use strict';

const mongoose = require('mongoose');

const APPROVED = Object.freeze({
    host: '127.0.0.1',
    port: 27018,
    replicaSet: 'hmsTestRs',
    databaseName: 'hms_test_integration',
    memberAddress: '127.0.0.1:27018',
    uri: 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs'
});

const TEST_JWT_SECRET = 'hms-integration-test-only-secret-do-not-use-outside-tests';
const TEST_ENV_KEYS = Object.freeze(['NODE_ENV', 'MONGO_URI', 'JWT_SECRET', 'APPLICATIONS_ENABLED']);
const verifiedDatabases = new WeakSet();
const verifiedTransactions = new WeakSet();
let models;

const safetyError = (message) => new Error(`Integration database safety check failed: ${message}`);

const validateIntegrationConfig = (env = process.env) => {
    if (env.NODE_ENV !== 'test') {
        throw safetyError('NODE_ENV must be exactly "test".');
    }

    if (typeof env.MONGO_URI !== 'string' || !env.MONGO_URI || env.MONGO_URI !== env.MONGO_URI.trim()) {
        throw safetyError('MONGO_URI must be explicitly supplied for the integration test database.');
    }

    let parsed;
    try {
        parsed = new URL(env.MONGO_URI);
    } catch {
        throw safetyError('MONGO_URI is malformed.');
    }

    if (parsed.protocol !== 'mongodb:') {
        throw safetyError('Only a direct mongodb:// URI is allowed.');
    }
    if (parsed.username || parsed.password || parsed.hash) {
        throw safetyError('Credentials and URI fragments are not allowed in the local test URI.');
    }
    if (parsed.hostname !== APPROVED.host || parsed.port !== String(APPROVED.port) || parsed.host !== `${APPROVED.host}:${APPROVED.port}`) {
        throw safetyError('The host and port must be exactly 127.0.0.1:27018.');
    }
    if (parsed.pathname !== `/${APPROVED.databaseName}`) {
        throw safetyError(`The database must be exactly ${APPROVED.databaseName}.`);
    }

    const queryEntries = Array.from(parsed.searchParams.entries());
    if (queryEntries.length !== 1 || queryEntries[0][0] !== 'replicaSet' || queryEntries[0][1] !== APPROVED.replicaSet) {
        throw safetyError(`The only supported URI option is replicaSet=${APPROVED.replicaSet}.`);
    }

    return Object.freeze({ ...APPROVED, uri: env.MONGO_URI });
};

const configureIntegrationEnvironment = (env = process.env) => {
    const config = validateIntegrationConfig(env);
    if (env === process.env) {
        // Set these before any application module can load dotenv/configuration.
        // dotenv's default behavior does not overwrite already-set environment variables.
        process.env.NODE_ENV = 'test';
        process.env.MONGO_URI = config.uri;
        process.env.JWT_SECRET = TEST_JWT_SECRET;
    }
    return config;
};

const captureTestEnvironment = (env = process.env) => Object.fromEntries(TEST_ENV_KEYS.map((key) => [key, env[key]]));
const restoreTestEnvironment = (snapshot, env = process.env) => {
    for (const key of TEST_ENV_KEYS) {
        if (snapshot[key] === undefined) delete env[key];
        else env[key] = snapshot[key];
    }
};

const configureApplicationIntegrationEnvironment = (env = process.env) => {
    const approved = configureIntegrationEnvironment(env);
    if (env === process.env) process.env.APPLICATIONS_ENABLED = 'true';
    return approved;
};

const getModels = () => {
    if (!models) {
        mongoose.set('autoIndex', false);
        mongoose.set('autoCreate', false);
        models = {
            User: require('../../../models/User'),
            RegistrationCode: require('../../../models/RegistrationCode'),
            Student: require('../../../models/Student'),
            Room: require('../../../models/Room'),
            CheckInRecord: require('../../../models/CheckInRecord'),
            Payment: require('../../../models/Payment'),
            MaintenanceTicket: require('../../../models/MaintenanceTicket'),
            IdentifierCounter: require('../../../models/IdentifierCounter'),
            Activity: require('../../../models/Activity'),
            Hostel: require('../../../models/Hostel'),
            Bed: require('../../../models/Bed'),
            Allotment: require('../../../models/Allotment'),
            RenewalRequest: require('../../../models/RenewalRequest'),
            TransferRequest: require('../../../models/TransferRequest'),
            VisitorVisit: require('../../../models/VisitorVisit'),
            Notice: require('../../../models/Notice'),
            Complaint: require('../../../models/Complaint'),
            AcademicSession: require('../../../models/AcademicSession'),
            FeeStructure: require('../../../models/FeeStructure'),
            FeeLiability: require('../../../models/FeeLiability'),
            AuthSession: require('../../../models/AuthSession'),
            HostelService: require('../../../models/HostelService'),
            ServiceRequest: require('../../../models/ServiceRequest'),
            IdentityClaim: require('../../../models/IdentityClaim'),
            HostelApplication: require('../../../models/HostelApplication')
        };
    }
    return models;
};

const REQUIRED_TEST_INDEXES = Object.freeze([
    { model: 'User', keys: { email: 1 }, unique: true, sparse: false },
    { model: 'User', keys: { studentId: 1 }, unique: true, sparse: true },
    { model: 'RegistrationCode', keys: { codeHash: 1 }, unique: true, sparse: false },
    { model: 'Student', keys: { email: 1 }, unique: true, sparse: false },
    { model: 'Student', keys: { registrationNumber: 1 }, unique: true, sparse: false },
    { model: 'Hostel', keys: { code: 1 }, unique: true, sparse: false },
    { model: 'Room', keys: { number: 1 }, unique: true, sparse: false },
    { model: 'Room', keys: { hostelId: 1, number: 1 }, unique: true, sparse: false },
    { model: 'Bed', keys: { roomId: 1, label: 1 }, unique: true, sparse: false },
    { model: 'Allotment', keys: { studentId: 1 }, unique: true, sparse: false, partialFilterExpression: { status: 'active' } },
    { model: 'Allotment', keys: { bedId: 1 }, unique: true, sparse: false, partialFilterExpression: { status: 'active', bedId: { $type: 'objectId' } } },
    { model: 'Payment', keys: { transactionId: 1 }, unique: true, sparse: false },
    { model: 'Payment', keys: { idempotencyKey: 1 }, unique: true, sparse: false, partialFilterExpression: { recordType: 'fee_settlement' } },
    { model: 'Payment', keys: { bankReferenceNormalized: 1 }, unique: true, sparse: false, partialFilterExpression: { recordType: 'fee_settlement', bankReferenceNormalized: { $type: 'string' } } },
    { model: 'Payment', keys: { studentId: 1, recordType: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Payment', keys: { feeLiabilityId: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'MaintenanceTicket', keys: { ticketId: 1 }, unique: true, sparse: false },
    { model: 'RenewalRequest', keys: { studentId: 1 }, unique: true, sparse: false, partialFilterExpression: { status: 'Pending' } },
    { model: 'TransferRequest', keys: { studentId: 1 }, unique: true, sparse: false, partialFilterExpression: { status: 'Pending' } },
    { model: 'VisitorVisit', keys: { studentId: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'VisitorVisit', keys: { status: 1, expectedArrivalAt: 1, createdAt: 1 }, unique: false, sparse: false },
    { model: 'VisitorVisit', keys: { createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Notice', keys: { status: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Notice', keys: { status: 1, audienceType: 1, audienceRoles: 1, publishedAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Complaint', keys: { studentId: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Complaint', keys: { status: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Complaint', keys: { assignedTo: 1, status: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'AcademicSession', keys: { name: 1 }, unique: true, sparse: false },
    { model: 'AcademicSession', keys: { status: 1 }, unique: true, sparse: false, partialFilterExpression: { status: 'Active' } },
    { model: 'FeeStructure', keys: { academicSessionId: 1, isActive: 1, dueDate: 1, _id: -1 }, unique: false, sparse: false },
    { model: 'FeeLiability', keys: { studentId: 1, academicSessionId: 1, feeStructureId: 1 }, unique: true, sparse: false },
    { model: 'FeeLiability', keys: { studentId: 1, dueDate: 1, _id: -1 }, unique: false, sparse: false },
    { model: 'FeeLiability', keys: { academicSessionId: 1, dueDate: 1, _id: -1 }, unique: false, sparse: false },
    { model: 'AuthSession', keys: { sessionIdHash: 1 }, unique: true, sparse: false },
    { model: 'AuthSession', keys: { userId: 1, revokedAt: 1, lastActivityAt: -1 }, unique: false, sparse: false },
    { model: 'HostelService', keys: { hostelId: 1, availability: 1, category: 1, _id: 1 }, unique: false, sparse: false },
    { model: 'ServiceRequest', keys: { studentId: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'ServiceRequest', keys: { serviceId: 1, status: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'ServiceRequest', keys: { studentId: 1, serviceId: 1 }, unique: true, sparse: false,
        partialFilterExpression: { status: { $in: ['Pending', 'Approved', 'In Progress'] } } }
].map((index) => Object.freeze(index)));

const sameOrderedObject = (left, right) => {
    const a = Object.entries(left || {});
    const b = Object.entries(right || {});
    return a.length === b.length && a.every(([key, value], index) => key === b[index][0]
        && JSON.stringify(value) === JSON.stringify(b[index][1]));
};
const indexKeyMatches = (actual, requirement) => sameOrderedObject(actual.key, requirement.keys);

const indexIsCompatible = (actual, requirement) => indexKeyMatches(actual, requirement)
    && (actual.unique === true) === requirement.unique
    && (actual.sparse === true) === requirement.sparse
    && (requirement.partialFilterExpression
        ? sameOrderedObject(actual.partialFilterExpression, requirement.partialFilterExpression)
        : actual.partialFilterExpression === undefined)
    && actual.expireAfterSeconds === undefined
    && (!actual.collation || actual.collation.locale === 'simple');

const identityClaimOwnershipFilter = ({ studentIds = [], userIds = [], applicationIds = [] } = {}) => {
    const clauses = [];
    if (studentIds.length) clauses.push({ ownerType: 'student', ownerId: { $in: studentIds } });
    if (userIds.length) {
        clauses.push({ ownerType: 'user', ownerId: { $in: userIds } });
        clauses.push({ linkedUserId: { $in: userIds } });
    }
    if (applicationIds.length) clauses.push({ ownerType: 'hostel_application', ownerId: { $in: applicationIds } });
    return clauses.length ? { $or: clauses } : null;
};

const normalizeFixtureDocumentId = (modelName, id, models = getModels()) => {
    const model = models[modelName];
    if (!model || id === undefined || id === null) {
        throw safetyError('Only a known model and a concrete created-document ID can be tracked.');
    }
    const idPath = model.schema?.path('_id');
    if (idPath?.instance === 'ObjectId' || idPath?.instance === 'ObjectID') {
        if (id instanceof mongoose.Types.ObjectId) return id;
        if (typeof id === 'string' && /^[a-f\d]{24}$/i.test(id)) return new mongoose.Types.ObjectId(id);
        throw safetyError('A fixture document with an ObjectId key must be tracked by its exact ObjectId or canonical 24-character ID.');
    }
    if (idPath?.instance === 'String' && typeof id === 'string') return id;
    throw safetyError('The fixture model has an unsupported or unknown document ID type.');
};

const ownedChildRecordFilters = ({ studentIds = [], userIds = [], roomNumbers = [] } = {}) => {
    const combine = (clauses) => clauses.length === 0 ? null : clauses.length === 1 ? clauses[0] : { $or: clauses };
    return Object.fromEntries(Object.entries({
        User: combine(studentIds.length ? [{ studentId: { $in: studentIds } }] : []),
        AuthSession: combine(userIds.length ? [{ userId: { $in: userIds } }] : []),
        Payment: combine(studentIds.length ? [{ studentId: { $in: studentIds } }] : []),
        FeeLiability: combine(studentIds.length ? [{ studentId: { $in: studentIds } }] : []),
        CheckInRecord: combine([
            ...(studentIds.length ? [{ studentId: { $in: studentIds } }] : []),
            ...(roomNumbers.length ? [{ roomNumber: { $in: roomNumbers } }] : [])
        ]),
        MaintenanceTicket: combine([
            ...(studentIds.length ? [{ studentId: { $in: studentIds } }] : []),
            ...(roomNumbers.length ? [{ room: { $in: roomNumbers } }] : [])
        ]),
        RegistrationCode: combine([
            ...(studentIds.length ? [{ studentId: { $in: studentIds } }] : []),
            ...(userIds.length ? [{ createdBy: { $in: userIds } }] : [])
        ]),
        HostelApplication: combine(studentIds.length ? [{ studentId: { $in: studentIds } }] : []),
        VisitorVisit: combine(studentIds.length ? [{ studentId: { $in: studentIds } }] : []),
        Complaint: combine(studentIds.length ? [{ studentId: { $in: studentIds } }] : []),
        ServiceRequest: combine(studentIds.length ? [{ studentId: { $in: studentIds } }] : [])
    }).filter(([, filter]) => filter));
};

const sameIndexKey = (actual, requirement) => indexKeyMatches(actual, requirement);

const verifyTopology = async (db) => {
    if (!db || db.databaseName !== APPROVED.databaseName) {
        throw safetyError(`The connected database must be exactly ${APPROVED.databaseName}.`);
    }

    let hello;
    let status;
    try {
        hello = await db.admin().command({ hello: 1 });
        status = await db.admin().command({ replSetGetStatus: 1 });
    } catch {
        throw safetyError('The approved local replica-set topology could not be verified.');
    }

    const members = Array.isArray(status.members) ? status.members : [];
    const member = members.find((entry) => entry.name === APPROVED.memberAddress);
    if (hello.setName !== APPROVED.replicaSet || status.set !== APPROVED.replicaSet) {
        throw safetyError(`The connected replica set must be named ${APPROVED.replicaSet}.`);
    }
    if (hello.me !== APPROVED.memberAddress || members.length !== 1 || !member || member.stateStr !== 'PRIMARY' || member.health !== 1) {
        throw safetyError(`The only replica-set member must be healthy PRIMARY ${APPROVED.memberAddress}.`);
    }
    if (hello.isWritablePrimary !== true || status.myState !== 1) {
        throw safetyError('The approved replica-set member is not a writable primary.');
    }

    return Object.freeze({
        databaseName: db.databaseName,
        replicaSetName: status.set,
        memberAddress: member.name,
        memberState: member.stateStr,
        isWritablePrimary: hello.isWritablePrimary
    });
};

const performAfterVerification = async (verify, operation) => {
    await verify();
    return operation();
};

const invalidateVerification = async (db, verificationError) => {
    if (db && (typeof db === 'object' || typeof db === 'function')) verifiedDatabases.delete(db);
    try {
        if (db && mongoose.connection.db === db && mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }
    } catch {
        const cleanupError = safetyError('The affected MongoDB connection could not be closed after verification failed.');
        throw new AggregateError([verificationError, cleanupError], 'Topology verification and connection cleanup both failed.', { cause: verificationError });
    }
    throw verificationError;
};

const verifyTopologyFailClosed = async (db) => {
    try {
        return await verifyTopology(db);
    } catch (error) {
        return invalidateVerification(db, error);
    }
};

const verifyIdentityTestReadiness = async (db) => {
    try {
        await require('../../../config/identityReadiness').verifyIdentityReadiness({ connection: mongoose.connection });
    } catch {
        return invalidateVerification(db, safetyError('Canonical identity migration metadata, ownership, and required application indexes are not ready. Run the explicit guarded integration identity migration preparation first.'));
    }
};

const runTestDatabaseReadiness = async ({ db, prepareIndexes = () => prepareRequiredIndexes(db), verifyIdentity = () => verifyIdentityTestReadiness(db) }) => {
    // Request partial indexes are part of housing readiness indexes.
    // Prepare guarded additive test indexes after topology approval, then verify
    // identity readiness before exposing a test context.
    await prepareIndexes();
    return verifyIdentity();
};

const validateTransactionSession = (session, client, requireActiveTransaction = true) => {
    if (!session || session.client !== client || session.hasEnded
        || (requireActiveTransaction && (typeof session.inTransaction !== 'function' || !session.inTransaction()))) {
        throw safetyError('An active transaction session from the approved MongoDB connection is required for fixture writes.');
    }
};

const withVerifiedTransaction = async (db, work) => {
    // Recheck topology before opening a session or allowing a callback to write.
    return performAfterVerification(
        () => assertWritableTestDatabase(db),
        async () => {
            const client = mongoose.connection.getClient();
            const session = await mongoose.startSession();
            let operationError;
            try {
                validateTransactionSession(session, client, false);
                verifiedTransactions.add(session);
                return await session.withTransaction(async () => {
                    if (!verifiedTransactions.has(session) || !verifiedDatabases.has(db) || mongoose.connection.db !== db) {
                        throw safetyError('The verified test database connection changed before transactional writes.');
                    }
                    validateTransactionSession(session, client);
                    return work(session);
                }, {
                    readPreference: 'primary',
                    readConcern: { level: 'snapshot' },
                    writeConcern: { w: 'majority' },
                    maxCommitTimeMS: 10_000
                });
            } catch (error) {
                operationError = error;
                throw error;
            } finally {
                verifiedTransactions.delete(session);
                try {
                    await session.endSession();
                } catch {
                    const cleanupError = safetyError('The MongoDB transaction session could not be closed.');
                    if (operationError) {
                        throw new AggregateError([operationError, cleanupError], 'The transaction failed and session cleanup also failed.', { cause: operationError });
                    }
                    throw cleanupError;
                }
            }
        }
    );
};

const connectTestDatabase = async () => {
    const config = configureIntegrationEnvironment();
    getModels();

    if (mongoose.connection.readyState !== 0) {
        const current = mongoose.connection;
        if (current.readyState !== 1 || current.host !== config.host || current.port !== config.port || current.name !== config.databaseName) {
            throw safetyError('Mongoose already has a connection to an unexpected database or host.');
        }
        let topology;
        try {
            topology = await verifyTopologyFailClosed(current.db);
            verifiedDatabases.add(current.db);
            await runTestDatabaseReadiness({ db: current.db });
        } catch (error) {
            verifiedDatabases.delete(current.db);
            if (mongoose.connection.db === current.db && mongoose.connection.readyState !== 0) {
                try { await mongoose.disconnect(); } catch { /* preserve the original setup failure */ }
            }
            throw error;
        }
        return { mongoose, db: current.db, models: getModels(), topology };
    }

    let connectedDb;
    try {
        await mongoose.connect(config.uri, {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 30_000,
            connectTimeoutMS: 5_000,
            socketTimeoutMS: 30_000,
            readPreference: 'primary'
        });
        const db = mongoose.connection.db;
        connectedDb = db;
        const topology = await verifyTopologyFailClosed(db);
        verifiedDatabases.add(db);
        await runTestDatabaseReadiness({ db });
        return { mongoose, db, models: getModels(), topology };
    } catch (error) {
        if (connectedDb) verifiedDatabases.delete(connectedDb);
        try {
            if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
        } catch {
            const cleanupError = safetyError('The MongoDB connection could not be closed after connection failure.');
            throw new AggregateError([error, cleanupError], 'Connection setup and cleanup both failed.', { cause: error });
        }
        if (error instanceof AggregateError || (error && error.message && error.message.startsWith('Integration database safety check failed:'))) throw error;
        throw safetyError('Could not connect to the approved local integration replica set.');
    }
};

const assertWritableTestDatabase = async (db) => {
    if (!verifiedDatabases.has(db) || mongoose.connection.readyState !== 1 || mongoose.connection.db !== db) {
        return invalidateVerification(db, safetyError('A verified connection to the approved test database is required before database writes.'));
    }
    return verifyTopologyFailClosed(db);
};

const disconnectTestDatabase = async (context) => {
    if (!context || context.db !== mongoose.connection.db || !verifiedDatabases.has(context.db)) return;
    verifiedDatabases.delete(context.db);
    await mongoose.disconnect();
};

const inspectTestDatabase = async (db) => {
    if (!verifiedDatabases.has(db) || mongoose.connection.db !== db) {
        throw safetyError('A verified test database connection is required for inspection.');
    }
    const collections = await db.listCollections({}, { nameOnly: true }).toArray();
    const collectionCounts = [];
    for (const { name } of collections) {
        const count = await db.collection(name).countDocuments({});
        collectionCounts.push({ name, count });
    }
    return Object.freeze({ databaseName: db.databaseName, collections: collectionCounts });
};

const ensureTestCollection = async (db, modelName) => {
    await assertWritableTestDatabase(db);
    const model = getModels()[modelName];
    if (!model) throw safetyError(`Unknown test model: ${String(modelName)}.`);

    const collectionName = model.collection.name;
    const exists = await db.listCollections({ name: collectionName }, { nameOnly: true }).hasNext();
    if (!exists) {
        await assertWritableTestDatabase(db);
        try {
            await db.createCollection(collectionName);
        } catch (error) {
            if (error.code !== 48 && error.codeName !== 'NamespaceExists') {
                throw safetyError(`Could not create the expected test collection ${collectionName}.`);
            }
        }
    }
    return model;
};

const verifyRequiredIndexes = async (db) => {
    await assertWritableTestDatabase(db);
    const available = [];
    const missing = [];

    for (const requirement of REQUIRED_TEST_INDEXES) {
        const model = getModels()[requirement.model];
        let indexes;
        try {
            indexes = await model.collection.listIndexes().toArray();
        } catch (error) {
            if (error.code === 26 || error.codeName === 'NamespaceNotFound') indexes = [];
            else throw safetyError(`Could not inspect indexes for ${requirement.model}.${Object.keys(requirement.keys).join('+')}.`);
        }
        if (indexes.some((index) => indexIsCompatible(index, requirement))) {
            available.push(`${requirement.model}.${Object.keys(requirement.keys).join('+')}`);
        } else {
            missing.push(`${requirement.model}.${Object.keys(requirement.keys).join('+')}`);
        }
    }

    return Object.freeze({ ready: missing.length === 0, available, missing });
};

const prepareRequiredIndexes = async (db) => {
    await assertWritableTestDatabase(db);
    for (const requirement of REQUIRED_TEST_INDEXES) {
        const model = await ensureTestCollection(db, requirement.model);
        const indexes = await model.collection.listIndexes().toArray();
        const sameKey = indexes.find((index) => sameIndexKey(index, requirement));

        if (sameKey && !indexIsCompatible(sameKey, requirement)) {
            throw safetyError(`An incompatible index already exists for ${requirement.model}.${Object.keys(requirement.keys).join('+')}; no index was replaced or dropped.`);
        }
        if (sameKey) continue;

        await assertWritableTestDatabase(db);
        try {
            await model.collection.createIndex(
                requirement.keys,
                {
                    unique: requirement.unique,
                    ...(requirement.sparse ? { sparse: true } : {}),
                    ...(requirement.partialFilterExpression ? { partialFilterExpression: requirement.partialFilterExpression } : {}),
                    name: `${requirement.model.toLowerCase()}_${Object.keys(requirement.keys).join('_')}_${requirement.unique ? 'unique' : 'lookup'}`
                }
            );
        } catch {
            throw safetyError(`Could not create the expected test-only index for ${requirement.model}.${Object.keys(requirement.keys).join('+')}. Check database and fixture state; no existing index was dropped or replaced.`);
        }
    }

    const result = await verifyRequiredIndexes(db);
    if (!result.ready) {
        throw safetyError(`Required test indexes are missing: ${result.missing.join(', ')}.`);
    }
    return result;
};

const highestSuffix = async (model, field, prefix) => {
    const expression = new RegExp(`^${prefix}\\d+$`);
    const documents = await model.collection.find(
        { [field]: { $regex: expression } },
        { projection: { [field]: 1 } }
    ).toArray();
    let highest = 0;
    const suffixPattern = new RegExp(`^${prefix}(\\d+)$`);
    for (const document of documents) {
        const match = suffixPattern.exec(document[field]);
        if (!match) continue;
        const suffix = Number(match[1]);
        if (!Number.isSafeInteger(suffix)) {
            throw safetyError(`An existing ${prefix} identifier has a suffix outside the safe integer range.`);
        }
        highest = Math.max(highest, suffix);
    }
    return highest;
};

const prepareIdentifierCounters = async (db) => {
    await assertWritableTestDatabase(db);
    const readiness = await verifyRequiredIndexes(db);
    if (!readiness.ready) {
        throw safetyError(`Prepare required indexes before counters: ${readiness.missing.join(', ')}.`);
    }

    const { Payment, MaintenanceTicket, IdentifierCounter } = getModels();
    await ensureTestCollection(db, 'IdentifierCounter');
    const sources = {
        payment: { model: Payment, field: 'transactionId' },
        maintenance: { model: MaintenanceTicket, field: 'ticketId' }
    };
    const results = {};

    for (const [kind, definition] of Object.entries(sources)) {
        const identifier = require('../../../utils/identifiers').IDENTIFIERS[kind];
        const highest = await highestSuffix(definition.model, definition.field, identifier.prefix);
        const requiredSequence = Math.max(0, highest - identifier.offset);
        let counter = await IdentifierCounter.collection.findOne({ _id: identifier.counterId });

        if (!counter) {
            await assertWritableTestDatabase(db);
            try {
                await IdentifierCounter.collection.updateOne(
                    { _id: identifier.counterId },
                    { $setOnInsert: { sequence: requiredSequence } },
                    { upsert: true }
                );
            } catch (error) {
                if (error.code !== 11000) {
                    throw safetyError(`Could not initialize the missing ${kind} test counter.`);
                }
            }
            counter = await IdentifierCounter.collection.findOne({ _id: identifier.counterId });
        }

        if (!counter || !Number.isSafeInteger(counter.sequence) || counter.sequence < requiredSequence) {
            throw safetyError(`The ${kind} test counter is invalid or behind existing identifiers; it was not changed.`);
        }

        results[kind] = Object.freeze({
            counterId: identifier.counterId,
            sequence: counter.sequence,
            minimumSequence: requiredSequence,
            nextIdentifier: `${identifier.prefix}${identifier.offset + counter.sequence + 1}`
        });
    }

    return Object.freeze(results);
};

const uniqueTestIdentifier = (prefix = 'hms-test') => `${prefix}-${require('node:crypto').randomUUID()}`;

const createFixtureManager = (db) => {
    if (!verifiedDatabases.has(db) || mongoose.connection.db !== db) {
        throw safetyError('A verified test database connection is required for fixture management.');
    }

    const owned = [];
    const baselineIds = new Map();
    let baselinePromise;
    const resourceIds = new Set();
    const fixtureModels = Object.keys(getModels()).filter((name) => name !== 'IdentifierCounter');
    const captureBaseline = async () => {
        if (!baselinePromise) {
            baselinePromise = (async () => {
                await assertWritableTestDatabase(db);
                for (const name of fixtureModels) {
                    const model = getModels()[name];
                    const rows = await model.collection.find({}, { projection: { _id: 1 } }).toArray();
                    baselineIds.set(name, new Set(rows.map((row) => String(row._id))));
                }
            })();
        }
        return baselinePromise;
    };
    const trackOwned = (modelName, id) => {
        id = normalizeFixtureDocumentId(modelName, id);
        if (!baselineIds.has(modelName)) {
            throw safetyError('Fixture ownership cannot be assigned until the verified baseline inventory has been captured.');
        }
        if (baselineIds.get(modelName).has(String(id))) {
            throw safetyError('A pre-existing baseline record cannot be registered as a test-owned fixture.');
        }
        if (!owned.some((entry) => entry.modelName === modelName && String(entry.id) === String(id))) {
            owned.push({ modelName, id });
        }
        resourceIds.add(String(id));
    };

    const discoverCanonicalHousingChildren = async () => {
        await captureBaseline();
        await assertWritableTestDatabase(db);
        const roomIds = owned.filter((entry) => entry.modelName === 'Room').map((entry) => entry.id);
        const studentIds = owned.filter((entry) => entry.modelName === 'Student').map((entry) => entry.id);
        const bedIds = owned.filter((entry) => entry.modelName === 'Bed').map((entry) => entry.id);

        // Discover only child records reachable from explicitly fixture-owned
        // canonical IDs. In particular, never scan the shared H01 Hostel or
        // delete by timestamps, room numbers, or broad collection filters.
        if (roomIds.length) {
            const beds = await getModels().Bed.find({ roomId: { $in: roomIds } }).select('_id').lean();
            for (const bed of beds) trackOwned('Bed', bed._id);
        }

        const ownedRoomIds = owned.filter((entry) => entry.modelName === 'Room').map((entry) => entry.id);
        const ownedBedIds = owned.filter((entry) => entry.modelName === 'Bed').map((entry) => entry.id);
        const relationshipFilters = [];
        if (studentIds.length) relationshipFilters.push({ studentId: { $in: studentIds } });
        if (ownedRoomIds.length) relationshipFilters.push({ roomId: { $in: ownedRoomIds } });
        if (ownedBedIds.length) relationshipFilters.push({ bedId: { $in: ownedBedIds } });
        if (relationshipFilters.length) {
            const allotments = await getModels().Allotment.find({ $or: relationshipFilters }).select('_id').lean();
            for (const allotment of allotments) trackOwned('Allotment', allotment._id);
        }
    };

    const discoverOwnedOperationalChildren = async () => {
        await captureBaseline();
        await assertWritableTestDatabase(db);
        const studentIds = owned.filter((entry) => entry.modelName === 'Student').map((entry) => entry.id);
        const userIds = owned.filter((entry) => entry.modelName === 'User').map((entry) => entry.id);
        const roomIds = owned.filter((entry) => entry.modelName === 'Room').map((entry) => entry.id);
        const roomNumbers = roomIds.length
            ? (await getModels().Room.find({ _id: { $in: roomIds } }).select('_id number').lean()).map((room) => room.number)
            : [];
        const filters = ownedChildRecordFilters({ studentIds, userIds, roomNumbers });
        for (const [modelName, filter] of Object.entries(filters)) {
            const records = await getModels()[modelName].find(filter).select('_id').lean();
            const baseline = baselineIds.get(modelName) || new Set();
            for (const record of records) {
                if (!baseline.has(String(record._id))) trackOwned(modelName, record._id);
            }
        }
    };

    const discoverOwnedActivityChildren = async () => {
        await captureBaseline();
        await assertWritableTestDatabase(db);
        const userIds = owned.filter((entry) => entry.modelName === 'User').map((entry) => entry.id);
        if (!resourceIds.size && !userIds.length) return;
        const baseline = baselineIds.get('Activity') || new Set();
        const clauses = [];
        if (resourceIds.size) clauses.push({ resourceId: { $in: [...resourceIds] } });
        if (userIds.length) clauses.push({ actorId: { $in: userIds } });
        const records = await getModels().Activity.find({ $or: clauses }).select('_id').lean();
        for (const record of records) {
            if (!baseline.has(String(record._id))) trackOwned('Activity', record._id);
        }
    };

    const discoverOwnedIdentityClaims = async () => {
        await captureBaseline();
        await assertWritableTestDatabase(db);
        const filter = identityClaimOwnershipFilter({
            studentIds: owned.filter((entry) => entry.modelName === 'Student').map((entry) => entry.id),
            userIds: owned.filter((entry) => entry.modelName === 'User').map((entry) => entry.id),
            applicationIds: owned.filter((entry) => entry.modelName === 'HostelApplication').map((entry) => entry.id)
        });
        if (!filter) return;
        const claims = await getModels().IdentityClaim.find(filter).select('_id').lean();
        const baseline = baselineIds.get('IdentityClaim') || new Set();
        for (const claim of claims) {
            if (!baseline.has(String(claim._id))) trackOwned('IdentityClaim', claim._id);
        }
    };

    const discoverOwnedTransferRequests = async () => {
        await captureBaseline();
        await assertWritableTestDatabase(db);
        const studentIds = owned.filter((entry) => entry.modelName === 'Student').map((entry) => entry.id);
        const allotmentIds = owned.filter((entry) => entry.modelName === 'Allotment').map((entry) => entry.id);
        const bedIds = owned.filter((entry) => entry.modelName === 'Bed').map((entry) => entry.id);
        const ownership = [];
        if (studentIds.length) ownership.push({ studentId: { $in: studentIds } });
        if (allotmentIds.length) ownership.push({ sourceAllotmentId: { $in: allotmentIds } });
        if (bedIds.length) ownership.push({ destinationBedId: { $in: bedIds } });
        if (!ownership.length) return;
        const baseline = baselineIds.get('TransferRequest') || new Set();
        const requests = await getModels().TransferRequest.find({ $or: ownership }).select('_id').lean();
        for (const request of requests) {
            if (!baseline.has(String(request._id))) trackOwned('TransferRequest', request._id);
        }
    };

    const discoverOwnedHostelServices = async () => {
        await captureBaseline();
        await assertWritableTestDatabase(db);
        const userIds = owned.filter((entry) => entry.modelName === 'User').map((entry) => entry.id);
        const studentIds = owned.filter((entry) => entry.modelName === 'Student').map((entry) => entry.id);
        if (userIds.length) {
            const services = await getModels().HostelService.find({ createdBy: { $in: userIds } }).select('_id').lean();
            for (const service of services) {
                if (!baselineIds.get('HostelService')?.has(String(service._id))) trackOwned('HostelService', service._id);
            }
        }
        const serviceIds = owned.filter((entry) => entry.modelName === 'HostelService').map((entry) => entry.id);
        const filters = [];
        if (studentIds.length) filters.push({ studentId: { $in: studentIds } });
        if (serviceIds.length) filters.push({ serviceId: { $in: serviceIds } });
        if (!filters.length) return;
        const requests = await getModels().ServiceRequest.find({ $or: filters }).select('_id').lean();
        for (const request of requests) {
            if (!baselineIds.get('ServiceRequest')?.has(String(request._id))) trackOwned('ServiceRequest', request._id);
        }
    };

    return {
        // Direct API/seeder writes must snapshot inventory before the first
        // write so later exact-ID tracking can distinguish fixtures from the
        // preserved migration baseline.
        async captureOwnershipBaseline() {
            await captureBaseline();
        },
        track(modelName, id) {
            trackOwned(modelName, id);
        },
        trackResource(resourceId) {
            if (resourceId === undefined || resourceId === null || String(resourceId) === '') {
                throw safetyError('Activity ownership requires an exact resource identifier.');
            }
            resourceIds.add(String(resourceId));
        },
        async issueToken(user, role = user?.role) {
            if (!user?._id || typeof role !== 'string') {
                throw safetyError('A fixture-owned User and role are required to issue a test session token.');
            }
            const userId = normalizeFixtureDocumentId('User', user._id);
            if (baselineIds.get('User')?.has(String(userId))
                || !owned.some((entry) => entry.modelName === 'User' && String(entry.id) === String(userId))) {
                throw safetyError('Session tokens may be issued only for exact test-owned User fixtures.');
            }
            const crypto = require('node:crypto');
            const now = new Date();
            const sessionIdentifier = crypto.randomBytes(32).toString('base64url');
            const { hashSessionIdentifier } = require('../../../utils/authSessions');
            const { signToken } = require('../../../utils/auth');
            const absoluteExpiresAt = new Date(now.getTime() + (7 * 24 * 60 * 60 * 1000));
            // This is an exact, fixture-owned pre-existing-session record, not
            // a simulated login, so it deliberately emits no authentication Activity.
            await this.create('AuthSession', {
                userId,
                sessionIdHash: hashSessionIdentifier(sessionIdentifier),
                createdAt: now,
                lastActivityAt: now,
                absoluteExpiresAt,
                revokedAt: null
            });
            return signToken({ id: String(user._id), role, sid: sessionIdentifier }, 7 * 24 * 60 * 60, now.getTime());
        },
        async create(modelName, document, { session } = {}) {
            let model;
            let created;
            let input = document;
            await captureBaseline();
            model = getModels()[modelName];
            if (!model) throw safetyError(`Unknown test model: ${String(modelName)}.`);
            if (modelName === 'Room' && !input.hostelId) {
                const Hostel = getModels().Hostel;
                const defaultHostel = await Hostel.findOne({ code: 'H01' });
                if (!defaultHostel) throw safetyError('Create the tracked H01 fixture Hostel before creating Rooms.');
                input = { ...input, hostelId: defaultHostel._id, archivedAt: null, allocationVersion: 0 };
            }
            if (modelName === 'Student' || modelName === 'User') {
                await ensureTestCollection(db, modelName);
                const claims = require('../../../utils/identityClaims');
                const candidate = { ...input, _id: input._id || new mongoose.Types.ObjectId() };
                trackOwned(modelName, candidate._id);
                const insertWithSession = async (activeSession) => {
                    validateTransactionSession(activeSession, mongoose.connection.getClient());
                    const [record] = await model.create([candidate], { session: activeSession });
                    if (modelName === 'Student') {
                        await claims.acquireStudentRegistrationClaim({ studentId: record._id, registrationNumber: record.registrationNumber, session: activeSession });
                        await claims.acquireStudentEmailClaim({ studentId: record._id, email: record.email, session: activeSession });
                    } else if (record.studentId) {
                        await claims.attachStudentUserToEmailClaim({ studentId: record.studentId, userId: record._id, email: record.email, session: activeSession });
                    } else {
                        await claims.acquireIndependentUserEmailClaim({ userId: record._id, email: record.email, session: activeSession });
                    }
                    return record;
                };
                created = session
                    ? await insertWithSession(session)
                    : await withVerifiedTransaction(db, insertWithSession);
            } else if (session) {
                if (!verifiedTransactions.has(session) || !verifiedDatabases.has(db) || mongoose.connection.db !== db) {
                    throw safetyError('A verified transaction on the approved test database is required for transactional fixtures.');
                }
                validateTransactionSession(session, mongoose.connection.getClient());
                [created] = await model.create([input], { session });
            } else {
                await assertWritableTestDatabase(db);
                model = await ensureTestCollection(db, modelName);
                created = await model.create(input);
            }
            trackOwned(modelName, created._id);
            if (modelName === 'Room') {
                const { generateBedLabels } = require('../../../utils/bedLabels');
                const Bed = getModels().Bed;
                const labels = generateBedLabels(created.capacity);
                const occupiedNames = Array.isArray(created.occupants) ? created.occupants : [];
                const unavailable = Number(created.unavailable) || 0;
                const bedDocuments = labels.map((label, index) => ({
                    roomId: created._id,
                    label,
                    operationalState: index < unavailable ? 'Maintenance' : 'Available'
                }));
                const createdBeds = await Bed.create(bedDocuments, session ? { session, ordered: true } : undefined);
                for (const bed of createdBeds) trackOwned('Bed', bed._id);
                const Allotment = getModels().Allotment;
                const Student = getModels().Student;
                const assignedIds = new Set();
                let nextBed = unavailable;
                for (const name of occupiedNames) {
                    const matches = await Student.find({ name, isArchived: { $ne: true } }).limit(2).session(session || null);
                    if (matches.length !== 1 || assignedIds.has(String(matches[0]._id)) || !labels[nextBed]) {
                        throw safetyError('Room test fixture occupant must map to one exact tracked Student and one available Bed.');
                    }
                    const student = matches[0];
                    if (!owned.some((entry) => entry.modelName === 'Student' && String(entry.id) === String(student._id))) {
                        throw safetyError('Room test fixtures may only link a Student created by this fixture manager.');
                    }
                    const [allotment] = await Allotment.create([{
                        studentId: student._id,
                        roomId: created._id,
                        bedId: createdBeds[nextBed]._id,
                        status: 'active',
                        assignmentResolution: 'verified'
                    }], session ? { session } : undefined);
                    trackOwned('Allotment', allotment._id);
                    student.roomNumber = created.number;
                    await student.save(session ? { session } : undefined);
                    assignedIds.add(String(student._id));
                    nextBed += 1;
                }
            }
            return created;
        },
        async cleanup() {
            // API operations can create canonical Beds and Allotments before
            // a test assertion fails and before its local tracking callback
            // runs. Discover those exact relationship-owned IDs first.
            await discoverCanonicalHousingChildren();
            await discoverOwnedOperationalChildren();
            await discoverOwnedTransferRequests();
            await discoverOwnedHostelServices();
            await discoverOwnedActivityChildren();
            await discoverOwnedIdentityClaims();
            const failures = [];
            const cleanupOrder = new Map([
                ['Activity', 0],
                ['CheckInRecord', 1], ['Payment', 1], ['MaintenanceTicket', 1], ['RegistrationCode', 1],
                ['HostelApplication', 2], ['IdentityClaim', 3], ['TransferRequest', 3], ['VisitorVisit', 3], ['Complaint', 3], ['RenewalRequest', 3],
                ['FeeLiability', 3], ['FeeStructure', 3],
                ['ServiceRequest', 3], ['HostelService', 4],
                ['AuthSession', 3], ['Allotment', 4], ['Bed', 5], ['AcademicSession', 6],
                ['User', 6], ['Room', 7], ['Student', 8], ['Hostel', 9]
            ]);
            const orderedOwned = owned.map((entry, index) => ({ entry, index }))
                .sort((left, right) => (cleanupOrder.get(left.entry.modelName) ?? 1) - (cleanupOrder.get(right.entry.modelName) ?? 1)
                    || right.index - left.index)
                .map(({ entry }) => entry);
            for (const entry of orderedOwned) {
                try {
                    await assertWritableTestDatabase(db);
                    await getModels()[entry.modelName].collection.deleteOne({ _id: entry.id });
                } catch {
                    failures.push(entry.modelName);
                }
            }
            for (const entry of orderedOwned) {
                if (!baselineIds.get(entry.modelName)?.has(String(entry.id))) {
                    const remaining = await getModels()[entry.modelName].collection.findOne({ _id: entry.id }, { projection: { _id: 1 } });
                    if (remaining) failures.push(entry.modelName);
                }
            }
            if (failures.length) {
                throw safetyError(`Could not remove tracked test fixtures for: ${[...new Set(failures)].join(', ')}.`);
            }
        }
    };
};

const withTestDatabase = async (work) => {
    const environment = captureTestEnvironment();
    let context;
    let fixtures;
    const failures = [];
    let result;

    try {
        context = await connectTestDatabase();
        fixtures = createFixtureManager(context.db);
        result = await work({ ...context, fixtures });
    } catch (error) {
        failures.push(error);
    }
    if (fixtures) {
        try {
            await fixtures.cleanup();
        } catch (error) {
            failures.push(error);
        }
    }
    if (context) {
        try {
            await disconnectTestDatabase(context);
        } catch (error) {
            failures.push(safetyError('Could not close the integration-test database connection.'));
        }
    }
    restoreTestEnvironment(environment);

    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Integration test and/or fixture cleanup failed.');
    return result;
};

module.exports = {
    APPROVED,
    REQUIRED_TEST_INDEXES,
    identityClaimOwnershipFilter,
    ownedChildRecordFilters,
    normalizeFixtureDocumentId,
    TEST_JWT_SECRET,
    assertWritableTestDatabase,
    configureIntegrationEnvironment,
    configureApplicationIntegrationEnvironment,
    captureTestEnvironment,
    restoreTestEnvironment,
    connectTestDatabase,
    createFixtureManager,
    disconnectTestDatabase,
    ensureTestCollection,
    performAfterVerification,
    runTestDatabaseReadiness,
    validateTransactionSession,
    withVerifiedTransaction,
    getModels,
    inspectTestDatabase,
    prepareIdentifierCounters,
    prepareRequiredIndexes,
    uniqueTestIdentifier,
    validateIntegrationConfig,
    verifyRequiredIndexes,
    withTestDatabase
};
