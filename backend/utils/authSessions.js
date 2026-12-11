'use strict';

const crypto = require('node:crypto');
const AuthSession = require('../models/AuthSession');
const User = require('../models/User');
const logActivity = require('./logActivity');
const { signToken } = require('./auth');

const INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000;
const ABSOLUTE_EXPIRY_SECONDS = 7 * 24 * 60 * 60;
const hashSessionIdentifier = (identifier) => crypto.createHash('sha256').update(identifier).digest('hex');

const createAuthenticatedSession = async ({ user, session, AuthSessionModel = AuthSession, activityLogger = logActivity, now = new Date(), action = 'auth.session.create' }) => {
    const identifier = crypto.randomBytes(32).toString('base64url');
    const absoluteExpiresAt = new Date((Math.floor(now.getTime() / 1000) + ABSOLUTE_EXPIRY_SECONDS) * 1000);
    const [record] = await AuthSessionModel.create([{
        userId: user._id,
        sessionIdHash: hashSessionIdentifier(identifier),
        createdAt: now,
        lastActivityAt: now,
        absoluteExpiresAt
    }], { session });
    await activityLogger('Authentication session created', 'green', {
        session, required: true, actor: user, action,
        resourceType: 'auth_session', resourceId: record._id
    });
    const token = signToken({ id: String(user._id), sid: identifier }, ABSOLUTE_EXPIRY_SECONDS, now.getTime());
    return { token, record };
};

const touchActiveSession = async ({ userId, identifier, now = new Date(), AuthSessionModel = AuthSession }) => {
    if (typeof identifier !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(identifier)) return false;
    const result = await AuthSessionModel.updateOne({
        userId,
        sessionIdHash: hashSessionIdentifier(identifier),
        revokedAt: null,
        absoluteExpiresAt: { $gt: now },
        lastActivityAt: { $gt: new Date(now.getTime() - INACTIVITY_TIMEOUT_MS) }
    }, { $max: { lastActivityAt: now } });
    return result.matchedCount === 1 || result.n === 1;
};

const revokeUserSessions = async ({ userId, reason = 'account_disabled', session, now = new Date(), AuthSessionModel = AuthSession }) => AuthSessionModel.updateMany({
    userId,
    revokedAt: null
}, { $set: { revokedAt: now, revocationReason: reason } }, { session });

const revokeCurrentSession = async ({ userId, identifier, session, now = new Date(), AuthSessionModel = AuthSession, UserModel = User, activityLogger = logActivity }) => {
    const record = await AuthSessionModel.findOneAndUpdate({
        userId,
        sessionIdHash: hashSessionIdentifier(identifier),
        revokedAt: null
    }, { $set: { revokedAt: now, revocationReason: 'logout' } }, { new: true, session });
    if (!record) return false;
    const actor = await UserModel.findById(userId).session(session);
    await activityLogger('Authentication session revoked by logout', 'slate', {
        session, required: true, actor: actor || undefined, actorType: actor ? undefined : 'system',
        action: 'auth.logout', resourceType: 'auth_session', resourceId: record._id
    });
    return true;
};

module.exports = {
    ABSOLUTE_EXPIRY_SECONDS,
    INACTIVITY_TIMEOUT_MS,
    createAuthenticatedSession,
    hashSessionIdentifier,
    revokeCurrentSession,
    revokeUserSessions,
    touchActiveSession
};
