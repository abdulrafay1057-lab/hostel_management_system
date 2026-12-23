const User = require('../models/User');
const RegistrationCode = require('../models/RegistrationCode');
const Student = require('../models/Student');
const Room = require('../models/Room');
const Payment = require('../models/Payment');
const MaintenanceTicket = require('../models/MaintenanceTicket');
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

const REQUIRED_INDEXES = Object.freeze([
    { model: 'User', keys: { email: 1 }, unique: true, sparse: false },
    { model: 'User', keys: { studentId: 1 }, unique: true, sparse: true },
    { model: 'RegistrationCode', keys: { codeHash: 1 }, unique: true, sparse: false },
    { model: 'Student', keys: { email: 1 }, unique: true, sparse: false },
    { model: 'Student', keys: { registrationNumber: 1 }, unique: true, sparse: false },
    { model: 'Hostel', keys: { code: 1 }, unique: true, sparse: false },
    { model: 'Room', keys: { number: 1 }, unique: true, sparse: false },
    { model: 'Room', keys: { hostelId: 1, number: 1 }, unique: true, sparse: false },
    { model: 'Bed', keys: { roomId: 1, label: 1 }, unique: true, sparse: false },
    { model: 'Allotment', keys: { studentId: 1 }, unique: true, sparse: false, partialFilterExpression: { status: 'active' } },
    { model: 'Allotment', keys: { bedId: 1 }, unique: true, sparse: false, partialFilterExpression: { status: 'active', bedId: { $type: 'objectId' } } },
    { model: 'Payment', keys: { transactionId: 1 }, unique: true, sparse: false },
    { model: 'Payment', keys: { idempotencyKey: 1 }, unique: true, sparse: false, partialFilterExpression: { recordType: 'fee_settlement' } },
    { model: 'Payment', keys: { bankReferenceNormalized: 1 }, unique: true, sparse: false, partialFilterExpression: { recordType: 'fee_settlement', bankReferenceNormalized: { $type: 'string' } } },
    { model: 'Payment', keys: { studentId: 1, recordType: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Payment', keys: { feeLiabilityId: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'MaintenanceTicket', keys: { ticketId: 1 }, unique: true, sparse: false },
    { model: 'RenewalRequest', keys: { studentId: 1 }, unique: true, sparse: false, partialFilterExpression: { status: 'Pending' } },
    { model: 'TransferRequest', keys: { studentId: 1 }, unique: true, sparse: false, partialFilterExpression: { status: 'Pending' } },
    { model: 'VisitorVisit', keys: { studentId: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'VisitorVisit', keys: { status: 1, expectedArrivalAt: 1, createdAt: 1 }, unique: false, sparse: false },
    { model: 'VisitorVisit', keys: { createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Notice', keys: { status: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Notice', keys: { status: 1, audienceType: 1, audienceRoles: 1, publishedAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Complaint', keys: { studentId: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Complaint', keys: { status: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'Complaint', keys: { assignedTo: 1, status: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'AcademicSession', keys: { name: 1 }, unique: true, sparse: false },
    { model: 'AcademicSession', keys: { status: 1 }, unique: true, sparse: false, partialFilterExpression: { status: 'Active' } },
    { model: 'FeeStructure', keys: { academicSessionId: 1, isActive: 1, dueDate: 1, _id: -1 }, unique: false, sparse: false },
    { model: 'FeeLiability', keys: { studentId: 1, academicSessionId: 1, feeStructureId: 1 }, unique: true, sparse: false },
    { model: 'FeeLiability', keys: { studentId: 1, dueDate: 1, _id: -1 }, unique: false, sparse: false },
    { model: 'FeeLiability', keys: { academicSessionId: 1, dueDate: 1, _id: -1 }, unique: false, sparse: false },
    { model: 'AuthSession', keys: { sessionIdHash: 1 }, unique: true, sparse: false },
    { model: 'AuthSession', keys: { userId: 1, revokedAt: 1, lastActivityAt: -1 }, unique: false, sparse: false },
    { model: 'HostelService', keys: { hostelId: 1, availability: 1, category: 1, _id: 1 }, unique: false, sparse: false },
    { model: 'ServiceRequest', keys: { studentId: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'ServiceRequest', keys: { serviceId: 1, status: 1, createdAt: -1, _id: -1 }, unique: false, sparse: false },
    { model: 'ServiceRequest', keys: { studentId: 1, serviceId: 1 }, unique: true, sparse: false,
        partialFilterExpression: { status: { $in: ['Pending', 'Approved', 'In Progress'] } } }
]);

const DEFAULT_COLLECTIONS = Object.freeze({
    User: User.collection,
    RegistrationCode: RegistrationCode.collection,
    Student: Student.collection,
    Room: Room.collection,
    Payment: Payment.collection,
    MaintenanceTicket: MaintenanceTicket.collection,
    Hostel: Hostel.collection,
    Bed: Bed.collection,
    Allotment: Allotment.collection,
    RenewalRequest: RenewalRequest.collection,
    TransferRequest: TransferRequest.collection,
    VisitorVisit: VisitorVisit.collection,
    Notice: Notice.collection,
    Complaint: Complaint.collection,
    AcademicSession: AcademicSession.collection,
    FeeStructure: FeeStructure.collection,
    FeeLiability: FeeLiability.collection,
    AuthSession: AuthSession.collection,
    HostelService: HostelService.collection,
    ServiceRequest: ServiceRequest.collection
});

const sameOrderedObject = (left, right) => {
    const a = Object.entries(left || {});
    const b = Object.entries(right || {});
    return a.length === b.length && a.every(([key, value], index) => key === b[index][0]
        && JSON.stringify(value) === JSON.stringify(b[index][1]));
};

const hasRequiredIndex = (indexes, requirement) => indexes.some((index) => {
    const partialMatches = requirement.partialFilterExpression
        ? sameOrderedObject(index.partialFilterExpression, requirement.partialFilterExpression)
        : index.partialFilterExpression === undefined;
    return sameOrderedObject(index.key, requirement.keys)
        && (index.unique === true) === requirement.unique
        && (index.sparse === true) === requirement.sparse
        && partialMatches
        && index.expireAfterSeconds === undefined
        && (!index.collation || index.collation.locale === 'simple');
});

const readinessError = (message) => {
    const error = new Error(message);
    error.name = 'IndexReadinessError';
    return error;
};

const verifyIndexReadiness = async (collections = DEFAULT_COLLECTIONS) => {
    const indexesByModel = new Map();

    for (const modelName of new Set(REQUIRED_INDEXES.map(({ model }) => model))) {
        const collection = collections[modelName];
        if (!collection || typeof collection.listIndexes !== 'function') {
            throw readinessError(`Cannot inspect ${modelName} indexes. Restore the collection and required indexes before starting HMS.`);
        }

        try {
            indexesByModel.set(modelName, await collection.listIndexes().toArray());
        } catch (error) {
            if (error.code === 26 || error.codeName === 'NamespaceNotFound') {
                indexesByModel.set(modelName, []);
                continue;
            }
            throw readinessError(`Cannot verify ${modelName} indexes. Check database availability and index-inspection permissions, then restart HMS.`);
        }
    }

    const missing = REQUIRED_INDEXES.filter((requirement) =>
        !hasRequiredIndex(indexesByModel.get(requirement.model), requirement)
    );

    if (missing.length) {
        const descriptions = missing.map(({ model, keys, unique, sparse, partialFilterExpression }) =>
            `${model}.${Object.keys(keys).join('+')} (${unique ? 'unique' : 'non-unique'}${sparse ? ', sparse' : ''}${partialFilterExpression ? ', partial' : ''})`
        );
        throw readinessError(
            `Database index readiness failed: ${descriptions.join('; ')}. Resolve duplicate data and apply the required indexes through the deployment procedure; HMS will not create, replace, or drop indexes.`
        );
    }

    return true;
};

module.exports = { REQUIRED_INDEXES, hasRequiredIndex, verifyIndexReadiness };
