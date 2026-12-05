const User = require('../models/User');
const RegistrationCode = require('../models/RegistrationCode');
const Student = require('../models/Student');
const Room = require('../models/Room');
const Payment = require('../models/Payment');
const MaintenanceTicket = require('../models/MaintenanceTicket');

const REQUIRED_INDEXES = Object.freeze([
    { model: 'User', field: 'email', unique: true, sparse: false },
    { model: 'User', field: 'studentId', unique: true, sparse: true },
    { model: 'RegistrationCode', field: 'codeHash', unique: true, sparse: false },
    { model: 'Student', field: 'email', unique: true, sparse: false },
    { model: 'Student', field: 'registrationNumber', unique: true, sparse: false },
    { model: 'Room', field: 'number', unique: true, sparse: false },
    { model: 'Payment', field: 'transactionId', unique: true, sparse: false },
    { model: 'MaintenanceTicket', field: 'ticketId', unique: true, sparse: false }
]);

const DEFAULT_COLLECTIONS = Object.freeze({
    User: User.collection,
    RegistrationCode: RegistrationCode.collection,
    Student: Student.collection,
    Room: Room.collection,
    Payment: Payment.collection,
    MaintenanceTicket: MaintenanceTicket.collection
});

const hasRequiredIndex = (indexes, requirement) => indexes.some((index) => {
    const keys = Object.entries(index.key || {});
    const singleExpectedKey = keys.length === 1 && keys[0][0] === requirement.field && keys[0][1] === 1;
    const matchingUniqueness = index.unique === requirement.unique;
    const matchingSparsity = (index.sparse === true) === requirement.sparse;
    const noPartialFilter = index.partialFilterExpression === undefined;
    const noExpiry = index.expireAfterSeconds === undefined;
    const supportedCollation = !index.collation || index.collation.locale === 'simple';

    return singleExpectedKey && matchingUniqueness && matchingSparsity && noPartialFilter && noExpiry && supportedCollation;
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
        const descriptions = missing.map(({ model, field, unique, sparse }) =>
            `${model}.${field} (unique${sparse ? ', sparse' : ''})`
        );
        throw readinessError(
            `Database index readiness failed: ${descriptions.join('; ')}. Resolve duplicate data and apply the required indexes through the deployment procedure; HMS will not create, replace, or drop indexes.`
        );
    }

    return true;
};

module.exports = { REQUIRED_INDEXES, hasRequiredIndex, verifyIndexReadiness };
