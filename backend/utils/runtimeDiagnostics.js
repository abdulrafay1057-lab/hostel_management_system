'use strict';

// Never log messages, stacks, URIs, hostnames, request data or driver objects.
const classifyRuntimeError = (error) => {
    const queue = [error];
    const seen = new Set();
    const errors = [];
    while (queue.length && seen.size < 40) {
        const current = queue.shift();
        if (!current || typeof current !== 'object' || seen.has(current)) continue;
        seen.add(current);
        errors.push(current);
        queue.push(current.cause, current.reason, current.error, current.originalError);
        if (current.servers instanceof Map) {
            for (const server of current.servers.values()) queue.push(server);
        }
    }
    if (errors.some((item) => item.code === 18 || item.codeName === 'AuthenticationFailed')) return 'authentication';
    if (errors.some((item) => item.code === 13)) return 'authorization';
    const codes = errors.map((item) => typeof item.code === 'string' ? item.code : '');
    if (codes.some((code) => /^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_VERIFY_|UNABLE_TO_GET_ISSUER_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_)/.test(code))) return 'tls';
    if (codes.some((code) => ['ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code))) return 'network-or-dns';
    if (errors.some((item) => ['MongoParseError', 'MongoInvalidArgumentError'].includes(item.name))) return 'driver-configuration';
    if (errors.some((item) => ['MongoServerSelectionError', 'MongooseServerSelectionError', 'MongoNetworkError'].includes(item.name))) return 'connection-selection';
    if (errors.some((item) => item.name === 'ConfigurationError' || /^Configuration error:/.test(item.message || ''))) return 'environment-configuration';
    if (errors.some((item) => ['DatabaseReadinessError', 'IdentityReadinessError', 'IndexReadinessError', 'IdentityMigrationError'].includes(item.name))) return 'readiness-rejected';
    if (errors.some((item) => ['TypeError', 'ReferenceError', 'SyntaxError'].includes(item.name))) return 'javascript-error';
    return 'unexpected-error';
};

const STARTUP_STAGES = new Set(['connection', 'transactions', 'indexes', 'counters', 'housing', 'identity', 'startup']);
const CATEGORIES = new Set(['authentication', 'authorization', 'tls', 'network-or-dns', 'driver-configuration',
    'connection-selection', 'environment-configuration', 'readiness-rejected', 'javascript-error', 'unexpected-error']);
const runStartupStage = async (stage, operation) => {
    if (!STARTUP_STAGES.has(stage)) throw new Error('Invalid startup stage.');
    try { return await operation(); }
    catch (cause) {
        const error = new Error('Startup readiness failed.', { cause });
        error.startupDiagnostic = Object.freeze({ stage, category: classifyRuntimeError(cause) });
        throw error;
    }
};

const logStartupFailure = (error, logger = console.error) => {
    const diagnostic = error?.startupDiagnostic;
    const stage = STARTUP_STAGES.has(diagnostic?.stage) ? diagnostic.stage : 'startup';
    const category = CATEGORIES.has(diagnostic?.category) ? diagnostic.category : classifyRuntimeError(error);
    logger(JSON.stringify({ event: 'hms-startup-failed', stage, category }));
};

module.exports = { classifyRuntimeError, runStartupStage, logStartupFailure };
