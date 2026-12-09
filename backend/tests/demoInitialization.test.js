'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { validateTarget: validateIdentityTarget, parseCliArguments: parseIdentityArgs } = require('../utils/identityMigration');
const { validateTarget: validateHousingTarget, parseCliArguments: parseHousingArgs } = require('../scripts/migrateHousing');
const { DEMO_URI, validateDemoCounterConfiguration } = require('../scripts/initializeDemoCounters');

const uri = 'mongodb://127.0.0.1:27018/hms_demo?replicaSet=hmsTestRs';
const v2Uri = 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs';
const env = { NODE_ENV: 'test', APPLICATIONS_ENABLED: 'false' };
const identityConfirmations = {
    target: 'DEMO:hms_demo',
    empty: 'DEMO:hms_demo:EMPTY',
    demoBootstrap: true,
    quiescent: true,
    applicationTrafficDisabled: true
};

test('identity demo initialization is exact-target, empty-only, and requires traffic-off confirmations', () => {
    assert.equal(DEMO_URI, uri);
    assert.equal(validateIdentityTarget({
        targetName: 'demo', mode: 'apply', uri, env, confirmations: identityConfirmations, initializeEmpty: true
    }).database, 'hms_demo');
    assert.throws(() => validateIdentityTarget({
        targetName: 'demo', mode: 'apply', uri: uri.replace('hms_demo', 'hms_test_integration'),
        env, confirmations: identityConfirmations, initializeEmpty: true
    }), /does not match the approved demo/i);
    assert.throws(() => validateIdentityTarget({
        targetName: 'demo', mode: 'apply', uri, env: { ...env, APPLICATIONS_ENABLED: 'true' },
        confirmations: identityConfirmations, initializeEmpty: true
    }), /Demo bootstrap requires/i);
    assert.throws(() => validateIdentityTarget({
        targetName: 'demo', mode: 'apply', uri, env, confirmations: identityConfirmations, initializeEmpty: false
    }), /Demo bootstrap requires/i);
    const parsed = parseIdentityArgs([
        '--target=demo', '--mode=apply', '--confirm-target=DEMO:hms_demo', '--demo-bootstrap-confirmed',
        '--initialize-empty', '--confirm-empty=DEMO:hms_demo:EMPTY', '--maintenance-window-confirmed',
        '--application-traffic-disabled-confirmed'
    ]);
    assert.equal(parsed.targetName, 'demo');
    assert.equal(parsed.confirmations.demoBootstrap, true);
});

test('housing demo initialization is exact-target and requires explicit demo and traffic-off confirmations', () => {
    const confirmations = { target: 'DEMO:hms_demo', demoBootstrap: true, applicationTrafficDisabled: true };
    assert.equal(validateHousingTarget({ targetName: 'demo', mode: 'apply', uri, env, confirmations }).database, 'hms_demo');
    assert.throws(() => validateHousingTarget({
        targetName: 'demo', mode: 'apply', uri: uri.replace('hms_demo', 'hms_test_identity_migration'), env, confirmations
    }), /does not match the approved demo/i);
    assert.throws(() => validateHousingTarget({
        targetName: 'demo', mode: 'apply', uri, env: { ...env, APPLICATIONS_ENABLED: 'true' }, confirmations
    }), /Demo housing initialization requires/i);
    const parsed = parseHousingArgs([
        '--target=demo', '--mode=apply', '--confirm-target=DEMO:hms_demo', '--demo-bootstrap-confirmed',
        '--application-traffic-disabled-confirmed'
    ]);
    assert.equal(parsed.targetName, 'demo');
    assert.equal(parsed.confirmations.applicationTrafficDisabled, true);
});

test('demo counter initializer accepts only the exact isolated URI and disabled application traffic', () => {
    assert.equal(validateDemoCounterConfiguration({ ...env, HMS_DEMO_COUNTER_URI: uri }).database, 'hms_demo');
    assert.throws(() => validateDemoCounterConfiguration({
        ...env, HMS_DEMO_COUNTER_URI: uri.replace('hms_demo', 'hms_test_integration')
    }), /must exactly identify/i);
    assert.throws(() => validateDemoCounterConfiguration({
        ...env, APPLICATIONS_ENABLED: 'true', HMS_DEMO_COUNTER_URI: uri
    }), /APPLICATIONS_ENABLED=false/i);
});

test('hms_demo_v2 is a separately exact, empty-only target in every guarded bootstrap procedure', () => {
    const identityV2 = {
        target: 'DEMO_V2:hms_demo_v2', empty: 'DEMO_V2:hms_demo_v2:EMPTY',
        demoBootstrap: true, quiescent: true, applicationTrafficDisabled: true
    };
    assert.equal(validateIdentityTarget({
        targetName: 'demo_v2', mode: 'apply', uri: v2Uri, env,
        confirmations: identityV2, initializeEmpty: true
    }).database, 'hms_demo_v2');
    assert.throws(() => validateIdentityTarget({
        targetName: 'demo_v2', mode: 'apply', uri: v2Uri.replace('hms_demo_v2', 'hms_demo_v3'),
        env, confirmations: identityV2, initializeEmpty: true
    }), /does not match the approved demo_v2/i);
    assert.throws(() => validateIdentityTarget({
        targetName: 'demo_v2', mode: 'apply', uri: v2Uri, env: { ...env, APPLICATIONS_ENABLED: 'true' },
        confirmations: identityV2, initializeEmpty: true
    }), /Demo bootstrap requires/i);

    const housingV2 = { target: 'DEMO_V2:hms_demo_v2', demoBootstrap: true, applicationTrafficDisabled: true };
    assert.equal(validateHousingTarget({
        targetName: 'demo_v2', mode: 'apply', uri: v2Uri, env, confirmations: housingV2
    }).database, 'hms_demo_v2');
    assert.throws(() => validateHousingTarget({
        targetName: 'demo_v2', mode: 'apply', uri: v2Uri.replace('hms_demo_v2', 'hms_demo_v3'), env,
        confirmations: housingV2
    }), /does not match the approved demo_v2/i);
    assert.throws(() => validateHousingTarget({
        targetName: 'demo_v2', mode: 'apply', uri: v2Uri, env: { ...env, APPLICATIONS_ENABLED: 'true' },
        confirmations: housingV2
    }), /Demo housing initialization requires/i);

    assert.equal(validateDemoCounterConfiguration({ ...env, HMS_DEMO_COUNTER_URI: v2Uri }).database, 'hms_demo_v2');
    assert.throws(() => validateDemoCounterConfiguration({
        ...env, HMS_DEMO_COUNTER_URI: v2Uri.replace('hms_demo_v2', 'hms_demo_v3')
    }), /exactly identify/i);
});
