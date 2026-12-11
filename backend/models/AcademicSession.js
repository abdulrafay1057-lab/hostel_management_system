'use strict';

const mongoose = require('mongoose');
const { validateAcademicSession } = require('../utils/academicSessionLifecycle');

const academicSessionSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true, maxlength: 16 },
    semester: { type: String, enum: ['Spring', 'Fall'], required: true },
    year: { type: Number, required: true, min: 1000, max: 9999, validate: Number.isInteger },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    status: { type: String, enum: ['Draft', 'Active', 'Closed'], required: true, default: 'Draft' },
    submissionFence: { type: Number, required: true, default: 0, min: 0, validate: Number.isSafeInteger },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    activatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    activatedAt: { type: Date, default: null },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    closedAt: { type: Date, default: null }
}, { timestamps: true });

academicSessionSchema.index({ name: 1 }, { name: 'academic_session_name_unique', unique: true });
academicSessionSchema.index(
    { status: 1 },
    { name: 'academic_session_single_active_unique', unique: true, partialFilterExpression: { status: 'Active' } }
);

academicSessionSchema.pre('validate', function validateAcademicSessionDocument() {
    let normalized;
    try {
        normalized = validateAcademicSession({
            name: this.name,
            semester: this.semester,
            year: this.year,
            startDate: this.startDate,
            endDate: this.endDate
        });
    } catch (error) {
        this.invalidate(error.field || 'name', error.message);
        return;
    }
    this.name = normalized.name;

    const hasActivation = Boolean(this.activatedBy || this.activatedAt);
    const hasClosure = Boolean(this.closedBy || this.closedAt);
    const validDate = (value) => value instanceof Date && !Number.isNaN(value.getTime());
    if (this.status === 'Draft' && (hasActivation || hasClosure)) {
        this.invalidate('status', 'A Draft session cannot contain activation or closure metadata.');
    }
    if (this.status === 'Active' && (!this.activatedBy || !validDate(this.activatedAt) || hasClosure)) {
        this.invalidate('activatedAt', 'An Active session requires activation actor and timestamp and cannot contain closure metadata.');
    }
    if (this.status === 'Closed' && (!this.activatedBy || !validDate(this.activatedAt) || !this.closedBy || !validDate(this.closedAt))) {
        this.invalidate('closedAt', 'A Closed session requires activation and closure actor/timestamp metadata.');
    }
    if (hasActivation && hasClosure && validDate(this.activatedAt) && validDate(this.closedAt)
        && this.closedAt < this.activatedAt) {
        this.invalidate('closedAt', 'Session closure cannot precede activation.');
    }
});

module.exports = mongoose.model('AcademicSession', academicSessionSchema);
