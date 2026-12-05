const express = require('express');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const {
    getPayments,
    createPayment,
    updatePaymentStatus
} = require('../controllers/paymentController');

router.use(requireAuth);
router.get('/', requireRole('admin', 'staff', 'student'), getPayments);
router.post('/', requireRole('admin', 'staff'), createPayment);
router.patch('/:id', requireRole('admin', 'staff'), updatePaymentStatus);

module.exports = router;
