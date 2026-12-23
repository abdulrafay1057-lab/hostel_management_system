'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyRuntimeError, runStartupStage, logStartupFailure } = require('../utils/runtimeDiagnostics');

test('startup diagnostics classify nested driver errors without exposing messages', async () => {
    const secret = 'mongodb://private:password@example.invalid/db';
    for (const [cause, category] of [
        [{ code: 18 }, 'authentication'],
        [{ code: 13 }, 'authorization'],
        [{ code: 'CERT_HAS_EXPIRED' }, 'tls'],
        [{ code: 'ENOTFOUND' }, 'network-or-dns'],
        [{ name: 'MongoParseError' }, 'driver-configuration'],
        [{ name: 'TypeError' }, 'javascript-error']
    ]) {
        const error = new Error(secret, { cause: { ...cause, message: secret } });
        assert.equal(classifyRuntimeError(error), category);
        try { await runStartupStage('connection', async () => { throw error; }); }
        catch (failure) {
            const lines = [];
            logStartupFailure(failure, (line) => lines.push(line));
            assert.deepEqual(JSON.parse(lines[0]), { event: 'hms-startup-failed', stage: 'connection', category });
            assert.doesNotMatch(lines[0], /private|password|example/);
        }
    }
});

test('readiness and configuration failures stay distinct and unknown fields are not logged', async () => {
    await assert.rejects(runStartupStage('housing', async () => {
        throw Object.assign(new Error('private record'), { name: 'DatabaseReadinessError' });
    }), (error) => {
        assert.deepEqual(error.startupDiagnostic, { stage: 'housing', category: 'readiness-rejected' });
        return true;
    });
    assert.equal(classifyRuntimeError(new Error('Configuration error: MONGO_URI must be configured.')), 'environment-configuration');
    const lines = [];
    logStartupFailure({ startupDiagnostic: { stage: 'secret', category: 'secret' } }, (line) => lines.push(line));
    assert.doesNotMatch(lines[0], /secret/);
});
