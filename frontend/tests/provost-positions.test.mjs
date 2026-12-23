import assert from 'node:assert/strict'
import test from 'node:test'
import { accountsApi, INSTITUTIONAL_POSITIONS, setToken } from '../src/lib/api.ts'
import { canHaveInstitutionalPosition, canManageInstitutionalPositions, filterAccountsByPosition, institutionalAccountPayload, institutionalPositionLabel, validateInstitutionalAccountDraft } from '../src/lib/institutionalAccounts.ts'
import { navigationForRole, routeAccess } from '../src/lib/router.ts'

const draft = { name: 'Example', email: 'example@example.edu', password: 'long secure test password', role: 'warden' }
const id = '507f1f77bcf86cd799439011'
const account = { _id: id, name: 'Example', email: draft.email, role: 'warden', isActive: true }
const storage = new Map()
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
}

test('Provost navigation retains the admin-only account route', () => {
  assert.equal(navigationForRole('admin').find((item) => item.to === '/accounts')?.label, 'Provost')
  for (const role of ['warden', 'office_staff', 'security_staff', 'university_management', 'student', 'staff']) {
    assert.equal(routeAccess('/accounts', role), 'forbidden')
    assert.equal(canManageInstitutionalPositions(role), false)
    assert.equal(routeAccess('/profile', role), 'allowed')
  }
  assert.equal(canManageInstitutionalPositions('admin'), true)
})

test('position options validate separately from authorization roles', () => {
  assert.equal(INSTITUTIONAL_POSITIONS.length, 6)
  for (const institutionalPosition of INSTITUTIONAL_POSITIONS) {
    assert.equal(validateInstitutionalAccountDraft({ ...draft, institutionalPosition }), null)
    assert.equal(institutionalAccountPayload({ ...draft, institutionalPosition }).institutionalPosition, institutionalPosition)
  }
  assert.equal(canHaveInstitutionalPosition('admin'), true)
  assert.equal(canHaveInstitutionalPosition('warden'), true)
  for (const role of ['office_staff', 'security_staff', 'university_management']) {
    assert.match(validateInstitutionalAccountDraft({ ...draft, role, institutionalPosition: 'Provost' }), /position/i)
  }
  assert.match(validateInstitutionalAccountDraft({ ...draft, institutionalPosition: 'Unknown' }), /position/i)
})

test('filtering treats missing legacy positions as Unassigned', () => {
  const accounts = [account, { ...account, _id: 'other', institutionalPosition: 'Provost' }]
  assert.equal(institutionalPositionLabel(undefined), 'Unassigned')
  assert.deepEqual(filterAccountsByPosition(accounts, 'Unassigned'), [account])
  assert.equal(filterAccountsByPosition(accounts, 'Provost').length, 1)
  assert.equal(filterAccountsByPosition(accounts, 'all').length, 2)
})

test('position update and filters use the authorized backend contracts', async () => {
  const calls = []
  const originalFetch = globalThis.fetch
  setToken('test-token')
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response(JSON.stringify({ success: true, data: init?.method === 'PATCH' ? { ...account, institutionalPosition: null } : [account] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    await accountsApi.listStaff({ role: 'admin', institutionalPosition: 'Deputy Provost' })
    assert.match(calls[0].url, /role=admin&institutionalPosition=Deputy\+Provost/)
    await accountsApi.updatePosition(id, null)
    assert.match(calls[1].url, new RegExp('/staff/' + id + '/position$'))
    assert.equal(calls[1].init.method, 'PATCH')
    assert.deepEqual(JSON.parse(calls[1].init.body), { institutionalPosition: null })
    await assert.rejects(accountsApi.updatePosition('invalid', 'Provost'))
  } finally {
    globalThis.fetch = originalFetch
    setToken(null)
  }
})
