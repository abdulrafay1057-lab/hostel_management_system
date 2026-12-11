const mongoose = require('mongoose');
const { isDateOnly } = require('../utils/schemaValidators');

const checkInRecordSchema = new mongoose.Schema({
    studentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Student',
        required: true
    },
    allotmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Allotment', default: null },
    bedId: { type: mongoose.Schema.Types.ObjectId, ref: 'Bed', default: null },
    studentName: {
        type: String,
        required: true,
        trim: true
    },
    type: {
        type: String,
        enum: ['checkin', 'checkout'],
        required: true
    },
    date: {
        type: String,
        required: true,
        validate: { validator: isDateOnly, message: 'Date must be a valid YYYY-MM-DD calendar date.' }
    },
    roomNumber: {
        type: String,
        required: true,
        trim: true
    },
    bed: {
        type: String,
        trim: true,
        required: function requiredForCheckIn() { return this.type === 'checkin'; },
        default: ''
    },
    idDocument: {
        type: String,
        trim: true,
        required: function requiredForCheckIn() { return this.type === 'checkin'; },
        default: ''
    },
    keysReturned: {
        type: Boolean,
        default: false,
        validate: {
            validator(value) { return this.type !== 'checkout' || value === true; },
            message: 'Checkout records must confirm that keys were returned.'
        }
    },
    condition: {
        type: String,
        default: ''
    },
    notes: {
        type: String,
        default: ''
    }
}, { timestamps: true });

checkInRecordSchema.index({ studentId: 1, createdAt: -1 });
checkInRecordSchema.index({ createdAt: -1 });

module.exports = mongoose.model('CheckInRecord', checkInRecordSchema);
