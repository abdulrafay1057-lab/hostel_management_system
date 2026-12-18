'use strict';

const ServiceRequest = require('../models/ServiceRequest');
const HostelService = require('../models/HostelService');
const { createHostelServiceController } = require('./hostelServiceController');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { withTransaction, sendTransactionError } = require('../utils/transactions');
const { ACTIVE_SERVICE_REQUEST_STATUSES, SERVICE_REQUEST_STATUSES, validateRequestSubmission,
    validateRequestTransition, serviceError } = require('../utils/hostelServicesDomain');

const validId = (value) => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
const requireId = (value) => { if (!validId(value)) throw serviceError('A valid ID is required.'); return value; };
const inSession = (query, session) => query && typeof query.session === 'function' ? query.session(session) : query;
const safeRequest = (record) => {
    const row = typeof record.toObject === 'function' ? record.toObject() : record;
    return Object.fromEntries(['_id', 'studentId', 'serviceId', 'description', 'status', 'requestedAt', 'statusHistory', 'createdAt', 'updatedAt']
        .filter((key) => row[key] !== undefined).map((key) => [key, row[key]]));
};
const dateBoundary = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) throw serviceError('Dates must be UTC ISO timestamps.');
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) throw serviceError('Invalid date.');
    return date;
};

const createServiceRequestController = (deps = {}) => {
    const Request = deps.ServiceRequest || ServiceRequest;
    const Service = deps.HostelService || HostelService;
    const transact = deps.withTransaction || withTransaction;
    const activity = deps.logActivity || logActivity;
    const studentHostel = deps.studentHostel || createHostelServiceController(deps).studentHostel;
    const now = deps.now || (() => new Date());
    const audit = (action, record, user, session) => activity('Hostel service request ' + action, 'brand', {
        session, required: true, actor: user, action: 'service_request.' + action,
        resourceType: 'service_request', resourceId: record._id
    });
    const handle = (res, error, message) => error?.code === 11000
        ? res.status(409).json({ success: false, message: 'An active request already exists for this service.' })
        : sendTransactionError(res, error, message);

    const submit = async (req, res) => {
        if (denyUnlessRole(req, res, 'student')) return;
        try {
            const values = validateRequestSubmission(req.body);
            const record = await transact(async (session) => {
                const hostelId = await studentHostel(req.user, session, true);
                // Fence catalogue deactivation against submission in the same transaction.
                const service = await Service.findOneAndUpdate({ _id: values.serviceId, hostelId, availability: 'Available' },
                    { $inc: { requestFence: 1 } }, { new: true, session });
                if (!service) throw serviceError('This service is unavailable in your assigned Hostel.', 409);
                const at = now();
                const [created] = await Request.create([{ studentId: req.user.studentId, ...values, status: 'Pending', requestedAt: at,
                    statusHistory: [{ status: 'Pending', actorId: req.user._id, at }] }], { session });
                await audit('submit', created, req.user, session);
                return created;
            });
            return res.status(201).json({ success: true, data: safeRequest(record) });
        } catch (error) { return handle(res, error, 'Unable to submit the service request.'); }
    };
    const list = async (req, res) => {
        if (denyUnlessRole(req, res, 'student', 'admin', 'warden')) return;
        try {
            const q = req.query || {};
            if (Object.keys(q).some((key) => !['status', 'hostelId', 'serviceId', 'from', 'to', 'page', 'limit'].includes(key))) throw serviceError('Unsupported request filters.');
            const page = q.page === undefined ? 1 : Number(q.page), limit = q.limit === undefined ? 25 : Number(q.limit);
            if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100
                || !Number.isSafeInteger((page - 1) * limit)) throw serviceError('Invalid pagination.');
            const filter = {};
            if (req.user.role === 'student') {
                if (!validId(String(req.user.studentId || ''))) throw serviceError('A linked Student is required.', 409);
                filter.studentId = req.user.studentId;
                if (q.hostelId !== undefined) throw serviceError('Hostel filtering is restricted.', 403);
            } else if (q.hostelId !== undefined) {
                const serviceIds = await Service.find({ hostelId: requireId(q.hostelId) }).distinct('_id');
                filter.serviceId = { $in: serviceIds };
            }
            if (q.serviceId !== undefined) {
                const serviceId = requireId(q.serviceId);
                if (filter.serviceId && !filter.serviceId.$in.some((id) => String(id) === serviceId)) filter.serviceId = { $in: [] };
                else filter.serviceId = serviceId;
            }
            if (q.status !== undefined) {
                if (!SERVICE_REQUEST_STATUSES.includes(q.status)) throw serviceError('Invalid status.');
                filter.status = q.status;
            }
            if (q.from !== undefined || q.to !== undefined) {
                filter.requestedAt = {};
                if (q.from !== undefined) filter.requestedAt.$gte = dateBoundary(q.from);
                if (q.to !== undefined) filter.requestedAt.$lte = dateBoundary(q.to);
                if (filter.requestedAt.$gte > filter.requestedAt.$lte) throw serviceError('Invalid date range.');
            }
            const [rows, total] = await Promise.all([
                Request.find(filter).sort({ requestedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
                Request.countDocuments(filter)
            ]);
            return res.json({ success: true, data: rows.map(safeRequest), page, limit, total });
        } catch (error) { return handle(res, error, 'Unable to load service requests.'); }
    };
    const transition = async (req, res, target) => {
        if (denyUnlessRole(req, res, ...(target === 'Cancelled' ? ['student'] : ['admin', 'warden']))) return;
        try {
            const requestId = requireId(req.params.id);
            if (target === 'Cancelled' && !validId(String(req.user.studentId || ''))) throw serviceError('A linked Student is required.', 409);
            const record = await transact(async (session) => {
                const owner = target === 'Cancelled' ? { studentId: req.user.studentId } : {};
                const current = await inSession(Request.findOne({ _id: requestId, ...owner }), session);
                if (!current) throw serviceError('Service request not found.', 404);
                const reason = validateRequestTransition(current.status, target, req.body || {});
                if ((current.statusHistory || []).length >= 100) throw serviceError('Request history limit reached.', 409);
                const entry = { status: target, actorId: req.user._id, at: now(), ...(reason ? { reason } : {}) };
                const updated = await Request.findOneAndUpdate({ _id: requestId, ...owner, status: current.status,
                    'statusHistory.99': { $exists: false } }, { $set: { status: target }, $push: { statusHistory: entry } },
                { new: true, session, runValidators: true });
                if (!updated) throw serviceError('Request changed concurrently. Refresh and retry.', 409);
                await audit(target.toLowerCase().replace(/ /g, '_'), updated, req.user, session);
                return updated;
            });
            return res.json({ success: true, data: safeRequest(record) });
        } catch (error) { return handle(res, error, 'Unable to update the service request.'); }
    };
    return { submit, list, approve: (req, res) => transition(req, res, 'Approved'),
        reject: (req, res) => transition(req, res, 'Rejected'), cancel: (req, res) => transition(req, res, 'Cancelled'),
        start: (req, res) => transition(req, res, 'In Progress'), complete: (req, res) => transition(req, res, 'Completed') };
};

module.exports = { createServiceRequestController, safeRequest };
