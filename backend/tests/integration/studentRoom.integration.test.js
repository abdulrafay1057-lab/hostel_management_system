'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const PASSWORD = 'Student-room-only-password-2026';
const CASE_TIMEOUT_MS = 45_000;

test('real HTTP Student management, self-service, room allocation, and deletion integrity', { timeout: 360_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, request }) => {
        const mongoose = require('mongoose');
        const { hashPassword, signToken: signJwtToken, verifyPassword } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const unique = (prefix) => database.uniqueTestIdentifier(prefix);
        const emailSlug = (label) => label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const normalizeEmail = (email) => String(email).trim().toLowerCase();
        const newEmail = (label) => normalizeEmail(`${unique(`email-${emailSlug(label)}`)}@integration.invalid`);
        const newStudentData = (label, overrides = {}) => ({
            name: `Integration ${label}`,
            registrationNumber: unique(`registration-${emailSlug(label)}`),
            phone: '03000000000',
            department: 'Integration Testing',
            roomNumber: null,
            ...overrides,
            email: normalizeEmail(overrides.email ?? newEmail(label))
        });
        const ownedStudentIds = new Set();
        const diagnosticBody = (body) => {
            if (!body || typeof body !== 'object') return typeof body === 'string' ? body.slice(0, 300) : body;
            const safe = {};
            for (const key of ['success', 'message', 'count']) {
                if (Object.hasOwn(body, key)) safe[key] = body[key];
            }
            return safe;
        };
        const assertStatus = (response, expected, label) => {
            assert.equal(response.status, expected, `${label}; HTTP response ${JSON.stringify({
                status: response.status,
                body: diagnosticBody(response.body)
            })}`);
        };
        const makeStudent = async (label, overrides = {}) => {
            const student = await fixtures.create('Student', newStudentData(label, overrides));
            ownedStudentIds.add(String(student._id));
            return student;
        };
        const makeUser = async (name, email, role, studentId) => fixtures.create('User', {
            name,
            email,
            passwordHash: await hashPassword(PASSWORD),
            role,
            isActive: true,
            ...(studentId ? { studentId } : {})
        });

        const selfStudent = await makeStudent('Self Service');
        const otherStudent = await makeStudent('Other Student');
        const unassignedStudent = await makeStudent('Unassigned Student');
        const moveStudent = await makeStudent('Move Student');
        const fullOccupant = await makeStudent('Full Room Occupant');
        const concurrentStudentA = await makeStudent('Concurrent A');
        const concurrentStudentB = await makeStudent('Concurrent B');
        const blockedStudentA = await makeStudent('Blocked A');
        const blockedStudentB = await makeStudent('Blocked B');
        const deletionStudent = await makeStudent('Deletion Student');

        const admin = await makeUser('Integration Admin', `${unique('admin')}@integration.invalid`, 'admin');
        const staff = await makeUser('Integration Staff', `${unique('staff')}@integration.invalid`, 'staff');
        const warden = await makeUser('Integration Warden', `${unique('warden')}@integration.invalid`, 'warden');
        const selfUser = await makeUser('Integration Self Student', selfStudent.email, 'student', selfStudent._id);
        const otherUser = await makeUser('Integration Other Student', otherStudent.email, 'student', otherStudent._id);
        const unassignedUser = await makeUser('Integration Unassigned Student', unassignedStudent.email, 'student', unassignedStudent._id);
        const deletionUser = await makeUser('Integration Deletion Student', deletionStudent.email, 'student', deletionStudent._id);
        const actors = [admin, staff, warden, selfUser, otherUser, unassignedUser, deletionUser];
        const actorIds = actors.map((actor) => actor._id);
        const tokenFor = (user) => signToken({ id: String(user._id), role: user.role });
        const tokens = {
            admin: tokenFor(admin),
            staff: tokenFor(staff),
            warden: tokenFor(warden),
            self: tokenFor(selfUser),
            other: tokenFor(otherUser),
            unassigned: tokenFor(unassignedUser),
            deletion: tokenFor(deletionUser)
        };
        const rooms = {};

        const trackActorActivities = async () => {
            const activityIds = await models.Activity.find({ actorId: { $in: actorIds } }).select('_id').lean();
            for (const item of activityIds) fixtures.track('Activity', item._id);
            if (ownedStudentIds.size) {
                const allotments = await models.Allotment.find({ studentId: { $in: [...ownedStudentIds] } }).select('_id').lean();
                for (const item of allotments) fixtures.track('Allotment', item._id);
            }
        };
        const call = async (path, options = {}) => {
            try {
                return await request(path, options);
            } finally {
                await trackActorActivities();
            }
        };
        const createStudentHttp = async (body, token) => {
            try {
                return await call('/api/students', { method: 'POST', token, body });
            } finally {
                if (body?.registrationNumber) {
                    const student = await models.Student.findOne({ registrationNumber: body.registrationNumber }).select('_id');
                    if (student) {
                        fixtures.track('Student', student._id);
                        ownedStudentIds.add(String(student._id));
                        await trackActorActivities();
                    }
                }
            }
        };
        const createRoomHttp = async (body, token) => {
            try {
                return await call('/api/rooms', { method: 'POST', token, body });
            } finally {
                if (body?.number) {
                    const room = await models.Room.findOne({ number: body.number }).select('_id');
                    if (room) {
                        fixtures.track('Room', room._id);
                        const beds = await models.Bed.find({ roomId: room._id }).select('_id').lean();
                        for (const bed of beds) fixtures.track('Bed', bed._id);
                    }
                }
            }
        };
        const newRoomData = (label, capacity) => ({
            number: unique(`room-${label}`),
            type: 'Double',
            floor: 1,
            capacity
        });
        const assign = (number, studentId, token = tokens.admin) => call(`/api/rooms/${encodeURIComponent(number)}/assign`, {
            method: 'POST', token, body: studentId === undefined ? {} : { studentId: String(studentId) }
        });
        const roomByNumber = (number) => models.Room.findOne({ number });
        const activityExists = async (action, resourceId) => Boolean(await models.Activity.exists({
            action,
            resourceId: String(resourceId),
            actorId: { $in: actorIds }
        }));

        await t.test('Admin and Staff create and retrieve Students; duplicates and invalid fields are rejected', { timeout: CASE_TIMEOUT_MS }, async () => {
            const adminPayload = newStudentData('Created By Admin');
            adminPayload.email = ` ${adminPayload.email.toUpperCase()} `;
            const adminCreated = await createStudentHttp(adminPayload, tokens.admin);
            assertStatus(adminCreated, 201, 'Admin Student creation');
            const adminStudent = await models.Student.findById(adminCreated.body.data._id);
            assert.ok(adminStudent);
            assert.equal(adminStudent.registrationNumber, adminPayload.registrationNumber);
            assert.equal(adminStudent.email, normalizeEmail(adminPayload.email));
            assert.equal(await activityExists('student.create', adminStudent._id), true);

            const staffPayload = newStudentData('Created By Staff');
            const staffCreated = await createStudentHttp(staffPayload, tokens.staff);
            assertStatus(staffCreated, 201, 'Staff Student creation');
            const staffStudent = await models.Student.findById(staffCreated.body.data._id);
            assert.ok(staffStudent);
            assert.equal(staffStudent.registrationNumber, staffPayload.registrationNumber);
            assert.equal(await activityExists('student.create', staffStudent._id), true);

            const duplicateEmailPayload = newStudentData('Duplicate Email', { email: adminPayload.email });
            const duplicateEmail = await createStudentHttp(duplicateEmailPayload, tokens.admin);
            const duplicateRegistrationPayload = newStudentData('Duplicate Registration', { registrationNumber: adminPayload.registrationNumber });
            const duplicateRegistrationBefore = await models.Student.findOne({
                registrationNumber: duplicateRegistrationPayload.registrationNumber
            }).lean();
            assert.ok(duplicateRegistrationBefore, 'The duplicate registration number must belong to the existing Admin-created Student.');
            const duplicateRegistrationCountBefore = await models.Student.countDocuments({
                registrationNumber: duplicateRegistrationPayload.registrationNumber
            });
            const duplicateRegistration = await createStudentHttp(duplicateRegistrationPayload, tokens.staff);
            const invalidPayload = newStudentData('Missing Required Values', { name: '', department: '' });
            const invalid = await createStudentHttp(invalidPayload, tokens.admin);
            const invalidEmailPayload = newStudentData('Invalid Email', { email: 'not-an-email' });
            const invalidEmail = await createStudentHttp(invalidEmailPayload, tokens.staff);
            assertStatus(duplicateEmail, 409, 'Duplicate Student email');
            assertStatus(duplicateRegistration, 409, 'Duplicate Student registration number');
            assertStatus(invalid, 400, 'Student required-field validation');
            assertStatus(invalidEmail, 400, 'Malformed Student email');
            assert.equal(await models.Student.countDocuments({ registrationNumber: duplicateEmailPayload.registrationNumber }), 0);
            assert.equal(await models.Student.countDocuments({
                registrationNumber: duplicateRegistrationPayload.registrationNumber
            }), duplicateRegistrationCountBefore);
            const duplicateRegistrationAfter = await models.Student.findOne({
                registrationNumber: duplicateRegistrationPayload.registrationNumber
            }).lean();
            assert.ok(duplicateRegistrationAfter);
            for (const field of ['_id', 'name', 'email', 'phone', 'department', 'registrationNumber', 'roomNumber']) {
                assert.deepEqual(duplicateRegistrationAfter[field], duplicateRegistrationBefore[field],
                    `Rejected duplicate registration must preserve the existing Student's ${field}.`);
            }
            assert.equal(await models.Student.countDocuments({ registrationNumber: invalidPayload.registrationNumber }), 0);
            assert.equal(await models.Student.countDocuments({ registrationNumber: invalidEmailPayload.registrationNumber }), 0);

            const adminList = await call('/api/students', { token: tokens.admin });
            const staffList = await call('/api/students', { token: tokens.staff });
            assertStatus(adminList, 200, 'Admin Student list');
            assertStatus(staffList, 200, 'Staff Student list');
            assert.ok(adminList.body.data.some((student) => String(student._id) === String(adminStudent._id)));
            assert.ok(staffList.body.data.some((student) => String(student._id) === String(staffStudent._id)));

            const adminSingle = await call(`/api/students/${adminStudent._id}`, { token: tokens.admin });
            const staffSingle = await call(`/api/students/${staffStudent._id}`, { token: tokens.staff });
            assertStatus(adminSingle, 200, 'Admin Student details');
            assertStatus(staffSingle, 200, 'Staff Student details');

            const adminUpdate = await call(`/api/students/${adminStudent._id}`, {
                method: 'PUT', token: tokens.admin, body: { phone: '03000000001' }
            });
            const staffUpdate = await call(`/api/students/${staffStudent._id}`, {
                method: 'PUT', token: tokens.staff, body: { phone: '03000000002' }
            });
            assertStatus(adminUpdate, 200, 'Admin Student update');
            assertStatus(staffUpdate, 200, 'Staff Student update');
            assert.equal((await models.Student.findById(adminStudent._id)).phone, '03000000001');
            assert.equal((await models.Student.findById(staffStudent._id)).phone, '03000000002');
            assert.equal(await activityExists('student.profile.update', adminStudent._id), true);
        });

        await t.test('Students access only their own Student record and permitted contact fields', { timeout: CASE_TIMEOUT_MS }, async () => {
            const own = await call(`/api/students/${selfStudent._id}`, { token: tokens.self });
            const other = await call(`/api/students/${otherStudent._id}`, { token: tokens.self });
            const list = await call('/api/students', { token: tokens.self });
            const forbiddenStudentPayload = newStudentData('Forbidden Student Create');
            const create = await createStudentHttp(forbiddenStudentPayload, tokens.self);
            assertStatus(own, 200, 'Student own-record access');
            assert.equal(String(own.body.data._id), String(selfStudent._id));
            assertStatus(other, 404, 'Student cross-record access');
            assertStatus(list, 403, 'Student collection access');
            assertStatus(create, 403, 'Student create denial');
            assert.equal(await models.Student.countDocuments({ registrationNumber: forbiddenStudentPayload.registrationNumber }), 0);

            const phoneUpdate = await call(`/api/students/${selfStudent._id}`, {
                method: 'PUT', token: tokens.self, body: { phone: '03000000003' }
            });
            assertStatus(phoneUpdate, 200, 'Student phone update');
            assert.equal((await models.Student.findById(selfStudent._id)).phone, '03000000003');

            const protectedSnapshot = await models.Student.findById(selfStudent._id).lean();
            const protectedAttempt = await call(`/api/students/${selfStudent._id}`, {
                method: 'PUT',
                token: tokens.self,
                body: {
                    name: 'Unauthorized Name',
                    registrationNumber: unique('forbidden-registration-change'),
                    department: 'Unauthorized Department',
                    roomNumber: 'UNAUTHORIZED-ROOM'
                }
            });
            const crossUpdate = await call(`/api/students/${otherStudent._id}`, {
                method: 'PUT', token: tokens.self, body: { phone: '03000000004' }
            });
            assertStatus(protectedAttempt, 400, 'Student protected-field update denial');
            assertStatus(crossUpdate, 404, 'Student cross-record update denial');
            const afterProtectedAttempt = await models.Student.findById(selfStudent._id).lean();
            assert.equal(afterProtectedAttempt.name, protectedSnapshot.name);
            assert.equal(afterProtectedAttempt.registrationNumber, protectedSnapshot.registrationNumber);
            assert.equal(afterProtectedAttempt.department, protectedSnapshot.department);
            assert.equal(afterProtectedAttempt.roomNumber, protectedSnapshot.roomNumber);
            assert.equal((await models.Student.findById(otherStudent._id)).phone, otherStudent.phone);

            const conflict = await call(`/api/students/${selfStudent._id}`, {
                method: 'PUT', token: tokens.self, body: { email: otherStudent.email }
            });
            assertStatus(conflict, 409, 'Student duplicate-email conflict');
            assert.equal((await models.Student.findById(selfStudent._id)).email, selfStudent.email);
            assert.equal((await models.User.findById(selfUser._id)).email, selfUser.email);
            assert.equal((await models.Student.findById(otherStudent._id)).email, otherStudent.email);

            const updatedEmail = `${unique('updated-self-email')}@integration.invalid`;
            const emailUpdate = await call(`/api/students/${selfStudent._id}`, {
                method: 'PUT', token: tokens.self, body: { email: updatedEmail }
            });
            assertStatus(emailUpdate, 200, 'Student email update');
            const persistedStudent = await models.Student.findById(selfStudent._id);
            const persistedUser = await models.User.findById(selfUser._id);
            assert.equal(persistedStudent.email, updatedEmail);
            assert.equal(persistedUser.email, updatedEmail);
            assert.equal(await verifyPassword(PASSWORD, persistedUser.passwordHash), true);
            assert.equal(await activityExists('student.contact.update', selfStudent._id), true);

            const login = await call('/api/auth/login', {
                method: 'POST', body: { email: updatedEmail, password: PASSWORD }
            });
            assertStatus(login, 200, 'Student login after email update');
            const me = await call('/api/auth/me', { token: login.body.token });
            assertStatus(me, 200, 'Student current-user response');
            assert.equal(me.body.user.email, updatedEmail);
            assert.equal(String(me.body.user.studentId), String(selfStudent._id));

            const adminEmail = `${unique('admin-updated-linked-email')}@integration.invalid`;
            const adminEmailUpdate = await call(`/api/students/${otherStudent._id}`, {
                method: 'PUT', token: tokens.admin, body: { email: adminEmail }
            });
            assertStatus(adminEmailUpdate, 200, 'Admin linked Student email update');
            assert.equal((await models.Student.findById(otherStudent._id)).email, adminEmail);
            assert.equal((await models.User.findById(otherUser._id)).email, adminEmail);
            assert.equal(await activityExists('student.profile.update', otherStudent._id), true);
        });

        await t.test('Admin and Warden create valid Rooms; validation and privileged occupancy fields are rejected', { timeout: CASE_TIMEOUT_MS }, async () => {
            const specs = [
                ['shared', tokens.admin, 2],
                ['other', tokens.warden, 2],
                ['moveA', tokens.admin, 2],
                ['moveB', tokens.warden, 2],
                ['full', tokens.admin, 1],
                ['concurrent', tokens.warden, 1],
                ['blocked', tokens.admin, 3],
                ['createAssigned', tokens.admin, 2],
                ['delete', tokens.warden, 1]
            ];
            for (const [key, token, capacity] of specs) {
                const payload = newRoomData(key, capacity);
                const response = await createRoomHttp(payload, token);
                assertStatus(response, 201, `Room ${key} creation`);
                rooms[key] = await models.Room.findOne({ number: payload.number });
                assert.ok(rooms[key]);
                assert.equal(rooms[key].occupied, 0);
                assert.equal(rooms[key].unavailable, 0);
                assert.deepEqual(rooms[key].occupants, []);
                assert.equal(await activityExists('room.create', rooms[key]._id), true);
            }

            const duplicate = await createRoomHttp({
                ...newRoomData('duplicate', 2),
                number: rooms.shared.number,
                hostelId: String(rooms.shared.hostelId)
            }, tokens.admin);
            const invalidCapacityPayload = newRoomData('invalid-capacity', 0);
            const invalidCapacity = await createRoomHttp(invalidCapacityPayload, tokens.admin);
            const missingRequiredPayload = { number: unique('missing-room-field'), floor: 1, capacity: 2 };
            const missingRequired = await createRoomHttp(missingRequiredPayload, tokens.admin);
            const protectedPayload = { ...newRoomData('protected-occupancy', 2), occupied: 0, unavailable: 0, occupants: [] };
            const protectedFields = await createRoomHttp(protectedPayload, tokens.admin);
            const studentRoomPayload = newRoomData('student-forbidden', 2);
            const studentRoom = await createRoomHttp(studentRoomPayload, tokens.self);
            const staffRoomPayload = newRoomData('staff-forbidden', 2);
            const staffRoom = await createRoomHttp(staffRoomPayload, tokens.staff);

            assertStatus(duplicate, 409, 'Duplicate Room number');
            assertStatus(invalidCapacity, 400, 'Room capacity validation');
            assertStatus(missingRequired, 400, 'Room required-field validation');
            assertStatus(protectedFields, 400, 'Client Room occupancy fields');
            assertStatus(studentRoom, 403, 'Student Room creation denial');
            assertStatus(staffRoom, 403, 'Office Staff Room creation denial');
            assert.equal(await models.Room.countDocuments({ number: invalidCapacityPayload.number }), 0);
            assert.equal(await models.Room.countDocuments({ number: missingRequiredPayload.number }), 0);
            assert.equal(await models.Room.countDocuments({ number: protectedPayload.number }), 0);
            assert.equal(await models.Room.countDocuments({ number: studentRoomPayload.number }), 0);
            assert.equal(await models.Room.countDocuments({ number: staffRoomPayload.number }), 0);

            const adminRooms = await call('/api/rooms', { token: tokens.admin });
            const staffRooms = await call('/api/rooms', { token: tokens.staff });
            assertStatus(adminRooms, 200, 'Admin Room list');
            assertStatus(staffRooms, 200, 'Staff Room list');
            assert.ok(adminRooms.body.data.some((room) => room.number === rooms.shared.number));
            assert.ok(staffRooms.body.data.some((room) => room.number === rooms.other.number));

            const assignedPayload = newStudentData('Created Into Room', { roomNumber: rooms.createAssigned.number });
            const assignedCreate = await createStudentHttp(assignedPayload, tokens.admin);
            assertStatus(assignedCreate, 201, 'Student creation with Room assignment');
            const assignedStudent = await models.Student.findById(assignedCreate.body.data._id);
            const assignedRoom = await roomByNumber(rooms.createAssigned.number);
            assert.equal(assignedStudent.roomNumber, rooms.createAssigned.number);
            assert.equal(assignedRoom.occupied, 1);
            assert.deepEqual(assignedRoom.occupants, [assignedStudent.name]);
            assert.equal(await activityExists('student.create', assignedStudent._id), true);

            const failedAssignedPayload = newStudentData('Create Rollback', { roomNumber: unique('missing-room-target') });
            const failedAssigned = await createStudentHttp(failedAssignedPayload, tokens.admin);
            assertStatus(failedAssigned, 404, 'Student creation with missing Room');
            assert.equal(await models.Student.countDocuments({ registrationNumber: failedAssignedPayload.registrationNumber }), 0);
        });

        await t.test('room assignment validates canonical Student IDs and preserves consistency on moves and failures', { timeout: CASE_TIMEOUT_MS }, async () => {
            let response = await assign(rooms.shared.number, selfStudent._id);
            assertStatus(response, 200, 'First Student room assignment');
            response = await assign(rooms.shared.number, otherStudent._id);
            assertStatus(response, 200, 'Second Student room assignment');

            const privateRoomResponse = await call('/api/rooms', { token: tokens.self });
            assertStatus(privateRoomResponse, 200, 'Student private Room response');
            assert.equal(privateRoomResponse.body.count, 1);
            assert.equal(privateRoomResponse.body.data[0].number, rooms.shared.number);
            assert.equal(Object.hasOwn(privateRoomResponse.body.data[0], 'occupants'), false);
            assert.equal(JSON.stringify(privateRoomResponse.body.data[0]).includes(otherStudent.name), false);
            assert.equal((await models.Student.findById(selfStudent._id)).roomNumber, rooms.shared.number);
            assert.deepEqual((await roomByNumber(rooms.shared.number)).occupants, [selfStudent.name, otherStudent.name]);

            const noRoom = await call('/api/rooms', { token: tokens.unassigned });
            assertStatus(noRoom, 200, 'Unassigned Student Room response');
            assert.deepEqual(noRoom.body.data, []);

            const missingId = await assign(rooms.moveA.number);
            const emptyId = await call(`/api/rooms/${encodeURIComponent(rooms.moveA.number)}/assign`, { method: 'POST', token: tokens.admin, body: { studentId: '' } });
            const malformedId = await assign(rooms.moveA.number, 'not-an-object-id');
            const nameFallback = await call(`/api/rooms/${encodeURIComponent(rooms.moveA.number)}/assign`, { method: 'POST', token: tokens.admin, body: { studentName: moveStudent.name } });
            const nonexistentId = await assign(rooms.moveA.number, new mongoose.Types.ObjectId());
            assertStatus(missingId, 400, 'Missing canonical Student ID');
            assertStatus(emptyId, 400, 'Empty canonical Student ID');
            assertStatus(malformedId, 400, 'Malformed canonical Student ID');
            assertStatus(nameFallback, 400, 'Name-based Student fallback rejection');
            assertStatus(nonexistentId, 404, 'Unknown canonical Student ID');
            assert.equal(await models.Student.findById(moveStudent._id).then((student) => student.roomNumber), null);

            response = await assign(rooms.moveA.number, moveStudent._id);
            assertStatus(response, 200, 'Canonical Student room assignment');
            let source = await roomByNumber(rooms.moveA.number);
            assert.equal(source.occupied, 1);
            assert.deepEqual(source.occupants, [moveStudent.name]);
            assert.equal((await models.Student.findById(moveStudent._id)).roomNumber, rooms.moveA.number);

            const repeated = await assign(rooms.moveA.number, moveStudent._id);
            assertStatus(repeated, 400, 'Repeated same-room assignment');
            source = await roomByNumber(rooms.moveA.number);
            assert.equal(source.occupied, 1);
            assert.deepEqual(source.occupants, [moveStudent.name]);

            const { withOperationDiagnostics } = require('./helpers/operationDiagnostics');
            const moveAttempt = await withOperationDiagnostics('Student room move', () => assign(rooms.moveB.number, moveStudent._id));
            response = moveAttempt.value;
            const moveDiagnosticDetails = moveAttempt.diagnostics.length
                ? `; internal diagnostics=${JSON.stringify(moveAttempt.diagnostics)}`
                : '';
            assert.equal(response.status, 200, `Student Room move; HTTP response ${JSON.stringify({ status: response.status, body: diagnosticBody(response.body) })}${moveDiagnosticDetails}`);
            source = await roomByNumber(rooms.moveA.number);
            const destination = await roomByNumber(rooms.moveB.number);
            assert.equal(source.occupied, 0);
            assert.equal(source.unavailable, 0);
            assert.equal(source.status, 'Available');
            assert.deepEqual(source.occupants, []);
            assert.equal(destination.occupied, 1);
            assert.equal(destination.status, 'Available');
            assert.deepEqual(destination.occupants, [moveStudent.name]);
            assert.equal((await models.Student.findById(moveStudent._id)).roomNumber, rooms.moveB.number);

            assertStatus(await assign(rooms.full.number, fullOccupant._id), 200, 'Full-room fixture assignment');
            const studentDenied = await assign(rooms.moveA.number, selfStudent._id, tokens.self);
            assertStatus(studentDenied, 403, 'Student room-management denial');

            const beforeFailedMove = await roomByNumber(rooms.moveB.number);
            const releasesBeforeFailure = await models.Activity.countDocuments({
                action: 'room.student_release',
                resourceId: String(beforeFailedMove._id)
            });
            const failedMove = await assign(rooms.full.number, moveStudent._id);
            assertStatus(failedMove, 400, 'Failed full-room move');
            const afterFailedMove = await roomByNumber(rooms.moveB.number);
            const fullAfterFailure = await roomByNumber(rooms.full.number);
            assert.equal(afterFailedMove.occupied, beforeFailedMove.occupied);
            assert.equal(afterFailedMove.unavailable, beforeFailedMove.unavailable);
            assert.equal(afterFailedMove.status, beforeFailedMove.status);
            assert.deepEqual(afterFailedMove.occupants, beforeFailedMove.occupants);
            assert.equal(fullAfterFailure.occupied, 1);
            assert.equal(fullAfterFailure.status, 'Full');
            assert.deepEqual(fullAfterFailure.occupants, [fullOccupant.name]);
            assert.equal((await models.Student.findById(moveStudent._id)).roomNumber, rooms.moveB.number);
            assert.equal(await models.Activity.countDocuments({
                action: 'room.student_release',
                resourceId: String(beforeFailedMove._id)
            }), releasesBeforeFailure);
            assert.equal(await activityExists('room.student_assign', destination._id), true);
        });

        await t.test('Room release preserves order for first, last, middle, duplicate, and blocked-bed cases', { timeout: 120_000 }, async () => {
            const makeRoom = async (label, capacity) => {
                const payload = newRoomData(label, capacity);
                const response = await createRoomHttp(payload, tokens.admin);
                assertStatus(response, 201, `Room ${label} setup`);
                return roomByNumber(payload.number);
            };
            const makeNamedStudent = (label, name) => fixtures.create('Student', newStudentData(label, { name }));
            const assignInto = async (room, student, label) => assertStatus(
                await assign(room.number, student._id), 200, label
            );

            const firstRoom = await makeRoom('release-first-blocked', 5);
            const firstTarget = await makeRoom('release-first-target', 2);
            const block = await call(`/api/rooms/${encodeURIComponent(firstRoom.number)}/block`, { method: 'POST', token: tokens.admin });
            assertStatus(block, 200, 'Block bed before occupant-release test');
            const first = await makeNamedStudent('release-first-student', 'First Occupant');
            const second = await makeNamedStudent('release-first-second', 'Second Occupant');
            const third = await makeNamedStudent('release-first-third', 'Third Occupant');
            const fourth = await makeNamedStudent('release-first-fourth', 'Fourth Occupant');
            for (const [student, label] of [[first, 'first'], [second, 'second'], [third, 'third'], [fourth, 'fourth']]) {
                await assignInto(firstRoom, student, `Assign ${label} occupant`);
            }
            const movedFirst = await assign(firstTarget.number, first._id);
            assertStatus(movedFirst, 200, 'Remove first occupant while preserving blocked bed');
            let state = await roomByNumber(firstRoom.number);
            assert.equal(state.occupied, 3);
            assert.equal(state.unavailable, 1);
            assert.deepEqual(state.occupants, [second.name, third.name, fourth.name]);
            assert.equal(state.status, 'Available');
            assert.equal((await models.Student.findById(first._id)).roomNumber, firstTarget.number);
            assert.equal((await roomByNumber(firstTarget.number)).status, 'Available');

            const lastRoom = await makeRoom('release-last-source', 3);
            const lastTarget = await makeRoom('release-last-target', 1);
            const lastStudents = [
                await makeNamedStudent('release-last-first', 'Last Case First'),
                await makeNamedStudent('release-last-middle', 'Last Case Middle'),
                await makeNamedStudent('release-last-final', 'Last Case Final')
            ];
            for (const student of lastStudents) await assignInto(lastRoom, student, 'Assign last-case occupant');
            assertStatus(await assign(lastTarget.number, lastStudents[2]._id), 200, 'Remove last occupant');
            state = await roomByNumber(lastRoom.number);
            assert.equal(state.occupied, 2);
            assert.deepEqual(state.occupants, [lastStudents[0].name, lastStudents[1].name]);
            assert.equal(state.status, 'Available');
            assert.equal((await roomByNumber(lastTarget.number)).status, 'Full');

            const middleRoom = await makeRoom('release-middle-source', 3);
            const middleTarget = await makeRoom('release-middle-target', 1);
            const middleStudents = [
                await makeNamedStudent('release-middle-first', 'Middle Case First'),
                await makeNamedStudent('release-middle-selected', 'Middle Case Selected'),
                await makeNamedStudent('release-middle-last', 'Middle Case Last')
            ];
            for (const student of middleStudents) await assignInto(middleRoom, student, 'Assign middle-case occupant');
            assertStatus(await assign(middleTarget.number, middleStudents[1]._id), 200, 'Remove middle occupant');
            state = await roomByNumber(middleRoom.number);
            assert.equal(state.occupied, 2);
            assert.deepEqual(state.occupants, [middleStudents[0].name, middleStudents[2].name]);
            assert.equal(state.status, 'Available');
            assert.equal((await roomByNumber(middleTarget.number)).status, 'Full');

            const duplicateRoom = await makeRoom('release-duplicate-source', 4);
            const duplicateTarget = await makeRoom('release-duplicate-target', 1);
            const duplicateStudents = [
                await makeNamedStudent('release-duplicate-prefix', 'Duplicate Case Prefix'),
                await makeNamedStudent('release-duplicate-one', 'Repeated Occupant'),
                await makeNamedStudent('release-duplicate-two', 'Repeated Occupant'),
                await makeNamedStudent('release-duplicate-suffix', 'Duplicate Case Suffix')
            ];
            for (const student of duplicateStudents) await assignInto(duplicateRoom, student, 'Assign duplicate-name case occupant');
            assert.deepEqual((await roomByNumber(duplicateRoom.number)).occupants, duplicateStudents.map((student) => student.name));
            assertStatus(await assign(duplicateTarget.number, duplicateStudents[2]._id), 200, 'Move one of two same-named Students');
            state = await roomByNumber(duplicateRoom.number);
            assert.equal(state.occupied, 3);
            assert.deepEqual(state.occupants, [
                duplicateStudents[0].name,
                duplicateStudents[1].name,
                duplicateStudents[3].name
            ]);
            assert.equal((await models.Student.findById(duplicateStudents[1]._id)).roomNumber, duplicateRoom.number);
            assert.equal((await models.Student.findById(duplicateStudents[2]._id)).roomNumber, duplicateTarget.number);
            assert.equal(state.status, 'Available');
            assert.equal((await roomByNumber(duplicateTarget.number)).status, 'Full');
        });

        await t.test('Dollar-prefixed Student names remain literal through assignment, rename, move, and deletion', { timeout: CASE_TIMEOUT_MS }, async () => {
            const dollarStudent = await makeStudent('Dollar Name', { name: '$Initial Occupant' });
            const dollarUser = await makeUser('Integration Dollar Student', dollarStudent.email, 'student', dollarStudent._id);
            actorIds.push(dollarUser._id);
            const dollarLogin = await call('/api/auth/login', { method: 'POST', body: { email: dollarUser.email, password: PASSWORD } });
            assertStatus(dollarLogin, 200, 'Dollar-prefixed Student login before archival');
            const sourcePayload = newRoomData('dollar-source', 2);
            const targetPayload = newRoomData('dollar-target', 2);
            assertStatus(await createRoomHttp(sourcePayload, tokens.admin), 201, 'Dollar source Room setup');
            assertStatus(await createRoomHttp(targetPayload, tokens.admin), 201, 'Dollar target Room setup');
            const sourceRoom = await roomByNumber(sourcePayload.number);
            const targetRoom = await roomByNumber(targetPayload.number);

            assertStatus(await assign(sourceRoom.number, dollarStudent._id), 200, 'Assign dollar-prefixed Student name');
            let sourceState = await roomByNumber(sourceRoom.number);
            assert.deepEqual(sourceState.occupants, ['$Initial Occupant']);
            assert.equal(sourceState.status, 'Available');

            const renamed = await call(`/api/students/${dollarStudent._id}`, {
                method: 'PUT', token: tokens.admin, body: { name: '$Renamed Occupant' }
            });
            assertStatus(renamed, 200, 'Rename dollar-prefixed Student');
            assert.equal((await models.Student.findById(dollarStudent._id)).name, '$Renamed Occupant');
            sourceState = await roomByNumber(sourceRoom.number);
            assert.deepEqual(sourceState.occupants, ['$Renamed Occupant']);
            assert.equal(sourceState.status, 'Available');

            assertStatus(await assign(targetRoom.number, dollarStudent._id), 200, 'Reassign renamed dollar-prefixed Student');
            sourceState = await roomByNumber(sourceRoom.number);
            const targetState = await roomByNumber(targetRoom.number);
            assert.equal(sourceState.occupied, 0);
            assert.deepEqual(sourceState.occupants, []);
            assert.equal(sourceState.status, 'Available');
            assert.deepEqual(targetState.occupants, ['$Renamed Occupant']);
            assert.equal(targetState.status, 'Available');
            assert.equal((await models.Student.findById(dollarStudent._id)).roomNumber, targetRoom.number);

            const activeAllotmentBeforeArchive = await models.Allotment.findOne({ studentId: dollarStudent._id, status: 'active' });
            assert.ok(activeAllotmentBeforeArchive);
            assert.equal(String(activeAllotmentBeforeArchive.roomId), String(targetRoom._id));
            assert.ok(activeAllotmentBeforeArchive.bedId);

            const deleted = await call(`/api/students/${dollarStudent._id}`, { method: 'DELETE', token: tokens.admin });
            assertStatus(deleted, 200, 'Delete renamed dollar-prefixed Student');
            const archived = await models.Student.findById(dollarStudent._id);
            assert.ok(archived, 'Archival preserves the Student record for historical references.');
            assert.equal(archived.isArchived, true);
            assert.ok(archived.archivedAt instanceof Date);
            assert.equal(archived.name, '$Renamed Occupant');
            assert.equal(archived.roomNumber, null);
            const releasedAllotment = await models.Allotment.findById(activeAllotmentBeforeArchive._id);
            assert.equal(releasedAllotment.status, 'released');
            assert.ok(releasedAllotment.releasedAt instanceof Date);
            assert.equal(String(releasedAllotment.roomId), String(targetRoom._id));
            const disabledUser = await models.User.findById(dollarUser._id);
            assert.equal(disabledUser.isActive, false);
            assert.equal(disabledUser.studentId, undefined);
            assertStatus(await call('/api/auth/me', { token: dollarLogin.body.token }), 401,
                'Archived Student token rejection');
            const released = await roomByNumber(targetRoom.number);
            assert.equal(released.occupied, 0);
            assert.equal(released.unavailable, 0);
            assert.deepEqual(released.occupants, []);
            assert.equal(released.status, 'Available');
        });

        await t.test('two concurrent requests for the last bed produce exactly one consistent assignment', { timeout: CASE_TIMEOUT_MS }, async () => {
            const responses = await Promise.all([
                assign(rooms.concurrent.number, concurrentStudentA._id),
                assign(rooms.concurrent.number, concurrentStudentB._id)
            ]);
            const concurrentDiagnostics = JSON.stringify(responses.map((response) => ({
                status: response.status,
                body: diagnosticBody(response.body)
            })));
            assert.equal(responses.filter((response) => response.status === 200).length, 1, `Expected exactly one successful assignment; responses=${concurrentDiagnostics}`);
            assert.equal(responses.filter((response) => response.status === 400).length, 1, `Expected exactly one capacity conflict; responses=${concurrentDiagnostics}`);

            const room = await roomByNumber(rooms.concurrent.number);
            const studentA = await models.Student.findById(concurrentStudentA._id);
            const studentB = await models.Student.findById(concurrentStudentB._id);
            const assigned = [studentA, studentB].filter((student) => student.roomNumber === rooms.concurrent.number);
            assert.equal(room.capacity, 1);
            assert.equal(room.occupied, 1);
            assert.equal(room.unavailable, 0);
            assert.equal(room.occupants.length, 1);
            assert.equal(new Set(room.occupants).size, 1);
            assert.equal(await models.Activity.countDocuments({ action: 'room.student_assign', resourceId: String(room._id) }), 1);
            assert.equal(assigned.length, 1);
            assert.equal(room.occupants[0], assigned[0].name);
            assert.equal([studentA, studentB].filter((student) => student.roomNumber === null).length, 1);
            assert.equal(await activityExists('room.student_assign', room._id), true);
        });

        await t.test('bed blocking and release maintain capacity, status, and role restrictions', { timeout: CASE_TIMEOUT_MS }, async () => {
            const blocked = rooms.blocked;
            const blockOne = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/block`, { method: 'POST', token: tokens.admin });
            const blockTwo = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/block`, { method: 'POST', token: tokens.warden });
            const blockThree = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/block`, { method: 'POST', token: tokens.admin });
            const staffBlockDenied = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/block`, { method: 'POST', token: tokens.staff });
            assertStatus(blockOne, 200, 'First bed block');
            assertStatus(blockTwo, 200, 'Second bed block');
            assertStatus(blockThree, 200, 'Third bed block');
            assertStatus(staffBlockDenied, 403, 'Office Staff bed-block denial');
            let state = await roomByNumber(blocked.number);
            assert.equal(state.unavailable, 3);
            assert.equal(state.occupied, 0);
            assert.equal(state.status, 'Full');
            assert.equal(state.occupied + state.unavailable <= state.capacity, true);
            const roomBeforeRejectedChanges = {
                occupied: state.occupied,
                unavailable: state.unavailable,
                status: state.status,
                occupants: [...state.occupants]
            };
            const bedsBeforeRejectedChanges = (await models.Bed.find({ roomId: state._id }).sort({ label: 1 }).select('_id operationalState').lean())
                .map((bed) => [String(bed._id), bed.operationalState]);
            const allotmentsBeforeRejectedChanges = await models.Allotment.countDocuments({ roomId: state._id, status: 'active' });
            const blockActivityBeforeRejectedChanges = await models.Activity.countDocuments({ action: 'room.bed_block', resourceId: String(state._id) });
            const assignmentActivityBeforeRejectedChanges = await models.Activity.countDocuments({ action: 'room.student_assign', resourceId: String(state._id) });

            const overBlock = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/block`, { method: 'POST', token: tokens.admin });
            const allocationToBlockedRoom = await assign(blocked.number, blockedStudentA._id);
            const studentBlock = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/block`, { method: 'POST', token: tokens.self });
            const studentRelease = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/release`, { method: 'POST', token: tokens.self });
            const staffRelease = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/release`, { method: 'POST', token: tokens.staff });
            assertStatus(overBlock, 409, 'Bed block when no available Bed remains');
            assertStatus(allocationToBlockedRoom, 400, 'Assignment to fully blocked room');
            assertStatus(studentBlock, 403, 'Student bed-block denial');
            assertStatus(studentRelease, 403, 'Student bed-release denial');
            assertStatus(staffRelease, 403, 'Office Staff bed-release denial');
            state = await roomByNumber(blocked.number);
            assert.deepEqual({
                occupied: state.occupied,
                unavailable: state.unavailable,
                status: state.status,
                occupants: state.occupants
            }, roomBeforeRejectedChanges, 'Rejected blocking, allocation, and unauthorized operations preserve Room projections.');
            assert.deepEqual((await models.Bed.find({ roomId: state._id }).sort({ label: 1 }).select('_id operationalState').lean())
                .map((bed) => [String(bed._id), bed.operationalState]), bedsBeforeRejectedChanges,
            'Rejected operations preserve each Bed state.');
            assert.equal(await models.Allotment.countDocuments({ roomId: state._id, status: 'active' }), allotmentsBeforeRejectedChanges);
            assert.equal(await models.Activity.countDocuments({ action: 'room.bed_block', resourceId: String(state._id) }), blockActivityBeforeRejectedChanges);
            assert.equal(await models.Activity.countDocuments({ action: 'room.student_assign', resourceId: String(state._id) }), assignmentActivityBeforeRejectedChanges);

            const releaseOne = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/release`, { method: 'POST', token: tokens.warden });
            assertStatus(releaseOne, 200, 'First unavailable-bed release');
            state = await roomByNumber(blocked.number);
            assert.equal(state.unavailable, 2);
            assert.equal(state.status, 'Maintenance');

            const assignAvailableBed = await assign(blocked.number, blockedStudentA._id);
            assertStatus(assignAvailableBed, 200, 'Assignment after bed release');
            state = await roomByNumber(blocked.number);
            assert.equal(state.occupied, 1);
            assert.equal(state.unavailable, 2);
            assert.equal(state.status, 'Full');
            assert.deepEqual(state.occupants, [blockedStudentA.name]);

            const releaseSecond = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/release`, { method: 'POST', token: tokens.admin });
            const releaseThird = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/release`, { method: 'POST', token: tokens.admin });
            assertStatus(releaseSecond, 200, 'Second unavailable-bed release');
            assertStatus(releaseThird, 200, 'Third unavailable-bed release');
            state = await roomByNumber(blocked.number);
            assert.equal(state.occupied, 1);
            assert.equal(state.unavailable, 0);
            assert.equal(state.status, 'Available');
            assert.equal(state.occupied + state.unavailable <= state.capacity, true);
            assert.equal(await models.Student.findById(blockedStudentA._id).then((student) => student.roomNumber), blocked.number);
            assert.equal((await models.Student.findById(blockedStudentB._id)).roomNumber, null);
            assert.equal(await activityExists('room.bed_block', state._id), true);
            assert.equal(await activityExists('room.bed_release', state._id), true);
            const roomBeforeExcessRelease = {
                occupied: state.occupied,
                unavailable: state.unavailable,
                status: state.status,
                occupants: [...state.occupants]
            };
            const bedsBeforeExcessRelease = (await models.Bed.find({ roomId: state._id }).sort({ label: 1 }).select('_id operationalState').lean())
                .map((bed) => [String(bed._id), bed.operationalState]);
            const releaseActivityBeforeExcessRelease = await models.Activity.countDocuments({ action: 'room.bed_release', resourceId: String(state._id) });
            const releaseTooMany = await call(`/api/rooms/${encodeURIComponent(blocked.number)}/release`, { method: 'POST', token: tokens.admin });
            assertStatus(releaseTooMany, 400, 'Excess unavailable-bed release');
            state = await roomByNumber(blocked.number);
            assert.deepEqual({
                occupied: state.occupied,
                unavailable: state.unavailable,
                status: state.status,
                occupants: state.occupants
            }, roomBeforeExcessRelease, 'Excess release preserves Room projections.');
            assert.deepEqual((await models.Bed.find({ roomId: state._id }).sort({ label: 1 }).select('_id operationalState').lean())
                .map((bed) => [String(bed._id), bed.operationalState]), bedsBeforeExcessRelease,
            'Excess release preserves each Bed state.');
            assert.equal(await models.Activity.countDocuments({ action: 'room.bed_release', resourceId: String(state._id) }), releaseActivityBeforeExcessRelease);
        });

        await t.test('Staff/Student deletion is denied; Admin deletion releases Room and disables/unlinks User', { timeout: CASE_TIMEOUT_MS }, async () => {
            const roomPayload = newRoomData('deletion-assignment', 1);
            const roomResponse = await createRoomHttp(roomPayload, tokens.admin);
            assertStatus(roomResponse, 201, 'Deletion test Room setup');
            const room = await roomByNumber(roomPayload.number);
            const assigned = await assign(room.number, deletionStudent._id);
            assertStatus(assigned, 200, 'Deletion test assignment setup');
            const beforeDelete = await roomByNumber(room.number);
            assert.equal(beforeDelete.occupied, 1);
            assert.deepEqual(beforeDelete.occupants, [deletionStudent.name]);

            const login = await call('/api/auth/login', {
                method: 'POST', body: { email: deletionUser.email, password: PASSWORD }
            });
            assertStatus(login, 200, 'Deletion test Student login');
            const staffDenied = await call(`/api/students/${deletionStudent._id}`, { method: 'DELETE', token: tokens.staff });
            const studentDenied = await call(`/api/students/${deletionStudent._id}`, { method: 'DELETE', token: login.body.token });
            assertStatus(staffDenied, 403, 'Staff Student-deletion denial');
            assertStatus(studentDenied, 403, 'Student self-deletion denial');
            assert.ok(await models.Student.findById(deletionStudent._id));
            const userBeforeDelete = await models.User.findById(deletionUser._id);
            assert.equal(userBeforeDelete.isActive, true);
            assert.equal(String(userBeforeDelete.studentId), String(deletionStudent._id));
            const roomAfterDeniedDeletes = await roomByNumber(room.number);
            assert.equal(roomAfterDeniedDeletes.occupied, 1);
            assert.deepEqual(roomAfterDeniedDeletes.occupants, [deletionStudent.name]);

            const { withOperationDiagnostics } = require('./helpers/operationDiagnostics');
            const deletionAttempt = await withOperationDiagnostics('Admin Student deletion', () =>
                call(`/api/students/${deletionStudent._id}`, { method: 'DELETE', token: tokens.admin }));
            const deleted = deletionAttempt.value;
            const deletionDiagnosticDetails = deletionAttempt.diagnostics.length
                ? `; internal diagnostics=${JSON.stringify(deletionAttempt.diagnostics)}`
                : '';
            assert.equal(deleted.status, 200, `Admin Student deletion; HTTP response ${JSON.stringify({ status: deleted.status, body: diagnosticBody(deleted.body) })}${deletionDiagnosticDetails}`);
            const archivedStudent = await models.Student.findById(deletionStudent._id);
            assert.ok(archivedStudent);
            assert.equal(archivedStudent.isArchived, true);
            assert.ok(archivedStudent.archivedAt instanceof Date);
            const released = await roomByNumber(room.number);
            assert.equal(released.occupied, 0);
            assert.deepEqual(released.occupants, []);
            assert.equal(released.status, 'Available');
            const disabledUser = await models.User.findById(deletionUser._id);
            assert.equal(disabledUser.isActive, false);
            assert.equal(disabledUser.studentId, undefined);
            assertStatus(await call('/api/auth/me', { token: login.body.token }), 401, 'Deleted Student token rejection');
            assert.equal(await activityExists('student.archive', deletionStudent._id), true);
            assert.equal(await activityExists('room.student_release', room._id), true);
        });
    });
});
