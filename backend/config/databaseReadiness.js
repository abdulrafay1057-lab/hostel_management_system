const mongoose = require('mongoose');
const User = require('../models/User');
const IdentifierCounter = require('../models/IdentifierCounter');
const Payment = require('../models/Payment');
const MaintenanceTicket = require('../models/MaintenanceTicket');
const { IDENTIFIERS } = require('../utils/identifiers');

const readinessError = (message) => {
    const error = new Error(message);
    error.name = 'DatabaseReadinessError';
    return error;
};

const verifyTransactionReadiness = async ({ connection = mongoose.connection } = {}) => {
    if (!connection?.db || typeof connection.startSession !== 'function') {
        throw readinessError('MongoDB transaction readiness failed: establish a database connection before startup verification.');
    }

    let hello;
    try {
        hello = await connection.db.admin().command({ hello: 1 });
    } catch {
        throw readinessError('MongoDB transaction readiness failed: topology could not be verified. Check database availability and permissions.');
    }

    const isMongos = hello.msg === 'isdbgrid';
    const isWritableReplicaSet = typeof hello.setName === 'string' && hello.setName.length > 0;
    if ((!isMongos && !isWritableReplicaSet) || hello.isWritablePrimary !== true) {
        throw readinessError('MongoDB transaction readiness failed: use a writable replica-set primary or a writable sharded deployment through mongos; standalone MongoDB is unsupported.');
    }

    let session;
    try {
        session = await connection.startSession();
    } catch {
        throw readinessError('MongoDB transaction readiness failed: a transaction session could not be started.');
    }

    let failure;
    try {
        const probeCollection = connection.db.collection(User.collection.collectionName);
        await session.withTransaction(async () => {
            await probeCollection.findOne({}, { projection: { _id: 1 }, session });
        }, {
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
            readPreference: 'primary'
        });
    } catch {
        failure = readinessError('MongoDB transaction readiness failed: the read-only transaction probe did not complete. Verify replica-set or sharded transaction support and retry startup.');
    }

    try {
        await session.endSession();
    } catch {
        if (!failure) {
            failure = readinessError('MongoDB transaction readiness failed: the probe session could not be closed. Restart safely after checking database availability.');
        } else {
            failure.message += ' The probe session also could not be closed.';
        }
    }

    if (failure) throw failure;
    return true;
};

const numericSuffixSequence = (identifier, definition) => {
    if (typeof identifier !== 'string' || !identifier.startsWith(definition.prefix)) return null;
    const suffix = identifier.slice(definition.prefix.length);
    if (!/^\d+$/.test(suffix)) return null;

    const normalized = suffix.replace(/^0+(?=\d)/, '');
    if (normalized.length > 16) {
        throw readinessError(`Identifier counter readiness failed: an existing ${definition.prefix} identifier has an unsafe numeric suffix.`);
    }

    const suffixValue = BigInt(normalized);
    if (suffixValue > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw readinessError(`Identifier counter readiness failed: an existing ${definition.prefix} identifier has an unsafe numeric suffix.`);
    }

    const offset = BigInt(definition.offset);
    const minimum = suffixValue > offset ? suffixValue - offset : 0n;
    if (minimum > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw readinessError(`Identifier counter readiness failed: an existing ${definition.prefix} identifier exceeds the safe allocation range.`);
    }
    return Number(minimum);
};

const scanMinimumSequence = async (collection, field, definition) => {
    let cursor;
    let minimumSequence = 0;
    try {
        cursor = collection.find({}, { projection: { [field]: 1, _id: 0 } });
        for await (const record of cursor) {
            const requiredSequence = numericSuffixSequence(record[field], definition);
            if (requiredSequence !== null) minimumSequence = Math.max(minimumSequence, requiredSequence);
        }
    } catch (error) {
        if (error?.name === 'DatabaseReadinessError') throw error;
        throw readinessError(`Identifier counter readiness failed: existing ${definition.prefix} identifiers could not be inspected. Check database availability and read permissions.`);
    } finally {
        if (cursor) {
            try {
                await cursor.close();
            } catch {
                // A failed scan is reported above; a close failure must not expose driver details.
            }
        }
    }
    return minimumSequence;
};

const verifyIdentifierCounterReadiness = async ({
    counterCollection = IdentifierCounter.collection,
    paymentCollection = Payment.collection,
    maintenanceCollection = MaintenanceTicket.collection
} = {}) => {
    const definitions = [
        { kind: 'payment', collection: paymentCollection, field: 'transactionId' },
        { kind: 'maintenance', collection: maintenanceCollection, field: 'ticketId' }
    ];
    const readiness = {};

    for (const { kind, collection, field } of definitions) {
        const definition = IDENTIFIERS[kind];
        let counter;
        try {
            counter = await counterCollection.findOne({ _id: definition.counterId }, { projection: { _id: 1, sequence: 1 } });
        } catch {
            throw readinessError(`Identifier counter readiness failed: the ${kind} counter could not be read. Check database availability and permissions.`);
        }

        if (!counter) {
            throw readinessError(`Identifier counter readiness failed: required ${kind} counter is missing. Provision it through the approved deployment procedure; startup will not initialize it.`);
        }
        if (typeof counter.sequence !== 'number' || !Number.isSafeInteger(counter.sequence) || counter.sequence < 0) {
            throw readinessError(`Identifier counter readiness failed: the ${kind} counter sequence must be a nonnegative safe integer.`);
        }
        if (!Number.isSafeInteger(definition.offset + counter.sequence + 1)) {
            throw readinessError(`Identifier counter readiness failed: the ${kind} counter leaves no safe next identifier allocation.`);
        }

        const minimumSequence = await scanMinimumSequence(collection, field, definition);
        if (counter.sequence < minimumSequence) {
            throw readinessError(`Identifier counter readiness failed: the ${kind} counter is behind existing ${definition.prefix} identifiers. Quiesce writes and follow the controlled counter remediation procedure.`);
        }

        readiness[kind] = Object.freeze({
            counterId: definition.counterId,
            sequence: counter.sequence,
            minimumSequence,
            nextIdentifier: `${definition.prefix}${definition.offset + counter.sequence + 1}`
        });
    }

    return Object.freeze(readiness);
};

module.exports = {
    numericSuffixSequence,
    verifyIdentifierCounterReadiness,
    verifyTransactionReadiness
};
