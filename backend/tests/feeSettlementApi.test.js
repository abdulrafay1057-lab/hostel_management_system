'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const { createFeeSettlementController, normalizeBankReference } = require('../controllers/feeSettlementController');
const legacyPaymentController = require('../controllers/paymentController');
const PaymentModel = require('../models/Payment');
const StudentModel = require('../models/Student');

const oid = () => new mongoose.Types.ObjectId();
const same = (a, b) => String(a) === String(b);
const clone = (value) => {
    if (value instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(String(value));
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(clone);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clone(entry)]));
    return value;
};
const matches = (record, filter = {}) => Object.entries(filter).every(([key, value]) => {
    const actual = record?.[key];
    if (value && typeof value === 'object' && !(value instanceof mongoose.Types.ObjectId) && !(value instanceof Date)) {
        if ('$ne' in value) return !same(actual, value.$ne);
        if ('$exists' in value) return (actual !== undefined) === value.$exists;
        if ('$gte' in value) return actual >= value.$gte;
        if ('$lte' in value) return actual <= value.$lte;
    }
    return same(actual, value);
});
const query = (resolver) => {
    let sortSpec; let skip = 0; let limit = Infinity;
    const q = {
        session: () => q, select: () => q, lean: () => q,
        sort(value) { sortSpec = value; return q; },
        skip(value) { skip = value; return q; },
        limit(value) { limit = value; return q; },
        then(resolve, reject) {
            return Promise.resolve().then(() => {
                const value = resolver();
                if (!Array.isArray(value)) return value;
                let rows = value.slice();
                if (sortSpec) rows.sort((a, b) => (b.createdAt - a.createdAt) || String(b._id).localeCompare(String(a._id)));
                return rows.slice(skip, skip + limit);
            }).then(resolve, reject);
        }
    };
    return q;
};

const fixture = ({ activityFailure = false, amountPaisa = 10000 } = {}) => {
    const student = { _id: oid(), name: 'Fictional Student', registrationNumber: 'QAU-1001' };
    const session = { _id: oid(), name: 'Fall 2027', status: 'Closed' };
    const liability = {
        _id: oid(), studentId: student._id, academicSessionId: session._id, feeStructureId: oid(),
        assessedAmountPaisa: amountPaisa, settledAmountPaisa: 0, category: 'Utility Fee',
        description: 'Utility contribution', dueDate: new Date('2027-11-01T00:00:00.000Z')
    };
    const state = { student, session, liability, payments: [], activities: [], counter: 0, activityFailure };
    let transactionChain = Promise.resolve();
    const transaction = async (work) => {
        const previous = transactionChain;
        let release;
        transactionChain = new Promise((resolve) => { release = resolve; });
        await previous;
        const snapshot = clone({ liability: state.liability, payments: state.payments, activities: state.activities, counter: state.counter });
        try { return await work({ transaction: true }); }
        catch (error) { Object.assign(state, snapshot); throw error; }
        finally { release(); }
    };
    const Payment = {
        findOne: (filter) => query(() => state.payments.find((record) => matches(record, filter)) || null),
        find: (filter) => query(() => state.payments.filter((record) => matches(record, filter))),
        countDocuments: async (filter) => state.payments.filter((record) => matches(record, filter)).length,
        async create(rows, options) {
            assert.ok(options.session);
            const candidate = rows[0];
            if (state.payments.some((record) => record.idempotencyKey === candidate.idempotencyKey
                || (candidate.bankReferenceNormalized && record.bankReferenceNormalized === candidate.bankReferenceNormalized))) {
                const error = new Error('duplicate key'); error.code = 11000; throw error;
            }
            const record = { ...candidate, _id: oid(), createdAt: new Date(), updatedAt: new Date() };
            state.payments.push(record);
            return [record];
        },
        async findOneAndUpdate(filter, update, options) {
            assert.ok(options.session);
            const record = state.payments.find((item) => matches(item, filter));
            if (!record) return null;
            Object.assign(record, update.$set || {});
            return record;
        }
    };
    const Liability = {
        findById: (id) => query(() => same(id, liability._id) ? state.liability : null),
        async findOneAndUpdate(filter, update, options) {
            assert.ok(options.session);
            if (!matches(state.liability, filter)) return null;
            state.liability.settledAmountPaisa += update.$inc.settledAmountPaisa;
            return state.liability;
        }
    };
    const Student = { findById: (id) => query(() => same(id, student._id) ? state.student : null) };
    const AcademicSession = { findById: (id) => query(() => same(id, session._id) ? state.session : null) };
    const allocate = async (kind, { session: transactionSession }) => {
        assert.equal(kind, 'payment'); assert.ok(transactionSession);
        state.counter += 1;
        return `TX-${1042 + state.counter}`;
    };
    const logActivity = async (_text, _tone, options) => {
        assert.ok(options.session); assert.equal(options.required, true);
        if (state.activityFailure) throw new Error('activity failure');
        state.activities.push(options);
    };
    const controller = createFeeSettlementController({ Payment, FeeLiability: Liability, Student, AcademicSession, withTransaction: transaction, allocateIdentifier: allocate, logActivity, now: () => new Date('2027-11-03T08:30:00.000Z') });
    const invoke = async (handler, user, body = {}, { liabilityId, transactionId, key, query: queryParams = {} } = {}) => {
        const res = { statusCode: 200, payload: null, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
        await handler({ user, body, params: { liabilityId: String(liability._id), transactionId, ...(liabilityId ? { liabilityId } : {}) }, query: queryParams, headers: key ? { 'idempotency-key': key } : {}, get(name) { return name.toLowerCase() === 'idempotency-key' ? key : undefined; } }, res);
        return res;
    };
    return { state, controller, invoke, student, session, liability };
};

const actor = (role) => ({ _id: oid(), role });
const cash = (amount) => ({ amount, method: 'Cash' });

test('settlement records exact partial and final paisa amounts after session closure', async () => {
    const f = fixture();
    const office = actor('office_staff');
    const unauthorized = await f.invoke(f.controller.recordSettlement, actor('student'), cash('1.00'), { key: 'student-key-1' });
    assert.equal(unauthorized.statusCode, 403);
    const first = await f.invoke(f.controller.recordSettlement, office, cash('25.25'), { key: 'settlement-key-1' });
    assert.equal(first.statusCode, 201);
    assert.equal(first.payload.data.amountPaisa, 2525);
    assert.equal(first.payload.data.academicSession.name, 'Fall 2027');
    assert.equal(f.state.liability.settledAmountPaisa, 2525);
    const last = await f.invoke(f.controller.recordSettlement, office, cash('74.75'), { key: 'settlement-key-2' });
    assert.equal(last.statusCode, 201);
    assert.equal(f.state.liability.settledAmountPaisa, 10000);
    assert.deepEqual(f.state.payments.map((payment) => payment.transactionId), ['TX-1043', 'TX-1044']);
    assert.ok(f.state.payments.every((payment) => payment.recordType === 'fee_settlement' && payment.amount === undefined));
    assert.equal(f.state.activities.length, 2);
});

test('cash idempotency replays without charging twice and rejects conflicting key reuse', async () => {
    const f = fixture();
    const admin = actor('admin');
    const [first, replay] = await Promise.all([
        f.invoke(f.controller.recordSettlement, admin, cash('10.00'), { key: 'idempotent-1' }),
        f.invoke(f.controller.recordSettlement, admin, cash('10'), { key: 'idempotent-1' })
    ]);
    assert.deepEqual([first.statusCode, replay.statusCode].sort(), [200, 201]);
    assert.equal([first, replay].find((result) => result.statusCode === 200).payload.replayed, true);
    assert.equal(f.state.liability.settledAmountPaisa, 1000);
    assert.equal(f.state.payments.length, 1);
    assert.equal(f.state.counter, 1);
    assert.equal(f.state.activities.length, 1);
    const conflict = await f.invoke(f.controller.recordSettlement, admin, cash('11'), { key: 'idempotent-1' });
    assert.equal(conflict.statusCode, 409);
    assert.equal(f.state.liability.settledAmountPaisa, 1000);
});

test('concurrent partial payments cannot over-settle the same liability', async () => {
    const f = fixture();
    const office = actor('office_staff');
    const results = await Promise.all([
        f.invoke(f.controller.recordSettlement, office, cash('60.00'), { key: 'concurrent-1' }),
        f.invoke(f.controller.recordSettlement, office, cash('60.00'), { key: 'concurrent-2' })
    ]);
    assert.deepEqual(results.map((result) => result.statusCode).sort(), [201, 409]);
    assert.equal(f.state.liability.settledAmountPaisa, 6000);
    assert.equal(f.state.payments.length, 1);
});

test('normalized bank references are required and duplicate references are rejected', async () => {
    assert.equal(normalizeBankReference('  ref   7 '), 'REF 7');
    const f = fixture();
    const admin = actor('admin');
    const first = await f.invoke(f.controller.recordSettlement, admin, { amount: '20', method: 'Bank Transfer', bankReference: ' bank 001 ' }, { key: 'bank-key-01' });
    const duplicate = await f.invoke(f.controller.recordSettlement, admin, { amount: '20', method: 'Bank Deposit', bankReference: 'BANK 001' }, { key: 'bank-key-02' });
    const missing = await f.invoke(f.controller.recordSettlement, admin, { amount: '5', method: 'Bank Deposit' }, { key: 'bank-key-03' });
    assert.equal(first.statusCode, 201);
    assert.equal(duplicate.statusCode, 409);
    assert.equal(missing.statusCode, 400);
    assert.equal(f.state.payments.length, 1);
    assert.equal(f.state.liability.settledAmountPaisa, 2000);
});

test('invalid, excessive and overpayment amounts are rejected before financial writes', async () => {
    const f = fixture();
    for (const amount of ['0', '-1', '1.001', '90071992547409.92', 0]) {
        const response = await f.invoke(f.controller.recordSettlement, actor('admin'), cash(amount), { key: `invalid-${String(amount).replace(/\W/g, 'x')}key` });
        assert.equal(response.statusCode, 400);
    }
    const over = await f.invoke(f.controller.recordSettlement, actor('admin'), cash('100.01'), { key: 'overpay-key-1' });
    assert.equal(over.statusCode, 409);
    assert.equal(f.state.payments.length, 0);
    assert.equal(f.state.liability.settledAmountPaisa, 0);
});

test('only Admin can reverse once; reversal preserves original settlement and restores outstanding balance', async () => {
    const f = fixture();
    const created = await f.invoke(f.controller.recordSettlement, actor('office_staff'), cash('40'), { key: 'reverse-key-1' });
    const transactionId = created.payload.data.transactionId;
    const forbidden = await f.invoke(f.controller.reverseSettlement, actor('office_staff'), { reason: 'Duplicate entry' }, { transactionId });
    assert.equal(forbidden.statusCode, 403);
    const missingReason = await f.invoke(f.controller.reverseSettlement, actor('admin'), {}, { transactionId });
    assert.equal(missingReason.statusCode, 400);
    const reversals = await Promise.all([
        f.invoke(f.controller.reverseSettlement, actor('admin'), { reason: 'Entered against the wrong liability.' }, { transactionId }),
        f.invoke(f.controller.reverseSettlement, actor('admin'), { reason: 'Duplicate reversal attempt.' }, { transactionId })
    ]);
    assert.deepEqual(reversals.map((result) => result.statusCode).sort(), [200, 409]);
    const reversed = reversals.find((result) => result.statusCode === 200);
    assert.equal(reversed.payload.data.status, 'Reversed');
    assert.equal(f.state.payments.length, 1);
    assert.equal(f.state.payments[0].status, 'Reversed');
    assert.equal(f.state.payments[0].reversal.reason, 'Entered against the wrong liability.');
    assert.equal(f.state.liability.settledAmountPaisa, 0);
});

test('required Activity failures roll back settlement and reversal state', async () => {
    const f = fixture({ activityFailure: true });
    const failed = await f.invoke(f.controller.recordSettlement, actor('admin'), cash('25'), { key: 'rollback-key-1' });
    assert.equal(failed.statusCode, 500);
    assert.equal(f.state.payments.length, 0);
    assert.equal(f.state.liability.settledAmountPaisa, 0);
    assert.equal(f.state.counter, 0);
    f.state.activityFailure = false;
    const created = await f.invoke(f.controller.recordSettlement, actor('admin'), cash('25'), { key: 'rollback-key-2' });
    f.state.activityFailure = true;
    const failedReverse = await f.invoke(f.controller.reverseSettlement, actor('admin'), { reason: 'Correction requested.' }, { transactionId: created.payload.data.transactionId });
    assert.equal(failedReverse.statusCode, 500);
    assert.equal(f.state.payments[0].status, 'Paid');
    assert.equal(f.state.payments[0].reversal, undefined);
    assert.equal(f.state.liability.settledAmountPaisa, 2500);
});

test('receipt list and detail are Student-owned and do not return legacy payments', async () => {
    const f = fixture();
    const created = await f.invoke(f.controller.recordSettlement, actor('admin'), cash('10'), { key: 'receipt-key-1' });
    f.state.payments.push({ _id: oid(), recordType: 'legacy', transactionId: 'TX-legacy' });
    const student = actor('student'); student.studentId = f.student._id;
    const own = await f.invoke(f.controller.listOwnReceipts, student);
    assert.equal(own.statusCode, 200);
    assert.equal(own.payload.total, 1);
    assert.equal(own.payload.data[0].recordType, 'fee_settlement');
    const foreign = actor('student'); foreign.studentId = oid();
    const denied = await f.invoke(f.controller.getReceipt, foreign, {}, { transactionId: created.payload.data.transactionId });
    assert.equal(denied.statusCode, 404);
    const ownDetail = await f.invoke(f.controller.getReceipt, student, {}, { transactionId: created.payload.data.transactionId });
    assert.equal(ownDetail.statusCode, 200);
    assert.equal(ownDetail.payload.data.student.registrationNumber, 'QAU-1001');
    assert.equal((await f.invoke(f.controller.listAuthorizedReceipts, actor('warden'))).statusCode, 403);
});

test('legacy Payment APIs exclude managed settlements and reject forged settlement fields', async () => {
    const originals = { find: PaymentModel.find, update: PaymentModel.findOneAndUpdate, student: StudentModel.findOne };
    let listFilter; let updateFilter; let studentLookups = 0;
    PaymentModel.find = (filter) => { listFilter = filter; return { sort: async () => [] }; };
    PaymentModel.findOneAndUpdate = async (filter) => { updateFilter = filter; return null; };
    StudentModel.findOne = async () => { studentLookups += 1; return null; };
    try {
        const listRes = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
        await legacyPaymentController.getPayments({ user: actor('admin') }, listRes);
        assert.equal(listRes.code, 200);
        assert.deepEqual(listFilter, { recordType: { $ne: 'fee_settlement' } });

        const updateRes = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
        await legacyPaymentController.updatePaymentStatus({ user: actor('office_staff'), params: { id: new mongoose.Types.ObjectId().toString() }, body: { status: 'Paid' } }, updateRes);
        assert.equal(updateRes.code, 404);
        assert.deepEqual(updateFilter.recordType, { $ne: 'fee_settlement' });

        const forgedRes = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
        await legacyPaymentController.createPayment({ user: actor('office_staff'), body: {
            student: 'Student', reg: 'REG-1', description: 'Legacy', amount: 10, date: '2027-11-03', feeLiabilityId: new mongoose.Types.ObjectId()
        } }, forgedRes);
        assert.equal(forgedRes.code, 400);
        assert.equal(studentLookups, 0);
    } finally {
        PaymentModel.find = originals.find;
        PaymentModel.findOneAndUpdate = originals.update;
        StudentModel.findOne = originals.student;
    }
});
