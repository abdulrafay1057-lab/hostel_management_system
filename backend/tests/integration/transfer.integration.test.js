'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const responseLabel = (response) => JSON.stringify(response.body && {
    success: response.body.success, message: response.body.message
});

test('transfer requests enforce physical uniqueness, transactional rollback, destination contention, and renewal races', { timeout: 240_000 }, async () => {
    await withTestServer(async ({ fixtures, models, request }) => {
        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const unique = (prefix) => database.uniqueTestIdentifier(prefix);
        const passwordHash = await hashPassword('Transfer-integration-password-2026');
        const tokens = {};
        const actorIds = [];
        for (const role of ['admin', 'warden', 'office_staff', 'staff']) {
            const user = await fixtures.create('User', {
                name: `Transfer ${role}`, email: `${unique(`transfer-${role}`)}@integration.invalid`,
                passwordHash, role, isActive: true
            });
            actorIds.push(user._id);
            tokens[role] = signToken({ id: String(user._id), role });
        }
        const activeSession = await fixtures.create('AcademicSession', {
            name: 'Fall 2026', semester: 'Fall', year: 2026,
            startDate: new Date('2026-08-01T00:00:00.000Z'), endDate: new Date('2026-12-31T00:00:00.000Z'),
            status: 'Active', submissionFence: 0, createdBy: (await models.User.findById(actorIds[0]).lean())._id,
            updatedBy: actorIds[0], activatedBy: actorIds[0], activatedAt: new Date('2026-08-01T00:00:00.000Z')
        });

        const students = [];
        const fixtureLabels = [
            'rollback', 'race-a', 'race-b', 'renewal-race', 'submit-race',
            'approval-cancel-race', 'operational-race', 'stale-source', 'operational-compat'
        ];
        for (const [index, label] of fixtureLabels.entries()) {
            const student = await fixtures.create('Student', {
                name: `Transfer Fixture ${label}`, registrationNumber: unique(`transfer-reg-${label}`),
                email: `${unique(`transfer-email-${label}`)}@integration.invalid`, phone: `0300000000${index}`,
                department: 'Integration Testing', roomNumber: null
            });
            const user = await fixtures.create('User', {
                name: student.name, email: student.email, passwordHash, role: 'student', studentId: student._id, isActive: true
            });
            actorIds.push(user._id);
            tokens[label] = signToken({ id: String(user._id), role: 'student' });
            const room = await fixtures.create('Room', {
                number: unique(`transfer-source-${label}`),
                hostelId: (await models.Hostel.findOne({ code: 'H01' }).select('_id').lean())._id,
                type: 'Single', floor: 1, capacity: 1, occupied: 1, unavailable: 0,
                status: 'Full', occupants: [student.name]
            });
            const allotment = await models.Allotment.findOne({ studentId: student._id, status: 'active' });
            const bed = await models.Bed.findById(allotment.bedId).lean();
            assert.ok(allotment && bed, 'fixture Room setup supplies the Student’s canonical active allotment and Bed');
            students.push({ label, student, user, room, allotment, bed });
        }
        const createDestination = async (label) => fixtures.create('Room', {
            number: unique(`transfer-destination-${label}`),
            hostelId: (await models.Hostel.findOne({ code: 'H01' }).select('_id').lean())._id,
            type: 'Single', floor: 1, capacity: 1, occupied: 0, unavailable: 0, status: 'Available', occupants: []
        });
        const rollbackDestination = await createDestination('rollback');
        const sharedDestination = await createDestination('shared');
        const raceDestination = await createDestination('renewal-race');
        const submitRaceDestination = await createDestination('submit-race');
        const approvalCancelDestination = await createDestination('approval-cancel-race');
        const operationalRaceRequestDestination = await createDestination('operational-race-request');
        const operationalRaceLegacyDestination = await createDestination('operational-race-legacy');
        const staleDestination = await createDestination('stale-source');
        const compatibilityDestination = await createDestination('operational-compat');
        const maintenanceRoom = await fixtures.create('Room', {
            number: unique('transfer-destination-maintenance'),
            hostelId: (await models.Hostel.findOne({ code: 'H01' }).select('_id').lean())._id,
            type: 'Double', floor: 1, capacity: 2, occupied: 0, unavailable: 1, status: 'Available', occupants: []
        });
        const rollbackBed = await models.Bed.findOne({ roomId: rollbackDestination._id, label: 'A' }).lean();
        const sharedBed = await models.Bed.findOne({ roomId: sharedDestination._id, label: 'A' }).lean();
        const raceBed = await models.Bed.findOne({ roomId: raceDestination._id, label: 'A' }).lean();
        const submitRaceBed = await models.Bed.findOne({ roomId: submitRaceDestination._id, label: 'A' }).lean();
        const approvalCancelBed = await models.Bed.findOne({ roomId: approvalCancelDestination._id, label: 'A' }).lean();
        const operationalRaceRequestBed = await models.Bed.findOne({ roomId: operationalRaceRequestDestination._id, label: 'A' }).lean();
        const operationalRaceLegacyBed = await models.Bed.findOne({ roomId: operationalRaceLegacyDestination._id, label: 'A' }).lean();
        const staleBed = await models.Bed.findOne({ roomId: staleDestination._id, label: 'A' }).lean();
        const compatibilityBed = await models.Bed.findOne({ roomId: compatibilityDestination._id, label: 'A' }).lean();
        const maintenanceBed = await models.Bed.findOne({ roomId: maintenanceRoom._id, label: 'A' }).lean();
        const call = (path, options = {}) => request(path, options);
        const expect = (response, status, label) => assert.equal(response.status, status, `${label}: ${responseLabel(response)}`);
        const submitTransfer = (token, bedId, extra = {}) => call('/api/transfers', {
            method: 'POST', token, body: { destinationBedId: String(bedId), ...extra }
        });
        const assertRoomProjection = async (roomId) => {
            const room = await models.Room.findById(roomId).lean();
            const active = await models.Allotment.find({ roomId, status: 'active' }).select('studentId').lean();
            const studentsInRoom = active.length
                ? await models.Student.find({ _id: { $in: active.map((item) => item.studentId) } }).select('name').lean()
                : [];
            const beds = await models.Bed.find({ roomId, archivedAt: null }).select('operationalState').lean();
            assert.ok(room, 'fixture Room remains present');
            assert.equal(room.occupied, active.length);
            assert.deepEqual([...room.occupants].sort(), studentsInRoom.map((item) => item.name).sort());
            assert.equal(room.unavailable, beds.filter((item) => item.operationalState === 'Maintenance').length);
            return room;
        };
        const assertStudentAssignment = async (studentId, expectedBedId, originalRoomId) => {
            const active = await models.Allotment.find({ studentId, status: 'active' }).lean();
            const student = await models.Student.findById(studentId).lean();
            if (expectedBedId) {
                assert.equal(active.length, 1, 'a Student has at most one active allotment');
                assert.equal(String(active[0].bedId), String(expectedBedId));
                const room = await models.Room.findById(active[0].roomId).lean();
                const bed = await models.Bed.findById(active[0].bedId).lean();
                assert.equal(student.roomNumber, room.number);
                assert.equal(String(bed.roomId), String(room._id));
                assert.equal(bed.operationalState, 'Available');
                await assertRoomProjection(room._id);
            } else {
                assert.equal(active.length, 0, 'a released Student has no active allotment');
                assert.equal(student.roomNumber, null);
            }
            if (originalRoomId) await assertRoomProjection(originalRoomId);
        };

        expect(await call('/api/transfers'), 401, 'unauthenticated transfer listing is denied');
        expect(await call('/api/transfers', { token: tokens.admin }), 200, 'Admin may view transfer requests');
        expect(await call('/api/transfers', { token: tokens.warden }), 200, 'Warden may view transfer requests');
        expect(await call('/api/transfers', { token: tokens.office_staff }), 200, 'Office Staff may view transfer requests');
        expect(await call('/api/transfers', { token: tokens.staff }), 403, 'unsupported Staff cannot view transfer requests');
        const candidates = await call('/api/transfers/available-beds', { token: tokens.rollback });
        expect(candidates, 200, 'Student may discover sanitized destination Beds');
        assert.ok(candidates.body.data.some((item) => String(item.bedId) === String(rollbackBed._id)));
        assert.equal(candidates.body.data.some((item) => Object.hasOwn(item, 'studentId') || Object.hasOwn(item, 'occupants')), false);
        assert.equal(candidates.body.data.some((item) => String(item.bedId) === String(maintenanceBed._id)), false,
            'unavailable maintenance Beds are not exposed as transfer candidates');

        const source = students[0];
        const sameBed = await submitTransfer(tokens.rollback, source.bed._id);
        expect(sameBed, 400, 'a Student cannot request their current Bed as a transfer destination');
        const unavailableBed = await submitTransfer(tokens.rollback, maintenanceBed._id);
        expect(unavailableBed, 409, 'a Student cannot request a maintenance Bed');
        const submitted = await submitTransfer(tokens.rollback, rollbackBed._id, { studentId: String(students[1].student._id) });
        expect(submitted, 400, 'Student cannot submit protected ownership fields');
        assert.equal(await models.TransferRequest.countDocuments({}), 0);
        const rollbackRequest = await submitTransfer(tokens.rollback, rollbackBed._id);
        expect(rollbackRequest, 201, 'Student submits a request from their own canonical allotment');
        const rollbackRequestId = rollbackRequest.body.data._id;
        fixtures.track('TransferRequest', rollbackRequestId);
        assert.equal(String(rollbackRequest.body.data.studentId), String(source.student._id));
        assert.equal(String(rollbackRequest.body.data.sourceAllotmentId), String(source.allotment._id));
        expect(await call(`/api/transfers/${rollbackRequestId}/approve`, { method: 'POST', token: tokens.office_staff }), 403,
            'Office Staff cannot decide requests');
        expect(await call(`/api/transfers/${rollbackRequestId}/reject`, { method: 'POST', token: tokens.warden, body: {} }), 400,
            'rejection requires a reason');
        const ownHistory = await call('/api/transfers/me', { token: tokens.rollback });
        expect(ownHistory, 200, 'Student can view their own transfer history');
        assert.deepEqual(ownHistory.body.data.map((item) => String(item._id)), [String(rollbackRequestId)]);
        expect(await call(`/api/transfers/${rollbackRequestId}`, { token: tokens.rollback }), 200,
            'Student can view their own transfer request');
        expect(await call(`/api/transfers/${rollbackRequestId}`, { token: tokens['race-a'] }), 404,
            'another Student cannot view this request');

        const beforeRollback = {
            source: await models.Allotment.findById(source.allotment._id).lean(),
            room: await models.Room.findById(source.room._id).lean(),
            bed: await models.Bed.findById(source.bed._id).lean()
        };
        const originalActivityCreate = models.Activity.create;
        try {
            models.Activity.create = function failTransferApproval(documents, options) {
                const records = Array.isArray(documents) ? documents : [documents];
                if (records.some((entry) => entry?.action === 'transfer.approve'
                    && entry.resourceId === String(rollbackRequestId))) {
                    throw new Error('controlled transfer approval Activity failure');
                }
                return originalActivityCreate.apply(this, arguments);
            };
            expect(await call(`/api/transfers/${rollbackRequestId}/approve`, { method: 'POST', token: tokens.admin }), 500,
                'required Activity failure aborts transfer approval');
        } finally { models.Activity.create = originalActivityCreate; }
        const afterRollback = {
            request: await models.TransferRequest.findById(rollbackRequestId).lean(),
            source: await models.Allotment.findById(source.allotment._id).lean(),
            room: await models.Room.findById(source.room._id).lean(),
            bed: await models.Bed.findById(source.bed._id).lean(),
            destination: await models.Room.findById(rollbackDestination._id).lean()
        };
        assert.equal(afterRollback.request.status, 'Pending');
        assert.equal(afterRollback.source.status, 'active');
        assert.equal(String(afterRollback.source.bedId), String(beforeRollback.source.bedId));
        assert.equal(afterRollback.room.occupied, beforeRollback.room.occupied);
        assert.deepEqual(afterRollback.room.occupants, beforeRollback.room.occupants);
        assert.equal(afterRollback.bed.operationalState, beforeRollback.bed.operationalState);
        assert.equal(afterRollback.destination.occupied, 0);
        assert.equal(await models.Allotment.countDocuments({ studentId: source.student._id, status: 'active' }), 1);
        assert.equal(await models.Activity.countDocuments({ action: 'transfer.approve', resourceId: String(rollbackRequestId) }), 0);
        const rejected = await call(`/api/transfers/${rollbackRequestId}/reject`, {
            method: 'POST', token: tokens.warden, body: { reason: 'The destination is not appropriate.' }
        });
        expect(rejected, 200, 'Warden can reject with a required reason');
        const rejectedRecord = await models.TransferRequest.findById(rollbackRequestId).lean();
        assert.equal(rejectedRecord.status, 'Rejected');
        assert.equal(rejectedRecord.decisionReason, 'The destination is not appropriate.');
        assert.equal(String(rejectedRecord.decidedBy), String(actorIds[1]));
        assert.equal(await models.Activity.countDocuments({ action: 'transfer.reject', resourceId: String(rollbackRequestId) }), 1);

        const submissionRace = students.find((item) => item.label === 'submit-race');
        const competingSubmissions = await Promise.all([
            submitTransfer(tokens['submit-race'], submitRaceBed._id),
            submitTransfer(tokens['submit-race'], submitRaceBed._id)
        ]);
        assert.equal(competingSubmissions.filter((response) => response.status === 201).length, 1,
            'only one concurrent submission for the same Student is accepted');
        assert.equal(competingSubmissions.filter((response) => response.status === 409).length, 1,
            'the competing duplicate submission returns a conflict');
        const submittedRaceRequest = competingSubmissions.find((response) => response.status === 201).body.data;
        const submittedRaceRecord = await models.TransferRequest.findById(submittedRaceRequest._id).lean();
        assert.equal(submittedRaceRecord.status, 'Pending');
        assert.equal(String(submittedRaceRecord.studentId), String(submissionRace.student._id));
        assert.equal(await models.TransferRequest.countDocuments({ studentId: submissionRace.student._id, status: 'Pending' }), 1);
        assert.equal(await models.Activity.countDocuments({ action: 'transfer.submit', resourceId: String(submittedRaceRequest._id) }), 1);
        assert.equal(await models.Allotment.countDocuments({ bedId: submitRaceBed._id, status: 'active' }), 0,
            'submission does not reserve or allocate the destination Bed');
        const nonOwnerCancel = await call(`/api/transfers/${submittedRaceRequest._id}/cancel`, {
            method: 'POST', token: tokens['race-a'], body: {}
        });
        expect(nonOwnerCancel, 404, 'a different Student cannot cancel the request');
        assert.equal((await models.TransferRequest.findById(submittedRaceRequest._id).lean()).status, 'Pending');
        const ownerCancel = await call(`/api/transfers/${submittedRaceRequest._id}/cancel`, {
            method: 'POST', token: tokens['submit-race'], body: {}
        });
        expect(ownerCancel, 200, 'the owning Student can cancel a pending request');
        const cancelledSubmission = await models.TransferRequest.findById(submittedRaceRequest._id).lean();
        assert.equal(cancelledSubmission.status, 'Cancelled');
        assert.equal(String(cancelledSubmission.cancelledBy), String(submissionRace.user._id));
        assert.equal(await models.Activity.countDocuments({ action: 'transfer.cancel', resourceId: String(submittedRaceRequest._id) }), 1);

        const approvalCancelStudent = students.find((item) => item.label === 'approval-cancel-race');
        const approvalCancelResponse = await submitTransfer(tokens['approval-cancel-race'], approvalCancelBed._id);
        expect(approvalCancelResponse, 201, 'Student creates a request for the approval/cancellation race');
        const approvalCancelId = approvalCancelResponse.body.data._id;
        const [approvalRaceResponse, cancellationRaceResponse] = await Promise.all([
            call(`/api/transfers/${approvalCancelId}/approve`, { method: 'POST', token: tokens.admin }),
            call(`/api/transfers/${approvalCancelId}/cancel`, { method: 'POST', token: tokens['approval-cancel-race'], body: {} })
        ]);
        assert.ok([200, 404, 409].includes(approvalRaceResponse.status));
        assert.ok([200, 404, 409].includes(cancellationRaceResponse.status));
        assert.equal([approvalRaceResponse, cancellationRaceResponse].filter((response) => response.status === 200).length, 1,
            'exactly one concurrent approval or cancellation commits');
        const approvalCancelPersisted = await models.TransferRequest.findById(approvalCancelId).lean();
        assert.ok(['Approved', 'Cancelled'].includes(approvalCancelPersisted.status));
        assert.equal(await models.Activity.countDocuments({ action: 'transfer.approve', resourceId: String(approvalCancelId) }),
            approvalCancelPersisted.status === 'Approved' ? 1 : 0);
        assert.equal(await models.Activity.countDocuments({ action: 'transfer.cancel', resourceId: String(approvalCancelId) }),
            approvalCancelPersisted.status === 'Cancelled' ? 1 : 0);
        await assertStudentAssignment(approvalCancelStudent.student._id,
            approvalCancelPersisted.status === 'Approved' ? approvalCancelBed._id : approvalCancelStudent.bed._id,
            approvalCancelStudent.room._id);

        const operationalRaceStudent = students.find((item) => item.label === 'operational-race');
        const operationalRequest = await submitTransfer(tokens['operational-race'], operationalRaceRequestBed._id);
        expect(operationalRequest, 201, 'Student creates a request for the operational-transfer race');
        const operationalRequestId = operationalRequest.body.data._id;
        const [requestApproval, operationalTransfer] = await Promise.all([
            call(`/api/transfers/${operationalRequestId}/approve`, { method: 'POST', token: tokens.warden }),
            call(`/api/allotments/${operationalRaceStudent.allotment._id}/transfer`, {
                method: 'POST', token: tokens.staff,
                body: { roomId: String(operationalRaceLegacyDestination._id), bedId: String(operationalRaceLegacyBed._id) }
            })
        ]);
        assert.ok([200, 404, 409].includes(requestApproval.status));
        assert.ok([200, 404, 409].includes(operationalTransfer.status));
        assert.equal([requestApproval, operationalTransfer].filter((response) => response.status === 200).length, 1,
            'request approval and existing operational transfer serialize to one committed transfer');
        const operationalRacePersisted = await models.TransferRequest.findById(operationalRequestId).lean();
        const operationalRaceActive = await models.Allotment.find({ studentId: operationalRaceStudent.student._id, status: 'active' }).lean();
        assert.equal(operationalRaceActive.length, 1);
        const operationalRaceTarget = requestApproval.status === 200 ? operationalRaceRequestBed._id : operationalRaceLegacyBed._id;
        assert.equal(String(operationalRaceActive[0].bedId), String(operationalRaceTarget));
        assert.equal(operationalRacePersisted.status, requestApproval.status === 200 ? 'Approved' : 'Pending');
        await assertStudentAssignment(operationalRaceStudent.student._id, operationalRaceTarget, operationalRaceStudent.room._id);
        assert.equal(await models.Activity.countDocuments({ action: 'transfer.approve', resourceId: String(operationalRequestId) }),
            requestApproval.status === 200 ? 1 : 0);

        const staleStudent = students.find((item) => item.label === 'stale-source');
        const staleRequestResponse = await submitTransfer(tokens['stale-source'], staleBed._id);
        expect(staleRequestResponse, 201, 'Student creates a request before the active source is released');
        const staleRequestId = staleRequestResponse.body.data._id;
        const releasedSource = await call(`/api/allotments/${staleStudent.allotment._id}/release`, {
            method: 'POST', token: tokens.admin, body: { reason: 'Integration stale-source verification.' }
        });
        expect(releasedSource, 200, 'authorized operations can release the request source');
        const staleApproval = await call(`/api/transfers/${staleRequestId}/approve`, { method: 'POST', token: tokens.admin });
        expect(staleApproval, 409, 'approval rejects a request whose source allotment is stale');
        assert.equal((await models.TransferRequest.findById(staleRequestId).lean()).status, 'Pending');
        assert.equal(await models.Activity.countDocuments({ action: 'transfer.approve', resourceId: String(staleRequestId) }), 0);
        await assertStudentAssignment(staleStudent.student._id, null, staleStudent.room._id);
        assert.equal(await models.Room.findById(staleDestination._id).lean().then((room) => room.occupied), 0);

        const compatibilityStudent = students.find((item) => item.label === 'operational-compat');
        const withAccommodation = await models.Allotment.findById(compatibilityStudent.allotment._id);
        withAccommodation.accommodationEndDate = new Date('2027-06-30T00:00:00.000Z');
        withAccommodation.academicSession = 'Fall 2026';
        withAccommodation.academicSessionId = activeSession._id;
        await withAccommodation.save();
        const compatibilityMove = await call(`/api/allotments/${compatibilityStudent.allotment._id}/transfer`, {
            method: 'POST', token: tokens.staff,
            body: { roomId: String(compatibilityDestination._id), bedId: String(compatibilityBed._id) }
        });
        expect(compatibilityMove, 200, 'existing Staff-initiated operational transfer remains authorized');
        const compatibilityActive = await models.Allotment.findOne({ studentId: compatibilityStudent.student._id, status: 'active' }).lean();
        assert.equal(String(compatibilityActive.bedId), String(compatibilityBed._id));
        assert.equal(compatibilityActive.academicSession, 'Fall 2026');
        assert.equal(String(compatibilityActive.academicSessionId), String(activeSession._id),
            'operational transfer preserves the canonical AcademicSession reference');
        assert.equal(compatibilityActive.accommodationEndDate.toISOString(), '2027-06-30T00:00:00.000Z');
        await assertStudentAssignment(compatibilityStudent.student._id, compatibilityBed._id, compatibilityStudent.room._id);

        const requestA = await submitTransfer(tokens['race-a'], sharedBed._id);
        const requestB = await submitTransfer(tokens['race-b'], sharedBed._id);
        expect(requestA, 201, 'first Student requests the destination Bed');
        expect(requestB, 201, 'second Student may request the same unreserved Bed');
        fixtures.track('TransferRequest', requestA.body.data._id);
        fixtures.track('TransferRequest', requestB.body.data._id);
        const [approvalA, approvalB] = await Promise.all([
            call(`/api/transfers/${requestA.body.data._id}/approve`, { method: 'POST', token: tokens.admin }),
            call(`/api/transfers/${requestB.body.data._id}/approve`, { method: 'POST', token: tokens.warden })
        ]);
        assert.ok([200, 409].includes(approvalA.status));
        assert.ok([200, 409].includes(approvalB.status));
        assert.equal([approvalA, approvalB].filter((response) => response.status === 200).length, 1,
            'exactly one competing request allocates the destination Bed');
        const sharedAssignments = await models.Allotment.find({ bedId: sharedBed._id, status: 'active' }).lean();
        assert.equal(sharedAssignments.length, 1);
        const persistedA = await models.TransferRequest.findById(requestA.body.data._id).lean();
        const persistedB = await models.TransferRequest.findById(requestB.body.data._id).lean();
        assert.equal([persistedA, persistedB].filter((item) => item.status === 'Approved').length, 1);
        assert.equal(await models.Activity.countDocuments({ action: 'transfer.approve', resourceId: { $in: [String(persistedA._id), String(persistedB._id)] } }), 1);

        const directOwner = students[3];
        const physicalIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
        for (const id of physicalIds) fixtures.track('TransferRequest', id);
        const physicalResults = await Promise.allSettled(physicalIds.map((id, index) => models.TransferRequest.create({
            _id: id, studentId: directOwner.student._id, sourceAllotmentId: directOwner.allotment._id,
            destinationBedId: raceBed._id, status: 'Pending'
        })));
        assert.equal(physicalResults.filter((item) => item.status === 'fulfilled').length, 1);
        assert.equal(physicalResults.find((item) => item.status === 'rejected')?.reason?.code, 11000,
            'the physical Pending-only index rejects the duplicate with E11000');
        const physicalWinner = await models.TransferRequest.findOne({ studentId: directOwner.student._id, status: 'Pending' }).lean();
        assert.ok(physicalWinner);
        expect(await call(`/api/transfers/${physicalWinner._id}/cancel`, {
            method: 'POST', token: tokens['renewal-race'], body: {}
        }), 200, 'Student cancels the physical-index fixture through the API');
        assert.equal(await models.TransferRequest.countDocuments({ studentId: directOwner.student._id, status: 'Pending' }), 0);

        const sourceWithTerms = await models.Allotment.findById(directOwner.allotment._id);
        sourceWithTerms.accommodationEndDate = new Date('2027-06-30T00:00:00.000Z');
        sourceWithTerms.academicSession = 'Fall 2026';
        await sourceWithTerms.save();
        const transferRace = await submitTransfer(tokens['renewal-race'], raceBed._id);
        expect(transferRace, 201, 'Student submits a transfer request for the renewal race');
        fixtures.track('TransferRequest', transferRace.body.data._id);
        const renewalRace = await call('/api/renewals', {
            method: 'POST', token: tokens['renewal-race'],
            body: { requestedSession: 'Spring 2027', proposedAccommodationEndDate: '2028-06-30' }
        });
        expect(renewalRace, 201, 'Student submits a renewal against the same active allotment');
        fixtures.track('RenewalRequest', renewalRace.body.data._id);
        const [transferDecision, renewalDecision] = await Promise.all([
            call(`/api/transfers/${transferRace.body.data._id}/approve`, { method: 'POST', token: tokens.admin }),
            call(`/api/renewals/${renewalRace.body.data._id}/approve`, { method: 'POST', token: tokens.warden })
        ]);
        assert.ok([200, 409].includes(transferDecision.status));
        assert.ok([200, 409].includes(renewalDecision.status));
        assert.ok(transferDecision.status === 200 || renewalDecision.status === 200,
            'at least one transaction commits while the competing stale operation conflicts');
        const transferPersisted = await models.TransferRequest.findById(transferRace.body.data._id).lean();
        const renewalPersisted = await models.RenewalRequest.findById(renewalRace.body.data._id).lean();
        const active = await models.Allotment.find({ studentId: directOwner.student._id, status: 'active' }).lean();
        assert.equal(active.length, 1);
        const activeRoom = await models.Room.findById(active[0].roomId).lean();
        const activeBed = await models.Bed.findById(active[0].bedId).lean();
        const studentAfterRace = await models.Student.findById(directOwner.student._id).lean();
        assert.equal(studentAfterRace.roomNumber, activeRoom.number);
        assert.ok(activeRoom.occupants.includes(directOwner.student.name));
        assert.equal(activeRoom.occupied, 1);
        assert.equal(activeBed.operationalState, 'Available');
        if (transferPersisted.status === 'Approved') {
            assert.equal(String(active[0].bedId), String(raceBed._id));
            assert.equal(active[0].academicSession, 'Fall 2026');
            assert.equal(active[0].accommodationEndDate.toISOString(),
                renewalPersisted.status === 'Approved' ? '2028-06-30T00:00:00.000Z' : '2027-06-30T00:00:00.000Z');
        } else {
            assert.equal(transferPersisted.status, 'Pending');
            assert.equal(renewalPersisted.status, 'Approved');
            assert.equal(active[0].accommodationEndDate.toISOString(), '2028-06-30T00:00:00.000Z');
        }
        assert.equal(await models.Activity.countDocuments({ action: 'transfer.approve', resourceId: String(transferRace.body.data._id) }),
            transferPersisted.status === 'Approved' ? 1 : 0);
        assert.equal(await models.Activity.countDocuments({ action: 'renewal.approve', resourceId: String(renewalRace.body.data._id) }),
            renewalPersisted.status === 'Approved' ? 1 : 0);
    });
});
