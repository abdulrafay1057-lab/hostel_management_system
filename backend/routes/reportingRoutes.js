'use strict';

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createReportingController } = require('../controllers/reportingController');

const createReportingRouter = ({ controller = createReportingController(), authenticate = requireAuth, roleGuard = requireRole } = {}) => {
    const router = express.Router();
    router.use(authenticate);

    router.get('/financial/details', roleGuard('admin'), controller.financialDetails);
    router.get('/financial', roleGuard('admin', 'university_management'), controller.financial);
    router.get('/operational/details', roleGuard('admin'), controller.operationalDetails);
    router.get('/operational', roleGuard('admin', 'university_management'), controller.operational);
    router.get('/export', roleGuard('admin', 'university_management'), controller.exportCsv);
    return router;
};

const router = createReportingRouter();
router.createReportingRouter = createReportingRouter;
module.exports = router;
