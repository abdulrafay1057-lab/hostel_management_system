'use strict';

const { isObjectIdString } = require('./schemaValidators');

const VISITOR_STATUSES = Object.freeze(['Pending', 'Checked In', 'Checked Out', 'Denied', 'Cancelled']);
const REGISTRATION_TYPES = Object.freeze(['pre_registered', 'walk_in']);
const MAX_NAME_LENGTH = 120;
const MAX_PHONE_LENGTH = 32;
const MAX_PURPOSE_LENGTH = 500;
const MAX_REASON_LENGTH = 500;

const visitorError = (message, status = 400) => Object.assign(new Error(message), { status });

const parseDate = (value, field, required) => {
    if (value === undefined || value === null || value === '') {
        if (required) throw visitorError(`${field} is required.`);
        return undefined;
    }
    if (!(value instanceof Date) && typeof value !== 'string') throw visitorError(`${field} must be a valid date.`);
    const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
    if (Number.isNaN(parsed.getTime())) throw visitorError(`${field} must be a valid date.`);
    return parsed;
};

const boundedText = (value, field, maxLength, { required = true } = {}) => {
    if (typeof value !== 'string') {
        if (!required && (value === undefined || value === null)) return undefined;
        throw visitorError(`${field} must be text.`);
    }
    const text = value.trim();
    if (required && !text) throw visitorError(`${field} is required.`);
    if (!required && !text) return undefined;
    if ([...text].length > maxLength) throw visitorError(`${field} must not exceed ${maxLength} characters.`);
    return text;
};

const validateVisitorRegistration = (input = {}) => {
    const {
        studentId, registeredBy, visitorName, visitorPhone, purpose,
        registrationType, expectedArrivalAt, expectedDepartureAt
    } = input;
    if (!isObjectIdString(studentId)) throw visitorError('A valid Student ID is required.');
    if (!isObjectIdString(registeredBy)) throw visitorError('A valid registering actor ID is required.');
    if (!REGISTRATION_TYPES.includes(registrationType)) throw visitorError('Registration type must be pre_registered or walk_in.');

    const name = boundedText(visitorName, 'Visitor name', MAX_NAME_LENGTH);
    const phone = boundedText(visitorPhone, 'Visitor phone', MAX_PHONE_LENGTH, { required: false });
    const visitPurpose = boundedText(purpose, 'Visit purpose', MAX_PURPOSE_LENGTH);
    const arrival = parseDate(expectedArrivalAt, 'Expected arrival', registrationType === 'pre_registered');
    const departure = parseDate(expectedDepartureAt, 'Expected departure', false);
    if (departure && (!arrival || departure <= arrival)) {
        throw visitorError('Expected departure must be after expected arrival.');
    }

    return Object.freeze({
        studentId,
        visitorName: name,
        ...(phone ? { visitorPhone: phone } : {}),
        purpose: visitPurpose,
        registrationType,
        ...(arrival ? { expectedArrivalAt: arrival } : {}),
        ...(departure ? { expectedDepartureAt: departure } : {}),
        registeredBy
    });
};

const validActor = (actor) => actor && actor._id && (
    (typeof actor._id === 'string' && isObjectIdString(actor._id))
    || (typeof actor._id.toHexString === 'function' && isObjectIdString(actor._id.toHexString()))
);

const buildVisitorTransition = ({ visit, targetStatus, actor, reason, now = new Date() }) => {
    if (!visit) throw visitorError('Visitor visit not found.', 404);
    if (!VISITOR_STATUSES.includes(targetStatus) || targetStatus === 'Pending') {
        throw visitorError('Visitor lifecycle transition is not permitted.');
    }
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw visitorError('A valid transition time is required.');
    if (!validActor(actor)) throw visitorError('A valid transition actor is required.');

    const currentStatus = visit.status;
    if (currentStatus === 'Pending') {
        if (targetStatus === 'Checked In') return { status: 'Checked In', checkedInAt: now, checkedInBy: actor._id };
        if (targetStatus === 'Denied') {
            const denialReason = boundedText(reason, 'Denial reason', MAX_REASON_LENGTH);
            return { status: 'Denied', deniedAt: now, deniedBy: actor._id, denialReason };
        }
        if (targetStatus === 'Cancelled') return { status: 'Cancelled', cancelledAt: now, cancelledBy: actor._id };
    }
    if (currentStatus === 'Checked In' && targetStatus === 'Checked Out') {
        if (!(visit.checkedInAt instanceof Date) || Number.isNaN(visit.checkedInAt.getTime()) || now < visit.checkedInAt) {
            throw visitorError('Check-out must be at or after the recorded check-in time.', 409);
        }
        return { status: 'Checked Out', checkedOutAt: now, checkedOutBy: actor._id };
    }
    throw visitorError('The requested visitor lifecycle transition is not allowed from the current status.', 409);
};

module.exports = {
    MAX_NAME_LENGTH,
    MAX_PHONE_LENGTH,
    MAX_PURPOSE_LENGTH,
    MAX_REASON_LENGTH,
    REGISTRATION_TYPES,
    VISITOR_STATUSES,
    buildVisitorTransition,
    validateVisitorRegistration
};
