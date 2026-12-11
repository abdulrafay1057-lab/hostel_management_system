'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const FeeStructure = require('../models/FeeStructure');
const FeeLiability = require('../models/FeeLiability');
const Payment = require('../models/Payment');
const { REQUIRED_INDEXES } = require('../config/indexReadiness');
const { CORE_COLLECTIONS } = require('../utils/identityMigration');
const {
    FEE_CATEGORIES, FEE_CURRENCY, calculateFeeBalance, normalizeFeeStructureChanges,
    parsePkrAmountToPaisa
} = require('../utils/feeDomain');

test('PKR decimal input converts exactly to safe integer paisa', () => {
    assert.equal(parsePkrAmountToPaisa('25000'), 2500000);
    assert.equal(parsePkrAmountToPaisa('1.2'), 120);
    assert.equal(parsePkrAmountToPaisa(0.01), 1);
    for (const value of ['0', '-1', '1.001', '1e3', 'NaN', ' 2.00x', '90071992547409.92', 0, -1, Infinity, null]) {
        assert.throws(() => parsePkrAmountToPaisa(value), { status: 400 });
    }
});

test('fee structures validate allowlisted PKR category, bounded text and date-only due dates', async () => {
    const values = normalizeFeeStructureChanges({
        name: 'Tuition', category: 'Admission Fee', description: 'Term charge', amount: '250.50',
        dueDate: '2027-02-28'
    }, { creating: true });
    assert.equal(values.amountPaisa, 25050);
    assert.equal(values.currency, FEE_CURRENCY);
    assert.equal(values.dueDate.toISOString(), '2027-02-28T00:00:00.000Z');
    assert.deepEqual(FEE_CATEGORIES, ['Hostel Accommodation Fee', 'Admission Fee', 'Security Deposit', 'Utility Fee', 'Other']);

    const structure = new FeeStructure({
        ...values, academicSessionId: new mongoose.Types.ObjectId(), createdBy: new mongoose.Types.ObjectId(), updatedBy: new mongoose.Types.ObjectId()
    });
    assert.equal(await structure.validate().then(() => true), true);
    structure.amountPaisa = Number.MAX_SAFE_INTEGER + 1;
    await assert.rejects(structure.validate(), mongoose.Error.ValidationError);
});

test('liability snapshots, balance bounds and due-date overdue boundary are consistent', async () => {
    const studentId = new mongoose.Types.ObjectId();
    const sessionId = new mongoose.Types.ObjectId();
    const structureId = new mongoose.Types.ObjectId();
    const assessedBy = new mongoose.Types.ObjectId();
    const dueDate = new Date('2026-12-10T00:00:00.000Z');
    const liability = new FeeLiability({
        studentId, academicSessionId: sessionId, feeStructureId: structureId,
        assessedAmountPaisa: 10000, category: 'Utility Fee', description: 'December utilities',
        dueDate, assessedBy, assessedAt: new Date('2026-12-09T10:00:00.000Z')
    });
    assert.equal(liability.settledAmountPaisa, 0);
    assert.equal(liability.outstandingAmountPaisa, 10000);
    assert.equal(await liability.validate().then(() => true), true);
    assert.deepEqual(calculateFeeBalance(liability, new Date('2026-12-10T18:59:59.999Z')),
        { outstandingAmountPaisa: 10000, overdueAmountPaisa: 0 });
    assert.deepEqual(calculateFeeBalance(liability, new Date('2026-12-10T19:00:00.000Z')),
        { outstandingAmountPaisa: 10000, overdueAmountPaisa: 10000 });
    assert.deepEqual(calculateFeeBalance({ ...liability.toObject(), settledAmountPaisa: 10000 }, new Date('2026-12-11T00:00:00Z')),
        { outstandingAmountPaisa: 0, overdueAmountPaisa: 0 });
    liability.settledAmountPaisa = 10001;
    await assert.rejects(liability.validate(), mongoose.Error.ValidationError);
});

test('required fee indexes enforce one assessment per Student/session/structure', () => {
    assert.equal(CORE_COLLECTIONS.FeeStructure, FeeStructure.collection.collectionName);
    assert.equal(CORE_COLLECTIONS.FeeLiability, FeeLiability.collection.collectionName);
    assert.deepEqual(REQUIRED_INDEXES.filter(({ model }) => model === 'FeeStructure' || model === 'FeeLiability').map(({ model, keys, unique }) => ({ model, keys, unique })), [
        { model: 'FeeStructure', keys: { academicSessionId: 1, isActive: 1, dueDate: 1, _id: -1 }, unique: false },
        { model: 'FeeLiability', keys: { studentId: 1, academicSessionId: 1, feeStructureId: 1 }, unique: true },
        { model: 'FeeLiability', keys: { studentId: 1, dueDate: 1, _id: -1 }, unique: false },
        { model: 'FeeLiability', keys: { academicSessionId: 1, dueDate: 1, _id: -1 }, unique: false }
    ]);
    const liabilityIndexes = FeeLiability.schema.indexes();
    assert.equal(liabilityIndexes.find(([keys]) => keys.feeStructureId)?.[1].unique, true);
    const structureIndexes = FeeStructure.schema.indexes();
    assert.equal(structureIndexes.some(([keys]) => keys.academicSessionId && keys.isActive), true);
});

test('managed settlement Payment records require immutable integer-paisa and receipt identity fields', async () => {
    const payment = new Payment({
        recordType: 'fee_settlement', transactionId: 'TX-1043', student: 'Fictional Student', reg: 'QAU-1001',
        description: 'Utility contribution', studentId: new mongoose.Types.ObjectId(), amountPaisa: 125,
        currency: 'PKR', feeLiabilityId: new mongoose.Types.ObjectId(), academicSessionId: new mongoose.Types.ObjectId(),
        feeStructureId: new mongoose.Types.ObjectId(), method: 'Cash', idempotencyKey: 'settlement-key-1',
        receivedAt: new Date('2027-11-03T08:30:00Z'), receivedBy: new mongoose.Types.ObjectId(), date: '2027-11-03', status: 'Paid'
    });
    assert.equal(await payment.validate().then(() => true), true);
    const invalidPaisa = payment.toObject();
    invalidPaisa.amountPaisa = 1.5;
    await assert.rejects(new Payment(invalidPaisa).validate(), mongoose.Error.ValidationError);
    const bankPayment = payment.toObject();
    bankPayment.method = 'Bank Transfer';
    bankPayment.bankReferenceNormalized = undefined;
    await assert.rejects(new Payment(bankPayment).validate(), mongoose.Error.ValidationError);

    const indexes = Payment.schema.indexes();
    assert.ok(indexes.some(([keys, options]) => keys.idempotencyKey === 1 && options.unique && options.partialFilterExpression?.recordType === 'fee_settlement'));
    assert.ok(indexes.some(([keys, options]) => keys.bankReferenceNormalized === 1 && options.unique && options.partialFilterExpression?.bankReferenceNormalized?.$type === 'string'));
    assert.ok(indexes.some(([keys]) => keys.feeLiabilityId === 1 && keys.createdAt === -1));
    assert.ok(indexes.some(([keys]) => keys.studentId === 1 && keys.recordType === 1 && keys.createdAt === -1));
});
