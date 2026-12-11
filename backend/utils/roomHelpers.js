const Room = require('../models/Room');
const logActivity = require('./logActivity');

const computeRoomStatus = (room) => {
    const free = room.capacity - room.occupied - room.unavailable;
    if (room.occupied === 0 && room.unavailable > 0 && room.unavailable < room.capacity) {
        return 'Maintenance';
    }
    if (free <= 0) {
        return 'Full';
    }
    return 'Available';
};

const roomStatusPipelineStage = () => ({
    $set: {
        status: {
            $cond: [
                { $and: [{ $eq: [{ $ifNull: ['$occupied', 0] }, 0] }, { $gt: [{ $ifNull: ['$unavailable', 0] }, 0] }, { $lt: [{ $ifNull: ['$unavailable', 0] }, '$capacity'] }] },
                'Maintenance',
                { $cond: [{ $gte: [{ $add: [{ $ifNull: ['$occupied', 0] }, { $ifNull: ['$unavailable', 0] }] }, '$capacity'] }, 'Full', 'Available'] }
            ]
        }
    }
});

const releaseStudentFromCurrentRoom = async (student, { session, actor } = {}) => {
    if (!student.roomNumber) return null;
    const prevRoom = await Room.findOneAndUpdate(
        { number: student.roomNumber, occupied: { $gt: 0 }, occupants: student.name },
        [
            {
                $set: {
                    occupied: { $max: [0, { $subtract: ['$occupied', 1] }] },
                    occupants: {
                        $let: {
                            vars: { names: { $ifNull: ['$occupants', []] }, index: { $indexOfArray: [{ $ifNull: ['$occupants', []] }, { $literal: student.name }] } },
                            in: {
                                $cond: [
                                    { $gte: ['$$index', 0] },
                                    {
                                        $concatArrays: [
                                            { $cond: [{ $gt: ['$$index', 0] }, { $slice: ['$$names', 0, '$$index'] }, []] },
                                            { $slice: ['$$names', { $add: ['$$index', 1] }, { $size: '$$names' }] }
                                        ]
                                    },
                                    '$$names'
                                ]
                            }
                        }
                    }
                }
            },
            roomStatusPipelineStage()
        ],
        { new: true, session, updatePipeline: true }
    );
    if (!prevRoom) {
        throw Object.assign(new Error('Student room assignment is inconsistent.'), { status: 409 });
    }
    await logActivity('Student released from room assignment', 'slate', {
        session,
        required: Boolean(session),
        actor,
        action: 'room.student_release',
        resourceType: 'room',
        resourceId: prevRoom._id
    });
    return prevRoom;
};

const updateStudentNameInCurrentRoom = async (student, previousName, { session } = {}) => {
    if (!student.roomNumber || previousName === student.name) return null;
    const room = await Room.findOneAndUpdate(
        { number: student.roomNumber, occupied: { $gt: 0 }, occupants: previousName },
        [
            {
                $set: {
                    occupants: {
                        $let: {
                            vars: { names: { $ifNull: ['$occupants', []] }, index: { $indexOfArray: [{ $ifNull: ['$occupants', []] }, { $literal: previousName }] } },
                            in: {
                                $cond: [
                                    { $gte: ['$$index', 0] },
                                    {
                                        $concatArrays: [
                                            { $cond: [{ $gt: ['$$index', 0] }, { $slice: ['$$names', 0, '$$index'] }, []] },
                                            [{ $literal: student.name }],
                                            { $slice: ['$$names', { $add: ['$$index', 1] }, { $size: '$$names' }] }
                                        ]
                                    },
                                    '$$names'
                                ]
                            }
                        }
                    }
                }
            }
        ],
        { new: true, session, updatePipeline: true }
    );
    if (!room) {
        throw Object.assign(new Error('Student room assignment is inconsistent.'), { status: 409 });
    }
    return room;
};

const claimRoomBed = async (number, student, { session, actor } = {}) => {
    const room = await Room.findOneAndUpdate(
    {
        number,
        $expr: {
            $lt: [
                { $add: [{ $ifNull: ['$occupied', 0] }, { $ifNull: ['$unavailable', 0] }] },
                '$capacity'
            ]
        }
    },
    [
        {
            $set: {
                occupied: { $add: [{ $ifNull: ['$occupied', 0] }, 1] },
                occupants: { $concatArrays: [{ $ifNull: ['$occupants', []] }, [{ $literal: student.name }]] }
            }
        },
        roomStatusPipelineStage()
    ],
        { new: true, session, updatePipeline: true }
    );
    if (room) {
        await logActivity('Student assigned to room', 'brand', {
            session,
            required: Boolean(session),
            actor,
            action: 'room.student_assign',
            resourceType: 'room',
            resourceId: room._id
        });
    }
    return room;
};

const blockRoomBed = async (number, { session } = {}) => Room.findOneAndUpdate(
    {
        number,
        $expr: {
            $lt: [
                { $add: [{ $ifNull: ['$occupied', 0] }, { $ifNull: ['$unavailable', 0] }] },
                '$capacity'
            ]
        }
    },
    [
        { $set: { unavailable: { $add: [{ $ifNull: ['$unavailable', 0] }, 1] } } },
        roomStatusPipelineStage()
    ],
    { new: true, session, updatePipeline: true }
);

const releaseUnavailableBed = async (number, { session } = {}) => Room.findOneAndUpdate(
    { number, unavailable: { $gt: 0 } },
    [
        { $set: { unavailable: { $subtract: ['$unavailable', 1] } } },
        roomStatusPipelineStage()
    ],
    { new: true, session, updatePipeline: true }
);

module.exports = { blockRoomBed, claimRoomBed, computeRoomStatus, releaseStudentFromCurrentRoom, releaseUnavailableBed, roomStatusPipelineStage, updateStudentNameInCurrentRoom };
