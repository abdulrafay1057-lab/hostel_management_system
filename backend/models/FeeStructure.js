'use strict';

const mongoose = require('mongoose');
const { FEE_CATEGORIES, FEE_CURRENCY, MAX_FEE_NAME_LENGTH, MAX_FEE_DESCRIPTION_LENGTH } = require('../utils/feeDomain');

const feeStructureSchema = new mongoose.Schema({
    academicSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicSession', required: true, immutable: true },
    name: { type: String, required: true, trim: true, maxlength: MAX_FEE_NAME_LENGTH },
    category: { type: String, enum: FEE_CATEGORIES, required: true },
    description: { type: String, trim: true, default: '', maxlength: MAX_FEE_DESCRIPTION_LENGTH },
    amountPaisa: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    currency: { type: String, enum: [FEE_CURRENCY], required: true, default: FEE_CURRENCY, immutable: true },
    dueDate: { type: Date, required: true },
    isActive: { type: Boolean, required: true, default: true },
    revision: { type: Number, required: true, default: 0, min: 0, validate: Number.isSafeInteger },
    assessmentFence: { type: Number, required: true, default: 0, min: 0, validate: Number.isSafeInteger },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true });

feeStructureSchema.index(
    { academicSessionId: 1, isActive: 1, dueDate: 1, _id: -1 },
    { name: 'fee_structure_session_active_due_date' }
);

feeStructureSchema.pre('validate', function validateFeeStructure() {
    if (!Number.isSafeInteger(this.amountPaisa) || this.amountPaisa <= 0) {
        this.invalidate('amountPaisa', 'Fee amount must be a positive safe integer in paisa.');
    }
    if (this.currency !== FEE_CURRENCY) this.invalidate('currency', 'Fee structures use PKR.');
    if (!(this.dueDate instanceof Date) || Number.isNaN(this.dueDate.getTime())
        || this.dueDate.toISOString().slice(11) !== '00:00:00.000Z') {
        this.invalidate('dueDate', 'Due date must be stored as a UTC calendar date.');
    }
    const invalidPlainText = (value) => /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value || '');
    if (invalidPlainText(this.name) || invalidPlainText(this.description)) {
        this.invalidate('name', 'Fee structure text cannot contain control characters.');
    }
});

module.exports = mongoose.model('FeeStructure', feeStructureSchema);
