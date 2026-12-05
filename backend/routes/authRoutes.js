const express = require('express');
const router = express.Router();
const { register, login, me, createRegistrationCode } = require('../controllers/authController');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { authRateLimit } = require('../middleware/securityMiddleware');

router.post('/register', authRateLimit, register);
router.post('/login', authRateLimit, login);
router.post('/registration-codes/:studentId', requireAuth, requireRole('admin'), createRegistrationCode);
router.get('/me', requireAuth, me);

module.exports = router;
