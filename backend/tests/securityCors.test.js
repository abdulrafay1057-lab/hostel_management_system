const assert = require('node:assert/strict');
const express = require('express');
const test = require('node:test');
const { cors } = require('../middleware/securityMiddleware');

test('settlement CORS preflight permits the idempotency header only for configured local origins', async (t) => {
    const allowedOrigins = new Set([
        'http://localhost:8443',
        'http://127.0.0.1:8443'
    ]);
    const app = express();
    app.use(cors(allowedOrigins));
    app.post('/api/fees/liabilities/:liabilityId/settlements', (req, res) => res.sendStatus(201));

    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });
    t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

    const url = `http://127.0.0.1:${server.address().port}/api/fees/liabilities/fixture/settlements`;
    for (const origin of allowedOrigins) {
        const response = await fetch(url, {
            method: 'OPTIONS',
            headers: {
                Origin: origin,
                'Access-Control-Request-Method': 'POST',
                'Access-Control-Request-Headers': 'authorization, content-type, idempotency-key'
            }
        });

        assert.equal(response.status, 204);
        assert.equal(response.headers.get('access-control-allow-origin'), origin);
        assert.equal(response.headers.get('access-control-allow-methods'), 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        assert.equal(response.headers.get('access-control-allow-headers'), 'Content-Type, Authorization, Idempotency-Key');
    }

    const rejected = await fetch(url, {
        method: 'OPTIONS',
        headers: {
            Origin: 'https://untrusted.example',
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'authorization, content-type, idempotency-key'
        }
    });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers.get('access-control-allow-origin'), null);
    assert.deepEqual(await rejected.json(), { success: false, message: 'Origin is not allowed.' });
});
