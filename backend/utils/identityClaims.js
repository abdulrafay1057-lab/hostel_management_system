'use strict';

const mongoose = require('mongoose');
const IdentityClaim = require('../models/IdentityClaim');
const Student = require('../models/Student');
const User = require('../models/User');
const HostelApplication = require('../models/HostelApplication');
const {
    IdentityInputError,
    normalizeApplicationIdentitySessionKey,
    normalizeEmailKey,
    normalizeRegistrationNumberKey
} = require('./canonicalIdentity');
const { assertIdentityReady } = require('../config/identityReadiness');
const { isRetryableTransactionConflict } = require('./transactions');

class IdentityClaimError extends Error {
    constructor(code, message, status) {
        super(message);
        this.name = 'IdentityClaimError';
        this.code = code;
        this.status = status;
    }
}

const isObjectId = (value) => value instanceof mongoose.Types.ObjectId
    || (typeof value === 'string' && /^[a-f\d]{24}$/i.test(value));
const objectId = (value, label) => {
    if (!isObjectId(value)) throw new IdentityInputError(`${label} must be a valid identifier.`);
    return value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(value);
};
const sameId = (left, right) => Boolean(left && right && String(left).toLowerCase() === String(right).toLowerCase());
const identityError = (code, message, status = 409) => new IdentityClaimError(code, message, status);
const duplicateConflict = () => identityError('IDENTITY_OWNERSHIP_CONFLICT', 'This identity is already reserved.', 409);
const missingClaim = () => identityError('IDENTITY_CLAIM_MISSING', 'The expected identity reservation is missing or inconsistent.', 409);
const invalidTransition = () => identityError('IDENTITY_LIFECYCLE_INVALID', 'The identity reservation cannot make this lifecycle transition.', 409);
const databaseFailure = () => new IdentityClaimError(
    'IDENTITY_DATABASE_FAILURE',
    'Identity could not be processed because a database or transaction operation failed.',
    500
);

const assertSession = (session) => {
    if (!session || typeof session.inTransaction !== 'function' || !session.inTransaction()) {
        throw identityError('IDENTITY_SESSION_REQUIRED', 'Identity changes require an active caller-owned transaction session.', 500);
    }
    return session;
};

const queryWithSession = (query, session, { simpleCollation = false } = {}) => {
    let bound = query;
    if (simpleCollation && typeof bound?.collation === 'function') bound = bound.collation({ locale: 'simple' });
    if (session && typeof bound?.session === 'function') bound = bound.session(session);
    return bound;
};

const runOperation = async (operation) => {
    try {
        return await operation();
    } catch (error) {
        if (error instanceof IdentityClaimError || error instanceof IdentityInputError) throw error;
        if (error?.code === 11000) throw duplicateConflict();
        if (isRetryableTransactionConflict(error)) throw error;
        throw databaseFailure();
    }
};

const createIdentityClaimService = ({
    IdentityClaimModel = IdentityClaim,
    StudentModel = Student,
    UserModel = User,
    ApplicationModel = HostelApplication,
    assertIdentityReady: assertReady = assertIdentityReady
} = {}) => {
    const readOne = async (model, method, criteria, session, projection) => {
        let query = model[method](criteria);
        if (projection && typeof query?.select === 'function') query = query.select(projection);
        return queryWithSession(query, session, { simpleCollation: true });
    };

    const findReserved = (kind, normalizedValue, session) => readOne(
        IdentityClaimModel,
        'findOne',
        { kind, normalizedValue, state: 'reserved' },
        session
    );

    const assertEmailAvailable = async ({ email, session }) => {
        assertReady();
        assertSession(session);
        const key = normalizeEmailKey(email);
        return runOperation(async () => {
            const claim = await findReserved('email', key, session);
            if (claim) throw duplicateConflict();
            return true;
        });
    };

    const assertOwner = (claim, ownerType, ownerId, linkedUserId) => {
        if (!claim || claim.ownerType !== ownerType || !sameId(claim.ownerId, ownerId)) throw duplicateConflict();
        if (linkedUserId !== undefined && !sameId(claim.linkedUserId, linkedUserId)) throw duplicateConflict();
        return claim;
    };

    const createReserved = async (document, session) => {
        try {
            const [claim] = await IdentityClaimModel.create([document], { session });
            return claim;
        } catch (error) {
            if (error?.code === 11000) throw duplicateConflict();
            throw error;
        }
    };

    const acquireReserved = async (document, session, { linkedUserMayBeAttached = false } = {}) => {
        if (document.kind === 'email' || document.kind === 'verified_application') {
            const ownerClaim = await readOne(IdentityClaimModel, 'findOne', {
                kind: document.kind, ownerType: document.ownerType, ownerId: document.ownerId, state: 'reserved'
            }, session);
            if (ownerClaim && ownerClaim.normalizedValue !== document.normalizedValue) throw duplicateConflict();
        }
        const current = await findReserved(document.kind, document.normalizedValue, session);
        if (!current) return createReserved(document, session);
        assertOwner(current, document.ownerType, document.ownerId);
        if (document.linkedUserId && current.linkedUserId && !sameId(current.linkedUserId, document.linkedUserId)) {
            throw duplicateConflict();
        }
        if (current.linkedUserId && !document.linkedUserId) return current;
        if (document.linkedUserId && !current.linkedUserId && linkedUserMayBeAttached) {
            const updated = await IdentityClaimModel.findOneAndUpdate(
                { _id: current._id, kind: document.kind, ownerType: document.ownerType, ownerId: document.ownerId, state: 'reserved', linkedUserId: { $exists: false } },
                { $set: { linkedUserId: document.linkedUserId } },
                { new: true, runValidators: true, session }
            );
            if (!updated) throw duplicateConflict();
            return updated;
        }
        if (document.linkedUserId && !sameId(current.linkedUserId, document.linkedUserId)) throw duplicateConflict();
        return current;
    };

    const claimStudentRegistration = async ({ studentId, registrationNumber, actorId, session }) => {
        assertReady();
        assertSession(session);
        const ownerId = objectId(studentId, 'Student ID');
        const actor = actorId === undefined ? undefined : objectId(actorId, 'Audit actor ID');
        const key = normalizeRegistrationNumberKey(registrationNumber);
        return runOperation(async () => {
            const student = await readOne(StudentModel, 'findById', ownerId, session, 'registrationNumber registrationNumberKey isArchived');
            if (!student || student.isArchived || normalizeRegistrationNumberKey(student.registrationNumber) !== key
                || student.registrationNumberKey !== key) throw missingClaim();
            return acquireReserved({
                kind: 'student_registration', normalizedValue: key, ownerType: 'student', ownerId,
                ...(actor ? { createdBy: actor } : {})
            }, session);
        });
    };

    const retainStudentRegistrationAlias = async ({ studentId, previousRegistrationNumber, actorId, session }) => {
        assertReady();
        assertSession(session);
        const ownerId = objectId(studentId, 'Student ID');
        const actor = objectId(actorId, 'Audit actor ID');
        const key = normalizeRegistrationNumberKey(previousRegistrationNumber);
        return runOperation(async () => {
            const student = await readOne(StudentModel, 'findById', ownerId, session, 'registrationNumber registrationNumberKey isArchived');
            if (!student || student.isArchived || normalizeRegistrationNumberKey(student.registrationNumber) !== key
                || student.registrationNumberKey !== key) throw missingClaim();
            let claim = await findReserved('student_registration', key, session);
            if (!claim) {
                claim = await createReserved({
                    kind: 'student_registration', normalizedValue: key, ownerType: 'student', ownerId,
                    isRegistrationAlias: true, aliasRecordedBy: actor, aliasRecordedAt: new Date(), aliasReason: 'registration_number_change'
                }, session);
                return claim;
            }
            assertOwner(claim, 'student', ownerId);
            if (claim.isRegistrationAlias) return claim;
            const updated = await IdentityClaimModel.findOneAndUpdate(
                { _id: claim._id, kind: 'student_registration', normalizedValue: key, ownerType: 'student', ownerId, state: 'reserved', isRegistrationAlias: false },
                { $set: { isRegistrationAlias: true, aliasRecordedBy: actor, aliasRecordedAt: new Date(), aliasReason: 'registration_number_change' } },
                { new: true, runValidators: true, session }
            );
            if (!updated) throw invalidTransition();
            return updated;
        });
    };

    const validateRegistrationOwnership = async ({ registrationNumber, studentId, session }) => {
        assertReady();
        assertSession(session);
        const key = normalizeRegistrationNumberKey(registrationNumber);
        const ownerId = objectId(studentId, 'Student ID');
        return runOperation(async () => {
            const claim = await findReserved('student_registration', key, session);
            if (!claim) throw missingClaim();
            return assertOwner(claim, 'student', ownerId);
        });
    };

    const studentEmailOwner = async ({ studentId, email, session, explicitLinkedUserId }) => {
        const ownerId = objectId(studentId, 'Student ID');
        const key = normalizeEmailKey(email);
        const student = await readOne(StudentModel, 'findById', ownerId, session, 'email isArchived');
        if (!student || student.isArchived || normalizeEmailKey(student.email) !== key) throw missingClaim();
        const linkedUser = await readOne(UserModel, 'findOne', { studentId: ownerId }, session, 'email studentId role isActive');
        if (linkedUser && linkedUser.role !== 'student') throw identityError('IDENTITY_CLAIM_INCONSISTENT', 'The linked account is not a Student account.', 409);
        if (linkedUser && normalizeEmailKey(linkedUser.email) !== key) throw missingClaim();
        if (explicitLinkedUserId && (!linkedUser || !sameId(linkedUser._id, explicitLinkedUserId))) throw duplicateConflict();
        return { ownerId, key, linkedUserId: linkedUser?._id };
    };

    const acquireStudentEmailClaim = async ({ studentId, email, actorId, session }) => {
        assertReady();
        assertSession(session);
        const actor = actorId === undefined ? undefined : objectId(actorId, 'Audit actor ID');
        return runOperation(async () => {
            const { ownerId, key, linkedUserId } = await studentEmailOwner({ studentId, email, session });
            return acquireReserved({
                kind: 'email', normalizedValue: key, ownerType: 'student', ownerId,
                ...(actor ? { createdBy: actor } : {}), ...(linkedUserId ? { linkedUserId } : {})
            }, session, { linkedUserMayBeAttached: true });
        });
    };

    const attachStudentUserToEmailClaim = async ({ studentId, userId, email, session }) => {
        assertReady();
        assertSession(session);
        const ownerId = objectId(studentId, 'Student ID');
        const linkedUserId = objectId(userId, 'User ID');
        const key = normalizeEmailKey(email);
        return runOperation(async () => {
            const { key: studentKey } = await studentEmailOwner({ studentId: ownerId, email, session, explicitLinkedUserId: linkedUserId });
            if (studentKey !== key) throw missingClaim();
            const claim = await findReserved('email', key, session);
            if (!claim) throw missingClaim();
            assertOwner(claim, 'student', ownerId);
            if (sameId(claim.linkedUserId, linkedUserId)) return claim;
            if (claim.linkedUserId) throw duplicateConflict();
            const updated = await IdentityClaimModel.findOneAndUpdate(
                { _id: claim._id, kind: 'email', normalizedValue: key, ownerType: 'student', ownerId, state: 'reserved', linkedUserId: { $exists: false } },
                { $set: { linkedUserId } },
                { new: true, runValidators: true, session }
            );
            if (!updated) throw duplicateConflict();
            return updated;
        });
    };

    const acquireIndependentUserEmailClaim = async ({ userId, email, actorId, session }) => {
        assertReady();
        assertSession(session);
        const ownerId = objectId(userId, 'User ID');
        const actor = actorId === undefined ? undefined : objectId(actorId, 'Audit actor ID');
        const key = normalizeEmailKey(email);
        return runOperation(async () => {
            const user = await readOne(UserModel, 'findById', ownerId, session, 'email studentId role');
            if (!user || normalizeEmailKey(user.email) !== key) throw missingClaim();
            if (user.studentId) throw identityError('IDENTITY_CLAIM_INCONSISTENT', 'A linked Student User must share its Student-owned email claim.', 409);
            return acquireReserved({ kind: 'email', normalizedValue: key, ownerType: 'user', ownerId, ...(actor ? { createdBy: actor } : {}) }, session);
        });
    };

    const validateEmailOwnership = async ({ email, ownerType, ownerId, linkedUserId, session }) => {
        assertReady();
        assertSession(session);
        const key = normalizeEmailKey(email);
        const normalizedOwnerId = objectId(ownerId, 'Owner ID');
        if (!['student', 'user'].includes(ownerType)) throw new IdentityInputError('Email claim owner type is invalid.');
        return runOperation(async () => {
            const claim = await findReserved('email', key, session);
            if (!claim) throw missingClaim();
            if (ownerType === 'student') {
                const student = await readOne(StudentModel, 'findById', normalizedOwnerId, session, 'email isArchived');
                if (!student || student.isArchived || normalizeEmailKey(student.email) !== key) throw missingClaim();
                const linkedUser = await readOne(UserModel, 'findOne', { studentId: normalizedOwnerId }, session, 'email studentId role');
                if (linkedUser && (linkedUser.role !== 'student' || normalizeEmailKey(linkedUser.email) !== key)) throw missingClaim();
                if (linkedUserId === null) {
                    if (linkedUser) throw duplicateConflict();
                    const owned = assertOwner(claim, ownerType, normalizedOwnerId);
                    if (owned.linkedUserId) throw duplicateConflict();
                    return owned;
                }
                if (linkedUserId !== undefined && (!linkedUser || !sameId(linkedUser._id, linkedUserId))) throw duplicateConflict();
                return assertOwner(claim, ownerType, normalizedOwnerId, linkedUserId === undefined ? undefined : objectId(linkedUserId, 'User ID'));
            }
            const user = await readOne(UserModel, 'findById', normalizedOwnerId, session, 'email studentId');
            if (!user || user.studentId || normalizeEmailKey(user.email) !== key) throw missingClaim();
            return assertOwner(claim, ownerType, normalizedOwnerId);
        });
    };

    const verifyLoginEmailOwnership = async ({ email, user }) => {
        assertReady();
        const key = normalizeEmailKey(email);
        const ownerId = objectId(user?._id, 'User ID');
        return runOperation(async () => {
            const claim = await readOne(IdentityClaimModel, 'findOne', {
                kind: 'email', normalizedValue: key, state: 'reserved'
            }, undefined);
            if (!claim) throw missingClaim();
            if (user.role === 'student') {
                if (!user.studentId || claim.ownerType !== 'student' || !sameId(claim.ownerId, user.studentId)
                    || !sameId(claim.linkedUserId, ownerId)) throw duplicateConflict();
                const student = await readOne(StudentModel, 'findById', user.studentId, undefined, 'email isArchived');
                if (!student || student.isArchived || normalizeEmailKey(student.email) !== key) throw missingClaim();
                return true;
            }
            if (user.studentId || claim.ownerType !== 'user' || !sameId(claim.ownerId, ownerId)) throw duplicateConflict();
            return true;
        });
    };

    const replaceEmailClaim = async ({ ownerType, ownerId, currentEmail, nextEmail, actorId, session }) => {
        assertReady();
        assertSession(session);
        if (!['student', 'user'].includes(ownerType)) throw new IdentityInputError('Email claim owner type is invalid.');
        const normalizedOwnerId = objectId(ownerId, 'Owner ID');
        const actor = objectId(actorId, 'Audit actor ID');
        const oldKey = normalizeEmailKey(currentEmail);
        const newKey = normalizeEmailKey(nextEmail);
        if (oldKey === newKey) {
            return runOperation(async () => {
                let linkedUserId;
                if (ownerType === 'student') {
                    const owner = await studentEmailOwner({ studentId: normalizedOwnerId, email: currentEmail, session });
                    linkedUserId = owner.linkedUserId;
                } else {
                    const user = await readOne(UserModel, 'findById', normalizedOwnerId, session, 'email studentId');
                    if (!user || user.studentId || normalizeEmailKey(user.email) !== oldKey) throw missingClaim();
                }
                const claim = await findReserved('email', oldKey, session);
                if (!claim) throw missingClaim();
                return assertOwner(claim, ownerType, normalizedOwnerId, linkedUserId);
            });
        }

        return runOperation(async () => {
            let linkedUserId;
            if (ownerType === 'student') {
                const student = await readOne(StudentModel, 'findById', normalizedOwnerId, session, 'email isArchived');
                if (!student || student.isArchived || normalizeEmailKey(student.email) !== oldKey) throw missingClaim();
                const linkedUser = await readOne(UserModel, 'findOne', { studentId: normalizedOwnerId }, session, 'email studentId role');
                if (linkedUser) {
                    if (linkedUser.role !== 'student' || normalizeEmailKey(linkedUser.email) !== oldKey) throw missingClaim();
                    linkedUserId = linkedUser._id;
                }
            } else {
                const user = await readOne(UserModel, 'findById', normalizedOwnerId, session, 'email studentId role');
                if (!user || user.studentId || normalizeEmailKey(user.email) !== oldKey) throw missingClaim();
            }

            const oldClaim = await findReserved('email', oldKey, session);
            if (!oldClaim) throw missingClaim();
            assertOwner(oldClaim, ownerType, normalizedOwnerId, linkedUserId);
            const changed = await IdentityClaimModel.findOneAndUpdate(
                { _id: oldClaim._id, kind: 'email', normalizedValue: oldKey, ownerType, ownerId: normalizedOwnerId, state: 'reserved' },
                { $set: { state: 'released', releasedAt: new Date(), releasedBy: actor, releaseReason: 'authorized_email_change' } },
                { new: true, runValidators: true, session }
            );
            if (!changed) throw invalidTransition();
            return acquireReserved({
                kind: 'email', normalizedValue: newKey, ownerType, ownerId: normalizedOwnerId,
                createdBy: actor,
                ...(linkedUserId ? { linkedUserId } : {})
            }, session, { linkedUserMayBeAttached: true });
        });
    };

    const applicationClaimDetails = async (applicationId, session) => {
        const ownerId = objectId(applicationId, 'Application ID');
        const application = await readOne(
            ApplicationModel,
            'findById',
            ownerId,
            session,
            'registrationNumber academicSession status identityVerifiedBy identityVerifiedAt identityVerificationDescription identityVerificationState'
        );
        if (!application || application.status === 'Pending' || !application.identityVerifiedBy
            || !(application.identityVerifiedAt instanceof Date) || Number.isNaN(application.identityVerifiedAt.getTime())
            || application.identityVerificationState !== 'verified'
            || typeof application.identityVerificationDescription !== 'string'
            || !application.identityVerificationDescription.trim()) throw identityError('IDENTITY_CLAIM_INCONSISTENT', 'Institutional identity verification is required before reserving an application identity.', 409);
        return {
            ownerId,
            key: normalizeApplicationIdentitySessionKey(application.registrationNumber, application.academicSession),
            createdBy: objectId(application.identityVerifiedBy, 'Verification actor ID'),
            verificationDescription: application.identityVerificationDescription.trim()
        };
    };

    const acquireVerifiedApplicationIdentityClaim = async ({ applicationId, session }) => {
        assertReady();
        assertSession(session);
        return runOperation(async () => {
            const details = await applicationClaimDetails(applicationId, session);
            return acquireReserved({
                kind: 'verified_application', normalizedValue: details.key, ownerType: 'hostel_application',
                ownerId: details.ownerId, createdBy: details.createdBy
            }, session);
        });
    };

    const validateVerifiedApplicationClaimOwnership = async ({ applicationId, session }) => {
        assertReady();
        assertSession(session);
        return runOperation(async () => {
            const details = await applicationClaimDetails(applicationId, session);
            const claim = await findReserved('verified_application', details.key, session);
            if (!claim) throw missingClaim();
            return assertOwner(claim, 'hostel_application', details.ownerId);
        });
    };

    const releaseVerifiedApplicationClaim = async ({ applicationId, actorId, releasedAt = new Date(), session }) => {
        assertReady();
        assertSession(session);
        const actor = objectId(actorId, 'Correction actor ID');
        if (!(releasedAt instanceof Date) || Number.isNaN(releasedAt.getTime())) {
            throw new IdentityInputError('Claim release timestamp is invalid.');
        }
        return runOperation(async () => {
            const details = await applicationClaimDetails(applicationId, session);
            const claim = await findReserved('verified_application', details.key, session);
            if (!claim) throw missingClaim();
            assertOwner(claim, 'hostel_application', details.ownerId);
            const released = await IdentityClaimModel.findOneAndUpdate({
                _id: claim._id,
                kind: 'verified_application',
                normalizedValue: details.key,
                ownerType: 'hostel_application',
                ownerId: details.ownerId,
                state: 'reserved'
            }, {
                $set: {
                    state: 'released',
                    releasedAt,
                    releasedBy: actor,
                    releaseReason: 'verified_application_correction'
                }
            }, { new: true, runValidators: true, session });
            if (!released) throw invalidTransition();
            return released;
        });
    };

    return Object.freeze({
        assertEmailAvailable,
        acquireIndependentUserEmailClaim,
        acquireStudentEmailClaim,
        acquireStudentRegistrationClaim: claimStudentRegistration,
        acquireVerifiedApplicationIdentityClaim,
        attachStudentUserToEmailClaim,
        replaceEmailClaim,
        releaseVerifiedApplicationClaim,
        retainStudentRegistrationAlias,
        validateEmailOwnership,
        verifyLoginEmailOwnership,
        validateRegistrationOwnership,
        validateVerifiedApplicationClaimOwnership
    });
};

const defaultService = createIdentityClaimService();

module.exports = {
    IdentityClaimError,
    createIdentityClaimService,
    ...defaultService
};
