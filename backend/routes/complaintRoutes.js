'use strict';

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createComplaintController } = require('../controllers/complaintController');

const createComplaintRouter = ({ controller = createComplaintController(), authenticate = requireAuth, roleGuard = requireRole } = {}) => {
    const router = express.Router();
    router.use(authenticate);

    // Static Student and management paths precede the dynamic complaint ID route.
    router.post('/', roleGuard('student'), controller.submit);
    router.get('/me', roleGuard('student'), controller.listOwn);
    router.get('/manage', roleGuard('admin', 'warden'), controller.listManaged);
    router.get('/manage/assignees', roleGuard('admin', 'warden'), controller.eligibleAssignees);
    router.post('/manage/:complaintId/assign', roleGuard('admin', 'warden'), controller.assign);
    router.post('/manage/:complaintId/start', roleGuard('admin', 'warden'), controller.start);
    router.post('/manage/:complaintId/request-information', roleGuard('admin', 'warden'), controller.requestInformation);
    router.post('/manage/:complaintId/internal-notes', roleGuard('admin', 'warden'), controller.addInternalNote);
    router.post('/manage/:complaintId/extend-deadline', roleGuard('admin', 'warden'), controller.extendDeadline);
    router.post('/manage/:complaintId/resolve', roleGuard('admin', 'warden'), controller.resolve);
    router.post('/manage/:complaintId/reject', roleGuard('admin', 'warden'), controller.reject);
    router.get('/:complaintId', roleGuard('student', 'admin', 'warden'), controller.detail);
    router.post('/:complaintId/respond', roleGuard('student'), controller.respond);
    router.post('/:complaintId/cancel', roleGuard('student'), controller.cancel);
    router.post('/:complaintId/accept-resolution', roleGuard('student'), controller.acceptResolution);
    router.post('/:complaintId/reopen', roleGuard('student'), controller.reopen);

    return router;
};

const router = createComplaintRouter();
router.createComplaintRouter = createComplaintRouter;
module.exports = router;
