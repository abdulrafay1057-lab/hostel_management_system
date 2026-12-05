const mongoose = require('mongoose');

const isDateOnly = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const isObjectIdString = (value) => (
    typeof value === 'string'
    && /^[a-f\d]{24}$/i.test(value)
    && mongoose.Types.ObjectId.isValid(value)
);

module.exports = { isDateOnly, isObjectIdString };
