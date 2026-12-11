import assert from 'node:assert/strict'
import test from 'node:test'
import { academicSessionsApi, getToken, publicApplicationsApi, registerUnauthorizedHandler, setToken } from '../src/lib/api.ts'
import { applicationErrorMessage, applicationStatusDescription, canSubmitPublicApplication, createRequestEpoch, createSubmissionLock, toApplicationInput, validateApplicationDraft } from '../src/lib/publicApplications.ts'
import { isPublicApplicationRoute, routeAccess } from '../src/lib/router.ts'

const storage = new Map()
globalThis.localStorage = {
  getItem(key) { return storage.get(key) ?? null },
  setItem(key, value) { storage.set(key, String(value)) },
  removeItem(key) { storage.delete(key) },
}

const response = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const validReference = `HMA-${'A'.repeat(32)}`
const validSecret = `hmsa_v1.${'A'.repeat(43)}`
const validDraft = {
  applicantName: '  A Student  ', registrationNumber: ' Reg-001 ', email: 'APPLICANT@example.test', phone: '+92 300 0000000',
  department: 'Computer Science',
}

test('public application draft uses the authoritative session supplied by the session service', () => {
  assert.deepEqual(validateApplicationDraft(validDraft), {})
  assert.deepEqual(toApplicationInput(validDraft, 'Fall 2027'), {
    applicantName: 'A Student', registrationNumber: 'Reg-001', email: 'applicant@example.test', phone: '+92 300 0000000',
    department: 'Computer Science', academicSession: 'Fall 2027',
  })
  assert.equal('preferredHostelId' in toApplicationInput(validDraft, 'Fall 2027'), false)
  assert.equal(validateApplicationDraft({ ...validDraft, registrationNumber: 'R-1/ABC' }).registrationNumber, undefined)
  assert.ok(validateApplicationDraft({ ...validDraft, applicantName: 'x'.repeat(121) }).applicantName)
})

test('public submission remains disabled until an Active session is loaded', () => {
  assert.equal(canSubmitPublicApplication(true, 'Fall 2027'), false)
  assert.equal(canSubmitPublicApplication(false, null), false)
  assert.equal(canSubmitPublicApplication(false, undefined), false)
  assert.equal(canSubmitPublicApplication(false, 'Fall 2027'), true)
})

test('public current-session request uses the minimal unauthenticated read endpoint', async () => {
  let seen
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init }
    return response(200, { success: true, data: { _id: '0123456789abcdef01234567', name: 'Spring 2027', semester: 'Spring', year: 2027, startDate: '2027-01-01T00:00:00.000Z', endDate: '2027-06-30T00:00:00.000Z', status: 'Active' } })
  }
  const session = await academicSessionsApi.current()
  assert.equal(session.name, 'Spring 2027')
  assert.equal(seen.url, 'http://localhost:5000/api/academic-sessions/current')
  assert.equal(seen.init.headers.Authorization, undefined)
})

test('public routes are available without an authenticated role and are exact route matches', () => {
  assert.equal(isPublicApplicationRoute('/apply'), true)
  assert.equal(isPublicApplicationRoute('/track-application?next=x'), true)
  assert.equal(isPublicApplicationRoute('/applications'), false)
  assert.equal(isPublicApplicationRoute('/apply/extra'), false)
  assert.equal(routeAccess('/apply', undefined), 'unknown')
  assert.equal(routeAccess('/track-application', undefined), 'unknown')
})

test('submission uses exact public endpoint/body and does not attach or invalidate a stored JWT', async () => {
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => { notifications += 1 })
  setToken('unrelated-student-session')
  let requestSeen
  globalThis.fetch = async (url, init) => {
    requestSeen = { url, init }
    return response(201, { success: true, message: 'Saved once.', applicationReference: validReference, accessSecret: validSecret, status: 'Pending', submittedAt: '2026-12-07T00:00:00.000Z' })
  }
  try {
    const receipt = await publicApplicationsApi.submit({ ...toApplicationInput(validDraft, 'Fall 2027'), role: 'admin', studentId: 'forged-link', reviewNotes: ['unexpected'] })
    assert.equal(requestSeen.url, 'http://localhost:5000/api/applications')
    assert.equal(requestSeen.init.method, 'POST')
    assert.equal(requestSeen.init.headers.Authorization, undefined)
    assert.deepEqual(JSON.parse(requestSeen.init.body), toApplicationInput(validDraft, 'Fall 2027'))
    assert.equal(receipt.accessSecret, validSecret)
    assert.equal(getToken(), 'unrelated-student-session')
    assert.equal([...storage.values()].includes(validSecret), false)
    assert.equal(notifications, 0)
  } finally {
    unregister()
    setToken(null)
  }
})

test('tracking sends credentials only in the POST body and strips internal response fields', async () => {
  let requestSeen
  globalThis.fetch = async (url, init) => {
    requestSeen = { url, init }
    return response(200, { success: true, data: {
      applicationReference: validReference, applicantName: 'A Student', registrationNumber: 'R-1', email: 'a@example.test', phone: '123',
      department: 'CS', academicSession: 'Fall 2027', status: 'Under Review', reviewedAt: '2026-12-07T00:00:00.000Z',
      reviewedBy: 'secret-reviewer-id', reviewNotes: [{ text: 'internal' }], accessSecretHash: 'never-returned',
    } })
  }
  const result = await publicApplicationsApi.track({ applicationReference: validReference, accessSecret: validSecret, role: 'admin', accessSecretHash: 'forged-hash' })
  assert.equal(requestSeen.url, 'http://localhost:5000/api/applications/track')
  assert.equal(requestSeen.init.headers.Authorization, undefined)
  assert.deepEqual(JSON.parse(requestSeen.init.body), { applicationReference: validReference, accessSecret: validSecret })
  assert.equal('reviewedBy' in result, false)
  assert.equal('reviewNotes' in result, false)
  assert.equal('accessSecretHash' in result, false)
  assert.equal('submittedAt' in result, false)
  assert.equal([...storage.values()].includes(validSecret), false)
})

test('submission lock prevents parallel submits and tracking epochs reject stale responses after clear', () => {
  const lock = createSubmissionLock()
  assert.equal(lock.acquire(), true)
  assert.equal(lock.acquire(), false)
  lock.release()
  assert.equal(lock.acquire(), true)

  const epoch = createRequestEpoch()
  const oldRequest = epoch.next()
  epoch.invalidate()
  assert.equal(epoch.isCurrent(oldRequest), false)
  const currentRequest = epoch.next()
  assert.equal(epoch.isCurrent(currentRequest), true)
})

test('all applicant statuses have explicit messaging and approval does not imply account or housing creation', () => {
  for (const status of ['Pending', 'Under Review', 'Approved', 'Rejected']) {
    assert.ok(applicationStatusDescription(status).length > 0)
  }
  assert.match(applicationStatusDescription('Approved'), /Admin-issued registration-code process/)
  assert.match(applicationStatusDescription('Approved'), /allotment is separate/)
})

test('public tracking 401 uses generic error and never invalidates an unrelated authenticated session', async () => {
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => { notifications += 1 })
  setToken('valid-existing-session')
  globalThis.fetch = async () => response(401, { success: false, message: 'Application reference or access secret is invalid.' })
  try {
    await assert.rejects(publicApplicationsApi.track({ applicationReference: validReference, accessSecret: validSecret }), (error) => {
      assert.equal(error.status, 401)
      assert.equal(applicationErrorMessage(error, 'track'), 'Application reference or access secret is invalid.')
      return true
    })
    assert.equal(getToken(), 'valid-existing-session')
    assert.equal(notifications, 0)
  } finally {
    unregister()
    setToken(null)
  }
})

test('public receipt rejects malformed success payloads and maps disabled/rate-limited service responses', async () => {
  globalThis.fetch = async () => response(201, { success: true, applicationReference: 'malformed', accessSecret: 'secret' })
  await assert.rejects(publicApplicationsApi.submit(toApplicationInput(validDraft, 'Fall 2027')), (error) => error.status === 502)
  assert.match(applicationErrorMessage({ status: 503 }, 'submit'), /temporarily unavailable/)
  assert.match(applicationErrorMessage({ status: 429 }, 'track'), /Too many attempts/)
})

test('public 403, 429, and 503 responses preserve the unrelated session', async () => {
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => { notifications += 1 })
  setToken('session-for-protected-hms')
  try {
    for (const status of [403, 429, 503]) {
      globalThis.fetch = async () => response(status, { success: false, message: 'Service unavailable.' })
      await assert.rejects(publicApplicationsApi.track({ applicationReference: validReference, accessSecret: validSecret }), (error) => error.status === status)
      assert.equal(getToken(), 'session-for-protected-hms')
      assert.equal(notifications, 0)
    }
  } finally {
    unregister()
    setToken(null)
  }
})

test('application creation does not automatically retry an uncertain server failure', async () => {
  let calls = 0
  globalThis.fetch = async () => { calls += 1; return response(500, { message: 'Server failure.' }) }
  await assert.rejects(publicApplicationsApi.submit(toApplicationInput(validDraft, 'Fall 2027')), (error) => error.status === 500)
  assert.equal(calls, 1)
  assert.match(applicationErrorMessage({ status: 500 }, 'submit'), /outcome could not be confirmed/)
})
