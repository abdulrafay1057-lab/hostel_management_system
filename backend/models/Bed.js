const mongoose = require('mongoose');

const bedSchema = new mongoose.Schema({
    roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', required: true, index: true },
    label: { type: String, required: true, trim: true, immutable: true },
    operationalState: { type: String, enum: ['Available', 'Maintenance'], default: 'Available', required: true },
    allocationVersion: { type: Number, default: 0, min: 0 },
    archivedAt: { type: Date, default: null }
}, { timestamps: true });

bedSchema.index({ roomId: 1, label: 1 }, { unique: true });
bedSchema.index({ roomId: 1, operationalState: 1, archivedAt: 1 });

module.exports = mongoose.model('Bed', bedSchema);
