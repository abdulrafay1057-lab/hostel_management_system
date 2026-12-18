'use strict';
const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createHostelServiceController } = require('../controllers/hostelServiceController');
const createHostelServiceRouter = ({ controller = createHostelServiceController(), authenticate = requireAuth, roleGuard = requireRole } = {}) => {
    const router = express.Router();
    router.use(authenticate);
    router.get('/', roleGuard('admin', 'warden', 'student'), controller.list);
    router.post('/', roleGuard('admin', 'warden'), controller.create);
    router.patch('/:id', roleGuard('admin', 'warden'), controller.edit);
    return router;
};
const router = createHostelServiceRouter();
router.createHostelServiceRouter = createHostelServiceRouter;
module.exports = router;
