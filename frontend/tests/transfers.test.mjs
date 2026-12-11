import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError, setToken, transfersApi } from '../src/lib/api.ts'
import { navigationForRole, routeAccess } from '../src/lib/router.ts'
import { canCancelTransfer, canDecideTransfer, canSubmitTransfer, canViewTransfers, createTransferActionGate, transferDestinationLabel } from '../src/lib/transfers.ts'

const storage = new Map()
globalThis.localStorage = {
  getItem(key) { return storage.get(key) ?? null },
  setItem(key, value) { storage.set(key, String(value)) },
  removeItem(key) { storage.delete(key) },
}

const ids = {
  request: '0123456789abcdef01234567',
  student: '1123456789abcdef01234567',
  allotment: '2123456789abcdef01234567',
  bed: '3123456789abcdef01234567',
  room: '4123456789abcdef01234567',
  hostel: '5123456789abcdef01234567',
  actor: '6123456789abcdef01234567',
}

const transfer = (overrides = {}) => ({
  _id: ids.request,
  studentId: ids.student,
  sourceAllotmentId: ids.allotment,
  destinationBedId: ids.bed,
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

const destination = {
  bedId: ids.bed,
  bedLabel: 'B',
  roomId: ids.room,
  roomNumber: '204',
  hostelId: ids.hostel,
  hostelName: 'Harbor Hostel',
}

const response = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
})

test('transfer visibility, direct-route access and actions follow the approved role policy', () => {
  for (const role of ['student', 'admin', 'warden', 'office_staff']) {
    assert.equal(canViewTransfers(role), true)
    assert.equal(routeAccess('/transfers', role), 'allowed')
    assert.ok(navigationForRole(role).some((item) => item.to === '/transfers'))
  }
  for (const role of ['staff', 'security_staff', 'university_management', undefined]) {
    assert.equal(canViewTransfers(role), false)
    assert.equal(routeAccess('/transfers', role), 'forbidden')
    assert.ok(!navigationForRole(role).some((item) => item.to === '/transfers'))
  }

  const allotment = { status: 'active', assignmentResolution: 'verified' }
  assert.equal(canSubmitTransfer('student', allotment, false), true)
  assert.equal(canSubmitTransfer('student', allotment, true), false)
  assert.equal(canSubmitTransfer('student', { ...allotment, assignmentResolution: 'legacy-unresolved' }, false), false)
  assert.equal(canSubmitTransfer('admin', allotment, false), false)
  assert.equal(canDecideTransfer('admin', transfer()), true)
  assert.equal(canDecideTransfer('warden', transfer()), true)
  assert.equal(canDecideTransfer('office_staff', transfer()), false)
  assert.equal(canDecideTransfer('admin', transfer({ status: 'Approved' })), false)
  assert.equal(canCancelTransfer('student', transfer()), true)
  assert.equal(canCancelTransfer('student', transfer({ status: 'Rejected' })), false)
  assert.equal(canCancelTransfer('office_staff', transfer()), false)
  assert.equal(transferDestinationLabel(destination), 'Harbor Hostel · Room 204 · Bed B')
})

test('transfer actions are duplicate-gated until the pending operation completes', async () => {
  const gate = createTransferActionGate()
  assert.equal(gate.acquire(), true)
  assert.equal(gate.acquire(), false)
  await Promise.resolve()
  gate.release()
  assert.equal(gate.acquire(), true)
  gate.release()
})

test('transfer API preserves endpoint contracts, canonical destination payload and paginated choices', async () => {
  const calls = []
  setToken('transfer-test-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const path = String(url)
    if (path.endsWith('/transfers/me')) return response({ success: true, count: 1, data: [transfer()] })
    if (path.includes('/transfers?page=')) return response({ success: true, count: 1, total: 26, page: 2, limit: 25, data: [transfer()] })
    if (path.endsWith('/transfers/available-beds?page=2&limit=50')) return response({ success: true, count: 1, total: 51, page: 2, limit: 50, data: [destination] })
    if (path.endsWith(`/transfers/${ids.request}`)) return response({ success: true, data: transfer() })
    if (path.endsWith('/transfers') && init.method === 'POST') return response({ success: true, data: transfer() }, 201)
    if (path.endsWith(`/transfers/${ids.request}/approve`)) return response({ success: true, data: transfer({ status: 'Approved', decidedBy: ids.actor, decidedAt: '2026-12-08T01:00:00.000Z' }) })
    if (path.endsWith(`/transfers/${ids.request}/reject`)) return response({ success: true, data: transfer({ status: 'Rejected', decidedBy: ids.actor, decidedAt: '2026-12-08T01:00:00.000Z', decisionReason: 'Roommate accommodation.' }) })
    if (path.endsWith(`/transfers/${ids.request}/cancel`)) return response({ success: true, data: transfer({ status: 'Cancelled', cancelledBy: ids.student, cancelledAt: '2026-12-08T01:00:00.000Z' }) })
    throw new Error(`Unexpected request: ${path}`)
  }

  try {
    assert.equal((await transfersApi.listMine())[0]._id, ids.request)
    assert.equal((await transfersApi.list({ page: 2, limit: 25, status: 'Pending' })).total, 26)
    const choices = await transfersApi.availableBeds({ page: 2, limit: 50 })
    assert.equal(choices.total, 51)
    assert.equal(choices.data[0].bedId, ids.bed)
    assert.equal((await transfersApi.get(ids.request)).sourceAllotmentId, ids.allotment)
    await transfersApi.submit(ids.bed)
    assert.equal((await transfersApi.approve(ids.request)).status, 'Approved')
    assert.equal((await transfersApi.reject(ids.request, ' Roommate accommodation. ')).decisionReason, 'Roommate accommodation.')
    assert.equal((await transfersApi.cancel(ids.request)).status, 'Cancelled')

    assert.deepEqual(calls.map(({ url }) => url), [
      'http://localhost:5000/api/transfers/me',
      'http://localhost:5000/api/transfers?page=2&limit=25&status=Pending',
      'http://localhost:5000/api/transfers/available-beds?page=2&limit=50',
      `http://localhost:5000/api/transfers/${ids.request}`,
      'http://localhost:5000/api/transfers',
      `http://localhost:5000/api/transfers/${ids.request}/approve`,
      `http://localhost:5000/api/transfers/${ids.request}/reject`,
      `http://localhost:5000/api/transfers/${ids.request}/cancel`,
    ])
    assert.deepEqual(JSON.parse(calls[4].init.body), { destinationBedId: ids.bed })
    assert.deepEqual(JSON.parse(calls[6].init.body), { reason: 'Roommate accommodation.' })
    assert.equal(calls[5].init.method, 'POST')
    assert.equal(calls[6].init.method, 'POST')
    assert.equal(calls[7].init.method, 'POST')
    assert.ok(calls.every(({ init }) => init.headers.Authorization === 'Bearer transfer-test-token'))
    assert.equal(calls.some(({ init }) => /studentId|sourceAllotmentId|status|role/.test(init.body ?? '')), false)
  } finally {
    setToken(null)
  }
})

test('transfer API rejects invalid pagination, identifiers and blank rejection reasons before fetch', async () => {
  let calls = 0
  globalThis.fetch = async () => { calls += 1; return response({ success: true }) }
  await assert.rejects(transfersApi.availableBeds({ page: 0, limit: 50 }), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(transfersApi.availableBeds({ page: 1, limit: 101 }), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(transfersApi.submit('not-an-object-id'), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(transfersApi.get('not-an-object-id'), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(transfersApi.reject(ids.request, '   '), (error) => error instanceof ApiError && error.status === 400)
  assert.equal(calls, 0)
})

test('transfer conflicts retain the backend availability message', async () => {
  globalThis.fetch = async () => response({ success: false, message: 'The destination Bed is unavailable.' }, 409)
  await assert.rejects(transfersApi.submit(ids.bed), (error) => error instanceof ApiError
    && error.status === 409 && /destination Bed is unavailable/i.test(error.message))
})
