'use strict';

const mongoose = require('mongoose');
const { SERVICE_REQUEST_STATUSES, ACTIVE_SERVICE_REQUEST_STATUSES, SERVICE_REQUEST_TRANSITIONS, cleanText } = require('../utils/hostelServicesDomain');
const ref = (name) => ({ type: mongoose.Schema.Types.ObjectId, ref: name, required: true });
const history = new mongoose.Schema({ status: { type: String, enum: SERVICE_REQUEST_STATUSES, required: true },
    actorId: ref('User'), at: { type: Date, required: true },
    reason: { type: String, trim: true, maxlength: 1000, default: null } }, { _id: true });
const schema = new mongoose.Schema({
    studentId: { ...ref('Student'), immutable: true }, serviceId: { ...ref('HostelService'), immutable: true },
    description: { type: String, required: true, trim: true, maxlength: 4000, validate: (v) => !!cleanText(v, 'Description', 4000) },
    status: { type: String, enum: SERVICE_REQUEST_STATUSES, default: 'Pending', required: true },
    requestedAt: { type: Date, required: true, default: Date.now, immutable: true },
    statusHistory: { type: [history], default: [], validate: (v) => v.length <= 100 }
}, { timestamps: true, autoCreate: false, autoIndex: false });
schema.index({ studentId: 1, createdAt: -1, _id: -1 }, { name: 'service_request_student_history' });
schema.index({ serviceId: 1, status: 1, createdAt: -1, _id: -1 }, { name: 'service_request_queue' });
schema.index({ studentId: 1, serviceId: 1 }, {
    name: 'service_request_active_unique', unique: true,
    partialFilterExpression: { status: { $in: [...ACTIVE_SERVICE_REQUEST_STATUSES] } }
});
schema.pre('validate', function validateHistory() {
    const entries = this.statusHistory || [];
    if (!entries.length || entries[0].status !== 'Pending' || entries.at(-1).status !== this.status) {
        this.invalidate('statusHistory', 'History must start at Pending and end at the current status.');
        return;
    }
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i], previous = entries[i - 1];
        if ((previous && (!SERVICE_REQUEST_TRANSITIONS[previous.status]?.includes(entry.status) || entry.at < previous.at))
            || (entry.status === 'Rejected' && !entry.reason?.trim()) || (entry.status !== 'Rejected' && entry.reason)) {
            this.invalidate('statusHistory', 'Invalid transition history or rejection reason.');
            break;
        }
    }
});
module.exports = mongoose.model('ServiceRequest', schema);
