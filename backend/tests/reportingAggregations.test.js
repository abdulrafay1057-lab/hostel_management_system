'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    campusDateStart, parseReportFilters, rangeMatch, summarizeFinancial, summarizeStatuses, toCsv
} = require('../utils/reportingAggregations');

test('report date filters preserve campus calendar days as half-open UTC ranges', () => {
    const filters = parseReportFilters({ from: '2026-12-05', to: '2026-12-06' });
    assert.equal(filters.startAt.toISOString(), '2026-12-04T19:00:00.000Z');
    assert.equal(filters.endBefore.toISOString(), '2026-12-06T19:00:00.000Z');
    assert.deepEqual(rangeMatch(filters, 'receivedAt'), {
        receivedAt: { $gte: filters.startAt, $lt: filters.endBefore }
    });
    assert.equal(campusDateStart(new Date('2026-12-05T19:30:00.000Z')).toISOString(), '2026-12-05T19:00:00.000Z');
});

test('report filters reject invalid dates, reversed ranges and unsupported filters', () => {
    assert.throws(() => parseReportFilters({ from: '2026-02-30' }), /valid YYYY-MM-DD/);
    assert.throws(() => parseReportFilters({ from: '2026-12-07', to: '2026-12-06' }), /on or before/);
    assert.throws(() => parseReportFilters({ studentId: 'a'.repeat(24) }), /Unsupported report filter/);
});

test('financial summary uses integer paisa and handles empty and zero-assessment data', () => {
    assert.deepEqual(summarizeFinancial(), {
        currency: 'PKR',
        current: {
            assessedAmountPaisa: 0, grossCollectedPaisa: 0, reversedAmountPaisa: 0,
            netCollectedPaisa: 0, outstandingAmountPaisa: 0, overdueAmountPaisa: 0,
            collectionRatePercent: 0, liabilityCount: 0
        },
        period: { grossCollectedPaisa: 0, reversedAmountPaisa: 0, netActivityPaisa: 0, settlementCount: 0, reversalCount: 0 },
        legacyPayments: { count: 0, amountTotal: 0, currency: 'unspecified legacy unit' }
    });
    const result = summarizeFinancial({
        current: { assessedAmountPaisa: 10000, settledAmountPaisa: 7500, outstandingAmountPaisa: 2500, overdueAmountPaisa: 1000, grossCollectedPaisa: 9000, reversedPaisa: 1500, liabilityCount: 2 },
        receipts: { amountPaisa: 2000, count: 2 }, reversals: { amountPaisa: 500, count: 1 }, legacy: { count: 3, amountTotal: 175 }
    });
    assert.equal(result.current.netCollectedPaisa, 7500);
    assert.equal(result.current.collectionRatePercent, 75);
    assert.equal(result.current.outstandingAmountPaisa, 2500);
    assert.equal(result.period.netActivityPaisa, 1500);
    assert.equal(result.legacyPayments.currency, 'unspecified legacy unit');
});

test('workflow counts normalize empty and malformed values', () => {
    assert.deepEqual(summarizeStatuses(), {});
    assert.deepEqual(summarizeStatuses([{ _id: 'Pending', count: 3 }, { _id: 'Approved', count: -2 }, { count: 1 }]), { Pending: 3, Approved: 0 });
});

test('CSV cells prevent formula injection and correctly quote content', () => {
    const csv = toCsv(['label', 'value'], [
        { label: 'safe, "quoted" text', value: ' =HYPERLINK("x")' },
        { label: 'normal', value: '-10' },
        { label: 'at', value: '@SUM(A1)' }
    ]);
    assert.equal(csv, '"label","value"\r\n"safe, ""quoted"" text","\' =HYPERLINK(""x"")"\r\n"normal","\'-10"\r\n"at","\'@SUM(A1)"');
    assert.throws(() => toCsv(['x'], [{ x: 1 }, { x: 2 }], { maxRows: 1 }), { status: 413 });
});
