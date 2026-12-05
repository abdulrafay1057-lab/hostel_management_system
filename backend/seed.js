const Student = require('./models/Student');
const Room = require('./models/Room');
const Payment = require('./models/Payment');
const MaintenanceTicket = require('./models/MaintenanceTicket');
const Activity = require('./models/Activity');

const seedDatabase = async () => {
    if (process.env.NODE_ENV !== 'development') {
        throw new Error('Sample data seeding is restricted to NODE_ENV=development.');
    }

    try {
        const studentCount = await Student.countDocuments();
        if (studentCount === 0) {
            await Student.insertMany([
                { name: 'Amara Okafor', registrationNumber: 'REG-2201', email: 'amara.okafor@uni.edu', phone: '+1 555-0101', department: 'Computer Science', roomNumber: '101' },
                { name: 'Lena Fischer', registrationNumber: 'REG-2204', email: 'lena.fischer@uni.edu', phone: '+1 555-0102', department: 'Engineering', roomNumber: '101' },
                { name: 'Noah Bennett', registrationNumber: 'REG-2207', email: 'noah.bennett@uni.edu', phone: '+1 555-0103', department: 'Business', roomNumber: '102' },
                { name: 'Priya Raman', registrationNumber: 'REG-2215', email: 'priya.raman@uni.edu', phone: '+1 555-0104', department: 'Medicine', roomNumber: '103' },
                { name: 'Diego Alvarez', registrationNumber: 'REG-2230', email: 'diego.alvarez@uni.edu', phone: '+1 555-0105', department: 'Engineering', roomNumber: '201' },
                { name: 'Hana Sato', registrationNumber: 'REG-2233', email: 'hana.sato@uni.edu', phone: '+1 555-0106', department: 'Natural Sciences', roomNumber: '201' },
                { name: 'Omar Haddad', registrationNumber: 'REG-2241', email: 'omar.haddad@uni.edu', phone: '+1 555-0107', department: 'Law', roomNumber: '301' },
                { name: 'Chloe Martin', registrationNumber: 'REG-2245', email: 'chloe.martin@uni.edu', phone: '+1 555-0108', department: 'Arts & Humanities', roomNumber: null }
            ]);
        }

        const roomCount = await Room.countDocuments();
        if (roomCount === 0) {
            await Room.insertMany([
                { number: '101', type: 'Double', floor: 1, capacity: 2, occupied: 2, unavailable: 0, status: 'Full', occupants: ['Amara Okafor', 'Lena Fischer'] },
                { number: '102', type: 'Double', floor: 1, capacity: 2, occupied: 1, unavailable: 0, status: 'Available', occupants: ['Noah Bennett'] },
                { number: '103', type: 'Single', floor: 1, capacity: 1, occupied: 1, unavailable: 0, status: 'Full', occupants: ['Priya Raman'] },
                { number: '201', type: 'Triple', floor: 2, capacity: 3, occupied: 2, unavailable: 0, status: 'Available', occupants: ['Diego Alvarez', 'Hana Sato'] },
                { number: '202', type: 'Triple', floor: 2, capacity: 3, occupied: 0, unavailable: 1, status: 'Maintenance', occupants: [] },
                { number: '203', type: 'Double', floor: 2, capacity: 2, occupied: 0, unavailable: 0, status: 'Available', occupants: [] },
                { number: '301', type: 'Dorm', floor: 3, capacity: 6, occupied: 1, unavailable: 0, status: 'Available', occupants: ['Omar Haddad'] },
                { number: '302', type: 'Dorm', floor: 3, capacity: 6, occupied: 0, unavailable: 0, status: 'Available', occupants: [] }
            ]);
        }

        const paymentCount = await Payment.countDocuments();
        if (paymentCount === 0) {
            const samplePayments = [
                { transactionId: 'TX-1042', student: 'Amara Okafor', reg: 'REG-2201', description: 'Rent, June', amount: 450, date: '2025-06-01', status: 'Paid' },
                { transactionId: 'TX-1041', student: 'Noah Bennett', reg: 'REG-2207', description: 'Rent, June', amount: 450, date: '2025-06-01', status: 'Paid' },
                { transactionId: 'TX-1040', student: 'Priya Raman', reg: 'REG-2215', description: 'Rent, June', amount: 620, date: '2025-06-05', status: 'Overdue' },
                { transactionId: 'TX-1039', student: 'Diego Alvarez', reg: 'REG-2230', description: 'Rent, June', amount: 380, date: '2025-06-01', status: 'Paid' },
                { transactionId: 'TX-1038', student: 'Hana Sato', reg: 'REG-2233', description: 'Security deposit', amount: 200, date: '2025-05-28', status: 'Paid' },
                { transactionId: 'TX-1037', student: 'Omar Haddad', reg: 'REG-2241', description: 'Rent, June', amount: 300, date: '2025-06-05', status: 'Overdue' },
                { transactionId: 'TX-1036', student: 'Amara Okafor', reg: 'REG-2201', description: 'Rent, July', amount: 450, date: '2025-07-01', status: 'Upcoming' },
                { transactionId: 'TX-1035', student: 'Noah Bennett', reg: 'REG-2207', description: 'Rent, July', amount: 450, date: '2025-07-01', status: 'Upcoming' }
            ];
            const students = await Student.find({ registrationNumber: { $in: samplePayments.map(({ reg }) => reg) } });
            const studentsByRegistration = new Map(students.map((student) => [student.registrationNumber, student]));
            const linkedPayments = samplePayments.flatMap((payment) => {
                const student = studentsByRegistration.get(payment.reg);
                return student ? [{ ...payment, studentId: student._id, student: student.name }] : [];
            });
            if (linkedPayments.length) await Payment.insertMany(linkedPayments);
        }

        const ticketCount = await MaintenanceTicket.countDocuments();
        if (ticketCount === 0) {
            await MaintenanceTicket.insertMany([
                { ticketId: 'MR-31', room: '202', issue: 'Ceiling leak above the window', priority: 'High', date: '2025-06-12', status: 'In progress' },
                { ticketId: 'MR-30', room: '103', issue: 'Door lock sticks when closing', priority: 'Medium', date: '2025-06-10', status: 'Open' },
                { ticketId: 'MR-29', room: '301', issue: 'Two ceiling lights not working', priority: 'Low', date: '2025-06-08', status: 'Open' },
                { ticketId: 'MR-28', room: '101', issue: 'Wi-Fi drops every evening', priority: 'Medium', date: '2025-06-04', status: 'Resolved' },
                { ticketId: 'MR-27', room: 'Laundry', issue: 'Washer 2 out of order', priority: 'High', date: '2025-06-03', status: 'Open' }
            ]);
        }

        const activityCount = await Activity.countDocuments();
        if (activityCount === 0) {
            await Activity.insertMany([
                { text: 'Room 102 assigned to Noah Bennett', tone: 'brand' },
                { text: 'Payment of $450 received for Rent, June', tone: 'green' },
                { text: 'Maintenance request MR-31 marked In progress', tone: 'amber' },
                { text: 'Reminder sent for 2 overdue payments', tone: 'red' }
            ]);
        }
    } catch (error) {
        throw new Error('Development seed failed. Verify database availability and seed data.');
    }
};

module.exports = seedDatabase;

if (require.main === module) {
    if (process.env.NODE_ENV !== 'development') {
        console.error('Sample data seeding is restricted to NODE_ENV=development.');
        process.exitCode = 1;
    } else {
        const mongoose = require('mongoose');
        const connectDB = require('./config/db');

        connectDB()
            .then(seedDatabase)
            .catch((error) => {
                console.error(error.message);
                process.exitCode = 1;
            })
            .finally(() => mongoose.disconnect());
    }
}
