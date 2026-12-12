'use strict';

const mongoose = require('mongoose');
const { validateAcademicDemoTarget, verifyAcademicDemoTopology } = require('../utils/academicDemoTarget');

const DEMO_URIS = Object.freeze({
    hms_demo: 'mongodb://127.0.0.1:27018/hms_demo?replicaSet=hmsTestRs',
    hms_demo_v2: 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs'
});
const DEMO_URI = DEMO_URIS.hms_demo;
const DEMO_DATABASES = Object.freeze(Object.keys(DEMO_URIS));

const validateDemoCounterConfiguration = (env = process.env) => {
    if (env.NODE_ENV !== 'test' || env.APPLICATIONS_ENABLED !== 'false') {
        throw new Error('Demo counter initialization requires NODE_ENV=test and APPLICATIONS_ENABLED=false.');
    }
    const database = Object.keys(DEMO_URIS).find((name) => DEMO_URIS[name] === env.HMS_DEMO_COUNTER_URI);
    if (!database) throw new Error('HMS_DEMO_COUNTER_URI must exactly identify an explicitly approved isolated demo database.');
    return Object.freeze({ uri: DEMO_URIS[database], database, host: '127.0.0.1', port: 27018, replicaSet: 'hmsTestRs' });
};

const verifyDemoTopology = async (connection, database = 'hms_demo') => {
    if (!DEMO_DATABASES.includes(database) || !connection?.db || connection.name !== database || connection.host !== '127.0.0.1'
        || Number(connection.port) !== 27018 || typeof connection.startSession !== 'function') {
        throw new Error('Connected database identity does not match the isolated demo target.');
    }
    const [hello, status] = await Promise.all([
        connection.db.admin().command({ hello: 1 }),
        connection.db.admin().command({ replSetGetStatus: 1 })
    ]);
    const members = Array.isArray(status.members) ? status.members : [];
    if (hello.setName !== 'hmsTestRs' || hello.isWritablePrimary !== true || status.set !== 'hmsTestRs'
        || members.length !== 1 || members[0].health !== 1 || members[0].state !== 1 || members[0].self !== true) {
        throw new Error('The demo target must be the single healthy writable hmsTestRs primary.');
    }
    return true;
};

const verifyEmptyDemoBaseline = async (db) => {
    const names = new Set((await db.listCollections({}, { nameOnly: false }).toArray()).map((item) => item.name));
    const expectedMetadata = await db.collection('identitymigrationmetadata').find({ _id: 'canonical-identity-v1' }, {
        projection: { _id: 1, version: 1, state: 1 }
    }).toArray();
    if (expectedMetadata.length !== 1 || expectedMetadata[0].version !== 1 || expectedMetadata[0].state !== 'complete') {
        throw new Error('Complete canonical identity initialization is required before demo counters.');
    }
    for (const name of names) {
        if (name.startsWith('system.') || name === 'identitymigrationmetadata' || name === 'identifiercounters') continue;
        if (name === 'activities') {
            const count = await db.collection(name).countDocuments({});
            const migrationEvents = await db.collection(name).countDocuments({ action: 'identity.migration.complete' });
            if (count !== 1 || migrationEvents !== 1) throw new Error('Only the single identity-migration Activity may exist before demo counter initialization.');
            continue;
        }
        if (await db.collection(name).countDocuments({}) !== 0) {
            throw new Error('Demo counter initialization requires empty business collections; no records were changed.');
        }
    }
    return names;
};

const initializeDemoCounters = async ({ connection = mongoose.connection, database = 'hms_demo', academicDemoTarget = null } = {}) => {
    if (database === 'hms_academic_demo') {
        if (academicDemoTarget?.atlas !== true || academicDemoTarget.database !== database) {
            throw new Error('Hosted academic-demo counter initialization requires its separately validated exact target.');
        }
        const approved = validateAcademicDemoTarget({ uri: academicDemoTarget.uri, env: process.env,
            confirmations: academicDemoTarget.confirmations, mode: 'apply' });
        if (approved.host !== academicDemoTarget.host) throw new Error('Academic-demo counter target confirmation changed.');
        await verifyAcademicDemoTopology(connection);
    } else await verifyDemoTopology(connection, database);
    const db = connection.db;
    await require('../utils/identityMigration').verifyIdentityDatabaseReadiness({ db });
    const names = await verifyEmptyDemoBaseline(db);
    const counterCollection = db.collection('identifiercounters');
    const existing = names.has('identifiercounters')
        ? await counterCollection.find({}, { projection: { _id: 1, sequence: 1 } }).toArray()
        : [];

    if (existing.length) {
        const ids = existing.map((item) => item._id).sort();
        const correctIds = ids.length === 2 && ids[0] === 'maintenance' && ids[1] === 'payment';
        const valid = correctIds && existing.every((item) => Number.isSafeInteger(item.sequence) && item.sequence >= 0);
        if (!valid) throw new Error('Existing demo counters are incomplete or invalid; they were not changed.');
    } else {
        if (!names.has('identifiercounters')) await db.createCollection('identifiercounters');
        const session = await connection.startSession();
        let failure;
        try {
            await session.withTransaction(async () => {
                const result = await counterCollection.insertMany([
                    { _id: 'payment', sequence: 0 },
                    { _id: 'maintenance', sequence: 0 }
                ], { session, ordered: true });
                if (result.insertedCount !== 2) throw new Error('Both demo counters were not inserted.');
            }, {
                readConcern: { level: 'snapshot' },
                writeConcern: { w: 'majority' },
                readPreference: 'primary',
                maxCommitTimeMS: 10_000
            });
        } catch (error) {
            failure = error;
        }
        try {
            await session.endSession();
        } catch (error) {
            if (!failure) failure = error;
            else failure.message += ' The counter transaction session also failed to close.';
        }
        if (failure) throw new Error(`Demo counter initialization failed for ${database}; inspect it read-only before retrying.`);
    }

    const counters = await counterCollection.find({ _id: { $in: ['payment', 'maintenance'] } }, {
        projection: { _id: 1, sequence: 1 }
    }).sort({ _id: 1 }).toArray();
    if (counters.length !== 2 || !counters.every((item) => Number.isSafeInteger(item.sequence) && item.sequence >= 0)) {
        throw new Error(`Demo counter verification failed for ${database}; stop and inspect it read-only.`);
    }
    await require('../config/databaseReadiness').verifyIdentifierCounterReadiness();
    return Object.freeze({ initialized: existing.length === 0, counters });
};

const main = async (env = process.env) => {
    const target = validateDemoCounterConfiguration(env);
    mongoose.set('autoIndex', false);
    mongoose.set('autoCreate', false);
    await mongoose.connect(target.uri, {
        autoIndex: false, autoCreate: false,
        serverSelectionTimeoutMS: 10_000, connectTimeoutMS: 5_000, socketTimeoutMS: 30_000
    });
    try {
        const result = await initializeDemoCounters({ connection: mongoose.connection, database: target.database });
        process.stdout.write(`${JSON.stringify({ target: 'demo', database: target.database, ...result }, null, 2)}\n`);
        return result;
    } finally {
        await mongoose.disconnect();
    }
};

if (require.main === module) {
    main().catch((error) => {
        process.stderr.write(`Demo counter initialization failed: ${error.message}\n`);
        process.exitCode = 1;
    });
}

module.exports = { DEMO_URI, DEMO_URIS, initializeDemoCounters, main, validateDemoCounterConfiguration, verifyDemoTopology };
