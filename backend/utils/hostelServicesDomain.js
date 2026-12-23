'use strict';

const SERVICE_CATEGORIES = Object.freeze(['Mess', 'Laundry', 'Air Conditioning', 'Internet', 'Housekeeping', 'Water Supply', 'Electricity', 'Study Facilities', 'Parking', 'Other']);
const SERVICE_REQUEST_STATUSES = Object.freeze(['Pending', 'Approved', 'Rejected', 'In Progress', 'Completed', 'Cancelled']);
const SERVICE_AVAILABILITY = Object.freeze(['Available', 'Unavailable']);
const ACTIVE_SERVICE_REQUEST_STATUSES = Object.freeze(['Pending', 'Approved', 'In Progress']);
const SERVICE_REQUEST_TRANSITIONS = Object.freeze({
    Pending: Object.freeze(['Approved', 'Rejected', 'Cancelled']),
    Approved: Object.freeze(['In Progress']),
    'In Progress': Object.freeze(['Completed']),
    Rejected: Object.freeze([]), Completed: Object.freeze([]), Cancelled: Object.freeze([])
});
const serviceError = (message, status = 400) => Object.assign(new Error(message), { status });
const cleanText = (value, label, max, optional = false) => {
    if (optional && (value == null || value === '')) return '';
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]|<\/?[a-z][^>]*>/i.test(value)) {
        throw serviceError(`${label} must be plain text of at most ${max} characters.`);
    }
    return value.trim();
};
const validHours = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const validateServiceChanges = (input, creating = false) => {
    const allowed = ['name', 'category', 'description', 'hostelId', 'opensAt', 'closesAt', 'availability', 'pricePaisa'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => !allowed.includes(key))) throw serviceError('Unsupported service fields.');
    if (creating && ['name', 'category', 'description', 'hostelId', 'opensAt', 'closesAt'].some((key) => !Object.hasOwn(input, key))) throw serviceError('Name, category, description, Hostel and operating hours are required.');
    const result = {};
    for (const [key, max] of [['name', 120], ['description', 2000]]) if (Object.hasOwn(input, key)) result[key] = cleanText(input[key], key, max);
    if (Object.hasOwn(input, 'category')) {
        if (!SERVICE_CATEGORIES.includes(input.category)) throw serviceError('Invalid service category.');
        result.category = input.category;
    }
    if (Object.hasOwn(input, 'hostelId')) {
        if (typeof input.hostelId !== 'string' || !/^[a-f\d]{24}$/i.test(input.hostelId)) throw serviceError('A valid Hostel ID is required.');
        result.hostelId = input.hostelId;
    }
    for (const key of ['opensAt', 'closesAt']) if (Object.hasOwn(input, key)) {
        if (!validHours(input[key])) throw serviceError('Operating hours must use HH:mm.');
        result[key] = input[key];
    }
    if (Object.hasOwn(input, 'availability')) {
        if (!SERVICE_AVAILABILITY.includes(input.availability)) throw serviceError('Invalid service availability.');
        result.availability = input.availability;
    }
    if (Object.hasOwn(input, 'pricePaisa')) {
        if (input.pricePaisa !== null && (!Number.isSafeInteger(input.pricePaisa) || input.pricePaisa < 0)) throw serviceError('Informational price must be a nonnegative safe integer in paisa.');
        result.pricePaisa = input.pricePaisa;
    }
    return result;
};

const validateRequestSubmission = (body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !['serviceId', 'description'].includes(key))) {
        throw serviceError('Unsupported service request fields.');
    }
    if (typeof body.serviceId !== 'string' || !/^[a-f\d]{24}$/i.test(body.serviceId)) throw serviceError('A valid service ID is required.');
    return { serviceId: body.serviceId, description: cleanText(body.description, 'Description', 4000) };
};
const validateRequestTransition = (current, target, body = {}) => {
    if (!SERVICE_REQUEST_TRANSITIONS[current]?.includes(target)) throw serviceError('This request cannot make that transition.', 409);
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some((key) => target !== 'Rejected' || key !== 'reason')) throw serviceError('Unsupported transition fields.');
    return target === 'Rejected' ? cleanText(body.reason, 'Rejection reason', 1000) : undefined;
};

module.exports = { SERVICE_CATEGORIES, SERVICE_REQUEST_STATUSES, SERVICE_AVAILABILITY, ACTIVE_SERVICE_REQUEST_STATUSES,
    SERVICE_REQUEST_TRANSITIONS, cleanText, validHours, validateServiceChanges, validateRequestSubmission, validateRequestTransition, serviceError };
