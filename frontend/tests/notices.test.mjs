import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { noticesApi, setToken } from '../src/lib/api.ts'
import { navigationForRole, routeAccess } from '../src/lib/router.ts'
import { countdown, karachiDateTimeInput, karachiInputToUtc, formatKarachiTime } from '../src/lib/countdown.ts'

const storage = new Map()
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) }

test('Karachi time entry round trips UTC including seconds and rejects invalid dates', () => {
  assert.equal(karachiInputToUtc('2027-01-01T02:03:04'), '2026-12-31T21:03:04.000Z')
  assert.equal(karachiDateTimeInput('2026-12-31T21:03:04Z'), '2027-01-01T02:03:04')
  assert.equal(karachiInputToUtc('2027-02-30T12:00'), null)
  assert.equal(karachiDateTimeInput(null), '')
  assert.ok(formatKarachiTime('2026-12-31T21:03:04Z'))
})

test('notice countdown handles exact expiry and urgency boundaries', () => {
  const now = Date.parse('2027-01-01T00:00:00Z')
  const at = (offset) => new Date(now + offset).toISOString()
  assert.deepEqual(countdown(at(0), now), { label: 'Expired', tone: 'red', expired: true })
  assert.equal(countdown(at(90061000), now).label, '1d 1h 1m 1s')
  assert.equal(countdown(at(86400000), now).tone, 'amber')
  assert.equal(countdown(at(21600000), now).tone, 'red')
  assert.equal(countdown('invalid', now), null)
})

test('notice navigation and direct route access include all authenticated roles', () => {
  for (const role of ['admin','warden','office_staff','staff','student','security_staff','university_management']) {
    assert.equal(routeAccess('/notices', role), 'allowed')
    assert.ok(navigationForRole(role).some((entry) => entry.to === '/notices'))
  }
  assert.equal(routeAccess('/notices', undefined), 'forbidden')
})

test('notice API uses public audience list and exact management lifecycle contracts', async () => {
  const requests = []
  const originalFetch = globalThis.fetch
  setToken('notice-token')
  globalThis.fetch = async (url, options = {}) => {
    requests.push([String(url), options])
    const notice = { _id: '0123456789abcdef01234567', title: 'Exam', body: 'Schedule', category: 'Academic', priority: 'Important', audienceType: 'all', audienceRoles: [], status: 'Draft', publishedAt: null, expiresAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    return new Response(JSON.stringify({ success: true, page: 1, limit: 20, total: 1, data: [notice] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    await noticesApi.list(1, 20)
    await noticesApi.manage(1, 25, 'Draft')
    assert.match(requests[0][0], /\/notices\?page=1&limit=20$/)
    assert.match(requests[1][0], /\/notices\/manage\?page=1&limit=25&status=Draft$/)
    assert.equal(requests.every(([, options]) => options.headers.Authorization === 'Bearer notice-token'), true)
  } finally { globalThis.fetch = originalFetch; setToken(null) }
})

test('Notice page uses plain text rendering and provides audience, expiry, and lifecycle controls', async () => {
  const source = await readFile(new URL('../src/pages/Notices.tsx', import.meta.url), 'utf8')
  const dashboard = await readFile(new URL('../src/pages/Dashboard.tsx', import.meta.url), 'utf8')
  assert.match(source, /whitespace-pre-wrap text-sm text-ink/)
  assert.match(source, /Selected roles/)
  assert.match(source, /Expiry date and time/)
  assert.match(source, /noticesApi\[action\]/)
  assert.match(source, /noticesApi\[action\]/)
  assert.match(dashboard, /Recent notices/)
})
