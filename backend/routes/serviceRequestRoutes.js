'use strict';
const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createServiceRequestController } = require('../controllers/serviceRequestController');

const createServiceRequestRouter = ({ controller = createServiceRequestController(), authenticate = requireAuth, roleGuard = requireRole } = {}) => {
    const router = express.Router();
    router.use(authenticate);
    router.get('/', roleGuard('student', 'admin', 'warden'), controller.list);
    router.post('/', roleGuard('student'), controller.submit);
    router.post('/:id/cancel', roleGuard('student'), controller.cancel);
    for (const action of ['approve', 'reject', 'start', 'complete']) {
        router.post('/:id/' + action, roleGuard('admin', 'warden'), controller[action]);
    }
    return router;
};
const router = createServiceRequestRouter();
router.createServiceRequestRouter = createServiceRequestRouter;
module.exports = router;
