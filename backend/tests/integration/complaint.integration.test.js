'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const responseSummary = (response) => JSON.stringify(response.body && {
    success: response.body.success,
    message: response.body.message
});

test('Complaint HTTP workflow enforces ownership, confidentiality, lifecycle, concurrency, Activity rollback, and cleanup', { timeout: 240_000 }, async () => {
    await withTestServer(async ({ models, fixtures, request }) => {
        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const passwordHash = await hashPassword('Complaint-integration-password-2026');
        const unique = (prefix) => database.uniqueTestIdentifier(prefix);
        const tokens = {};

        const createUser = async (role, { active = true, studentId, emailPrefix, email } = {}) => {
            const user = await fixtures.create('User', {
                name: `Complaint ${role} Fixture`, email: email || `${unique(emailPrefix || `complaint-${role}`)}@integration.invalid`,
                passwordHash, role, isActive: active, ...(studentId ? { studentId } : {})
            });
            return { user, token: signToken({ id: String(user._id), role }) };
        };
        const createStudent = async (name, { archived = false } = {}) => {
            const email = `${unique('complaint-student')}@integration.invalid`;
            const student = await fixtures.create('Student', {
                name, registrationNumber: unique('complaint-registration'), email,
                phone: '03000000000', department: 'Integration Testing', roomNumber: null,
                isArchived: false, archivedAt: null
            });
            const linked = await createUser('student', { studentId: student._id, email });
            if (archived) await models.Student.updateOne({ _id: student._id }, { $set: { isArchived: true, archivedAt: new Date('2026-01-01T00:00:00.000Z') } });
            return { student, ...linked };
        };
        const actors = {};
        for (const role of ['admin', 'warden', 'office_staff', 'staff', 'security_staff', 'university_management']) {
            actors[role] = await createUser(role);
            tokens[role] = actors[role].token;
        }
        const inactiveWarden = await createUser('warden', { active: false, emailPrefix: 'complaint-inactive-warden' });
        const first = await createStudent('Complaint Unassigned Student');
        const second = await createStudent('Complaint Assigned Student');
        const other = await createStudent('Complaint Other Student');
        const archived = await createStudent('Complaint Archived Student', { archived: true });
        const unlinked = await createUser('student', { emailPrefix: 'complaint-unlinked-student' });
        tokens.first = first.token;
        tokens.second = second.token;
        tokens.other = other.token;
        tokens.archived = archived.token;
        tokens.unlinked = unlinked.token;

        const room = await fixtures.create('Room', {
            number: unique('complaint-room'), type: 'Single', floor: 1, capacity: 1,
            occupied: 1, unavailable: 0, status: 'Full', occupants: [second.student.name]
        });
        const activeAllotment = await models.Allotment.findOne({ studentId: second.student._id, status: 'active' }).lean();
        assert.ok(activeAllotment, 'the assigned Student fixture has a canonical active allotment');
        assert.equal(String(activeAllotment.roomId), String(room._id));

        const call = (path, options = {}) => request(path, options);
        const expect = (actual, status, message) => assert.equal(actual.status, status, `${message}: ${responseSummary(actual)}`);
        const submit = (token, body = {}) => call('/api/complaints', {
            method: 'POST', token,
            body: { subject: 'Water leak near study area', description: 'Water is collecting by the east wall.', category: 'Hostel Administration', ...body }
        });
        const complaintById = async (id) => models.Complaint.findById(id).lean();
        const assertNoInternalNote = (response, sentinel) => assert.equal(JSON.stringify(response.body).includes(sentinel), false);

        expect(await call('/api/complaints'), 401, 'unauthenticated request is denied');
        for (const role of ['office_staff', 'staff', 'security_staff', 'university_management']) {
            expect(await call('/api/complaints/manage', { token: tokens[role] }), 403, `${role} cannot access the complaint queue`);
        }
        expect(await submit(tokens.first, { assignedTo: String(actors.admin.user._id), status: 'Resolved', createdBy: String(actors.admin.user._id) }), 400, 'Students cannot forge ownership or lifecycle fields');
        expect(await submit(tokens.unlinked), 409, 'unlinked Student cannot submit');
        expect(await submit(tokens.archived), 409, 'archived Student cannot submit');

        const unassignedSubmission = await submit(tokens.first);
        expect(unassignedSubmission, 201, 'a linked Student without an allotment can submit');
        const unassignedId = unassignedSubmission.body.data._id;
        assert.equal(String((await complaintById(unassignedId)).studentId), String(first.student._id));
        const assignedSubmission = await submit(tokens.second);
        expect(assignedSubmission, 201, 'a Student with an active allotment can submit');
        const assignedId = assignedSubmission.body.data._id;
        assert.equal(String((await complaintById(assignedId)).studentId), String(second.student._id));
        assert.equal(await models.Complaint.countDocuments({ studentId: other.student._id }), 0);

        expect(await call(`/api/complaints/${assignedId}`, { token: tokens.other }), 404, 'cross-Student detail access is hidden');
        expect(await call(`/api/complaints/${unassignedSubmission.body.data._id}/cancel`, { method: 'POST', token: tokens.other, body: {} }), 404, 'another Student cannot cancel this complaint');
        expect(await call('/api/complaints/me', { token: tokens.other }), 200, 'Student history is available to its owner');
        const otherHistory = await call('/api/complaints/me?studentId=' + String(second.student._id), { token: tokens.other });
        expect(otherHistory, 400, 'Student cannot override ownership through query parameters');
        for (const role of ['office_staff', 'staff', 'security_staff', 'university_management']) {
            expect(await call(`/api/complaints/${assignedId}`, { token: tokens[role] }), 403, `${role} cannot read complaint detail`);
        }
        expect(await call('/api/complaints/manage', { token: tokens.admin, headers: {} }), 200, 'Admin can list complaints');
        expect(await call('/api/complaints/manage?page=1&limit=1&status=Submitted', { token: tokens.warden }), 200, 'Warden can list bounded filtered complaints');
        expect(await call('/api/complaints/manage?page=0', { token: tokens.admin }), 400, 'invalid pagination is rejected');
        const queue = await call('/api/complaints/manage?limit=1', { token: tokens.admin });
        expect(queue, 200, 'management listing supports pagination');
        assert.ok(queue.body.data.length <= 1);
        const assignees = await call('/api/complaints/manage/assignees', { token: tokens.admin });
        expect(assignees, 200, 'management can list eligible assignees');
        assert.ok(assignees.body.data.some((entry) => String(entry._id) === String(actors.warden.user._id)));
        assert.ok(!assignees.body.data.some((entry) => String(entry._id) === String(inactiveWarden.user._id)));
        assert.ok(assignees.body.data.every((entry) => !('passwordHash' in entry) && !('studentId' in entry)));

        expect(await call(`/api/complaints/manage/${assignedId}/assign`, { method: 'POST', token: tokens.admin, body: { assigneeId: String(actors.staff.user._id) } }), 400, 'non-manager accounts cannot be assignees');
        expect(await call(`/api/complaints/manage/${assignedId}/assign`, { method: 'POST', token: tokens.admin, body: { assigneeId: String(inactiveWarden.user._id) } }), 400, 'inactive manager cannot be assigned');
        expect(await call(`/api/complaints/manage/${assignedId}/assign`, { method: 'POST', token: tokens.admin, body: { assigneeId: String(actors.warden.user._id) } }), 200, 'active Warden can be assigned');
        assert.equal(String((await complaintById(assignedId)).assignedTo), String(actors.warden.user._id));

        const internalSecret = 'confidential-internal-note-fixture';
        expect(await call(`/api/complaints/manage/${assignedId}/start`, { method: 'POST', token: tokens.warden, body: {} }), 200, 'management starts investigation');
        expect(await call(`/api/complaints/manage/${assignedId}/request-information`, { method: 'POST', token: tokens.warden, body: { content: 'Please provide the time the issue began.' } }), 200, 'management requests information');
        expect(await call(`/api/complaints/manage/${assignedId}/internal-notes`, { method: 'POST', token: tokens.admin, body: { content: internalSecret } }), 200, 'management adds an internal note');
        expect(await call(`/api/complaints/${assignedId}/respond`, { method: 'POST', token: tokens.other, body: { content: 'Unauthorized response.' } }), 404, 'another Student cannot respond');
        for (const response of [
            await call('/api/complaints/me', { token: tokens.second }),
            await call(`/api/complaints/${assignedId}`, { token: tokens.second })
        ]) assertNoInternalNote(response, internalSecret);
        const studentDetail = await call(`/api/complaints/${assignedId}`, { token: tokens.second });
        expect(studentDetail, 200, 'owner can view complaint and information request');
        assert.equal(studentDetail.body.data.informationRequest, 'Please provide the time the issue began.');
        const responseMutation = await call(`/api/complaints/${assignedId}/respond`, { method: 'POST', token: tokens.second, body: { content: 'The leak began this morning.' } });
        expect(responseMutation, 200, 'owner responds to information request');
        assertNoInternalNote(responseMutation, internalSecret);
        const responseList = await call('/api/complaints/me', { token: tokens.second });
        assertNoInternalNote(responseList, internalSecret);
        expect(await call(`/api/complaints/manage/${assignedId}/resolve`, { method: 'POST', token: tokens.admin, body: {} }), 400, 'resolution requires notes');
        expect(await call(`/api/complaints/manage/${assignedId}/resolve`, { method: 'POST', token: tokens.admin, body: { resolutionNotes: 'Valve replaced and area dried.' } }), 200, 'management resolves with notes');
        const firstResolution = await complaintById(assignedId);
        expect(await call(`/api/complaints/${assignedId}/reopen`, { method: 'POST', token: tokens.other, body: { reason: 'Not mine.' } }), 404, 'another Student cannot reopen');
        expect(await call(`/api/complaints/${assignedId}/reopen`, { method: 'POST', token: tokens.second, body: {} }), 400, 'reopening requires a reason');
        const reopenMutation = await call(`/api/complaints/${assignedId}/reopen`, { method: 'POST', token: tokens.second, body: { reason: 'The leak returned.' } });
        expect(reopenMutation, 200, 'owner reopens a resolved complaint');
        assertNoInternalNote(reopenMutation, internalSecret);
        const reopened = await complaintById(assignedId);
        assert.equal(reopened.status, 'In Progress');
        assert.equal(reopened.resolutionHistory.length, 1);
        assert.equal(reopened.resolutionHistory[0].notes, firstResolution.resolutionNotes);
        assert.equal(reopened.resolutionNotes, null);
        const reopenResponse = await call(`/api/complaints/${assignedId}`, { token: tokens.second });
        expect(reopenResponse, 200, 'owner can inspect reopened complaint');
        assertNoInternalNote(reopenResponse, internalSecret);
        expect(await call(`/api/complaints/manage/${assignedId}/resolve`, { method: 'POST', token: tokens.warden, body: { resolutionNotes: 'Seal replaced permanently.' } }), 200, 'management can resolve reopened complaint');
        const secondResolution = await complaintById(assignedId);
        assert.equal(secondResolution.resolutionHistory.length, 2);
        expect(await call(`/api/complaints/${assignedId}/accept-resolution`, { method: 'POST', token: tokens.other, body: {} }), 404, 'another Student cannot accept resolution');
        const closeResponse = await call(`/api/complaints/${assignedId}/accept-resolution`, { method: 'POST', token: tokens.second, body: {} });
        expect(closeResponse, 200, 'owner accepts resolution and closes complaint');
        assertNoInternalNote(closeResponse, internalSecret);
        assert.equal((await complaintById(assignedId)).status, 'Closed');
        expect(await call(`/api/complaints/manage/${assignedId}/start`, { method: 'POST', token: tokens.admin, body: {} }), 409, 'terminal complaint cannot be mutated');

        const cancelSubmission = await submit(tokens.first, { subject: 'Noise after quiet hours' });
        const cancelId = cancelSubmission.body.data._id;
        expect(await call(`/api/complaints/manage/${cancelId}/internal-notes`, { method: 'POST', token: tokens.admin, body: { content: internalSecret } }), 200, 'management may add internal notes before cancellation');
        const cancelResponse = await call(`/api/complaints/${cancelId}/cancel`, { method: 'POST', token: tokens.first, body: {} });
        expect(cancelResponse, 200, 'owner cancels Submitted complaint');
        assertNoInternalNote(cancelResponse, internalSecret);
        expect(await call(`/api/complaints/${cancelId}/cancel`, { method: 'POST', token: tokens.first, body: {} }), 409, 'Cancelled complaint is terminal');

        const rejectSubmission = await submit(tokens.first, { subject: 'Duplicate request' });
        const rejectId = rejectSubmission.body.data._id;
        expect(await call(`/api/complaints/manage/${rejectId}/reject`, { method: 'POST', token: tokens.warden, body: {} }), 400, 'rejection requires a reason');
        expect(await call(`/api/complaints/manage/${rejectId}/reject`, { method: 'POST', token: tokens.warden, body: { reason: 'Outside complaint scope.' } }), 200, 'management rejects with a reason');
        expect(await call(`/api/complaints/manage/${rejectId}/start`, { method: 'POST', token: tokens.admin, body: {} }), 409, 'Rejected complaint is terminal');

        const pendingInfo = await submit(tokens.first, { subject: 'Incomplete details' });
        const pendingInfoId = pendingInfo.body.data._id;
        expect(await call(`/api/complaints/manage/${pendingInfoId}/start`, { method: 'POST', token: tokens.admin, body: {} }), 200, 'management starts second investigation');
        expect(await call(`/api/complaints/manage/${pendingInfoId}/request-information`, { method: 'POST', token: tokens.admin, body: { content: 'Please clarify the location.' } }), 200, 'management requests further information');
        expect(await call(`/api/complaints/manage/${pendingInfoId}/reject`, { method: 'POST', token: tokens.admin, body: { reason: 'The information was not supplied.' } }), 200, 'management may reject Awaiting Student with a reason');
        const rejectedInfo = await complaintById(pendingInfoId);
        assert.equal(rejectedInfo.status, 'Rejected');
        assert.equal(rejectedInfo.informationRequest, null);

        const raceSubmission = await submit(tokens.first, { subject: 'Concurrent transition' });
        const raceId = raceSubmission.body.data._id;
        const transitionRace = await Promise.all([
            call(`/api/complaints/manage/${raceId}/start`, { method: 'POST', token: tokens.admin, body: {} }),
            call(`/api/complaints/manage/${raceId}/start`, { method: 'POST', token: tokens.warden, body: {} })
        ]);
        assert.deepEqual(transitionRace.map((r) => r.status).sort(), [200, 409]);
        const racedRecord = await complaintById(raceId);
        assert.equal(racedRecord.status, 'In Progress');
        assert.equal(racedRecord.statusHistory.length, 2);
        const racedStartEvents = await models.Activity.countDocuments({ action: 'complaint.start', resourceId: String(raceId) });
        assert.equal(racedStartEvents, 1);

        const assignmentRace = await submit(tokens.first, { subject: 'Concurrent assignment' });
        const assignmentRaceId = assignmentRace.body.data._id;
        const assignmentResults = await Promise.all([
            call(`/api/complaints/manage/${assignmentRaceId}/assign`, { method: 'POST', token: tokens.admin, body: { assigneeId: String(actors.admin.user._id) } }),
            call(`/api/complaints/manage/${assignmentRaceId}/assign`, { method: 'POST', token: tokens.warden, body: { assigneeId: String(actors.warden.user._id) } })
        ]);
        assert.ok([[200, 409], [200, 200]].some((outcome) => JSON.stringify(assignmentResults.map((r) => r.status).sort()) === JSON.stringify(outcome)));
        const assignmentRecord = await complaintById(assignmentRaceId);
        assert.equal(assignmentRecord.assignmentHistory.length, assignmentResults.filter((r) => r.status === 200).length);
        assert.equal(String(assignmentRecord.assignedTo), String(assignmentRecord.assignmentHistory.at(-1).assigneeId));

        const historyRace = await submit(tokens.first, { subject: 'Concurrent internal history' });
        const historyRaceId = historyRace.body.data._id;
        const noteRace = await Promise.all([
            call(`/api/complaints/manage/${historyRaceId}/internal-notes`, { method: 'POST', token: tokens.admin, body: { content: 'First controlled internal note.' } }),
            call(`/api/complaints/manage/${historyRaceId}/internal-notes`, { method: 'POST', token: tokens.warden, body: { content: 'Second controlled internal note.' } })
        ]);
        assert.ok([[200, 409], [200, 200]].some((outcome) => JSON.stringify(noteRace.map((r) => r.status).sort()) === JSON.stringify(outcome)));
        const historyRecord = await complaintById(historyRaceId);
        assert.equal(historyRecord.internalNotes.length, noteRace.filter((r) => r.status === 200).length);

        const rollbackSubmission = await submit(tokens.first, { subject: 'Rollback verification' });
        const rollbackId = rollbackSubmission.body.data._id;
        const beforeRollback = await complaintById(rollbackId);
        const beforeActivity = await models.Activity.countDocuments({ resourceId: String(rollbackId) });
        const originalActivityCreate = models.Activity.create;
        try {
            models.Activity.create = function failComplaintActivity(documents, options) {
                const entry = Array.isArray(documents) ? documents[0] : documents;
                if (entry?.action === 'complaint.start' && entry.resourceId === String(rollbackId)) {
                    assert.ok(options?.session, 'failure injection must intercept session-bound Activity logging');
                    throw new Error('controlled complaint Activity failure');
                }
                return originalActivityCreate.apply(this, arguments);
            };
            expect(await call(`/api/complaints/manage/${rollbackId}/start`, { method: 'POST', token: tokens.admin, body: {} }), 500, 'required Activity failure aborts lifecycle mutation');
        } finally {
            models.Activity.create = originalActivityCreate;
        }
        const afterRollback = await complaintById(rollbackId);
        assert.equal(afterRollback.status, beforeRollback.status);
        assert.equal(afterRollback.statusHistory.length, beforeRollback.statusHistory.length);
        assert.equal(await models.Activity.countDocuments({ resourceId: String(rollbackId) }), beforeActivity);

        const allComplaintActivities = await models.Activity.find({ resourceId: { $in: [assignedId, unassignedId, cancelId, rejectId, pendingInfoId, raceId, assignmentRaceId, historyRaceId, rollbackId] } }).select('text action verificationDescription').lean();
        for (const event of allComplaintActivities) {
            assert.equal(JSON.stringify(event).includes(internalSecret), false);
            assert.equal(JSON.stringify(event).includes('Water is collecting by the east wall.'), false);
            assert.equal(JSON.stringify(event).includes('The leak returned.'), false);
        }
        assert.ok(allComplaintActivities.length > 0);
        assert.ok(allComplaintActivities.every((event) => /^complaint\./.test(event.action)));

        const studentHistory = await call('/api/complaints/me?page=1&limit=2', { token: tokens.first });
        expect(studentHistory, 200, 'Student history is paginated');
        assert.equal(studentHistory.body.data.length, 2);
        assert.equal(studentHistory.body.limit, 2);
        assert.ok(studentHistory.body.total >= studentHistory.body.count);
        assertNoInternalNote(studentHistory, internalSecret);
        const managerView = await call(`/api/complaints/${assignedId}`, { token: tokens.admin });
        expect(managerView, 200, 'management sees internal notes');
        assert.ok(managerView.body.data.internalNotes.some((entry) => entry.content === internalSecret));
        for (const [id, expectedStatus] of [[assignedId, 'Closed'], [cancelId, 'Cancelled'], [rejectId, 'Rejected'], [pendingInfoId, 'Rejected'], [raceId, 'In Progress'], [rollbackId, 'Submitted']]) {
            assert.equal((await complaintById(id)).status, expectedStatus);
        }
    });
});
