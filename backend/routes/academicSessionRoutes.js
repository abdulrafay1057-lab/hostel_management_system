'use strict';

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createAcademicSessionController } = require('../controllers/academicSessionController');

const createAcademicSessionRouter = ({ controller = createAcademicSessionController(), authenticate = requireAuth, roleGuard = requireRole } = {}) => {
    const router = express.Router();
    router.get('/current', controller.current);
    router.get('/', authenticate, roleGuard('admin'), controller.list);
    router.post('/', authenticate, roleGuard('admin'), controller.create);
    router.get('/:sessionId', authenticate, roleGuard('admin'), controller.detail);
    router.patch('/:sessionId', authenticate, roleGuard('admin'), controller.edit);
    router.post('/:sessionId/activate', authenticate, roleGuard('admin'), controller.activate);
    router.post('/:sessionId/close', authenticate, roleGuard('admin'), controller.close);
    return router;
};

const router = createAcademicSessionRouter();
router.createAcademicSessionRouter = createAcademicSessionRouter;
module.exports = router;
