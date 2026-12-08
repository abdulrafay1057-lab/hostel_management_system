'use strict';

const mongoose = require('mongoose');
const { verifyIdentityDatabaseReadiness } = require('../utils/identityMigration');
const { IdentityMigrationError } = require('../utils/identityMigration');

let identityReady = false;
const notReadyError = () => Object.assign(
    new Error('Canonical identity migration and database consistency verification must complete before identity operations are enabled.'),
    { status: 503, code: 'IDENTITY_NOT_READY' }
);

const assertIdentityReady = () => {
    if (!identityReady) throw notReadyError();
    return true;
};

const invalidateIdentityReadiness = () => { identityReady = false; };

const bindIdentityReadinessInvalidation = (connection = mongoose.connection) => {
    if (!connection || typeof connection.on !== 'function') throw new TypeError('A MongoDB connection event source is required.');
    connection.on('disconnected', invalidateIdentityReadiness);
    connection.on('close', invalidateIdentityReadiness);
};

const verifyIdentityReadiness = async ({ connection = mongoose.connection } = {}) => {
    identityReady = false;
    if (!connection?.db || typeof connection.name !== 'string' || connection.name !== connection.db.databaseName) {
        throw notReadyError();
    }
    try {
        await verifyIdentityDatabaseReadiness({ db: connection.db });
        identityReady = true;
        return true;
    } catch (error) {
        identityReady = false;
        const message = error instanceof IdentityMigrationError
            ? error.message
            : 'Canonical identity database verification could not be completed. Check database connectivity and read permissions; no writes were performed.';
        const failure = new Error(message);
        failure.name = 'IdentityReadinessError';
        failure.code = 'IDENTITY_NOT_READY';
        failure.status = 503;
        throw failure;
    }
};

bindIdentityReadinessInvalidation();

module.exports = { assertIdentityReady, bindIdentityReadinessInvalidation, invalidateIdentityReadiness, verifyIdentityReadiness };
