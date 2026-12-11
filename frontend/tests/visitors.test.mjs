import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { ApiError, setToken, visitorsApi } from '../src/lib/api.ts'
import { navigationForRole, routeAccess } from '../src/lib/router.ts'
import {
  canCancelVisitor, canCheckInVisitor, canCheckOutVisitor, canDenyVisitor, canRegisterVisitor,
  canRegisterWalkIn, canViewVisitors, campusDateTimeToIso, createVisitorActionGate,
  selectedVisitorHostId, validateVisitorRegistrationDraft, visitorHostDisplay, visitorRegistrationPayload,
} from '../src/lib/visitorManagement.ts'

const storage = new Map()
globalThis.localStorage = {
  getItem(key) { return storage.get(key) ?? null },
  setItem(key, value) { storage.set(key, String(value)) },
  removeItem(key) { storage.delete(key) },
}

const ids = {
  visit: '0123456789abcdef01234567',
  student: '1123456789abcdef01234567',
  actor: '2123456789abcdef01234567',
}
const visit = (overrides = {}) => ({
  _id: ids.visit,
  studentId: ids.student,
  visitorName: 'Visitor One',
  purpose: 'Family visit',
  registrationType: 'pre_registered',
  status: 'Pending',
  expectedArrivalAt: '2027-01-10T10:00:00.000Z',
  expectedDepartureAt: null,
  checkedInAt: null,
  checkedOutAt: null,
  deniedAt: null,
  denialReason: null,
  cancelledAt: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
  ...overrides,
})
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('visitor route access, navigation, and lifecycle controls follow the role policy', () => {
  for (const role of ['student', 'admin', 'warden', 'office_staff', 'security_staff']) {
    assert.equal(canViewVisitors(role), true)
    assert.equal(routeAccess('/visitors', role), 'allowed')
    assert.ok(navigationForRole(role).some((item) => item.to === '/visitors'))
  }
  for (const role of ['staff', 'university_management', undefined]) {
    assert.equal(canViewVisitors(role), false)
    assert.equal(routeAccess('/visitors', role), 'forbidden')
    assert.ok(!navigationForRole(role).some((item) => item.to === '/visitors'))
  }
  for (const role of ['student', 'admin', 'warden', 'security_staff']) assert.equal(canRegisterVisitor(role), true)
  assert.equal(canRegisterVisitor('office_staff'), false)
  for (const role of ['admin', 'warden', 'security_staff']) assert.equal(canRegisterWalkIn(role), true)
  for (const role of ['student', 'office_staff', 'staff', 'university_management']) assert.equal(canRegisterWalkIn(role), false)

  assert.equal(canCheckInVisitor('security_staff', visit()), true)
  assert.equal(canCheckInVisitor('office_staff', visit()), false)
  assert.equal(canCheckOutVisitor('warden', visit({ status: 'Checked In' })), true)
  assert.equal(canDenyVisitor('admin', visit()), true)
  assert.equal(canDenyVisitor('security_staff', visit({ status: 'Denied' })), false)
  assert.equal(canCancelVisitor('student', visit()), true)
  assert.equal(canCancelVisitor('admin', visit()), true)
  assert.equal(canCancelVisitor('security_staff', visit()), false)
  assert.equal(canCancelVisitor('student', visit({ status: 'Checked In' })), false)
})

test('visitor registration validates canonical walk-in IDs and campus-local date conversion', () => {
  const draft = {
    studentId: ids.student,
    visitorName: ' Visitor One ',
    visitorPhone: ' 03001234567 ',
    purpose: ' Family visit ',
    expectedArrivalAt: '2027-01-10T15:00',
    expectedDepartureAt: '2027-01-10T16:00',
  }
  assert.equal(validateVisitorRegistrationDraft(draft), null)
  assert.equal(validateVisitorRegistrationDraft(draft, { walkIn: true }), null)
  assert.equal(campusDateTimeToIso(draft.expectedArrivalAt), '2027-01-10T10:00:00.000Z')
  assert.equal(validateVisitorRegistrationDraft({ ...draft, expectedDepartureAt: '2027-01-10T14:00' }), 'Expected departure must be after expected arrival.')
  assert.match(validateVisitorRegistrationDraft({ ...draft, studentId: 'bad' }, { walkIn: true }), /select an eligible host/i)
  assert.match(validateVisitorRegistrationDraft({ ...draft, expectedArrivalAt: '' }), /arrival is required/i)
  assert.deepEqual(visitorRegistrationPayload(draft, { walkIn: true }), {
    studentId: ids.student,
    visitorName: 'Visitor One',
    visitorPhone: '03001234567',
    purpose: 'Family visit',
    expectedArrivalAt: '2027-01-10T10:00:00.000Z',
    expectedDepartureAt: '2027-01-10T11:00:00.000Z',
  })
  const selectedHostId = '3123456789abcdef01234567'
  assert.equal(selectedVisitorHostId({ studentId: selectedHostId }), selectedHostId)
  assert.throws(() => selectedVisitorHostId({ studentId: 'invalid' }), /invalid/i)
  assert.equal(visitorRegistrationPayload({ ...draft, studentId: selectedHostId }, { walkIn: true }).studentId, selectedHostId)
})

test('visitor actions are locked against duplicate submissions', () => {
  const gate = createVisitorActionGate()
  assert.equal(gate.acquire(), true)
  assert.equal(gate.acquire(), false)
  gate.release()
  assert.equal(gate.acquire(), true)
  gate.release()
})

test('queue host display uses the Student name and registration number without an ID fallback', () => {
  const host = { name: 'Host Student', registrationNumber: 'REG/2042' }
  assert.deepEqual(visitorHostDisplay(host), host)
  assert.deepEqual(visitorHostDisplay(null), { name: 'Host details unavailable', registrationNumber: '' })
})

test('visitor date labels rely on the shared optional marker only once', async () => {
  const source = await readFile(new URL('../src/pages/Visitors.tsx', import.meta.url), 'utf8')
  assert.match(source, /Field label="Expected arrival"/)
  assert.match(source, /Field label="Expected departure"/)
  assert.doesNotMatch(source, /Field label="Expected (?:arrival|departure) \(optional\)"/)
})

test('visitor API uses the backend endpoints, bounded filters, and allowlisted registration payloads', async () => {
  const calls = []
  setToken('visitor-test-token')
  const studentVisit = visit()
  const eligibleHost = {
    studentId: ids.student, name: 'Host Student', registrationNumber: 'REG/2042',
    accommodation: { hostelName: 'Harbor Hostel', hostelCode: 'H01', roomNumber: 'R-204', bedLabel: 'B' },
  }
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url)
    calls.push({ path, init })
    if (path.includes('/visitors/eligible-hosts?')) return response({ success: true, count: 1, data: [eligibleHost] })
    if (path.endsWith('/visitors/me')) return response({ success: true, count: 1, data: [studentVisit] })
    if (path.includes('/visitors?page=')) return response({ success: true, count: 1, total: 31, page: 2, limit: 25, data: [visit({ hostStudent: { name: eligibleHost.name, registrationNumber: eligibleHost.registrationNumber } })] })
    if (path.endsWith(`/visitors/${ids.visit}`)) return response({ success: true, data: studentVisit })
    if (path.endsWith('/visitors') && init.method === 'POST') return response({ success: true, data: studentVisit }, 201)
    if (path.endsWith(`/visitors/${ids.visit}/check-in`)) return response({ success: true, data: visit({ status: 'Checked In', checkedInAt: '2027-01-10T10:00:00.000Z', checkedInBy: ids.actor }) })
    if (path.endsWith(`/visitors/${ids.visit}/check-out`)) return response({ success: true, data: visit({ status: 'Checked Out', checkedInAt: '2027-01-10T10:00:00.000Z', checkedInBy: ids.actor, checkedOutAt: '2027-01-10T11:00:00.000Z', checkedOutBy: ids.actor }) })
    if (path.endsWith(`/visitors/${ids.visit}/deny`)) return response({ success: true, data: visit({ status: 'Denied', deniedAt: '2027-01-10T10:00:00.000Z', deniedBy: ids.actor, denialReason: 'Reason recorded.' }) })
    if (path.endsWith(`/visitors/${ids.visit}/cancel`)) return response({ success: true, data: visit({ status: 'Cancelled', cancelledAt: '2027-01-10T10:00:00.000Z', cancelledBy: ids.student }) })
    throw new Error(`Unexpected visitor request: ${path}`)
  }

  try {
    const hosts = await visitorsApi.searchEligibleHosts(' REG/2042 ')
    assert.deepEqual(hosts, [eligibleHost])
    assert.match(calls[0].path, /eligible-hosts\?q=REG%2F2042$/)
    assert.equal((await visitorsApi.listMine())[0]._id, ids.visit)
    const visitorQueue = await visitorsApi.list({ page: 2, limit: 25, status: 'Pending', studentId: ids.student, from: '2027-01-01', to: '2027-01-31' })
    assert.equal(visitorQueue.total, 31)
    assert.deepEqual(visitorQueue.data[0].hostStudent, { name: eligibleHost.name, registrationNumber: eligibleHost.registrationNumber })
    const queueCall = calls.find(({ path }) => path.includes('/visitors?page='))
    assert.match(queueCall.path, /page=2&limit=25&status=Pending&studentId=1123456789abcdef01234567&from=2027-01-01&to=2027-01-31$/)
    assert.equal((await visitorsApi.get(ids.visit))._id, ids.visit)
    await visitorsApi.registerStudent({ visitorName: 'Visitor One', purpose: 'Family visit', expectedArrivalAt: '2027-01-10T10:00:00.000Z' })
    const studentBody = JSON.parse(calls.find(({ path, init }) => path.endsWith('/visitors') && init.method === 'POST').init.body)
    assert.deepEqual(studentBody, { visitorName: 'Visitor One', purpose: 'Family visit', expectedArrivalAt: '2027-01-10T10:00:00.000Z' })
    await visitorsApi.registerWalkIn({ studentId: ids.student, visitorName: 'Visitor One', purpose: 'Delivery' })
    assert.deepEqual(JSON.parse(calls.filter(({ path, init }) => path.endsWith('/visitors') && init.method === 'POST')[1].init.body), { studentId: ids.student, visitorName: 'Visitor One', purpose: 'Delivery' })
    await visitorsApi.checkIn(ids.visit)
    await visitorsApi.checkOut(ids.visit)
    await visitorsApi.deny(ids.visit, '  Reason recorded.  ')
    const denyCall = calls.find(({ path }) => path.endsWith(`/visitors/${ids.visit}/deny`))
    assert.deepEqual(JSON.parse(denyCall.init.body), { reason: 'Reason recorded.' })
    await visitorsApi.cancel(ids.visit)
    assert.ok(calls.every(({ init }) => init.headers.Authorization === 'Bearer visitor-test-token'))
  } finally {
    setToken(null)
  }
})

test('visitor API rejects invalid IDs, filters, and missing denial reasons', async () => {
  await assert.rejects(visitorsApi.searchEligibleHosts('x'), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(visitorsApi.list({ page: 1, limit: 101 }), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(visitorsApi.list({ page: 1, limit: 25, studentId: 'not-an-id' }), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(visitorsApi.get('bad'), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(visitorsApi.checkIn('bad'), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(visitorsApi.registerWalkIn({ studentId: 'bad', visitorName: 'Visitor', purpose: 'Visit' }), (error) => error instanceof ApiError && error.status === 400)
  await assert.rejects(visitorsApi.deny(ids.visit, ' '), (error) => error instanceof ApiError && error.status === 400)
})
