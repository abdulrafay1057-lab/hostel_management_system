const express = require('express');
const router = express.Router();
const {
    getRooms,
    createRoom,
    assignStudentToRoom,
    blockBed,
    releaseBed,
    listHostelRooms,
    updateRoom,
    archiveRoom
} = require('../controllers/roomController');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');

router.use(requireAuth);
router.get('/', requireRole('admin', 'warden', 'staff', 'office_staff', 'student'), getRooms);
router.get('/hostel/:hostelId', requireRole('admin', 'warden', 'staff', 'office_staff'), listHostelRooms);
router.post('/', requireRole('admin', 'warden'), createRoom);
router.post('/:number/assign', requireRole('admin', 'warden', 'staff', 'office_staff'), assignStudentToRoom);
router.post('/:number/block', requireRole('admin', 'warden'), blockBed);
router.post('/:number/release', requireRole('admin', 'warden'), releaseBed);
router.patch('/:roomId', requireRole('admin', 'warden'), updateRoom);
router.post('/:roomId/archive', requireRole('admin', 'warden'), archiveRoom);

module.exports = router;
