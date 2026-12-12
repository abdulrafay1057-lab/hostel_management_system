const { createHmac } = require('node:crypto');

const createRateLimiter = ({
    windowMs = 15 * 60 * 1000,
    max = 10,
    maxEntries = 10_000,
    cleanupIntervalMs = 60_000,
    message = 'Too many authentication attempts. Please try again later.'
} = {}) => {
    const requests = new Map();
    let nextCleanupAt = 0;

    const reject = (res, retryAfterSeconds) => {
        res.set('Retry-After', String(Math.max(1, retryAfterSeconds)));
        return res.status(429).json({ success: false, message });
    };

    const limiter = (req, res, next) => {
        const now = Date.now();
        const key = req.ip || req.socket.remoteAddress || 'unknown';
        let entry = requests.get(key);

        if (now >= nextCleanupAt) {
            for (const [address, record] of requests) {
                if (record.resetAt <= now) requests.delete(address);
            }
            nextCleanupAt = now + cleanupIntervalMs;
            entry = requests.get(key);
        }

        if (!entry || entry.resetAt <= now) {
            if (entry) requests.delete(key);
            if (requests.size >= maxEntries) {
                const earliestReset = Math.min(...Array.from(requests.values(), (record) => record.resetAt));
                return reject(res, Math.ceil((earliestReset - now) / 1000));
            }
            entry = { count: 0, resetAt: now + windowMs };
            requests.set(key, entry);
        }

        entry.count += 1;
        if (entry.count > max) {
            return reject(res, Math.ceil((entry.resetAt - now) / 1000));
        }

        return next();
    };
    limiter.entryCount = () => requests.size;
    return limiter;
};

const API_CONTENT_SECURITY_POLICY = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const createSharedRateLimiter = ({
    url,
    token,
    keySecret,
    windowMs = 15 * 60 * 1000,
    max = 10,
    message = 'Too many authentication attempts. Please try again later.',
    unavailableMessage = 'Authentication service is temporarily unavailable.',
    keyPrefix = 'hms:auth-rate-limit:v1',
    fetchImpl = globalThis.fetch
} = {}) => {
    const reject = (res, status, retryAfterSeconds) => {
        if (retryAfterSeconds) res.set('Retry-After', String(Math.max(1, retryAfterSeconds)));
        return res.status(status).json({
            success: false,
            message: status === 429 ? message : unavailableMessage
        });
    };
    const script = [
        "local count = redis.call('INCR', KEYS[1])",
        "if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end",
        "local ttl = redis.call('PTTL', KEYS[1])",
        "if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end",
        'return {count, ttl}'
    ].join('\n');

    return async (req, res, next) => {
        const ip = typeof req.ip === 'string' ? req.ip.trim() : '';
        if (!url || !token || !keySecret || typeof fetchImpl !== 'function' || !ip || ip === 'unknown') {
            return reject(res, 503);
        }

        const digest = createHmac('sha256', keySecret).update(ip).digest('hex');
        const redisKey = `${keyPrefix}:${digest}`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2500);
        timeout.unref?.();
        try {
            const response = await fetchImpl(url, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(['EVAL', script, '1', redisKey, String(windowMs)]),
                signal: controller.signal
            });
            if (!response?.ok) return reject(res, 503);
            const payload = await response.json();
            const [count, ttl] = payload?.result ?? [];
            if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(ttl) || ttl < 0) {
                return reject(res, 503);
            }
            if (count > max) return reject(res, 429, Math.ceil(ttl / 1000));
            return next();
        } catch {
            return reject(res, 503);
        } finally {
            clearTimeout(timeout);
        }
    };
};

const { config } = require('../config/env');
const authRateLimit = config.isVercelServerless
    ? createSharedRateLimiter({
        url: config.authRateLimitRestUrl,
        token: config.authRateLimitRestToken,
        keySecret: config.jwtSecret
    })
    : createRateLimiter();

const securityHeaders = (req, res, next) => {
    res.set({
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-site',
        'Content-Security-Policy': API_CONTENT_SECURITY_POLICY
    });
    next();
};

const cors = (allowedOrigins) => (req, res, next) => {
    const origin = req.get('Origin');
    res.vary('Origin');

    if (origin && !allowedOrigins.has(origin)) {
        return res.status(403).json({ success: false, message: 'Origin is not allowed.' });
    }

    if (origin) {
        res.set('Access-Control-Allow-Origin', origin);
        res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
    }

    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
};

const errorHandler = (error, req, res, next) => {
    if (res.headersSent) return next(error);

    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500
        ? error.status
        : 500;
    const message = status === 400 && error.type === 'entity.parse.failed'
        ? 'Invalid JSON request body.'
        : status === 413
            ? 'Request body is too large.'
            : status === 404
                ? 'Route not found.'
                : 'An unexpected server error occurred.';

    return res.status(status).json({ success: false, message });
};

module.exports = {
    API_CONTENT_SECURITY_POLICY,
    authRateLimit,
    cors,
    createRateLimiter,
    createSharedRateLimiter,
    errorHandler,
    securityHeaders
};
