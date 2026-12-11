const { verifyToken } = require('../utils/auth');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const { touchActiveSession } = require('../utils/authSessions');
const mongoose = require('mongoose');

const unauthorized = (res) => res.status(401).json({
    success: false,
    message: 'Authentication required. Please sign in again.'
});

const createAuthMiddleware = ({ UserModel = User, AuthSessionModel = AuthSession, tokenVerifier = verifyToken, touchSession = touchActiveSession } = {}) => {
    const requireAuth = async (req, res, next) => {
        const authHeader = req.headers.authorization || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
        if (!token) return unauthorized(res);

        const decoded = tokenVerifier(token);
        if (!decoded || typeof decoded.id !== 'string' || !/^[a-f\d]{24}$/i.test(decoded.id)
            || !mongoose.Types.ObjectId.isValid(decoded.id) || typeof decoded.sid !== 'string'
            || !/^[A-Za-z0-9_-]{43}$/.test(decoded.sid)) return unauthorized(res);

        try {
            const validSession = await touchSession({ userId: new mongoose.Types.ObjectId(decoded.id), identifier: decoded.sid, AuthSessionModel });
            if (!validSession) return unauthorized(res);
            const user = await UserModel.findById(decoded.id).select('_id name email role isActive studentId');
            if (!user || user.isActive === false) return unauthorized(res);
            req.user = user;
            return next();
        } catch {
            return res.status(503).json({ success: false, message: 'Authentication services are temporarily unavailable.' });
        }
    };

    // This narrow middleware authenticates only the idempotent logout capability. It
    // does not authorize application requests or refresh session activity.
    const requireLogoutAuth = (req, res, next) => {
        const authHeader = req.headers.authorization || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
        const decoded = token && tokenVerifier(token);
        if (!decoded || typeof decoded.id !== 'string' || !/^[a-f\d]{24}$/i.test(decoded.id)
            || !mongoose.Types.ObjectId.isValid(decoded.id) || typeof decoded.sid !== 'string'
            || !/^[A-Za-z0-9_-]{43}$/.test(decoded.sid)) return unauthorized(res);
        req.logoutPrincipal = { userId: new mongoose.Types.ObjectId(decoded.id), identifier: decoded.sid };
        return next();
    };
    return { requireAuth, requireLogoutAuth };
};

const { requireAuth, requireLogoutAuth } = createAuthMiddleware();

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

module.exports = { createAuthMiddleware, requireAuth, requireLogoutAuth, requireRole };
