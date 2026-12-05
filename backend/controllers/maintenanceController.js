const MaintenanceTicket = require('../models/MaintenanceTicket');
const Student = require('../models/Student');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const { allocateIdentifier } = require('../utils/identifiers');

const getTickets = async (req, res) => {
    try {
        if (req.user?.role === 'student') {
            if (!req.user.studentId) return res.status(200).json({ success: true, count: 0, data: [] });
            const tickets = await MaintenanceTicket.find({ studentId: req.user.studentId }).sort({ createdAt: -1 });
            return res.status(200).json({ success: true, count: tickets.length, data: tickets });
        }
        if (denyUnlessRole(req, res, 'admin', 'staff')) return;
        const tickets = await MaintenanceTicket.find().sort({ createdAt: -1 });
        res.status(200).json({ success: true, count: tickets.length, data: tickets });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the maintenance request.' });
    }
};

const createTicket = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'staff', 'student')) return;
    try {
        if (req.user.role === 'student' && (
            Object.prototype.hasOwnProperty.call(req.body, 'priority')
            || Object.prototype.hasOwnProperty.call(req.body, 'status')
        )) {
            return res.status(400).json({
                success: false,
                message: 'Students cannot set maintenance priority or status.'
            });
        }
        const { room, issue, priority = 'Medium', date, notes = '' } = req.body;
        if (!room || !issue) {
            return res.status(400).json({ success: false, message: 'Room/area and issue description are required.' });
        }
        if (req.user.role === 'student' && !req.user.studentId) {
            return res.status(403).json({ success: false, message: 'A linked student account is required to submit a maintenance request.' });
        }
        if (req.user.role === 'student' && !await Student.exists({ _id: req.user.studentId })) {
            return res.status(403).json({ success: false, message: 'A linked student account is required to submit a maintenance request.' });
        }
        const ticketId = await allocateIdentifier('maintenance');
        const ticket = await MaintenanceTicket.create({
            ticketId,
            room,
            ...(req.user?.role === 'student' && req.user.studentId ? { studentId: req.user.studentId } : {}),
            issue,
            priority,
            date: date || new Date().toISOString().slice(0, 10),
            status: 'Open',
            notes
        });

        await logActivity('Maintenance request submitted', 'amber', {
            actor: req.user, action: 'maintenance.create', resourceType: 'maintenance', resourceId: ticket._id
        });

        res.status(201).json({ success: true, data: ticket });
    } catch (error) {
        if (error.status === 503) return res.status(503).json({ success: false, message: 'Maintenance identifiers are unavailable. Contact the system administrator.' });
        res.status(400).json({ success: false, message: 'Unable to process the maintenance request.' });
    }
};

const updateTicket = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'staff')) return;
    try {
        const { room, issue, priority, status, notes } = req.body;
        const ticket = await MaintenanceTicket.findByIdAndUpdate(
            req.params.id,
            { room, issue, priority, status, notes },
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
            if (!updated) throw Object.assign(new Error('Pending maintenance request not found.'), { status: 404 });
            await logActivity('Maintenance request cancelled by its student', 'slate', {
                session, required: true, actor: req.user, action: 'maintenance.cancel',
                resourceType: 'maintenance', resourceId: updated._id
            });
            return updated;
        });
        return res.status(200).json({ success: true, data: ticket });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the maintenance request.');
    }
};

module.exports = {
    getTickets,
    createTicket,
    updateTicket,
    cancelOwnTicket
};
