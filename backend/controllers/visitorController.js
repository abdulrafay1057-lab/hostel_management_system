'use strict';

const mongoose = require('mongoose');
const VisitorVisit = require('../models/VisitorVisit');
const Student = require('../models/Student');
const Allotment = require('../models/Allotment');
const Bed = require('../models/Bed');
const Room = require('../models/Room');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const { buildVisitorTransition, MAX_REASON_LENGTH, VISITOR_STATUSES, validateVisitorRegistration } = require('../utils/visitorLifecycle');

const STUDENT = ['student'];
const OPERATORS = ['admin', 'warden'];
const SECURITY = ['security_staff'];
const QUEUE_READERS = ['admin', 'warden', 'office_staff', ...SECURITY];
const TRANSITION_ACTORS = [...OPERATORS, ...SECURITY];
const MAX_PAGE = 100;
const MAX_HOST_SEARCH_RESULTS = 20;
const MAX_HOST_SEARCH_LENGTH = 80;
const ID_PATTERN = /^[a-f\d]{24}$/i;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const assertId = (value, label = 'Visitor visit') => {
    if (typeof value !== 'string' || !ID_PATTERN.test(value) || !mongoose.Types.ObjectId.isValid(value)) {
        throw fail(`A valid ${label} ID is required.`, 400);
    }
};

const isQuery = (value) => value && typeof value.session === 'function';
const inSession = (query, session) => isQuery(query) ? query.session(session) : query;

const safeVisit = (record, role) => {
    const populatedStudent = record.studentId && typeof record.studentId === 'object'
        && record.studentId.name && record.studentId.registrationNumber
        ? record.studentId
        : null;
    const result = {
        _id: record._id,
        studentId: populatedStudent ? populatedStudent._id : record.studentId,
        visitorName: record.visitorName,
        purpose: record.purpose,
        registrationType: record.registrationType,
        status: record.status,
        expectedArrivalAt: record.expectedArrivalAt || null,
        expectedDepartureAt: record.expectedDepartureAt || null,
        checkedInAt: record.checkedInAt || null,
        checkedOutAt: record.checkedOutAt || null,
        deniedAt: record.deniedAt || null,
        denialReason: record.denialReason || null,
        cancelledAt: record.cancelledAt || null,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt
    };
    if (populatedStudent) {
        result.hostStudent = {
            name: populatedStudent.name,
            registrationNumber: populatedStudent.registrationNumber
        };
    }
    if (['admin', 'warden', 'student', 'security_staff'].includes(role) && record.visitorPhone) result.visitorPhone = record.visitorPhone;
    if (['admin', 'warden'].includes(role)) {
        result.registeredBy = record.registeredBy;
        result.checkedInBy = record.checkedInBy || null;
        result.checkedOutBy = record.checkedOutBy || null;
        result.deniedBy = record.deniedBy || null;
        result.cancelledBy = record.cancelledBy || null;
    }
    return result;
};

const createVisitorController = (dependencies = {}) => {
    const Visit = dependencies.VisitorVisit || VisitorVisit;
    const StudentModel = dependencies.Student || Student;
    const AllotmentModel = dependencies.Allotment || Allotment;
    const BedModel = dependencies.Bed || Bed;
    const RoomModel = dependencies.Room || Room;
    const activity = dependencies.logActivity || logActivity;
    const transact = dependencies.withTransaction || withTransaction;
    const now = dependencies.now || (() => new Date());

    const assertEligibleHost = async (studentId, session) => {
        const student = await inSession(StudentModel.findById(studentId), session);
        if (!student || student.isArchived || student.archivedAt) throw fail('The host Student is unavailable.', 409);
        const allotment = await inSession(AllotmentModel.findOne({
            studentId: student._id,
            status: 'active',
            assignmentResolution: 'verified',
            bedId: { $type: 'objectId' }
        }), session);
        if (!allotment) throw fail('The host Student must have an active verified accommodation assignment.', 409);
        const bed = await inSession(BedModel.findOne({
            _id: allotment.bedId, roomId: allotment.roomId, archivedAt: null
        }), session);
        const room = await inSession(RoomModel.findOne({ _id: allotment.roomId, archivedAt: null }), session);
        if (!bed || !room) throw fail('The host Student accommodation assignment is inconsistent.', 409);
        return { student, allotment, bed };
    };

    const lockEligibleHostBed = async ({ allotment, bed }, session) => {
        // Release, transfer, and maintenance operations update this same Bed
        // document. Writing a version fence makes MongoDB detect a concurrent
        // eligibility change and retry the transaction with a fresh snapshot.
        const locked = await BedModel.findOneAndUpdate({
            _id: bed._id,
            roomId: allotment.roomId,
            operationalState: 'Available',
            archivedAt: null
        }, { $inc: { allocationVersion: 1 } }, {
            new: true,
            session,
            runValidators: true
        });
        if (!locked) throw fail('The host accommodation changed concurrently. Refresh and retry.', 409);
        return locked;
    };

    const register = async (req, res) => {
        const isStudent = req.user?.role === 'student';
        if (denyUnlessRole(req, res, ...STUDENT, ...OPERATORS, ...SECURITY)) return;
        const body = req.body || {};
        const allowed = isStudent
            ? ['visitorName', 'visitorPhone', 'purpose', 'expectedArrivalAt', 'expectedDepartureAt']
            : ['studentId', 'visitorName', 'visitorPhone', 'purpose', 'expectedArrivalAt', 'expectedDepartureAt'];
        if (Object.keys(body).some((key) => !allowed.includes(key))) {
            return res.status(400).json({ success: false, message: 'The visitor registration contains unsupported fields.' });
        }
        const studentId = isStudent ? req.user.studentId : body.studentId;
        if (!studentId) return res.status(409).json({ success: false, message: 'This account is not linked to an eligible Student record.' });
        try {
            const values = validateVisitorRegistration({
                studentId: String(studentId),
                registeredBy: String(req.user._id),
                visitorName: body.visitorName,
                visitorPhone: body.visitorPhone,
                purpose: body.purpose,
                registrationType: isStudent ? 'pre_registered' : 'walk_in',
                expectedArrivalAt: body.expectedArrivalAt,
                expectedDepartureAt: body.expectedDepartureAt
            });
            const record = await transact(async (session) => {
                await assertEligibleHost(values.studentId, session);
                const [created] = await Visit.create([values], { session });
                await activity(isStudent ? 'Student pre-registered a visitor' : 'Visitor walk-in registered', 'brand', {
                    session, required: true, actor: req.user,
                    action: 'visitor.register', resourceType: 'visitor_visit', resourceId: created._id
                });
                return created;
            });
            return res.status(201).json({ success: true, data: safeVisit(record, req.user.role) });
        } catch (error) {
            return sendTransactionError(res, error, 'Unable to register the visitor.');
        }
    };

    const listOwn = async (req, res) => {
        if (denyUnlessRole(req, res, ...STUDENT)) return;
        if (!req.user.studentId) return res.json({ success: true, count: 0, data: [] });
        try {
            const records = await Visit.find({ studentId: req.user.studentId })
                .sort({ createdAt: -1, _id: -1 }).limit(MAX_PAGE).lean();
            return res.json({ success: true, count: records.length, data: records.map((record) => safeVisit(record, req.user.role)) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load visitor history.' });
        }
    };

    const searchEligibleHosts = async (req, res) => {
        if (denyUnlessRole(req, res, ...OPERATORS, ...SECURITY)) return;
        const query = req.query || {};
        if (Object.keys(query).some((key) => key !== 'q')
            || typeof query.q !== 'string'
            || [...query.q.trim()].length < 2
            || [...query.q.trim()].length > MAX_HOST_SEARCH_LENGTH) {
            return res.status(400).json({ success: false, message: `Search by name or registration number using 2 to ${MAX_HOST_SEARCH_LENGTH} characters.` });
        }

        const escaped = escapeRegex(query.q.trim());
        const pipeline = [
            {
                $match: {
                    isArchived: { $ne: true }, archivedAt: null,
                    $or: [
                        { name: { $regex: escaped, $options: 'i' } },
                        { registrationNumber: { $regex: escaped, $options: 'i' } }
                    ]
                }
            },
            { $project: { _id: 1, name: 1, registrationNumber: 1 } },
            {
                $lookup: {
                    from: 'allotments',
                    let: { studentId: '$_id' },
                    pipeline: [
                        {
                            $match: {
                                status: 'active', assignmentResolution: 'verified', bedId: { $type: 'objectId' },
                                $expr: { $eq: ['$studentId', '$$studentId'] }
                            }
                        },
                        { $sort: { createdAt: -1, _id: -1 } },
                        { $limit: 1 },
                        { $project: { roomId: 1, bedId: 1 } }
                    ],
                    as: 'activeAllotment'
                }
            },
            { $unwind: '$activeAllotment' },
            { $lookup: { from: 'rooms', localField: 'activeAllotment.roomId', foreignField: '_id', as: 'room' } },
            { $unwind: '$room' },
            { $match: { 'room.archivedAt': null } },
            { $lookup: { from: 'hostels', localField: 'room.hostelId', foreignField: '_id', as: 'hostel' } },
            { $unwind: '$hostel' },
            { $match: { 'hostel.status': 'Active', 'hostel.archivedAt': null } },
            { $lookup: { from: 'beds', localField: 'activeAllotment.bedId', foreignField: '_id', as: 'bed' } },
            { $unwind: '$bed' },
            {
                $match: {
                    'bed.roomId': { $exists: true },
                    'bed.archivedAt': null,
                    $expr: { $eq: ['$bed.roomId', '$room._id'] }
                }
            },
            { $sort: { name: 1, _id: 1 } },
            { $limit: MAX_HOST_SEARCH_RESULTS },
            {
                $project: {
                    _id: 0,
                    studentId: { $toString: '$_id' },
                    name: 1,
                    registrationNumber: 1,
                    accommodation: {
                        hostelName: '$hostel.name',
                        hostelCode: '$hostel.code',
                        roomNumber: '$room.number',
                        bedLabel: '$bed.label'
                    }
                }
            }
        ];

        try {
            const records = await StudentModel.aggregate(pipeline).exec();
            const data = records.map((record) => ({
                studentId: String(record.studentId),
                name: record.name,
                registrationNumber: record.registrationNumber,
                accommodation: {
                    hostelName: record.accommodation.hostelName,
                    hostelCode: record.accommodation.hostelCode,
                    roomNumber: record.accommodation.roomNumber,
                    bedLabel: record.accommodation.bedLabel
                }
            }));
            return res.json({ success: true, count: data.length, data });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to search eligible host Students.' });
        }
    };

    const parsePage = (query) => {
        if ((query.page !== undefined && typeof query.page !== 'string')
            || (query.limit !== undefined && typeof query.limit !== 'string')) {
            throw fail('Page and limit must be single numeric query values.', 400);
        }
        const page = query.page === undefined ? 1 : Number(query.page);
        const limit = query.limit === undefined ? 25 : Number(query.limit);
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE) {
            throw fail(`Page must be positive and limit must be between 1 and ${MAX_PAGE}.`, 400);
        }
        return { page, limit };
    };

    const buildQueueFilter = (query, role) => {
        const accepted = new Set(['page', 'limit', 'status', 'studentId', 'from', 'to']);
        if (Object.keys(query).some((key) => !accepted.has(key))) throw fail('Unsupported visitor queue filter.', 400);
        const filter = {};
        if (role === 'security_staff') filter.status = { $in: ['Pending', 'Checked In'] };
        if (query.status !== undefined) {
            if (!VISITOR_STATUSES.includes(query.status)) throw fail('Invalid visitor status filter.', 400);
            if (role === 'security_staff' && !['Pending', 'Checked In'].includes(query.status)) {
                throw fail('Security Staff may view only operational visitor records.', 403);
            }
            filter.status = query.status;
        }
        if (query.studentId !== undefined) {
            assertId(query.studentId, 'Student');
            filter.studentId = query.studentId;
        }
        if (query.from !== undefined || query.to !== undefined) {
            const range = {};
            for (const [key, operator] of [['from', '$gte'], ['to', '$lte']]) {
                if (query[key] === undefined) continue;
                if (typeof query[key] !== 'string' || !query[key].trim()) throw fail(`The ${key} date filter is invalid.`, 400);
                const date = new Date(query[key]);
                if (Number.isNaN(date.getTime())) throw fail(`The ${key} date filter is invalid.`, 400);
                range[operator] = date;
            }
            if (range.$gte && range.$lte && range.$gte > range.$lte) throw fail('The from date must not be after the to date.', 400);
            filter.expectedArrivalAt = range;
        }
        return filter;
    };

    const list = async (req, res) => {
        if (denyUnlessRole(req, res, ...QUEUE_READERS)) return;
        try {
            const { page, limit } = parsePage(req.query || {});
            const filter = buildQueueFilter(req.query || {}, req.user.role);
            const [records, total] = await Promise.all([
                Visit.find(filter)
                    .populate({ path: 'studentId', select: 'name registrationNumber' })
                    .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
                Visit.countDocuments(filter)
            ]);
            return res.json({
                success: true, count: records.length, total, page, limit,
                data: records.map((record) => safeVisit(record, req.user.role))
            });
        } catch (error) {
            if (error.status) return res.status(error.status).json({ success: false, message: error.message });
            return res.status(500).json({ success: false, message: 'Unable to load the visitor queue.' });
        }
    };

    const detail = async (req, res) => {
        if (denyUnlessRole(req, res, ...QUEUE_READERS, ...STUDENT)) return;
        try { assertId(req.params.id); } catch (error) { return res.status(error.status).json({ success: false, message: error.message }); }
        const filter = { _id: req.params.id };
        if (req.user.role === 'student') filter.studentId = req.user.studentId || null;
        if (req.user.role === 'security_staff') filter.status = { $in: ['Pending', 'Checked In'] };
        try {
            const record = await Visit.findOne(filter).lean();
            if (!record) return res.status(404).json({ success: false, message: 'Visitor visit not found.' });
            return res.json({ success: true, data: safeVisit(record, req.user.role) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to load the visitor visit.' });
        }
    };

    const transition = async (req, res, targetStatus) => {
        const roles = targetStatus === 'Cancelled' ? [...STUDENT, ...OPERATORS] : TRANSITION_ACTORS;
        if (denyUnlessRole(req, res, ...roles)) return;
        const body = req.body || {};
        const allowed = targetStatus === 'Denied' ? ['reason'] : [];
        if (Object.keys(body).some((key) => !allowed.includes(key))) {
            return res.status(400).json({ success: false, message: targetStatus === 'Denied' ? 'Only a denial reason may be supplied.' : 'Visitor transitions do not accept request fields.' });
        }
        if (targetStatus === 'Denied'
            && (typeof body.reason !== 'string' || !body.reason.trim() || [...body.reason.trim()].length > MAX_REASON_LENGTH)) {
            return res.status(400).json({ success: false, message: `A denial reason of 1 to ${MAX_REASON_LENGTH} characters is required.` });
        }
        try { assertId(req.params.id); } catch (error) { return res.status(error.status).json({ success: false, message: error.message }); }
        try {
            const updated = await transact(async (session) => {
                const findFilter = { _id: req.params.id };
                if (req.user.role === 'student') findFilter.studentId = req.user.studentId || null;
                const existing = await inSession(Visit.findOne(findFilter), session);
                if (!existing) throw fail('Visitor visit not found.', 404);
                if (targetStatus === 'Checked In') {
                    const host = await assertEligibleHost(existing.studentId, session);
                    await lockEligibleHostBed(host, session);
                }
                const patch = buildVisitorTransition({ visit: existing, targetStatus, actor: req.user, reason: body.reason, now: now() });
                const updateFilter = { _id: existing._id, status: existing.status };
                if (req.user.role === 'student') updateFilter.studentId = req.user.studentId;
                const changed = await Visit.findOneAndUpdate(updateFilter, { $set: patch }, {
                    new: true, runValidators: true, session
                });
                if (!changed) throw fail('The visitor visit changed concurrently. Refresh and retry.', 409);
                const action = targetStatus === 'Checked In' ? 'visitor.check_in'
                    : targetStatus === 'Checked Out' ? 'visitor.check_out'
                        : targetStatus === 'Denied' ? 'visitor.deny' : 'visitor.cancel';
                const description = targetStatus === 'Checked In' ? 'Visitor checked in'
                    : targetStatus === 'Checked Out' ? 'Visitor checked out'
                        : targetStatus === 'Denied' ? 'Visitor visit denied' : 'Visitor visit cancelled';
                await activity(description, targetStatus === 'Denied' ? 'amber' : 'slate', {
                    session, required: true, actor: req.user,
                    action, resourceType: 'visitor_visit', resourceId: changed._id
                });
                return changed;
            });
            return res.json({ success: true, data: safeVisit(updated, req.user.role) });
        } catch (error) {
            return sendTransactionError(res, error, 'Unable to update the visitor visit.');
        }
    };

    return {
        register,
        listOwn,
        searchEligibleHosts,
        list,
        detail,
        checkIn: (req, res) => transition(req, res, 'Checked In'),
        checkOut: (req, res) => transition(req, res, 'Checked Out'),
        deny: (req, res) => transition(req, res, 'Denied'),
        cancel: (req, res) => transition(req, res, 'Cancelled')
    };
};

module.exports = { createVisitorController, escapeRegex, safeVisit };
