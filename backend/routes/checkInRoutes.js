const express = require('express');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const {
    getCheckInRecords,
    processCheckIn,
    processCheckOut
} = require('../controllers/checkInController');

router.use(requireAuth);
router.get('/', requireRole('admin', 'warden', 'staff', 'office_staff', 'student'), getCheckInRecords);
router.post('/in', requireRole('admin', 'warden', 'staff', 'office_staff'), processCheckIn);
router.post('/out', requireRole('admin', 'warden', 'staff', 'office_staff'), processCheckOut);

module.exports = router;
