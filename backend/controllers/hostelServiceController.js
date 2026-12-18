'use strict';

const HostelService = require('../models/HostelService');
const Hostel = require('../models/Hostel');
const Student = require('../models/Student');
const Allotment = require('../models/Allotment');
const Room = require('../models/Room');
const Bed = require('../models/Bed');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { withTransaction, sendTransactionError } = require('../utils/transactions');
const { validateServiceChanges, serviceError } = require('../utils/hostelServicesDomain');

const id = (value) => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
const scoped = (query, session) => session ? query.session(session) : query;
const view = (record) => {
    const row = typeof record?.toObject === 'function' ? record.toObject() : record;
    return Object.fromEntries(['_id', 'name', 'category', 'description', 'hostelId', 'opensAt', 'closesAt', 'availability',
        'pricePaisa', 'currency', 'createdAt', 'updatedAt'].filter((key) => row[key] !== undefined).map((key) => [key, row[key]]));
};

const createHostelServiceController = (deps = {}) => {
    const Service = deps.HostelService || HostelService;
    const HostelModel = deps.Hostel || Hostel;
    const StudentModel = deps.Student || Student;
    const AllotmentModel = deps.Allotment || Allotment;
    const RoomModel = deps.Room || Room;
    const BedModel = deps.Bed || Bed;
    const transact = deps.withTransaction || withTransaction;
    const activity = deps.logActivity || logActivity;
    const activeHostel = async (hostelId, session) => {
        const hostel = await scoped(HostelModel.findOne({ _id: hostelId, status: 'Active', archivedAt: null }), session);
        if (!hostel) throw serviceError('An active Hostel is required.', 409);
        return hostel;
    };
    const studentHostel = async (user, session, lock = false) => {
        if (!id(String(user?.studentId || ''))) throw serviceError('A linked Student is required.', 409);
        const student = await scoped(StudentModel.findOne({ _id: user.studentId, isArchived: { $ne: true }, archivedAt: null }), session);
        if (!student) throw serviceError('The linked Student is unavailable.', 409);
        const allotment = await scoped(AllotmentModel.findOne({ studentId: student._id, status: 'active', assignmentResolution: 'verified', bedId: { $type: 'objectId' } }), session);
        if (!allotment) throw serviceError('An active verified allotment is required.', 409);
        const room = await scoped(RoomModel.findOne({ _id: allotment.roomId, archivedAt: null }), session);
        const bed = await scoped(BedModel.findOne({ _id: allotment.bedId, roomId: allotment.roomId, operationalState: 'Available', archivedAt: null }), session);
        if (!room || !bed) throw serviceError('The Student accommodation is inconsistent.', 409);
        await activeHostel(room.hostelId, session);
        if (lock) {
            const fenced = await BedModel.findOneAndUpdate({ _id: bed._id, roomId: room._id, operationalState: 'Available', archivedAt: null },
                { $inc: { allocationVersion: 1 } }, { new: true, session });
            if (!fenced) throw serviceError('Accommodation changed. Refresh and retry.', 409);
        }
        return room.hostelId;
    };
    const list = async (req, res) => {
        if (denyUnlessRole(req, res, 'admin', 'warden', 'student')) return;
        try {
            const query = req.query || {};
            if (Object.keys(query).some((key) => !['hostelId', 'page', 'limit'].includes(key))) throw serviceError('Unsupported catalogue filters.');
            const page = query.page === undefined ? 1 : Number(query.page);
            const limit = query.limit === undefined ? 25 : Number(query.limit);
            if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100
                || !Number.isSafeInteger((page - 1) * limit)) throw serviceError('Invalid pagination.');
            const filter = {};
            if (req.user.role === 'student') {
                if (query.hostelId !== undefined) throw serviceError('Students cannot select another Hostel.', 403);
                filter.hostelId = await studentHostel(req.user);
                filter.availability = 'Available';
            } else if (query.hostelId !== undefined) {
                if (!id(query.hostelId)) throw serviceError('A valid Hostel ID is required.');
                filter.hostelId = query.hostelId;
            }
            const [rows, total] = await Promise.all([
                Service.find(filter).sort({ category: 1, name: 1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
                Service.countDocuments(filter)
            ]);
            return res.json({ success: true, data: rows.map(view), page, limit, total });
        } catch (error) { return sendTransactionError(res, error, 'Unable to load the service catalogue.'); }
    };
    const create = async (req, res) => {
        if (denyUnlessRole(req, res, 'admin', 'warden')) return;
        try {
            const changes = validateServiceChanges(req.body, true);
            const record = await transact(async (session) => {
                await activeHostel(changes.hostelId, session);
                const [created] = await Service.create([{ ...changes, createdBy: req.user._id, updatedBy: req.user._id }], { session });
                await activity('Hostel service created', 'brand', { session, required: true, actor: req.user, action: 'hostel_service.create', resourceType: 'hostel_service', resourceId: created._id });
                return created;
            });
            return res.status(201).json({ success: true, data: view(record) });
        } catch (error) { return sendTransactionError(res, error, 'Unable to create the Hostel service.'); }
    };
    const edit = async (req, res) => {
        if (denyUnlessRole(req, res, 'admin', 'warden')) return;
        try {
            if (!id(req.params.id)) throw serviceError('A valid service ID is required.');
            const changes = validateServiceChanges(req.body);
            if (!Object.keys(changes).length) throw serviceError('Supply at least one service field.');
            const record = await transact(async (session) => {
                const current = await scoped(Service.findById(req.params.id), session);
                if (!current) throw serviceError('Hostel service not found.', 404);
                // A service stays associated with its original Hostel for historical requests.
                if (changes.hostelId && String(current.hostelId) !== changes.hostelId) throw serviceError('A service cannot be moved to another Hostel.', 409);
                if (changes.hostelId) delete changes.hostelId;
                const updated = await Service.findOneAndUpdate({ _id: current._id, revision: current.revision },
                    { $set: { ...changes, updatedBy: req.user._id }, $inc: { revision: 1 } }, { new: true, runValidators: true, session });
                if (!updated) throw serviceError('The service changed concurrently. Refresh and retry.', 409);
                await activity('Hostel service updated', 'brand', { session, required: true, actor: req.user, action: 'hostel_service.edit', resourceType: 'hostel_service', resourceId: updated._id });
                return updated;
            });
            return res.json({ success: true, data: view(record) });
        } catch (error) { return sendTransactionError(res, error, 'Unable to update the Hostel service.'); }
    };
    return { list, create, edit, studentHostel };
};
module.exports = { createHostelServiceController, safeHostelService: view };
