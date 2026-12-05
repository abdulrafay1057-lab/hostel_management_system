const Room = require('../models/Room');
const Student = require('../models/Student');
const mongoose = require('mongoose');
const logActivity = require('../utils/logActivity');
const { blockRoomBed, claimRoomBed, computeRoomStatus, releaseStudentFromCurrentRoom, releaseUnavailableBed } = require('../utils/roomHelpers');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');

const getRooms = async (req, res) => {
    try {
        if (req.user?.role === 'student') {
            if (!req.user.studentId) return res.status(200).json({ success: true, count: 0, data: [] });
            const student = await Student.findById(req.user.studentId).select('_id roomNumber');
            if (!student?.roomNumber) return res.status(200).json({ success: true, count: 0, data: [] });
            const room = await Room.findOne({ number: student.roomNumber });
            if (!room) return res.status(200).json({ success: true, count: 0, data: [] });
            const data = room.toObject ? room.toObject() : { ...room };
            delete data.occupants;
            return res.status(200).json({ success: true, count: 1, data: [data] });
        }
        if (denyUnlessRole(req, res, 'admin', 'staff')) return;
        const rooms = await Room.find().sort({ number: 1 });
        res.status(200).json({ success: true, count: rooms.length, data: rooms });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the room request.' });
    }
};

const createRoom = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'staff')) return;
    try {
        const protectedFields = ['occupied', 'unavailable', 'occupants'];
        if (protectedFields.some((field) => Object.prototype.hasOwnProperty.call(req.body || {}, field))) {
            return res.status(400).json({ success: false, message: 'Room occupancy fields are managed by room operations and cannot be supplied when creating a room.' });
        }
        const { number, type, floor, capacity } = req.body;
        const saved = await withTransaction(async (session) => {
            const room = new Room({ number, type, floor, capacity, occupied: 0, unavailable: 0, occupants: [] });
            room.status = computeRoomStatus(room);
            await room.save({ session });
            await logActivity('Room created', 'brand', { session, required: true, actor: req.user, action: 'room.create', resourceType: 'room', resourceId: room._id });
            return room;
        });
        res.status(201).json({ success: true, data: saved });
    } catch (error) {
        if (error.code === 11000) return res.status(400).json({ success: false, message: 'Unable to process the room request.' });
        if (error instanceof mongoose.Error.ValidationError) {
            return res.status(400).json({ success: false, message: 'Room details are invalid.' });
        }
        return sendTransactionError(res, error, 'Unable to process the room request.');
    }
};

const assignStudentToRoom = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'staff')) return;
    try {
        const { number } = req.params;
        const studentId = req.body?.studentId;
        if (typeof studentId !== 'string' || !/^[a-f\d]{24}$/i.test(studentId) || !mongoose.Types.ObjectId.isValid(studentId)) {
            return res.status(400).json({ success: false, message: 'A valid student ID is required.' });
        }
        const result = await withTransaction(async (session) => {
            const student = await Student.findById(studentId).session(session);
            if (!student) throw Object.assign(new Error('Student not found.'), { status: 404 });
            const target = await Room.findOne({ number }).session(session);
            if (!target) throw Object.assign(new Error('Room not found.'), { status: 404 });
            if (student.roomNumber === number) {
                throw Object.assign(new Error(`Student is already assigned to room ${number}.`), { status: 400 });
            }

            await releaseStudentFromCurrentRoom(student, { session, actor: req.user });
            const room = await claimRoomBed(number, student, { session, actor: req.user });
            if (!room) throw Object.assign(new Error(`Room ${number} has no available beds.`), { status: 400 });
            student.roomNumber = room.number;
            await student.save({ session });
            return { room, student };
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
    if (denyUnlessRole(req, res, 'admin', 'staff')) return;
    try {
        const room = await withTransaction(async (session) => {
            const updated = await blockRoomBed(req.params.number, { session });
            if (!updated) {
                const exists = await Room.exists({ number: req.params.number }).session(session);
                throw Object.assign(new Error(exists ? 'No available bed to mark unavailable.' : 'Room not found.'), { status: exists ? 400 : 404 });
            }
            await logActivity('Room capacity reduced by one unavailable bed', 'amber', { session, required: true, actor: req.user, action: 'room.bed_block', resourceType: 'room', resourceId: updated._id });
            return updated;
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
    if (denyUnlessRole(req, res, 'admin', 'staff')) return;
    try {
        const room = await withTransaction(async (session) => {
            const updated = await releaseUnavailableBed(req.params.number, { session });
            if (!updated) {
                const exists = await Room.exists({ number: req.params.number }).session(session);
                throw Object.assign(new Error(exists ? 'No unavailable beds to release.' : 'Room not found.'), { status: exists ? 400 : 404 });
            }
            await logActivity('Room capacity restored by one released bed', 'green', { session, required: true, actor: req.user, action: 'room.bed_release', resourceType: 'room', resourceId: updated._id });
            return updated;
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

module.exports = {
    getRooms,
    createRoom,
    assignStudentToRoom,
    blockBed,
    releaseBed
};
