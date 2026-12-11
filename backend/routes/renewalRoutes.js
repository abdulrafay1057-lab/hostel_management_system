'use strict';

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createRenewalController } = require('../controllers/renewalController');

const createRenewalRouter = ({ controller = createRenewalController(), authenticate = requireAuth, roleGuard = requireRole } = {}) => {
    const router = express.Router();
    router.use(authenticate);
    router.post('/', roleGuard('student'), controller.submit);
    router.get('/me', roleGuard('student'), controller.listOwn);
    router.get('/', roleGuard('admin', 'warden', 'office_staff'), controller.list);
    router.get('/:renewalId', roleGuard('admin', 'warden', 'office_staff', 'student'), controller.detail);
    router.post('/:renewalId/approve', roleGuard('admin', 'warden'), controller.approve);
    router.post('/:renewalId/reject', roleGuard('admin', 'warden'), controller.reject);
    router.post('/:renewalId/cancel', roleGuard('student'), controller.cancel);
    return router;
};

const router = createRenewalRouter();
router.createRenewalRouter = createRenewalRouter;
module.exports = router;
