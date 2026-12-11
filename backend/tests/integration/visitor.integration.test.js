'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const responseLabel = (response) => JSON.stringify(response.body && {
    success: response.body.success,
    message: response.body.message
});

test('visitor registration, permissions, lifecycle, concurrency, rollback, and cleanup', { timeout: 240_000 }, async (t) => {
    let expectedCounts;
    let baselineCounters;
    let baselineMetadata;
    await withTestServer(async ({ db, fixtures, models, request }) => {
        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const unique = (prefix) => database.uniqueTestIdentifier(prefix);
        const start = await database.inspectTestDatabase(db);
        expectedCounts = Object.fromEntries(start.collections.map(({ name, count }) => [name, count]));
        expectedCounts.hostels = (expectedCounts.hostels || 0) - 1; // withTestServer owns its temporary H01 Hostel.
        expectedCounts.visitorvisits = expectedCounts.visitorvisits || 0;
        baselineCounters = await models.IdentifierCounter.find({ _id: { $in: ['payment', 'maintenance'] } }).sort('_id').select('_id sequence').lean();
        baselineMetadata = await db.collection('identitymigrationmetadata').find({}, { projection: { _id: 1, version: 1, state: 1 } }).toArray();
        const passwordHash = await hashPassword('Visitor-integration-password-2026');
        const tokens = {};
        const users = {};
        for (const role of ['admin', 'warden', 'office_staff', 'security_staff', 'staff', 'university_management']) {
            const user = await fixtures.create('User', {
                name: `Visitor ${role}`, email: `${unique(`visitor-${role}`)}@integration.invalid`,
                passwordHash, role, isActive: true
            });
            users[role] = user;
            tokens[role] = signToken({ id: String(user._id), role });
        }

        const hostFor = async (label, { allocated = true } = {}) => {
            const student = await fixtures.create('Student', {
                name: `Visitor Host ${label}`, registrationNumber: unique(`visitor-reg-${label}`),
                email: `${unique(`visitor-student-${label}`)}@integration.invalid`, phone: '03001234567',
                department: 'Integration Testing', roomNumber: null
            });
            const user = await fixtures.create('User', {
                name: student.name, email: student.email, passwordHash, role: 'student', studentId: student._id, isActive: true
            });
            const token = signToken({ id: String(user._id), role: 'student' });
            let room;
            let allotment;
            let bed;
            if (allocated) {
                room = await fixtures.create('Room', {
                    number: unique(`visitor-room-${label}`), type: 'Single', floor: 1,
                    capacity: 1, occupied: 1, unavailable: 0, status: 'Full', occupants: [student.name]
                });
                allotment = await models.Allotment.findOne({ studentId: student._id, status: 'active' }).lean();
                bed = allotment && await models.Bed.findById(allotment.bedId).lean();
                assert.ok(allotment && bed, 'the host fixture has a verified active canonical Bed assignment');
            }
            return { student, user, token, room, allotment, bed };
        };
        const hostA = await hostFor('lifecycle');
        const hostB = await hostFor('concurrency');
        const hostC = await hostFor('eligibility-race');
        const unassigned = await hostFor('unassigned', { allocated: false });
        const call = (path, options = {}) => request(path, options);
        const expect = (response, status, label) => assert.equal(response.status, status, `${label}: ${responseLabel(response)}`);
        const registerStudent = (host, values = {}) => call('/api/visitors', {
            method: 'POST', token: host.token,
            body: { visitorName: 'Visitor One', purpose: 'Family visit', expectedArrivalAt: '2027-01-10T10:00:00.000Z', ...values }
        });
        const walkIn = (token, student, values = {}) => call('/api/visitors', {
            method: 'POST', token,
            body: { studentId: String(student._id), visitorName: 'Walk-in visitor', purpose: 'Delivery', ...values }
        });
        const activityCount = (action, visitId) => models.Activity.countDocuments({ action, resourceId: String(visitId) });

        await t.test('registration, host eligibility, multi-visit history, and ownership', async () => {
            expect(await call('/api/visitors'), 401, 'unauthenticated registration is rejected');
            expect(await registerStudent(hostA), 201, 'an assigned Student can pre-register');
            const first = await registerStudent(hostA);
            expect(first, 201, 'the same Student may register multiple visits');
            const firstVisit = first.body.data;
            assert.equal(String(firstVisit.studentId), String(hostA.student._id));
            assert.equal(firstVisit.registrationType, 'pre_registered');
            assert.equal(firstVisit.status, 'Pending');
            const persistedFirst = await models.VisitorVisit.findById(firstVisit._id).lean();
            assert.equal(String(persistedFirst.registeredBy), String(hostA.user._id));
            assert.equal(new Date(firstVisit.expectedArrivalAt).toISOString(), '2027-01-10T10:00:00.000Z');
            assert.equal(await models.VisitorVisit.countDocuments({ studentId: hostA.student._id }), 2);
            assert.equal(await activityCount('visitor.register', firstVisit._id), 1);

            expect(await registerStudent(unassigned), 409, 'a Student without an active verified assignment cannot register');
            expect(await walkIn(tokens.security_staff, unassigned.student), 409, 'walk-in registration also requires an eligible host');
            expect(await call('/api/visitors', {
                method: 'POST', token: hostA.token,
                body: { visitorName: 'Invalid', purpose: 'Visit', expectedArrivalAt: 'not-a-date' }
            }), 400, 'invalid registration dates are rejected');
            expect(await call('/api/visitors', {
                method: 'POST', token: hostA.token,
                body: { studentId: String(unassigned.student._id), visitorName: 'Override', purpose: 'Visit', expectedArrivalAt: '2027-01-10', status: 'Checked In' }
            }), 400, 'Students cannot override host ownership or lifecycle state');
            expect(await call('/api/visitors', { method: 'POST', token: tokens.staff, body: {} }), 403, 'general Staff cannot register visitors');
            expect(await call('/api/visitors', { method: 'POST', token: tokens.university_management, body: {} }), 403, 'University Management has no visitor-level access');

            const history = await call('/api/visitors/me', { token: hostA.token });
            expect(history, 200, 'Student can view their own history');
            assert.equal(history.body.data.length, 2);
            expect(await call(`/api/visitors/${firstVisit._id}`, { token: unassigned.token }), 404, 'another Student cannot view the visit');
            expect(await call('/api/visitors', { token: hostA.token }), 403, 'Students cannot view the operational queue');
        });

        await t.test('authorized walk-ins, bounded operational views, and privacy projections', async () => {
            expect(await walkIn(tokens.admin, hostA.student, { visitorPhone: '+92 300 1112222' }), 201, 'Admin may register a walk-in');
            const securityWalkIn = await walkIn(tokens.security_staff, hostA.student, { visitorPhone: '+92 300 3334444' });
            expect(securityWalkIn, 201, 'Security Staff may register an eligible walk-in');
            assert.equal(securityWalkIn.body.data.registrationType, 'walk_in');
            assert.equal(securityWalkIn.body.data.expectedArrivalAt, null);
            const office = await call('/api/visitors?limit=100', { token: tokens.office_staff });
            expect(office, 200, 'Office Staff may view the bounded queue');
            assert.ok(office.body.data.every((record) => !Object.hasOwn(record, 'visitorPhone')));
            assert.ok(office.body.data.every((record) => !Object.hasOwn(record, 'registeredBy')));
            const officeHost = office.body.data.find((record) => record.studentId === String(hostA.student._id));
            assert.deepEqual(officeHost.hostStudent, { name: hostA.student.name, registrationNumber: hostA.student.registrationNumber });
            expect(await call('/api/visitors?limit=101', { token: tokens.admin }), 400, 'queue pagination is capped at 100');
            const securityQueue = await call('/api/visitors', { token: tokens.security_staff });
            expect(securityQueue, 200, 'Security Staff may read the operational queue');
            assert.ok(securityQueue.body.data.every((record) => ['Pending', 'Checked In'].includes(record.status)));
            assert.ok(securityQueue.body.data.every((record) => !Object.hasOwn(record, 'registeredBy')));
            const securityHost = securityQueue.body.data.find((record) => record.studentId === String(hostA.student._id));
            assert.deepEqual(securityHost.hostStudent, { name: hostA.student.name, registrationNumber: hostA.student.registrationNumber });
            expect(await call('/api/visitors?status=Denied', { token: tokens.security_staff }), 403, 'Security Staff cannot query non-operational history');
            expect(await call('/api/visitors', { token: tokens.warden }), 200, 'Warden may view the queue');
            expect(await call('/api/visitors', { token: tokens.staff }), 403, 'general Staff cannot view visitor records');
        });

        await t.test('host search exposes only eligible accommodation identities to visitor registration roles', async () => {
            const matching = await call(`/api/visitors/eligible-hosts?q=${encodeURIComponent('visitor-reg-lifecycle')}`, { token: tokens.security_staff });
            expect(matching, 200, 'Security Staff can search the visitor-specific eligible host lookup');
            assert.ok(matching.body.data.length >= 1);
            assert.ok(matching.body.data.length <= 20);
            const host = matching.body.data.find((item) => item.studentId === String(hostA.student._id));
            assert.ok(host, 'the verified active host is returned');
            assert.equal(host.name, hostA.student.name);
            assert.equal(host.registrationNumber, hostA.student.registrationNumber);
            assert.equal(host.accommodation.roomNumber, hostA.room.number);
            assert.equal(host.accommodation.bedLabel, hostA.bed.label);
            assert.deepEqual(Object.keys(host).sort(), ['accommodation', 'name', 'registrationNumber', 'studentId']);
            assert.deepEqual(Object.keys(host.accommodation).sort(), ['bedLabel', 'hostelCode', 'hostelName', 'roomNumber']);
            assert.equal(JSON.stringify(host).includes(hostA.student.email), false);

            const ineligible = await call(`/api/visitors/eligible-hosts?q=${encodeURIComponent('visitor-reg-unassigned')}`, { token: tokens.admin });
            expect(ineligible, 200, 'search of an unassigned Student returns no eligible host');
            assert.equal(ineligible.body.data.some((item) => item.studentId === String(unassigned.student._id)), false);
            expect(await call('/api/visitors/eligible-hosts?q=host', { token: tokens.office_staff }), 403,
                'Office Staff can view visits but cannot use host registration search');
            expect(await call('/api/visitors/eligible-hosts?q=host', { token: tokens.staff }), 403,
                'General Staff cannot use host search');
            expect(await call('/api/students', { token: tokens.security_staff }), 403,
                'host lookup does not grant Security Staff the general Student collection');
        });

        await t.test('check-in, checkout after eligibility loss, invalid transitions, cancellation, and denial', async () => {
            const pending = await registerStudent(hostA);
            expect(pending, 201, 'create lifecycle visit');
            const id = pending.body.data._id;
            const checkedIn = await call(`/api/visitors/${id}/check-in`, { method: 'POST', token: tokens.security_staff, body: {} });
            expect(checkedIn, 200, 'Security Staff checks in a pending visit');
            const persistedIn = await models.VisitorVisit.findById(id).lean();
            assert.equal(persistedIn.status, 'Checked In');
            assert.equal(String(persistedIn.checkedInBy), String(users.security_staff._id));
            assert.ok(persistedIn.checkedInAt instanceof Date);
            assert.equal(await activityCount('visitor.check_in', id), 1);

            expect(await call(`/api/allotments/${hostA.allotment._id}/release`, {
                method: 'POST', token: tokens.admin, body: { reason: 'Visitor integration eligibility test.' }
            }), 200, 'Admin releases the host accommodation after visitor check-in');
            const checkedOut = await call(`/api/visitors/${id}/check-out`, { method: 'POST', token: tokens.security_staff, body: {} });
            expect(checkedOut, 200, 'visitor checkout remains available after host eligibility is lost');
            const persistedOut = await models.VisitorVisit.findById(id).lean();
            assert.equal(persistedOut.status, 'Checked Out');
            assert.ok(persistedOut.checkedOutAt >= persistedOut.checkedInAt);
            assert.equal(String(persistedOut.checkedOutBy), String(users.security_staff._id));
            assert.equal(await activityCount('visitor.check_out', id), 1);
            expect(await call(`/api/visitors/${id}/check-out`, { method: 'POST', token: tokens.admin, body: {} }), 409, 'terminal checkout cannot be repeated');

            const noLongerEligible = await registerStudent(hostA);
            expect(noLongerEligible, 409, 'the released host cannot register another visit');
            // Walk-in registration also cannot bypass the lost host eligibility.
            expect(await walkIn(tokens.admin, hostA.student), 409, 'walk-in host eligibility is rechecked');
        });

        await t.test('pending cancellation, denial reason, and terminal transitions', async () => {
            const cancelVisit = await registerStudent(hostB);
            expect(cancelVisit, 201, 'create cancellation visit');
            const cancelId = cancelVisit.body.data._id;
            expect(await call(`/api/visitors/${cancelId}/cancel`, { method: 'POST', token: tokens.staff, body: {} }), 403, 'general Staff cannot cancel');
            expect(await call(`/api/visitors/${cancelId}/cancel`, { method: 'POST', token: unassigned.token, body: {} }), 404, 'another Student cannot cancel');
            const cancelled = await call(`/api/visitors/${cancelId}/cancel`, { method: 'POST', token: hostB.token, body: {} });
            expect(cancelled, 200, 'owner cancels a Pending visit');
            const persistedCancel = await models.VisitorVisit.findById(cancelId).lean();
            assert.equal(persistedCancel.status, 'Cancelled');
            assert.equal(String(persistedCancel.cancelledBy), String(hostB.user._id));
            assert.ok(persistedCancel.cancelledAt instanceof Date);
            assert.equal(await activityCount('visitor.cancel', cancelId), 1);
            expect(await call(`/api/visitors/${cancelId}/check-in`, { method: 'POST', token: tokens.admin, body: {} }), 409, 'cancelled visits are terminal');

            const denialVisit = await registerStudent(hostB);
            expect(denialVisit, 201, 'create denial visit');
            const denialId = denialVisit.body.data._id;
            expect(await call(`/api/visitors/${denialId}/deny`, { method: 'POST', token: tokens.warden, body: {} }), 400, 'denial reason is mandatory');
            const denied = await call(`/api/visitors/${denialId}/deny`, { method: 'POST', token: tokens.warden, body: { reason: 'Visitor authorization could not be verified.' } });
            expect(denied, 200, 'Warden may deny a Pending visit');
            const persistedDenial = await models.VisitorVisit.findById(denialId).lean();
            assert.equal(persistedDenial.status, 'Denied');
            assert.equal(persistedDenial.denialReason, 'Visitor authorization could not be verified.');
            assert.equal(String(persistedDenial.deniedBy), String(users.warden._id));
            assert.ok(persistedDenial.deniedAt instanceof Date);
            assert.equal(await activityCount('visitor.deny', denialId), 1);
            expect(await call(`/api/visitors/${denialId}/cancel`, { method: 'POST', token: tokens.admin, body: {} }), 409, 'denied visits are terminal');
        });

        await t.test('concurrent duplicate check-in and checkout commit once with persisted lifecycle metadata', async () => {
            const pending = await registerStudent(hostB);
            expect(pending, 201, 'create concurrency visit');
            const id = pending.body.data._id;
            const checkIns = await Promise.all([
                call(`/api/visitors/${id}/check-in`, { method: 'POST', token: tokens.security_staff, body: {} }),
                call(`/api/visitors/${id}/check-in`, { method: 'POST', token: tokens.warden, body: {} })
            ]);
            assert.equal(checkIns.filter((r) => r.status === 200).length, 1, 'one concurrent check-in succeeds');
            assert.equal(checkIns.filter((r) => r.status === 409).length, 1, 'the competing check-in conflicts');
            let persisted = await models.VisitorVisit.findById(id).lean();
            assert.equal(persisted.status, 'Checked In');
            assert.ok(persisted.checkedInAt instanceof Date && persisted.checkedInBy);
            assert.equal(await activityCount('visitor.check_in', id), 1);

            const checkOuts = await Promise.all([
                call(`/api/visitors/${id}/check-out`, { method: 'POST', token: tokens.security_staff, body: {} }),
                call(`/api/visitors/${id}/check-out`, { method: 'POST', token: tokens.admin, body: {} })
            ]);
            assert.equal(checkOuts.filter((r) => r.status === 200).length, 1, 'one concurrent checkout succeeds');
            assert.equal(checkOuts.filter((r) => r.status === 409).length, 1, 'the competing checkout conflicts');
            persisted = await models.VisitorVisit.findById(id).lean();
            assert.equal(persisted.status, 'Checked Out');
            assert.ok(persisted.checkedOutAt >= persisted.checkedInAt);
            assert.equal(await activityCount('visitor.check_out', id), 1);
        });

        await t.test('competing check-in, denial, and cancellation serialize to one transition', async () => {
            const pending = await registerStudent(hostB);
            expect(pending, 201, 'create competing transition visit');
            const id = pending.body.data._id;
            const responses = await Promise.all([
                call(`/api/visitors/${id}/check-in`, { method: 'POST', token: tokens.security_staff, body: {} }),
                call(`/api/visitors/${id}/deny`, { method: 'POST', token: tokens.warden, body: { reason: 'Competing transition integration test.' } }),
                call(`/api/visitors/${id}/cancel`, { method: 'POST', token: tokens.admin, body: {} })
            ]);
            assert.equal(responses.filter((r) => r.status === 200).length, 1, 'exactly one competing transition commits');
            assert.equal(responses.filter((r) => r.status === 409).length, 2, 'the other transitions conflict');
            const persisted = await models.VisitorVisit.findById(id).lean();
            assert.ok(['Checked In', 'Denied', 'Cancelled'].includes(persisted.status));
            assert.equal(await activityCount('visitor.check_in', id), persisted.status === 'Checked In' ? 1 : 0);
            assert.equal(await activityCount('visitor.deny', id), persisted.status === 'Denied' ? 1 : 0);
            assert.equal(await activityCount('visitor.cancel', id), persisted.status === 'Cancelled' ? 1 : 0);
        });

        await t.test('check-in cannot commit from a stale host eligibility snapshot', async () => {
            const pending = await registerStudent(hostC);
            expect(pending, 201, 'create stale-eligibility race visit');
            const visitId = pending.body.data._id;
            const originalFindOne = models.Bed.findOne;
            let observedRead;
            const readReached = new Promise((resolve) => { observedRead = resolve; });
            let resumeRead;
            const readGate = new Promise((resolve) => { resumeRead = resolve; });
            let gateUsed = false;
            models.Bed.findOne = function gateHostBedRead(filter, ...args) {
                const query = originalFindOne.call(this, filter, ...args);
                if (!gateUsed && String(filter?._id) === String(hostC.bed._id)) {
                    gateUsed = true;
                    const originalThen = query.then.bind(query);
                    query.then = (resolve, reject) => originalThen(async (document) => {
                        observedRead();
                        await readGate;
                        return document;
                    }).then(resolve, reject);
                }
                return query;
            };
            let inFlight;
            try {
                inFlight = call(`/api/visitors/${visitId}/check-in`, { method: 'POST', token: tokens.security_staff, body: {} });
                await readReached;
                const released = await call(`/api/allotments/${hostC.allotment._id}/release`, {
                    method: 'POST', token: tokens.admin, body: { reason: 'Controlled host eligibility race.' }
                });
                expect(released, 200, 'concurrent release removes host eligibility');
            } finally {
                resumeRead();
                models.Bed.findOne = originalFindOne;
            }
            const checkIn = await inFlight;
            expect(checkIn, 409, 'stale host eligibility cannot authorize check-in');
            const persisted = await models.VisitorVisit.findById(visitId).lean();
            assert.equal(persisted.status, 'Pending');
            assert.equal(await activityCount('visitor.check_in', visitId), 0);
            assert.equal(await models.Allotment.countDocuments({ studentId: hostC.student._id, status: 'active' }), 0);
        });

        await t.test('required Activity failure rolls back visitor creation and check-in', async () => {
            const before = await models.VisitorVisit.countDocuments({});
            const originalCreate = models.Activity.create;
            try {
                models.Activity.create = function failRequiredVisitorActivity(documents, options) {
                    const entries = Array.isArray(documents) ? documents : [documents];
                    if (entries.some((item) => item?.action === 'visitor.register')) throw new Error('controlled visitor Activity failure');
                    return originalCreate.apply(this, arguments);
                };
                expect(await registerStudent(hostB), 500, 'failed required creation Activity aborts registration');
            } finally { models.Activity.create = originalCreate; }
            assert.equal(await models.VisitorVisit.countDocuments({}), before, 'failed registration leaves no persisted visit');

            const pending = await registerStudent(hostB);
            expect(pending, 201, 'create Activity rollback check-in visit');
            const id = pending.body.data._id;
            const beforeRecord = await models.VisitorVisit.findById(id).lean();
            try {
                models.Activity.create = function failRequiredCheckInActivity(documents, options) {
                    const entries = Array.isArray(documents) ? documents : [documents];
                    if (entries.some((item) => item?.action === 'visitor.check_in' && item.resourceId === String(id))) {
                        throw new Error('controlled visitor check-in Activity failure');
                    }
                    return originalCreate.apply(this, arguments);
                };
                expect(await call(`/api/visitors/${id}/check-in`, { method: 'POST', token: tokens.admin, body: {} }), 500,
                    'failed required transition Activity aborts check-in');
            } finally { models.Activity.create = originalCreate; }
            const afterRecord = await models.VisitorVisit.findById(id).lean();
            assert.equal(afterRecord.status, beforeRecord.status);
            assert.equal(afterRecord.checkedInAt, null);
            assert.equal(await activityCount('visitor.check_in', id), 0);
        });
    });

    // withTestServer's finally cleanup is exact-ID guarded. Reconnect through
    // the same safe harness to verify the restored baseline, readiness, and
    // persistent visitor indexes after all fixtures have been removed.
    await database.withTestDatabase(async ({ db, models }) => {
        const indexStatus = await database.verifyRequiredIndexes(db);
        assert.equal(indexStatus.ready, true);
        await require('../../config/identityReadiness').verifyIdentityReadiness();
        const finalInventory = await database.inspectTestDatabase(db);
        const finalCounts = Object.fromEntries(finalInventory.collections.map(({ name, count }) => [name, count]));
        for (const [name, expected] of Object.entries(expectedCounts)) {
            assert.equal(finalCounts[name] || 0, expected, `post-cleanup ${name} count returns to baseline`);
        }
        assert.equal(finalCounts.visitorvisits, 0, 'visitor collection and indexes remain, with no fixture documents');
        const finalCounters = await models.IdentifierCounter.find({ _id: { $in: ['payment', 'maintenance'] } }).sort('_id').select('_id sequence').lean();
        assert.deepEqual(finalCounters, baselineCounters);
        const finalMetadata = await db.collection('identitymigrationmetadata').find({}, { projection: { _id: 1, version: 1, state: 1 } }).toArray();
        assert.deepEqual(finalMetadata, baselineMetadata);
    });
});
