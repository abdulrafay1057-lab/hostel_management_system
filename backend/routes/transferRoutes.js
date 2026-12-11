'use strict';

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createTransferController } = require('../controllers/transferController');

const createTransferRouter = ({ controller = createTransferController(), authenticate = requireAuth, roleGuard = requireRole } = {}) => {
    const router = express.Router();
    router.use(authenticate);
    router.post('/', roleGuard('student'), controller.submit);
    router.get('/me', roleGuard('student'), controller.listOwn);
    router.get('/available-beds', roleGuard('student'), controller.availableBeds);
    router.get('/', roleGuard('admin', 'warden', 'office_staff'), controller.list);
    router.get('/:transferId', roleGuard('admin', 'warden', 'office_staff', 'student'), controller.detail);
    router.post('/:transferId/approve', roleGuard('admin', 'warden'), controller.approve);
    router.post('/:transferId/reject', roleGuard('admin', 'warden'), controller.reject);
    router.post('/:transferId/cancel', roleGuard('student'), controller.cancel);
    return router;
};

const router = createTransferRouter();
router.createTransferRouter = createTransferRouter;
module.exports = router;
