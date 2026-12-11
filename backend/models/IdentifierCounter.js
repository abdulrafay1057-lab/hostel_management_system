const mongoose = require('mongoose');

const identifierCounterSchema = new mongoose.Schema({
    _id: { type: String, required: true },
    sequence: {
        type: Number,
        required: true,
        min: 0,
        validate: { validator: Number.isSafeInteger, message: 'Counter sequence must be a safe integer.' }
    }
}, { versionKey: false, autoIndex: false, autoCreate: false });

module.exports = mongoose.model('IdentifierCounter', identifierCounterSchema);
