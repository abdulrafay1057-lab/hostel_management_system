const mongoose = require('mongoose');
const Student = require('./models/Student');
const Room = require('./models/Room');
const Payment = require('./models/Payment');
const MaintenanceTicket = require('./models/MaintenanceTicket');
const Activity = require('./models/Activity');
const { withTransaction } = require('./utils/transactions');
const { allocateIdentifier } = require('./utils/identifiers');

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

const defaultModels = { Student, Room, Payment, MaintenanceTicket, Activity };
const stateError = () => Object.assign(
    new Error('Development seeding requires empty sample collections or an already populated database; mixed partial data was left unchanged.'),
    { code: 'HMS_SEED_UNSAFE_STATE' }
);

const seedDatabase = async ({
    models = defaultModels,
    runTransaction = withTransaction,
    allocate = allocateIdentifier
} = {}) => {
    if (process.env.NODE_ENV !== 'development') {
        throw new Error('Sample data seeding is restricted to NODE_ENV=development.');
    }

    const seedRecoveryIds = {
        Student: sampleStudents.map(() => new mongoose.Types.ObjectId()),
        Room: sampleRooms.map(() => new mongoose.Types.ObjectId()),
        Payment: samplePayments.map(() => new mongoose.Types.ObjectId()),
        MaintenanceTicket: sampleTickets.map(() => new mongoose.Types.ObjectId()),
        Activity: sampleActivity.map(() => new mongoose.Types.ObjectId())
    };
    let writesStarted = false;

    try {
        return await runTransaction(async (session) => {
            const collections = [models.Student, models.Room, models.Payment, models.MaintenanceTicket, models.Activity];
            const counts = [];
            for (const model of collections) {
                counts.push(await model.countDocuments({}, { session }));
            }

            if (counts.every((count) => count > 0)) {
                return { seeded: false, reason: 'existing-data' };
            }
            if (counts.some((count) => count > 0)) throw stateError();

            writesStarted = true;
            const students = await models.Student.insertMany(
                sampleStudents.map((student, index) => ({ ...student, _id: seedRecoveryIds.Student[index] })),
                { session }
            );
            const rooms = await models.Room.insertMany(
                sampleRooms.map((room, index) => ({ ...room, _id: seedRecoveryIds.Room[index] })),
                { session }
            );
            const studentsByRegistration = new Map(students.map((student) => [student.registrationNumber, student]));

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
                    Room: rooms.map(({ _id }) => _id),
                    Payment: insertedPayments.map(({ _id }) => _id),
                    MaintenanceTicket: insertedTickets.map(({ _id }) => _id),
                    Activity: activities.map(({ _id }) => _id)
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

module.exports = seedDatabase;

if (require.main === module) {
    if (process.env.NODE_ENV !== 'development') {
        console.error('Sample data seeding is restricted to NODE_ENV=development.');
        process.exitCode = 1;
    } else {
        const connectDB = require('./config/db');
        const { verifyIndexReadiness } = require('./config/indexReadiness');
        const { verifyIdentifierCounterReadiness, verifyTransactionReadiness } = require('./config/databaseReadiness');

        connectDB()
            .then(() => verifyTransactionReadiness())
            .then(() => verifyIndexReadiness())
            .then(() => verifyIdentifierCounterReadiness())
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
