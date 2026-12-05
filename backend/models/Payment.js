const mongoose = require('mongoose');
const { isDateOnly } = require('../utils/schemaValidators');

const paymentSchema = new mongoose.Schema({
    transactionId: {
        type: String,
        required: true,
        unique: true,
        trim: true
    },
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
        required: true,
        min: 0,
        validate: { validator: Number.isFinite, message: 'Amount must be a finite number.' }
    },
    date: {
        type: String,
        required: true,
        validate: { validator: isDateOnly, message: 'Date must be a valid YYYY-MM-DD calendar date.' }
    },
    status: {
        type: String,
        enum: ['Paid', 'Overdue', 'Upcoming'],
        default: 'Upcoming'
    }
}, { timestamps: true });

paymentSchema.index({ studentId: 1, createdAt: -1 });
paymentSchema.index({ createdAt: -1 });

module.exports = mongoose.model('Payment', paymentSchema);
