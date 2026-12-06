const express = require('express');
const { requireAuth } = require('../middleware/authMiddleware');
const { listRoomBeds, changeBedMaintenance, archiveBedController } = require('../controllers/bedController');

const router = express.Router();
router.use(requireAuth);
router.get('/rooms/:roomId', listRoomBeds);
router.patch('/:bedId/maintenance', changeBedMaintenance);
router.post('/:bedId/archive', archiveBedController);

module.exports = router;
