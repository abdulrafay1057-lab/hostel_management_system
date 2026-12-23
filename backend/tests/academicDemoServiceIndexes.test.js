'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { APPROVED_ATLAS_SRV_HOST: host, APPROVED_REPLICA_SET: set, APPROVED_STANDARD_HOSTS } = require('../utils/academicDemoTarget');
const { COMPLETED_INDEX_SERVICE_REQUIREMENTS: serviceIndexes } = require('../scripts/migrateHousing');
const { atStage, validateHostedServicePreparation, verifyBackupInventory, runHostedServiceIndexPreparation } =
    require('../scripts/prepareAcademicDemoServiceIndexes');

const uri = `mongodb://test:synthetic@${APPROVED_STANDARD_HOSTS.join(',')}/hms_academic_demo?authSource=admin&replicaSet=${set}&retryWrites=true&tls=true&w=majority`;
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const args = ['dry-run', '--confirm-target=ACADEMIC_DEMO_SERVICE_INDEXES:hms_academic_demo',
    '--application-traffic-disabled-confirmed', '--all-writers-quiesced-confirmed', '--verified-backup-confirmed'];

test('hosted service authorization requires exact target, fresh encrypted backup and explicit confirmations', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-service-guard-'));
    try {
        const archive = Buffer.from('synthetic encrypted archive');
        const archivePath = path.join(root, 'hms_academic_demo-test.archive.gz.age');
        fs.writeFileSync(archivePath, archive);
        const baseline = [];
        const manifest = { createdAtUtc: new Date().toISOString(), source: { atlasHost: host, database: 'hms_academic_demo', replicaSet: set },
            baselineComparison: { currentMatchesBaseline: true, beforeInventorySha256: hash(JSON.stringify(baseline)),
                afterInventorySha256: hash(JSON.stringify(baseline)), collectionFingerprints: baseline },
            archive: { path: archivePath, bytes: archive.length, sha256: hash(archive), encryption: 'age passphrase',
                mongodumpExitCode: 0, ageExitCode: 0, authenticatedDecryptionExitCode: 0, restoreTested: false,
                directoryAclOwner: 'owner', fileAclOwner: 'owner', aclPrincipals: ['NT AUTHORITY\\SYSTEM', 'BUILTIN\\Administrators'] } };
        const manifestPath = path.join(root, 'backup-manifest.json');
        const bytes = Buffer.from(JSON.stringify(manifest));
        fs.writeFileSync(manifestPath, bytes);
        const env = { NODE_ENV: 'test', APPLICATIONS_ENABLED: 'false', HMS_ACADEMIC_DEMO_ATLAS_HOST: host,
            HMS_ACADEMIC_DEMO_BACKUP_ROOT: root, HMS_ACADEMIC_DEMO_BACKUP_MANIFEST: manifestPath,
            HMS_ACADEMIC_DEMO_BACKUP_MANIFEST_SHA256: hash(bytes) };
        const validate = (overrides = {}) => validateHostedServicePreparation({ uri, env, args, ...overrides });
        assert.equal(validate().mode, 'dry-run');
        assert.throws(() => validate({ uri: uri.replace('hms_academic_demo?', 'other?') }));
        assert.throws(() => validate({ env: { ...env, APPLICATIONS_ENABLED: 'true' } }));
        assert.throws(() => validate({ args: args.filter((arg) => !arg.includes('quiesced')) }));
        assert.throws(() => validate({ args: ['apply', ...args.slice(1)] }));
        assert.equal(validate({ args: ['apply', ...args.slice(1), '--completed-state-index-preparation-confirmed'] }).mode, 'apply');
        assert.throws(() => validate({ now: Date.now() + 25 * 3600000 }));
        fs.writeFileSync(archivePath, 'changed');
        assert.throws(() => validate());
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('backup comparison rejects unexpected namespaces and changed documents', async () => {
    const db = { listCollections: () => ({ toArray: async () => [{ name: 'unexpected' }] }),
        collection: () => ({ find: () => ({ sort: async function* () {} }) }) };
    const baseline = [];
    await assert.rejects(verifyBackupInventory(db, { baselineComparison: {
        collectionFingerprints: baseline, beforeInventorySha256: hash(JSON.stringify(baseline))
    } }), /Unexpected collection/);
    const document = { _id: 'synthetic', value: 1 };
    const bson = require('mongoose').mongo.BSON;
    const entries = [{ name: 'users', count: 1, sha256: hash(bson.serialize(document)) }];
    const manifest = { baselineComparison: { collectionFingerprints: entries,
        beforeInventorySha256: hash(JSON.stringify(entries)) } };
    const inventoryDb = { listCollections: () => ({ toArray: async () => [{ name: 'users' }] }),
        collection: () => ({ find: () => ({ sort: async function* () { yield document; } }) }) };
    await verifyBackupInventory(inventoryDb, manifest);
    document.value = 2;
    await assert.rejects(verifyBackupInventory(inventoryDb, manifest), /Document inventory differs/);
});

const harness = (mode, create = serviceIndexes) => {
    const writes = [];
    const names = { HostelService: 'hostelservices', ServiceRequest: 'servicerequests' };
    const db = { collection: (name) => ({ createIndex: async (keys, options) => writes.push({ name, keys, options }) }) };
    let remaining = [...create];
    const deps = { connection: { db }, authorization: { mode, manifest: {} },
        topology: async () => {}, backupInventory: async () => {}, identityPreflight: async () => {},
        uniqueness: async () => {}, readiness: [], finalReadiness: [],
        preflight: async () => ({ classification: { state: 'complete' }, indexPlan: { create: [...remaining] },
            names, inventory: { counterReadiness: {}, fingerprint: 'same' } }),
        fingerprint: async () => ({ sha256: 'same', documentCount: 1 }),
        physicalInventory: async () => new Map() };
    return { deps, writes, setRemaining: (value) => { remaining = value; } };
};

test('dry-run performs no index writes and rejects unrelated work', async () => {
    const { deps, writes } = harness('dry-run');
    const plan = await runHostedServiceIndexPreparation(deps);
    assert.equal(plan.indexesToCreate.length, 4);
    assert.equal(plan.writesPerformed, false);
    assert.deepEqual(writes, []);
    const invalid = harness('dry-run', [{ model: 'User', keys: { email: 1 } }]);
    await assert.rejects(runHostedServiceIndexPreparation(invalid.deps), /Only the four/);
    assert.deepEqual(invalid.writes, []);
});

test('stage diagnostics redact errors and preserve only approved categories and codes', async () => {
    const sensitive = 'mongodb://private:secret@example.invalid/data';
    await assert.rejects(atStage('connection', async () => {
        throw Object.assign(new Error(sensitive), { name: 'MongoServerError', code: 18 });
    }), (error) => {
        assert.deepEqual(error.diagnostic, { stage: 'connection', category: 'authentication', code: 18 });
        assert.doesNotMatch(JSON.stringify(error), /private|secret|example/);
        return true;
    });
    await assert.rejects(atStage('housing', async () => {
        throw Object.assign(new Error('Canonical housing is partial or inconsistent: exactly one active H01 hostel is required.'),
            { name: 'HousingMigrationError' });
    }), (error) => error.diagnostic.category === 'active-h01-required');
    await assert.rejects(atStage('backup-inventory', async () => {
        throw Object.assign(new Error('Document inventory differs from the verified backup'), { name: 'HostedServiceIndexSafetyError' });
    }), (error) => error.diagnostic.category === 'backup-documents-changed');
});

test('readiness failures identify the failing stage before any write', async () => {
    const { deps, writes } = harness('dry-run');
    deps.readiness = [async () => true, async () => true, async () => {
        throw Object.assign(new Error('private document details'), { name: 'DatabaseReadinessError' });
    }];
    await assert.rejects(runHostedServiceIndexPreparation(deps), (error) =>
        error.diagnostic.stage === 'housing' && error.diagnostic.category === 'readiness-rejected');
    assert.deepEqual(writes, []);
});

test('apply fails closed on partial DDL failure and never replaces indexes', async () => {
    const { deps } = harness('apply');
    let calls = 0;
    deps.connection.db.collection = () => ({ createIndex: async () => { if (++calls === 2) throw Error('failure'); } });
    await assert.rejects(runHostedServiceIndexPreparation(deps), (error) =>
        error.name === 'HostedServiceStageError' && error.diagnostic.stage === 'index-creation');
    assert.equal(calls, 2);
});
