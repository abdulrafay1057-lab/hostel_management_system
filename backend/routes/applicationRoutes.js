const express = require('express');
const { config } = require('../config/env');
const { verifyApplicationIndexReadiness } = require('../config/applicationIndexReadiness');
const { createApplicationController } = require('../controllers/applicationController');
const { createApplicationReviewController } = require('../controllers/applicationReviewController');
const { createApplicationRecoveryController } = require('../controllers/applicationRecoveryController');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createRateLimiter, createSharedRateLimiter } = require('../middleware/securityMiddleware');
const { assertIdentityReady: defaultAssertIdentityReady } = require('../config/identityReadiness');

const createApplicationRateLimiters = ({
    settings = config,
    sharedRateLimiterFactory = createSharedRateLimiter,
    localRateLimiterFactory = createRateLimiter
} = {}) => {
    const submissionMessage = 'Too many application submissions. Please try again later.';
    const trackingMessage = 'Too many application tracking attempts. Please try again later.';
    if (settings.isVercelServerless) {
        const sharedOptions = {
            url: settings.authRateLimitRestUrl,
            token: settings.authRateLimitRestToken,
            keySecret: settings.jwtSecret,
            windowMs: 15 * 60 * 1000,
            unavailableMessage: 'Application services are temporarily unavailable.'
        };
        return {
            submissionLimiter: sharedRateLimiterFactory({
                ...sharedOptions,
                max: 5,
                keyPrefix: 'hms:public-application-submission:v1',
                message: submissionMessage
            }),
            trackingLimiter: sharedRateLimiterFactory({
                ...sharedOptions,
                max: 20,
                keyPrefix: 'hms:public-application-tracking:v1',
                message: trackingMessage
            })
        };
    }

    return {
        submissionLimiter: localRateLimiterFactory({ max: 5, message: submissionMessage }),
        trackingLimiter: localRateLimiterFactory({ max: 20, message: trackingMessage })
    };
};

const defaultApplicationRateLimiters = createApplicationRateLimiters();

const createApplicationRouter = ({
    featureEnabled = config.applicationsEnabled,
    verifyIndexes = verifyApplicationIndexReadiness,
    assertIdentityReady = defaultAssertIdentityReady,
    controller = createApplicationController(),
    reviewController = createApplicationReviewController(),
    recoveryController = createApplicationRecoveryController(),
    authenticate = requireAuth,
    roleGuard = requireRole,
    submissionLimiter = defaultApplicationRateLimiters.submissionLimiter,
    trackingLimiter = defaultApplicationRateLimiters.trackingLimiter,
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
router.createApplicationRateLimiters = createApplicationRateLimiters;
module.exports = router;
