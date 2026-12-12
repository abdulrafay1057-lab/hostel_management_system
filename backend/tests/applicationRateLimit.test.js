const assert = require('node:assert/strict');
const test = require('node:test');
const { createSharedRateLimiter } = require('../middleware/securityMiddleware');
const { createApplicationRateLimiters } = require('../routes/applicationRoutes');

const responseHarness = () => ({
    statusCode: 200,
    headers: {},
    body: null,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
});

const invokeLimiter = async (limiter, ip = '203.0.113.20') => {
    const res = responseHarness();
    await limiter({ ip }, res, () => { res.nextCalled = true; });
    return res;
};

test('Vercel public submission and tracking use separate shared 15-minute limits and Redis namespaces', async () => {
    const redisCounts = new Map();
    const keysSeen = [];
    const fetchImpl = async (_url, options) => {
        const [command, script, keyCount, key, windowMs] = JSON.parse(options.body);
        assert.equal(command, 'EVAL');
        assert.equal(keyCount, '1');
        assert.match(script, /redis\.call\('INCR'/);
        assert.equal(windowMs, '900000');
        keysSeen.push(key);
        const count = (redisCounts.get(key) || 0) + 1;
        redisCounts.set(key, count);
        return { ok: true, json: async () => ({ result: [count, 900_000] }) };
    };
    const limiters = createApplicationRateLimiters({
        settings: {
            isVercelServerless: true,
            authRateLimitRestUrl: 'https://redis.example.upstash.io',
            authRateLimitRestToken: 'private-token',
            jwtSecret: 'j'.repeat(48)
        },
        sharedRateLimiterFactory: (options) => createSharedRateLimiter({ ...options, fetchImpl })
    });

    const submissionResults = [];
    for (let index = 0; index < 6; index += 1) submissionResults.push(await invokeLimiter(limiters.submissionLimiter));
    const trackingResults = [];
    for (let index = 0; index < 21; index += 1) trackingResults.push(await invokeLimiter(limiters.trackingLimiter));

    assert.equal(submissionResults.filter((result) => result.nextCalled).length, 5);
    assert.equal(submissionResults[5].statusCode, 429);
    assert.equal(submissionResults[5].body.message, 'Too many application submissions. Please try again later.');
    assert.equal(trackingResults.filter((result) => result.nextCalled).length, 20);
    assert.equal(trackingResults[20].statusCode, 429);
    assert.equal(trackingResults[20].body.message, 'Too many application tracking attempts. Please try again later.');

    const submissionKeys = keysSeen.filter((key) => key.startsWith('hms:public-application-submission:v1:'));
    const trackingKeys = keysSeen.filter((key) => key.startsWith('hms:public-application-tracking:v1:'));
    assert.equal(submissionKeys.length, 6);
    assert.equal(trackingKeys.length, 21);
    assert.notEqual(submissionKeys[0], trackingKeys[0]);
    assert.equal(submissionKeys[0].split(':').at(-1), trackingKeys[0].split(':').at(-1));
});

test('Vercel application limiter fails closed with public-service messaging when Redis is unavailable', async () => {
    const limiters = createApplicationRateLimiters({
        settings: {
            isVercelServerless: true,
            authRateLimitRestUrl: 'https://redis.example.upstash.io',
            authRateLimitRestToken: 'do-not-expose',
            jwtSecret: 'j'.repeat(48)
        },
        sharedRateLimiterFactory: (options) => createSharedRateLimiter({
            ...options,
            fetchImpl: async () => { throw new Error('private Redis connection detail'); }
        })
    });

    for (const limiter of [limiters.submissionLimiter, limiters.trackingLimiter]) {
        const result = await invokeLimiter(limiter);
        assert.equal(result.statusCode, 503);
        assert.deepEqual(result.body, { success: false, message: 'Application services are temporarily unavailable.' });
        assert.doesNotMatch(JSON.stringify(result.body), /do-not-expose|private Redis connection detail/);
    }
});

test('local public application rate limits remain independent process-local limiters', async () => {
    let sharedFactoryCalls = 0;
    let localFactoryCalls = 0;
    const limiters = createApplicationRateLimiters({
        settings: { isVercelServerless: false },
        sharedRateLimiterFactory: () => { sharedFactoryCalls += 1; throw new Error('shared limiter must not be used locally'); },
        localRateLimiterFactory: (options) => {
            localFactoryCalls += 1;
            return createRequireLocalLimiter(options);
        }
    });

    const submissions = [];
    for (let index = 0; index < 6; index += 1) submissions.push(await invokeLimiter(limiters.submissionLimiter));
    const tracking = [];
    for (let index = 0; index < 21; index += 1) tracking.push(await invokeLimiter(limiters.trackingLimiter));

    assert.equal(submissions.filter((result) => result.nextCalled).length, 5);
    assert.equal(submissions[5].statusCode, 429);
    assert.equal(tracking.filter((result) => result.nextCalled).length, 20);
    assert.equal(tracking[20].statusCode, 429);
    assert.equal(localFactoryCalls, 2);
    assert.equal(sharedFactoryCalls, 0);
});

const createRequireLocalLimiter = (options) => require('../middleware/securityMiddleware').createRateLimiter(options);
