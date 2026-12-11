'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const describeResponse = (response) => JSON.stringify(response.body && {
    success: response.body.success,
    message: response.body.message
});

test('renewal HTTP workflow enforces ownership, decisions, transactional extension, and Activity integrity', { timeout: 240_000 }, async () => {
    await withTestServer(async ({ fixtures, models, request }) => {
        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const unique = (prefix) => database.uniqueTestIdentifier(prefix);
        const passwordHash = await hashPassword('Renewal-integration-password-2026');
        const actors = {};
        const actorIds = [];
        const tokens = {};
        for (const role of ['admin', 'warden', 'office_staff', 'staff']) {
            const user = await fixtures.create('User', {
                name: `Renewal ${role}`,
                email: `${unique(`renewal-${role}`)}@integration.invalid`,
                passwordHash,
                role,
                isActive: true
            });
            actors[role] = user;
            actorIds.push(user._id);
            tokens[role] = signToken({ id: String(user._id), role });
        }
        const activeSession = await fixtures.create('AcademicSession', {
            name: 'Fall 2026', semester: 'Fall', year: 2026,
            startDate: new Date('2026-08-01T00:00:00.000Z'), endDate: new Date('2026-12-31T00:00:00.000Z'),
            status: 'Active', submissionFence: 0, createdBy: actors.admin._id, updatedBy: actors.admin._id,
            activatedBy: actors.admin._id, activatedAt: new Date('2026-08-01T00:00:00.000Z')
        });

        const student = await fixtures.create('Student', {
            name: 'Renewal Fixture Student', registrationNumber: unique('renewal-student'),
            email: `${unique('renewal-student-email')}@integration.invalid`, phone: '03000000000',
            department: 'Integration Testing', roomNumber: null
        });
        const linkedUser = await fixtures.create('User', {
            name: student.name, email: student.email, passwordHash, role: 'student', studentId: student._id, isActive: true
        });
        actorIds.push(linkedUser._id);
        tokens.student = signToken({ id: String(linkedUser._id), role: 'student' });

        const otherStudent = await fixtures.create('Student', {
            name: 'Other Renewal Student', registrationNumber: unique('renewal-other-student'),
            email: `${unique('renewal-other-email')}@integration.invalid`, phone: '03000000001',
            department: 'Integration Testing', roomNumber: null
        });
        const otherUser = await fixtures.create('User', {
            name: otherStudent.name, email: otherStudent.email, passwordHash, role: 'student', studentId: otherStudent._id, isActive: true
        });
        actorIds.push(otherUser._id);
        tokens.otherStudent = signToken({ id: String(otherUser._id), role: 'student' });

        const room = await fixtures.create('Room', {
            number: unique('renewal-room'), hostelId: (await models.Hostel.findOne({ code: 'H01' }).select('_id').lean())._id,
            type: 'Single', floor: 1, capacity: 1, occupied: 1, unavailable: 0, status: 'Full', occupants: [student.name]
        });
        const bed = await models.Bed.findOne({ roomId: room._id, label: 'A' }).lean();
        const allotment = await models.Allotment.findOne({ studentId: student._id, status: 'active' }).lean();
        const otherRoom = await fixtures.create('Room', {
            number: unique('renewal-other-room'), hostelId: room.hostelId,
            type: 'Single', floor: 1, capacity: 1, occupied: 1, unavailable: 0, status: 'Full', occupants: [otherStudent.name]
        });
        const otherBed = await models.Bed.findOne({ roomId: otherRoom._id, label: 'A' }).lean();
        const otherAllotment = await models.Allotment.findOne({ studentId: otherStudent._id, status: 'active' }).lean();
        assert.ok(bed && allotment && otherBed && otherAllotment, 'Room fixture creation supplies canonical Bed and Allotment records.');

        const trackActivity = async () => {
            const rows = await models.Activity.find({ actorId: { $in: actorIds } }).select('_id').lean();
            for (const row of rows) fixtures.track('Activity', row._id);
        };
        const call = async (path, options = {}) => {
            try { return await request(path, options); }
            finally { await trackActivity(); }
        };
        const expect = (response, status, label) => assert.equal(response.status, status, `${label}: ${describeResponse(response)}`);
        const submit = (token, session, date, extra = {}) => call('/api/renewals', {
            method: 'POST', token,
            body: { requestedSession: session, proposedAccommodationEndDate: date, ...extra }
        });

        expect(await call('/api/renewals'), 401, 'Unauthenticated listing is denied');
        expect(await call('/api/renewals', { token: tokens.office_staff }), 200, 'Office Staff may list renewals');
        expect(await call('/api/renewals', { token: tokens.staff }), 403, 'Unsupported operational role cannot list renewals');

        const forged = await submit(tokens.student, 'Spring 2027', '2027-06-30', { studentId: String(otherStudent._id), allotmentId: String(otherAllotment._id) });
        expect(forged, 400, 'Student cannot select renewal ownership');
        assert.equal(await models.RenewalRequest.countDocuments({}), 0);

        const first = await submit(tokens.student, 'Spring 2027', '2027-06-30');
        expect(first, 201, 'Student submits renewal for own active allotment');
        const firstId = first.body.data._id;
        fixtures.track('RenewalRequest', firstId);
        assert.equal(String(first.body.data.academicSessionId), String(activeSession._id));
        assert.equal(String(first.body.data.studentId), String(student._id));
        assert.equal(String(first.body.data.allotmentId), String(allotment._id));
        expect(await call(`/api/renewals/${firstId}`, { token: tokens.otherStudent }), 404, 'Student cannot view another Student request');
        expect(await submit(tokens.student, 'Fall 2027', '2027-12-31'), 409, 'Pending request uniqueness is enforced');
        expect(await call('/api/renewals/me', { token: tokens.student }), 200, 'Student may view own status history');
        expect(await call(`/api/renewals/${firstId}/approve`, { method: 'POST', token: tokens.office_staff }), 403, 'Office Staff cannot decide');

        expect(await call(`/api/renewals/${firstId}/cancel`, { method: 'POST', token: tokens.otherStudent }), 404, 'Another Student cannot cancel this request');
        const cancelled = await call(`/api/renewals/${firstId}/cancel`, { method: 'POST', token: tokens.student, body: {} });
        expect(cancelled, 200, 'Owner cancels a pending request');
        assert.equal((await models.RenewalRequest.findById(firstId).lean()).status, 'Cancelled');

        const second = await submit(tokens.student, 'Fall 2027', '2027-12-31');
        expect(second, 201, 'A new request is allowed after cancellation');
        fixtures.track('RenewalRequest', second.body.data._id);
        expect(await call(`/api/renewals/${second.body.data._id}/reject`, { method: 'POST', token: tokens.warden, body: {} }), 400, 'Rejection requires a reason');
        const rejected = await call(`/api/renewals/${second.body.data._id}/reject`, {
            method: 'POST', token: tokens.warden, body: { reason: 'The requested session was not approved.' }
        });
        expect(rejected, 200, 'Warden rejects with a reason');
        assert.equal((await models.RenewalRequest.findById(second.body.data._id).lean()).decisionReason, 'The requested session was not approved.');

        const third = await submit(tokens.student, 'Spring 2028', '2028-06-30');
        expect(third, 201, 'Student submits a subsequent renewal');
        fixtures.track('RenewalRequest', third.body.data._id);
        const before = await models.Allotment.findById(allotment._id).lean();
        const originalCreate = models.Activity.create;
        try {
            models.Activity.create = function failRenewalApproval(documents, options) {
                const entry = Array.isArray(documents) ? documents[0] : documents;
                if (entry?.action === 'renewal.approve' && entry.resourceId === String(third.body.data._id)) {
                    throw new Error('controlled integration Activity failure');
                }
                return originalCreate.apply(this, arguments);
            };
            expect(await call(`/api/renewals/${third.body.data._id}/approve`, { method: 'POST', token: tokens.admin }), 500, 'Activity failure aborts approval');
        } finally {
            models.Activity.create = originalCreate;
        }
        const afterFailure = await models.Allotment.findById(allotment._id).lean();
        assert.equal((await models.RenewalRequest.findById(third.body.data._id).lean()).status, 'Pending');
        assert.equal(afterFailure.accommodationEndDate, before.accommodationEndDate);
        assert.equal(String(afterFailure.bedId), String(bed._id));

        const approved = await call(`/api/renewals/${third.body.data._id}/approve`, { method: 'POST', token: tokens.admin });
        expect(approved, 200, 'Admin approves renewal');
        const afterApproval = await models.Allotment.findById(allotment._id).lean();
        assert.equal(afterApproval.accommodationEndDate.toISOString(), '2028-06-30T00:00:00.000Z');
        assert.equal(String(afterApproval.academicSessionId), String(activeSession._id),
            'renewal approval propagates the request’s original Active session reference');
        assert.equal(String(afterApproval.bedId), String(before.bedId));
        assert.equal(String(afterApproval.roomId), String(before.roomId));

        for (const action of ['renewal.submit', 'renewal.cancel', 'renewal.reject', 'renewal.approve']) {
            assert.ok(await models.Activity.findOne({ action, actorId: { $in: actorIds } }).lean(), `Expected Activity event ${action}`);
        }
        const approvalEvents = await models.Activity.countDocuments({ action: 'renewal.approve', resourceId: String(third.body.data._id) });
        assert.equal(approvalEvents, 1, 'the failed transactional Activity write leaves no duplicate event');

        // Concurrent API submissions race through the service-level pending check.
        const submissionRace = await Promise.all([
            submit(tokens.student, 'Fall 2029', '2029-12-31'),
            submit(tokens.student, 'Spring 2030', '2030-06-30')
        ]);
        assert.deepEqual(submissionRace.map((result) => result.status).sort(), [201, 409]);
        const submissionWinner = submissionRace.find((result) => result.status === 201).body.data;
        fixtures.track('RenewalRequest', submissionWinner._id);
        assert.equal(await models.RenewalRequest.countDocuments({ studentId: student._id, status: 'Pending' }), 1);
        assert.equal(await models.Activity.countDocuments({ action: 'renewal.submit', resourceId: String(submissionWinner._id) }), 1);
        expect(await call(`/api/renewals/${submissionWinner._id}/cancel`, { method: 'POST', token: tokens.student, body: {} }), 200,
            'the pending winner is cancellable after the concurrent submission race');

        // Concurrent raw inserts prove the physical partial unique index is the
        // final enforcement layer, independent of controller-side prechecks.
        const directIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
        for (const id of directIds) fixtures.track('RenewalRequest', id);
        const directResults = await Promise.allSettled(directIds.map((id, index) => models.RenewalRequest.create({
            _id: id,
            studentId: otherStudent._id,
            allotmentId: otherAllotment._id,
            requestedSession: `Concurrent ${index + 1}`,
            proposedAccommodationEndDate: new Date(`203${index + 1}-06-30T00:00:00.000Z`),
            status: 'Pending'
        })));
        assert.equal(directResults.filter((result) => result.status === 'fulfilled').length, 1);
        const duplicateInsert = directResults.find((result) => result.status === 'rejected');
        assert.equal(duplicateInsert.reason?.code, 11000, 'MongoDB rejects the competing Pending document with E11000');
        const physicalWinner = await models.RenewalRequest.findOne({ studentId: otherStudent._id, status: 'Pending' }).lean();
        assert.ok(physicalWinner);
        assert.equal(directIds.some((id) => String(id) === String(physicalWinner._id)), true);
        expect(await call(`/api/renewals/${physicalWinner._id}/cancel`, { method: 'POST', token: tokens.otherStudent, body: {} }), 200,
            'the physical-index fixture is cancelled through the authorized API');
        assert.equal(await models.RenewalRequest.countDocuments({ studentId: otherStudent._id, status: 'Pending' }), 0);

        // Approval and owner cancellation compete for one Pending document.
        const beforeDecisionRace = await models.Allotment.findById(allotment._id).lean();
        const decisionRaceRequest = await submit(tokens.student, 'Fall 2031', '2031-12-31');
        expect(decisionRaceRequest, 201, 'a fresh request is available for the decision race');
        fixtures.track('RenewalRequest', decisionRaceRequest.body.data._id);
        const decisionRaceId = decisionRaceRequest.body.data._id;
        const [approvalRace, cancellationRace] = await Promise.all([
            call(`/api/renewals/${decisionRaceId}/approve`, { method: 'POST', token: tokens.admin }),
            call(`/api/renewals/${decisionRaceId}/cancel`, { method: 'POST', token: tokens.student, body: {} })
        ]);
        assert.ok([200, 404, 409].includes(approvalRace.status));
        assert.ok([200, 404, 409].includes(cancellationRace.status));
        assert.equal([approvalRace, cancellationRace].filter((result) => result.status === 200).length, 1,
            'exactly one concurrent terminal transition succeeds');
        const decisionRacePersisted = await models.RenewalRequest.findById(decisionRaceId).lean();
        assert.ok(['Approved', 'Cancelled'].includes(decisionRacePersisted.status));
        const afterDecisionRace = await models.Allotment.findById(allotment._id).lean();
        assert.equal(String(afterDecisionRace.bedId), String(beforeDecisionRace.bedId));
        assert.equal(String(afterDecisionRace.roomId), String(beforeDecisionRace.roomId));
        assert.equal(afterDecisionRace.accommodationEndDate?.toISOString() || null,
            decisionRacePersisted.status === 'Approved' ? '2031-12-31T00:00:00.000Z' : beforeDecisionRace.accommodationEndDate?.toISOString() || null);
        assert.equal(await models.Activity.countDocuments({ resourceType: 'renewal_request', resourceId: String(decisionRaceId), action: { $in: ['renewal.approve', 'renewal.cancel'] } }), 1);

        // Renewal approval and release compete on the same canonical Allotment.
        const beforeReleaseRace = await models.Allotment.findById(allotment._id).lean();
        const releaseRaceRequest = await submit(tokens.student, 'Spring 2032', '2032-06-30');
        expect(releaseRaceRequest, 201, 'a fresh request is available for the release race');
        fixtures.track('RenewalRequest', releaseRaceRequest.body.data._id);
        const releaseRaceId = releaseRaceRequest.body.data._id;
        const [releaseApproval, releaseOperation] = await Promise.all([
            call(`/api/renewals/${releaseRaceId}/approve`, { method: 'POST', token: tokens.warden }),
            call(`/api/allotments/${allotment._id}/release`, { method: 'POST', token: tokens.admin, body: { reason: 'Concurrent renewal integration race.' } })
        ]);
        assert.ok([200, 404, 409].includes(releaseApproval.status));
        assert.ok([200, 404, 409].includes(releaseOperation.status));
        const afterReleaseRace = await models.Allotment.findById(allotment._id).lean();
        const releaseRacePersisted = await models.RenewalRequest.findById(releaseRaceId).lean();
        assert.ok(['active', 'released'].includes(afterReleaseRace.status));
        assert.ok(['Approved', 'Pending'].includes(releaseRacePersisted.status));
        assert.equal(afterReleaseRace.accommodationEndDate?.toISOString() || null,
            releaseRacePersisted.status === 'Approved' ? '2032-06-30T00:00:00.000Z' : beforeReleaseRace.accommodationEndDate?.toISOString() || null);
        assert.equal(String(afterReleaseRace.bedId), String(bed._id));
        const releaseRoom = await models.Room.findById(room._id).lean();
        const releaseStudent = await models.Student.findById(student._id).lean();
        const releaseBed = await models.Bed.findById(bed._id).lean();
        if (afterReleaseRace.status === 'active') {
            assert.equal(releaseRoom.occupied, 1);
            assert.deepEqual(releaseRoom.occupants, [student.name]);
            assert.equal(releaseStudent.roomNumber, room.number);
        } else {
            assert.equal(releaseRoom.occupied, 0);
            assert.deepEqual(releaseRoom.occupants, []);
            assert.equal(releaseStudent.roomNumber, null);
        }
        assert.equal(releaseBed.operationalState, 'Available');
        assert.equal(await models.Allotment.countDocuments({ studentId: student._id, status: 'active' }), afterReleaseRace.status === 'active' ? 1 : 0);
        assert.equal(await models.Activity.countDocuments({ action: 'renewal.approve', resourceType: 'renewal_request', resourceId: String(releaseRaceId) }), releaseRacePersisted.status === 'Approved' ? 1 : 0);
        assert.equal(await models.Activity.countDocuments({ action: 'room.student_release', resourceId: String(room._id) }), releaseOperation.status === 200 ? 1 : 0);
        if (releaseRacePersisted.status === 'Pending') {
            expect(await call(`/api/renewals/${releaseRaceId}/cancel`, { method: 'POST', token: tokens.student, body: {} }), 200,
                'a still-pending renewal can be cancelled after release wins or both transactions conflict');
        }

        // Transfer's release/create sequence and approval target the same old
        // Allotment. Either order is valid, but all persisted projections must agree.
        const destinationRoom = await fixtures.create('Room', {
            number: unique('renewal-destination-room'), hostelId: room.hostelId,
            type: 'Single', floor: 1, capacity: 1, occupied: 0, unavailable: 0, status: 'Available', occupants: []
        });
        const destinationBed = await models.Bed.findOne({ roomId: destinationRoom._id, label: 'A' }).lean();
        assert.ok(destinationBed);
        const beforeTransferRace = await models.Allotment.findById(otherAllotment._id).lean();
        const transferRaceRequest = await submit(tokens.otherStudent, 'Fall 2030', '2030-12-31');
        expect(transferRaceRequest, 201, 'a fresh request is available for the transfer race');
        fixtures.track('RenewalRequest', transferRaceRequest.body.data._id);
        const transferRaceId = transferRaceRequest.body.data._id;
        const [transferApproval, transferOperation] = await Promise.all([
            call(`/api/renewals/${transferRaceId}/approve`, { method: 'POST', token: tokens.admin }),
            call(`/api/allotments/${otherAllotment._id}/transfer`, {
                method: 'POST', token: tokens.warden,
                body: { roomId: String(destinationRoom._id), bedId: String(destinationBed._id), academicSession: 'Fall 2030' }
            })
        ]);
        assert.ok([200, 404, 409].includes(transferApproval.status));
        assert.ok([200, 404, 409].includes(transferOperation.status));
        const afterTransferRace = await models.Allotment.findById(otherAllotment._id).lean();
        const transferRacePersisted = await models.RenewalRequest.findById(transferRaceId).lean();
        assert.ok(['active', 'transferred'].includes(afterTransferRace.status));
        assert.ok(['Approved', 'Pending'].includes(transferRacePersisted.status));
        assert.equal(afterTransferRace.accommodationEndDate?.toISOString() || null,
            transferRacePersisted.status === 'Approved' ? '2030-12-31T00:00:00.000Z' : beforeTransferRace.accommodationEndDate?.toISOString() || null);
        const activeOtherAllotments = await models.Allotment.find({ studentId: otherStudent._id, status: 'active' }).lean();
        assert.equal(activeOtherAllotments.length, 1);
        const otherStudentPersisted = await models.Student.findById(otherStudent._id).lean();
        const activeRoom = await models.Room.findById(activeOtherAllotments[0].roomId).lean();
        const activeBed = await models.Bed.findById(activeOtherAllotments[0].bedId).lean();
        assert.equal(otherStudentPersisted.roomNumber, activeRoom.number);
        assert.ok(activeRoom.occupants.includes(otherStudent.name));
        assert.equal(activeRoom.occupied, 1);
        assert.equal(activeBed.operationalState, 'Available');
        if (transferOperation.status === 200) {
            assert.equal(afterTransferRace.status, 'transferred');
            assert.equal(String(activeOtherAllotments[0].roomId), String(destinationRoom._id));
            assert.equal(String(activeOtherAllotments[0].bedId), String(destinationBed._id));
            const oldRoom = await models.Room.findById(otherRoom._id).lean();
            assert.equal(oldRoom.occupied, 0);
            assert.deepEqual(oldRoom.occupants, []);
            assert.equal(await models.Activity.countDocuments({ action: 'room.student_release', resourceId: String(otherRoom._id) }), 1);
            assert.equal(await models.Activity.countDocuments({ action: 'room.student_assign', resourceId: String(destinationRoom._id) }), 1);
        } else {
            assert.equal(afterTransferRace.status, 'active');
            assert.equal(String(activeOtherAllotments[0].roomId), String(otherRoom._id));
            assert.equal(String(activeOtherAllotments[0].bedId), String(otherBed._id));
            const emptyDestination = await models.Room.findById(destinationRoom._id).lean();
            assert.equal(emptyDestination.occupied, 0);
            assert.deepEqual(emptyDestination.occupants, []);
        }
        assert.equal(await models.Activity.countDocuments({ action: 'renewal.approve', resourceType: 'renewal_request', resourceId: String(transferRaceId) }), transferRacePersisted.status === 'Approved' ? 1 : 0);
        if (transferRacePersisted.status === 'Pending') {
            expect(await call(`/api/renewals/${transferRaceId}/cancel`, { method: 'POST', token: tokens.otherStudent, body: {} }), 200,
                'a pending request is cancelled when transfer wins or both operations conflict');
        }
        for (const row of await models.Allotment.find({ studentId: { $in: [student._id, otherStudent._id] } }).select('_id').lean()) {
            fixtures.track('Allotment', row._id);
        }
        await trackActivity();
    });
});
