const mongoose = require('mongoose');
const HostelApplication = require('../models/HostelApplication');
const Hostel = require('../models/Hostel');
const AcademicSession = require('../models/AcademicSession');
const logActivity = require('../utils/logActivity');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const {
    createApplicationCredentials,
    APPLICATION_REFERENCE_PATTERN,
    ACCESS_SECRET_PATTERN,
    verifyApplicationAccessSecret
} = require('../utils/applicationCredentials');
const {
    INSTITUTIONAL_ACADEMIC_SESSION_POLICY,
    toApplicantApplication,
    validateApplicationSubmission,
    normalizeAcademicSession,
    normalizeApplicationIdentityKey
} = require('../utils/applicationValidation');

const MAX_CREDENTIAL_ATTEMPTS = 3;
const DUMMY_CREDENTIAL_HASH = `sha256:${'0'.repeat(64)}`;
const INVALID_TRACKING_MESSAGE = 'Application reference or access secret is invalid.';

const duplicateKeyFields = (error) => Object.keys(error?.keyPattern || {});
const isCredentialCollision = (error) => {
    const fields = duplicateKeyFields(error);
    if (fields.length) return fields.length === 1 && ['applicationReference', 'accessSecretHash'].includes(fields[0]);
    const message = String(error?.message || '');
    return /index: (?:applicationReference_1|accessSecretHash_1)\s+dup key/i.test(message);
};
const setNoStore = (res) => res.set('Cache-Control', 'no-store');
const invalidBody = (body, allowed) => !body || typeof body !== 'object' || Array.isArray(body)
    || (Object.getPrototypeOf(body) !== Object.prototype && Object.getPrototypeOf(body) !== null)
    || Object.keys(body).some((key) => !allowed.includes(key));

const createApplicationController = ({
    ApplicationModel = HostelApplication,
    HostelModel = Hostel,
    AcademicSessionModel = AcademicSession,
    activityLogger = logActivity,
    transaction = withTransaction,
    credentialsFactory = createApplicationCredentials,
    academicSessionPolicy = INSTITUTIONAL_ACADEMIC_SESSION_POLICY
} = {}) => {
    const submit = async (req, res) => {
        setNoStore(res);
        let input;
        let academicSession;
        try {
            input = validateApplicationSubmission(req.body);
            academicSession = normalizeAcademicSession(input.academicSession, academicSessionPolicy);
        } catch (error) {
            const status = Number.isInteger(error.status) ? error.status : 400;
            return res.status(status).json({ success: false, message: error.status === 503 ? error.message : error.message || 'Application details are invalid.' });
        }

        input.academicSession = academicSession;
        input.registrationNumberKey = normalizeApplicationIdentityKey(input.registrationNumber);

        for (let attempt = 0; attempt < MAX_CREDENTIAL_ATTEMPTS; attempt += 1) {
            const credentials = credentialsFactory();
            const { accessSecret, ...persistedCredentials } = credentials;
            try {
                const application = await transaction(async (session) => {
                    const activeSession = await AcademicSessionModel.findOneAndUpdate(
                        { status: 'Active' },
                        { $inc: { submissionFence: 1 } },
                        { new: true, session }
                    );
                    if (!activeSession) throw Object.assign(new Error('No Active academic session is configured.'), { status: 409 });
                    if (academicSession !== activeSession.name) {
                        throw Object.assign(new Error('The supplied academic session conflicts with the current Active session.'), { status: 409 });
                    }
                    input.academicSession = activeSession.name;
                    input.academicSessionId = activeSession._id;
                    input.academicSessionKey = normalizeApplicationIdentityKey(activeSession.name);
                    if (input.preferredHostelId) {
                        const preferredHostel = await HostelModel.findOne({
                            _id: input.preferredHostelId,
                            status: 'Active',
                            archivedAt: null
                        }).session(session);
                        if (!preferredHostel) throw Object.assign(new Error('Preferred Hostel is not active.'), { status: 400 });
                    }

                    const record = new ApplicationModel({
                        ...input,
                        ...persistedCredentials,
                        status: 'Pending',
                        submittedAt: new Date()
                    });
                    await record.save({ session, validateBeforeSave: true });
                    await activityLogger('Applicant submitted a Hostel application', 'brand', {
                        session,
                        required: true,
                        actorType: 'applicant',
                        action: 'application.submit',
                        resourceType: 'hostel_application',
                        resourceId: record.applicationReference
                    });
                    return record;
                });

                // The secret is disclosed only after withTransaction confirms commit.
                return res.status(201).json({
                    success: true,
                    message: 'Application submitted. Save the access secret; it will be shown only once.',
                    applicationReference: application.applicationReference,
                    accessSecret,
                    status: application.status,
                    submittedAt: application.submittedAt
                });
            } catch (error) {
                if (error.code === 11000) {
                    if (isCredentialCollision(error) && attempt + 1 < MAX_CREDENTIAL_ATTEMPTS) continue;
                    if (isCredentialCollision(error)) {
                        return res.status(503).json({ success: false, message: 'Application credentials could not be issued. Please retry later.' });
                    }
                    return res.status(409).json({ success: false, message: 'The application could not be created because of a conflicting record.' });
                }
                if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) {
                    return res.status(400).json({ success: false, message: 'Application details are invalid.' });
                }
                return sendTransactionError(res, error, 'Unable to submit the application. No access secret was issued.');
            }
        }
        return res.status(503).json({ success: false, message: 'Application credentials could not be issued. Please retry later.' });
    };

    const track = async (req, res) => {
        setNoStore(res);
        const body = req.body;
        if (invalidBody(body, ['applicationReference', 'accessSecret'])
            || typeof body.applicationReference !== 'string'
            || !APPLICATION_REFERENCE_PATTERN.test(body.applicationReference)
            || typeof body.accessSecret !== 'string'
            || !ACCESS_SECRET_PATTERN.test(body.accessSecret)) {
            return res.status(400).json({ success: false, message: 'A valid application reference and access secret are required.' });
        }

        try {
            const application = await ApplicationModel.findOne({ applicationReference: body.applicationReference })
                .select('+accessSecretHash')
                .lean();
            const expectedHash = application?.accessSecretHash || DUMMY_CREDENTIAL_HASH;
            const validSecret = verifyApplicationAccessSecret(body.accessSecret, expectedHash);
            if (!application || !validSecret) {
                return res.status(401).json({ success: false, message: INVALID_TRACKING_MESSAGE });
            }
            return res.status(200).json({ success: true, data: toApplicantApplication(application) });
        } catch {
            return res.status(500).json({ success: false, message: 'Unable to retrieve the application status.' });
        }
    };

    return { submit, track };
};

module.exports = { createApplicationController, isCredentialCollision };
