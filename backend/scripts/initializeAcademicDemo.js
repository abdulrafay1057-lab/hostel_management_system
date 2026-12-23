'use strict';

// Hosted academic demo only. Existing local migration targets stay governed by
// their original commands and exact URI allowlists.
const mongoose = require('mongoose');
const { REQUIRED_INDEXES } = require('../config/indexReadiness');
const { identityIndexRequirements } = require('../utils/identityMigration');
const { verifyTransactionReadiness, verifyIdentifierCounterReadiness, verifyHousingReadiness } = require('../config/databaseReadiness');
const { verifyIndexReadiness } = require('../config/indexReadiness');
const { verifyIdentityReadiness } = require('../config/identityReadiness');
const { runIdentityMigration } = require('./migrateIdentity');
const { initializeDemoCounters } = require('./initializeDemoCounters');
const { runMigration } = require('./migrateHousing');
const {
    DATABASE, createAcademicDemoEmptyEvidence, parseAcademicDemoArguments, resolveEmptyEvidenceOutput,
    validateAcademicDemoTarget, verifyAcademicDemoEmptyEvidence, verifyAcademicDemoTopology
} = require('../utils/academicDemoTarget');

const listInventory = async (db) => {
    const collections = await db.listCollections({}, { nameOnly: false }).toArray();
    const counts = [];
    for (const collection of collections) {
        if (collection.name.startsWith('system.')) continue;
        const count = await db.collection(collection.name).countDocuments({});
        counts.push({ name: collection.name, count });
    }
    return counts;
};

const assertEmptyInventory = async (db) => {
    const inventory = await listInventory(db);
    if (inventory.length) throw Object.assign(
        new Error('Academic demo initialization requires no existing collections or records; no data was changed.'),
        { name: 'AcademicDemoSafetyError' }
    );
    return inventory;
};

const inspectAcademicDemoInitializationState = async (db) => {
    const inventory = await listInventory(db);
    if (!inventory.length) return Object.freeze({ phase: 'empty', inventory });
    const allowed = new Set([
        'users', 'registrationcodes', 'students', 'rooms', 'payments', 'maintenancetickets', 'checkinrecords',
        'activities', 'hostels', 'beds', 'allotments', 'renewalrequests', 'transferrequests', 'visitorvisits',
        'notices', 'complaints', 'academicsessions', 'feestructures', 'feeliabilities', 'authsessions',
        'hostelapplications', 'identityclaims', 'identitymigrationmetadata', 'identifiercounters', 'hostelservices', 'servicerequests'
    ]);
    if (inventory.some(({ name }) => !allowed.has(name))) throw Object.assign(
        new Error('Unexpected collection exists in the academic demo database; initialization stopped without changes.'),
        { name: 'AcademicDemoSafetyError' }
    );
    const collections = new Map(inventory.map((item) => [item.name, item.count]));
    const metadata = await db.collection('identitymigrationmetadata').find({ _id: 'canonical-identity-v1' },
        { projection: { _id: 1, version: 1, state: 1 } }).toArray();
    if (metadata.length !== 1 || metadata[0].version !== 1 || metadata[0].state !== 'complete') throw Object.assign(
        new Error('Existing academic-demo identity state is incomplete or unexpected; inspect it read-only.'),
        { name: 'AcademicDemoSafetyError' }
    );
    const activity = await db.collection('activities').find({ action: 'identity.migration.complete' },
        { projection: { _id: 1, action: 1 } }).toArray();
    if (collections.get('activities') !== 1 || activity.length !== 1 || collections.get('identitymigrationmetadata') !== 1
        || collections.get('identityclaims') !== 0) throw Object.assign(
        new Error('Existing academic-demo identity records do not match the completed empty-bootstrap state.'),
        { name: 'AcademicDemoSafetyError' }
    );
    const counters = await db.collection('identifiercounters').find({}, { projection: { _id: 1, sequence: 1 } }).toArray();
    if (counters.length && (counters.length !== 2 || !counters.some((item) => item._id === 'payment' && item.sequence === 0)
        || !counters.some((item) => item._id === 'maintenance' && item.sequence === 0))) throw Object.assign(
        new Error('Existing academic-demo counters are not the expected untouched initial counters.'),
        { name: 'AcademicDemoSafetyError' }
    );
    const hostels = await db.collection('hostels').find({}, { projection: { _id: 1, code: 1, name: 1, status: 1, archivedAt: 1 } }).toArray();
    if (hostels.length && counters.length !== 2) throw Object.assign(
        new Error('A canonical Hostel exists before both initial counters; this is not a recognized phase boundary.'),
        { name: 'AcademicDemoSafetyError' }
    );
    if (hostels.length && (hostels.length !== 1 || hostels[0].code !== 'H01' || hostels[0].name !== 'Harbor Hostel'
        || hostels[0].status !== 'Active' || hostels[0].archivedAt)) throw Object.assign(
        new Error('Existing academic-demo Hostel state is unexpected; inspect it read-only.'),
        { name: 'AcademicDemoSafetyError' }
    );
    const expectedNonempty = new Set(['activities', 'identitymigrationmetadata',
        ...(counters.length ? ['identifiercounters'] : []), ...(hostels.length ? ['hostels'] : [])]);
    if (inventory.some(({ name, count }) => count > 0 && !expectedNonempty.has(name))) throw Object.assign(
        new Error('Unexpected business records exist in the academic demo database; no initialization work was attempted.'),
        { name: 'AcademicDemoSafetyError' }
    );
    const phase = hostels.length ? 'housing-complete' : counters.length ? 'counters-ready' : 'identity-complete';
    return Object.freeze({ phase, inventory });
};

const buildDryRunPlan = () => Object.freeze({
    mode: 'dry-run', target: DATABASE, writesPerformed: false,
    planned: {
        indexes: {
            applicationRequired: REQUIRED_INDEXES.length,
            additionalCanonicalIdentity: identityIndexRequirements().map(({ collection, keys, options, label }) => ({ collection, keys, options, label }))
        },
        counters: [{ _id: 'payment', sequence: 0 }, { _id: 'maintenance', sequence: 0 }],
        hostel: { code: 'H01', name: 'Harbor Hostel', status: 'Active' },
        identity: 'canonical identity migration metadata and completion Activity',
        admin: 'provision separately after full readiness'
    }
});

const runAcademicDemoInitialization = async ({ connection, target, env = process.env,
    identityRunner = runIdentityMigration, counterInitializer = initializeDemoCounters,
    housingRunner = runMigration, topologyVerifier = verifyAcademicDemoTopology, readiness = [verifyTransactionReadiness, verifyIndexReadiness,
        verifyIdentifierCounterReadiness, verifyHousingReadiness, verifyIdentityReadiness],
    targetValidator = validateAcademicDemoTarget } = {}) => {
    const approvedTarget = targetValidator({ uri: target?.uri, env, confirmations: target?.confirmations, mode: target?.mode });
    if (approvedTarget.host !== target.host || approvedTarget.database !== DATABASE) {
        throw Object.assign(new Error('Academic demo initialization target changed after validation.'), { name: 'AcademicDemoSafetyError' });
    }
    await topologyVerifier(connection);
    if (approvedTarget.mode === 'empty-evidence') {
        await assertEmptyInventory(connection.db);
        const output = resolveEmptyEvidenceOutput({ env });
        const result = createAcademicDemoEmptyEvidence({ target: approvedTarget, output });
        return Object.freeze({ mode: 'empty-evidence', target: DATABASE, databaseWritesPerformed: false,
            evidenceType: 'empty-state-initialization-evidence', isBackup: false,
            evidenceFileWritten: true, evidencePath: result.evidencePath, evidenceSha256: result.evidenceSha256,
            inventorySha256: result.evidence.inventorySha256, createdAtUtc: result.evidence.createdAtUtc });
    }

    const state = approvedTarget.emptyStateEvidenceMode || approvedTarget.mode === 'dry-run'
        ? (await assertEmptyInventory(connection.db), { phase: 'empty' })
        : await inspectAcademicDemoInitializationState(connection.db);
    if (approvedTarget.mode === 'dry-run') return Object.freeze({ ...buildDryRunPlan(), phase: state.phase,
        evidenceType: approvedTarget.emptyStateEvidenceMode ? 'empty-state-initialization-evidence' : undefined,
        isBackup: approvedTarget.emptyStateEvidenceMode ? false : undefined,
        evidenceSha256: approvedTarget.emptyEvidence?.sha256 });

    if (approvedTarget.emptyStateEvidenceMode && state.phase !== 'empty') {
        throw Object.assign(new Error('Empty-state evidence cannot authorize continuation of a partially initialized database; inspect it read-only.'),
            { name: 'AcademicDemoSafetyError' });
    }

    if (approvedTarget.emptyStateEvidenceMode) {
        // Repeat the file checksum, live topology and empty inventory directly
        // before the first write. Any interrupted attempt is rejected above.
        const currentEvidence = verifyAcademicDemoEmptyEvidence({ uri: approvedTarget.uri, env,
            confirmations: { ...approvedTarget.confirmations, emptyEvidenceSha256: approvedTarget.emptyEvidence?.sha256 } });
        if (currentEvidence.sha256 !== approvedTarget.emptyEvidence?.sha256) {
            throw Object.assign(new Error('Empty-state evidence changed before initialization; no writes were attempted.'),
                { name: 'AcademicDemoSafetyError' });
        }
        await topologyVerifier(connection);
        await assertEmptyInventory(connection.db);
    }

    const confirmations = {
        target: `ACADEMIC_DEMO:${DATABASE}:${approvedTarget.host}`,
        ownerApprovedHost: approvedTarget.host,
        emptyTarget: `ACADEMIC_DEMO:${DATABASE}:EMPTY`,
        backup: !approvedTarget.emptyStateEvidenceMode,
        trafficDisabled: true,
        writersQuiesced: true,
        emptyInventory: true,
        applyAuthorized: true,
        quiescent: true,
        applicationTrafficDisabled: true,
        verifiedBackup: true,
        demoBootstrap: true,
        developmentAcknowledged: false,
        emptyBootstrap: true,
        emptyConfirmation: `ACADEMIC_DEMO:${DATABASE}:EMPTY`,
        emptyStateEvidenceMode: approvedTarget.emptyStateEvidenceMode,
        emptyEvidenceSha256: approvedTarget.emptyEvidence?.sha256,
        verifiedBackup: !approvedTarget.emptyStateEvidenceMode,
        emptyStateInitializationAuthorized: !approvedTarget.emptyStateEvidenceMode
            || approvedTarget.confirmations.emptyStateInitializationAuthorized === true
    };
    // Existing identity migration owns identity indexes, claims, marker and audit.
    const identityConfirmations = {
        ...confirmations,
        empty: confirmations.emptyConfirmation
    };
    const identity = await identityRunner({ connection, targetName: 'academic_demo', mode: 'apply', uri: approvedTarget.uri,
        env, confirmations: identityConfirmations, initializeEmpty: true });

    const counters = state.phase === 'housing-complete'
        ? { initialized: false, counters: 'already initialized; verified by final readiness' }
        : await counterInitializer({ connection, database: DATABASE, academicDemoTarget: { ...approvedTarget, atlas: true } });

    const housingConfirmations = {
        ...confirmations,
        target: `ACADEMIC_DEMO:${DATABASE}:${approvedTarget.host}`,
        empty: `ACADEMIC_DEMO:${DATABASE}:EMPTY`
    };
    const housing = await housingRunner({ connection, targetName: 'academic_demo', mode: 'apply', uri: approvedTarget.uri,
        env, confirmations: housingConfirmations });

    for (const verify of readiness) await verify();
    return Object.freeze({ state: 'initialized-and-ready', target: DATABASE, identity: identity.state,
        counters: counters.counters, housing: housing.state, requiredIndexes: REQUIRED_INDEXES.length });
};

const main = async (argv = process.argv.slice(2), env = process.env) => {
    const args = parseAcademicDemoArguments(argv);
    const uri = env.HMS_ACADEMIC_DEMO_MIGRATION_URI;
    const target = validateAcademicDemoTarget({ uri, env, confirmations: args.confirmations, mode: args.mode });
    mongoose.set('autoIndex', false);
    mongoose.set('autoCreate', false);
    for (const model of mongoose.models ? Object.values(mongoose.models) : []) {
        if (model.schema?.options) { model.schema.options.autoIndex = false; model.schema.options.autoCreate = false; }
    }
    let failure;
    try {
        await mongoose.connect(uri, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 15_000,
            connectTimeoutMS: 10_000, socketTimeoutMS: 30_000 });
        const result = await runAcademicDemoInitialization({ connection: mongoose.connection, target, env });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return result;
    } catch (error) {
        failure = error;
        throw error;
    } finally {
        if (mongoose.connection.readyState !== 0) {
            try { await mongoose.disconnect(); }
            catch { if (!failure) throw Object.assign(new Error('Academic demo operation finished but disconnect failed; inspect the target read-only.'), { name: 'AcademicDemoSafetyError' }); }
        }
    }
};

if (require.main === module) main().catch((error) => {
    const known = error?.name === 'AcademicDemoSafetyError' || error?.name === 'IdentityMigrationError'
        || error?.name === 'HousingMigrationError';
    process.stderr.write(`AcademicDemoInitializationError: ${known ? error.message : 'Initialization failed during a database operation; keep traffic disabled and inspect the target read-only before retrying.'}\n`);
    process.exitCode = 1;
});

module.exports = { assertEmptyInventory, buildDryRunPlan, inspectAcademicDemoInitializationState, listInventory, main, runAcademicDemoInitialization };
