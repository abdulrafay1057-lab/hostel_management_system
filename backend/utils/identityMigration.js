'use strict';

const crypto = require('node:crypto');
const isDeepStrictEqual = require('node:util').isDeepStrictEqual;
const { normalizeAcademicSessionKey, normalizeApplicationIdentitySessionKey, normalizeEmailKey, normalizeRegistrationNumberKey } = require('./canonicalIdentity');
const { REQUIRED_INDEXES } = require('../config/indexReadiness');
const { OBSOLETE_UNCONDITIONAL_IDENTITY_INDEXES } = require('../config/applicationIndexReadiness');
const User = require('../models/User');
const Student = require('../models/Student');
const HostelApplication = require('../models/HostelApplication');
const IdentityClaim = require('../models/IdentityClaim');
const AcademicSession = require('../models/AcademicSession');
const { DATABASE: ACADEMIC_DEMO_DATABASE, validateAcademicDemoTarget } = require('./academicDemoTarget');

const TARGETS = Object.freeze({
    development: Object.freeze({ host: '127.0.0.1', port: 27017, database: 'hostel_management_system', replicaSet: 'hmsDevRs', nodeEnv: 'development' }),
    integration: Object.freeze({ host: '127.0.0.1', port: 27018, database: 'hms_test_integration', replicaSet: 'hmsTestRs', nodeEnv: 'test' }),
    rehearsal: Object.freeze({ host: '127.0.0.1', port: 27018, database: 'hms_test_identity_migration', replicaSet: 'hmsTestRs', nodeEnv: 'test' }),
    demo: Object.freeze({ host: '127.0.0.1', port: 27018, database: 'hms_demo', replicaSet: 'hmsTestRs', nodeEnv: 'test' }),
    demo_v2: Object.freeze({ host: '127.0.0.1', port: 27018, database: 'hms_demo_v2', replicaSet: 'hmsTestRs', nodeEnv: 'test' })
});
const EMPTY_DEMO_TARGETS = Object.freeze(['demo', 'demo_v2']);
const IDENTITY_MIGRATION_ID = 'canonical-identity-v1';
const MAX_TRANSACTION_WRITES = 10_000;
const CORE_COLLECTIONS = Object.freeze({ User: 'users', RegistrationCode: 'registrationcodes', Student: 'students', Room: 'rooms', Payment: 'payments', MaintenanceTicket: 'maintenancetickets', Hostel: 'hostels', Bed: 'beds', Allotment: 'allotments', RenewalRequest: 'renewalrequests', TransferRequest: 'transferrequests', VisitorVisit: 'visitorvisits', Notice: 'notices', Complaint: 'complaints', AcademicSession: 'academicsessions', FeeStructure: 'feestructures', FeeLiability: 'feeliabilities', AuthSession: 'authsessions', HostelService: 'hostelservices', ServiceRequest: 'servicerequests' });
const APPLICATION_COLLECTION = 'hostelapplications';
const CLAIM_COLLECTION = 'identityclaims';
const METADATA_COLLECTION = 'identitymigrationmetadata';
const DEFAULT_MODELS = Object.freeze({ User, Student, HostelApplication, IdentityClaim, AcademicSession });

class IdentityMigrationError extends Error {
    constructor(message, code = 'IDENTITY_MIGRATION_BLOCKED') { super(message); this.name = 'IdentityMigrationError'; this.code = code; }
}
const fail = (message, code) => { throw new IdentityMigrationError(message, code); };

const validateTarget = ({ targetName, mode, uri, env = process.env, confirmations = {}, initializeEmpty = false }) => {
    if (targetName === 'academic_demo') {
        const target = validateAcademicDemoTarget({ uri, env, confirmations, mode });
        if (initializeEmpty !== (mode === 'apply')) fail('The hosted academic demo supports only empty bootstrap apply or a read-only dry run.');
        return Object.freeze({ name: targetName, host: target.host, port: null, database: ACADEMIC_DEMO_DATABASE, replicaSet: null,
            nodeEnv: 'test', mode, uri, initializeEmpty, atlas: true });
    }
    const target = TARGETS[targetName];
    if (!target) fail('Select the explicitly approved development, integration, rehearsal, or demo target.');
    if (!['dry-run', 'apply'].includes(mode)) fail('Select an explicit dry-run or apply mode.');
    if (env.NODE_ENV !== target.nodeEnv) fail(`The selected target requires NODE_ENV=${target.nodeEnv}.`);
    if (typeof uri !== 'string' || !uri || uri.trim() !== uri) fail('Supply an explicit target URI with HMS_IDENTITY_MIGRATION_URI; MONGO_URI is never used as a fallback.');
    let parsed;
    try { parsed = new URL(uri); } catch { fail('The explicit migration URI is malformed.'); }
    const entries = [...parsed.searchParams.entries()];
    if (parsed.protocol !== 'mongodb:' || parsed.hostname !== target.host || parsed.port !== String(target.port)
        || parsed.pathname !== `/${target.database}` || parsed.username || parsed.password || parsed.hash
        || entries.length !== 1 || entries[0][0] !== 'replicaSet' || entries[0][1] !== target.replicaSet) {
        fail(`The URI does not match the approved ${targetName} host, port, database, and replica set.`);
    }
    if (initializeEmpty && mode !== 'apply') fail('Empty identity bootstrap is available only with explicit apply mode.');
    if (mode === 'apply') {
        const expected = `${targetName.toUpperCase()}:${target.database}`;
        if (EMPTY_DEMO_TARGETS.includes(targetName)) {
            if (confirmations.target !== expected || confirmations.demoBootstrap !== true || !initializeEmpty
                || confirmations.empty !== `${expected}:EMPTY` || confirmations.quiescent !== true
                || confirmations.applicationTrafficDisabled !== true || env.APPLICATIONS_ENABLED !== 'false') {
                fail('Demo bootstrap requires its exact target, empty-inventory confirmation, explicit demo confirmation, and APPLICATIONS_ENABLED=false.');
            }
        } else if (confirmations.target !== expected || confirmations.backup !== true || confirmations.quiescent !== true || confirmations.applicationTrafficDisabled !== true) {
            fail(`Apply requires --confirm-target=${expected}, --verified-backup-confirmed, --maintenance-window-confirmed, and --application-traffic-disabled-confirmed.`);
        }
        if (env.APPLICATIONS_ENABLED === 'true') fail('Identity migration is blocked while APPLICATIONS_ENABLED=true. Disable application traffic before any apply operation.');
        if (targetName === 'development' && !confirmations.developmentAcknowledged) fail('Development apply requires --development-target-confirmed.');
        if (initializeEmpty && confirmations.empty !== `${expected}:EMPTY`) fail(`Empty bootstrap requires --confirm-empty=${expected}:EMPTY.`);
    }
    return Object.freeze({ ...target, name: targetName, mode, uri, initializeEmpty });
};

const parseCliArguments = (argv) => {
    const result = { targetName: null, mode: null, confirmations: {}, initializeEmpty: false };
    for (const arg of argv) {
        if (arg.startsWith('--target=')) result.targetName = arg.slice(9);
        else if (arg.startsWith('--mode=')) result.mode = arg.slice(7);
        else if (arg.startsWith('--confirm-target=')) result.confirmations.target = arg.slice(17);
        else if (arg === '--verified-backup-confirmed') result.confirmations.backup = true;
        else if (arg === '--maintenance-window-confirmed') result.confirmations.quiescent = true;
        else if (arg === '--application-traffic-disabled-confirmed') result.confirmations.applicationTrafficDisabled = true;
        else if (arg === '--development-target-confirmed') result.confirmations.developmentAcknowledged = true;
        else if (arg === '--demo-bootstrap-confirmed') result.confirmations.demoBootstrap = true;
        else if (arg === '--initialize-empty') result.initializeEmpty = true;
        else if (arg.startsWith('--confirm-empty=')) result.confirmations.empty = arg.slice(16);
        else fail('Unknown identity migration command-line option.');
    }
    if (!result.targetName || !result.mode) fail('Both --target=<development|integration|rehearsal|demo> and --mode=<dry-run|apply> are required.');
    return result;
};

const getCollectionNames = async (db) => new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name));
const readCollection = async (db, names, name, projection, session) => names.has(name)
    ? db.collection(name).find({}, { ...(projection ? { projection } : {}), ...(session ? { session } : {}) }).toArray()
    : [];

const identityFingerprint = (inventory) => crypto.createHash('sha256').update(JSON.stringify({
    students: inventory.students.map((x) => [String(x._id), x.registrationNumber, x.registrationNumberKey, x.email, x.isArchived === true, x.archivedAt || null]).sort((a, b) => a[0].localeCompare(b[0])),
    academicSessions: (inventory.academicSessions || []).map((x) => [String(x._id), x.name, x.semester, x.year, x.status, x.startDate || null, x.endDate || null]).sort((a, b) => a[0].localeCompare(b[0])),
    users: inventory.users.map((x) => [String(x._id), x.email, x.role, Boolean(x.isActive), x.studentId ? String(x.studentId) : null]).sort((a, b) => a[0].localeCompare(b[0])),
    applications: inventory.applications.map((x) => [String(x._id), x.registrationNumber, x.academicSession, x.registrationNumberKey, x.academicSessionKey, x.identityVerificationState, x.identityVerifiedBy ? String(x.identityVerifiedBy) : null, x.identityVerifiedAt || null, x.status, x.studentId ? String(x.studentId) : null]).sort((a, b) => a[0].localeCompare(b[0])),
    claims: inventory.claims.map((x) => [String(x._id), x.kind, x.normalizedValue, x.ownerType, String(x.ownerId), x.linkedUserId ? String(x.linkedUserId) : null, x.createdBy ? String(x.createdBy) : null, x.state, x.isRegistrationAlias === true, x.aliasRecordedBy ? String(x.aliasRecordedBy) : null, x.aliasRecordedAt || null, x.aliasReason || null, x.releasedAt || null, x.releasedBy ? String(x.releasedBy) : null, x.releaseReason || null]).sort((a, b) => a[0].localeCompare(b[0]))
})).digest('hex');

const loadIdentityInventory = async (db, { session, collections: knownCollections } = {}) => {
    // Collection discovery is deliberately outside any transaction; MongoDB disallows
    // listCollections in a transaction. Transactional callers pass the preflight set.
    const collections = knownCollections || await getCollectionNames(db);
    const inventory = {
        collections,
        students: await readCollection(db, collections, CORE_COLLECTIONS.Student, { _id: 1, registrationNumber: 1, registrationNumberKey: 1, email: 1, isArchived: 1, archivedAt: 1 }, session),
        academicSessions: await readCollection(db, collections, CORE_COLLECTIONS.AcademicSession, { _id: 1, name: 1, semester: 1, year: 1, status: 1, startDate: 1, endDate: 1 }, session),
        users: await readCollection(db, collections, CORE_COLLECTIONS.User, { _id: 1, email: 1, role: 1, isActive: 1, studentId: 1 }, session),
        applications: await readCollection(db, collections, APPLICATION_COLLECTION, { _id: 1, registrationNumber: 1, academicSession: 1, registrationNumberKey: 1, academicSessionKey: 1, identityVerificationState: 1, identityVerifiedBy: 1, identityVerifiedAt: 1, identityVerificationDescription: 1, status: 1, studentId: 1 }, session),
        claims: await readCollection(db, collections, CLAIM_COLLECTION, {
            _id: 1, kind: 1, normalizedValue: 1, ownerType: 1, ownerId: 1, linkedUserId: 1, createdBy: 1, state: 1,
            isRegistrationAlias: 1, aliasRecordedBy: 1, aliasRecordedAt: 1, aliasReason: 1, releasedAt: 1, releasedBy: 1, releaseReason: 1
        }, session),
        metadata: await readCollection(db, collections, METADATA_COLLECTION, { _id: 1, version: 1, state: 1, planDigest: 1 }, session)
    };
    inventory.fingerprint = identityFingerprint(inventory);
    return inventory;
};

const analyzeIdentityInventory = (inventory, { requireComplete = false } = {}) => {
    const conflicts = [];
    const add = (code, collection, id) => conflicts.push({ code, collection, id: String(id) });
    const studentsById = new Map(inventory.students.map((x) => [String(x._id), x]));
    const usersById = new Map(inventory.users.map((x) => [String(x._id), x]));
    const applicationsById = new Map(inventory.applications.map((x) => [String(x._id), x]));
    const currentRegs = new Map(); const studentEmails = new Map(); const userEmails = new Map(); const linkedUsers = new Map();
    const canonical = (fn, value, code, collection, id) => {
        try { return fn(value); } catch { add(code, collection, id); return null; }
    };
    for (const student of inventory.students) {
        const id = String(student._id);
        const reg = canonical(normalizeRegistrationNumberKey, student.registrationNumber, 'invalid-student-registration', 'students', id);
        const email = canonical(normalizeEmailKey, student.email, 'invalid-student-email', 'students', id);
        if (reg) { if (currentRegs.has(reg)) add('duplicate-student-registration', 'students', id); else currentRegs.set(reg, id); }
        if (email) { if (studentEmails.has(email)) add('duplicate-student-email', 'students', id); else studentEmails.set(email, id); }
        if (student.registrationNumberKey !== undefined && student.registrationNumberKey !== reg) add('contradictory-student-registration-key', 'students', id);
        if (requireComplete && email && student.email !== email) add('noncanonical-student-email-storage', 'students', id);
        if (student.isArchived === true || student.archivedAt) {
            const evidence = inventory.claims.some((claim) => claim.kind === 'email' && claim.ownerType === 'student'
                && String(claim.ownerId) === id && claim.linkedUserId);
            for (const user of inventory.users) {
                let sameEmail = false;
                try { sameEmail = normalizeEmailKey(user.email) === email; } catch { /* separately reported */ }
                if (sameEmail && !user.studentId && user.isActive === false && !evidence) add('ambiguous-archived-user-link', 'users', user._id);
            }
        }
    }
    for (const user of inventory.users) {
        const id = String(user._id);
        const email = canonical(normalizeEmailKey, user.email, 'invalid-user-email', 'users', id);
        if (email) { if (userEmails.has(email)) add('duplicate-user-email', 'users', id); else userEmails.set(email, id); }
        if (requireComplete && email && user.email !== email) add('noncanonical-user-email-storage', 'users', id);
        if (user.studentId) {
            const student = studentsById.get(String(user.studentId));
            if (!student) add('orphan-user-student-reference', 'users', id);
            else {
                if (linkedUsers.has(String(student._id))) add('duplicate-student-account-link', 'users', id);
                linkedUsers.set(String(student._id), user);
                try { if (normalizeEmailKey(student.email) !== email) add('linked-email-mismatch', 'users', id); } catch { /* invalid identity already reported */ }
                if (user.role !== 'student' || student.isArchived === true || student.archivedAt) add('invalid-linked-account-state', 'users', id);
            }
        }
    }
    const seenCurrentClaims = new Set(); const reservedByOwner = new Set(); const reservedKeys = new Map();
    for (const claim of inventory.claims) {
        const id = String(claim._id); const ownerId = String(claim.ownerId);
        if (!['student_registration', 'email', 'verified_application'].includes(claim.kind)
            || !['student', 'user', 'hostel_application'].includes(claim.ownerType)
            || !['reserved', 'released'].includes(claim.state) || !/^[a-f\d]{24}$/i.test(ownerId)) add('invalid-claim-shape', 'identityclaims', id);
        const hasReleaseData = Boolean(claim.releasedAt || claim.releasedBy || claim.releaseReason);
        if (claim.state === 'reserved' && hasReleaseData) add('reserved-claim-has-release-data', 'identityclaims', id);
        if (claim.state === 'released' && (!(claim.releasedAt instanceof Date) || !claim.releasedBy || !claim.releaseReason || !usersById.has(String(claim.releasedBy)))) add('released-claim-audit-incomplete', 'identityclaims', id);
        if (claim.state === 'released' && !(claim.kind === 'email' && claim.releaseReason === 'authorized_email_change')
            && !(claim.kind === 'verified_application' && claim.releaseReason === 'verified_application_correction')) add('claim-release-reason-invalid', 'identityclaims', id);
        if (claim.isRegistrationAlias !== undefined && typeof claim.isRegistrationAlias !== 'boolean') add('claim-alias-flag-invalid', 'identityclaims', id);
        if (claim.isRegistrationAlias === true) {
            if (claim.kind !== 'student_registration' || !claim.aliasRecordedBy || !usersById.has(String(claim.aliasRecordedBy))
                || !(claim.aliasRecordedAt instanceof Date) || claim.aliasReason !== 'registration_number_change') add('registration-alias-audit-incomplete', 'identityclaims', id);
        } else if (claim.aliasRecordedBy || claim.aliasRecordedAt || claim.aliasReason) add('unexpected-registration-alias-metadata', 'identityclaims', id);
        if (claim.state === 'reserved') {
            const key = `${claim.kind}:${claim.normalizedValue}`;
            if (reservedKeys.has(key) && reservedKeys.get(key) !== `${claim.ownerType}:${ownerId}`) add('duplicate-reserved-identity', 'identityclaims', id);
            else reservedKeys.set(key, `${claim.ownerType}:${ownerId}`);
            const ownerKey = `${claim.kind}:${claim.ownerType}:${ownerId}`;
            if (claim.kind !== 'student_registration' && reservedByOwner.has(ownerKey)) add('duplicate-reserved-owner-claim', 'identityclaims', id);
            if (claim.kind !== 'student_registration') reservedByOwner.add(ownerKey);
        }
        if (claim.kind === 'student_registration') {
            const student = claim.ownerType === 'student' ? studentsById.get(ownerId) : null;
            if (!student || claim.state !== 'reserved' || claim.linkedUserId) add('orphan-or-released-registration-claim', 'identityclaims', id);
            else {
                let key; try { key = normalizeRegistrationNumberKey(claim.normalizedValue); } catch { key = null; }
                if (!key || key !== claim.normalizedValue) add('invalid-registration-claim', 'identityclaims', id);
                let current; try { current = normalizeRegistrationNumberKey(student.registrationNumber); } catch { current = null; }
                if (!claim.isRegistrationAlias && key !== current) add('contradictory-current-registration-claim', 'identityclaims', id);
                if (key === current) seenCurrentClaims.add(`${ownerId}:${key}`);
            }
        } else if (claim.kind === 'email') {
            if (claim.ownerType === 'student') {
                const student = studentsById.get(ownerId);
                if (!student) add('orphan-student-email-claim', 'identityclaims', id);
                else if (claim.state === 'reserved') {
                    let key; let current;
                    try { key = normalizeEmailKey(claim.normalizedValue); current = normalizeEmailKey(student.email); } catch { key = null; }
                    if (!key || key !== claim.normalizedValue) add('invalid-student-email-claim', 'identityclaims', id);
                    if (key !== current) add('contradictory-student-email-claim', 'identityclaims', id);
                    const linked = claim.linkedUserId ? usersById.get(String(claim.linkedUserId)) : null;
                    const linkedStudentUser = linkedUsers.get(ownerId);
                    if (requireComplete && linkedStudentUser && !claim.linkedUserId) add('missing-student-user-claim-link', 'identityclaims', id);
                    if (claim.linkedUserId && !linked) add('orphan-linked-user-claim', 'identityclaims', id);
                    if (linkedStudentUser && claim.linkedUserId && (!linked || String(linkedStudentUser._id) !== String(linked._id))) add('student-email-link-mismatch', 'identityclaims', id);
                    if (linked && (linked.isActive !== false || !student.isArchived)) {
                        if (String(linked.studentId || '') !== ownerId) add('student-user-link-mismatch', 'identityclaims', id);
                    }
                    if (linked) {
                        let linkedEmail;
                        try { linkedEmail = normalizeEmailKey(linked.email); } catch { linkedEmail = null; }
                        if (linkedEmail !== key) add('linked-email-claim-mismatch', 'identityclaims', id);
                    }
                    seenCurrentClaims.add(`${ownerId}:${key}`);
                }
            } else if (claim.ownerType === 'user') {
                const user = usersById.get(ownerId);
                if (!user) add('orphan-user-email-claim', 'identityclaims', id);
                else if (claim.linkedUserId) add('independent-user-claim-has-linked-user', 'identityclaims', id);
                else if (claim.state === 'reserved') {
                    let key; let current;
                    try { key = normalizeEmailKey(claim.normalizedValue); current = normalizeEmailKey(user.email); } catch { key = null; }
                    if (!key || key !== claim.normalizedValue || key !== current) add('contradictory-user-email-claim', 'identityclaims', id);
                    if (user.studentId) add('linked-user-has-independent-email-claim', 'identityclaims', id);
                    seenCurrentClaims.add(`${ownerId}:${key}`);
                }
            } else add('invalid-email-claim-owner', 'identityclaims', id);
        } else if (claim.kind === 'verified_application') {
            const application = claim.ownerType === 'hostel_application' ? applicationsById.get(ownerId) : null;
            if (!application) add('orphan-application-claim', 'identityclaims', id);
            else if (claim.state === 'reserved' && application.identityVerificationState === 'verified') {
                let expected; try { expected = normalizeApplicationIdentitySessionKey(application.registrationNumberKey, application.academicSessionKey); } catch { expected = null; }
                if (claim.normalizedValue !== expected) add('contradictory-application-claim', 'identityclaims', id);
            } else if (claim.state === 'reserved') add('unverified-application-has-reserved-claim', 'identityclaims', id);
        } else add('unknown-claim-kind', 'identityclaims', id);
    }
    for (const student of inventory.students) {
        let reg; let email;
        try { reg = normalizeRegistrationNumberKey(student.registrationNumber); } catch { reg = null; }
        try { email = normalizeEmailKey(student.email); } catch { email = null; }
        if (!reg || !email) continue;
        if (!seenCurrentClaims.has(`${student._id}:${reg}`)) {
            if (requireComplete) add('missing-current-registration-claim', 'students', student._id);
        }
        if (!seenCurrentClaims.has(`${student._id}:${email}`)) {
            if (requireComplete) add('missing-current-student-email-claim', 'students', student._id);
        }
        if (student.registrationNumberKey !== reg && requireComplete) add('missing-canonical-registration-key', 'students', student._id);
    }
    for (const user of inventory.users) {
        let email; try { email = normalizeEmailKey(user.email); } catch { continue; }
        if (!user.studentId && !seenCurrentClaims.has(`${user._id}:${email}`) && requireComplete) add('missing-current-user-email-claim', 'users', user._id);
    }
    const verifiedApplicationKeys = new Map();
    for (const application of inventory.applications) {
        let registrationKey; let sessionKey;
        try { registrationKey = normalizeRegistrationNumberKey(application.registrationNumber); } catch { registrationKey = null; }
        try { sessionKey = normalizeAcademicSessionKey(application.academicSession); } catch { sessionKey = null; }
        if (!registrationKey || !sessionKey) { add('invalid-application-identity', 'hostelapplications', application._id); continue; }
        if (application.registrationNumberKey !== undefined && application.registrationNumberKey !== registrationKey) add('contradictory-application-registration-key', 'hostelapplications', application._id);
        if (application.academicSessionKey !== undefined && application.academicSessionKey !== sessionKey) add('contradictory-application-session-key', 'hostelapplications', application._id);
        if (requireComplete && (application.registrationNumberKey !== registrationKey || application.academicSessionKey !== sessionKey)) add('missing-canonical-application-keys', 'hostelapplications', application._id);
        if (application.status === 'Approved' && (application.identityVerificationState !== 'verified' || !application.studentId)) add('approved-application-identity-incomplete', 'hostelapplications', application._id);
        if (application.studentId && !studentsById.has(String(application.studentId))) add('orphan-approved-application-student', 'hostelapplications', application._id);
        if (application.identityVerificationState !== 'verified') continue;
        if (!application.identityVerifiedBy || !application.identityVerifiedAt || !application.identityVerificationDescription) add('verified-application-metadata-incomplete', 'hostelapplications', application._id);
        const key = normalizeApplicationIdentitySessionKey(registrationKey, sessionKey);
        if (verifiedApplicationKeys.has(key)) add('duplicate-verified-application-identity', 'hostelapplications', application._id);
        verifiedApplicationKeys.set(key, String(application._id));
        const claim = inventory.claims.find((x) => x.kind === 'verified_application' && x.ownerType === 'hostel_application'
            && String(x.ownerId) === String(application._id) && x.state === 'reserved');
        if (!claim && requireComplete) add('missing-verified-application-claim', 'hostelapplications', application._id);
        if (claim && (claim.normalizedValue !== key || String(claim.createdBy || '') !== String(application.identityVerifiedBy)
            || !usersById.has(String(claim.createdBy)))) add('contradictory-verified-application-claim', 'identityclaims', claim._id);
    }
    const digest = inventory.fingerprint;
    for (const [email, studentId] of studentEmails) {
        const userId = userEmails.get(email);
        if (!userId) continue;
        const user = usersById.get(userId);
        const student = studentsById.get(studentId);
        const linked = user.studentId && String(user.studentId) === studentId;
        const historicalLink = inventory.claims.some((claim) => claim.kind === 'email' && claim.ownerType === 'student'
            && String(claim.ownerId) === studentId && String(claim.linkedUserId || '') === userId);
        if (!linked && !(historicalLink && student && (student.isArchived === true || student.archivedAt) && user.isActive === false && !user.studentId)) {
            add('unrelated-cross-collection-email-conflict', 'users', userId);
        }
    }
    const safeKey = (fn, value) => { try { return fn(value); } catch { return null; } };
    const plan = {
        students: inventory.students.length,
        users: inventory.users.length,
        applications: inventory.applications.length,
        claims: inventory.claims.length,
        studentKeyBackfills: inventory.students.filter((x) => x.registrationNumberKey !== safeKey(normalizeRegistrationNumberKey, x.registrationNumber)).length,
        studentEmailNormalizations: inventory.students.filter((x) => x.email !== safeKey(normalizeEmailKey, x.email)).length,
        userEmailNormalizations: inventory.users.filter((x) => x.email !== safeKey(normalizeEmailKey, x.email)).length,
        studentRegistrationClaims: inventory.students.filter((x) => { const key = safeKey(normalizeRegistrationNumberKey, x.registrationNumber); return key && !seenCurrentClaims.has(`${x._id}:${key}`); }).length,
        studentEmailClaims: inventory.students.filter((x) => { const key = safeKey(normalizeEmailKey, x.email); return key && !seenCurrentClaims.has(`${x._id}:${key}`); }).length,
        independentUserEmailClaims: inventory.users.filter((x) => { const key = safeKey(normalizeEmailKey, x.email); return !x.studentId && key && !seenCurrentClaims.has(`${x._id}:${key}`); }).length,
        studentUserClaimLinks: inventory.students.filter((student) => {
            const linked = inventory.users.find((user) => String(user.studentId || '') === String(student._id));
            const claim = inventory.claims.find((item) => item.kind === 'email' && item.ownerType === 'student'
                && String(item.ownerId) === String(student._id) && item.state === 'reserved');
            return linked && claim && !claim.linkedUserId;
        }).length,
        verifiedApplicationClaims: inventory.applications.filter((x) => x.identityVerificationState === 'verified'
            && !inventory.claims.some((claim) => claim.kind === 'verified_application' && claim.ownerType === 'hostel_application'
                && String(claim.ownerId) === String(x._id) && claim.state === 'reserved')).length,
        applicationKeyBackfills: inventory.applications.filter((x) => x.registrationNumberKey === undefined || x.academicSessionKey === undefined).length,
        planDigest: digest
    };
    return Object.freeze({ conflicts: Object.freeze(conflicts), plan: Object.freeze(plan) });
};

const identityIndexRequirements = (models = DEFAULT_MODELS) => {
    const student = models.Student.schema.indexes().find(([keys, options]) => Object.keys(keys).length === 1 && keys.registrationNumberKey === 1 && options.unique);
    const claims = models.IdentityClaim.schema.indexes();
    return [
        { collection: CORE_COLLECTIONS.Student, keys: student?.[0], options: student?.[1], label: 'Student.registrationNumberKey' },
        ...claims.map(([keys, options]) => ({ collection: CLAIM_COLLECTION, keys, options, label: `IdentityClaim.${Object.keys(keys).join('+')}` })),
        ...models.HostelApplication.schema.indexes().map(([keys, options]) => ({ collection: APPLICATION_COLLECTION, keys, options, label: `HostelApplication.${Object.keys(keys).join('+')}` }))
    ];
};

const sameOrdered = (a, b) => {
    const aa = Object.entries(a || {}); const bb = Object.entries(b || {});
    return aa.length === bb.length && aa.every(([key, value], i) => key === bb[i][0] && isDeepStrictEqual(value, bb[i][1]));
};
const simpleCollation = (c) => !c || (c.locale === 'simple' && Object.keys(c).length === 1);
const compatibleCollation = (actual, expected) => {
    // MongoDB may omit the default simple collation from listIndexes output,
    // even when it was explicitly supplied to createIndex.
    if (simpleCollation(expected)) return simpleCollation(actual);
    return isDeepStrictEqual(actual, expected);
};
const compatibleIndex = (actual, expected) => sameOrdered(actual.key, expected.keys)
    && Boolean(actual.unique) === Boolean(expected.options?.unique)
    && Boolean(actual.sparse) === Boolean(expected.options?.sparse)
    && isDeepStrictEqual(actual.partialFilterExpression, expected.options?.partialFilterExpression)
    && actual.expireAfterSeconds === undefined
    && compatibleCollation(actual.collation, expected.options?.collation);

const readIndexes = async (db, collectionName, known) => {
    if (!known.has(collectionName)) return [];
    return db.collection(collectionName).listIndexes().toArray();
};

const inspectIdentityIndexes = async (db, models = DEFAULT_MODELS, { allowEmptyBootstrap = false } = {}) => {
    const names = await getCollectionNames(db);
    const collectionsByModel = { ...CORE_COLLECTIONS, HostelApplication: APPLICATION_COLLECTION, IdentityClaim: CLAIM_COLLECTION };
    const allRequired = [
        ...REQUIRED_INDEXES.map((item) => ({ collection: collectionsByModel[item.model], keys: item.keys, options: { unique: item.unique, sparse: item.sparse, partialFilterExpression: item.partialFilterExpression }, label: `${item.model}.${Object.keys(item.keys).join('+')}`, core: true })),
        ...identityIndexRequirements(models)
    ];
    const obsolete = [];
    const missing = [];
    for (const requirement of allRequired) {
        let indexes = await readIndexes(db, requirement.collection, names);
        const matchingKeys = indexes.filter((index) => sameOrdered(index.key, requirement.keys));
        if (requirement.collection === APPLICATION_COLLECTION && requirement.options?.unique !== true) {
            for (const candidate of matchingKeys) {
                if (candidate.unique === true && OBSOLETE_UNCONDITIONAL_IDENTITY_INDEXES.some((old) => sameOrdered(old.keys, requirement.keys))) {
                    const exactKey = Object.keys(candidate.key || {}).length === 2
                        && ((candidate.key.registrationNumber === 1 && candidate.key.academicSession === 1)
                            || (candidate.key.registrationNumberKey === 1 && candidate.key.academicSessionKey === 1));
                    if (!exactKey || candidate.partialFilterExpression !== undefined || candidate.sparse === true
                        || candidate.expireAfterSeconds !== undefined || !simpleCollation(candidate.collation)) {
                        fail('An unexpected partial or otherwise incompatible application index uses an obsolete identity key pattern.');
                    }
                    obsolete.push({ collection: requirement.collection, name: candidate.name, keys: candidate.key });
                }
            }
        }
        if (matchingKeys.length && !matchingKeys.some((index) => compatibleIndex(index, requirement))) {
            const permittedObsolete = requirement.collection === APPLICATION_COLLECTION
                && requirement.options?.unique !== true
                && matchingKeys.every((index) => index.unique === true && OBSOLETE_UNCONDITIONAL_IDENTITY_INDEXES.some((old) => sameOrdered(old.keys, requirement.keys)));
            if (!permittedObsolete) fail(`An incompatible index exists for ${requirement.label}; no index was replaced.`);
        }
        if (!matchingKeys.some((index) => compatibleIndex(index, requirement))) missing.push(requirement);
    }
    if (!allowEmptyBootstrap) {
        const missingCore = missing.filter((item) => item.core);
        if (missingCore.length) fail('Existing core database indexes are missing or incompatible; follow the reviewed index deployment procedure before identity migration.');
    }
    return { missing, obsolete, names, requirements: allRequired };
};

const verifyIdentityIndexes = async (db, models) => {
    const result = await inspectIdentityIndexes(db, models);
    if (result.missing.length || result.obsolete.length) fail('Canonical identity indexes are missing or obsolete. Complete the controlled index deployment; automatic synchronization is disabled.');
    return true;
};

const verifyIdentityDatabaseReadiness = async ({ db, models = DEFAULT_MODELS, requireMetadata = true } = {}) => {
    if (!db) fail('Identity database readiness requires an established database connection.');
    await verifyIdentityIndexes(db, models);
    const inventory = await loadIdentityInventory(db);
    if (inventory.metadata.length > 1 || inventory.metadata.some((item) => item._id !== IDENTITY_MIGRATION_ID)) {
        fail('Identity migration metadata contains an unknown or duplicate record; manual read-only investigation is required.');
    }
    const migration = inventory.metadata.find((x) => x._id === IDENTITY_MIGRATION_ID);
    if (requireMetadata && (!migration || migration.version !== 1 || migration.state !== 'complete')) {
        fail('Canonical identity migration is incomplete; identity operations remain unavailable. Run the approved migration utility and independently verify its result.');
    }
    const analyzed = analyzeIdentityInventory(inventory, { requireComplete: true });
    if (analyzed.conflicts.length) fail(`Canonical identity consistency verification found ${analyzed.conflicts.length} issue(s); identity operations remain unavailable. Use the authorized read-only inventory procedure.`);
    if (migration && (migration.version !== 1 || migration.state !== 'complete')) fail('Identity migration metadata is partial or unrecognized; manual read-only investigation is required.');
    return Object.freeze({ ready: true, students: inventory.students.length, users: inventory.users.length, claims: inventory.claims.length, applications: inventory.applications.length });
};

const classifyIdentityMigrationState = (inventory) => {
    if (inventory.metadata.length > 1 || inventory.metadata.some((item) => item._id !== IDENTITY_MIGRATION_ID)) return 'partial';
    const metadata = inventory.metadata.find((x) => x._id === IDENTITY_MIGRATION_ID);
    if (metadata) return metadata.version === 1 && metadata.state === 'complete' ? 'complete' : 'partial';
    if (inventory.claims.length || inventory.students.some((student) => student.registrationNumberKey !== undefined)) return 'partial';
    return 'legacy';
};

module.exports = {
    APPLICATION_COLLECTION, CLAIM_COLLECTION, CORE_COLLECTIONS, DEFAULT_MODELS, IDENTITY_MIGRATION_ID, MAX_TRANSACTION_WRITES,
    METADATA_COLLECTION, TARGETS, IdentityMigrationError, analyzeIdentityInventory, classifyIdentityMigrationState, compatibleIndex,
    identityFingerprint, identityIndexRequirements, inspectIdentityIndexes, loadIdentityInventory,
    parseCliArguments, validateTarget, verifyIdentityDatabaseReadiness, verifyIdentityIndexes
};
