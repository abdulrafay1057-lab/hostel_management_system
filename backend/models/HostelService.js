'use strict';

const mongoose = require('mongoose');
const { SERVICE_CATEGORIES, SERVICE_AVAILABILITY, validHours, cleanText } = require('../utils/hostelServicesDomain');
const ref = (name) => ({ type: mongoose.Schema.Types.ObjectId, ref: name, required: true });
const schema = new mongoose.Schema({
    name: { type: String, required: true, trim: true, maxlength: 120, validate: (v) => !!cleanText(v, 'Name', 120) },
    category: { type: String, required: true, enum: SERVICE_CATEGORIES },
    description: { type: String, required: true, trim: true, maxlength: 2000, validate: (v) => !!cleanText(v, 'Description', 2000) },
    hostelId: ref('Hostel'),
    opensAt: { type: String, required: true, validate: validHours },
    closesAt: { type: String, required: true, validate: validHours },
    availability: { type: String, enum: SERVICE_AVAILABILITY, default: 'Available', required: true },
    pricePaisa: { type: Number, default: null, validate: (v) => v === null || (Number.isSafeInteger(v) && v >= 0) },
    currency: { type: String, enum: ['PKR'], default: 'PKR', immutable: true },
    createdBy: { ...ref('User'), immutable: true }, updatedBy: ref('User'),
    revision: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    requestFence: { type: Number, default: 0, min: 0, select: false }
}, { timestamps: true, autoCreate: false, autoIndex: false });
schema.index({ hostelId: 1, availability: 1, category: 1, _id: 1 }, { name: 'hostel_service_catalogue' });
module.exports = mongoose.model('HostelService', schema);
