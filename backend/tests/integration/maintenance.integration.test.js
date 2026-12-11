'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');
const { todayInCampusTimeZone } = require('../../utils/campusDate');

const CASE_TIMEOUT_MS = 120_000;

test('real HTTP Maintenance creation, authorization, lifecycle, ownership, activity, and allocation integrity', { timeout: 480_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, db, request }) => {
        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const { IDENTIFIERS } = require('../../utils/identifiers');
        const studentIds = [];
        const actorIds = [];
        let room;

        const makeStudent = async (label) => {
            const key = database.uniqueTestIdentifier(`maintenance-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`);
            const student = await fixtures.create('Student', {
                name: `Maintenance ${label}`,
                registrationNumber: key,
                email: `${key}@integration.invalid`,
                phone: '03000000000',
                department: 'Integration Testing',
                roomNumber: null
            });
            studentIds.push(student._id);
            return student;
        };

        const makeActor = async (role, studentId) => {
            const linkedStudent = studentId ? await models.Student.findById(studentId).select('email').lean() : null;
            if (studentId && !linkedStudent) throw new Error('The linked Student fixture must exist before its User account is created.');
            const email = linkedStudent?.email || `${database.uniqueTestIdentifier(`maintenance-user-${role}`)}@integration.invalid`;
            const user = await fixtures.create('User', {
                name: `Maintenance ${role} actor`,
                email,
                passwordHash: await hashPassword('Maintenance-only-test-password-2026'),
                role,
                isActive: true,
                ...(studentId ? { studentId } : {})
            });
            actorIds.push(user._id);
            return { user, token: signToken({ id: String(user._id), role }) };
        };

        const studentA = await makeStudent('Owner A');
        const studentB = await makeStudent('Owner B');
        const admin = await makeActor('admin');
        const staff = await makeActor('staff');
        const linkedA = await makeActor('student', studentA._id);
        const linkedB = await makeActor('student', studentB._id);
        const unlinked = await makeActor('student');
        room = await fixtures.create('Room', {
            number: database.uniqueTestIdentifier('maintenance-room'),
            type: 'Double',
            floor: 1,
            capacity: 2,
            occupied: 0,
            unavailable: 0,
            status: 'Available',
            occupants: []
        });

        const trackOwnedWrites = async () => {
            const tickets = await models.MaintenanceTicket.find({
                $or: [
                    { room: room.number },
                    ...(studentIds.length ? [{ studentId: { $in: studentIds } }] : [])
                ]
            }).select('_id').lean();
            for (const ticket of tickets) fixtures.track('MaintenanceTicket', ticket._id);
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
        const payload = (label, overrides = {}) => ({
            room: room.number,
            issue: `Integration issue ${label} ${database.uniqueTestIdentifier('issue')}`,
            ...overrides
        });
        const createTicket = (body, actor) => call('/api/maintenance', {
            method: 'POST', token: actor?.token, body
        });
        const listTickets = (actor, query = '') => call(`/api/maintenance${query}`, { token: actor?.token });
        const updateTicket = (ticketId, body, actor) => call(`/api/maintenance/${encodeURIComponent(String(ticketId))}`, {
            method: 'PUT', token: actor?.token, body
        });
        const cancelTicket = (ticketId, actor) => call(`/api/maintenance/${encodeURIComponent(String(ticketId))}/cancel`, {
            method: 'PATCH', token: actor?.token
        });
        const getCounter = async (kind) => {
            const counter = await models.IdentifierCounter.findById(IDENTIFIERS[kind].counterId).lean();
            assert.ok(counter, `${kind} counter must exist after guarded database preparation.`);
            return counter;
        };
        const findActivity = async (actor, action, ticket) => {
            const activity = await models.Activity.findOne({
                actorId: actor.user._id,
                action,
                resourceType: 'maintenance',
                resourceId: String(ticket._id)
            }).lean();
            assert.ok(activity, `Expected ${action} activity for ${String(ticket._id)}.`);
            assert.equal(activity.actorRole, actor.user.role);
            return activity;
        };
        const countActivity = (actor, action) => models.Activity.countDocuments({ actorId: actor.user._id, action });

        let adminTicket;
        let staffTicket;
        let studentATicket;
        let studentBTicket;
        let resolvedStudentATicket;

        await t.test('Admin, Staff, and linked Students create canonical requests with valid defaults and validation', { timeout: CASE_TIMEOUT_MS }, async () => {
            const maintenanceBefore = (await getCounter('maintenance')).sequence;
            const paymentBefore = (await getCounter('payment')).sequence;
            const activityBefore = await models.Activity.countDocuments({ actorId: { $in: actorIds } });
            const ticketCountBefore = await models.MaintenanceTicket.countDocuments({ room: room.number });
            const expectedToday = todayInCampusTimeZone();

            const adminResponse = await createTicket(payload('admin', {
                priority: 'High', status: 'Resolved', date: '2024-02-29', notes: '  Admin note  ',
                ticketId: 'MR-client', studentId: studentB._id
            }), admin);
            assert.equal(adminResponse.status, 201, JSON.stringify(adminResponse.body));
            adminTicket = adminResponse.body.data;
            assert.match(adminTicket.ticketId, /^MR-\d+$/);
            assert.notEqual(adminTicket.ticketId, 'MR-client');
            assert.equal(adminTicket.priority, 'High');
            assert.equal(adminTicket.status, 'Open');
            assert.equal(adminTicket.date, '2024-02-29');
            assert.equal(adminTicket.notes, 'Admin note');
            assert.equal(adminTicket.studentId, undefined, 'Administrative requests do not accept client ownership links.');
            assert.ok(await models.MaintenanceTicket.findById(adminTicket._id).lean());
            await findActivity(admin, 'maintenance.create', adminTicket);

            const staffResponse = await createTicket(payload('staff', { priority: 'Low', studentId: studentA._id }), staff);
            assert.equal(staffResponse.status, 201, JSON.stringify(staffResponse.body));
            staffTicket = staffResponse.body.data;
            assert.match(staffTicket.ticketId, /^MR-\d+$/);
            assert.equal(staffTicket.priority, 'Low');
            assert.equal(staffTicket.status, 'Open');
            assert.equal(staffTicket.date, expectedToday, 'An omitted date defaults to the current Asia/Karachi calendar date.');
            assert.equal(staffTicket.studentId, undefined);
            await findActivity(staff, 'maintenance.create', staffTicket);

            const studentResponse = await createTicket(payload('student-a', {
                notes: 'Student supplied note',
                studentId: studentB._id,
                userId: String(admin.user._id),
                role: 'admin',
                isActive: false
            }), linkedA);
            assert.equal(studentResponse.status, 201, JSON.stringify(studentResponse.body));
            studentATicket = studentResponse.body.data;
            assert.match(studentATicket.ticketId, /^MR-\d+$/);
            assert.equal(studentATicket.priority, 'Medium');
            assert.equal(studentATicket.status, 'Open');
            assert.equal(String(studentATicket.studentId), String(studentA._id), 'Ownership is derived from the authenticated linked User.');
            await findActivity(linkedA, 'maintenance.create', studentATicket);

            const studentBResponse = await createTicket(payload('student-b'), linkedB);
            assert.equal(studentBResponse.status, 201, JSON.stringify(studentBResponse.body));
            studentBTicket = studentBResponse.body.data;
            assert.equal(studentBTicket.priority, 'Medium');
            assert.equal(studentBTicket.status, 'Open');
            assert.equal(String(studentBTicket.studentId), String(studentB._id));
            await findActivity(linkedB, 'maintenance.create', studentBTicket);

            const protectedBefore = await countActivity(linkedA, 'maintenance.create');
            const forgedPriority = await createTicket(payload('forged-priority', { priority: 'High' }), linkedA);
            const forgedStatus = await createTicket(payload('forged-status', { status: 'Resolved' }), linkedA);
            assert.equal(forgedPriority.status, 400);
            assert.equal(forgedStatus.status, 400);

            const missingRoom = await createTicket({ issue: 'Missing room field' }, staff);
            const missingIssue = await createTicket({ room: room.number }, staff);
            assert.equal(missingRoom.status, 400);
            assert.equal(missingIssue.status, 400);

            const invalidInputs = [
                { room: 123 }, { room: true }, { room: [] }, { room: {} }, { room: null }, { room: '   ' },
                { issue: 123 }, { issue: false }, { issue: [] }, { issue: {} }, { issue: null }, { issue: '   ' },
                { notes: 23 }, { notes: false }, { notes: [] }, { notes: {} }, { notes: null },
                { date: '' }, { date: null }, { date: false }, { date: 0 }, { date: [] }, { date: {} },
                { date: '2026-02-30' }, { date: '2023-02-29' }, { priority: 'Urgent' }, { priority: null }, { priority: 1 }
            ];
            for (const [index, overrides] of invalidInputs.entries()) {
                const rejected = await createTicket(payload(`invalid-${index}`, overrides), index % 2 === 0 ? admin : staff);
                assert.equal(rejected.status, 400, `Invalid request ${JSON.stringify(overrides)}`);
                assert.equal((await getCounter('maintenance')).sequence, maintenanceBefore + 4);
                assert.equal((await getCounter('payment')).sequence, paymentBefore);
                assert.equal(await models.MaintenanceTicket.countDocuments({ room: room.number }), ticketCountBefore + 4);
                assert.equal(await models.Activity.countDocuments({ actorId: { $in: actorIds } }), activityBefore + 4);
            }

            const ticketIds = [adminTicket.ticketId, staffTicket.ticketId, studentATicket.ticketId, studentBTicket.ticketId];
            assert.equal(new Set(ticketIds).size, ticketIds.length);
            assert.equal(await models.MaintenanceTicket.countDocuments({ room: room.number }), ticketCountBefore + 4);
            assert.equal((await getCounter('maintenance')).sequence, maintenanceBefore + 4,
                'Only the four successful requests advance the counter; deterministic validation precedes allocation.');
            assert.equal((await getCounter('payment')).sequence, paymentBefore);
            assert.equal(await countActivity(linkedA, 'maintenance.create'), protectedBefore,
                'Rejected Student priority/status requests do not create Activity entries.');
            assert.equal(await models.Activity.countDocuments({ actorId: { $in: actorIds } }), activityBefore + 4);
        });

        await t.test('authentication, role access, ownership filtering, and unlinked Student restrictions hold', { timeout: CASE_TIMEOUT_MS }, async () => {
            const maintenanceBefore = (await getCounter('maintenance')).sequence;
            const paymentBefore = (await getCounter('payment')).sequence;
            const activityBefore = await models.Activity.countDocuments({ actorId: { $in: actorIds } });
            const adminList = await listTickets(admin);
            const staffList = await listTickets(staff);
            const studentAList = await listTickets(linkedA, `?studentId=${studentB._id}`);
            const studentBList = await listTickets(linkedB, `?studentId=${studentA._id}`);
            const unlinkedList = await listTickets(unlinked, `?studentId=${studentA._id}`);
            const unauthenticatedList = await listTickets(null);

            assert.equal(adminList.status, 200);
            assert.equal(staffList.status, 200);
            assert.ok(adminList.body.data.some((ticket) => String(ticket._id) === String(adminTicket._id)));
            assert.ok(staffList.body.data.some((ticket) => String(ticket._id) === String(staffTicket._id)));
            assert.deepEqual(studentAList.body.data.map((ticket) => String(ticket._id)), [String(studentATicket._id)]);
            assert.deepEqual(studentBList.body.data.map((ticket) => String(ticket._id)), [String(studentBTicket._id)]);
            assert.deepEqual(unlinkedList.body.data, []);
            assert.equal(unauthenticatedList.status, 401);

            const unauthenticatedCreate = await createTicket(payload('unauthenticated'), null);
            const unlinkedCreate = await createTicket(payload('unlinked', { studentId: studentA._id }), unlinked);
            const malformedUpdate = await updateTicket('not-an-object-id', { room: room.number }, admin);
            const missingUpdate = await updateTicket(new mongoose.Types.ObjectId(), { status: 'Open' }, admin);
            const malformedCancel = await cancelTicket('not-an-object-id', linkedA);
            const missingCancel = await cancelTicket(new mongoose.Types.ObjectId(), linkedA);
            assert.equal(unauthenticatedCreate.status, 401);
            assert.equal(unlinkedCreate.status, 403);
            assert.equal(malformedUpdate.status, 400);
            assert.equal(missingUpdate.status, 404);
            assert.equal(malformedCancel.status, 400);
            assert.equal(missingCancel.status, 404);

            const crossStudentCancel = await cancelTicket(studentBTicket._id, linkedA);
            const unlinkedCancel = await cancelTicket(studentATicket._id, unlinked);
            const staffCancel = await cancelTicket(studentATicket._id, staff);
            const adminCancel = await cancelTicket(studentATicket._id, admin);
            const studentAdminUpdate = await updateTicket(studentBTicket._id, { status: 'Resolved', priority: 'High' }, linkedA);
            assert.equal(crossStudentCancel.status, 404);
            assert.equal(unlinkedCancel.status, 404);
            assert.equal(staffCancel.status, 403);
            assert.equal(adminCancel.status, 403);
            assert.equal(studentAdminUpdate.status, 403);

            const concurrentCancels = await Promise.all([
                cancelTicket(studentBTicket._id, linkedB),
                cancelTicket(studentBTicket._id, linkedB)
            ]);
            assert.deepEqual(concurrentCancels.map((response) => response.status).sort(), [200, 404]);
            assert.equal((await models.MaintenanceTicket.findById(studentBTicket._id).lean()).status, 'Cancelled');
            await findActivity(linkedB, 'maintenance.cancel', studentBTicket);
            assert.equal(await countActivity(linkedB, 'maintenance.cancel'), 1);

            assert.equal((await models.MaintenanceTicket.findById(studentATicket._id).lean()).status, 'Open');
            assert.equal((await models.MaintenanceTicket.findById(studentBTicket._id).lean()).status, 'Cancelled');
            assert.equal(await countActivity(linkedA, 'maintenance.cancel'), 0);
            assert.equal(await countActivity(linkedA, 'maintenance.update'), 0);
            assert.equal(await models.Activity.countDocuments({ actorId: { $in: actorIds } }), activityBefore + 1);
            assert.equal((await getCounter('maintenance')).sequence, maintenanceBefore);
            assert.equal((await getCounter('payment')).sequence, paymentBefore);
        });

        await t.test('Admin and Staff updates work; only the owning Student can cancel an Open request', { timeout: CASE_TIMEOUT_MS }, async () => {
            const paymentBefore = (await getCounter('payment')).sequence;
            const staffTicketBefore = await models.MaintenanceTicket.findById(staffTicket._id).lean();
            const adminUpdated = await updateTicket(staffTicket._id, {
                room: room.number,
                issue: 'Staff request updated by Admin',
                priority: 'High',
                status: 'In progress',
                notes: 'Assigned for inspection',
                ticketId: 'MR-forged',
                studentId: String(studentB._id),
                date: 'not-a-date'
            }, admin);
            assert.equal(adminUpdated.status, 200, JSON.stringify(adminUpdated.body));
            assert.equal(adminUpdated.body.data.priority, 'High');
            assert.equal(adminUpdated.body.data.status, 'In progress');
            assert.equal(adminUpdated.body.data.notes, 'Assigned for inspection');
            const staffTicketAfterUpdate = await models.MaintenanceTicket.findById(staffTicket._id).lean();
            assert.equal(staffTicketAfterUpdate.ticketId, staffTicketBefore.ticketId);
            assert.deepEqual(staffTicketAfterUpdate.studentId, staffTicketBefore.studentId);
            assert.equal(staffTicketAfterUpdate.date, staffTicketBefore.date);
            await findActivity(admin, 'maintenance.update', staffTicket);

            const staffUpdated = await updateTicket(adminTicket._id, {
                room: room.number,
                issue: 'Admin request updated by Staff',
                priority: 'Low',
                status: 'Resolved',
                notes: 'Repair completed'
            }, staff);
            assert.equal(staffUpdated.status, 200, JSON.stringify(staffUpdated.body));
            assert.equal(staffUpdated.body.data.priority, 'Low');
            assert.equal(staffUpdated.body.data.status, 'Resolved');
            assert.equal(staffUpdated.body.data.notes, 'Repair completed');
            await findActivity(staff, 'maintenance.update', adminTicket);

            const adminTicketBeforeInvalid = await models.MaintenanceTicket.findById(adminTicket._id).lean();
            const adminUpdateActivitiesBefore = await models.Activity.countDocuments({ actorId: admin.user._id, action: 'maintenance.update' });
            const invalidUpdates = [
                { room: 12 }, { room: '  ' }, { issue: [] }, { priority: 'Urgent' },
                { status: 'Not a status' }, { notes: null }
            ];
            for (const body of invalidUpdates) {
                const rejected = await updateTicket(adminTicket._id, body, admin);
                assert.equal(rejected.status, 400, `Invalid administrative update ${JSON.stringify(body)}`);
                assert.deepEqual(await models.MaintenanceTicket.findById(adminTicket._id).lean(), adminTicketBeforeInvalid);
            }
            assert.equal(await models.Activity.countDocuments({ actorId: admin.user._id, action: 'maintenance.update' }), adminUpdateActivitiesBefore);

            const partialBefore = await models.MaintenanceTicket.findById(staffTicket._id).lean();
            const partialUpdate = await updateTicket(staffTicket._id, { notes: 'Follow-up note' }, admin);
            assert.equal(partialUpdate.status, 200, JSON.stringify(partialUpdate.body));
            const partialAfter = await models.MaintenanceTicket.findById(staffTicket._id).lean();
            assert.equal(partialAfter.notes, 'Follow-up note');
            for (const field of ['ticketId', 'studentId', 'date', 'room', 'issue', 'priority', 'status']) {
                assert.deepEqual(partialAfter[field], partialBefore[field], `Omitted ${field} must remain unchanged.`);
            }

            const cancelActivityBefore = await countActivity(linkedA, 'maintenance.cancel');
            const cancelled = await cancelTicket(studentATicket._id, linkedA);
            assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
            assert.equal(cancelled.body.data.status, 'Cancelled');
            assert.equal((await models.MaintenanceTicket.findById(studentATicket._id).lean()).status, 'Cancelled');
            await findActivity(linkedA, 'maintenance.cancel', studentATicket);
            assert.equal(await countActivity(linkedA, 'maintenance.cancel'), cancelActivityBefore + 1);

            const maintenanceBeforeResolvedRequest = (await getCounter('maintenance')).sequence;
            const resolvedRequestResponse = await createTicket(payload('student-a-resolved'), linkedA);
            assert.equal(resolvedRequestResponse.status, 201, JSON.stringify(resolvedRequestResponse.body));
            resolvedStudentATicket = resolvedRequestResponse.body.data;
            assert.equal(String(resolvedStudentATicket.studentId), String(studentA._id));
            assert.equal((await getCounter('maintenance')).sequence, maintenanceBeforeResolvedRequest + 1);
            const adminResolved = await updateTicket(resolvedStudentATicket._id, {
                room: room.number,
                issue: resolvedStudentATicket.issue,
                priority: resolvedStudentATicket.priority,
                status: 'Resolved',
                notes: 'Closed by staff'
            }, admin);
            assert.equal(adminResolved.status, 200, JSON.stringify(adminResolved.body));
            await findActivity(admin, 'maintenance.update', resolvedStudentATicket);
            const resolvedCancel = await cancelTicket(resolvedStudentATicket._id, linkedA);
            assert.equal(resolvedCancel.status, 404);
            assert.equal((await models.MaintenanceTicket.findById(resolvedStudentATicket._id).lean()).status, 'Resolved');
            assert.equal(await countActivity(linkedA, 'maintenance.cancel'), cancelActivityBefore + 1);
            assert.equal((await getCounter('payment')).sequence, paymentBefore);
        });

        await t.test('bounded concurrent creations allocate unique shared MR IDs and isolate counter effects', { timeout: CASE_TIMEOUT_MS }, async () => {
            const paymentBefore = (await getCounter('payment')).sequence;
            const maintenanceBefore = (await getCounter('maintenance')).sequence;
            const concurrency = 3;
            const responses = await Promise.all(Array.from({ length: concurrency }, (_, index) => createTicket(
                payload(`concurrent-${index + 1}`, { priority: index === 0 ? 'High' : 'Medium' }),
                index % 2 === 0 ? admin : staff
            )));
            assert.ok(responses.every((response) => response.status === 201),
                `Expected all concurrent creates to succeed; statuses=${responses.map((response) => response.status).join(',')}`);
            const ticketIds = responses.map((response) => response.body.data.ticketId);
            assert.equal(new Set(ticketIds).size, concurrency);
            assert.ok(ticketIds.every((id) => /^MR-\d+$/.test(id)));
            const suffixes = ticketIds.map((id) => Number(id.slice(3))).sort((a, b) => a - b);
            assert.deepEqual(suffixes, Array.from({ length: concurrency }, (_, index) =>
                IDENTIFIERS.maintenance.offset + maintenanceBefore + index + 1
            ));

            const persisted = await models.MaintenanceTicket.find({ ticketId: { $in: ticketIds } }).lean();
            assert.equal(persisted.length, concurrency);
            assert.equal(new Set(persisted.map((ticket) => ticket.ticketId)).size, concurrency);
            assert.equal((await getCounter('maintenance')).sequence, maintenanceBefore + concurrency);
            assert.equal((await getCounter('payment')).sequence, paymentBefore);
            for (let index = 0; index < responses.length; index += 1) {
                const response = responses[index];
                const ticket = persisted.find((entry) => entry.ticketId === response.body.data.ticketId);
                assert.ok(ticket);
                assert.equal(String(ticket._id), String(response.body.data._id));
                const actor = index % 2 === 0 ? admin : staff;
                await findActivity(actor, 'maintenance.create', ticket);
            }
        });
    });
});
