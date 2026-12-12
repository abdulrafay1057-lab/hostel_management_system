'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATABASE = 'hms_academic_demo';
const label = 'ACADEMIC_DEMO';
const APPROVED_ATLAS_SRV_HOST = 'qau-hms-cluster.jymgmam.mongodb.net';
const APPROVED_REPLICA_SET = 'atlas-12trs6-shard-0';
const APPROVED_STANDARD_HOSTS = Object.freeze([
    'ac-pxrlltj-shard-00-00.jymgmam.mongodb.net:27017',
    'ac-pxrlltj-shard-00-01.jymgmam.mongodb.net:27017',
    'ac-pxrlltj-shard-00-02.jymgmam.mongodb.net:27017'
].sort());
const EMPTY_INVENTORY = Object.freeze({ collections: [], documents: 0 });
const EMPTY_INVENTORY_SHA256 = crypto.createHash('sha256').update(JSON.stringify(EMPTY_INVENTORY)).digest('hex');
const fail = (message) => { throw Object.assign(new Error(message), { name: 'AcademicDemoSafetyError' }); };

const parseAcademicDemoUri = (uri) => {
    const match = /^(mongodb(?:\+srv)?:\/\/)([^/?#]+)(\/[^?#]*)(\?[^#]+)$/.exec(uri || '');
    if (!match) fail('The academic-demo URI is malformed or missing its database/options.');
    const [, scheme, authority, suffixPath, suffixQuery] = match;
    const authSeparator = authority.lastIndexOf('@');
    if (authSeparator < 1 || !authority.slice(0, authSeparator).includes(':')) fail('An authenticated Atlas database URI is required.');
    const credentialParts = authority.slice(0, authSeparator).split(':');
    if (credentialParts.length !== 2 || !credentialParts[0] || !credentialParts[1]
        || credentialParts.some((part) => /[@/?#]/.test(part))) fail('The Atlas URI credentials must be nonempty and URI-encoded.');
    try { credentialParts.forEach((part) => decodeURIComponent(part)); }
    catch { fail('The Atlas URI credentials contain invalid percent encoding.'); }
    const hostsPart = authority.slice(authSeparator + 1);
    const protocol = scheme.startsWith('mongodb+srv:') ? 'mongodb+srv:' : 'mongodb:';
    let parsed;
    try { parsed = new URL(`${protocol}//user:password@placeholder${suffixPath}${suffixQuery}`); }
    catch { fail('The academic-demo URI is malformed.'); }
    const entries = [...parsed.searchParams.entries()];
    const options = new Map(entries);
    const expectedOptions = new Map([
        ['authSource', 'admin'], ['replicaSet', APPROVED_REPLICA_SET], ['retryWrites', 'true'], ['tls', 'true'], ['w', 'majority']
    ]);
    if (entries.length !== expectedOptions.size || options.size !== expectedOptions.size
        || [...expectedOptions].some(([key, value]) => options.get(key) !== value)
        || parsed.pathname !== `/${DATABASE}` || parsed.hash) {
        fail('URI options must exactly specify authSource=admin, the approved replica set, retryWrites=true, tls=true, and w=majority.');
    }
    let uriHosts;
    if (protocol === 'mongodb+srv:') {
        if (hostsPart !== APPROVED_ATLAS_SRV_HOST) fail('The SRV hostname does not match the independently approved Atlas target.');
        uriHosts = [APPROVED_ATLAS_SRV_HOST];
    } else {
        uriHosts = hostsPart.split(',').map((host) => host.toLowerCase()).sort();
        if (uriHosts.length !== APPROVED_STANDARD_HOSTS.length
            || uriHosts.some((host, index) => host !== APPROVED_STANDARD_HOSTS[index])) {
            fail('The standard MongoDB URI must contain exactly the three approved Atlas hosts and port 27017.');
        }
    }
    return Object.freeze({ protocol, uriHosts: Object.freeze(uriHosts), database: parsed.pathname.slice(1), options });
};

const validateAcademicDemoTarget = ({ uri, env = process.env, confirmations = {}, mode } = {}) => {
    if (!['empty-evidence', 'dry-run', 'apply'].includes(mode)) fail('Select an explicit academic-demo evidence, dry-run, or apply mode.');
    if (env.NODE_ENV !== 'test' || env.APPLICATIONS_ENABLED !== 'false') {
        fail('Hosted academic-demo preparation requires NODE_ENV=test and APPLICATIONS_ENABLED=false.');
    }
    const approvedHost = env.HMS_ACADEMIC_DEMO_ATLAS_HOST;
    if (approvedHost !== APPROVED_ATLAS_SRV_HOST) fail('Set the independently approved exact Atlas hostname in HMS_ACADEMIC_DEMO_ATLAS_HOST.');
    if (confirmations.ownerApprovedHost !== approvedHost) fail('Repeat the independently approved hostname with --owner-approved-atlas-host=<exact-host>.');
    if (typeof uri !== 'string' || !uri || uri !== uri.trim()) fail('Supply the explicit URI through HMS_ACADEMIC_DEMO_MIGRATION_URI.');
    const parsed = parseAcademicDemoUri(uri);
    if (parsed.database !== DATABASE) fail('The URI database must exactly match hms_academic_demo.');
    const expected = `${label}:${DATABASE}:${approvedHost}`;
    if (confirmations.target !== expected) fail(`Repeat the exact target with --confirm-target=${expected}.`);
    if (confirmations.emptyTarget !== `${label}:${DATABASE}:EMPTY`) {
        fail(`Confirm the exact empty target with --confirm-empty=${label}:${DATABASE}:EMPTY.`);
    }
    const emptyStateEvidenceMode = confirmations.emptyStateEvidenceMode === true;
    if (confirmations.trafficDisabled !== true || confirmations.writersQuiesced !== true || confirmations.emptyInventory !== true) {
        fail('Require explicit disabled-traffic, quiesced-writer, and empty-inventory confirmations.');
    }
    let backup = null;
    let emptyEvidence = null;
    if (mode === 'empty-evidence') {
        if (emptyStateEvidenceMode || confirmations.backup === true) fail('Evidence generation is a distinct read-only mode and cannot claim backup evidence.');
        resolveEmptyEvidenceOutput({ env });
    } else if (emptyStateEvidenceMode) {
        if (confirmations.backup === true) fail('Empty-state evidence must not be represented as backup evidence.');
        emptyEvidence = verifyAcademicDemoEmptyEvidence({ uri, env, confirmations });
    } else {
        if (confirmations.backup !== true) fail('Normal hosted initialization requires explicit verified-backup confirmation.');
        backup = verifyAcademicDemoBackup({ uri, env });
    }
    if (mode === 'apply' && emptyStateEvidenceMode && confirmations.emptyStateInitializationAuthorized !== true) {
        fail('Empty-state apply requires the separate --empty-state-initialization-authorized-confirmed authorization.');
    }
    if (mode === 'apply' && !emptyStateEvidenceMode && confirmations.applyAuthorized !== true) {
        fail('Apply requires the separate --apply-authorized-confirmed authorization.');
    }
    return Object.freeze({ name: 'academic_demo', label, database: DATABASE, host: approvedHost,
        replicaSet: APPROVED_REPLICA_SET, uriHosts: parsed.uriHosts, uri, mode, backup, emptyEvidence,
        emptyStateEvidenceMode,
        confirmations: Object.freeze({ ...confirmations }) });
};

const resolveEmptyEvidenceOutput = ({ env = process.env, fileSystem = fs } = {}) => {
    const rootPath = env.HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_ROOT;
    const evidencePath = env.HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_PATH;
    if (!rootPath || !evidencePath) fail('Set the restricted empty-evidence directory and output path.');
    try {
        const root = fileSystem.realpathSync(path.resolve(rootPath));
        const output = path.resolve(evidencePath);
        const repositoryRoot = path.resolve(__dirname, '..', '..');
        const repositoryRelative = path.relative(repositoryRoot, root);
        if (!repositoryRelative.startsWith('..') && !path.isAbsolute(repositoryRelative)) {
            fail('Empty-state evidence must be stored outside the Git repository.');
        }
        if (path.dirname(output) !== root || path.basename(output) !== 'empty-state-evidence.json'
            || fileSystem.existsSync(output)) fail('Empty-state evidence must be a new empty-state-evidence.json inside its restricted directory.');
        return Object.freeze({ root, path: output });
    } catch (error) {
        if (error?.name === 'AcademicDemoSafetyError') throw error;
        fail('The restricted empty-evidence directory could not be verified.');
    }
};

const createAcademicDemoEmptyEvidence = ({ target, output, createdAt = new Date(), fileSystem = fs } = {}) => {
    if (!target || !output || target.database !== DATABASE || target.host !== APPROVED_ATLAS_SRV_HOST
        || target.replicaSet !== APPROVED_REPLICA_SET || !Array.isArray(target.uriHosts)) {
        fail('Verified target identity is required to create empty-state evidence.');
    }
    const evidence = Object.freeze({
        evidenceType: 'empty-state-initialization-evidence',
        isBackup: false,
        restoreTested: false,
        createdAtUtc: createdAt.toISOString(),
        target: Object.freeze({ atlasHost: target.host, database: target.database, replicaSet: target.replicaSet,
            uriHosts: target.uriHosts, tlsValidated: true, writablePrimary: true, transactionSupported: true }),
        inventory: EMPTY_INVENTORY,
        inventorySha256: EMPTY_INVENTORY_SHA256,
        confirmations: Object.freeze({ exactTarget: true, applicationTrafficDisabled: true, writersQuiesced: true })
    });
    try {
        fileSystem.writeFileSync(output.path, `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
        const evidenceSha256 = crypto.createHash('sha256').update(fileSystem.readFileSync(output.path)).digest('hex');
        return Object.freeze({ evidencePath: output.path, evidenceSha256, evidence });
    } catch {
        fail('Empty-state evidence could not be written without overwriting an existing file.');
    }
};

const verifyAcademicDemoEmptyEvidence = ({ uri, env = process.env, confirmations = {}, fileSystem = fs } = {}) => {
    const evidencePath = env.HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_PATH;
    const rootPath = env.HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_ROOT;
    const expectedHash = env.HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_SHA256;
    if (!evidencePath || !rootPath || !/^[a-f\d]{64}$/i.test(expectedHash || '')
        || confirmations.emptyEvidenceSha256 !== expectedHash.toLowerCase()) {
        fail('Empty-state evidence requires its exact SHA-256 in the environment and CLI confirmation.');
    }
    try {
        const root = fileSystem.realpathSync(path.resolve(rootPath));
        const resolved = fileSystem.realpathSync(path.resolve(evidencePath));
        if (path.dirname(resolved) !== root || path.basename(resolved) !== 'empty-state-evidence.json') {
            fail('Empty-state evidence must be in the configured restricted evidence directory.');
        }
        const bytes = fileSystem.readFileSync(resolved);
        const actualHash = crypto.createHash('sha256').update(bytes).digest('hex');
        if (actualHash !== expectedHash.toLowerCase()) fail('Empty-state evidence SHA-256 does not match.');
        const evidence = JSON.parse(bytes.toString('utf8'));
        const parsed = parseAcademicDemoUri(uri);
        const target = evidence?.target;
        if (evidence?.evidenceType !== 'empty-state-initialization-evidence' || evidence?.isBackup !== false
            || evidence?.restoreTested !== false || !Number.isFinite(Date.parse(evidence?.createdAtUtc || ''))
            || target?.atlasHost !== APPROVED_ATLAS_SRV_HOST || target?.database !== DATABASE
            || target?.replicaSet !== APPROVED_REPLICA_SET || !Array.isArray(target?.uriHosts)
            || JSON.stringify([...target.uriHosts].sort()) !== JSON.stringify([...parsed.uriHosts].sort())
            || target?.tlsValidated !== true || target?.writablePrimary !== true || target?.transactionSupported !== true
            || JSON.stringify(evidence?.inventory) !== JSON.stringify(EMPTY_INVENTORY)
            || evidence?.inventorySha256 !== EMPTY_INVENTORY_SHA256
            || evidence?.confirmations?.exactTarget !== true || evidence?.confirmations?.applicationTrafficDisabled !== true
            || evidence?.confirmations?.writersQuiesced !== true) {
            fail('Empty-state evidence does not prove the exact approved empty Atlas target and verified topology.');
        }
        return Object.freeze({ path: resolved, sha256: actualHash, createdAtUtc: evidence.createdAtUtc,
            inventorySha256: evidence.inventorySha256 });
    } catch (error) {
        if (error?.name === 'AcademicDemoSafetyError') throw error;
        fail('Empty-state evidence could not be verified.');
    }
};

const verifyAcademicDemoBackup = ({ uri, env = process.env, fileSystem = fs } = {}) => {
    const manifestPath = env.HMS_ACADEMIC_DEMO_BACKUP_MANIFEST;
    const expectedHash = env.HMS_ACADEMIC_DEMO_BACKUP_MANIFEST_SHA256;
    const backupRoot = env.HMS_ACADEMIC_DEMO_BACKUP_ROOT;
    if (!manifestPath || !backupRoot || !/^[a-f\d]{64}$/i.test(expectedHash || '')) {
        fail('A verified academic-demo backup manifest, SHA-256, and restricted backup root are required.');
    }
    try {
        const root = fileSystem.realpathSync(path.resolve(backupRoot));
        const manifestResolved = fileSystem.realpathSync(path.resolve(manifestPath));
        const relative = path.relative(root, manifestResolved);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || path.basename(manifestResolved) !== 'backup-manifest.json') {
            fail('The academic-demo backup manifest must be inside the approved restricted backup root.');
        }
        const bytes = fileSystem.readFileSync(manifestResolved);
        if (crypto.createHash('sha256').update(bytes).digest('hex') !== expectedHash.toLowerCase()) fail('The backup manifest SHA-256 does not match.');
        const manifest = JSON.parse(bytes.toString('utf8'));
        const archive = manifest?.archive;
        const archivePath = typeof archive?.path === 'string' ? fileSystem.realpathSync(path.resolve(archive.path)) : '';
        const archiveRelative = archivePath ? path.relative(path.dirname(manifestResolved), archivePath) : '..';
        const targetHost = APPROVED_ATLAS_SRV_HOST;
        const operator = env.USERDOMAIN && env.USERNAME ? `${env.USERDOMAIN}\\${env.USERNAME}` : null;
        const principals = Array.isArray(archive?.aclPrincipals) ? archive.aclPrincipals : [];
        const allowedPrincipals = new Set(['NT AUTHORITY\\SYSTEM', 'BUILTIN\\Administrators', operator].filter(Boolean));
        if (manifest?.source?.atlasHost !== targetHost || manifest?.source?.database !== DATABASE
            || archive?.encryption !== 'age passphrase' || archive?.mongodumpExitCode !== 0 || archive?.ageExitCode !== 0
            || archive?.authenticatedDecryptionExitCode !== 0 || archive?.restoreTested !== false
            || manifest?.baselineComparison?.currentMatchesBaseline !== true
            || !archive?.directoryAclOwner || !archive?.fileAclOwner
            || !principals.includes('NT AUTHORITY\\SYSTEM') || !principals.includes('BUILTIN\\Administrators')
            || (operator && !principals.includes(operator)) || principals.some((principal) => !allowedPrincipals.has(principal))
            || !archiveRelative || archiveRelative.startsWith('..') || path.isAbsolute(archiveRelative)
            || path.dirname(archivePath) !== path.dirname(manifestResolved)
            || !path.basename(archivePath).startsWith(`${DATABASE}-`) || !path.basename(archivePath).endsWith('.archive.gz.age')) {
            fail('The backup manifest does not prove an encrypted, authenticated, target-matched academic-demo backup.');
        }
        const stat = fileSystem.statSync(archivePath);
        const actual = crypto.createHash('sha256').update(fileSystem.readFileSync(archivePath)).digest('hex');
        if (!stat.isFile() || !Number.isSafeInteger(archive.bytes) || archive.bytes <= 0 || stat.size !== archive.bytes
            || !/^[a-f\d]{64}$/i.test(archive.sha256 || '') || actual !== archive.sha256.toLowerCase()) {
            fail('The encrypted backup archive does not match the manifest size and SHA-256.');
        }
        return Object.freeze({ manifestPath: manifestResolved, archivePath, archiveBytes: stat.size, archiveSha256: actual,
            manifestSha256: expectedHash.toLowerCase() });
    } catch (error) {
        if (error?.name === 'AcademicDemoSafetyError') throw error;
        fail('The encrypted academic-demo backup could not be verified.');
    }
};

const verifyAcademicDemoTopology = async (connection) => {
    if (!connection?.db || connection.name !== DATABASE || connection.db.databaseName !== DATABASE
        || typeof connection.startSession !== 'function') fail('Connected database identity does not match hms_academic_demo.');
    let hello;
    try { hello = await connection.db.admin().command({ hello: 1 }); }
    catch { fail('Atlas topology could not be verified.'); }
    const clientOptions = connection.client?.options || {};
    const topology = connection.client?.topology?.description;
    const topologyType = topology?.type;
    const connectedHosts = topology?.servers instanceof Map
        ? [...topology.servers.keys()].map((address) => String(address).toLowerCase()).sort()
        : [];
    if (hello.isWritablePrimary !== true || hello.setName !== APPROVED_REPLICA_SET
        || topologyType !== 'ReplicaSetWithPrimary'
        || connectedHosts.length !== APPROVED_STANDARD_HOSTS.length
        || connectedHosts.some((address, index) => address !== APPROVED_STANDARD_HOSTS[index])
        || clientOptions.tls !== true || clientOptions.replicaSet !== APPROVED_REPLICA_SET
        || clientOptions.credentials?.source !== 'admin' || clientOptions.directConnection === true
        || clientOptions.tlsInsecure === true || clientOptions.tlsAllowInvalidCertificates === true
        || clientOptions.tlsAllowInvalidHostnames === true) {
        fail('Atlas replica-set name, connected host inventory, TLS validation, authentication source, or connection mode does not match the approved target.');
    }
    let session;
    try {
        session = await connection.startSession();
        await session.withTransaction(async () => {
            await connection.db.collection('users').findOne({}, { projection: { _id: 1 }, session });
        }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary' });
    } catch { fail('Atlas transaction capability verification failed; no initialization was performed.'); }
    finally { if (session) await session.endSession(); }
    return true;
};

const parseAcademicDemoArguments = (argv = []) => {
    const result = { mode: null, confirmations: {} };
    for (const arg of argv) {
        if (arg.startsWith('--mode=')) result.mode = arg.slice(7);
        else if (arg.startsWith('--owner-approved-atlas-host=')) result.confirmations.ownerApprovedHost = arg.slice(28);
        else if (arg.startsWith('--confirm-target=')) result.confirmations.target = arg.slice(17);
        else if (arg.startsWith('--confirm-empty=')) result.confirmations.emptyTarget = arg.slice(16);
        else if (arg === '--application-traffic-disabled-confirmed') result.confirmations.trafficDisabled = true;
        else if (arg === '--all-writers-quiesced-confirmed') result.confirmations.writersQuiesced = true;
        else if (arg === '--verified-backup-confirmed') result.confirmations.backup = true;
        else if (arg === '--empty-inventory-confirmed') result.confirmations.emptyInventory = true;
        else if (arg === '--apply-authorized-confirmed') result.confirmations.applyAuthorized = true;
        else if (arg === '--empty-state-evidence-mode') result.confirmations.emptyStateEvidenceMode = true;
        else if (arg.startsWith('--confirm-empty-evidence=')) result.confirmations.emptyEvidenceSha256 = arg.slice(25).toLowerCase();
        else if (arg === '--empty-state-initialization-authorized-confirmed') result.confirmations.emptyStateInitializationAuthorized = true;
        else throw Object.assign(new Error('Unknown academic-demo initialization option.'), { name: 'AcademicDemoSafetyError' });
    }
    if (!result.mode) throw Object.assign(new Error('Both --mode and explicit confirmations are required.'), { name: 'AcademicDemoSafetyError' });
    return result;
};

module.exports = {
    APPROVED_ATLAS_SRV_HOST, APPROVED_REPLICA_SET, APPROVED_STANDARD_HOSTS, DATABASE,
    EMPTY_INVENTORY, EMPTY_INVENTORY_SHA256, createAcademicDemoEmptyEvidence, parseAcademicDemoArguments,
    parseAcademicDemoUri, resolveEmptyEvidenceOutput, validateAcademicDemoTarget, verifyAcademicDemoBackup,
    verifyAcademicDemoEmptyEvidence, verifyAcademicDemoTopology
};
