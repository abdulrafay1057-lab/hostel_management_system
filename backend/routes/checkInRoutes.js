const express = require('express');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const {
    getCheckInRecords,
    processCheckIn,
    processCheckOut
} = require('../controllers/checkInController');

router.use(requireAuth);
router.get('/', requireRole('admin', 'staff', 'student'), getCheckInRecords);
router.post('/in', requireRole('admin', 'staff'), processCheckIn);
router.post('/out', requireRole('admin', 'staff'), processCheckOut);

module.exports = router;
