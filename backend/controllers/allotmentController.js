const Allotment = require('../models/Allotment');
const Room = require('../models/Room');
const Bed = require('../models/Bed');
const Student = require('../models/Student');
const Hostel = require('../models/Hostel');
const Activity = require('../models/Activity');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const {
    allocateStudent,
    assertCanonicalId,
    releaseStudentAllotment,
    resolveLegacyAllotment,
    transferStudentAllotment
} = require('../utils/allotments');

const ROLE_MANAGER = ['admin', 'warden'];
const ROLE_ALLOCATOR = ['admin', 'warden', 'staff', 'office_staff'];

const serializeAllotment = async (allotment) => {
    const [student, room, bed] = await Promise.all([
        Student.findById(allotment.studentId).select('_id name registrationNumber').lean(),
        Room.findById(allotment.roomId).select('_id number hostelId').lean(),
        allotment.bedId ? Bed.findById(allotment.bedId).select('_id label operationalState').lean() : null
    ]);
    // Hostel is resolved only through this allotment's Room. For the Student
    // endpoint, the allotment query itself is scoped to req.user.studentId.
    const hostel = room ? await Hostel.findById(room.hostelId).select('_id name code').lean() : null;
    const legacyResolutionActivity = allotment.assignmentResolution === 'verified' && !allotment.resolvedAt
        ? await Activity.findOne({ action: 'allotment.resolve_legacy', resourceId: String(allotment._id) }).sort({ createdAt: 1 }).select('createdAt').lean()
        : null;
    const wasResolvedLegacy = !!legacyResolutionActivity;
    return {
        _id: allotment._id,
        studentId: allotment.studentId,
        student: student ? { _id: student._id, name: student.name, registrationNumber: student.registrationNumber } : null,
        hostel: hostel ? { _id: hostel._id, name: hostel.name, code: hostel.code } : null,
        room: room ? { _id: room._id, number: room.number, hostelId: room.hostelId } : null,
        bed: bed ? { _id: bed._id, label: bed.label, state: bed.operationalState } : null,
        status: allotment.status,
        assignmentResolution: allotment.assignmentResolution,
        assignedAt: wasResolvedLegacy ? null : allotment.assignedAt || null,
        resolvedAt: allotment.resolvedAt || legacyResolutionActivity?.createdAt || null,
        releasedAt: allotment.releasedAt || null,
        academicSession: allotment.academicSession || null,
        academicSessionId: allotment.academicSessionId || null,
        ...(allotment.accommodationEndDate !== undefined ? { accommodationEndDate: allotment.accommodationEndDate } : {})
    };
};

const listOwnAllotments = async (req, res) => {
    if (!req.user?.studentId) return res.json({ success: true, count: 0, data: [] });
    try {
        const records = await Allotment.find({ studentId: req.user.studentId }).sort({ createdAt: -1 }).limit(100).lean();
        const data = [];
        for (const record of records) data.push(await serializeAllotment(record));
        return res.json({ success: true, count: data.length, data });
    } catch {
        return res.status(500).json({ success: false, message: 'Unable to process the allotment request.' });
    }
};

const listStudentAllotments = async (req, res) => {
    if (denyUnlessRole(req, res, ...ROLE_ALLOCATOR)) return;
    try {
        assertCanonicalId(req.params.studentId, 'Student');
        const records = await Allotment.find({ studentId: req.params.studentId }).sort({ createdAt: -1 }).limit(100).lean();
        const data = [];
        for (const record of records) data.push(await serializeAllotment(record));
        return res.json({ success: true, count: data.length, data });
    } catch (error) {
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Unable to process the allotment request.' });
    }
};

const createAllotment = async (req, res) => {
    if (denyUnlessRole(req, res, ...ROLE_ALLOCATOR)) return;
    try {
        const { studentId, roomId, bedId, academicSession = null } = req.body || {};
        for (const [value, label] of [[studentId, 'Student'], [roomId, 'Room'], [bedId, 'Bed']]) assertCanonicalId(value, label);
        const created = await withTransaction((session) => allocateStudent({ studentId, roomId, bedId, actor: req.user, session, academicSession }));
        return res.status(201).json({ success: true, data: await serializeAllotment(created.allotment) });
    } catch (error) {
        if (error.code === 11000) return res.status(409).json({ success: false, message: 'Student or Bed already has an active allotment.' });
        return sendTransactionError(res, error, 'Unable to process the allotment request.');
    }
};

const releaseAllotment = async (req, res) => {
    if (denyUnlessRole(req, res, ...ROLE_ALLOCATOR)) return;
    try {
        assertCanonicalId(req.params.allotmentId, 'Allotment');
        const allotment = await withTransaction(async (session) => {
            const active = await Allotment.findById(req.params.allotmentId).session(session);
            if (!active) throw Object.assign(new Error('Allotment not found.'), { status: 404 });
            return (await releaseStudentAllotment({ studentId: active.studentId, actor: req.user, session, reason: req.body?.reason || 'Released by authorized staff.' })).allotment;
        });
        return res.json({ success: true, data: await serializeAllotment(allotment) });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the allotment request.');
    }
};

const transferAllotment = async (req, res) => {
    if (denyUnlessRole(req, res, ...ROLE_ALLOCATOR)) return;
    try {
        const { roomId, bedId, academicSession = null } = req.body || {};
        assertCanonicalId(req.params.allotmentId, 'Allotment');
        assertCanonicalId(roomId, 'Room');
        assertCanonicalId(bedId, 'Bed');
        const allotment = await withTransaction(async (session) => {
            const current = await Allotment.findById(req.params.allotmentId).session(session);
            if (!current || current.status !== 'active') throw Object.assign(new Error('Active allotment not found.'), { status: 404 });
            return (await transferStudentAllotment({ studentId: current.studentId, roomId, bedId, actor: req.user, session, academicSession })).allotment;
        });
        return res.json({ success: true, data: await serializeAllotment(allotment) });
    } catch (error) {
        if (error.code === 11000) return res.status(409).json({ success: false, message: 'Student or Bed already has an active allotment.' });
        return sendTransactionError(res, error, 'Unable to process the allotment request.');
    }
};

const resolveLegacy = async (req, res) => {
    if (denyUnlessRole(req, res, ...ROLE_MANAGER)) return;
    try {
        assertCanonicalId(req.params.allotmentId, 'Allotment');
        assertCanonicalId(req.body?.bedId, 'Bed');
        const result = await withTransaction((session) => resolveLegacyAllotment({ allotmentId: req.params.allotmentId, bedId: req.body.bedId, actor: req.user, session }));
        return res.json({ success: true, data: await serializeAllotment(result.allotment) });
    } catch (error) {
        if (error.code === 11000) return res.status(409).json({ success: false, message: 'Student or Bed already has an active allotment.' });
        return sendTransactionError(res, error, 'Unable to process the allotment request.');
    }
};

module.exports = { createAllotment, listOwnAllotments, listStudentAllotments, releaseAllotment, resolveLegacy, transferAllotment };
