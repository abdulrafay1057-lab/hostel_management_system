
const Student = require('../models/Student');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const Allotment = require('../models/Allotment');
const { denyUnlessRole, ownsStudentRecord } = require('../utils/accessControl');
const { allocateByRoomNumber, releaseStudentAllotment, syncStudentNameProjection } = require('../utils/allotments');
const { isTransactionUnavailable, sendTransactionError, withTransaction } = require('../utils/transactions');
const logActivity = require('../utils/logActivity');
const identityClaims = require('../utils/identityClaims');
const { normalizeEmailKey, normalizeRegistrationNumberKey } = require('../utils/canonicalIdentity');
const { assertIdentityReady } = require('../config/identityReadiness');

// Register a new student
const createStudent = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff')) return;
    try {
        const {
            name,
            registrationNumber,
            email,
            phone,
            department,
            roomNumber
        } = req.body;

        let normalizedEmail;
        let registrationNumberKey;
        try {
            normalizedEmail = normalizeEmailKey(email);
            registrationNumberKey = normalizeRegistrationNumberKey(registrationNumber);
        } catch (error) {
            return res.status(400).json({ success: false, message: 'A valid email address is required.' });
        }
        assertIdentityReady();
        const requestedRoom = typeof roomNumber === 'string' ? roomNumber.trim() : '';
        const savedStudent = await withTransaction(async (session) => {
                const student = new Student({ name, registrationNumber, registrationNumberKey, email: normalizedEmail, phone, department, roomNumber: null });
                await student.save({ session, validateBeforeSave: true });
                await identityClaims.acquireStudentRegistrationClaim({ studentId: student._id, registrationNumber, actorId: req.user._id, session });
                await identityClaims.acquireStudentEmailClaim({ studentId: student._id, email: normalizedEmail, actorId: req.user._id, session });
                await logActivity('Student registration identity reserved', 'brand', {
                    session, required: true, actor: req.user, action: 'identity.registration.claim', resourceType: 'student', resourceId: student._id
                });
                await logActivity('Student email identity reserved', 'brand', {
                    session, required: true, actor: req.user, action: 'identity.email.claim', resourceType: 'student', resourceId: student._id
                });
                let saved = student;
                if (requestedRoom) {
                const assignment = await allocateByRoomNumber({ studentId: student._id, roomNumber: requestedRoom, actor: req.user, session });
                    saved = assignment.student;
                }
                await logActivity(requestedRoom ? 'Student record created with room assignment' : 'Student record created', 'brand', {
                    session, required: true, actor: req.user, action: 'student.create', resourceType: 'student', resourceId: student._id
                });
                return saved;
            });

        res.status(201).json({
            success: true,
            message: 'Student registered successfully!',
            data: savedStudent
        });

    } catch (error) {
        if (error.code === 11000) return res.status(409).json({ success: false, message: 'A Student registration or email identity is already in use.' });
        if (error.status === 409 || error.status === 400 || error.code === 'IDENTITY_NOT_READY') return sendTransactionError(res, error, 'Unable to process the student request.');
        if (error.status || isTransactionUnavailable(error)) return sendTransactionError(res, error, 'Unable to process the student request.');
        res.status(400).json({
            success: false,
            message: 'Unable to process the student request.'
        });
    }
};

// Get all students
const getStudents = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff')) return;
    try {
        const filter = req.user?.role === 'admin' && req.query.includeArchived === 'true'
            ? {}
            : { $or: [{ isArchived: false }, { isArchived: { $exists: false } }] };
        const students = await Student.find(filter);

        res.status(200).json({
            success: true,
            count: students.length,
            data: students
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Unable to process the student request.'
        });
    }
};

// Get single student by ID
const getStudentById = async (req, res) => {
    try {
        if (!['admin', 'warden', 'staff', 'office_staff'].includes(req.user?.role)
            && !ownsStudentRecord(req.user, req.params.id)) {
            return res.status(req.user ? 404 : 401).json({ success: false, message: 'Student not found' });
        }
        const student = await Student.findById(req.params.id);

        if (!student) {
            return res.status(404).json({
                success: false,
                message: 'Student not found'
            });
        }

        res.status(200).json({
            success: true,
            data: student
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Unable to process the student request.'
        });
    }
};

// Update student
const updateStudent = async (req, res) => {
    try {
        if (req.user?.role === 'student') {
            if (!ownsStudentRecord(req.user, req.params.id)) {
                return res.status(404).json({ success: false, message: 'Student not found' });
            }
            const fields = Object.keys(req.body || {});
            if (!fields.length || fields.some((field) => !['phone', 'email'].includes(field))) {
                return res.status(400).json({ success: false, message: 'Students may update only their own contact details.' });
            }
            if (Object.hasOwn(req.body, 'email')) {
                try { req.body.email = normalizeEmailKey(req.body.email); } catch (error) {
                    return res.status(400).json({ success: false, message: error.message });
                }
            }
            if (Object.hasOwn(req.body, 'email')) {
                assertIdentityReady();
                const student = await withTransaction(async (session) => {
                    const current = await Student.findById(req.user.studentId).session(session);
                    if (!current || current.isArchived) throw Object.assign(new Error('Student not found.'), { status: 404 });
                    const previousEmail = current.email;
                    const claim = await identityClaims.replaceEmailClaim({
                        ownerType: 'student', ownerId: current._id, currentEmail: previousEmail,
                        nextEmail: req.body.email, actorId: req.user._id, session
                    });
                    if (!claim.linkedUserId || String(claim.linkedUserId) !== String(req.user._id)) {
                        throw Object.assign(new Error('Student account identity is inconsistent.'), { status: 409 });
                    }
                    current.email = req.body.email;
                    if (Object.hasOwn(req.body, 'phone')) current.phone = req.body.phone;
                    const updatedStudent = await current.save({ session, runValidators: true });
                    const updatedUser = await User.findOneAndUpdate(
                        { _id: req.user._id, studentId: current._id, role: 'student' },
                        { $set: { email: req.body.email } },
                        { new: true, runValidators: true, session }
                    );
                    if (!updatedUser) throw Object.assign(new Error('Student account not found.'), { status: 404 });
                    if (normalizeEmailKey(previousEmail) !== req.body.email) {
                        await logActivity('Student email identity changed', 'brand', {
                            session, required: true, actor: req.user, action: 'identity.email.replace', resourceType: 'student', resourceId: current._id
                        });
                    }
                    await logActivity('Student contact details updated', 'brand', {
                        session, required: true, actor: req.user, action: 'student.contact.update',
                        resourceType: 'student', resourceId: updatedStudent._id
                    });
                    return updatedStudent;
                });
                return res.status(200).json({ success: true, message: 'Student updated successfully', data: student });
            }
            const student = await Student.findOneAndUpdate(
                { _id: req.user.studentId }, { $set: req.body }, { new: true, runValidators: true }
            );
            if (!student) return res.status(404).json({ success: false, message: 'Student not found' });
            await logActivity('Student contact details updated', 'brand', {
                actor: req.user, action: 'student.contact.update', resourceType: 'student', resourceId: student._id
            });
            return res.status(200).json({ success: true, message: 'Student updated successfully', data: student });
        }
        if (denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff')) return;
        const updates = { ...(req.body || {}) };
        const editableFields = ['name', 'registrationNumber', 'email', 'phone', 'department', 'roomNumber'];
        if (!Object.keys(updates).length || Object.keys(updates).some((field) => !editableFields.includes(field))) {
            return res.status(400).json({ success: false, message: 'Student update contains unsupported fields.' });
        }
        const hasRoomNumber = Object.hasOwn(updates, 'roomNumber');
        if (hasRoomNumber && updates.roomNumber !== null && typeof updates.roomNumber !== 'string') {
            return res.status(400).json({ success: false, message: 'Room number must be a string or null.' });
        }
        if (Object.hasOwn(updates, 'email')) {
            try { updates.email = normalizeEmailKey(updates.email); } catch (error) {
                return res.status(400).json({ success: false, message: error.message });
            }
        }
        const hasEmail = Object.hasOwn(updates, 'email');
        const hasName = Object.hasOwn(updates, 'name');
        const hasRegistration = Object.hasOwn(updates, 'registrationNumber');
        let nextRegistrationKey;
        if (hasRegistration) {
            try { nextRegistrationKey = normalizeRegistrationNumberKey(updates.registrationNumber); } catch (error) {
                return res.status(400).json({ success: false, message: error.message });
            }
        }
        if (hasRoomNumber || hasEmail || hasName || hasRegistration) {
            if (hasEmail || hasRegistration) assertIdentityReady();
            const requestedRoom = hasRoomNumber
                ? (typeof updates.roomNumber === 'string' ? updates.roomNumber.trim() : '')
                : undefined;
            const roomNumber = requestedRoom ? requestedRoom : null;
            delete updates.roomNumber;
            const student = await withTransaction(async (session) => {
                const current = await Student.findById(req.params.id).session(session);
                if (!current || current.isArchived) throw Object.assign(new Error('Student not found'), { status: 404 });
                const previousName = current.name;
                const previousRegistration = current.registrationNumber;
                const previousEmail = current.email;
                let nextEmailClaim;
                if (hasRegistration) {
                    await identityClaims.validateRegistrationOwnership({ registrationNumber: previousRegistration, studentId: current._id, session });
                    if (normalizeRegistrationNumberKey(previousRegistration) !== nextRegistrationKey) {
                        await identityClaims.retainStudentRegistrationAlias({
                            studentId: current._id, previousRegistrationNumber: previousRegistration, actorId: req.user._id, session
                        });
                    }
                }
                if (hasEmail) {
                    nextEmailClaim = await identityClaims.replaceEmailClaim({
                        ownerType: 'student', ownerId: current._id, currentEmail: previousEmail,
                        nextEmail: updates.email, actorId: req.user._id, session
                    });
                }
                const roomChanged = hasRoomNumber && current.roomNumber !== roomNumber;
                if (roomChanged) {
                    const active = await Allotment.findOne({ studentId: current._id, status: 'active' }).session(session);
                    if (active) await releaseStudentAllotment({ studentId: current._id, session, actor: req.user, reason: 'Room assignment changed.' });
                    else if (current.roomNumber) throw Object.assign(new Error('Student room assignment is inconsistent.'), { status: 409 });
                }
                current.set(updates);
                if (hasRegistration) current.registrationNumberKey = nextRegistrationKey;
                if (roomChanged && roomNumber) {
                    current.roomNumber = null;
                    await current.save({ session });
                    const assignment = await allocateByRoomNumber({ studentId: current._id, roomNumber, actor: req.user, session });
                    current.roomNumber = assignment.student.roomNumber;
                } else if (roomChanged) {
                    current.roomNumber = null;
                } else if (current.roomNumber && current.name !== previousName) {
                    await syncStudentNameProjection({ studentId: current._id, previousName, newName: current.name, session });
                }
                await current.save({ session });
                if (hasRegistration && normalizeRegistrationNumberKey(previousRegistration) !== nextRegistrationKey) {
                    await identityClaims.acquireStudentRegistrationClaim({ studentId: current._id, registrationNumber: current.registrationNumber, actorId: req.user._id, session });
                    await logActivity('Student registration identity corrected; previous identity retained as an alias', 'amber', {
                        session, required: true, actor: req.user, action: 'identity.registration.alias', resourceType: 'student', resourceId: current._id
                    });
                }
                if (Object.hasOwn(updates, 'email')) {
                    if (nextEmailClaim.linkedUserId) {
                        const linkedUser = await User.findOneAndUpdate(
                            { _id: nextEmailClaim.linkedUserId, studentId: current._id, role: 'student' },
                            { $set: { email: updates.email } },
                            { new: true, runValidators: true, session }
                        );
                        if (!linkedUser) throw Object.assign(new Error('Linked Student account is inconsistent.'), { status: 409 });
                    }
                    if (normalizeEmailKey(previousEmail) !== updates.email) {
                        await logActivity('Student email identity changed', 'brand', {
                            session, required: true, actor: req.user, action: 'identity.email.replace', resourceType: 'student', resourceId: current._id
                        });
                    }
                }
                await logActivity('Student profile updated', 'brand', {
                    session, required: true, actor: req.user, action: 'student.profile.update',
                    resourceType: 'student', resourceId: current._id
                });
                return current;
            });
            return res.status(200).json({ success: true, message: 'Student updated successfully', data: student });
        }
        const student = await Student.findByIdAndUpdate(
            req.params.id,
            req.body,
            {
                new: true,
                runValidators: true
            }
        );

        if (!student) {
            return res.status(404).json({
                success: false,
                message: 'Student not found'
            });
        }

        await logActivity('Student profile updated', 'brand', {
            actor: req.user, action: 'student.profile.update', resourceType: 'student', resourceId: student._id
        });

        res.status(200).json({
            success: true,
            message: 'Student updated successfully',
            data: student
        });

    } catch (error) {
        if (error.code === 11000) return res.status(409).json({ success: false, message: 'A Student registration or email identity is already in use.' });
        if (req.user?.role === 'student' || error.status || isTransactionUnavailable(error)) {
            return sendTransactionError(res, error, 'Unable to process the student request.');
        }
        res.status(500).json({
            success: false,
            message: 'Unable to process the student request.'
        });
    }
};

// Delete student
const deleteStudent = async (req, res) => {
    try {
        if (denyUnlessRole(req, res, 'admin')) return;
        assertIdentityReady();
        const student = await withTransaction(async (session) => {
            const student = await Student.findById(req.params.id).session(session);
            if (!student) return null;
            if (student.isArchived) throw Object.assign(new Error('Student is already archived.'), { status: 409 });
            await identityClaims.validateRegistrationOwnership({ registrationNumber: student.registrationNumber, studentId: student._id, session });
            const linkedUser = await User.findOne({ studentId: student._id }).session(session);
            if (linkedUser && linkedUser.role !== 'student') throw Object.assign(new Error('Student account identity is inconsistent.'), { status: 409 });
            await identityClaims.validateEmailOwnership({
                email: student.email, ownerType: 'student', ownerId: student._id,
                linkedUserId: linkedUser ? linkedUser._id : null, session
            });
            const activeAllotment = await Allotment.findOne({ studentId: student._id, status: 'active' }).session(session);
            if (activeAllotment) await releaseStudentAllotment({ studentId: student._id, actor: req.user, session, reason: 'Student archived.' });
            else if (student.roomNumber) throw Object.assign(new Error('Student room assignment is inconsistent.'), { status: 409 });
            if (linkedUser) {
                const disabled = await User.findOneAndUpdate(
                    { _id: linkedUser._id, studentId: student._id, role: 'student' },
                    { $set: { isActive: false }, $unset: { studentId: '' }, $inc: { authSessionFence: 1 } },
                    { new: true, runValidators: true, session }
                );
                if (!disabled) throw Object.assign(new Error('Linked Student account changed during archival.'), { status: 409 });
                await AuthSession.updateMany({ userId: disabled._id, revokedAt: null }, {
                    $set: { revokedAt: new Date(), revocationReason: 'account_disabled' }
                }, { session });
            }
            student.isArchived = true;
            student.archivedAt = new Date();
            student.roomNumber = null;
            await student.save({ session, runValidators: true });
            await logActivity('Student record archived', 'red', {
                session, required: true, actor: req.user, action: 'student.archive',
                resourceType: 'student', resourceId: student._id
            });
            return student;
        });

        if (!student) {
            return res.status(404).json({
                success: false,
                message: 'Student not found'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Student archived successfully',
            data: student
        });

    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the student request.');
    }
};

module.exports = {
    createStudent,
    getStudents,
    getStudentById,
    updateStudent,
    deleteStudent
};
