import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError, renewalsApi, setToken } from '../src/lib/api.ts'
import { routeAccess, navigationForRole } from '../src/lib/router.ts'
import { accommodationEndDateLabel, canCancelRenewal, canDecideRenewal, canSubmitRenewal, canSubmitRenewalRequest, canViewRenewals, createRenewalActionGate, renewalSubmissionPayload, validateRenewalInput } from '../src/lib/renewals.ts'
import { fmtDate } from '../src/lib/sample.ts'

const storage = new Map()
globalThis.localStorage = {
  getItem(key) { return storage.get(key) ?? null },
  setItem(key, value) { storage.set(key, String(value)) },
  removeItem(key) { storage.delete(key) },
}

const request = (overrides = {}) => ({
  _id: '0123456789abcdef01234567',
  studentId: '1123456789abcdef01234567',
  allotmentId: '2123456789abcdef01234567',
  requestedSession: 'Fall 2027',
  proposedAccommodationEndDate: '2027-12-31T00:00:00.000Z',
  status: 'Pending',
  decidedBy: null,
  decidedAt: null,
  decisionReason: null,
  cancelledBy: null,
  cancelledAt: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
  ...overrides,
})

const response = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
})

test('renewal access and action permissions match the approved role policy', () => {
  for (const role of ['student', 'admin', 'warden', 'office_staff']) assert.equal(canViewRenewals(role), true)
  for (const role of ['staff', 'security_staff', 'university_management', undefined]) assert.equal(canViewRenewals(role), false)
  for (const role of ['admin', 'warden']) assert.equal(canDecideRenewal(role, request()), true)
  for (const role of ['office_staff', 'student', 'staff']) assert.equal(canDecideRenewal(role, request()), false)
  assert.equal(canDecideRenewal('admin', request({ status: 'Approved' })), false)
  assert.equal(canCancelRenewal('student', request()), true)
  assert.equal(canCancelRenewal('student', request({ status: 'Rejected' })), false)
  assert.equal(canCancelRenewal('office_staff', request()), false)
  const active = { status: 'active', assignmentResolution: 'verified' }
  assert.equal(canSubmitRenewal('student', active), true)
  assert.equal(canSubmitRenewalRequest('student', active, 'Fall 2027', false), true)
  assert.equal(canSubmitRenewalRequest('student', active, null, false), false)
  assert.equal(canSubmitRenewalRequest('student', active, 'Fall 2027', true), false)
  assert.equal(canSubmitRenewal('student', { ...active, assignmentResolution: 'legacy-unresolved' }), false)
  assert.equal(canSubmitRenewal('admin', active), false)

  for (const role of ['student', 'admin', 'warden', 'office_staff']) assert.equal(routeAccess('/renewals', role), 'allowed')
  for (const role of ['staff', 'security_staff', 'university_management']) assert.equal(routeAccess('/renewals', role), 'forbidden')
  assert.ok(navigationForRole('student').some((item) => item.to === '/renewals'))
  for (const role of ['admin', 'warden', 'office_staff']) assert.ok(navigationForRole(role).some((item) => item.to === '/renewals'))
  for (const role of ['staff', 'security_staff', 'university_management']) assert.ok(!navigationForRole(role).some((item) => item.to === '/renewals'))
})

test('renewal form validation preserves session text and date-only payload', () => {
  assert.match(validateRenewalInput(' ', '2027-12-31'), /session/i)
  assert.match(validateRenewalInput('x'.repeat(101), '2027-12-31'), /100 characters/i)
  assert.match(validateRenewalInput('Fall 2027', '2027-02-29'), /valid accommodation end date/i)
  assert.equal(validateRenewalInput(' Fall 2027 ', '2027-12-31'), null)
  assert.deepEqual(renewalSubmissionPayload(' Fall 2027 ', '2027-12-31'), {
    requestedSession: 'Fall 2027', proposedAccommodationEndDate: '2027-12-31',
  })
})

test('accommodation end-date display uses the stored allotment date and preserves unknown legacy dates', () => {
  assert.equal(accommodationEndDateLabel('2026-12-31T00:00:00.000Z'), fmtDate('2026-12-31'))
  assert.equal(accommodationEndDateLabel(undefined), 'Not recorded')
  assert.equal(accommodationEndDateLabel(null), 'Not recorded')
})

test('renewal action gate blocks duplicate submissions and reopens after completion', async () => {
  const gate = createRenewalActionGate()
  assert.equal(gate.acquire(), true)
  assert.equal(gate.acquire(), false)
  await Promise.resolve()
  gate.release()
  assert.equal(gate.acquire(), true)
  gate.release()
})

test('renewal API uses the existing endpoints and exact request bodies', async () => {
  const calls = []
  const id = '0123456789abcdef01234567'
  setToken('renewal-test-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const path = String(url)
    if (path.endsWith('/renewals/me')) return response({ success: true, count: 0, data: [] })
    if (path.includes('/renewals?')) return response({ success: true, count: 1, total: 1, page: 2, limit: 25, data: [request()] })
    if (path.endsWith(`/renewals/${id}`)) return response({ success: true, data: request() })
    if (path.endsWith('/renewals') && init.method === 'POST') return response({ success: true, data: request() }, 201)
    if (path.endsWith(`/renewals/${id}/approve`)) return response({ success: true, data: request({ status: 'Approved', decidedBy: '3123456789abcdef01234567', decidedAt: '2026-12-08T01:00:00.000Z' }) })
    if (path.endsWith(`/renewals/${id}/reject`)) return response({ success: true, data: request({ status: 'Rejected', decisionReason: 'Incomplete documentation' }) })
    if (path.endsWith(`/renewals/${id}/cancel`)) return response({ success: true, data: request({ status: 'Cancelled', cancelledBy: '4123456789abcdef01234567', cancelledAt: '2026-12-08T02:00:00.000Z' }) })
    throw new Error(`Unexpected request: ${path}`)
  }
  try {
    assert.deepEqual(await renewalsApi.listMine(), [])
    const listed = await renewalsApi.list({ page: 2, limit: 25, status: 'Pending' })
    assert.equal(listed.data[0].status, 'Pending')
    assert.equal((await renewalsApi.get(id))._id, id)
    await renewalsApi.submit({ requestedSession: 'Fall 2027', proposedAccommodationEndDate: '2027-12-31' })
    assert.equal((await renewalsApi.approve(id)).status, 'Approved')
    assert.equal((await renewalsApi.reject(id, '  Incomplete documentation  ')).decisionReason, 'Incomplete documentation')
    assert.equal((await renewalsApi.cancel(id)).status, 'Cancelled')

    assert.deepEqual(calls.map(({ url }) => url), [
      'http://localhost:5000/api/renewals/me',
      'http://localhost:5000/api/renewals?page=2&limit=25&status=Pending',
      `http://localhost:5000/api/renewals/${id}`,
      'http://localhost:5000/api/renewals',
      `http://localhost:5000/api/renewals/${id}/approve`,
      `http://localhost:5000/api/renewals/${id}/reject`,
      `http://localhost:5000/api/renewals/${id}/cancel`,
    ])
    assert.deepEqual(JSON.parse(calls[3].init.body), { requestedSession: 'Fall 2027', proposedAccommodationEndDate: '2027-12-31' })
    assert.deepEqual(JSON.parse(calls[5].init.body), { reason: 'Incomplete documentation' })
    assert.equal(calls[4].init.method, 'POST')
    assert.equal(calls[6].init.method, 'POST')
    assert.ok(calls.every(({ init }) => init.headers.Authorization === 'Bearer renewal-test-token'))
    assert.equal(calls.some(({ init }) => /studentId|role|allotmentId/.test(init.body ?? '')), false)
  } finally {
    setToken(null)
  }
})

test('renewal conflicts and required rejection reason remain visible to the caller', async () => {
  const id = '0123456789abcdef01234567'
  let calls = 0
  globalThis.fetch = async () => { calls += 1; return response({ success: false, message: 'A pending renewal request already exists for this Student.' }, 409) }
  await assert.rejects(renewalsApi.submit({ requestedSession: 'Fall 2027', proposedAccommodationEndDate: '2027-12-31' }),
    (error) => error instanceof ApiError && error.status === 409 && /pending renewal/i.test(error.message))
  await assert.rejects(renewalsApi.reject(id, '  '), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(renewalsApi.get('not-an-object-id'), (error) => error instanceof ApiError && error.status === 400)
  assert.equal(calls, 1)
})
