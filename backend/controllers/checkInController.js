const CheckInRecord = require('../models/CheckInRecord');
const MaintenanceTicket = require('../models/MaintenanceTicket');
const Room = require('../models/Room');
const Student = require('../models/Student');
const logActivity = require('../utils/logActivity');
const { claimRoomBed, releaseStudentFromCurrentRoom } = require('../utils/roomHelpers');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const { allocateIdentifier } = require('../utils/identifiers');
const { isDateOnly, isObjectIdString } = require('../utils/schemaValidators');

const staffOnly = (req, res) => denyUnlessRole(req, res, 'admin', 'staff');

const getCheckInRecords = async (req, res) => {
    try {
        if (req.user?.role === 'student') {
            if (!req.user.studentId) return res.status(200).json({ success: true, count: 0, data: [] });
            const records = await CheckInRecord.find({ studentId: req.user.studentId }).sort({ createdAt: -1 }).limit(50);
            return res.status(200).json({ success: true, count: records.length, data: records });
        }
        if (denyUnlessRole(req, res, 'admin', 'staff')) return;
        const records = await CheckInRecord.find().sort({ createdAt: -1 }).limit(50);
        res.status(200).json({ success: true, count: records.length, data: records });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the check-in request.' });
    }
};

const processCheckIn = async (req, res) => {
    if (staffOnly(req, res)) return;
    try {
        const { studentId, date, idDocument, roomNumber, bed, notes } = req.body || {};
        if (!studentId || !date || !idDocument || !roomNumber || !bed) {
            return res.status(400).json({ success: false, message: 'Student, arrival date, ID document, room, and bed are required.' });
        }
        if (!isObjectIdString(studentId)) {
            return res.status(400).json({ success: false, message: 'A valid student ID is required.' });
        }
        if (!isDateOnly(date)) {
            return res.status(400).json({ success: false, message: 'Date must be a valid YYYY-MM-DD calendar date.' });
        }

        const { student, room, record } = await withTransaction(async (session) => {
            const student = await Student.findById(studentId).session(session);
            if (!student) throw Object.assign(new Error('Student not found.'), { status: 404 });
            await releaseStudentFromCurrentRoom(student, { session, actor: req.user });
            const room = await claimRoomBed(roomNumber, student, { session, actor: req.user });
            if (!room) {
                const exists = await Room.exists({ number: roomNumber }).session(session);
                throw Object.assign(new Error(exists ? `Room ${roomNumber} has no available beds.` : 'Room not found.'), { status: exists ? 400 : 404 });
            }
            student.roomNumber = room.number;
            await student.save({ session });
            const [record] = await CheckInRecord.create([{
                studentId: student._id,
                studentName: student.name,
                type: 'checkin',
                date,
                roomNumber: room.number,
                bed,
                idDocument,
                notes: notes || ''
            }], { session });
            await logActivity('Student check-in recorded', 'brand', {
                session, required: true, actor: req.user, action: 'checkin.create',
                resourceType: 'checkin', resourceId: record._id
            });
            return { student, room, record };
        });

        res.status(201).json({
            success: true,
            message: `${student.name} checked in to room ${room.number}, bed ${bed}.`,
            data: record
        });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the check-in request.');
    }
};

const processCheckOut = async (req, res) => {
    if (staffOnly(req, res)) return;
    try {
        const { studentId, date, keysReturned, condition, notes } = req.body || {};
        if (!studentId || !date) {
            return res.status(400).json({ success: false, message: 'Student and departure date are required.' });
        }
        if (!isObjectIdString(studentId)) {
            return res.status(400).json({ success: false, message: 'A valid student ID is required.' });
        }
        if (!isDateOnly(date)) {
            return res.status(400).json({ success: false, message: 'Date must be a valid YYYY-MM-DD calendar date.' });
        }
        if (keysReturned !== true) {
            return res.status(400).json({ success: false, message: 'Confirm keys and access card were returned.' });
        }

        const { student, prevRoomNumber, record } = await withTransaction(async (session) => {
            const student = await Student.findById(studentId).session(session);
            if (!student) throw Object.assign(new Error('Student not found.'), { status: 404 });
            if (!student.roomNumber) throw Object.assign(new Error('Student does not have an assigned room.'), { status: 400 });

            const prevRoomNumber = student.roomNumber;
            await releaseStudentFromCurrentRoom(student, { session, actor: req.user });
            student.roomNumber = null;
            await student.save({ session });
            const [record] = await CheckInRecord.create([{
                studentId: student._id,
                studentName: student.name,
                type: 'checkout',
                date,
                roomNumber: prevRoomNumber,
                keysReturned: true,
                condition: condition || 'None',
                notes: notes || ''
            }], { session });

            if (condition === 'Damage to report') {
                const ticketId = await allocateIdentifier('maintenance', { session });
                await MaintenanceTicket.create([{
                    ticketId,
                    room: prevRoomNumber,
                    studentId: student._id,
                    issue: notes ? `Check-out damage report: ${notes}` : `Damage reported during check-out of ${student.name}`,
                    priority: 'High',
                    date,
                    status: 'Open'
                }], { session });
                await logActivity('Maintenance request created during check-out', 'amber', {
                    session, required: true, actor: req.user, action: 'maintenance.create_from_checkout',
                    resourceType: 'maintenance', resourceId: ticketId
                });
            }
            await logActivity('Student check-out recorded', 'slate', {
                session, required: true, actor: req.user, action: 'checkout.create',
                resourceType: 'checkin', resourceId: record._id
            });
            return { student, prevRoomNumber, record };
        });

        res.status(201).json({
            success: true,
            message: `${student.name} checked out from room ${prevRoomNumber}.`,
            data: record
        });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the check-in request.');
    }
};

module.exports = {
    getCheckInRecords,
    processCheckIn,
    processCheckOut
};
