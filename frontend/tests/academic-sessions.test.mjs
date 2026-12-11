import assert from 'node:assert/strict'
import test from 'node:test'
import { academicSessionsApi, setToken } from '../src/lib/api.ts'
import { formatDateOnly } from '../src/lib/dates.ts'
import { canActivateAcademicSession, canCloseAcademicSession, canEditAcademicSession, canManageAcademicSessions, validateAcademicSessionInput } from '../src/lib/academicSessions.ts'
import { navigationForRole, routeAccess } from '../src/lib/router.ts'

const ID = '0123456789abcdef01234567'
const session = (overrides = {}) => ({ _id: ID, name: 'Spring 2027', semester: 'Spring', year: 2027, startDate: '2027-01-01T00:00:00.000Z', endDate: '2027-06-30T00:00:00.000Z', status: 'Draft', createdBy: ID, updatedBy: ID, createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z', activatedBy: null, activatedAt: null, closedBy: null, closedAt: null, ...overrides })
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('academic session management is Admin-only in navigation, direct routes and action helpers', () => {
  assert.equal(canManageAcademicSessions('admin'), true)
  for (const role of ['warden', 'office_staff', 'student', 'staff', 'security_staff', 'university_management', undefined]) assert.equal(canManageAcademicSessions(role), false)
  assert.equal(routeAccess('/academic-sessions', 'admin'), 'allowed')
  for (const role of ['warden', 'office_staff', 'student', 'staff', 'security_staff', 'university_management']) assert.equal(routeAccess('/academic-sessions', role), 'forbidden')
  assert.ok(navigationForRole('admin').some((item) => item.to === '/academic-sessions'))
  for (const role of ['warden', 'office_staff', 'student', 'staff', 'security_staff', 'university_management']) assert.ok(!navigationForRole(role).some((item) => item.to === '/academic-sessions'))
  assert.deepEqual([canEditAcademicSession(session()), canActivateAcademicSession(session()), canCloseAcademicSession(session())], [true, true, false])
  assert.equal(canActivateAcademicSession(session(), true), false)
  assert.deepEqual([canEditAcademicSession(session({ status: 'Active' })), canActivateAcademicSession(session({ status: 'Active' })), canCloseAcademicSession(session({ status: 'Active' }))], [false, false, true])
  assert.deepEqual([canEditAcademicSession(session({ status: 'Closed' })), canActivateAcademicSession(session({ status: 'Closed' })), canCloseAcademicSession(session({ status: 'Closed' }))], [false, false, false])
})

test('session form validates canonical names and date-only calendar values', () => {
  assert.equal(validateAcademicSessionInput({ name: 'Fall 2027', startDate: '2027-09-01', endDate: '2028-01-31' }), null)
  assert.match(validateAcademicSessionInput({ name: 'Winter 2027', startDate: '2027-09-01', endDate: '2028-01-31' }), /canonical/i)
  assert.match(validateAcademicSessionInput({ name: 'Fall 2027', startDate: '2027-02-29', endDate: '2028-01-31' }), /valid/i)
  assert.match(validateAcademicSessionInput({ name: 'Fall 2027', startDate: '2027-10-01', endDate: '2027-09-30' }), /on or after/i)
  assert.equal(formatDateOnly('2026-12-06T00:00:00.000Z'), new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' }).format(new Date('2026-12-06T00:00:00.000Z')))
  assert.equal(formatDateOnly('2026-12-06'), formatDateOnly('2026-12-06T00:00:00.000Z'))
})

test('academic session API follows actual current, list, create, edit and transition contracts', async () => {
  const calls = []
  globalThis.localStorage = { getItem: () => 'admin-token', setItem() {}, removeItem() {} }
  setToken('admin-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const path = String(url)
    if (path.endsWith('/academic-sessions/current')) return response({ success: true, data: session({ status: 'Active', activatedBy: ID, activatedAt: '2026-12-10T01:00:00.000Z' }) })
    if (path.endsWith('/academic-sessions') && init.method === 'POST') return response({ success: true, data: session() }, 201)
    if (path.endsWith('/academic-sessions') && !init.method) return response({ success: true, count: 1, data: [session()] })
    if (path.endsWith(`/academic-sessions/${ID}`) && init.method === 'PATCH') return response({ success: true, data: session({ name: 'Fall 2027', semester: 'Fall', year: 2027 }) })
    if (path.endsWith(`/academic-sessions/${ID}/activate`)) return response({ success: true, data: session({ status: 'Active', activatedBy: ID, activatedAt: '2026-12-10T01:00:00.000Z' }) })
    if (path.endsWith(`/academic-sessions/${ID}/close`)) return response({ success: true, data: session({ status: 'Closed', activatedBy: ID, activatedAt: '2026-12-10T01:00:00.000Z', closedBy: ID, closedAt: '2026-12-10T02:00:00.000Z' }) })
    throw new Error(`Unexpected request ${path}`)
  }
  try {
    assert.equal((await academicSessionsApi.current()).status, 'Active')
    assert.equal((await academicSessionsApi.list())[0].name, 'Spring 2027')
    await academicSessionsApi.create({ name: 'Spring 2027', startDate: '2027-01-01', endDate: '2027-06-30' })
    await academicSessionsApi.update(ID, { name: 'Fall 2027', startDate: '2027-09-01', endDate: '2028-01-31' })
    assert.equal((await academicSessionsApi.activate(ID)).status, 'Active')
    assert.equal((await academicSessionsApi.close(ID)).status, 'Closed')
    assert.deepEqual(calls.map(({ url }) => url), [
      'http://localhost:5000/api/academic-sessions/current', 'http://localhost:5000/api/academic-sessions',
      'http://localhost:5000/api/academic-sessions', `http://localhost:5000/api/academic-sessions/${ID}`,
      `http://localhost:5000/api/academic-sessions/${ID}/activate`, `http://localhost:5000/api/academic-sessions/${ID}/close`,
    ])
    assert.equal(calls[0].init.headers.Authorization, undefined)
    assert.deepEqual(JSON.parse(calls[2].init.body), { name: 'Spring 2027', startDate: '2027-01-01', endDate: '2027-06-30' })
    assert.deepEqual(JSON.parse(calls[3].init.body), { name: 'Fall 2027', startDate: '2027-09-01', endDate: '2028-01-31' })
    assert.deepEqual(JSON.parse(calls[4].init.body), {})
  } finally { setToken(null) }
})

