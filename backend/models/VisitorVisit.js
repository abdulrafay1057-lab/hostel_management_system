'use strict';

const mongoose = require('mongoose');

const VISITOR_STATUSES = Object.freeze(['Pending', 'Checked In', 'Checked Out', 'Denied', 'Cancelled']);
const REGISTRATION_TYPES = Object.freeze(['pre_registered', 'walk_in']);

const visitorVisitSchema = new mongoose.Schema({
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true, immutable: true },
    visitorName: { type: String, required: true, trim: true, maxlength: 120 },
    visitorPhone: { type: String, trim: true, maxlength: 32, default: undefined },
    purpose: { type: String, required: true, trim: true, maxlength: 500 },
    registrationType: { type: String, enum: REGISTRATION_TYPES, required: true, immutable: true },
    status: { type: String, enum: VISITOR_STATUSES, required: true, default: 'Pending' },
    expectedArrivalAt: {
        type: Date,
        required: function expectedForPreRegistration() { return this.registrationType === 'pre_registered'; }
    },
    expectedDepartureAt: { type: Date },
    checkedInAt: { type: Date, default: null },
    checkedInBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    checkedOutAt: { type: Date, default: null },
    checkedOutBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    registeredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    deniedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    deniedAt: { type: Date, default: null },
    denialReason: { type: String, trim: true, maxlength: 500, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null }
}, { timestamps: true });

visitorVisitSchema.index(
    { studentId: 1, createdAt: -1, _id: -1 },
    { name: 'visitor_student_history' }
);
visitorVisitSchema.index(
    { status: 1, expectedArrivalAt: 1, createdAt: 1 },
    { name: 'visitor_operational_queue' }
);
visitorVisitSchema.index(
    { createdAt: -1, _id: -1 },
    { name: 'visitor_created_chronology' }
);

const hasAny = (document, fields) => fields.some((field) => document[field] !== null && document[field] !== undefined);
const validDate = (value) => value instanceof Date && !Number.isNaN(value.getTime());

visitorVisitSchema.pre('validate', function validateVisitorLifecycle() {
    const decisionFields = ['deniedBy', 'deniedAt', 'denialReason'];
    const cancellationFields = ['cancelledBy', 'cancelledAt'];
    const checkInFields = ['checkedInAt', 'checkedInBy'];
    const checkOutFields = ['checkedOutAt', 'checkedOutBy'];

    if (this.registrationType === 'pre_registered' && !validDate(this.expectedArrivalAt)) {
        this.invalidate('expectedArrivalAt', 'Pre-registered visits require an expected arrival time.');
    }
    if (this.expectedDepartureAt && (!validDate(this.expectedDepartureAt)
        || !validDate(this.expectedArrivalAt) || this.expectedDepartureAt <= this.expectedArrivalAt)) {
        this.invalidate('expectedDepartureAt', 'Expected departure must be after expected arrival.');
    }
    if (this.checkedInAt && !validDate(this.checkedInAt)) this.invalidate('checkedInAt', 'Check-in time must be valid.');
    if (this.checkedOutAt && !validDate(this.checkedOutAt)) this.invalidate('checkedOutAt', 'Check-out time must be valid.');
    if (this.deniedAt && !validDate(this.deniedAt)) this.invalidate('deniedAt', 'Denial time must be valid.');
    if (this.cancelledAt && !validDate(this.cancelledAt)) this.invalidate('cancelledAt', 'Cancellation time must be valid.');

    if (this.status === 'Pending') {
        if (hasAny(this, [...decisionFields, ...cancellationFields, ...checkInFields, ...checkOutFields])) {
            this.invalidate('status', 'A pending visit cannot contain transition metadata.');
        }
    } else if (this.status === 'Checked In') {
        if (!this.checkedInBy || !validDate(this.checkedInAt)
            || hasAny(this, [...decisionFields, ...cancellationFields, ...checkOutFields])) {
            this.invalidate('checkedInAt', 'A checked-in visit requires its check-in actor and time only.');
        }
    } else if (this.status === 'Checked Out') {
        if (!this.checkedInBy || !validDate(this.checkedInAt) || !this.checkedOutBy || !validDate(this.checkedOutAt)
            || this.checkedOutAt < this.checkedInAt || hasAny(this, [...decisionFields, ...cancellationFields])) {
            this.invalidate('checkedOutAt', 'A checked-out visit requires chronological check-in and check-out metadata.');
        }
    } else if (this.status === 'Denied') {
        if (!this.deniedBy || !validDate(this.deniedAt) || !this.denialReason?.trim()
            || hasAny(this, [...cancellationFields, ...checkInFields, ...checkOutFields])) {
            this.invalidate('denialReason', 'A denied visit requires a reason and denial actor/time, without check-in or cancellation metadata.');
        }
    } else if (this.status === 'Cancelled'
        && (!this.cancelledBy || !validDate(this.cancelledAt)
            || hasAny(this, [...decisionFields, ...checkInFields, ...checkOutFields]))) {
        this.invalidate('cancelledAt', 'A cancelled visit requires its cancellation actor/time and cannot contain other transition metadata.');
    }
});

visitorVisitSchema.statics.VISITOR_STATUSES = VISITOR_STATUSES;
visitorVisitSchema.statics.REGISTRATION_TYPES = REGISTRATION_TYPES;

module.exports = mongoose.model('VisitorVisit', visitorVisitSchema);
