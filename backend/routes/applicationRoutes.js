const express = require('express');
const { config } = require('../config/env');
const { verifyApplicationIndexReadiness } = require('../config/applicationIndexReadiness');
const { createApplicationController } = require('../controllers/applicationController');
const { createApplicationReviewController } = require('../controllers/applicationReviewController');
const { createApplicationRecoveryController } = require('../controllers/applicationRecoveryController');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createRateLimiter } = require('../middleware/securityMiddleware');
const { assertIdentityReady: defaultAssertIdentityReady } = require('../config/identityReadiness');

const createApplicationRouter = ({
    featureEnabled = config.applicationsEnabled,
    verifyIndexes = verifyApplicationIndexReadiness,
    assertIdentityReady = defaultAssertIdentityReady,
    controller = createApplicationController(),
    reviewController = createApplicationReviewController(),
    recoveryController = createApplicationRecoveryController(),
    authenticate = requireAuth,
    roleGuard = requireRole,
    submissionLimiter = createRateLimiter({ max: 5, message: 'Too many application submissions. Please try again later.' }),
    trackingLimiter = createRateLimiter({ max: 20, message: 'Too many application tracking attempts. Please try again later.' }),
    recoveryLimiter = createRateLimiter({ max: 5, message: 'Too many credential recovery attempts. Please try again later.' })
} = {}) => {
    const router = express.Router();
    router.use((_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        if (featureEnabled !== true) {
            return res.status(503).json({ success: false, message: 'Application services are disabled pending controlled activation.' });
        }
        return next();
    });
    const indexGate = async (_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        try {
            assertIdentityReady();
        } catch {
            return res.status(503).json({ success: false, message: 'Application services are unavailable until canonical identity migration and indexes are verified.' });
        }
        try {
            await verifyIndexes();
            return next();
        } catch {
            return res.status(503).json({ success: false, message: 'Application services are unavailable until required indexes are verified.' });
        }
    };

    router.post('/track', trackingLimiter, indexGate, controller.track);
    router.post('/', submissionLimiter, indexGate, controller.submit);
    router.get('/', authenticate, roleGuard('admin', 'warden', 'office_staff'), indexGate, reviewController.getQueue);
    router.get('/:id', authenticate, roleGuard('admin', 'warden', 'office_staff'), indexGate, reviewController.getApplication);
    router.patch('/:id/review', authenticate, roleGuard('admin', 'warden', 'office_staff'), indexGate, reviewController.review);
    router.post('/:id/decision', authenticate, roleGuard('admin', 'warden'), indexGate, reviewController.decision);
    router.post('/:id/correct-verification', authenticate, roleGuard('admin'), indexGate, reviewController.correctVerification);
    router.post('/:id/recover-access', authenticate, roleGuard('admin'), recoveryLimiter, indexGate, recoveryController.recoverAccess);
    return router;
};

const router = createApplicationRouter();
router.createApplicationRouter = createApplicationRouter;
module.exports = router;
