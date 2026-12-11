import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Select, Spinner, Table, Td, Textarea, Th } from '../components/ui'
import { visitorsApi, type VisitorHostStudent, type VisitorListResult, type VisitorStatus, type VisitorVisit } from '../lib/api'
import { formatCampusTimestamp } from '../lib/dates'
import { useAuth } from '../lib/auth-context'
import {
  canCancelVisitor, canCheckInVisitor, canCheckOutVisitor, canDenyVisitor, canRegisterVisitor,
  canRegisterWalkIn, canViewVisitors, createVisitorActionGate, visitorRegistrationPayload,
  selectedVisitorHostId, visitorHostDisplay, visitorStatusTone, validateVisitorRegistrationDraft, type VisitorRegistrationDraft,
} from '../lib/visitorManagement'

const statuses: VisitorStatus[] = ['Pending', 'Checked In', 'Checked Out', 'Denied', 'Cancelled']
const studentDraft = (): VisitorRegistrationDraft => ({ visitorName: '', visitorPhone: '', purpose: '', expectedArrivalAt: '', expectedDepartureAt: '' })
const walkInDraft = (): VisitorRegistrationDraft => ({ ...studentDraft(), studentId: '' })
const timestamp = (value: string | null) => value ? formatCampusTimestamp(value) : 'Not recorded'
const labelFor = (status: VisitorStatus) => status

type PendingAction = { kind: 'check-in' | 'check-out' | 'deny' | 'cancel'; visit: VisitorVisit } | null

export default function Visitors() {
  const { user } = useAuth()
  const role = user?.role
  const studentView = role === 'student'
  const securityView = role === 'security_staff'
  const [studentForm, setStudentForm] = useState(studentDraft)
  const [walkInForm, setWalkInForm] = useState(walkInDraft)
  const [hostSearch, setHostSearch] = useState('')
  const [hostResults, setHostResults] = useState<VisitorHostStudent[]>([])
  const [selectedHost, setSelectedHost] = useState<VisitorHostStudent | null>(null)
  const [hostSearchLoading, setHostSearchLoading] = useState(false)
  const [hostSearchError, setHostSearchError] = useState('')
  const [formError, setFormError] = useState('')
  const [formNotice, setFormNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [ownVisits, setOwnVisits] = useState<VisitorVisit[] | null>(null)
  const [queue, setQueue] = useState<VisitorListResult | null>(null)
  const [filterStatus, setFilterStatus] = useState<VisitorStatus | ''>('')
  const [filterStudentId, setFilterStudentId] = useState('')
  const [studentFilterDraft, setStudentFilterDraft] = useState('')
  const [filterFrom, setFilterFrom] = useState('')
  const [filterTo, setFilterTo] = useState('')
  const [pageNumber, setPageNumber] = useState(1)
  const [busyAction, setBusyAction] = useState('')
  const actionGate = useRef(createVisitorActionGate())
  const loadSequence = useRef(0)
  const detailSequence = useRef(0)
  const hostSearchSequence = useRef(0)
  const [detailVisit, setDetailVisit] = useState<VisitorVisit | null>(null)
  const [detailError, setDetailError] = useState('')
  const [detailLoading, setDetailLoading] = useState(false)
  const [pendingAction, setPendingAction] = useState<PendingAction>(null)
  const [denialReason, setDenialReason] = useState('')

  useEffect(() => {
    const query = hostSearch.trim()
    const sequence = ++hostSearchSequence.current
    setHostSearchError('')
    setHostResults([])
    if (!canRegisterWalkIn(role) || selectedHost || [...query].length < 2) {
      setHostSearchLoading(false)
      return
    }
    setHostSearchLoading(true)
    const timer = window.setTimeout(() => {
      void visitorsApi.searchEligibleHosts(query).then((results) => {
        if (sequence === hostSearchSequence.current) setHostResults(results)
      }).catch((error) => {
        if (sequence === hostSearchSequence.current) setHostSearchError(error instanceof Error ? error.message : 'Host Students could not be searched.')
      }).finally(() => {
        if (sequence === hostSearchSequence.current) setHostSearchLoading(false)
      })
    }, 250)
    return () => { window.clearTimeout(timer); hostSearchSequence.current += 1 }
  }, [hostSearch, role, selectedHost])

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    setLoading(true)
    setLoadError('')
    try {
      if (studentView) {
        const result = await visitorsApi.listMine()
        if (sequence === loadSequence.current) setOwnVisits(result)
      } else {
        const result = await visitorsApi.list({
          page: pageNumber,
          limit: 25,
          ...(filterStatus ? { status: filterStatus } : {}),
          ...(filterStudentId.trim() ? { studentId: filterStudentId.trim() } : {}),
          ...(filterFrom ? { from: filterFrom } : {}),
          ...(filterTo ? { to: filterTo } : {}),
        })
        if (sequence === loadSequence.current) setQueue(result)
      }
    } catch (error) {
      if (sequence === loadSequence.current) {
        if (studentView) setOwnVisits(null)
        else setQueue(null)
        setLoadError(error instanceof Error ? error.message : 'Visitor records could not be loaded.')
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false)
    }
  }, [filterFrom, filterStatus, filterStudentId, filterTo, pageNumber, studentView])

  useEffect(() => {
    if (!canViewVisitors(role)) return
    void load()
    return () => { loadSequence.current += 1 }
  }, [load, role])

  const runAction = async (key: string, action: () => Promise<void>) => {
    if (!actionGate.current.acquire()) return
    setBusyAction(key)
    setActionError('')
    setNotice('')
    try {
      await action()
      await load()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The visitor action could not be completed.')
    } finally {
      actionGate.current.release()
      setBusyAction('')
    }
  }

  const registerStudent = (event: FormEvent) => {
    event.preventDefault()
    const validation = validateVisitorRegistrationDraft(studentForm)
    setFormError(validation ?? '')
    setFormNotice('')
    if (validation || !canRegisterVisitor(role)) return
    void runAction('register-student', async () => {
      await visitorsApi.registerStudent(visitorRegistrationPayload(studentForm))
      setStudentForm(studentDraft())
      setFormNotice('Visitor pre-registration submitted.')
      setNotice('The visitor request was registered successfully.')
    })
  }

  const registerWalkIn = (event: FormEvent) => {
    event.preventDefault()
    const validation = validateVisitorRegistrationDraft(walkInForm, { walkIn: true })
    setFormError(validation ?? '')
    setFormNotice('')
    if (validation || !canRegisterWalkIn(role)) return
    void runAction('register-walk-in', async () => {
      await visitorsApi.registerWalkIn(visitorRegistrationPayload(walkInForm, { walkIn: true }))
      setWalkInForm(walkInDraft())
      setSelectedHost(null)
      setHostSearch('')
      setFormNotice('Walk-in visitor registered.')
      setNotice('The walk-in visitor was registered successfully.')
    })
  }

  const openDetails = async (visit: VisitorVisit) => {
    const sequence = ++detailSequence.current
    setDetailVisit(visit)
    setDetailLoading(true)
    setDetailError('')
    try {
      const result = await visitorsApi.get(visit._id)
      if (sequence === detailSequence.current) setDetailVisit(result)
    } catch (error) {
      if (sequence === detailSequence.current) setDetailError(error instanceof Error ? error.message : 'Visitor details could not be loaded.')
    } finally {
      if (sequence === detailSequence.current) setDetailLoading(false)
    }
  }

  const confirmAction = () => {
    if (!pendingAction || busyAction) return
    const { kind, visit } = pendingAction
    if (kind === 'check-in' && !canCheckInVisitor(role, visit)) return
    if (kind === 'check-out' && !canCheckOutVisitor(role, visit)) return
    if (kind === 'deny' && (!canDenyVisitor(role, visit) || !denialReason.trim())) return
    if (kind === 'cancel' && !canCancelVisitor(role, visit)) return
    void runAction(`${kind}-${visit._id}`, async () => {
      const updated = kind === 'check-in' ? await visitorsApi.checkIn(visit._id)
        : kind === 'check-out' ? await visitorsApi.checkOut(visit._id)
          : kind === 'deny' ? await visitorsApi.deny(visit._id, denialReason)
            : await visitorsApi.cancel(visit._id)
      setPendingAction(null)
      setDenialReason('')
      setDetailVisit(updated)
      setNotice(`Visitor status changed to ${updated.status}.`)
    })
  }

  if (!canViewVisitors(role)) return <Alert tone="error" title="Access denied">Visitor records are available only to Students, Admin, Warden, Office Staff and Security Staff.</Alert>

  const visits = studentView ? ownVisits ?? [] : queue?.data ?? []
  const currentPage = queue?.page ?? pageNumber
  const total = queue?.total ?? 0

  return <div className="space-y-6">
    <PageHeader title={studentView ? 'My Visitors' : 'Visitor Management'}
      description={studentView ? 'Pre-register visitors and review the status of your own visit requests.' : securityView ? 'Operational queue for visitors who are pending check-in or currently checked in.' : 'Register visitors and manage the authorized visitor queue.'}
      actions={<Button variant="secondary" disabled={loading} onClick={() => void load()}>Refresh</Button>} />
    {actionError && <Alert tone="error" title="Visitor action was not completed" onClose={() => setActionError('')}>{actionError}</Alert>}
    {notice && <Alert tone="success" onClose={() => setNotice('')}>{notice}</Alert>}

    {studentView && <Card title="Pre-register a visitor">
      <p className="mb-4 text-sm text-muted">Your host account must have an active verified accommodation assignment. Eligibility is checked by the server.</p>
      {formError && <Alert tone="error" onClose={() => setFormError('')}>{formError}</Alert>}
      {formNotice && <Alert tone="success">{formNotice}</Alert>}
      <form onSubmit={registerStudent} noValidate className="grid gap-4 md:grid-cols-2">
        <Field label="Visitor name" required>{(props) => <Input {...props} value={studentForm.visitorName} maxLength={120} onChange={(e) => setStudentForm((current) => ({ ...current, visitorName: e.target.value }))} />}</Field>
        <Field label="Phone">{(props) => <Input {...props} type="tel" value={studentForm.visitorPhone} maxLength={32} onChange={(e) => setStudentForm((current) => ({ ...current, visitorPhone: e.target.value }))} />}</Field>
        <Field label="Visit purpose" required>{(props) => <Textarea {...props} value={studentForm.purpose} maxLength={500} onChange={(e) => setStudentForm((current) => ({ ...current, purpose: e.target.value }))} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Expected arrival" required hint="Campus local time (Pakistan).">{(props) => <Input {...props} type="datetime-local" value={studentForm.expectedArrivalAt} onChange={(e) => setStudentForm((current) => ({ ...current, expectedArrivalAt: e.target.value }))} />}</Field>
          <Field label="Expected departure" hint="Must be after arrival.">{(props) => <Input {...props} type="datetime-local" value={studentForm.expectedDepartureAt} onChange={(e) => setStudentForm((current) => ({ ...current, expectedDepartureAt: e.target.value }))} />}</Field>
        </div>
        <div className="md:col-span-2"><Button type="submit" disabled={!!busyAction}>{busyAction === 'register-student' ? 'Registering…' : 'Submit pre-registration'}</Button></div>
      </form>
    </Card>}

    {canRegisterWalkIn(role) && <Card title="Register a walk-in visitor">
      <p className="mb-4 text-sm text-muted">Search by name or university registration number. The server rechecks current accommodation eligibility when registering the visitor.</p>
      {formError && !studentView && <Alert tone="error" onClose={() => setFormError('')}>{formError}</Alert>}
      {formNotice && !studentView && <Alert tone="success">{formNotice}</Alert>}
      <form onSubmit={registerWalkIn} noValidate className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          {selectedHost ? <div className="rounded-lg border border-line bg-canvas p-3" aria-live="polite">
            <p className="text-sm font-semibold">Selected host: {selectedHost.name}</p>
            <p className="text-xs text-muted">{selectedHost.registrationNumber} · {selectedHost.accommodation.hostelName} · Room {selectedHost.accommodation.roomNumber}, Bed {selectedHost.accommodation.bedLabel}</p>
            <Button type="button" size="sm" variant="secondary" className="mt-2" disabled={!!busyAction} onClick={() => { setSelectedHost(null); setWalkInForm((current) => ({ ...current, studentId: '' })) }}>Change host</Button>
          </div> : <>
            <Field label="Search host Student" required hint="Enter at least 2 characters of a name or registration number.">{(props) => <Input {...props} value={hostSearch} maxLength={80} autoComplete="off" placeholder="Name or registration number" onChange={(e) => { setSelectedHost(null); setWalkInForm((current) => ({ ...current, studentId: '' })); setHostSearch(e.target.value) }} />}</Field>
            {hostSearchLoading && <p className="text-sm text-muted" role="status">Searching eligible Students…</p>}
            {hostSearchError && <Alert tone="error" title="Host search failed">{hostSearchError}</Alert>}
            {!hostSearchLoading && !hostSearchError && [...hostSearch.trim()].length >= 2 && hostResults.length === 0 && <p className="text-sm text-muted" role="status">No eligible Students found. Try a name or registration number.</p>}
            {hostResults.length > 0 && <ul className="max-h-52 space-y-2 overflow-y-auto" aria-label="Eligible host Students">
              {hostResults.map((host) => <li key={host.studentId}>
                <button type="button" className="w-full rounded-lg border border-line p-3 text-left hover:bg-canvas focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600" onClick={() => { setSelectedHost(host); setWalkInForm((current) => ({ ...current, studentId: selectedVisitorHostId(host) })); setHostResults([]) }}>
                  <span className="block text-sm font-semibold">{host.name} · {host.registrationNumber}</span>
                  <span className="block text-xs text-muted">{host.accommodation.hostelName} · Room {host.accommodation.roomNumber} · Bed {host.accommodation.bedLabel}</span>
                </button>
              </li>)}
            </ul>}
          </>}
        </div>
        <Field label="Visitor name" required>{(props) => <Input {...props} value={walkInForm.visitorName} maxLength={120} onChange={(e) => setWalkInForm((current) => ({ ...current, visitorName: e.target.value }))} />}</Field>
        <Field label="Phone">{(props) => <Input {...props} type="tel" value={walkInForm.visitorPhone} maxLength={32} onChange={(e) => setWalkInForm((current) => ({ ...current, visitorPhone: e.target.value }))} />}</Field>
        <Field label="Visit purpose" required>{(props) => <Textarea {...props} value={walkInForm.purpose} maxLength={500} onChange={(e) => setWalkInForm((current) => ({ ...current, purpose: e.target.value }))} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Expected arrival" hint="Campus local time (Pakistan).">{(props) => <Input {...props} type="datetime-local" value={walkInForm.expectedArrivalAt} onChange={(e) => setWalkInForm((current) => ({ ...current, expectedArrivalAt: e.target.value }))} />}</Field>
          <Field label="Expected departure" hint="Requires an expected arrival.">{(props) => <Input {...props} type="datetime-local" value={walkInForm.expectedDepartureAt} onChange={(e) => setWalkInForm((current) => ({ ...current, expectedDepartureAt: e.target.value }))} />}</Field>
        </div>
        <div className="md:col-span-2"><Button type="submit" disabled={!!busyAction}>{busyAction === 'register-walk-in' ? 'Registering…' : 'Register walk-in'}</Button></div>
      </form>
    </Card>}

    {!studentView && <Card title="Visitor queue filters">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Status">{(props) => <Select {...props} value={filterStatus} onChange={(event) => {
          const value = event.target.value
          setFilterStatus(statuses.includes(value as VisitorStatus) ? value as VisitorStatus : '')
          setPageNumber(1)
        }}>
          <option value="">All statuses</option>
          {(securityView ? (['Pending', 'Checked In'] as VisitorStatus[]) : statuses).map((status) => <option key={status} value={status}>{status}</option>)}
        </Select>}</Field>
        {!securityView && <Field label="Host Student ID">{(props) => <Input {...props} value={studentFilterDraft} maxLength={24} placeholder="Optional canonical ID" onChange={(event) => setStudentFilterDraft(event.target.value)} />}</Field>}
        {!securityView && <Field label="Arrival from">{(props) => <Input {...props} type="date" value={filterFrom} onChange={(event) => { setFilterFrom(event.target.value); setPageNumber(1) }} />}</Field>}
        {!securityView && <Field label="Arrival to">{(props) => <Input {...props} type="date" value={filterTo} onChange={(event) => { setFilterTo(event.target.value); setPageNumber(1) }} />}</Field>}
        {!securityView && <div className="flex items-end"><Button variant="secondary" onClick={() => { setFilterStudentId(studentFilterDraft.trim()); setPageNumber(1) }}>Apply filters</Button></div>}
      </div>
      {securityView && <p className="mt-3 text-xs text-muted">The server restricts this queue to Pending and Checked In visits.</p>}
    </Card>}

    <Card title={studentView ? 'My visitor history' : 'Visitor queue'} pad={false}>
      {loading ? <Spinner label="Loading visitor records" /> : loadError
        ? <div className="p-5"><Alert tone="error" title="Visitor records could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>}>{loadError}</Alert></div>
        : visits.length === 0 ? <EmptyState icon="users" title={studentView ? 'No visitor requests yet' : 'No visitor records'}>{studentView ? 'Your pre-registrations and their status history will appear here.' : 'No records match the selected queue filters.'}</EmptyState>
          : <>
            <Table label={studentView ? 'My visitor history' : 'Visitor operational queue'}>
              <thead><tr>{!studentView && <Th>Host Student</Th>}<Th>Visitor</Th><Th>Purpose</Th><Th>Expected arrival</Th><Th>Status</Th><Th>Actions</Th></tr></thead>
              <tbody>{visits.map((visit) => <tr key={visit._id}>
                {!studentView && <Td>{(() => { const host = visitorHostDisplay(visit.hostStudent); return <><span className="block font-medium">{host.name}</span>{host.registrationNumber && <span className="block text-xs text-muted">{host.registrationNumber}</span>}</> })()}</Td>}
                <Td>{visit.visitorName}{visit.visitorPhone && <span className="mt-1 block text-xs text-muted">{visit.visitorPhone}</span>}</Td>
                <Td className="max-w-56">{visit.purpose}</Td>
                <Td className="whitespace-nowrap">{timestamp(visit.expectedArrivalAt)}</Td>
                <Td><Badge tone={visitorStatusTone(visit.status)}>{labelFor(visit.status)}</Badge></Td>
                <Td><div className="flex flex-wrap gap-2">
                  {(!studentView || role === 'student') && <Button size="sm" variant="secondary" disabled={!!busyAction} onClick={() => void openDetails(visit)}>Details</Button>}
                  {canCheckInVisitor(role, visit) && <Button size="sm" disabled={!!busyAction} onClick={() => setPendingAction({ kind: 'check-in', visit })}>Check in</Button>}
                  {canCheckOutVisitor(role, visit) && <Button size="sm" disabled={!!busyAction} onClick={() => setPendingAction({ kind: 'check-out', visit })}>Check out</Button>}
                  {canDenyVisitor(role, visit) && <Button size="sm" variant="secondary" disabled={!!busyAction} onClick={() => { setDenialReason(''); setPendingAction({ kind: 'deny', visit }) }}>Deny</Button>}
                  {canCancelVisitor(role, visit) && <Button size="sm" variant="secondary" disabled={!!busyAction} onClick={() => setPendingAction({ kind: 'cancel', visit })}>Cancel</Button>}
                </div></Td>
              </tr>)}</tbody>
            </Table>
            {studentView && visits.length === 100 && <p className="px-5 py-3 text-xs text-muted">Showing the latest 100 visits available through the Student history endpoint.</p>}
            {!studentView && queue && <div className="flex items-center justify-between border-t border-line p-4 text-sm">
              <Button size="sm" variant="secondary" disabled={loading || currentPage <= 1} onClick={() => setPageNumber((current) => current - 1)}>Previous</Button>
              <span>{total} visitor record{total === 1 ? '' : 's'} · Page {currentPage} · {queue.limit} per page</span>
              <Button size="sm" variant="secondary" disabled={loading || currentPage * queue.limit >= total} onClick={() => setPageNumber((current) => current + 1)}>Next</Button>
            </div>}
          </>}
    </Card>

    {detailVisit && <Card title="Visitor details" action={<Button size="sm" variant="secondary" disabled={detailLoading} onClick={() => { detailSequence.current += 1; setDetailVisit(null); setDetailError('') }}>Close</Button>}>
      {detailLoading ? <Spinner label="Loading visitor details" /> : detailError
        ? <Alert tone="error" title="Visitor details could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void openDetails(detailVisit)}>Retry</Button>}>{detailError}</Alert>
        : <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Visitor</dt><dd className="mt-1 text-sm font-semibold">{detailVisit.visitorName}</dd></div>
          {detailVisit.visitorPhone && <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Phone</dt><dd className="mt-1 text-sm">{detailVisit.visitorPhone}</dd></div>}
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Host Student ID</dt><dd className="mt-1 break-all font-mono text-xs">{detailVisit.studentId}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Registration type</dt><dd className="mt-1 text-sm">{detailVisit.registrationType === 'pre_registered' ? 'Student pre-registration' : 'Walk-in'}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Purpose</dt><dd className="mt-1 text-sm">{detailVisit.purpose}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Status</dt><dd className="mt-1"><Badge tone={visitorStatusTone(detailVisit.status)}>{detailVisit.status}</Badge></dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Expected arrival</dt><dd className="mt-1 text-sm">{timestamp(detailVisit.expectedArrivalAt)}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Expected departure</dt><dd className="mt-1 text-sm">{timestamp(detailVisit.expectedDepartureAt)}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Checked in</dt><dd className="mt-1 text-sm">{timestamp(detailVisit.checkedInAt)}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Checked out</dt><dd className="mt-1 text-sm">{timestamp(detailVisit.checkedOutAt)}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Denied</dt><dd className="mt-1 text-sm">{timestamp(detailVisit.deniedAt)}</dd></div>
          {detailVisit.denialReason && <div className="sm:col-span-2"><dt className="text-xs font-bold uppercase tracking-wide text-muted">Denial reason</dt><dd className="mt-1 text-sm">{detailVisit.denialReason}</dd></div>}
          <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Registered</dt><dd className="mt-1 text-sm">{formatCampusTimestamp(detailVisit.createdAt)}</dd></div>
        </dl>}
    </Card>}

    <Dialog open={!!pendingAction} onClose={() => !busyAction && setPendingAction(null)} title={pendingAction?.kind === 'check-in' ? 'Check in visitor' : pendingAction?.kind === 'check-out' ? 'Check out visitor' : pendingAction?.kind === 'deny' ? 'Deny visitor request' : 'Cancel pending visitor'} footer={<>
      <Button variant="secondary" disabled={!!busyAction} onClick={() => setPendingAction(null)}>Back</Button>
      <Button variant={pendingAction?.kind === 'deny' || pendingAction?.kind === 'cancel' ? 'danger' : 'primary'} disabled={!!busyAction || (pendingAction?.kind === 'deny' && !denialReason.trim())} onClick={confirmAction}>{busyAction ? 'Saving…' : 'Confirm'}</Button>
    </>}>
      {pendingAction?.kind === 'deny' ? <Field label="Reason for denial" required hint="The reason is recorded in the visit history.">{(props) => <Textarea {...props} value={denialReason} maxLength={500} onChange={(event) => setDenialReason(event.target.value)} />}</Field>
        : <p className="text-sm text-muted">{pendingAction?.kind === 'check-in' ? `Check in ${pendingAction.visit.visitorName}?` : pendingAction?.kind === 'check-out' ? `Record checkout for ${pendingAction.visit.visitorName}?` : `Cancel the pending visit for ${pendingAction?.visit.visitorName}?`}</p>}
    </Dialog>
  </div>
}
