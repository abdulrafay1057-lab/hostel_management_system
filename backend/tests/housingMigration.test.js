'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const { REQUIRED_INDEXES } = require('../config/indexReadiness');
const { IDENTIFIERS } = require('../utils/identifiers');
const {
    HOUSING_INDEXES,
    LEGACY_DATA_COLLECTIONS,
    ORIGINAL_INDEXES,
    COMPLETED_INDEX_AUTH_SESSION_REQUIREMENTS,
    COMPLETED_INDEX_SERVICE_REQUIREMENTS,
    MigrationSafetyError,
    assertOnlyPlannedIndexesAdded,
    classifyInventory,
    executeTransaction,
    indexOptions,
    inspectRequiredIndexPlan,
    inspectPreflight,
    prepareHousingIndexes,
    requireValidCounterState,
    runMigration,
    verifyCompletedIndexBackup,
    verifyCompletedStateIdentityReadiness,
    validateTarget,
    verifyTargetTopology,
    TARGETS
} = require('../scripts/migrateHousing');

const oid = () => new mongoose.Types.ObjectId();
const legacyInventory = (overrides = {}) => ({
    hostels: [], beds: [], allotments: [],
    rooms: [{
        _id: oid(), number: '101', hostelId: null, type: 'Double', floor: 1,
        capacity: 2, occupied: 1, unavailable: 0, status: 'Available', occupants: ['Legacy Student'], archivedAt: null
    }],
    students: [{ _id: oid(), name: 'Legacy Student', roomNumber: '101', isArchived: false, archivedAt: null }],
    counters: [
        { _id: IDENTIFIERS.payment.counterId, sequence: 1 },
        { _id: IDENTIFIERS.maintenance.counterId, sequence: 3 }
    ],
    payments: [{ transactionId: 'TX-1043' }], maintenance: [{ ticketId: 'MR-34' }],
    protectedCounts: {}, collections: new Set(), names: {}
    , ...overrides
});

const compatibleIndex = (requirement) => ({
    key: requirement.keys,
    name: `test_${requirement.model}_${Object.keys(requirement.keys).join('_')}`,
    ...(requirement.unique ? { unique: true } : {}),
    ...(requirement.sparse ? { sparse: true } : {}),
    ...(requirement.partialFilterExpression ? { partialFilterExpression: requirement.partialFilterExpression } : {})
});

const makeDryRunHarness = ({ complete = false } = {}) => {
    const modelNames = ['User', 'RegistrationCode', 'Student', 'Room', 'Payment', 'MaintenanceTicket', 'CheckInRecord', 'Activity', 'Hostel', 'Bed', 'Allotment', 'RenewalRequest', 'TransferRequest', 'VisitorVisit', 'Notice', 'Complaint', 'AcademicSession', 'FeeStructure', 'FeeLiability', 'IdentifierCounter', 'AuthSession', 'HostelService', 'ServiceRequest'];
    const models = Object.fromEntries(modelNames.map((name) => [name, {
        schema: { options: { autoIndex: true, autoCreate: true } },
        collection: { collectionName: `test_${name.toLowerCase()}` }
    }]));
    const legacyNames = new Set(['User', 'RegistrationCode', 'Student', 'Room', 'Payment', 'MaintenanceTicket', 'CheckInRecord', 'Activity', 'IdentifierCounter', 'Complaint'].map((name) => models[name].collection.collectionName));
    const docs = new Map([...legacyNames].map((name) => [name, []]));
    docs.set(models.IdentifierCounter.collection.collectionName, [
        { _id: 'payment', sequence: 0 }, { _id: 'maintenance', sequence: 0 }
    ]);
    const indexes = new Map();
    for (const requirement of ORIGINAL_INDEXES) {
        const name = models[requirement.model].collection.collectionName;
        if (!indexes.has(name)) indexes.set(name, []);
        indexes.get(name).push(compatibleIndex(requirement));
    }
    if (complete) {
        const hostelId = oid();
        const roomId = oid();
        legacyNames.add(models.Hostel.collection.collectionName);
        legacyNames.add(models.Bed.collection.collectionName);
        legacyNames.add(models.Allotment.collection.collectionName);
        legacyNames.add(models.VisitorVisit.collection.collectionName);
        legacyNames.add(models.Notice.collection.collectionName);
        legacyNames.add(models.RenewalRequest.collection.collectionName);
        legacyNames.add(models.TransferRequest.collection.collectionName);
        legacyNames.add(models.AcademicSession.collection.collectionName);
        legacyNames.add(models.FeeStructure.collection.collectionName);
        legacyNames.add(models.FeeLiability.collection.collectionName);
        legacyNames.add(models.AuthSession.collection.collectionName);
        legacyNames.add(models.HostelService.collection.collectionName);
        legacyNames.add(models.ServiceRequest.collection.collectionName);
        docs.set(models.Hostel.collection.collectionName, [{ _id: hostelId, code: 'H01', name: 'Harbor Hostel', status: 'Active', archivedAt: null }]);
        docs.set(models.Room.collection.collectionName, [{ _id: roomId, number: '201', hostelId, type: 'Single', floor: 1, capacity: 1, occupied: 0, unavailable: 0, status: 'Available', occupants: [], archivedAt: null }]);
        docs.set(models.Bed.collection.collectionName, [{ _id: oid(), roomId, label: 'A', operationalState: 'Available', archivedAt: null }]);
        docs.set(models.Allotment.collection.collectionName, []);
        docs.set(models.VisitorVisit.collection.collectionName, []);
        docs.set(models.Notice.collection.collectionName, []);
        docs.set(models.RenewalRequest.collection.collectionName, []);
        docs.set(models.TransferRequest.collection.collectionName, []);
        docs.set(models.AcademicSession.collection.collectionName, []);
        docs.set(models.Complaint.collection.collectionName, []);
        docs.set(models.FeeStructure.collection.collectionName, []);
        docs.set(models.FeeLiability.collection.collectionName, []);
        docs.set(models.AuthSession.collection.collectionName, []);
        docs.set(models.HostelService.collection.collectionName, []);
        docs.set(models.ServiceRequest.collection.collectionName, []);
        for (const requirement of HOUSING_INDEXES) {
            const name = models[requirement.model].collection.collectionName;
            if (!indexes.has(name)) indexes.set(name, []);
            indexes.get(name).push(compatibleIndex(requirement));
        }
    }
    const writeAttempts = [];
    const db = {
        listCollections: () => ({ toArray: async () => [...legacyNames].map((name) => ({ name })) }),
        createCollection: async (name) => {
            writeAttempts.push({ kind: 'collection', collection: name });
            legacyNames.add(name);
            if (!docs.has(name)) docs.set(name, []);
        },
        collection(name) {
            return {
                find: () => ({ toArray: async () => docs.get(name) || [] }),
                countDocuments: async () => (docs.get(name) || []).length,
                listIndexes: () => ({ toArray: async () => indexes.get(name) || [] }),
                createIndex: async (keys, options) => {
                    writeAttempts.push({ kind: 'index', collection: name, keys, options });
                    if (!legacyNames.has(name)) indexes.set(name, [{ v: 2, key: { _id: 1 }, name: '_id_' }]);
                    legacyNames.add(name);
                    if (!docs.has(name)) docs.set(name, []);
                    if (!indexes.has(name)) indexes.set(name, []);
                    const indexName = Object.entries(keys).map(([field, direction]) => `${field}_${direction}`).join('_');
                    indexes.get(name).push({ key: keys, name: indexName, ...options });
                },
                createCollection: async () => {
                    writeAttempts.push({ kind: 'collection', collection: name });
                    legacyNames.add(name);
                    if (!docs.has(name)) docs.set(name, []);
                },
                findOne: async () => null
            };
        },
        admin: () => ({ command: async (command) => command.hello
            ? { setName: 'hmsTestRs', isWritablePrimary: true }
            : { set: 'hmsTestRs', members: [{ health: 1, state: 1, self: true }] } })
    };
    const connection = {
        db, name: 'hms_test_housing_migration', host: '127.0.0.1', port: 27018,
        base: { set() {} }, startSession: async () => ({
            withTransaction: async (callback) => callback(), endSession: async () => {}
        })
    };
    return { models, connection, db, writeAttempts, docs, indexes, collections: legacyNames };
};

const makeCompletedIndexAuthorization = () => {
    const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-completed-index-'));
    const backupDirectory = path.join(localAppData, 'HMS-Mongo-Backups', 'hms_demo_v2-20261211-223332');
    fs.mkdirSync(backupDirectory, { recursive: true });
    const archivePath = path.join(backupDirectory, 'hms_demo_v2-20261211-223332.archive.gz.age');
    const archiveBytes = Buffer.from('synthetic encrypted backup fixture');
    fs.writeFileSync(archivePath, archiveBytes);
    const archiveHash = crypto.createHash('sha256').update(archiveBytes).digest('hex');
    const manifest = {
        archive: {
            path: archivePath, bytes: archiveBytes.length, sha256: archiveHash, encryption: 'age passphrase',
            mongodumpExitCode: 0, ageExitCode: 0, authenticatedDecryptionExitCode: 0, restoreTested: false,
            directoryAclOwner: 'BUILTIN\\Administrators', fileAclOwner: 'BUILTIN\\Administrators',
            aclPrincipals: ['NT AUTHORITY\\SYSTEM', 'BUILTIN\\Administrators', 'TESTHOST\\testuser']
        },
        source: {
            uri: 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs',
            database: 'hms_demo_v2', replicaSet: 'hmsTestRs'
        },
        baselineComparison: { currentMatchesBaseline: true }
    };
    const manifestPath = path.join(backupDirectory, 'backup-manifest.json');
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    fs.writeFileSync(manifestPath, manifestBytes);
    const manifestHash = crypto.createHash('sha256').update(manifestBytes).digest('hex');
    const env = {
        NODE_ENV: 'test', APPLICATIONS_ENABLED: 'false', LOCALAPPDATA: localAppData,
        USERDOMAIN: 'TESTHOST', USERNAME: 'testuser',
        HMS_HOUSING_BACKUP_MANIFEST: manifestPath,
        HMS_HOUSING_BACKUP_MANIFEST_SHA256: manifestHash
    };
    const confirmations = {
        target: 'DEMO_V2_COMPLETED_INDEXES:hms_demo_v2', applicationTrafficDisabled: true,
        verifiedBackup: true, demoFileEncryptionException: true, completedStateIndexPreparation: true
    };
    return {
        env, confirmations, manifestPath, archivePath, localAppData,
        cleanup: () => fs.rmSync(localAppData, { recursive: true, force: true })
    };
};

const makeCompletedIndexHarness = () => {
    const harness = makeDryRunHarness({ complete: true });
    const authSessionCollection = harness.models.AuthSession.collection.collectionName;
    harness.collections.delete(authSessionCollection);
    harness.docs.delete(authSessionCollection);
    harness.indexes.delete(authSessionCollection);
    harness.connection.name = 'hms_demo_v2';
    return harness;
};

test('migration target guard accepts only explicit development or rehearsal identities', () => {
    const env = { NODE_ENV: 'test' };
    const rehearsalUri = 'mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs';
    assert.equal(validateTarget({ targetName: 'rehearsal', mode: 'dry-run', uri: rehearsalUri, env }).database, 'hms_test_housing_migration');
    for (const uri of [
        'mongodb://127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs',
        'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs',
        'mongodb://localhost:27018/hms_test_housing_migration?replicaSet=hmsTestRs',
        `${rehearsalUri}&directConnection=true`,
        'mongodb://user:pass@127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs'
    ]) {
        assert.throws(() => validateTarget({ targetName: 'rehearsal', mode: 'dry-run', uri, env }), MigrationSafetyError);
    }
    assert.throws(() => validateTarget({ targetName: 'development', mode: 'dry-run', uri: rehearsalUri, env: { NODE_ENV: 'development' } }), MigrationSafetyError);
    assert.throws(() => validateTarget({ targetName: 'rehearsal', mode: 'apply', uri: rehearsalUri, env, confirmations: {} }), MigrationSafetyError);
});

test('completed-state mode is separately authorized only for the exact demo_v2 identity', () => {
    const authorization = makeCompletedIndexAuthorization();
    try {
        const uri = 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs';
        assert.equal(validateTarget({
            targetName: 'demo_v2', mode: 'completed-index-dry-run', uri,
            env: authorization.env, confirmations: authorization.confirmations
        }).database, 'hms_demo_v2');
        assert.equal(validateTarget({
            targetName: 'demo_v2', mode: 'completed-index-apply', uri,
            env: authorization.env, confirmations: authorization.confirmations
        }).mode, 'completed-index-apply');
        for (const targetName of ['demo', 'rehearsal', 'development']) {
            assert.throws(() => validateTarget({
                targetName, mode: 'completed-index-dry-run', uri,
                env: authorization.env, confirmations: authorization.confirmations
            }), MigrationSafetyError);
        }
        assert.throws(() => validateTarget({
            targetName: 'demo_v2', mode: 'completed-index-apply', uri,
            env: authorization.env,
            confirmations: { ...authorization.confirmations, completedStateIndexPreparation: false }
        }), /--completed-state-index-preparation-confirmed/);
        assert.throws(() => validateTarget({
            targetName: 'demo_v2', mode: 'completed-index-apply',
            uri: 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs',
            env: authorization.env, confirmations: authorization.confirmations
        }), /does not match the approved/);
        assert.throws(() => validateTarget({
            targetName: 'demo_v2', mode: 'completed-index-dry-run', uri,
            env: { ...authorization.env, APPLICATIONS_ENABLED: 'true' }, confirmations: authorization.confirmations
        }), /APPLICATIONS_ENABLED=false/);
        assert.throws(() => validateTarget({
            targetName: 'demo_v2', mode: 'completed-index-dry-run', uri,
            env: authorization.env,
            confirmations: { ...authorization.confirmations, demoFileEncryptionException: false }
        }), /file-encryption-exception/);
    } finally {
        authorization.cleanup();
    }
});

test('completed-state backup evidence is target-bound and detects archive or manifest mismatch', () => {
    const authorization = makeCompletedIndexAuthorization();
    try {
        assert.equal(verifyCompletedIndexBackup({
            uri: 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs', env: authorization.env
        }).archiveBytes > 0, true);
        assert.throws(() => verifyCompletedIndexBackup({
            uri: 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs', env: authorization.env
        }), /does not prove/);
        fs.appendFileSync(authorization.archivePath, 'tamper');
        assert.throws(() => verifyCompletedIndexBackup({
            uri: 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs', env: authorization.env
        }), /archive does not match/);
    } finally {
        authorization.cleanup();
    }
});

test('33/35 completed-state dry-run accepts only pending AuthSession indexes and refuses unsafe states', async () => {
    const authorization = makeCompletedIndexAuthorization();
    try {
        const harness = makeCompletedIndexHarness();
        const args = {
            connection: harness.connection, models: harness.models,
            targetName: 'demo_v2', mode: 'completed-index-dry-run',
            uri: 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs',
            env: authorization.env, confirmations: authorization.confirmations,
            completedIdentityReadinessVerifier: async () => verifyCompletedStateIdentityReadiness({
                db: harness.db,
                indexInspector: async () => ({ missing: [
                    { label: 'AuthSession.sessionIdHash', collection: 'authsessions' },
                    { label: 'AuthSession.userId+revokedAt+lastActivityAt', collection: 'authsessions' }
                ], obsolete: [] }),
                inventoryLoader: async () => ({ metadata: [{ _id: 'canonical-identity-v1', version: 1, state: 'complete' }] }),
                inventoryAnalyzer: () => ({ conflicts: [] })
            }),
            identityReadinessVerifier: async () => { throw new Error('full index readiness must be deferred until after apply'); }
        };
        const initialIndexPlan = await inspectPreflight(harness.db, { models: harness.models });
        assert.equal(REQUIRED_INDEXES.length, 39);
        assert.equal(initialIndexPlan.indexPlan.create.length, 2);
        assert.equal(REQUIRED_INDEXES.length - initialIndexPlan.indexPlan.create.length, 37);
        const result = await runMigration(args);
        assert.equal(result.state, 'dry-run');
        assert.deepEqual(result.indexesToCreate, ['AuthSession.sessionIdHash', 'AuthSession.userId+revokedAt+lastActivityAt']);
        assert.equal(result.writesPerformed, false);
        assert.deepEqual(harness.writeAttempts, []);

        const legacy = makeDryRunHarness();
        legacy.connection.name = 'hms_demo_v2';
        await assert.rejects(runMigration({ ...args, connection: legacy.connection, models: legacy.models,
            completedIdentityReadinessVerifier: async () => true }), /requires fully consistent canonical housing/);
        assert.deepEqual(legacy.writeAttempts, []);

        const unexpected = makeCompletedIndexHarness();
        const noticeName = unexpected.models.Notice.collection.collectionName;
        unexpected.indexes.set(noticeName, unexpected.indexes.get(noticeName).filter((index) => (
            !(index.key.status === 1 && index.key.createdAt === -1 && index.key._id === -1 && !Object.hasOwn(index.key, 'audienceType'))
        )));
        await assert.rejects(runMigration({ ...args, connection: unexpected.connection, models: unexpected.models,
            completedIdentityReadinessVerifier: async () => true }), /Unexpected migration work/);
        assert.deepEqual(unexpected.writeAttempts, []);

        const identityFailure = makeCompletedIndexHarness();
        await assert.rejects(runMigration({
            ...args, connection: identityFailure.connection, models: identityFailure.models,
            completedIdentityReadinessVerifier: async () => { throw new Error('completed identity consistency failed'); }
        }), /completed identity consistency failed/);
        assert.deepEqual(identityFailure.writeAttempts, []);

        const incompatible = makeCompletedIndexHarness();
        const authSessionName = incompatible.models.AuthSession.collection.collectionName;
        incompatible.collections.add(authSessionName);
        incompatible.docs.set(authSessionName, []);
        incompatible.indexes.set(authSessionName, [{ key: { sessionIdHash: 1 }, name: 'sessionIdHash_1', unique: false }]);
        await assert.rejects(runMigration({ ...args, connection: incompatible.connection, models: incompatible.models,
            completedIdentityReadinessVerifier: async () => true }), /incompatible index/);
        assert.deepEqual(incompatible.writeAttempts, []);
    } finally {
        authorization.cleanup();
    }
});

test('completed-state identity preflight tolerates only the two pending AuthSession indexes', async () => {
    const missingAuthSessionIndexes = [
        { label: 'AuthSession.sessionIdHash', collection: 'authsessions' },
        { label: 'AuthSession.userId+revokedAt+lastActivityAt', collection: 'authsessions' }
    ];
    const inventory = { metadata: [{ _id: 'canonical-identity-v1', version: 1, state: 'complete' }] };
    const dependencies = {
        db: {},
        indexInspector: async () => ({ missing: missingAuthSessionIndexes, obsolete: [] }),
        inventoryLoader: async () => inventory,
        inventoryAnalyzer: (_inventory, options) => {
            assert.equal(options.requireComplete, true);
            return { conflicts: [] };
        }
    };
    assert.deepEqual(await verifyCompletedStateIdentityReadiness(dependencies), {
        ready: true,
        missingAuthSessionIndexes: ['AuthSession.sessionIdHash', 'AuthSession.userId+revokedAt+lastActivityAt']
    });
    await assert.rejects(verifyCompletedStateIdentityReadiness({
        ...dependencies,
        indexInspector: async () => ({ missing: [...missingAuthSessionIndexes, {
            label: 'HostelApplication.status+submittedAt', collection: 'hostelapplications'
        }], obsolete: [] })
    }), /unexpected missing indexes/);
    await assert.rejects(verifyCompletedStateIdentityReadiness({
        ...dependencies,
        indexInspector: async () => { throw new Error('incompatible index exists'); }
    }), /incompatible index exists/);
    await assert.rejects(verifyCompletedStateIdentityReadiness({
        ...dependencies,
        inventoryLoader: async () => ({ metadata: [{ _id: 'canonical-identity-v1', version: 1, state: 'applying' }] })
    }), /exactly one recognized completed/);
    await assert.rejects(verifyCompletedStateIdentityReadiness({
        ...dependencies,
        inventoryAnalyzer: () => ({ conflicts: [{ code: 'identity-conflict' }] })
    }), /consistency verification found 1 issue/);
});

test('completed-state preflight accepts only exact service index names and collections', async () => {
    assert.equal(COMPLETED_INDEX_SERVICE_REQUIREMENTS.length, 4);
    const missing = COMPLETED_INDEX_SERVICE_REQUIREMENTS.map((item) => ({
        label: `${item.model}.${Object.keys(item.keys).join('+')}`,
        collection: item.model === 'HostelService' ? 'hostelservices' : 'servicerequests'
    }));
    const deps = {
        db: {}, indexInspector: async () => ({ missing, obsolete: [] }),
        inventoryLoader: async () => ({ metadata: [{ _id: 'canonical-identity-v1', version: 1, state: 'complete' }] }),
        inventoryAnalyzer: () => ({ conflicts: [] })
    };
    assert.equal((await verifyCompletedStateIdentityReadiness(deps)).ready, true);
    await assert.rejects(verifyCompletedStateIdentityReadiness({
        ...deps, indexInspector: async () => ({ missing: [{ ...missing[0], collection: 'users' }], obsolete: [] })
    }), /unexpected missing indexes/);
});

test('completed-state service index additions require exact namespaces and preserve other indexes', async () => {
    const authorization = makeCompletedIndexAuthorization();
    try {
        const harness = makeCompletedIndexHarness();
        for (const item of COMPLETED_INDEX_SERVICE_REQUIREMENTS) {
            const name = harness.models[item.model].collection.collectionName;
            harness.collections.delete(name);
            harness.docs.delete(name);
            harness.indexes.delete(name);
        }
        const args = {
            connection: harness.connection, models: harness.models, targetName: 'demo_v2',
            uri: 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs',
            env: authorization.env, confirmations: authorization.confirmations,
            completedIdentityReadinessVerifier: async () => true, identityReadinessVerifier: async () => true
        };
        const dry = await runMigration({ ...args, mode: 'completed-index-dry-run' });
        assert.equal(dry.indexesToCreate.length, 6);
        assert.deepEqual(harness.writeAttempts, []);
        const result = await runMigration({ ...args, mode: 'completed-index-apply' });
        assert.equal(result.indexesCreated.length, 6);
        assert.equal(result.documentFingerprintBefore, result.documentFingerprintAfter);
        const names = Object.fromEntries(Object.entries(harness.models).map(([key, model]) => [key, model.collection.collectionName]));
        assert.throws(() => assertOnlyPlannedIndexesAdded({
            before: new Map(), after: new Map([['wrong', [compatibleIndex(COMPLETED_INDEX_SERVICE_REQUIREMENTS[0])]]]),
            planned: COMPLETED_INDEX_SERVICE_REQUIREMENTS, names
        }), /outside the authorized collections/);
    } finally { authorization.cleanup(); }
});

test('completed-state postflight permits only MongoDB automatic _id_ plus the planned AuthSession indexes', () => {
    const automaticId = { name: '_id_', key: { _id: 1 }, unique: true };
    const plannedIndexes = COMPLETED_INDEX_AUTH_SESSION_REQUIREMENTS.map(compatibleIndex);
    const before = new Map();
    assert.doesNotThrow(() => assertOnlyPlannedIndexesAdded({
        before,
        after: new Map([['test_authsession', [automaticId, ...plannedIndexes]]]),
        planned: COMPLETED_INDEX_AUTH_SESSION_REQUIREMENTS,
        authSessionCollectionName: 'test_authsession'
    }));
    assert.throws(() => assertOnlyPlannedIndexesAdded({
        before,
        after: new Map([['test_authsession', [automaticId, ...plannedIndexes, {
            name: 'unexpected_1', key: { unexpected: 1 }
        }]]]),
        planned: COMPLETED_INDEX_AUTH_SESSION_REQUIREMENTS,
        authSessionCollectionName: 'test_authsession'
    }), /unplanned or incompatible index/);
});

test('completed-state postflight accepts implicit _id uniqueness only on newly created approved service collections', () => {
    const planned = COMPLETED_INDEX_SERVICE_REQUIREMENTS;
    const names = { HostelService: 'hostelservices', ServiceRequest: 'servicerequests' };
    const automaticId = { v: 2, name: '_id_', key: { _id: 1 } };
    const after = new Map(Object.entries(names).map(([model, name]) => [
        name, [automaticId, ...planned.filter((item) => item.model === model).map(compatibleIndex)]
    ]));
    assert.doesNotThrow(() => assertOnlyPlannedIndexesAdded({ before: new Map(), after, planned, names }));
    for (const invalid of [
        { ...automaticId, unique: false },
        { ...automaticId, sparse: true },
        { ...automaticId, hidden: true },
        { ...automaticId, expireAfterSeconds: 10 },
        { ...automaticId, partialFilterExpression: { active: true } },
        { ...automaticId, key: { _id: -1 } },
        { ...automaticId, name: 'unexpected' }
    ]) {
        const changed = new Map(after);
        changed.set('hostelservices', [invalid, ...after.get('hostelservices').slice(1)]);
        assert.throws(() => assertOnlyPlannedIndexesAdded({ before: new Map(), after: changed, planned, names }),
            /unplanned or incompatible index/);
    }
    assert.throws(() => assertOnlyPlannedIndexesAdded({
        before: new Map([['hostelservices', []]]), after, planned, names
    }), /unplanned or incompatible index/);
});

test('completed-state apply creates only the two compatible AuthSession indexes and preserves document fingerprints', async () => {
    const authorization = makeCompletedIndexAuthorization();
    try {
        const harness = makeCompletedIndexHarness();
        let identityChecks = 0;
        let preparationIdentityChecks = 0;
        const result = await runMigration({
            connection: harness.connection, models: harness.models,
            targetName: 'demo_v2', mode: 'completed-index-apply',
            uri: 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs',
            env: authorization.env, confirmations: authorization.confirmations,
            completedIdentityReadinessVerifier: async () => { preparationIdentityChecks += 1; return true; },
            identityReadinessVerifier: async () => { identityChecks += 1; return true; }
        });
        assert.equal(result.state, 'prepared');
        assert.equal(result.businessRecordWrites, 0);
        assert.equal(result.documentFingerprintBefore, result.documentFingerprintAfter);
        assert.equal(preparationIdentityChecks, 1);
        assert.equal(identityChecks, 1, 'full identity index readiness is required after apply');
        assert.deepEqual(harness.writeAttempts.map(({ kind, collection, keys }) => ({ kind, collection, keys })), [
            { kind: 'index', collection: 'test_authsession', keys: { sessionIdHash: 1 } },
            { kind: 'index', collection: 'test_authsession', keys: { userId: 1, revokedAt: 1, lastActivityAt: -1 } }
        ]);
        assert.equal(harness.collections.has('test_authsession'), true, 'createIndex creates only the required empty namespace');
        assert.equal(harness.docs.get('test_authsession').length, 0);
        assert.deepEqual(harness.indexes.get('test_authsession').map((index) => index.name).sort(), [
            '_id_', 'sessionIdHash_1', 'userId_1_revokedAt_1_lastActivityAt_-1'
        ]);
    } finally {
        authorization.cleanup();
    }
});

test('migration requires original indexes and plans additive housing, renewal, transfer, and complaint indexes', () => {
    assert.equal(REQUIRED_INDEXES.length, 39);
    assert.equal(ORIGINAL_INDEXES.length, 8);
    assert.equal(HOUSING_INDEXES.length, 31);
    assert.equal(LEGACY_DATA_COLLECTIONS.includes('AuthSession'), false);
    const all = Object.fromEntries([...new Set(REQUIRED_INDEXES.map((item) => item.model))].map((model) => [model, []]));
    for (const requirement of ORIGINAL_INDEXES) all[requirement.model].push(compatibleIndex(requirement));
    const plan = inspectRequiredIndexPlan(all);
    assert.equal(plan.create.length, HOUSING_INDEXES.length);
    const expectedHousingIndexes = [
        ['Hostel', { code: 1 }, { unique: true }],
        ['Room', { hostelId: 1, number: 1 }, { unique: true }],
        ['Bed', { roomId: 1, label: 1 }, { unique: true }],
        ['Allotment', { studentId: 1 }, { unique: true, partialFilterExpression: { status: 'active' } }],
        ['Allotment', { bedId: 1 }, { unique: true, partialFilterExpression: { status: 'active', bedId: { $type: 'objectId' } } }],
        ['Payment', { idempotencyKey: 1 }, { unique: true, partialFilterExpression: { recordType: 'fee_settlement' } }],
        ['Payment', { bankReferenceNormalized: 1 }, { unique: true, partialFilterExpression: { recordType: 'fee_settlement', bankReferenceNormalized: { $type: 'string' } } }],
        ['Payment', { studentId: 1, recordType: 1, createdAt: -1, _id: -1 }, {}],
        ['Payment', { feeLiabilityId: 1, createdAt: -1, _id: -1 }, {}],
        ['RenewalRequest', { studentId: 1 }, { unique: true, partialFilterExpression: { status: 'Pending' } }],
        ['TransferRequest', { studentId: 1 }, { unique: true, partialFilterExpression: { status: 'Pending' } }],
        ['VisitorVisit', { studentId: 1, createdAt: -1, _id: -1 }, {}],
        ['VisitorVisit', { status: 1, expectedArrivalAt: 1, createdAt: 1 }, {}],
        ['VisitorVisit', { createdAt: -1, _id: -1 }, {}],
        ['Notice', { status: 1, createdAt: -1, _id: -1 }, {}],
        ['Notice', { status: 1, audienceType: 1, audienceRoles: 1, publishedAt: -1, _id: -1 }, {}],
        ['Complaint', { studentId: 1, createdAt: -1, _id: -1 }, {}],
        ['Complaint', { status: 1, createdAt: -1, _id: -1 }, {}],
        ['Complaint', { assignedTo: 1, status: 1, createdAt: -1, _id: -1 }, {}],
        ['AcademicSession', { name: 1 }, { unique: true }],
        ['AcademicSession', { status: 1 }, { unique: true, partialFilterExpression: { status: 'Active' } }],
        ['FeeStructure', { academicSessionId: 1, isActive: 1, dueDate: 1, _id: -1 }, {}],
        ['FeeLiability', { studentId: 1, academicSessionId: 1, feeStructureId: 1 }, { unique: true }],
        ['FeeLiability', { studentId: 1, dueDate: 1, _id: -1 }, {}],
        ['FeeLiability', { academicSessionId: 1, dueDate: 1, _id: -1 }, {}],
        ['AuthSession', { sessionIdHash: 1 }, { unique: true }],
        ['AuthSession', { userId: 1, revokedAt: 1, lastActivityAt: -1 }, {}],
        ['HostelService', { hostelId: 1, availability: 1, category: 1, _id: 1 }, {}],
        ['ServiceRequest', { studentId: 1, createdAt: -1, _id: -1 }, {}],
        ['ServiceRequest', { serviceId: 1, status: 1, createdAt: -1, _id: -1 }, {}],
        ['ServiceRequest', { studentId: 1, serviceId: 1 }, { unique: true, partialFilterExpression: { status: { $in: ['Pending', 'Approved', 'In Progress'] } } }]
    ];
    assert.deepEqual(HOUSING_INDEXES.map((item) => [item.model, item.keys, indexOptions(item)]), expectedHousingIndexes);
    assert.deepEqual(indexOptions(HOUSING_INDEXES.find((item) => item.model === 'Allotment' && item.keys.studentId)), {
        unique: true, partialFilterExpression: { status: 'active' }
    });
    const missingGlobalRoomIndex = structuredClone(all);
    missingGlobalRoomIndex.Room = missingGlobalRoomIndex.Room.filter((item) => item.key.number !== 1);
    assert.throws(() => inspectRequiredIndexPlan(missingGlobalRoomIndex), /required existing index/);
    const incompatible = structuredClone(all);
    const requirement = HOUSING_INDEXES[0];
    incompatible[requirement.model].push({ ...compatibleIndex(requirement), unique: false });
    assert.throws(() => inspectRequiredIndexPlan(incompatible), /incompatible index/);
});

test('dry-run performs only reads and reports planned migration work', async () => {
    const { models, connection, writeAttempts } = makeDryRunHarness();
    const result = await runMigration({
        connection, models, targetName: 'rehearsal', mode: 'dry-run',
        uri: 'mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs',
        env: { NODE_ENV: 'test' }
    });
    assert.equal(result.writesPerformed, false);
    assert.equal(result.preflight.state, 'legacy');
    assert.equal(result.preflight.housingIndexesToCreate.length, 31);
    assert.deepEqual(writeAttempts, []);
});

test('housing migration index preparation additively creates missing housing, renewal, and transfer indexes', async () => {
    const { models, db, writeAttempts } = makeDryRunHarness();
    const preflight = await inspectPreflight(db, { models });
    const added = await prepareHousingIndexes(db, preflight);
    assert.equal(added.length, 31);
    assert.equal(writeAttempts.filter((item) => item.kind === 'index').length, 31);
    assert.deepEqual(writeAttempts.filter((item) => item.kind === 'index').map((item) => item.keys), HOUSING_INDEXES.map((item) => item.keys));
    assert.equal(writeAttempts.filter((item) => item.kind === 'collection').length, 13);
    const after = await inspectPreflight(db, { models });
    assert.equal(after.indexPlan.create.length, 0);
    assert.equal(after.classification.state, 'legacy');
});

test('fully migrated state with all required indexes returns a no-op without business writes', async () => {
    const { models, connection, writeAttempts } = makeDryRunHarness({ complete: true });
    const result = await runMigration({
        connection, models, targetName: 'rehearsal', mode: 'apply',
        uri: 'mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs',
        env: { NODE_ENV: 'test' }, confirmations: { target: 'REHEARSAL:hms_test_housing_migration' }
    });
    assert.equal(result.state, 'no-op');
    assert.equal(result.businessRecordWrites, 0);
    assert.deepEqual(writeAttempts, []);
});

test('legacy preflight accepts consistent inventory and rejects ambiguous or contradictory states', () => {
    const legacy = legacyInventory();
    assert.equal(classifyInventory(legacy).state, 'legacy');
    assert.equal(classifyInventory({ ...legacy, collections: new Set(['hostels', 'beds', 'allotments']) }).state, 'legacy', 'empty canonical collections from additive preparation are accepted');
    const duplicateRoom = legacyInventory({ rooms: [legacyInventory().rooms[0], { ...legacyInventory().rooms[0], _id: oid() }] });
    assert.throws(() => classifyInventory(duplicateRoom), /Duplicate Room numbers/);
    const mismatch = legacyInventory({ rooms: [{ ...legacyInventory().rooms[0], occupants: [] }] });
    assert.throws(() => classifyInventory(mismatch), /contradict each other/);
    const emptyStringLink = legacyInventory({ rooms: [{ ...legacyInventory().rooms[0], hostelId: '' }] });
    assert.throws(() => classifyInventory(emptyStringLink), /partial or inconsistent|active H01/);
    const unavailable = legacyInventory({ rooms: [{ ...legacyInventory().rooms[0], unavailable: 1, status: 'Available' }] });
    assert.throws(() => classifyInventory(unavailable), /Unavailable Bed identities/);
    const partial = legacyInventory({ hostels: [{ _id: oid(), code: 'H01', name: 'Wrong label', status: 'Active' }] });
    assert.throws(() => classifyInventory(partial), /partial or inconsistent|partial|canonical/i);
    const archivedWithAssignment = legacyInventory({ students: [{ ...legacyInventory().students[0], isArchived: true }] });
    assert.throws(() => classifyInventory(archivedWithAssignment), /archived Student still has a Room assignment/);
    const archivedRoom = legacyInventory({ rooms: [{ ...legacyInventory().rooms[0], status: 'Archived' }] });
    assert.throws(() => classifyInventory(archivedRoom), /Archived Rooms require separate reconciliation/);
});

test('complete canonical state allows no active allotments and preserves unresolved assignment semantics', () => {
    const hostelId = oid();
    const roomId = oid();
    const emptyRoomState = {
        hostels: [{ _id: hostelId, code: 'H01', name: 'Harbor Hostel', status: 'Active', archivedAt: null }],
        rooms: [{ _id: roomId, number: '201', hostelId, capacity: 2, occupied: 0, unavailable: 0, status: 'Available', occupants: [], archivedAt: null }],
        beds: ['A', 'B'].map((label) => ({ _id: oid(), roomId, label, operationalState: 'Available', archivedAt: null })),
        allotments: [], students: [], counters: [], payments: [], maintenance: []
    };
    assert.equal(classifyInventory(emptyRoomState).state, 'complete');
    const renamed = { ...emptyRoomState, hostels: [{ ...emptyRoomState.hostels[0], name: 'Renamed Hostel' }] };
    assert.throws(() => classifyInventory(renamed), /exactly one active H01/);
    assert.equal(classifyInventory(renamed, { requireInitialHostelName: false }).state, 'complete');
    assert.throws(() => classifyInventory({ ...renamed, hostels: [] }, { requireInitialHostelName: false }), /exactly one active H01/);
    assert.throws(() => classifyInventory({ ...renamed, hostels: [...renamed.hostels, ...renamed.hostels] },
        { requireInitialHostelName: false }), /exactly one active H01/);
    assert.throws(() => classifyInventory({ ...renamed, hostels: [{ ...renamed.hostels[0], archivedAt: new Date() }] },
        { requireInitialHostelName: false }), /exactly one active H01/);
    assert.throws(() => classifyInventory({ ...renamed, rooms: [{ ...renamed.rooms[0], hostelId: oid() }] },
        { requireInitialHostelName: false }), /valid Hostel relationship/);
    assert.throws(() => classifyInventory({ ...emptyRoomState, hostels: [{ ...emptyRoomState.hostels[0], status: 'Inactive' }] }), /exactly one active H01/);
    const unresolved = {
        ...emptyRoomState,
        rooms: [{ ...emptyRoomState.rooms[0], occupied: 1, occupants: ['Unresolved'] }],
        students: [{ _id: oid(), name: 'Unresolved', roomNumber: '201', isArchived: false }]
    };
    unresolved.allotments = [{ studentId: unresolved.students[0]._id, roomId, status: 'active', assignmentResolution: 'legacy-unresolved' }];
    assert.equal(classifyInventory(unresolved).state, 'complete');
    assert.throws(() => classifyInventory({ ...unresolved, allotments: [{ ...unresolved.allotments[0], bedId: oid() }] }), /must not claim a physical Bed/);
    assert.throws(() => classifyInventory({ ...emptyRoomState, beds: [{ ...emptyRoomState.beds[0], label: 'Z' }, emptyRoomState.beds[1]] }), /Bed labels do not match/);
});

test('identifier counters preserve ahead sequences and compare suffixes numerically', () => {
    const counters = [
        { _id: 'payment', sequence: 110 },
        { _id: 'maintenance', sequence: 30 }
    ];
    const result = requireValidCounterState(counters, [{ transactionId: 'TX-1143' }, { transactionId: 'TX-1100' }], [{ ticketId: 'MR-54' }]);
    assert.deepEqual(result.payment, { sequence: 110, minimumSequence: 101 });
    assert.throws(() => requireValidCounterState([{ _id: 'payment', sequence: 57 }, counters[1]], [{ transactionId: 'TX-1100' }], []), /behind an existing identifier/);
    assert.throws(() => requireValidCounterState([{ _id: 'payment', sequence: Number.MAX_SAFE_INTEGER }, counters[1]], [], []), /outside the safe allocation range/);
    assert.throws(() => requireValidCounterState([counters[0]], [], []), /counter is missing/);
    assert.throws(() => requireValidCounterState([{ _id: 'payment', sequence: -1 }, counters[1]], [], []), /counter is invalid/);
});

test('migration transaction uses bounded majority options and always closes its session', async () => {
    let options;
    let ended = 0;
    const session = {
        async withTransaction(callback, suppliedOptions) { options = suppliedOptions; await callback(); },
        async endSession() { ended += 1; }
    };
    await executeTransaction({ startSession: async () => session }, async () => 'done');
    assert.deepEqual(options, {
        readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' },
        readPreference: 'primary', maxCommitTimeMS: 10_000
    });
    assert.equal(ended, 1);

    let attempts = 0;
    const uncertainSession = {
        async withTransaction(callback) {
            attempts += 1;
            await callback();
            throw Object.assign(new Error('private'), { hasErrorLabel: (label) => label === 'UnknownTransactionCommitResult' });
        },
        async endSession() {}
    };
    await assert.rejects(executeTransaction({ startSession: async () => uncertainSession }, async () => undefined), (error) => error.name === 'MigrationOutcomeUncertainError');
    assert.equal(attempts, 1, 'uncertain commit outcomes are never blindly retried');
});

test('topology verification requires the sole approved writable replica-set primary and closes probe sessions', async () => {
    let ended = 0;
    const commands = [];
    const connection = {
        db: {
            admin: () => ({ command: async (command) => {
                commands.push(command);
                return command.hello
                    ? { setName: 'hmsTestRs', isWritablePrimary: true }
                    : { set: 'hmsTestRs', members: [{ health: 1, state: 1, self: true }] };
            } }),
            collection: () => ({ findOne: async () => null })
        },
        name: 'hms_test_housing_migration', host: '127.0.0.1', port: 27018,
        startSession: async () => ({
            withTransaction: async (callback) => callback(),
            endSession: async () => { ended += 1; }
        })
    };
    assert.equal(await verifyTargetTopology(connection, TARGETS.rehearsal), true);
    assert.deepEqual(commands, [{ hello: 1 }, { replSetGetStatus: 1 }]);
    assert.equal(ended, 1);
    await assert.rejects(verifyTargetTopology({ ...connection, port: 27017 }, TARGETS.rehearsal), /Connected MongoDB identity/);
});

test('failed transaction capability probe closes its session and blocks readiness', async () => {
    let ended = 0;
    const connection = {
        db: { admin: () => ({ command: async (command) => command.hello
            ? { setName: 'hmsTestRs', isWritablePrimary: true }
            : { set: 'hmsTestRs', members: [{ health: 1, state: 1, self: true }] } }),
        collection: () => ({ findOne: async () => null }) },
        name: 'hms_test_housing_migration', host: '127.0.0.1', port: 27018,
        startSession: async () => ({
            withTransaction: async () => { throw new Error('private probe detail'); },
            endSession: async () => { ended += 1; }
        })
    };
    await assert.rejects(verifyTargetTopology(connection, TARGETS.rehearsal), /read-only transaction capability probe failed/);
    assert.equal(ended, 1);
});

test('invalid runMigration target is rejected before touching a connection', async () => {
    let touched = false;
    await assert.rejects(runMigration({
        connection: { get db() { touched = true; throw new Error('must not connect'); } },
        targetName: 'rehearsal', mode: 'dry-run', uri: '', env: { NODE_ENV: 'test' }
    }), /Supply the target URI/);
    assert.equal(touched, false);
});
