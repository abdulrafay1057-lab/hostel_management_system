'use strict';

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);
const Complaint = require('../models/Complaint');
const { hasRequiredIndex, REQUIRED_INDEXES } = require('../config/indexReadiness');

const APPROVED_URI = 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs';
const REQUIREMENTS = Object.freeze(REQUIRED_INDEXES.filter((item) => item.model === 'Complaint'));
const CONFIRMATION = 'DEMO_V2_COMPLAINTS:hms_demo_v2';
const safetyError = (message) => Object.assign(new Error(message), { name: 'DemoComplaintIndexSafetyError' });
const indexName = (requirement) => Object.keys(requirement.keys)
    .map((key) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)).join('_');

const validateConfig = ({ uri, nodeEnv, confirmTarget, writesQuiesced }) => {
    if (nodeEnv !== 'test') throw safetyError('The hms_demo_v2 Complaint index procedure requires NODE_ENV=test.');
    if (uri !== APPROVED_URI) throw safetyError('The URI must exactly match the approved hms_demo_v2 target.');
    if (confirmTarget !== CONFIRMATION) throw safetyError(`Explicit confirmation ${CONFIRMATION} is required.`);
    if (writesQuiesced !== true) throw safetyError('Confirm that hms_demo_v2 application writes are quiesced.');
    return true;
};

const ensureComplaintIndexes = async (db) => {
    if (!db || db.databaseName !== 'hms_demo_v2') throw safetyError('Connected database identity is not hms_demo_v2.');
    const hello = await db.admin().command({ hello: 1 });
    if (hello.setName !== 'hmsTestRs' || hello.isWritablePrimary !== true
        || hello.primary !== '127.0.0.1:27018' || !hello.hosts?.includes('127.0.0.1:27018')) {
        throw safetyError('The approved hmsTestRs writable primary on 127.0.0.1:27018 could not be verified.');
    }

    const collectionName = Complaint.collection.collectionName;
    const found = await db.listCollections({ name: collectionName }, { nameOnly: false }).toArray();
    if (found.some((entry) => entry.name !== collectionName || entry.type !== 'collection')) {
        throw safetyError('The Complaint collection namespace is not a regular collection.');
    }
    const collection = db.collection(collectionName);
    if (found.length && await collection.countDocuments({}) !== 0) {
        throw safetyError('Complaint index preparation requires an absent or empty complaints collection; no indexes were changed.');
    }

    const existing = found.length ? await collection.listIndexes().toArray() : [];
    const missing = [];
    for (const requirement of REQUIREMENTS) {
        const sameKey = existing.find((index) => JSON.stringify(index.key) === JSON.stringify(requirement.keys));
        if (sameKey && !hasRequiredIndex([sameKey], requirement)) {
            throw safetyError('An incompatible Complaint index exists; no index was replaced or dropped.');
        }
        if (!hasRequiredIndex(existing, requirement)) {
            const desiredName = `complaint_${indexName(requirement)}_lookup`;
            if (existing.some((index) => index.name === desiredName)) {
                throw safetyError('An incompatible Complaint index name exists; no index was replaced or dropped.');
            }
            missing.push({ requirement, desiredName });
        }
    }
    for (const { requirement, desiredName } of missing) {
        await collection.createIndex(requirement.keys, { name: desiredName, unique: false });
    }
    const verified = await collection.listIndexes().toArray();
    if (!REQUIREMENTS.every((requirement) => hasRequiredIndex(verified, requirement))) {
        throw safetyError('Complaint index verification failed after additive preparation.');
    }
    return true;
};

const parseArgs = (argv) => {
    if (!argv.includes(`--confirm-target=${CONFIRMATION}`) || !argv.includes('--writes-quiesced-confirmed')) {
        throw safetyError(`Pass --confirm-target=${CONFIRMATION} and --writes-quiesced-confirmed after operator verification.`);
    }
};

const run = async (env = process.env, argv = process.argv.slice(2)) => {
    parseArgs(argv);
    validateConfig({ uri: env.HMS_COMPLAINT_INDEX_URI, nodeEnv: env.NODE_ENV, confirmTarget: CONFIRMATION, writesQuiesced: env.HMS_COMPLAINT_WRITES_QUIESCED === 'true' });
    mongoose.set('autoIndex', false);
    mongoose.set('autoCreate', false);
    await mongoose.connect(env.HMS_COMPLAINT_INDEX_URI, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000 });
    try { return await ensureComplaintIndexes(mongoose.connection.db); }
    finally { await mongoose.disconnect(); }
};

if (require.main === module) run().then(() => console.log('hms_demo_v2 Complaint indexes are prepared and verified.')).catch((error) => { console.error(error.message); process.exitCode = 1; });

module.exports = { APPROVED_URI, CONFIRMATION, REQUIREMENTS, ensureComplaintIndexes, parseArgs, run, validateConfig };
