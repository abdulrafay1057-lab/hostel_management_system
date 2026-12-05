const Payment = require('../models/Payment');
const Student = require('../models/Student');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { allocateIdentifier } = require('../utils/identifiers');

const getPayments = async (req, res) => {
    try {
        if (req.user?.role === 'student') {
            if (!req.user.studentId) return res.status(200).json({ success: true, count: 0, data: [] });
            const payments = await Payment.find({ studentId: req.user.studentId }).sort({ createdAt: -1 });
            return res.status(200).json({ success: true, count: payments.length, data: payments });
        }
        if (denyUnlessRole(req, res, 'admin', 'staff')) return;
        const payments = await Payment.find().sort({ createdAt: -1 });
        res.status(200).json({ success: true, count: payments.length, data: payments });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the payment request.' });
    }
};

const createPayment = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'staff')) return;
    try {
        if (Object.prototype.hasOwnProperty.call(req.body, 'transactionId')) {
            return res.status(400).json({ success: false, message: 'Transaction IDs are assigned by the server.' });
        }
        const { student, reg, description, amount, date, status = 'Upcoming' } = req.body;
        if (!student || !reg || !description || amount === undefined || !date) {
            return res.status(400).json({ success: false, message: 'All payment fields are required.' });
        }
        const studentRecord = await Student.findOne({ registrationNumber: String(reg).trim() });
        if (!studentRecord) {
            return res.status(404).json({ success: false, message: 'Student not found for the supplied registration number.' });
        }
        const transactionId = await allocateIdentifier('payment');

        const payment = await Payment.create({
            transactionId,
            student: studentRecord.name,
            studentId: studentRecord._id,
            reg: studentRecord.registrationNumber,
            description,
            amount: Number(amount),
            date,
            status
        });

        await logActivity('Payment created', status === 'Paid' ? 'green' : status === 'Overdue' ? 'red' : 'brand', {
            actor: req.user, action: 'payment.create', resourceType: 'payment', resourceId: payment._id
        });

        res.status(201).json({ success: true, data: payment });
    } catch (error) {
        if (error.status === 503) return res.status(503).json({ success: false, message: 'Payment identifiers are unavailable. Contact the system administrator.' });
        res.status(400).json({ success: false, message: 'Unable to process the payment request.' });
    }
};

const updatePaymentStatus = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'staff')) return;
    try {
        const { status } = req.body;
        if (!['Paid', 'Overdue', 'Upcoming'].includes(status)) {
            return res.status(400).json({ success: false, message: 'Invalid payment status.' });
        }
        const payment = await Payment.findByIdAndUpdate(
            req.params.id,
            { status },
            { new: true, runValidators: true }
        );
        if (!payment) {
            return res.status(404).json({ success: false, message: 'Payment not found.' });
        }

        await logActivity('Payment status updated', status === 'Paid' ? 'green' : status === 'Overdue' ? 'red' : 'brand', {
            actor: req.user, action: 'payment.status.update', resourceType: 'payment', resourceId: payment._id
        });

        res.status(200).json({ success: true, data: payment });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to process the payment request.' });
    }
};

module.exports = {
    getPayments,
    createPayment,
    updatePaymentStatus
};
