'use strict';

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createFeeController } = require('../controllers/feeController');
const { createFeeSettlementController } = require('../controllers/feeSettlementController');

const createFeeRouter = ({ controller = createFeeController(), settlements = createFeeSettlementController(), authenticate = requireAuth, roleGuard = requireRole } = {}) => {
    const router = express.Router();
    router.use(authenticate);

    router.get('/structures', roleGuard('admin'), controller.listStructures);
    router.post('/structures', roleGuard('admin'), controller.createStructure);
    router.patch('/structures/:structureId', roleGuard('admin'), controller.editStructure);

    router.post('/liabilities', roleGuard('admin'), controller.assessLiability);
    router.get('/liabilities/me', roleGuard('student'), controller.listOwnLiabilities);
    router.get('/liabilities', roleGuard('admin', 'office_staff'), controller.listLiabilities);
    router.get('/liabilities/:liabilityId', roleGuard('admin', 'office_staff', 'student'), controller.detailLiability);

    router.post('/liabilities/:liabilityId/settlements', roleGuard('admin', 'office_staff'), settlements.recordSettlement);
    router.post('/settlements/:transactionId/reverse', roleGuard('admin'), settlements.reverseSettlement);
    router.get('/receipts/me', roleGuard('student'), settlements.listOwnReceipts);
    router.get('/receipts', roleGuard('admin', 'office_staff'), settlements.listAuthorizedReceipts);
    router.get('/receipts/:transactionId', roleGuard('admin', 'office_staff', 'student'), settlements.getReceipt);
    return router;
};

const router = createFeeRouter();
router.createFeeRouter = createFeeRouter;
module.exports = router;
