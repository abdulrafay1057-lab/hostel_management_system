const HostelApplication = require('../models/HostelApplication');
const IdentityClaim = require('../models/IdentityClaim');
const isDeepStrictEqual = require('node:util').isDeepStrictEqual;

const REQUIRED_APPLICATION_INDEXES = Object.freeze([
    { keys: { applicationReference: 1 }, unique: true },
    { keys: { accessSecretHash: 1 }, unique: true },
    { keys: { registrationNumber: 1, academicSession: 1 }, unique: false },
    { keys: { registrationNumberKey: 1, academicSessionKey: 1 }, unique: false },
    { keys: { status: 1, submittedAt: -1 }, unique: false },
    { keys: { studentId: 1 }, unique: false }
]);

const OBSOLETE_UNCONDITIONAL_IDENTITY_INDEXES = Object.freeze([
    { keys: { registrationNumber: 1, academicSession: 1 }, unique: true },
    { keys: { registrationNumberKey: 1, academicSessionKey: 1 }, unique: true }
]);

const REQUIRED_VERIFIED_CLAIM_INDEXES = Object.freeze([
    { keys: { kind: 1, normalizedValue: 1 }, unique: true, partialFilterExpression: { state: 'reserved' } },
    {
        keys: { kind: 1, ownerType: 1, ownerId: 1 }, unique: true,
        partialFilterExpression: { state: 'reserved', kind: { $in: ['email', 'verified_application'] } }
    }
]);

const sameOrderedObject = (left, right) => {
    const a = Object.entries(left || {});
    const b = Object.entries(right || {});
    return a.length === b.length && a.every(([key, value], index) => key === b[index][0] && value === b[index][1]);
};
const isSimpleCollation = (collation) => collation === undefined
    || (collation?.locale === 'simple' && Object.keys(collation).length === 1);

const compatibleIndex = (index, requirement) => sameOrderedObject(index.key, requirement.keys)
    && (requirement.unique ? index.unique === true : index.unique !== true)
    && index.sparse !== true
    && index.partialFilterExpression === undefined
    && index.expireAfterSeconds === undefined
    && isSimpleCollation(index.collation);

const verifyApplicationIndexReadiness = async ({
    collection = HostelApplication.collection,
    claimCollection = IdentityClaim.collection
} = {}) => {
    if (!collection || typeof collection.listIndexes !== 'function') {
        throw new Error('Application indexes are not ready. Complete the approved index deployment before enabling application endpoints.');
    }
    let indexes;
    try {
        indexes = await collection.listIndexes().toArray();
    } catch {
        throw new Error('Application index readiness could not be verified. Application endpoints remain unavailable.');
    }
    const missing = REQUIRED_APPLICATION_INDEXES.filter((requirement) => !indexes.some((index) => compatibleIndex(index, requirement)));
    const obsolete = OBSOLETE_UNCONDITIONAL_IDENTITY_INDEXES.some((requirement) => indexes.some((index) =>
        index.unique === true && sameOrderedObject(index.key, requirement.keys)));
    if (obsolete) {
        throw new Error('Obsolete unconditional unique application identity indexes remain. Complete the controlled index transition before enabling application endpoints.');
    }
    if (missing.length) {
        throw new Error('Required HostelApplication indexes are missing or incompatible. Complete the controlled index transition; application endpoints remain unavailable.');
    }
    if (!claimCollection || typeof claimCollection.listIndexes !== 'function') {
        throw new Error('Verified application identity claim indexes cannot be verified. Application endpoints remain unavailable.');
    }
    let claimIndexes;
    try {
        claimIndexes = await claimCollection.listIndexes().toArray();
    } catch {
        throw new Error('Verified application identity claim indexes could not be read. Application endpoints remain unavailable.');
    }
    const claimIndexCompatible = (actual, expected) => sameOrderedObject(actual.key, expected.keys)
        && actual.unique === true
        && isDeepStrictEqual(actual.partialFilterExpression, expected.partialFilterExpression)
        && actual.sparse !== true
        && actual.expireAfterSeconds === undefined
        && isSimpleCollation(actual.collation);
    if (REQUIRED_VERIFIED_CLAIM_INDEXES.some((requirement) => !claimIndexes.some((index) => claimIndexCompatible(index, requirement)))) {
        throw new Error('Required verified application identity claim indexes are missing or incompatible. Application endpoints remain unavailable.');
    }
    return true;
};

module.exports = {
    OBSOLETE_UNCONDITIONAL_IDENTITY_INDEXES,
    REQUIRED_APPLICATION_INDEXES,
    REQUIRED_VERIFIED_CLAIM_INDEXES,
    compatibleIndex,
    isSimpleCollation,
    verifyApplicationIndexReadiness
};
