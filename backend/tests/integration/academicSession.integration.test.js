'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const describeResponse = (response) => JSON.stringify(response.body && {
    success: response.body.success, message: response.body.message
});

test('academic session API, submission fencing, references, closure preservation, and Activity rollback', { timeout: 360_000 }, async () => {
    await withTestServer(async ({ fixtures, models, request }) => {
        const { signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const unique = (prefix) => database.uniqueTestIdentifier(prefix);
        const actorIds = {};
        const tokens = {};
        for (const role of ['admin', 'warden', 'office_staff']) {
            const user = await fixtures.create('User', {
                name: `Academic session ${role}`,
                email: `${unique(`academic-session-${role}`)}@integration.invalid`,
                passwordHash: 'integration-fixture-password-hash', role, isActive: true
            });
            actorIds[role] = user._id;
            tokens[role] = signToken({ id: String(user._id), role });
        }

        const student = await fixtures.create('Student', {
            name: 'Academic Session Fixture Student', registrationNumber: unique('academic-session-student'),
            email: `${unique('academic-session-student-email')}@integration.invalid`, phone: '03000000111',
            department: 'Integration Testing', roomNumber: null
        });
        const studentUser = await fixtures.create('User', {
            name: student.name, email: student.email, passwordHash: 'integration-fixture-password-hash',
            role: 'student', studentId: student._id, isActive: true
        });
        actorIds.student = studentUser._id;
        tokens.student = signToken({ id: String(studentUser._id), role: 'student' });

        const expect = (response, status, label) => assert.equal(response.status, status, `${label}: ${describeResponse(response)}`);
        const createSession = (token, name, startDate = '2027-01-01', endDate = '2027-06-30') => request('/api/academic-sessions', {
            method: 'POST', token, body: { name, startDate, endDate }
        });
        const transition = (id, action, token = tokens.admin) => request(`/api/academic-sessions/${id}/${action}`, {
            method: 'POST', token, body: {}
        });
        const applicationBody = (label, academicSession) => ({
            applicantName: `Academic Session Applicant ${label}`,
            registrationNumber: unique('as-app').slice(-24),
            email: `${unique(`academic-session-app-${label}-email`)}@integration.invalid`,
            phone: '03000000222', department: 'Integration Testing', academicSession
        });
        const submitRenewal = (token, requestedSession, endDate) => request('/api/renewals', {
            method: 'POST', token, body: { requestedSession, proposedAccommodationEndDate: endDate }
        });

        expect(await request('/api/academic-sessions/current'), 404, 'current-session reader receives clear no-Active response');
        expect(await request('/api/academic-sessions', { token: tokens.admin }), 200, 'Admin lists session history');
        for (const role of ['warden', 'office_staff', 'student']) {
            expect(await request('/api/academic-sessions', { token: tokens[role] }), 403, `${role} cannot manage sessions`);
            expect(await createSession(tokens[role], 'Spring 2035'), 403, `${role} cannot create sessions`);
        }
        expect(await createSession(null, 'Spring 2035'), 401, 'unauthenticated session management is denied');

        const noActiveApplication = await request('/api/applications', { method: 'POST', body: applicationBody('no-active', 'Fall 2026') });
        expect(noActiveApplication, 409, 'application submission requires an Active session');
        const noActiveRenewal = await submitRenewal(tokens.student, 'Spring 2028', '2028-06-30');
        expect(noActiveRenewal, 409, 'renewal submission requires an Active session');

        expect(await createSession(tokens.admin, 'Spring 2027', '2027-02-30'), 400, 'invalid calendar dates are rejected');
        expect(await request('/api/academic-sessions', {
            method: 'POST', token: tokens.admin,
            body: { name: 'Spring 2027', startDate: '2027-01-01', endDate: '2027-06-30', status: 'Active', createdBy: String(actorIds.admin) }
        }), 400, 'client lifecycle fields cannot be supplied');
        const initialResponse = await createSession(tokens.admin, ' spring 2027 ');
        expect(initialResponse, 201, 'Admin creates a Draft session');
        const session = initialResponse.body.data;
        const sessionId = session._id;
        assert.equal(session.name, 'Spring 2027');
        assert.equal(session.semester, 'Spring');
        assert.equal(session.year, 2027);
        assert.equal(session.status, 'Draft');
        assert.equal(String(session.createdBy), String(actorIds.admin));
        expect(await createSession(tokens.admin, 'Spring 2027'), 409, 'canonical session names are unique');

        const edited = await request(`/api/academic-sessions/${sessionId}`, {
            method: 'PATCH', token: tokens.admin, body: { endDate: '2027-07-01' }
        });
        expect(edited, 200, 'Admin edits a Draft session');
        assert.equal(edited.body.data.endDate, '2027-07-01T00:00:00.000Z');
        expect(await request(`/api/academic-sessions/${sessionId}`, { token: tokens.warden }), 403,
            'Warden cannot inspect management details');
        expect(await request(`/api/academic-sessions/${sessionId}`, { token: tokens.admin }), 200,
            'Admin can inspect session details');
        expect(await request(`/api/academic-sessions/${sessionId}`, {
            method: 'PATCH', token: tokens.admin, body: { status: 'Active' }
        }), 400, 'status cannot be changed through Draft editing');

        expect(await transition(sessionId, 'activate'), 200, 'Admin activates a Draft session');
        const current = await request('/api/academic-sessions/current');
        expect(current, 200, 'public current-session projection is available');
        assert.deepEqual(Object.keys(current.body.data).sort(), ['_id', 'name', 'semester', 'year', 'startDate', 'endDate', 'status'].sort());
        assert.equal(Object.hasOwn(current.body.data, 'createdBy'), false);
        assert.equal(Object.hasOwn(current.body.data, 'submissionFence'), false);

        const conflictingApplication = await request('/api/applications', {
            method: 'POST', body: applicationBody('conflict', 'Fall 2028')
        });
        expect(conflictingApplication, 409, 'a client-supplied session conflicting with Active is rejected');
        const acceptedApplication = await request('/api/applications', {
            method: 'POST', body: applicationBody('accepted', 'Spring 2027')
        });
        expect(acceptedApplication, 201, 'application is attached to the current Active session');
        const storedApplication = await models.HostelApplication.findOne({ applicationReference: acceptedApplication.body.applicationReference }).lean();
        assert.equal(storedApplication.academicSession, 'Spring 2027');
        assert.equal(String(storedApplication.academicSessionId), String(sessionId));
        const applicantView = await request('/api/applications/track', {
            method: 'POST', body: { applicationReference: acceptedApplication.body.applicationReference, accessSecret: acceptedApplication.body.accessSecret }
        });
        expect(applicantView, 200, 'public tracking preserves the approved privacy projection');
        assert.equal(Object.hasOwn(applicantView.body.data, 'academicSessionId'), false);

        const legacyCredentials = require('../../utils/applicationCredentials').createApplicationCredentials();
        const legacySessionName = 'legacy 2020-2021';
        const legacyRegistrationNumber = unique('legacy').slice(-24);
        const legacyApplication = await fixtures.create('HostelApplication', {
            ...legacyCredentials, applicantName: 'Synthetic Legacy Applicant', registrationNumber: legacyRegistrationNumber,
            registrationNumberKey: legacyRegistrationNumber.toLowerCase(), email: `${unique('legacy-session-email')}@integration.invalid`,
            phone: '03000000333', department: 'Integration Testing', academicSession: legacySessionName,
            academicSessionKey: legacySessionName, status: 'Pending', submittedAt: new Date('2020-01-01T00:00:00.000Z')
        });

        const roomOne = await fixtures.create('Room', {
            number: unique('academic-session-room-one'), type: 'Single', floor: 1, capacity: 1,
            occupied: 1, unavailable: 0, status: 'Full', occupants: [student.name]
        });
        const studentTwo = await fixtures.create('Student', {
            name: 'Academic Session Race Student', registrationNumber: unique('academic-session-race-student'),
            email: `${unique('academic-session-race-email')}@integration.invalid`, phone: '03000000444',
            department: 'Integration Testing', roomNumber: null
        });
        const studentTwoUser = await fixtures.create('User', {
            name: studentTwo.name, email: studentTwo.email, passwordHash: 'integration-fixture-password-hash',
            role: 'student', studentId: studentTwo._id, isActive: true
        });
        actorIds.studentTwo = studentTwoUser._id;
        tokens.studentTwo = signToken({ id: String(studentTwoUser._id), role: 'student' });
        const roomTwo = await fixtures.create('Room', {
            number: unique('academic-session-room-two'), type: 'Single', floor: 1, capacity: 1,
            occupied: 1, unavailable: 0, status: 'Full', occupants: [studentTwo.name]
        });
        const allotmentOne = await models.Allotment.findOne({ studentId: student._id, status: 'active' }).lean();
        const allotmentTwo = await models.Allotment.findOne({ studentId: studentTwo._id, status: 'active' }).lean();
        assert.ok(allotmentOne && allotmentTwo && roomOne && roomTwo);

        const pendingRenewal = await submitRenewal(tokens.student, 'Fall 2027', '2027-12-31');
        expect(pendingRenewal, 201, 'renewal stores the Active context while retaining its requested target session');
        const pendingRenewalId = pendingRenewal.body.data._id;
        fixtures.track('RenewalRequest', pendingRenewalId);
        assert.equal(String(pendingRenewal.body.data.academicSessionId), String(sessionId));
        const forgedRenewal = await request('/api/renewals', {
            method: 'POST', token: tokens.studentTwo,
            body: { requestedSession: 'Fall 2027', proposedAccommodationEndDate: '2027-12-31', academicSessionId: String(sessionId) }
        });
        expect(forgedRenewal, 400, 'Student cannot provide a canonical session reference');

        const [applicationRace, closeRace] = await Promise.all([
            request('/api/applications', { method: 'POST', body: applicationBody('close-race', 'Spring 2027') }),
            transition(sessionId, 'close')
        ]);
        assert.ok([201, 409].includes(applicationRace.status), `application/closure race: ${describeResponse(applicationRace)}`);
        assert.ok([200, 409].includes(closeRace.status), `application/closure race: ${describeResponse(closeRace)}`);
        if (applicationRace.status === 201) {
            const raced = await models.HostelApplication.findOne({ applicationReference: applicationRace.body.applicationReference }).lean();
            assert.equal(String(raced.academicSessionId), String(sessionId));
        }
        let sessionAfterRace = await models.AcademicSession.findById(sessionId).lean();
        if (sessionAfterRace.status === 'Active') {
            expect(await transition(sessionId, 'close'), 200, 'the session can be closed after an application wins its race');
            sessionAfterRace = await models.AcademicSession.findById(sessionId).lean();
        }
        assert.equal(sessionAfterRace.status, 'Closed');
        assert.equal((await models.RenewalRequest.findById(pendingRenewalId).lean()).status, 'Pending',
            'closing a session does not retarget or cancel a pending renewal');
        assert.equal(String((await models.RenewalRequest.findById(pendingRenewalId).lean()).academicSessionId), String(sessionId));
        assert.equal((await models.Allotment.findById(allotmentOne._id).lean()).status, 'active',
            'closing a session does not terminate accommodation');
        assert.equal((await models.Student.findById(student._id).lean()).roomNumber, roomOne.number);
        expect(await request('/api/academic-sessions/current'), 404, 'closed sessions are no longer current');

        const renewalRaceSession = await createSession(tokens.admin, 'Fall 2027', '2027-08-01', '2027-12-31');
        expect(renewalRaceSession, 201, 'Admin creates a session for the renewal/closure race');
        expect(await transition(renewalRaceSession.body.data._id, 'activate'), 200, 'Admin activates the renewal-race session');
        const [renewalRace, renewalCloseRace] = await Promise.all([
            submitRenewal(tokens.studentTwo, 'Spring 2028', '2028-06-30'),
            transition(renewalRaceSession.body.data._id, 'close')
        ]);
        assert.ok([201, 409].includes(renewalRace.status), `renewal/closure race: ${describeResponse(renewalRace)}`);
        assert.ok([200, 409].includes(renewalCloseRace.status), `renewal/closure race: ${describeResponse(renewalCloseRace)}`);
        if (renewalRace.status === 201) {
            fixtures.track('RenewalRequest', renewalRace.body.data._id);
            assert.equal(String(renewalRace.body.data.academicSessionId), String(renewalRaceSession.body.data._id));
            assert.equal((await models.RenewalRequest.findById(renewalRace.body.data._id).lean()).status, 'Pending');
        }
        let renewalSessionAfterRace = await models.AcademicSession.findById(renewalRaceSession.body.data._id).lean();
        if (renewalSessionAfterRace.status === 'Active') {
            expect(await transition(renewalRaceSession.body.data._id, 'close'), 200,
                'the session can be closed after a renewal submission wins its race');
            renewalSessionAfterRace = await models.AcademicSession.findById(renewalRaceSession.body.data._id).lean();
        }
        assert.equal(renewalSessionAfterRace.status, 'Closed');
        expect(await submitRenewal(tokens.studentTwo, 'Spring 2029', '2029-06-30'), 409,
            'renewal submission fails clearly when no session is Active');

        const fallDraft = await createSession(tokens.admin, 'Fall 2030', '2030-08-01', '2030-12-31');
        const springDraft = await createSession(tokens.admin, 'Spring 2031', '2031-01-01', '2031-06-30');
        expect(fallDraft, 201, 'Admin creates a Draft for activation race');
        expect(springDraft, 201, 'Admin creates another Draft for activation race');
        const activationRace = await Promise.all([
            transition(fallDraft.body.data._id, 'activate'),
            transition(springDraft.body.data._id, 'activate')
        ]);
        assert.deepEqual(activationRace.map((result) => result.status).sort(), [200, 409], 'the partial unique index permits only one concurrent activation');
        const activeSessions = await models.AcademicSession.find({ status: 'Active' }).lean();
        assert.equal(activeSessions.length, 1);
        const activeWinner = activeSessions[0];
        const loserId = String(activeWinner._id) === String(fallDraft.body.data._id) ? springDraft.body.data._id : fallDraft.body.data._id;
        expect(await transition(loserId, 'activate'), 409, 'a second Active session is rejected');
        expect(await transition(activeWinner._id, 'close'), 200, 'Admin closes the sole Active session');
        expect(await transition(activeWinner._id, 'activate'), 409, 'Closed sessions cannot be reopened');
        expect(await request(`/api/academic-sessions/${activeWinner._id}`, {
            method: 'PATCH', token: tokens.admin, body: { endDate: '2029-01-01' }
        }), 409, 'Closed sessions cannot be edited');

        const rollbackDraft = await createSession(tokens.admin, 'Fall 2032', '2032-08-01', '2032-12-31');
        expect(rollbackDraft, 201, 'Admin creates an Activity rollback fixture');
        const originalActivityCreate = models.Activity.create;
        try {
            models.Activity.create = function failAcademicSessionActivity(documents, options) {
                const entries = Array.isArray(documents) ? documents : [documents];
                if (entries.some((entry) => entry?.action === 'academic_session.activate'
                    && String(entry.resourceId) === String(rollbackDraft.body.data._id))) {
                    throw new Error('controlled academic-session Activity failure');
                }
                return originalActivityCreate.apply(this, arguments);
            };
            expect(await transition(rollbackDraft.body.data._id, 'activate'), 500,
                'required Activity failure aborts session activation');
        } finally {
            models.Activity.create = originalActivityCreate;
        }
        assert.equal((await models.AcademicSession.findById(rollbackDraft.body.data._id).lean()).status, 'Draft');
        assert.equal(await models.Activity.countDocuments({ action: 'academic_session.activate', resourceId: String(rollbackDraft.body.data._id) }), 0);

        const legacyAfter = await models.HostelApplication.findById(legacyApplication._id).lean();
        assert.equal(legacyAfter.academicSession, legacySessionName);
        assert.equal(legacyAfter.academicSessionId, null, 'historical session strings remain unmapped');
        assert.equal(await models.Activity.countDocuments({ action: 'academic_session.create', actorId: actorIds.admin }), 5);
    });
});
