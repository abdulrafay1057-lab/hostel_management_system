
const Student = require('../models/Student');
const User = require('../models/User');
const Allotment = require('../models/Allotment');
const { denyUnlessRole, ownsStudentRecord } = require('../utils/accessControl');
const { allocateByRoomNumber, releaseStudentAllotment, syncStudentNameProjection } = require('../utils/allotments');
const { isTransactionUnavailable, sendTransactionError, withTransaction } = require('../utils/transactions');
const logActivity = require('../utils/logActivity');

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

        const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
            return res.status(400).json({ success: false, message: 'A valid email address is required.' });
        }

        let savedStudent;
        const requestedRoom = typeof roomNumber === 'string' ? roomNumber.trim() : '';
        if (requestedRoom) {
            savedStudent = await withTransaction(async (session) => {
                const student = new Student({ name, registrationNumber, email: normalizedEmail, phone, department, roomNumber: null });
                await student.save({ session });
                const assignment = await allocateByRoomNumber({ studentId: student._id, roomNumber: requestedRoom, actor: req.user, session });
                await logActivity('Student record created with room assignment', 'brand', {
                    session, required: true, actor: req.user, action: 'student.create',
                    resourceType: 'student', resourceId: student._id
                });
                return assignment.student;
            });
        } else {
            const student = new Student({ name, registrationNumber, email: normalizedEmail, phone, department, roomNumber: null });
            savedStudent = await student.save();
            await logActivity('Student record created', 'brand', {
                actor: req.user, action: 'student.create', resourceType: 'student', resourceId: student._id
            });
        }

        res.status(201).json({
            success: true,
            message: 'Student registered successfully!',
            data: savedStudent
        });

    } catch (error) {
        if (error.code === 11000) return res.status(400).json({ success: false, message: 'Unable to process the student request.' });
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
                const normalizedEmail = String(req.body.email || '').trim().toLowerCase();
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
                    return res.status(400).json({ success: false, message: 'A valid email address is required.' });
                }
                req.body.email = normalizedEmail;
            }
            if (Object.hasOwn(req.body, 'email')) {
                const student = await withTransaction(async (session) => {
                    const updatedStudent = await Student.findOneAndUpdate(
                        { _id: req.user.studentId }, { $set: req.body },
                        { new: true, runValidators: true, session }
                    );
                    if (!updatedStudent) throw Object.assign(new Error('Student not found.'), { status: 404 });
                    const updatedUser = await User.findOneAndUpdate(
                        { _id: req.user._id, studentId: req.user.studentId, role: 'student' },
                        { $set: { email: req.body.email } },
                        { new: true, runValidators: true, session }
                    );
                    if (!updatedUser) throw Object.assign(new Error('Student account not found.'), { status: 404 });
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
            updates.email = String(updates.email || '').trim().toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(updates.email)) {
                return res.status(400).json({ success: false, message: 'A valid email address is required.' });
            }
        }
        const hasEmail = Object.hasOwn(updates, 'email');
        const hasName = Object.hasOwn(updates, 'name');
        if (hasRoomNumber || hasEmail || hasName) {
            const requestedRoom = hasRoomNumber
                ? (typeof updates.roomNumber === 'string' ? updates.roomNumber.trim() : '')
                : undefined;
            const roomNumber = requestedRoom ? requestedRoom : null;
            delete updates.roomNumber;
            const student = await withTransaction(async (session) => {
                const current = await Student.findById(req.params.id).session(session);
                if (!current || current.isArchived) throw Object.assign(new Error('Student not found'), { status: 404 });
                const previousName = current.name;
                const roomChanged = hasRoomNumber && current.roomNumber !== roomNumber;
                if (roomChanged) {
                    const active = await Allotment.findOne({ studentId: current._id, status: 'active' }).session(session);
                    if (active) await releaseStudentAllotment({ studentId: current._id, session, actor: req.user, reason: 'Room assignment changed.' });
                    else if (current.roomNumber) throw Object.assign(new Error('Student room assignment is inconsistent.'), { status: 409 });
                }
                current.set(updates);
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
                if (Object.hasOwn(updates, 'email')) {
                    await User.updateOne(
                        { studentId: current._id },
                        { $set: { email: updates.email } },
                        { runValidators: true, session }
                    );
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
        if (error.code === 11000) return res.status(409).json({ success: false, message: 'An account or student record already uses that email address.' });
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
        const student = await withTransaction(async (session) => {
            const student = await Student.findById(req.params.id).session(session);
            if (!student) return null;
            if (student.isArchived) throw Object.assign(new Error('Student is already archived.'), { status: 409 });
            const activeAllotment = await Allotment.findOne({ studentId: student._id, status: 'active' }).session(session);
            if (activeAllotment) await releaseStudentAllotment({ studentId: student._id, actor: req.user, session, reason: 'Student archived.' });
            else if (student.roomNumber) throw Object.assign(new Error('Student room assignment is inconsistent.'), { status: 409 });
            await User.updateMany(
                { studentId: student._id },
                { $set: { isActive: false }, $unset: { studentId: '' } },
                { session }
            );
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
