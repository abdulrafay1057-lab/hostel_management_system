'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const CHECK_IN_DATE = '2026-12-01';
const CHECK_OUT_DATE = '2026-12-05';
const CASE_TIMEOUT_MS = 120_000;

test('real HTTP check-in and check-out operations preserve transaction and room integrity', { timeout: 480_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, db, request }) => {
        // CheckInRecord is written inside transactions. Create its collection
        // only after the guarded test database has passed topology checks.
        await database.ensureTestCollection(db, 'CheckInRecord');

        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const { IDENTIFIERS } = require('../../utils/identifiers');
        const mongoose = require('mongoose');
        const actorIds = [];
        const ownedStudentIds = [];
        const normalizeEmail = (value) => String(value).trim().toLowerCase();

        const makeStudent = async (label, overrides = {}) => {
            const student = await fixtures.create('Student', {
                name: `Check-in ${label}`,
                registrationNumber: database.uniqueTestIdentifier(`checkin-registration-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`),
                email: normalizeEmail(`${database.uniqueTestIdentifier('checkin-email')}@integration.invalid`),
                phone: '03000000000',
                department: 'Integration Testing',
                roomNumber: null,
                ...overrides
            });
            ownedStudentIds.push(student._id);
            return student;
        };

        const makeUser = async (role, studentId) => {
            const linkedStudent = studentId ? await models.Student.findById(studentId).select('email').lean() : null;
            if (studentId && !linkedStudent) throw new Error('The linked Student fixture must exist before its User account is created.');
            const user = await fixtures.create('User', {
                name: `Check-in ${role} actor`,
                email: linkedStudent?.email || `${database.uniqueTestIdentifier(`checkin-user-${role}`)}@integration.invalid`,
                passwordHash: await hashPassword('Check-in-only-test-password-2026'),
                role,
                isActive: true,
                ...(studentId ? { studentId } : {})
            });
            actorIds.push(user._id);
            return { user, token: signToken({ id: String(user._id), role }) };
        };

        const admin = await makeUser('admin');
        const staff = await makeUser('staff');
        const linkedStudent = async (label) => {
            const student = await makeStudent(label);
            const account = await makeUser('student', student._id);
            return { student, account };
        };

        const trackOwnedWrites = async () => {
            if (ownedStudentIds.length) {
                const records = await models.CheckInRecord.find({ studentId: { $in: ownedStudentIds } }).select('_id').lean();
                for (const record of records) fixtures.track('CheckInRecord', record._id);
                const tickets = await models.MaintenanceTicket.find({ studentId: { $in: ownedStudentIds } }).select('_id').lean();
                for (const ticket of tickets) fixtures.track('MaintenanceTicket', ticket._id);
            }
            if (actorIds.length) {
                const activities = await models.Activity.find({ actorId: { $in: actorIds } }).select('_id').lean();
                for (const activity of activities) fixtures.track('Activity', activity._id);
            }
        };

        const call = async (path, options = {}) => {
            try {
                return await request(path, options);
            } finally {
                await trackOwnedWrites();
            }
        };

        const createRoom = async (label, capacity, unavailable = 0) => {
            const room = await fixtures.create('Room', {
                number: database.uniqueTestIdentifier(`checkin-room-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`),
                type: 'Double',
                floor: 1,
                capacity,
                occupied: 0,
                unavailable,
                status: unavailable >= capacity ? 'Full' : unavailable > 0 ? 'Maintenance' : 'Available',
                occupants: []
            });
            const beds = await models.Bed.find({ roomId: room._id, archivedAt: null }).sort({ label: 1 }).select('_id label operationalState').lean();
            return {
                ...room.toObject(),
                fixtureBedLabels: beds.map((bed) => bed.label),
                fixtureAvailableBedLabels: beds.filter((bed) => bed.operationalState === 'Available').map((bed) => bed.label)
            };
        };

        const checkInPayload = (student, room, overrides = {}) => {
            const availableLabels = Array.isArray(room?.fixtureAvailableBedLabels) ? room.fixtureAvailableBedLabels : [];
            const fixtureLabels = Array.isArray(room?.fixtureBedLabels) ? room.fixtureBedLabels : [];
            return {
                studentId: String(student._id),
                date: CHECK_IN_DATE,
                idDocument: 'University ID',
                ...(room?.number === undefined ? {} : { roomNumber: room.number }),
                bed: `Bed ${availableLabels[0] || fixtureLabels[0] || 'A'}`,
                notes: 'Routine arrival',
                ...overrides
            };
        };
        const checkOutPayload = (student, overrides = {}) => ({
            studentId: String(student._id),
            date: CHECK_OUT_DATE,
            keysReturned: true,
            ...overrides
        });
        const postCheckIn = (body, token) => call('/api/checkin/in', { method: 'POST', token, body });
        const postCheckOut = (body, token) => call('/api/checkin/out', { method: 'POST', token, body });
        const assertStatus = (response, status, message) => assert.equal(
            response.status,
            status,
            `${message}; response=${JSON.stringify({ status: response.status, body: response.body && {
                success: response.body.success,
                message: response.body.message,
                count: response.body.count
            } })}`
        );
        const studentHistoryCount = (studentId) => models.CheckInRecord.countDocuments({ studentId });
        const roomState = (room) => models.Room.findById(room._id).lean();
        const activityCount = (filter) => models.Activity.countDocuments({ actorId: { $in: actorIds }, ...filter });
        const assertActivity = async (action, resourceId, actor) => {
            const entry = await models.Activity.findOne({
                actorId: actor.user._id,
                action,
                resourceId: String(resourceId)
            }).lean();
            assert.ok(entry, `Expected activity ${action} for resource ${String(resourceId)}.`);
            assert.equal(entry.actorRole, actor.user.role);
            return entry;
        };

        await t.test('Admin/Staff mutations, authentication, history access, and Student isolation', { timeout: CASE_TIMEOUT_MS }, async () => {
            const { student: studentA, account: accountA } = await linkedStudent('History A');
            const { student: studentB, account: accountB } = await linkedStudent('History B');
            const roomA = await createRoom('history-a', 2);
            const roomB = await createRoom('history-b', 2);

            const createdA = await postCheckIn(checkInPayload(studentA, roomA), admin.token);
            const createdB = await postCheckIn(checkInPayload(studentB, roomB), staff.token);
            assertStatus(createdA, 201, 'Admin check-in');
            assertStatus(createdB, 201, 'Staff check-in');

            const adminHistory = await call('/api/checkin', { token: admin.token });
            const staffHistory = await call('/api/checkin', { token: staff.token });
            const studentAHistory = await call(`/api/checkin?studentId=${studentB._id}`, { token: accountA.token });
            const studentBHistory = await call('/api/checkin', { token: accountB.token });
            assertStatus(adminHistory, 200, 'Admin check-in history');
            assertStatus(staffHistory, 200, 'Staff check-in history');
            assertStatus(studentAHistory, 200, 'Student A own history');
            assertStatus(studentBHistory, 200, 'Student B own history');
            assert.ok(adminHistory.body.data.some((record) => String(record.studentId) === String(studentA._id)));
            assert.ok(adminHistory.body.data.some((record) => String(record.studentId) === String(studentB._id)));
            assert.ok(staffHistory.body.data.some((record) => String(record.studentId) === String(studentA._id)));
            assert.ok(staffHistory.body.data.some((record) => String(record.studentId) === String(studentB._id)));
            assert.deepEqual(studentAHistory.body.data.map((record) => String(record.studentId)), [String(studentA._id)]);
            assert.deepEqual(studentBHistory.body.data.map((record) => String(record.studentId)), [String(studentB._id)]);

            const studentMutationIn = await postCheckIn(checkInPayload(studentA, roomA), accountA.token);
            const studentMutationOut = await postCheckOut(checkOutPayload(studentA), accountA.token);
            const unauthenticatedIn = await call('/api/checkin/in', { method: 'POST', body: checkInPayload(studentA, roomA) });
            const unauthenticatedOut = await call('/api/checkin/out', { method: 'POST', body: checkOutPayload(studentA) });
            assertStatus(studentMutationIn, 403, 'Student check-in denial');
            assertStatus(studentMutationOut, 403, 'Student check-out denial');
            assertStatus(unauthenticatedIn, 401, 'Unauthenticated check-in denial');
            assertStatus(unauthenticatedOut, 401, 'Unauthenticated check-out denial');
            assert.equal(await studentHistoryCount(studentA._id), 1);
            assert.equal(await studentHistoryCount(studentB._id), 1);
        });

        await t.test('Successful repeated check-in and room movement maintain single occupancy; a full destination rolls back', { timeout: CASE_TIMEOUT_MS }, async () => {
            const student = await makeStudent('Repeat and Move');
            const source = await createRoom('repeat-source', 4, 1);
            const destination = await createRoom('repeat-destination', 3);
            const full = await createRoom('repeat-full', 1);
            const blocker = await makeStudent('Repeat Full Blocker');

            const first = await postCheckIn(checkInPayload(student, source, { date: '2000-02-29' }), admin.token);
            assertStatus(first, 201, 'Initial check-in');
            assert.equal(String(first.body.data.studentId), String(student._id));
            assert.equal(first.body.data.studentName, student.name);
            assert.equal(first.body.data.type, 'checkin');
            assert.equal(first.body.data.roomNumber, source.number);
            assert.equal(first.body.data.date, '2000-02-29');
            assert.equal(first.body.data.bed, 'Bed B');
            assert.equal(first.body.data.idDocument, 'University ID');
            assert.equal((await models.Student.findById(student._id)).roomNumber, source.number);
            let state = await roomState(source);
            assert.equal(state.occupied, 1);
            assert.equal(state.unavailable, 1);
            assert.deepEqual(state.occupants, [student.name]);
            assert.equal(state.status, 'Available');
            assert.equal(await studentHistoryCount(student._id), 1);
            const originalAllotment = await models.Allotment.findOne({ studentId: student._id, status: 'active' }).lean();
            assert.ok(originalAllotment, 'Initial check-in creates one canonical active allotment.');
            const checkinActivity = await assertActivity('checkin.create', first.body.data._id, admin);
            assert.equal(checkinActivity.resourceType, 'checkin');
            await assertActivity('room.student_assign', source._id, admin);

            const repeated = await postCheckIn(checkInPayload(student, source), staff.token);
            assertStatus(repeated, 201, 'Repeated same-room check-in');
            state = await roomState(source);
            assert.equal(state.occupied, 1);
            assert.equal(state.unavailable, 1);
            assert.deepEqual(state.occupants, [student.name]);
            assert.equal(state.status, 'Available');
            assert.equal(await studentHistoryCount(student._id), 2);
            const repeatedAllotments = await models.Allotment.find({ studentId: student._id, status: 'active' }).lean();
            assert.equal(repeatedAllotments.length, 1, 'Checking into the same verified Bed does not create a duplicate active allotment.');
            assert.equal(String(repeated.body.data.allotmentId), String(originalAllotment._id));

            const moved = await postCheckIn(checkInPayload(student, destination), admin.token);
            assertStatus(moved, 201, 'Check-in move to a different Room');
            const sourceAfterMove = await roomState(source);
            const destinationAfterMove = await roomState(destination);
            assert.equal(sourceAfterMove.occupied, 0);
            assert.equal(sourceAfterMove.unavailable, 1);
            assert.deepEqual(sourceAfterMove.occupants, []);
            assert.equal(sourceAfterMove.status, 'Maintenance');
            assert.equal(destinationAfterMove.occupied, 1);
            assert.deepEqual(destinationAfterMove.occupants, [student.name]);
            assert.equal(destinationAfterMove.status, 'Available');
            assert.equal((await models.Student.findById(student._id)).roomNumber, destination.number);
            assert.equal(moved.body.data.roomNumber, destination.number);
            assert.equal(await studentHistoryCount(student._id), 3);
            await assertActivity('room.student_release', source._id, admin);
            await assertActivity('room.student_assign', destination._id, admin);
            await assertActivity('checkin.create', moved.body.data._id, admin);

            const blockerCheckIn = await postCheckIn(checkInPayload(blocker, full), staff.token);
            assertStatus(blockerCheckIn, 201, 'Fill destination Room');
            const beforeFailure = await roomState(destination);
            const historyBeforeFailure = await studentHistoryCount(student._id);
            const releaseActivityBefore = await activityCount({ action: 'room.student_release', resourceId: String(destination._id) });
            const assignActivityBefore = await activityCount({ action: 'room.student_assign', resourceId: String(full._id) });
            const failedMove = await postCheckIn(checkInPayload(student, full), staff.token);
            assertStatus(failedMove, 409, 'Check-in move to a Bed occupied by another Student');
            const afterFailure = await roomState(destination);
            const fullAfterFailure = await roomState(full);
            assert.equal(afterFailure.occupied, beforeFailure.occupied);
            assert.equal(afterFailure.unavailable, beforeFailure.unavailable);
            assert.equal(afterFailure.status, beforeFailure.status);
            assert.deepEqual(afterFailure.occupants, beforeFailure.occupants);
            assert.equal(fullAfterFailure.occupied, 1);
            assert.deepEqual(fullAfterFailure.occupants, [blocker.name]);
            assert.equal((await models.Student.findById(student._id)).roomNumber, destination.number);
            assert.equal(await studentHistoryCount(student._id), historyBeforeFailure);
            assert.equal(await activityCount({ action: 'room.student_release', resourceId: String(destination._id) }), releaseActivityBefore);
            assert.equal(await activityCount({ action: 'room.student_assign', resourceId: String(full._id) }), assignActivityBefore);
        });

        await t.test('Check-in missing, malformed, nonexistent, full-room, and invalid-date requests leave no partial writes', { timeout: CASE_TIMEOUT_MS }, async () => {
            const student = await makeStudent('Check-in validation');
            const room = await createRoom('checkin-validation', 2);
            const validationRoomBeforeIds = await roomState(room);
            const validationHistoryBeforeIds = await studentHistoryCount(student._id);
            const validationActivityBeforeIds = await activityCount({ action: 'checkin.create' });
            const validationAssignmentActivityBeforeIds = await activityCount({ action: 'room.student_assign', resourceId: String(room._id) });
            const missing = await postCheckIn({ studentId: String(student._id) }, admin.token);
            assertStatus(missing, 400, 'Missing check-in fields');

            const invalidStudentIds = ['', 'not-an-object-id', '507f1f77bcf86cd79943901', '507f1f77bcf86cd7994390111', 123, null, [], {}];
            for (const studentId of invalidStudentIds) {
                assertStatus(
                    await postCheckIn(checkInPayload(student, room, { studentId }), admin.token),
                    400,
                    `Invalid check-in Student ID ${JSON.stringify(studentId)}`
                );
            }
            const missingIdPayload = checkInPayload(student, room);
            delete missingIdPayload.studentId;
            assertStatus(await postCheckIn(missingIdPayload, admin.token), 400, 'Missing check-in Student ID');
            assert.equal((await models.Student.findById(student._id)).roomNumber, null);
            assert.equal(await studentHistoryCount(student._id), validationHistoryBeforeIds);
            assert.deepEqual(await roomState(room), validationRoomBeforeIds);
            assert.equal(await activityCount({ action: 'checkin.create' }), validationActivityBeforeIds);
            assert.equal(await activityCount({ action: 'room.student_assign', resourceId: String(room._id) }), validationAssignmentActivityBeforeIds);
            const nonexistentStudent = await postCheckIn(checkInPayload(student, room, { studentId: String(new mongoose.Types.ObjectId()) }), admin.token);
            assertStatus(nonexistentStudent, 404, 'Nonexistent Student');
            const nonexistentRoom = await postCheckIn(checkInPayload(student, { number: database.uniqueTestIdentifier('missing-room') }), admin.token);
            assertStatus(nonexistentRoom, 404, 'Nonexistent Room');

            const fullRoom = await createRoom('checkin-full', 1);
            const fullOccupant = await makeStudent('Check-in full occupant');
            assertStatus(await postCheckIn(checkInPayload(fullOccupant, fullRoom), staff.token), 201, 'Fill Room for rejection');
            const fullCandidate = await makeStudent('Check-in full candidate');
            const fullRejected = await postCheckIn(checkInPayload(fullCandidate, fullRoom), admin.token);
            assertStatus(fullRejected, 409, 'Full Room Bed is already occupied');

            const unavailableRoom = await createRoom('checkin-unavailable', 2, 2);
            const unavailableCandidate = await makeStudent('Check-in unavailable candidate');
            const unavailableRejected = await postCheckIn(checkInPayload(unavailableCandidate, unavailableRoom), staff.token);
            assertStatus(unavailableRejected, 409, 'Selected Maintenance Bed is unavailable');

            const invalidDateStudent = await makeStudent('Check-in invalid date');
            const invalidDateRoom = await createRoom('checkin-invalid-date', 2);
            const checkinActivitiesBeforeInvalidDate = await activityCount({ action: 'checkin.create' });
            const roomAssignmentsBeforeInvalidDate = await activityCount({ action: 'room.student_assign', resourceId: String(invalidDateRoom._id) });
            const invalidDateRoomBefore = await roomState(invalidDateRoom);
            const invalidDates = ['2026-02-30', '1900-02-29', '2026-2-03', 'not-a-date', 20260228, null, [], {}];
            for (const date of invalidDates) {
                assertStatus(
                    await postCheckIn(checkInPayload(invalidDateStudent, invalidDateRoom, { date }), admin.token),
                    400,
                    `Invalid check-in date ${JSON.stringify(date)}`
                );
            }

            assert.equal((await models.Student.findById(student._id)).roomNumber, null);
            assert.equal(await studentHistoryCount(student._id), 0);
            assert.equal(await models.Student.findById(fullCandidate._id).then((document) => document.roomNumber), null);
            assert.equal(await models.Student.findById(unavailableCandidate._id).then((document) => document.roomNumber), null);
            assert.equal(await models.Student.findById(invalidDateStudent._id).then((document) => document.roomNumber), null);
            assert.equal(await studentHistoryCount(invalidDateStudent._id), 0);
            assert.deepEqual(await roomState(invalidDateRoom), invalidDateRoomBefore);
            assert.equal(await activityCount({ action: 'checkin.create' }), checkinActivitiesBeforeInvalidDate);
            assert.equal(await activityCount({ action: 'room.student_assign', resourceId: String(invalidDateRoom._id) }), roomAssignmentsBeforeInvalidDate);
        });

        await t.test('Check-out required fields, keys, Student, Room, and invalid-date failures preserve state', { timeout: CASE_TIMEOUT_MS }, async () => {
            const missing = await postCheckOut({}, admin.token);
            assertStatus(missing, 400, 'Missing check-out fields');
            const noKeys = await postCheckOut({ studentId: '64b000000000000000000002', date: CHECK_OUT_DATE, keysReturned: false }, admin.token);
            assertStatus(noKeys, 400, 'Keys not returned');
            const malformedId = await postCheckOut({ studentId: 'not-an-object-id', date: CHECK_OUT_DATE, keysReturned: true }, admin.token);
            assertStatus(malformedId, 400, 'Malformed checkout Student ID');
            const nonexistentStudent = await postCheckOut({ studentId: String(new mongoose.Types.ObjectId()), date: CHECK_OUT_DATE, keysReturned: true }, staff.token);
            assertStatus(nonexistentStudent, 404, 'Nonexistent checkout Student');

            const unassigned = await makeStudent('Check-out without Room');
            const noRoom = await postCheckOut(checkOutPayload(unassigned), staff.token);
            assertStatus(noRoom, 400, 'Student without an assigned Room');

            const student = await makeStudent('Check-out invalid date');
            const room = await createRoom('checkout-invalid-date', 2, 1);
            assertStatus(await postCheckIn(checkInPayload(student, room), admin.token), 201, 'Assign before invalid checkout date');
            const before = await roomState(room);
            const countBefore = await studentHistoryCount(student._id);
            const releaseActivityBefore = await activityCount({ action: 'room.student_release', resourceId: String(room._id) });
            const checkoutActivityBefore = await activityCount({ action: 'checkout.create' });
            const maintenanceActivityBefore = await activityCount({ action: 'maintenance.create_from_checkout' });
            const ticketsBefore = await models.MaintenanceTicket.countDocuments({ studentId: student._id });
            const maintenanceCounterBefore = await models.IdentifierCounter.findById('maintenance').lean();
            const paymentCounterBefore = await models.IdentifierCounter.findById('payment').lean();
            const invalidStudentIds = ['', 'not-an-object-id', '507f1f77bcf86cd79943901', '507f1f77bcf86cd7994390111', 123, null, [], {}];
            for (const studentId of invalidStudentIds) {
                assertStatus(
                    await postCheckOut(checkOutPayload(student, { studentId, condition: 'Damage to report' }), staff.token),
                    400,
                    `Invalid checkout Student ID ${JSON.stringify(studentId)}`
                );
            }
            const missingIdPayload = checkOutPayload(student);
            delete missingIdPayload.studentId;
            assertStatus(await postCheckOut(missingIdPayload, staff.token), 400, 'Missing checkout Student ID');

            const invalidDates = ['2026-02-30', '1900-02-29', '2026-2-03', 'not-a-date', 20261205, null, [], {}];
            for (const date of invalidDates) {
                assertStatus(
                    await postCheckOut(checkOutPayload(student, { date, condition: 'Damage to report' }), staff.token),
                    400,
                    `Invalid checkout date ${JSON.stringify(date)}`
                );
            }

            const invalidKeyValues = [false, 'false', 'true', 0, 1, null, [], {}];
            for (const keysReturned of invalidKeyValues) {
                assertStatus(
                    await postCheckOut(checkOutPayload(student, { keysReturned, condition: 'Damage to report' }), staff.token),
                    400,
                    `Invalid keysReturned value ${JSON.stringify(keysReturned)}`
                );
            }
            const missingKeysPayload = checkOutPayload(student, { condition: 'Damage to report' });
            delete missingKeysPayload.keysReturned;
            assertStatus(await postCheckOut(missingKeysPayload, staff.token), 400, 'Missing keysReturned');
            const after = await roomState(room);
            assert.equal(after.occupied, before.occupied);
            assert.equal(after.unavailable, before.unavailable);
            assert.equal(after.status, before.status);
            assert.deepEqual(after.occupants, before.occupants);
            assert.equal((await models.Student.findById(student._id)).roomNumber, room.number);
            assert.equal(await studentHistoryCount(student._id), countBefore);
            assert.equal(await activityCount({ action: 'room.student_release', resourceId: String(room._id) }), releaseActivityBefore);
            assert.equal(await activityCount({ action: 'checkout.create' }), checkoutActivityBefore);
            assert.equal(await activityCount({ action: 'maintenance.create_from_checkout' }), maintenanceActivityBefore);
            assert.equal(await models.MaintenanceTicket.countDocuments({ studentId: student._id }), ticketsBefore);
            assert.equal((await models.IdentifierCounter.findById('maintenance').lean()).sequence, maintenanceCounterBefore.sequence);
            assert.equal((await models.IdentifierCounter.findById('payment').lean()).sequence, paymentCounterBefore.sequence);
        });

        await t.test('Ordinary checkout releases one occupant, preserves order and blocked beds, and cannot repeat', { timeout: CASE_TIMEOUT_MS }, async () => {
            const room = await createRoom('checkout-order', 4, 1);
            const first = await makeStudent('Checkout order first');
            const middle = await makeStudent('Checkout order middle');
            const last = await makeStudent('Checkout order last');
            for (const [student, label] of [[first, 'Bed B'], [middle, 'Bed C'], [last, 'Bed D']]) {
                assertStatus(await postCheckIn(checkInPayload(student, room, { bed: label }), admin.token), 201, 'Check-in before ordered checkout');
            }
            const before = await roomState(room);
            assert.equal(before.occupied, 3);
            assert.equal(before.unavailable, 1);
            assert.deepEqual(before.occupants, [first.name, middle.name, last.name]);
            assert.equal(before.status, 'Full');
            const ticketCountBefore = await models.MaintenanceTicket.countDocuments({ studentId: middle._id });

            const checkout = await postCheckOut(checkOutPayload(middle, { date: '2024-02-29', notes: 'Routine departure' }), staff.token);
            assertStatus(checkout, 201, 'Ordinary check-out');
            assert.equal(String(checkout.body.data.studentId), String(middle._id));
            assert.equal(checkout.body.data.studentName, middle.name);
            assert.equal(checkout.body.data.type, 'checkout');
            assert.equal(checkout.body.data.date, '2024-02-29');
            assert.equal(checkout.body.data.roomNumber, room.number);
            assert.equal(checkout.body.data.keysReturned, true);
            assert.equal(checkout.body.data.condition, 'None');
            assert.equal(checkout.body.data.notes, 'Routine departure');
            fixtures.track('CheckInRecord', checkout.body.data._id);
            assert.equal((await models.Student.findById(middle._id)).roomNumber, null);

            const after = await roomState(room);
            assert.equal(after.occupied, 2);
            assert.equal(after.unavailable, 1);
            assert.deepEqual(after.occupants, [first.name, last.name]);
            assert.equal(after.status, 'Available');
            assert.equal(await models.MaintenanceTicket.countDocuments({ studentId: middle._id }), ticketCountBefore);
            await assertActivity('checkout.create', checkout.body.data._id, staff);
            await assertActivity('room.student_release', room._id, staff);

            const historyBeforeRepeat = await studentHistoryCount(middle._id);
            const repeated = await postCheckOut(checkOutPayload(middle), admin.token);
            assertStatus(repeated, 400, 'Repeated checkout without a Room assignment');
            assert.equal(await studentHistoryCount(middle._id), historyBeforeRepeat);
            const afterRepeat = await roomState(room);
            assert.equal(afterRepeat.occupied, 2);
            assert.equal(afterRepeat.unavailable, 1);
            assert.deepEqual(afterRepeat.occupants, [first.name, last.name]);
        });

        await t.test('Damage checkout creates one High-priority ticket and advances only maintenance counter', { timeout: CASE_TIMEOUT_MS }, async () => {
            const student = await makeStudent('Damage checkout');
            const room = await createRoom('damage-checkout', 2, 1);
            const checkin = await postCheckIn(checkInPayload(student, room), staff.token);
            assertStatus(checkin, 201, 'Check-in before damage checkout');
            fixtures.track('CheckInRecord', checkin.body.data._id);
            assert.equal((await roomState(room)).status, 'Full');

            const maintenanceBefore = await models.IdentifierCounter.findById('maintenance').lean();
            const paymentBefore = await models.IdentifierCounter.findById('payment').lean();
            assert.ok(maintenanceBefore && Number.isSafeInteger(maintenanceBefore.sequence));
            assert.ok(paymentBefore && Number.isSafeInteger(paymentBefore.sequence));
            const expectedTicketId = `${IDENTIFIERS.maintenance.prefix}${IDENTIFIERS.maintenance.offset + maintenanceBefore.sequence + 1}`;
            const checkout = await postCheckOut(checkOutPayload(student, {
                condition: 'Damage to report',
                notes: 'Door hinge is damaged'
            }), admin.token);
            assertStatus(checkout, 201, 'Damage-related check-out');
            fixtures.track('CheckInRecord', checkout.body.data._id);
            assert.equal(checkout.body.data.type, 'checkout');
            assert.equal(checkout.body.data.condition, 'Damage to report');
            assert.equal(checkout.body.data.keysReturned, true);
            assert.equal((await models.Student.findById(student._id)).roomNumber, null);

            const released = await roomState(room);
            assert.equal(released.occupied, 0);
            assert.equal(released.unavailable, 1);
            assert.deepEqual(released.occupants, []);
            assert.equal(released.status, 'Maintenance');

            const tickets = await models.MaintenanceTicket.find({ studentId: student._id }).lean();
            assert.equal(tickets.length, 1);
            const [ticket] = tickets;
            fixtures.track('MaintenanceTicket', ticket._id);
            assert.equal(ticket.ticketId, expectedTicketId);
            assert.equal(ticket.room, room.number);
            assert.equal(String(ticket.studentId), String(student._id));
            assert.equal(ticket.issue, 'Check-out damage report: Door hinge is damaged');
            assert.equal(ticket.priority, 'High');
            assert.equal(ticket.date, CHECK_OUT_DATE);
            assert.equal(ticket.status, 'Open');

            const maintenanceAfter = await models.IdentifierCounter.findById('maintenance').lean();
            const paymentAfter = await models.IdentifierCounter.findById('payment').lean();
            assert.equal(maintenanceAfter.sequence, maintenanceBefore.sequence + 1);
            assert.equal(paymentAfter.sequence, paymentBefore.sequence);
            await assertActivity('maintenance.create_from_checkout', ticket.ticketId, admin);
            await assertActivity('checkout.create', checkout.body.data._id, admin);
            await assertActivity('room.student_release', room._id, admin);
        });

        await t.test('Concurrent check-ins for a one-bed Room commit one consistent allocation', { timeout: CASE_TIMEOUT_MS }, async () => {
            const room = await createRoom('concurrent-last-bed', 1);
            const studentA = await makeStudent('Concurrent A');
            const studentB = await makeStudent('Concurrent B');
            const checkinActivitiesBefore = await activityCount({ action: 'checkin.create' });
            const responses = await Promise.all([
                postCheckIn(checkInPayload(studentA, room), admin.token),
                postCheckIn(checkInPayload(studentB, room), staff.token)
            ]);
            assert.equal(responses.filter((response) => response.status === 201).length, 1,
                `Expected one committed check-in; statuses=${responses.map((response) => response.status).join(',')}`);
            assert.equal(responses.filter((response) => response.status === 409).length, 1,
                `Expected one capacity rejection; statuses=${responses.map((response) => response.status).join(',')}`);

            const roomAfter = await roomState(room);
            const persistedA = await models.Student.findById(studentA._id);
            const persistedB = await models.Student.findById(studentB._id);
            const assigned = [persistedA, persistedB].filter((student) => student.roomNumber === room.number);
            assert.equal(roomAfter.capacity, 1);
            assert.equal(roomAfter.occupied, 1);
            assert.equal(roomAfter.unavailable, 0);
            assert.equal(roomAfter.status, 'Full');
            assert.equal(roomAfter.occupants.length, 1);
            assert.equal(assigned.length, 1);
            assert.equal(roomAfter.occupants[0], assigned[0].name);
            assert.equal(await studentHistoryCount(studentA._id) + await studentHistoryCount(studentB._id), 1);
            assert.equal(await activityCount({ action: 'room.student_assign', resourceId: String(room._id) }), 1);
            assert.equal(await activityCount({ action: 'checkin.create' }), checkinActivitiesBefore + 1);
            const winnerIndex = responses[0].status === 201 ? 0 : 1;
            const winner = winnerIndex === 0 ? studentA : studentB;
            const loser = winnerIndex === 0 ? studentB : studentA;
            const winnerActor = winnerIndex === 0 ? admin : staff;
            const winnerResponse = responses[winnerIndex];
            assert.equal(await studentHistoryCount(winner._id), 1);
            assert.equal(await studentHistoryCount(loser._id), 0);
            assert.equal(await models.Student.findById(loser._id).then((student) => student.roomNumber), null);
            const committedCheckinActivity = await assertActivity('checkin.create', winnerResponse.body.data._id, winnerActor);
            assert.equal(committedCheckinActivity.resourceType, 'checkin');
        });
    });
});
