const mongoose = require('mongoose');
const Student = require('./models/Student');
const Room = require('./models/Room');
const Payment = require('./models/Payment');
const MaintenanceTicket = require('./models/MaintenanceTicket');
const Activity = require('./models/Activity');
const Hostel = require('./models/Hostel');
const Bed = require('./models/Bed');
const Allotment = require('./models/Allotment');
const IdentityClaim = require('./models/IdentityClaim');
const { generateBedLabels } = require('./utils/bedLabels');
const { withTransaction } = require('./utils/transactions');
const { allocateIdentifier } = require('./utils/identifiers');
const identityClaims = require('./utils/identityClaims');
const logActivity = require('./utils/logActivity');
const { normalizeRegistrationNumberKey, normalizeEmailKey } = require('./utils/canonicalIdentity');
const { assertIdentityReady: defaultAssertIdentityReady } = require('./config/identityReadiness');

const sampleStudents = [
    { name: 'Amara Okafor', registrationNumber: 'REG-2201', email: 'amara.okafor@uni.edu', phone: '+1 555-0101', department: 'Computer Science', roomNumber: '101' },
    { name: 'Lena Fischer', registrationNumber: 'REG-2204', email: 'lena.fischer@uni.edu', phone: '+1 555-0102', department: 'Engineering', roomNumber: '101' },
    { name: 'Noah Bennett', registrationNumber: 'REG-2207', email: 'noah.bennett@uni.edu', phone: '+1 555-0103', department: 'Business', roomNumber: '102' },
    { name: 'Priya Raman', registrationNumber: 'REG-2215', email: 'priya.raman@uni.edu', phone: '+1 555-0104', department: 'Medicine', roomNumber: '103' },
    { name: 'Diego Alvarez', registrationNumber: 'REG-2230', email: 'diego.alvarez@uni.edu', phone: '+1 555-0105', department: 'Engineering', roomNumber: '201' },
    { name: 'Hana Sato', registrationNumber: 'REG-2233', email: 'hana.sato@uni.edu', phone: '+1 555-0106', department: 'Natural Sciences', roomNumber: '201' },
    { name: 'Omar Haddad', registrationNumber: 'REG-2241', email: 'omar.haddad@uni.edu', phone: '+1 555-0107', department: 'Law', roomNumber: '301' },
    { name: 'Chloe Martin', registrationNumber: 'REG-2245', email: 'chloe.martin@uni.edu', phone: '+1 555-0108', department: 'Arts & Humanities', roomNumber: null }
];

const sampleRooms = [
    { number: '101', type: 'Double', floor: 1, capacity: 2, occupied: 2, unavailable: 0, status: 'Full', occupants: ['Amara Okafor', 'Lena Fischer'] },
    { number: '102', type: 'Double', floor: 1, capacity: 2, occupied: 1, unavailable: 0, status: 'Available', occupants: ['Noah Bennett'] },
    { number: '103', type: 'Single', floor: 1, capacity: 1, occupied: 1, unavailable: 0, status: 'Full', occupants: ['Priya Raman'] },
    { number: '201', type: 'Triple', floor: 2, capacity: 3, occupied: 2, unavailable: 0, status: 'Available', occupants: ['Diego Alvarez', 'Hana Sato'] },
    { number: '202', type: 'Triple', floor: 2, capacity: 3, occupied: 0, unavailable: 1, status: 'Maintenance', occupants: [] },
    { number: '203', type: 'Double', floor: 2, capacity: 2, occupied: 0, unavailable: 0, status: 'Available', occupants: [] },
    { number: '301', type: 'Dorm', floor: 3, capacity: 6, occupied: 1, unavailable: 0, status: 'Available', occupants: ['Omar Haddad'] },
    { number: '302', type: 'Dorm', floor: 3, capacity: 6, occupied: 0, unavailable: 0, status: 'Available', occupants: [] }
];

const samplePayments = [
    { student: 'Amara Okafor', reg: 'REG-2201', description: 'Rent, June', amount: 450, date: '2025-06-01', status: 'Paid' },
    { student: 'Noah Bennett', reg: 'REG-2207', description: 'Rent, June', amount: 450, date: '2025-06-01', status: 'Paid' },
    { student: 'Priya Raman', reg: 'REG-2215', description: 'Rent, June', amount: 620, date: '2025-06-05', status: 'Overdue' },
    { student: 'Diego Alvarez', reg: 'REG-2230', description: 'Rent, June', amount: 380, date: '2025-06-01', status: 'Paid' },
    { student: 'Hana Sato', reg: 'REG-2233', description: 'Security deposit', amount: 200, date: '2025-05-28', status: 'Paid' },
    { student: 'Omar Haddad', reg: 'REG-2241', description: 'Rent, June', amount: 300, date: '2025-06-05', status: 'Overdue' },
    { student: 'Amara Okafor', reg: 'REG-2201', description: 'Rent, July', amount: 450, date: '2025-07-01', status: 'Upcoming' },
    { student: 'Noah Bennett', reg: 'REG-2207', description: 'Rent, July', amount: 450, date: '2025-07-01', status: 'Upcoming' }
];

const sampleTickets = [
    { room: '202', issue: 'Ceiling leak above the window', priority: 'High', date: '2025-06-12', status: 'In progress' },
    { room: '103', issue: 'Door lock sticks when closing', priority: 'Medium', date: '2025-06-10', status: 'Open' },
    { room: '301', issue: 'Two ceiling lights not working', priority: 'Low', date: '2025-06-08', status: 'Open' },
    { room: '101', issue: 'Wi-Fi drops every evening', priority: 'Medium', date: '2025-06-04', status: 'Resolved' },
    { room: 'Laundry', issue: 'Washer 2 out of order', priority: 'High', date: '2025-06-03', status: 'Open' }
];

const sampleActivity = [
    { text: 'Room 102 assigned to Noah Bennett', tone: 'brand' },
    { text: 'Payment of $450 received for Rent, June', tone: 'green' },
    { text: 'Maintenance request marked In progress', tone: 'amber' },
    { text: 'Reminder sent for 2 overdue payments', tone: 'red' }
];
const IDENTITY_MIGRATION_ACTIVITY = 'identity.migration.complete';

const defaultModels = { Hostel, Student, Room, Bed, Allotment, Payment, MaintenanceTicket, Activity, IdentityClaim };
const stateError = () => Object.assign(
    new Error('Development seeding requires empty sample collections or an already populated database; mixed partial data was left unchanged.'),
    { code: 'HMS_SEED_UNSAFE_STATE' }
);

const seedDatabase = async ({
    models = defaultModels,
    runTransaction = withTransaction,
    allocate = allocateIdentifier,
    claims = identityClaims,
    activityLogger = logActivity,
    assertIdentityReady = defaultAssertIdentityReady
} = {}) => {
    if (process.env.NODE_ENV !== 'development') {
        throw new Error('Sample data seeding is restricted to NODE_ENV=development.');
    }
    const seedRecoveryIds = {
        Hostel: new mongoose.Types.ObjectId(),
        Student: sampleStudents.map(() => new mongoose.Types.ObjectId()),
        Room: sampleRooms.map(() => new mongoose.Types.ObjectId()),
        Bed: sampleRooms.flatMap((room) => generateBedLabels(room.capacity).map(() => new mongoose.Types.ObjectId())),
        Allotment: sampleStudents.filter((student) => student.roomNumber).map(() => new mongoose.Types.ObjectId()),
        Payment: samplePayments.map(() => new mongoose.Types.ObjectId()),
        MaintenanceTicket: sampleTickets.map(() => new mongoose.Types.ObjectId()),
        Activity: sampleActivity.map(() => new mongoose.Types.ObjectId()),
        IdentityClaim: []
    };
    let writesStarted = false;

    try {
        return await runTransaction(async (session) => {
            const collections = [models.Hostel, models.Student, models.Room, models.Bed, models.Allotment, models.Payment, models.MaintenanceTicket, models.IdentityClaim];
            const counts = [];
            for (const model of collections) {
                counts.push(await model.countDocuments({}, { session }));
            }
            const existingSampleActivity = await models.Activity.countDocuments({
                $nor: [
                    { action: IDENTITY_MIGRATION_ACTIVITY },
                    { action: 'auth.login.failure', actorType: 'system', resourceType: 'authentication' }
                ]
            }, { session });
            const migrationActivityCount = await models.Activity.countDocuments({ action: IDENTITY_MIGRATION_ACTIVITY }, { session });

            if (migrationActivityCount > 1) throw stateError();
            if (counts.every((count) => count > 0) && existingSampleActivity > 0) {
                return { seeded: false, reason: 'existing-data' };
            }
            if (counts.some((count) => count > 0) || existingSampleActivity > 0) throw stateError();

            assertIdentityReady();

            writesStarted = true;
            const [hostel] = await models.Hostel.create([{
                _id: seedRecoveryIds.Hostel,
                code: 'H01',
                name: 'Harbor Hostel',
                status: 'Active'
            }], { session });
            const students = await models.Student.insertMany(
                sampleStudents.map((student, index) => ({ ...student, _id: seedRecoveryIds.Student[index], registrationNumberKey: normalizeRegistrationNumberKey(student.registrationNumber), email: normalizeEmailKey(student.email) })),
                { session }
            );
            const claimsCreated = [];
            const identityActivityIds = [];
            for (const student of students) {
                const registrationClaim = await claims.acquireStudentRegistrationClaim({ studentId: student._id, registrationNumber: student.registrationNumber, session });
                claimsCreated.push(registrationClaim);
                const registrationActivity = await activityLogger('Sample Student registration identity reserved', 'brand', {
                    session, required: true, actorType: 'system', actorName: 'Development sample seeder',
                    action: 'identity.registration.claim', resourceType: 'student', resourceId: student._id
                });
                if (registrationActivity?._id) identityActivityIds.push(registrationActivity._id);
                const emailClaim = await claims.acquireStudentEmailClaim({ studentId: student._id, email: student.email, session });
                claimsCreated.push(emailClaim);
                const emailActivity = await activityLogger('Sample Student email identity reserved', 'brand', {
                    session, required: true, actorType: 'system', actorName: 'Development sample seeder',
                    action: 'identity.email.claim', resourceType: 'student', resourceId: student._id
                });
                if (emailActivity?._id) identityActivityIds.push(emailActivity._id);
            }
            const roomIdsByNumber = new Map();
            const rooms = await models.Room.insertMany(
                sampleRooms.map((room, index) => ({ ...room, _id: seedRecoveryIds.Room[index], hostelId: hostel._id, allocationVersion: 0, archivedAt: null })),
                { session }
            );
            rooms.forEach((room) => roomIdsByNumber.set(room.number, room));
            const beds = [];
            let bedIdOffset = 0;
            const bedByRoomLabel = new Map();
            for (const roomData of sampleRooms) {
                const room = roomIdsByNumber.get(roomData.number);
                const assignedNames = students.filter((student) => student.roomNumber === room.number).map((student) => student.name).sort();
                const occupantNames = [...(roomData.occupants || [])].sort();
                if (JSON.stringify(assignedNames) !== JSON.stringify(occupantNames)) {
                    throw new Error('Seed Student assignments do not agree with Room occupant snapshots.');
                }
                const labels = generateBedLabels(roomData.capacity);
                for (let index = 0; index < labels.length; index += 1) {
                    const bed = {
                        _id: seedRecoveryIds.Bed[bedIdOffset++],
                        roomId: room._id,
                        label: labels[index],
                        operationalState: index < roomData.unavailable ? 'Maintenance' : 'Available'
                    };
                    beds.push(bed);
                    bedByRoomLabel.set(`${roomData.number}:${labels[index]}`, bed);
                }
            }
            const insertedBeds = await models.Bed.insertMany(beds, { session });
            const studentsByRegistration = new Map(students.map((student) => [student.registrationNumber, student]));

            const assignedByRoom = new Map();
            for (const student of students) {
                if (!student.roomNumber) continue;
                const room = roomIdsByNumber.get(student.roomNumber);
                if (!room) throw new Error('Seed Student references a missing Room.');
                assignedByRoom.set(student.roomNumber, (assignedByRoom.get(student.roomNumber) || 0) + 1);
            }
            for (const [number, count] of assignedByRoom) {
                const room = roomIdsByNumber.get(number);
                if (count !== room.occupied || count > room.capacity - room.unavailable) {
                    throw new Error('Seed Student assignments do not agree with Room occupancy or Bed inventory.');
                }
            }
            const allotments = [];
            const allocationCursor = new Map();
            for (const student of students) {
                if (!student.roomNumber) continue;
                const room = roomIdsByNumber.get(student.roomNumber);
                const next = allocationCursor.get(student.roomNumber) || 0;
                const bed = bedByRoomLabel.get(`${student.roomNumber}:${generateBedLabels(room.capacity)[next]}`);
                allocationCursor.set(student.roomNumber, next + 1);
                if (!bed) throw new Error('Seed Student has no matching Bed.');
                allotments.push({
                    _id: seedRecoveryIds.Allotment[allotments.length],
                    studentId: student._id,
                    roomId: room._id,
                    bedId: bed._id,
                    assignmentResolution: 'verified',
                    status: 'active',
                    assignedAt: new Date()
                });
            }
            const insertedAllotments = await models.Allotment.insertMany(allotments, { session });

            const payments = [];
            for (const payment of samplePayments) {
                const student = studentsByRegistration.get(payment.reg);
                if (!student) throw new Error('Seed student references are inconsistent.');
                payments.push({
                    ...payment,
                    student: student.name,
                    studentId: student._id,
                    _id: seedRecoveryIds.Payment[payments.length],
                    transactionId: await allocate('payment', { session })
                });
            }
            const insertedPayments = await models.Payment.insertMany(payments, { session });

            const tickets = [];
            for (const ticket of sampleTickets) {
                tickets.push({
                    ...ticket,
                    _id: seedRecoveryIds.MaintenanceTicket[tickets.length],
                    ticketId: await allocate('maintenance', { session })
                });
            }
            const insertedTickets = await models.MaintenanceTicket.insertMany(tickets, { session });
            const activities = await models.Activity.insertMany(
                sampleActivity.map((activity, index) => ({ ...activity, _id: seedRecoveryIds.Activity[index] })),
                { session }
            );
            return {
                seeded: true,
                createdIds: {
                    Student: students.map(({ _id }) => _id),
                    Hostel: [hostel._id],
                    Room: rooms.map(({ _id }) => _id),
                    Bed: insertedBeds.map(({ _id }) => _id),
                    Allotment: insertedAllotments.map(({ _id }) => _id),
                    Payment: insertedPayments.map(({ _id }) => _id),
                    MaintenanceTicket: insertedTickets.map(({ _id }) => _id),
                    Activity: [...activities.map(({ _id }) => _id), ...identityActivityIds],
                    IdentityClaim: claimsCreated.map(({ _id }) => _id)
                }
            };
        });
    } catch (error) {
        if (error?.code === 'HMS_SEED_UNSAFE_STATE') throw error;
        const failure = new Error(writesStarted
            ? 'Development seed did not complete. The transaction commit outcome may be uncertain; inspect the development database before retrying.'
            : 'Development seed preflight failed before writes began. Verify database readiness and seed data.');
        if (writesStarted) failure.seedRecoveryIds = seedRecoveryIds;
        throw failure;
    }
};

const validateDevelopmentSeedUri = ({ uri = process.env.MONGO_URI, env = process.env } = {}) => {
    if (env.NODE_ENV !== 'development' || typeof uri !== 'string') throw new Error('Development seed target verification failed; no seed writes were attempted.');
    let parsed;
    try { parsed = new URL(uri); } catch { throw new Error('Development seed target verification failed; no seed writes were attempted.'); }
    const query = [...parsed.searchParams.entries()];
    const validUri = parsed.protocol === 'mongodb:' && parsed.hostname === '127.0.0.1' && parsed.port === '27017'
        && parsed.pathname === '/hostel_management_system' && !parsed.username && !parsed.password && !parsed.hash
        && query.length === 1 && query[0][0] === 'replicaSet' && query[0][1] === 'hmsDevRs';
    if (!validUri) throw new Error('Development seeding is restricted to the verified local hmsDevRs development database. No seed writes were attempted.');
    return true;
};

const assertDevelopmentSeedTarget = ({ uri = process.env.MONGO_URI, env = process.env, connection = mongoose.connection } = {}) => {
    validateDevelopmentSeedUri({ uri, env });
    if (!connection?.db || connection.name !== 'hostel_management_system'
        || connection.db.databaseName !== 'hostel_management_system' || connection.host !== '127.0.0.1' || Number(connection.port) !== 27017) {
        throw new Error('Development seeding is restricted to the verified local hmsDevRs development database. No seed writes were attempted.');
    }
    return true;
};

module.exports = seedDatabase;
module.exports.assertDevelopmentSeedTarget = assertDevelopmentSeedTarget;
module.exports.validateDevelopmentSeedUri = validateDevelopmentSeedUri;

if (require.main === module) {
    require('./config/env');
    if (process.env.NODE_ENV !== 'development') {
        console.error('Sample data seeding is restricted to NODE_ENV=development.');
        process.exitCode = 1;
    } else {
        let approvedUri = true;
        try {
            validateDevelopmentSeedUri();
        } catch (error) {
            console.error(error.message);
            process.exitCode = 1;
            approvedUri = false;
        }
        if (approvedUri) {
            const connectDB = require('./config/db');
            const { verifyIndexReadiness } = require('./config/indexReadiness');
            const { verifyIdentifierCounterReadiness, verifyTransactionReadiness } = require('./config/databaseReadiness');
            const { verifyIdentityReadiness } = require('./config/identityReadiness');

            connectDB()
                .then(() => assertDevelopmentSeedTarget())
                .then(() => verifyTransactionReadiness())
                .then(() => verifyIndexReadiness())
                .then(() => verifyIdentifierCounterReadiness())
                .then(() => verifyIdentityReadiness())
                .then(() => seedDatabase())
                .then((result) => {
                    if (result.seeded) console.log('Development sample data seeded.');
                    else console.log('Development sample data already exists; no records were changed.');
                })
                .catch((error) => {
                    console.error(error.message);
                    process.exitCode = 1;
                })
                .finally(() => mongoose.disconnect());
        }
    }
}
