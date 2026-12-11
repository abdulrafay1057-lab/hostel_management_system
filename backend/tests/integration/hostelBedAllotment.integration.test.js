'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

test('canonical Hostel, Bed, and Allotment APIs enforce ownership, uniqueness, capacity, and lifecycle rules', { timeout: 240_000 }, async () => {
    await withTestServer(async ({ db, fixtures, models, request }) => {
        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const unique = (prefix) => database.uniqueTestIdentifier(prefix);
        const passwordHash = await hashPassword('Housing-integration-password-2026');
        const admin = await fixtures.create('User', { name: 'Housing Admin', email: `${unique('housing-admin')}@integration.invalid`, passwordHash, role: 'admin', isActive: true });
        const warden = await fixtures.create('User', { name: 'Housing Warden', email: `${unique('housing-warden')}@integration.invalid`, passwordHash, role: 'warden', isActive: true });
        const officeStaff = await fixtures.create('User', { name: 'Housing Office Staff', email: `${unique('housing-office')}@integration.invalid`, passwordHash, role: 'staff', isActive: true });
        const studentA = await fixtures.create('Student', { name: 'Housing Student A', registrationNumber: unique('housing-reg-a'), email: `${unique('housing-a')}@integration.invalid`, phone: '03000000001', department: 'Integration', roomNumber: null });
        const studentB = await fixtures.create('Student', { name: 'Housing Student B', registrationNumber: unique('housing-reg-b'), email: `${unique('housing-b')}@integration.invalid`, phone: '03000000002', department: 'Integration', roomNumber: null });
        const studentC = await fixtures.create('Student', { name: 'Housing Student C', registrationNumber: unique('housing-reg-c'), email: `${unique('housing-c')}@integration.invalid`, phone: '03000000003', department: 'Integration', roomNumber: null });
        const studentD = await fixtures.create('Student', { name: 'Housing Student D', registrationNumber: unique('housing-reg-d'), email: `${unique('housing-d')}@integration.invalid`, phone: '03000000004', department: 'Integration', roomNumber: null });
        const studentUser = await fixtures.create('User', { name: studentA.name, email: studentA.email, passwordHash, role: 'student', studentId: studentA._id, isActive: true });
        const hostelCode = unique('housing-hostel').toUpperCase();
        const hostel = await fixtures.create('Hostel', { code: hostelCode, name: 'Fixture-owned Housing Hostel', address: 'Integration fixture' });
        const sharedHostelBefore = await models.Hostel.findOne({ code: 'H01' }).select('_id status archivedAt').lean();
        assert.ok(sharedHostelBefore, 'The suite requires the shared H01 startup fixture.');
        const counterBefore = {
            payment: await models.IdentifierCounter.collection.findOne({ _id: 'payment' }),
            maintenance: await models.IdentifierCounter.collection.findOne({ _id: 'maintenance' })
        };
        assert.ok(counterBefore.payment && counterBefore.maintenance, 'Both guarded identifier counters must already exist.');
        const token = (user) => signToken({ id: String(user._id), role: user.role });
        const adminToken = token(admin);
        const wardenToken = token(warden);
        const officeToken = token(officeStaff);
        const studentToken = token(studentUser);
        const number = unique('housing-room');
        const ownedRoomNumbers = new Set([number]);
        const trackOperations = async () => {
            const rooms = await models.Room.find({ number: { $in: [...ownedRoomNumbers] } }).select('_id').lean();
            const roomIds = rooms.map((item) => item._id);
            const [beds, allotments, activities] = await Promise.all([
                models.Bed.find({ roomId: { $in: roomIds } }).select('_id').lean(),
                models.Allotment.find({ studentId: { $in: [studentA._id, studentB._id, studentC._id, studentD._id] } }).select('_id').lean(),
                models.Activity.find({ actorId: { $in: [admin._id, warden._id, officeStaff._id, studentUser._id] } }).select('_id').lean()
            ]);
            for (const row of rooms) fixtures.track('Room', row._id);
            for (const row of beds) fixtures.track('Bed', row._id);
            for (const row of allotments) fixtures.track('Allotment', row._id);
            for (const row of activities) fixtures.track('Activity', row._id);
        };
        const call = async (path, options = {}) => {
            try { return await request(path, options); }
            finally { await trackOperations(); }
        };
        const assertStatus = (response, status, label) => assert.equal(response.status, status, `${label}: ${JSON.stringify(response.body && { success: response.body.success, message: response.body.message })}`);

        const createRoom = await call('/api/rooms', { method: 'POST', token: adminToken, body: { hostelId: String(hostel._id), number, type: 'Double', floor: 1, capacity: 3 } });
        assertStatus(createRoom, 201, 'Admin creates canonical Room and Bed inventory');
        const room = await models.Room.findOne({ number });
        const beds = await models.Bed.find({ roomId: room._id, archivedAt: null }).sort({ label: 1 });
        assert.equal(String(room.hostelId), String(hostel._id));
        assert.deepEqual(beds.map((bed) => bed.label), ['A', 'B', 'C']);

        const duplicateHostelAttempt = await fixtures.create('Hostel', { code: hostelCode, name: 'Duplicate fixture Hostel' }).then(
            (value) => ({ value }), (error) => ({ error })
        );
        assert.equal(duplicateHostelAttempt.error?.code, 11000, 'The unique Hostel code index must reject a duplicate.');
        assert.equal(await models.Hostel.countDocuments({ code: hostelCode }), 1);

        const duplicateLabelAttempt = await fixtures.create('Bed', { roomId: room._id, label: 'A', operationalState: 'Available' }).then(
            (value) => ({ value }), (error) => ({ error })
        );
        assert.equal(duplicateLabelAttempt.error?.code, 11000, 'The unique Room/Bed label index must reject a duplicate.');
        assert.equal(await models.Bed.countDocuments({ roomId: room._id }), 3);

        const visibleBeds = await call(`/api/beds/rooms/${room._id}`, { token: officeToken });
        assertStatus(visibleBeds, 200, 'Office Staff may view bed inventory');
        assert.deepEqual(visibleBeds.body.data.map((bed) => bed.state), ['Available', 'Available', 'Available']);

        const assignA = await call('/api/allotments', { method: 'POST', token: officeToken, body: { studentId: String(studentA._id), roomId: String(room._id), bedId: String(beds[0]._id) } });
        assertStatus(assignA, 201, 'Office Staff allocates an available Bed');
        const projectedRoom = await models.Room.findById(room._id);
        assert.equal(projectedRoom.occupied, 1);
        assert.deepEqual(projectedRoom.occupants, [studentA.name]);
        assert.equal((await models.Student.findById(studentA._id)).roomNumber, number);
        const studentHistory = await call('/api/allotments/me', { token: studentToken });
        assertStatus(studentHistory, 200, 'Student reads own allotment history');
        assert.equal(studentHistory.body.count, 1);
        assert.equal(String(studentHistory.body.data[0].studentId), String(studentA._id));

        const duplicateStudentAllotment = await fixtures.create('Allotment', {
            studentId: studentA._id, roomId: room._id, bedId: beds[2]._id,
            status: 'active', assignmentResolution: 'verified'
        }).then((value) => ({ value }), (error) => ({ error }));
        assert.equal(duplicateStudentAllotment.error?.code, 11000, 'The partial unique active-Student index must reject a second active allotment.');
        const duplicateActiveBed = await fixtures.create('Allotment', {
            studentId: studentB._id, roomId: room._id, bedId: beds[0]._id,
            status: 'active', assignmentResolution: 'verified'
        }).then((value) => ({ value }), (error) => ({ error }));
        assert.equal(duplicateActiveBed.error?.code, 11000, 'The partial unique active-Bed index must reject a second active allotment.');
        assert.equal(await models.Allotment.countDocuments({ studentId: studentA._id, status: 'active' }), 1);
        assert.equal(await models.Allotment.countDocuments({ bedId: beds[0]._id, status: 'active' }), 1);

        const invalidDestinationBed = new mongoose.Types.ObjectId();
        const failedTransfer = await call(`/api/allotments/${assignA.body.data._id}/transfer`, {
            method: 'POST', token: adminToken,
            body: { roomId: String(room._id), bedId: String(invalidDestinationBed) }
        });
        assertStatus(failedTransfer, 404, 'A failed transfer is rejected after the attempted source release');
        const preservedTransferState = await Promise.all([
            models.Allotment.findById(assignA.body.data._id).lean(),
            models.Room.findById(room._id).lean(),
            models.Student.findById(studentA._id).lean(),
            models.Bed.findById(beds[0]._id).lean()
        ]);
        assert.equal(preservedTransferState[0].status, 'active');
        assert.equal(preservedTransferState[0].bedId.toString(), beds[0]._id.toString());
        assert.equal(preservedTransferState[1].occupied, 1);
        assert.deepEqual(preservedTransferState[1].occupants, [studentA.name]);
        assert.equal(preservedTransferState[2].roomNumber, number);
        assert.equal(preservedTransferState[3].operationalState, 'Available');

        const duplicateBed = await call('/api/allotments', { method: 'POST', token: adminToken, body: { studentId: String(studentB._id), roomId: String(room._id), bedId: String(beds[0]._id) } });
        assertStatus(duplicateBed, 409, 'A Bed cannot receive two active allotments');
        assert.equal(await models.Allotment.countDocuments({ bedId: beds[0]._id, status: 'active' }), 1);

        const blockOccupied = await call(`/api/beds/${beds[0]._id}/maintenance`, { method: 'PATCH', token: wardenToken, body: { state: 'Maintenance' } });
        assertStatus(blockOccupied, 409, 'Warden cannot block an occupied Bed');
        const officeBlock = await call(`/api/beds/${beds[1]._id}/maintenance`, { method: 'PATCH', token: officeToken, body: { state: 'Maintenance' } });
        assertStatus(officeBlock, 403, 'Office Staff cannot change Bed maintenance state');

        const adminBlock = await call(`/api/beds/${beds[1]._id}/maintenance`, { method: 'PATCH', token: wardenToken, body: { state: 'Maintenance' } });
        assertStatus(adminBlock, 200, 'Warden blocks an unoccupied Bed');
        const blockedRoom = await models.Room.findById(room._id);
        assert.equal(blockedRoom.unavailable, 1);
        assert.equal(blockedRoom.occupied, 1);
        const restore = await call(`/api/beds/${beds[1]._id}/maintenance`, { method: 'PATCH', token: adminToken, body: { state: 'Available' } });
        assertStatus(restore, 200, 'Admin restores an unoccupied Bed');

        const originalActivityCreate = models.Activity.create;
        const assignmentActivitiesBefore = await models.Activity.countDocuments({
            action: 'room.student_assign', resourceId: String(room._id), actorId: officeStaff._id
        });
        models.Activity.create = function failRequiredAllocationActivity(...args) {
            const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
            if (entries.some((entry) => entry?.action === 'room.student_assign')) {
                throw new Error('controlled allotment activity failure');
            }
            return originalActivityCreate.apply(this, args);
        };
        let activityFailureResponse;
        try {
            activityFailureResponse = await call('/api/allotments', {
                method: 'POST', token: officeToken,
                body: { studentId: String(studentB._id), roomId: String(room._id), bedId: String(beds[2]._id) }
            });
        } finally {
            models.Activity.create = originalActivityCreate;
        }
        assertStatus(activityFailureResponse, 500, 'Required Activity failure aborts canonical allocation.');
        const activityRollbackState = await Promise.all([
            models.Allotment.countDocuments({ studentId: studentB._id, status: 'active' }),
            models.Student.findById(studentB._id).lean(),
            models.Bed.findById(beds[2]._id).lean(),
            models.Room.findById(room._id).lean()
        ]);
        assert.equal(activityRollbackState[0], 0);
        assert.equal(activityRollbackState[1].roomNumber, null);
        assert.equal(activityRollbackState[2].operationalState, 'Available');
        assert.equal(activityRollbackState[3].occupied, 1);
        assert.deepEqual(activityRollbackState[3].occupants, [studentA.name]);
        assert.equal(await models.Activity.countDocuments({
            action: 'room.student_assign', resourceId: String(room._id), actorId: officeStaff._id
        }), assignmentActivitiesBefore, 'The failed transaction must not persist its required Activity record.');

        const release = await call(`/api/allotments/${assignA.body.data._id}/release`, { method: 'POST', token: adminToken, body: { reason: 'Integration release.' } });
        assertStatus(release, 200, 'Admin releases the active allotment');
        const releasedRoom = await models.Room.findById(room._id);
        assert.equal(releasedRoom.occupied, 0);
        assert.deepEqual(releasedRoom.occupants, []);
        assert.equal((await models.Student.findById(studentA._id)).roomNumber, null);
        assert.equal((await models.Allotment.findById(assignA.body.data._id)).status, 'released');
        const afterHistoryRelease = await call('/api/allotments', { method: 'POST', token: officeToken, body: { studentId: String(studentA._id), roomId: String(room._id), bedId: String(beds[0]._id) } });
        assertStatus(afterHistoryRelease, 201, 'A closed historical allotment does not prevent a new active allotment.');
        assert.equal(await models.Allotment.countDocuments({ studentId: studentA._id }), 2);
        assert.equal(await models.Allotment.countDocuments({ studentId: studentA._id, status: 'active' }), 1);
        assertStatus(await call(`/api/allotments/${afterHistoryRelease.body.data._id}/release`, { method: 'POST', token: adminToken }), 200, 'Admin releases the later valid allotment.');

        const concurrentAllocations = await Promise.all([studentB, studentC].map((student) => call('/api/allotments', {
            method: 'POST', token: officeToken,
            body: { studentId: String(student._id), roomId: String(room._id), bedId: String(beds[1]._id) }
        })));
        assert.deepEqual(concurrentAllocations.map((response) => response.status).sort(), [201, 409]);
        assert.equal(await models.Allotment.countDocuments({ bedId: beds[1]._id, status: 'active' }), 1);
        const concurrentRoom = await models.Room.findById(room._id);
        assert.equal(concurrentRoom.occupied, 1);
        assert.equal(concurrentRoom.occupants.length, 1);
        const assignedConcurrentStudents = await models.Student.countDocuments({ _id: { $in: [studentB._id, studentC._id] }, roomNumber: number });
        assert.equal(assignedConcurrentStudents, 1);
        const remainingAllotment = await models.Allotment.findOne({ studentId: { $in: [studentB._id, studentC._id] }, status: 'active' });
        assert.ok(remainingAllotment);
        assertStatus(await call(`/api/allotments/${remainingAllotment._id}/release`, { method: 'POST', token: adminToken, body: { reason: 'Prepare archival assertions.' } }), 200, 'Admin releases concurrent winner');

        const competingBeds = await Promise.all([beds[0], beds[1]].map((bed) => call('/api/allotments', {
            method: 'POST', token: officeToken,
            body: { studentId: String(studentA._id), roomId: String(room._id), bedId: String(bed._id) }
        })));
        assert.deepEqual(competingBeds.map((response) => response.status).sort(), [201, 409], 'One Student cannot win two simultaneous Bed allocations.');
        const studentCompetition = await Promise.all([
            models.Allotment.find({ studentId: studentA._id, status: 'active' }).lean(),
            models.Student.findById(studentA._id).lean(),
            models.Room.findById(room._id).lean()
        ]);
        assert.equal(studentCompetition[0].length, 1);
        assert.equal(studentCompetition[1].roomNumber, number);
        assert.equal(studentCompetition[2].occupied, 1);
        assert.deepEqual(studentCompetition[2].occupants, [studentA.name]);
        assert.equal(String(studentCompetition[0][0].roomId), String(room._id));
        assertStatus(await call(`/api/allotments/${studentCompetition[0][0]._id}/release`, { method: 'POST', token: adminToken }), 200, 'Admin releases the single winning Student allotment.');

        const allocationMaintenanceRace = await Promise.all([
            call('/api/allotments', {
                method: 'POST', token: officeToken,
                body: { studentId: String(studentC._id), roomId: String(room._id), bedId: String(beds[2]._id) }
            }),
            call(`/api/beds/${beds[2]._id}/maintenance`, { method: 'PATCH', token: wardenToken, body: { state: 'Maintenance' } })
        ]);
        const raceAllotment = await models.Allotment.findOne({ studentId: studentC._id, status: 'active' }).lean();
        const raceBed = await models.Bed.findById(beds[2]._id).lean();
        const raceRoom = await models.Room.findById(room._id).lean();
        const allocationStatus = allocationMaintenanceRace[0].status;
        const maintenanceStatus = allocationMaintenanceRace[1].status;
        if (raceAllotment) {
            assert.equal(allocationStatus, 201);
            assert.equal(maintenanceStatus, 409);
            assert.equal(raceBed.operationalState, 'Available');
            assert.equal(raceAllotment.assignmentResolution, 'verified');
            assert.equal(String(raceAllotment.bedId), String(beds[2]._id));
            assert.equal(raceRoom.occupied, 1);
            assert.equal(raceRoom.unavailable, 0);
            assert.equal(raceRoom.status, 'Available');
            assert.deepEqual(raceRoom.occupants, [studentC.name]);
            assert.equal((await models.Student.findById(studentC._id)).roomNumber, number);
            assertStatus(await call(`/api/allotments/${raceAllotment._id}/release`, { method: 'POST', token: adminToken }), 200, 'Release the allocation winner from the shared Bed race.');
        } else {
            assert.equal(await models.Allotment.countDocuments({ bedId: beds[2]._id, status: 'active' }), 0);
            if (raceBed.operationalState === 'Maintenance') {
                assert.equal(allocationStatus, 409);
                assert.equal(maintenanceStatus, 200);
                assert.equal(raceRoom.occupied, 0);
                assert.equal(raceRoom.unavailable, 1);
                assert.equal(raceRoom.status, 'Maintenance');
                assert.deepEqual(raceRoom.occupants, []);
                assert.equal((await models.Student.findById(studentC._id)).roomNumber, null);
                assertStatus(await call(`/api/beds/${beds[2]._id}/maintenance`, { method: 'PATCH', token: adminToken, body: { state: 'Available' } }), 200, 'Restore the maintenance winner after the shared Bed race.');
            } else {
                assert.equal(raceBed.operationalState, 'Available');
                assert.equal(allocationStatus, 409);
                assert.equal(maintenanceStatus, 409);
                assert.equal(raceRoom.occupied, 0);
                assert.equal(raceRoom.unavailable, 0);
                assert.equal(raceRoom.status, 'Available');
                assert.deepEqual(raceRoom.occupants, []);
                assert.equal((await models.Student.findById(studentC._id)).roomNumber, null);
            }
        }

        const studentForbidden = await call('/api/allotments', { method: 'POST', token: studentToken, body: { studentId: String(studentA._id), roomId: String(room._id), bedId: String(beds[0]._id) } });
        assertStatus(studentForbidden, 403, 'Students cannot allocate Beds');
        const noToken = await call('/api/allotments/me');
        assertStatus(noToken, 401, 'Allotment APIs require authentication');

        const unresolvedNumber = unique('housing-unresolved-room');
        ownedRoomNumbers.add(unresolvedNumber);
        const unresolvedRoomResponse = await call('/api/rooms', {
            method: 'POST', token: adminToken,
            body: { hostelId: String(hostel._id), number: unresolvedNumber, type: 'Double', floor: 1, capacity: 2 }
        });
        assertStatus(unresolvedRoomResponse, 201, 'Admin creates an isolated Room for legacy-occupancy checks.');
        const unresolvedRoom = await models.Room.findOne({ number: unresolvedNumber });
        const unresolvedBeds = await models.Bed.find({ roomId: unresolvedRoom._id, archivedAt: null }).sort({ label: 1 });
        const unresolvedAllotment = await database.withVerifiedTransaction(db, async (session) => {
            const student = await models.Student.findById(studentD._id).session(session);
            const roomRecord = await models.Room.findById(unresolvedRoom._id).session(session);
            student.roomNumber = unresolvedNumber;
            await student.save({ session, runValidators: true });
            roomRecord.occupied = 1;
            roomRecord.occupants = [student.name];
            roomRecord.status = 'Available';
            await roomRecord.save({ session, runValidators: true });
            return fixtures.create('Allotment', {
                studentId: student._id, roomId: roomRecord._id,
                status: 'active', assignmentResolution: 'legacy-unresolved'
            }, { session });
        });
        const unresolvedAllocation = await call('/api/allotments', {
            method: 'POST', token: officeToken,
            body: { studentId: String(studentA._id), roomId: String(unresolvedRoom._id), bedId: String(unresolvedBeds[0]._id) }
        });
        assertStatus(unresolvedAllocation, 409, 'Unresolved occupancy blocks named-Bed allocation.');
        const unresolvedMaintenance = await call(`/api/beds/${unresolvedBeds[1]._id}/maintenance`, {
            method: 'PATCH', token: wardenToken, body: { state: 'Maintenance' }
        });
        assertStatus(unresolvedMaintenance, 409, 'Unresolved occupancy blocks Bed maintenance changes.');
        const unresolvedPersisted = await Promise.all([
            models.Allotment.findById(unresolvedAllotment._id).lean(),
            models.Student.findById(studentD._id).lean(),
            models.Room.findById(unresolvedRoom._id).lean(),
            models.Bed.find({ roomId: unresolvedRoom._id }).sort({ label: 1 }).lean()
        ]);
        assert.equal(unresolvedPersisted[0].assignmentResolution, 'legacy-unresolved');
        assert.equal(unresolvedPersisted[0].status, 'active');
        assert.equal(unresolvedPersisted[0].bedId, undefined);
        assert.equal(unresolvedPersisted[1].roomNumber, unresolvedNumber);
        assert.equal(unresolvedPersisted[2].occupied, 1);
        assert.equal(unresolvedPersisted[2].unavailable, 0);
        assert.deepEqual(unresolvedPersisted[2].occupants, [studentD.name]);
        assert.deepEqual(unresolvedPersisted[3].map((bed) => bed.operationalState), ['Available', 'Available']);
        assertStatus(await call(`/api/allotments/${unresolvedAllotment._id}/release`, { method: 'POST', token: adminToken, body: { reason: 'Complete unresolved occupancy regression.' } }), 200, 'Admin releases the unresolved legacy allotment.');
        const unresolvedReleasedRoom = await models.Room.findById(unresolvedRoom._id).lean();
        assert.equal(unresolvedReleasedRoom.occupied, 0);
        assert.deepEqual(unresolvedReleasedRoom.occupants, []);
        assert.equal((await models.Student.findById(studentD._id)).roomNumber, null);

        assertStatus(await call(`/api/beds/${beds[0]._id}/archive`, { method: 'POST', token: adminToken }), 200, 'Admin archives an unoccupied Bed');
        const reducedRoom = await models.Room.findById(room._id);
        assert.equal(reducedRoom.capacity, 2);
        assertStatus(await call(`/api/beds/${beds[1]._id}/archive`, { method: 'POST', token: adminToken }), 200, 'Admin archives a second unoccupied Bed.');
        assert.equal((await models.Room.findById(room._id)).capacity, 1);
        const lastBedArchive = await call(`/api/beds/${beds[2]._id}/archive`, { method: 'POST', token: adminToken });
        assertStatus(lastBedArchive, 409, 'The last Bed cannot be archived independently');
        assertStatus(await call(`/api/rooms/${room._id}/archive`, { method: 'POST', token: wardenToken }), 200, 'Warden archives an unoccupied Room and its remaining Bed');
        assert.equal((await models.Room.findById(room._id)).status, 'Archived');
        assert.ok((await models.Bed.findById(beds[2]._id)).archivedAt instanceof Date);
        assertStatus(await call('/api/rooms/not-an-object-id/archive', { method: 'POST', token: adminToken }), 400, 'Malformed Room IDs are rejected');
        assertStatus(await call(`/api/rooms/${unresolvedRoom._id}/archive`, { method: 'POST', token: adminToken }), 200, 'Admin archives the cleared unresolved-assignment Room.');
        assertStatus(await call('/api/hostels/not-an-object-id/archive', { method: 'POST', token: adminToken }), 400, 'Malformed Hostel IDs are rejected');
        assertStatus(await call(`/api/hostels/${hostel._id}/archive`, { method: 'POST', token: adminToken }), 200, 'Admin archives a Hostel after its Rooms');

        const sharedHostelAfter = await models.Hostel.findById(sharedHostelBefore._id).select('_id status archivedAt').lean();
        assert.deepEqual(sharedHostelAfter, sharedHostelBefore, 'The shared H01 Hostel must remain unchanged.');
        const counterAfter = {
            payment: await models.IdentifierCounter.collection.findOne({ _id: 'payment' }),
            maintenance: await models.IdentifierCounter.collection.findOne({ _id: 'maintenance' })
        };
        assert.equal(counterAfter.payment.sequence, counterBefore.payment.sequence);
        assert.equal(counterAfter.maintenance.sequence, counterBefore.maintenance.sequence);
    });
});
