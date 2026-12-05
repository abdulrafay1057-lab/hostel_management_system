const { verifyToken } = require('../utils/auth');
const User = require('../models/User');
const mongoose = require('mongoose');

const unauthorized = (res) => res.status(401).json({
    success: false,
    message: 'Authentication required. Please sign in again.'
});

const requireAuth = async (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return unauthorized(res);

    const decoded = verifyToken(token);
    if (!decoded || typeof decoded.id !== 'string' || !/^[a-f\d]{24}$/i.test(decoded.id) || !mongoose.Types.ObjectId.isValid(decoded.id)) {
        return unauthorized(res);
    }

    try {
        const user = await User.findById(decoded.id).select('_id name email role isActive studentId');
        if (!user || user.isActive === false) return unauthorized(res);

        req.user = user;
        return next();
    } catch (error) {
        return next(error);
    }
};

const requireRole = (...roles) => {
    const allowedRoles = new Set(roles.flat());

    return (req, res, next) => {
        if (!req.user) return unauthorized(res);
        if (!allowedRoles.has(req.user.role)) {
            return res.status(403).json({ success: false, message: 'You do not have permission to perform this action.' });
        }
        return next();
    };
};

module.exports = { requireAuth, requireRole };
