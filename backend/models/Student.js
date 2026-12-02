
const mongoose = require('mongoose');

// Define Student Schema
const studentSchema = new mongoose.Schema({

    name: {
        type: String,
        required: true
    },

    registrationNumber: {
        type: String,
        required: true,
        unique: true
    },

    email: {
        type: String,
        required: true,
        unique: true
    },

    phone: {
        type: String,
        required: true
    },

    department: {
        type: String,
        required: true
    },

    roomNumber: {
        type: String,
        default: null
    }

}, { timestamps: true });

// Create Student Model
const Student = mongoose.model('Student', studentSchema);

module.exports = Student;
