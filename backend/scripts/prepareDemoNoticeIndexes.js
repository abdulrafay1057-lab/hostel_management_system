'use strict';

const mongoose = require('mongoose');
const Notice = require('../models/Notice');
const { hasRequiredIndex, REQUIRED_INDEXES } = require('../config/indexReadiness');

const APPROVED_URI = 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs';
const REQUIREMENTS = Object.freeze(REQUIRED_INDEXES.filter((item) => item.model === 'Notice'));
const safetyError = (message) => Object.assign(new Error(message), { name: 'DemoNoticeIndexSafetyError' });

const validateConfig = ({ uri, nodeEnv, confirmTarget, writesQuiesced }) => {
    if (nodeEnv !== 'test') throw safetyError('The hms_demo_v2 Notice index procedure requires NODE_ENV=test.');
    if (uri !== APPROVED_URI) throw safetyError('The URI must exactly match the approved hms_demo_v2 target.');
    if (confirmTarget !== 'DEMO_V2:hms_demo_v2') throw safetyError('Explicit confirmation DEMO_V2:hms_demo_v2 is required.');
    if (writesQuiesced !== true) throw safetyError('Confirm that hms_demo_v2 application writes are quiesced.');
    return true;
};

const ensureNoticeIndexes = async (db) => {
    if (!db || db.databaseName !== 'hms_demo_v2') throw safetyError('Connected database identity is not hms_demo_v2.');
    const hello = await db.admin().command({ hello: 1 });
    if (hello.setName !== 'hmsTestRs' || hello.isWritablePrimary !== true || !hello.hosts?.includes('127.0.0.1:27018')) {
        throw safetyError('The approved hmsTestRs writable primary could not be verified.');
    }
    const collectionName = Notice.collection.collectionName;
    const found = await db.listCollections({ name: collectionName }, { nameOnly: true }).toArray();
    const collection = db.collection(collectionName);
    if (found.length && await collection.countDocuments({}) !== 0) {
        throw safetyError('Notice index preparation requires an absent or empty notices collection; no indexes were changed.');
    }
    const existing = found.length ? await collection.listIndexes().toArray() : [];
    for (const requirement of REQUIREMENTS) {
        const sameKey = existing.find((index) => JSON.stringify(index.key) === JSON.stringify(requirement.keys));
        if (sameKey && !hasRequiredIndex([sameKey], requirement)) {
            throw safetyError('An incompatible Notice index exists; no index was replaced or dropped.');
        }
    }
    for (const requirement of REQUIREMENTS) {
        if (hasRequiredIndex(existing, requirement)) continue;
        await collection.createIndex(requirement.keys, {
            name: `notice_${Object.keys(requirement.keys).join('_')}_lookup`,
            unique: false
        });
    }
    const verified = await collection.listIndexes().toArray();
    if (!REQUIREMENTS.every((requirement) => hasRequiredIndex(verified, requirement))) {
        throw safetyError('Notice index verification failed after additive preparation.');
    }
    return true;
};

const parseArgs = (argv) => {
    if (!argv.includes('--confirm-target=DEMO_V2:hms_demo_v2') || !argv.includes('--writes-quiesced-confirmed')) {
        throw safetyError('Pass --confirm-target=DEMO_V2:hms_demo_v2 and --writes-quiesced-confirmed after operator verification.');
    }
};

const run = async (env = process.env, argv = process.argv.slice(2)) => {
    parseArgs(argv);
    validateConfig({ uri: env.HMS_NOTICE_INDEX_URI, nodeEnv: env.NODE_ENV, confirmTarget: 'DEMO_V2:hms_demo_v2', writesQuiesced: env.HMS_NOTICE_WRITES_QUIESCED === 'true' });
    mongoose.set('autoIndex', false); mongoose.set('autoCreate', false);
    await mongoose.connect(env.HMS_NOTICE_INDEX_URI, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000 });
    try { return await ensureNoticeIndexes(mongoose.connection.db); }
    finally { await mongoose.disconnect(); }
};

if (require.main === module) run().then(() => console.log('hms_demo_v2 Notice indexes are prepared and verified.')).catch((error) => { console.error(error.message); process.exitCode = 1; });

module.exports = { APPROVED_URI, REQUIREMENTS, ensureNoticeIndexes, parseArgs, run, validateConfig };
