const express = require('express');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const {
    getTickets,
    createTicket,
    updateTicket,
    cancelOwnTicket
} = require('../controllers/maintenanceController');

router.use(requireAuth);
router.get('/', requireRole('admin', 'staff', 'student'), getTickets);
router.post('/', requireRole('admin', 'staff', 'student'), createTicket);
router.put('/:id', requireRole('admin', 'staff'), updateTicket);
router.patch('/:id/cancel', requireRole('student'), cancelOwnTicket);

module.exports = router;
