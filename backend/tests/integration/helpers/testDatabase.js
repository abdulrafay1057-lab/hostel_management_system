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
            Activity: require('../../../models/Activity')
        };
    }
    return models;
};

const REQUIRED_TEST_INDEXES = Object.freeze([
    { model: 'User', field: 'email', unique: true, sparse: false },
    { model: 'User', field: 'studentId', unique: true, sparse: true },
    { model: 'RegistrationCode', field: 'codeHash', unique: true, sparse: false },
    { model: 'Student', field: 'email', unique: true, sparse: false },
    { model: 'Student', field: 'registrationNumber', unique: true, sparse: false },
    { model: 'Room', field: 'number', unique: true, sparse: false },
    { model: 'Payment', field: 'transactionId', unique: true, sparse: false },
    { model: 'MaintenanceTicket', field: 'ticketId', unique: true, sparse: false }
].map((index) => Object.freeze(index)));

const indexKeyMatches = (actual, requirement) => {
    const entries = Object.entries(actual.key || {});
    return entries.length === 1 && entries[0][0] === requirement.field && entries[0][1] === 1;
};

const indexIsCompatible = (actual, requirement) => indexKeyMatches(actual, requirement)
    && actual.unique === requirement.unique
    && (actual.sparse === true) === requirement.sparse
    && actual.partialFilterExpression === undefined
    && actual.expireAfterSeconds === undefined
    && (!actual.collation || actual.collation.locale === 'simple');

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
        } catch (error) {
            throw error;
        }
        verifiedDatabases.add(current.db);
        return { mongoose, db: current.db, models: getModels(), topology };
    }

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
        const topology = await verifyTopologyFailClosed(db);
        verifiedDatabases.add(db);
        return { mongoose, db, models: getModels(), topology };
    } catch (error) {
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
            else throw safetyError(`Could not inspect indexes for ${requirement.model}.${requirement.field}.`);
        }
        if (indexes.some((index) => indexIsCompatible(index, requirement))) {
            available.push(`${requirement.model}.${requirement.field}`);
        } else {
            missing.push(`${requirement.model}.${requirement.field}`);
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
            throw safetyError(`An incompatible index already exists for ${requirement.model}.${requirement.field}; no index was replaced or dropped.`);
        }
        if (sameKey) continue;

        await assertWritableTestDatabase(db);
        try {
            await model.collection.createIndex(
                { [requirement.field]: 1 },
                {
                    unique: requirement.unique,
                    ...(requirement.sparse ? { sparse: true } : {}),
                    name: `${requirement.model.toLowerCase()}_${requirement.field}_unique`
                }
            );
        } catch {
            throw safetyError(`Could not create the expected test-only unique index for ${requirement.model}.${requirement.field}. Check for duplicate fixture data; no existing index was dropped or replaced.`);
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
    const trackOwned = (modelName, id) => {
        if (!getModels()[modelName] || id === undefined || id === null) {
            throw safetyError('Only a known model and a concrete created-document ID can be tracked.');
        }
        if (!owned.some((entry) => entry.modelName === modelName && String(entry.id) === String(id))) {
            owned.push({ modelName, id });
        }
    };

    return {
        track(modelName, id) {
            trackOwned(modelName, id);
        },
        async create(modelName, document, { session } = {}) {
            let model;
            let created;
            if (session) {
                if (!verifiedTransactions.has(session) || !verifiedDatabases.has(db) || mongoose.connection.db !== db) {
                    throw safetyError('A verified transaction on the approved test database is required for transactional fixtures.');
                }
                validateTransactionSession(session, mongoose.connection.getClient());
                model = getModels()[modelName];
                if (!model) throw safetyError(`Unknown test model: ${String(modelName)}.`);
                [created] = await model.create([document], { session });
            } else {
                await assertWritableTestDatabase(db);
                model = await ensureTestCollection(db, modelName);
                created = await model.create(document);
            }
            trackOwned(modelName, created._id);
            return created;
        },
        async cleanup() {
            const failures = [];
            for (const entry of [...owned].reverse()) {
                try {
                    await assertWritableTestDatabase(db);
                    await getModels()[entry.modelName].collection.deleteOne({ _id: entry.id });
                } catch {
                    failures.push(entry.modelName);
                }
            }
            if (failures.length) {
                throw safetyError(`Could not remove tracked test fixtures for: ${[...new Set(failures)].join(', ')}.`);
            }
        }
    };
};

const withTestDatabase = async (work) => {
    const context = await connectTestDatabase();
    let fixtures;
    const failures = [];
    let result;

    try {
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
    try {
        await disconnectTestDatabase(context);
    } catch (error) {
        failures.push(safetyError('Could not close the integration-test database connection.'));
    }

    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Integration test and/or fixture cleanup failed.');
    return result;
};

module.exports = {
    APPROVED,
    REQUIRED_TEST_INDEXES,
    TEST_JWT_SECRET,
    assertWritableTestDatabase,
    configureIntegrationEnvironment,
    connectTestDatabase,
    createFixtureManager,
    disconnectTestDatabase,
    ensureTestCollection,
    performAfterVerification,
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
