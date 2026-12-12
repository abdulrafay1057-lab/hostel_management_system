const assert = require('node:assert/strict');
const test = require('node:test');
const { validateEnvironment } = require('../config/env');
const { createSharedRateLimiter } = require('../middleware/securityMiddleware');
const { createReadinessGate } = require('../utils/readinessGate');

const validProductionEnvironment = (overrides = {}) => ({
    NODE_ENV: 'production',
    JWT_SECRET: 'j'.repeat(48),
    MONGO_URI: 'mongodb://example.invalid/hms_academic_demo?replicaSet=atlas-12trs6-shard-0',
    CORS_ORIGINS: 'https://hms-frontend.example',
    VERCEL: '1',
    AUTH_RATE_LIMIT_REST_URL: 'https://redis.example.upstash.io',
    AUTH_RATE_LIMIT_REST_TOKEN: 'private-token',
    ...overrides
});

const responseHarness = () => {
    const response = {
        statusCode: 200,
        headers: {},
        body: null,
        set(name, value) { this.headers[name] = value; return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
    return response;
};

test('Vercel environment requires HTTPS shared limiter configuration and trusts only the platform proxy hop', () => {
    const config = validateEnvironment(validProductionEnvironment());
    assert.equal(config.isVercelServerless, true);
    assert.equal(config.trustedProxies, 1);
    assert.equal(config.authRateLimitRestUrl, 'https://redis.example.upstash.io');

    assert.throws(() => validateEnvironment(validProductionEnvironment({ AUTH_RATE_LIMIT_REST_TOKEN: '' })), /AUTH_RATE_LIMIT_REST_TOKEN/);
    assert.throws(() => validateEnvironment(validProductionEnvironment({ AUTH_RATE_LIMIT_REST_URL: 'http://redis.example.upstash.io' })), /HTTPS origin/);
    assert.throws(() => validateEnvironment(validProductionEnvironment({ AUTH_RATE_LIMIT_REST_URL: 'https://user:pass@redis.example.upstash.io/path' })), /HTTPS origin/);

    const local = validateEnvironment({
        NODE_ENV: 'test',
        JWT_SECRET: 'j'.repeat(48),
        MONGO_URI: 'mongodb://127.0.0.1/hms_test?replicaSet=hmsTestRs',
        VERCEL: ''
    });
    assert.equal(local.isVercelServerless, false);
    assert.equal(local.trustedProxies, false);
});

test('shared authentication limiter atomically enforces the existing 10 per 15-minute budget', async () => {
    const counts = new Map();
    const calls = [];
    const limiter = createSharedRateLimiter({
        url: 'https://redis.example.upstash.io',
        token: 'private-token',
        keySecret: 'j'.repeat(48),
        fetchImpl: async (url, options) => {
            calls.push({ url, options });
            const [command, script, keyCount, key, window] = JSON.parse(options.body);
            assert.equal(command, 'EVAL');
            assert.equal(keyCount, '1');
            assert.equal(window, '900000');
            assert.match(script, /redis\.call\('INCR'/);
            assert.match(script, /redis\.call\('PEXPIRE'/);
            const count = (counts.get(key) ?? 0) + 1;
            counts.set(key, count);
            return { ok: true, json: async () => ({ result: [count, 900_000] }) };
        }
    });

    const outcomes = await Promise.all(Array.from({ length: 20 }, async () => {
        const res = responseHarness();
        await limiter({ ip: '203.0.113.12' }, res, () => { res.nextCalled = true; });
        return res;
    }));
    assert.equal(outcomes.filter((item) => item.nextCalled).length, 10);
    assert.equal(outcomes.filter((item) => item.statusCode === 429).length, 10);
    assert.ok(outcomes.filter((item) => item.statusCode === 429).every((item) => item.headers['Retry-After'] === '900'));
    assert.equal(calls.length, 20);
    assert.ok(calls.every(({ options }) => options.headers.Authorization === 'Bearer private-token'));
    const redisKey = JSON.parse(calls[0].options.body)[3];
    assert.match(redisKey, /^hms:auth-rate-limit:v1:[a-f0-9]{64}$/);
    assert.equal(redisKey.includes('203.0.113.12'), false);
});

test('shared limiter fails closed without exposing Redis details or credentials', async () => {
    const limiter = createSharedRateLimiter({
        url: 'https://redis.example.upstash.io',
        token: 'do-not-expose',
        keySecret: 'j'.repeat(48),
        fetchImpl: async () => { throw new Error('private transport detail'); }
    });
    const res = responseHarness();
    await limiter({ ip: '203.0.113.10' }, res, () => assert.fail('must fail closed'));
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.body, { success: false, message: 'Authentication service is temporarily unavailable.' });
    assert.doesNotMatch(JSON.stringify(res.body), /do-not-expose|private transport detail/);

    const malformedLimiter = createSharedRateLimiter({ url: '', token: '', keySecret: '' });
    const malformed = responseHarness();
    await malformedLimiter({ ip: '203.0.113.10' }, malformed, () => assert.fail('must fail closed'));
    assert.equal(malformed.statusCode, 503);
});

test('readiness gate shares concurrent initialization, caches success, and retries after a failed check', async () => {
    let calls = 0;
    let release;
    const gate = createReadinessGate(() => {
        calls += 1;
        if (calls === 1) return new Promise((resolve) => { release = resolve; });
        if (calls === 2) throw new Error('readiness unavailable');
        return undefined;
    });

    const concurrent = [gate(), gate(), gate()];
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);
    release();
    await Promise.all(concurrent);
    await gate();
    assert.equal(calls, 1);

    const failedGate = createReadinessGate(() => {
        calls += 1;
        if (calls === 2) throw new Error('readiness unavailable');
    });
    await assert.rejects(failedGate(), /readiness unavailable/);
    await failedGate();
    assert.equal(calls, 3);
});
