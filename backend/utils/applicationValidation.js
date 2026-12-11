const mongoose = require('mongoose');

const SUBMISSION_FIELDS = Object.freeze([
    'applicantName',
    'registrationNumber',
    'email',
    'phone',
    'department',
    'academicSession',
    'preferredHostelId'
]);

const APPLICATION_STATUSES = Object.freeze(['Pending', 'Under Review', 'Approved', 'Rejected']);
const APPLICATION_ACADEMIC_SESSION_PATTERN = /^(Fall|Spring) ([1-9]\d{3})$/i;
const ALLOWED_TRANSITIONS = Object.freeze({
    Pending: Object.freeze(['Under Review']),
    'Under Review': Object.freeze(['Approved', 'Rejected']),
    Approved: Object.freeze([]),
    Rejected: Object.freeze([])
});

const invalid = (message) => Object.assign(new Error(message), { status: 400 });
const hasControlCharacters = (value) => /[\u0000-\u001f\u007f]/.test(value);

const normalizeApplicationIdentityKey = (value) => String(value).normalize('NFKC').trim().toLowerCase();

const normalizeInstitutionalAcademicSession = (value) => {
    if (typeof value !== 'string') throw invalid('Academic session must be Fall or Spring followed by a four-digit year.');
    const normalized = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
    const match = APPLICATION_ACADEMIC_SESSION_PATTERN.exec(normalized);
    if (!match) {
        throw invalid('Academic session must be Fall or Spring followed by a four-digit year.');
    }
    const season = match[1].toLowerCase() === 'fall' ? 'Fall' : 'Spring';
    return `${season} ${match[2]}`;
};

const INSTITUTIONAL_ACADEMIC_SESSION_POLICY = Object.freeze({ normalize: normalizeInstitutionalAcademicSession });

const normalizeAcademicSession = (value, policy) => {
    if (!policy || typeof policy.normalize !== 'function') {
        throw Object.assign(new Error('Application submissions are unavailable until the institutional academic-session format is approved.'), { status: 503 });
    }
    const supplied = requiredText(value, 'Academic session', 32);
    const canonical = policy.normalize(supplied);
    if (typeof canonical !== 'string' || !canonical.trim() || canonical.length > 32 || hasControlCharacters(canonical)) {
        throw invalid('Academic session does not match the approved institutional format.');
    }
    return canonical.trim().normalize('NFKC');
};

const requiredText = (value, field, maxLength, { lowercase = false } = {}) => {
    if (typeof value !== 'string') throw invalid(`${field} must be a string.`);
    const normalized = value.trim();
    if (!normalized || normalized.length > maxLength || hasControlCharacters(normalized)) {
        throw invalid(`${field} is required and must not exceed ${maxLength} characters.`);
    }
    return lowercase ? normalized.toLowerCase() : normalized;
};

const validateApplicationSubmission = (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) {
        throw invalid('Application details must be an object.');
    }
    const unexpected = Object.keys(input).filter((field) => !SUBMISSION_FIELDS.includes(field));
    if (unexpected.length) throw invalid('Application details contain unsupported fields.');

    const email = requiredText(input.email, 'Email', 254, { lowercase: true });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid('A valid email address is required.');

    let preferredHostelId = null;
    if (input.preferredHostelId !== undefined && input.preferredHostelId !== null) {
        const value = input.preferredHostelId;
        if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value) || !mongoose.Types.ObjectId.isValid(value)) {
            throw invalid('A valid preferred Hostel ID is required.');
        }
        preferredHostelId = new mongoose.Types.ObjectId(value);
    }

    return {
        applicantName: requiredText(input.applicantName, 'Applicant name', 120),
        // Student.registrationNumber is trimmed but otherwise case-preserving.
        registrationNumber: requiredText(input.registrationNumber, 'Registration number', 50),
        email,
        phone: requiredText(input.phone, 'Phone', 32),
        department: requiredText(input.department, 'Department', 120),
        // The controller applies the approved Fall/Spring semester policy before persistence.
        academicSession: requiredText(input.academicSession, 'Academic session', 32),
        preferredHostelId
    };
};

const assertApplicationTransition = (currentStatus, nextStatus) => {
    if (!APPLICATION_STATUSES.includes(currentStatus) || !APPLICATION_STATUSES.includes(nextStatus)) {
        throw invalid('Application status is invalid.');
    }
    if (!ALLOWED_TRANSITIONS[currentStatus].includes(nextStatus)) {
        throw Object.assign(new Error(`Application cannot transition from ${currentStatus} to ${nextStatus}.`), { status: 409 });
    }
    return true;
};

const toApplicantApplication = (application) => {
    const value = typeof application?.toObject === 'function'
        ? application.toObject({ transform: false })
        : application;
    if (!value || typeof value !== 'object') return null;
    const fields = [
        '_id', 'applicationReference', 'applicantName', 'registrationNumber', 'email', 'phone',
        'department', 'academicSession', 'preferredHostelId', 'status', 'submittedAt',
        'reviewedAt', 'decidedAt', 'rejectionReason', 'createdAt', 'updatedAt'
    ];
    return Object.fromEntries(fields.filter((field) => value[field] !== undefined).map((field) => [field, value[field]]));
};

const toReviewerApplication = (application) => {
    const applicantView = toApplicantApplication(application);
    if (!applicantView) return null;
    const value = typeof application?.toObject === 'function'
        ? application.toObject({ transform: false })
        : application;
    return {
        ...applicantView,
        reviewedBy: value.reviewedBy,
        academicSessionId: value.academicSessionId,
        decidedBy: value.decidedBy,
        identityVerifiedBy: value.identityVerifiedBy,
        identityVerifiedAt: value.identityVerifiedAt,
        identityVerificationDescription: value.identityVerificationDescription,
        identityVerificationState: value.identityVerificationState || 'unverified',
        identityVerificationHistory: Array.isArray(value.identityVerificationHistory) ? value.identityVerificationHistory.map((event) => ({
            _id: event._id,
            eventType: event.eventType,
            actorId: event.actorId,
            occurredAt: event.occurredAt,
            evidenceDescription: event.evidenceDescription,
            correctionReason: event.correctionReason,
            previousVerifierId: event.previousVerifierId,
            previousVerifiedAt: event.previousVerifiedAt
        })) : [],
        studentId: value.studentId,
        reviewNotes: Array.isArray(value.reviewNotes) ? value.reviewNotes.map((note) => ({
            authorId: note.authorId,
            text: note.text,
            createdAt: note.createdAt
        })) : []
    };
};

module.exports = {
    ALLOWED_TRANSITIONS,
    APPLICATION_ACADEMIC_SESSION_PATTERN,
    APPLICATION_STATUSES,
    INSTITUTIONAL_ACADEMIC_SESSION_POLICY,
    SUBMISSION_FIELDS,
    assertApplicationTransition,
    normalizeInstitutionalAcademicSession,
    normalizeAcademicSession,
    normalizeApplicationIdentityKey,
    toApplicantApplication,
    toReviewerApplication,
    validateApplicationSubmission
};
