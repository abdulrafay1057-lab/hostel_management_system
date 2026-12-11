const mongoose = require('mongoose');
const { isDateOnly } = require('../utils/schemaValidators');

const paymentSchema = new mongoose.Schema({
    transactionId: {
        type: String,
        required: true,
        unique: true,
        trim: true
    },
    recordType: { type: String, enum: ['legacy', 'fee_settlement'], default: 'legacy', immutable: true },
    student: {
        type: String,
        required: true,
        trim: true
    },
    studentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Student',
        default: undefined
    },
    reg: {
        type: String,
        required: true,
        trim: true
    },
    description: {
        type: String,
        required: true,
        trim: true
    },
    amount: {
        type: Number,
        required: function requiredLegacyAmount() { return this.recordType !== 'fee_settlement'; },
        min: 0,
        validate: { validator: Number.isFinite, message: 'Amount must be a finite number.' }
    },
    amountPaisa: { type: Number, min: 1, validate: Number.isSafeInteger, immutable: true },
    currency: { type: String, enum: ['PKR'], immutable: true },
    feeLiabilityId: { type: mongoose.Schema.Types.ObjectId, ref: 'FeeLiability', immutable: true },
    academicSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicSession', immutable: true },
    feeStructureId: { type: mongoose.Schema.Types.ObjectId, ref: 'FeeStructure', immutable: true },
    method: { type: String, enum: ['Cash', 'Bank Transfer', 'Bank Deposit'], immutable: true },
    bankReferenceNormalized: { type: String, trim: true, immutable: true },
    idempotencyKey: { type: String, trim: true, immutable: true },
    receivedAt: { type: Date, immutable: true },
    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', immutable: true },
    reversal: {
        reversedAt: { type: Date },
        reversedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        reason: { type: String, trim: true, maxlength: 500 }
    },
    date: {
        type: String,
        required: true,
        validate: { validator: isDateOnly, message: 'Date must be a valid YYYY-MM-DD calendar date.' }
    },
    status: {
        type: String,
        enum: ['Paid', 'Overdue', 'Upcoming', 'Reversed'],
        default: 'Upcoming'
    }
}, { timestamps: true });

paymentSchema.index({ studentId: 1, createdAt: -1 });
paymentSchema.index({ createdAt: -1 });
paymentSchema.index({ idempotencyKey: 1 }, {
    name: 'fee_settlement_idempotency_unique', unique: true,
    partialFilterExpression: { recordType: 'fee_settlement' }
});
paymentSchema.index({ bankReferenceNormalized: 1 }, {
    name: 'fee_settlement_bank_reference_unique', unique: true,
    partialFilterExpression: { recordType: 'fee_settlement', bankReferenceNormalized: { $type: 'string' } }
});
paymentSchema.index({ studentId: 1, recordType: 1, createdAt: -1, _id: -1 }, { name: 'fee_settlement_student_receipts' });
paymentSchema.index({ feeLiabilityId: 1, createdAt: -1, _id: -1 }, { name: 'fee_settlement_liability_history' });

paymentSchema.pre('validate', function validatePaymentRecordType() {
    if (this.recordType !== 'fee_settlement') return;
    if (!Number.isSafeInteger(this.amountPaisa) || this.amountPaisa <= 0) {
        this.invalidate('amountPaisa', 'Settlement amount must be a positive safe integer in paisa.');
    }
    if (this.currency !== 'PKR') this.invalidate('currency', 'Fee settlements use PKR.');
    if (!['Paid', 'Reversed'].includes(this.status)) {
        this.invalidate('status', 'Fee settlements may only be Paid or Reversed.');
    }
    if (!this.feeLiabilityId || !this.academicSessionId || !this.feeStructureId || !this.receivedBy
        || !(this.receivedAt instanceof Date) || Number.isNaN(this.receivedAt.getTime())
        || !this.method || !this.idempotencyKey) {
        this.invalidate('recordType', 'Settlement identity, method, actor, timestamp and idempotency key are required.');
    }
    if (this.method === 'Cash' && this.bankReferenceNormalized) {
        this.invalidate('bankReferenceNormalized', 'Cash settlements cannot have a bank reference.');
    }
    if (this.method !== 'Cash' && !this.bankReferenceNormalized) {
        this.invalidate('bankReferenceNormalized', 'Bank settlements require a normalized bank reference.');
    }
    const hasReversalMetadata = Boolean(this.reversal?.reversedAt || this.reversal?.reversedBy || this.reversal?.reason);
    if (this.status === 'Reversed' && (!this.reversal?.reversedAt || !this.reversal?.reversedBy || !this.reversal?.reason)) {
        this.invalidate('reversal', 'A reversed settlement requires complete reversal metadata.');
    }
    if (this.status !== 'Reversed' && hasReversalMetadata) this.invalidate('reversal', 'Only reversed settlements may contain reversal metadata.');
});

module.exports = mongoose.model('Payment', paymentSchema);
