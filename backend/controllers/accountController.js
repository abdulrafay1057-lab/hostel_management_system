const mongoose = require('mongoose');
const User = require('../models/User');
const Student = require('../models/Student');
const AuthSession = require('../models/AuthSession');
const { hashPassword } = require('../utils/auth');
const { isNewPasswordValid } = require('../utils/passwordPolicy');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const identityClaims = require('../utils/identityClaims');
const { normalizeEmailKey } = require('../utils/canonicalIdentity');
const { assertIdentityReady: defaultAssertIdentityReady } = require('../config/identityReadiness');
const { INSTITUTIONAL_POSITIONS, POSITION_ROLES, canHavePosition, validPosition, positionForUser } = require('../utils/institutionalPositions');

const PROVISIONABLE_ROLES = Object.freeze(['warden', 'office_staff', 'security_staff', 'university_management']);
const MANAGED_STAFF_ROLES = Object.freeze([...PROVISIONABLE_ROLES, 'staff']);

const accountView = (user) => ({
    _id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    institutionalPosition: positionForUser(user),
    isActive: user.isActive !== false,
    createdAt: user.createdAt
});

const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null));

const createAccountController = ({
    UserModel = User,
    StudentModel = Student,
    AuthSessionModel = AuthSession,
    passwordHasher = hashPassword,
    activityLogger = logActivity,
    transaction = withTransaction,
    claims = identityClaims,
    assertIdentityReady = defaultAssertIdentityReady
} = {}) => {
    const createStaffAccount = async (req, res) => {
        if (denyUnlessRole(req, res, 'admin')) return;
        try { assertIdentityReady(); } catch (error) { return sendTransactionError(res, error, 'Unable to create the institutional staff account.'); }
        const body = req.body;
        const allowed = ['name', 'email', 'password', 'role', 'institutionalPosition'];
        if (!isPlainObject(body) || Object.keys(body).some((key) => !allowed.includes(key))) {
            return res.status(400).json({ success: false, message: 'Account details contain unsupported fields.' });
        }

        const name = typeof body.name === 'string' ? body.name.trim() : '';
        let email;
        try { email = normalizeEmailKey(body.email); } catch {
            return res.status(400).json({ success: false, message: 'Name and valid email are required.' });
        }
        const password = body.password;
        const role = body.role;
        if (!name || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name) || !email || email.length > 254
            || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ success: false, message: 'Name and valid email are required.' });
        }
        if (typeof role !== 'string' || !PROVISIONABLE_ROLES.includes(role)) {
            return res.status(400).json({ success: false, message: 'A supported institutional staff role is required.' });
        }
        if (body.institutionalPosition !== undefined && (!validPosition(body.institutionalPosition)
            || (body.institutionalPosition !== null && !canHavePosition(role)))) {
            return res.status(400).json({ success: false, message: 'This institutional position is not valid for the account role.' });
        }
        if (typeof password !== 'string' || !isNewPasswordValid(password)) {
            return res.status(400).json({ success: false, message: 'Password must contain 15 to 128 characters.' });
        }

        try {
            const passwordHash = await passwordHasher(password);
            const user = await transaction(async (session) => {
                await claims.assertEmailAvailable({ email, session });
                const [created] = await UserModel.create([{
                    name,
                    email,
                    passwordHash,
                    role,
                    ...(body.institutionalPosition != null ? { institutionalPosition: body.institutionalPosition } : {}),
                    isActive: true
                }], { session });
                await claims.acquireIndependentUserEmailClaim({ userId: created._id, email, actorId: req.user._id, session });
                await activityLogger('Institutional account email identity reserved', 'brand', {
                    session, required: true, actor: req.user, action: 'identity.email.claim', resourceType: 'user', resourceId: created._id
                });
                await activityLogger('Institutional staff account created', 'brand', {
                    session,
                    required: true,
                    actor: req.user,
                    action: 'institutional_account.create',
                    resourceType: 'user',
                    resourceId: created._id
                });
                return created;
            });
            return res.status(201).json({ success: true, data: accountView(user) });
        } catch (error) {
            if (error.code === 11000 || error.status === 409) {
                return res.status(409).json({ success: false, message: 'An account or Student record already uses this email.' });
            }
            return sendTransactionError(res, error, 'Unable to create the institutional staff account.');
        }
    };

    const listStaffAccounts = async (req, res) => {
        if (denyUnlessRole(req, res, 'admin')) return;
        try {
            const { role, institutionalPosition } = req.query || {};
            if ((role !== undefined && ![...MANAGED_STAFF_ROLES, 'admin'].includes(role))
                || (institutionalPosition !== undefined && !INSTITUTIONAL_POSITIONS.includes(institutionalPosition))) {
                return res.status(400).json({ success: false, message: 'Invalid account filter.' });
            }
            const filter = { role: role || { $in: MANAGED_STAFF_ROLES } };
            if (institutionalPosition !== undefined) filter.institutionalPosition = institutionalPosition;
            const users = await UserModel.find(filter)
                .select('_id name email role institutionalPosition isActive createdAt')
                .sort({ name: 1, _id: 1 });
            return res.status(200).json({ success: true, data: users.map(accountView) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to retrieve institutional staff accounts.' });
        }
    };

    const updateInstitutionalPosition = async (req, res) => {
        if (denyUnlessRole(req, res, 'admin')) return;
        try { assertIdentityReady(); } catch (error) { return sendTransactionError(res, error, 'Unable to update the institutional position.'); }
        const id = req.params?.id;
        const body = req.body;
        if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id) || !isPlainObject(body)
            || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'institutionalPosition') || !validPosition(body.institutionalPosition)) {
            return res.status(400).json({ success: false, message: 'A valid account ID and institutional position or null are required.' });
        }
        try {
            const updated = await transaction(async (session) => {
                const current = await UserModel.findOne({ _id: id, role: { $in: POSITION_ROLES } }).session(session);
                if (!current) throw Object.assign(new Error('Eligible institutional account not found.'), { status: 404 });
                const previous = current.institutionalPosition ?? null;
                if (previous === body.institutionalPosition) return current;
                const changed = await UserModel.findOneAndUpdate({
                    _id: id, role: current.role, institutionalPosition: previous
                }, { $set: { institutionalPosition: body.institutionalPosition } }, {
                    new: true, runValidators: true, session
                }).select('_id name email role institutionalPosition isActive createdAt');
                if (!changed) throw Object.assign(new Error('Account position changed concurrently. Refresh and retry.'), { status: 409 });
                await activityLogger('Institutional position changed', 'brand', {
                    session, required: true, actor: req.user, action: 'institutional_account.position',
                    resourceType: 'user', resourceId: changed._id,
                    verificationDescription: `Position: ${previous || 'None'} → ${body.institutionalPosition || 'None'}`
                });
                return changed;
            });
            return res.json({ success: true, data: accountView(updated) });
        } catch (error) { return sendTransactionError(res, error, 'Unable to update the institutional position.'); }
    };

    const disableStaffAccount = async (req, res) => {
        if (denyUnlessRole(req, res, 'admin')) return;
        try { assertIdentityReady(); } catch (error) { return sendTransactionError(res, error, 'Unable to disable the institutional staff account.'); }
        const { id } = req.params;
        if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id) || !mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ success: false, message: 'A valid institutional staff account ID is required.' });
        }
        if (String(req.user?._id).toLowerCase() === id.toLowerCase()) {
            return res.status(400).json({ success: false, message: 'You cannot disable your own account.' });
        }

        try {
            const user = await transaction(async (session) => {
                const current = await UserModel.findOne({ _id: id, role: { $in: MANAGED_STAFF_ROLES } }).session(session);
                if (!current) throw Object.assign(new Error('Institutional staff account not found.'), { status: 404 });
                await claims.validateEmailOwnership({ email: current.email, ownerType: 'user', ownerId: current._id, session });
                const updated = await UserModel.findOneAndUpdate(
                    { _id: id, role: { $in: MANAGED_STAFF_ROLES }, isActive: { $ne: false } },
                    { $set: { isActive: false }, $inc: { authSessionFence: 1 } },
                    { new: true, runValidators: true, session }
                ).select('_id name email role institutionalPosition isActive createdAt');
                if (!updated) throw Object.assign(new Error('Institutional staff account not found.'), { status: 404 });
                await AuthSessionModel.updateMany({ userId: updated._id, revokedAt: null }, {
                    $set: { revokedAt: new Date(), revocationReason: 'account_disabled' }
                }, { session });
                await activityLogger('Institutional staff account disabled', 'slate', {
                    session,
                    required: true,
                    actor: req.user,
                    action: 'institutional_account.disable',
                    resourceType: 'user',
                    resourceId: updated._id
                });
                return updated;
            });
            return res.status(200).json({ success: true, data: accountView(user) });
        } catch (error) {
            return sendTransactionError(res, error, 'Unable to disable the institutional staff account.');
        }
    };

    return { createStaffAccount, disableStaffAccount, listStaffAccounts, updateInstitutionalPosition };
};

module.exports = {
    ...createAccountController(),
    MANAGED_STAFF_ROLES,
    PROVISIONABLE_ROLES,
    accountView,
    createAccountController
};
