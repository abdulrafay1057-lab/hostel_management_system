const express = require('express');
const router = express.Router();
const { register, login, logout, me, createRegistrationCode } = require('../controllers/authController');
const { requireAuth, requireLogoutAuth, requireRole } = require('../middleware/authMiddleware');
const { authRateLimit } = require('../middleware/securityMiddleware');

router.post('/register', authRateLimit, register);
router.post('/login', authRateLimit, login);
router.post('/logout', requireLogoutAuth, logout);
router.post('/registration-codes/:studentId', requireAuth, requireRole('admin'), createRegistrationCode);
router.get('/me', requireAuth, me);

module.exports = router;
