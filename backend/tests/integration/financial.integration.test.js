'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const timeout = 240_000;
const responseSummary = (response) => JSON.stringify({ status: response.status, body: response.body });

test('financial HTTP workflows preserve PKR ledger, idempotency, reversal, ownership and legacy compatibility', { timeout: 900_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, db, request }) => {
        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const { IDENTIFIERS } = require('../../utils/identifiers');
        const maintenanceCounterAtStart = await models.IdentifierCounter.findById(IDENTIFIERS.maintenance.counterId)
            .select('sequence').lean();
        assert.ok(maintenanceCounterAtStart && Number.isSafeInteger(maintenanceCounterAtStart.sequence));
        const userIds = [];
        const studentIds = [];
        const actors = {};
        const tokens = {};
        const passwordHash = await hashPassword('Financial-integration-password-2026');
        const unique = (prefix) => database.uniqueTestIdentifier(`financial-${prefix}`);

        const makeActor = async (role, student) => {
            const user = await fixtures.create('User', {
                name: `Financial ${role} actor`,
                email: student?.email || `${unique(`user-${role}`)}@integration.invalid`,
                passwordHash,
                role,
                isActive: true,
                ...(student ? { studentId: student._id } : {})
            });
            userIds.push(user._id);
            actors[role] = { user, token: signToken({ id: String(user._id), role }) };
            tokens[role] = actors[role].token;
            return actors[role];
        };

        const makeStudent = async (label) => {
            const student = await fixtures.create('Student', {
                name: `Financial ${label}`,
                registrationNumber: unique(`registration-${label}`),
                email: `${unique(`email-${label}`)}@integration.invalid`,
                phone: '03000000000',
                department: 'Integration Testing',
                roomNumber: null
            });
            studentIds.push(student._id);
            return student;
        };

        await makeActor('admin');
        await makeActor('office_staff');
        await makeActor('staff');
        const studentA = await makeStudent('A');
        const studentB = await makeStudent('B');
        const studentC = await makeStudent('C');
        const studentD = await makeStudent('D');
        const studentAActor = await makeActor('student', studentA);
        const studentBActor = await makeActor('student', studentB);
        await makeActor('student', studentC);
        await makeActor('student', studentD);

        const call = async (path, options = {}) => {
            try { return await request(path, options); }
            finally {
                const activities = await models.Activity.find({ actorId: { $in: userIds } }).select('_id').lean();
                for (const activity of activities) fixtures.track('Activity', activity._id);
                const payments = await models.Payment.find({ studentId: { $in: studentIds } }).select('_id').lean();
                for (const payment of payments) fixtures.track('Payment', payment._id);
                const liabilities = await models.FeeLiability.find({ studentId: { $in: studentIds } }).select('_id').lean();
                for (const liability of liabilities) fixtures.track('FeeLiability', liability._id);
            }
        };
        const expectStatus = (response, expected, label) => assert.equal(response.status, expected, `${label}: ${responseSummary(response)}`);
        const newSession = await fixtures.create('AcademicSession', {
            name: 'Fall 2026', semester: 'Fall', year: 2026,
            startDate: new Date('2026-08-01T00:00:00.000Z'), endDate: new Date('2026-12-31T00:00:00.000Z'),
            status: 'Active', submissionFence: 0, createdBy: actors.admin.user._id, updatedBy: actors.admin.user._id,
            activatedBy: actors.admin.user._id, activatedAt: new Date('2026-08-01T00:00:00.000Z')
        });
        const structureInput = (overrides = {}) => ({
            academicSessionId: String(newSession._id),
            name: 'Hostel Accommodation Fee',
            category: 'Hostel Accommodation Fee',
            description: 'Integration test assessed accommodation fee',
            amount: '1000.50',
            dueDate: '2026-12-31',
            ...overrides
        });
        const createStructure = async (body = structureInput(), actor = actors.admin) => call('/api/fees/structures', {
            method: 'POST', token: actor?.token, body
        });
        const assess = async (student, structureId, actor = actors.admin) => call('/api/fees/liabilities', {
            method: 'POST', token: actor?.token, body: { studentId: String(student._id), feeStructureId: String(structureId) }
        });
        const settle = async (liabilityId, amount, key, method = 'Cash', bankReference, actor = actors.office_staff) => call(
            `/api/fees/liabilities/${liabilityId}/settlements`, {
                method: 'POST', token: actor?.token,
                headers: { 'Idempotency-Key': key },
                body: { amount, method, ...(bankReference === undefined ? {} : { bankReference }) }
            }
        );
        const initialCounter = async () => models.IdentifierCounter.findById(IDENTIFIERS.payment.counterId).lean();

        await t.test('Admin-only setup, assessment ownership, duplicate guard and immutable snapshots', { timeout }, async () => {
            expectStatus(await createStructure(), 201, 'Admin creates a fee structure');
            const createdStructures = await models.FeeStructure.find({ academicSessionId: newSession._id }).sort({ createdAt: 1 }).lean();
            assert.equal(createdStructures.length, 1);
            const structure = createdStructures[0];
            fixtures.track('FeeStructure', structure._id);
            assert.equal(structure.amountPaisa, 100050);
            assert.equal(structure.currency, 'PKR');
            expectStatus(await createStructure(structureInput({ name: 'Forbidden office structure' }), actors.office_staff), 403,
                'Office Staff cannot configure fee structures');
            expectStatus(await call('/api/fees/structures', { token: tokens.staff }), 403, 'General Staff cannot read financial data');
            expectStatus(await assess(studentA, structure._id, actors.office_staff), 403, 'Office Staff cannot assess liabilities');

            const assessedA = await assess(studentA, structure._id);
            const assessedB = await assess(studentB, structure._id);
            const assessedC = await assess(studentC, structure._id);
            expectStatus(assessedA, 201, 'Admin assesses the first Student');
            expectStatus(assessedB, 201, 'Admin assesses the second Student');
            expectStatus(assessedC, 201, 'Admin assesses the third Student');
            for (const response of [assessedA, assessedB, assessedC]) fixtures.track('FeeLiability', response.body.data._id);
            const liabilityAId = assessedA.body.data._id;
            const liabilityBId = assessedB.body.data._id;
            const liabilityCId = assessedC.body.data._id;
            assert.equal(assessedA.body.data.assessedAmountPaisa, 100050);
            assert.equal(assessedA.body.data.settledAmountPaisa, 0);
            assert.equal(assessedA.body.data.outstandingAmountPaisa, 100050);
            expectStatus(await assess(studentA, structure._id), 409, 'Duplicate Student/session/structure assessment is rejected');
            expectStatus(await call('/api/fees/liabilities/me', { token: tokens.staff }), 403,
                'General Staff cannot use the Student own-liability route');
            const ownLiabilities = await call('/api/fees/liabilities/me', { token: studentAActor.token });
            expectStatus(ownLiabilities, 200, 'Student reads own assessed liabilities');
            assert.deepEqual(ownLiabilities.body.data.map((item) => String(item._id)), [String(liabilityAId)]);
            expectStatus(await call(`/api/fees/liabilities/${liabilityBId}`, { token: studentAActor.token }), 404,
                'Student cannot read another Student liability');
            expectStatus(await call('/api/fees/liabilities', { token: actors.office_staff.token }), 200,
                'Office Staff may read liabilities');

            const edit = await call(`/api/fees/structures/${structure._id}`, {
                method: 'PATCH', token: actors.admin.token,
                body: { amount: '2000.75', description: 'Changed after assessment' }
            });
            expectStatus(edit, 200, 'Admin edits a fee structure');
            assert.equal((await models.FeeLiability.findById(liabilityAId).lean()).assessedAmountPaisa, 100050,
                'Existing assessed amounts remain immutable snapshots after structure edits.');
            assert.equal((await models.FeeLiability.findById(liabilityAId).lean()).description, 'Integration test assessed accommodation fee');
        });

        await t.test('integer-paisa validation, partial settlement, idempotency, conflicting key and overpayment', { timeout }, async () => {
            const liability = await models.FeeLiability.findOne({ studentId: studentA._id }).lean();
            const beforeCounter = await initialCounter();
            const beforePayments = await models.Payment.countDocuments({ studentId: studentA._id, recordType: 'fee_settlement' });
            for (const amount of ['0', '-1.00', '1.001', '1e2', 'Infinity', 0, true, null, [], {}]) {
                expectStatus(await settle(liability._id, amount, unique('invalid-key')), 400, `Invalid settlement amount ${JSON.stringify(amount)} is rejected`);
            }
            expectStatus(await settle(liability._id, '10.00', unique('missing-bank-ref'), 'Bank Transfer'), 400,
                'Bank payment requires a reference');
            assert.equal((await initialCounter()).sequence, beforeCounter.sequence);
            assert.equal(await models.Payment.countDocuments({ studentId: studentA._id, recordType: 'fee_settlement' }), beforePayments);

            const idempotencyKey = unique('idempotency');
            const first = await settle(liability._id, '125.25', idempotencyKey);
            expectStatus(first, 201, 'Cash partial settlement is recorded');
            assert.equal(first.body.data.amountPaisa, 12525);
            assert.equal(first.body.data.currency, 'PKR');
            assert.match(first.body.data.transactionId, /^TX-\d+$/);
            const replay = await settle(liability._id, '125.25', idempotencyKey);
            expectStatus(replay, 200, 'Identical idempotency retry returns the existing settlement');
            assert.equal(replay.body.replayed, true);
            assert.equal(replay.body.data.transactionId, first.body.data.transactionId);
            expectStatus(await settle(liability._id, '125.26', idempotencyKey), 409,
                'Conflicting reuse of an idempotency key is rejected');
            expectStatus(await settle(liability._id, '900.00', unique('overpay')), 409, 'Overpayment is rejected');

            const paymentsAfterReplay = await models.Payment.countDocuments({ studentId: studentA._id, recordType: 'fee_settlement' });
            assert.equal(paymentsAfterReplay, beforePayments + 1, 'Replay, conflict, and overpayment create no additional settlement.');
            const liabilityAfterFirst = await models.FeeLiability.findById(liability._id).lean();
            assert.equal(liabilityAfterFirst.settledAmountPaisa, 12525);
            assert.equal(liabilityAfterFirst.assessedAmountPaisa - liabilityAfterFirst.settledAmountPaisa, 87525);

            const concurrent = await Promise.all([
                settle(liability._id, '600.00', unique('race-one')),
                settle(liability._id, '600.00', unique('race-two'))
            ]);
            assert.deepEqual(concurrent.map((result) => result.status).sort(), [201, 409],
                `Two concurrent settlements exceeding the combined outstanding balance must serialize: ${concurrent.map(responseSummary)}`);
            const afterRace = await models.FeeLiability.findById(liability._id).lean();
            assert.ok(afterRace.settledAmountPaisa <= afterRace.assessedAmountPaisa);
            assert.equal(afterRace.settledAmountPaisa, 72525);
            const successRace = concurrent.find((result) => result.status === 201).body.data;
            assert.ok(successRace.transactionId !== first.body.data.transactionId);
        });

        await t.test('duplicate normalized bank references are rejected across concurrent liabilities', { timeout }, async () => {
            const liabilityB = await models.FeeLiability.findOne({ studentId: studentB._id }).lean();
            const liabilityC = await models.FeeLiability.findOne({ studentId: studentC._id }).lean();
            const duplicateReference = `  ${unique('bank-reference')}  `;
            const results = await Promise.all([
                settle(liabilityB._id, '1.00', unique('bank-key-b'), 'Bank Transfer', duplicateReference),
                settle(liabilityC._id, '1.00', unique('bank-key-c'), 'Bank Deposit', duplicateReference.toLowerCase())
            ]);
            assert.deepEqual(results.map((result) => result.status).sort(), [201, 409],
                `Unique bank-reference index must admit one concurrent writer: ${results.map(responseSummary)}`);
            const persisted = await models.Payment.find({ recordType: 'fee_settlement', bankReferenceNormalized: duplicateReference.trim().toUpperCase() }).lean();
            assert.equal(persisted.length, 1);
            assert.equal(persisted[0].bankReferenceNormalized, duplicateReference.trim().toUpperCase());
            const liabilityBNow = await models.FeeLiability.findById(liabilityB._id).lean();
            const liabilityCNow = await models.FeeLiability.findById(liabilityC._id).lean();
            assert.equal(liabilityBNow.settledAmountPaisa + liabilityCNow.settledAmountPaisa, 100);
        });

        await t.test('Activity failure rolls back settlement, liability balance and payment counter', { timeout }, async () => {
            const liability = await models.FeeLiability.findOne({ studentId: studentB._id }).lean();
            const beforeBalance = liability.settledAmountPaisa;
            const beforePayments = await models.Payment.countDocuments({ studentId: studentB._id, recordType: 'fee_settlement' });
            const beforeCounter = await initialCounter();
            const originalCreate = models.Activity.create;
            try {
                models.Activity.create = function failFinancialActivity(documents, options) {
                    const entry = Array.isArray(documents) ? documents[0] : documents;
                    if (entry?.action === 'fee_settlement.record') throw new Error('controlled financial Activity failure');
                    return originalCreate.apply(this, arguments);
                };
                const failed = await settle(liability._id, '2.00', unique('rollback'));
                expectStatus(failed, 500, 'Required Activity failure aborts settlement');
            } finally {
                models.Activity.create = originalCreate;
            }
            assert.equal((await models.FeeLiability.findById(liability._id).lean()).settledAmountPaisa, beforeBalance);
            assert.equal(await models.Payment.countDocuments({ studentId: studentB._id, recordType: 'fee_settlement' }), beforePayments);
            assert.equal((await initialCounter()).sequence, beforeCounter.sequence,
                'Counter allocation in the aborted transaction is rolled back.');
        });

        await t.test('receipt privacy, Admin-only concurrent reversal and preserved settlement history', { timeout }, async () => {
            const liability = await models.FeeLiability.findOne({ studentId: studentA._id }).lean();
            const original = await models.Payment.findOne({ studentId: studentA._id, recordType: 'fee_settlement', idempotencyKey: { $exists: true } }).sort({ createdAt: 1 }).lean();
            assert.ok(original);
            const own = await call('/api/fees/receipts/me', { token: studentAActor.token });
            expectStatus(own, 200, 'Student can view their receipt list');
            assert.ok(own.body.data.some((receipt) => receipt.transactionId === original.transactionId));
            assert.equal(own.body.data.some((receipt) => Object.hasOwn(receipt, 'idempotencyKey')), false,
                'Private idempotency keys are not present in receipt projections.');
            expectStatus(await call(`/api/fees/receipts/${original.transactionId}`, { token: studentBActor.token }), 404,
                'A different Student cannot access this receipt');
            const ownReceipt = await call(`/api/fees/receipts/${original.transactionId}`, { token: studentAActor.token });
            expectStatus(ownReceipt, 200, 'Receipt owner can retrieve receipt details');
            assert.equal(ownReceipt.body.data.student.registrationNumber, studentA.registrationNumber);
            assert.equal(ownReceipt.body.data.fee.category, 'Hostel Accommodation Fee');
            expectStatus(await call('/api/fees/receipts', { token: actors.office_staff.token }), 200,
                'Office Staff can list receipts');
            expectStatus(await call(`/api/fees/settlements/${original.transactionId}/reverse`, {
                method: 'POST', token: actors.office_staff.token, body: { reason: 'Not authorized.' }
            }), 403, 'Office Staff cannot reverse settlements');

            const reversals = await Promise.all([1, 2].map(() => call(`/api/fees/settlements/${original.transactionId}/reverse`, {
                method: 'POST', token: actors.admin.token, body: { reason: 'Duplicate receipt correction.' }
            })));
            assert.deepEqual(reversals.map((result) => result.status).sort(), [200, 409],
                `Concurrent reversal permits one winner: ${reversals.map(responseSummary)}`);
            const persisted = await models.Payment.findById(original._id).lean();
            assert.equal(persisted.status, 'Reversed');
            assert.equal(String(persisted.reversal.reversedBy), String(actors.admin.user._id));
            assert.equal(persisted.reversal.reason, 'Duplicate receipt correction.');
            assert.ok(persisted.reversal.reversedAt instanceof Date);
            const expectedBalance = (await models.Payment.aggregate([
                { $match: { feeLiabilityId: liability._id, recordType: 'fee_settlement', status: 'Paid' } },
                { $group: { _id: null, total: { $sum: '$amountPaisa' } } }
            ]))[0]?.total || 0;
            assert.equal((await models.FeeLiability.findById(liability._id).lean()).settledAmountPaisa, expectedBalance);
            expectStatus(await call(`/api/fees/settlements/${original.transactionId}/reverse`, {
                method: 'POST', token: actors.admin.token, body: { reason: 'Repeated reversal.' }
            }), 409, 'Repeated reversal is rejected');
            assert.equal(await models.Activity.countDocuments({ action: 'fee_settlement.reverse', resourceId: String(original._id) }), 1);
        });

        await t.test('structure update races assessment safely; closure blocks new assessment but not settlement', { timeout }, async () => {
            const raceStructureResponse = await createStructure(structureInput({ name: 'Concurrent structure', amount: '100.00' }));
            expectStatus(raceStructureResponse, 201, 'Admin creates a structure for the configuration race');
            const raceStructureId = raceStructureResponse.body.data._id;
            const race = await Promise.all([
                assess(studentC, raceStructureId),
                call(`/api/fees/structures/${raceStructureId}`, {
                    method: 'PATCH', token: actors.admin.token,
                    body: { amount: '125.00', isActive: false }
                })
            ]);
            assert.ok([201, 409].includes(race[0].status), `Assessment race outcome: ${responseSummary(race[0])}`);
            assert.ok([200, 409].includes(race[1].status), `Structure edit race outcome: ${responseSummary(race[1])}`);
            const racedLiability = await models.FeeLiability.findOne({ studentId: studentC._id, feeStructureId: raceStructureId }).lean();
            if (race[0].status === 201) {
                fixtures.track('FeeLiability', race[0].body.data._id);
                assert.ok(racedLiability);
                assert.ok([10000, 12500].includes(racedLiability.assessedAmountPaisa));
                assert.equal(racedLiability.currency, 'PKR');
            } else assert.equal(racedLiability, null, 'A rejected assessment leaves no partial liability.');

            const sessionRaceStructure = await createStructure(structureInput({ name: 'Session close race', amount: '75.00' }));
            expectStatus(sessionRaceStructure, 201, 'Admin creates a structure for the session-close race');
            const closureRace = await Promise.all([
                assess(studentD, sessionRaceStructure.body.data._id),
                call(`/api/academic-sessions/${newSession._id}/close`, { method: 'POST', token: actors.admin.token, body: {} })
            ]);
            assert.ok([201, 409].includes(closureRace[0].status), `Assessment versus closure: ${responseSummary(closureRace[0])}`);
            expectStatus(closureRace[1], 200, 'Active session closes during the competing assessment');
            const racedStudentD = await models.FeeLiability.findOne({ studentId: studentD._id, feeStructureId: sessionRaceStructure.body.data._id }).lean();
            if (closureRace[0].status === 201) {
                fixtures.track('FeeLiability', closureRace[0].body.data._id);
                assert.ok(racedStudentD, 'Assessment committed before closure and remains historical.');
            } else assert.equal(racedStudentD, null, 'Closure winning prevents a new assessment.');
            assert.equal((await models.AcademicSession.findById(newSession._id).lean()).status, 'Closed');
            expectStatus(await assess(studentD, sessionRaceStructure.body.data._id), 409,
                'New assessments are rejected without an Active session');

            const liabilityB = await models.FeeLiability.findOne({ studentId: studentB._id }).lean();
            const postCloseSettlement = await settle(liabilityB._id, '10.00', unique('after-close'));
            expectStatus(postCloseSettlement, 201, 'Existing liability may be settled after the session closes');
            assert.equal((await models.FeeLiability.findById(liabilityB._id).lean()).settledAmountPaisa,
                liabilityB.settledAmountPaisa + 1000);
            const afterPartial = await models.FeeLiability.findById(liabilityB._id).lean();
            const remainingPaisa = afterPartial.assessedAmountPaisa - afterPartial.settledAmountPaisa;
            const fullAmount = `${Math.floor(remainingPaisa / 100)}.${String(remainingPaisa % 100).padStart(2, '0')}`;
            const fullSettlement = await settle(liabilityB._id, fullAmount, unique('full-after-close'));
            expectStatus(fullSettlement, 201, 'Remaining liability can be settled in full after session closure');
            assert.equal(fullSettlement.body.data.amountPaisa, remainingPaisa);
            const fullySettled = await models.FeeLiability.findById(liabilityB._id).lean();
            assert.equal(fullySettled.settledAmountPaisa, fullySettled.assessedAmountPaisa);
            assert.equal(fullySettled.assessedAmountPaisa - fullySettled.settledAmountPaisa, 0);
        });

        await t.test('legacy Payment endpoints retain separate behavior and cannot forge or edit managed settlements', { timeout }, async () => {
            const legacy = await call('/api/payments', {
                method: 'POST', token: actors.admin.token,
                body: {
                    student: studentA.name, reg: studentA.registrationNumber,
                    description: 'Legacy integration payment', amount: 1.25, date: '2026-12-10'
                }
            });
            expectStatus(legacy, 201, 'Existing legacy payment endpoint remains usable');
            fixtures.track('Payment', legacy.body.data._id);
            assert.equal(legacy.body.data.amount, 1.25);
            assert.equal(legacy.body.data.recordType, 'legacy');
            expectStatus(await call('/api/payments', {
                method: 'POST', token: actors.admin.token,
                body: {
                    student: studentA.name, reg: studentA.registrationNumber,
                    description: 'Forged settlement', amount: 1.25, date: '2026-12-10', recordType: 'fee_settlement',
                    amountPaisa: 125, currency: 'PKR', feeLiabilityId: String((await models.FeeLiability.findOne({ studentId: studentA._id }).lean())._id)
                }
            }), 400, 'Legacy API rejects attempts to forge a managed settlement');

            const managed = await models.Payment.findOne({ studentId: studentA._id, recordType: 'fee_settlement' }).lean();
            assert.ok(managed);
            const beforeManaged = { status: managed.status, amountPaisa: managed.amountPaisa };
            const attemptedUpdate = await call(`/api/payments/${managed._id}`, {
                method: 'PATCH', token: actors.admin.token, body: { status: managed.status === 'Paid' ? 'Overdue' : 'Paid' }
            });
            assert.ok([400, 404].includes(attemptedUpdate.status), `Legacy update cannot modify managed Payment: ${responseSummary(attemptedUpdate)}`);
            const afterManaged = await models.Payment.findById(managed._id).lean();
            assert.equal(afterManaged.status, beforeManaged.status);
            assert.equal(afterManaged.amountPaisa, beforeManaged.amountPaisa);
            const legacyList = await call('/api/payments', { token: actors.admin.token });
            expectStatus(legacyList, 200, 'Legacy payment listing remains available');
            assert.ok(legacyList.body.data.some((payment) => String(payment._id) === String(legacy.body.data._id)));
            assert.equal(legacyList.body.data.some((payment) => payment.recordType === 'fee_settlement'), false,
                'Legacy payment totals and listing remain separate from managed fee settlements.');
        });

        const liabilities = await models.FeeLiability.find({ studentId: { $in: studentIds } }).lean();
        for (const liability of liabilities) {
            const paid = await models.Payment.aggregate([
                { $match: { feeLiabilityId: liability._id, recordType: 'fee_settlement', status: 'Paid' } },
                { $group: { _id: null, total: { $sum: '$amountPaisa' } } }
            ]);
            assert.equal(liability.settledAmountPaisa, paid[0]?.total || 0,
                `Liability ${liability._id} reconciles to non-reversed settlements.`);
            assert.ok(Number.isSafeInteger(liability.settledAmountPaisa));
            assert.ok(liability.settledAmountPaisa >= 0 && liability.settledAmountPaisa <= liability.assessedAmountPaisa);
        }

        const fixturePaymentIds = await models.Payment.find({ studentId: { $in: studentIds } }).select('_id transactionId').lean();
        for (const payment of fixturePaymentIds) fixtures.track('Payment', payment._id);
        const fixtureLiabilityIds = await models.FeeLiability.find({ studentId: { $in: studentIds } }).select('_id').lean();
        for (const liability of fixtureLiabilityIds) fixtures.track('FeeLiability', liability._id);
        const fixtureStructureIds = await models.FeeStructure.find({ academicSessionId: newSession._id }).select('_id').lean();
        for (const structure of fixtureStructureIds) fixtures.track('FeeStructure', structure._id);

        const paymentCounter = await models.IdentifierCounter.findById(IDENTIFIERS.payment.counterId).lean();
        const maintenanceCounter = await models.IdentifierCounter.findById(IDENTIFIERS.maintenance.counterId).lean();
        assert.ok(Number.isSafeInteger(paymentCounter.sequence) && paymentCounter.sequence >= 474,
            'Legitimate payment allocations advance and never reset the pre-suite counter.');
        assert.equal(maintenanceCounter.sequence, maintenanceCounterAtStart.sequence,
            'Financial fixtures do not allocate maintenance identifiers or reset the pre-suite counter.');
        assert.equal(await db.collection('identitymigrationmetadata').countDocuments({ _id: 'canonical-identity-v1', state: 'complete' }), 1);
    });
});
