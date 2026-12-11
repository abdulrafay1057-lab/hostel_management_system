const mongoose = require('mongoose');
const HostelApplication = require('../models/HostelApplication');
const Student = require('../models/Student');
const User = require('../models/User');
const { denyUnlessRole } = require('../utils/accessControl');
const identityClaims = require('../utils/identityClaims');
const { normalizeEmailKey, normalizeRegistrationNumberKey } = require('../utils/canonicalIdentity');
const { assertIdentityReady: defaultAssertIdentityReady } = require('../config/identityReadiness');
const logActivity = require('../utils/logActivity');
const { isTransactionUnavailable, sendTransactionError, withTransaction } = require('../utils/transactions');
const {
    APPLICATION_STATUSES,
    INSTITUTIONAL_ACADEMIC_SESSION_POLICY,
    normalizeAcademicSession,
    normalizeApplicationIdentityKey,
    toReviewerApplication
} = require('../utils/applicationValidation');

const REVIEW_ROLES = Object.freeze(['admin', 'warden', 'office_staff']);
const DECISION_ROLES = Object.freeze(['admin', 'warden']);
const REVIEW_PROJECTION = '_id applicationReference applicantName registrationNumber email phone department academicSession academicSessionId preferredHostelId status submittedAt reviewedBy reviewedAt reviewNotes decidedBy decidedAt rejectionReason studentId identityVerifiedBy identityVerifiedAt identityVerificationDescription identityVerificationState identityVerificationHistory createdAt updatedAt';
const setNoStore = (res) => res.set('Cache-Control', 'no-store');
const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null));
const hasOnlyKeys = (value, keys) => isPlainObject(value) && Object.keys(value).every((key) => keys.includes(key));
const validObjectId = (value) => typeof value === 'string'
    && /^[a-f\d]{24}$/i.test(value)
    && mongoose.Types.ObjectId.isValid(value);
const normalizeComparableText = (value) => normalizeApplicationIdentityKey(typeof value === 'string' ? value : '');
const isDuplicateKey = (error) => error?.code === 11000;
const nonSensitiveVerificationText = (value, maxLength) => typeof value === 'string'
    && value.normalize('NFKC').trim().length >= 3
    && value.normalize('NFKC').trim().length <= maxLength
    && !/[\u0000-\u001f\u007f]/.test(value)
    && !/[^\s@]+@[^\s@]+\.[^\s@]+/.test(value)
    && (value.match(/\d/g) || []).length < 7
    && !/hmsa_v1\.|sha256:[a-f\d]{64}|HMA-[A-F\d]{32}/i.test(value);

const parsePagination = (query = {}) => {
    const parsePositive = (value, fallback, max) => {
        if (value === undefined) return fallback;
        if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
        const number = Number(value);
        return Number.isSafeInteger(number) && number <= max ? number : null;
    };
    const page = parsePositive(query.page, 1, 100_000);
    const limit = parsePositive(query.limit, 25, 100);
    return page && limit ? { page, limit, skip: (page - 1) * limit } : null;
};

const createApplicationReviewController = ({
    ApplicationModel = HostelApplication,
    StudentModel = Student,
    UserModel = User,
    activityLogger = logActivity,
    transaction = withTransaction,
    claims = identityClaims,
    assertIdentityReady = defaultAssertIdentityReady,
    academicSessionPolicy = INSTITUTIONAL_ACADEMIC_SESSION_POLICY,
    now = () => new Date()
} = {}) => {
    const getQueue = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...REVIEW_ROLES)) return;
        if (Object.keys(req.query || {}).some((key) => !['page', 'limit', 'status', 'academicSession'].includes(key))) {
            return res.status(400).json({ success: false, message: 'Application filters contain unsupported parameters.' });
        }
        const pagination = parsePagination(req.query);
        if (!pagination) return res.status(400).json({ success: false, message: 'Page and limit must be positive bounded integers.' });

        const filter = {};
        if (req.query.status !== undefined) {
            if (typeof req.query.status !== 'string' || !APPLICATION_STATUSES.includes(req.query.status)) {
                return res.status(400).json({ success: false, message: 'Application status filter is invalid.' });
            }
            filter.status = req.query.status;
        }
        if (req.query.academicSession !== undefined) {
            if (typeof req.query.academicSession !== 'string') {
                return res.status(400).json({ success: false, message: 'Academic session filter is invalid.' });
            }
            try {
                filter.academicSessionKey = normalizeApplicationIdentityKey(
                    normalizeAcademicSession(req.query.academicSession, academicSessionPolicy)
                );
            } catch {
                return res.status(400).json({ success: false, message: 'Academic session filter is invalid.' });
            }
        }

        try {
            const total = await ApplicationModel.countDocuments(filter);
            const items = await ApplicationModel.find(filter)
                .select(REVIEW_PROJECTION)
                .sort({ submittedAt: -1, _id: -1 })
                .skip(pagination.skip)
                .limit(pagination.limit)
                .lean();
            const data = items.map(toReviewerApplication);
            return res.status(200).json({
                success: true,
                page: pagination.page,
                limit: pagination.limit,
                total,
                pages: Math.ceil(total / pagination.limit),
                data
            });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to retrieve applications.' });
        }
    };

    const getApplication = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...REVIEW_ROLES)) return;
        const { id } = req.params;
        if (!validObjectId(id)) return res.status(400).json({ success: false, message: 'A valid application ID is required.' });
        try {
            const application = await ApplicationModel.findById(id).select(REVIEW_PROJECTION).lean();
            if (!application) return res.status(404).json({ success: false, message: 'Application not found.' });
            return res.status(200).json({ success: true, data: toReviewerApplication(application) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to retrieve the application.' });
        }
    };

    const review = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...REVIEW_ROLES)) return;
        const { id } = req.params;
        if (!validObjectId(id)) return res.status(400).json({ success: false, message: 'A valid application ID is required.' });
        const body = req.body;
        if (!hasOnlyKeys(body, ['status', 'note', 'identityVerification'])) {
            return res.status(400).json({ success: false, message: 'Review request contains unsupported fields.' });
        }
        if (Object.hasOwn(body, 'status') && body.status !== 'Under Review') {
            return res.status(400).json({ success: false, message: 'Review may only move an application to Under Review.' });
        }
        let note;
        if (Object.hasOwn(body, 'note')) {
            if (typeof body.note !== 'string' || !body.note.trim() || body.note.trim().length > 1000) {
                return res.status(400).json({ success: false, message: 'Review notes must contain 1 to 1000 characters.' });
            }
            note = body.note.trim();
        }
        let verification;
        if (Object.hasOwn(body, 'identityVerification')) {
            const supplied = body.identityVerification;
            if (!hasOnlyKeys(supplied, ['confirmed', 'evidenceDescription']) || supplied.confirmed !== true
                || typeof supplied.evidenceDescription !== 'string'
                || supplied.evidenceDescription.trim().length < 3
                || supplied.evidenceDescription.trim().length > 300
                || /[^\s@]+@[^\s@]+\.[^\s@]+/.test(supplied.evidenceDescription)
                || /\d{7,}/.test(supplied.evidenceDescription)) {
                return res.status(400).json({ success: false, message: 'Explicit confirmation and a brief non-sensitive verification description are required.' });
            }
            verification = supplied.evidenceDescription.trim();
        }
        if (!Object.hasOwn(body, 'status') && note === undefined && verification === undefined) {
            return res.status(400).json({ success: false, message: 'At least one review action is required.' });
        }

        try {
            const updated = await transaction(async (session) => {
                const current = await ApplicationModel.findById(id).session(session);
                if (!current) throw Object.assign(new Error('Application not found.'), { status: 404 });
                if (!['Pending', 'Under Review'].includes(current.status)) {
                    throw Object.assign(new Error('This application can no longer be reviewed.'), { status: 409 });
                }
                const startingReview = current.status === 'Pending';
                const hasVerificationMetadata = Boolean(current.identityVerifiedBy || current.identityVerifiedAt || current.identityVerificationDescription);
                const repeatedVerification = verification !== undefined
                    && current.identityVerificationState === 'verified'
                    && hasVerificationMetadata;
                if (hasVerificationMetadata && current.identityVerificationState !== 'verified'
                    && !(current.identityVerificationState === 'corrected' && current.status === 'Rejected')) {
                    throw Object.assign(new Error('Institutional identity verification metadata is inconsistent.'), { status: 409 });
                }
                if (repeatedVerification) {
                    await claims.validateVerifiedApplicationClaimOwnership({ applicationId: current._id, session });
                }
                const newVerification = repeatedVerification ? undefined : verification;
                if (newVerification !== undefined && (current.identityVerificationHistory || []).length >= 50) {
                    throw Object.assign(new Error('Verification history is full; a new verification cannot safely discard prior audit history.'), { status: 409 });
                }
                if (startingReview && !Object.hasOwn(body, 'status')) {
                    throw Object.assign(new Error('Move the application to Under Review before adding review details.'), { status: 409 });
                }
                if (startingReview && newVerification !== undefined) {
                    throw Object.assign(new Error('Move the application to Under Review before verifying identity.'), { status: 409 });
                }
                if (!startingReview && note === undefined && newVerification === undefined) {
                    if (repeatedVerification) return current;
                    throw Object.assign(new Error('The application is already Under Review and no review change was supplied.'), { status: 409 });
                }
                const timestamp = now();
                const filter = { _id: id, status: startingReview ? 'Pending' : 'Under Review' };
                filter.identityVerificationState = current.identityVerificationState === 'unverified' || current.identityVerificationState === undefined
                    ? { $in: [null, 'unverified'] }
                    : current.identityVerificationState;
                const update = { $set: {}, $push: {} };
                if (startingReview) {
                    update.$set.status = 'Under Review';
                    update.$set.reviewedBy = req.user._id;
                    update.$set.reviewedAt = timestamp;
                }
                if (note !== undefined) {
                    filter.$expr = { $lt: [{ $size: { $ifNull: ['$reviewNotes', []] } }, 20] };
                    update.$push.reviewNotes = { authorId: req.user._id, text: note, createdAt: timestamp };
                }
                if (newVerification !== undefined) {
                    filter.identityVerifiedBy = null;
                    filter.identityVerifiedAt = null;
                    filter.identityVerificationDescription = null;
                    update.$set.identityVerifiedBy = req.user._id;
                    update.$set.identityVerifiedAt = timestamp;
                    update.$set.identityVerificationDescription = newVerification;
                    update.$set.identityVerificationState = 'verified';
                    update.$push.identityVerificationHistory = {
                        eventType: 'verified', actorId: req.user._id, occurredAt: timestamp,
                        evidenceDescription: newVerification, correctionReason: null,
                        previousVerifierId: null, previousVerifiedAt: null
                    };
                }
                if (!Object.keys(update.$set).length) delete update.$set;
                if (!Object.keys(update.$push).length) delete update.$push;
                const saved = await ApplicationModel.findOneAndUpdate(filter, update, {
                    new: true,
                    runValidators: true,
                    session
                });
                if (!saved) {
                    throw Object.assign(new Error('The application changed during review or its review-note limit was reached.'), { status: 409 });
                }
                if (newVerification !== undefined) {
                    await claims.acquireVerifiedApplicationIdentityClaim({ applicationId: saved._id, session });
                    await activityLogger('Verified application identity and academic session reserved', 'brand', {
                        session, required: true, actor: req.user, action: 'identity.application.verify.claim',
                        resourceType: 'hostel_application', resourceId: saved._id
                    });
                }
                const events = [];
                if (startingReview) events.push(['Application moved to review', 'application.review.start', 'application_review']);
                if (note !== undefined) events.push(['Application review note added', 'application.review_note.add', 'application_review_note']);
                if (newVerification !== undefined) events.push(['Applicant identity verified against an institutional record', 'application.identity.verify', 'application_identity_verification']);
                for (const [text, action, resourceType] of events) {
                    await activityLogger(text, 'brand', {
                        session, required: true, actor: req.user, action, resourceType, resourceId: saved._id
                    });
                }
                return saved;
            });
            return res.status(200).json({ success: true, message: 'Application review updated.', data: toReviewerApplication(updated) });
        } catch (error) {
            if (verification !== undefined && (error?.code === 'IDENTITY_OWNERSHIP_CONFLICT' || isDuplicateKey(error))) {
                return res.status(409).json({
                    success: false,
                    code: 'VERIFIED_IDENTITY_CONFLICT',
                    message: 'This institutional identity and academic session already has a verified reservation. Keep this application Under Review and refer the case to an Admin for investigation.'
                });
            }
            if (isDuplicateKey(error)) return res.status(409).json({ success: false, message: 'A conflicting application update was detected.' });
            return sendTransactionError(res, error, 'Unable to update the application review.');
        }
    };

    const decision = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...DECISION_ROLES)) return;
        const { id } = req.params;
        if (!validObjectId(id)) return res.status(400).json({ success: false, message: 'A valid application ID is required.' });
        const body = req.body;
        if (!isPlainObject(body) || !['approve', 'reject'].includes(body.decision)) {
            return res.status(400).json({ success: false, message: 'A supported application decision is required.' });
        }
        if (body.decision === 'reject') {
            if (!hasOnlyKeys(body, ['decision', 'rejectionReason']) || typeof body.rejectionReason !== 'string'
                || !body.rejectionReason.trim() || body.rejectionReason.trim().length > 1000) {
                return res.status(400).json({ success: false, message: 'A rejection reason containing 1 to 1000 characters is required.' });
            }
        } else if (!hasOnlyKeys(body, ['decision', 'studentId'])
            || (Object.hasOwn(body, 'studentId') && !validObjectId(body.studentId))) {
            return res.status(400).json({ success: false, message: 'Approval may contain only a valid existing Student ID.' });
        }

        try {
            assertIdentityReady();
            const updated = await transaction(async (session) => {
                const application = await ApplicationModel.findById(id).session(session);
                if (!application) throw Object.assign(new Error('Application not found.'), { status: 404 });
                if (application.status !== 'Under Review') {
                    throw Object.assign(new Error('Only an application Under Review can be decided.'), { status: 409 });
                }
                const timestamp = now();
                let student;
                let decisionStatus;
                let rejectionReason = null;

                if (body.decision === 'reject') {
                    if (application.identityVerificationState === 'verified') {
                        await claims.validateVerifiedApplicationClaimOwnership({ applicationId: application._id, session });
                    }
                    decisionStatus = 'Rejected';
                    rejectionReason = body.rejectionReason.trim();
                } else {
                    if (application.identityVerificationState !== 'verified' || !application.identityVerifiedBy
                        || !application.identityVerifiedAt || !application.identityVerificationDescription) {
                        throw Object.assign(new Error('Institutional identity verification is required before approval.'), { status: 409 });
                    }
                    await claims.validateVerifiedApplicationClaimOwnership({ applicationId: application._id, session });
                    const registrationKey = normalizeRegistrationNumberKey(application.registrationNumber);
                    const emailKey = normalizeEmailKey(application.email);
                    if (Object.hasOwn(body, 'studentId')) {
                        student = await StudentModel.findById(body.studentId).session(session);
                        if (!student) throw Object.assign(new Error('The selected Student was not found.'), { status: 404 });
                        if (student.isArchived) throw Object.assign(new Error('Archived Students cannot be linked to applications.'), { status: 409 });
                        const studentRegistrationKey = normalizeRegistrationNumberKey(student.registrationNumber);
                        const studentEmailKey = normalizeEmailKey(student.email);
                        if (student.registrationNumberKey !== studentRegistrationKey) {
                            throw Object.assign(new Error('The selected Student identity is not migrated to the canonical registration key.'), { status: 409 });
                        }
                        const matchesSubmittedIdentity = normalizeComparableText(student.name) === normalizeComparableText(application.applicantName)
                            && studentRegistrationKey === registrationKey
                            && studentEmailKey === emailKey
                            && normalizeComparableText(student.phone) === normalizeComparableText(application.phone)
                            && normalizeComparableText(student.department) === normalizeComparableText(application.department);
                        if (!matchesSubmittedIdentity) {
                            throw Object.assign(new Error('The selected Student has conflicting identity or contact details; Admin investigation is required.'), { status: 409 });
                        }
                        await claims.validateRegistrationOwnership({ registrationNumber: application.registrationNumber, studentId: student._id, session });
                        const linkedUser = await UserModel.findOne({ studentId: student._id }).session(session);
                        if (linkedUser && linkedUser.role !== 'student') throw Object.assign(new Error('The selected Student account identity is inconsistent.'), { status: 409 });
                        if (linkedUser && normalizeEmailKey(linkedUser.email) !== emailKey) throw Object.assign(new Error('The selected Student account identity is inconsistent.'), { status: 409 });
                        await claims.validateEmailOwnership({ email: application.email, ownerType: 'student', ownerId: student._id,
                            linkedUserId: linkedUser ? linkedUser._id : null, session });
                    } else {
                        student = new StudentModel({
                            name: application.applicantName,
                            registrationNumber: application.registrationNumber,
                            registrationNumberKey: registrationKey,
                            email: application.email,
                            phone: application.phone,
                            department: application.department,
                            roomNumber: null,
                            isArchived: false,
                            archivedAt: null
                        });
                        await student.save({ session, validateBeforeSave: true });
                        await claims.acquireStudentRegistrationClaim({ studentId: student._id, registrationNumber: student.registrationNumber, actorId: req.user._id, session });
                        await claims.acquireStudentEmailClaim({ studentId: student._id, email: student.email, actorId: req.user._id, session });
                        await activityLogger('Student registration identity reserved from verified application', 'brand', {
                            session, required: true, actor: req.user, action: 'identity.registration.claim', resourceType: 'student', resourceId: student._id
                        });
                        await activityLogger('Student email identity reserved from verified application', 'brand', {
                            session, required: true, actor: req.user, action: 'identity.email.claim', resourceType: 'student', resourceId: student._id
                        });
                    }
                    decisionStatus = 'Approved';
                }

                const update = {
                    $set: {
                        status: decisionStatus,
                        decidedBy: req.user._id,
                        decidedAt: timestamp,
                        rejectionReason,
                        ...(student ? { studentId: student._id } : {})
                    }
                };
                const saved = await ApplicationModel.findOneAndUpdate({
                    _id: id,
                    status: 'Under Review',
                    ...(body.decision === 'approve' ? {
                        identityVerificationState: 'verified',
                        identityVerifiedBy: application.identityVerifiedBy,
                        identityVerifiedAt: application.identityVerifiedAt,
                        studentId: null
                    } : {})
                }, update, { new: true, runValidators: true, session });
                if (!saved) throw Object.assign(new Error('The application changed before the decision could be committed.'), { status: 409 });

                await activityLogger(
                    body.decision === 'approve' ? 'Application approved after verified identity review' : 'Application rejected after review',
                    body.decision === 'approve' ? 'green' : 'slate',
                    {
                        session, required: true, actor: req.user,
                        action: body.decision === 'approve' ? 'application.approve' : 'application.reject',
                        resourceType: 'hostel_application', resourceId: saved._id
                    }
                );
                if (student && !Object.hasOwn(body, 'studentId')) {
                    await activityLogger('Student record created from verified application', 'brand', {
                        session, required: true, actor: req.user, action: 'student.create',
                        resourceType: 'student', resourceId: student._id
                    });
                } else if (student) {
                    await activityLogger('Existing Student linked to verified application', 'brand', {
                        session, required: true, actor: req.user, action: 'application.student.link',
                        resourceType: 'student', resourceId: student._id
                    });
                }
                return saved;
            });
            return res.status(200).json({
                success: true,
                message: body.decision === 'approve' ? 'Application approved.' : 'Application rejected.',
                data: toReviewerApplication(updated)
            });
        } catch (error) {
            if (isDuplicateKey(error)) return res.status(409).json({ success: false, message: 'A conflicting Student or application record already exists.' });
            if (isTransactionUnavailable(error)) return sendTransactionError(res, error, 'Unable to decide the application.');
            return sendTransactionError(res, error, 'Unable to decide the application.');
        }
    };

    const correctVerification = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, 'admin')) return;
        const { id } = req.params;
        if (!validObjectId(id)) return res.status(400).json({ success: false, message: 'A valid application ID is required.' });
        const body = req.body;
        if (!hasOnlyKeys(body, ['confirmedPreviousVerificationErroneous', 'correctionReason', 'freshEvidenceDescription'])
            || body.confirmedPreviousVerificationErroneous !== true
            || !nonSensitiveVerificationText(body.correctionReason, 500)
            || !nonSensitiveVerificationText(body.freshEvidenceDescription, 300)) {
            return res.status(400).json({
                success: false,
                message: 'Explicit confirmation, a bounded correction reason, and fresh non-sensitive institutional evidence are required.'
            });
        }
        try {
            assertIdentityReady();
            const corrected = await transaction(async (session) => {
                const current = await ApplicationModel.findById(id).session(session);
                if (!current) throw Object.assign(new Error('Application not found.'), { status: 404 });
                if (current.status === 'Approved') {
                    throw Object.assign(new Error('Approved application identity correction requires separate institutional Student remediation; no changes were made.'), { status: 409 });
                }
                if (!['Under Review', 'Rejected'].includes(current.status)
                    || current.identityVerificationState !== 'verified'
                    || !current.identityVerifiedBy || !current.identityVerifiedAt || !current.identityVerificationDescription) {
                    throw Object.assign(new Error('Only a currently verified Under Review or Rejected application can be corrected.'), { status: 409 });
                }
                const history = current.identityVerificationHistory || [];
                if (history.length >= 50) {
                    throw Object.assign(new Error('Verification history is full; correction cannot safely discard prior audit history.'), { status: 409 });
                }
                const correctionAt = now();
                await claims.releaseVerifiedApplicationClaim({
                    applicationId: current._id, actorId: req.user._id, releasedAt: correctionAt, session
                });
                const filter = {
                    _id: current._id,
                    status: current.status,
                    identityVerificationState: 'verified',
                    identityVerifiedBy: current.identityVerifiedBy,
                    identityVerifiedAt: current.identityVerifiedAt
                };
                const set = { identityVerificationState: 'corrected' };
                if (current.status === 'Under Review') {
                    set.identityVerifiedBy = null;
                    set.identityVerifiedAt = null;
                    set.identityVerificationDescription = null;
                }
                const updated = await ApplicationModel.findOneAndUpdate(filter, {
                    $set: set,
                    $push: {
                        identityVerificationHistory: {
                            eventType: 'corrected', actorId: req.user._id, occurredAt: correctionAt,
                            evidenceDescription: body.freshEvidenceDescription.normalize('NFKC').trim(),
                            correctionReason: body.correctionReason.normalize('NFKC').trim(),
                            previousVerifierId: current.identityVerifiedBy,
                            previousVerifiedAt: current.identityVerifiedAt
                        }
                    }
                }, { new: true, runValidators: true, session });
                if (!updated) throw Object.assign(new Error('The application changed during verification correction.'), { status: 409 });
                await activityLogger('Erroneous institutional application verification corrected', 'amber', {
                    session, required: true, actor: req.user, action: 'application.identity.verify.correct',
                    resourceType: 'hostel_application', resourceId: updated._id
                });
                await activityLogger('Verified application identity reservation released after correction', 'amber', {
                    session, required: true, actor: req.user, action: 'identity.application.verify.release',
                    resourceType: 'hostel_application', resourceId: updated._id
                });
                return updated;
            });
            return res.status(200).json({ success: true, message: 'Verification correction recorded; the application decision was preserved.', data: toReviewerApplication(corrected) });
        } catch (error) {
            if (isDuplicateKey(error) || error?.code === 'IDENTITY_OWNERSHIP_CONFLICT'
                || error?.code === 'IDENTITY_CLAIM_MISSING' || error?.code === 'IDENTITY_LIFECYCLE_INVALID') {
                return res.status(409).json({ success: false, message: 'Verification could not be corrected because the application claim is missing, inconsistent, or changed. No ownership was transferred.' });
            }
            return sendTransactionError(res, error, 'Unable to correct the application verification.');
        }
    };

    return { getQueue, getApplication, review, decision, correctVerification };
};

module.exports = { createApplicationReviewController, parsePagination };
