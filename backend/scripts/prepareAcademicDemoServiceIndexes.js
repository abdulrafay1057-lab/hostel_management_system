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
    await topology(connection);
    const db = connection.db;
    await backupInventory(db, manifest);
    await identityPreflight({ db });
    for (const verify of readiness) await verify();
    const initial = await preflight(db);
    if (initial.classification.state !== 'complete'
        || initial.indexPlan.create.some((item) => !SERVICE_INDEXES.includes(item))) {
        reject('Only the four service indexes may be missing in a complete canonical database.');
    }
    await uniqueness(db, initial.names);
    const before = await fingerprint(db);
    const indexesBefore = await physicalInventory(db);
    const plan = initial.indexPlan.create;
    const labels = plan.map((item) => `${item.model}.${Object.keys(item.keys).join('+')}`);
    if (mode === 'dry-run') return { mode, indexesToCreate: labels, documentFingerprint: before.sha256, writesPerformed: false };

    // Recheck immediately before DDL. No migration, backfill or replacement path.
    await topology(connection);
    await backupInventory(db, manifest);
    await identityPreflight({ db });
    const current = await preflight(db);
    await identityPreflight({ db });
    await uniqueness(db, current.names);
    const currentFingerprint = await fingerprint(db);
    const currentIndexes = await physicalInventory(db);
    const serialize = (value) => mongoose.mongo.BSON.EJSON.stringify(value, { relaxed: false });
    if (current.classification.state !== 'complete' || serialize(current.indexPlan.create) !== serialize(plan)
        || currentFingerprint.sha256 !== before.sha256
        || serialize([...currentIndexes]) !== serialize([...indexesBefore])) {
        reject('Database state changed before index preparation; inspect read-only.');
    }
    for (const item of plan) {
        try { await db.collection(initial.names[item.model]).createIndex(item.keys, indexOptions(item)); }
        catch { reject('Additive index creation failed. Keep writers quiesced and inspect partial state read-only.'); }
    }
    const final = await preflight(db);
    if (final.classification.state !== 'complete' || final.indexPlan.create.length) reject('Full required index plan is not complete.');
    for (const verify of finalReadiness) await verify(db);
    for (const verify of readiness) await verify();
    const after = await fingerprint(db);
    if (before.sha256 !== after.sha256 || before.documentCount !== after.documentCount
        || serialize(initial.inventory.counterReadiness) !== serialize(final.inventory.counterReadiness)
        || initial.inventory.fingerprint !== final.inventory.fingerprint) {
        reject('Business state changed; keep writers quiesced and inspect read-only.');
    }
    assertOnlyPlannedIndexesAdded({ before: indexesBefore, after: await physicalInventory(db), planned: plan, names: initial.names });
    await backupInventory(db, manifest);
    return { mode, state: plan.length ? 'prepared' : 'no-op', indexesCreated: labels,
        documentFingerprint: after.sha256, businessRecordWrites: 0, ready: true };
};

const main = async (args = process.argv.slice(2), env = process.env) => {
    const uri = env.HMS_ACADEMIC_DEMO_MIGRATION_URI;
    const authorization = validateHostedServicePreparation({ uri, env, args });
    try {
        await mongoose.connect(uri, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
        const result = await runHostedServiceIndexPreparation({ connection: mongoose.connection, authorization });
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } finally { await mongoose.disconnect(); }
};
if (require.main === module) main().catch((error) => {
    process.stderr.write(error.name === 'HostedServiceIndexSafetyError' || error.name === 'AcademicDemoSafetyError'
        || error.name === 'HousingMigrationError' ? error.message + '\n'
        : 'Hosted preparation failed. Keep writers quiesced and inspect state read-only.\n');
    process.exitCode = 1;
});
module.exports = { validateHostedServicePreparation, verifyBackupInventory, verifyServiceUniqueness, runHostedServiceIndexPreparation, main };
