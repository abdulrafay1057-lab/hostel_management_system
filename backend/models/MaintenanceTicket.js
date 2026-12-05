const mongoose = require('mongoose');
const { isDateOnly } = require('../utils/schemaValidators');

const maintenanceTicketSchema = new mongoose.Schema({
    ticketId: {
        type: String,
        required: true,
        unique: true,
        trim: true
    },
    room: {
        type: String,
        required: true,
        trim: true
    },
    studentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Student',
        default: undefined
    },
    issue: {
        type: String,
        required: true,
        trim: true
    },
    priority: {
        type: String,
        enum: ['High', 'Medium', 'Low'],
        default: 'Medium'
    },
    date: {
        type: String,
        required: true,
        validate: { validator: isDateOnly, message: 'Date must be a valid YYYY-MM-DD calendar date.' }
    },
    status: {
        type: String,
        enum: ['Open', 'In progress', 'Resolved', 'Cancelled'],
        default: 'Open'
    },
    notes: {
        type: String,
        trim: true,
        default: ''
    }
}, { timestamps: true });

maintenanceTicketSchema.index({ studentId: 1, createdAt: -1 });
maintenanceTicketSchema.index({ createdAt: -1 });

module.exports = mongoose.model('MaintenanceTicket', maintenanceTicketSchema);
