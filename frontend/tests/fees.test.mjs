import assert from 'node:assert/strict'
import test from 'node:test'
import { feeLiabilitiesApi, feeReceiptsApi, feeSettlementsApi, feeStructuresApi, setToken } from '../src/lib/api.ts'
import { canAssessFees, canManageFeeStructures, canRecordFeeSettlements, canReverseFeeSettlements, canViewFees, createSettlementIntentStore, formatPaisa, isValidFeeDateOnly, parsePkrAmountToPaisa } from '../src/lib/fees.ts'
import { navigationForRole, routeAccess } from '../src/lib/router.ts'

const STUDENT = '0123456789abcdef01234567'
const SESSION = '1123456789abcdef01234567'
const STRUCTURE = '2123456789abcdef01234567'
const LIABILITY = '3123456789abcdef01234567'
const receipt = (extra = {}) => ({ transactionId: 'TX-712', recordType: 'fee_settlement', student: { id: STUDENT, name: 'Test Student', registrationNumber: 'R-01' }, fee: { category: 'Admission Fee', description: 'Admission Fee Fall' }, academicSession: { id: SESSION, name: 'Fall 2027' }, amountPaisa: 12345, currency: 'PKR', method: 'Bank Transfer', date: '2027-01-01', receivedAt: '2027-01-01T10:00:00.000Z', status: 'Paid', bankReference: 'PRIVATE-BANK-REFERENCE', ...extra })
const liability = (extra = {}) => ({ _id: LIABILITY, studentId: STUDENT, academicSessionId: SESSION, feeStructureId: STRUCTURE, assessedAmountPaisa: 10000, settledAmountPaisa: 1250, outstandingAmountPaisa: 8750, overdueAmountPaisa: 8750, category: 'Hostel Accommodation Fee', description: 'Accommodation fee', currency: 'PKR', dueDate: '2027-01-01T00:00:00.000Z', assessedAt: '2026-12-10T10:00:00.000Z', ...extra })
const structure = (extra = {}) => ({ _id: STRUCTURE, academicSessionId: SESSION, name: 'Admission fee', category: 'Admission Fee', description: '', amountPaisa: 12345, currency: 'PKR', dueDate: '2027-01-01T00:00:00.000Z', isActive: true, createdAt: '2026-12-10T10:00:00.000Z', updatedAt: '2026-12-10T10:00:00.000Z', ...extra })
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('fee navigation, direct route and role permissions match the fee API policy', () => {
  for (const role of ['admin', 'office_staff', 'student']) { assert.equal(canViewFees(role), true); assert.equal(routeAccess('/fees', role), 'allowed'); assert.ok(navigationForRole(role).some((item) => item.to === '/fees')) }
  for (const role of ['warden', 'staff', 'security_staff', 'university_management', undefined]) { assert.equal(canViewFees(role), false); assert.equal(routeAccess('/fees', role), 'forbidden'); assert.ok(!navigationForRole(role).some((item) => item.to === '/fees')) }
  assert.equal(canManageFeeStructures('admin'), true); assert.equal(canManageFeeStructures('office_staff'), false)
  assert.equal(canAssessFees('admin'), true); assert.equal(canAssessFees('office_staff'), false)
  assert.equal(canRecordFeeSettlements('admin'), true); assert.equal(canRecordFeeSettlements('office_staff'), true); assert.equal(canRecordFeeSettlements('student'), false)
  assert.equal(canReverseFeeSettlements('admin'), true); assert.equal(canReverseFeeSettlements('office_staff'), false)
})

test('PKR entry and display preserve exact paisa without floating-point conversion', () => {
  assert.equal(parsePkrAmountToPaisa('25000'), 2500000)
  assert.equal(parsePkrAmountToPaisa('25000.05'), 2500005)
  assert.equal(parsePkrAmountToPaisa('0.01'), 1)
  for (const invalid of ['', '0', '1.001', '-1', '1e3', '1.2.3', '90071992547409.92']) assert.equal(parsePkrAmountToPaisa(invalid), null)
  assert.equal(formatPaisa(2500005), 'Rs. 25,000.05')
  assert.equal(formatPaisa(1), 'Rs. 0.01')
  assert.equal(isValidFeeDateOnly('2026-12-10'), true)
  assert.equal(isValidFeeDateOnly('2026-02-30'), false)
})

test('settlement idempotency key remains stable for an unchanged retry and rotates on changed details', () => {
  let count = 0
  const store = createSettlementIntentStore(() => `settlement-key-${++count}`)
  const intent = { liabilityId: LIABILITY, amount: '50.00', method: 'Cash' }
  assert.equal(store.keyFor(intent), 'settlement-key-1')
  assert.equal(store.keyFor(intent), 'settlement-key-1')
  assert.equal(store.keyFor({ ...intent, amount: '50.01' }), 'settlement-key-2')
  store.reset()
  assert.equal(store.keyFor({ ...intent, amount: '50.01' }), 'settlement-key-3')
})

test('fee APIs use actual paths, query filters, allowlisted bodies and idempotency header', async () => {
  const calls = []
  globalThis.localStorage = { getItem: () => 'fee-token', setItem() {}, removeItem() {} }
  setToken('fee-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const path = String(url)
    if (path.includes('/fees/structures?')) return response({ success: true, page: 1, limit: 25, total: 1, data: [structure()] })
    if (path.endsWith('/fees/structures') && init.method === 'POST') return response({ success: true, data: structure() }, 201)
    if (path.endsWith(`/fees/structures/${STRUCTURE}`)) return response({ success: true, data: structure({ isActive: false }) })
    if (path.includes('/fees/liabilities/me?')) return response({ success: true, page: 1, limit: 25, total: 1, data: [liability()] })
    if (path.includes('/fees/liabilities?')) return response({ success: true, page: 1, limit: 25, total: 1, data: [liability()] })
    if (path.endsWith('/fees/liabilities') && init.method === 'POST') return response({ success: true, data: liability() }, 201)
    if (path.endsWith(`/fees/liabilities/${LIABILITY}`)) return response({ success: true, data: liability() })
    if (path.endsWith(`/fees/liabilities/${LIABILITY}/settlements`)) return response({ success: true, replayed: false, data: receipt() }, 201)
    if (path.endsWith('/fees/receipts/me?page=1&limit=25') || path.endsWith('/fees/receipts?page=1&limit=25')) return response({ success: true, page: 1, limit: 25, total: 1, data: [receipt()] })
    if (path.endsWith('/fees/receipts/TX-712')) return response({ success: true, data: receipt() })
    if (path.endsWith('/fees/settlements/TX-712/reverse')) return response({ success: true, data: receipt({ status: 'Reversed' }) })
    throw new Error(`Unexpected request ${path}`)
  }
  try {
    assert.equal((await feeStructuresApi.list({ page: 1, limit: 25, academicSessionId: SESSION, isActive: true })).data[0].amountPaisa, 12345)
    assert.equal((await feeStructuresApi.create(SESSION, { name: 'Admission fee', category: 'Admission Fee', amount: '123.45', dueDate: '2027-01-01' }))._id, STRUCTURE)
    assert.equal((await feeStructuresApi.update(STRUCTURE, { isActive: false })).isActive, false)
    assert.equal((await feeLiabilitiesApi.list({ page: 1, limit: 25, studentId: STUDENT, academicSessionId: SESSION })).data[0].outstandingAmountPaisa, 8750)
    assert.equal((await feeLiabilitiesApi.listMine({ page: 1, limit: 25 })).data[0].studentId, STUDENT)
    assert.equal((await feeLiabilitiesApi.get(LIABILITY))._id, LIABILITY)
    assert.equal((await feeLiabilitiesApi.assess(STUDENT, STRUCTURE))._id, LIABILITY)
    const paid = await feeSettlementsApi.record(LIABILITY, { amount: '25.00', method: 'Bank Transfer', bankReference: 'bank-ref' }, 'stable-key-1234')
    assert.equal(paid.transactionId, 'TX-712')
    assert.equal('bankReference' in paid, false)
    assert.equal((await feeReceiptsApi.list({ page: 1, limit: 25 })).data.length, 1)
    assert.equal((await feeReceiptsApi.listMine({ page: 1, limit: 25 })).data.length, 1)
    assert.equal((await feeReceiptsApi.get('TX-712')).academicSession.name, 'Fall 2027')
    assert.equal((await feeSettlementsApi.reverse('TX-712', 'Duplicate settlement')).status, 'Reversed')
    const settlementCall = calls.find((call) => call.url.endsWith(`/fees/liabilities/${LIABILITY}/settlements`))
    assert.equal(settlementCall.init.headers['Idempotency-Key'], 'stable-key-1234')
    assert.deepEqual(JSON.parse(settlementCall.init.body), { amount: '25.00', method: 'Bank Transfer', bankReference: 'bank-ref' })
    assert.deepEqual(JSON.parse(calls.find((call) => call.init.method === 'POST' && call.url.endsWith('/fees/liabilities')).init.body), { studentId: STUDENT, feeStructureId: STRUCTURE })
    assert.deepEqual(JSON.parse(calls.find((call) => call.url.endsWith(`/fees/settlements/TX-712/reverse`)).init.body), { reason: 'Duplicate settlement' })
    assert.ok(calls.every((call) => call.init.headers.Authorization === 'Bearer fee-token'))
  } finally { setToken(null) }
})

test('fee API rejects invalid IDs, pagination, idempotency keys and blank reversals before fetch', async () => {
  let requests = 0
  globalThis.fetch = async () => { requests += 1; return response({}) }
  await assert.rejects(feeStructuresApi.list({ page: 0, limit: 25 }), (error) => error.status === 400)
  await assert.rejects(feeLiabilitiesApi.assess('bad-id', STRUCTURE), (error) => error.status === 400)
  await assert.rejects(feeSettlementsApi.record(LIABILITY, { amount: '2', method: 'Cash' }, 'short'), (error) => error.status === 400)
  await assert.rejects(feeSettlementsApi.reverse('TX-712', '  '), (error) => error.status === 400)
  await assert.rejects(feeReceiptsApi.get('not-a-transaction'), (error) => error.status === 400)
  assert.equal(requests, 0)
})

