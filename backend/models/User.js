const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
        trim: true
    },
    email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true
    },
    passwordHash: {
        type: String,
        required: true
    },
    role: {
        type: String,
        enum: ['admin', 'staff', 'student', 'warden', 'office_staff', 'security_staff', 'university_management'],
        default: 'student'
    },
    isActive: {
        type: Boolean,
        default: true
    },
    studentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Student',
        default: undefined,
        unique: true,
        sparse: true
    },
    // A shared write fence serializes session issuance against account disabling.
    authSessionFence: { type: Number, default: 0, min: 0, select: false }
}, { timestamps: true });

module.exports = mongoose.model('User', userSchema);
