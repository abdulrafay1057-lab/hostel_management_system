const MaintenanceTicket = require('../models/MaintenanceTicket');
const Student = require('../models/Student');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { isTransactionUnavailable, sendTransactionError, withTransaction } = require('../utils/transactions');
const { allocateIdentifier } = require('../utils/identifiers');
const { isDateOnly, isObjectIdString } = require('../utils/schemaValidators');
const { todayInCampusTimeZone } = require('../utils/campusDate');

const PRIORITIES = ['High', 'Medium', 'Low'];
const STATUSES = ['Open', 'In progress', 'Resolved', 'Cancelled'];
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const isNonBlankString = (value) => typeof value === 'string' && value.trim().length > 0;

const invalidFields = (res) => res.status(400).json({
    success: false,
    message: 'Invalid maintenance request fields.'
});

const getTickets = async (req, res) => {
    try {
        if (req.user?.role === 'student') {
            if (!req.user.studentId) return res.status(200).json({ success: true, count: 0, data: [] });
            const tickets = await MaintenanceTicket.find({ studentId: req.user.studentId }).sort({ createdAt: -1 });
            return res.status(200).json({ success: true, count: tickets.length, data: tickets });
        }
        if (denyUnlessRole(req, res, 'admin', 'warden', 'office_staff', 'staff')) return;
        const tickets = await MaintenanceTicket.find().sort({ createdAt: -1 });
        res.status(200).json({ success: true, count: tickets.length, data: tickets });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the maintenance request.' });
    }
};

const createTicket = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden', 'office_staff', 'staff', 'student')) return;
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
    if (!body) return invalidFields(res);

    if (req.user.role === 'student' && (hasOwn(body, 'priority') || hasOwn(body, 'status'))) {
        return res.status(400).json({
            success: false,
            message: 'Students cannot set maintenance priority or status.'
        });
    }

    const { room, issue } = body;
    const priority = hasOwn(body, 'priority') ? body.priority : 'Medium';
    const hasDate = hasOwn(body, 'date');
    const date = hasDate ? body.date : todayInCampusTimeZone();
    const notes = hasOwn(body, 'notes') ? body.notes : '';

    if (!isNonBlankString(room) || !isNonBlankString(issue)
        || !isDateOnly(date)
        || !PRIORITIES.includes(priority)
        || typeof notes !== 'string') {
        return invalidFields(res);
    }

    if (req.user.role === 'student' && !req.user.studentId) {
        return res.status(403).json({ success: false, message: 'A linked student account is required to submit a maintenance request.' });
    }

    try {
        if (req.user.role === 'student' && !await Student.exists({ _id: req.user.studentId })) {
            return res.status(403).json({ success: false, message: 'A linked student account is required to submit a maintenance request.' });
        }
        const ticketId = await allocateIdentifier('maintenance');
        const ticket = await MaintenanceTicket.create({
            ticketId,
            room: room.trim(),
            ...(req.user?.role === 'student' && req.user.studentId ? { studentId: req.user.studentId } : {}),
            issue: issue.trim(),
            priority,
            date,
            status: 'Open',
            notes: notes.trim()
        });

        await logActivity('Maintenance request submitted', 'amber', {
            actor: req.user, action: 'maintenance.create', resourceType: 'maintenance', resourceId: ticket._id
        });

        res.status(201).json({ success: true, data: ticket });
    } catch (error) {
        if (error?.code === 'IDENTIFIER_COUNTER_UNAVAILABLE') {
            return res.status(503).json({ success: false, message: 'Maintenance identifiers are unavailable. Contact the system administrator.' });
        }
        res.status(500).json({ success: false, message: 'Unable to process the maintenance request.' });
    }
};

const updateTicket = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden', 'office_staff', 'staff')) return;
    if (!isObjectIdString(req.params.id)) {
        return res.status(400).json({ success: false, message: 'Invalid maintenance request ID.' });
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
    if (!body) return invalidFields(res);

    const updates = {};
    for (const field of ['room', 'issue', 'priority', 'status', 'notes']) {
        if (!hasOwn(body, field)) continue;
        const value = body[field];
        if (field === 'room' || field === 'issue') {
            if (!isNonBlankString(value)) return invalidFields(res);
            updates[field] = value.trim();
        } else if (field === 'notes') {
            if (typeof value !== 'string') return invalidFields(res);
            updates.notes = value.trim();
        } else if (field === 'priority') {
            if (typeof value !== 'string' || !PRIORITIES.includes(value)) return invalidFields(res);
            updates.priority = value;
        } else {
            if (typeof value !== 'string' || !STATUSES.includes(value)) return invalidFields(res);
            updates.status = value;
        }
    }

    try {
        const ticket = await MaintenanceTicket.findByIdAndUpdate(
            req.params.id,
            updates,
            { new: true, runValidators: true }
        );
        if (!ticket) {
            return res.status(404).json({ success: false, message: 'Maintenance request not found.' });
        }

        await logActivity('Maintenance request updated', ticket.status === 'Resolved' ? 'green' : 'amber', {
            actor: req.user, action: 'maintenance.update', resourceType: 'maintenance', resourceId: ticket._id
        });

        res.status(200).json({ success: true, data: ticket });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the maintenance request.' });
    }
};

const cancelOwnTicket = async (req, res) => {
    if (denyUnlessRole(req, res, 'student')) return;
    if (!isObjectIdString(req.params.id)) {
        return res.status(400).json({ success: false, message: 'Invalid maintenance request ID.' });
    }
    if (!req.user.studentId) {
        return res.status(404).json({ success: false, message: 'Maintenance request not found.' });
    }
    try {
        const ticket = await withTransaction(async (session) => {
            const updated = await MaintenanceTicket.findOneAndUpdate(
                { _id: req.params.id, studentId: req.user.studentId, status: 'Open' },
                { $set: { status: 'Cancelled' } },
                { new: true, runValidators: true, session }
            );
            if (!updated) {
                throw Object.assign(new Error('Maintenance request not found.'), {
                    code: 'MAINTENANCE_REQUEST_NOT_FOUND',
                    status: 404
                });
            }
            await logActivity('Maintenance request cancelled by its student', 'slate', {
                session, required: true, actor: req.user, action: 'maintenance.cancel',
                resourceType: 'maintenance', resourceId: updated._id
            });
            return updated;
        });
        return res.status(200).json({ success: true, data: ticket });
    } catch (error) {
        if (error?.code === 'MAINTENANCE_REQUEST_NOT_FOUND' || isTransactionUnavailable(error)) {
            return sendTransactionError(res, error, 'Unable to process the maintenance request.');
        }
        return res.status(500).json({ success: false, message: 'Unable to process the maintenance request.' });
    }
};

module.exports = {
    getTickets,
    createTicket,
    updateTicket,
    cancelOwnTicket
};
