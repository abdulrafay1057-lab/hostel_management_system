const mongoose = require('mongoose');
const Hostel = require('../models/Hostel');
const Room = require('../models/Room');
const Allotment = require('../models/Allotment');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const logActivity = require('../utils/logActivity');
const { assertCanonicalId } = require('../utils/allotments');

const canOperateHostels = (role) => ['admin', 'warden'].includes(role);

const getHostels = async (req, res) => {
    try {
        if (req.user?.role === 'student') {
            if (!req.user.studentId) return res.json({ success: true, count: 0, data: [] });
            const allotment = await Allotment.findOne({ studentId: req.user.studentId, status: 'active' }).lean();
            if (!allotment) return res.json({ success: true, count: 0, data: [] });
            const room = await Room.findById(allotment.roomId).select('hostelId').lean();
            const hostel = room ? await Hostel.findById(room.hostelId).lean() : null;
            return res.json({ success: true, count: hostel ? 1 : 0, data: hostel ? [hostel] : [] });
        }
        if (denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff')) return;
        const records = await Hostel.find({ archivedAt: null }).sort({ name: 1 }).lean();
        return res.json({ success: true, count: records.length, data: records });
    } catch {
        return res.status(500).json({ success: false, message: 'Unable to process the Hostel request.' });
    }
};

const createHostel = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden')) return;
    try {
        const { code, name, address = '' } = req.body || {};
        if (typeof code !== 'string' || !code.trim() || typeof name !== 'string' || !name.trim()) {
            return res.status(400).json({ success: false, message: 'Hostel code and name are required.' });
        }
        const hostel = await withTransaction(async (session) => {
            const created = await Hostel.create([{ code: code.trim().toUpperCase(), name: name.trim(), address }], { session });
            await logActivity('Hostel created', 'brand', { session, required: true, actor: req.user, action: 'hostel.create', resourceType: 'hostel', resourceId: created[0]._id });
            return created[0];
        });
        return res.status(201).json({ success: true, data: hostel });
    } catch (error) {
        if (error.code === 11000) return res.status(409).json({ success: false, message: 'A Hostel with that code already exists.' });
        if (error instanceof mongoose.Error.ValidationError) return res.status(400).json({ success: false, message: 'Hostel details are invalid.' });
        return sendTransactionError(res, error, 'Unable to process the Hostel request.');
    }
};

const getHostel = async (req, res) => {
    try {
        assertCanonicalId(req.params.hostelId, 'Hostel');
        const hostel = await Hostel.findById(req.params.hostelId).lean();
        if (!hostel || hostel.archivedAt) return res.status(404).json({ success: false, message: 'Hostel not found.' });
        if (req.user?.role === 'student') {
            const allotment = await Allotment.findOne({ studentId: req.user.studentId, status: 'active', assignmentResolution: 'verified' }).lean();
            const room = allotment ? await Room.findById(allotment.roomId).select('hostelId').lean() : null;
            if (!room || String(room.hostelId) !== String(hostel._id)) return res.status(404).json({ success: false, message: 'Hostel not found.' });
        } else if (denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff')) return;
        return res.json({ success: true, data: hostel });
    } catch (error) {
        if (error.status === 400) return res.status(400).json({ success: false, message: error.message });
        return res.status(500).json({ success: false, message: 'Unable to process the Hostel request.' });
    }
};

const updateHostel = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden')) return;
    try {
        assertCanonicalId(req.params.hostelId, 'Hostel');
        const allowed = ['name', 'address', 'status'];
        const updates = req.body || {};
        if (Object.keys(updates).length === 0 || Object.keys(updates).some((key) => !allowed.includes(key))) {
            return res.status(400).json({ success: false, message: 'Only Hostel name, address, and status may be updated.' });
        }
        const hostel = await withTransaction(async (session) => {
            const current = await Hostel.findById(req.params.hostelId).session(session);
            if (!current || current.archivedAt) throw Object.assign(new Error('Hostel not found.'), { status: 404 });
            if (updates.status && !['Active', 'Inactive'].includes(updates.status)) throw Object.assign(new Error('Invalid Hostel status.'), { status: 400 });
            Object.assign(current, updates);
            await current.save({ session, runValidators: true });
            await logActivity('Hostel updated', 'brand', { session, required: true, actor: req.user, action: 'hostel.update', resourceType: 'hostel', resourceId: current._id });
            return current;
        });
        return res.json({ success: true, data: hostel });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the Hostel request.');
    }
};

const archiveHostel = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden')) return;
    try {
        assertCanonicalId(req.params.hostelId, 'Hostel');
        const hostel = await withTransaction(async (session) => {
            const current = await Hostel.findById(req.params.hostelId).session(session);
            if (!current || current.archivedAt) throw Object.assign(new Error('Hostel not found.'), { status: 404 });
            const room = await Room.exists({ hostelId: current._id, archivedAt: null }).session(session);
            const roomIds = await Room.find({ hostelId: current._id }).distinct('_id').session(session);
            const allotment = await Allotment.exists({ roomId: { $in: roomIds }, status: 'active' }).session(session);
            if (room || allotment) throw Object.assign(new Error('Archive all Rooms and release active allotments before archiving the Hostel.'), { status: 409 });
            current.archivedAt = new Date();
            current.status = 'Archived';
            await current.save({ session });
            await logActivity('Hostel archived', 'slate', { session, required: true, actor: req.user, action: 'hostel.archive', resourceType: 'hostel', resourceId: current._id });
            return current;
        });
        return res.json({ success: true, data: hostel });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the Hostel request.');
    }
};

module.exports = { archiveHostel, createHostel, getHostel, getHostels, updateHostel };
