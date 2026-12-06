
const mongoose = require('mongoose');

// Define Student Schema
const studentSchema = new mongoose.Schema({

    name: {
        type: String,
        required: true,
        trim: true
    },

    registrationNumber: {
        type: String,
        required: true,
        unique: true,
        trim: true
    },

    email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true
    },

    phone: {
        type: String,
        required: true,
        trim: true
    },

    department: {
        type: String,
        required: true,
        trim: true
    },

    roomNumber: {
        type: String,
        trim: true,
        default: null
    },
    isArchived: { type: Boolean, default: false, required: true },
    archivedAt: { type: Date, default: null }

}, { timestamps: true });

studentSchema.index({ isArchived: 1, name: 1 });

// Create Student Model
const Student = mongoose.model('Student', studentSchema);

module.exports = Student;
