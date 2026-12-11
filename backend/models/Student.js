
const mongoose = require('mongoose');
const { normalizeRegistrationNumberKey } = require('../utils/canonicalIdentity');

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

    // Transitional during C.3.6: legacy documents may omit this until controlled migration.
    registrationNumberKey: {
        type: String,
        maxlength: 100,
        default: undefined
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
studentSchema.index(
    { registrationNumberKey: 1 },
    {
        name: 'student_registration_number_key_unique',
        unique: true,
        partialFilterExpression: { registrationNumberKey: { $type: 'string' } },
        collation: { locale: 'simple' }
    }
);

studentSchema.pre('validate', function deriveCanonicalRegistrationNumberKey() {
    // Do not backfill or rewrite legacy documents during unrelated updates.
    if (!this.isNew && !this.isModified('registrationNumber') && !this.isModified('registrationNumberKey')) return;
    try {
        this.registrationNumberKey = normalizeRegistrationNumberKey(this.registrationNumber);
    } catch (error) {
        this.invalidate('registrationNumberKey', error.message);
    }
});

// Create Student Model
const Student = mongoose.model('Student', studentSchema);

module.exports = Student;
