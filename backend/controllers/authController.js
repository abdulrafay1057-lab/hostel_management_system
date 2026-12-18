const User = require('../models/User');
const Student = require('../models/Student');
const RegistrationCode = require('../models/RegistrationCode');
const mongoose = require('mongoose');
const { config } = require('../config/env');
const { hashPassword, verifyPassword } = require('../utils/auth');
const { isNewPasswordValid, isLoginPasswordValid } = require('../utils/passwordPolicy');
const { generateRegistrationCode, hashRegistrationCode } = require('../utils/registrationCode');
const logActivity = require('../utils/logActivity');
const identityClaims = require('../utils/identityClaims');
const { normalizeEmailKey } = require('../utils/canonicalIdentity');
const { assertIdentityReady } = require('../config/identityReadiness');
const { withTransaction } = require('../utils/transactions');
const { createAuthenticatedSession, revokeCurrentSession } = require('../utils/authSessions');
const { positionForUser } = require('../utils/institutionalPositions');

const registrationError = (status, message) => Object.assign(new Error(message), { status });
const transactionUnavailable = (error) => Boolean(error && (
    error.code === 20
    || error.codeName === 'IllegalOperation'
    || /transaction numbers are only allowed on a replica set member or mongos|transactions are not supported/i.test(error.message || '')
));

const publicUser = (u) => {
    const result = {
        _id: u._id,
        name: u.name,
        email: u.email,
        role: u.role,
        institutionalPosition: positionForUser(u)
    };
    if (u.role === 'student' && u.studentId && mongoose.Types.ObjectId.isValid(u.studentId)) {
        result.studentId = String(u.studentId);
    }
    return result;
};

const register = async (req, res) => {
    let session;
    try {
        const { registrationCode, email, password, role } = req.body || {};
        assertIdentityReady();
        if (role !== undefined && role !== 'student') {
            return res.status(400).json({ success: false, message: 'Public registration is limited to student accounts.' });
        }
        if (Object.hasOwn(req.body || {}, 'studentId') || !registrationCode || !email || !password) {
            return res.status(400).json({ success: false, message: 'Registration code, email, and password are required.' });
        }
        if (!isNewPasswordValid(password)) {
            return res.status(400).json({ success: false, message: 'Password must be a string containing 15 to 128 characters.' });
        }

        let normalizedEmail;
        try { normalizedEmail = normalizeEmailKey(email); } catch {
            return res.status(400).json({ success: false, message: 'A valid email address is required.' });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
            return res.status(400).json({ success: false, message: 'A valid email address is required.' });
        }

        const codeHash = hashRegistrationCode(String(registrationCode));
        const passwordHash = await hashPassword(password);
        let user;
        let token;

        session = await mongoose.startSession();
        await session.withTransaction(async () => {
            const now = new Date();
            const codeRecord = await RegistrationCode.findOne({
                codeHash,
                consumedAt: null,
                expiresAt: { $gt: now }
            }).select('_id studentId expiresAt').session(session);
            if (!codeRecord) {
                throw registrationError(400, 'Registration code is invalid, expired, or already used.');
            }

            const student = await Student.findById(codeRecord.studentId).session(session);
            if (!student || student.isArchived) {
                throw registrationError(400, 'Registration code is invalid, expired, or already used.');
            }
            if (normalizedEmail !== normalizeEmailKey(student.email)) {
                throw registrationError(400, 'Email must match the student record associated with the registration code.');
            }

            await identityClaims.validateRegistrationOwnership({ registrationNumber: student.registrationNumber, studentId: student._id, session });
            await identityClaims.validateEmailOwnership({
                email: normalizedEmail, ownerType: 'student', ownerId: student._id, linkedUserId: null, session
            });

            const linkedUser = await User.findOne({ studentId: student._id }).session(session);
            if (linkedUser) {
                throw registrationError(409, 'This student already has an account.');
            }

            const consumedCode = await RegistrationCode.findOneAndUpdate(
                { _id: codeRecord._id, consumedAt: null, expiresAt: { $gt: now } },
                { $set: { consumedAt: now } },
                { new: true, session }
            ).session(session);
            if (!consumedCode) {
                throw registrationError(400, 'Registration code is invalid, expired, or already used.');
            }

            [user] = await User.create([{
                name: String(student.name).trim(),
                email: normalizedEmail,
                passwordHash,
                role: 'student',
                studentId: student._id
            }], { session });
            await identityClaims.attachStudentUserToEmailClaim({
                studentId: student._id, userId: user._id, email: normalizedEmail, session
            });
            await logActivity('Student account linked to its reserved email identity', 'brand', {
                session, required: true, actor: user, action: 'identity.email.link_user',
                resourceType: 'student', resourceId: student._id
            });
            await logActivity('Student account registered', 'brand', {
                session, required: true, actor: user, action: 'account.register',
                resourceType: 'user', resourceId: user._id
            });
            ({ token } = await createAuthenticatedSession({ user, session }));
        }, {
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
            readPreference: 'primary'
        });

        return res.status(201).json({ success: true, token, user: publicUser(user) });
    } catch (error) {
        if (transactionUnavailable(error)) {
            return res.status(503).json({ success: false, message: 'Student registration requires a MongoDB replica set or sharded deployment with transaction support.' });
        }
        if (error.code === 11000) {
            return res.status(409).json({ success: false, message: 'An account already exists for this email or student.' });
        }
        const status = Number.isInteger(error.status) ? error.status : 503;
        return res.status(status).json({ success: false, message: status < 500 ? error.message : 'Authentication services are temporarily unavailable.' });
    } finally {
        if (session) {
            try {
                await session.endSession();
            } catch {
                // The transaction outcome is already determined; session cleanup must not alter the response.
            }
        }
    }
};

const createRegistrationCode = async (req, res) => {
    try {
        const { studentId } = req.params;
        assertIdentityReady();
        if (typeof studentId !== 'string' || !/^[a-f\d]{24}$/i.test(studentId) || !mongoose.Types.ObjectId.isValid(studentId)) {
            return res.status(400).json({ success: false, message: 'A valid student ID is required.' });
        }

        const { student, code, expiresAt } = await withTransaction(async (session) => {
            const current = await Student.findById(studentId).session(session);
            if (!current || current.isArchived) throw registrationError(404, 'Student not found.');
            const linkedUser = await User.findOne({ studentId: current._id }).session(session);
            if (linkedUser) throw registrationError(409, 'This student already has an account.');
            await identityClaims.validateRegistrationOwnership({ registrationNumber: current.registrationNumber, studentId: current._id, session });
            await identityClaims.validateEmailOwnership({ email: current.email, ownerType: 'student', ownerId: current._id, linkedUserId: null, session });
            const generatedCode = generateRegistrationCode();
            const expiry = new Date(Date.now() + config.registrationCodeTtlHours * 60 * 60 * 1000);
            await RegistrationCode.create([{
                studentId: current._id,
                codeHash: hashRegistrationCode(generatedCode),
                createdBy: req.user._id,
                expiresAt: expiry
            }], { session });
            await logActivity('Student registration code created', 'brand', {
                session, required: true, actor: req.user, action: 'registration_code.create', resourceType: 'student', resourceId: current._id
            });
            return { student: current, code: generatedCode, expiresAt: expiry };
        });

        return res.status(201).json({
            success: true,
            registrationCode: code,
            expiresAt,
            student: { _id: student._id, name: student.name, email: student.email }
        });
    } catch (error) {
        if (error?.code === 'IDENTITY_NOT_READY' || error?.status === 503) {
            return res.status(503).json({ success: false, message: 'Canonical identity readiness is required before registration codes can be issued.' });
        }
        const status = error?.status && error.status < 500 ? error.status : 500;
        return res.status(status).json({ success: false, message: status < 500 ? error.message : 'Unable to create a registration code.' });
    }
};

const login = async (req, res) => {
    try {
        assertIdentityReady();
        const { email, password } = req.body || {};
        if (typeof email !== 'string' || !email.trim() || !isLoginPasswordValid(password)) {
            return res.status(400).json({ success: false, message: 'Email and a password of up to 1024 characters are required.' });
        }
        const normalizedEmail = normalizeEmailKey(email);
        const user = await User.findOne({ email: normalizedEmail });
        if (!user || user.isActive === false || !(await verifyPassword(password, user.passwordHash))) return await failedLogin(res);
        try {
            await identityClaims.verifyLoginEmailOwnership({ email: normalizedEmail, user });
        } catch (error) {
            if (error?.name === 'IdentityClaimError' || error?.code === 'IDENTITY_CLAIM_MISSING' || error?.code === 'IDENTITY_OWNERSHIP_CONFLICT') return await failedLogin(res);
            throw error;
        }
        const issued = await withTransaction(async (session) => {
            // Login and disable both write this User document. MongoDB transaction
            // conflict handling therefore serializes the race in either order.
            const current = await User.findOneAndUpdate(
                { _id: user._id, passwordHash: user.passwordHash, isActive: { $ne: false } },
                { $inc: { authSessionFence: 1 } },
                { new: true, session }
            );
            if (!current) throw registrationError(401, 'Invalid email or password.');
            const { token } = await createAuthenticatedSession({ user: current, session, action: 'auth.login.success' });
            return { token, user: current };
        });
        return res.status(200).json({ success: true, token: issued.token, user: publicUser(issued.user) });
    } catch (error) {
        if (error?.code === 'IDENTITY_NOT_READY') return res.status(503).json({ success: false, message: error.message });
        if (error?.status === 401) return await failedLogin(res);
        if (error?.status === 400) return res.status(400).json({ success: false, message: 'Email and a password of up to 1024 characters are required.' });
        res.status(503).json({ success: false, message: 'Authentication services are temporarily unavailable.' });
    }
};

const failedLogin = async (res) => {
    try {
        await logActivity('Authentication attempt failed', 'amber', {
            required: true, actorType: 'system', action: 'auth.login.failure', resourceType: 'authentication'
        });
        return res.status(401).json({ success: false, message: 'Invalid email or password.' });
    } catch {
        return res.status(503).json({ success: false, message: 'Authentication services are temporarily unavailable.' });
    }
};

const logout = async (req, res) => {
    try {
        const principal = req.logoutPrincipal;
        if (!principal) return res.status(200).json({ success: true, message: 'Signed out.' });
        await withTransaction(async (session) => {
            await revokeCurrentSession({ userId: principal.userId, identifier: principal.identifier, session });
        });
        return res.status(200).json({ success: true, message: 'Signed out.' });
    } catch {
        return res.status(503).json({ success: false, message: 'Authentication services are temporarily unavailable.' });
    }
};

const me = async (req, res) => {
    try {
        const user = await User.findById(req.user.id);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found.' });
        }
        const responseUser = publicUser(user);
        if (user.role === 'student') {
            const studentId = user.studentId;
            if (!studentId || !mongoose.Types.ObjectId.isValid(studentId)) {
                delete responseUser.studentId;
            } else {
                const linkedStudent = await Student.exists({ _id: studentId });
                if (!linkedStudent) delete responseUser.studentId;
                else responseUser.studentId = String(studentId);
            }
        }
        res.status(200).json({ success: true, user: responseUser });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to retrieve the account at this time.' });
    }
};

module.exports = { register, login, logout, me, createRegistrationCode, failedLogin };
