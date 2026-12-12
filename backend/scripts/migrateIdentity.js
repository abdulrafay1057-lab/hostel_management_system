'use strict';

const mongoose = require('mongoose');
const User = require('../models/User');
const Student = require('../models/Student');
const HostelApplication = require('../models/HostelApplication');
const IdentityClaim = require('../models/IdentityClaim');
const Activity = require('../models/Activity');
const { REQUIRED_INDEXES } = require('../config/indexReadiness');
const { normalizeAcademicSessionKey, normalizeApplicationIdentitySessionKey, normalizeEmailKey, normalizeRegistrationNumberKey } = require('../utils/canonicalIdentity');
const {
    APPLICATION_COLLECTION, CLAIM_COLLECTION, CORE_COLLECTIONS, IDENTITY_MIGRATION_ID, MAX_TRANSACTION_WRITES,
    METADATA_COLLECTION, TARGETS, IdentityMigrationError, analyzeIdentityInventory, classifyIdentityMigrationState, inspectIdentityIndexes,
    compatibleIndex, loadIdentityInventory, parseCliArguments, validateTarget, verifyIdentityDatabaseReadiness
} = require('../utils/identityMigration');
const { verifyAcademicDemoTopology } = require('../utils/academicDemoTarget');

const MAX_COMMIT_TIME_MS = 30_000;
const MODELS = Object.freeze({ User, Student, HostelApplication, IdentityClaim, Activity });
const namesByCoreModel = Object.freeze({ ...CORE_COLLECTIONS });
const obsoleteApplicationIndex = (keys) => Object.keys(keys || {}).length === 2
    && ((keys.registrationNumber === 1 && keys.academicSession === 1)
        || (keys.registrationNumberKey === 1 && keys.academicSessionKey === 1));
const migrationError = (message, code) => new IdentityMigrationError(message, code);

const verifyTargetTopology = async (connection, target) => {
    if (target.atlas === true) return verifyAcademicDemoTopology(connection);
    if (!connection?.db || connection.name !== target.database || connection.host !== target.host
        || Number(connection.port) !== target.port || typeof connection.startSession !== 'function') {
        throw migrationError('Connected database identity does not match the explicitly selected identity migration target.');
    }
    let hello; let status;
    try {
        hello = await connection.db.admin().command({ hello: 1 });
        status = await connection.db.admin().command({ replSetGetStatus: 1 });
    } catch {
        throw migrationError('Replica-set identity and writable-primary status could not be independently verified.');
    }
    const members = Array.isArray(status.members) ? status.members : [];
    if (hello.setName !== target.replicaSet || hello.isWritablePrimary !== true || status.set !== target.replicaSet
        || members.length !== 1 || members[0].health !== 1 || members[0].state !== 1 || members[0].self !== true) {
        throw migrationError('The identity migration target must be the expected single-member writable replica-set primary.');
    }
    let session; let failed = false;
    try {
        session = await connection.startSession();
        await session.withTransaction(async () => {
            await connection.db.collection(namesByCoreModel.User).findOne({}, { projection: { _id: 1 }, session });
        }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary', maxCommitTimeMS: MAX_COMMIT_TIME_MS });
    } catch { failed = true; }
    if (session) {
        try { await session.endSession(); } catch { failed = true; }
    }
    if (failed) throw migrationError('The read-only transaction capability probe failed; no migration inventory or write was performed.');
    return true;
};

const assertEmptyDatabase = async (db, inventory) => {
    const all = [...inventory.collections].filter((name) => !name.startsWith('system.'));
    for (const name of all) {
        if (await db.collection(name).countDocuments({}) !== 0) throw migrationError('Explicit empty bootstrap refused because the target contains existing records. No data was changed.');
    }
};

const indexOptions = (options = {}) => {
    const result = {};
    for (const key of ['unique', 'sparse', 'partialFilterExpression', 'collation', 'expireAfterSeconds']) {
        if (options[key] !== undefined) result[key] = options[key];
    }
    return result;
};
const ensureCollection = async (db, name) => {
    try { await db.createCollection(name); }
    catch (error) {
        if (error?.code !== 48 && error?.codeName !== 'NamespaceExists') throw migrationError('An explicitly required identity collection could not be prepared.');
    }
};

const prepareIdentityIndexes = async (db, plan, { initializeEmpty = false } = {}) => {
    const collections = new Set(plan.names);
    const emptyCoreRequirements = initializeEmpty ? REQUIRED_INDEXES.map((item) => ({
        collection: namesByCoreModel[item.model] || `${item.model.toLowerCase()}s`, keys: item.keys,
        options: { unique: item.unique, sparse: item.sparse, partialFilterExpression: item.partialFilterExpression },
        label: `${item.model}.${Object.keys(item.keys).join('+')}`
    })) : [];
    const additions = [...emptyCoreRequirements, ...plan.requirements];
    // Claims and canonical Student keys are established before the two obsolete application uniqueness rules are removed.
    for (const item of additions.filter((x) => x.collection === CLAIM_COLLECTION || x.collection === 'students')) {
        if (!collections.has(item.collection)) { await ensureCollection(db, item.collection); collections.add(item.collection); }
        const existing = await db.collection(item.collection).listIndexes().toArray().catch(() => []);
        if (existing.some((index) => compatibleIndex(index, item))) continue;
        try { await db.collection(item.collection).createIndex(item.keys, indexOptions(item.options)); }
        catch { throw migrationError(`Additive identity index preparation failed for ${item.label}; inspect existing indexes before retrying.`); }
    }
    const claimIndexes = await db.collection(CLAIM_COLLECTION).listIndexes().toArray();
    const requiredClaimKey = { kind: 1, normalizedValue: 1 };
    const requiredClaimOwner = { kind: 1, ownerType: 1, ownerId: 1 };
    const requiredClaims = plan.requirements.filter((item) => item.collection === CLAIM_COLLECTION);
    if (requiredClaims.some((item) => !claimIndexes.some((actual) => compatibleIndex(actual, item)))
        || !claimIndexes.some((x) => JSON.stringify(Object.entries(x.key)) === JSON.stringify(Object.entries(requiredClaimKey)) && x.unique === true && x.partialFilterExpression?.state === 'reserved')
        || !claimIndexes.some((x) => JSON.stringify(Object.entries(x.key)) === JSON.stringify(Object.entries(requiredClaimOwner)) && x.unique === true && x.partialFilterExpression?.state === 'reserved')) {
        throw migrationError('Verified reserved-claim uniqueness was not established; obsolete application indexes were retained.');
    }
    // Only the two exact, approved obsolete unique definitions can be removed, and only after the claim guard is verified.
    const appExists = collections.has(APPLICATION_COLLECTION);
    if (appExists) {
        const app = db.collection(APPLICATION_COLLECTION);
        const indexes = await app.listIndexes().toArray();
        for (const old of indexes.filter((x) => x.unique === true && obsoleteApplicationIndex(x.key))) {
            const exact = (old.key.registrationNumber === 1 && old.key.academicSession === 1 && Object.keys(old.key).length === 2)
                || (old.key.registrationNumberKey === 1 && old.key.academicSessionKey === 1 && Object.keys(old.key).length === 2);
            const simple = !old.collation || (old.collation.locale === 'simple' && Object.keys(old.collation).length === 1);
            if (!exact || old.partialFilterExpression || old.sparse || old.expireAfterSeconds !== undefined || !simple) throw migrationError('An unexpected application unique index prevents the approved identity transition.');
            await app.dropIndex(old.name);
        }
    }
    for (const item of additions) {
        if (!collections.has(item.collection)) { await ensureCollection(db, item.collection); collections.add(item.collection); }
        const current = await db.collection(item.collection).listIndexes().toArray();
        if (current.some((index) => compatibleIndex(index, item))) continue;
        try { await db.collection(item.collection).createIndex(item.keys, indexOptions(item.options)); }
        catch { throw migrationError(`Additive identity index preparation failed for ${item.label}; inspect existing indexes before retrying.`); }
    }
    // Confirm there are no obsolete app unique definitions and that all required indexes now match.
    const final = await inspectIdentityIndexes(db, MODELS, { allowEmptyBootstrap: initializeEmpty });
    if (final.missing.length || final.obsolete.length) throw migrationError('Identity index preparation did not reach a fully verified state.');
    return true;
};

const getIndexDefinitions = async (db, allowEmptyBootstrap) => inspectIdentityIndexes(db, MODELS, { allowEmptyBootstrap });

const executeMigrationTransaction = async (connection, work) => {
    let session; let failure; let outcome = 'not-committed';
    try {
        session = await connection.startSession();
        await session.withTransaction(async () => work(session), {
            readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary', maxCommitTimeMS: MAX_COMMIT_TIME_MS
        });
        outcome = 'committed';
    } catch (error) {
        if (error?.codeName === 'UnknownTransactionCommitResult' || error?.hasErrorLabel?.('UnknownTransactionCommitResult')) {
            failure = migrationError('Identity migration commit outcome is uncertain. Keep application traffic disabled and inspect persisted state read-only before any retry.', 'IDENTITY_MIGRATION_OUTCOME_UNCERTAIN');
        } else failure = error instanceof IdentityMigrationError ? error : migrationError('Identity migration transaction failed. Preserve the backup and inspect state read-only before retrying.');
    }
    if (session) {
        try { await session.endSession(); }
        catch { failure = failure || migrationError(outcome === 'committed' ? 'Identity migration committed but session cleanup failed; verify state read-only.' : 'Identity migration session cleanup failed; verify persisted state read-only.'); }
    }
    if (failure) throw failure;
};

const createClaimDocs = (inventory, analysis, now = new Date()) => {
    const studentsById = new Map(inventory.students.map((x) => [String(x._id), x]));
    const usersById = new Map(inventory.users.map((x) => [String(x._id), x]));
    const linkedByStudent = new Map(inventory.users.filter((x) => x.studentId).map((x) => [String(x.studentId), x]));
    const currentKeys = new Set(inventory.claims.filter((x) => x.state === 'reserved').map((x) => `${x.kind}:${x.ownerType}:${x.ownerId}:${x.normalizedValue}`));
    const docs = [];
    const linkBackfills = [];
    const add = (doc) => {
        const key = `${doc.kind}:${doc.ownerType}:${doc.ownerId}:${doc.normalizedValue}`;
        if (currentKeys.has(key)) return;
        if (inventory.claims.some((x) => x.kind === doc.kind && x.normalizedValue === doc.normalizedValue && x.state === 'reserved')) {
            throw migrationError('An identity reservation is already owned by another record; no document backfill was started.');
        }
        currentKeys.add(key); docs.push({ ...doc, state: 'reserved', createdAt: now, updatedAt: now });
    };
    for (const student of inventory.students) {
        const studentId = String(student._id);
        const registration = normalizeRegistrationNumberKey(student.registrationNumber);
        const email = normalizeEmailKey(student.email);
        add({ kind: 'student_registration', normalizedValue: registration, ownerType: 'student', ownerId: student._id, isRegistrationAlias: false });
        const linked = linkedByStudent.get(studentId);
        const priorEmailClaim = inventory.claims.find((x) => x.kind === 'email' && x.ownerType === 'student' && String(x.ownerId) === studentId && x.state === 'reserved');
        const linkedUserId = linked?._id || priorEmailClaim?.linkedUserId;
        if (linkedUserId) {
            const linkedUser = usersById.get(String(linkedUserId));
            if (!linkedUser) throw migrationError('A historical Student/User association has no matching User record.');
            const sameEmail = normalizeEmailKey(linkedUser.email) === email;
            if (!sameEmail) throw migrationError('A Student and linked User have different canonical email ownership.');
        }
        if (linked && priorEmailClaim && !priorEmailClaim.linkedUserId) linkBackfills.push({ claimId: priorEmailClaim._id, studentId: student._id, userId: linked._id });
        add({ kind: 'email', normalizedValue: email, ownerType: 'student', ownerId: student._id, ...(linkedUserId ? { linkedUserId } : {}), isRegistrationAlias: false });
    }
    const ownedStudentUsers = new Set([...linkedByStudent.values()].map((x) => String(x._id)));
    for (const user of inventory.users) {
        if (ownedStudentUsers.has(String(user._id))) continue;
        const hasHistoricalStudentClaim = inventory.claims.some((claim) => claim.kind === 'email' && claim.ownerType === 'student' && String(claim.linkedUserId || '') === String(user._id));
        if (hasHistoricalStudentClaim) continue;
        add({ kind: 'email', normalizedValue: normalizeEmailKey(user.email), ownerType: 'user', ownerId: user._id, isRegistrationAlias: false });
    }
    for (const app of inventory.applications) {
        if (app.identityVerificationState !== 'verified') continue;
        const key = normalizeApplicationIdentitySessionKey(app.registrationNumber, app.academicSession);
        add({ kind: 'verified_application', normalizedValue: key, ownerType: 'hostel_application', ownerId: app._id, createdBy: app.identityVerifiedBy, isRegistrationAlias: false });
    }
    return { docs, linkBackfills };
};

const applyDocumentBackfill = async ({ connection, inventory, analysis, models = MODELS }) => {
    const db = connection.db;
    const names = inventory.collections;
    const { docs: claimDocs, linkBackfills } = createClaimDocs(inventory, analysis);
    const writeCount = inventory.students.length * 2 + inventory.users.length + inventory.applications.length + claimDocs.length + linkBackfills.length + 2;
    if (writeCount > MAX_TRANSACTION_WRITES) throw migrationError('Identity migration exceeds the bounded transaction write limit; a separately designed resumable migration is required.');
    await executeMigrationTransaction(connection, async (session) => {
        const current = await loadIdentityInventory(db, { session, collections: inventory.collections });
        const currentAnalysis = analyzeIdentityInventory(current);
        if (current.fingerprint !== inventory.fingerprint || currentAnalysis.conflicts.length) throw migrationError('Identity records changed after preflight; the transaction will abort without applying the stale plan.');
        for (const student of current.students) {
            const email = normalizeEmailKey(student.email); const key = normalizeRegistrationNumberKey(student.registrationNumber);
            const result = await db.collection(CORE_COLLECTIONS.Student).updateOne({ _id: student._id, registrationNumber: student.registrationNumber, email: student.email },
                { $set: { registrationNumberKey: key, email } }, { session });
            if (result.matchedCount !== 1) throw migrationError('A Student changed after identity preflight; the transaction will abort.');
        }
        for (const user of current.users) {
            const email = normalizeEmailKey(user.email);
            if (email !== user.email) {
                const result = await db.collection(CORE_COLLECTIONS.User).updateOne({ _id: user._id, email: user.email }, { $set: { email } }, { session });
                if (result.matchedCount !== 1) throw migrationError('A User changed after identity preflight; the transaction will abort.');
            }
        }
        for (const app of current.applications) {
            const registrationNumberKey = normalizeRegistrationNumberKey(app.registrationNumber);
            const academicSessionKey = normalizeAcademicSessionKey(app.academicSession);
            if (registrationNumberKey !== app.registrationNumberKey || academicSessionKey !== app.academicSessionKey) {
                const filter = { _id: app._id, registrationNumber: app.registrationNumber, academicSession: app.academicSession };
                filter.registrationNumberKey = app.registrationNumberKey === undefined ? { $exists: false } : app.registrationNumberKey;
                filter.academicSessionKey = app.academicSessionKey === undefined ? { $exists: false } : app.academicSessionKey;
                const result = await db.collection(APPLICATION_COLLECTION).updateOne(filter, { $set: { registrationNumberKey, academicSessionKey } }, { session });
                if (result.matchedCount !== 1) throw migrationError('An application changed after identity preflight; the transaction will abort.');
            }
            const verifiedKey = normalizeApplicationIdentitySessionKey(registrationNumberKey, academicSessionKey);
            if (app.identityVerificationState === 'verified') {
                const existing = current.claims.find((claim) => claim.kind === 'verified_application' && claim.ownerType === 'hostel_application' && String(claim.ownerId) === String(app._id) && claim.state === 'reserved');
                if (existing && existing.normalizedValue !== verifiedKey) throw migrationError('Verified application claim does not match the verified identity; migration stopped.');
            }
        }
        for (const link of linkBackfills) {
            const result = await db.collection(CLAIM_COLLECTION).updateOne({ _id: link.claimId, kind: 'email', ownerType: 'student', ownerId: link.studentId, state: 'reserved', linkedUserId: { $exists: false } },
                { $set: { linkedUserId: link.userId, updatedAt: new Date() } }, { session });
            if (result.matchedCount !== 1) throw migrationError('A Student email claim changed after identity preflight; the transaction will abort.');
        }
        if (claimDocs.length) await models.IdentityClaim.create(claimDocs, { session, ordered: true });
        const [activity] = await models.Activity.create([{
            text: 'Canonical identity migration completed', tone: 'brand', actorType: 'system', actorName: 'Identity migration utility',
            action: 'identity.migration.complete', resourceType: 'identity_migration', resourceId: IDENTITY_MIGRATION_ID
        }], { session });
        const metadataUpdate = await db.collection(METADATA_COLLECTION).updateOne(
            { _id: IDENTITY_MIGRATION_ID, version: 1, state: 'applying', planDigest: inventory.fingerprint },
            { $set: { state: 'complete', completedAt: new Date(), activityId: activity._id } },
            { session }
        );
        if (metadataUpdate.matchedCount !== 1) throw migrationError('Migration intent metadata changed; the transaction will abort.');
    });
};

const safeSummary = (inventory, analysis, indexPlan, mode, targetName) => ({
    mode, target: targetName, inventory: { students: inventory.students.length, users: inventory.users.length, applications: inventory.applications.length, claims: inventory.claims.length },
    conflicts: analysis.conflicts, conflictCount: analysis.conflicts.length,
    planned: { ...analysis.plan, planDigest: undefined },
    indexesToPrepare: indexPlan.missing.map((x) => ({ label: x.label, collection: x.collection, keys: x.keys, options: x.options })),
    obsoleteApplicationUniqueIndexes: indexPlan.obsolete.map((x) => ({ collection: x.collection, name: x.name, keys: x.keys })),
    writesPerformed: false
});

const runIdentityMigration = async ({ connection, targetName, mode, uri, env = process.env, confirmations = {}, initializeEmpty = false, models = MODELS } = {}) => {
    const target = validateTarget({ targetName, mode, uri, env, confirmations, initializeEmpty });
    await verifyTargetTopology(connection, target);
    const inventory = await loadIdentityInventory(connection.db);
    const migrationState = classifyIdentityMigrationState(inventory);
    const existingMetadata = inventory.metadata.find((x) => x._id === IDENTITY_MIGRATION_ID);
    if (migrationState === 'complete') {
        if (existingMetadata.version === 1 && existingMetadata.state === 'complete') {
            const ready = await verifyIdentityDatabaseReadiness({ db: connection.db, models });
            return { state: 'verified-no-op', ready, writesPerformed: false };
        }
    }
    if (migrationState === 'partial') throw migrationError('Identity records or metadata show an unrecognized partial migration state; stop for independent read-only recovery review.');
    const emptyInit = initializeEmpty;
    if (emptyInit) await assertEmptyDatabase(connection.db, inventory);
    const analysis = analyzeIdentityInventory(inventory);
    const indexPlan = await getIndexDefinitions(connection.db, emptyInit);
    if (analysis.conflicts.length) return { state: 'blocked', conflictCount: analysis.conflicts.length, conflicts: analysis.conflicts, writesPerformed: false };
    if (mode === 'dry-run') return safeSummary(inventory, analysis, indexPlan, mode, target.name);
    if (inventory.applications.length && !inventory.collections.has(APPLICATION_COLLECTION)) throw migrationError('Application inventory is unavailable; migration was stopped.');
    await ensureCollection(connection.db, METADATA_COLLECTION);
    const beforeIndexChanges = await loadIdentityInventory(connection.db);
    if (beforeIndexChanges.fingerprint !== inventory.fingerprint) throw migrationError('Identity data changed after preflight; no index changes or document backfill were performed.');
    try {
        await connection.db.collection(METADATA_COLLECTION).insertOne({
            _id: IDENTITY_MIGRATION_ID, version: 1, state: 'applying', startedAt: new Date(), planDigest: beforeIndexChanges.fingerprint
        });
    } catch {
        throw migrationError('Durable migration intent could not be recorded. Inspect migration metadata before retrying.');
    }
    // Persist the applying marker before the first physical index modification.
    // Any interruption in index DDL now classifies as partial and cannot be retried automatically.
    await prepareIdentityIndexes(connection.db, indexPlan, { initializeEmpty: emptyInit });
    await ensureCollection(connection.db, 'activities');
    const afterIndexChanges = await loadIdentityInventory(connection.db);
    if (afterIndexChanges.fingerprint !== beforeIndexChanges.fingerprint) throw migrationError('Identity data changed during index preparation; no document backfill was performed. The applying marker requires read-only investigation.');
    await applyDocumentBackfill({ connection, inventory: afterIndexChanges, analysis });
    const ready = await verifyIdentityDatabaseReadiness({ db: connection.db, models });
    return { state: 'applied-and-verified', ready, writesPerformed: true, ...analysis.plan };
};

const main = async (argv = process.argv.slice(2), env = process.env) => {
    const args = parseCliArguments(argv);
    const uri = env.HMS_IDENTITY_MIGRATION_URI;
    const target = validateTarget({ targetName: args.targetName, mode: args.mode, uri, env, confirmations: args.confirmations, initializeEmpty: args.initializeEmpty });
    mongoose.set('autoIndex', false); mongoose.set('autoCreate', false);
    let failure;
    try {
        await mongoose.connect(uri, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10_000, connectTimeoutMS: 5_000, socketTimeoutMS: 30_000 });
        const result = await runIdentityMigration({ connection: mongoose.connection, targetName: target.name, mode: target.mode, uri: target.uri, env, confirmations: args.confirmations, initializeEmpty: args.initializeEmpty });
        process.stdout.write(`${JSON.stringify({ ...result, target: target.name }, null, 2)}\n`);
        if (result.state === 'blocked') process.exitCode = 2;
        return result;
    } catch (error) { failure = error; throw error; }
    finally {
        if (mongoose.connection.readyState !== 0) {
            try { await mongoose.disconnect(); }
            catch { if (failure instanceof IdentityMigrationError) failure.message += ' MongoDB connection cleanup also failed; inspect the target read-only.'; else if (!failure) throw migrationError('Migration finished but MongoDB disconnect failed; inspect the target read-only.'); }
        }
    }
};

if (require.main === module) main().catch((error) => {
    const message = error instanceof IdentityMigrationError ? error.message : 'Identity migration failed during a database operation; keep application traffic disabled and inspect state read-only.';
    process.stderr.write(`${error?.code === 'IDENTITY_MIGRATION_OUTCOME_UNCERTAIN' ? 'IDENTITY_MIGRATION_OUTCOME_UNCERTAIN' : 'IDENTITY_MIGRATION_ERROR'}: ${message}\n`);
    process.exitCode = 1;
});

module.exports = { MODELS, MAX_COMMIT_TIME_MS, applyDocumentBackfill, assertEmptyDatabase, createClaimDocs, executeMigrationTransaction, main, prepareIdentityIndexes, runIdentityMigration, verifyTargetTopology };
