const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');

const HostelApplication = require('../models/HostelApplication');
const User = require('../models/User');
const Student = require('../models/Student');
const {
    createApplicationCredentials,
    generateApplicationAccessSecret,
    generateApplicationReference,
    hashApplicationAccessSecret,
    verifyApplicationAccessSecret
} = require('../utils/applicationCredentials');
const {
    assertApplicationTransition,
    toApplicantApplication,
    toReviewerApplication,
    validateApplicationSubmission
} = require('../utils/applicationValidation');

const id = () => new mongoose.Types.ObjectId();
const validSubmission = (overrides = {}) => ({
    applicantName: '  Example Applicant  ',
    registrationNumber: ' REG-1001 ',
    email: ' APPLICANT@EXAMPLE.TEST ',
    phone: ' 0300 000 0000 ',
    department: ' Computer Science ',
    academicSession: ' 2026-2027 ',
    ...overrides
});

test('application submission validation allowlists fields and normalizes Student-compatible identity', () => {
    const submission = validateApplicationSubmission(validSubmission());
    assert.deepEqual(submission, {
        applicantName: 'Example Applicant',
        registrationNumber: 'REG-1001',
        email: 'applicant@example.test',
        phone: '0300 000 0000',
        department: 'Computer Science',
        academicSession: '2026-2027',
        preferredHostelId: null
    });
    assert.throws(() => validateApplicationSubmission({ ...validSubmission(), role: 'admin' }), { status: 400 });
    for (const field of ['status', 'studentId', 'bedId', 'reviewedBy', 'decidedBy', 'identityVerifiedBy', 'submittedAt', 'applicationReference']) {
        assert.throws(() => validateApplicationSubmission({ ...validSubmission(), [field]: field === 'status' ? 'Approved' : 'forged' }), { status: 400 }, field);
    }
    assert.throws(() => validateApplicationSubmission([]), { status: 400 });
    assert.throws(() => validateApplicationSubmission(validSubmission({ email: 'invalid' })), { status: 400 });
    assert.throws(() => validateApplicationSubmission(validSubmission({ preferredHostelId: 'not-an-object-id' })), { status: 400 });
});

test('application model validates required fields and matches the existing Student record shape', async () => {
    const credentials = createApplicationCredentials();
    const submission = validateApplicationSubmission(validSubmission({ preferredHostelId: String(id()) }));
    const application = new HostelApplication({ ...submission, ...credentials });
    await application.validate();
    assert.equal(application.status, 'Pending');
    assert.match(application.applicationReference, /^HMA-[A-F\d]{32}$/);
    assert.equal(application.preferredHostelId.toString(), submission.preferredHostelId.toString());

    const student = new Student({
        name: application.applicantName,
        registrationNumber: application.registrationNumber,
        email: application.email,
        phone: application.phone,
        department: application.department
    });
    await student.validate();
    assert.equal(student.registrationNumber, application.registrationNumber);
    assert.equal(student.email, application.email);

    const incomplete = new HostelApplication({ ...credentials, applicantName: 'Only a name' });
    await assert.rejects(incomplete.validate(), (error) => error.name === 'ValidationError');
});

test('credential recovery metadata is optional but validated as a complete server-owned record', async () => {
    const credentials = createApplicationCredentials();
    const base = validateApplicationSubmission(validSubmission());
    const complete = new HostelApplication({
        ...base, ...credentials, credentialRecoveredBy: new mongoose.Types.ObjectId(),
        credentialRecoveredAt: new Date(), credentialRecoveryDescription: 'Registrar record checked.'
    });
    await complete.validate();
    const partial = new HostelApplication({
        ...base, ...createApplicationCredentials(), credentialRecoveredBy: new mongoose.Types.ObjectId()
    });
    await assert.rejects(partial.validate(), /Credential recovery requires an actor, timestamp, and verification description/);
});

test('application status-dependent invariants require review, decision, rejection, verified approval, and bounded history', async () => {
    const credentials = createApplicationCredentials();
    const base = validateApplicationSubmission(validSubmission());
    const underReview = new HostelApplication({
        ...base, ...credentials, status: 'Under Review', reviewedBy: id(), reviewedAt: new Date(),
        reviewNotes: [{ authorId: id(), text: 'Identity document checked.' }]
    });
    await underReview.validate();

    const rejected = new HostelApplication({
        ...base, ...createApplicationCredentials(), status: 'Rejected', reviewedBy: id(), reviewedAt: new Date(),
        decidedBy: id(), decidedAt: new Date(), rejectionReason: 'Eligibility requirements were not met.'
    });
    await rejected.validate();
    const rejectionMissingReason = new HostelApplication({
        ...base, ...createApplicationCredentials(), status: 'Rejected', reviewedBy: id(), reviewedAt: new Date(),
        decidedBy: id(), decidedAt: new Date()
    });
    await assert.rejects(rejectionMissingReason.validate(), /rejectionReason/);

    const approvedMissingLink = new HostelApplication({
        ...base, ...createApplicationCredentials(), status: 'Approved', reviewedBy: id(), reviewedAt: new Date(),
        decidedBy: id(), decidedAt: new Date(), identityVerifiedBy: id(), identityVerifiedAt: new Date(),
        identityVerificationDescription: 'University registrar record checked.', identityVerificationState: 'verified'
    });
    await assert.rejects(approvedMissingLink.validate(), /studentId/);
    const approvedMissingVerification = new HostelApplication({
        ...base, ...createApplicationCredentials(), status: 'Approved', reviewedBy: id(), reviewedAt: new Date(),
        decidedBy: id(), decidedAt: new Date(), studentId: id(), identityVerificationState: 'verified'
    });
    await assert.rejects(approvedMissingVerification.validate(), /identityVerificationState|identityVerifiedBy|identityVerifiedAt/);

    const pendingWithReview = new HostelApplication({ ...base, ...createApplicationCredentials(), reviewedBy: id(), reviewedAt: new Date() });
    await assert.rejects(pendingWithReview.validate(), /Pending applications cannot contain review activity/);
    const tooManyNotes = new HostelApplication({
        ...base, ...createApplicationCredentials(), status: 'Under Review', reviewedBy: id(), reviewedAt: new Date(),
        reviewNotes: Array.from({ length: 21 }, () => ({ authorId: id(), text: 'Review.' }))
    });
    await assert.rejects(tooManyNotes.validate(), /at most 20/);
    const tooMuchVerificationHistory = new HostelApplication({
        ...base, ...createApplicationCredentials(), status: 'Under Review', reviewedBy: id(), reviewedAt: new Date(),
        identityVerificationHistory: Array.from({ length: 51 }, () => ({ eventType: 'corrected', actorId: id(), occurredAt: new Date(), evidenceDescription: 'Independent registrar archive reviewed.', correctionReason: 'Original verification was demonstrably erroneous.' }))
    });
    await assert.rejects(tooMuchVerificationHistory.validate(), /50 events/);
});

test('application lifecycle permits only approved transitions and keeps decisions terminal', () => {
    assert.equal(assertApplicationTransition('Pending', 'Under Review'), true);
    assert.equal(assertApplicationTransition('Under Review', 'Approved'), true);
    assert.equal(assertApplicationTransition('Under Review', 'Rejected'), true);
    for (const [from, to] of [['Pending', 'Approved'], ['Pending', 'Rejected'], ['Approved', 'Under Review'], ['Rejected', 'Approved'], ['Under Review', 'Pending']]) {
        assert.throws(() => assertApplicationTransition(from, to), { status: 409 }, `${from} -> ${to}`);
    }
    assert.throws(() => assertApplicationTransition('unknown', 'Approved'), { status: 400 });
});

test('application model declares reference and secret uniqueness plus non-unique identity lookup indexes', () => {
    const indexes = HostelApplication.schema.indexes();
    assert.deepEqual(indexes, [
        [{ applicationReference: 1 }, { unique: true }],
        [{ accessSecretHash: 1 }, { unique: true }],
        [{ registrationNumber: 1, academicSession: 1 }, {}],
        [{ registrationNumberKey: 1, academicSessionKey: 1 }, {}],
        [{ status: 1, submittedAt: -1 }, {}],
        [{ studentId: 1 }, {}]
    ]);
    const { REQUIRED_INDEXES } = require('../config/indexReadiness');
    assert.equal(REQUIRED_INDEXES.length, 33);
    assert.equal(REQUIRED_INDEXES.filter((index) => index.model === 'AcademicSession').length, 2);
    assert.equal(REQUIRED_INDEXES.some((index) => index.model === 'HostelApplication'), false);
});

test('application references and access secrets use cryptographic random credentials and safe hashes', () => {
    const credential = createApplicationCredentials();
    assert.match(credential.applicationReference, /^HMA-[A-F\d]{32}$/);
    assert.match(credential.accessSecret, /^hmsa_v1\.[A-Za-z\d_-]{43}$/);
    assert.match(credential.accessSecretHash, /^sha256:[a-f\d]{64}$/);
    assert.notEqual(credential.accessSecret, credential.accessSecretHash);
    assert.equal(hashApplicationAccessSecret(credential.accessSecret), credential.accessSecretHash);
    assert.equal(verifyApplicationAccessSecret(credential.accessSecret, credential.accessSecretHash), true);
    assert.equal(verifyApplicationAccessSecret('hmsa_v1.invalid', credential.accessSecretHash), false);
    assert.equal(verifyApplicationAccessSecret(generateApplicationAccessSecret(), credential.accessSecretHash), false);
    assert.throws(() => hashApplicationAccessSecret('plaintext'), /invalid format/);
    assert.throws(() => hashApplicationAccessSecret(null), /must be a string/);
    assert.notEqual(generateApplicationReference(), generateApplicationReference());
});

test('application secrets and private review notes are excluded from ordinary serialization and applicant views', () => {
    const note = { authorId: id(), text: 'Private verification detail.', createdAt: new Date() };
    const application = new HostelApplication({
        ...validateApplicationSubmission(validSubmission()),
        ...createApplicationCredentials(),
        status: 'Under Review', reviewedBy: id(), reviewedAt: new Date(), reviewNotes: [note]
    });
    const serialized = application.toJSON();
    assert.equal(Object.hasOwn(serialized, 'accessSecretHash'), false);
    assert.equal(Object.hasOwn(serialized, 'reviewNotes'), false);
    assert.equal(JSON.stringify(serialized).includes(application.accessSecretHash), false);
    const applicantView = toApplicantApplication(application);
    assert.equal(Object.hasOwn(applicantView, 'accessSecretHash'), false);
    assert.equal(Object.hasOwn(applicantView, 'reviewNotes'), false);
    const reviewerView = toReviewerApplication(application);
    assert.equal(reviewerView.reviewNotes[0].text, note.text);
    assert.equal(Object.hasOwn(reviewerView, 'accessSecretHash'), false);
});

test('no Applicant User role or Bed allocation fields are added to the foundation', async () => {
    const user = new User({ name: 'Applicant', email: 'applicant@example.test', passwordHash: 'hash', role: 'applicant' });
    await assert.rejects(user.validate(), /role/);
    assert.equal(HostelApplication.schema.path('bedId'), undefined);
    assert.equal(HostelApplication.schema.path('roomId'), undefined);
    assert.equal(HostelApplication.schema.path('studentId').options.ref, 'Student');
});
