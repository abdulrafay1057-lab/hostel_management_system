const mongoose = require('mongoose');

const authSessionSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    sessionIdHash: { type: String, required: true, immutable: true, select: false },
    createdAt: { type: Date, required: true, immutable: true },
    lastActivityAt: { type: Date, required: true },
    absoluteExpiresAt: { type: Date, required: true, immutable: true },
    revokedAt: { type: Date, default: null },
    revocationReason: { type: String, enum: ['logout', 'account_disabled'], default: null }
}, { timestamps: true, autoIndex: false, autoCreate: false });

authSessionSchema.index({ sessionIdHash: 1 }, { unique: true });
authSessionSchema.index({ userId: 1, revokedAt: 1, lastActivityAt: -1 });

module.exports = mongoose.model('AuthSession', authSessionSchema);
