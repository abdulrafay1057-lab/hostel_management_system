const mongoose = require('mongoose');

const isTransactionUnavailable = (error) => Boolean(error && (
    error.code === 20
    || error.codeName === 'IllegalOperation'
    || /transaction numbers are only allowed on a replica set member or mongos|transactions are not supported/i.test(error.message || '')
));

const isRetryableTransactionConflict = (error) => Boolean(error && (
    error.code === 112
    || error.codeName === 'WriteConflict'
    || (typeof error.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError'))
));

const withTransaction = async (work) => {
    const session = await mongoose.startSession();
    try {
        let result;
        await session.withTransaction(async () => {
            result = await work(session);
        }, {
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
            readPreference: 'primary'
        });
        return result;
    } finally {
        await session.endSession();
    }
};

const sendTransactionError = (res, error, fallbackMessage) => {
    if (isTransactionUnavailable(error)) {
        return res.status(503).json({
            success: false,
            message: 'This operation requires MongoDB transaction support on a replica set or sharded deployment.'
        });
    }
    if (isRetryableTransactionConflict(error)) {
        return res.status(409).json({
            success: false,
            message: 'A concurrent database change prevented this operation. Refresh the affected records and retry.'
        });
    }
    const status = Number.isInteger(error.status) ? error.status : 500;
    const message = status < 500 ? error.message : fallbackMessage;
    return res.status(status).json({ success: false, message });
};

module.exports = { isRetryableTransactionConflict, isTransactionUnavailable, sendTransactionError, withTransaction };
