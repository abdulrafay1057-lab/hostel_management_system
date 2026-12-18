import assert from 'node:assert/strict'
import test from 'node:test'
import { setToken } from '../src/lib/api.ts'
import { navigationForRole, routeAccess } from '../src/lib/router.ts'
import { canManageServices, canViewServices, createServiceActionGate, hostelServicesApi, matchesService,
  requestActions, servicePriceLabel, serviceRequestsApi, validServiceText } from '../src/lib/hostel-services.ts'

const storage = new Map()
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
}
const id = '0123456789abcdef01234567'
const now = '2026-12-18T12:00:00.000Z'
const service = { _id: id, hostelId: id, name: 'Laundry', category: 'Laundry', description: 'Clothes washing',
  opensAt: '08:00', closesAt: '18:00', availability: 'Available', pricePaisa: 2500000, currency: 'PKR', createdAt: now, updatedAt: now }
const request = { _id: id, studentId: id, serviceId: id, description: 'Wash clothes', status: 'Pending',
  requestedAt: now, statusHistory: [{ status: 'Pending', actorId: id, at: now }], createdAt: now, updatedAt: now }
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('navigation, direct routes and lifecycle actions respect roles', () => {
  for (const role of ['admin', 'warden', 'student', 'office_staff', 'staff', 'security_staff', 'university_management']) {
    const allowed = ['admin', 'warden', 'student'].includes(role)
    assert.equal(canViewServices(role), allowed)
    assert.equal(routeAccess('/hostel-services', role), allowed ? 'allowed' : 'forbidden')
    assert.equal(navigationForRole(role).some(n => n.to === '/hostel-services'), allowed)
    assert.equal(canManageServices(role), ['admin', 'warden'].includes(role))
  }
  assert.deepEqual(requestActions('student', 'Pending'), ['cancel'])
  assert.deepEqual(requestActions('student', 'Approved'), [])
  assert.deepEqual(requestActions('warden', 'Pending'), ['approve', 'reject'])
  assert.deepEqual(requestActions('admin', 'Approved'), ['start'])
  assert.deepEqual(requestActions('admin', 'In Progress'), ['complete'])
  assert.deepEqual(requestActions('admin', 'Completed'), [])
  assert.deepEqual(requestActions('office_staff', 'Pending'), [])
})

test('search, plain text, informational PKR and duplicate-action validation', () => {
  assert.equal(matchesService(service, 'WASH', 'Laundry'), true)
  assert.equal(matchesService(service, '', 'Mess'), false)
  assert.equal(servicePriceLabel(2500000), 'Rs. 25,000.00')
  assert.equal(servicePriceLabel(null), 'Not listed')
  assert.equal(validServiceText('<script>bad</script>', 100), false)
  assert.equal(validServiceText(' '.repeat(4), 100), false)
  const gate = createServiceActionGate()
  assert.equal(gate.acquire(), true)
  assert.equal(gate.acquire(), false)
  gate.release()
  assert.equal(gate.acquire(), true)
})

test('authenticated API calls use the catalogue and request contracts', async () => {
  const calls = []
  setToken('test-token')
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      return response({ success: true, data: String(url).includes('/hostel-services') ? service : request })
    }
    return response({ success: true, data: String(url).includes('/hostel-services') ? [service] : [request], page: 1, limit: 25, total: 1 })
  }
  assert.equal((await hostelServicesApi.list({ hostelId: id })).data[0].name, 'Laundry')
  assert.equal((await serviceRequestsApi.list({ status: 'Pending', page: 1 })).total, 1)
  await serviceRequestsApi.submit(id, ' Wash clothes ')
  await serviceRequestsApi.act(id, 'reject', ' Not available ')
  await hostelServicesApi.edit(id, { availability: 'Unavailable' })
  assert.match(calls[0].url, /\/hostel-services\?hostelId=/)
  assert.match(calls[1].url, /\/service-requests\?status=Pending&page=1/)
  assert.deepEqual(JSON.parse(calls[2].init.body), { serviceId: id, description: 'Wash clothes' })
  assert.deepEqual(JSON.parse(calls[3].init.body), { reason: 'Not available' })
  assert.equal(calls[4].init.method, 'PATCH')
  assert.equal(new Headers(calls[2].init.headers).get('Authorization'), 'Bearer test-token')
  await assert.rejects(serviceRequestsApi.act(id, 'reject', ' '))
  await assert.rejects(serviceRequestsApi.submit(id, '<b>bad</b>'))
  assert.equal(calls.length, 5)
})

test('invalid server responses and conflicts surface as errors', async () => {
  globalThis.fetch = async () => response({ success: true, data: [{ ...request, status: 'Unknown' }], page: 1, limit: 25, total: 1 })
  await assert.rejects(serviceRequestsApi.list(), /invalid/)
  globalThis.fetch = async () => response({ success: false, message: 'An active request already exists.' }, 409)
  await assert.rejects(serviceRequestsApi.submit(id, 'Laundry'), error => error.status === 409)
})
