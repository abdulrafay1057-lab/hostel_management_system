const dotenv = require('dotenv');
const net = require('node:net');

dotenv.config({ quiet: true });

const validateEnvironment = (env = process.env) => {
    const jwtSecret = typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET.trim() : '';
    const mongoUri = typeof env.MONGO_URI === 'string' ? env.MONGO_URI.trim() : '';
    const nodeEnv = env.NODE_ENV === undefined || env.NODE_ENV === '' ? 'development' : env.NODE_ENV;
    const port = env.PORT === undefined || env.PORT === '' ? 5000 : Number(env.PORT);
    const registrationCodeTtlHours = env.REGISTRATION_CODE_TTL_HOURS === undefined
        ? 24
        : Number(env.REGISTRATION_CODE_TTL_HOURS);
    const applicationsEnabledValue = env.APPLICATIONS_ENABLED === undefined || env.APPLICATIONS_ENABLED === ''
        ? 'false'
        : env.APPLICATIONS_ENABLED;

    if (!['development', 'test', 'production'].includes(nodeEnv)) {
        throw new Error('Configuration error: NODE_ENV must be development, test, or production.');
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Configuration error: PORT must be an integer between 1 and 65535.');
    }

    if (Buffer.byteLength(jwtSecret, 'utf8') < 32) {
        throw new Error('Configuration error: JWT_SECRET must be configured with at least 32 characters.');
    }

    if (!mongoUri) {
        throw new Error('Configuration error: MONGO_URI must be configured.');
    }
    if (applicationsEnabledValue !== 'true' && applicationsEnabledValue !== 'false') {
        throw new Error('Configuration error: APPLICATIONS_ENABLED must be exactly true or false.');
    }

    const rawOrigins = env.CORS_ORIGINS;
    let corsOrigins;
    if (nodeEnv === 'production') {
        if (typeof rawOrigins !== 'string' || !rawOrigins.trim()) {
            throw new Error('Configuration error: CORS_ORIGINS must list explicit HTTPS frontend origins in production.');
        }
        const entries = rawOrigins.split(',').map((origin) => origin.trim());
        if (entries.some((origin) => !origin || /[*?]/.test(origin))) {
            throw new Error('Configuration error: CORS_ORIGINS cannot contain empty entries or wildcard characters in production.');
        }
        corsOrigins = entries.map((origin) => {
            let parsed;
            try { parsed = new URL(origin); } catch { throw new Error('Configuration error: CORS_ORIGINS must contain valid HTTPS origins.'); }
            if (parsed.protocol !== 'https:' || parsed.origin !== origin || parsed.username || parsed.password
                || parsed.pathname !== '/' || parsed.search || parsed.hash) {
                throw new Error('Configuration error: production CORS_ORIGINS entries must be HTTPS origins without credentials, paths, queries, or fragments.');
            }
            return parsed.origin;
        });
        if (new Set(corsOrigins).size !== corsOrigins.length) {
            throw new Error('Configuration error: CORS_ORIGINS cannot contain duplicate origins.');
        }
    } else if (typeof rawOrigins === 'string' && rawOrigins.trim()) {
        corsOrigins = rawOrigins.split(',').map((origin) => origin.trim()).filter(Boolean);
    } else {
        corsOrigins = ['http://localhost:5173', 'http://localhost:8443'];
    }

    let trustedProxies = false;
    const isVercelServerless = env.VERCEL === '1';
    if (env.TRUSTED_PROXY_CIDRS !== undefined && typeof env.TRUSTED_PROXY_CIDRS !== 'string') {
        throw new Error('Configuration error: TRUSTED_PROXY_CIDRS must be a comma-separated string.');
    }
    if (env.TRUSTED_PROXY_CIDRS !== undefined && env.TRUSTED_PROXY_CIDRS.trim()) {
        const ranges = env.TRUSTED_PROXY_CIDRS.split(',').map((range) => range.trim());
        const validRange = (range) => {
            const [address, prefix, ...extra] = range.split('/');
            if (extra.length || !net.isIP(address)) return false;
            if (prefix === undefined) return true;
            if (!/^\d+$/.test(prefix)) return false;
            const bits = Number(prefix);
            return bits > 0 && bits <= (net.isIP(address) === 4 ? 32 : 128);
        };
        if (ranges.some((range) => !range || !validRange(range))) {
            throw new Error('Configuration error: TRUSTED_PROXY_CIDRS must contain explicit IP addresses or CIDR ranges.');
        }
        trustedProxies = ranges;
    }

    let authRateLimitRestUrl = '';
    let authRateLimitRestToken = '';
    if (isVercelServerless) {
        const rawRateLimitUrl = typeof env.AUTH_RATE_LIMIT_REST_URL === 'string'
            ? env.AUTH_RATE_LIMIT_REST_URL.trim()
            : '';
        authRateLimitRestToken = typeof env.AUTH_RATE_LIMIT_REST_TOKEN === 'string'
            ? env.AUTH_RATE_LIMIT_REST_TOKEN.trim()
            : '';
        let parsedRateLimitUrl;
        try { parsedRateLimitUrl = new URL(rawRateLimitUrl); } catch {
            throw new Error('Configuration error: AUTH_RATE_LIMIT_REST_URL must be a valid HTTPS URL on Vercel.');
        }
        if (parsedRateLimitUrl.protocol !== 'https:' || parsedRateLimitUrl.username || parsedRateLimitUrl.password
            || parsedRateLimitUrl.search || parsedRateLimitUrl.hash || parsedRateLimitUrl.pathname !== '/') {
            throw new Error('Configuration error: AUTH_RATE_LIMIT_REST_URL must be an HTTPS origin without credentials, path, query, or fragment.');
        }
        if (!authRateLimitRestToken) {
            throw new Error('Configuration error: AUTH_RATE_LIMIT_REST_TOKEN is required on Vercel.');
        }
        authRateLimitRestUrl = parsedRateLimitUrl.origin;
        // Vercel overwrites X-Forwarded-For with the public client address.
        // Trust exactly the platform proxy hop; never trust arbitrary client headers.
        trustedProxies = 1;
    }

    if (!Number.isInteger(registrationCodeTtlHours) || registrationCodeTtlHours < 1 || registrationCodeTtlHours > 720) {
        throw new Error('Configuration error: REGISTRATION_CODE_TTL_HOURS must be an integer between 1 and 720.');
    }

    return Object.freeze({
        jwtSecret,
        mongoUri,
        registrationCodeTtlHours,
        nodeEnv,
        port,
        corsOrigins: Object.freeze(corsOrigins),
        trustedProxies,
        applicationsEnabled: applicationsEnabledValue === 'true',
        isVercelServerless,
        authRateLimitRestUrl,
        authRateLimitRestToken
    });
};

let config;
try {
    config = validateEnvironment();
} catch (cause) {
    const error = new Error('HMS environment configuration rejected.', { cause });
    error.name = 'ConfigurationError';
    console.error(JSON.stringify({ event: 'hms-startup-failed', stage: 'startup', category: 'environment-configuration' }));
    throw error;
}

module.exports = { config, validateEnvironment };
