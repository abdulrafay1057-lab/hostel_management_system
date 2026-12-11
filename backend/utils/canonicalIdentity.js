'use strict';

const { normalizeInstitutionalAcademicSession } = require('./applicationValidation');

class IdentityInputError extends Error {
    constructor(message) {
        super(message);
        this.name = 'IdentityInputError';
        this.code = 'IDENTITY_INVALID_INPUT';
        this.status = 400;
    }
}

const hasControlCharacters = (value) => /[\u0000-\u001f\u007f-\u009f]/u.test(value);

const hasUnpairedSurrogate = (value) => {
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
            index += 1;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            return true;
        }
    }
    return false;
};

const canonicalText = (value, field, maxCodePoints) => {
    if (typeof value !== 'string') throw new IdentityInputError(`${field} must be a string.`);
    let normalized;
    try {
        normalized = value.normalize('NFKC').trim().toLowerCase();
    } catch {
        throw new IdentityInputError(`${field} is invalid.`);
    }
    if (!normalized || hasControlCharacters(normalized) || hasUnpairedSurrogate(normalized)
        || [...normalized].length > maxCodePoints) {
        throw new IdentityInputError(`${field} is required and must not exceed ${maxCodePoints} characters.`);
    }
    return normalized;
};

const normalizeRegistrationNumberKey = (value) => canonicalText(value, 'Registration number', 100);

const normalizeEmailKey = (value) => {
    const normalized = canonicalText(value, 'Email address', 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(normalized)) {
        throw new IdentityInputError('A valid email address is required.');
    }
    return normalized;
};

const normalizeAcademicSessionKey = (value) => {
    let canonical;
    try {
        canonical = normalizeInstitutionalAcademicSession(value);
    } catch (error) {
        throw new IdentityInputError(error?.message || 'Academic session is invalid.');
    }
    return canonical.normalize('NFKC').trim().toLowerCase();
};

// JSON tuple encoding is unambiguous even when either canonical value contains delimiters.
const normalizeApplicationIdentitySessionKey = (registrationNumber, academicSession) => JSON.stringify([
    normalizeRegistrationNumberKey(registrationNumber),
    normalizeAcademicSessionKey(academicSession)
]);

module.exports = {
    IdentityInputError,
    normalizeAcademicSessionKey,
    normalizeApplicationIdentitySessionKey,
    normalizeEmailKey,
    normalizeRegistrationNumberKey
};
