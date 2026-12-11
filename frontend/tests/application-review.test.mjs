import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ApiError,
  applicationsApi,
  getToken,
  setToken,
} from '../src/lib/api.ts'
import {
  APPLICATION_PAGE_SIZE,
  acquireAction,
  applicationDetailsReadyForMutation,
  applicationActionError,
  administrativeApplicationActionError,
  canAdministerApplicationCredentials,
  canCorrectVerification,
  canApproveApplication,
  approvalPayload,
  buildApplicationListQuery,
  canAddReviewNote,
  canStartReview,
  canVerifyApplication,
  canRejectApplication,
  createRequestEpoch,
  eligibleStudents,
  hasCurrentVerification,
  normalizeSessionFilter,
  rejectionPayload,
  releaseAction,
  startReviewPayload,
  validApplicationId,
  validateReviewNote,
  validateVerificationEvidence,
  validateCorrectionText,
  validateRecoveryEvidence,
  recoveryPayload,
  verificationCorrectionPayload,
  verificationPayload,
} from '../src/lib/applicationReview.ts'

const storage = new Map()
globalThis.localStorage = {
  getItem(key) { return storage.get(key) ?? null },
  setItem(key, value) { storage.set(key, String(value)) },
  removeItem(key) { storage.delete(key) },
}

const response = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
})

const application = (overrides = {}) => ({
  _id: '0123456789abcdef01234567',
  applicationReference: `HMA-${'A'.repeat(32)}`,
  applicantName: 'Applicant Example',
  registrationNumber: 'REG-100',
  email: 'applicant@example.test',
  phone: '+92 300 0000000',
  department: 'Computer Science',
  academicSession: 'Fall 2027',
  status: 'Under Review',
  submittedAt: '2026-12-01T12:00:00.000Z',
  identityVerificationState: 'unverified',
  identityVerificationHistory: [],
  reviewNotes: [],
  ...overrides,
})

test('application filters allow only supported normalized server parameters', () => {
  assert.equal(APPLICATION_PAGE_SIZE, 25)
  assert.equal(normalizeSessionFilter('  fall   2027 '), 'Fall 2027')
  assert.equal(normalizeSessionFilter('Winter 2027'), null)
  assert.deepEqual(buildApplicationListQuery({ page: 2, status: 'Under Review', academicSession: 'spring 2028' }), {
    page: 2, limit: 25, status: 'Under Review', academicSession: 'Spring 2028',
  })
  assert.equal(buildApplicationListQuery({ page: 0, status: '', academicSession: '' }), null)
  assert.equal(buildApplicationListQuery({ page: 1, status: '', academicSession: 'Fall 27' }), null)
})

test('review and decision helpers enforce lifecycle, confirmation, selection and history limits', () => {
  const pending = application({ status: 'Pending' })
  const underReview = application()
  const terminal = application({ status: 'Rejected' })
  const corrected = application({ identityVerificationState: 'corrected' })
  const verified = application({ identityVerificationState: 'verified', identityVerifiedBy: 'reviewer-id', identityVerifiedAt: '2026-12-02T00:00:00.000Z', identityVerificationDescription: 'Institutional record checked' })

  assert.equal(canStartReview(pending), true)
  assert.equal(canStartReview(underReview), false)
  assert.equal(canAddReviewNote(underReview), true)
  assert.equal(canAddReviewNote({ ...underReview, reviewNotes: Array.from({ length: 20 }, () => ({ authorId: null, text: 'note', createdAt: '2026-12-01T00:00:00.000Z' })) }), false)
  assert.equal(canVerifyApplication(underReview), true)
  assert.equal(canVerifyApplication(corrected), true)
  assert.equal(canVerifyApplication(verified), false)
  assert.equal(canVerifyApplication({ ...underReview, identityVerificationHistory: Array.from({ length: 50 }, () => ({ eventType: 'corrected', actorId: null, occurredAt: '2026-12-01T00:00:00.000Z', evidenceDescription: '', correctionReason: null, previousVerifierId: null, previousVerifiedAt: null })) }), false)
  assert.equal(canStartReview(terminal), false)
  assert.equal(canAddReviewNote(terminal), false)
  assert.equal(canVerifyApplication(terminal), false)
  assert.equal(hasCurrentVerification(verified), true)
  assert.equal(hasCurrentVerification(corrected), false)
  assert.equal(canApproveApplication(pending, 'admin'), false)
  assert.equal(canApproveApplication(underReview, 'admin'), false)
  assert.equal(canApproveApplication(corrected, 'warden'), false)
  assert.equal(canApproveApplication(verified, 'admin'), true)
  assert.equal(canApproveApplication(verified, 'office_staff'), false)
  assert.equal(canRejectApplication(underReview, 'admin'), true)
  assert.equal(canRejectApplication(underReview, 'office_staff'), false)
  assert.equal(canRejectApplication(pending, 'admin'), false)
  assert.equal(canRejectApplication(terminal, 'warden'), false)
  assert.deepEqual(startReviewPayload(), { status: 'Under Review' })
  assert.equal(validateReviewNote('  '), 'Internal notes must contain 1 to 1000 characters.')
  assert.equal(validateReviewNote('private internal context'), null)
  assert.match(validateVerificationEvidence('Institutional register checked', false) ?? '', /Confirm/)
  assert.match(validateVerificationEvidence('Checked applicant@example.test', true) ?? '', /Do not include/)
  assert.equal(validateVerificationEvidence('Institutional record checked', true), null)
  assert.deepEqual(verificationPayload('  Institutional record checked  '), { identityVerification: { confirmed: true, evidenceDescription: 'Institutional record checked' } })
  assert.deepEqual(approvalPayload('new-student', 'ignored'), { decision: 'approve' })
  assert.equal('studentId' in approvalPayload('new-student', 'ignored'), false)
  assert.deepEqual(approvalPayload('existing-student', '0123456789abcdef01234567'), { decision: 'approve', studentId: '0123456789abcdef01234567' })
  assert.equal(approvalPayload('existing-student', ''), null)
  assert.equal(approvalPayload('', '0123456789abcdef01234567'), null)
  assert.deepEqual(rejectionPayload('  Reason for rejection  '), { decision: 'reject', rejectionReason: 'Reason for rejection' })
  assert.equal(rejectionPayload('  '), null)
  assert.equal(validApplicationId('0123456789abcdef01234567'), true)
  assert.equal(validApplicationId('../other'), false)
})

test('existing Student linking requires explicit canonical selection and excludes archived records', () => {
  const students = [
    { _id: '0123456789abcdef01234567', name: 'Same Name', registrationNumber: 'R-1', email: 'same@example.test', phone: '', department: '', roomNumber: '' },
    { _id: '1123456789abcdef01234567', name: 'Same Name', registrationNumber: 'R-2', email: 'same@example.test', phone: '', department: '', roomNumber: '', isArchived: true },
  ]
  assert.deepEqual(eligibleStudents(students), [students[0]])
  assert.equal(approvalPayload('existing-student', ''), null)
  assert.deepEqual(approvalPayload('existing-student', students[0]._id), { decision: 'approve', studentId: students[0]._id })
  assert.equal(approvalPayload('new-student', '' )?.decision, 'approve')
})

test('application API uses exact authenticated list, detail, review, verification and decision contracts', async () => {
  const calls = []
  const body = application({ accessSecretHash: 'must-not-be-returned', passwordHash: 'never-returned', rawCredential: 'never-returned' })
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (calls.length === 1) return response({ success: true, page: 1, limit: 25, total: 1, pages: 1, data: [body] })
    if (calls.length === 2) return response({ success: true, data: body })
    return response({ success: true, message: 'Updated.', data: body })
  }
  setToken('review-session-token')
  try {
    const list = await applicationsApi.list({ page: 1, limit: 25, status: 'Under Review', academicSession: 'Fall 2027' })
    assert.equal(list.total, 1)
    assert.deepEqual(Object.keys(list.data[0]).includes('accessSecretHash'), false)
    assert.deepEqual(Object.keys(list.data[0]).includes('passwordHash'), false)
    await applicationsApi.get(body._id)
    await applicationsApi.review(body._id, { ...startReviewPayload(), actorId: 'forged-actor', studentId: 'forged-link' })
    await applicationsApi.review(body._id, { note: 'internal only', status: 'Approved', actorId: 'forged-actor' })
    await applicationsApi.review(body._id, { ...verificationPayload('Institutional record checked'), reviewedAt: 'forged-time' })
    const newStudentDecision = approvalPayload('new-student', '')
    const existingStudentDecision = approvalPayload('existing-student', '1123456789abcdef01234567')
    const rejectDecision = rejectionPayload('Does not meet eligibility')
    assert.ok(newStudentDecision)
    assert.ok(existingStudentDecision)
    assert.ok(rejectDecision)
    await applicationsApi.decide(body._id, { ...newStudentDecision, role: 'admin', isVerified: true })
    await applicationsApi.decide(body._id, { ...existingStudentDecision, status: 'Approved' })
    await applicationsApi.decide(body._id, { ...rejectDecision, studentId: 'forged-link', decidedBy: 'forged-actor' })

    assert.equal(calls[0].url, 'http://localhost:5000/api/applications?page=1&limit=25&status=Under+Review&academicSession=Fall+2027')
    assert.equal(calls[1].url, `http://localhost:5000/api/applications/${body._id}`)
    assert.deepEqual(calls.slice(2).map((call) => call.init.method), ['PATCH', 'PATCH', 'PATCH', 'POST', 'POST', 'POST'])
    assert.deepEqual(calls.slice(2).map((call) => JSON.parse(call.init.body)), [
      { status: 'Under Review' },
      { note: 'internal only' },
      { identityVerification: { confirmed: true, evidenceDescription: 'Institutional record checked' } },
      { decision: 'approve' },
      { decision: 'approve', studentId: '1123456789abcdef01234567' },
      { decision: 'reject', rejectionReason: 'Does not meet eligibility' },
    ])
    for (const call of calls) assert.equal(call.init.headers.Authorization, 'Bearer review-session-token')
    assert.equal(getToken(), 'review-session-token')
  } finally {
    setToken(null)
  }
})

test('unexpected reviewer responses fail safely and list pagination is bounded', async () => {
  globalThis.fetch = async () => response({ success: true, page: -1, limit: 25, total: 0, pages: 0, data: [] })
  await assert.rejects(applicationsApi.list({ page: 1, limit: 25 }), (error) => error instanceof ApiError && error.status === 502)
  globalThis.fetch = async () => response({ success: true, data: { ...application(), reviewNotes: null } })
  await assert.rejects(applicationsApi.get('0123456789abcdef01234567'), (error) => error instanceof ApiError && error.status === 502)
  globalThis.fetch = async () => response({ success: true, data: application({ _id: 'not-an-object-id' }) })
  await assert.rejects(applicationsApi.get('0123456789abcdef01234567'), (error) => error instanceof ApiError && error.status === 502)
})

test('reviewer verification history retains correction provenance but strips unapproved fields', async () => {
  const reviewerData = application({
    identityVerificationState: 'corrected',
    identityVerificationHistory: [{
      _id: 'event-id', eventType: 'corrected', actorId: 'admin-id', occurredAt: '2026-12-03T08:00:00.000Z',
      evidenceDescription: 'Fresh institutional check', correctionReason: 'Prior evidence was inaccurate',
      previousVerifierId: 'previous-reviewer-id', previousVerifiedAt: '2026-12-02T08:00:00.000Z', accessSecretHash: 'never-return',
    }],
  })
  globalThis.fetch = async () => response({ success: true, data: reviewerData })
  const result = await applicationsApi.get(reviewerData._id)
  assert.deepEqual(result.identityVerificationHistory[0], {
    _id: 'event-id', eventType: 'corrected', actorId: 'admin-id', occurredAt: '2026-12-03T08:00:00.000Z',
    evidenceDescription: 'Fresh institutional check', correctionReason: 'Prior evidence was inaccurate',
    previousVerifierId: 'previous-reviewer-id', previousVerifiedAt: '2026-12-02T08:00:00.000Z',
  })
})

test('review conflicts and service failures retain the authenticated session and never auto-retry', async () => {
  const calls = []
  setToken('review-session-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return calls.length === 1
      ? response({ success: false, code: 'VERIFIED_IDENTITY_CONFLICT', message: 'conflict' }, 409)
      : response({ success: false, message: 'unavailable' }, 503)
  }
  try {
    await assert.rejects(applicationsApi.review('0123456789abcdef01234567', verificationPayload('Institutional record checked')), (error) => error.status === 409 && error.code === 'VERIFIED_IDENTITY_CONFLICT')
    await assert.rejects(applicationsApi.decide('0123456789abcdef01234567', { decision: 'approve' }), (error) => error.status === 503)
    assert.equal(calls.length, 2)
    assert.equal(getToken(), 'review-session-token')
    assert.match(applicationActionError({ status: 409, code: 'VERIFIED_IDENTITY_CONFLICT' }, 'verification'), /refer it to an Admin/i)
    assert.match(applicationActionError({ status: 503 }, 'approval'), /refresh before retrying/i)
    assert.match(applicationActionError({ status: 502 }, 'approval'), /outcome could not be confirmed/i)
  } finally {
    setToken(null)
  }
})

test('application action status messages distinguish validation, authorization, missing, throttled and service errors', () => {
  assert.match(applicationActionError(new ApiError('Invalid note.', { status: 400 }), 'review'), /Invalid note/)
  assert.match(applicationActionError({ status: 403 }, 'review'), /not authorized/i)
  assert.match(applicationActionError({ status: 404 }, 'review'), /could not be found/i)
  assert.match(applicationActionError({ status: 409 }, 'review'), /changed/i)
  assert.match(applicationActionError({ status: 429 }, 'review'), /Too many requests/i)
  assert.match(applicationActionError({ status: 500 }, 'approval'), /outcome could not be confirmed/i)
  assert.match(applicationActionError({ status: 503 }, 'approval'), /temporarily unavailable/i)
})

test('application mutations lock immediately and request epochs reject stale responses', () => {
  const lock = { current: false }
  assert.equal(acquireAction(lock), true)
  assert.equal(acquireAction(lock), false)
  releaseAction(lock)
  assert.equal(acquireAction(lock), true)
  releaseAction(lock)

  const epoch = createRequestEpoch()
  const oldRequest = epoch.next()
  const newerRequest = epoch.next()
  assert.equal(epoch.isCurrent(oldRequest), false)
  assert.equal(epoch.isCurrent(newerRequest), true)
  epoch.invalidate()
  assert.equal(epoch.isCurrent(newerRequest), false)
})

test('application mutations require successfully refreshed authoritative details', () => {
  const ready = {
    application: application(), loading: false, refreshing: false, loadError: '', refreshError: '',
  }
  assert.equal(applicationDetailsReadyForMutation(ready), true)
  assert.equal(applicationDetailsReadyForMutation({ ...ready, refreshing: true }), false)
  assert.equal(applicationDetailsReadyForMutation({ ...ready, loadError: 'refresh failed' }), false)
  assert.equal(applicationDetailsReadyForMutation({ ...ready, refreshError: 'refresh failed' }), false)
  assert.equal(applicationDetailsReadyForMutation({ ...ready, application: null }), false)
})

test('reviewer API methods reject malformed application IDs before making requests', async () => {
  let calls = 0
  globalThis.fetch = async () => { calls += 1; return response({}) }
  setToken('reviewer-test-token')
  try {
    await assert.rejects(applicationsApi.get('not-an-object-id'), (error) => error.status === 400)
    await assert.rejects(applicationsApi.review('not-an-object-id', { note: 'Synthetic note' }), (error) => error.status === 400)
    await assert.rejects(applicationsApi.decide('not-an-object-id', { decision: 'reject', rejectionReason: 'Synthetic reason' }), (error) => error.status === 400)
    assert.equal(calls, 0)
  } finally {
    setToken(null)
  }
})

test('credential administration is Admin-only and verification correction follows backend eligibility', () => {
  assert.equal(canAdministerApplicationCredentials('admin'), true)
  for (const role of ['warden', 'office_staff', 'staff', 'student', 'security_staff', 'university_management', undefined]) {
    assert.equal(canAdministerApplicationCredentials(role), false, `${role} must not administer applicant credentials`)
  }

  const verified = application({
    identityVerificationState: 'verified',
    identityVerifiedBy: 'admin-id',
    identityVerifiedAt: '2026-12-02T00:00:00.000Z',
    identityVerificationDescription: 'Independent institutional record checked',
  })
  assert.equal(canCorrectVerification(verified, 'admin'), true)
  assert.equal(canCorrectVerification({ ...verified, status: 'Rejected' }, 'admin'), true)
  assert.equal(canCorrectVerification(verified, 'warden'), false)
  assert.equal(canCorrectVerification({ ...verified, status: 'Approved' }, 'admin'), false)
  assert.equal(canCorrectVerification({ ...verified, status: 'Pending' }, 'admin'), false)
  assert.equal(canCorrectVerification({ ...verified, identityVerificationState: 'corrected' }, 'admin'), false)
  assert.equal(canCorrectVerification({ ...verified, identityVerificationState: 'unverified' }, 'admin'), false)
  assert.equal(canCorrectVerification({ ...verified, identityVerifiedBy: null }, 'admin'), false)
  assert.equal(canCorrectVerification({ ...verified, identityVerificationHistory: Array.from({ length: 50 }, () => ({})) }, 'admin'), false)
  assert.equal(canApproveApplication({ ...verified, identityVerificationState: 'corrected' }, 'admin'), false)
  assert.equal(canApproveApplication({ ...verified, status: 'Rejected' }, 'admin'), false)
})

test('credential recovery validation requires fresh confirmations and serializes only the approved contract', () => {
  assert.equal(validateRecoveryEvidence('  '), 'Evidence must be 3 to 300 characters and must not contain contact details, long numeric identifiers, or credential material.')
  assert.equal(validateRecoveryEvidence('Email applicant@example.test'), 'Evidence must be 3 to 300 characters and must not contain contact details, long numeric identifiers, or credential material.')
  assert.equal(validateRecoveryEvidence(`Checked ${'1'.repeat(7)}`), 'Evidence must be 3 to 300 characters and must not contain contact details, long numeric identifiers, or credential material.')
  assert.equal(validateRecoveryEvidence('Independent institutional record'), null)
  const confirmation = { identityConfirmed: true, applicantMatchConfirmed: true, finalConfirmation: true, evidenceDescription: '  Independent institutional record  ' }
  assert.equal(recoveryPayload({ ...confirmation, identityConfirmed: false }), null)
  assert.equal(recoveryPayload({ ...confirmation, applicantMatchConfirmed: false }), null)
  assert.equal(recoveryPayload({ ...confirmation, finalConfirmation: false }), null)
  assert.deepEqual(recoveryPayload(confirmation), {
    identityVerification: {
      confirmed: true,
      applicantMatchConfirmed: true,
      evidenceDescription: 'Independent institutional record',
    },
  })
})

test('verification correction validation and payload match the exact backend contract', () => {
  assert.notEqual(validateCorrectionText('  ', 'reason'), null)
  assert.notEqual(validateCorrectionText('a'.repeat(501), 'reason'), null)
  assert.notEqual(validateCorrectionText('Checked applicant@example.test', 'evidence'), null)
  assert.equal(validateCorrectionText('Evidence from verified campus registry', 'evidence'), null)
  assert.equal(verificationCorrectionPayload({
    confirmedErroneous: false,
    correctionReason: 'The earlier source was mismatched',
    freshEvidenceDescription: 'Fresh campus record independently checked',
  }), null)
  assert.deepEqual(verificationCorrectionPayload({
    confirmedErroneous: true,
    correctionReason: '  The earlier source was mismatched  ',
    freshEvidenceDescription: '  Fresh campus record independently checked  ',
  }), {
    confirmedPreviousVerificationErroneous: true,
    correctionReason: 'The earlier source was mismatched',
    freshEvidenceDescription: 'Fresh campus record independently checked',
  })
})

test('credential recovery API sends one authenticated request and validates the one-time receipt', async () => {
  const calls = []
  const id = '0123456789abcdef01234567'
  const accessSecret = `hmsa_v1.${'a'.repeat(43)}`
  setToken('admin-session-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return response({
      success: true,
      message: 'Access recovered.',
      applicationReference: `HMA-${'A'.repeat(32)}`,
      accessSecret,
      accessSecretHash: 'must-not-be-retained',
      passwordHash: 'must-not-be-retained',
    })
  }
  try {
    const recoveryInput = {
      identityVerification: {
        confirmed: true,
        applicantMatchConfirmed: true,
        evidenceDescription: 'Independent institutional record checked',
        applicantName: 'must not be sent',
      },
      role: 'must not be sent',
    }
    const result = await applicationsApi.recoverAccess(id, recoveryInput)
    assert.deepEqual(result, {
      applicationReference: `HMA-${'A'.repeat(32)}`,
      accessSecret,
      message: 'Access recovered.',
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `http://localhost:5000/api/applications/${id}/recover-access`)
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.headers.Authorization, 'Bearer admin-session-token')
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      identityVerification: {
        confirmed: true,
        applicantMatchConfirmed: true,
        evidenceDescription: 'Independent institutional record checked',
      },
    })
    assert.equal([...storage.values()].includes(accessSecret), false)
    assert.equal(getToken(), 'admin-session-token')
  } finally {
    setToken(null)
  }
})

test('malformed recovery receipts and invalid IDs fail without another request or secret disclosure', async () => {
  let calls = 0
  const accessSecret = `hmsa_v1.${'b'.repeat(43)}`
  globalThis.fetch = async () => {
    calls += 1
    return response({ success: true, message: 'Recovered.', applicationReference: 'not-a-reference', accessSecret })
  }
  await assert.rejects(applicationsApi.recoverAccess('../invalid', {
    identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription: 'Independent record' },
  }), (error) => error instanceof ApiError && error.status === 400)
  assert.equal(calls, 0)
  await assert.rejects(applicationsApi.recoverAccess('0123456789abcdef01234567', {
    identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription: 'Independent record' },
  }), (error) => error instanceof ApiError && error.status === 502 && /outcome could not be confirmed/i.test(error.message) && !error.message.includes(accessSecret))
  assert.equal(calls, 1)
  globalThis.fetch = async () => response({
    success: true,
    message: 'Recovered.',
    applicationReference: `HMA-${'A'.repeat(32)}`,
    accessSecret: 'malformed-secret',
  })
  await assert.rejects(applicationsApi.recoverAccess('0123456789abcdef01234567', {
    identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription: 'Independent record' },
  }), (error) => error instanceof ApiError && error.status === 502 && !error.message.includes('malformed-secret'))
  assert.equal([...storage.values()].includes(accessSecret), false)
})

test('verification correction API uses the exact authenticated POST contract', async () => {
  const calls = []
  const id = '1123456789abcdef01234567'
  setToken('admin-session-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return response({ success: true, message: 'Verification corrected.', data: application({ identityVerificationState: 'corrected' }) })
  }
  try {
    const payload = {
      confirmedPreviousVerificationErroneous: true,
      correctionReason: 'The previous evidence was mismatched',
      freshEvidenceDescription: 'Fresh independent campus record checked',
      studentId: 'must not be sent',
      role: 'must not be sent',
    }
    const result = await applicationsApi.correctVerification(id, payload)
    assert.equal(result.message, 'Verification corrected.')
    assert.equal(result.data.identityVerificationState, 'corrected')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `http://localhost:5000/api/applications/${id}/correct-verification`)
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.headers.Authorization, 'Bearer admin-session-token')
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      confirmedPreviousVerificationErroneous: true,
      correctionReason: 'The previous evidence was mismatched',
      freshEvidenceDescription: 'Fresh independent campus record checked',
    })
    assert.equal(getToken(), 'admin-session-token')
  } finally {
    setToken(null)
  }
})

test('administrative failures are operation-specific, preserve session, and never auto-retry', async () => {
  const calls = []
  setToken('admin-session-token')
  try {
    for (const status of [403, 409, 429, 503]) {
      globalThis.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), init })
        return response({ success: false, message: 'Unavailable.' }, status)
      }
      await assert.rejects(applicationsApi.recoverAccess('0123456789abcdef01234567', {
        identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription: 'Independent institutional record' },
      }), (error) => error instanceof ApiError && error.status === status)
      assert.equal(getToken(), 'admin-session-token')
    }
    assert.equal(calls.length, 4)
    assert.equal(getToken(), 'admin-session-token')
    const message = administrativeApplicationActionError({ status: 503 }, 'recovery')
    assert.match(message, /outcome could not be confirmed/i)
    assert.match(message, /Do not assume the credential state/i)
    assert.match(message, /independently verify the claimant again/i)
    assert.doesNotMatch(message, /old secret remains valid/i)
    assert.match(administrativeApplicationActionError({ status: 409 }, 'recovery'), /independently verify the claimant again/i)
    assert.match(administrativeApplicationActionError({ status: 429 }, 'recovery'), /no automatic retry/i)
    assert.match(administrativeApplicationActionError({ status: 403 }, 'correction'), /authorized Admin/i)
  } finally {
    setToken(null)
  }
})
