'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const { REQUIRED_INDEXES } = require('../config/indexReadiness');
const {
    APPLICATION_COLLECTION, CLAIM_COLLECTION, CORE_COLLECTIONS, IDENTITY_MIGRATION_ID, METADATA_COLLECTION,
    analyzeIdentityInventory, classifyIdentityMigrationState, identityFingerprint, identityIndexRequirements,
    inspectIdentityIndexes, loadIdentityInventory, parseCliArguments, validateTarget, verifyIdentityDatabaseReadiness
} = require('../utils/identityMigration');
const { MODELS } = require('../scripts/migrateIdentity');
const { assertEmptyDatabase, executeMigrationTransaction, prepareIdentityIndexes, runIdentityMigration, verifyTargetTopology } = require('../scripts/migrateIdentity');

const oid = (n) => new mongoose.Types.ObjectId(n.toString(16).padStart(24, '0'));
const env = { NODE_ENV: 'development' };
const devUri = 'mongodb://127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs';
const integrationUri = 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs';
const collectionNames = { User: 'users', RegistrationCode: 'registrationcodes', Student: 'students', Room: 'rooms', Payment: 'payments', MaintenanceTicket: 'maintenancetickets', Hostel: 'hostels', Bed: 'beds', Allotment: 'allotments', RenewalRequest: 'renewalrequests', TransferRequest: 'transferrequests', VisitorVisit: 'visitorvisits', Notice: 'notices', Complaint: 'complaints', AcademicSession: 'academicsessions', FeeStructure: 'feestructures', FeeLiability: 'feeliabilities', AuthSession: 'authsessions', HostelService: 'hostelservices', ServiceRequest: 'servicerequests' };
const inventory = (overrides = {}) => ({ students: [], users: [], applications: [], claims: [], metadata: [], academicSessions: [], ...overrides, fingerprint: 'test-digest', collections: new Set() });
const student = (id, values = {}) => ({ _id: oid(id), registrationNumber: `REG-${id}`, email: `student${id}@example.edu`, registrationNumberKey: `reg-${id}`, isArchived: false, ...values });
const user = (id, studentId, values = {}) => ({ _id: oid(id), name: 'Synthetic User', email: `student${id}@example.edu`, role: 'student', isActive: true, ...(studentId ? { studentId } : {}), ...values });

test('authentication sessions are excluded from the canonical identity migration plan digest', () => {
    const original = inventory({ students: [student(1)], users: [user(2, null)] });
    const withSessions = { ...original, authSessions: [{ _id: oid(3), userId: oid(2), lastActivityAt: new Date() }] };
    assert.equal(identityFingerprint(withSessions), identityFingerprint(original));
});

const makeIndexDb = ({ omitIndex, obsoleteIndexes = [], metadata = [{ _id: IDENTITY_MIGRATION_ID, version: 1, state: 'complete' }], documents = {}, writable = true } = {}) => {
    const indexes = new Map();
    const add = (name, item) => { if (!indexes.has(name)) indexes.set(name, []); indexes.get(name).push(item); };
    for (const item of REQUIRED_INDEXES) add(collectionNames[item.model], { key: item.keys, unique: item.unique, sparse: item.sparse, partialFilterExpression: item.partialFilterExpression });
    for (const item of identityIndexRequirements(MODELS)) add(item.collection, { key: item.keys, ...item.options });
    for (const item of obsoleteIndexes) add('hostelapplications', item);
    if (omitIndex) indexes.set(omitIndex.collection, (indexes.get(omitIndex.collection) || []).filter((x) => JSON.stringify(x.key) !== JSON.stringify(omitIndex.keys)));
    const data = new Map([[METADATA_COLLECTION, metadata], ...Object.entries(documents)]);
    const writes = [];
    const db = {
            databaseName: 'hostel_management_system',
            admin: () => ({ command: async (command) => command.hello
                ? { setName: 'hmsDevRs', isWritablePrimary: writable }
                : { set: 'hmsDevRs', members: [{ health: 1, state: 1, self: true }] } }),
            listCollections: () => ({ toArray: async () => [...new Set([...indexes.keys(), METADATA_COLLECTION, ...data.keys()])].map((name) => ({ name })) }),
            collection(name) {
                return {
                    listIndexes: () => ({ toArray: async () => indexes.get(name) || [] }),
                    find: () => ({ toArray: async () => data.get(name) || [] }),
                    findOne: async () => null,
                    countDocuments: async () => (data.get(name) || []).length,
                    createIndex: async (...args) => { writes.push(['createIndex', name, ...args]); },
                    dropIndex: async (...args) => { writes.push(['dropIndex', name, ...args]); },
                    insertOne: async (...args) => { writes.push(['insertOne', name, ...args]); },
                    updateOne: async (...args) => { writes.push(['updateOne', name, ...args]); }
                };
            }
        };
    return {
        indexes,
        writes,
        db
    };
};

const fakeConnection = (db, { writable = true } = {}) => ({
    db, name: db.databaseName, host: '127.0.0.1', port: 27017,
    startSession: async () => ({
        withTransaction: async (callback) => callback(),
        endSession: async () => {}
    }),
    writable
});

test('explicit migration target rejects missing selection, wrong URI dimensions, credentials and extra options', () => {
    assert.throws(() => validateTarget({ targetName: null, mode: 'dry-run', uri: devUri, env }), /explicitly approved/i);
    for (const uri of [
        'mongodb://localhost:27017/hostel_management_system?replicaSet=hmsDevRs',
        'mongodb://127.0.0.1:27018/hostel_management_system?replicaSet=hmsDevRs',
        'mongodb://127.0.0.1:27017/hms_test_integration?replicaSet=hmsDevRs',
        'mongodb://user:pass@127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs',
        `${devUri}&retryWrites=true`
    ]) assert.throws(() => validateTarget({ targetName: 'development', mode: 'dry-run', uri, env }), /URI does not match/i);
    assert.throws(() => validateTarget({ targetName: 'development', mode: 'dry-run', uri: devUri, env: { NODE_ENV: 'test' } }), /NODE_ENV/i);
    assert.throws(() => validateTarget({ targetName: 'development', mode: 'apply', uri: devUri, env, confirmations: {} }), /Apply requires/i);
    assert.equal(validateTarget({ targetName: 'development', mode: 'dry-run', uri: devUri, env }).database, 'hostel_management_system');
});

test('read-only topology probe requires the exact single writable target primary and closes its session', async () => {
    const { db } = makeIndexDb({ metadata: [] });
    const connection = fakeConnection(db);
    let ended = 0;
    connection.startSession = async () => ({ withTransaction: async (callback) => callback(), endSession: async () => { ended += 1; } });
    assert.equal(await verifyTargetTopology(connection, { host: '127.0.0.1', port: 27017, database: db.databaseName, replicaSet: 'hmsDevRs' }), true);
    assert.equal(ended, 1);
    const { db: secondaryDb } = makeIndexDb({ metadata: [], writable: false });
    await assert.rejects(verifyTargetTopology(fakeConnection(secondaryDb), { host: '127.0.0.1', port: 27017, database: secondaryDb.databaseName, replicaSet: 'hmsDevRs' }), /writable replica-set primary/i);
});

test('dry-run verifies target and inventory without collections, indexes, metadata, or document writes', async () => {
    const { db, writes } = makeIndexDb({ metadata: [] });
    const result = await runIdentityMigration({
        connection: fakeConnection(db), targetName: 'development', mode: 'dry-run', uri: devUri, env
    });
    assert.equal(result.mode, 'dry-run');
    assert.equal(result.writesPerformed, false);
    assert.equal(writes.length, 0);
});

test('index preparation replaces only obsolete application uniqueness with required non-unique lookups', async () => {
    const fixtureModels = require('../tests/integration/helpers/testDatabase').getModels();
    const collections = new Set([...Object.values(CORE_COLLECTIONS), APPLICATION_COLLECTION, CLAIM_COLLECTION]);
    const indexes = new Map();
    const dropped = [];
    const indexName = (keys) => Object.entries(keys).map(([key, direction]) => `${key}_${direction}`).join('_');
    const add = (collection, keys, options = {}) => {
        if (!indexes.has(collection)) indexes.set(collection, []);
        indexes.get(collection).push({
            v: 2, key: structuredClone(keys), name: options.name || indexName(keys),
            ...(options.unique === true ? { unique: true } : {}),
            ...(options.sparse === true ? { sparse: true } : {}),
            ...(options.partialFilterExpression ? { partialFilterExpression: structuredClone(options.partialFilterExpression) } : {}),
            ...(options.collation ? { collation: structuredClone(options.collation) } : {}),
            ...(options.expireAfterSeconds !== undefined ? { expireAfterSeconds: options.expireAfterSeconds } : {})
        });
    };
    for (const collection of collections) add(collection, { _id: 1 });
    for (const requirement of REQUIRED_INDEXES) {
        const collection = fixtureModels[requirement.model].collection.collectionName;
        add(collection, requirement.keys, requirement);
    }
    for (const [keys, schemaOptions] of fixtureModels.HostelApplication.schema.indexes()) {
        const obsolete = JSON.stringify(Object.entries(keys)) === JSON.stringify(Object.entries({ registrationNumber: 1, academicSession: 1 }))
            || JSON.stringify(Object.entries(keys)) === JSON.stringify(Object.entries({ registrationNumberKey: 1, academicSessionKey: 1 }));
        add(APPLICATION_COLLECTION, keys, { ...schemaOptions, ...(obsolete ? { unique: true } : {}) });
    }
    add('payments', { description: 1 }, { name: 'unrelated_payment_description' });

    const db = {
        listCollections: () => ({ toArray: async () => [...collections].map((name) => ({ name })) }),
        async createCollection(name) { collections.add(name); if (!indexes.has(name)) { indexes.set(name, []); add(name, { _id: 1 }); } },
        collection(name) {
            return {
                listIndexes: () => ({ toArray: async () => indexes.get(name) || [] }),
                async createIndex(keys, options = {}) { add(name, keys, options); return options.name || indexName(keys); },
                async dropIndex(index) { dropped.push({ collection: name, index }); indexes.set(name, indexes.get(name).filter((item) => item.name !== index)); }
            };
        }
    };
    const plan = await inspectIdentityIndexes(db, MODELS);
    assert.equal(plan.obsolete.length, 2);

    assert.equal(await prepareIdentityIndexes(db, plan), true);

    const verified = await inspectIdentityIndexes(db, MODELS);
    assert.equal(verified.missing.length, 0);
    assert.equal(verified.obsolete.length, 0);
    assert.equal(dropped.length, 2, 'only the two approved obsolete application unique indexes are dropped');
    const appIndexes = await db.collection(APPLICATION_COLLECTION).listIndexes().toArray();
    for (const keys of [
        { registrationNumber: 1, academicSession: 1 },
        { registrationNumberKey: 1, academicSessionKey: 1 }
    ]) {
        assert.ok(appIndexes.some((item) => JSON.stringify(Object.entries(item.key)) === JSON.stringify(Object.entries(keys))
            && item.unique !== true), 'a non-unique application lookup index replaces its obsolete unique form');
    }
    assert.ok((await db.collection('payments').listIndexes().toArray()).some((item) => item.name === 'unrelated_payment_description'));
});

test('apply records durable intent before index DDL and refuses automatic retry after interrupted preparation', async () => {
    const documents = new Map();
    const indexes = new Map();
    const names = new Set();
    const operations = [];
    let createIndexAttempts = 0;
    const db = {
        databaseName: 'hostel_management_system',
        admin: () => ({ command: async (command) => command.hello
            ? { setName: 'hmsDevRs', isWritablePrimary: true }
            : { set: 'hmsDevRs', members: [{ health: 1, state: 1, self: true }] } }),
        listCollections: () => ({ toArray: async () => [...names].map((name) => ({ name })) }),
        async createCollection(name) {
            names.add(name);
            if (!documents.has(name)) documents.set(name, []);
            if (!indexes.has(name)) indexes.set(name, []);
        },
        collection(name) {
            return {
                listIndexes: () => ({ toArray: async () => indexes.get(name) || [] }),
                find: () => ({ toArray: async () => documents.get(name) || [] }),
                findOne: async () => null,
                countDocuments: async () => (documents.get(name) || []).length,
                insertOne: async (document) => {
                    operations.push(['insertOne', name]);
                    names.add(name);
                    documents.set(name, [...(documents.get(name) || []), document]);
                    return { acknowledged: true };
                },
                createIndex: async () => {
                    createIndexAttempts += 1;
                    const marker = (documents.get(METADATA_COLLECTION) || []).find((item) => item._id === IDENTITY_MIGRATION_ID);
                    operations.push(['createIndex', name, marker?.state || 'missing']);
                    throw new Error('controlled index-preparation interruption');
                }
            };
        }
    };
    const connection = {
        db, name: db.databaseName, host: '127.0.0.1', port: 27017,
        startSession: async () => ({
            withTransaction: async (work) => work(),
            endSession: async () => {}
        })
    };
    const confirmations = {
        target: 'DEVELOPMENT:hostel_management_system', backup: true, quiescent: true,
        applicationTrafficDisabled: true, developmentAcknowledged: true,
        empty: 'DEVELOPMENT:hostel_management_system:EMPTY'
    };
    const run = () => runIdentityMigration({
        connection, targetName: 'development', mode: 'apply', uri: devUri, env,
        confirmations, initializeEmpty: true
    });

    await assert.rejects(run(), /Additive identity index preparation failed/i);
    assert.deepEqual(operations.slice(0, 2), [
        ['insertOne', METADATA_COLLECTION],
        ['createIndex', 'students', 'applying']
    ]);
    assert.equal(createIndexAttempts, 1);
    assert.equal((documents.get(METADATA_COLLECTION) || []).find((item) => item._id === IDENTITY_MIGRATION_ID)?.state, 'applying');

    await assert.rejects(run(), /partial migration state/i);
    assert.equal(createIndexAttempts, 1, 'the interrupted migration must not automatically retry index DDL');
});

test('D55 identity conflicts block apply before index, metadata, or document writes', async () => {
    const a = student(1, { registrationNumber: 'ＲＥＧ-Ａ', registrationNumberKey: undefined, email: 'same@example.edu' });
    const b = student(2, { registrationNumber: 'REG-B', registrationNumberKey: undefined, email: 'SAME@example.edu' });
    const { db, writes } = makeIndexDb({ metadata: [], documents: { students: [a, b] } });
    const result = await runIdentityMigration({
        connection: fakeConnection(db), targetName: 'development', mode: 'apply', uri: devUri, env,
        confirmations: { target: 'DEVELOPMENT:hostel_management_system', backup: true, quiescent: true, applicationTrafficDisabled: true, developmentAcknowledged: true }
    });
    assert.equal(result.state, 'blocked');
    assert.ok(result.conflictCount > 0);
    assert.equal(writes.length, 0);
});

test('migration transaction uses snapshot and majority options, closes sessions, and reports uncertain commit honestly', async () => {
    let options; let ended = 0;
    const connection = { startSession: async () => ({
        withTransaction: async (_work, value) => { options = value; }, endSession: async () => { ended += 1; }
    }) };
    await executeMigrationTransaction(connection, async () => {});
    assert.deepEqual(options.readConcern, { level: 'snapshot' });
    assert.deepEqual(options.writeConcern, { w: 'majority' });
    assert.equal(ended, 1);
    const uncertain = { startSession: async () => ({
        withTransaction: async () => { const error = new Error('sensitive driver detail'); error.codeName = 'UnknownTransactionCommitResult'; throw error; },
        endSession: async () => { ended += 1; }
    }) };
    await assert.rejects(executeMigrationTransaction(uncertain, async () => {}), (error) => error.code === 'IDENTITY_MIGRATION_OUTCOME_UNCERTAIN'
        && /uncertain/i.test(error.message) && !error.message.includes('sensitive driver detail'));
    assert.equal(ended, 2);
});

test('CLI parsing requires explicit target and mode and rejects unknown options', () => {
    assert.throws(() => parseCliArguments([]), /Both --target/i);
    assert.throws(() => parseCliArguments(['--target=development', '--mode=dry-run', '--unsafe']), /Unknown/i);
    assert.equal(parseCliArguments(['--target=rehearsal', '--mode=dry-run']).targetName, 'rehearsal');
});

test('ordinary integration migration target accepts only its exact test URI and explicit test environment', () => {
    const integrationEnv = { NODE_ENV: 'test', APPLICATIONS_ENABLED: 'false' };
    const target = validateTarget({ targetName: 'integration', mode: 'dry-run', uri: integrationUri, env: integrationEnv });
    assert.equal(target.database, 'hms_test_integration');
    assert.equal(target.host, '127.0.0.1');
    assert.equal(target.port, 27018);
    assert.equal(target.replicaSet, 'hmsTestRs');
    for (const uri of [devUri, 'mongodb://127.0.0.1:27018/hms_test_identity_migration?replicaSet=hmsTestRs',
        'mongodb://127.0.0.1:27018/other?replicaSet=hmsTestRs', 'mongodb://127.0.0.1:27017/hms_test_integration?replicaSet=hmsDevRs']) {
        assert.throws(() => validateTarget({ targetName: 'integration', mode: 'dry-run', uri, env: integrationEnv }), /does not match the approved integration/i);
    }
    assert.throws(() => validateTarget({ targetName: 'integration', mode: 'dry-run', uri: integrationUri, env: { ...integrationEnv, NODE_ENV: 'development' } }), /NODE_ENV=test/i);
    assert.throws(() => validateTarget({ targetName: 'integration', mode: 'dry-run', uri: undefined, env: integrationEnv }), /explicit target URI/i);
});

test('valid linked Student and User pair has no cross-collection conflict', () => {
    const s = student(1); const u = user(2, s._id, { email: s.email });
    const claims = [
        { _id: oid(10), kind: 'student_registration', normalizedValue: 'reg-1', ownerType: 'student', ownerId: s._id, state: 'reserved', isRegistrationAlias: false },
        { _id: oid(11), kind: 'email', normalizedValue: s.email, ownerType: 'student', ownerId: s._id, linkedUserId: u._id, state: 'reserved' }
    ];
    assert.deepEqual(analyzeIdentityInventory(inventory({ students: [s], users: [u], claims })).conflicts, []);
});

test('unrelated cross-collection email and Unicode-equivalent registration collisions block the full migration', () => {
    const first = student(1, { registrationNumber: 'REG-A', registrationNumberKey: 'reg-a' });
    const second = student(2, { registrationNumber: 'ＲＥＧ-Ａ', registrationNumberKey: undefined, email: 'other@example.edu' });
    const unrelated = user(3, null, { email: first.email, role: 'staff' });
    const result = analyzeIdentityInventory(inventory({ students: [first, second], users: [unrelated] }));
    assert.ok(result.conflicts.some((x) => x.code === 'duplicate-student-registration'));
    assert.ok(result.conflicts.some((x) => x.code === 'unrelated-cross-collection-email-conflict'));
    assert.equal(result.conflicts.some((x) => Object.hasOwn(x, 'email')), false);
});

test('archived Student ownership is retained only with a claim-backed disabled User link', () => {
    const s = student(1, { isArchived: true, archivedAt: new Date(), roomNumber: null });
    const u = user(2, null, { email: s.email, isActive: false });
    const evidence = { kind: 'email', normalizedValue: s.email, ownerType: 'student', ownerId: s._id, linkedUserId: u._id, state: 'reserved' };
    assert.deepEqual(analyzeIdentityInventory(inventory({ students: [s], users: [u], claims: [evidence] })).conflicts, []);
    assert.ok(analyzeIdentityInventory(inventory({ students: [s], users: [u] })).conflicts.some((x) => x.code === 'ambiguous-archived-user-link'));
});

test('malformed identities, orphan links, and contradictory reserved claims are reported without exposing values', () => {
    const s = student(1, { registrationNumber: '\u0000', email: 'bad-address' });
    const u = user(2, oid(99), { email: 'bad-user-address' });
    const claim = { kind: 'student_registration', normalizedValue: 'not-owned', ownerType: 'student', ownerId: oid(55), state: 'reserved' };
    const result = analyzeIdentityInventory(inventory({ students: [s], users: [u], claims: [claim] }));
    assert.ok(result.conflicts.some((x) => x.code === 'invalid-student-registration'));
    assert.ok(result.conflicts.some((x) => x.code === 'invalid-user-email'));
    assert.ok(result.conflicts.some((x) => x.code === 'orphan-user-student-reference'));
    assert.ok(result.conflicts.some((x) => x.code === 'orphan-or-released-registration-claim'));
    assert.equal(result.conflicts.some((x) => Object.hasOwn(x, 'normalizedValue')), false);
});

test('application claim inventory detects duplicate verified identities and missing verification claims', () => {
    const a = {
        _id: oid(1), registrationNumber: 'REG-X', academicSession: 'Fall 2026',
        registrationNumberKey: 'reg-x', academicSessionKey: 'fall 2026', identityVerificationState: 'verified',
        identityVerifiedBy: oid(9), identityVerifiedAt: new Date(), identityVerificationDescription: 'Institutional record checked.', status: 'Under Review'
    };
    const b = { ...a, _id: oid(2) };
    const result = analyzeIdentityInventory(inventory({ applications: [a, b] }));
    assert.ok(result.conflicts.some((x) => x.code === 'duplicate-verified-application-identity'));
});

test('migration classification distinguishes clean legacy, fully marked, and unrecognized partial identity state', () => {
    assert.equal(classifyIdentityMigrationState(inventory()), 'legacy');
    assert.equal(classifyIdentityMigrationState(inventory({ metadata: [{ _id: IDENTITY_MIGRATION_ID, version: 1, state: 'complete' }] })), 'complete');
    assert.equal(classifyIdentityMigrationState(inventory({ metadata: [{ _id: 'unexpected-migration-record', version: 1, state: 'complete' }] })), 'partial');
    assert.equal(classifyIdentityMigrationState(inventory({ metadata: [
        { _id: IDENTITY_MIGRATION_ID, version: 1, state: 'complete' },
        { _id: 'unexpected-migration-record', version: 1, state: 'complete' }
    ] })), 'partial');
    assert.equal(classifyIdentityMigrationState(inventory({ students: [student(1)] })), 'partial');
    assert.equal(classifyIdentityMigrationState(inventory({ claims: [{ _id: oid(12) }] })), 'partial');
    assert.equal(classifyIdentityMigrationState(inventory({ metadata: [{ _id: IDENTITY_MIGRATION_ID, version: 1, state: 'applying' }] })), 'partial');
});

test('identity indexes are exactly represented and missing, partial, or obsolete definitions are not accepted', async () => {
    const good = makeIndexDb();
    const inspected = await inspectIdentityIndexes(good.db, MODELS);
    assert.equal(inspected.missing.length, 0);
    assert.equal(inspected.obsolete.length, 0);
    const missing = makeIndexDb({ omitIndex: { collection: 'identityclaims', keys: { kind: 1, normalizedValue: 1 } } });
    assert.ok((await inspectIdentityIndexes(missing.db, MODELS)).missing.some((x) => x.collection === 'identityclaims'));
    const partialObsolete = makeIndexDb({ obsoleteIndexes: [{ key: { registrationNumber: 1, academicSession: 1 }, unique: true, partialFilterExpression: { status: 'Pending' } }] });
    await assert.rejects(inspectIdentityIndexes(partialObsolete.db, MODELS), /unexpected partial/i);
});

test('MongoDB omitted default simple collation is compatible while non-simple collation remains incompatible', async () => {
    const simple = makeIndexDb();
    for (const entries of simple.indexes.values()) {
        for (const entry of entries) {
            if (entry.collation?.locale === 'simple') delete entry.collation;
        }
    }
    const inspected = await inspectIdentityIndexes(simple.db, MODELS);
    assert.equal(inspected.missing.length, 0);
    assert.equal(inspected.obsolete.length, 0);

    const incompatible = makeIndexDb();
    const identityIndexes = incompatible.indexes.get('identityclaims');
    const target = identityIndexes.find((entry) => Object.hasOwn(entry, 'collation'));
    assert.ok(target, 'a schema index declares a collation');
    target.collation = { locale: 'en', strength: 2 };
    await assert.rejects(inspectIdentityIndexes(incompatible.db, MODELS), /incompatible index/i);
});

test('identity database readiness requires complete migration metadata and all consistent unique indexes', async () => {
    const db = makeIndexDb().db;
    assert.equal((await verifyIdentityDatabaseReadiness({ db })).ready, true);
    const missingMetadata = makeIndexDb();
    missingMetadata.db.collection = (name) => ({
        listIndexes: () => ({ toArray: async () => missingMetadata.indexes.get(name) || [] }),
        find: () => ({ toArray: async () => [] })
    });
    await assert.rejects(verifyIdentityDatabaseReadiness({ db: missingMetadata.db }), /migration is incomplete/i);
    const unknownMetadata = makeIndexDb({ metadata: [], documents: { [METADATA_COLLECTION]: [
        { _id: IDENTITY_MIGRATION_ID, version: 1, state: 'complete' },
        { _id: 'unexpected-migration-record', version: 1, state: 'complete' }
    ] } });
    await assert.rejects(verifyIdentityDatabaseReadiness({ db: unknownMetadata.db }), /unknown or duplicate/i);
});

test('identity inventory uses projections and does not retrieve credential or personal fields', async () => {
    const calls = [];
    const db = {
        listCollections: () => ({ toArray: async () => [{ name: 'students' }, { name: 'academicsessions' }, { name: 'users' }] }),
        collection(name) { return { find: (_filter, options) => { calls.push({ name, projection: options.projection }); return { toArray: async () => [] }; } }; }
    };
    await loadIdentityInventory(db);
    assert.deepEqual(calls.map((x) => x.name), ['students', 'academicsessions', 'users']);
    assert.equal(calls.some((x) => Object.keys(x.projection).some((key) => /password|accessSecretHash|token|secret/i.test(key))), false);
});

test('empty bootstrap is explicit and only allowed in apply mode with a separately confirmed empty target', () => {
    const confirmations = { target: 'DEVELOPMENT:hostel_management_system', backup: true, quiescent: true, applicationTrafficDisabled: true, developmentAcknowledged: true, empty: 'DEVELOPMENT:hostel_management_system:EMPTY' };
    assert.throws(() => validateTarget({ targetName: 'development', mode: 'dry-run', uri: devUri, env, initializeEmpty: true, confirmations }), /only with explicit apply/i);
    assert.equal(validateTarget({ targetName: 'development', mode: 'apply', uri: devUri, env, initializeEmpty: true, confirmations }).initializeEmpty, true);
});

test('empty identity bootstrap checks every discovered non-system collection, including unknown collections', async () => {
    let countCalls = 0;
    const db = { collection(name) { return { countDocuments: async () => { countCalls += 1; return name === 'unrelated_archive' ? 1 : 0; } }; } };
    const emptyInventory = { collections: new Set(['students', 'users', 'unrelated_archive', 'system.profile']) };
    await assert.rejects(assertEmptyDatabase(db, emptyInventory), /target contains existing records/i);
    assert.equal(countCalls, 3, 'the check includes every non-system collection and ignores MongoDB system collections');
});
