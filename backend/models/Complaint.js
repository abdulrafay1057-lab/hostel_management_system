'use strict';

const mongoose = require('mongoose');
const { COMPLAINT_CATEGORIES, COMPLAINT_FIELD_LIMITS, COMPLAINT_HISTORY_LIMITS, COMPLAINT_STATUSES, COMPLAINT_DEADLINE_HISTORY_LIMIT } = require('../utils/complaintLifecycle');

const objectId = (ref, options = {}) => ({ type: mongoose.Schema.Types.ObjectId, ref, ...options });
const text = (max, options = {}) => ({
    type: String, trim: true, maxlength: max,
    validate: { validator: (value) => value == null || !/<\/?[a-z][^>]*>/i.test(value), message: 'Complaint text must be plain text.' },
    ...options
});
const actorRole = { type: String, enum: ['admin', 'warden', 'student'], required: true };
const responseSchema = new mongoose.Schema({ authorId: objectId('User', { required: true }), authorRole: { ...actorRole }, content: text(COMPLAINT_FIELD_LIMITS.response, { required: true }), createdAt: { type: Date, required: true } }, { _id: true });
const noteSchema = new mongoose.Schema({ authorId: objectId('User', { required: true }), authorRole: { type: String, enum: ['admin', 'warden'], required: true }, content: text(COMPLAINT_FIELD_LIMITS.internalNote, { required: true }), createdAt: { type: Date, required: true } }, { _id: true });
const statusHistorySchema = new mongoose.Schema({ fromStatus: { type: String, enum: COMPLAINT_STATUSES, default: null }, toStatus: { type: String, enum: COMPLAINT_STATUSES, required: true }, actorId: objectId('User', { required: true }), actorRole, at: { type: Date, required: true }, reason: text(COMPLAINT_FIELD_LIMITS.reason), content: text(COMPLAINT_FIELD_LIMITS.response), resolutionNotes: text(COMPLAINT_FIELD_LIMITS.resolutionNotes) }, { _id: true });
const assignmentHistorySchema = new mongoose.Schema({ assigneeId: objectId('User', { required: true }), assignedBy: objectId('User', { required: true }), assignedAt: { type: Date, required: true } }, { _id: true });
const resolutionHistorySchema = new mongoose.Schema({ notes: text(COMPLAINT_FIELD_LIMITS.resolutionNotes, { required: true }), resolvedBy: objectId('User', { required: true }), resolvedAt: { type: Date, required: true } }, { _id: true });
const deadlineHistorySchema = new mongoose.Schema({
    previousDueAt: { type: Date, required: true }, dueAt: { type: Date, required: true },
    reason: text(COMPLAINT_FIELD_LIMITS.reason, { required: true }),
    changedBy: objectId('User', { required: true }), changedAt: { type: Date, required: true }
}, { _id: true });

const complaintSchema = new mongoose.Schema({
    studentId: objectId('Student', { required: true, immutable: true }),
    subject: text(COMPLAINT_FIELD_LIMITS.subject, { required: true }),
    description: text(COMPLAINT_FIELD_LIMITS.description, { required: true }),
    category: { type: String, enum: COMPLAINT_CATEGORIES, required: true },
    location: text(COMPLAINT_FIELD_LIMITS.location),
    status: { type: String, enum: COMPLAINT_STATUSES, required: true, default: 'Submitted' },
    // Legacy complaints have no deadline until an explicitly approved policy assigns one.
    resolutionDueAt: { type: Date, default: undefined },
    deadlineHistory: { type: [deadlineHistorySchema], default: [], validate: (v) => v.length <= COMPLAINT_DEADLINE_HISTORY_LIMIT },
    createdBy: objectId('User', { required: true, immutable: true }),
    updatedBy: objectId('User', { required: true }),
    assignedTo: objectId('User', { default: null }),
    assignedBy: objectId('User', { default: null }),
    assignedAt: { type: Date, default: null },
    assignmentHistory: { type: [assignmentHistorySchema], default: [], validate: (v) => v.length <= COMPLAINT_HISTORY_LIMITS.assignmentHistory },
    responses: { type: [responseSchema], default: [], validate: (v) => v.length <= COMPLAINT_HISTORY_LIMITS.responses },
    internalNotes: { type: [noteSchema], default: [], validate: (v) => v.length <= COMPLAINT_HISTORY_LIMITS.internalNotes },
    statusHistory: { type: [statusHistorySchema], default: [], validate: (v) => v.length > 0 && v.length <= COMPLAINT_HISTORY_LIMITS.statusHistory },
    resolutionHistory: { type: [resolutionHistorySchema], default: [], validate: (v) => v.length <= COMPLAINT_HISTORY_LIMITS.resolutionHistory },
    informationRequest: text(COMPLAINT_FIELD_LIMITS.response, { default: null }),
    informationRequestedBy: objectId('User', { default: null }),
    informationRequestedAt: { type: Date, default: null },
    resolutionNotes: text(COMPLAINT_FIELD_LIMITS.resolutionNotes, { default: null }),
    resolvedBy: objectId('User', { default: null }),
    resolvedAt: { type: Date, default: null },
    rejectionReason: text(COMPLAINT_FIELD_LIMITS.reason, { default: null }),
    rejectedBy: objectId('User', { default: null }),
    rejectedAt: { type: Date, default: null },
    cancellationReason: text(COMPLAINT_FIELD_LIMITS.reason),
    cancelledBy: objectId('User', { default: null }),
    cancelledAt: { type: Date, default: null },
    reopeningReason: text(COMPLAINT_FIELD_LIMITS.reason, { default: null }),
    closedBy: objectId('User', { default: null }),
    closedAt: { type: Date, default: null }
}, { timestamps: true });

complaintSchema.index({ studentId: 1, createdAt: -1, _id: -1 }, { name: 'complaint_student_history' });
complaintSchema.index({ status: 1, createdAt: -1, _id: -1 }, { name: 'complaint_status_queue' });
complaintSchema.index({ assignedTo: 1, status: 1, createdAt: -1, _id: -1 }, { name: 'complaint_assigned_queue' });

const validDate = (value) => value instanceof Date && Number.isFinite(value.getTime());
complaintSchema.pre('validate', function validateComplaint() {
    for (const field of ['subject', 'description']) if (typeof this[field] === 'string' && !this[field].trim()) this.invalidate(field, `${field} is required.`);
    const current = this.statusHistory.at(-1);
    if (!current || current.toStatus !== this.status) this.invalidate('statusHistory', 'Status history must end at the current complaint status.');
    if (this.statusHistory.length && (this.statusHistory[0].fromStatus !== null || this.statusHistory[0].toStatus !== 'Submitted')) {
        this.invalidate('statusHistory', 'Complaint status history must begin at submission.');
    }
    if (this.statusHistory.length && this.statusHistory[0].actorRole !== 'student') this.invalidate('statusHistory', 'Complaint submission must originate from a Student.');
    const allowed = {
        Submitted: ['In Progress', 'Cancelled', 'Rejected'],
        'In Progress': ['Awaiting Student', 'Resolved', 'Rejected'],
        'Awaiting Student': ['In Progress', 'Rejected'],
        Resolved: ['Closed', 'In Progress']
    };
    for (let index = 1; index < this.statusHistory.length; index += 1) {
        const previous = this.statusHistory[index - 1];
        const entry = this.statusHistory[index];
        if (entry.fromStatus !== previous.toStatus || !allowed[entry.fromStatus]?.includes(entry.toStatus)) {
            this.invalidate('statusHistory', 'Complaint status history contains an invalid or discontinuous transition.');
        }
        if (['Cancelled', 'Closed'].includes(entry.toStatus)
            || (entry.fromStatus === 'Resolved' && entry.toStatus === 'In Progress')
            || (entry.fromStatus === 'Awaiting Student' && entry.toStatus === 'In Progress')) {
            if (entry.actorRole !== 'student') this.invalidate('statusHistory', 'This complaint transition requires a Student actor.');
        } else if (!['admin', 'warden'].includes(entry.actorRole)) {
            this.invalidate('statusHistory', 'Management transitions require an Admin or Warden actor.');
        }
    }
    const chronological = (items, field, dateField) => {
        for (let index = 0; index < items.length; index += 1) {
            const date = items[index][dateField];
            if (!validDate(date) || (index && date < items[index - 1][dateField])) this.invalidate(field, `${field} timestamps must be valid and chronological.`);
        }
    };
    if (this.resolutionDueAt != null && !validDate(this.resolutionDueAt)) this.invalidate('resolutionDueAt', 'Deadline must be a valid date.');
    chronological(this.deadlineHistory, 'deadlineHistory', 'changedAt');
    for (let index = 0; index < this.deadlineHistory.length; index += 1) {
        const entry = this.deadlineHistory[index];
        if (!validDate(entry.previousDueAt) || !validDate(entry.dueAt) || entry.dueAt <= entry.previousDueAt
            || entry.dueAt <= entry.changedAt || (index && entry.previousDueAt?.getTime() !== this.deadlineHistory[index - 1].dueAt?.getTime())) {
            this.invalidate('deadlineHistory', 'Deadline extensions must be chronological and continuous.');
        }
    }
    if (this.deadlineHistory.length && this.deadlineHistory.at(-1).dueAt?.getTime() !== this.resolutionDueAt?.getTime()) {
        this.invalidate('resolutionDueAt', 'Deadline must match the latest extension.');
    }
    chronological(this.statusHistory, 'statusHistory', 'at');
    chronological(this.assignmentHistory, 'assignmentHistory', 'assignedAt');
    chronological(this.responses, 'responses', 'createdAt');
    chronological(this.internalNotes, 'internalNotes', 'createdAt');
    chronological(this.resolutionHistory, 'resolutionHistory', 'resolvedAt');
    if (this.assignmentHistory.length) {
        const lastAssignment = this.assignmentHistory.at(-1);
        if (String(lastAssignment.assigneeId) !== String(this.assignedTo)
            || String(lastAssignment.assignedBy) !== String(this.assignedBy)
            || lastAssignment.assignedAt?.getTime() !== this.assignedAt?.getTime()) {
            this.invalidate('assignmentHistory', 'Current assignment metadata must match the latest assignment history entry.');
        }
    } else if (this.assignedTo || this.assignedBy || this.assignedAt) this.invalidate('assignmentHistory', 'Assignment metadata requires an assignment history entry.');
    const requiredPairs = [
        ['assignedTo', 'assignedBy', 'assignedAt'], ['informationRequest', 'informationRequestedBy', 'informationRequestedAt'],
        ['resolutionNotes', 'resolvedBy', 'resolvedAt'], ['rejectionReason', 'rejectedBy', 'rejectedAt']
    ];
    for (const fields of requiredPairs) {
        const present = fields.map((key) => this[key] !== null && this[key] !== undefined && this[key] !== '');
        if (present.some(Boolean) && !present.every(Boolean)) this.invalidate(fields[0], `${fields.join(', ')} must be set together.`);
    }
    if (this.status === 'Resolved' && (!this.resolutionNotes || !this.resolvedBy || !validDate(this.resolvedAt))) this.invalidate('resolutionNotes', 'Resolved complaints require resolution metadata.');
    if (this.status === 'Rejected' && (!this.rejectionReason || !this.rejectedBy || !validDate(this.rejectedAt))) this.invalidate('rejectionReason', 'Rejected complaints require a reason and actor/time.');
    if (this.status === 'Cancelled' && (!this.cancelledBy || !validDate(this.cancelledAt))) this.invalidate('cancelledAt', 'Cancelled complaints require actor/time metadata.');
    if (this.status === 'Closed' && (!this.closedBy || !validDate(this.closedAt))) this.invalidate('closedAt', 'Closed complaints require actor/time metadata.');
    if (this.status === 'Awaiting Student' && (!this.informationRequest || !this.informationRequestedBy || !validDate(this.informationRequestedAt))) this.invalidate('informationRequest', 'Awaiting Student complaints require an information request.');
    if (this.status !== 'Awaiting Student' && (this.informationRequest || this.informationRequestedBy || this.informationRequestedAt)) this.invalidate('informationRequest', 'Information-request metadata is valid only while awaiting the Student.');
    if (!['Resolved', 'Closed'].includes(this.status) && (this.resolutionNotes || this.resolvedBy || this.resolvedAt)) this.invalidate('resolutionNotes', 'Only a Resolved or Closed complaint may contain current resolution metadata.');
    if (this.status !== 'Rejected' && (this.rejectionReason || this.rejectedBy || this.rejectedAt)) this.invalidate('rejectionReason', 'Only a Rejected complaint may contain rejection metadata.');
    if (this.status !== 'Cancelled' && (this.cancelledBy || this.cancelledAt)) this.invalidate('cancelledAt', 'Only a Cancelled complaint may contain cancellation metadata.');
    if (this.status !== 'Cancelled' && this.cancellationReason) this.invalidate('cancellationReason', 'Only a Cancelled complaint may contain a cancellation reason.');
    if (this.status !== 'Closed' && (this.closedBy || this.closedAt)) this.invalidate('closedAt', 'Only a Closed complaint may contain closure metadata.');
    if (['Resolved', 'Closed'].includes(this.status)) {
        const lastResolution = this.resolutionHistory.at(-1);
        if (!lastResolution || String(lastResolution.resolvedBy) !== String(this.resolvedBy)
            || lastResolution.resolvedAt?.getTime() !== this.resolvedAt?.getTime()
            || lastResolution.notes !== this.resolutionNotes) this.invalidate('resolutionHistory', 'Current resolution metadata must match the latest resolution history entry.');
    }
});

module.exports = mongoose.models.Complaint || mongoose.model('Complaint', complaintSchema);
