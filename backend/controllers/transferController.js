'use strict';

const mongoose = require('mongoose');
const TransferRequest = require('../models/TransferRequest');
const Allotment = require('../models/Allotment');
const Student = require('../models/Student');
const Bed = require('../models/Bed');
const Room = require('../models/Room');
const Hostel = require('../models/Hostel');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const { transferStudentAllotment } = require('../utils/allotments');
const { buildTransferTransition, validateTransferSubmission } = require('../utils/transferLifecycle');

const STUDENT = ['student'];
const OPERATIONS = ['admin', 'warden', 'office_staff'];
const DECIDERS = ['admin', 'warden'];
const ID_PATTERN = /^[a-f\d]{24}$/i;
const fail = (message, status) => Object.assign(new Error(message), { status });

const assertId = (value, label) => {
    if (typeof value !== 'string' || !ID_PATTERN.test(value) || !mongoose.Types.ObjectId.isValid(value)) {
        throw fail(`A valid ${label} ID is required.`, 400);
    }
};

const normalizeError = (res, error) => {
    if (error?.code === 11000) {
        return res.status(409).json({ success: false, message: 'A pending request or active housing assignment conflicts with this operation.' });
    }
    return sendTransactionError(res, error, 'Unable to process the transfer request.');
};

const safeRequest = (record) => ({
    _id: record._id,
    studentId: record.studentId,
    sourceAllotmentId: record.sourceAllotmentId,
    destinationBedId: record.destinationBedId,
    status: record.status,
    decidedBy: record.decidedBy || null,
    decidedAt: record.decidedAt || null,
    decisionReason: record.decisionReason || null,
    cancelledBy: record.cancelledBy || null,
    cancelledAt: record.cancelledAt || null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
});

const isQuery = (value) => value && typeof value.session === 'function';
const inSession = (query, session) => isQuery(query) ? query.session(session) : query;

const createTransferController = (dependencies = {}) => {
    const Request = dependencies.TransferRequest || TransferRequest;
    const AllotmentModel = dependencies.Allotment || Allotment;
    const StudentModel = dependencies.Student || Student;
    const BedModel = dependencies.Bed || Bed;
    const RoomModel = dependencies.Room || Room;
    const HostelModel = dependencies.Hostel || Hostel;
    const activity = dependencies.logActivity || logActivity;
    const transact = dependencies.withTransaction || withTransaction;
    const transfer = dependencies.transferStudentAllotment || transferStudentAllotment;
    const now = dependencies.now || (() => new Date());

    const eligibleDestination = async (bedId, sourceAllotment, session) => {
        if (String(bedId) === String(sourceAllotment.bedId)) throw fail('The destination Bed must differ from the current Bed.', 400);
        const bed = await inSession(BedModel.findOne({
            _id: bedId, operationalState: 'Available', archivedAt: null
        }), session);
        if (!bed) throw fail('The destination Bed is unavailable.', 409);
        const room = await inSession(RoomModel.findOne({ _id: bed.roomId, archivedAt: null }), session);
        if (!room || room.status === 'Archived') throw fail('The destination Room is unavailable.', 409);
        const hostel = await inSession(HostelModel.findOne({ _id: room.hostelId, status: 'Active', archivedAt: null }), session);
        if (!hostel) throw fail('The destination Hostel is unavailable.', 409);
        const currentOccupied = Number(room.occupied || 0);
        const currentUnavailable = Number(room.unavailable || 0);
        const currentCapacity = Number(room.capacity);
        if (!Number.isSafeInteger(currentOccupied) || !Number.isSafeInteger(currentUnavailable)
            || !Number.isSafeInteger(currentCapacity) || currentCapacity < 1) {
            throw fail('The destination Room inventory is inconsistent.', 409);
        }
        const projectedOccupancy = currentOccupied + currentUnavailable
            - (String(room._id) === String(sourceAllotment.roomId) ? 1 : 0);
        if (projectedOccupancy >= currentCapacity) {
            throw fail('The destination Room has no allocatable capacity.', 409);
        }
        if (await inSession(AllotmentModel.exists({ roomId: room._id, status: 'active', assignmentResolution: 'legacy-unresolved' }), session)) {
            throw fail('The destination Room has unresolved legacy occupancy.', 409);
        }
        if (await inSession(AllotmentModel.exists({ bedId: bed._id, status: 'active' }), session)) {
            throw fail('The destination Bed is already occupied.', 409);
        }
        return { bed, room, hostel };
    };

    const submit = async (req, res) => {
        if (denyUnlessRole(req, res, ...STUDENT)) return;
        const body = req.body || {};
        if (Object.keys(body).some((key) => key !== 'destinationBedId')) {
            return res.status(400).json({ success: false, message: 'Only destinationBedId may be supplied.' });
        }
        try { assertId(body.destinationBedId, 'destination Bed'); } catch (error) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        if (!req.user.studentId) return res.status(409).json({ success: false, message: 'This account is not linked to a Student record.' });
        try {
            const created = await transact(async (session) => {
                const student = await inSession(StudentModel.findById(req.user.studentId), session);
                const sourceAllotment = await inSession(AllotmentModel.findOne({
                    studentId: req.user.studentId, status: 'active', assignmentResolution: 'verified'
                }), session);
                if (!sourceAllotment) throw fail('Transfer requires the Student’s own active verified allotment.', 409);
                const values = validateTransferSubmission({
                    authenticatedStudentId: req.user.studentId, student, sourceAllotment,
                    destinationBed: { _id: body.destinationBedId }
                });
                await eligibleDestination(values.destinationBedId, sourceAllotment, session);
                if (await inSession(Request.exists({ studentId: values.studentId, status: 'Pending' }), session)) {
                    throw fail('A pending transfer request already exists for this Student.', 409);
                }
                const [record] = await Request.create([values], { session });
                await activity('Student submitted a transfer request', 'brand', {
                    session, required: true, actor: req.user,
                    action: 'transfer.submit', resourceType: 'transfer_request', resourceId: record._id
                });
                return record;
            });
            return res.status(201).json({ success: true, data: safeRequest(created) });
        } catch (error) { return normalizeError(res, error); }
    };

    const availableBeds = async (req, res) => {
        if (denyUnlessRole(req, res, ...STUDENT)) return;
        if (!req.user.studentId) return res.status(409).json({ success: false, message: 'This account is not linked to a Student record.' });
        const page = req.query.page === undefined ? 1 : Number(req.query.page);
        const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
            return res.status(400).json({ success: false, message: 'Page must be positive and limit must be between 1 and 100.' });
        }
        try {
            const student = await StudentModel.findById(req.user.studentId).select('_id isArchived').lean();
            const source = await AllotmentModel.findOne({
                studentId: req.user.studentId, status: 'active', assignmentResolution: 'verified'
            }).lean();
            if (!student || student.isArchived || !source) return res.status(409).json({ success: false, message: 'Transfer requires an active verified allotment for a non-archived Student.' });
            const hostels = await HostelModel.find({ status: 'Active', archivedAt: null }).select('_id name').lean();
            const rooms = await RoomModel.find({ hostelId: { $in: hostels.map((hostel) => hostel._id) }, archivedAt: null })
                .select('_id number hostelId capacity occupied unavailable status').sort({ number: 1 }).lean();
            const eligibleRooms = rooms.filter((room) => room.status !== 'Archived'
                && Number(room.occupied || 0) + Number(room.unavailable || 0) < Number(room.capacity || 0));
            const roomIds = eligibleRooms.map((room) => room._id);
            const unresolved = await AllotmentModel.find({
                roomId: { $in: roomIds }, status: 'active', assignmentResolution: 'legacy-unresolved'
            }).select('roomId').lean();
            const blockedRooms = new Set(unresolved.map((item) => String(item.roomId)));
            const beds = await BedModel.find({
                roomId: { $in: roomIds }, operationalState: 'Available', archivedAt: null,
                _id: { $ne: source.bedId }
            }).select('_id roomId label').sort({ roomId: 1, label: 1 }).lean();
            const occupied = await AllotmentModel.find({ bedId: { $in: beds.map((bed) => bed._id) }, status: 'active' })
                .select('bedId').lean();
            const occupiedBeds = new Set(occupied.map((item) => String(item.bedId)));
            const roomsById = new Map(eligibleRooms.map((room) => [String(room._id), room]));
            const hostelsById = new Map(hostels.map((hostel) => [String(hostel._id), hostel]));
            const candidates = beds.filter((bed) => !occupiedBeds.has(String(bed._id))
                && !blockedRooms.has(String(bed.roomId))).flatMap((bed) => {
                const room = roomsById.get(String(bed.roomId));
                const hostel = room && hostelsById.get(String(room.hostelId));
                return room && hostel ? [{ bedId: bed._id, bedLabel: bed.label, roomId: room._id, roomNumber: room.number,
                    hostelId: hostel._id, hostelName: hostel.name }] : [];
            });
            const data = candidates.slice((page - 1) * limit, page * limit);
            return res.json({ success: true, count: data.length, total: candidates.length, page, limit, data });
        } catch { return res.status(500).json({ success: false, message: 'Unable to load available transfer Beds.' }); }
    };

    const listOwn = async (req, res) => {
        if (denyUnlessRole(req, res, ...STUDENT)) return;
        if (!req.user.studentId) return res.json({ success: true, count: 0, data: [] });
        try {
            const records = await Request.find({ studentId: req.user.studentId }).sort({ createdAt: -1, _id: -1 }).limit(100).lean();
            const data = records.map(safeRequest);
            return res.json({ success: true, count: data.length, data });
        } catch { return res.status(500).json({ success: false, message: 'Unable to load transfer requests.' }); }
    };

    const list = async (req, res) => {
        if (denyUnlessRole(req, res, ...OPERATIONS)) return;
        const page = req.query.page === undefined ? 1 : Number(req.query.page);
        const limit = req.query.limit === undefined ? 25 : Number(req.query.limit);
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
            return res.status(400).json({ success: false, message: 'Page must be positive and limit must be between 1 and 100.' });
        }
        const filter = {};
        if (req.query.status !== undefined) {
            if (!['Pending', 'Approved', 'Rejected', 'Cancelled'].includes(req.query.status)) {
                return res.status(400).json({ success: false, message: 'Invalid transfer status filter.' });
            }
            filter.status = req.query.status;
        }
        if (req.query.studentId !== undefined) {
            try { assertId(req.query.studentId, 'Student'); } catch (error) {
                return res.status(error.status).json({ success: false, message: error.message });
            }
            filter.studentId = req.query.studentId;
        }
        try {
            const [records, total] = await Promise.all([
                Request.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
                Request.countDocuments(filter)
            ]);
            return res.json({ success: true, count: records.length, total, page, limit, data: records.map(safeRequest) });
        } catch { return res.status(500).json({ success: false, message: 'Unable to load transfer requests.' }); }
    };

    const detail = async (req, res) => {
        if (denyUnlessRole(req, res, ...[...OPERATIONS, ...STUDENT])) return;
        try { assertId(req.params.transferId, 'transfer request'); } catch (error) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        try {
            const filter = { _id: req.params.transferId };
            if (req.user.role === 'student') filter.studentId = req.user.studentId || null;
            const record = await Request.findOne(filter).lean();
            if (!record) return res.status(404).json({ success: false, message: 'Transfer request not found.' });
            return res.json({ success: true, data: safeRequest(record) });
        } catch { return res.status(500).json({ success: false, message: 'Unable to load the transfer request.' }); }
    };

    const transition = async (req, res, targetStatus) => {
        if (denyUnlessRole(req, res, ...(targetStatus === 'Cancelled' ? STUDENT : DECIDERS))) return;
        const body = req.body || {};
        const allowedKeys = targetStatus === 'Rejected' ? ['reason'] : [];
        if (Object.keys(body).some((key) => !allowedKeys.includes(key))) {
            return res.status(400).json({ success: false, message: targetStatus === 'Cancelled'
                ? 'Cancellation does not accept request fields.' : 'Only a rejection reason may be supplied.' });
        }
        try { assertId(req.params.transferId, 'transfer request'); } catch (error) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        try {
            const updated = await transact(async (session) => {
                const filter = { _id: req.params.transferId, status: 'Pending' };
                if (targetStatus === 'Cancelled') filter.studentId = req.user.studentId || null;
                const existing = await inSession(Request.findOne(filter), session);
                if (!existing) throw fail('Pending transfer request not found.', 404);
                const patch = buildTransferTransition({ request: existing, targetStatus, actor: req.user, reason: body.reason, now: now() });

                if (targetStatus === 'Approved') {
                    const student = await inSession(StudentModel.findById(existing.studentId), session);
                    if (!student || student.isArchived) throw fail('The Student is no longer eligible for transfer.', 409);
                    const source = await inSession(AllotmentModel.findOne({
                        _id: existing.sourceAllotmentId, studentId: existing.studentId,
                        status: 'active', assignmentResolution: 'verified'
                    }), session);
                    if (!source) throw fail('The source active allotment is stale or no longer eligible.', 409);
                    const destination = await eligibleDestination(existing.destinationBedId, source, session);
                    await transfer({
                        studentId: existing.studentId, roomId: destination.room._id, bedId: destination.bed._id,
                        actor: req.user, session, expectedSourceAllotmentId: source._id,
                        academicSession: source.academicSession,
                        academicSessionId: source.academicSessionId,
                        ...(source.accommodationEndDate !== undefined ? { accommodationEndDate: source.accommodationEndDate } : {})
                    });
                }

                const changed = await inSession(Request.findOneAndUpdate(filter, { $set: patch }, { new: true, runValidators: true, session }), session);
                if (!changed) throw fail('The transfer request changed concurrently; refresh and retry.', 409);
                const action = targetStatus === 'Cancelled' ? 'transfer.cancel'
                    : targetStatus === 'Approved' ? 'transfer.approve' : 'transfer.reject';
                const description = targetStatus === 'Approved' ? 'Transfer request approved'
                    : targetStatus === 'Rejected' ? 'Transfer request rejected' : 'Student cancelled a transfer request';
                await activity(description, targetStatus === 'Rejected' ? 'amber' : targetStatus === 'Cancelled' ? 'slate' : 'green', {
                    session, required: true, actor: req.user,
                    action, resourceType: 'transfer_request', resourceId: changed._id
                });
                return changed;
            });
            return res.json({ success: true, data: safeRequest(updated) });
        } catch (error) { return normalizeError(res, error); }
    };

    return {
        submit, availableBeds, listOwn, list, detail,
        approve: (req, res) => transition(req, res, 'Approved'),
        reject: (req, res) => transition(req, res, 'Rejected'),
        cancel: (req, res) => transition(req, res, 'Cancelled')
    };
};

module.exports = { createTransferController, safeRequest };
