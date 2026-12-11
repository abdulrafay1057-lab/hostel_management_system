const mongoose = require('mongoose');

const registrationCodeSchema = new mongoose.Schema({
    studentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Student',
        required: true,
        index: true
    },
    codeHash: {
        type: String,
        required: true,
        unique: true,
        select: false
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    expiresAt: {
        type: Date,
        required: true,
        index: true
    },
    consumedAt: {
        type: Date,
        default: null
    }
}, { timestamps: true });

module.exports = mongoose.model('RegistrationCode', registrationCodeSchema);
