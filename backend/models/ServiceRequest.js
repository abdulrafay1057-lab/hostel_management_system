'use strict';

const mongoose = require('mongoose');
const { SERVICE_REQUEST_STATUSES, cleanText } = require('../utils/hostelServicesDomain');
const ref = (name) => ({ type: mongoose.Schema.Types.ObjectId, ref: name, required: true });
const history = new mongoose.Schema({ status: { type: String, enum: SERVICE_REQUEST_STATUSES, required: true },
    actorId: ref('User'), at: { type: Date, required: true } }, { _id: true });
const schema = new mongoose.Schema({
    studentId: { ...ref('Student'), immutable: true }, serviceId: { ...ref('HostelService'), immutable: true },
    description: { type: String, required: true, trim: true, maxlength: 4000, validate: (v) => !!cleanText(v, 'Description', 4000) },
    status: { type: String, enum: SERVICE_REQUEST_STATUSES, default: 'Pending', required: true },
    requestedAt: { type: Date, required: true, default: Date.now, immutable: true },
    statusHistory: { type: [history], default: [], validate: (v) => v.length <= 100 }
}, { timestamps: true, autoCreate: false, autoIndex: false });
schema.index({ studentId: 1, createdAt: -1, _id: -1 }, { name: 'service_request_student_history' });
schema.index({ serviceId: 1, status: 1, createdAt: -1, _id: -1 }, { name: 'service_request_queue' });
module.exports = mongoose.model('ServiceRequest', schema);
