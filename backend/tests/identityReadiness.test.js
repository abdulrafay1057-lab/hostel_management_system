'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { EventEmitter } = require('node:events');
const {
    assertIdentityReady, bindIdentityReadinessInvalidation, invalidateIdentityReadiness, verifyIdentityReadiness
} = require('../config/identityReadiness');
const { REQUIRED_INDEXES } = require('../config/indexReadiness');
const { identityIndexRequirements, METADATA_COLLECTION, IDENTITY_MIGRATION_ID } = require('../utils/identityMigration');
const { MODELS } = require('../scripts/migrateIdentity');
const { createApplicationRouter } = require('../routes/applicationRoutes');

const collectionNames = {
    User: 'users', RegistrationCode: 'registrationcodes', Student: 'students', Room: 'rooms', Payment: 'payments',
    MaintenanceTicket: 'maintenancetickets', Hostel: 'hostels', Bed: 'beds', Allotment: 'allotments', RenewalRequest: 'renewalrequests',
    TransferRequest: 'transferrequests', VisitorVisit: 'visitorvisits', Notice: 'notices', Complaint: 'complaints',
    AcademicSession: 'academicsessions', FeeStructure: 'feestructures', FeeLiability: 'feeliabilities', AuthSession: 'authsessions',
    HostelService: 'hostelservices', ServiceRequest: 'servicerequests'
};
const fakeReadinessConnection = ({ metadata = [{ _id: IDENTITY_MIGRATION_ID, version: 1, state: 'complete' }], omitIndex } = {}) => {
    const indexes = new Map();
    for (const requirement of REQUIRED_INDEXES) {
        const name = collectionNames[requirement.model];
        if (!indexes.has(name)) indexes.set(name, []);
        indexes.get(name).push({ key: requirement.keys, unique: requirement.unique, sparse: requirement.sparse, partialFilterExpression: requirement.partialFilterExpression });
    }
    for (const requirement of identityIndexRequirements(MODELS)) {
        if (!indexes.has(requirement.collection)) indexes.set(requirement.collection, []);
        indexes.get(requirement.collection).push({ key: requirement.keys, ...requirement.options });
    }
    if (omitIndex) indexes.set(omitIndex.collection, (indexes.get(omitIndex.collection) || []).filter((x) => JSON.stringify(x.key) !== JSON.stringify(omitIndex.keys)));
    const docs = new Map([[METADATA_COLLECTION, metadata]]);
    const collection = (name) => ({
        listIndexes: () => ({ toArray: async () => indexes.get(name) || [] }),
        find: () => ({ toArray: async () => docs.get(name) || [] })
    });
    const db = {
        databaseName: 'test',
        listCollections: () => ({ toArray: async () => [...new Set([...indexes.keys(), METADATA_COLLECTION])].map((name) => ({ name })) }),
        collection
    };
    return { name: 'test', db };
};

test('identity readiness starts closed and cannot be opened by a caller-supplied verification receipt', () => {
    invalidateIdentityReadiness();
    assert.throws(assertIdentityReady, { code: 'IDENTITY_NOT_READY', status: 503 });
    assert.equal(require('../config/identityReadiness').markIdentityReady, undefined);
});

test('verified database-backed identity readiness opens only after indexes, migration metadata, and inventory pass', async () => {
    invalidateIdentityReadiness();
    await verifyIdentityReadiness({ connection: fakeReadinessConnection() });
    assert.equal(assertIdentityReady(), true);
    invalidateIdentityReadiness();
});

test('identity readiness fails closed for missing migration metadata and incompatible indexes', async () => {
    invalidateIdentityReadiness();
    await assert.rejects(verifyIdentityReadiness({ connection: fakeReadinessConnection({ metadata: [] }) }), /migration is incomplete/i);
    assert.throws(assertIdentityReady, { code: 'IDENTITY_NOT_READY' });
    await assert.rejects(verifyIdentityReadiness({ connection: fakeReadinessConnection({ omitIndex: { collection: 'students', keys: { registrationNumberKey: 1 } } }) }), /indexes are missing/i);
    assert.throws(assertIdentityReady, { code: 'IDENTITY_NOT_READY' });
});

test('MongoDB disconnection and close invalidate identity readiness until the database verifier succeeds again', async () => {
    invalidateIdentityReadiness();
    const connectionEvents = new EventEmitter();
    bindIdentityReadinessInvalidation(connectionEvents);
    await verifyIdentityReadiness({ connection: fakeReadinessConnection() });
    assert.equal(assertIdentityReady(), true);

    connectionEvents.emit('disconnected');
    assert.throws(assertIdentityReady, { code: 'IDENTITY_NOT_READY', status: 503 });
    connectionEvents.emit('connected');
    assert.throws(assertIdentityReady, { code: 'IDENTITY_NOT_READY', status: 503 }, 'reconnection alone must not restore the readiness receipt');

    await verifyIdentityReadiness({ connection: fakeReadinessConnection() });
    assert.equal(assertIdentityReady(), true);
    connectionEvents.emit('close');
    assert.throws(assertIdentityReady, { code: 'IDENTITY_NOT_READY', status: 503 });
    invalidateIdentityReadiness();
});

test('APPLICATIONS_ENABLED cannot bypass canonical identity readiness', async (t) => {
    invalidateIdentityReadiness();
    let indexChecks = 0;
    let controllerCalls = 0;
    const app = express();
    app.use('/api/applications', createApplicationRouter({
        featureEnabled: true,
        verifyIndexes: async () => { indexChecks += 1; },
        controller: {
            submit: (_req, res) => { controllerCalls += 1; res.sendStatus(201); },
            track: (_req, res) => { controllerCalls += 1; res.sendStatus(200); }
        }
    }));
    const server = await new Promise((resolve, reject) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        listening.once('error', reject);
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    for (const path of ['/', '/track']) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/applications${path}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
        });
        assert.equal(response.status, 503);
        assert.match((await response.json()).message, /canonical identity/i);
    }
    assert.equal(indexChecks, 0);
    assert.equal(controllerCalls, 0);
});
