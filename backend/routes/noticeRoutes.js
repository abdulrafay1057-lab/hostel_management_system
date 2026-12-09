'use strict';

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createNoticeController } = require('../controllers/noticeController');

const createNoticeRouter = ({ controller = createNoticeController(), authenticate = requireAuth, roleGuard = requireRole } = {}) => {
    const router = express.Router();
    router.use(authenticate);
    router.get('/manage', roleGuard('admin', 'warden'), controller.manageList);
    router.get('/manage/:id', roleGuard('admin', 'warden'), controller.manageDetail);
    router.get('/', controller.list);
    router.post('/', roleGuard('admin', 'warden'), controller.create);
    router.get('/:id', controller.detail);
    router.patch('/:id', roleGuard('admin', 'warden'), controller.edit);
    router.post('/:id/publish', roleGuard('admin', 'warden'), controller.publish);
    router.post('/:id/archive', roleGuard('admin', 'warden'), controller.archive);
    return router;
};

const router = createNoticeRouter();
router.createNoticeRouter = createNoticeRouter;
module.exports = router;
