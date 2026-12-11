const CheckInRecord = require('../models/CheckInRecord');
const MaintenanceTicket = require('../models/MaintenanceTicket');
const Student = require('../models/Student');
const Room = require('../models/Room');
const Bed = require('../models/Bed');
const Allotment = require('../models/Allotment');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const { allocateIdentifier } = require('../utils/identifiers');
const { isDateOnly, isObjectIdString } = require('../utils/schemaValidators');
const { allocateStudent, findRoomByNumber, releaseStudentAllotment, transferStudentAllotment } = require('../utils/allotments');

const staffOnly = (req, res) => denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff');

const getCheckInRecords = async (req, res) => {
    try {
        if (req.user?.role === 'student') {
            if (!req.user.studentId) return res.status(200).json({ success: true, count: 0, data: [] });
            const records = await CheckInRecord.find({ studentId: req.user.studentId }).sort({ createdAt: -1 }).limit(50);
            return res.status(200).json({ success: true, count: records.length, data: records });
        }
        if (denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff')) return;
        const records = await CheckInRecord.find().sort({ createdAt: -1 }).limit(50);
        res.status(200).json({ success: true, count: records.length, data: records });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the check-in request.' });
    }
};

const processCheckIn = async (req, res) => {
    if (staffOnly(req, res)) return;
    try {
        const { studentId, date, idDocument, roomNumber, bed, bedId, notes } = req.body || {};
        if (!studentId || !date || !idDocument || !roomNumber || (!bed && !bedId)) {
            return res.status(400).json({ success: false, message: 'Student, arrival date, ID document, room, and bed are required.' });
        }
        if (!isObjectIdString(studentId)) {
            return res.status(400).json({ success: false, message: 'A valid student ID is required.' });
        }
        if (!isDateOnly(date)) {
            return res.status(400).json({ success: false, message: 'Date must be a valid YYYY-MM-DD calendar date.' });
        }

        if (bedId !== undefined && !isObjectIdString(bedId)) return res.status(400).json({ success: false, message: 'A valid Bed ID is required.' });
        const { student, room, record, selectedBed } = await withTransaction(async (session) => {
            const student = await Student.findById(studentId).session(session);
            if (!student || student.isArchived) throw Object.assign(new Error('Student not found or archived.'), { status: 404 });
            const room = await findRoomByNumber(roomNumber, session);
            if (!room) throw Object.assign(new Error('Room not found.'), { status: 404 });
            const labelMatch = typeof bed === 'string' ? bed.trim().match(/^(?:Bed\s+)?([A-Za-z]+)$/i) : null;
            const label = labelMatch ? labelMatch[1].toUpperCase() : null;
            if (!bedId && !label) throw Object.assign(new Error('A valid canonical Bed is required.'), { status: 400 });
            const bedQuery = { roomId: room._id, archivedAt: null };
            if (bedId) bedQuery._id = bedId;
            else bedQuery.label = label;
            const selectedBed = await Bed.findOne(bedQuery).session(session);
            if (!selectedBed) throw Object.assign(new Error('Bed not found in the selected Room.'), { status: 400 });
            if (selectedBed.operationalState !== 'Available') throw Object.assign(new Error('Bed is not available for allocation.'), { status: 409 });
            const current = await Allotment.findOne({ studentId: student._id, status: 'active' }).session(session);
            if (!current && student.roomNumber) throw Object.assign(new Error('Student room assignment is inconsistent.'), { status: 409 });
            if (current?.assignmentResolution === 'legacy-unresolved') throw Object.assign(new Error('Resolve the legacy Room assignment before check-in.'), { status: 409 });
            let allotment;
            if (current && String(current.roomId) === String(room._id) && String(current.bedId) === String(selectedBed._id)) {
                if (current.assignmentResolution !== 'verified') throw Object.assign(new Error('Legacy room assignment must be resolved before check-in.'), { status: 409 });
                allotment = current;
            } else if (current) {
                ({ allotment } = await transferStudentAllotment({ studentId: student._id, roomId: room._id, bedId: selectedBed._id, actor: req.user, session }));
            } else {
                ({ allotment } = await allocateStudent({ studentId: student._id, roomId: room._id, bedId: selectedBed._id, actor: req.user, session }));
            }
            const freshStudent = await Student.findById(student._id).session(session);
            const freshRoom = await Room.findById(room._id).session(session);
            if (!freshStudent || !freshRoom) throw Object.assign(new Error('Allotment relationships are inconsistent.'), { status: 409 });
            const [record] = await CheckInRecord.create([{
                studentId: freshStudent._id,
                studentName: freshStudent.name,
                allotmentId: allotment._id,
                bedId: selectedBed._id,
                type: 'checkin',
                date,
                roomNumber: freshRoom.number,
                bed: String(bed || selectedBed.label).trim(),
                idDocument,
                notes: notes || ''
            }], { session });
            await logActivity('Student check-in recorded', 'brand', {
                session, required: true, actor: req.user, action: 'checkin.create',
                resourceType: 'checkin', resourceId: record._id
            });
            return { student: freshStudent, room: freshRoom, record, selectedBed };
        });

        res.status(201).json({
            success: true,
            message: `${student.name} checked in to room ${room.number}, bed ${bed || selectedBed.label}.`,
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
            if (!student || student.isArchived) throw Object.assign(new Error('Student not found or archived.'), { status: 404 });
            if (!student.roomNumber) throw Object.assign(new Error('Student does not have an assigned room.'), { status: 400 });

            const prevRoomNumber = student.roomNumber;
            const activeAllotment = await Allotment.findOne({ studentId: student._id, status: 'active' }).session(session);
            if (!activeAllotment) throw Object.assign(new Error('Student room assignment is inconsistent.'), { status: 409 });
            await releaseStudentAllotment({ studentId: student._id, actor: req.user, session, reason: 'Checkout.' });
            const released = await Allotment.findById(activeAllotment._id).session(session);
            const [record] = await CheckInRecord.create([{
                studentId: student._id,
                studentName: student.name,
                allotmentId: released._id,
                bedId: released.bedId || null,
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
