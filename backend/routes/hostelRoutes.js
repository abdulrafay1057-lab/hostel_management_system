const express = require('express');
const { requireAuth } = require('../middleware/authMiddleware');
const controller = require('../controllers/hostelController');

const router = express.Router();
router.use(requireAuth);
router.get('/', controller.getHostels);
router.post('/', controller.createHostel);
router.get('/:hostelId', controller.getHostel);
router.patch('/:hostelId', controller.updateHostel);
router.post('/:hostelId/archive', controller.archiveHostel);

module.exports = router;
