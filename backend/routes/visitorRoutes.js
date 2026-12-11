'use strict';

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createVisitorController } = require('../controllers/visitorController');

const createVisitorRouter = ({ controller = createVisitorController(), authenticate = requireAuth, roleGuard = requireRole } = {}) => {
    const router = express.Router();
    router.use(authenticate);
    router.post('/', roleGuard('student', 'admin', 'warden', 'security_staff'), controller.register);
    router.get('/me', roleGuard('student'), controller.listOwn);
    router.get('/eligible-hosts', roleGuard('admin', 'warden', 'security_staff'), controller.searchEligibleHosts);
    router.get('/', roleGuard('admin', 'warden', 'office_staff', 'security_staff'), controller.list);
    router.get('/:id', roleGuard('admin', 'warden', 'office_staff', 'security_staff', 'student'), controller.detail);
    router.post('/:id/check-in', roleGuard('admin', 'warden', 'security_staff'), controller.checkIn);
    router.post('/:id/check-out', roleGuard('admin', 'warden', 'security_staff'), controller.checkOut);
    router.post('/:id/deny', roleGuard('admin', 'warden', 'security_staff'), controller.deny);
    router.post('/:id/cancel', roleGuard('student', 'admin', 'warden'), controller.cancel);
    return router;
};

const router = createVisitorRouter();
router.createVisitorRouter = createVisitorRouter;
module.exports = router;
