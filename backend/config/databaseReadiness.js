const mongoose = require('mongoose');
const User = require('../models/User');
const IdentifierCounter = require('../models/IdentifierCounter');
const Payment = require('../models/Payment');
const MaintenanceTicket = require('../models/MaintenanceTicket');
const Hostel = require('../models/Hostel');
const Room = require('../models/Room');
const Bed = require('../models/Bed');
const Student = require('../models/Student');
const Allotment = require('../models/Allotment');
const { IDENTIFIERS } = require('../utils/identifiers');
const { computeRoomStatus } = require('../utils/roomHelpers');

const readinessError = (message) => {
    const error = new Error(message);
    error.name = 'DatabaseReadinessError';
    return error;
};

const verifyTransactionReadiness = async ({ connection = mongoose.connection } = {}) => {
    if (!connection?.db || typeof connection.startSession !== 'function') {
        throw readinessError('MongoDB transaction readiness failed: establish a database connection before startup verification.');
    }

    let hello;
    try {
        hello = await connection.db.admin().command({ hello: 1 });
    } catch {
        throw readinessError('MongoDB transaction readiness failed: topology could not be verified. Check database availability and permissions.');
    }

    const isMongos = hello.msg === 'isdbgrid';
    const isWritableReplicaSet = typeof hello.setName === 'string' && hello.setName.length > 0;
    if ((!isMongos && !isWritableReplicaSet) || hello.isWritablePrimary !== true) {
        throw readinessError('MongoDB transaction readiness failed: use a writable replica-set primary or a writable sharded deployment through mongos; standalone MongoDB is unsupported.');
    }

    let session;
    try {
        session = await connection.startSession();
    } catch {
        throw readinessError('MongoDB transaction readiness failed: a transaction session could not be started.');
    }

    let failure;
    try {
        const probeCollection = connection.db.collection(User.collection.collectionName);
        await session.withTransaction(async () => {
            await probeCollection.findOne({}, { projection: { _id: 1 }, session });
        }, {
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
            readPreference: 'primary'
        });
    } catch {
        failure = readinessError('MongoDB transaction readiness failed: the read-only transaction probe did not complete. Verify replica-set or sharded transaction support and retry startup.');
    }

    try {
        await session.endSession();
    } catch {
        if (!failure) {
            failure = readinessError('MongoDB transaction readiness failed: the probe session could not be closed. Restart safely after checking database availability.');
        } else {
            failure.message += ' The probe session also could not be closed.';
        }
    }

    if (failure) throw failure;
    return true;
};

const numericSuffixSequence = (identifier, definition) => {
    if (typeof identifier !== 'string' || !identifier.startsWith(definition.prefix)) return null;
    const suffix = identifier.slice(definition.prefix.length);
    if (!/^\d+$/.test(suffix)) return null;

    const normalized = suffix.replace(/^0+(?=\d)/, '');
    if (normalized.length > 16) {
        throw readinessError(`Identifier counter readiness failed: an existing ${definition.prefix} identifier has an unsafe numeric suffix.`);
    }

    const suffixValue = BigInt(normalized);
    if (suffixValue > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw readinessError(`Identifier counter readiness failed: an existing ${definition.prefix} identifier has an unsafe numeric suffix.`);
    }

    const offset = BigInt(definition.offset);
    const minimum = suffixValue > offset ? suffixValue - offset : 0n;
    if (minimum > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw readinessError(`Identifier counter readiness failed: an existing ${definition.prefix} identifier exceeds the safe allocation range.`);
    }
    return Number(minimum);
};

const scanMinimumSequence = async (collection, field, definition) => {
    let cursor;
    let minimumSequence = 0;
    try {
        cursor = collection.find({}, { projection: { [field]: 1, _id: 0 } });
        for await (const record of cursor) {
            const requiredSequence = numericSuffixSequence(record[field], definition);
            if (requiredSequence !== null) minimumSequence = Math.max(minimumSequence, requiredSequence);
        }
    } catch (error) {
        if (error?.name === 'DatabaseReadinessError') throw error;
        throw readinessError(`Identifier counter readiness failed: existing ${definition.prefix} identifiers could not be inspected. Check database availability and read permissions.`);
    } finally {
        if (cursor) {
            try {
                await cursor.close();
            } catch {
                // A failed scan is reported above; a close failure must not expose driver details.
            }
        }
    }
    return minimumSequence;
};

const verifyIdentifierCounterReadiness = async ({
    counterCollection = IdentifierCounter.collection,
    paymentCollection = Payment.collection,
    maintenanceCollection = MaintenanceTicket.collection
} = {}) => {
    const definitions = [
        { kind: 'payment', collection: paymentCollection, field: 'transactionId' },
        { kind: 'maintenance', collection: maintenanceCollection, field: 'ticketId' }
    ];
    const readiness = {};

    for (const { kind, collection, field } of definitions) {
        const definition = IDENTIFIERS[kind];
        let counter;
        try {
            counter = await counterCollection.findOne({ _id: definition.counterId }, { projection: { _id: 1, sequence: 1 } });
        } catch {
            throw readinessError(`Identifier counter readiness failed: the ${kind} counter could not be read. Check database availability and permissions.`);
        }

        if (!counter) {
            throw readinessError(`Identifier counter readiness failed: required ${kind} counter is missing. Provision it through the approved deployment procedure; startup will not initialize it.`);
        }
        if (typeof counter.sequence !== 'number' || !Number.isSafeInteger(counter.sequence) || counter.sequence < 0) {
            throw readinessError(`Identifier counter readiness failed: the ${kind} counter sequence must be a nonnegative safe integer.`);
        }
        if (!Number.isSafeInteger(definition.offset + counter.sequence + 1)) {
            throw readinessError(`Identifier counter readiness failed: the ${kind} counter leaves no safe next identifier allocation.`);
        }

        const minimumSequence = await scanMinimumSequence(collection, field, definition);
        if (counter.sequence < minimumSequence) {
            throw readinessError(`Identifier counter readiness failed: the ${kind} counter is behind existing ${definition.prefix} identifiers. Quiesce writes and follow the controlled counter remediation procedure.`);
        }

        readiness[kind] = Object.freeze({
            counterId: definition.counterId,
            sequence: counter.sequence,
            minimumSequence,
            nextIdentifier: `${definition.prefix}${definition.offset + counter.sequence + 1}`
        });
    }

    return Object.freeze(readiness);
};

const verifyHousingReadiness = async ({ hostelModel = Hostel, roomModel = Room, bedModel = Bed, studentModel = Student, allotmentModel = Allotment } = {}) => {
    try {
        const initialHostel = await hostelModel.findOne({ code: 'H01', status: 'Active', archivedAt: null }).lean();
        if (!initialHostel) throw readinessError('Canonical housing readiness failed: active initial Hostel H01 is missing. Complete the reviewed housing migration before starting HMS.');

        const rooms = await roomModel.find({}).lean();
        const beds = await bedModel.find({}).lean();
        const activeAllotments = await allotmentModel.find({ status: 'active' }).lean();
        const assignedStudents = await studentModel.find({
            isArchived: { $ne: true },
            roomNumber: { $type: 'string', $ne: '' }
        }).select('_id roomNumber').lean();
        const activeAllotmentsByStudent = new Map(activeAllotments.map((assignment) => [String(assignment.studentId), assignment]));
        for (const student of assignedStudents) {
            const allotment = activeAllotmentsByStudent.get(String(student._id));
            const room = allotment && rooms.find((item) => String(item._id) === String(allotment.roomId));
            if (!allotment || !room || room.archivedAt || room.number !== student.roomNumber) {
                throw readinessError('Canonical housing readiness failed: a Student room assignment has no matching active Allotment. Reconcile data before starting HMS.');
            }
        }
        const hostelsById = new Set((await hostelModel.find({ status: { $ne: 'Archived' } }).select('_id').lean()).map((hostel) => String(hostel._id)));
        const bedsByRoom = new Map();
        for (const bed of beds) {
            if (!hostelsById.size || !bed.roomId) throw readinessError('Canonical housing readiness failed: Bed inventory contains an invalid Room reference.');
            const key = String(bed.roomId);
            if (!bedsByRoom.has(key)) bedsByRoom.set(key, []);
            bedsByRoom.get(key).push(bed);
        }
        const roomsById = new Map(rooms.map((room) => [String(room._id), room]));
        for (const room of rooms) {
            if (!room.hostelId || !hostelsById.has(String(room.hostelId)) || room.archivedAt) {
                if (room.archivedAt) continue;
                throw readinessError('Canonical housing readiness failed: an active Room has no valid Hostel reference. Complete the reviewed housing migration.');
            }
            const roomBeds = (bedsByRoom.get(String(room._id)) || []).filter((bed) => !bed.archivedAt);
            if (roomBeds.length !== room.capacity) throw readinessError('Canonical housing readiness failed: Room capacity does not match its active Bed inventory.');
            if (room.occupied < 0 || room.unavailable < 0 || room.occupied + room.unavailable > room.capacity) {
                throw readinessError('Canonical housing readiness failed: Room capacity projections are outside valid bounds.');
            }
        }

        const assignmentsByRoom = new Map();
        const assignmentsByBed = new Set();
        const occupantNamesByRoom = new Map();
        for (const assignment of activeAllotments) {
            const room = roomsById.get(String(assignment.roomId));
            if (!room || room.archivedAt) throw readinessError('Canonical housing readiness failed: an active Allotment references a missing or archived Room.');
            const student = await studentModel.findById(assignment.studentId).lean();
            if (!student || student.isArchived || student.roomNumber !== room.number) throw readinessError('Canonical housing readiness failed: an active Allotment is inconsistent with its Student record.');
            if (!assignmentsByRoom.has(String(room._id))) assignmentsByRoom.set(String(room._id), []);
            assignmentsByRoom.get(String(room._id)).push(assignment);
            if (assignment.assignmentResolution === 'verified') {
                const bed = beds.find((item) => String(item._id) === String(assignment.bedId));
                if (!bed || String(bed.roomId) !== String(room._id) || bed.archivedAt || bed.operationalState !== 'Available') {
                    throw readinessError('Canonical housing readiness failed: a verified active Allotment references an invalid, archived, or unavailable Bed.');
                }
                if (assignmentsByBed.has(String(bed._id))) throw readinessError('Canonical housing readiness failed: a Bed has multiple active Allotments.');
                assignmentsByBed.add(String(bed._id));
            } else if (assignment.assignmentResolution !== 'legacy-unresolved' || assignment.bedId) {
                throw readinessError('Canonical housing readiness failed: an active legacy assignment has an invalid resolution state.');
            }
            if (!occupantNamesByRoom.has(String(room._id))) occupantNamesByRoom.set(String(room._id), []);
            occupantNamesByRoom.get(String(room._id)).push(student.name);
        }

        for (const room of rooms.filter((item) => !item.archivedAt)) {
            const active = assignmentsByRoom.get(String(room._id)) || [];
            const unavailableBeds = (bedsByRoom.get(String(room._id)) || []).filter((bed) => !bed.archivedAt && bed.operationalState === 'Maintenance').length;
            const actualNames = [...(room.occupants || [])].sort();
            const expectedNames = [...(occupantNamesByRoom.get(String(room._id)) || [])].sort();
            const expectedStatus = computeRoomStatus(room);
            if (active.length !== room.occupied || unavailableBeds !== room.unavailable
                || JSON.stringify(actualNames) !== JSON.stringify(expectedNames) || room.status !== expectedStatus) {
                throw readinessError('Canonical housing readiness failed: Room occupancy projections do not match canonical Beds and Allotments. Reconcile data before starting HMS.');
            }
        }
        return true;
    } catch (error) {
        if (error?.name === 'DatabaseReadinessError') throw error;
        throw readinessError('Canonical housing readiness failed: required Hostel, Room, Bed, Student, or Allotment records could not be verified. Complete the reviewed housing migration before starting HMS.');
    }
};

module.exports = {
    numericSuffixSequence,
    verifyHousingReadiness,
    verifyIdentifierCounterReadiness,
    verifyTransactionReadiness
};
