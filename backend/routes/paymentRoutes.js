const express = require('express');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const {
    getPayments,
    createPayment,
    updatePaymentStatus
} = require('../controllers/paymentController');

router.use(requireAuth);
router.get('/', requireRole('admin', 'warden', 'office_staff', 'staff', 'student'), getPayments);
router.post('/', requireRole('admin', 'warden', 'office_staff', 'staff'), createPayment);
router.patch('/:id', requireRole('admin', 'warden', 'office_staff', 'staff'), updatePaymentStatus);

module.exports = router;
