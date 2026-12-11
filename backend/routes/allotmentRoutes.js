const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const controller = require('../controllers/allotmentController');

const router = express.Router();
router.use(requireAuth);
router.get('/me', requireRole('student'), controller.listOwnAllotments);
router.get('/students/:studentId', controller.listStudentAllotments);
router.post('/', controller.createAllotment);
router.post('/:allotmentId/release', controller.releaseAllotment);
router.post('/:allotmentId/transfer', controller.transferAllotment);
router.post('/:allotmentId/resolve-legacy', controller.resolveLegacy);

module.exports = router;
