'use strict';

const { isDateOnly, isObjectIdString } = require('./schemaValidators');

const FEE_CATEGORIES = Object.freeze([
    'Hostel Accommodation Fee', 'Admission Fee', 'Security Deposit', 'Utility Fee', 'Other'
]);
const FEE_CURRENCY = 'PKR';
const MAX_AMOUNT_PAISA = Number.MAX_SAFE_INTEGER;
const MAX_FEE_NAME_LENGTH = 120;
const MAX_FEE_DESCRIPTION_LENGTH = 500;
const MAX_LIABILITY_DESCRIPTION_LENGTH = 620;
const DISALLOWED_CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const invalid = (message, field) => Object.assign(new Error(message), { status: 400, field });

const validateFeeText = (value, field, maximum, { required = true } = {}) => {
    if (typeof value !== 'string') {
        if (!required && (value === undefined || value === null)) return '';
        throw invalid(`${field} must be text.`, field);
    }
    const normalized = value.trim();
    if ((!normalized && required) || normalized.length > maximum || DISALLOWED_CONTROL_CHARACTERS.test(normalized)) {
        throw invalid(`${field} must be ${required ? 'non-empty and ' : ''}at most ${maximum} characters of plain text.`, field);
    }
    return normalized;
};

const parsePkrAmountToPaisa = (value) => {
    if (typeof value !== 'string' && typeof value !== 'number') {
        throw invalid('Amount must be a positive PKR amount with at most two decimal places.', 'amount');
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
        throw invalid('Amount must be a finite PKR amount.', 'amount');
    }
    const text = String(value).trim();
    if (!/^\d+(?:\.\d{1,2})?$/.test(text)) {
        throw invalid('Amount must be a positive PKR amount with at most two decimal places.', 'amount');
    }
    const [rupees, fractional = ''] = text.split('.');
    const paisa = BigInt(rupees) * 100n + BigInt(fractional.padEnd(2, '0'));
    if (paisa <= 0n) throw invalid('Amount must be greater than zero.', 'amount');
    if (paisa > BigInt(MAX_AMOUNT_PAISA)) throw invalid('Amount exceeds the maximum safely representable PKR value.', 'amount');
    return Number(paisa);
};

const normalizeFeeDate = (value, field = 'dueDate') => {
    if (typeof value !== 'string' || !isDateOnly(value)) {
        throw invalid(`${field} must be a valid YYYY-MM-DD calendar date.`, field);
    }
    return new Date(`${value}T00:00:00.000Z`);
};

const normalizeFeeStructureChanges = (changes, { creating = false } = {}) => {
    const result = {};
    const required = ['name', 'category', 'amount', 'dueDate'];
    if (creating) {
        for (const field of required) {
            if (!Object.hasOwn(changes, field)) throw invalid(`${field} is required.`, field);
        }
    }
    if (Object.hasOwn(changes, 'name')) result.name = validateFeeText(changes.name, 'Name', MAX_FEE_NAME_LENGTH);
    if (Object.hasOwn(changes, 'category')) {
        if (!FEE_CATEGORIES.includes(changes.category)) throw invalid('Category is not supported.', 'category');
        result.category = changes.category;
    }
    if (Object.hasOwn(changes, 'description')) {
        result.description = validateFeeText(changes.description, 'Description', MAX_FEE_DESCRIPTION_LENGTH, { required: false });
    } else if (creating) result.description = '';
    if (Object.hasOwn(changes, 'amount')) result.amountPaisa = parsePkrAmountToPaisa(changes.amount);
    if (Object.hasOwn(changes, 'dueDate')) result.dueDate = normalizeFeeDate(changes.dueDate);
    if (Object.hasOwn(changes, 'isActive')) {
        if (typeof changes.isActive !== 'boolean') throw invalid('isActive must be a boolean.', 'isActive');
        result.isActive = changes.isActive;
    } else if (creating) result.isActive = true;
    result.currency = FEE_CURRENCY;
    return result;
};

const campusDateKey = (value) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(value);
    const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
};

const calculateFeeBalance = ({ assessedAmountPaisa, settledAmountPaisa = 0, dueDate }, asOf = new Date()) => {
    if (!Number.isSafeInteger(assessedAmountPaisa) || assessedAmountPaisa <= 0
        || !Number.isSafeInteger(settledAmountPaisa) || settledAmountPaisa < 0 || settledAmountPaisa > assessedAmountPaisa
        || !(dueDate instanceof Date) || Number.isNaN(dueDate.getTime())
        || !(asOf instanceof Date) || Number.isNaN(asOf.getTime())) {
        throw new TypeError('A valid assessed amount, settled amount, due date, and as-of date are required.');
    }
    const outstandingAmountPaisa = assessedAmountPaisa - settledAmountPaisa;
    const dueDay = dueDate.toISOString().slice(0, 10);
    const overdueAmountPaisa = outstandingAmountPaisa > 0 && campusDateKey(asOf) > dueDay
        ? outstandingAmountPaisa
        : 0;
    return { outstandingAmountPaisa, overdueAmountPaisa };
};

const isCanonicalObjectId = isObjectIdString;

module.exports = {
    FEE_CATEGORIES, FEE_CURRENCY, MAX_AMOUNT_PAISA, MAX_FEE_NAME_LENGTH,
    MAX_FEE_DESCRIPTION_LENGTH, MAX_LIABILITY_DESCRIPTION_LENGTH,
    calculateFeeBalance, isCanonicalObjectId, normalizeFeeDate,
    normalizeFeeStructureChanges, parsePkrAmountToPaisa, validateFeeText
};
