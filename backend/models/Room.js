const mongoose = require('mongoose');

const roomSchema = new mongoose.Schema({
    number: {
        type: String,
        required: true,
        unique: true,
        trim: true
    },
    type: {
        type: String,
        enum: ['Single', 'Double', 'Triple', 'Dorm'],
        required: true
    },
    floor: {
        type: Number,
        required: true,
        min: 1,
        validate: { validator: Number.isInteger, message: 'Floor must be a whole number.' }
    },
    capacity: {
        type: Number,
        required: true,
        min: 1,
        validate: { validator: Number.isInteger, message: 'Capacity must be a whole number.' }
    },
    occupied: {
        type: Number,
        default: 0,
        min: 0,
        validate: { validator: Number.isInteger, message: 'Occupied beds must be a whole number.' }
    },
    unavailable: {
        type: Number,
        default: 0,
        min: 0,
        validate: { validator: Number.isInteger, message: 'Unavailable beds must be a whole number.' }
    },
    status: {
        type: String,
        enum: ['Available', 'Full', 'Maintenance'],
        default: 'Available'
    },
    occupants: {
        type: [String],
        default: () => []
    }
}, { timestamps: true });

roomSchema.pre('validate', function validateBedCounts() {
    const occupied = this.occupied || 0;
    const unavailable = this.unavailable || 0;
    if (occupied + unavailable > this.capacity) {
        this.invalidate('occupied', 'Occupied and unavailable beds cannot exceed room capacity.');
    }
});

module.exports = mongoose.model('Room', roomSchema);
