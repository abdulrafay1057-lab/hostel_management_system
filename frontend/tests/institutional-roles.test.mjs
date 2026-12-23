import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AUTH_ROLE_LABELS,
  AUTH_USER_ROLES,
  accountsApi,
  authApi,
  authRoleLabel,
  getToken,
  isAuthUserRole,
  setToken,
} from '../src/lib/api.ts'
import {
  canDecideApplications,
  canReviewApplications,
  canCreateStudents,
  canLoadDashboardAlerts,
  canLoadOperationalDashboard,
  canLoadStudentCollection,
  canManageHousingInventory,
  canOperateAllotments,
  canResolveLegacyAllotments,
  isRestrictedLandingRole,
  navigationForRole,
  routeAccess,
} from '../src/lib/router.ts'
import {
  acquirePendingAction,
  institutionalAccountPayload,
  institutionalRoleDescription,
  releasePendingAction,
  validateInstitutionalAccountDraft,
} from '../src/lib/institutionalAccounts.ts'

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

test('all backend roles have explicit labels and unknown roles are rejected', () => {
  assert.deepEqual(AUTH_USER_ROLES, ['admin', 'warden', 'office_staff', 'security_staff', 'university_management', 'student', 'staff'])
  for (const role of AUTH_USER_ROLES) {
    assert.equal(isAuthUserRole(role), true)
    assert.ok(AUTH_ROLE_LABELS[role])
    assert.equal(authRoleLabel(role), AUTH_ROLE_LABELS[role])
  }
  assert.equal(isAuthUserRole('super_admin'), false)
  assert.equal(authRoleLabel('super_admin'), 'Unrecognized role')
  assert.equal(navigationForRole('super_admin').length, 0)
  assert.equal(routeAccess('/', 'super_admin'), 'forbidden')
})

test('role navigation and direct route guards match institutional permissions', () => {
  const nav = (role) => navigationForRole(role).map((item) => item.to)
  assert.ok(nav('admin').includes('/accounts') && nav('admin').includes('/activity') && nav('admin').includes('/reports'))
  assert.ok(nav('admin').includes('/applications'))
  assert.ok(nav('admin').includes('/renewals'))
  assert.ok(nav('admin').includes('/transfers'))
  assert.ok(nav('warden').includes('/') && nav('warden').includes('/students') && nav('warden').includes('/rooms'))
  assert.ok(nav('warden').includes('/applications'))
  assert.ok(nav('warden').includes('/renewals'))
  assert.ok(nav('warden').includes('/transfers'))
  assert.ok(nav('office_staff').includes('/') && nav('office_staff').includes('/payments') && !nav('office_staff').includes('/accounts'))
  assert.ok(nav('office_staff').includes('/applications'))
  assert.ok(nav('office_staff').includes('/renewals'))
  assert.ok(nav('office_staff').includes('/transfers'))
  assert.deepEqual(nav('staff'), ['/', '/students', '/rooms', '/checkin', '/payments', '/maintenance', '/notices'])
  assert.deepEqual(nav('security_staff'), ['/visitors', '/notices'])
  assert.deepEqual(nav('university_management'), ['/reports', '/notices'])
  assert.deepEqual(nav('student'), ['/', '/profile', '/rooms', '/checkin', '/payments', '/fees', '/maintenance', '/renewals', '/transfers', '/hostel-services', '/visitors', '/notices', '/complaints'])
  for (const role of ['admin', 'office_staff', 'student']) {
    assert.equal(routeAccess('/fees', role), 'allowed')
    assert.ok(nav(role).includes('/fees'))
  }
  for (const role of ['warden', 'staff', 'security_staff', 'university_management', undefined]) {
    assert.equal(routeAccess('/fees', role), 'forbidden')
    assert.equal(nav(role).includes('/fees'), false)
  }
  for (const role of ['admin', 'warden', 'student']) assert.equal(routeAccess('/complaints', role), 'allowed')
  for (const role of ['office_staff', 'staff', 'security_staff', 'university_management', undefined]) {
    assert.equal(routeAccess('/complaints', role), 'forbidden')
    assert.equal(nav(role).includes('/complaints'), false)
  }
  for (const role of ['admin', 'warden', 'office_staff', 'student']) assert.equal(routeAccess('/renewals', role), 'allowed')
  for (const role of ['staff', 'security_staff', 'university_management', undefined]) {
    assert.equal(routeAccess('/renewals', role), 'forbidden')
    assert.equal(nav(role).includes('/renewals'), false)
  }
  for (const role of ['admin', 'warden', 'office_staff', 'student']) assert.equal(routeAccess('/transfers', role), 'allowed')
  for (const role of ['staff', 'security_staff', 'university_management', undefined]) {
    assert.equal(routeAccess('/transfers', role), 'forbidden')
    assert.equal(nav(role).includes('/transfers'), false)
  }

  for (const role of ['warden', 'office_staff', 'staff']) {
    assert.equal(routeAccess('/students/abc', role), 'allowed')
    assert.equal(routeAccess('/checkin', role), 'allowed')
    assert.equal(routeAccess('/payments', role), 'allowed')
    assert.equal(routeAccess('/accounts', role), 'forbidden')
    assert.equal(routeAccess('/activity', role), 'forbidden')
    assert.equal(routeAccess('/reports', role), 'forbidden')
  }
  for (const role of ['admin', 'warden', 'office_staff']) {
    assert.equal(routeAccess('/applications', role), 'allowed')
    assert.equal(routeAccess('/applications/0123456789abcdef01234567', role), 'allowed')
    assert.equal(canReviewApplications(role), true)
  }
  for (const role of ['staff', 'student', 'security_staff', 'university_management', undefined]) {
    assert.equal(routeAccess('/applications', role), 'forbidden')
    assert.equal(routeAccess('/applications/0123456789abcdef01234567', role), 'forbidden')
    assert.equal(navigationForRole(role).some((item) => item.to === '/applications'), false)
    assert.equal(canReviewApplications(role), false)
  }
  assert.equal(canDecideApplications('admin'), true)
  assert.equal(canDecideApplications('warden'), true)
  for (const role of ['office_staff', 'staff', 'student', 'security_staff', 'university_management']) assert.equal(canDecideApplications(role), false)
  for (const role of ['security_staff', 'university_management']) {
    assert.equal(routeAccess('/', role), 'allowed')
    for (const path of ['/students', '/rooms', '/checkin', '/payments', '/maintenance', '/accounts', '/activity']) {
      assert.equal(routeAccess(path, role), 'forbidden')
    }
  }
  assert.equal(routeAccess('/reports', 'university_management'), 'allowed')
  assert.ok(navigationForRole('university_management').some((item) => item.to === '/reports'))
  assert.equal(routeAccess('/students', 'student'), 'forbidden')
  assert.equal(routeAccess('/profile', 'student'), 'allowed')
  assert.equal(routeAccess('/accounts', 'admin'), 'allowed')
  assert.equal(routeAccess('/activity', 'admin'), 'allowed')
  assert.equal(routeAccess('/not-a-route', 'admin'), 'unknown')
  assert.equal(isRestrictedLandingRole('security_staff'), true)
  assert.equal(isRestrictedLandingRole('university_management'), true)
  assert.equal(isRestrictedLandingRole('office_staff'), false)
})

test('dashboard, provider, and operational action permissions exclude restricted roles', () => {
  for (const role of ['admin', 'warden', 'office_staff', 'staff']) {
    assert.equal(canLoadStudentCollection(role), true)
    assert.equal(canLoadOperationalDashboard(role), true)
    assert.equal(canCreateStudents(role), true)
    assert.equal(canOperateAllotments(role), true)
  }
  for (const role of ['student', 'security_staff', 'university_management', 'unknown']) {
    assert.equal(canLoadStudentCollection(role), false)
  }
  for (const role of ['security_staff', 'university_management', 'unknown']) {
    assert.equal(canLoadOperationalDashboard(role), false)
    assert.equal(canLoadDashboardAlerts(role), false)
    assert.equal(canCreateStudents(role), false)
    assert.equal(canOperateAllotments(role), false)
  }
  assert.equal(canLoadDashboardAlerts('student'), true)
  assert.equal(canManageHousingInventory('warden'), true)
  assert.equal(canManageHousingInventory('office_staff'), false)
  assert.equal(canResolveLegacyAllotments('warden'), true)
  assert.equal(canResolveLegacyAllotments('office_staff'), false)
})

test('institutional account creation requires a supported explicit role and exact request fields', async () => {
  const blank = { name: 'Casey Staff', email: 'casey@example.edu', password: 'long secure test password', role: '' }
  const accountId = '507f1f77bcf86cd799439011'
  assert.match(validateInstitutionalAccountDraft(blank), /select an institutional role/i)
  assert.equal(institutionalAccountPayload(blank), null)
  assert.match(validateInstitutionalAccountDraft({ ...blank, role: 'admin' }), /select an institutional role/i)
  assert.deepEqual(institutionalAccountPayload({ ...blank, role: 'warden' }), {
    name: blank.name,
    email: blank.email,
    password: blank.password,
    role: 'warden',
  })
  assert.match(institutionalRoleDescription('warden'), /decisions/i)
  assert.match(institutionalRoleDescription('security_staff'), /not available/i)

  const calls = []
  setToken('institutional-test-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return response({ success: true, data: { _id: accountId, name: 'Casey Staff', email: 'casey@example.edu', role: 'warden', isActive: true, passwordHash: 'must-not-escape' } }, 201)
  }
  try {
    const created = await accountsApi.createStaff({ ...institutionalAccountPayload({ ...blank, role: 'warden' }), isActive: false, studentId: 'privileged-extra' })
    assert.deepEqual(created, { _id: accountId, name: 'Casey Staff', email: 'casey@example.edu', role: 'warden', isActive: true })
    assert.equal('passwordHash' in created, false)
    assert.equal(calls[0].url, 'http://localhost:5000/api/accounts/staff')
    assert.equal(calls[0].init.method, 'POST')
    assert.deepEqual(JSON.parse(calls[0].init.body), { name: blank.name, email: blank.email, password: blank.password, role: 'warden' })
    assert.equal(calls[0].init.headers.Authorization, 'Bearer institutional-test-token')
  } finally {
    setToken(null)
  }
})

test('account create and disable locks reject duplicate submissions until the request finishes', async () => {
  const lock = { current: false }
  assert.equal(acquirePendingAction(lock), true)
  assert.equal(acquirePendingAction(lock), false)
  assert.equal(lock.current, true)
  releasePendingAction(lock)
  assert.equal(acquirePendingAction(lock), true)
  releasePendingAction(lock)
  assert.equal(lock.current, false)
})

test('account listing and disabling use backend DTO endpoints and preserve session on 403/503', async () => {
  const calls = []
  const accountId = '507f1f77bcf86cd799439011'
  setToken('institutional-test-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (calls.length === 1) return response({ success: true, data: [{ _id: accountId, name: 'Legacy', email: 'legacy@example.edu', role: 'staff', isActive: false }] })
    if (calls.length === 2) return response({ success: true, data: { _id: accountId, name: 'Legacy', email: 'legacy@example.edu', role: 'staff', isActive: false } })
    return response({ success: false, message: 'Canonical identity readiness is unavailable.' }, calls.length === 3 ? 403 : 503)
  }
  try {
    const accounts = await accountsApi.listStaff()
    assert.equal(accounts[0].role, 'staff')
    assert.equal(accounts[0].isActive, false)
    await accountsApi.disableStaff(accountId)
    assert.equal(calls[1].url, `http://localhost:5000/api/accounts/staff/${accountId}/disable`)
    assert.equal(calls[1].init.method, 'PATCH')
    await assert.rejects(accountsApi.listStaff(), (error) => error.status === 403)
    await assert.rejects(accountsApi.listStaff(), (error) => error.status === 503)
    assert.equal(getToken(), 'institutional-test-token')
  } finally {
    setToken(null)
  }
})

test('malformed institutional account responses fail instead of becoming empty or unchecked data', async () => {
  setToken('institutional-test-token')
  globalThis.fetch = async () => response({ success: true, data: [{ _id: 'not-an-object-id', name: 'Broken', email: 'broken@example.edu', role: 'admin', isActive: true }] })
  try {
    await assert.rejects(accountsApi.listStaff(), (error) => error.status === 502)
    globalThis.fetch = async () => response({ success: true, data: { _id: '507f1f77bcf86cd799439011', name: 'Broken', email: 'broken@example.edu', role: 'admin', isActive: true } }, 201)
    await assert.rejects(accountsApi.createStaff({ name: 'Broken', email: 'broken@example.edu', password: 'long secure test password', role: 'warden' }), (error) => error.status === 502)
    let calls = 0
    globalThis.fetch = async () => { calls += 1; return response({ success: true, data: [] }) }
    await assert.rejects(accountsApi.disableStaff('not-an-object-id'), (error) => error.status === 400)
    assert.equal(calls, 0)
  } finally {
    setToken(null)
  }
})

test('authentication rejects an unknown server role before installing or trusting a session', async () => {
  setToken(null)
  globalThis.fetch = async () => response({ token: 'never-store-this', user: { _id: 'u1', name: 'Unknown', email: 'u@example.edu', role: 'super_admin' } })
  await assert.rejects(authApi.login('u@example.edu', 'password'), /unsupported role/i)
  assert.equal(getToken(), null)
})
