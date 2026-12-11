'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const password = 'Synthetic-identity-integration-password';
const studentPayload = (label, overrides = {}) => ({
    name: 'Synthetic Identity Student ' + label,
    registrationNumber: 'C5-IDENTITY-' + label,
    email: 'c5-identity-' + label.toLowerCase() + '@integration.invalid',
    phone: '03001234567',
    department: 'Integration Testing',
    roomNumber: null,
    ...overrides
});
const applicantPayload = (label, overrides = {}) => ({
    applicantName: 'Synthetic Identity Applicant ' + label,
    registrationNumber: 'C5-IDENTITY-' + label,
    email: 'c5-identity-app-' + label.toLowerCase() + '@integration.invalid',
    phone: '03001234567',
    department: 'Integration Testing',
    academicSession: 'Fall 2026',
    ...overrides
});

test('real MongoDB canonical identity ownership, lifecycle, institutional account, and concurrency invariants', { timeout: 900_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, request }) => {
        const { hashPassword, signToken: signJwtToken, verifyPassword } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const passwordHash = await hashPassword(password);
        const userFor = async (role, studentId) => {
            const linkedStudent = studentId ? await models.Student.findById(studentId).select('email').lean() : null;
            if (studentId && !linkedStudent) throw new Error('The synthetic linked Student fixture must exist before its User account is created.');
            const user = await fixtures.create('User', {
                name: 'C5 ' + role,
                email: linkedStudent?.email || database.uniqueTestIdentifier('identity-' + role) + '@integration.invalid',
                passwordHash, role, isActive: true, ...(studentId ? { studentId } : {})
            });
            return { user, token: signToken({ id: String(user._id), role }) };
        };
        const admin = await userFor('admin');
        await fixtures.create('AcademicSession', {
            name: 'Fall 2026', semester: 'Fall', year: 2026,
            startDate: new Date('2026-08-01T00:00:00.000Z'), endDate: new Date('2026-12-31T00:00:00.000Z'),
            status: 'Active', submissionFence: 0,
            createdBy: admin.user._id, updatedBy: admin.user._id,
            activatedBy: admin.user._id, activatedAt: new Date('2026-08-01T00:00:00.000Z')
        });
        const linkedStudent = await fixtures.create('Student', studentPayload('linked'));
        const studentUser = await userFor('student', linkedStudent._id);

        await t.test('equivalent canonical registration numbers cannot create duplicate Students', async () => {
            const registrationNumber = 'C5-RACE-' + new mongoose.Types.ObjectId().toString();
            const firstPayload = studentPayload('race-a', { registrationNumber });
            const unicodeEquivalent = '  ' + registrationNumber.toLowerCase().replace(/^c5-/, 'Ｃ５-') + '  ';
            const secondPayload = studentPayload('race-b', { registrationNumber: unicodeEquivalent });
            const results = await Promise.all([firstPayload, secondPayload].map((body) =>
                request('/api/students', { method: 'POST', token: admin.token, body })
            ));
            assert.deepEqual(results.map((item) => item.status).sort(), [201, 409]);
            const winner = await models.Student.findOne({ registrationNumberKey: registrationNumber.toLowerCase() }).lean();
            assert.ok(winner);
            assert.equal(await models.Student.countDocuments({ registrationNumberKey: registrationNumber.toLowerCase() }), 1);
            assert.equal(await models.IdentityClaim.countDocuments({
                kind: 'student_registration', normalizedValue: registrationNumber.toLowerCase(), state: 'reserved'
            }), 1);
            assert.equal(await models.IdentityClaim.countDocuments({ kind: 'email', ownerType: 'student', ownerId: winner._id, state: 'reserved' }), 1);
        });

        await t.test('Student and institutional account creation racing for one email leave one canonical owner', async () => {
            const email = database.uniqueTestIdentifier('cross-collection') + '@integration.invalid';
            const body = studentPayload('cross-email', { email });
            const results = await Promise.all([
                request('/api/students', { method: 'POST', token: admin.token, body }),
                request('/api/accounts/staff', {
                    method: 'POST', token: admin.token,
                    body: { name: 'C5 Office Operator', email, password, role: 'office_staff' }
                })
            ]);
            assert.equal(results.filter((item) => item.status === 201).length, 1);
            assert.equal(results.filter((item) => item.status === 409).length, 1);
            const claims = await models.IdentityClaim.find({ kind: 'email', normalizedValue: email, state: 'reserved' }).lean();
            assert.equal(claims.length, 1);
            if (claims[0].ownerType === 'student') {
                assert.equal(await models.Student.countDocuments({ email }), 1);
                assert.equal(await models.User.countDocuments({ email }), 0);
            } else {
                assert.equal(claims[0].ownerType, 'user');
                assert.equal(await models.User.countDocuments({ email }), 1);
                assert.equal(await models.Student.countDocuments({ email }), 0);
            }
            const repeated = claims[0].ownerType === 'student'
                ? await request('/api/students', {
                    method: 'POST', token: admin.token,
                    body: studentPayload('duplicate-cross-email', {
                        registrationNumber: 'C5-DUPLICATE-EMAIL-' + new mongoose.Types.ObjectId().toString(), email
                    })
                })
                : await request('/api/accounts/staff', {
                    method: 'POST', token: admin.token,
                    body: { name: 'C5 Duplicate Email', email, password, role: 'office_staff' }
                });
            assert.equal(repeated.status, 409, 'an already claimed canonical email cannot be assigned to a second owner');
            assert.equal(await models.IdentityClaim.countDocuments({ kind: 'email', normalizedValue: email, state: 'reserved' }), 1);
        });

        await t.test('Student email change synchronizes linked User, retains claim history, and protects identity fields', async () => {
            const nextEmail = database.uniqueTestIdentifier('email-replaced') + '@integration.invalid';
            const response = await request('/api/students/' + linkedStudent._id, {
                method: 'PUT', token: studentUser.token, body: { email: nextEmail }
            });
            assert.equal(response.status, 200);
            assert.equal((await models.Student.findById(linkedStudent._id).lean()).email, nextEmail);
            assert.equal((await models.User.findById(studentUser.user._id).lean()).email, nextEmail);
            const previous = await models.IdentityClaim.findOne({
                kind: 'email', normalizedValue: linkedStudent.email, ownerType: 'student', ownerId: linkedStudent._id
            }).lean();
            const current = await models.IdentityClaim.findOne({
                kind: 'email', normalizedValue: nextEmail, ownerType: 'student', ownerId: linkedStudent._id
            }).lean();
            assert.equal(previous.state, 'released');
            assert.equal(previous.releaseReason, 'authorized_email_change');
            assert.equal(current.state, 'reserved');
            assert.equal(String(current.linkedUserId), String(studentUser.user._id));
            const forbidden = await request('/api/students/' + linkedStudent._id, {
                method: 'PUT', token: studentUser.token, body: { registrationNumber: 'FORGED-IDENTITY' }
            });
            assert.equal(forbidden.status, 400);
            assert.equal((await models.Student.findById(linkedStudent._id).lean()).registrationNumber, linkedStudent.registrationNumber);
            assert.equal((await request('/api/students/' + new mongoose.Types.ObjectId(), { token: studentUser.token })).status, 404);

            const oldEmailAccount = await request('/api/accounts/staff', {
                method: 'POST', token: admin.token,
                body: {
                    name: 'C5 Released Address Owner',
                    email: linkedStudent.email,
                    password,
                    role: 'office_staff'
                }
            });
            assert.equal(oldEmailAccount.status, 201, 'a Student email released by an authorized change can be reused');
            const oldEmailClaim = await models.IdentityClaim.findOne({
                kind: 'email', normalizedValue: linkedStudent.email, ownerType: 'user', ownerId: oldEmailAccount.body.data._id, state: 'reserved'
            }).lean();
            assert.ok(oldEmailClaim);
            assert.equal(await models.IdentityClaim.countDocuments({
                kind: 'email', normalizedValue: linkedStudent.email, ownerType: 'student', ownerId: linkedStudent._id, state: 'reserved'
            }), 0);
        });

        await t.test('registration correction reserves the new key and retains the previous value as an alias', async () => {
            const record = await fixtures.create('Student', studentPayload('alias'));
            const correction = 'C5-CORRECTED-' + new mongoose.Types.ObjectId().toString();
            const updated = await request('/api/students/' + record._id, {
                method: 'PUT', token: admin.token, body: { registrationNumber: correction }
            });
            assert.equal(updated.status, 200);
            const oldClaim = await models.IdentityClaim.findOne({
                kind: 'student_registration', normalizedValue: record.registrationNumber.toLowerCase(), ownerId: record._id
            }).lean();
            const newClaim = await models.IdentityClaim.findOne({
                kind: 'student_registration', normalizedValue: correction.toLowerCase(), ownerId: record._id
            }).lean();
            assert.equal(oldClaim.state, 'reserved');
            assert.equal(oldClaim.isRegistrationAlias, true);
            assert.equal(newClaim.isRegistrationAlias, false);
            assert.equal((await models.Student.findById(record._id).lean()).registrationNumberKey, correction.toLowerCase());
        });

        await t.test('Student archival disables and unlinks the account but retains reserved identity claims', async () => {
            const record = await fixtures.create('Student', studentPayload('archive'));
            const registrationCode = await request('/api/auth/registration-codes/' + record._id, { method: 'POST', token: admin.token });
            assert.equal(registrationCode.status, 201);
            const account = await userFor('student', record._id);
            const denied = await request('/api/students/' + record._id, { method: 'DELETE', token: studentUser.token });
            assert.equal(denied.status, 403);
            const archived = await request('/api/students/' + record._id, { method: 'DELETE', token: admin.token });
            assert.equal(archived.status, 200);
            const persistedStudent = await models.Student.findById(record._id).lean();
            const persistedUser = await models.User.findById(account.user._id).lean();
            assert.equal(persistedStudent.isArchived, true);
            assert.ok(persistedStudent.archivedAt instanceof Date);
            assert.equal(persistedUser.isActive, false);
            assert.equal(persistedUser.studentId, undefined);
            assert.equal(await models.IdentityClaim.countDocuments({ ownerType: 'student', ownerId: record._id, state: 'reserved' }), 2);
            const registration = await request('/api/auth/register', {
                method: 'POST',
                body: { registrationCode: registrationCode.body.registrationCode, email: record.email, password }
            });
            assert.equal(registration.status, 400);
            assert.equal(await models.User.countDocuments({ studentId: record._id }), 0);
            assert.equal((await request('/api/auth/me', { token: account.token })).status, 401);
        });

        await t.test('Admin provisions only approved institutional roles with hashed credentials and disables access on the next request', async () => {
            const permitted = ['warden', 'office_staff', 'security_staff', 'university_management'];
            const created = [];
            for (const role of permitted) {
                const email = database.uniqueTestIdentifier('provision-' + role) + '@integration.invalid';
                const response = await request('/api/accounts/staff', {
                    method: 'POST', token: admin.token, body: { name: 'C5 ' + role, email, password, role }
                });
                assert.equal(response.status, 201, role);
                assert.equal(response.body.data.role, role);
                assert.equal(Object.hasOwn(response.body.data, 'passwordHash'), false);
                const stored = await models.User.findById(response.body.data._id).lean();
                assert.equal(await verifyPassword(password, stored.passwordHash), true);
                const claim = await models.IdentityClaim.findOne({ kind: 'email', ownerType: 'user', ownerId: stored._id, state: 'reserved' }).lean();
                assert.ok(claim);
                created.push({ stored, token: signToken({ id: String(stored._id), role }) });
            }
            for (const role of ['admin', 'staff', 'student', 'applicant', 'unknown']) {
                const rejected = await request('/api/accounts/staff', {
                    method: 'POST', token: admin.token, body: { name: 'Invalid', email: database.uniqueTestIdentifier('bad-role') + '@integration.invalid', password, role }
                });
                assert.equal(rejected.status, 400, role);
            }
            const missingRole = await request('/api/accounts/staff', {
                method: 'POST', token: admin.token,
                body: { name: 'C5 Missing Role', email: database.uniqueTestIdentifier('missing-role') + '@integration.invalid', password }
            });
            assert.equal(missingRole.status, 400, 'the server requires an explicit approved institutional role');
            const target = created[0];
            const disable = await request('/api/accounts/staff/' + target.stored._id + '/disable', { method: 'PATCH', token: admin.token });
            assert.equal(disable.status, 200);
            assert.equal((await models.User.findById(target.stored._id).lean()).isActive, false);
            assert.equal((await request('/api/auth/me', { token: target.token })).status, 401);
            assert.equal(await models.IdentityClaim.countDocuments({ kind: 'email', ownerType: 'user', ownerId: target.stored._id, state: 'reserved' }), 1);
        });

        await t.test('an unverified application approval attempt racing with direct Student creation cannot duplicate identity', async () => {
            const registrationNumber = 'C5-APP-RACE-' + new mongoose.Types.ObjectId().toString();
            const email = database.uniqueTestIdentifier('app-race') + '@integration.invalid';
            const application = await request('/api/applications', {
                method: 'POST', body: applicantPayload('application-race', { registrationNumber, email })
            });
            assert.equal(application.status, 201);
            const app = await models.HostelApplication.findOne({ applicationReference: application.body.applicationReference }).lean();
            assert.equal((await request('/api/applications/' + app._id + '/review', {
                method: 'PATCH', token: admin.token, body: { status: 'Under Review' }
            })).status, 200);
            assert.equal((await request('/api/applications/' + app._id + '/review', {
                method: 'PATCH', token: admin.token, body: { identityVerification: {
                    confirmed: true, evidenceDescription: 'Matched synthetic university registrar record.'
                } }
            })).status, 200);
            const results = await Promise.all([
                request('/api/applications/' + app._id + '/decision', { method: 'POST', token: admin.token, body: { decision: 'approve' } }),
                request('/api/students', { method: 'POST', token: admin.token, body: studentPayload('direct-race', { registrationNumber, email }) })
            ]);
            assert.ok(results.every((result) => [200, 201, 409].includes(result.status)));
            assert.equal(results.filter((result) => result.status === 200 || result.status === 201).length, 1);
            assert.equal(await models.Student.countDocuments({ registrationNumberKey: registrationNumber.toLowerCase() }), 1);
            assert.equal(await models.IdentityClaim.countDocuments({
                kind: 'student_registration', normalizedValue: registrationNumber.toLowerCase(), state: 'reserved'
            }), 1);
            const finalApplication = await models.HostelApplication.findById(app._id).lean();
            if (finalApplication.status === 'Approved') {
                assert.ok(finalApplication.studentId);
                assert.equal(String(finalApplication.studentId), String((await models.Student.findOne({ registrationNumberKey: registrationNumber.toLowerCase() }).lean())._id));
            } else {
                assert.equal(finalApplication.status, 'Under Review');
                assert.equal(finalApplication.studentId, null);
            }
        });

        await t.test('verified application approval racing direct Student creation leaves one canonical owner', async () => {
            const registrationNumber = 'C5-VERIFIED-APPROVAL-RACE-' + new mongoose.Types.ObjectId().toString();
            const applicationEmail = database.uniqueTestIdentifier('verified-approval-race-app') + '@integration.invalid';
            const directEmail = database.uniqueTestIdentifier('verified-approval-race-student') + '@integration.invalid';
            const submitted = await request('/api/applications', {
                method: 'POST', body: applicantPayload('verified-approval-race', { registrationNumber, email: applicationEmail })
            });
            assert.equal(submitted.status, 201);
            const app = await models.HostelApplication.findOne({ applicationReference: submitted.body.applicationReference }).lean();
            assert.ok(app);
            assert.equal((await request('/api/applications/' + app._id + '/review', {
                method: 'PATCH', token: admin.token, body: { status: 'Under Review' }
            })).status, 200);
            assert.equal((await request('/api/applications/' + app._id + '/review', {
                method: 'PATCH', token: admin.token, body: {
                    identityVerification: {
                        confirmed: true,
                        evidenceDescription: 'Matched the synthetic applicant to an institutional record.'
                    }
                }
            })).status, 200);
            assert.equal(await models.IdentityClaim.countDocuments({
                kind: 'verified_application', ownerType: 'hostel_application', ownerId: app._id, state: 'reserved'
            }), 1, 'the application identity is verified and reserved before the race');

            const [approval, directCreation] = await Promise.all([
                request('/api/applications/' + app._id + '/decision', {
                    method: 'POST', token: admin.token, body: { decision: 'approve' }
                }),
                request('/api/students', {
                    method: 'POST', token: admin.token,
                    body: studentPayload('verified-direct-race', { registrationNumber, email: directEmail })
                })
            ]);
            const applicationWon = approval.status === 200 && directCreation.status === 409;
            const directStudentWon = approval.status === 409 && directCreation.status === 201;
            assert.ok(applicationWon || directStudentWon,
                `exactly one operation must win (approval ${approval.status}, direct Student ${directCreation.status})`);

            const canonicalKey = registrationNumber.toLowerCase();
            const student = await models.Student.findOne({ registrationNumberKey: canonicalKey }).lean();
            assert.ok(student);
            assert.equal(await models.Student.countDocuments({ registrationNumberKey: canonicalKey }), 1);
            assert.equal(await models.IdentityClaim.countDocuments({
                kind: 'student_registration', normalizedValue: canonicalKey, state: 'reserved'
            }), 1);
            const registrationClaim = await models.IdentityClaim.findOne({
                kind: 'student_registration', normalizedValue: canonicalKey, state: 'reserved'
            }).lean();
            assert.equal(String(registrationClaim.ownerId), String(student._id));
            assert.equal(student.email, applicationWon ? applicationEmail : directEmail);
            assert.equal(await models.IdentityClaim.countDocuments({
                kind: 'email', ownerType: 'student', ownerId: student._id, state: 'reserved'
            }), 1);

            const persistedApplication = await models.HostelApplication.findById(app._id).lean();
            if (applicationWon) {
                assert.equal(persistedApplication.status, 'Approved');
                assert.equal(String(persistedApplication.studentId), String(student._id));
            } else {
                assert.equal(persistedApplication.status, 'Under Review');
                assert.equal(persistedApplication.studentId, null);
                assert.equal(persistedApplication.identityVerificationState, 'verified');
                assert.equal(await models.IdentityClaim.countDocuments({
                    kind: 'verified_application', ownerType: 'hostel_application', ownerId: app._id, state: 'reserved'
                }), 1, 'a losing approval attempt leaves the verified application claim intact');
            }
            assert.equal(await models.Activity.countDocuments({
                action: 'application.approve', resourceId: String(app._id)
            }), applicationWon ? 1 : 0);
            assert.equal(await models.Student.countDocuments({ email: applicationEmail }), applicationWon ? 1 : 0);
            assert.equal(await models.Student.countDocuments({ email: directEmail }), directStudentWon ? 1 : 0);
        });

        await t.test('concurrent application verifications reserve one identity/session and stale concurrent recovery cannot replace twice', async () => {
            const sharedRegistration = 'C5-VERIFY-RACE-' + new mongoose.Types.ObjectId().toString();
            const createApp = async (label) => {
                const submitted = await request('/api/applications', {
                    method: 'POST', body: applicantPayload(label, { registrationNumber: sharedRegistration, email: database.uniqueTestIdentifier(label) + '@integration.invalid' })
                });
                assert.equal(submitted.status, 201);
                const record = await models.HostelApplication.findOne({ applicationReference: submitted.body.applicationReference }).lean();
                assert.equal((await request('/api/applications/' + record._id + '/review', {
                    method: 'PATCH', token: admin.token, body: { status: 'Under Review' }
                })).status, 200);
                return record;
            };
            const [first, second] = await Promise.all([createApp('verify-race-a'), createApp('verify-race-b')]);
            const evidence = { identityVerification: { confirmed: true, evidenceDescription: 'Matched synthetic registrar record.' } };
            const diagnosticEnvironment = process.env.HMS_ROOM_RELEASE_DIAGNOSTICS;
            let verificationAttempt;
            try {
                process.env.HMS_ROOM_RELEASE_DIAGNOSTICS = '1';
                const { withOperationDiagnostics } = require('./helpers/operationDiagnostics');
                verificationAttempt = await withOperationDiagnostics('concurrent application identity verification', () =>
                    Promise.all([first, second].map((app) => request('/api/applications/' + app._id + '/review', {
                        method: 'PATCH', token: admin.token, body: evidence
                    }))));
            } finally {
                if (diagnosticEnvironment === undefined) delete process.env.HMS_ROOM_RELEASE_DIAGNOSTICS;
                else process.env.HMS_ROOM_RELEASE_DIAGNOSTICS = diagnosticEnvironment;
            }
            const decisions = verificationAttempt.value;
            const safeFailureDetails = {
                responses: decisions.map(({ status, body }) => ({ status, code: body?.code, message: body?.message })),
                diagnostics: verificationAttempt.diagnostics
            };
            assert.deepEqual(decisions.map((item) => item.status).sort(), [200, 409], JSON.stringify(safeFailureDetails));
            assert.equal(await models.IdentityClaim.countDocuments({
                kind: 'verified_application', normalizedValue: JSON.stringify([sharedRegistration.toLowerCase(), 'fall 2026']), state: 'reserved'
            }), 1);

            const recoveredApp = await request('/api/applications', {
                method: 'POST', body: applicantPayload('recovery-race')
            });
            assert.equal(recoveredApp.status, 201);
            const app = await models.HostelApplication.findOne({ applicationReference: recoveredApp.body.applicationReference }).lean();
            const originalFindById = models.HostelApplication.findById;
            let arrived = 0;
            let release;
            const barrier = new Promise((resolve) => { release = resolve; });
            models.HostelApplication.findById = function guardedFindById(id, ...args) {
                const query = originalFindById.call(this, id, ...args);
                if (String(id) === String(app._id)) {
                    const originalLean = query.lean.bind(query);
                    query.lean = async (...leanArgs) => {
                        const result = await originalLean(...leanArgs);
                        arrived += 1;
                        if (arrived === 2) release();
                        await barrier;
                        return result;
                    };
                }
                return query;
            };
            let recoveries;
            try {
                recoveries = await Promise.all([1, 2].map(() => request('/api/applications/' + app._id + '/recover-access', {
                    method: 'POST', token: admin.token, body: {
                        identityVerification: {
                            confirmed: true, applicantMatchConfirmed: true,
                            evidenceDescription: 'Matched the synthetic applicant to an institutional record.'
                        }
                    }
                })));
            } finally {
                models.HostelApplication.findById = originalFindById;
            }
            assert.deepEqual(recoveries.map((item) => item.status).sort(), [200, 409]);
            const persisted = await models.HostelApplication.findById(app._id).select('+accessSecretHash').lean();
            assert.ok(persisted.accessSecretHash === require('../../utils/applicationCredentials')
                .hashApplicationAccessSecret(recoveries.find((item) => item.status === 200).body.accessSecret),
            'the persisted application credential is the hash of the one confirmed recovery response');
        });

        await t.test('verification correction racing with approval leaves one valid application and Student lifecycle', async () => {
            const { createApplicationCredentials } = require('../../utils/applicationCredentials');
            const appCredentials = createApplicationCredentials();
            const registrationNumber = 'C5-CORRECTION-RACE-' + new mongoose.Types.ObjectId().toString();
            const record = await fixtures.create('HostelApplication', {
                applicationReference: appCredentials.applicationReference,
                accessSecretHash: appCredentials.accessSecretHash,
                applicantName: 'Synthetic correction race applicant',
                registrationNumber,
                email: database.uniqueTestIdentifier('correction-race') + '@integration.invalid',
                phone: '03001234567',
                department: 'Integration Testing',
                academicSession: 'Fall 2026',
                status: 'Under Review',
                submittedAt: new Date('2026-01-01T00:00:00.000Z'),
                reviewedBy: admin.user._id,
                reviewedAt: new Date()
            });
            assert.equal((await request('/api/applications/' + record._id + '/review', {
                method: 'PATCH', token: admin.token,
                body: { identityVerification: { confirmed: true, evidenceDescription: 'Matched synthetic registrar record.' } }
            })).status, 200);

            const operations = await Promise.all([
                request('/api/applications/' + record._id + '/correct-verification', {
                    method: 'POST', token: admin.token, body: {
                        confirmedPreviousVerificationErroneous: true,
                        correctionReason: 'Concurrent correction request.',
                        freshEvidenceDescription: 'Independent synthetic evidence.'
                    }
                }),
                request('/api/applications/' + record._id + '/decision', {
                    method: 'POST', token: admin.token, body: { decision: 'approve' }
                })
            ]);
            assert.ok(operations.every((item) => [200, 409].includes(item.status)));
            const persisted = await models.HostelApplication.findById(record._id).lean();
            const linkedStudent = persisted.studentId ? await models.Student.findById(persisted.studentId).lean() : null;
            const appClaim = await models.IdentityClaim.findOne({
                kind: 'verified_application', ownerType: 'hostel_application', ownerId: record._id
            }).lean();
            const registrationClaims = await models.IdentityClaim.find({
                kind: 'student_registration', normalizedValue: registrationNumber.toLowerCase(), state: 'reserved'
            }).lean();

            if (persisted.status === 'Approved') {
                assert.equal(persisted.identityVerificationState, 'verified');
                assert.ok(linkedStudent);
                assert.equal(linkedStudent.registrationNumberKey, registrationNumber.toLowerCase());
                assert.equal(String(persisted.studentId), String(linkedStudent._id));
                assert.ok(appClaim && appClaim.state === 'reserved');
                assert.equal(registrationClaims.length, 1);
            } else {
                assert.equal(persisted.status, 'Under Review');
                assert.equal(persisted.studentId, null);
                assert.equal(linkedStudent, null);
                assert.equal(registrationClaims.length, 0);
                if (persisted.identityVerificationState === 'corrected') {
                    assert.equal(persisted.identityVerifiedAt, null);
                    assert.equal(appClaim.state, 'released');
                } else {
                    assert.equal(persisted.identityVerificationState, 'verified', 'if both requests conflict, the original verified state remains intact');
                    assert.equal(appClaim.state, 'reserved');
                }
            }
            assert.equal(await models.Student.countDocuments({ registrationNumberKey: registrationNumber.toLowerCase() }), linkedStudent ? 1 : 0);
        });
    });
});
