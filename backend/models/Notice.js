'use strict';

const mongoose = require('mongoose');
const { NOTICE_CATEGORIES, NOTICE_PRIORITIES, NOTICE_AUDIENCE_TYPES, NOTICE_STATUSES, INSTITUTIONAL_ROLES } = require('../utils/noticeLifecycle');

const noticeSchema = new mongoose.Schema({
    title: { type: String, required: true, trim: true, maxlength: 160 },
    body: { type: String, required: true, trim: true, maxlength: 10000 },
    category: { type: String, enum: NOTICE_CATEGORIES, required: true },
    priority: { type: String, enum: NOTICE_PRIORITIES, required: true, default: 'Normal' },
    audienceType: { type: String, enum: NOTICE_AUDIENCE_TYPES, required: true, default: 'all' },
    audienceRoles: { type: [{ type: String, enum: INSTITUTIONAL_ROLES }], default: [] },
    status: { type: String, enum: NOTICE_STATUSES, required: true, default: 'Draft' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    publishedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    archivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    archivedAt: { type: Date, default: null }
}, { timestamps: true });

noticeSchema.index({ status: 1, createdAt: -1, _id: -1 }, { name: 'notice_management_listing' });
noticeSchema.index({ status: 1, audienceType: 1, audienceRoles: 1, publishedAt: -1, _id: -1 }, { name: 'notice_published_audience' });

const validDate = (value) => value instanceof Date && !Number.isNaN(value.getTime());
noticeSchema.pre('validate', function validateNotice() {
    if (typeof this.title === 'string' && !this.title.trim()) this.invalidate('title', 'Notice title is required.');
    if (typeof this.body === 'string' && !this.body.trim()) this.invalidate('body', 'Notice body is required.');
    if (this.audienceType === 'all' && this.audienceRoles.length) this.invalidate('audienceRoles', 'All-audience notices cannot specify roles.');
    if (this.audienceType === 'roles' && (!this.audienceRoles.length || new Set(this.audienceRoles).size !== this.audienceRoles.length)) {
        this.invalidate('audienceRoles', 'Role-targeted notices require distinct audience roles.');
    }
    if (this.expiresAt !== null && this.expiresAt !== undefined && (!validDate(this.expiresAt)
        || (this.publishedAt && validDate(this.publishedAt) && this.expiresAt <= this.publishedAt))) {
        this.invalidate('expiresAt', 'Notice expiry must be after publication.');
    }
    const hasPublished = Boolean(this.publishedBy || this.publishedAt);
    const hasArchived = Boolean(this.archivedBy || this.archivedAt);
    if (this.status === 'Draft' && (hasPublished || hasArchived)) this.invalidate('status', 'Draft notices cannot have publication or archive metadata.');
    if (this.status === 'Published' && (!this.publishedBy || !validDate(this.publishedAt) || hasArchived)) {
        this.invalidate('publishedAt', 'Published notices require publication actor/time and no archive metadata.');
    }
    if (this.status === 'Archived' && (!this.archivedBy || !validDate(this.archivedAt))) {
        this.invalidate('archivedAt', 'Archived notices require archive actor/time.');
    }
    if (this.publishedAt && !validDate(this.publishedAt)) this.invalidate('publishedAt', 'Publication time must be valid.');
    if (this.archivedAt && !validDate(this.archivedAt)) this.invalidate('archivedAt', 'Archive time must be valid.');
});

module.exports = mongoose.model('Notice', noticeSchema);
