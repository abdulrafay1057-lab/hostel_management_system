const express = require('express');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/authMiddleware');
const { createStaffAccount, listStaffAccounts, disableStaffAccount } = require('../controllers/accountController');

router.use(requireAuth, requireRole('admin'));
router.get('/staff', listStaffAccounts);
router.post('/staff', createStaffAccount);
router.patch('/staff/:id/disable', disableStaffAccount);

module.exports = router;
