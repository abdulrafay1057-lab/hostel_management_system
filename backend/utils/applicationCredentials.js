const crypto = require('node:crypto');

const APPLICATION_REFERENCE_PATTERN = /^HMA-[A-F\d]{32}$/;
const ACCESS_SECRET_PATTERN = /^hmsa_v1\.([A-Za-z\d_-]{43})$/;
const ACCESS_SECRET_HASH_PATTERN = /^sha256:[a-f\d]{64}$/;

const generateApplicationReference = () => `HMA-${crypto.randomBytes(16).toString('hex').toUpperCase()}`;

const generateApplicationAccessSecret = () => `hmsa_v1.${crypto.randomBytes(32).toString('base64url')}`;

const hashApplicationAccessSecret = (secret) => {
    if (typeof secret !== 'string') throw new TypeError('Application access secret must be a string.');
    const match = ACCESS_SECRET_PATTERN.exec(secret);
    if (!match) throw new TypeError('Application access secret has an invalid format.');

    const decoded = Buffer.from(match[1], 'base64url');
    if (decoded.length !== 32 || decoded.toString('base64url') !== match[1]) {
        throw new TypeError('Application access secret has an invalid format.');
    }

    return `sha256:${crypto.createHash('sha256').update(secret, 'utf8').digest('hex')}`;
};

const verifyApplicationAccessSecret = (secret, expectedHash) => {
    if (typeof expectedHash !== 'string' || !ACCESS_SECRET_HASH_PATTERN.test(expectedHash)) return false;
    let actualHash;
    try {
        actualHash = hashApplicationAccessSecret(secret);
    } catch {
        return false;
    }

    const actual = Buffer.from(actualHash.slice('sha256:'.length), 'hex');
    const expected = Buffer.from(expectedHash.slice('sha256:'.length), 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};

const createApplicationCredentials = () => {
    const accessSecret = generateApplicationAccessSecret();
    return {
        applicationReference: generateApplicationReference(),
        accessSecret,
        accessSecretHash: hashApplicationAccessSecret(accessSecret)
    };
};

module.exports = {
    ACCESS_SECRET_HASH_PATTERN,
    ACCESS_SECRET_PATTERN,
    APPLICATION_REFERENCE_PATTERN,
    createApplicationCredentials,
    generateApplicationAccessSecret,
    generateApplicationReference,
    hashApplicationAccessSecret,
    verifyApplicationAccessSecret
};
