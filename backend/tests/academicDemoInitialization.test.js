'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
    APPROVED_ATLAS_SRV_HOST, APPROVED_REPLICA_SET, APPROVED_STANDARD_HOSTS, EMPTY_INVENTORY_SHA256,
    createAcademicDemoEmptyEvidence, validateAcademicDemoTarget, parseAcademicDemoArguments,
    parseAcademicDemoUri, verifyAcademicDemoEmptyEvidence, verifyAcademicDemoTopology
} = require('../utils/academicDemoTarget');
const {
    assertEmptyInventory, buildDryRunPlan, inspectAcademicDemoInitializationState, runAcademicDemoInitialization
} = require('../scripts/initializeAcademicDemo');

const host = APPROVED_ATLAS_SRV_HOST;
const uri = `mongodb+srv://demo-user:encoded%40password@${host}/hms_academic_demo?authSource=admin&replicaSet=${APPROVED_REPLICA_SET}&retryWrites=true&tls=true&w=majority`;
const standardUri = `mongodb://demo-user:encoded%40password@${APPROVED_STANDARD_HOSTS.join(',')}/hms_academic_demo?authSource=admin&replicaSet=${APPROVED_REPLICA_SET}&retryWrites=true&tls=true&w=majority`;

const withBackup = async (callback) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-academic-demo-'));
    try {
        const directory = path.join(root, 'backup');
        fs.mkdirSync(directory);
        const archivePath = path.join(directory, 'hms_academic_demo-20261212.archive.gz.age');
        fs.writeFileSync(archivePath, Buffer.from('encrypted synthetic archive'));
        const archiveBytes = fs.statSync(archivePath).size;
        const archiveSha = crypto.createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');
        const manifestPath = path.join(directory, 'backup-manifest.json');
        const manifest = {
            source: { atlasHost: host, database: 'hms_academic_demo' },
            archive: {
                path: archivePath, bytes: archiveBytes, sha256: archiveSha, encryption: 'age passphrase',
                mongodumpExitCode: 0, ageExitCode: 0, authenticatedDecryptionExitCode: 0, restoreTested: false,
                directoryAclOwner: 'owner', fileAclOwner: 'owner',
                aclPrincipals: ['NT AUTHORITY\\SYSTEM', 'BUILTIN\\Administrators']
            },
            baselineComparison: { currentMatchesBaseline: true }
        };
        const manifestBytes = Buffer.from(JSON.stringify(manifest));
        fs.writeFileSync(manifestPath, manifestBytes);
        const env = {
            NODE_ENV: 'test', APPLICATIONS_ENABLED: 'false', HMS_ACADEMIC_DEMO_ATLAS_HOST: host,
            HMS_ACADEMIC_DEMO_BACKUP_ROOT: root, HMS_ACADEMIC_DEMO_BACKUP_MANIFEST: manifestPath,
            HMS_ACADEMIC_DEMO_BACKUP_MANIFEST_SHA256: crypto.createHash('sha256').update(manifestBytes).digest('hex')
        };
        await callback({ env, manifestPath, archivePath });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
};

const confirmations = () => ({ ownerApprovedHost: host, target: `ACADEMIC_DEMO:hms_academic_demo:${host}`,
    emptyTarget: 'ACADEMIC_DEMO:hms_academic_demo:EMPTY', trafficDisabled: true,
    writersQuiesced: true, backup: true, emptyInventory: true });
const evidenceConfirmations = (sha256) => ({ ownerApprovedHost: host, target: `ACADEMIC_DEMO:hms_academic_demo:${host}`,
    emptyTarget: 'ACADEMIC_DEMO:hms_academic_demo:EMPTY', trafficDisabled: true, writersQuiesced: true,
    emptyInventory: true, emptyStateEvidenceMode: true, emptyEvidenceSha256: sha256 });
const targetValidator = ({ uri: targetUri, confirmations: confirmed = {}, mode }) => ({
    host, database: 'hms_academic_demo', uri: targetUri, mode, confirmations: confirmed
});

const withEmptyEvidence = (callback) => withBackup(({ env }) => {
    const evidencePath = path.join(env.HMS_ACADEMIC_DEMO_BACKUP_ROOT, 'empty-state-evidence.json');
    const parsed = parseAcademicDemoUri(standardUri);
    const output = { path: evidencePath };
    const target = { host, database: 'hms_academic_demo', replicaSet: APPROVED_REPLICA_SET, uriHosts: parsed.uriHosts };
    const generated = createAcademicDemoEmptyEvidence({ target, output, createdAt: new Date('2026-12-12T00:00:00.000Z') });
    const evidenceEnv = { ...env, HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_ROOT: env.HMS_ACADEMIC_DEMO_BACKUP_ROOT,
        HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_PATH: evidencePath,
        HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_SHA256: generated.evidenceSha256 };
    return callback({ env: evidenceEnv, evidencePath, generated });
});

test('hosted academic demo target requires exact Atlas host, database and explicit confirmations', () => withBackup(({ env }) => {
    assert.equal(validateAcademicDemoTarget({ uri, env, confirmations: confirmations(), mode: 'dry-run' }).database, 'hms_academic_demo');
    assert.equal(validateAcademicDemoTarget({ uri: standardUri, env, confirmations: confirmations(), mode: 'dry-run' }).database, 'hms_academic_demo');
    assert.deepEqual(parseAcademicDemoUri(standardUri).uriHosts, APPROVED_STANDARD_HOSTS);
    assert.throws(() => validateAcademicDemoTarget({ uri: uri.replace(host, 'other.mongodb.net'), env, confirmations: confirmations(), mode: 'dry-run' }), /approved Atlas target/);
    assert.throws(() => validateAcademicDemoTarget({ uri: uri.replace('hms_academic_demo', 'hms_demo_v2'), env, confirmations: confirmations(), mode: 'dry-run' }), /URI options must/);
    assert.throws(() => validateAcademicDemoTarget({ uri, env: { ...env, NODE_ENV: 'production' }, confirmations: confirmations(), mode: 'dry-run' }), /NODE_ENV/);
    assert.throws(() => validateAcademicDemoTarget({ uri, env, confirmations: { ...confirmations(), target: 'ACADEMIC_DEMO:hms_academic_demo' }, mode: 'dry-run' }), /exact target/);
    assert.throws(() => validateAcademicDemoTarget({ uri, env, confirmations: confirmations(), mode: 'apply' }), /separate/);
    assert.doesNotThrow(() => validateAcademicDemoTarget({ uri, env,
        confirmations: { ...confirmations(), applyAuthorized: true }, mode: 'apply' }));
    for (const unsafe of [
        standardUri.replace('tls=true&', ''),
        standardUri.replace('authSource=admin', 'authSource=other'),
        standardUri.replace('tls=true', 'tlsAllowInvalidCertificates=true'),
        standardUri + '&directConnection=true',
        standardUri.replace(APPROVED_REPLICA_SET, 'other-rs'),
        standardUri.replace(APPROVED_STANDARD_HOSTS[0] + ',', ''),
        standardUri.replace(APPROVED_STANDARD_HOSTS[0], 'ac-unapproved.mongodb.net:27017'),
        standardUri.replace('/hms_academic_demo?', ',extra.mongodb.net:27017/hms_academic_demo?')
    ]) assert.throws(() => validateAcademicDemoTarget({ uri: unsafe, env, confirmations: confirmations(), mode: 'dry-run' }));
}));

test('backup manifest and encrypted archive are bound to target and checksums', () => withBackup(({ env, manifestPath }) => {
    assert.doesNotThrow(() => validateAcademicDemoTarget({ uri, env, confirmations: confirmations(), mode: 'dry-run' }));
    const badEnv = { ...env, HMS_ACADEMIC_DEMO_BACKUP_MANIFEST_SHA256: '0'.repeat(64) };
    assert.throws(() => validateAcademicDemoTarget({ uri, env: badEnv, confirmations: confirmations(), mode: 'dry-run' }), /manifest SHA-256/);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.source.database = 'other_database';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const changedBytes = fs.readFileSync(manifestPath);
    const changedEnv = { ...env, HMS_ACADEMIC_DEMO_BACKUP_MANIFEST_SHA256: crypto.createHash('sha256').update(changedBytes).digest('hex') };
    assert.throws(() => validateAcademicDemoTarget({ uri, env: changedEnv, confirmations: confirmations(), mode: 'dry-run' }), /does not prove/);
}));

test('empty-state evidence is distinct from backup evidence and bound to its target, inventory, and checksum', () => withBackup(({ env }) => {
    const evidenceRoot = env.HMS_ACADEMIC_DEMO_BACKUP_ROOT;
    const evidencePath = path.join(evidenceRoot, 'empty-state-evidence.json');
    const evidenceEnv = { ...env, HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_ROOT: evidenceRoot,
        HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_PATH: evidencePath };
    assert.throws(() => validateAcademicDemoTarget({ uri: standardUri, env: evidenceEnv,
        confirmations: confirmations(), mode: 'empty-evidence' }), /read-only mode/);
    const noBackupConfirmations = { ...confirmations(), backup: false };
    const target = validateAcademicDemoTarget({ uri: standardUri, env: evidenceEnv,
        confirmations: noBackupConfirmations, mode: 'empty-evidence' });
    const generated = createAcademicDemoEmptyEvidence({ target, output: { path: evidencePath },
        createdAt: new Date('2026-12-12T00:00:00.000Z') });
    assert.equal(generated.evidence.isBackup, false);
    assert.equal(generated.evidence.inventorySha256, EMPTY_INVENTORY_SHA256);
    const verifiedEnv = { ...evidenceEnv, HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_SHA256: generated.evidenceSha256 };
    const confirmed = evidenceConfirmations(generated.evidenceSha256);
    assert.equal(validateAcademicDemoTarget({ uri: standardUri, env: verifiedEnv,
        confirmations: confirmed, mode: 'dry-run' }).emptyEvidence.sha256, generated.evidenceSha256);
    assert.throws(() => validateAcademicDemoTarget({ uri: standardUri, env: verifiedEnv,
        confirmations: { ...confirmed, backup: true }, mode: 'dry-run' }), /must not be represented as backup/);
    assert.throws(() => validateAcademicDemoTarget({ uri: standardUri, env: verifiedEnv,
        confirmations: confirmed, mode: 'apply' }), /separate/);
    assert.doesNotThrow(() => validateAcademicDemoTarget({ uri: standardUri, env: verifiedEnv,
        confirmations: { ...confirmed, emptyStateInitializationAuthorized: true }, mode: 'apply' }));
    assert.throws(() => createAcademicDemoEmptyEvidence({ target, output: { path: evidencePath } }), /could not be written/);

    const modified = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
    modified.inventory.documents = 1;
    fs.writeFileSync(evidencePath, JSON.stringify(modified));
    const changedHash = crypto.createHash('sha256').update(fs.readFileSync(evidencePath)).digest('hex');
    const changedEnv = { ...verifiedEnv, HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_SHA256: changedHash };
    assert.throws(() => verifyAcademicDemoEmptyEvidence({ uri: standardUri, env: changedEnv,
        confirmations: evidenceConfirmations(changedHash) }), /does not prove/);
}));

test('CLI parser requires a named mode and records exact host confirmations', () => {
    assert.deepEqual(parseAcademicDemoArguments(['--mode=dry-run', `--owner-approved-atlas-host=${host}`,
        `--confirm-target=ACADEMIC_DEMO:hms_academic_demo:${host}`, '--application-traffic-disabled-confirmed',
        '--confirm-empty=ACADEMIC_DEMO:hms_academic_demo:EMPTY', '--all-writers-quiesced-confirmed',
        '--verified-backup-confirmed', '--empty-inventory-confirmed']), {
        mode: 'dry-run', confirmations: {
            ownerApprovedHost: host, target: `ACADEMIC_DEMO:hms_academic_demo:${host}`,
            emptyTarget: 'ACADEMIC_DEMO:hms_academic_demo:EMPTY', trafficDisabled: true,
            writersQuiesced: true, backup: true, emptyInventory: true
        }
    });
    assert.throws(() => parseAcademicDemoArguments(['--mode=apply', '--unexpected']), /Unknown/);
    assert.deepEqual(parseAcademicDemoArguments(['--mode=apply', '--empty-state-evidence-mode',
        '--confirm-empty-evidence=' + 'a'.repeat(64), '--empty-state-initialization-authorized-confirmed']).confirmations,
    { emptyStateEvidenceMode: true, emptyEvidenceSha256: 'a'.repeat(64), emptyStateInitializationAuthorized: true });
});

test('dry run is read-only and plans only required initialization phases', async () => {
    const writes = [];
    const db = {
        listCollections: () => ({ toArray: async () => [] }),
        collection: () => ({ countDocuments: async () => { writes.push('count'); return 0; } })
    };
    const result = await runAcademicDemoInitialization({ connection: { db }, target: { mode: 'dry-run', uri, host },
        topologyVerifier: async () => true, targetValidator });
    assert.equal(result.writesPerformed, false);
    assert.equal(result.phase, 'empty');
    assert.equal(result.planned.counters.length, 2);
    assert.equal(result.planned.indexes.applicationRequired, 35);
    assert.ok(result.planned.indexes.additionalCanonicalIdentity.length > 0);
    assert.equal(writes.length, 0);
    assert.equal(buildDryRunPlan().planned.hostel.code, 'H01');
    await assertEmptyInventory(db);
});

test('dry run rejects any existing collection without attempting writes', async () => {
    const db = { listCollections: () => ({ toArray: async () => [{ name: 'students' }] }),
        collection: () => ({ countDocuments: async () => 1 }) };
    await assert.rejects(assertEmptyInventory(db), /no existing collections or records/);
});

test('empty-state evidence generation is read-only and apply rechecks topology and inventory before mutation', async () => withBackup(async ({ env }) => {
    const evidencePath = path.join(env.HMS_ACADEMIC_DEMO_BACKUP_ROOT, 'empty-state-evidence.json');
    const evidenceEnv = { ...env, HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_ROOT: env.HMS_ACADEMIC_DEMO_BACKUP_ROOT,
        HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_PATH: evidencePath };
    const emptyDb = { listCollections: () => ({ toArray: async () => [] }) };
    const checkCalls = [];
    const verifier = async () => { checkCalls.push('topology'); return true; };
    const evidenceArgs = { uri: standardUri, env: evidenceEnv, host,
        confirmations: { ...confirmations(), backup: false }, mode: 'empty-evidence' };
    const evidenceRun = await runAcademicDemoInitialization({ connection: { db: emptyDb }, target: evidenceArgs,
        env: evidenceEnv, topologyVerifier: verifier });
    assert.equal(evidenceRun.databaseWritesPerformed, false);
    assert.equal(evidenceRun.evidenceFileWritten, true);
    assert.equal(evidenceRun.isBackup, false);
    assert.equal(fs.existsSync(evidencePath), true);
    const evidenceSha256 = crypto.createHash('sha256').update(fs.readFileSync(evidencePath)).digest('hex');
    assert.equal(evidenceRun.evidenceSha256, evidenceSha256);

    const envWithEvidence = { ...evidenceEnv, HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_SHA256: evidenceSha256 };
    const dryConfirmations = evidenceConfirmations(evidenceSha256);
    const dryRun = await runAcademicDemoInitialization({ connection: { db: emptyDb },
        target: { uri: standardUri, host, mode: 'dry-run', confirmations: dryConfirmations }, env: envWithEvidence,
        topologyVerifier: verifier });
    assert.equal(dryRun.writesPerformed, false);
    assert.equal(dryRun.evidenceType, 'empty-state-initialization-evidence');

    checkCalls.length = 0;
    const calls = [];
    const applyTarget = { uri: standardUri, host, mode: 'apply', confirmations: { ...dryConfirmations,
        emptyStateInitializationAuthorized: true } };
    const result = await runAcademicDemoInitialization({ connection: { db: emptyDb }, target: applyTarget, env: envWithEvidence,
        topologyVerifier: verifier,
        identityRunner: async () => { calls.push('first mutation'); assert.equal(checkCalls.length, 2); return { state: 'applied-and-verified' }; },
        counterInitializer: async () => ({ counters: [] }), housingRunner: async () => ({ state: 'applied' }), readiness: [] });
    assert.equal(result.state, 'initialized-and-ready');
    assert.deepEqual(calls, ['first mutation']);
    assert.deepEqual(checkCalls, ['topology', 'topology']);
}));

test('empty-state authorization rejects partial initialization and does not resume it', async () => withEmptyEvidence(async ({ env, generated }) => {
    const calls = [];
    const db = { listCollections: () => ({ toArray: async () => [{ name: 'users' }] }),
        collection: () => ({ countDocuments: async () => 1 }) };
    await assert.rejects(runAcademicDemoInitialization({ connection: { db },
        target: { uri: standardUri, host, mode: 'apply', confirmations: { ...evidenceConfirmations(generated.evidenceSha256),
            emptyStateInitializationAuthorized: true } }, env, topologyVerifier: async () => true,
        identityRunner: async () => calls.push('identity') }), /no existing collections or records/);
    assert.deepEqual(calls, []);
}));

test('empty-state apply stops if the inventory changes after initial inspection', async () => withEmptyEvidence(async ({ env, generated }) => {
    let inventoryRead = 0;
    const db = { listCollections: () => ({ toArray: async () => {
        inventoryRead += 1;
        return inventoryRead === 1 ? [] : [{ name: 'users' }];
    } }), collection: () => ({ countDocuments: async () => 1 }) };
    const mutations = [];
    await assert.rejects(runAcademicDemoInitialization({ connection: { db }, env,
        target: { uri: standardUri, host, mode: 'apply', confirmations: { ...evidenceConfirmations(generated.evidenceSha256),
            emptyStateInitializationAuthorized: true } }, topologyVerifier: async () => true,
        identityRunner: async () => mutations.push('identity') }), /no existing collections or records/);
    assert.equal(inventoryRead, 2);
    assert.deepEqual(mutations, []);
}));

test('phase inspection rejects unknown persisted collections and incomplete metadata', async () => {
    const unknown = { listCollections: () => ({ toArray: async () => [{ name: 'unexpected_collection' }] }),
        collection: () => ({ countDocuments: async () => 0, find: () => ({ toArray: async () => [] }) }) };
    await assert.rejects(inspectAcademicDemoInitializationState(unknown), /Unexpected collection/);
    const incomplete = { listCollections: () => ({ toArray: async () => [{ name: 'identitymigrationmetadata' }] }),
        collection: () => ({ countDocuments: async () => 0, find: () => ({ toArray: async () => [] }) }) };
    await assert.rejects(inspectAcademicDemoInitializationState(incomplete), /identity state is incomplete/);
});

test('Atlas topology guard requires writable replica-set capability and transaction support', async () => {
    const commands = [];
    const connection = {
        name: 'hms_academic_demo', client: {
            options: { tls: true, replicaSet: APPROVED_REPLICA_SET, credentials: { source: 'admin' }, directConnection: false },
            topology: { description: { type: 'ReplicaSetWithPrimary', servers: new Map(APPROVED_STANDARD_HOSTS.map((address) => [address, {}])) } }
        },
        db: { databaseName: 'hms_academic_demo', admin: () => ({ command: async (command) => { commands.push(command); return { setName: APPROVED_REPLICA_SET, isWritablePrimary: true }; } }),
            collection: () => ({ findOne: async () => null }) },
        startSession: async () => ({ withTransaction: async (work) => work(), endSession: async () => {} })
    };
    assert.equal(await verifyAcademicDemoTopology(connection), true);
    assert.equal(commands.length, 1);
    await assert.rejects(verifyAcademicDemoTopology({ ...connection, client: { topology: { description: { type: 'Single' } } } }), /Atlas replica-set name/);
    const wrongSet = { ...connection, db: { ...connection.db, admin: () => ({ command: async () => ({ setName: 'wrong', isWritablePrimary: true }) }) } };
    await assert.rejects(verifyAcademicDemoTopology(wrongSet), /approved target/);
    const invalidTls = { ...connection, client: { ...connection.client, options: { ...connection.client.options, tlsAllowInvalidCertificates: true } } };
    await assert.rejects(verifyAcademicDemoTopology(invalidTls), /approved target/);
    const extraNode = { ...connection, client: { ...connection.client, topology: { description: {
        type: 'ReplicaSetWithPrimary', servers: new Map([...APPROVED_STANDARD_HOSTS, 'extra.mongodb.net:27017'].map((address) => [address, {}]))
    } } } };
    await assert.rejects(verifyAcademicDemoTopology(extraNode), /approved target/);
});

test('apply stops immediately when identity bootstrap fails and does not start later phases', async () => {
    const db = { listCollections: () => ({ toArray: async () => [] }) };
    const calls = [];
    await assert.rejects(runAcademicDemoInitialization({ connection: { db }, target: { mode: 'apply', uri, host },
        topologyVerifier: async () => true, targetValidator,
        identityRunner: async () => { calls.push('identity'); throw new Error('injected identity failure'); },
        counterInitializer: async () => calls.push('counters'),
        housingRunner: async () => calls.push('housing'), readiness: [] }), /injected identity failure/);
    assert.deepEqual(calls, ['identity']);
});

test('apply delegates identity, counters and housing in order before readiness', async () => {
    const db = { listCollections: () => ({ toArray: async () => [] }) };
    const calls = [];
    const result = await runAcademicDemoInitialization({ connection: { db }, target: { mode: 'apply', uri, host },
        topologyVerifier: async () => true, targetValidator,
        identityRunner: async () => { calls.push('identity'); return { state: 'applied-and-verified' }; },
        counterInitializer: async () => { calls.push('counters'); return { counters: [] }; },
        housingRunner: async () => { calls.push('housing'); return { state: 'applied' }; },
        readiness: [async () => calls.push('readiness')] });
    assert.deepEqual(calls, ['identity', 'counters', 'housing', 'readiness']);
    assert.equal(result.state, 'initialized-and-ready');
    assert.equal(result.target, 'hms_academic_demo');
});
