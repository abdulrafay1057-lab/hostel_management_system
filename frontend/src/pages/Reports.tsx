import { useCallback, useEffect, useState } from 'react'
import { academicSessionsApi, reportsApi, type AcademicSession, type FinancialReport, type FinancialReportDetail, type OperationalReport, type OperationalReportDetail, type ReportFilters } from '../lib/api'
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner, StatCard, Table, Td, Th } from '../components/ui'
import { useAuth } from '../lib/auth-context'
import { canViewDetailedReports, canViewReports } from '../lib/reports'
import { formatPaisa } from '../lib/fees'
import { fmtDate } from '../lib/sample'

const PAGE_SIZE = 50
const EMPTY_FILTERS: ReportFilters = {}

function Pager({ page, limit, total, loading, onPage }: { page: number; limit: number; total: number; loading: boolean; onPage: (page: number) => void }) {
  if (total <= limit) return null
  return <div className="flex items-center justify-between border-t border-line p-4 text-sm"><Button size="sm" variant="secondary" disabled={loading || page <= 1} onClick={() => onPage(page - 1)}>Previous</Button><span>Page {page} of {Math.ceil(total / limit)}</span><Button size="sm" variant="secondary" disabled={loading || page * limit >= total} onClick={() => onPage(page + 1)}>Next</Button></div>
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function statusRows(value: Record<string, number>) {
  return Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
}

export default function Reports() {
  const { user } = useAuth()
  const admin = user?.role === 'admin'
  const aggregateViewer = user?.role === 'university_management'
  const canDetail = canViewDetailedReports(user?.role)
  const [sessions, setSessions] = useState<AcademicSession[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(true)
  const [sessionsError, setSessionsError] = useState('')
  const [draft, setDraft] = useState({ academicSessionId: '', hostelId: '', from: '', to: '' })
  const [applied, setApplied] = useState<ReportFilters>(EMPTY_FILTERS)
  const [financial, setFinancial] = useState<FinancialReport | null>(null)
  const [operational, setOperational] = useState<OperationalReport | null>(null)
  const [hostelOptions, setHostelOptions] = useState<NonNullable<OperationalReport['hostels']>>([])
  const [loading, setLoading] = useState(true)
  const [reportError, setReportError] = useState('')
  const [detailMode, setDetailMode] = useState<'financial' | 'operational' | null>(null)
  const [financialDetails, setFinancialDetails] = useState<FinancialReportDetail[]>([])
  const [operationalDetails, setOperationalDetails] = useState<OperationalReportDetail[]>([])
  const [financialTotal, setFinancialTotal] = useState(0)
  const [operationalTotal, setOperationalTotal] = useState(0)
  const [financialPage, setFinancialPage] = useState(1)
  const [operationalPage, setOperationalPage] = useState(1)
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [detailsError, setDetailsError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true); setSessionsError('')
    try { setSessions(admin ? await academicSessionsApi.list() : [await academicSessionsApi.current()]) }
    catch (error) { setSessions([]); setSessionsError(error instanceof Error ? error.message : 'Academic sessions could not be loaded.') }
    finally { setSessionsLoading(false) }
  }, [admin])
  useEffect(() => { if (canViewReports(user?.role)) void loadSessions() }, [loadSessions, user?.role])

  const loadReports = useCallback(async (filters: ReportFilters) => {
    if (!canViewReports(user?.role)) return
    setLoading(true); setReportError('')
    // Financial reports cannot be filtered by Hostel because historic liabilities have no saved Hostel association.
    const financialFilters = { academicSessionId: filters.academicSessionId, from: filters.from, to: filters.to }
    const [financialResult, operationalResult] = await Promise.allSettled([
      reportsApi.financial(financialFilters), reportsApi.operational(filters),
    ])
    const failures: string[] = []
    if (financialResult.status === 'fulfilled') setFinancial(financialResult.value)
    else { setFinancial(null); failures.push(`Financial report: ${financialResult.reason instanceof Error ? financialResult.reason.message : 'Request failed.'}`) }
    if (operationalResult.status === 'fulfilled') {
      setOperational(operationalResult.value)
      if (!filters.hostelId && operationalResult.value.hostels) setHostelOptions(operationalResult.value.hostels)
    }
    else { setOperational(null); failures.push(`Operational report: ${operationalResult.reason instanceof Error ? operationalResult.reason.message : 'Request failed.'}`) }
    setReportError(failures.join(' ')); setLoading(false)
  }, [user?.role])
  useEffect(() => { void loadReports(applied) }, [applied, loadReports])

  const loadFinancialDetails = useCallback(async (page: number) => {
    if (!canDetail) return
    setDetailsLoading(true); setDetailsError('')
    try {
      const result = await reportsApi.financialDetails({ page, limit: PAGE_SIZE, academicSessionId: applied.academicSessionId, from: applied.from, to: applied.to })
      setFinancialDetails(result.data); setFinancialTotal(result.total)
    } catch (error) { setFinancialDetails([]); setDetailsError(error instanceof Error ? error.message : 'Financial details could not be loaded.') }
    finally { setDetailsLoading(false) }
  }, [applied.academicSessionId, applied.from, applied.to, canDetail])
  const loadOperationalDetails = useCallback(async (page: number) => {
    if (!canDetail) return
    setDetailsLoading(true); setDetailsError('')
    try {
      const result = await reportsApi.operationalDetails({ page, limit: PAGE_SIZE, hostelId: applied.hostelId })
      setOperationalDetails(result.data); setOperationalTotal(result.total)
    } catch (error) { setOperationalDetails([]); setDetailsError(error instanceof Error ? error.message : 'Room details could not be loaded.') }
    finally { setDetailsLoading(false) }
  }, [applied.hostelId, canDetail])
  useEffect(() => { if (detailMode === 'financial') void loadFinancialDetails(financialPage) }, [detailMode, financialPage, loadFinancialDetails])
  useEffect(() => { if (detailMode === 'operational') void loadOperationalDetails(operationalPage) }, [detailMode, operationalPage, loadOperationalDetails])

  const applyFilters = () => {
    const next: ReportFilters = {
      ...(draft.academicSessionId ? { academicSessionId: draft.academicSessionId } : {}),
      ...(draft.hostelId ? { hostelId: draft.hostelId } : {}),
      ...(draft.from ? { from: draft.from } : {}), ...(draft.to ? { to: draft.to } : {}),
    }
    setFinancialPage(1); setOperationalPage(1); setApplied(next)
  }
  const resetFilters = () => { setDraft({ academicSessionId: '', hostelId: '', from: '', to: '' }); setFinancialPage(1); setOperationalPage(1); setApplied(EMPTY_FILTERS) }
  const exportReport = async (type: 'financial' | 'operational') => {
    setExporting(true); setExportError('')
    try { downloadBlob(await reportsApi.exportCsv(type, type === 'financial' ? { academicSessionId: applied.academicSessionId, from: applied.from, to: applied.to } : applied), `qau-hms-${type}-report.csv`) }
    catch (error) { setExportError(error instanceof Error ? error.message : 'CSV export could not be completed.') }
    finally { setExporting(false) }
  }

  if (!canViewReports(user?.role)) return <Alert tone="error" title="Access denied">Reports are available only to Admin and University Management.</Alert>

  return <div className="space-y-6">
    <PageHeader title="Reports & exports" description={admin ? 'Authoritative financial and operational reports with bounded, authorized detail views.' : 'Aggregate institutional reports. Record-level details are restricted to Admin.'} actions={<div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={exporting || loading} onClick={() => void exportReport('financial')}>{exporting ? 'Preparing…' : 'Export financial CSV'}</Button><Button variant="secondary" disabled={exporting || loading} onClick={() => void exportReport('operational')}>Export operational CSV</Button></div>} />
    {reportError && <Alert tone="error" title="Some report data could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadReports(applied)}>Retry</Button>}>{reportError}</Alert>}
    {exportError && <Alert tone="error" onClose={() => setExportError('')}>{exportError}</Alert>}
    {sessionsError && <Alert tone="warning" title="Session filters are unavailable" action={<Button size="sm" variant="secondary" onClick={() => void loadSessions()}>Retry</Button>}>{sessionsError} Reports without a session filter remain available.</Alert>}
    <Card title="Report filters" action={<div className="flex gap-2"><Button size="sm" variant="secondary" onClick={resetFilters}>Clear</Button><Button size="sm" onClick={applyFilters}>Apply filters</Button></div>}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Field label="Academic session">{(props) => <Select {...props} value={draft.academicSessionId} disabled={sessionsLoading || sessions.length === 0} onChange={(event) => setDraft((value) => ({ ...value, academicSessionId: event.target.value }))}><option value="">All sessions</option>{sessions.map((session) => <option key={session._id} value={session._id}>{session.name} · {session.status}</option>)}</Select>}</Field>
        {admin && <Field label="Hostel (operational reports)">{(props) => <Select {...props} value={draft.hostelId} onChange={(event) => setDraft((value) => ({ ...value, hostelId: event.target.value }))}><option value="">All Hostels</option>{hostelOptions.map((item) => <option key={item.hostel.id} value={item.hostel.id}>{item.hostel.name} ({item.hostel.code})</option>)}</Select>}</Field>}
        <Field label="From date (campus calendar)">{(props) => <Input {...props} type="date" value={draft.from} onChange={(event) => setDraft((value) => ({ ...value, from: event.target.value }))} />}</Field>
        <Field label="To date (campus calendar)">{(props) => <Input {...props} type="date" value={draft.to} onChange={(event) => setDraft((value) => ({ ...value, to: event.target.value }))} />}</Field>
      </div>
      {aggregateViewer && <p className="mt-3 text-xs text-muted">University Management can filter by the current Active academic session exposed by the reader API. Historical session choices are not exposed to this role.</p>}
      {draft.hostelId && <p className="mt-3 text-xs text-muted">Hostel filtering applies to current operational inventory and application preferred-Hostel counts only. It is not applied to financial totals or to workflow records without stored Hostel attribution.</p>}
    </Card>

    {loading ? <div className="py-8"><Spinner label="Loading authoritative reports" /></div> : <>
      {!financial && !operational && !reportError && <EmptyState icon="info" title="No report data">There is no report data to display for the selected filters.</EmptyState>}
      {financial && <>
        <Card title="Managed fee ledger" action={<Badge tone="blue">PKR · canonical liabilities</Badge>}>
          <p className="mb-4 text-sm text-muted">Current balances remain current-state values. The optional date range filters period receipts and reversals, not today’s outstanding or overdue balances.</p>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Assessed" value={formatPaisa(financial.current.assessedAmountPaisa)} hint={`${financial.current.liabilityCount} liabilities`} icon="card" />
            <StatCard label="Gross collected" value={formatPaisa(financial.current.grossCollectedPaisa)} hint="All-time managed settlements" icon="card" />
            <StatCard label="Reversed" value={formatPaisa(financial.current.reversedAmountPaisa)} hint="Accounting reversals" icon="card" />
            <StatCard label="Net collected" value={formatPaisa(financial.current.netCollectedPaisa)} hint={`${financial.current.collectionRatePercent.toFixed(2)}% collection rate`} icon="card" tone="blue" />
            <StatCard label="Outstanding" value={formatPaisa(financial.current.outstandingAmountPaisa)} hint="Current liability balances" icon="card" />
            <StatCard label="Overdue" value={formatPaisa(financial.current.overdueAmountPaisa)} hint="Current unpaid balances past due" icon="alert" tone="red" />
            <StatCard label="Period net activity" value={formatPaisa(financial.period.netActivityPaisa)} hint={`${financial.period.settlementCount} settlements · ${financial.period.reversalCount} reversals in selected dates`} icon="card" />
            <StatCard label="Legacy payment count" value={String(financial.legacyPayments.count)} hint={`Stored numeric total ${financial.legacyPayments.amountTotal}; ${financial.legacyPayments.currency}. Kept outside PKR ledger totals.`} icon="card" />
          </div>
          {(financial.unassociated.liabilitiesWithoutCanonicalSession > 0 || financial.unassociated.settlementsWithoutCanonicalSession > 0) && <div className="mt-4"><Alert tone="warning" title="Historical session attribution is incomplete">{financial.unassociated.liabilitiesWithoutCanonicalSession} liabilities and {financial.unassociated.settlementsWithoutCanonicalSession} settlements have no canonical session reference. Their session is not inferred.</Alert></div>}
          {financial.definitions.periodActivity && <p className="mt-3 text-xs text-muted">{financial.definitions.periodActivity}</p>}
          {financial.definitions.legacyPayments && <p className="mt-1 text-xs text-muted">{financial.definitions.legacyPayments}</p>}
          {admin && financial.byCategory && <div className="mt-5"><h3 className="mb-2 font-semibold">By fee category</h3>{financial.byCategory.length ? <Table label="Financial totals by category"><thead><tr><Th>Category</Th><Th>Liabilities</Th><Th>Assessed</Th><Th>Settled</Th><Th>Outstanding</Th></tr></thead><tbody>{financial.byCategory.map((item) => <tr key={item.category}><Td>{item.category}</Td><Td>{item.liabilityCount}</Td><Td>{formatPaisa(item.assessedAmountPaisa)}</Td><Td>{formatPaisa(item.settledAmountPaisa)}</Td><Td>{formatPaisa(item.outstandingAmountPaisa)}</Td></tr>)}</tbody></Table> : <p className="text-sm text-muted">No assessed fee liabilities match the filters.</p>}</div>}
        </Card>
        {admin && <Card title="Liability details" action={<Button size="sm" variant="secondary" onClick={() => { setDetailMode(detailMode === 'financial' ? null : 'financial'); setFinancialPage(1) }}>{detailMode === 'financial' ? 'Hide details' : 'Show details'}</Button>}>
          {detailMode === 'financial' && (detailsLoading ? <Spinner label="Loading liability details" /> : detailsError ? <Alert tone="error" action={<Button size="sm" variant="secondary" onClick={() => void loadFinancialDetails(financialPage)}>Retry</Button>}>{detailsError}</Alert> : !financialDetails.length ? <EmptyState icon="card" title="No liability details">No fee liabilities match the selected filters.</EmptyState> : <><Table label="Paginated fee liability details"><thead><tr><Th>Student</Th><Th>Session</Th><Th>Fee</Th><Th>Assessed</Th><Th>Settled</Th><Th>Outstanding</Th><Th>Due</Th></tr></thead><tbody>{financialDetails.map((item) => <tr key={item._id}><Td>{item.student.name ?? 'Student unavailable'}<span className="block text-xs text-muted">{item.student.registrationNumber ?? ''}</span></Td><Td>{item.academicSession ?? 'Historical session (label unavailable)'}</Td><Td>{item.description}<span className="block text-xs text-muted">{item.category}</span></Td><Td>{formatPaisa(item.assessedAmountPaisa)}</Td><Td>{formatPaisa(item.settledAmountPaisa)}</Td><Td>{formatPaisa(item.outstandingAmountPaisa)}</Td><Td>{fmtDate(item.dueDate.slice(0, 10))}</Td></tr>)}</tbody></Table><Pager page={financialPage} limit={PAGE_SIZE} total={financialTotal} loading={detailsLoading} onPage={setFinancialPage} /></>)}
        </Card>}
      </>}

      {operational && <>
        <Card title="Current housing and operational summary" action={admin && <Badge tone="blue">Current inventory</Badge>}>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Rooms" value={String(operational.inventory.rooms)} hint={`${operational.inventory.capacity} total capacity`} icon="bed" />
            <StatCard label="Occupied assignments" value={String(operational.inventory.occupiedAssignments)} hint={`${operational.inventory.verifiedAssignments} verified · ${operational.inventory.unresolvedAssignments} unresolved`} icon="users" />
            <StatCard label="Available named Beds" value={String(operational.inventory.availableNamedBeds)} hint={`${operational.inventory.allocatableNamedBeds} currently allocatable`} icon="bed" />
            <StatCard label="Maintenance Beds" value={String(operational.inventory.maintenanceBeds)} hint={`${operational.inventory.bedsWithheldForUnresolvedOccupancy} withheld due to unresolved occupancy`} icon="wrench" />
            <StatCard label="Non-archived Students" value={String(operational.students.nonArchivedInstitutionalTotal)} hint={`${operational.students.assignedToActiveAllotment} with active allotments`} icon="users" />
            <StatCard label="Free Room capacity" value={String(operational.inventory.freeRoomCapacity)} hint="Capacity measure; not equivalent to allocatable named Beds" icon="bed" />
            <StatCard label="Applications" value={String(Object.values(operational.workflows.applications.byStatus).reduce((sum, count) => sum + count, 0))} hint="Status counts below" icon="users" />
            <StatCard label="Maintenance requests" value={String(Object.values(operational.workflows.maintenance.byStatus).reduce((sum, count) => sum + count, 0))} hint="Status counts below" icon="wrench" />
          </div>
          <div className="mt-5 grid gap-5 md:grid-cols-2">
            {(['applications', 'renewals', 'transfers', 'maintenance'] as const).map((key) => <div key={key}><h3 className="mb-2 font-semibold capitalize">{key} by status</h3>{statusRows(operational.workflows[key].byStatus).length ? <Table label={`${key} status counts`}><thead><tr><Th>Status</Th><Th>Count</Th></tr></thead><tbody>{statusRows(operational.workflows[key].byStatus).map(([status, count]) => <tr key={status}><Td>{status}</Td><Td>{count}</Td></tr>)}</tbody></Table> : <p className="text-sm text-muted">No records.</p>}<p className="mt-1 text-xs text-muted">{operational.workflows[key].sessionFilterApplied ? 'Session filter applied where stored.' : 'Session filter is not applied to this workflow.'}</p></div>)}
          </div>
          {operational.limitations.map((limitation) => <p key={limitation} className="mt-3 text-xs text-muted">{limitation}</p>)}
          {Object.values(operational.unassociated).some((count) => count > 0) && <div className="mt-4"><Alert tone="warning" title="Some records cannot be historically attributed">Applications without session: {operational.unassociated.applicationsWithoutCanonicalSession}; renewals without session: {operational.unassociated.renewalsWithoutCanonicalSession}; active allotments without session: {operational.unassociated.activeAllotmentsWithoutCanonicalSession}; historical allotments without stored Hostel: {operational.unassociated.historicalAllotmentsWithoutStoredHostelReference}.</Alert></div>}
        </Card>
        {admin && operational.hostels && <Card title="Hostel inventory" pad={false}><Table label="Inventory by Hostel"><thead><tr><Th>Hostel</Th><Th>Rooms</Th><Th>Capacity</Th><Th>Occupied</Th><Th>Free capacity</Th><Th>Named available</Th><Th>Allocatable</Th></tr></thead><tbody>{operational.hostels.map((item) => <tr key={item.hostel.id}><Td>{item.hostel.name}<span className="block text-xs text-muted">{item.hostel.code} · {item.hostel.status}</span></Td><Td>{item.rooms}</Td><Td>{item.totalCapacity}</Td><Td>{item.occupiedAssignments}</Td><Td>{item.freeRoomCapacity}</Td><Td>{item.availableNamedBeds}</Td><Td>{item.allocatableNamedBeds}</Td></tr>)}</tbody></Table></Card>}
        {admin && <Card title="Room details" action={<Button size="sm" variant="secondary" onClick={() => { setDetailMode(detailMode === 'operational' ? null : 'operational'); setOperationalPage(1) }}>{detailMode === 'operational' ? 'Hide details' : 'Show details'}</Button>}>
          {detailMode === 'operational' && (detailsLoading ? <Spinner label="Loading room details" /> : detailsError ? <Alert tone="error" action={<Button size="sm" variant="secondary" onClick={() => void loadOperationalDetails(operationalPage)}>Retry</Button>}>{detailsError}</Alert> : !operationalDetails.length ? <EmptyState icon="bed" title="No room details">No Rooms match the selected Hostel.</EmptyState> : <><Table label="Paginated room inventory details"><thead><tr><Th>Hostel</Th><Th>Room</Th><Th>Capacity</Th><Th>Room status</Th><Th>Assignments by state</Th><Th>Beds by state</Th></tr></thead><tbody>{operationalDetails.map((room) => <tr key={room._id}><Td>{room.hostel.name ?? 'Hostel unavailable'}<span className="block text-xs text-muted">{room.hostel.code ?? ''}</span></Td><Td>{room.number}</Td><Td>{room.capacity}</Td><Td>{room.status}</Td><Td>{room.assignmentCounts.map((item) => `${item._id ?? 'Unspecified'}: ${item.count}`).join(' · ') || 'None'}</Td><Td>{room.bedCounts.map((item) => `${item._id ?? 'Unspecified'}: ${item.count}`).join(' · ') || 'None'}</Td></tr>)}</tbody></Table><Pager page={operationalPage} limit={PAGE_SIZE} total={operationalTotal} loading={detailsLoading} onPage={setOperationalPage} /></>)}
        </Card>}
      </>}
    </>}
    {aggregateViewer && <p className="text-xs text-muted">This account receives aggregate institutional responses only. No room-level or Student-level report details are requested.</p>}
  </div>
}
