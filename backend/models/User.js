const mongoose = require('mongoose');
const { INSTITUTIONAL_POSITIONS, canHavePosition } = require('../utils/institutionalPositions');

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
    institutionalPosition: { type: String, enum: [...INSTITUTIONAL_POSITIONS, null], default: undefined },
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

userSchema.pre('validate', function validatePosition() {
    if (this.institutionalPosition != null && !canHavePosition(this.role)) {
        this.invalidate('institutionalPosition', 'Only Admin and Warden accounts may have an institutional position.');
    }
});

module.exports = mongoose.model('User', userSchema);
