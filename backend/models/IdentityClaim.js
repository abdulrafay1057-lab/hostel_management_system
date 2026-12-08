'use strict';

const mongoose = require('mongoose');
const {
    normalizeApplicationIdentitySessionKey,
    normalizeEmailKey,
    normalizeRegistrationNumberKey
} = require('../utils/canonicalIdentity');

const CLAIM_KINDS = Object.freeze(['student_registration', 'email', 'verified_application']);
const OWNER_TYPES = Object.freeze(['student', 'user', 'hostel_application']);
const CLAIM_STATES = Object.freeze(['reserved', 'released']);
const EMAIL_RELEASE_REASONS = Object.freeze(['authorized_email_change']);
const APPLICATION_RELEASE_REASONS = Object.freeze(['verified_application_correction']);

const identityClaimSchema = new mongoose.Schema({
    kind: { type: String, enum: CLAIM_KINDS, required: true, immutable: true },
    normalizedValue: { type: String, required: true, maxlength: 400, immutable: true },
    ownerType: { type: String, enum: OWNER_TYPES, required: true, immutable: true },
    ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
    linkedUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: undefined },
    state: { type: String, enum: CLAIM_STATES, required: true, default: 'reserved' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, immutable: true },
    isRegistrationAlias: { type: Boolean, default: false, required: true },
    aliasRecordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    aliasRecordedAt: { type: Date, default: null },
    aliasReason: { type: String, enum: ['registration_number_change'], default: null },
    releasedAt: { type: Date, default: null },
    releasedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    releaseReason: {
        type: String,
        enum: [...EMAIL_RELEASE_REASONS, ...APPLICATION_RELEASE_REASONS],
        default: null
    }
}, { timestamps: true, strict: 'throw' });

identityClaimSchema.pre('validate', function validateClaimInvariants() {
    const fail = (path, message) => this.invalidate(path, message);
    if (this.isNew && this.state !== 'reserved') {
        fail('state', 'New identity claims must begin in the reserved state.');
    }
    let normalized;
    try {
        if (this.kind === 'student_registration') normalized = normalizeRegistrationNumberKey(this.normalizedValue);
        else if (this.kind === 'email') normalized = normalizeEmailKey(this.normalizedValue);
        else if (this.kind === 'verified_application') {
            const tuple = JSON.parse(this.normalizedValue);
            if (!Array.isArray(tuple) || tuple.length !== 2) throw new Error('Invalid composite key.');
            normalized = normalizeApplicationIdentitySessionKey(tuple[0], tuple[1]);
        }
    } catch {
        fail('normalizedValue', 'Identity claim key is invalid or not canonical.');
    }
    if (normalized !== undefined && normalized !== this.normalizedValue) {
        fail('normalizedValue', 'Identity claim key must use its canonical representation.');
    }

    if (this.kind === 'student_registration') {
        if (this.ownerType !== 'student') fail('ownerType', 'Registration identity claims must belong to a Student.');
        if (this.linkedUserId) fail('linkedUserId', 'Registration identity claims cannot link to a User.');
        if (this.state !== 'reserved' || this.releasedAt || this.releasedBy || this.releaseReason) {
            fail('state', 'Student registration identities remain permanently reserved.');
        }
        if (this.isRegistrationAlias && (!this.aliasRecordedBy || !this.aliasRecordedAt || this.aliasReason !== 'registration_number_change')) {
            fail('aliasRecordedBy', 'Registration aliases require an audit actor, timestamp, and approved reason.');
        }
        if (!this.isRegistrationAlias && (this.aliasRecordedBy || this.aliasRecordedAt || this.aliasReason)) {
            fail('isRegistrationAlias', 'Current registration claims cannot contain alias metadata.');
        }
        if (this.createdBy && !(this.createdBy instanceof mongoose.Types.ObjectId)) {
            fail('createdBy', 'Claim actor must be a valid User reference.');
        }
    } else if (this.kind === 'email') {
        if (!['student', 'user'].includes(this.ownerType)) fail('ownerType', 'Email claims must belong to a Student or User.');
        if (this.ownerType === 'user' && this.linkedUserId) fail('linkedUserId', 'Independent User email claims cannot link to another User.');
        if (this.isRegistrationAlias || this.aliasRecordedBy || this.aliasRecordedAt || this.aliasReason) {
            fail('isRegistrationAlias', 'Email claims cannot contain registration alias metadata.');
        }
    } else if (this.kind === 'verified_application') {
        if (this.ownerType !== 'hostel_application') fail('ownerType', 'Verified application claims must belong to a HostelApplication.');
        if (this.linkedUserId || this.isRegistrationAlias || this.aliasRecordedBy || this.aliasRecordedAt || this.aliasReason) {
            fail('ownerType', 'Verified application claims cannot contain User or registration-alias metadata.');
        }
        if (!this.createdBy) {
            fail('createdBy', 'Verified application claims require the verifying actor.');
        }
    }

    if (this.state === 'reserved' && (this.releasedAt || this.releasedBy || this.releaseReason)) {
        fail('state', 'Reserved claims cannot contain release metadata.');
    }
    if (this.state === 'released') {
        const allowedReason = this.kind === 'email'
            ? EMAIL_RELEASE_REASONS.includes(this.releaseReason)
            : this.kind === 'verified_application' && APPLICATION_RELEASE_REASONS.includes(this.releaseReason);
        if (!allowedReason || !(this.releasedAt instanceof Date) || Number.isNaN(this.releasedAt.getTime()) || !this.releasedBy) {
            fail('state', 'Released claims require an allowed lifecycle transition and complete audit metadata.');
        }
    }
});

// Reserved keys stay unique; released email/corrected verification history remains stored.
identityClaimSchema.index(
    { kind: 1, normalizedValue: 1 },
    { name: 'identity_claim_reserved_key_unique', unique: true, partialFilterExpression: { state: 'reserved' }, collation: { locale: 'simple' } }
);

identityClaimSchema.pre('save', function preventClaimMutationOutsideLifecycleOperations() {
    if (!this.isNew) throw new Error('Identity claim history must be changed through a guarded lifecycle operation.');
});

identityClaimSchema.pre('findOneAndUpdate', function validateClaimLifecycleUpdate() {
    const filter = this.getFilter();
    const update = this.getUpdate() || {};
    if (Object.keys(update).length !== 1 || !Object.hasOwn(update, '$set')) {
        throw new Error('Identity claims can only use approved lifecycle transitions.');
    }
    const fields = update.$set || update;
    const keys = Object.keys(fields).filter((key) => !key.startsWith('$') && key !== 'updatedAt');
    const exactKeys = (expected) => keys.length === expected.length && expected.every((key) => keys.includes(key));

    if (exactKeys(['linkedUserId']) && fields.linkedUserId) {
        if (filter.kind !== 'email' || filter.ownerType !== 'student' || filter.state !== 'reserved'
            || filter.linkedUserId?.$exists !== false || !filter._id || !filter.ownerId || !filter.normalizedValue) {
            throw new Error('Student email claim linkage transition is not allowed.');
        }
        return;
    }
    if (exactKeys(['isRegistrationAlias', 'aliasRecordedBy', 'aliasRecordedAt', 'aliasReason'])) {
        if (filter.kind !== 'student_registration' || filter.ownerType !== 'student' || filter.state !== 'reserved'
            || filter.isRegistrationAlias !== false || fields.isRegistrationAlias !== true
            || !fields.aliasRecordedBy || !(fields.aliasRecordedAt instanceof Date)
            || fields.aliasReason !== 'registration_number_change' || !filter._id || !filter.ownerId || !filter.normalizedValue) {
            throw new Error('Registration alias transition is not allowed.');
        }
        return;
    }
    if (exactKeys(['state', 'releasedAt', 'releasedBy', 'releaseReason'])) {
        const emailRelease = filter.kind === 'email' && fields.releaseReason === 'authorized_email_change';
        const verifiedApplicationRelease = filter.kind === 'verified_application'
            && filter.ownerType === 'hostel_application'
            && fields.releaseReason === 'verified_application_correction';
        if (filter.state !== 'reserved' || fields.state !== 'released' || (!emailRelease && !verifiedApplicationRelease)
            || !(fields.releasedAt instanceof Date) || !fields.releasedBy || !filter._id || !filter.ownerType
            || !filter.ownerId || !filter.normalizedValue) throw new Error('Identity claim release transition is not allowed.');
        return;
    }
    throw new Error('Identity claims can only use approved lifecycle transitions.');
});

const rejectDirectMutation = async function rejectDirectIdentityClaimMutation() {
    throw new Error('Identity claim history cannot be directly updated or deleted.');
};
identityClaimSchema.pre('updateOne', rejectDirectMutation);
identityClaimSchema.pre('update', rejectDirectMutation);
identityClaimSchema.pre('updateMany', rejectDirectMutation);
identityClaimSchema.pre('replaceOne', rejectDirectMutation);
identityClaimSchema.pre('findOneAndReplace', rejectDirectMutation);
identityClaimSchema.pre('deleteOne', rejectDirectMutation);
identityClaimSchema.pre('deleteMany', rejectDirectMutation);
identityClaimSchema.pre('findOneAndDelete', rejectDirectMutation);
identityClaimSchema.pre('findOneAndRemove', rejectDirectMutation);
identityClaimSchema.pre('bulkWrite', rejectDirectMutation);

// One current email per owner and one verified reservation per application.
identityClaimSchema.index(
    { kind: 1, ownerType: 1, ownerId: 1 },
    {
        name: 'identity_claim_current_owner_unique',
        unique: true,
        partialFilterExpression: { state: 'reserved', kind: { $in: ['email', 'verified_application'] } },
        collation: { locale: 'simple' }
    }
);

identityClaimSchema.index(
    { ownerType: 1, ownerId: 1, kind: 1, createdAt: -1 },
    { name: 'identity_claim_owner_history', collation: { locale: 'simple' } }
);
identityClaimSchema.index(
    { kind: 1, normalizedValue: 1, state: 1, createdAt: -1 },
    { name: 'identity_claim_key_history', collation: { locale: 'simple' } }
);
identityClaimSchema.index(
    { linkedUserId: 1, kind: 1, state: 1 },
    { name: 'identity_claim_linked_user', partialFilterExpression: { linkedUserId: { $type: 'objectId' } }, collation: { locale: 'simple' } }
);

const IdentityClaim = mongoose.model('IdentityClaim', identityClaimSchema);

module.exports = IdentityClaim;
