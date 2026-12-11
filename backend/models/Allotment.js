const mongoose = require('mongoose');

const allotmentSchema = new mongoose.Schema({
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
    roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', required: true },
    bedId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Bed',
        required() { return this.assignmentResolution === 'verified'; }
    },
    status: { type: String, enum: ['active', 'released', 'transferred', 'cancelled'], required: true, default: 'active' },
    assignmentResolution: { type: String, enum: ['verified', 'legacy-unresolved'], required: true, default: 'verified' },
    assignedAt: { type: Date },
    // Optional for legacy/current allotments until an approved renewal extends it.
    accommodationEndDate: { type: Date, default: undefined },
    resolvedAt: { type: Date },
    releasedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    releaseReason: { type: String, trim: true, default: '' },
    academicSession: { type: String, trim: true, default: null },
    academicSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicSession', default: null }
}, { timestamps: true });

allotmentSchema.index({ studentId: 1 }, { unique: true, partialFilterExpression: { status: 'active' } });
allotmentSchema.index(
    { bedId: 1 },
    { unique: true, partialFilterExpression: { status: 'active', bedId: { $type: 'objectId' } } }
);
allotmentSchema.index({ studentId: 1, status: 1, assignedAt: -1 });
allotmentSchema.index({ roomId: 1, status: 1 });

allotmentSchema.pre('validate', function validateResolution() {
    if (this.assignmentResolution === 'verified' && !this.bedId) {
        this.invalidate('bedId', 'A verified allotment must reference a Bed.');
    }
    if (this.assignmentResolution === 'legacy-unresolved' && this.bedId) {
        this.invalidate('bedId', 'An unresolved legacy allotment cannot claim a specific Bed.');
    }
    if (this.status === 'active' && this.releasedAt) {
        this.invalidate('releasedAt', 'An active allotment cannot have a release timestamp.');
    }
});

module.exports = mongoose.model('Allotment', allotmentSchema);
