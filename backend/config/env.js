const dotenv = require('dotenv');

dotenv.config({ quiet: true });

const validateEnvironment = (env = process.env) => {
    const jwtSecret = typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET.trim() : '';
    const mongoUri = typeof env.MONGO_URI === 'string' ? env.MONGO_URI.trim() : '';
    const registrationCodeTtlHours = env.REGISTRATION_CODE_TTL_HOURS === undefined
        ? 24
        : Number(env.REGISTRATION_CODE_TTL_HOURS);

    if (Buffer.byteLength(jwtSecret, 'utf8') < 32) {
        throw new Error('Configuration error: JWT_SECRET must be configured with at least 32 characters.');
    }

    if (!mongoUri) {
        throw new Error('Configuration error: MONGO_URI must be configured.');
    }

    if (!Number.isInteger(registrationCodeTtlHours) || registrationCodeTtlHours < 1 || registrationCodeTtlHours > 720) {
        throw new Error('Configuration error: REGISTRATION_CODE_TTL_HOURS must be an integer between 1 and 720.');
    }

    return Object.freeze({ jwtSecret, mongoUri, registrationCodeTtlHours });
};

const config = validateEnvironment();

module.exports = { config, validateEnvironment };
