import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { complaintsApi, setToken } from '../src/lib/api.ts'
import { navigationForRole, routeAccess } from '../src/lib/router.ts'
import { canManageComplaints, canViewComplaints, complaintActions, complaintDeadline, createComplaintActionGate, validateComplaintDraft } from '../src/lib/complaints.ts'

const storage = new Map()
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) }
const id = '0123456789abcdef01234567'
test('deadline countdown handles urgency, expiry, legacy and terminal states', () => {
  const now = Date.parse('2026-12-18T00:00:00Z')
  const due = (ms) => new Date(now + ms).toISOString()
  assert.equal(complaintDeadline({ status: 'Submitted' }, now), null)
  assert.deepEqual(complaintDeadline({ status: 'Awaiting Student', resolutionDueAt: due(90061000) }, now), { label: '1d 1h 1m 1s', tone: 'green', stopped: false })
  assert.equal(complaintDeadline({ status: 'In Progress', resolutionDueAt: due(86400000) }, now).tone, 'amber')
  assert.equal(complaintDeadline({ status: 'Submitted', resolutionDueAt: due(21600000) }, now).tone, 'red')
  assert.equal(complaintDeadline({ status: 'Submitted', resolutionDueAt: due(0) }, now).label, 'Overdue')
  assert.deepEqual(complaintDeadline({ status: 'Resolved', resolutionDueAt: due(-1000) }, now), { label: 'Resolved', tone: 'green', stopped: true })
})
const record = (overrides = {}) => ({
  _id: id, subject: 'Room door', description: 'The door does not close.', category: 'Hostel Administration', status: 'Submitted',
  createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', responses: [], statusHistory: [], resolutionHistory: [], ...overrides,
})
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test('Complaint navigation and direct routes are limited to Students, Admin and Warden', () => {
  for (const role of ['student', 'admin', 'warden']) {
    assert.equal(canViewComplaints(role), true)
    assert.equal(routeAccess('/complaints', role), 'allowed')
    assert.ok(navigationForRole(role).some((item) => item.to === '/complaints'))
  }
  for (const role of ['staff', 'office_staff', 'security_staff', 'university_management', undefined]) {
    assert.equal(canViewComplaints(role), false)
    assert.equal(routeAccess('/complaints', role), 'forbidden')
    assert.ok(!navigationForRole(role).some((item) => item.to === '/complaints'))
  }
  assert.equal(canManageComplaints('admin'), true)
  assert.equal(canManageComplaints('warden'), true)
  assert.equal(canManageComplaints('student'), false)
})

test('Complaint lifecycle controls match role and current state', () => {
  assert.equal(complaintActions('student', { status: 'Awaiting Student' }).respond, true)
  assert.equal(complaintActions('student', { status: 'Submitted' }).cancel, true)
  assert.equal(complaintActions('student', { status: 'Resolved' }).reopen, true)
  assert.equal(complaintActions('student', { status: 'Resolved' }).acceptResolution, true)
  assert.equal(complaintActions('student', { status: 'Closed' }).cancel, false)
  assert.equal(complaintActions('warden', { status: 'In Progress' }).resolve, true)
  assert.equal(complaintActions('admin', { status: 'In Progress' }).addInternalNote, true)
  assert.equal(complaintActions('staff', { status: 'In Progress' }).reject, false)
})

test('Complaint submission validates bounded required text and category', () => {
  const valid = { subject: 'Subject', description: 'Details', category: 'Other', location: '' }
  assert.equal(validateComplaintDraft(valid), null)
  assert.match(validateComplaintDraft({ ...valid, subject: ' ' }), /subject/i)
  assert.match(validateComplaintDraft({ ...valid, subject: 'x'.repeat(161) }), /160/)
  assert.match(validateComplaintDraft({ ...valid, description: '' }), /describe/i)
  assert.match(validateComplaintDraft({ ...valid, category: 'Invalid' }), /category/i)
})

test('Complaint actions prevent duplicate requests while a request is pending', () => {
  const gate = createComplaintActionGate()
  assert.equal(gate.acquire(), true)
  assert.equal(gate.acquire(), false)
  gate.release()
  assert.equal(gate.acquire(), true)
  gate.release()
})

test('Complaint API uses authenticated own/manage endpoints and allowlisted mutation payloads', async () => {
  const calls = []
  const oldFetch = globalThis.fetch
  setToken('complaint-test-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const body = JSON.parse(init.body || '{}')
    const data = record(body.subject ? { subject: body.subject, location: body.location } : {})
    if (String(url).endsWith('/assignees')) return response({ success: true, data: [{ _id: id, name: 'Warden', email: 'warden@example.test', role: 'warden' }] })
    if (String(url).includes('/manage?') || String(url).includes('/me?')) return response({ success: true, page: 1, limit: 25, total: 1, count: 1, data: [data] })
    return response({ success: true, data })
  }
  try {
    assert.equal((await complaintsApi.listMine()).data[0]._id, id)
    await complaintsApi.listManaged({ page: 1, limit: 25, status: 'Submitted', category: 'Other' })
    await complaintsApi.submit({ subject: 'Door', description: 'Broken', category: 'Other', location: 'Block A' })
    await complaintsApi.requestInformation(id, 'Please provide more detail')
    await complaintsApi.resolve(id, 'Repaired')
    await complaintsApi.reject(id, 'Outside scope')
    assert.match(calls[0].url, /\/complaints\/me\?page=1&limit=25$/)
    assert.match(calls[1].url, /\/complaints\/manage\?page=1&limit=25&status=Submitted&category=Other$/)
    const submitted = calls.find((call) => call.url.endsWith('/complaints') && call.init.method === 'POST')
    assert.deepEqual(JSON.parse(submitted.init.body), { subject: 'Door', description: 'Broken', category: 'Other', location: 'Block A' })
    assert.ok(calls.every((call) => call.init.headers.Authorization === 'Bearer complaint-test-token'))
  } finally { globalThis.fetch = oldFetch; setToken(null) }
})

test('Complaint page keeps internal notes in a management-only section and uses plain-text rendering', async () => {
  const source = await readFile(new URL('../src/pages/Complaints.tsx', import.meta.url), 'utf8')
  assert.match(source, /manager && item\.internalNotes/)
  assert.match(source, /Private internal notes — management only/)
  assert.match(source, /whitespace-pre-wrap/)
  assert.match(source, /go\('\/maintenance'\)/)
  assert.match(source, /statusCode === 409/)
  assert.match(source, /eligibleAssignees\(\)/)
})
