const Room = require('../models/Room');
const Student = require('../models/Student');
const Hostel = require('../models/Hostel');
const Bed = require('../models/Bed');
const Allotment = require('../models/Allotment');
const mongoose = require('mongoose');
const logActivity = require('../utils/logActivity');
const { blockRoomBed, claimRoomBed, computeRoomStatus, releaseStudentFromCurrentRoom, releaseUnavailableBed } = require('../utils/roomHelpers');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const { allocateByRoomNumber, archiveRoom: archiveCanonicalRoom, createRoomWithBeds, DEFAULT_HOSTEL_CODE, findRoomByNumber, setBedMaintenance } = require('../utils/allotments');
const { generateBedLabels } = require('../utils/bedLabels');

const getRooms = async (req, res) => {
    try {
        if (req.user?.role === 'student') {
            if (!req.user.studentId) return res.status(200).json({ success: true, count: 0, data: [] });
            const allotment = await Allotment.findOne({ studentId: req.user.studentId, status: 'active' });
            if (!allotment) return res.status(200).json({ success: true, count: 0, data: [] });
            const room = await Room.findById(allotment.roomId);
            if (!room) return res.status(200).json({ success: true, count: 0, data: [] });
            const data = room.toObject ? room.toObject() : { ...room };
            delete data.occupants;
            const bed = allotment.bedId ? await Bed.findById(allotment.bedId).select('_id label operationalState') : null;
            data.assignmentResolution = allotment.assignmentResolution;
            data.assignedBed = bed ? { _id: bed._id, label: bed.label, state: 'Occupied' } : null;
            return res.status(200).json({ success: true, count: 1, data: [data] });
        }
        if (denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff')) return;
        const filter = {};
        if (req.query.hostelId) filter.hostelId = req.query.hostelId;
        if (req.query.includeArchived !== 'true') filter.archivedAt = null;
        const rooms = await Room.find(filter).sort({ hostelId: 1, number: 1 });
        res.status(200).json({ success: true, count: rooms.length, data: rooms });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the room request.' });
    }
};

const createRoom = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden')) return;
    try {
        const protectedFields = ['occupied', 'unavailable', 'occupants', 'allocationVersion', 'archivedAt'];
        if (protectedFields.some((field) => Object.prototype.hasOwnProperty.call(req.body || {}, field))) {
            return res.status(400).json({ success: false, message: 'Room occupancy fields are managed by room operations and cannot be supplied when creating a room.' });
        }
        const { number, type, floor, capacity } = req.body;
        const saved = await withTransaction(async (session) => {
            let hostel;
            if (req.body?.hostelId) hostel = await Hostel.findOne({ _id: req.body.hostelId, status: 'Active', archivedAt: null }).session(session);
            else hostel = await Hostel.findOne({ code: DEFAULT_HOSTEL_CODE, status: 'Active', archivedAt: null }).session(session);
            if (!hostel) throw Object.assign(new Error('Active Hostel not found.'), { status: 404 });
            if (!Number.isSafeInteger(capacity) || capacity < 1) throw Object.assign(new Error('Room capacity must be a positive whole number.'), { status: 400 });
            const labels = req.body?.bedLabels ?? generateBedLabels(capacity);
            const result = await createRoomWithBeds({ hostelId: hostel._id, roomData: { number, type, floor, capacity }, labels, actor: req.user, session });
            return result.room;
        });
        res.status(201).json({ success: true, data: saved });
    } catch (error) {
        if (error.code === 11000) return res.status(409).json({ success: false, message: 'Room number or Bed label already exists in this Hostel or Room.' });
        if (error instanceof mongoose.Error.ValidationError) {
            return res.status(400).json({ success: false, message: 'Room details are invalid.' });
        }
        return sendTransactionError(res, error, 'Unable to process the room request.');
    }
};

const assignStudentToRoom = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff')) return;
    try {
        const { number } = req.params;
        const studentId = req.body?.studentId;
        if (typeof studentId !== 'string' || !/^[a-f\d]{24}$/i.test(studentId) || !mongoose.Types.ObjectId.isValid(studentId)) {
            return res.status(400).json({ success: false, message: 'A valid student ID is required.' });
        }
        const result = await withTransaction(async (session) => {
            const current = await Student.findById(studentId).session(session);
            if (!current || current.isArchived) throw Object.assign(new Error('Student not found or archived.'), { status: 404 });
            if (current.roomNumber === number) throw Object.assign(new Error(`Student is already assigned to room ${number}.`), { status: 400 });
            const resolvedRoom = await findRoomByNumber(number, session);
            if (!resolvedRoom) throw Object.assign(new Error('Room not found.'), { status: 404 });
            if (current.roomNumber) {
                const currentAllotment = await Allotment.findOne({ studentId: current._id, status: 'active' }).session(session);
                if (currentAllotment) {
                    const { releaseStudentAllotment } = require('../utils/allotments');
                    await releaseStudentAllotment({ studentId: current._id, actor: req.user, session, reason: 'Reassigned to another Room.' });
                } else {
                    throw Object.assign(new Error('Student room assignment is inconsistent.'), { status: 409 });
                }
            }
            return allocateByRoomNumber({ studentId, roomNumber: number, actor: req.user, session });
        });

        res.status(200).json({
            success: true,
            message: `${result.student.name} assigned to room ${result.room.number}.`,
            data: result.room
        });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the room request.');
    }
};

const blockBed = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden')) return;
    try {
        const room = await withTransaction(async (session) => {
            const room = await findRoomByNumber(req.params.number, session);
            if (!room) throw Object.assign(new Error('Room not found.'), { status: 404 });
            const bed = await Bed.findOne({ roomId: room._id, operationalState: 'Available', archivedAt: null }).sort({ label: 1 }).session(session);
            if (!bed) throw Object.assign(new Error('No available Bed to place in Maintenance.'), { status: 409 });
            await setBedMaintenance({ bedId: bed._id, maintenance: true, actor: req.user, session, compatibilityAction: true });
            return Room.findById(room._id).session(session);
        });
        res.status(200).json({
            success: true,
            message: `One bed in room ${room.number} marked unavailable.`,
            data: room
        });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the room request.');
    }
};

const releaseBed = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden')) return;
    try {
        const room = await withTransaction(async (session) => {
            const room = await findRoomByNumber(req.params.number, session);
            if (!room) throw Object.assign(new Error('Room not found.'), { status: 404 });
            const bed = await Bed.findOne({ roomId: room._id, operationalState: 'Maintenance', archivedAt: null }).sort({ label: 1 }).session(session);
            if (!bed) throw Object.assign(new Error('No Bed in Maintenance was found.'), { status: 400 });
            await setBedMaintenance({ bedId: bed._id, maintenance: false, actor: req.user, session, compatibilityAction: true });
            return Room.findById(room._id).session(session);
        });
        res.status(200).json({
            success: true,
            message: `One bed in room ${room.number} released.`,
            data: room
        });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the room request.');
    }
};

const listHostelRooms = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff')) return;
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.hostelId)) return res.status(400).json({ success: false, message: 'A valid Hostel ID is required.' });
        const rooms = await Room.find({ hostelId: req.params.hostelId, archivedAt: null }).sort({ number: 1 }).lean();
        return res.json({ success: true, count: rooms.length, data: rooms });
    } catch {
        return res.status(500).json({ success: false, message: 'Unable to process the room request.' });
    }
};

const updateRoom = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden')) return;
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.roomId)) return res.status(400).json({ success: false, message: 'A valid Room ID is required.' });
        const allowed = ['number', 'type', 'floor'];
        if (!req.body || !Object.keys(req.body).length || Object.keys(req.body).some((key) => !allowed.includes(key))) {
            return res.status(400).json({ success: false, message: 'Only Room number, type, and floor may be updated. Capacity changes require a separate inventory operation.' });
        }
        const room = await withTransaction(async (session) => {
            const current = await Room.findById(req.params.roomId).session(session);
            if (!current || current.archivedAt) throw Object.assign(new Error('Room not found.'), { status: 404 });
            const allotment = await Allotment.exists({ roomId: current._id, status: 'active' }).session(session);
            if (req.body.number && req.body.number !== current.number && allotment) throw Object.assign(new Error('A Room with active allotments cannot be renamed.'), { status: 409 });
            Object.assign(current, req.body);
            await current.save({ session, runValidators: true });
            await logActivity('Room details updated', 'brand', { session, required: true, actor: req.user, action: 'room.update', resourceType: 'room', resourceId: current._id });
            return current;
        });
        return res.json({ success: true, data: room });
    } catch (error) {
        if (error.code === 11000) return res.status(409).json({ success: false, message: 'Room number already exists in this Hostel.' });
        return sendTransactionError(res, error, 'Unable to process the room request.');
    }
};

const archiveRoom = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden')) return;
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.roomId)) return res.status(400).json({ success: false, message: 'A valid Room ID is required.' });
        const room = await withTransaction((session) => archiveCanonicalRoom({ roomId: req.params.roomId, actor: req.user, session }));
        return res.json({ success: true, data: room });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the room request.');
    }
};

module.exports = {
    getRooms,
    createRoom,
    assignStudentToRoom,
    blockBed,
    releaseBed,
    listHostelRooms,
    updateRoom,
    archiveRoom
};
