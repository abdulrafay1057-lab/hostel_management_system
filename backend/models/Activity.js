const mongoose = require('mongoose');

const activitySchema = new mongoose.Schema({
    text: {
        type: String,
        required: true,
        trim: true
    },
    tone: {
        type: String,
        enum: ['brand', 'green', 'amber', 'slate', 'red'],
        default: 'brand'
    },
    actorId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    },
    actorType: {
        type: String,
        enum: ['user', 'applicant', 'system']
    },
    actorName: {
        type: String,
        trim: true
    },
    actorRole: {
        type: String,
        enum: ['admin', 'staff', 'student', 'warden', 'office_staff', 'security_staff', 'university_management']
    },
    action: {
        type: String,
        trim: true
    },
    resourceType: {
        type: String,
        trim: true
    },
    resourceId: {
        type: String,
        trim: true
    },
    verificationDescription: {
        type: String,
        trim: true,
        maxlength: 300
    }
}, { timestamps: true });

activitySchema.index({ createdAt: -1 });

module.exports = mongoose.model('Activity', activitySchema);
