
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
    }

}, { timestamps: true });

// Create Student Model
const Student = mongoose.model('Student', studentSchema);

module.exports = Student;
