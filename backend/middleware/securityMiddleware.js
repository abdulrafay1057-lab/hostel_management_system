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

const authRateLimit = createRateLimiter();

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

module.exports = { API_CONTENT_SECURITY_POLICY, authRateLimit, cors, createRateLimiter, errorHandler, securityHeaders };
