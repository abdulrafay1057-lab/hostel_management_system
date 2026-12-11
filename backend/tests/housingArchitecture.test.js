'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const { generateBedLabels } = require('../utils/bedLabels');
const Hostel = require('../models/Hostel');
const Room = require('../models/Room');
const Bed = require('../models/Bed');
const Allotment = require('../models/Allotment');
const { allocateStudent, allocateByRoomNumber, releaseStudentAllotment, setBedMaintenance, lockRoomCapacity } = require('../utils/allotments');
const { verifyHousingReadiness } = require('../config/databaseReadiness');
const { computeRoomStatus } = require('../utils/roomHelpers');
const { isRetryableTransactionConflict, sendTransactionError } = require('../utils/transactions');

const evaluateCapacityStatus = (expression, document) => {
    if (Array.isArray(expression)) return expression.map((item) => evaluateCapacityStatus(item, document));
    if (typeof expression === 'string') return expression.startsWith('$') ? document[expression.slice(1)] : expression;
    if (expression === null || typeof expression !== 'object') return expression;
    if (Object.hasOwn(expression, '$ifNull')) {
        const [value, fallback] = expression.$ifNull.map((item) => evaluateCapacityStatus(item, document));
        return value ?? fallback;
    }
    if (Object.hasOwn(expression, '$add')) return expression.$add.map((item) => evaluateCapacityStatus(item, document)).reduce((sum, value) => sum + value, 0);
    if (Object.hasOwn(expression, '$eq')) {
        const [left, right] = expression.$eq.map((item) => evaluateCapacityStatus(item, document));
        return left === right;
    }
    if (Object.hasOwn(expression, '$gt')) {
        const [left, right] = expression.$gt.map((item) => evaluateCapacityStatus(item, document));
        return left > right;
    }
    if (Object.hasOwn(expression, '$lt')) {
        const [left, right] = expression.$lt.map((item) => evaluateCapacityStatus(item, document));
        return left < right;
    }
    if (Object.hasOwn(expression, '$gte')) {
        const [left, right] = expression.$gte.map((item) => evaluateCapacityStatus(item, document));
        return left >= right;
    }
    if (Object.hasOwn(expression, '$and')) return expression.$and.every((item) => evaluateCapacityStatus(item, document));
    if (Object.hasOwn(expression, '$cond')) {
        const [condition, whenTrue, whenFalse] = expression.$cond;
        return evaluateCapacityStatus(condition, document)
            ? evaluateCapacityStatus(whenTrue, document)
            : evaluateCapacityStatus(whenFalse, document);
    }
    throw new Error(`Unsupported room status expression: ${Object.keys(expression)[0]}`);
};

test('Room status is Full when every bed is occupied or unavailable, and Maintenance only when some remain', async () => {
    const originalFindOneAndUpdate = Room.findOneAndUpdate;
    const calls = [];
    Room.findOneAndUpdate = async (...args) => {
        calls.push(args);
        return { _id: new mongoose.Types.ObjectId() };
    };
    try {
        const session = { withTransaction: async () => undefined };
        await lockRoomCapacity(new mongoose.Types.ObjectId(), session, { unavailableDelta: 1 });
        const [filter, pipeline, options] = calls[0];
        assert.equal(options.session, session);
        assert.equal(options.updatePipeline, true);
        assert.deepEqual(filter.$expr, { $lte: [{ $add: [{ $add: [{ $ifNull: ['$occupied', 0] }, 0] }, { $add: [{ $ifNull: ['$unavailable', 0] }, 1] }] }, '$capacity'] });
        const status = pipeline[0].$set.status;
        assert.equal(evaluateCapacityStatus(status, { capacity: 3, occupied: 0, unavailable: 2 }), 'Full');
        assert.equal(evaluateCapacityStatus(status, { capacity: 3, occupied: 0, unavailable: 0 }), 'Maintenance');
        assert.equal(evaluateCapacityStatus(status, { capacity: 3, occupied: 1, unavailable: 0 }), 'Available');
    } finally {
        Room.findOneAndUpdate = originalFindOneAndUpdate;
    }
});

test('bed labels use immutable Excel-style alphabetic labels beyond Z', () => {
    assert.deepEqual(generateBedLabels(28), [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'AA', 'AB']);
    assert.throws(() => generateBedLabels(0), /positive safe integer/);
    assert.throws(() => generateBedLabels(1.5), /positive safe integer/);
});

test('canonical housing schemas declare required references, lifecycle state, and uniqueness', () => {
    assert.equal(Hostel.schema.path('code').options.required, true);
    assert.ok(Hostel.schema.indexes().some(([keys, options]) => keys.code === 1 && options.unique));
    assert.equal(Room.schema.path('hostelId').options.ref, 'Hostel');
    assert.ok(Room.schema.indexes().some(([keys, options]) => keys.hostelId === 1 && keys.number === 1 && options.unique));
    assert.ok(Room.schema.indexes().some(([keys, options]) => Object.keys(keys).length === 1 && keys.number === 1 && options.unique));
    assert.equal(Bed.schema.path('roomId').options.ref, 'Room');
    assert.equal(Bed.schema.path('label').options.immutable, true);
    assert.ok(Bed.schema.indexes().some(([keys, options]) => keys.roomId === 1 && keys.label === 1 && options.unique));
    assert.equal(Allotment.schema.path('studentId').options.ref, 'Student');
    assert.equal(Allotment.schema.path('roomId').options.ref, 'Room');
    assert.equal(Allotment.schema.path('bedId').options.ref, 'Bed');
    assert.equal(Allotment.schema.path('academicSessionId').options.ref, 'AcademicSession');
    assert.ok(Allotment.schema.indexes().some(([keys, options]) => keys.studentId === 1 && options.unique && options.partialFilterExpression?.status === 'active'));
    assert.ok(Allotment.schema.indexes().some(([keys, options]) => keys.bedId === 1 && options.unique && options.partialFilterExpression?.status === 'active'));
});

test('verified and legacy-unresolved allotments enforce distinct Bed references', async () => {
    const studentId = new mongoose.Types.ObjectId();
    const roomId = new mongoose.Types.ObjectId();
    const verifiedWithoutBed = new Allotment({ studentId, roomId, status: 'active', assignmentResolution: 'verified' });
    await assert.rejects(verifiedWithoutBed.validate(), (error) => Boolean(error.errors.bedId));
    const unresolvedWithBed = new Allotment({ studentId, roomId, bedId: new mongoose.Types.ObjectId(), status: 'active', assignmentResolution: 'legacy-unresolved' });
    await assert.rejects(unresolvedWithBed.validate(), (error) => Boolean(error.errors.bedId));
    const unknownHistoryDate = new Allotment({ studentId, roomId, assignmentResolution: 'legacy-unresolved', status: 'released' });
    await unknownHistoryDate.validate();
    assert.equal(unknownHistoryDate.assignedAt, undefined);
});

test('allotment writes reject missing transaction sessions before database access', async () => {
    const originalStudentLookup = mongoose.models.Student.findById;
    let lookups = 0;
    mongoose.models.Student.findById = () => { lookups += 1; throw new Error('database access must not occur without a session'); };
    try {
        await assert.rejects(allocateStudent({ studentId: new mongoose.Types.ObjectId(), roomId: new mongoose.Types.ObjectId(), bedId: new mongoose.Types.ObjectId() }), /transaction session/);
        await assert.rejects(allocateByRoomNumber({ studentId: new mongoose.Types.ObjectId(), roomNumber: '101' }), /transaction session/);
        await assert.rejects(releaseStudentAllotment({ studentId: new mongoose.Types.ObjectId() }), /transaction session/);
        await assert.rejects(setBedMaintenance({ bedId: new mongoose.Types.ObjectId(), maintenance: true }), /transaction session/);
        assert.equal(lookups, 0);
    } finally {
        mongoose.models.Student.findById = originalStudentLookup;
    }
});

const housingModels = ({ room, beds, allotments, student, students, hostel = { _id: room?.hostelId, code: 'H01', status: 'Active', archivedAt: null } }) => ({
    hostelModel: {
        findOne: () => ({ lean: async () => hostel }),
        find: () => ({ select() { return this; }, lean: async () => [hostel] })
    },
    roomModel: { find: () => ({ lean: async () => room ? [room] : [] }) },
    bedModel: { find: () => ({ lean: async () => beds || [] }) },
    allotmentModel: { find: () => ({ lean: async () => allotments || [] }) },
    studentModel: {
        findById: (id) => ({ lean: async () => students?.find((item) => String(item._id) === String(id)) || student }),
        find: () => ({ select() { return this; }, lean: async () => students || (student ? [student] : []) })
    }
});

test('housing readiness accepts canonical projections and capacity-reserving unresolved assignments', async () => {
    const hostelId = new mongoose.Types.ObjectId();
    const roomId = new mongoose.Types.ObjectId();
    const studentId = new mongoose.Types.ObjectId();
    const beds = [0, 1].map(() => ({ _id: new mongoose.Types.ObjectId(), roomId, operationalState: 'Available', archivedAt: null }));
    const room = { _id: roomId, hostelId, number: '101', capacity: 2, occupied: 1, unavailable: 0, status: 'Available', occupants: ['Legacy Student'], archivedAt: null };
    const allotment = { studentId, roomId, bedId: null, status: 'active', assignmentResolution: 'legacy-unresolved' };
    const models = housingModels({ room, beds, allotments: [allotment], student: { _id: studentId, name: 'Legacy Student', roomNumber: '101', isArchived: false } });
    assert.equal(await verifyHousingReadiness(models), true);
});

test('housing readiness matches canonical Room status for unavailable, occupied, and available capacity', async () => {
    const hostelId = new mongoose.Types.ObjectId();
    const scenarios = [
        {
            label: 'fully unavailable Room', capacity: 2, occupied: 0, unavailable: 2,
            status: 'Full', occupants: [], maintenanceBeds: 2, assigned: []
        },
        {
            label: 'partially unavailable empty Room', capacity: 3, occupied: 0, unavailable: 1,
            status: 'Maintenance', occupants: [], maintenanceBeds: 1, assigned: []
        },
        {
            label: 'fully occupied Room', capacity: 2, occupied: 2, unavailable: 0,
            status: 'Full', occupants: ['Occupied One', 'Occupied Two'], maintenanceBeds: 0,
            assigned: ['Occupied One', 'Occupied Two']
        },
        {
            label: 'ordinary available Room', capacity: 2, occupied: 0, unavailable: 0,
            status: 'Available', occupants: [], maintenanceBeds: 0, assigned: []
        }
    ];

    for (const [index, scenario] of scenarios.entries()) {
        const roomId = new mongoose.Types.ObjectId();
        const students = scenario.assigned.map((name) => ({
            _id: new mongoose.Types.ObjectId(), name, roomNumber: `MIG-${index}`, isArchived: false
        }));
        const room = {
            _id: roomId, hostelId, number: `MIG-${index}`, capacity: scenario.capacity,
            occupied: scenario.occupied, unavailable: scenario.unavailable, status: scenario.status,
            occupants: scenario.occupants, archivedAt: null
        };
        const beds = Array.from({ length: scenario.capacity }, (_, bedIndex) => ({
            _id: new mongoose.Types.ObjectId(), roomId,
            operationalState: bedIndex < scenario.maintenanceBeds ? 'Maintenance' : 'Available', archivedAt: null
        }));
        const allotments = students.map((student) => ({
            studentId: student._id, roomId, bedId: null, status: 'active', assignmentResolution: 'legacy-unresolved'
        }));
        assert.equal(computeRoomStatus(room), scenario.status, `${scenario.label} canonical calculation`);
        assert.equal(await verifyHousingReadiness(housingModels({ room, beds, allotments, students })), true, scenario.label);
    }
});

test('housing readiness rejects mismatched Room projections before startup', async () => {
    const hostelId = new mongoose.Types.ObjectId();
    const roomId = new mongoose.Types.ObjectId();
    const studentId = new mongoose.Types.ObjectId();
    const room = { _id: roomId, hostelId, number: '102', capacity: 1, occupied: 0, unavailable: 0, status: 'Available', occupants: [], archivedAt: null };
    const allotment = { studentId, roomId, bedId: null, status: 'active', assignmentResolution: 'legacy-unresolved' };
    const models = housingModels({ room, beds: [{ _id: new mongoose.Types.ObjectId(), roomId, operationalState: 'Available' }], allotments: [allotment], student: { _id: studentId, name: 'Mismatch', roomNumber: '102', isArchived: false } });
    await assert.rejects(verifyHousingReadiness(models), /Room occupancy projections do not match/);
});

test('housing readiness rejects a Student room projection without a canonical active Allotment', async () => {
    const hostelId = new mongoose.Types.ObjectId();
    const roomId = new mongoose.Types.ObjectId();
    const studentId = new mongoose.Types.ObjectId();
    const room = { _id: roomId, hostelId, number: '103', capacity: 1, occupied: 0, unavailable: 0, status: 'Available', occupants: [], archivedAt: null };
    const student = { _id: studentId, name: 'Unlinked Assignment', roomNumber: '103', isArchived: false };
    const models = housingModels({ room, beds: [{ _id: new mongoose.Types.ObjectId(), roomId, operationalState: 'Available' }], allotments: [], student, students: [student] });
    await assert.rejects(verifyHousingReadiness(models), /Student room assignment has no matching active Allotment/);
});

test('recognized transaction write conflicts return a safe retry response without retrying uncertain commits', () => {
    const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
    const conflict = Object.assign(new Error('private server detail'), { code: 112, codeName: 'WriteConflict' });
    assert.equal(isRetryableTransactionConflict(conflict), true);
    sendTransactionError(response, conflict, 'generic failure');
    assert.equal(response.statusCode, 409);
    assert.match(response.body.message, /concurrent database change/);
    assert.doesNotMatch(JSON.stringify(response.body), /private server detail/);
    const uncertainCommit = { hasErrorLabel: (label) => label === 'UnknownTransactionCommitResult' };
    assert.equal(isRetryableTransactionConflict(uncertainCommit), false);
});
