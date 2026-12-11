const mongoose = require('mongoose');
const Hostel = require('../models/Hostel');
const Room = require('../models/Room');
const Bed = require('../models/Bed');
const Student = require('../models/Student');
const Allotment = require('../models/Allotment');
const logActivity = require('./logActivity');

const conflict = (message, status = 409) => Object.assign(new Error(message), { status });
const DEFAULT_HOSTEL_CODE = 'H01';
const requireSession = (session) => {
    if (!session || typeof session.withTransaction !== 'function') {
        throw new TypeError('Allotment operations require an active MongoDB transaction session.');
    }
};

const findDefaultHostel = (session) => {
    let query = Hostel.findOne({ code: DEFAULT_HOSTEL_CODE, status: 'Active', archivedAt: null });
    if (session) query = query.session(session);
    return query;
};

const findRoomByNumber = async (number, session) => {
    let query = Room.find({ number, archivedAt: null }).limit(2);
    if (session) query = query.session(session);
    const matches = await query;
    if (matches.length > 1) throw conflict('Room number is ambiguous; use the canonical Room ID.', 409);
    return matches[0] || null;
};

const assertNoUnresolved = async (roomId, session) => {
    const query = Allotment.exists({ roomId, status: 'active', assignmentResolution: 'legacy-unresolved' });
    if (session) query.session(session);
    if (await query) throw conflict('This Room has unresolved legacy assignments. Resolve them before assigning or changing capacity.');
};

const updateRoomProjection = async (room, studentName, direction, session) => {
    const names = { $ifNull: ['$occupants', []] };
    const index = { $indexOfArray: [names, { $literal: studentName }] };
    const occupants = direction > 0
        ? { $concatArrays: [names, [{ $literal: studentName }]] }
        : {
            $let: {
                vars: { names, index },
                in: {
                    $cond: [
                        { $gte: ['$$index', 0] },
                        { $concatArrays: [
                            { $cond: [{ $gt: ['$$index', 0] }, { $slice: ['$$names', 0, '$$index'] }, []] },
                            { $slice: ['$$names', { $add: ['$$index', 1] }, { $size: '$$names' }] }
                        ] },
                        '$$names'
                    ]
                }
            }
        };
    const filter = direction > 0
        ? { _id: room._id, archivedAt: null, $expr: { $lt: [{ $add: [{ $ifNull: ['$occupied', 0] }, { $ifNull: ['$unavailable', 0] }] }, '$capacity'] } }
        : { _id: room._id, archivedAt: null, occupied: { $gt: 0 }, occupants: studentName };
    const result = await Room.findOneAndUpdate(filter, [
        { $set: {
            occupied: direction > 0
                ? { $add: [{ $ifNull: ['$occupied', 0] }, 1] }
                : { $subtract: ['$occupied', 1] },
            allocationVersion: { $add: [{ $ifNull: ['$allocationVersion', 0] }, 1] },
            occupants,
            status: {
                $cond: [
                    { $and: [{ $eq: [direction > 0 ? { $add: [{ $ifNull: ['$occupied', 0] }, 1] } : { $subtract: ['$occupied', 1] }, 0] }, { $gt: [{ $ifNull: ['$unavailable', 0] }, 0] }] },
                    'Maintenance',
                    { $cond: [{ $gte: [{ $add: [direction > 0 ? { $add: [{ $ifNull: ['$occupied', 0] }, 1] } : { $subtract: ['$occupied', 1] }, { $ifNull: ['$unavailable', 0] }] }, '$capacity'] }, 'Full', 'Available'] }
                ]
            }
        } }
    ], { new: true, session, updatePipeline: true });
    if (!result) throw conflict(direction > 0 ? 'Room capacity is unavailable.' : 'Room assignment projections are inconsistent.');
    return result;
};

const syncStudentNameProjection = async ({ studentId, previousName, newName, session }) => {
    requireSession(session);
    const allotment = await Allotment.findOne({ studentId, status: 'active' }).session(session);
    if (!allotment) return null;
    const room = await Room.findOneAndUpdate(
        { _id: allotment.roomId, occupants: previousName },
        [{ $set: { occupants: {
            $let: {
                vars: { names: { $ifNull: ['$occupants', []] }, index: { $indexOfArray: [{ $ifNull: ['$occupants', []] }, { $literal: previousName }] } },
                in: { $cond: [
                    { $gte: ['$$index', 0] },
                    { $concatArrays: [
                        { $cond: [{ $gt: ['$$index', 0] }, { $slice: ['$$names', 0, '$$index'] }, []] },
                        [{ $literal: newName }],
                        { $slice: ['$$names', { $add: ['$$index', 1] }, { $size: '$$names' }] }
                    ] },
                    '$$names'
                ] }
            }
        } } }],
        { new: true, session, updatePipeline: true }
    );
    if (!room) throw conflict('Student and Room occupant data are inconsistent.');
    return room;
};

const lockBed = async (bedId, roomId, session) => Bed.findOneAndUpdate(
    { _id: bedId, roomId, operationalState: 'Available', archivedAt: null },
    { $inc: { allocationVersion: 1 } },
    { new: true, session, runValidators: true }
);

const allocateInTransaction = async ({ student, room, bed, actor, session, assignmentResolution = 'verified', assignedAt = new Date(), academicSession = null, academicSessionId = null, accommodationEndDate }) => {
    requireSession(session);
    if (!student || student.isArchived) throw conflict('Student is unavailable for assignment.', 404);
    if (!room || room.archivedAt || room.status === 'Archived') throw conflict('Room is unavailable.', 404);
    const hostel = await Hostel.findOne({ _id: room.hostelId, status: 'Active', archivedAt: null }).session(session);
    if (!hostel) throw conflict('Room belongs to an inactive or archived Hostel.');
    await assertNoUnresolved(room._id, session);
    const existing = await Allotment.findOne({ studentId: student._id, status: 'active' }).session(session);
    if (existing) throw conflict('Student already has an active allotment.');
    const occupiedBed = await Allotment.exists({ bedId: bed._id, status: 'active' }).session(session);
    if (occupiedBed) throw conflict('Bed already has an active allotment.');
    const projectedRoom = await updateRoomProjection(room, student.name, 1, session);
    const lockedBed = await lockBed(bed._id, room._id, session);
    if (!lockedBed) throw conflict('Bed is no longer available. Retry with refreshed availability.');
    const allotment = new Allotment({
        studentId: student._id,
        roomId: room._id,
        bedId: bed._id,
        status: 'active',
        assignmentResolution,
        assignedAt,
        createdBy: actor?._id,
        academicSession,
        academicSessionId,
        ...(accommodationEndDate !== undefined ? { accommodationEndDate } : {})
    });
    await allotment.save({ session });
    student.roomNumber = room.number;
    await student.save({ session });
    await logActivity('Student assigned to a bed', 'brand', {
        session, required: true, actor, action: 'room.student_assign', resourceType: 'room', resourceId: room._id
    });
    return { allotment, bed: lockedBed, room: projectedRoom, student };
};

const allocateStudent = async ({ studentId, roomId, bedId, actor, session, academicSession = null, academicSessionId = null }) => {
    requireSession(session);
    const student = await Student.findById(studentId).session(session);
    if (!student || student.isArchived) throw conflict('Student not found or archived.', 404);
    const room = await Room.findById(roomId).session(session);
    if (!room) throw conflict('Room not found.', 404);
    const bed = await Bed.findOne({ _id: bedId, roomId: room._id, archivedAt: null }).session(session);
    if (!bed) throw conflict('Bed not found in the selected Room.', 404);
    return allocateInTransaction({ student, room, bed, actor, session, academicSession, academicSessionId });
};

const allocateByRoomNumber = async ({ studentId, roomNumber, actor, session, bedId }) => {
    requireSession(session);
    const student = await Student.findById(studentId).session(session);
    if (!student || student.isArchived) throw conflict('Student not found or archived.', 404);
    const room = await findRoomByNumber(roomNumber, session);
    if (!room) throw conflict('Room not found.', 404);
    await assertNoUnresolved(room._id, session);
    const candidates = bedId
        ? await Bed.find({ _id: bedId, roomId: room._id, operationalState: 'Available', archivedAt: null }).sort({ label: 1 }).session(session)
        : await Bed.find({ roomId: room._id, operationalState: 'Available', archivedAt: null }).sort({ label: 1 }).session(session);
    const activeAllotments = await Allotment.find({ roomId: room._id, status: 'active', bedId: { $type: 'objectId' } }).select('bedId').session(session);
    const occupiedBeds = new Set(activeAllotments.map((allotment) => String(allotment.bedId)));
    const available = candidates.filter((candidate) => !occupiedBeds.has(String(candidate._id)));
    if (!available.length) throw conflict('Room has no available beds.', 400);
    return allocateInTransaction({ student, room, bed: available[0], actor, session });
};

const releaseInTransaction = async ({ allotment, actor, session, status = 'released', reason = '' }) => {
    requireSession(session);
    if (!allotment || allotment.status !== 'active') throw conflict('Active allotment not found.', 404);
    const student = await Student.findById(allotment.studentId).session(session);
    const room = await Room.findById(allotment.roomId).session(session);
    if (!student || !room) throw conflict('Allotment relationships are inconsistent.');
    if (allotment.bedId) {
        const bed = await Bed.findOneAndUpdate(
            { _id: allotment.bedId, roomId: room._id, archivedAt: null },
            { $inc: { allocationVersion: 1 } },
            { new: true, session }
        );
        if (!bed) throw conflict('Allotment Bed relationship is inconsistent.');
    }
    await updateRoomProjection(room, student.name, -1, session);
    allotment.status = status;
    allotment.releasedAt = new Date();
    allotment.closedBy = actor?._id || null;
    allotment.releaseReason = reason;
    await allotment.save({ session, validateBeforeSave: true });
    const replacement = await Allotment.findOne({ studentId: student._id, status: 'active' }).session(session);
    student.roomNumber = replacement ? (await Room.findById(replacement.roomId).session(session))?.number || null : null;
    await student.save({ session });
    await logActivity('Student bed allotment released', 'slate', {
        session, required: true, actor, action: 'room.student_release', resourceType: 'room', resourceId: room._id
    });
    return { allotment, student, room };
};

const releaseStudentAllotment = async ({ studentId, actor, session, reason = '' }) => {
    requireSession(session);
    const allotment = await Allotment.findOne({ studentId, status: 'active' }).session(session);
    return releaseInTransaction({ allotment, actor, session, reason });
};

const transferStudentAllotment = async ({ studentId, roomId, bedId, actor, session, academicSession = null, academicSessionId = null, accommodationEndDate, expectedSourceAllotmentId }) => {
    requireSession(session);
    const current = await Allotment.findOne({
        studentId, status: 'active',
        ...(expectedSourceAllotmentId ? { _id: expectedSourceAllotmentId } : {})
    }).session(session);
    if (!current) throw conflict('Student has no active allotment.', 404);
    const student = await Student.findById(studentId).session(session);
    if (!student) throw conflict('Student not found.', 404);
    await releaseInTransaction({ allotment: current, actor, session, status: 'transferred', reason: 'Moved to a new Bed.' });
    const room = await Room.findById(roomId).session(session);
    const bed = await Bed.findOne({ _id: bedId, roomId, archivedAt: null }).session(session);
    if (!room || !bed) throw conflict('Destination Room or Bed not found.', 404);
    return allocateInTransaction({
        student, room, bed, actor, session,
        academicSession: academicSession ?? current.academicSession ?? null,
        academicSessionId: academicSessionId ?? current.academicSessionId ?? null,
        accommodationEndDate: accommodationEndDate !== undefined ? accommodationEndDate : current.accommodationEndDate
    });
};

const resolveLegacyAllotment = async ({ allotmentId, bedId, actor, session }) => {
    requireSession(session);
    const allotment = await Allotment.findOne({ _id: allotmentId, status: 'active', assignmentResolution: 'legacy-unresolved' }).session(session);
    if (!allotment) throw conflict('Unresolved legacy allotment not found.', 404);
    const bed = await Bed.findOne({ _id: bedId, roomId: allotment.roomId, operationalState: 'Available', archivedAt: null }).session(session);
    if (!bed) throw conflict('Bed is unavailable or belongs to another Room.');
    const locked = await lockBed(bed._id, allotment.roomId, session);
    if (!locked) throw conflict('Bed is no longer available.');
    allotment.bedId = bed._id;
    allotment.assignmentResolution = 'verified';
    allotment.resolvedAt = new Date();
    await allotment.save({ session, runValidators: true });
    await logActivity('Legacy Room assignment resolved to a Bed', 'amber', {
        session, required: true, actor, action: 'allotment.resolve_legacy', resourceType: 'allotment', resourceId: allotment._id
    });
    return { allotment, bed: locked };
};

const lockRoomCapacity = async (roomId, session, { occupiedDelta = 0, unavailableDelta = 0, allowOverCapacity = false } = {}) => {
    requireSession(session);
    const occupiedAfter = { $add: [{ $ifNull: ['$occupied', 0] }, occupiedDelta] };
    const unavailableAfter = { $add: [{ $ifNull: ['$unavailable', 0] }, unavailableDelta] };
    const totalAfter = { $add: [occupiedAfter, unavailableAfter] };
    const filter = {
        _id: roomId,
        archivedAt: null,
        occupied: { $gte: Math.max(0, -occupiedDelta) },
        unavailable: { $gte: Math.max(0, -unavailableDelta) },
        ...(allowOverCapacity ? {} : { $expr: { $lte: [totalAfter, '$capacity'] } })
    };
    const room = await Room.findOneAndUpdate(
        filter,
        [{ $set: {
            allocationVersion: { $add: [{ $ifNull: ['$allocationVersion', 0] }, 1] },
            occupied: occupiedAfter,
            unavailable: unavailableAfter,
            status: {
                $cond: [
                    { $and: [
                        { $eq: [occupiedAfter, 0] },
                        { $gt: [unavailableAfter, 0] },
                        { $lt: [unavailableAfter, '$capacity'] }
                    ] },
                    'Maintenance',
                    { $cond: [{ $gte: [totalAfter, '$capacity'] }, 'Full', 'Available'] }
                ]
            }
        } }],
        { new: true, session, runValidators: true, updatePipeline: true }
    );
    if (!room) throw conflict('Room capacity or lifecycle state prevents this operation.');
    return room;
};

const setBedMaintenance = async ({ bedId, maintenance, actor, session, compatibilityAction = false }) => {
    requireSession(session);
    const bed = await Bed.findById(bedId).session(session);
    if (!bed || bed.archivedAt) throw conflict('Bed not found.', 404);
    await assertNoUnresolved(bed.roomId, session);
    const active = await Allotment.exists({ bedId: bed._id, status: 'active' }).session(session);
    if (active) throw conflict('An occupied Bed cannot be placed in Maintenance.');
    const state = maintenance ? 'Maintenance' : 'Available';
    const changed = await Bed.findOneAndUpdate(
        { _id: bed._id, roomId: bed.roomId, operationalState: maintenance ? 'Available' : 'Maintenance', archivedAt: null },
        { $set: { operationalState: state }, $inc: { allocationVersion: 1 } },
        { new: true, session, runValidators: true }
    );
    if (!changed) throw conflict('Bed state changed concurrently; refresh and retry.');
    await lockRoomCapacity(bed.roomId, session, { unavailableDelta: maintenance ? 1 : -1 });
    await logActivity(maintenance ? 'Bed placed in Maintenance' : 'Bed restored to Available', maintenance ? 'amber' : 'green', {
        session,
        required: true,
        actor,
        action: compatibilityAction
            ? (maintenance ? 'room.bed_block' : 'room.bed_release')
            : (maintenance ? 'bed.maintenance' : 'bed.restore'),
        resourceType: compatibilityAction ? 'room' : 'bed',
        resourceId: compatibilityAction ? bed.roomId : bed._id
    });
    return changed;
};

const archiveBed = async ({ bedId, actor, session }) => {
    requireSession(session);
    const bed = await Bed.findById(bedId).session(session);
    if (!bed || bed.archivedAt) throw conflict('Bed not found.', 404);
    await assertNoUnresolved(bed.roomId, session);
    if (await Allotment.exists({ bedId: bed._id, status: 'active' }).session(session)) throw conflict('An occupied Bed cannot be archived.');
    const room = await Room.findById(bed.roomId).session(session);
    if (!room || room.capacity <= 1) throw conflict('The last Bed cannot be archived; archive the Room instead.');
    const changedBed = await Bed.findOneAndUpdate(
        { _id: bed._id, operationalState: bed.operationalState, archivedAt: null },
        { $set: { archivedAt: new Date() }, $inc: { allocationVersion: 1 } },
        { new: true, session }
    );
    if (!changedBed) throw conflict('Bed state changed concurrently; refresh and retry.');
    const unavailableDelta = bed.operationalState === 'Maintenance' ? -1 : 0;
    const capacityAfter = { $subtract: ['$capacity', 1] };
    const unavailableAfter = { $add: ['$unavailable', unavailableDelta] };
    const totalAfter = { $add: ['$occupied', unavailableAfter] };
    const changedRoom = await Room.findOneAndUpdate(
        { _id: room._id, capacity: { $gt: 1 }, occupied: { $gte: 0 }, unavailable: unavailableDelta < 0 ? { $gt: 0 } : { $gte: 0 }, $expr: { $lte: [{ $add: ['$occupied', unavailableAfter] }, capacityAfter] } },
        [{ $set: {
            capacity: capacityAfter,
            unavailable: unavailableAfter,
            allocationVersion: { $add: [{ $ifNull: ['$allocationVersion', 0] }, 1] },
            status: {
                $cond: [
                    { $and: [{ $eq: ['$occupied', 0] }, { $gt: [unavailableAfter, 0] }] },
                    'Maintenance',
                    { $cond: [{ $gte: [totalAfter, capacityAfter] }, 'Full', 'Available'] }
                ]
            }
        } }],
        { new: true, session, runValidators: true, updatePipeline: true }
    );
    if (!changedRoom) throw conflict('Room capacity projections are inconsistent.');
    await logActivity('Bed archived', 'slate', { session, required: true, actor, action: 'bed.archive', resourceType: 'bed', resourceId: bed._id });
    return { bed: changedBed, room: changedRoom };
};

const createRoomWithBeds = async ({ hostelId, roomData, actor, session, labels }) => {
    requireSession(session);
    const hostel = await Hostel.findOne({ _id: hostelId, status: 'Active', archivedAt: null }).session(session);
    if (!hostel) throw conflict('Active Hostel not found.', 404);
    const { capacity } = roomData;
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw conflict('Room capacity must be a positive whole number.', 400);
    if (!Array.isArray(labels) || labels.length !== capacity || labels.some((label) => typeof label !== 'string' || !label.trim()) || new Set(labels.map((label) => label.trim())).size !== labels.length) {
        throw conflict('Provide exactly one unique, non-empty Bed label for each capacity unit.', 400);
    }
    const room = new Room({ ...roomData, hostelId, occupied: 0, unavailable: 0, occupants: [], allocationVersion: 0, archivedAt: null });
    await room.save({ session });
    // Mongoose 9 requires ordered multi-document Model.create() in a transaction.
    const beds = await Bed.create(labels.map((label) => ({ roomId: room._id, label: label.trim(), operationalState: 'Available' })), { session, ordered: true });
    await logActivity('Room and Bed inventory created', 'brand', {
        session, required: true, actor, action: 'room.create', resourceType: 'room', resourceId: room._id
    });
    return { hostel, room, beds };
};

const archiveRoom = async ({ roomId, actor, session }) => {
    requireSession(session);
    const room = await Room.findById(roomId).session(session);
    if (!room || room.archivedAt) throw conflict('Room not found.', 404);
    const active = await Allotment.exists({ roomId: room._id, status: 'active' }).session(session);
    if (active) throw conflict('A Room with active allotments cannot be archived.');
    const beds = await Bed.find({ roomId: room._id, archivedAt: null }).session(session);
    const changedAt = new Date();
    for (const bed of beds) {
        bed.archivedAt = changedAt;
        await bed.save({ session });
    }
    room.archivedAt = changedAt;
    room.status = 'Archived';
    await room.save({ session });
    await logActivity('Room and its Beds archived', 'slate', { session, required: true, actor, action: 'room.archive', resourceType: 'room', resourceId: room._id });
    return room;
};

const assertCanonicalId = (value, label) => {
    const valid = value instanceof mongoose.Types.ObjectId
        || (typeof value === 'string' && /^[a-f\d]{24}$/i.test(value) && mongoose.Types.ObjectId.isValid(value));
    if (!valid) throw conflict(`A valid ${label} ID is required.`, 400);
};

module.exports = {
    DEFAULT_HOSTEL_CODE,
    allocateByRoomNumber,
    allocateStudent,
    archiveBed,
    archiveRoom,
    assertCanonicalId,
    createRoomWithBeds,
    findDefaultHostel,
    findRoomByNumber,
    lockRoomCapacity,
    releaseStudentAllotment,
    resolveLegacyAllotment,
    setBedMaintenance,
    syncStudentNameProjection,
    transferStudentAllotment
};
