const express = require('express');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { getActivity } = require('../controllers/activityController');

router.use(requireAuth, requireRole('admin'));
router.get('/', getActivity);

module.exports = router;
