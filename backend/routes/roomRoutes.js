const express = require('express');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const {
    getRooms,
    createRoom,
    assignStudentToRoom,
    blockBed,
    releaseBed
} = require('../controllers/roomController');

router.use(requireAuth);
router.get('/', requireRole('admin', 'staff', 'student'), getRooms);
router.post('/', requireRole('admin', 'staff'), createRoom);
router.post('/:number/assign', requireRole('admin', 'staff'), assignStudentToRoom);
router.post('/:number/block', requireRole('admin', 'staff'), blockBed);
router.post('/:number/release', requireRole('admin', 'staff'), releaseBed);

module.exports = router;
