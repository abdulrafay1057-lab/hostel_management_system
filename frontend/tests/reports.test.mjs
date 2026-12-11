import assert from 'node:assert/strict'
import test from 'node:test'
import { reportsApi, setToken } from '../src/lib/api.ts'
import { canViewDetailedReports, canViewReports, summarizeOwnFeeLiabilities } from '../src/lib/reports.ts'
import { navigationForRole, routeAccess } from '../src/lib/router.ts'

const SESSION = '1123456789abcdef01234567'
const HOSTEL = '2123456789abcdef01234567'
const response = (value, status = 200, headers = { 'Content-Type': 'application/json' }) => new Response(typeof value === 'string' ? value : JSON.stringify(value), { status, headers })
const financial = {
  scope: 'canonical_fee_liabilities_and_fee_settlement_payments', currency: 'PKR',
  filters: { academicSessionId: SESSION, from: '2026-12-01', to: '2026-12-31' },
  definitions: { currentBalances: 'Current', periodActivity: 'Period', legacyPayments: 'Legacy' },
  current: { assessedAmountPaisa: 10000, grossCollectedPaisa: 3000, reversedAmountPaisa: 500, netCollectedPaisa: 2500, outstandingAmountPaisa: 7500, overdueAmountPaisa: 2000, collectionRatePercent: 25, liabilityCount: 1 },
  period: { grossCollectedPaisa: 1000, reversedAmountPaisa: 500, netActivityPaisa: 500, settlementCount: 1, reversalCount: 1 },
  legacyPayments: { count: 2, amountTotal: 2000, currency: 'unspecified legacy unit' },
  unassociated: { liabilitiesWithoutCanonicalSession: 0, settlementsWithoutCanonicalSession: 0, hostelFilterSupported: false },
  byCategory: [{ category: 'Other', liabilityCount: 1, assessedAmountPaisa: 10000, settledAmountPaisa: 2500, outstandingAmountPaisa: 7500 }],
}
const operational = {
  filters: { academicSessionId: SESSION, hostelId: HOSTEL, from: '2026-12-01', to: '2026-12-31' },
  inventory: { rooms: 2, capacity: 6, occupiedAssignments: 2, verifiedAssignments: 1, unresolvedAssignments: 1, maintenanceBeds: 1, freeRoomCapacity: 3, totalNamedBeds: 6, occupiedVerifiedBeds: 1, availableNamedBeds: 3, allocatableNamedBeds: 2, bedsWithheldForUnresolvedOccupancy: 1, capacityInconsistencies: 0, roomsWithBedInventoryMismatch: 0 },
  students: { nonArchivedInstitutionalTotal: 3, assignedToActiveAllotment: 2, withoutActiveAllotment: 1, sessionFilterApplied: false },
  workflows: Object.fromEntries(['applications', 'renewals', 'transfers', 'maintenance'].map((key) => [key, { byStatus: { Pending: 1 }, sessionFilterApplied: key === 'applications' || key === 'renewals', hostelFilterApplied: false }])),
  unassociated: { applicationsWithoutCanonicalSession: 1, renewalsWithoutCanonicalSession: 0, activeAllotmentsWithoutCanonicalSession: 0, historicalAllotmentsWithoutStoredHostelReference: 2 },
  limitations: ['Transfer and maintenance records have no session attribution.'],
  hostels: [{ hostel: { id: HOSTEL, code: 'H01', name: 'Harbor Hostel', status: 'Active' }, rooms: 2, totalCapacity: 6, occupiedAssignments: 2, verifiedAssignments: 1, unresolvedAssignments: 1, maintenanceBeds: 1, freeRoomCapacity: 3, totalNamedBeds: 6, occupiedVerifiedBeds: 1, availableNamedBeds: 3, allocatableNamedBeds: 2, bedsWithheldForUnresolvedOccupancy: 1, capacityInconsistency: false, bedInventoryMismatch: false }],
}

test('Reports is available only to Admin and aggregate-only University Management', () => {
  for (const role of ['admin', 'university_management']) {
    assert.equal(canViewReports(role), true)
    assert.equal(routeAccess('/reports', role), 'allowed')
    assert.ok(navigationForRole(role).some((item) => item.to === '/reports'))
  }
  assert.equal(canViewDetailedReports('admin'), true)
  assert.equal(canViewDetailedReports('university_management'), false)
  for (const role of ['warden', 'office_staff', 'staff', 'student', 'security_staff', undefined]) {
    assert.equal(canViewReports(role), false)
    assert.equal(routeAccess('/reports', role), 'forbidden')
    assert.ok(!navigationForRole(role).some((item) => item.to === '/reports'))
  }
})

test('Student dashboard fee summary aggregates only the supplied own-liability records in paisa', () => {
  const result = summarizeOwnFeeLiabilities([
    { assessedAmountPaisa: 10005, settledAmountPaisa: 500, outstandingAmountPaisa: 9505, overdueAmountPaisa: 5000 },
    { assessedAmountPaisa: 2500, settledAmountPaisa: 2500, outstandingAmountPaisa: 0, overdueAmountPaisa: 0 },
  ])
  assert.deepEqual(result, { liabilityCount: 2, assessedAmountPaisa: 12505, settledAmountPaisa: 3000, outstandingAmountPaisa: 9505, overdueAmountPaisa: 5000 })
  assert.deepEqual(summarizeOwnFeeLiabilities([]), { liabilityCount: 0, assessedAmountPaisa: 0, settledAmountPaisa: 0, outstandingAmountPaisa: 0, overdueAmountPaisa: 0 })
  assert.throws(() => summarizeOwnFeeLiabilities([{ assessedAmountPaisa: Number.MAX_SAFE_INTEGER, settledAmountPaisa: 0, outstandingAmountPaisa: 0, overdueAmountPaisa: 0 }, { assessedAmountPaisa: 1, settledAmountPaisa: 0, outstandingAmountPaisa: 0, overdueAmountPaisa: 0 }]), RangeError)
})

test('report API uses authorized endpoints, date/session/Hostel filters and bounded detail pagination', async () => {
  const calls = []
  globalThis.localStorage = { getItem: () => 'report-token', setItem() {}, removeItem() {} }
  setToken('report-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (String(url).includes('/reports/financial/details')) return response({ success: true, data: [], page: 1, limit: 50, total: 0 })
    if (String(url).includes('/reports/operational/details')) return response({ success: true, data: [], page: 1, limit: 50, total: 0 })
    if (String(url).includes('/reports/financial?')) return response({ success: true, data: financial })
    return response({ success: true, data: operational })
  }
  const f = await reportsApi.financial({ academicSessionId: SESSION, from: '2026-12-01', to: '2026-12-31' })
  const o = await reportsApi.operational({ academicSessionId: SESSION, hostelId: HOSTEL, from: '2026-12-01', to: '2026-12-31' })
  await reportsApi.financialDetails({ page: 1, limit: 50, academicSessionId: SESSION, from: '2026-12-01', to: '2026-12-31' })
  await reportsApi.operationalDetails({ page: 1, limit: 50, hostelId: HOSTEL })
  assert.equal(f.current.netCollectedPaisa, 2500)
  assert.equal(f.legacyPayments.currency, 'unspecified legacy unit')
  assert.equal(o.inventory.allocatableNamedBeds, 2)
  assert.equal(o.hostels[0].hostel.name, 'Harbor Hostel')
  assert.ok(calls.every(({ init }) => init.headers.Authorization === 'Bearer report-token'))
  assert.match(calls[0].url, /academicSessionId=.*from=2026-12-01.*to=2026-12-31/)
  assert.match(calls[1].url, /academicSessionId=.*hostelId=.*from=2026-12-01.*to=2026-12-31/)
  assert.match(calls[2].url, /reports\/financial\/details\?.*page=1.*limit=50/)
  assert.match(calls[3].url, /reports\/operational\/details\?.*hostelId=.*page=1.*limit=50/)
})

test('report API rejects malformed filters, unsafe page sizes and malformed aggregate responses', async () => {
  await assert.rejects(reportsApi.financial({ from: '2026-02-30' }), { status: 400 })
  await assert.rejects(reportsApi.operational({ from: '2026-12-31', to: '2026-12-01' }), { status: 400 })
  await assert.rejects(reportsApi.operationalDetails({ page: 1, limit: 101 }), { status: 400 })
  globalThis.localStorage = { getItem: () => 'report-token', setItem() {}, removeItem() {} }
  setToken('report-token')
  globalThis.fetch = async () => response({ success: true, data: { ...financial, current: { ...financial.current, netCollectedPaisa: 'private/untrusted' } } })
  await assert.rejects(reportsApi.financial(), { status: 502 })
})

test('CSV exports use bounded authorized export endpoint and require CSV content type', async () => {
  const calls = []
  globalThis.localStorage = { getItem: () => 'report-token', setItem() {}, removeItem() {} }
  setToken('report-token')
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return response('section,metric,value\r\ncurrent,assessed,0', 200, { 'Content-Type': 'text/csv; charset=utf-8' })
  }
  const blob = await reportsApi.exportCsv('financial', { academicSessionId: SESSION, from: '2026-12-01' })
  assert.match(await blob.text(), /^section,metric/)
  assert.match(calls[0].url, /reports\/export\?.*academicSessionId=.*from=2026-12-01.*type=financial/)
  assert.equal(calls[0].init.headers.Authorization, 'Bearer report-token')
  globalThis.fetch = async () => response('not csv', 200, { 'Content-Type': 'text/plain' })
  await assert.rejects(reportsApi.exportCsv('operational'), { status: 502 })
})
