const mongoose = require('mongoose');
const { APPLICATION_REFERENCE_PATTERN, generateApplicationReference } = require('../utils/applicationCredentials');
const { normalizeApplicationIdentityKey } = require('../utils/applicationValidation');

const reviewNoteSchema = new mongoose.Schema({
    authorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    text: { type: String, required: true, trim: true, maxlength: 1000 },
    createdAt: { type: Date, required: true, default: Date.now }
}, { _id: true, id: false });

const identityVerificationHistorySchema = new mongoose.Schema({
    eventType: { type: String, enum: ['verified', 'corrected'], required: true, immutable: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    occurredAt: { type: Date, required: true, immutable: true },
    evidenceDescription: { type: String, required: true, trim: true, maxlength: 300, immutable: true },
    correctionReason: { type: String, trim: true, maxlength: 500, default: null, immutable: true },
    previousVerifierId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, immutable: true },
    previousVerifiedAt: { type: Date, default: null, immutable: true }
}, { _id: true, id: false });

const applicationSchema = new mongoose.Schema({
    applicationReference: {
        type: String,
        required: true,
        immutable: true,
        default: generateApplicationReference,
        match: APPLICATION_REFERENCE_PATTERN
    },
    accessSecretHash: {
        type: String,
        required: true,
        select: false,
        match: /^sha256:[a-f\d]{64}$/
    },
    applicantName: { type: String, required: true, trim: true, maxlength: 120 },
    registrationNumber: { type: String, required: true, trim: true, maxlength: 50 },
    registrationNumberKey: { type: String, required: true, maxlength: 100 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254, match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
    phone: { type: String, required: true, trim: true, maxlength: 32 },
    department: { type: String, required: true, trim: true, maxlength: 120 },
    academicSession: { type: String, required: true, trim: true, maxlength: 32 },
    academicSessionKey: { type: String, required: true, maxlength: 100 },
    academicSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicSession', default: null, immutable: true },
    preferredHostelId: { type: mongoose.Schema.Types.ObjectId, ref: 'Hostel', default: null },
    status: { type: String, enum: ['Pending', 'Under Review', 'Approved', 'Rejected'], required: true, default: 'Pending' },
    submittedAt: { type: Date, required: true, default: Date.now },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    reviewNotes: {
        type: [reviewNoteSchema],
        default: [],
        validate: { validator: (notes) => notes.length <= 20, message: 'An application can contain at most 20 private review notes.' }
    },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedAt: { type: Date, default: null },
    rejectionReason: { type: String, trim: true, maxlength: 1000, default: null },
    studentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Student',
        default: null,
        required() { return this.status === 'Approved'; }
    },
    identityVerifiedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null,
        required() { return this.status === 'Approved'; }
    },
    identityVerifiedAt: {
        type: Date,
        default: null,
        required() { return this.status === 'Approved'; }
    },
    identityVerificationDescription: { type: String, trim: true, maxlength: 300, default: null },
    identityVerificationState: { type: String, enum: ['unverified', 'verified', 'corrected'], required: true, default: 'unverified' },
    identityVerificationHistory: {
        type: [identityVerificationHistorySchema],
        default: [],
        validate: { validator: (events) => events.length <= 50, message: 'Application verification history cannot exceed 50 events.' }
    },
    credentialRecoveredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    credentialRecoveredAt: { type: Date, default: null },
    credentialRecoveryDescription: { type: String, trim: true, maxlength: 300, default: null }
}, {
    timestamps: true,
    toJSON: { transform: (_doc, ret) => { delete ret.accessSecretHash; delete ret.reviewNotes; delete ret.__v; return ret; } },
    toObject: { transform: (_doc, ret) => { delete ret.accessSecretHash; delete ret.reviewNotes; delete ret.__v; return ret; } }
});

applicationSchema.index({ applicationReference: 1 }, { unique: true });
applicationSchema.index({ accessSecretHash: 1 }, { unique: true });
applicationSchema.index({ registrationNumber: 1, academicSession: 1 });
applicationSchema.index({ registrationNumberKey: 1, academicSessionKey: 1 });
applicationSchema.index({ status: 1, submittedAt: -1 });
applicationSchema.index({ studentId: 1 });

applicationSchema.pre('validate', function validateLifecycleInvariants() {
    if (typeof this.registrationNumber === 'string') {
        this.registrationNumberKey = normalizeApplicationIdentityKey(this.registrationNumber);
    }
    if (typeof this.academicSession === 'string') {
        this.academicSessionKey = normalizeApplicationIdentityKey(this.academicSession);
    }
    const reviewing = this.status !== 'Pending';
    const decided = this.status === 'Approved' || this.status === 'Rejected';
    const hasVerificationData = Boolean(this.identityVerifiedBy || this.identityVerifiedAt || this.identityVerificationDescription);
    if (hasVerificationData && (!this.identityVerifiedBy || !(this.identityVerifiedAt instanceof Date)
        || Number.isNaN(this.identityVerifiedAt.getTime()) || !this.identityVerificationDescription?.trim())) {
        this.invalidate('identityVerificationDescription', 'Identity verification requires an actor, timestamp, and evidence description.');
    }
    if (this.identityVerificationState === 'verified' && !hasVerificationData) {
        this.invalidate('identityVerificationState', 'Verified applications require current verification metadata.');
    }
    if (this.identityVerificationState === 'unverified' && hasVerificationData) {
        this.invalidate('identityVerificationState', 'Unverified applications cannot contain current verification metadata.');
    }
    if (this.identityVerificationState === 'corrected' && this.status === 'Under Review' && hasVerificationData) {
        this.invalidate('identityVerificationState', 'Corrected Under Review verification must be cleared before re-verification.');
    }
    if (this.identityVerificationHistory.length > 50) {
        this.invalidate('identityVerificationHistory', 'Application verification history cannot exceed 50 events.');
    }
    const hasRecoveryData = Boolean(this.credentialRecoveredBy || this.credentialRecoveredAt || this.credentialRecoveryDescription);
    if (hasRecoveryData && (!this.credentialRecoveredBy || !(this.credentialRecoveredAt instanceof Date)
        || Number.isNaN(this.credentialRecoveredAt.getTime()) || !this.credentialRecoveryDescription?.trim())) {
        this.invalidate('credentialRecoveryDescription', 'Credential recovery requires an actor, timestamp, and verification description.');
    }
    if (reviewing && (!this.reviewedBy || !(this.reviewedAt instanceof Date) || Number.isNaN(this.reviewedAt.getTime()))) {
        this.invalidate('reviewedAt', 'Reviewed applications require a reviewer and review timestamp.');
    }
    if (!reviewing && (this.reviewedBy || this.reviewedAt || this.reviewNotes.length)) {
        this.invalidate('reviewedAt', 'Pending applications cannot contain review activity.');
    }
    if (decided && (!this.decidedBy || !(this.decidedAt instanceof Date) || Number.isNaN(this.decidedAt.getTime()))) {
        this.invalidate('decidedAt', 'Decided applications require a decision maker and decision timestamp.');
    }
    if (!decided && (this.decidedBy || this.decidedAt)) {
        this.invalidate('decidedAt', 'Non-terminal applications cannot contain decision metadata.');
    }
    if (this.status === 'Rejected' && (typeof this.rejectionReason !== 'string' || !this.rejectionReason.trim())) {
        this.invalidate('rejectionReason', 'Rejected applications require an applicant-visible reason.');
    }
    if (this.status !== 'Rejected' && this.rejectionReason) {
        this.invalidate('rejectionReason', 'A rejection reason is only valid for rejected applications.');
    }
    if (this.status === 'Approved' && (!this.studentId || !this.identityVerifiedBy || !this.identityVerifiedAt || this.identityVerificationState !== 'verified')) {
        this.invalidate('studentId', 'Approved applications require verified identity and a linked Student.');
    }
    if (this.status !== 'Approved' && this.studentId) {
        this.invalidate('studentId', 'Only approved applications may be linked to a Student.');
    }
    if (this.status === 'Pending' && (this.identityVerificationState !== 'unverified' || hasVerificationData || this.identityVerificationHistory.length)) {
        this.invalidate('identityVerificationState', 'Pending applications cannot contain institutional verification activity.');
    }
});

const HostelApplication = mongoose.model('HostelApplication', applicationSchema);

module.exports = HostelApplication;
