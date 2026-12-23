'use strict';

// Separate populated-hosted-demo procedure. Never invokes bootstrap migrations.
const crypto = require('node:crypto');
const fs = require('node:fs');
const mongoose = require('mongoose');
const { APPROVED_ATLAS_SRV_HOST, APPROVED_REPLICA_SET, DATABASE, parseAcademicDemoUri,
    verifyAcademicDemoBackup, verifyAcademicDemoTopology } = require('../utils/academicDemoTarget');
const { COMPLETED_INDEX_SERVICE_REQUIREMENTS: SERVICE_INDEXES, assertOnlyPlannedIndexesAdded,
    fingerprintBusinessRecords, inspectPreflight, indexOptions, readPhysicalIndexInventory,
    verifyCompletedStateIdentityReadiness } = require('./migrateHousing');
const { verifyIndexReadiness } = require('../config/indexReadiness');
const { verifyTransactionReadiness, verifyIdentifierCounterReadiness, verifyHousingReadiness } = require('../config/databaseReadiness');
const { verifyIdentityDatabaseReadiness } = require('../utils/identityMigration');

const reject = (message) => { throw Object.assign(new Error(message), { name: 'HostedServiceIndexSafetyError' }); };
const STAGES = new Set(['authorization-backup', 'connection', 'topology', 'backup-inventory',
    'identity', 'transactions', 'counters', 'housing', 'index-preflight', 'service-uniqueness',
    'document-fingerprint', 'physical-index-inventory', 'index-creation', 'full-index-readiness', 'full-identity-readiness',
    'postflight-preservation', 'disconnect']);

// Driver messages and stacks can contain connection details or record values.
// Export only fixed stage/category names and a small allowlist of server codes.
const atStage = async (stage, operation) => {
    if (!STAGES.has(stage)) throw new Error('Invalid diagnostic stage.');
    try { return await operation(); }
    catch (cause) {
        if (cause?.name === 'HostedServiceStageError') throw cause;
        const code = [13, 18, 11000, 85, 86, 26, 251].includes(cause?.code) ? cause.code : null;
        const knownReasons = [
            [/Document inventory differs/, 'backup-documents-changed'],
            [/Unexpected collection or records/, 'unexpected-collection'],
            [/Backup inventory evidence/, 'invalid-backup-inventory'],
            [/exactly one active H01/, 'active-h01-required'],
            [/active initial Hostel H01 is missing/, 'active-h01-required'],
            [/transaction readiness failed/, 'transaction-readiness-rejected'],
            [/Identifier counter readiness failed/, 'counter-readiness-rejected'],
            [/Canonical housing readiness failed/, 'housing-readiness-rejected'],
            [/incompatible index|incompatible index exists/i, 'incompatible-index']
        ];
        const known = ['HostedServiceIndexSafetyError', 'AcademicDemoSafetyError', 'HousingMigrationError', 'DatabaseReadinessError']
            .includes(cause?.name) ? knownReasons.find(([pattern]) => pattern.test(cause.message || ''))?.[1] : null;
        const category = code === 13 ? 'authorization' : code === 18 ? 'authentication'
            : code === 11000 ? 'duplicate-key' : code === 85 || code === 86 ? 'index-conflict'
            : ['MongoServerSelectionError', 'MongoNetworkError', 'MongooseServerSelectionError'].includes(cause?.name)
                ? 'connection-or-tls'
                : known || (cause?.name === 'DatabaseReadinessError' || cause?.name === 'IdentityMigrationError'
                    ? 'readiness-rejected'
                    : ['HostedServiceIndexSafetyError', 'AcademicDemoSafetyError', 'HousingMigrationError'].includes(cause?.name)
                        ? 'safety-check-rejected' : 'operation-failed');
        const error = new Error('Hosted preparation stopped.');
        error.name = 'HostedServiceStageError';
        error.diagnostic = { stage, category, code };
        throw error;
    }
};
const CONFIRM = `ACADEMIC_DEMO_SERVICE_INDEXES:${DATABASE}`;
const MAX_BACKUP_AGE_MS = 24 * 60 * 60 * 1000;

const validateHostedServicePreparation = ({ uri, env = process.env, args = [], now = Date.now() }) => {
    const mode = args[0];
    const allowed = ['--confirm-target=' + CONFIRM, '--application-traffic-disabled-confirmed',
        '--all-writers-quiesced-confirmed', '--verified-backup-confirmed'];
    if (!['dry-run', 'apply'].includes(mode)
        || args.length !== (mode === 'apply' ? 6 : 5)
        || !allowed.every((arg) => args.includes(arg))
        || (mode === 'apply' && !args.includes('--completed-state-index-preparation-confirmed'))
        || new Set(args).size !== args.length
        || env.NODE_ENV !== 'test' || env.APPLICATIONS_ENABLED !== 'false'
        || env.HMS_ACADEMIC_DEMO_ATLAS_HOST !== APPROVED_ATLAS_SRV_HOST) {
        reject('Require the exact hosted target, mode, disabled traffic, quiesced writers and backup confirmations.');
    }
    parseAcademicDemoUri(uri);
    const backup = verifyAcademicDemoBackup({ uri, env });
    const manifest = JSON.parse(fs.readFileSync(backup.manifestPath, 'utf8'));
    const created = Date.parse(manifest.createdAtUtc);
    if (manifest.source?.replicaSet !== APPROVED_REPLICA_SET || !Number.isFinite(created)
        || created > now || now - created > MAX_BACKUP_AGE_MS
        || !Array.isArray(manifest.baselineComparison?.collectionFingerprints)
        || !/^[a-f0-9]{64}$/i.test(manifest.baselineComparison?.beforeInventorySha256 || '')
        || manifest.baselineComparison.beforeInventorySha256 !== manifest.baselineComparison.afterInventorySha256) {
        reject('Require a fresh target-matched backup with matching document inventory evidence.');
    }
    return { mode, backup, manifest };
};

// Match the backup procedure's BSON-per-collection algorithm. Only newly
// created, empty service namespaces may be absent from the backup inventory.
const verifyBackupInventory = async (db, manifest) => {
    const baseline = manifest.baselineComparison.collectionFingerprints;
    const names = (await db.listCollections({}, { nameOnly: true }).toArray())
        .map((item) => item.name).filter((name) => !name.startsWith('system.')).sort();
    const expected = new Map(baseline.map((item) => [item.name, item]));
    if (expected.size !== baseline.length || baseline.some((item) => !names.includes(item.name))
        || crypto.createHash('sha256').update(JSON.stringify(baseline)).digest('hex')
            !== manifest.baselineComparison.beforeInventorySha256) {
        reject('Backup inventory evidence is incomplete or inconsistent.');
    }
    for (const name of names) {
        const hash = crypto.createHash('sha256');
        let count = 0;
        for await (const document of db.collection(name).find({}).sort({ _id: 1 })) {
            hash.update(mongoose.mongo.BSON.serialize(document));
            count++;
        }
        const item = expected.get(name);
        if (!item) {
            if (!['hostelservices', 'servicerequests'].includes(name) || count !== 0) {
                reject('Unexpected collection or records since backup.');
            }
        } else if (item.count !== count || item.sha256 !== hash.digest('hex')) {
            reject('Document inventory differs from the verified backup; obtain a fresh backup.');
        }
    }
};

const verifyServiceUniqueness = async (db, names) => {
    const name = names.ServiceRequest;
    const existing = await db.listCollections({ name }, { nameOnly: true }).toArray();
    if (!existing.length) return;
    const requirement = SERVICE_INDEXES.find((item) => item.model === 'ServiceRequest' && item.unique);
    const duplicates = await db.collection(name).aggregate([
        { $match: requirement.partialFilterExpression },
        { $group: { _id: { studentId: '$studentId', serviceId: '$serviceId' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $limit: 1 }, { $project: { _id: 0, count: 1 } }
    ]).toArray();
    if (duplicates.length) reject('Active service requests conflict with the required unique index.');
};

const runHostedServiceIndexPreparation = async ({ connection, authorization,
    topology = verifyAcademicDemoTopology, preflight = inspectPreflight,
    identityPreflight = verifyCompletedStateIdentityReadiness, uniqueness = verifyServiceUniqueness,
    backupInventory = verifyBackupInventory, fingerprint = fingerprintBusinessRecords,
    physicalInventory = readPhysicalIndexInventory,
    readiness = [verifyTransactionReadiness, verifyIdentifierCounterReadiness, verifyHousingReadiness],
    finalReadiness = [() => verifyIndexReadiness(), (db) => verifyIdentityDatabaseReadiness({ db })] }) => {
    const { mode, manifest } = authorization;
    if (!['dry-run', 'apply'].includes(mode)) reject('Invalid preparation mode.');
    await atStage('topology', () => topology(connection));
    const db = connection.db;
    await atStage('backup-inventory', () => backupInventory(db, manifest));
    await atStage('identity', () => identityPreflight({ db }));
    const readinessStages = ['transactions', 'counters', 'housing'];
    for (const [index, verify] of readiness.entries()) await atStage(readinessStages[index], () => verify());
    // The bootstrap migration pins the seed name. A populated installation
    // may rename H01; startup requires its active identity, not the seed name.
    const housingOptions = { housingValidation: { requireInitialHostelName: false } };
    const initial = await atStage('index-preflight', () => preflight(db, housingOptions));
    if (initial.classification.state !== 'complete'
        || initial.indexPlan.create.some((item) => !SERVICE_INDEXES.includes(item))) {
        reject('Only the four service indexes may be missing in a complete canonical database.');
    }
    await atStage('service-uniqueness', () => uniqueness(db, initial.names));
    const before = await atStage('document-fingerprint', () => fingerprint(db));
    const indexesBefore = await atStage('physical-index-inventory', () => physicalInventory(db));
    const plan = initial.indexPlan.create;
    const labels = plan.map((item) => `${item.model}.${Object.keys(item.keys).join('+')}`);
    if (mode === 'dry-run') return { mode, indexesToCreate: labels, documentFingerprint: before.sha256, writesPerformed: false };

    // Recheck immediately before DDL. No migration, backfill or replacement path.
    await atStage('topology', () => topology(connection));
    await atStage('backup-inventory', () => backupInventory(db, manifest));
    await atStage('identity', () => identityPreflight({ db }));
    const current = await atStage('index-preflight', () => preflight(db, housingOptions));
    await atStage('service-uniqueness', () => uniqueness(db, current.names));
    const currentFingerprint = await atStage('document-fingerprint', () => fingerprint(db));
    const currentIndexes = await atStage('physical-index-inventory', () => physicalInventory(db));
    const serialize = (value) => mongoose.mongo.BSON.EJSON.stringify(value, { relaxed: false });
    if (current.classification.state !== 'complete' || serialize(current.indexPlan.create) !== serialize(plan)
        || currentFingerprint.sha256 !== before.sha256
        || serialize([...currentIndexes]) !== serialize([...indexesBefore])) {
        reject('Database state changed before index preparation; inspect read-only.');
    }
    for (const item of plan) {
        await atStage('index-creation', () => db.collection(initial.names[item.model]).createIndex(item.keys, indexOptions(item)));
    }
    const final = await atStage('index-preflight', () => preflight(db, housingOptions));
    if (final.classification.state !== 'complete' || final.indexPlan.create.length) reject('Full required index plan is not complete.');
    for (const [index, verify] of finalReadiness.entries()) {
        await atStage(index === 0 ? 'full-index-readiness' : 'full-identity-readiness', () => verify(db));
    }
    for (const [index, verify] of readiness.entries()) await atStage(readinessStages[index], () => verify());
    const after = await atStage('document-fingerprint', () => fingerprint(db));
    if (before.sha256 !== after.sha256 || before.documentCount !== after.documentCount
        || serialize(initial.inventory.counterReadiness) !== serialize(final.inventory.counterReadiness)
        || initial.inventory.fingerprint !== final.inventory.fingerprint) {
        reject('Business state changed; keep writers quiesced and inspect read-only.');
    }
    const indexesAfter = await atStage('physical-index-inventory', () => physicalInventory(db));
    await atStage('postflight-preservation', () => assertOnlyPlannedIndexesAdded({
        before: indexesBefore, after: indexesAfter, planned: plan, names: initial.names
    }));
    await atStage('backup-inventory', () => backupInventory(db, manifest));
    return { mode, state: plan.length ? 'prepared' : 'no-op', indexesCreated: labels,
        documentFingerprint: after.sha256, businessRecordWrites: 0, ready: true };
};

const main = async (args = process.argv.slice(2), env = process.env) => {
    const uri = env.HMS_ACADEMIC_DEMO_MIGRATION_URI;
    const authorization = await atStage('authorization-backup', () => validateHostedServicePreparation({ uri, env, args }));
    let failed = false;
    try {
        await atStage('connection', () => mongoose.connect(uri, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 }));
        const result = await runHostedServiceIndexPreparation({ connection: mongoose.connection, authorization });
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        try { await atStage('disconnect', () => mongoose.disconnect()); }
        catch (error) { if (!failed) throw error; }
    }
};
if (require.main === module) main().catch((error) => {
    process.stderr.write(error.name === 'HostedServiceStageError'
        ? 'Hosted preparation stopped: ' + JSON.stringify(error.diagnostic) + '. Keep writers quiesced.\n'
        : error.name === 'HostedServiceIndexSafetyError' || error.name === 'AcademicDemoSafetyError'
        || error.name === 'HousingMigrationError' ? error.message + '\n'
        : 'Hosted preparation failed. Keep writers quiesced and inspect state read-only.\n');
    process.exitCode = 1;
});
module.exports = { atStage, validateHostedServicePreparation, verifyBackupInventory, verifyServiceUniqueness, runHostedServiceIndexPreparation, main };
