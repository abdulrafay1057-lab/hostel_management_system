'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const CASE_TIMEOUT_MS = 120_000;

test('real HTTP payment authorization, persistence, validation, privacy, allocation, and integrity', { timeout: 480_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, db, request }) => {
        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const { IDENTIFIERS } = require('../../utils/identifiers');
        const ownedStudentIds = [];
        const actorIds = [];
        const normalizeEmail = (value) => String(value).trim().toLowerCase();

        const makeStudent = async (label) => {
            const key = database.uniqueTestIdentifier(`payment-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`);
            const student = await fixtures.create('Student', {
                name: `Payment ${label}`,
                registrationNumber: key,
                email: normalizeEmail(`${key}@integration.invalid`),
                phone: '03000000000',
                department: 'Integration Testing',
                roomNumber: null
            });
            ownedStudentIds.push(student._id);
            return student;
        };

        const makeUser = async (role, studentId) => {
            const linkedStudent = studentId ? await models.Student.findById(studentId).select('email').lean() : null;
            if (studentId && !linkedStudent) throw new Error('The linked Student fixture must exist before its User account is created.');
            const email = linkedStudent?.email || `${database.uniqueTestIdentifier(`payment-user-${role}`)}@integration.invalid`;
            const user = await fixtures.create('User', {
                name: `Payment ${role} actor`,
                email,
                passwordHash: await hashPassword('Payment-only-test-password-2026'),
                role,
                isActive: true,
                ...(studentId ? { studentId } : {})
            });
            actorIds.push(user._id);
            return { user, token: signToken({ id: String(user._id), role }) };
        };

        const studentA = await makeStudent('Owner A');
        const studentB = await makeStudent('Owner B');
        const unlinkedStudent = await makeUser('student');
        const studentAAccount = await makeUser('student', studentA._id);
        const studentBAccount = await makeUser('student', studentB._id);
        const admin = await makeUser('admin');
        const staff = await makeUser('staff');

        const trackOwnedWrites = async () => {
            if (ownedStudentIds.length) {
                const payments = await models.Payment.find({ studentId: { $in: ownedStudentIds } }).select('_id').lean();
                for (const payment of payments) fixtures.track('Payment', payment._id);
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
        const paymentPayload = (student, overrides = {}) => ({
            student: student.name,
            reg: student.registrationNumber,
            description: 'Integration test hostel fee',
            amount: 1250.5,
            date: '2026-12-05',
            ...overrides
        });
        const createPayment = (payload, actor = admin) => call('/api/payments', {
            method: 'POST', token: actor?.token, body: payload
        });
        const updatePayment = (id, body, actor = admin) => call(`/api/payments/${encodeURIComponent(String(id))}`, {
            method: 'PATCH', token: actor?.token, body
        });
        const assertActivity = async (action, resourceId, actor) => {
            const activity = await models.Activity.findOne({
                actorId: actor.user._id,
                action,
                resourceId: String(resourceId)
            }).lean();
            assert.ok(activity, `Expected ${action} activity for ${String(resourceId)}.`);
            assert.equal(activity.actorRole, actor.user.role);
            assert.equal(activity.resourceType, 'payment');
            return activity;
        };
        const getCounter = async (kind) => {
            const counter = await models.IdentifierCounter.findById(IDENTIFIERS[kind].counterId).lean();
            assert.ok(counter, `${kind} counter must exist after guarded database preparation.`);
            return counter;
        };

        let adminPayment;
        let staffPayment;
        let studentBPayment;
        let zeroAmountPayment;
        let forgedIdentityPayment;

        await t.test('Admin and Staff create canonical Payments with default and explicit statuses', { timeout: CASE_TIMEOUT_MS }, async () => {
            const paymentBefore = await getCounter('payment');
            const maintenanceBefore = await getCounter('maintenance');

            const adminCreated = await createPayment(paymentPayload(studentA), admin);
            assert.equal(adminCreated.status, 201, JSON.stringify(adminCreated.body));
            adminPayment = adminCreated.body.data;
            assert.ok(adminPayment?._id);
            assert.match(adminPayment.transactionId, /^TX-\d+$/);
            assert.equal(adminPayment.student, studentA.name);
            assert.equal(String(adminPayment.studentId), String(studentA._id));
            assert.equal(adminPayment.reg, studentA.registrationNumber);
            assert.equal(adminPayment.description, 'Integration test hostel fee');
            assert.equal(adminPayment.amount, 1250.5);
            assert.equal(typeof adminPayment.amount, 'number', 'The HTTP API accepts JSON numbers without coercion.');
            assert.equal(adminPayment.date, '2026-12-05');
            assert.equal(adminPayment.status, 'Upcoming', 'The model default applies when status is omitted.');
            const persistedAdminPayment = await models.Payment.findById(adminPayment._id).lean();
            assert.ok(persistedAdminPayment);
            assert.equal(persistedAdminPayment.transactionId, adminPayment.transactionId);
            assert.equal(String(persistedAdminPayment.studentId), String(studentA._id));
            await assertActivity('payment.create', adminPayment._id, admin);

            const staffCreated = await createPayment(paymentPayload(studentA, { status: 'Paid' }), staff);
            assert.equal(staffCreated.status, 201, JSON.stringify(staffCreated.body));
            staffPayment = staffCreated.body.data;
            assert.match(staffPayment.transactionId, /^TX-\d+$/);
            assert.equal(staffPayment.status, 'Paid');
            assert.equal(String(staffPayment.studentId), String(studentA._id));
            await assertActivity('payment.create', staffPayment._id, staff);

            assert.equal((await getCounter('payment')).sequence, paymentBefore.sequence + 2);
            assert.equal((await getCounter('maintenance')).sequence, maintenanceBefore.sequence);
        });

        await t.test('authentication and role rules protect create, list, and status update without side effects', { timeout: CASE_TIMEOUT_MS }, async () => {
            const paymentBefore = await getCounter('payment');
            const recordCountBefore = await models.Payment.countDocuments({ studentId: { $in: ownedStudentIds } });
            const activityCountBefore = await models.Activity.countDocuments({ actorId: { $in: actorIds } });

            const adminList = await call('/api/payments', { token: admin.token });
            const staffList = await call('/api/payments', { token: staff.token });
            assert.equal(adminList.status, 200);
            assert.equal(staffList.status, 200);
            assert.ok(adminList.body.data.some((entry) => String(entry._id) === String(adminPayment._id)));
            assert.ok(staffList.body.data.some((entry) => String(entry._id) === String(staffPayment._id)));

            const studentCreate = await createPayment(paymentPayload(studentA), studentAAccount);
            const unauthenticatedCreate = await createPayment(paymentPayload(studentA), null);
            const studentUpdate = await updatePayment(adminPayment._id, { status: 'Paid' }, studentAAccount);
            const unauthenticatedUpdate = await updatePayment(adminPayment._id, { status: 'Paid' }, null);
            const unauthenticatedList = await call('/api/payments');
            assert.equal(studentCreate.status, 403);
            assert.equal(unauthenticatedCreate.status, 401);
            assert.equal(studentUpdate.status, 403);
            assert.equal(unauthenticatedUpdate.status, 401);
            assert.equal(unauthenticatedList.status, 401);

            assert.equal(await models.Payment.countDocuments({ studentId: { $in: ownedStudentIds } }), recordCountBefore);
            assert.equal((await getCounter('payment')).sequence, paymentBefore.sequence);
            assert.equal(await models.Activity.countDocuments({ actorId: { $in: actorIds } }), activityCountBefore);
        });

        await t.test('payment validation rejects deterministic invalid inputs before allocation', { timeout: CASE_TIMEOUT_MS }, async () => {
            const ownedFilter = { studentId: { $in: ownedStudentIds } };
            const recordCountBefore = await models.Payment.countDocuments(ownedFilter);
            const activityCountBefore = await models.Activity.countDocuments({ actorId: { $in: actorIds } });
            let expectedSequence = (await getCounter('payment')).sequence;
            const maintenanceSequenceBefore = (await getCounter('maintenance')).sequence;

            const missing = await createPayment({ student: studentA.name, reg: studentA.registrationNumber, description: 'Missing amount', date: '2026-12-05' });
            assert.equal(missing.status, 400);
            const unknownStudent = await createPayment(paymentPayload(studentA, { reg: database.uniqueTestIdentifier('unknown-registration') }));
            assert.equal(unknownStudent.status, 404);
            const suppliedId = await createPayment(paymentPayload(studentA, { transactionId: 'TX-CLIENT-CHOSEN' }));
            assert.equal(suppliedId.status, 400);
            assert.equal((await getCounter('payment')).sequence, expectedSequence,
                'Required-field, registration lookup, and client transactionId rejection occur before allocation.');
            assert.equal((await getCounter('maintenance')).sequence, maintenanceSequenceBefore);
            assert.equal(await models.Payment.countDocuments(ownedFilter), recordCountBefore);
            assert.equal(await models.Activity.countDocuments({ actorId: { $in: actorIds } }), activityCountBefore);

            for (const amount of [-1, true, false, '', '   ', '10', '1e3', '0x10', 'Infinity', null, [], {}]) {
                const rejected = await createPayment(paymentPayload(studentA, { amount }));
                assert.equal(rejected.status, 400, `Invalid amount ${JSON.stringify(amount)}`);
                assert.equal((await getCounter('payment')).sequence, expectedSequence,
                    'Invalid amount must be rejected before identifier allocation.');
                assert.equal((await getCounter('maintenance')).sequence, maintenanceSequenceBefore);
                assert.equal(await models.Payment.countDocuments(ownedFilter), recordCountBefore);
                assert.equal(await models.Activity.countDocuments({ actorId: { $in: actorIds } }), activityCountBefore);
            }

            const zeroAmount = await createPayment(paymentPayload(studentA, { amount: 0 }));
            assert.equal(zeroAmount.status, 201, JSON.stringify(zeroAmount.body));
            zeroAmountPayment = zeroAmount.body.data;
            assert.equal(zeroAmountPayment.amount, 0, 'The existing schema permits zero because its minimum is 0.');
            expectedSequence += 1;
            assert.equal((await getCounter('payment')).sequence, expectedSequence);
            const activityAfterZeroAmount = await models.Activity.countDocuments({ actorId: { $in: actorIds } });
            assert.equal(activityAfterZeroAmount, activityCountBefore + 1);

            for (const date of ['2026-02-30', 'not-a-date', 20261205]) {
                const rejected = await createPayment(paymentPayload(studentA, { date }));
                assert.equal(rejected.status, 400, `Invalid date ${JSON.stringify(date)}`);
                assert.equal((await getCounter('payment')).sequence, expectedSequence,
                    'Invalid date must be rejected before identifier allocation.');
                assert.equal((await getCounter('maintenance')).sequence, maintenanceSequenceBefore);
                assert.equal(await models.Payment.countDocuments(ownedFilter), recordCountBefore + 1);
                assert.equal(await models.Activity.countDocuments({ actorId: { $in: actorIds } }), activityAfterZeroAmount);
            }

            const invalidStatus = await createPayment(paymentPayload(studentA, { status: 'Cancelled' }));
            assert.equal(invalidStatus.status, 400);
            assert.equal((await getCounter('payment')).sequence, expectedSequence,
                'Invalid status must be rejected before identifier allocation.');
            assert.equal((await getCounter('maintenance')).sequence, maintenanceSequenceBefore);
            assert.equal(await models.Payment.countDocuments(ownedFilter), recordCountBefore + 1);
            assert.equal(await models.Activity.countDocuments({ actorId: { $in: actorIds } }), activityAfterZeroAmount);

            const forgedIdentity = await createPayment(paymentPayload(studentA, {
                student: 'Forged Client Name',
                studentId: String(studentB._id)
            }));
            assert.equal(forgedIdentity.status, 201, JSON.stringify(forgedIdentity.body));
            forgedIdentityPayment = forgedIdentity.body.data;
            assert.equal(forgedIdentityPayment.student, studentA.name);
            assert.equal(String(forgedIdentityPayment.studentId), String(studentA._id));
            assert.equal(forgedIdentityPayment.reg, studentA.registrationNumber);
            assert.notEqual(String(forgedIdentityPayment.studentId), String(studentB._id));
            expectedSequence += 1;
            assert.equal((await getCounter('payment')).sequence, expectedSequence);
            assert.equal(await models.Payment.countDocuments(ownedFilter), recordCountBefore + 2);
            assert.equal(await models.Activity.countDocuments({ actorId: { $in: actorIds } }), activityAfterZeroAmount + 1);

            const afterValidWrites = await getCounter('payment');
            const afterValidActivity = await models.Activity.countDocuments({ actorId: { $in: actorIds } });
            const afterValidPayments = await models.Payment.countDocuments(ownedFilter);
            for (const amount of [true, false, '', '   ', '10', '1e3', '0x10', null, [], {}]) {
                const rejected = await createPayment(paymentPayload(studentA, { amount }));
                assert.equal(rejected.status, 400, `Invalid amount ${JSON.stringify(amount)}`);
                assert.equal((await getCounter('payment')).sequence, afterValidWrites.sequence);
                assert.equal((await getCounter('maintenance')).sequence, maintenanceSequenceBefore);
                assert.equal(await models.Payment.countDocuments(ownedFilter), afterValidPayments);
                assert.equal(await models.Activity.countDocuments({ actorId: { $in: actorIds } }), afterValidActivity);
            }
        });

        await t.test('Student payment lists are isolated to the authenticated linked Student', { timeout: CASE_TIMEOUT_MS }, async () => {
            const created = await createPayment(paymentPayload(studentB, { status: 'Overdue' }), staff);
            assert.equal(created.status, 201, JSON.stringify(created.body));
            studentBPayment = created.body.data;
            assert.equal(String(studentBPayment.studentId), String(studentB._id));

            const legacyPayment = await fixtures.create('Payment', {
                transactionId: `LEGACY-${database.uniqueTestIdentifier('payment')}`,
                student: studentA.name,
                reg: studentA.registrationNumber,
                description: 'Legacy payment without canonical Student reference',
                amount: 50,
                date: '2025-01-01',
                status: 'Paid'
            });
            assert.equal(legacyPayment.studentId, undefined);

            const adminList = await call('/api/payments', { token: admin.token });
            const staffList = await call('/api/payments', { token: staff.token });
            const studentAList = await call(`/api/payments?studentId=${studentB._id}&reg=${encodeURIComponent(studentB.registrationNumber)}`, {
                token: studentAAccount.token
            });
            const studentBList = await call(`/api/payments?studentId=${studentA._id}`, { token: studentBAccount.token });
            const unlinkedList = await call(`/api/payments?studentId=${studentA._id}&reg=${encodeURIComponent(studentA.registrationNumber)}`, {
                token: unlinkedStudent.token
            });
            assert.equal(adminList.status, 200);
            assert.equal(staffList.status, 200);
            assert.ok(adminList.body.data.some((entry) => String(entry._id) === String(legacyPayment._id)));
            assert.ok(staffList.body.data.some((entry) => String(entry._id) === String(legacyPayment._id)));
            assert.deepEqual(studentAList.body.data.map((entry) => String(entry.studentId)),
                studentAList.body.data.map(() => String(studentA._id)));
            assert.ok(studentAList.body.data.some((entry) => String(entry._id) === String(adminPayment._id)));
            assert.ok(studentAList.body.data.some((entry) => String(entry._id) === String(staffPayment._id)));
            assert.ok(studentAList.body.data.every((entry) => String(entry._id) !== String(studentBPayment._id)));
            assert.ok(studentAList.body.data.every((entry) => String(entry._id) !== String(legacyPayment._id)));
            assert.deepEqual(studentBList.body.data.map((entry) => String(entry._id)), [String(studentBPayment._id)]);
            assert.deepEqual(unlinkedList.body.data, []);
        });

        await t.test('Admin and Staff update status only; invalid and nonexistent targets do not change records', { timeout: CASE_TIMEOUT_MS }, async () => {
            const paymentCounterBefore = await getCounter('payment');
            const protectedFieldsBefore = await models.Payment.findById(adminPayment._id).lean();
            const adminUpdated = await updatePayment(adminPayment._id, {
                status: 'Paid',
                transactionId: 'TX-FORGED',
                studentId: String(studentB._id),
                student: 'Forged Name',
                reg: studentB.registrationNumber,
                amount: 999999,
                date: 'not-a-date',
                description: 'Forged description'
            }, admin);
            assert.equal(adminUpdated.status, 200, JSON.stringify(adminUpdated.body));
            assert.equal(adminUpdated.body.data.status, 'Paid');
            const protectedFieldsAfter = await models.Payment.findById(adminPayment._id).lean();
            for (const field of ['transactionId', 'student', 'studentId', 'reg', 'amount', 'date', 'description']) {
                assert.deepEqual(protectedFieldsAfter[field], protectedFieldsBefore[field], `${field} must not be updated by the status endpoint.`);
            }
            await assertActivity('payment.status.update', adminPayment._id, admin);

            const staffUpdated = await updatePayment(staffPayment._id, { status: 'Overdue' }, staff);
            assert.equal(staffUpdated.status, 200, JSON.stringify(staffUpdated.body));
            assert.equal(staffUpdated.body.data.status, 'Overdue');
            await assertActivity('payment.status.update', staffPayment._id, staff);

            const beforeInvalid = await models.Payment.findById(adminPayment._id).lean();
            const activityBeforeInvalid = await models.Activity.countDocuments({ actorId: admin.user._id, action: 'payment.status.update' });
            const invalidStatus = await updatePayment(adminPayment._id, { status: 'Cancelled' }, admin);
            assert.equal(invalidStatus.status, 400);
            assert.deepEqual(await models.Payment.findById(adminPayment._id).lean(), beforeInvalid);
            assert.equal(await models.Activity.countDocuments({ actorId: admin.user._id, action: 'payment.status.update' }), activityBeforeInvalid);

            const missing = await updatePayment(new (require('mongoose').Types.ObjectId)(), { status: 'Paid' }, staff);
            assert.equal(missing.status, 404, 'A valid but nonexistent Payment ID returns 404.');
            const malformed = await updatePayment('not-an-object-id', { status: 'Paid' }, staff);
            assert.equal(malformed.status, 400, 'A malformed Payment ID is rejected before the database update query.');
            assert.deepEqual(await models.Payment.findById(adminPayment._id).lean(), beforeInvalid);
            assert.equal((await getCounter('payment')).sequence, paymentCounterBefore.sequence,
                'Status updates and rejected updates must not allocate transaction IDs.');
        });

        await t.test('concurrent authorized creations allocate unique persisted TX identifiers', { timeout: CASE_TIMEOUT_MS }, async () => {
            const concurrency = 5;
            const students = [];
            for (let index = 0; index < concurrency; index += 1) {
                students.push(await makeStudent(`Concurrent ${index + 1}`));
            }
            const paymentBefore = await getCounter('payment');
            const maintenanceBefore = await getCounter('maintenance');
            const beforeCount = await models.Payment.countDocuments({ studentId: { $in: students.map((student) => student._id) } });
            const responses = await Promise.all(students.map((student, index) => createPayment(
                paymentPayload(student, { description: `Concurrent payment ${index + 1}` }),
                index % 2 === 0 ? admin : staff
            )));
            assert.ok(responses.every((response) => response.status === 201),
                `Expected all requests to succeed; statuses=${responses.map((response) => response.status).join(',')}`);
            const transactionIds = responses.map((response) => response.body.data.transactionId);
            assert.equal(new Set(transactionIds).size, concurrency);
            assert.ok(transactionIds.every((id) => /^TX-\d+$/.test(id)));
            const suffixes = transactionIds.map((id) => Number(id.slice(3))).sort((left, right) => left - right);
            const expectedSuffixes = Array.from({ length: concurrency }, (_, index) =>
                IDENTIFIERS.payment.offset + paymentBefore.sequence + index + 1
            );
            assert.deepEqual(suffixes, expectedSuffixes);

            const persisted = await models.Payment.find({ transactionId: { $in: transactionIds } }).lean();
            assert.equal(persisted.length, concurrency);
            assert.equal(new Set(persisted.map((payment) => payment.transactionId)).size, concurrency);
            assert.equal(await models.Payment.countDocuments({ studentId: { $in: students.map((student) => student._id) } }), beforeCount + concurrency);
            for (const response of responses) {
                const stored = persisted.find((payment) => payment.transactionId === response.body.data.transactionId);
                assert.ok(stored);
                assert.equal(String(stored._id), String(response.body.data._id));
                assert.equal(String(stored.studentId), String(response.body.data.studentId));
            }
            assert.equal((await getCounter('payment')).sequence, paymentBefore.sequence + concurrency);
            assert.equal((await getCounter('maintenance')).sequence, maintenanceBefore.sequence);
        });

        await t.test('repeated counter preparation preserves advanced sequences and allocation continues', { timeout: CASE_TIMEOUT_MS }, async () => {
            const before = await getCounter('payment');
            const maintenanceBefore = await getCounter('maintenance');
            const prepared = await database.prepareIdentifierCounters(db);
            assert.equal(prepared.payment.sequence, before.sequence);
            assert.equal(prepared.maintenance.sequence, maintenanceBefore.sequence);

            const next = await createPayment(paymentPayload(studentA, { description: 'After repeated counter preparation' }), staff);
            assert.equal(next.status, 201, JSON.stringify(next.body));
            assert.equal(next.body.data.transactionId,
                `${IDENTIFIERS.payment.prefix}${IDENTIFIERS.payment.offset + before.sequence + 1}`);
            assert.equal((await getCounter('payment')).sequence, before.sequence + 1);
            const preparedAgain = await database.prepareIdentifierCounters(db);
            assert.equal(preparedAgain.payment.sequence, before.sequence + 1);
            assert.equal(preparedAgain.maintenance.sequence, maintenanceBefore.sequence);
        });

        await t.test('the required unique transactionId index rejects a duplicate without changing the original', { timeout: CASE_TIMEOUT_MS }, async () => {
            const original = await models.Payment.findById(adminPayment._id).lean();
            assert.ok(original);
            let duplicateError;
            try {
                await fixtures.create('Payment', {
                    transactionId: original.transactionId,
                    student: studentB.name,
                    studentId: studentB._id,
                    reg: studentB.registrationNumber,
                    description: 'Duplicate identifier must not persist',
                    amount: 10,
                    date: '2026-12-05',
                    status: 'Upcoming'
                });
            } catch (error) {
                duplicateError = error;
            }
            assert.equal(duplicateError?.code, 11000, 'The existing unique index must reject the duplicate identifier.');
            assert.equal(await models.Payment.countDocuments({ transactionId: original.transactionId }), 1);
            assert.deepEqual(await models.Payment.findById(adminPayment._id).lean(), original);
        });
    });
});
