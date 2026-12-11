const mongoose = require('mongoose');
const HostelApplication = require('../models/HostelApplication');
const logActivity = require('../utils/logActivity');
const { denyUnlessRole } = require('../utils/accessControl');
const { isTransactionUnavailable, sendTransactionError, withTransaction } = require('../utils/transactions');
const { createApplicationCredentials, hashApplicationAccessSecret } = require('../utils/applicationCredentials');

const MAX_RECOVERY_ATTEMPTS = 3;
const validObjectId = (value) => typeof value === 'string'
    && /^[a-f\d]{24}$/i.test(value)
    && mongoose.Types.ObjectId.isValid(value);
const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null));
const hasOnlyKeys = (value, allowed) => isPlainObject(value) && Object.keys(value).every((key) => allowed.includes(key));
const isUnknownCommitOutcome = (error) => error?.codeName === 'UnknownTransactionCommitResult'
    || (typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel('UnknownTransactionCommitResult'));
const isSecretHashCollision = (error) => error?.code === 11000
    && (Object.hasOwn(error.keyPattern || {}, 'accessSecretHash')
        || /index: accessSecretHash_1\s+dup key/i.test(String(error.message || '')));

const validateVerification = (body) => {
    if (!hasOnlyKeys(body, ['identityVerification'])) return null;
    const verification = body.identityVerification;
    if (!hasOnlyKeys(verification, ['confirmed', 'applicantMatchConfirmed', 'evidenceDescription'])
        || verification.confirmed !== true
        || verification.applicantMatchConfirmed !== true
        || typeof verification.evidenceDescription !== 'string') return null;

    const description = verification.evidenceDescription.normalize('NFKC').trim();
    const digitCount = (description.match(/\d/g) || []).length;
    if (description.length < 3 || description.length > 300
        || /[\u0000-\u001f\u007f]/.test(description)
        || /[^\s@]+@[^\s@]+\.[^\s@]+/.test(description)
        || digitCount >= 7
        || /hmsa_v1\.|sha256:[a-f\d]{64}|HMA-[A-F\d]{32}/i.test(description)) return null;
    return description;
};

const createApplicationRecoveryController = ({
    ApplicationModel = HostelApplication,
    activityLogger = logActivity,
    transaction = withTransaction,
    credentialsFactory = createApplicationCredentials,
    now = () => new Date()
} = {}) => {
    const recoverAccess = async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (denyUnlessRole(req, res, 'admin')) return;
        const { id } = req.params || {};
        if (!validObjectId(id)) return res.status(400).json({ success: false, message: 'A valid application ID is required.' });
        const evidenceDescription = validateVerification(req.body);
        if (!evidenceDescription) {
            return res.status(400).json({
                success: false,
                message: 'Fresh Admin confirmation of the claimant identity, application match, and a brief non-sensitive institutional verification description are required.'
            });
        }

        let snapshot;
        try {
            snapshot = await ApplicationModel.findById(id).select('+accessSecretHash').lean();
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to recover application access.' });
        }
        if (!snapshot) return res.status(404).json({ success: false, message: 'Application not found.' });
        if (typeof snapshot.accessSecretHash !== 'string') {
            return res.status(503).json({ success: false, message: 'Application credentials are unavailable for safe recovery.' });
        }

        for (let attempt = 0; attempt < MAX_RECOVERY_ATTEMPTS; attempt += 1) {
            let credentials;
            let accessSecretHash;
            try {
                credentials = credentialsFactory();
                if (!credentials || typeof credentials.accessSecret !== 'string' || typeof credentials.accessSecretHash !== 'string') {
                    throw new TypeError('Credential generator returned an invalid result.');
                }
                accessSecretHash = hashApplicationAccessSecret(credentials.accessSecret);
                if (accessSecretHash !== credentials.accessSecretHash) throw new TypeError('Credential generator returned inconsistent material.');
            } catch {
                return res.status(503).json({ success: false, message: 'Application credentials could not be issued. Please retry later.' });
            }
            const recoveredAt = now();
            try {
                await transaction(async (session) => {
                    const updated = await ApplicationModel.findOneAndUpdate({
                        _id: id,
                        accessSecretHash: snapshot.accessSecretHash
                    }, {
                        $set: {
                            accessSecretHash,
                            credentialRecoveredBy: req.user._id,
                            credentialRecoveredAt: recoveredAt,
                            credentialRecoveryDescription: evidenceDescription
                        }
                    }, { new: true, runValidators: true, session });

                    if (!updated) {
                        throw Object.assign(new Error('Application credentials changed during recovery.'), { status: 409 });
                    }

                    await activityLogger('Applicant access credentials recovered after institutional verification', 'amber', {
                        session,
                        required: true,
                        actor: req.user,
                        action: 'application.access.recover',
                        resourceType: 'hostel_application',
                        resourceId: id,
                        verificationDescription: evidenceDescription
                    });
                });

                return res.status(200).json({
                    success: true,
                    message: 'Application access was recovered. Save the new access secret; it will be shown only once.',
                    applicationReference: snapshot.applicationReference,
                    accessSecret: credentials.accessSecret
                });
            } catch (error) {
                if (isSecretHashCollision(error) && attempt + 1 < MAX_RECOVERY_ATTEMPTS) continue;
                if (isSecretHashCollision(error)) {
                    return res.status(503).json({ success: false, message: 'Application credentials could not be issued. Please retry later.' });
                }
                if (isUnknownCommitOutcome(error)) {
                    return res.status(503).json({
                        success: false,
                        message: 'The recovery outcome could not be confirmed and no new secret was disclosed. Have an Admin independently verify the claimant and initiate a fresh recovery before providing access.'
                    });
                }
                return sendTransactionError(res, error, 'Unable to recover application access. No credential was disclosed.');
            }
        }

        return res.status(503).json({ success: false, message: 'Application credentials could not be issued. Please retry later.' });
    };

    return { recoverAccess };
};

module.exports = { createApplicationRecoveryController, isUnknownCommitOutcome, validateVerification };
