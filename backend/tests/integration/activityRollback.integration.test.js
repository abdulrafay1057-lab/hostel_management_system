'use strict';

const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');
const { safeMessage } = require('./helpers/operationDiagnostics');

const PASSWORD = 'Activity-rollback-test-password-2026';
const CASE_TIMEOUT_MS = 90_000;

test('real HTTP Activity history, transactional rollback, and database integrity', { timeout: 900_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, db, request }) => {
        const { hashPassword, signToken } = require('../../utils/auth');
        const { hashRegistrationCode } = require('../../utils/registrationCode');
        const { IDENTIFIERS } = require('../../utils/identifiers');
        const ownedStudentIds = new Set();
        const ownedRoomNumbers = new Set();
        const ownedEmails = new Set();
        const ownedUserIds = new Set();
        const actorIds = new Set();
        const plaintextCodes = new Set();
        const issuedTokens = new Set();

        const trackOwnedWrites = async () => {
            const userClauses = [];
            if (ownedEmails.size) userClauses.push({ email: { $in: [...ownedEmails] } });
            if (ownedStudentIds.size) userClauses.push({ studentId: { $in: [...ownedStudentIds] } });
            if (userClauses.length) {
                const users = await models.User.find({ $or: userClauses }).select('_id').lean();
                for (const user of users) {
                    ownedUserIds.add(String(user._id));
                    actorIds.add(user._id);
                    fixtures.track('User', user._id);
                }
            }

            if (ownedStudentIds.size) {
                const studentIds = [...ownedStudentIds];
                const [records, payments] = await Promise.all([
                    models.CheckInRecord.find({ studentId: { $in: studentIds } }).select('_id').lean(),
                    models.Payment.find({ studentId: { $in: studentIds } }).select('_id').lean()
                ]);
                for (const record of records) fixtures.track('CheckInRecord', record._id);
                for (const payment of payments) fixtures.track('Payment', payment._id);

                const codes = await models.RegistrationCode.find({
                    studentId: { $in: studentIds },
                    ...(actorIds.size ? { createdBy: { $in: [...actorIds] } } : {})
                }).select('_id').lean();
                for (const code of codes) fixtures.track('RegistrationCode', code._id);
                const tickets = await models.MaintenanceTicket.find({ studentId: { $in: studentIds } }).select('_id').lean();
                for (const ticket of tickets) fixtures.track('MaintenanceTicket', ticket._id);
            }

            if (ownedRoomNumbers.size) {
                const tickets = await models.MaintenanceTicket.find({ room: { $in: [...ownedRoomNumbers] } }).select('_id').lean();
                for (const ticket of tickets) fixtures.track('MaintenanceTicket', ticket._id);
            }
            if (actorIds.size) {
                const activities = await models.Activity.find({ actorId: { $in: [...actorIds] } }).select('_id').lean();
                for (const activity of activities) fixtures.track('Activity', activity._id);
            }
        };

        const api = async (path, options = {}) => {
            try {
                return await request(path, options);
            } finally {
                await trackOwnedWrites();
            }
        };

        const makeStudent = async (label, overrides = {}) => {
            const email = overrides.email || `${database.uniqueTestIdentifier(`activity-${label}-email`)}@integration.invalid`;
            ownedEmails.add(email.toLowerCase());
            const student = await fixtures.create('Student', {
                name: `Activity ${label}`,
                registrationNumber: database.uniqueTestIdentifier(`activity-${label}-registration`),
                email,
                phone: '03000000000',
                department: 'Integration Testing',
                roomNumber: null,
                ...overrides,
                email
            });
            ownedStudentIds.add(student._id);
            return student;
        };

        const makeUser = async (role, label, student) => {
            const email = student?.email || `${database.uniqueTestIdentifier(`activity-${label}-user`)}@integration.invalid`;
            ownedEmails.add(email.toLowerCase());
            const user = await fixtures.create('User', {
                name: `Activity ${label}`,
                email,
                passwordHash: await hashPassword(PASSWORD),
                role,
                isActive: true,
                ...(student ? { studentId: student._id } : {})
            });
            ownedUserIds.add(String(user._id));
            actorIds.add(user._id);
            const token = signToken({ id: String(user._id), role });
            issuedTokens.add(token);
            return { user, token };
        };

        const makeRoom = async (label, { capacity = 2, unavailable = 0, student = null } = {}) => {
            const number = database.uniqueTestIdentifier(`activity-room-${label}`);
            ownedRoomNumbers.add(number);
            const occupied = student ? 1 : 0;
            const room = await fixtures.create('Room', {
                number,
                type: 'Double',
                floor: 1,
                capacity,
                occupied,
                unavailable,
                occupants: student ? [student.name] : [],
                status: occupied + unavailable >= capacity
                    ? 'Full'
                    : occupied === 0 && unavailable > 0 && unavailable < capacity ? 'Maintenance' : 'Available'
            });
            return room;
        };

        const assertActivity = async (action, actor, resourceType, resourceId) => {
            const item = await models.Activity.findOne({
                actorId: actor.user._id,
                action,
                resourceType,
                resourceId: String(resourceId)
            }).lean();
            assert.ok(item, `Expected Activity ${action} for ${resourceType} ${String(resourceId)}.`);
            assert.equal(String(item.actorId), String(actor.user._id));
            assert.equal(item.actorName, actor.user.name);
            assert.equal(item.actorRole, actor.user.role);
            assert.ok(item.createdAt instanceof Date);
            return item;
        };

        const getCounter = async (kind) => {
            const counter = await models.IdentifierCounter.findById(IDENTIFIERS[kind].counterId).lean();
            assert.ok(counter, `The ${kind} counter must exist in the guarded test database.`);
            return counter.sequence;
        };
        const counters = async () => ({ payment: await getCounter('payment'), maintenance: await getCounter('maintenance') });
        const countersAtStart = await counters();
        const admin = await makeUser('admin', 'admin');
        const staff = await makeUser('staff', 'staff');
        const studentActorRecord = await makeStudent('activity-reader');
        const studentActor = await makeUser('student', 'activity-reader', studentActorRecord);

        const withActivityCreateWrapper = async (wrapper, work) => {
            const original = models.Activity.create;
            models.Activity.create = function wrappedActivityCreate(...args) {
                return wrapper.call(this, original, args);
            };
            try {
                return await work();
            } finally {
                models.Activity.create = original;
            }
        };

        const safeDiagnosticError = (error) => ({
            name: String(error?.name || 'Error').slice(0, 80),
            ...(error?.code === undefined ? {} : { code: String(error.code).slice(0, 40) }),
            ...(error?.codeName === undefined ? {} : { codeName: String(error.codeName).slice(0, 80) }),
            message: safeMessage(error)
        });
        const diagnosticText = (operation, diagnostic, response, rollback = {}) => JSON.stringify({
            operation,
            ...diagnostic,
            wrapperRestored: diagnostic.wrapperRestored,
            safeHttpStatus: response?.status ?? null,
            rollback
        });

        let registeredStudent;
        let registeredUser;
        let emailSyncStudent;
        let emailSyncUser;
        let operationsStudent;
        let sourceRoom;
        let destinationRoom;
        let successfulCheckIn;
        let successfulCheckOut;
        let damageStudent;
        let damageRoom;
        let damageTicketId;
        let cancellationStudent;
        let cancellationUser;
        let cancellationTicket;
        let deletedStudent;
        let deletedStudentUser;
        let deletedStudentRoom;
        let bestEffortPayment;
        let bestEffortMaintenance;
        let bestEffortCode;
        let bestEffortStaff;

        await t.test('registration code consumption rolls back after a real transactional write and remains redeemable', { timeout: CASE_TIMEOUT_MS }, async () => {
            registeredStudent = await makeStudent('registration-rollback');
            const identityBefore = await models.Student.findById(registeredStudent._id).lean();
            const paymentBefore = await getCounter('payment');
            const maintenanceBefore = await getCounter('maintenance');

            const issued = await api(`/api/auth/registration-codes/${registeredStudent._id}`, {
                method: 'POST', token: admin.token
            });
            assert.equal(issued.status, 201, JSON.stringify(issued.body));
            const code = issued.body.registrationCode;
            plaintextCodes.add(code);
            const codeRecord = await models.RegistrationCode.findOne({ studentId: registeredStudent._id, createdBy: admin.user._id }).select('+codeHash').lean();
            assert.ok(codeRecord);
            fixtures.track('RegistrationCode', codeRecord._id);
            assert.equal(codeRecord.codeHash, hashRegistrationCode(code));
            assert.equal(codeRecord.consumedAt, null);

            const registrationActivitiesBefore = await models.Activity.countDocuments({ action: 'account.register' });
            let observedConsumedAndCreated = false;
            const failed = await withActivityCreateWrapper(async function (original, args) {
                const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
                const entry = entries[0];
                if (entry?.action === 'account.register' && String(entry.resourceId) !== '') {
                    const session = args[1]?.session;
                    assert.ok(session, 'Registration Activity must use the registration transaction.');
                    const consumedInTransaction = await models.RegistrationCode.findById(codeRecord._id).session(session).lean();
                    const userInTransaction = await models.User.findOne({ email: registeredStudent.email }).session(session).lean();
                    assert.ok(consumedInTransaction?.consumedAt instanceof Date, 'Code consumption must execute before Activity creation.');
                    assert.ok(userInTransaction, 'User creation must execute before the controlled Activity failure.');
                    assert.equal(String(entry.actorId), String(userInTransaction._id));
                    assert.equal(String(entry.resourceId), String(userInTransaction._id));
                    observedConsumedAndCreated = true;
                    throw new Error('controlled failure after registration account creation');
                }
                return original.apply(this, args);
            }, () => api('/api/auth/register', {
                    method: 'POST', body: { registrationCode: code, email: registeredStudent.email, password: PASSWORD }
            }));

            assert.equal(observedConsumedAndCreated, true);
            assert.equal(failed.status, 500);
            assert.equal(JSON.stringify(failed.body).includes('controlled failure'), false);
            const persistedCode = await models.RegistrationCode.findById(codeRecord._id).lean();
            assert.equal(persistedCode.consumedAt, null, 'The real transaction must roll back code consumption.');
            assert.equal(await models.User.countDocuments({ email: registeredStudent.email }), 0);
            assert.equal(await models.User.countDocuments({ studentId: registeredStudent._id }), 0);
            assert.deepEqual(await models.Student.findById(registeredStudent._id).lean(), identityBefore);
            assert.equal(await models.Activity.countDocuments({ action: 'account.register' }), registrationActivitiesBefore);
            assert.equal(await getCounter('payment'), paymentBefore);
            assert.equal(await getCounter('maintenance'), maintenanceBefore);

            const retry = await api('/api/auth/register', {
                method: 'POST', body: { registrationCode: code, email: registeredStudent.email, password: PASSWORD }
            });
            assert.equal(retry.status, 201, JSON.stringify(retry.body));
            registeredUser = await models.User.findById(retry.body.user._id).lean();
            assert.ok(registeredUser);
            issuedTokens.add(retry.body.token);
            ownedUserIds.add(String(registeredUser._id));
            actorIds.add(registeredUser._id);
            fixtures.track('User', registeredUser._id);
            assert.equal(String(registeredUser.studentId), String(registeredStudent._id));
            assert.ok((await models.RegistrationCode.findById(codeRecord._id).lean()).consumedAt instanceof Date);
            await assertActivity('account.register', { user: registeredUser }, 'user', registeredUser._id);
            assert.equal(await models.Activity.countDocuments({ action: 'account.register', actorId: registeredUser._id }), 1);
        });

        await t.test('Student email and linked User updates both roll back after real mutations when required Activity fails', { timeout: CASE_TIMEOUT_MS }, async () => {
            emailSyncStudent = await makeStudent('email-sync-rollback');
            emailSyncUser = await makeUser('student', 'email-sync-rollback', emailSyncStudent);
            const beforeStudent = await models.Student.findById(emailSyncStudent._id).lean();
            const beforeUser = await models.User.findById(emailSyncUser.user._id).lean();
            const nextEmail = `${database.uniqueTestIdentifier('email-sync-next')}@integration.invalid`;
            ownedEmails.add(nextEmail);
            let observedBothMutations = false;

            const response = await withActivityCreateWrapper(async function (original, args) {
                const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
                const entry = entries[0];
                if (entry?.action === 'student.contact.update' && String(entry.actorId) === String(emailSyncUser.user._id)) {
                    const session = args[1]?.session;
                    assert.ok(session, 'Student contact update Activity must use the transaction session.');
                    const studentInTransaction = await models.Student.findById(emailSyncStudent._id).session(session).lean();
                    const userInTransaction = await models.User.findById(emailSyncUser.user._id).session(session).lean();
                    assert.equal(studentInTransaction.email, nextEmail);
                    assert.equal(userInTransaction.email, nextEmail);
                    observedBothMutations = true;
                    throw new Error('controlled Student/User Activity failure');
                }
                return original.apply(this, args);
            }, () => api(`/api/students/${emailSyncStudent._id}`, {
                method: 'PUT', token: emailSyncUser.token, body: { email: nextEmail }
            }));

            assert.equal(observedBothMutations, true);
            assert.equal(response.status, 500);
            assert.equal(JSON.stringify(response.body).includes('controlled Student/User'), false);
            assert.deepEqual(await models.Student.findById(emailSyncStudent._id).lean(), beforeStudent);
            assert.deepEqual(await models.User.findById(emailSyncUser.user._id).lean(), beforeUser);
            assert.equal(await models.Activity.countDocuments({ actorId: emailSyncUser.user._id, action: 'student.contact.update' }), 0);
        });

        await t.test('Room assignment and Check-in commit their Activity; failed Checkout rolls back a real Room release and Student update', { timeout: CASE_TIMEOUT_MS }, async () => {
            operationsStudent = await makeStudent('checkout-rollback');
            sourceRoom = await makeRoom('checkout-source', { capacity: 2 });
            destinationRoom = await makeRoom('checkout-destination', { capacity: 3, unavailable: 1 });

            const assigned = await api(`/api/rooms/${encodeURIComponent(sourceRoom.number)}/assign`, {
                method: 'POST', token: admin.token, body: { studentId: String(operationsStudent._id) }
            });
            assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
            assert.equal((await models.Student.findById(operationsStudent._id)).roomNumber, sourceRoom.number);
            let persistedSource = await models.Room.findById(sourceRoom._id).lean();
            assert.equal(persistedSource.occupied, 1);
            assert.deepEqual(persistedSource.occupants, [operationsStudent.name]);
            await assertActivity('room.student_assign', admin, 'room', sourceRoom._id);

            const checkin = await api('/api/checkin/in', {
                method: 'POST', token: staff.token,
                body: {
                    studentId: String(operationsStudent._id), date: '2026-12-05',
                    idDocument: 'University ID', roomNumber: destinationRoom.number,
                    // The fixture reserves Bed A as Maintenance when unavailable=1.
                    bed: 'Bed B', notes: 'Activity rollback fixture'
                }
            });
            assert.equal(checkin.status, 201, JSON.stringify(checkin.body));
            successfulCheckIn = checkin.body.data;
            fixtures.track('CheckInRecord', successfulCheckIn._id);
            assert.equal((await models.Student.findById(operationsStudent._id)).roomNumber, destinationRoom.number);
            assert.equal((await models.Room.findById(sourceRoom._id)).occupied, 0);
            const persistedDestination = await models.Room.findById(destinationRoom._id).lean();
            assert.equal(persistedDestination.occupied, 1);
            assert.equal(persistedDestination.unavailable, 1);
            assert.deepEqual(persistedDestination.occupants, [operationsStudent.name]);
            await assertActivity('checkin.create', staff, 'checkin', successfulCheckIn._id);

            const studentBefore = await models.Student.findById(operationsStudent._id).lean();
            const roomBefore = await models.Room.findById(destinationRoom._id).lean();
            const checkoutsBefore = await models.CheckInRecord.countDocuments({ studentId: operationsStudent._id, type: 'checkout' });
            const releaseActivityBefore = await models.Activity.countDocuments({
                actorId: admin.user._id, action: 'room.student_release', resourceId: String(destinationRoom._id)
            });
            const checkoutActivityBefore = await models.Activity.countDocuments({
                actorId: admin.user._id, action: 'checkout.create', resourceId: { $exists: true }
            });
            let observedRoomAndStudentWrites = false;
            const originalCreate = models.CheckInRecord.create;
            models.CheckInRecord.create = async function failAfterCheckoutRelease(documents, options, ...rest) {
                const candidate = Array.isArray(documents) ? documents[0] : documents;
                if (candidate?.type === 'checkout' && String(candidate.studentId) === String(operationsStudent._id)) {
                    const session = options?.session;
                    assert.ok(session);
                    const studentInTransaction = await models.Student.findById(operationsStudent._id).session(session).lean();
                    const roomInTransaction = await models.Room.findById(destinationRoom._id).session(session).lean();
                    const releaseEvent = await models.Activity.findOne({
                        actorId: admin.user._id,
                        action: 'room.student_release',
                        resourceId: String(destinationRoom._id)
                    }).session(session).lean();
                    assert.equal(studentInTransaction.roomNumber, null);
                    assert.equal(roomInTransaction.occupied, 0);
                    assert.equal(roomInTransaction.unavailable, roomBefore.unavailable);
                    assert.deepEqual(roomInTransaction.occupants, []);
                    assert.equal(roomInTransaction.status, 'Maintenance');
                    assert.ok(releaseEvent, 'The required Room Activity write must also be visible within the transaction.');
                    observedRoomAndStudentWrites = true;
                    throw new Error('controlled failure after checkout room release');
                }
                return originalCreate.call(this, documents, options, ...rest);
            };
            let failedCheckout;
            try {
                failedCheckout = await api('/api/checkin/out', {
                    method: 'POST', token: admin.token,
                    body: { studentId: String(operationsStudent._id), date: '2026-12-05', keysReturned: true, condition: 'None' }
                });
            } finally {
                models.CheckInRecord.create = originalCreate;
            }

            assert.equal(observedRoomAndStudentWrites, true);
            assert.equal(failedCheckout.status, 500);
            assert.equal(JSON.stringify(failedCheckout.body).includes('controlled failure'), false);
            assert.deepEqual(await models.Student.findById(operationsStudent._id).lean(), studentBefore);
            assert.deepEqual(await models.Room.findById(destinationRoom._id).lean(), roomBefore);
            assert.equal(await models.CheckInRecord.countDocuments({ studentId: operationsStudent._id, type: 'checkout' }), checkoutsBefore);
            assert.equal(await models.Activity.countDocuments({
                actorId: admin.user._id, action: 'room.student_release', resourceId: String(destinationRoom._id)
            }), releaseActivityBefore);
            assert.equal(await models.Activity.countDocuments({ actorId: admin.user._id, action: 'checkout.create' }), checkoutActivityBefore);

            const retry = await api('/api/checkin/out', {
                method: 'POST', token: admin.token,
                body: { studentId: String(operationsStudent._id), date: '2026-12-05', keysReturned: true, condition: 'None' }
            });
            assert.equal(retry.status, 201, JSON.stringify(retry.body));
            successfulCheckOut = retry.body.data;
            fixtures.track('CheckInRecord', successfulCheckOut._id);
            assert.equal((await models.Student.findById(operationsStudent._id)).roomNumber, null);
            assert.equal((await models.Room.findById(destinationRoom._id)).occupied, 0);
            assert.deepEqual((await models.Room.findById(destinationRoom._id)).occupants, []);
            await assertActivity('checkout.create', admin, 'checkin', successfulCheckOut._id);
        });

        await t.test('Damage Checkout rollback includes the actual ticket insert and maintenance counter allocation', { timeout: CASE_TIMEOUT_MS }, async () => {
            damageStudent = await makeStudent('damage-checkout-rollback');
            damageRoom = await makeRoom('damage-checkout-room', { capacity: 2, unavailable: 1 });
            const assigned = await api(`/api/rooms/${encodeURIComponent(damageRoom.number)}/assign`, {
                method: 'POST', token: admin.token, body: { studentId: String(damageStudent._id) }
            });
            assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
            const studentBefore = await models.Student.findById(damageStudent._id).lean();
            const roomBefore = await models.Room.findById(damageRoom._id).lean();
            const checkoutsBefore = await models.CheckInRecord.countDocuments({ studentId: damageStudent._id, type: 'checkout' });
            const paymentBefore = await getCounter('payment');
            const maintenanceBefore = await getCounter('maintenance');
            damageTicketId = `${IDENTIFIERS.maintenance.prefix}${IDENTIFIERS.maintenance.offset + maintenanceBefore + 1}`;
            const actorActivitiesBefore = await models.Activity.countDocuments({ actorId: admin.user._id });
            let observedAllocatedTicketAndMutations = false;
            const diagnostic = {
                wrapperInvoked: 0, actionAndIdentityMatched: false, sessionExtracted: false,
                sessionActive: false, observationStarted: false, phase: 'not-invoked',
                observations: {
                    studentRoomAssignment: false, roomOccupancyAndStatus: false,
                    checkoutHistory: false, maintenanceCounter: false,
                    damageTicket: false, priorRoomActivity: false
                }, activityInvocations: [], allExpectedMutationsObserved: false, controlledFailureInjected: false,
                wrapperRestored: false, error: null
            };
            const activityCreateBefore = models.Activity.create;
            let response;
            try {
                response = await withActivityCreateWrapper(async function (original, args) {
                    diagnostic.wrapperInvoked += 1;
                    const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
                    const entry = entries[0];
                    const matches = entry?.action === 'maintenance.create_from_checkout'
                        && String(entry.actorId) === String(admin.user._id)
                        && entry.resourceType === 'maintenance'
                        && String(entry.resourceId) === damageTicketId;
                    const invocation = {
                        action: typeof entry?.action === 'string' ? entry.action.slice(0, 80) : null,
                        resourceType: typeof entry?.resourceType === 'string' ? entry.resourceType.slice(0, 80) : null,
                        predicateMatched: matches,
                        sessionOptionsPresent: Boolean(args[1]?.session),
                        originalForwardAttempted: false,
                        forwardingOutcome: 'not-attempted'
                    };
                    diagnostic.activityInvocations.push(invocation);
                    if (!matches) {
                        invocation.originalForwardAttempted = true;
                        try {
                            const forwarded = original.apply(this, args);
                            const value = await forwarded;
                            invocation.forwardingOutcome = 'resolved';
                            return value;
                        } catch (error) {
                            invocation.forwardingOutcome = 'rejected';
                            invocation.forwardingError = safeDiagnosticError(error);
                            throw error;
                        }
                    }

                    diagnostic.actionAndIdentityMatched = true;
                    const session = args[1]?.session;
                    diagnostic.sessionExtracted = Boolean(session);
                    diagnostic.sessionActive = Boolean(session?.inTransaction?.());
                    diagnostic.phase = 'session-checked';
                    try {
                        assert.ok(session, 'Damage checkout Activity must use the checkout transaction session.');
                        assert.equal(diagnostic.sessionActive, true, 'The extracted Activity session must be active.');
                        diagnostic.observationStarted = true;
                        diagnostic.phase = 'student-room-read';
                        const studentInTransaction = await models.Student.findById(damageStudent._id).session(session).lean();
                        assert.equal(studentInTransaction.roomNumber, null);
                        diagnostic.observations.studentRoomAssignment = true;

                        diagnostic.phase = 'room-state-read';
                        const roomInTransaction = await models.Room.findById(damageRoom._id).session(session).lean();
                        assert.equal(roomInTransaction.occupied, 0);
                        assert.equal(roomInTransaction.unavailable, roomBefore.unavailable);
                        assert.deepEqual(roomInTransaction.occupants, []);
                        assert.equal(roomInTransaction.status, 'Maintenance');
                        diagnostic.observations.roomOccupancyAndStatus = true;

                        diagnostic.phase = 'checkout-history-read';
                        const checkoutInTransaction = await models.CheckInRecord.findOne({
                            studentId: damageStudent._id, type: 'checkout'
                        }).session(session).lean();
                        assert.ok(checkoutInTransaction, 'The checkout history insert must complete before the injected failure.');
                        diagnostic.observations.checkoutHistory = true;

                        diagnostic.phase = 'maintenance-counter-read';
                        const counterInTransaction = await models.IdentifierCounter.findById(IDENTIFIERS.maintenance.counterId).session(session).lean();
                        assert.equal(counterInTransaction.sequence, maintenanceBefore + 1);
                        diagnostic.observations.maintenanceCounter = true;

                        diagnostic.phase = 'damage-ticket-read';
                        const ticketInTransaction = await models.MaintenanceTicket.findOne({ ticketId: damageTicketId }).session(session).lean();
                        assert.ok(ticketInTransaction, 'The MaintenanceTicket insert must complete before the injected failure.');
                        assert.equal(ticketInTransaction.priority, 'High');
                        diagnostic.observations.damageTicket = true;

                        diagnostic.phase = 'prior-room-activity-read';
                        const releaseEvent = await models.Activity.findOne({
                            actorId: admin.user._id, action: 'room.student_release', resourceId: String(damageRoom._id)
                        }).session(session).lean();
                        assert.ok(releaseEvent, 'The earlier Room Activity write must be visible within this transaction.');
                        diagnostic.observations.priorRoomActivity = true;

                        observedAllocatedTicketAndMutations = true;
                        diagnostic.allExpectedMutationsObserved = true;
                        diagnostic.phase = 'all-in-session-observations-complete';
                    } catch (error) {
                        diagnostic.error = safeDiagnosticError(error);
                        throw error;
                    }

                    diagnostic.controlledFailureInjected = true;
                    diagnostic.phase = 'controlled-failure-injected';
                    throw new Error('controlled damage-checkout Activity failure');
                }, () => api('/api/checkin/out', {
                    method: 'POST', token: admin.token,
                    body: {
                        studentId: String(damageStudent._id), date: '2026-12-05', keysReturned: true,
                        condition: 'Damage to report', notes: 'Integration-only damage fixture'
                    }
                }));
            } finally {
                diagnostic.wrapperRestored = models.Activity.create === activityCreateBefore;
            }

            diagnostic.safeHttpStatus = response?.status ?? null;
            const persistedStudent = await models.Student.findById(damageStudent._id).lean();
            const persistedRoom = await models.Room.findById(damageRoom._id).lean();
            const persistedCheckoutCount = await models.CheckInRecord.countDocuments({ studentId: damageStudent._id, type: 'checkout' });
            const persistedTicketCount = await models.MaintenanceTicket.countDocuments({ ticketId: damageTicketId });
            const persistedMaintenanceCounter = await models.IdentifierCounter.findById(IDENTIFIERS.maintenance.counterId).then((item) => item.sequence);
            const persistedPaymentCounter = await getCounter('payment');
            const persistedActivityCount = await models.Activity.countDocuments({ actorId: admin.user._id });
            const rollback = {
                studentRestored: JSON.stringify(persistedStudent) === JSON.stringify(studentBefore),
                roomRestored: JSON.stringify(persistedRoom) === JSON.stringify(roomBefore),
                checkoutHistoryRestored: persistedCheckoutCount === checkoutsBefore,
                damageTicketAbsent: persistedTicketCount === 0,
                maintenanceCounterRestored: persistedMaintenanceCounter === maintenanceBefore,
                paymentCounterPreserved: persistedPaymentCounter === paymentBefore,
                activityCountRestored: persistedActivityCount === actorActivitiesBefore
            };
            const details = diagnosticText('damage-checkout rollback', diagnostic, response, rollback);
            assert.deepEqual(persistedStudent, studentBefore, details);
            assert.deepEqual(persistedRoom, roomBefore, details);
            assert.equal(persistedCheckoutCount, checkoutsBefore, details);
            assert.equal(persistedTicketCount, 0, details);
            assert.equal(persistedMaintenanceCounter, maintenanceBefore, details);
            assert.equal(persistedPaymentCounter, paymentBefore, details);
            assert.equal(persistedActivityCount, actorActivitiesBefore, details);
            const releaseForwarding = diagnostic.activityInvocations.find((item) => item.action === 'room.student_release');
            assert.ok(releaseForwarding, details);
            assert.equal(releaseForwarding.resourceType, 'room', details);
            assert.equal(releaseForwarding.predicateMatched, false, details);
            assert.equal(releaseForwarding.sessionOptionsPresent, true, details);
            assert.equal(releaseForwarding.originalForwardAttempted, true, details);
            assert.equal(releaseForwarding.forwardingOutcome, 'resolved', details);
            assert.equal(observedAllocatedTicketAndMutations, true, details);
            assert.equal(diagnostic.controlledFailureInjected, true, details);
            assert.equal(diagnostic.wrapperRestored, true, details);
            assert.equal(response.status, 500, details);
            assert.equal(JSON.stringify(response.body).includes('controlled damage-checkout'), false, details);
        });

        await t.test('Maintenance cancellation rolls back after the real status change when required Activity fails', { timeout: CASE_TIMEOUT_MS }, async () => {
            cancellationStudent = await makeStudent('maintenance-cancel-rollback');
            cancellationUser = await makeUser('student', 'maintenance-cancel-rollback', cancellationStudent);
            cancellationTicket = await fixtures.create('MaintenanceTicket', {
                ticketId: `MR-${database.uniqueTestIdentifier('cancel-rollback')}`,
                room: 'Cancellation test area',
                studentId: cancellationStudent._id,
                issue: 'Activity rollback cancellation fixture',
                priority: 'Medium',
                date: '2026-12-05',
                status: 'Open',
                notes: 'Keep these fields unchanged'
            });
            const ticketBefore = await models.MaintenanceTicket.findById(cancellationTicket._id).lean();
            const counterBefore = await counters();
            let observedCancelledState = false;

            const response = await withActivityCreateWrapper(async function (original, args) {
                const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
                const entry = entries[0];
                if (entry?.action === 'maintenance.cancel' && String(entry.actorId) === String(cancellationUser.user._id)) {
                    const session = args[1]?.session;
                    assert.ok(session, 'Cancellation Activity must participate in the transaction.');
                    const ticketInTransaction = await models.MaintenanceTicket.findById(cancellationTicket._id).session(session).lean();
                    assert.equal(ticketInTransaction.status, 'Cancelled', 'The actual status update must precede the injected Activity failure.');
                    assert.equal(String(ticketInTransaction.studentId), String(cancellationStudent._id));
                    assert.equal(ticketInTransaction.ticketId, ticketBefore.ticketId);
                    observedCancelledState = true;
                    throw new Error('controlled maintenance Activity failure');
                }
                return original.apply(this, args);
            }, () => api(`/api/maintenance/${cancellationTicket._id}/cancel`, {
                method: 'PATCH', token: cancellationUser.token
            }));

            assert.equal(observedCancelledState, true);
            assert.equal(response.status, 500);
            assert.equal(JSON.stringify(response.body).includes('controlled maintenance'), false);
            assert.deepEqual(await models.MaintenanceTicket.findById(cancellationTicket._id).lean(), ticketBefore);
            assert.equal(await models.Activity.countDocuments({
                actorId: cancellationUser.user._id, action: 'maintenance.cancel', resourceId: String(cancellationTicket._id)
            }), 0);
            assert.deepEqual(await counters(), counterBefore);

            const retry = await api(`/api/maintenance/${cancellationTicket._id}/cancel`, {
                method: 'PATCH', token: cancellationUser.token
            });
            assert.equal(retry.status, 200, JSON.stringify(retry.body));
            assert.equal((await models.MaintenanceTicket.findById(cancellationTicket._id)).status, 'Cancelled');
            await assertActivity('maintenance.cancel', cancellationUser, 'maintenance', cancellationTicket._id);
            assert.deepEqual(await counters(), counterBefore);
        });

        await t.test('Student archival rolls back Room release, User disable/unlink, archival, and Activity together', { timeout: CASE_TIMEOUT_MS }, async () => {
            deletedStudent = await makeStudent('delete-rollback', { roomNumber: null });
            deletedStudentRoom = await makeRoom('delete-rollback-room', { capacity: 1, student: deletedStudent });
            deletedStudent.roomNumber = deletedStudentRoom.number;
            await deletedStudent.save();
            deletedStudentUser = await makeUser('student', 'delete-rollback', deletedStudent);
            const studentBefore = await models.Student.findById(deletedStudent._id).lean();
            const roomBefore = await models.Room.findById(deletedStudentRoom._id).lean();
            const userBefore = await models.User.findById(deletedStudentUser.user._id).lean();
            const counterBefore = await counters();
            let observedDeleteMutations = false;
            const diagnostic = {
                activityInvocations: [],
                wrapperInvoked: 0, actionAndIdentityMatched: false, sessionExtracted: false,
                sessionActive: false, phase: 'not-invoked', roomReleaseObserved: false,
                userDisableObserved: false, userUnlinkObserved: false, studentDeletionObserved: false,
                releaseActivityObserved: false, allInSessionAssertionsCompleted: false,
                controlledFailureInjected: false, wrapperRestored: false,
                userStudentIdRepresentation: 'not-observed', error: null
            };
            const activityCreateBefore = models.Activity.create;
            let response;
            try {
                response = await withActivityCreateWrapper(async function (original, args) {
                    diagnostic.wrapperInvoked += 1;
                    const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
                    const entry = entries[0];
                    const matches = entry?.action === 'student.archive'
                        && String(entry.actorId) === String(admin.user._id)
                        && entry.resourceType === 'student'
                        && String(entry.resourceId) === String(deletedStudent._id);
                    const invocation = {
                        action: typeof entry?.action === 'string' ? entry.action.slice(0, 80) : null,
                        resourceType: typeof entry?.resourceType === 'string' ? entry.resourceType.slice(0, 80) : null,
                        predicateMatched: matches,
                        sessionOptionsPresent: Boolean(args[1]?.session),
                        originalForwardAttempted: false,
                        forwardingOutcome: 'not-attempted'
                    };
                    diagnostic.activityInvocations.push(invocation);
                    if (!matches) {
                        invocation.originalForwardAttempted = true;
                        try {
                            const forwarded = original.apply(this, args);
                            const value = await forwarded;
                            invocation.forwardingOutcome = 'resolved';
                            return value;
                        } catch (error) {
                            invocation.forwardingOutcome = 'rejected';
                            invocation.forwardingError = safeDiagnosticError(error);
                            throw error;
                        }
                    }

                    diagnostic.actionAndIdentityMatched = true;
                    const session = args[1]?.session;
                    diagnostic.sessionExtracted = Boolean(session);
                    diagnostic.sessionActive = Boolean(session?.inTransaction?.());
                    diagnostic.phase = 'session-checked';
                    try {
                        assert.ok(session, 'Student deletion Activity must use the deletion transaction session.');
                        assert.equal(diagnostic.sessionActive, true, 'The extracted Activity session must be active.');

                        diagnostic.phase = 'room-release-read';
                        const roomInTransaction = await models.Room.findById(deletedStudentRoom._id).session(session).lean();
                        assert.ok(roomInTransaction);
                        assert.equal(roomInTransaction.occupied, 0);
                        assert.deepEqual(roomInTransaction.occupants, []);
                        assert.equal(roomInTransaction.status, 'Available');
                        diagnostic.roomReleaseObserved = true;

                        diagnostic.phase = 'user-disable-unlink-read';
                        const userInTransaction = await models.User.findById(deletedStudentUser.user._id).session(session).lean();
                        assert.ok(userInTransaction);
                        assert.equal(userInTransaction.isActive, false);
                        diagnostic.userDisableObserved = true;
                        const hasStudentId = Object.hasOwn(userInTransaction, 'studentId');
                        diagnostic.userStudentIdRepresentation = !hasStudentId ? 'absent'
                            : userInTransaction.studentId === null ? 'null'
                                : typeof userInTransaction.studentId === 'string' ? 'string' : 'object-id-or-other';
                        assert.equal(userInTransaction.studentId, undefined, 'The $unset Student link should be absent, not null or populated.');
                        diagnostic.userUnlinkObserved = true;

                        diagnostic.phase = 'student-archive-read';
                        const studentInTransaction = await models.Student.findById(deletedStudent._id).session(session).lean();
                        assert.ok(studentInTransaction, 'The Student archive must preserve the Student document.');
                        assert.equal(studentInTransaction.isArchived, true);
                        assert.ok(studentInTransaction.archivedAt instanceof Date);
                        diagnostic.studentDeletionObserved = true;

                        diagnostic.phase = 'room-release-activity-read';
                        const releaseEvent = await models.Activity.findOne({
                            action: 'room.student_release', resourceId: String(deletedStudentRoom._id)
                        }).session(session).lean();
                        assert.ok(releaseEvent, 'Room release Activity must be visible in the deletion transaction.');
                        diagnostic.releaseActivityObserved = true;

                        observedDeleteMutations = true;
                        diagnostic.allInSessionAssertionsCompleted = true;
                        diagnostic.phase = 'all-in-session-observations-complete';
                    } catch (error) {
                        diagnostic.error = safeDiagnosticError(error);
                        throw error;
                    }

                    diagnostic.controlledFailureInjected = true;
                    diagnostic.phase = 'controlled-failure-injected';
                    throw new Error('controlled Student archival Activity failure');
                }, () => api(`/api/students/${deletedStudent._id}`, { method: 'DELETE', token: admin.token }));
            } finally {
                diagnostic.wrapperRestored = models.Activity.create === activityCreateBefore;
            }

            diagnostic.safeHttpStatus = response?.status ?? null;
            const persistedStudent = await models.Student.findById(deletedStudent._id).lean();
            const persistedRoom = await models.Room.findById(deletedStudentRoom._id).lean();
            const persistedUser = await models.User.findById(deletedStudentUser.user._id).lean();
            const persistedArchiveActivityCount = await models.Activity.countDocuments({
                action: 'student.archive', resourceId: String(deletedStudent._id)
            });
            const persistedReleaseActivityCount = await models.Activity.countDocuments({
                action: 'room.student_release', resourceId: String(deletedStudentRoom._id)
            });
            const persistedCounters = await counters();
            const rollback = {
                studentRestored: JSON.stringify(persistedStudent) === JSON.stringify(studentBefore),
                roomRestored: JSON.stringify(persistedRoom) === JSON.stringify(roomBefore),
                linkedUserRestored: JSON.stringify(persistedUser) === JSON.stringify(userBefore),
                archivalActivityAbsent: persistedArchiveActivityCount === 0,
                releaseActivityAbsent: persistedReleaseActivityCount === 0,
                countersRestored: JSON.stringify(persistedCounters) === JSON.stringify(counterBefore)
            };
            const details = diagnosticText('Student archival rollback', diagnostic, response, rollback);
            assert.deepEqual(persistedStudent, studentBefore, details);
            assert.deepEqual(persistedRoom, roomBefore, details);
            assert.deepEqual(persistedUser, userBefore, details);
            assert.equal(persistedArchiveActivityCount, 0, details);
            assert.equal(persistedReleaseActivityCount, 0, details);
            assert.deepEqual(persistedCounters, counterBefore, details);
            const releaseForwarding = diagnostic.activityInvocations.find((item) => item.action === 'room.student_release');
            assert.ok(releaseForwarding, details);
            assert.equal(releaseForwarding.resourceType, 'room', details);
            assert.equal(releaseForwarding.predicateMatched, false, details);
            assert.equal(releaseForwarding.sessionOptionsPresent, true, details);
            assert.equal(releaseForwarding.originalForwardAttempted, true, details);
            assert.equal(releaseForwarding.forwardingOutcome, 'resolved', details);
            assert.equal(observedDeleteMutations, true, details);
            assert.equal(diagnostic.controlledFailureInjected, true, details);
            assert.equal(diagnostic.wrapperRestored, true, details);
            assert.equal(response.status, 500, details);
            assert.equal(JSON.stringify(response.body).includes('controlled Student archival'), false, details);
        });

        await t.test('nontransactional Payment, Maintenance, code issuance, and Staff creation survive best-effort Activity failures', { timeout: CASE_TIMEOUT_MS }, async () => {
            const paymentStudent = await makeStudent('best-effort-payment');
            const codeStudent = await makeStudent('best-effort-registration-code');
            const paymentBefore = await getCounter('payment');
            const maintenanceBefore = await getCounter('maintenance');
            const wrapperMatches = new Set();
            const injectedFailures = new Set();
            const attemptedResourceIds = new Map();
            const interceptedActions = new Set([
                'payment.create', 'maintenance.create', 'registration_code.create', 'staff_account.create'
            ]);
            const expectedResourceTypes = {
                'payment.create': 'payment',
                'maintenance.create': 'maintenance',
                'registration_code.create': 'student',
                'staff_account.create': 'user'
            };
            const paymentDescription = 'Activity failure integration payment';
            const maintenanceRoom = database.uniqueTestIdentifier('best-effort-maintenance-area');
            ownedRoomNumbers.add(maintenanceRoom);
            const staffEmail = `${database.uniqueTestIdentifier('best-effort-staff')}@integration.invalid`;
            ownedEmails.add(staffEmail);
            const activityCreateBefore = models.Activity.create;

            await withActivityCreateWrapper(async function (original, args) {
                const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
                const entry = entries[0];
                if (interceptedActions.has(entry?.action)
                    && String(entry.actorId) === String(admin.user._id)
                    && entry.resourceType === expectedResourceTypes[entry.action]
                    && entry.resourceId !== undefined) {
                    assert.equal(args[1]?.session, undefined, `${entry.action} is expected to remain a nontransactional operation.`);
                    wrapperMatches.add(entry.action);
                    attemptedResourceIds.set(entry.action, String(entry.resourceId));
                    injectedFailures.add(entry.action);
                    throw new Error(`controlled best-effort failure for ${entry.action}`);
                }
                return original.apply(this, args);
            }, async () => {
                const paymentResponse = await api('/api/payments', {
                    method: 'POST', token: admin.token,
                    body: {
                        student: paymentStudent.name,
                        reg: paymentStudent.registrationNumber,
                        description: paymentDescription,
                        amount: 1200,
                        date: '2026-12-05'
                    }
                });
                assert.equal(paymentResponse.status, 201, JSON.stringify(paymentResponse.body));
                bestEffortPayment = await models.Payment.findById(paymentResponse.body.data._id).lean();
                assert.ok(bestEffortPayment);
                fixtures.track('Payment', bestEffortPayment._id);
                assert.equal(attemptedResourceIds.get('payment.create'), String(bestEffortPayment._id));

                const maintenanceResponse = await api('/api/maintenance', {
                    method: 'POST', token: admin.token,
                    body: { room: maintenanceRoom, issue: 'Activity failure integration repair' }
                });
                assert.equal(maintenanceResponse.status, 201, JSON.stringify(maintenanceResponse.body));
                bestEffortMaintenance = await models.MaintenanceTicket.findById(maintenanceResponse.body.data._id).lean();
                assert.ok(bestEffortMaintenance);
                fixtures.track('MaintenanceTicket', bestEffortMaintenance._id);
                assert.equal(attemptedResourceIds.get('maintenance.create'), String(bestEffortMaintenance._id));

                const codeResponse = await api(`/api/auth/registration-codes/${codeStudent._id}`, {
                    method: 'POST', token: admin.token
                });
                assert.equal(codeResponse.status, 201, JSON.stringify(codeResponse.body));
                const { registrationCode } = codeResponse.body;
                plaintextCodes.add(registrationCode);
                bestEffortCode = await models.RegistrationCode.findOne({
                    studentId: codeStudent._id, createdBy: admin.user._id
                }).select('+codeHash').lean();
                assert.ok(bestEffortCode);
                fixtures.track('RegistrationCode', bestEffortCode._id);
                assert.equal(bestEffortCode.codeHash, hashRegistrationCode(registrationCode));
                assert.equal(bestEffortCode.consumedAt, null);
                assert.equal(attemptedResourceIds.get('registration_code.create'), String(codeStudent._id));

                const staffResponse = await api('/api/accounts/staff', {
                    method: 'POST', token: admin.token,
                    body: { name: 'Best-effort Activity Staff', email: staffEmail, password: PASSWORD }
                });
                assert.equal(staffResponse.status, 201, JSON.stringify(staffResponse.body));
                bestEffortStaff = await models.User.findById(staffResponse.body.data._id).lean();
                assert.ok(bestEffortStaff);
                assert.equal(bestEffortStaff.role, 'staff');
                assert.equal(bestEffortStaff.isActive, true);
                assert.equal(attemptedResourceIds.get('staff_account.create'), String(bestEffortStaff._id));
            });

            assert.equal(models.Activity.create, activityCreateBefore, 'The best-effort Activity wrapper must be restored.');
            assert.deepEqual([...wrapperMatches].sort(), [...interceptedActions].sort());
            assert.deepEqual([...injectedFailures].sort(), [...interceptedActions].sort());
            for (const [action, resourceType] of Object.entries(expectedResourceTypes)) {
                assert.equal(await models.Activity.countDocuments({
                    actorId: admin.user._id,
                    action,
                    resourceType,
                    resourceId: attemptedResourceIds.get(action)
                }), 0, `The controlled ${action} failure must leave no Activity for its exact resource.`);
            }
            assert.equal(await models.Payment.countDocuments({ _id: bestEffortPayment._id }), 1);
            assert.equal(await models.MaintenanceTicket.countDocuments({ _id: bestEffortMaintenance._id }), 1);
            assert.equal(await models.User.countDocuments({ _id: bestEffortStaff._id }), 1);
            assert.equal(await models.RegistrationCode.countDocuments({ _id: bestEffortCode._id }), 1);
            assert.equal(await getCounter('payment'), paymentBefore + 1);
            assert.equal(await getCounter('maintenance'), maintenanceBefore + 1);
        });

        await t.test('remaining unique indexes reject duplicates and sparse Student links allow unlinked accounts', { timeout: CASE_TIMEOUT_MS }, async () => {
            const expectDuplicateKey = async (operation, label) => {
                let error;
                let result;
                try {
                    result = await operation();
                } catch (caught) {
                    error = caught;
                }
                if (!error && result?._id) fixtures.track(label.startsWith('User.') ? 'User'
                    : label.startsWith('RegistrationCode.') ? 'RegistrationCode' : 'MaintenanceTicket', result._id);
                assert.equal(error?.code, 11000, `${label} must be rejected by its MongoDB unique index.`);
            };

            const emailOwner = await makeUser('staff', 'unique-email-owner');
            const emailBefore = await models.User.findById(emailOwner.user._id).lean();
            await expectDuplicateKey(async () => models.User.create({
                name: 'Duplicate email account', email: emailOwner.user.email,
                passwordHash: await hashPassword(PASSWORD), role: 'staff', isActive: true
            }), 'User.email');
            assert.deepEqual(await models.User.findById(emailOwner.user._id).lean(), emailBefore);

            const linkedStudent = await makeStudent('unique-student-link');
            const linkedUser = await makeUser('student', 'unique-student-link', linkedStudent);
            const linkedBefore = await models.User.findById(linkedUser.user._id).lean();
            await expectDuplicateKey(async () => models.User.create({
                name: 'Duplicate Student link', email: `${database.uniqueTestIdentifier('duplicate-student-link')}@integration.invalid`,
                passwordHash: await hashPassword(PASSWORD), role: 'student', studentId: linkedStudent._id, isActive: true
            }), 'User.studentId');
            assert.deepEqual(await models.User.findById(linkedUser.user._id).lean(), linkedBefore);

            const unlinkedA = await fixtures.create('User', {
                name: 'Sparse user A', email: `${database.uniqueTestIdentifier('sparse-user-a')}@integration.invalid`,
                passwordHash: await hashPassword(PASSWORD), role: 'staff', isActive: true
            });
            const unlinkedB = await fixtures.create('User', {
                name: 'Sparse user B', email: `${database.uniqueTestIdentifier('sparse-user-b')}@integration.invalid`,
                passwordHash: await hashPassword(PASSWORD), role: 'staff', isActive: true
            });
            ownedEmails.add(unlinkedA.email);
            ownedEmails.add(unlinkedB.email);
            ownedUserIds.add(String(unlinkedA._id));
            ownedUserIds.add(String(unlinkedB._id));
            actorIds.add(unlinkedA._id);
            actorIds.add(unlinkedB._id);
            assert.equal(unlinkedA.studentId, undefined);
            assert.equal(unlinkedB.studentId, undefined);

            const registrationTarget = await makeStudent('unique-registration-code');
            const codeHash = hashRegistrationCode(database.uniqueTestIdentifier('unique-code-hash'));
            const code = await fixtures.create('RegistrationCode', {
                studentId: registrationTarget._id,
                codeHash,
                createdBy: admin.user._id,
                expiresAt: new Date(Date.now() + 60 * 60_000),
                consumedAt: null
            });
            const codeBefore = await models.RegistrationCode.findById(code._id).select('+codeHash').lean();
            await expectDuplicateKey(() => models.RegistrationCode.create({
                studentId: registrationTarget._id,
                codeHash,
                createdBy: admin.user._id,
                expiresAt: new Date(Date.now() + 60 * 60_000),
                consumedAt: null
            }), 'RegistrationCode.codeHash');
            assert.deepEqual(await models.RegistrationCode.findById(code._id).select('+codeHash').lean(), codeBefore);

            const originalTicket = await fixtures.create('MaintenanceTicket', {
                ticketId: `MR-${database.uniqueTestIdentifier('unique-ticket')}`,
                room: 'Unique-index fixture', issue: 'Preserve this original ticket',
                date: '2026-12-05', priority: 'Medium', status: 'Open'
            });
            const ticketBefore = await models.MaintenanceTicket.findById(originalTicket._id).lean();
            await expectDuplicateKey(() => models.MaintenanceTicket.create({
                ticketId: originalTicket.ticketId,
                room: 'Different area', issue: 'Duplicate ticket ID attempt',
                date: '2026-12-05', priority: 'High', status: 'Open'
            }), 'MaintenanceTicket.ticketId');
            assert.deepEqual(await models.MaintenanceTicket.findById(originalTicket._id).lean(), ticketBefore);
        });

        await t.test('Activity retrieval is Admin-only, ordered, bounded, legacy-compatible, and secret-safe', { timeout: CASE_TIMEOUT_MS }, async () => {
            const createdRegistration = await assertActivity('account.register', { user: registeredUser }, 'user', registeredUser._id);
            const roomAssignment = await assertActivity('room.student_assign', admin, 'room', sourceRoom._id);
            const checkinEvent = await assertActivity('checkin.create', staff, 'checkin', successfulCheckIn._id);
            const checkoutEvent = await assertActivity('checkout.create', admin, 'checkin', successfulCheckOut._id);
            const cancellationEvent = await assertActivity('maintenance.cancel', cancellationUser, 'maintenance', cancellationTicket._id);
            assert.equal(createdRegistration.actorRole, 'student');
            assert.equal(roomAssignment.actorRole, 'admin');
            assert.equal(checkinEvent.actorRole, 'staff');
            assert.equal(checkoutEvent.actorRole, 'admin');
            assert.equal(cancellationEvent.actorRole, 'student');

            const legacyId = new mongoose.Types.ObjectId();
            const legacyTime = new Date(Date.now() + 10_000);
            const legacyDoc = { _id: legacyId, text: 'Legacy text-only Activity entry', createdAt: legacyTime, updatedAt: legacyTime };
            try {
                await database.withVerifiedTransaction(db, (session) => models.Activity.collection.insertOne(legacyDoc, { session }));
            } finally {
                fixtures.track('Activity', legacyId);
            }

            const adminHistory = await api('/api/activity?limit=100', { token: admin.token });
            const anonymousHistory = await api('/api/activity?limit=100');
            const staffHistory = await api('/api/activity?limit=100', { token: staff.token });
            const studentHistory = await api('/api/activity?limit=100', { token: studentActor.token });
            assert.equal(adminHistory.status, 200, JSON.stringify(adminHistory.body));
            assert.equal(anonymousHistory.status, 401);
            assert.equal(staffHistory.status, 403);
            assert.equal(studentHistory.status, 403);
            assert.ok(Array.isArray(adminHistory.body.data));
            assert.ok(adminHistory.body.data.length <= 100);
            assert.equal(adminHistory.body.count, adminHistory.body.data.length);

            const entries = adminHistory.body.data;
            for (let index = 1; index < entries.length; index += 1) {
                const previous = entries[index - 1];
                const current = entries[index];
                const timeDifference = new Date(previous.createdAt).getTime() - new Date(current.createdAt).getTime();
                assert.ok(timeDifference > 0 || (timeDifference === 0 && String(previous._id) >= String(current._id)), 'Activity history must be newest first.');
            }
            for (const expected of [createdRegistration, roomAssignment, checkinEvent, checkoutEvent, cancellationEvent]) {
                const returned = entries.find((item) => String(item._id) === String(expected._id));
                assert.ok(returned, `Activity API must include persisted ${expected.action} metadata.`);
                assert.equal(String(returned.actorId), String(expected.actorId));
                assert.equal(returned.actorName, expected.actorName);
                assert.equal(returned.actorRole, expected.actorRole);
                assert.equal(returned.action, expected.action);
                assert.equal(returned.resourceType, expected.resourceType);
                assert.equal(returned.resourceId, expected.resourceId);
                assert.ok(returned.createdAt);
            }
            const returnedLegacy = entries.find((item) => String(item._id) === String(legacyId));
            assert.ok(returnedLegacy);
            assert.equal(returnedLegacy.text, legacyDoc.text);
            assert.equal(Object.hasOwn(returnedLegacy, 'actorId'), false);
            assert.equal(Object.hasOwn(returnedLegacy, 'action'), false);

            const ownUsers = await models.User.find({ _id: { $in: [...ownedUserIds] } }).select('+passwordHash').lean();
            const privateValues = [PASSWORD, ...issuedTokens, ...plaintextCodes, ...ownUsers.map((user) => user.passwordHash)];
            const allowedFields = new Set(['_id', 'text', 'tone', 'actorId', 'actorName', 'actorRole', 'action', 'resourceType', 'resourceId', 'createdAt']);
            for (const entry of entries) {
                assert.deepEqual(Object.keys(entry).filter((key) => !allowedFields.has(key)), []);
                const serialized = JSON.stringify(entry);
                for (const value of privateValues) assert.equal(serialized.includes(value), false);
            }

            const bulkActivity = Array.from({ length: 101 }, (_, index) => {
                const createdAt = new Date(Date.now() + 60_000 + index);
                return {
                    _id: new mongoose.Types.ObjectId(),
                    text: `Bounded legacy Activity fixture ${index}`,
                    createdAt,
                    updatedAt: createdAt
                };
            });
            try {
                await database.withVerifiedTransaction(db, (session) => models.Activity.collection.insertMany(bulkActivity, { session}));
            } finally {
                for (const item of bulkActivity) fixtures.track('Activity', item._id);
            }
            const cappedHistory = await api('/api/activity?limit=1000', { token: admin.token });
            assert.equal(cappedHistory.status, 200);
            assert.equal(cappedHistory.body.data.length, 100, 'Requested limits above 100 are capped.');
            assert.equal(String(cappedHistory.body.data[0]._id), String(bulkActivity.at(-1)._id));
            assert.equal(cappedHistory.body.data.some((item) => String(item._id) === String(bulkActivity[0]._id)), false);
            assert.equal(cappedHistory.body.data.at(-1).text, bulkActivity[1].text);

            const secretActivity = await models.Activity.find({ actorId: { $in: [...actorIds] } }).lean();
            for (const entry of secretActivity) {
                const serialized = JSON.stringify(entry);
                for (const value of privateValues) assert.equal(serialized.includes(value), false);
            }
            assert.deepEqual(await counters(), {
                payment: countersAtStart.payment + 1,
                maintenance: countersAtStart.maintenance + 1
            });
        });
    });
});
