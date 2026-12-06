const mongoose = require('mongoose');
const User = require('../models/User');
const { hashPassword } = require('../utils/auth');
const { isNewPasswordValid } = require('../utils/passwordPolicy');
const logActivity = require('../utils/logActivity');

const accountView = (user) => ({
    _id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive !== false,
    createdAt: user.createdAt
});

const createStaffAccount = async (req, res) => {
    const body = req.body || {};
    if (Object.prototype.hasOwnProperty.call(body, 'role') || Object.prototype.hasOwnProperty.call(body, 'studentId')) {
        return res.status(400).json({ success: false, message: 'Role and student link cannot be supplied when creating a staff account.' });
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body.password;
    if (!name || !email) {
        return res.status(400).json({ success: false, message: 'Name and valid email are required.' });
    }
    if (typeof password !== 'string') {
        return res.status(400).json({ success: false, message: 'Password must be a string containing 15 to 128 characters.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ success: false, message: 'A valid email address is required.' });
    }
    if (!isNewPasswordValid(password)) {
        return res.status(400).json({ success: false, message: 'Password must contain 15 to 128 characters.' });
    }

    try {
        if (await User.findOne({ email })) {
            return res.status(409).json({ success: false, message: 'An account with this email already exists.' });
        }
        const user = await User.create({
            name,
            email,
            passwordHash: await hashPassword(password),
            role: 'staff',
            isActive: true
        });
        await logActivity('Staff account created', 'brand', {
            actor: req.user, action: 'staff_account.create', resourceType: 'user', resourceId: user._id
        });
        return res.status(201).json({ success: true, data: accountView(user) });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ success: false, message: 'An account with this email already exists.' });
        }
        return res.status(500).json({ success: false, message: 'Unable to create the staff account.' });
    }
};

const listStaffAccounts = async (req, res) => {
    try {
        const users = await User.find({ role: 'staff' })
            .select('_id name email role isActive createdAt')
            .sort({ name: 1, _id: 1 });
        return res.status(200).json({ success: true, data: users.map(accountView) });
    } catch {
        return res.status(500).json({ success: false, message: 'Unable to retrieve staff accounts.' });
    }
};

const disableStaffAccount = async (req, res) => {
    const { id } = req.params;
    if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id) || !mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ success: false, message: 'A valid staff account ID is required.' });
    }
    if (String(req.user?._id) === id) {
        return res.status(400).json({ success: false, message: 'You cannot disable your own account.' });
    }

    try {
        const user = await User.findOneAndUpdate(
            { _id: id, role: 'staff' },
            { $set: { isActive: false } },
            { new: true, runValidators: true }
        ).select('_id name email role isActive createdAt');
        if (!user) {
            return res.status(404).json({ success: false, message: 'Staff account not found.' });
        }
        await logActivity('Staff account disabled', 'slate', {
            actor: req.user, action: 'staff_account.disable', resourceType: 'user', resourceId: user._id
        });
        return res.status(200).json({ success: true, data: accountView(user) });
    } catch {
        return res.status(500).json({ success: false, message: 'Unable to disable the staff account.' });
    }
};

module.exports = { createStaffAccount, listStaffAccounts, disableStaffAccount };
