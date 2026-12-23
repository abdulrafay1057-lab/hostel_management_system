'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const User = require('../models/User');
const RegistrationCode = require('../models/RegistrationCode');
const Student = require('../models/Student');
const Room = require('../models/Room');
const Payment = require('../models/Payment');
const MaintenanceTicket = require('../models/MaintenanceTicket');
const CheckInRecord = require('../models/CheckInRecord');
const Activity = require('../models/Activity');
const Hostel = require('../models/Hostel');
const Bed = require('../models/Bed');
const Allotment = require('../models/Allotment');
const RenewalRequest = require('../models/RenewalRequest');
const TransferRequest = require('../models/TransferRequest');
const VisitorVisit = require('../models/VisitorVisit');
const Notice = require('../models/Notice');
const Complaint = require('../models/Complaint');
const AcademicSession = require('../models/AcademicSession');
const FeeStructure = require('../models/FeeStructure');
const FeeLiability = require('../models/FeeLiability');
const AuthSession = require('../models/AuthSession');
const HostelService = require('../models/HostelService');
const ServiceRequest = require('../models/ServiceRequest');
const IdentifierCounter = require('../models/IdentifierCounter');
const { REQUIRED_INDEXES, hasRequiredIndex } = require('../config/indexReadiness');
const { numericSuffixSequence } = require('../config/databaseReadiness');
const { IDENTIFIERS } = require('../utils/identifiers');
const { computeRoomStatus } = require('../utils/roomHelpers');
const { generateBedLabels } = require('../utils/bedLabels');
const { DATABASE: ACADEMIC_DEMO_DATABASE, validateAcademicDemoTarget, verifyAcademicDemoTopology } = require('../utils/academicDemoTarget');
const {
    IDENTITY_MIGRATION_ID,
    analyzeIdentityInventory,
    inspectIdentityIndexes,
    loadIdentityInventory,
    verifyIdentityDatabaseReadiness
} = require('../utils/identityMigration');

const MIGRATION_NAME = 'canonical-hostel-bed-allotment-v1';
const MAX_TRANSACTION_WRITES = 10_000;
const MAX_COMMIT_TIME_MS = 10_000;
const TARGETS = Object.freeze({
    development: Object.freeze({
        label: 'DEVELOPMENT', host: '127.0.0.1', port: 27017,
        database: 'hostel_management_system', replicaSet: 'hmsDevRs', nodeEnv: 'development'
    }),
    rehearsal: Object.freeze({
        label: 'REHEARSAL', host: '127.0.0.1', port: 27018,
        database: 'hms_test_housing_migration', replicaSet: 'hmsTestRs', nodeEnv: 'test'
    }),
    demo: Object.freeze({
        label: 'DEMO', host: '127.0.0.1', port: 27018,
        database: 'hms_demo', replicaSet: 'hmsTestRs', nodeEnv: 'test'
    }),
    demo_v2: Object.freeze({
        label: 'DEMO_V2', host: '127.0.0.1', port: 27018,
        database: 'hms_demo_v2', replicaSet: 'hmsTestRs', nodeEnv: 'test'
    })
});
const EMPTY_DEMO_TARGETS = Object.freeze(['demo', 'demo_v2', 'academic_demo']);
const COMPLETED_INDEX_MODES = Object.freeze(['completed-index-dry-run', 'completed-index-apply']);
const COMPLETED_INDEX_CONFIRMATION = 'DEMO_V2_COMPLETED_INDEXES:hms_demo_v2';

const DEFAULT_MODELS = Object.freeze({
    User, RegistrationCode, Student, Room, Payment, MaintenanceTicket, CheckInRecord, Activity,
    Hostel, Bed, Allotment, RenewalRequest, TransferRequest, VisitorVisit, Notice, Complaint, AcademicSession,
    FeeStructure, FeeLiability, IdentifierCounter, AuthSession, HostelService, ServiceRequest
});

const HOUSING_INDEXES = Object.freeze(REQUIRED_INDEXES.filter((requirement) => (
    (requirement.model === 'Hostel' && Object.hasOwn(requirement.keys, 'code'))
    || (requirement.model === 'Room' && Object.hasOwn(requirement.keys, 'hostelId'))
    || requirement.model === 'Bed' && requirement.keys.roomId === 1 && requirement.keys.label === 1
    || requirement.model === 'Allotment' && (requirement.keys.studentId === 1 || requirement.keys.bedId === 1)
    // Request indexes are provisioned by the existing guarded apply/no-op path.
    || requirement.model === 'RenewalRequest' && requirement.keys.studentId === 1
    || requirement.model === 'TransferRequest' && requirement.keys.studentId === 1
    || requirement.model === 'VisitorVisit'
    || requirement.model === 'Notice'
    || requirement.model === 'Complaint'
    || requirement.model === 'AcademicSession'
    || requirement.model === 'AuthSession'
    || requirement.model === 'HostelService' || requirement.model === 'ServiceRequest'
    || (requirement.model === 'Payment' && (Object.hasOwn(requirement.keys, 'idempotencyKey')
        || Object.hasOwn(requirement.keys, 'bankReferenceNormalized')
        || requirement.keys.recordType === 1 || Object.hasOwn(requirement.keys, 'feeLiabilityId')))
    || requirement.model === 'FeeStructure' || requirement.model === 'FeeLiability'
)));
const COMPLETED_INDEX_AUTH_SESSION_REQUIREMENTS = Object.freeze(HOUSING_INDEXES.filter((item) => item.model === 'AuthSession'));
const COMPLETED_INDEX_SERVICE_REQUIREMENTS = Object.freeze(HOUSING_INDEXES.filter((item) => ['HostelService', 'ServiceRequest'].includes(item.model)));
const COMPLETED_INDEX_REQUIREMENTS = Object.freeze([...COMPLETED_INDEX_AUTH_SESSION_REQUIREMENTS, ...COMPLETED_INDEX_SERVICE_REQUIREMENTS]);
const ORIGINAL_INDEXES = Object.freeze(REQUIRED_INDEXES.filter((requirement) => !HOUSING_INDEXES.includes(requirement)));
const COLLECTION_NAMES = Object.freeze(Object.fromEntries(Object.entries(DEFAULT_MODELS).map(([name, model]) => [name, model.collection.collectionName])));
const LEGACY_DATA_COLLECTIONS = Object.freeze(['User', 'Student', 'Room', 'Payment', 'MaintenanceTicket', 'CheckInRecord', 'RegistrationCode', 'Activity', 'VisitorVisit', 'Notice', 'Complaint', 'AcademicSession', 'FeeStructure', 'FeeLiability', 'HostelService', 'ServiceRequest']);

class MigrationSafetyError extends Error {
    constructor(message, name = 'HousingMigrationError') {
        super(message);
        this.name = name;
    }
}

const safetyError = (message) => new MigrationSafetyError(message);
const sameOrderedObject = (left, right) => {
    const a = Object.entries(left || {});
    const b = Object.entries(right || {});
    return a.length === b.length && a.every(([key, value], index) => key === b[index][0]
        && JSON.stringify(value) === JSON.stringify(b[index][1]));
};
const hasErrorLabel = (error, label) => typeof error?.hasErrorLabel === 'function'
    ? error.hasErrorLabel(label)
    : false;
const isUncertainCommit = (error) => error?.codeName === 'UnknownTransactionCommitResult'
    || hasErrorLabel(error, 'UnknownTransactionCommitResult');
const isNamespaceExists = (error) => error?.code === 48 || error?.codeName === 'NamespaceExists';

const verifyCompletedIndexBackup = ({ uri, env = process.env, fileSystem = fs } = {}) => {
    const manifestPath = env.HMS_HOUSING_BACKUP_MANIFEST;
    const expectedManifestHash = env.HMS_HOUSING_BACKUP_MANIFEST_SHA256;
    const localAppData = env.LOCALAPPDATA;
    if (typeof localAppData !== 'string' || !localAppData
        || typeof manifestPath !== 'string' || !manifestPath
        || !/^[a-f0-9]{64}$/i.test(expectedManifestHash || '')) {
        throw safetyError('Completed-demo index preparation requires the approved backup manifest path and its SHA-256.');
    }

    const backupRoot = path.resolve(localAppData, 'HMS-Mongo-Backups');
    const resolvedManifest = path.resolve(manifestPath);
    const relativeManifest = path.relative(backupRoot, resolvedManifest);
    if (!relativeManifest || relativeManifest.startsWith('..') || path.isAbsolute(relativeManifest)
        || path.basename(resolvedManifest) !== 'backup-manifest.json') {
        throw safetyError('The approved backup manifest must be inside the dedicated HMS-Mongo-Backups directory.');
    }

    let manifest;
    let manifestBytes;
    try {
        manifestBytes = fileSystem.readFileSync(resolvedManifest);
        if (crypto.createHash('sha256').update(manifestBytes).digest('hex').toLowerCase() !== expectedManifestHash.toLowerCase()) {
            throw safetyError('The backup manifest SHA-256 does not match the explicitly supplied verification value.');
        }
        manifest = JSON.parse(manifestBytes.toString('utf8'));
    } catch (error) {
        if (error instanceof MigrationSafetyError) throw error;
        throw safetyError('The approved backup manifest could not be read or parsed.');
    }

    const archive = manifest?.archive;
    const archivePath = typeof archive?.path === 'string' ? path.resolve(archive.path) : '';
    const relativeArchive = archivePath ? path.relative(path.dirname(resolvedManifest), archivePath) : '..';
    const aclPrincipals = Array.isArray(archive?.aclPrincipals) ? archive.aclPrincipals : [];
    const currentOperator = env.USERDOMAIN && env.USERNAME ? `${env.USERDOMAIN}\\${env.USERNAME}` : null;
    const allowedPrincipals = new Set(['NT AUTHORITY\\SYSTEM', 'BUILTIN\\Administrators', currentOperator].filter(Boolean));
    if (manifest?.source?.uri !== uri
        || manifest?.source?.database !== 'hms_demo_v2'
        || manifest?.source?.replicaSet !== 'hmsTestRs'
        || archive?.encryption !== 'age passphrase'
        || archive?.mongodumpExitCode !== 0
        || archive?.ageExitCode !== 0
        || archive?.authenticatedDecryptionExitCode !== 0
        || archive?.restoreTested !== false
        || manifest?.baselineComparison?.currentMatchesBaseline !== true
        || !archive?.directoryAclOwner || !archive?.fileAclOwner
        || !aclPrincipals.includes('NT AUTHORITY\\SYSTEM')
        || !aclPrincipals.includes('BUILTIN\\Administrators')
        || (currentOperator && !aclPrincipals.includes(currentOperator))
        || aclPrincipals.some((principal) => !allowedPrincipals.has(principal))
        || !relativeArchive || relativeArchive.startsWith('..') || path.isAbsolute(relativeArchive)
        || path.dirname(archivePath) !== path.dirname(resolvedManifest)
        || !path.basename(archivePath).startsWith('hms_demo_v2-')
        || !path.basename(archivePath).endsWith('.archive.gz.age')) {
        throw safetyError('The backup manifest does not prove the approved encrypted hms_demo_v2 backup and restricted ACL evidence.');
    }

    try {
        const stat = fileSystem.statSync(archivePath);
        if (!stat.isFile() || !Number.isSafeInteger(archive.bytes) || archive.bytes <= 0 || stat.size !== archive.bytes
            || !/^[a-f0-9]{64}$/i.test(archive.sha256 || '')
            || crypto.createHash('sha256').update(fileSystem.readFileSync(archivePath)).digest('hex').toLowerCase() !== archive.sha256.toLowerCase()) {
            throw safetyError('The encrypted backup archive does not match its manifest size and SHA-256.');
        }
    } catch (error) {
        if (error instanceof MigrationSafetyError) throw error;
        throw safetyError('The encrypted backup archive is missing or could not be verified.');
    }

    return Object.freeze({ manifestPath: resolvedManifest, manifestSha256: expectedManifestHash.toLowerCase(), archivePath, archiveSha256: archive.sha256.toLowerCase(), archiveBytes: archive.bytes });
};

const validateTarget = ({ targetName, mode, uri, env = process.env, confirmations = {} }) => {
    if (targetName === 'academic_demo') {
        const approved = validateAcademicDemoTarget({ uri, env, confirmations, mode });
        if (mode === 'apply' && (confirmations.demoBootstrap !== true
            || confirmations.empty !== `ACADEMIC_DEMO:${ACADEMIC_DEMO_DATABASE}:EMPTY`
            || confirmations.applicationTrafficDisabled !== true || env.APPLICATIONS_ENABLED !== 'false')) {
            throw safetyError('Hosted academic-demo apply requires exact empty-inventory and disabled-traffic confirmations.');
        }
        return Object.freeze({ label: 'ACADEMIC_DEMO', host: approved.host, port: null, database: ACADEMIC_DEMO_DATABASE,
            replicaSet: null, nodeEnv: 'test', name: targetName, mode, uri, atlas: true });
    }
    const target = TARGETS[targetName];
    if (!target) throw safetyError('Select only the explicitly approved development, rehearsal, or demo database target.');
    if (!['dry-run', 'apply', ...COMPLETED_INDEX_MODES].includes(mode)) throw safetyError('Select an explicit dry-run, apply, or completed-state index-preparation mode.');
    if (env.NODE_ENV !== target.nodeEnv) throw safetyError(`The ${target.label.toLowerCase()} migration target requires NODE_ENV=${target.nodeEnv}.`);
    if (typeof uri !== 'string' || !uri || uri !== uri.trim()) {
        throw safetyError('Supply the target URI through HMS_HOUSING_MIGRATION_URI; MONGO_URI is never used as a fallback.');
    }

    let parsed;
    try {
        parsed = new URL(uri);
    } catch {
        throw safetyError('The migration URI is malformed.');
    }
    const queryEntries = [...parsed.searchParams.entries()];
    if (parsed.protocol !== 'mongodb:' || parsed.hostname !== target.host
        || parsed.port !== String(target.port) || parsed.pathname !== `/${target.database}`
        || parsed.username || parsed.password || parsed.hash
        || queryEntries.length !== 1 || queryEntries[0][0] !== 'replicaSet'
        || queryEntries[0][1] !== target.replicaSet) {
        throw safetyError(`The URI does not match the approved ${target.label.toLowerCase()} host, port, database, and replica set.`);
    }

    if (COMPLETED_INDEX_MODES.includes(mode)) {
        if (targetName !== 'demo_v2') throw safetyError('Completed-state index preparation is authorized only for demo_v2.');
        if (confirmations.target !== COMPLETED_INDEX_CONFIRMATION) {
            throw safetyError(`Completed-state index preparation requires --confirm-target=${COMPLETED_INDEX_CONFIRMATION}.`);
        }
        if (confirmations.applicationTrafficDisabled !== true || env.APPLICATIONS_ENABLED !== 'false') {
            throw safetyError('Completed-state index preparation requires --application-traffic-disabled-confirmed and APPLICATIONS_ENABLED=false.');
        }
        if (confirmations.verifiedBackup !== true || confirmations.demoFileEncryptionException !== true) {
            throw safetyError('Completed-state index preparation requires explicit verified-backup and demo file-encryption-exception confirmations.');
        }
        if (mode === 'completed-index-apply' && confirmations.completedStateIndexPreparation !== true) {
            throw safetyError('Completed-state apply requires --completed-state-index-preparation-confirmed.');
        }
        verifyCompletedIndexBackup({ uri, env });
    } else if (mode === 'apply') {
        const expectedConfirmation = `${target.label}:${target.database}`;
        if (confirmations.target !== expectedConfirmation) {
            throw safetyError(`Apply mode requires --confirm-target=${expectedConfirmation}.`);
        }
        if (EMPTY_DEMO_TARGETS.includes(targetName) && (confirmations.demoBootstrap !== true || confirmations.applicationTrafficDisabled !== true
            || env.APPLICATIONS_ENABLED !== 'false')) {
            throw safetyError('Demo housing initialization requires explicit demo and traffic-disabled confirmations, and APPLICATIONS_ENABLED=false.');
        }
        if (targetName === 'development' && (!confirmations.maintenanceWindow || !confirmations.verifiedBackup)) {
            throw safetyError('Development apply requires explicit maintenance-window and verified-backup confirmations.');
        }
    }
    return Object.freeze({ ...target, name: targetName, mode, uri });
};

const parseCliArguments = (argv) => {
    const parsed = { targetName: null, mode: null, confirmations: {} };
    for (const argument of argv) {
        if (argument.startsWith('--target=')) parsed.targetName = argument.slice('--target='.length);
        else if (argument === '--target' || argument === '--mode') throw safetyError('Use --target=<development|rehearsal|demo|demo_v2> and an explicit supported --mode.');
        else if (argument.startsWith('--mode=')) parsed.mode = argument.slice('--mode='.length);
        else if (argument.startsWith('--confirm-target=')) parsed.confirmations.target = argument.slice('--confirm-target='.length);
        else if (argument === '--maintenance-window-confirmed') parsed.confirmations.maintenanceWindow = true;
        else if (argument === '--verified-backup-confirmed') parsed.confirmations.verifiedBackup = true;
        else if (argument === '--application-traffic-disabled-confirmed') parsed.confirmations.applicationTrafficDisabled = true;
        else if (argument === '--demo-bootstrap-confirmed') parsed.confirmations.demoBootstrap = true;
        else if (argument === '--completed-state-index-preparation-confirmed') parsed.confirmations.completedStateIndexPreparation = true;
        else if (argument === '--demo-file-encryption-exception-confirmed') parsed.confirmations.demoFileEncryptionException = true;
        else throw safetyError('Unknown migration command-line option.');
    }
    if (!parsed.targetName || !parsed.mode) throw safetyError('Both --target and --mode are required.');
    return parsed;
};

const indexOptions = (requirement) => ({
    ...(requirement.unique ? { unique: true } : {}),
    ...(requirement.sparse ? { sparse: true } : {}),
    ...(requirement.partialFilterExpression ? { partialFilterExpression: requirement.partialFilterExpression } : {})
});

const inspectRequiredIndexPlan = (indexesByModel) => {
    for (const requirement of ORIGINAL_INDEXES) {
        if (!hasRequiredIndex(indexesByModel[requirement.model] || [], requirement)) {
            throw safetyError(`A required existing index is missing or incompatible: ${requirement.model}.${Object.keys(requirement.keys).join('+')}. Restore the approved original index before migration.`);
        }
    }

    const create = [];
    for (const requirement of HOUSING_INDEXES) {
        const indexes = indexesByModel[requirement.model] || [];
        const sameKey = indexes.filter((index) => sameOrderedObject(index.key, requirement.keys));
        if (sameKey.some((index) => !hasRequiredIndex([index], requirement))) {
            throw safetyError(`An incompatible index exists for ${requirement.model}.${Object.keys(requirement.keys).join('+')}; no index will be replaced.`);
        }
        if (!sameKey.some((index) => hasRequiredIndex([index], requirement))) create.push(requirement);
    }
    return Object.freeze({ create: Object.freeze(create) });
};

const requireValidCounterState = (counterDocuments, paymentRecords, maintenanceRecords) => {
    const counterById = new Map(counterDocuments.map((counter) => [String(counter._id), counter]));
    const definitions = [
        { kind: 'payment', definition: IDENTIFIERS.payment, records: paymentRecords, field: 'transactionId' },
        { kind: 'maintenance', definition: IDENTIFIERS.maintenance, records: maintenanceRecords, field: 'ticketId' }
    ];
    const result = {};
    for (const { kind, definition, records, field } of definitions) {
        const counter = counterById.get(String(definition.counterId));
        if (!counter) throw safetyError(`The required ${kind} identifier counter is missing; migration will not initialize or repair it.`);
        if (typeof counter.sequence !== 'number' || !Number.isSafeInteger(counter.sequence) || counter.sequence < 0
            || !Number.isSafeInteger(definition.offset + counter.sequence + 1)) {
            throw safetyError(`The ${kind} identifier counter is invalid or outside the safe allocation range.`);
        }
        let minimumSequence = 0;
        for (const record of records) {
            const sequence = numericSuffixSequence(record[field], definition);
            if (sequence !== null) minimumSequence = Math.max(minimumSequence, sequence);
        }
        if (counter.sequence < minimumSequence) throw safetyError(`The ${kind} identifier counter is behind an existing identifier; migration is blocked.`);
        result[kind] = Object.freeze({ sequence: counter.sequence, minimumSequence });
    }
    return Object.freeze(result);
};

const normalizedRoom = (room) => ({
    _id: String(room._id), number: room.number, hostelId: room.hostelId ? String(room.hostelId) : null,
    type: room.type, floor: room.floor, capacity: room.capacity, occupied: room.occupied,
    unavailable: room.unavailable, status: room.status, occupants: room.occupants,
    archivedAt: room.archivedAt || null
});
const normalizedStudent = (student) => ({
    _id: String(student._id), name: student.name, roomNumber: student.roomNumber ?? null,
    isArchived: student.isArchived === true, archivedAt: student.archivedAt || null
});
const sourceStateDigest = (inventory) => crypto.createHash('sha256').update(JSON.stringify({
    hostels: inventory.hostels.map((item) => ({ _id: String(item._id), code: item.code, name: item.name, status: item.status, archivedAt: item.archivedAt || null })).sort((a, b) => a._id.localeCompare(b._id)),
    rooms: inventory.rooms.map(normalizedRoom).sort((a, b) => a._id.localeCompare(b._id)),
    beds: inventory.beds.map((item) => ({ _id: String(item._id), roomId: String(item.roomId), label: item.label, operationalState: item.operationalState, archivedAt: item.archivedAt || null })).sort((a, b) => a._id.localeCompare(b._id)),
    students: inventory.students.map(normalizedStudent).sort((a, b) => a._id.localeCompare(b._id)),
    allotments: inventory.allotments.map((item) => ({
        _id: String(item._id), studentId: String(item.studentId), roomId: String(item.roomId),
        bedId: item.bedId ? String(item.bedId) : null, status: item.status,
        assignmentResolution: item.assignmentResolution, assignedAt: item.assignedAt || null,
        academicSession: item.academicSession ?? null
    })).sort((a, b) => a._id.localeCompare(b._id)),
    counters: inventory.counters.map((item) => ({ _id: String(item._id), sequence: item.sequence })).sort((a, b) => a._id.localeCompare(b._id)),
    payments: inventory.payments.map((item) => item.transactionId).sort(),
    maintenance: inventory.maintenance.map((item) => item.ticketId).sort(),
    protectedCounts: inventory.protectedCounts
})).digest('hex');

const validateRoomProjection = (room, assignedStudents, beds) => {
    if (room.archivedAt || room.status === 'Archived') throw safetyError('Archived Rooms require separate reconciliation; no Room state was changed.');
    if (typeof room.number !== 'string' || !room.number.trim()
        || !['Single', 'Double', 'Triple', 'Dorm'].includes(room.type)
        || !Number.isSafeInteger(room.floor) || room.floor < 1
        || !Number.isSafeInteger(room.capacity) || room.capacity < 1
        || !Number.isSafeInteger(room.occupied) || room.occupied < 0
        || !Number.isSafeInteger(room.unavailable) || room.unavailable < 0
        || room.occupied + room.unavailable > room.capacity
        || !Array.isArray(room.occupants) || room.occupants.some((name) => typeof name !== 'string')
        || assignedStudents.some((student) => typeof student.name !== 'string')) {
        throw safetyError('A Room has invalid capacity, occupancy, or occupant data; no records were changed.');
    }
    if (room.unavailable !== 0 && beds.length === 0) {
        throw safetyError('Unavailable Bed identities cannot be verified; migration will not assign Maintenance state to generated labels.');
    }
    if (room.unavailable !== 0) {
        throw safetyError('Existing unavailable Bed identity mapping is not supported by the legacy inventory; reconcile it before migration.');
    }
    const expectedNames = assignedStudents.map((student) => student.name).sort();
    const actualNames = [...room.occupants].sort();
    if (room.occupied !== assignedStudents.length || JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
        throw safetyError('Student assignments and Room occupancy snapshots contradict each other; no records were changed.');
    }
    if (room.status !== computeRoomStatus(room)) throw safetyError('A Room status conflicts with its capacity projections; reconcile it before migration.');
};

const validateLegacyInventory = (inventory) => {
    if (inventory.hostels.length || inventory.beds.length || inventory.allotments.length) {
        throw safetyError('Partial or unrecognized canonical housing data exists; migration stopped without repairs.');
    }
    if (inventory.rooms.some((room) => room.hostelId !== null && room.hostelId !== undefined)) {
        throw safetyError('A Room is already linked to a Hostel while canonical housing data is incomplete; migration stopped.');
    }
    const roomsByNumber = new Map();
    for (const room of inventory.rooms) {
        if (roomsByNumber.has(room.number)) throw safetyError('Duplicate Room numbers prevent an unambiguous migration.');
        roomsByNumber.set(room.number, room);
    }
    const studentsByRoom = new Map();
    for (const student of inventory.students) {
        const isArchived = student.isArchived === true || Boolean(student.archivedAt);
        const roomNumber = student.roomNumber;
        if (isArchived) {
            if (roomNumber !== null && roomNumber !== undefined && roomNumber !== '') {
                throw safetyError('An archived Student still has a Room assignment; reconcile it before migration.');
            }
            continue;
        }
        if (roomNumber === null || roomNumber === undefined || roomNumber === '') continue;
        if (typeof roomNumber !== 'string') throw safetyError('A Student Room assignment has an invalid type; migration stopped.');
        const room = roomsByNumber.get(roomNumber);
        if (!room) throw safetyError('A Student assignment references a missing or archived Room; migration stopped.');
        if (!studentsByRoom.has(String(room._id))) studentsByRoom.set(String(room._id), []);
        studentsByRoom.get(String(room._id)).push(student);
    }
    for (const room of inventory.rooms) {
        if (room.hostelId) throw safetyError('A Room is already partially linked to canonical housing.');
        validateRoomProjection(room, studentsByRoom.get(String(room._id)) || [], []);
    }
    const bedsToCreate = inventory.rooms.reduce((sum, room) => sum + room.capacity, 0);
    const writes = 1 + inventory.rooms.length + bedsToCreate + inventory.students.filter((student) => (
        student.isArchived !== true && !student.archivedAt && typeof student.roomNumber === 'string' && student.roomNumber.length > 0
    )).length;
    if (writes > MAX_TRANSACTION_WRITES) throw safetyError('The migration exceeds its bounded transaction size; split deployment planning and obtain separate approval.');
    return Object.freeze({
        state: 'legacy',
        assignedStudentCount: inventory.students.filter((student) => student.isArchived !== true && !student.archivedAt && typeof student.roomNumber === 'string' && student.roomNumber.length > 0).length,
        activeRoomCount: inventory.rooms.length,
        bedCount: bedsToCreate,
        hostelCount: 1,
        transactionWriteCount: writes
    });
};

const validateCompleteInventory = (inventory, { requireInitialHostelName = true } = {}) => {
    const initialHostels = inventory.hostels.filter((hostel) => hostel.code === 'H01');
    if (initialHostels.length !== 1 || (requireInitialHostelName && initialHostels[0].name !== 'Harbor Hostel')
        || initialHostels[0].status !== 'Active' || initialHostels[0].archivedAt) {
        throw safetyError('Canonical housing is partial or inconsistent: exactly one active H01 hostel is required.');
    }
    const hostelsById = new Map(inventory.hostels.map((hostel) => [String(hostel._id), hostel]));
    const roomsById = new Map(inventory.rooms.map((room) => [String(room._id), room]));
    const roomsByNumber = new Map(inventory.rooms.map((room) => [room.number, room]));
    if (roomsByNumber.size !== inventory.rooms.length) throw safetyError('Canonical housing contains duplicate Room numbers.');
    const studentsById = new Map(inventory.students.map((student) => [String(student._id), student]));
    const activeByStudent = new Map();
    const activeByRoom = new Map();
    const activeByBed = new Set();
    for (const allotment of inventory.allotments) {
        if (!['active', 'released', 'transferred', 'cancelled'].includes(allotment.status)
            || !['verified', 'legacy-unresolved'].includes(allotment.assignmentResolution)) {
            throw safetyError('Canonical housing contains an unsupported Allotment lifecycle state.');
        }
    }
    for (const allotment of inventory.allotments.filter((item) => item.status === 'active')) {
        const studentKey = String(allotment.studentId);
        const roomKey = String(allotment.roomId);
        const student = studentsById.get(studentKey);
        const room = roomsById.get(roomKey);
        if (!student || student.isArchived || student.archivedAt || !room || room.archivedAt || room.status === 'Archived'
            || student.roomNumber !== room.number || activeByStudent.has(studentKey)) {
            throw safetyError('An active Allotment has a missing, archived, duplicate, or mismatched Student/Room relationship.');
        }
        activeByStudent.set(studentKey, allotment);
        if (!activeByRoom.has(roomKey)) activeByRoom.set(roomKey, []);
        activeByRoom.get(roomKey).push(allotment);
    }
    const bedsByRoom = new Map();
    const bedsById = new Map();
    for (const bed of inventory.beds) {
        if (!bed.roomId) throw safetyError('A canonical Bed has no Room relationship.');
        if (!['Available', 'Maintenance'].includes(bed.operationalState)) throw safetyError('A canonical Bed has an unsupported operational state.');
        const roomKey = String(bed.roomId);
        if (!roomsById.has(roomKey)) throw safetyError('A canonical Bed references a missing Room.');
        bedsById.set(String(bed._id), bed);
        if (!bedsByRoom.has(roomKey)) bedsByRoom.set(roomKey, []);
        bedsByRoom.get(roomKey).push(bed);
    }
    for (const allotment of activeByStudent.values()) {
        if (allotment.assignmentResolution === 'legacy-unresolved') {
            if (allotment.bedId) throw safetyError('A legacy-unresolved Allotment must not claim a physical Bed.');
            continue;
        }
        if (allotment.assignmentResolution !== 'verified' || !allotment.bedId) throw safetyError('An active Allotment has an unsupported assignment resolution.');
        const bed = bedsById.get(String(allotment.bedId));
        if (!bed || String(bed.roomId) !== String(allotment.roomId) || bed.archivedAt || bed.operationalState !== 'Available'
            || activeByBed.has(String(bed._id))) throw safetyError('A verified active Allotment has an invalid or duplicate Bed relationship.');
        activeByBed.add(String(bed._id));
    }
    for (const student of inventory.students) {
        if (student.isArchived || student.archivedAt) {
            if (student.roomNumber !== null && student.roomNumber !== undefined && student.roomNumber !== '') {
                throw safetyError('An archived Student retains a Room assignment.');
            }
            continue;
        }
        const roomNumber = student.roomNumber;
        if (roomNumber !== null && roomNumber !== undefined && roomNumber !== '') {
            const room = typeof roomNumber === 'string' ? roomsByNumber.get(roomNumber) : null;
            if (!room || !activeByStudent.has(String(student._id))) throw safetyError('A Student Room assignment has no matching active Allotment.');
        } else if (activeByStudent.has(String(student._id))) {
            throw safetyError('An active Allotment has no matching Student Room assignment.');
        }
    }
    for (const room of inventory.rooms) {
        const isArchived = Boolean(room.archivedAt) || room.status === 'Archived';
        if (isArchived) {
            if (activeByRoom.has(String(room._id))) throw safetyError('An archived Room has active Allotments.');
            continue;
        }
        const hostel = room.hostelId && hostelsById.get(String(room.hostelId));
        if (!hostel || hostel.status === 'Archived' || hostel.archivedAt) throw safetyError('An active Room has no valid Hostel relationship.');
        const roomBeds = (bedsByRoom.get(String(room._id)) || []).filter((bed) => !bed.archivedAt);
        const roomAllotments = activeByRoom.get(String(room._id)) || [];
        const roomStudents = roomAllotments.map((allotment) => studentsById.get(String(allotment.studentId)));
        if (roomBeds.length !== room.capacity) throw safetyError('Room capacity does not match active Bed inventory.');
        const expectedLabels = generateBedLabels(room.capacity);
        if (expectedLabels.some((label) => !roomBeds.some((bed) => bed.label === label))) {
            throw safetyError('Room Bed labels do not match the canonical capacity labels.');
        }
        if (room.occupied !== roomAllotments.length) throw safetyError('Room occupied count does not match active Allotments.');
        const unavailable = roomBeds.filter((bed) => bed.operationalState === 'Maintenance').length;
        if (room.unavailable !== unavailable) throw safetyError('Room unavailable count does not match Bed maintenance state.');
        if (!Array.isArray(room.occupants)
            || JSON.stringify([...room.occupants].sort()) !== JSON.stringify(roomStudents.map((student) => student.name).sort())) {
            throw safetyError('Room occupant names do not match active Student assignments.');
        }
        if (room.status !== computeRoomStatus(room)) throw safetyError('Room status does not match canonical capacity projections.');
    }
    return Object.freeze({
        state: 'complete',
        assignedStudentCount: activeByStudent.size,
        activeRoomCount: inventory.rooms.filter((room) => !room.archivedAt && room.status !== 'Archived').length,
        bedCount: inventory.beds.filter((bed) => !bed.archivedAt).length,
        hostelCount: inventory.hostels.length,
        transactionWriteCount: 0
    });
};

const classifyInventory = (inventory, options = {}) => {
    const canonicalBusinessCount = inventory.hostels.length + inventory.beds.length + inventory.allotments.length;
    const hasRoomLink = inventory.rooms.some((room) => room.hostelId !== null && room.hostelId !== undefined);
    if (canonicalBusinessCount === 0 && !hasRoomLink) return validateLegacyInventory(inventory);
    // Empty Rooms and/or unassigned Students are valid canonical states. The
    // complete-state validator checks every relationship and capacity rather
    // than treating zero Bed or Allotment counts as evidence of partial work.
    return validateCompleteInventory(inventory, options);
};

const collectionNames = (models) => ({
    ...Object.fromEntries(Object.entries(models).filter(([name]) => name !== 'IdentifierCounter')
        .map(([name, model]) => [name, model.collection.collectionName])),
    IdentifierCounter: models.IdentifierCounter.collection.collectionName
});

const getCollections = async (db) => {
    const listed = await db.listCollections({}, { nameOnly: true }).toArray();
    return new Set(listed.map((item) => item.name));
};

const findDocuments = async (db, collectionName, projection, collections, session) => {
    if (!collections.has(collectionName)) return [];
    const options = projection ? { projection, ...(session ? { session } : {}) } : (session ? { session } : {});
    return db.collection(collectionName).find({}, options).toArray();
};

const loadInventory = async (db, { models = DEFAULT_MODELS, session, collections: suppliedCollections } = {}) => {
    const names = collectionNames(models);
    // listCollections is metadata I/O and is not part of the transaction.
    // Transactional callers pass the preflight-verified set captured before
    // starting the session; all document reads below use that same session.
    const collections = suppliedCollections || await getCollections(db);
    // Keep every operation sequential because this function also runs inside a
    // transaction session, which must not be used concurrently.
    const hostels = await findDocuments(db, names.Hostel, { _id: 1, code: 1, name: 1, status: 1, archivedAt: 1 }, collections, session);
    const rooms = await findDocuments(db, names.Room, { _id: 1, number: 1, hostelId: 1, type: 1, floor: 1, capacity: 1, occupied: 1, unavailable: 1, status: 1, occupants: 1, archivedAt: 1 }, collections, session);
    const beds = await findDocuments(db, names.Bed, { _id: 1, roomId: 1, label: 1, operationalState: 1, archivedAt: 1 }, collections, session);
    const allotments = await findDocuments(db, names.Allotment, {
        _id: 1, studentId: 1, roomId: 1, bedId: 1, status: 1,
        assignmentResolution: 1, assignedAt: 1, academicSession: 1
    }, collections, session);
    const students = await findDocuments(db, names.Student, { _id: 1, name: 1, roomNumber: 1, isArchived: 1, archivedAt: 1 }, collections, session);
    const counters = await findDocuments(db, names.IdentifierCounter, { _id: 1, sequence: 1 }, collections, session);
    const payments = await findDocuments(db, names.Payment, { _id: 1, transactionId: 1 }, collections, session);
    const maintenance = await findDocuments(db, names.MaintenanceTicket, { _id: 1, ticketId: 1 }, collections, session);
    const protectedCounts = {};
    for (const name of LEGACY_DATA_COLLECTIONS) {
        const collectionName = names[name];
        if (!collectionName) continue;
        protectedCounts[name] = collections.has(collectionName)
            ? await db.collection(collectionName).countDocuments({}, session ? { session } : {})
            : 0;
    }
    const inventory = { hostels, rooms, beds, allotments, students, counters, payments, maintenance, protectedCounts, collections, names };
    inventory.counterReadiness = requireValidCounterState(counters, payments, maintenance);
    inventory.fingerprint = sourceStateDigest(inventory);
    return inventory;
};

const readIndexMap = async (db, models = DEFAULT_MODELS) => {
    const names = collectionNames(models);
    const collections = await getCollections(db);
    const indexMap = {};
    for (const modelName of new Set(REQUIRED_INDEXES.map((item) => item.model))) {
        const collectionName = names[modelName];
        if (!collectionName || !collections.has(collectionName)) {
            indexMap[modelName] = [];
            continue;
        }
        try {
            indexMap[modelName] = await db.collection(collectionName).listIndexes().toArray();
        } catch {
            throw safetyError(`Required indexes for ${modelName} could not be inspected; no writes were made.`);
        }
    }
    return { indexMap, collections, names };
};

const inspectPreflight = async (db, options = {}) => {
    const inventory = await loadInventory(db, options);
    const classification = classifyInventory(inventory, options.housingValidation);
    const { indexMap, collections, names } = await readIndexMap(db, options.models || DEFAULT_MODELS);
    const indexPlan = inspectRequiredIndexPlan(indexMap);
    return { inventory, classification, indexPlan, indexMap, collections, names, models: options.models || DEFAULT_MODELS };
};

const fingerprintBusinessRecords = async (db) => {
    const collections = [...await getCollections(db)].sort();
    const digest = crypto.createHash('sha256');
    let documentCount = 0;
    for (const name of collections) {
        const documents = await db.collection(name).find({}).toArray();
        documents.sort((left, right) => String(left._id).localeCompare(String(right._id)));
        for (const document of documents) {
            digest.update(name);
            digest.update('\0');
            digest.update(mongoose.mongo.BSON.EJSON.stringify(document, { relaxed: false }));
            digest.update('\n');
            documentCount += 1;
        }
    }
    return Object.freeze({ sha256: digest.digest('hex'), documentCount, collectionCount: collections.length });
};

const readPhysicalIndexInventory = async (db) => {
    const names = [...await getCollections(db)].sort();
    const result = new Map();
    for (const name of names) {
        try {
            const indexes = await db.collection(name).listIndexes().toArray();
            result.set(name, indexes.sort((left, right) => String(left.name).localeCompare(String(right.name))));
        } catch {
            throw safetyError('An existing physical index inventory could not be read; no completed-state index changes were attempted.');
        }
    }
    return result;
};

const assertCompletedStatePreflight = (preflight) => {
    if (preflight.classification.state !== 'complete') {
        throw safetyError('Completed-state index preparation requires fully consistent canonical housing; legacy or partial state is not modified.');
    }
    const unexpected = preflight.indexPlan.create.filter((requirement) => !COMPLETED_INDEX_REQUIREMENTS.includes(requirement));
    if (unexpected.length) {
        throw safetyError(`Unexpected migration work is planned (${unexpected.map((item) => `${item.model}.${Object.keys(item.keys).join('+')}`).join(', ')}); no indexes or collections were created.`);
    }
};

const verifyCompletedStateIdentityReadiness = async ({
    db,
    models,
    indexInspector = inspectIdentityIndexes,
    inventoryLoader = loadIdentityInventory,
    inventoryAnalyzer = analyzeIdentityInventory
} = {}) => {
    // Preparation may add only AuthSession and Hostel Services indexes.
    // Preflight must validate identity data without requiring those
    // same indexes to exist already. Normal startup and the post-apply check
    // continue to use verifyIdentityDatabaseReadiness, which requires all of
    // them.
    const indexState = await indexInspector(db, models, { allowEmptyBootstrap: true });
    const expectedMissing = new Map(COMPLETED_INDEX_REQUIREMENTS.map((item) => [
        `${item.model}.${Object.keys(item.keys).join('+')}`, COLLECTION_NAMES[item.model]
    ]));
    const unexpectedMissing = indexState.missing.filter((item) => (
        expectedMissing.get(item.label) !== item.collection
    ));
    if (unexpectedMissing.length) {
        throw safetyError(`Completed-state identity preflight found unexpected missing indexes (${unexpectedMissing.map((item) => item.label).join(', ')}).`);
    }
    if (indexState.obsolete.length) {
        throw safetyError('Completed-state identity preflight found obsolete identity indexes; no index was changed.');
    }

    const inventory = await inventoryLoader(db);
    if (inventory.metadata.length !== 1
        || inventory.metadata[0]._id !== IDENTITY_MIGRATION_ID
        || inventory.metadata[0].version !== 1
        || inventory.metadata[0].state !== 'complete') {
        throw safetyError('Completed-state identity preflight requires exactly one recognized completed identity migration record.');
    }
    const analysis = inventoryAnalyzer(inventory, { requireComplete: true });
    if (analysis.conflicts.length) {
        throw safetyError(`Completed-state identity consistency verification found ${analysis.conflicts.length} issue(s).`);
    }
    return Object.freeze({ ready: true, missingAuthSessionIndexes: indexState.missing.map((item) => item.label) });
};

const assertOnlyPlannedIndexesAdded = ({ before, after, planned, authSessionCollectionName, names = { AuthSession: authSessionCollectionName } }) => {
    const authorizedNames = new Set(planned.map((item) => names[item.model]).filter(Boolean));
    const beforeNames = new Set(before.keys());
    const afterNames = new Set(after.keys());
    const removedCollections = [...beforeNames].filter((name) => !afterNames.has(name));
    const unexpectedCollections = [...afterNames].filter((name) => !beforeNames.has(name) && !authorizedNames.has(name));
    if (removedCollections.length || unexpectedCollections.length) {
        throw safetyError('The physical collection inventory changed outside the authorized collections. Inspect the database read-only.');
    }
    const expectedNewIndexes = [...planned];
    let addedCount = 0;
    for (const name of afterNames) {
        const prior = before.get(name) || [];
        const current = after.get(name) || [];
        const signature = (index) => mongoose.mongo.BSON.EJSON.stringify(index, { relaxed: false });
        const priorSignatures = new Set(prior.map(signature));
        const currentSignatures = new Set(current.map(signature));
        if ([...priorSignatures].some((item) => !currentSignatures.has(item))) {
            throw safetyError('An existing physical index was changed or removed; inspect the database read-only.');
        }
        const additions = current.filter((index) => !priorSignatures.has(signature(index)));
        if (!authorizedNames.has(name) && additions.length) {
            throw safetyError('An index was added outside the authorized collections. Inspect the database read-only.');
        }
        for (const definition of additions) {
            const matchIndex = expectedNewIndexes.findIndex((requirement) => names[requirement.model] === name && hasRequiredIndex([definition], requirement));
            const isExpectedAutomaticIdIndex = authorizedNames.has(name)
                && !beforeNames.has(name)
                && definition.name === '_id_'
                // MongoDB enforces _id uniqueness implicitly and may omit
                // the unique option from listIndexes().
                && (definition.unique === undefined || definition.unique === true)
                && !definition.hidden
                && hasRequiredIndex([{ ...definition, unique: true }], { keys: { _id: 1 }, unique: true, sparse: false });
            if (matchIndex < 0 && !isExpectedAutomaticIdIndex) {
                throw safetyError('An unplanned or incompatible index appeared during completed-state preparation.');
            }
            if (isExpectedAutomaticIdIndex) continue;
            expectedNewIndexes.splice(matchIndex, 1);
            addedCount += 1;
        }
    }
    if (expectedNewIndexes.length || addedCount !== planned.length) {
        throw safetyError('The prepared index delta did not match the exact approved required-index plan.');
    }
};

const runCompletedStateIndexPreparation = async ({
    db,
    mode,
    models = DEFAULT_MODELS,
    completedIdentityReadinessVerifier = verifyCompletedStateIdentityReadiness,
    identityReadinessVerifier = verifyIdentityDatabaseReadiness
}) => {
    await completedIdentityReadinessVerifier({ db });
    const preflight = await inspectPreflight(db, { models });
    assertCompletedStatePreflight(preflight);
    const documentFingerprintBefore = await fingerprintBusinessRecords(db);
    const physicalIndexesBefore = await readPhysicalIndexInventory(db);
    const plan = preflight.indexPlan.create;
    if (mode === 'completed-index-dry-run') {
        return Object.freeze({
            mode, target: 'demo_v2', state: 'dry-run',
            housingState: preflight.classification.state,
            indexesToCreate: plan.map((item) => `${item.model}.${Object.keys(item.keys).join('+')}`),
            documentFingerprint: documentFingerprintBefore.sha256,
            documents: documentFingerprintBefore.documentCount,
            existingCounters: preflight.inventory.counterReadiness,
            writesPerformed: false
        });
    }

    for (const requirement of plan) {
        const collectionName = preflight.names[requirement.model];
        try {
            // createIndex also creates an absent service or session namespace.
            await db.collection(collectionName).createIndex(requirement.keys, indexOptions(requirement));
        } catch {
            throw safetyError(`Additive completed-state index creation failed for ${requirement.model}.${Object.keys(requirement.keys).join('+')}; no existing index was dropped or replaced. Reinspect state before retrying.`);
        }
    }

    const finalPreflight = await inspectPreflight(db, { models });
    await identityReadinessVerifier({ db });
    assertCompletedStatePreflight(finalPreflight);
    if (finalPreflight.indexPlan.create.length) throw safetyError('Required indexes remain missing after completed-state preparation.');
    const documentFingerprintAfter = await fingerprintBusinessRecords(db);
    if (documentFingerprintAfter.sha256 !== documentFingerprintBefore.sha256
        || documentFingerprintAfter.documentCount !== documentFingerprintBefore.documentCount) {
        throw safetyError('Business-record fingerprints changed during index preparation. Keep writes quiesced and investigate the database read-only.');
    }
    const physicalIndexesAfter = await readPhysicalIndexInventory(db);
    assertOnlyPlannedIndexesAdded({
        before: physicalIndexesBefore,
        after: physicalIndexesAfter,
        planned: plan,
        names: preflight.names
    });
    if (JSON.stringify(preflight.inventory.counterReadiness) !== JSON.stringify(finalPreflight.inventory.counterReadiness)
        || preflight.inventory.fingerprint !== finalPreflight.inventory.fingerprint) {
        throw safetyError('Counters or canonical housing inventory changed during index preparation; inspect the database read-only.');
    }
    return Object.freeze({
        mode, target: 'demo_v2', state: plan.length ? 'prepared' : 'no-op',
        indexesCreated: plan.map((item) => `${item.model}.${Object.keys(item.keys).join('+')}`),
        businessRecordWrites: 0,
        documentFingerprintBefore: documentFingerprintBefore.sha256,
        documentFingerprintAfter: documentFingerprintAfter.sha256,
        countersPreserved: finalPreflight.inventory.counterReadiness,
        identityReady: true
    });
};

const ensureCanonicalCollections = async (db, collectionNamesToEnsure) => {
    const existing = await getCollections(db);
    for (const name of collectionNamesToEnsure) {
        if (existing.has(name)) continue;
        try {
            await db.createCollection(name);
            existing.add(name);
        } catch (error) {
            if (!isNamespaceExists(error)) throw safetyError('An additive canonical collection could not be prepared; existing data was not altered.');
            const refreshed = await getCollections(db);
            if (!refreshed.has(name)) throw safetyError('Canonical collection preparation reported a conflict and could not be verified.');
            existing.add(name);
        }
    }
};

const prepareHousingIndexes = async (db, initialPreflight) => {
    const plan = initialPreflight.indexPlan.create;
    if (!plan.length) return [];
    const canonicalCollectionNames = [...new Set(plan.map((item) => initialPreflight.names[item.model]))];
    await ensureCanonicalCollections(db, canonicalCollectionNames);
    for (const requirement of plan) {
        const collectionName = initialPreflight.names[requirement.model];
        try {
            await db.collection(collectionName).createIndex(requirement.keys, indexOptions(requirement));
        } catch {
            throw safetyError(`Additive index preparation failed for ${requirement.model}.${Object.keys(requirement.keys).join('+')}; no index was dropped or replaced. Existing additive indexes may remain and are safe to inspect on the next run.`);
        }
    }
    const refreshed = await readIndexMap(db, initialPreflight.models || DEFAULT_MODELS);
    const finalPlan = inspectRequiredIndexPlan(refreshed.indexMap);
    if (finalPlan.create.length) throw safetyError('Required housing indexes remain unverified after additive preparation.');
    return plan.map((item) => `${item.model}.${Object.keys(item.keys).join('+')}`);
};

const safePreflightSummary = (preflight) => ({
    state: preflight.classification.state,
    students: preflight.inventory.students.length,
    rooms: preflight.classification.activeRoomCount,
    plannedBeds: preflight.classification.bedCount,
    plannedAllotments: preflight.classification.assignedStudentCount,
    existingCounters: preflight.inventory.counterReadiness,
    housingIndexesToCreate: preflight.indexPlan.create.map((item) => `${item.model}.${Object.keys(item.keys).join('+')}`),
    existingRecordsPreserved: preflight.inventory.protectedCounts
});

const executeTransaction = async (connection, operation) => {
    let session;
    let failure;
    let outcome = 'not-committed';
    try {
        session = await connection.startSession();
        await session.withTransaction(() => operation(session), {
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
            readPreference: 'primary',
            maxCommitTimeMS: MAX_COMMIT_TIME_MS
        });
        outcome = 'committed';
    } catch (error) {
        if (isUncertainCommit(error)) {
            outcome = 'uncertain';
            failure = new MigrationSafetyError('Transaction commit outcome is uncertain. Keep the application stopped and perform read-only state verification before any retry.', 'MigrationOutcomeUncertainError');
        } else if (error instanceof MigrationSafetyError) {
            failure = error;
        } else {
            failure = safetyError('Housing migration transaction failed. Review the sanitized diagnostics and verify persisted state before retrying.');
        }
    }
    if (session) {
        try {
            await session.endSession();
        } catch {
            if (failure) failure.message += ' Session cleanup also failed.';
            else if (outcome === 'committed') {
                failure = safetyError('The transaction committed but its session could not be closed; verify persisted state before retrying.');
            } else {
                failure = safetyError('Transaction session cleanup failed; verify persisted state before retrying.');
            }
        }
    }
    if (failure) throw failure;
};

const applyLegacyWrites = async ({ inventory, session, models = DEFAULT_MODELS }) => {
    const [hostel] = await models.Hostel.create([{
        code: 'H01', name: 'Harbor Hostel', status: 'Active', archivedAt: null
    }], { session, ordered: true });
    const roomsByNumber = new Map(inventory.rooms.map((room) => [room.number, room]));
    const studentsByRoom = new Map();
    for (const student of inventory.students) {
        if (student.isArchived || student.archivedAt || typeof student.roomNumber !== 'string' || !student.roomNumber) continue;
        if (!studentsByRoom.has(student.roomNumber)) studentsByRoom.set(student.roomNumber, []);
        studentsByRoom.get(student.roomNumber).push(student);
    }
    const bedDocuments = [];
    const allotmentDocuments = [];
    for (const room of inventory.rooms) {
        const update = await models.Room.collection.updateOne(
            { _id: room._id, $or: [{ hostelId: { $exists: false } }, { hostelId: null }] },
            { $set: { hostelId: hostel._id } },
            { session }
        );
        if (update.matchedCount !== 1 || update.modifiedCount !== 1) {
            throw safetyError('A Room changed after preflight; the transaction will be aborted without overwriting it.');
        }
        const labels = generateBedLabels(room.capacity);
        const now = new Date();
        for (const label of labels) {
            bedDocuments.push({ roomId: room._id, label, operationalState: 'Available', allocationVersion: 0, archivedAt: null, createdAt: now, updatedAt: now });
        }
        for (const student of studentsByRoom.get(room.number) || []) {
            allotmentDocuments.push({
                studentId: student._id,
                roomId: room._id,
                status: 'active',
                assignmentResolution: 'legacy-unresolved',
                createdBy: null,
                releasedAt: null,
                academicSession: null
            });
        }
    }
    if (bedDocuments.length) await models.Bed.insertMany(bedDocuments, { session, ordered: true });
    if (allotmentDocuments.length) await models.Allotment.insertMany(allotmentDocuments, { session, ordered: true });
    return { hostel, bedCount: bedDocuments.length, allotmentCount: allotmentDocuments.length };
};

const verifyTargetTopology = async (connection, target) => {
    if (target.atlas === true) return verifyAcademicDemoTopology(connection);
    if (!connection?.db || connection.name !== target.database || connection.host !== target.host
        || Number(connection.port) !== target.port || typeof connection.startSession !== 'function') {
        throw safetyError('Connected MongoDB identity does not match the explicitly approved migration target.');
    }
    let hello;
    let status;
    try {
        hello = await connection.db.admin().command({ hello: 1 });
        status = await connection.db.admin().command({ replSetGetStatus: 1 });
    } catch {
        throw safetyError('MongoDB topology could not be independently verified; no migration preflight or write was performed.');
    }
    const members = Array.isArray(status.members) ? status.members : [];
    if (hello.setName !== target.replicaSet || hello.isWritablePrimary !== true
        || status.set !== target.replicaSet || members.length !== 1
        || members[0].health !== 1 || members[0].state !== 1 || members[0].self !== true) {
        throw safetyError('The approved target must be a single healthy writable primary in the expected replica set.');
    }
    let session;
    let failure = false;
    try {
        session = await connection.startSession();
        await session.withTransaction(async () => {
            const users = connection.db.collection(COLLECTION_NAMES.User);
            await users.findOne({}, { projection: { _id: 1 }, session });
        }, {
            readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' },
            readPreference: 'primary', maxCommitTimeMS: MAX_COMMIT_TIME_MS
        });
    } catch {
        failure = true;
    } finally {
        if (session) {
            try { await session.endSession(); } catch { failure = true; }
        }
    }
    if (failure) throw safetyError('A read-only transaction capability probe failed; no migration preflight or write was performed.');
    return true;
};

const runMigration = async ({
    connection,
    targetName,
    mode,
    uri,
    env = process.env,
    confirmations = {},
    models = DEFAULT_MODELS,
    completedIdentityReadinessVerifier = verifyCompletedStateIdentityReadiness,
    identityReadinessVerifier = verifyIdentityDatabaseReadiness
}) => {
    const target = validateTarget({ targetName, mode, uri, env, confirmations });
    const base = connection?.base || mongoose;
    base.set('autoIndex', false);
    base.set('autoCreate', false);
    for (const model of Object.values(models)) {
        if (model?.schema?.options) {
            model.schema.options.autoIndex = false;
            model.schema.options.autoCreate = false;
        }
    }
    await verifyTargetTopology(connection, target);
    const db = connection.db;
    if (COMPLETED_INDEX_MODES.includes(mode)) {
        return runCompletedStateIndexPreparation({
            db, mode, models, completedIdentityReadinessVerifier, identityReadinessVerifier
        });
    }
    const preflight = await inspectPreflight(db, { models });
    if (mode === 'dry-run') return Object.freeze({ mode, target: target.name, preflight: safePreflightSummary(preflight), writesPerformed: false });

    const indexesCreated = await prepareHousingIndexes(db, { ...preflight, models });
    const afterIndexPreparation = await inspectPreflight(db, { models });
    if (afterIndexPreparation.classification.state === 'complete') {
        return Object.freeze({
            mode, target: target.name, state: 'no-op', indexesCreated,
            summary: safePreflightSummary(afterIndexPreparation), businessRecordWrites: 0
        });
    }
    if (afterIndexPreparation.classification.state !== 'legacy') throw safetyError('Migration state changed during additive index preparation; no business records were written.');

    let writes;
    await executeTransaction(connection, async (session) => {
        const current = await loadInventory(db, { models, session, collections: afterIndexPreparation.inventory.collections });
        const currentClassification = classifyInventory(current);
        if (currentClassification.state !== 'legacy' || current.fingerprint !== afterIndexPreparation.inventory.fingerprint) {
            throw safetyError('Legacy data changed after preflight; the transaction will abort without applying the migration.');
        }
        writes = await applyLegacyWrites({ inventory: current, session, models });
        const verified = await loadInventory(db, { models, session, collections: afterIndexPreparation.inventory.collections });
        const finalState = classifyInventory(verified);
        if (finalState.state !== 'complete') throw safetyError('Canonical housing verification failed inside the transaction; all transactional writes will be aborted.');
    });

    const finalPreflight = await inspectPreflight(db, { models });
    if (finalPreflight.classification.state !== 'complete' || finalPreflight.indexPlan.create.length) {
        throw safetyError('Migration committed but post-commit readiness verification failed. Keep the application stopped and review the database without rerunning automatically.');
    }
    return Object.freeze({
        mode, target: target.name, state: 'applied', indexesCreated,
        roomsLinked: writes ? afterIndexPreparation.classification.activeRoomCount : 0,
        bedsCreated: writes?.bedCount || 0,
        allotmentsCreated: writes?.allotmentCount || 0,
        protectedRecordsPreserved: finalPreflight.inventory.protectedCounts,
        countersPreserved: finalPreflight.inventory.counterReadiness,
        writesPerformed: true
    });
};

const sanitizeResult = (result) => JSON.stringify(result, null, 2);

const main = async (argv = process.argv.slice(2), env = process.env) => {
    const args = parseCliArguments(argv);
    const uri = env.HMS_HOUSING_MIGRATION_URI;
    const target = validateTarget({
        targetName: args.targetName, mode: args.mode, uri, env, confirmations: args.confirmations
    });
    // Never load dotenv here and never fall back to MONGO_URI.
    mongoose.set('autoIndex', false);
    mongoose.set('autoCreate', false);
    let operationError;
    try {
        await mongoose.connect(uri, {
            autoIndex: false, autoCreate: false,
            serverSelectionTimeoutMS: 10_000, connectTimeoutMS: 5_000, socketTimeoutMS: 30_000
        });
        const result = await runMigration({
            connection: mongoose.connection,
            targetName: target.name,
            mode: target.mode,
            uri: target.uri,
            env,
            confirmations: args.confirmations
        });
        process.stdout.write(`${sanitizeResult(result)}\n`);
        return result;
    } catch (error) {
        operationError = error;
        throw error;
    } finally {
        if (mongoose.connection.readyState !== 0) {
            try {
                await mongoose.disconnect();
            } catch {
                if (operationError instanceof MigrationSafetyError) {
                    operationError.message += ' MongoDB connection cleanup also failed; preserve the backup and inspect state read-only.';
                } else if (!operationError) {
                    throw safetyError('Migration work completed but MongoDB connection cleanup failed; inspect state read-only before retrying.');
                }
            }
        }
    }
};

if (require.main === module) {
    main().catch((error) => {
        const known = error instanceof MigrationSafetyError;
        const message = known ? error.message : 'Housing migration failed during a database operation. Preserve the backup and inspect state read-only before retrying.';
        process.stderr.write(`${error?.name === 'MigrationOutcomeUncertainError' ? 'MigrationOutcomeUncertainError' : 'HousingMigrationError'}: ${message}\n`);
        process.exitCode = 1;
    });
}

module.exports = {
    HOUSING_INDEXES,
    LEGACY_DATA_COLLECTIONS,
    MAX_COMMIT_TIME_MS,
    MAX_TRANSACTION_WRITES,
    MIGRATION_NAME,
    ORIGINAL_INDEXES,
    TARGETS,
    COMPLETED_INDEX_AUTH_SESSION_REQUIREMENTS,
    COMPLETED_INDEX_SERVICE_REQUIREMENTS,
    COMPLETED_INDEX_REQUIREMENTS,
    COMPLETED_INDEX_CONFIRMATION,
    COMPLETED_INDEX_MODES,
    MigrationSafetyError,
    assertCompletedStatePreflight,
    assertOnlyPlannedIndexesAdded,
    classifyInventory,
    executeTransaction,
    fingerprintBusinessRecords,
    indexOptions,
    inspectRequiredIndexPlan,
    inspectPreflight,
    loadInventory,
    main,
    parseCliArguments,
    prepareHousingIndexes,
    readPhysicalIndexInventory,
    requireValidCounterState,
    runCompletedStateIndexPreparation,
    verifyCompletedStateIdentityReadiness,
    runMigration,
    safePreflightSummary,
    validateCompleteInventory,
    validateLegacyInventory,
    validateTarget,
    verifyCompletedIndexBackup,
    verifyTargetTopology
};
