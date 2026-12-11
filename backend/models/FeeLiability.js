'use strict';

const mongoose = require('mongoose');
const { FEE_CATEGORIES, FEE_CURRENCY, MAX_LIABILITY_DESCRIPTION_LENGTH, calculateFeeBalance } = require('../utils/feeDomain');

const feeLiabilitySchema = new mongoose.Schema({
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true, immutable: true },
    academicSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicSession', required: true, immutable: true },
    feeStructureId: { type: mongoose.Schema.Types.ObjectId, ref: 'FeeStructure', required: true, immutable: true },
    assessedAmountPaisa: { type: Number, required: true, min: 1, immutable: true, validate: Number.isSafeInteger },
    settledAmountPaisa: { type: Number, required: true, default: 0, min: 0, validate: Number.isSafeInteger },
    category: { type: String, enum: FEE_CATEGORIES, required: true, immutable: true },
    description: { type: String, required: true, trim: true, maxlength: MAX_LIABILITY_DESCRIPTION_LENGTH, immutable: true },
    currency: { type: String, enum: [FEE_CURRENCY], required: true, default: FEE_CURRENCY, immutable: true },
    dueDate: { type: Date, required: true, immutable: true },
    assessedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    assessedAt: { type: Date, required: true, immutable: true }
}, { timestamps: true });

feeLiabilitySchema.index(
    { studentId: 1, academicSessionId: 1, feeStructureId: 1 },
    { name: 'fee_liability_student_session_structure_unique', unique: true }
);
feeLiabilitySchema.index(
    { studentId: 1, dueDate: 1, _id: -1 },
    { name: 'fee_liability_student_due_date' }
);
feeLiabilitySchema.index(
    { academicSessionId: 1, dueDate: 1, _id: -1 },
    { name: 'fee_liability_session_due_date' }
);

feeLiabilitySchema.pre('validate', function validateFeeLiability() {
    if (!Number.isSafeInteger(this.assessedAmountPaisa) || this.assessedAmountPaisa <= 0) {
        this.invalidate('assessedAmountPaisa', 'Assessed amount must be a positive safe integer in paisa.');
    }
    if (!Number.isSafeInteger(this.settledAmountPaisa) || this.settledAmountPaisa < 0
        || this.settledAmountPaisa > this.assessedAmountPaisa) {
        this.invalidate('settledAmountPaisa', 'Settled amount must be a safe integer between zero and the assessed amount.');
    }
    if (!(this.dueDate instanceof Date) || Number.isNaN(this.dueDate.getTime())
        || this.dueDate.toISOString().slice(11) !== '00:00:00.000Z') {
        this.invalidate('dueDate', 'Due date must be stored as a UTC calendar date.');
    }
    if (!(this.assessedAt instanceof Date) || Number.isNaN(this.assessedAt.getTime())) {
        this.invalidate('assessedAt', 'Assessment timestamp is invalid.');
    }
    if (this.currency !== FEE_CURRENCY) this.invalidate('currency', 'Fee liabilities use PKR.');
    if (this.assessedAmountPaisa && Number.isSafeInteger(this.settledAmountPaisa) && this.dueDate instanceof Date) {
        try { calculateFeeBalance(this, this.assessedAt || new Date()); }
        catch (error) { this.invalidate('dueDate', error.message); }
    }
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(this.description || '')) {
        this.invalidate('description', 'Liability description cannot contain control characters.');
    }
});

feeLiabilitySchema.virtual('outstandingAmountPaisa').get(function getOutstandingAmount() {
    return Math.max(0, this.assessedAmountPaisa - this.settledAmountPaisa);
});

module.exports = mongoose.model('FeeLiability', feeLiabilitySchema);
