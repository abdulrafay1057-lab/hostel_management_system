import assert from 'node:assert/strict'
import test from 'node:test'
import { allotmentsApi, bedsApi, checkInApi, hostelsApi, paymentsApi, roomsApi, studentsApi, getToken, setToken } from '../src/lib/api.ts'
import { canLoadStudentCollection, canManageHousingInventory, canOperateAllotments, canResolveLegacyAllotments, canViewHousingInventory, fallbackRouteForRole, routeAccess } from '../src/lib/router.ts'
import { activeAllotment, availableBedCandidates, paymentsForStudent, studentHousingState, verifiedBedLabel } from '../src/lib/housing.ts'

const storage = new Map()
globalThis.localStorage = {
  getItem(key) { return storage.get(key) ?? null },
  setItem(key, value) { storage.set(key, String(value)) },
  removeItem(key) { storage.delete(key) },
}

const response = (data, status = 200) => new Response(JSON.stringify({ success: true, data }), {
  status,
  headers: { 'Content-Type': 'application/json' },
})

test('housing API methods use canonical IDs, documented paths, and payloads', async () => {
  const calls = []
  setToken('housing-test-token')
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options })
    const path = String(url)
    if (path.endsWith('/hostels') && options.method === 'POST') return response({ _id: 'hostel-id', code: 'H02', name: 'North', address: '' }, 201)
    if (path.includes('/hostels/hostel-id') && options.method === 'PATCH') return response({ _id: 'hostel-id', code: 'H02', name: 'North Updated', status: 'Active' })
    if (path.includes('/hostels/hostel-id/archive')) return response({ _id: 'hostel-id', status: 'Archived' })
    if (path.includes('/rooms?hostelId=hostel-id')) return response([{ _id: 'room-id', hostelId: 'hostel-id', number: '204', type: 'Double', floor: 2, capacity: 2, occupied: 0, unavailable: 0, status: 'Available' }])
    if (path.endsWith('/rooms')) return response({ _id: 'room-id', hostelId: 'hostel-id', number: '204', type: 'Double', floor: 2, capacity: 2, occupied: 0, unavailable: 0, status: 'Available' }, 201)
    if (path.includes('/rooms/room-id') && options.method === 'PATCH') return response({ _id: 'room-id', hostelId: 'hostel-id', number: '205', type: 'Double', floor: 2, capacity: 2, occupied: 0, unavailable: 0, status: 'Available' })
    if (path.includes('/rooms/room-id/archive')) return response({ _id: 'room-id', status: 'Archived' })
    if (path.includes('/beds/rooms/room-id')) return response([{ _id: 'bed-id', roomId: 'room-id', label: 'A', state: 'Unverified' }])
    if (path.includes('/beds/bed-id/maintenance')) return response({ _id: 'bed-id', roomId: 'room-id', label: 'A', state: 'Maintenance' })
    if (path.endsWith('/allotments/me')) return response([])
    if (path.includes('/allotments/students/student-id')) return response([])
    if (path.endsWith('/allotments')) return response({ _id: 'allotment-id', studentId: 'student-id', status: 'active' }, 201)
    if (path.endsWith('/allotments/allotment-id/release')) return response({ _id: 'allotment-id', status: 'released' })
    if (path.endsWith('/allotments/allotment-id/transfer')) return response({ _id: 'allotment-id', status: 'active' })
    if (path.endsWith('/allotments/allotment-id/resolve-legacy')) return response({ _id: 'allotment-id', status: 'active' })
    if (path.endsWith('/checkin/in')) return response({ message: 'Checked in.' })
    if (path.endsWith('/students/student-id') && options.method === 'DELETE') return response({ message: 'Archived', data: { _id: 'student-id' } })
    return response([])
  }

  try {
    await hostelsApi.list()
    await hostelsApi.create({ code: 'H02', name: 'North', address: '' })
    await hostelsApi.update('hostel-id', { name: 'North Updated' })
    await hostelsApi.archive('hostel-id')
    await roomsApi.list({ hostelId: 'hostel-id' })
    await roomsApi.create({ hostelId: 'hostel-id', number: '204', type: 'Double', floor: 2, capacity: 2 })
    await roomsApi.update('room-id', { number: '205' })
    await roomsApi.archive('room-id')
    const inventory = await bedsApi.listForRoom('room-id')
    assert.deepEqual(inventory, { beds: [{ _id: 'bed-id', roomId: 'room-id', label: 'A', state: 'Unverified' }], unresolvedAssignments: 0, allocationBlockedByUnresolved: false })
    await bedsApi.setMaintenance('bed-id', 'Maintenance')
    await allotmentsApi.listMine()
    await allotmentsApi.listForStudent('student-id')
    await allotmentsApi.allocate({ studentId: 'student-id', roomId: 'room-id', bedId: 'bed-id' })
    await allotmentsApi.release('allotment-id', 'Released by authorized staff.')
    await allotmentsApi.transfer('allotment-id', { roomId: 'room-id', bedId: 'bed-id' })
    await allotmentsApi.resolveLegacy('allotment-id', 'bed-id')
    await checkInApi.checkIn({ studentId: 'student-id', date: '2026-12-06', idDocument: 'Passport', roomNumber: '204', bedId: 'bed-id', notes: '' })
    await studentsApi.archive('student-id')

    assert.equal(calls.length, 18)
    assert.ok(calls[4].url.endsWith('/rooms?hostelId=hostel-id'))
    assert.equal(JSON.parse(calls[5].options.body).hostelId, 'hostel-id')
    assert.equal(calls[6].url, 'http://localhost:5000/api/rooms/room-id')
    assert.equal(calls[7].url, 'http://localhost:5000/api/rooms/room-id/archive')
    assert.equal(calls[8].url, 'http://localhost:5000/api/beds/rooms/room-id')
    assert.deepEqual(JSON.parse(calls[9].options.body), { state: 'Maintenance' })
    assert.equal(calls[10].url, 'http://localhost:5000/api/allotments/me')
    assert.equal(calls[11].url, 'http://localhost:5000/api/allotments/students/student-id')
    assert.equal(calls[12].url, 'http://localhost:5000/api/allotments')
    assert.deepEqual(JSON.parse(calls[12].options.body), { studentId: 'student-id', roomId: 'room-id', bedId: 'bed-id' })
    assert.equal(calls[13].url, 'http://localhost:5000/api/allotments/allotment-id/release')
    assert.deepEqual(JSON.parse(calls[13].options.body), { reason: 'Released by authorized staff.' })
    assert.equal(calls[14].url, 'http://localhost:5000/api/allotments/allotment-id/transfer')
    assert.deepEqual(JSON.parse(calls[14].options.body), { roomId: 'room-id', bedId: 'bed-id' })
    assert.equal(calls[15].url, 'http://localhost:5000/api/allotments/allotment-id/resolve-legacy')
    assert.deepEqual(JSON.parse(calls[15].options.body), { bedId: 'bed-id' })
    assert.deepEqual(JSON.parse(calls[16].options.body), { studentId: 'student-id', date: '2026-12-06', idDocument: 'Passport', roomNumber: '204', bedId: 'bed-id', notes: '' })
    assert.equal(calls[17].options.method, 'DELETE')
    assert.ok(calls.every((call) => call.options.headers.Authorization === `Bearer ${getToken()}`))
  } finally {
    setToken(null)
  }
})

test('housing UI permissions match transitional roles and deny unsupported roles', () => {
  assert.equal(canManageHousingInventory('admin'), true)
  assert.equal(canManageHousingInventory('warden'), true)
  assert.equal(canManageHousingInventory('staff'), false)
  assert.equal(canManageHousingInventory('office_staff'), false)
  assert.equal(canManageHousingInventory('student'), false)
  assert.equal(canViewHousingInventory('staff'), true)
  assert.equal(canViewHousingInventory('office_staff'), true)
  assert.equal(canViewHousingInventory('student'), true)
  assert.equal(canViewHousingInventory('security_staff'), false)
  assert.equal(canViewHousingInventory('university_management'), false)
  assert.equal(canLoadStudentCollection('admin'), true)
  assert.equal(canLoadStudentCollection('warden'), true)
  assert.equal(canLoadStudentCollection('staff'), true)
  assert.equal(canLoadStudentCollection('office_staff'), true)
  assert.equal(canLoadStudentCollection('student'), false)
  assert.equal(canLoadStudentCollection('security_staff'), false)
  assert.equal(canOperateAllotments('admin'), true)
  assert.equal(canOperateAllotments('warden'), true)
    assert.equal(canOperateAllotments('staff'), true)
  assert.equal(canOperateAllotments('office_staff'), true)
  assert.equal(canResolveLegacyAllotments('admin'), true)
  assert.equal(canResolveLegacyAllotments('warden'), true)
  assert.equal(canResolveLegacyAllotments('office_staff'), false)
  assert.equal(canResolveLegacyAllotments('staff'), false)
  assert.equal(routeAccess('/students', 'office_staff'), 'allowed')
  assert.equal(routeAccess('/checkin', 'warden'), 'allowed')
  assert.equal(routeAccess('/students', 'warden'), 'allowed')
  assert.equal(routeAccess('/students', 'student'), 'forbidden')
  assert.equal(routeAccess('/students', 'staff'), 'allowed')
  assert.equal(routeAccess('/rooms', 'warden'), 'allowed')
  assert.equal(routeAccess('/rooms', 'office_staff'), 'allowed')
  assert.equal(routeAccess('/accounts', 'staff'), 'forbidden')
  assert.equal(routeAccess('/reports', 'office_staff'), 'forbidden')
  assert.equal(routeAccess('/activity', 'student'), 'forbidden')
  assert.equal(routeAccess('/rooms', 'security_staff'), 'forbidden')
  assert.equal(routeAccess('/rooms', 'university_management'), 'forbidden')
  assert.equal(fallbackRouteForRole('warden'), '/rooms')
  assert.equal(fallbackRouteForRole('office_staff'), '/rooms')
})

test('Student housing state distinguishes unassigned, unresolved, and verified records without inventing a Bed', () => {
  const unassigned = activeAllotment([{ _id: 'old', status: 'released', assignmentResolution: 'verified', studentId: 's1', student: null, room: null, bed: null }])
  assert.equal(unassigned, null)
  assert.equal(studentHousingState(unassigned), 'unassigned')
  assert.equal(verifiedBedLabel(unassigned), null)

  const unresolved = { _id: 'legacy', status: 'active', assignmentResolution: 'legacy-unresolved', studentId: 's1', student: null, room: { _id: 'r1', number: '204', hostelId: 'h1' }, bed: null }
  assert.equal(studentHousingState(unresolved), 'unresolved')
  assert.equal(verifiedBedLabel(unresolved), null)

  const verifiedMissingBed = { ...unresolved, assignmentResolution: 'verified' }
  assert.equal(studentHousingState(verifiedMissingBed), 'verified')
  assert.equal(verifiedBedLabel(verifiedMissingBed), null)
  const verified = { ...verifiedMissingBed, bed: { _id: 'b1', label: 'A', state: 'Occupied' } }
  assert.equal(verifiedBedLabel(verified), 'A')
})

test('Student allotment API uses the authenticated-user endpoint without a client-selected Student ID', async () => {
  const calls = []
  setToken('housing-test-token')
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options })
    return response([])
  }
  try {
    await allotmentsApi.listMine()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'http://localhost:5000/api/allotments/me')
    assert.equal(calls[0].options.method, undefined)
    assert.equal(calls[0].options.headers.Authorization, 'Bearer housing-test-token')
  } finally { setToken(null) }
})

test('Student allotment history retains linked Hostel names returned by the own-record API', async () => {
  setToken('housing-test-token')
  let accommodationEndDate = '2026-12-31T00:00:00.000Z'
  globalThis.fetch = async () => response([{
    _id: 'allotment-1', studentId: 'student-1', status: 'released', assignmentResolution: 'verified',
    ...(accommodationEndDate ? { accommodationEndDate } : {}),
    student: { _id: 'student-1', name: 'Current Student', registrationNumber: 'R-1' },
    hostel: { _id: 'hostel-1', name: 'Harbor Hostel', code: 'H01' },
    room: { _id: 'room-1', number: '204', hostelId: 'hostel-1' },
    bed: { _id: 'bed-1', label: 'A', state: 'Occupied' },
  }])
  try {
    const history = await allotmentsApi.listMine()
    assert.equal(history[0].hostel?.name, 'Harbor Hostel')
    assert.equal(history[0].room?.number, '204')
    assert.equal(history[0].accommodationEndDate, '2026-12-31T00:00:00.000Z')
    accommodationEndDate = ''
    const legacyHistory = await allotmentsApi.listMine()
    assert.equal('accommodationEndDate' in legacyHistory[0], false)
  } finally { setToken(null) }
})

test('allotment candidates exclude occupied and maintenance Beds', () => {
  const candidates = availableBedCandidates([
    { _id: 'a', roomId: 'r', label: 'A', state: 'Available' },
    { _id: 'b', roomId: 'r', label: 'B', state: 'Occupied' },
    { _id: 'c', roomId: 'r', label: 'C', state: 'Maintenance' },
    { _id: 'd', roomId: 'r', label: 'D', state: 'Unverified' },
  ])
  assert.deepEqual(candidates.map((bed) => bed._id), ['a'])
})

test('Student profile payment filtering requires the canonical Student link', () => {
  const records = paymentsForStudent([
    { id: 'TX-1', studentId: 'student-1', student: 'Current', reg: 'R1', description: 'Rent', amount: 10, date: '2026-01-01', status: 'Paid' },
    { id: 'TX-2', studentId: 'student-2', student: 'Other', reg: 'R2', description: 'Rent', amount: 20, date: '2026-01-01', status: 'Paid' },
    { id: 'TX-3', student: 'Legacy', reg: 'R3', description: 'Rent', amount: 30, date: '2026-01-01', status: 'Paid' },
  ], 'student-1')
  assert.deepEqual(records.map((payment) => payment.id), ['TX-1'])
})

test('payment API retains canonical Student references for profile history', async () => {
  setToken('housing-test-token')
  globalThis.fetch = async () => response([{ _id: 'payment-id', transactionId: 'TX-1', studentId: 'student-1', student: 'Student', reg: 'R1', description: 'Rent', amount: 100, date: '2026-12-01', status: 'Paid' }])
  try {
    const [payment] = await paymentsApi.list()
    assert.equal(payment.studentId, 'student-1')
    assert.equal(paymentsForStudent([payment], 'student-1').length, 1)
  } finally { setToken(null) }
})

test('unresolved Bed inventory metadata is preserved as an intentional allocation block', async () => {
  setToken('housing-test-token')
  globalThis.fetch = async () => new Response(JSON.stringify({ success: true, count: 2, unresolvedAssignments: 1, allocationBlockedByUnresolved: true, data: [
    { _id: 'b1', roomId: 'room-id', label: 'A', state: 'Unverified' },
    { _id: 'b2', roomId: 'room-id', label: 'B', state: 'Maintenance' },
  ] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  try {
    const inventory = await bedsApi.listForRoom('room-id')
    assert.equal(inventory.allocationBlockedByUnresolved, true)
    assert.equal(inventory.unresolvedAssignments, 1)
    assert.deepEqual(inventory.beds.map((bed) => bed.state), ['Unverified', 'Maintenance'])
    assert.deepEqual(availableBedCandidates(inventory.beds), [])
  } finally { setToken(null) }
})

test('allotment conflict responses retain backend restriction details', async () => {
  setToken('housing-test-token')
  globalThis.fetch = async () => new Response(JSON.stringify({ success: false, message: 'This Room has unresolved legacy assignments. Resolve them before assigning.' }), { status: 409, headers: { 'Content-Type': 'application/json' } })
  try {
    await assert.rejects(allotmentsApi.allocate({ studentId: 'student-id', roomId: 'room-id', bedId: 'bed-id' }), (error) => {
      assert.equal(error.status, 409)
      assert.match(error.message, /unresolved legacy assignments/)
      return true
    })
  } finally { setToken(null) }
})
