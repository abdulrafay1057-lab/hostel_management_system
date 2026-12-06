const mongoose = require('mongoose');

const hostelSchema = new mongoose.Schema({
    code: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    address: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Active', 'Inactive', 'Archived'], default: 'Active', required: true },
    archivedAt: { type: Date, default: null }
}, { timestamps: true });

hostelSchema.index({ code: 1 }, { unique: true });
hostelSchema.index({ status: 1, name: 1 });

module.exports = mongoose.model('Hostel', hostelSchema);
