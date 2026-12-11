const IdentifierCounter = require('../models/IdentifierCounter');
const { isRetryableTransactionConflict } = require('./transactions');

const IDENTIFIERS = Object.freeze({
    payment: { counterId: 'payment', prefix: 'TX-', offset: 1042 },
    maintenance: { counterId: 'maintenance', prefix: 'MR-', offset: 31 }
});

const allocationError = () => {
    const error = new Error('Generated identifier counter is unavailable.');
    error.code = 'IDENTIFIER_COUNTER_UNAVAILABLE';
    error.status = 503;
    return error;
};

const allocateIdentifier = async (kind, { session } = {}) => {
    const definition = IDENTIFIERS[kind];
    if (!definition) throw new TypeError('Unknown identifier type.');

    const options = { new: true, runValidators: true };
    if (session) options.session = session;

    // Counters are provisioned before deployment. No upsert or count-based fallback
    // is used, so a missing counter fails safely instead of introducing a race.
    let counter;
    try {
        counter = await IdentifierCounter.findOneAndUpdate(
            { _id: definition.counterId },
            { $inc: { sequence: 1 } },
            options
        );
    } catch (error) {
        // Preserve transient transaction labels so MongoDB's withTransaction
        // retry loop can rerun the complete operation. Only non-retryable
        // counter failures are converted to the sanitized availability error.
        if (isRetryableTransactionConflict(error)) throw error;
        throw allocationError();
    }
    if (!counter || !Number.isSafeInteger(counter.sequence) || counter.sequence < 1) {
        throw allocationError();
    }

    return `${definition.prefix}${definition.offset + counter.sequence}`;
};

module.exports = { IDENTIFIERS, allocateIdentifier };
