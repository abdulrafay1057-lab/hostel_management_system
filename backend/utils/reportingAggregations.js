'use strict';

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_REPORT_PAGE_SIZE = 100;
const MAX_EXPORT_ROWS = 5000;

const reportError = (message, status = 400) => Object.assign(new Error(message), { status });

const isDateOnly = (value) => {
    if (typeof value !== 'string' || !DATE_ONLY_PATTERN.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const parseReportFilters = (query = {}, { allowed = ['academicSessionId', 'hostelId', 'from', 'to'] } = {}) => {
    if (!query || typeof query !== 'object' || Array.isArray(query)
        || Object.keys(query).some((key) => !allowed.includes(key))) {
        throw reportError('Unsupported report filter.');
    }
    const result = {};
    for (const key of ['academicSessionId', 'hostelId']) {
        if (query[key] === undefined) continue;
        if (typeof query[key] !== 'string' || !OBJECT_ID_PATTERN.test(query[key])) {
            throw reportError(`${key === 'hostelId' ? 'Hostel' : 'Academic Session'} filter must be a valid ID.`);
        }
        result[key] = query[key].toLowerCase();
    }
    for (const key of ['from', 'to']) {
        if (query[key] === undefined) continue;
        if (!isDateOnly(query[key])) throw reportError(`${key} must be a valid YYYY-MM-DD calendar date.`);
        result[key] = query[key];
    }
    if (result.from && result.to && result.from > result.to) {
        throw reportError('The report start date must be on or before the end date.');
    }

    // Campus calendar days begin at UTC+05:00. The end is exclusive so records
    // at any time on the selected final day are included.
    const startAt = result.from ? new Date(`${result.from}T00:00:00+05:00`) : undefined;
    let endBefore;
    if (result.to) {
        const dayAfter = new Date(`${result.to}T00:00:00+05:00`);
        dayAfter.setUTCDate(dayAfter.getUTCDate() + 1);
        endBefore = dayAfter;
    }
    result.startAt = startAt;
    result.endBefore = endBefore;
    return Object.freeze(result);
};

const rangeMatch = ({ startAt, endBefore } = {}, field = 'receivedAt') => {
    const range = {};
    if (startAt) range.$gte = startAt;
    if (endBefore) range.$lt = endBefore;
    return Object.keys(range).length ? { [field]: range } : {};
};

const campusDateStart = (now = new Date()) => {
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError('A valid report timestamp is required.');
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now);
    const date = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map(({ type, value }) => [type, value]));
    return new Date(`${date.year}-${date.month}-${date.day}T00:00:00+05:00`);
};

const summarizeFinancial = ({ current = {}, receipts = {}, reversals = {}, legacy = {} } = {}) => {
    const assessed = Number.isSafeInteger(current.assessedAmountPaisa) ? current.assessedAmountPaisa : 0;
    const settled = Number.isSafeInteger(current.settledAmountPaisa) ? current.settledAmountPaisa : 0;
    const outstanding = Number.isSafeInteger(current.outstandingAmountPaisa)
        ? current.outstandingAmountPaisa : Math.max(0, assessed - settled);
    const overdue = Number.isSafeInteger(current.overdueAmountPaisa) ? current.overdueAmountPaisa : 0;
    const gross = Number.isSafeInteger(receipts.amountPaisa) ? receipts.amountPaisa : 0;
    const reversed = Number.isSafeInteger(reversals.amountPaisa) ? reversals.amountPaisa : 0;
    const allTimeGross = Number.isSafeInteger(current.grossCollectedPaisa) ? current.grossCollectedPaisa : gross;
    const allTimeReversed = Number.isSafeInteger(current.reversedPaisa) ? current.reversedPaisa : reversed;
    const net = allTimeGross - allTimeReversed;
    return {
        currency: 'PKR',
        current: {
            assessedAmountPaisa: assessed,
            grossCollectedPaisa: allTimeGross,
            reversedAmountPaisa: allTimeReversed,
            netCollectedPaisa: net,
            outstandingAmountPaisa: outstanding,
            overdueAmountPaisa: overdue,
            collectionRatePercent: assessed === 0 ? 0 : Number(((net / assessed) * 100).toFixed(2)),
            liabilityCount: Number.isSafeInteger(current.liabilityCount) ? current.liabilityCount : 0
        },
        period: {
            grossCollectedPaisa: gross,
            reversedAmountPaisa: reversed,
            netActivityPaisa: gross - reversed,
            settlementCount: Number.isSafeInteger(receipts.count) ? receipts.count : 0,
            reversalCount: Number.isSafeInteger(reversals.count) ? reversals.count : 0
        },
        legacyPayments: {
            count: Number.isSafeInteger(legacy.count) ? legacy.count : 0,
            amountTotal: Number.isFinite(legacy.amountTotal) ? legacy.amountTotal : 0,
            currency: 'unspecified legacy unit'
        }
    };
};

const summarizeStatuses = (rows = []) => Object.fromEntries(rows
    .filter((row) => typeof row?._id === 'string')
    .map((row) => [row._id, Number.isSafeInteger(row.count) && row.count >= 0 ? row.count : 0]));

const escapeCsvCell = (value) => {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[\s\uFEFF]*[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
};

const toCsv = (headers, rows, { maxRows = MAX_EXPORT_ROWS } = {}) => {
    if (!Array.isArray(headers) || !Array.isArray(rows) || !Number.isSafeInteger(maxRows) || maxRows < 1) {
        throw new TypeError('CSV headers, rows, and a positive row bound are required.');
    }
    if (rows.length > maxRows) throw reportError(`CSV export exceeds the ${maxRows} row limit.`, 413);
    return [headers, ...rows.map((row) => headers.map((header) => row?.[header]))]
        .map((row) => row.map(escapeCsvCell).join(','))
        .join('\r\n');
};

module.exports = {
    MAX_EXPORT_ROWS, MAX_REPORT_PAGE_SIZE, OBJECT_ID_PATTERN, campusDateStart,
    escapeCsvCell, parseReportFilters, rangeMatch, summarizeFinancial, summarizeStatuses, toCsv
};
