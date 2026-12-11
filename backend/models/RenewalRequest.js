'use strict';

const mongoose = require('mongoose');

const renewalRequestSchema = new mongoose.Schema({
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true, immutable: true },
    allotmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Allotment', required: true, immutable: true },
    requestedSession: { type: String, required: true, trim: true, maxlength: 100, immutable: true },
    // The Active session at submission time; requestedSession remains the Student's target session string.
    academicSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicSession', default: null, immutable: true },
    proposedAccommodationEndDate: { type: Date, required: true, immutable: true },
    status: { type: String, enum: ['Pending', 'Approved', 'Rejected', 'Cancelled'], required: true, default: 'Pending' },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedAt: { type: Date, default: null },
    decisionReason: { type: String, trim: true, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null }
}, { timestamps: true });

renewalRequestSchema.index(
    { studentId: 1 },
    {
        name: 'renewal_pending_student_unique',
        unique: true,
        partialFilterExpression: { status: 'Pending' }
    }
);

renewalRequestSchema.pre('validate', function validateLifecycleMetadata() {
    const hasDecision = Boolean(this.decidedBy || this.decidedAt || this.decisionReason);
    const hasCancellation = Boolean(this.cancelledBy || this.cancelledAt);
    const validDate = (value) => value instanceof Date && !Number.isNaN(value.getTime());

    if (this.status === 'Pending' && (hasDecision || hasCancellation)) {
        this.invalidate('status', 'A pending renewal cannot contain decision or cancellation metadata.');
    }

    if (this.status === 'Approved' || this.status === 'Rejected') {
        if (!this.decidedBy || !validDate(this.decidedAt) || hasCancellation) {
            this.invalidate('decidedAt', 'A decided renewal requires a decision actor and timestamp, and cannot contain cancellation metadata.');
        }
        if (this.status === 'Rejected' && !this.decisionReason?.trim()) {
            this.invalidate('decisionReason', 'A rejected renewal requires a reason.');
        }
        if (this.status === 'Approved' && this.decisionReason) {
            this.invalidate('decisionReason', 'A decision reason is reserved for rejected renewals.');
        }
    }

    if (this.status === 'Cancelled' && (!this.cancelledBy || !validDate(this.cancelledAt) || hasDecision)) {
        this.invalidate('cancelledAt', 'A cancelled renewal requires a cancellation actor and timestamp, and cannot contain decision metadata.');
    }
});

module.exports = mongoose.model('RenewalRequest', renewalRequestSchema);
