import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Select, Spinner, Table, Td, Th } from '../components/ui'
import { academicSessionsApi, allotmentsApi, renewalsApi, type AcademicSession, type Allotment, type RenewalListResult, type RenewalRequest, type RenewalRequestStatus } from '../lib/api'
import { formatCampusTimestamp, formatDateOnly } from '../lib/dates'
import { fmtDate } from '../lib/sample'
import { activeAllotment, studentHousingState } from '../lib/housing'
import { useAuth } from '../lib/auth-context'
import { accommodationEndDateLabel, canCancelRenewal, canDecideRenewal, canSubmitRenewalRequest, canViewRenewals, createRenewalActionGate, renewalStatusTone, renewalSubmissionPayload, validateRenewalInput } from '../lib/renewals'

const statuses: RenewalRequestStatus[] = ['Pending', 'Approved', 'Rejected', 'Cancelled']
const emptyForm = { session: '', endDate: '' }

function AccommodationSummary({ allotment }: { allotment: Allotment | null }) {
  if (!allotment) return <EmptyState icon="bed" title="No active accommodation">A renewal can be requested after an active, verified accommodation assignment is available.</EmptyState>
  const state = studentHousingState(allotment)
  return <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Hostel</dt><dd className="mt-1 text-sm font-semibold">{allotment.hostel?.name ?? 'Not available'}</dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Room</dt><dd className="mt-1 text-sm font-semibold">{allotment.room?.number ?? 'Not available'}</dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Bed</dt><dd className="mt-1 text-sm font-semibold">{state === 'unresolved' ? 'Legacy assignment — Bed not verified' : allotment.bed?.label ?? 'Not available'}</dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Assignment</dt><dd className="mt-1"><Badge tone={state === 'verified' ? 'green' : 'amber'}>{state === 'verified' ? 'Verified' : 'Legacy unresolved'}</Badge></dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Assigned</dt><dd className="mt-1 text-sm">{allotment.assignedAt ? formatCampusTimestamp(allotment.assignedAt) : 'Date not recorded'}</dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Academic session</dt><dd className="mt-1 text-sm">{allotment.academicSession || 'Not recorded'}</dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Accommodation end date</dt><dd className="mt-1 text-sm">{accommodationEndDateLabel(allotment.accommodationEndDate)}</dd></div>
  </dl>
}

export default function Renewals() {
  const { user } = useAuth()
  const studentView = user?.role === 'student'
  const mayDecide = user?.role === 'admin' || user?.role === 'warden'
  const [ownRequests, setOwnRequests] = useState<RenewalRequest[] | null>(null)
  const [adminPage, setAdminPage] = useState<RenewalListResult | null>(null)
  const [requestLoading, setRequestLoading] = useState(true)
  const [requestError, setRequestError] = useState('')
  const [allotment, setAllotment] = useState<Allotment | null>(null)
  const [accommodationLoading, setAccommodationLoading] = useState(true)
  const [accommodationError, setAccommodationError] = useState('')
  const [activeSession, setActiveSession] = useState<AcademicSession | null>(null)
  const [sessionLoading, setSessionLoading] = useState(true)
  const [sessionError, setSessionError] = useState('')
  const [filter, setFilter] = useState<RenewalRequestStatus | ''>('')
  const [pageNumber, setPageNumber] = useState(1)
  const [form, setForm] = useState(emptyForm)
  const [validationError, setValidationError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyAction, setBusyAction] = useState('')
  const actionLock = useRef(createRenewalActionGate())
  const loadSequence = useRef(0)
  const detailSequence = useRef(0)
  const [detailRequest, setDetailRequest] = useState<RenewalRequest | null>(null)
  const [detailAllotment, setDetailAllotment] = useState<Allotment | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [rejecting, setRejecting] = useState<RenewalRequest | null>(null)
  const [rejectionReason, setRejectionReason] = useState('')
  const [cancelling, setCancelling] = useState<RenewalRequest | null>(null)

  const loadRequests = useCallback(async () => {
    const sequence = ++loadSequence.current
    setRequestLoading(true)
    setRequestError('')
    try {
      if (studentView) {
        const result = await renewalsApi.listMine()
        if (sequence === loadSequence.current) setOwnRequests(result)
      } else {
        const result = await renewalsApi.list({ page: pageNumber, limit: 25, ...(filter ? { status: filter } : {}) })
        if (sequence === loadSequence.current) setAdminPage(result)
      }
    } catch (error) {
      if (sequence === loadSequence.current) {
        if (studentView) setOwnRequests(null)
        else setAdminPage(null)
        setRequestError(error instanceof Error ? error.message : 'Renewal requests could not be loaded.')
      }
    } finally {
      if (sequence === loadSequence.current) setRequestLoading(false)
    }
  }, [filter, pageNumber, studentView])

  const loadAccommodation = useCallback(async () => {
    setAccommodationLoading(true)
    setAccommodationError('')
    try {
      const history = await allotmentsApi.listMine()
      setAllotment(activeAllotment(history))
    } catch (error) {
      setAllotment(null)
      setAccommodationError(error instanceof Error ? error.message : 'Accommodation details could not be loaded.')
    } finally {
      setAccommodationLoading(false)
    }
  }, [])

  const loadActiveSession = useCallback(async () => {
    setSessionLoading(true)
    setSessionError('')
    try { setActiveSession(await academicSessionsApi.current()) }
    catch (error) {
      setActiveSession(null)
      setSessionError(error instanceof Error && 'status' in error && error.status === 404
        ? 'No Active academic session is configured. Renewal submissions are unavailable.'
        : error instanceof Error ? error.message : 'The current academic session could not be loaded.')
    } finally { setSessionLoading(false) }
  }, [])

  useEffect(() => {
    if (!canViewRenewals(user?.role)) return
    void loadRequests()
    return () => { loadSequence.current += 1 }
  }, [loadRequests, user?.role])

  useEffect(() => {
    if (studentView) { void loadAccommodation(); void loadActiveSession() }
  }, [loadAccommodation, loadActiveSession, studentView])

  const loadDetails = useCallback(async (requested: RenewalRequest) => {
    const sequence = ++detailSequence.current
    setDetailRequest(requested)
    setDetailLoading(true)
    setDetailError('')
    try {
      const [request, history] = await Promise.all([renewalsApi.get(requested._id), allotmentsApi.listForStudent(requested.studentId)])
      if (sequence !== detailSequence.current) return
      setDetailRequest(request)
      setDetailAllotment(history.find((item) => item._id === requested.allotmentId) ?? null)
    } catch (error) {
      if (sequence === detailSequence.current) {
        setDetailAllotment(null)
        setDetailError(error instanceof Error ? error.message : 'Renewal details could not be loaded.')
      }
    } finally {
      if (sequence === detailSequence.current) setDetailLoading(false)
    }
  }, [])

  const withAction = async (key: string, operation: () => Promise<void>) => {
    if (!actionLock.current.acquire()) return
    setBusyAction(key)
    setActionError('')
    setNotice('')
    try { await operation() }
    catch (error) {
      setActionError(error instanceof Error ? error.message : 'The renewal action could not be completed.')
      if (studentView && key === 'submit') await loadActiveSession()
    }
    finally { actionLock.current.release(); setBusyAction('') }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const validation = validateRenewalInput(form.session, form.endDate)
    setValidationError(validation ?? '')
    if (validation || !canSubmitRenewalRequest(user?.role, allotment, activeSession?.name, sessionLoading)) return
    void withAction('submit', async () => {
      await renewalsApi.submit(renewalSubmissionPayload(form.session, form.endDate))
      setNotice('Your renewal request was submitted.')
      setForm(emptyForm)
      await loadRequests()
    })
  }

  const cancelRequest = () => {
    if (!cancelling || !canCancelRenewal(user?.role, cancelling)) return
    const request = cancelling
    void withAction(`cancel-${request._id}`, async () => {
      await renewalsApi.cancel(request._id)
      setNotice('The pending renewal request was cancelled.')
      setCancelling(null)
      await loadRequests()
    })
  }

  const approveRequest = (request: RenewalRequest) => {
    if (!canDecideRenewal(user?.role, request)) return
    void withAction(`approve-${request._id}`, async () => {
      const updated = await renewalsApi.approve(request._id)
      setNotice('Renewal request approved.')
      setDetailRequest(updated)
      await Promise.all([loadRequests(), loadDetails(updated)])
    })
  }

  const rejectRequest = () => {
    if (!rejecting || !canDecideRenewal(user?.role, rejecting) || !rejectionReason.trim()) return
    const request = rejecting
    void withAction(`reject-${request._id}`, async () => {
      const updated = await renewalsApi.reject(request._id, rejectionReason)
      setNotice('Renewal request rejected.')
      setRejecting(null)
      setRejectionReason('')
      if (detailRequest?._id === request._id) setDetailRequest(updated)
      await loadRequests()
    })
  }

  if (!canViewRenewals(user?.role)) return <Alert tone="error" title="Access denied">Renewal requests are available to Students, Admin, Warden and Office Staff.</Alert>

  const requests = studentView ? ownRequests ?? [] : adminPage?.data ?? []
  const hasPending = !!ownRequests?.some((request) => request.status === 'Pending')
  return <div className="space-y-6">
    <PageHeader title={studentView ? 'My Renewals' : 'Renewal Requests'} description={studentView ? 'Request an extension to your current accommodation and review previous decisions.' : 'Review accommodation renewal requests and their decision history.'}
      actions={<Button variant="secondary" disabled={requestLoading} onClick={() => { void loadRequests(); if (studentView) { void loadAccommodation(); void loadActiveSession() } }}>Refresh</Button>} />
    {actionError && <Alert tone="error" onClose={() => setActionError('')}>{actionError}</Alert>}
    {notice && <Alert tone="success" onClose={() => setNotice('')}>{notice}</Alert>}

    {studentView && <Card title="Current accommodation">
      {accommodationLoading ? <Spinner label="Loading accommodation" /> : accommodationError
        ? <Alert tone="error" title="Accommodation details could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadAccommodation()}>Retry</Button>}>{accommodationError}</Alert>
        : <AccommodationSummary allotment={allotment} />}
      {allotment?.assignmentResolution === 'legacy-unresolved' && <Alert tone="warning" title="Assignment needs verification">A renewal can be submitted only for a verified active accommodation assignment.</Alert>}
    </Card>}

    {studentView && <Card title="Request a renewal">
      {hasPending && <Alert tone="warning" title="A request is already pending">Wait for the current request to be decided or cancel it before submitting another.</Alert>}
      {!accommodationLoading && !accommodationError && !allotment && <Alert tone="warning">You need an active verified accommodation assignment before requesting a renewal.</Alert>}
      {sessionLoading ? <Spinner label="Loading current academic session" /> : activeSession
        ? <div className="mb-4 rounded-lg border border-line bg-canvas p-3"><p className="text-xs font-bold uppercase tracking-wide text-muted">Current Active session (requesting from)</p><p className="mt-1 font-semibold">{activeSession.name}</p><p className="text-xs text-muted">{formatDateOnly(activeSession.startDate)} – {formatDateOnly(activeSession.endDate)}</p></div>
        : <Alert tone="warning" title="Renewal submission unavailable" action={<Button size="sm" variant="secondary" onClick={() => void loadActiveSession()}>Refresh session</Button>}>{sessionError || 'No Active academic session is configured.'}</Alert>}
      <form onSubmit={submit} noValidate className="mt-4 grid gap-4 md:grid-cols-3 md:items-end">
        <Field label="Requested next academic session" required hint={activeSession ? `This is the target session. The request is linked to current session ${activeSession.name}.` : 'Enter the intended next session.'} error={validationError && !form.session.trim() ? validationError : undefined}>
          {(props) => <Input {...props} value={form.session} maxLength={100} placeholder="Fall 2027" onChange={(event) => setForm((current) => ({ ...current, session: event.target.value }))} />}
        </Field>
        <Field label="Proposed accommodation end date" required error={validationError && !!form.endDate ? validationError : undefined}>
          {(props) => <Input {...props} type="date" value={form.endDate} onChange={(event) => setForm((current) => ({ ...current, endDate: event.target.value }))} />}
        </Field>
        <Button type="submit" disabled={!!busyAction || hasPending || accommodationLoading || !canSubmitRenewalRequest(user?.role, allotment, activeSession?.name, sessionLoading)}>{busyAction === 'submit' ? 'Submitting…' : 'Submit renewal request'}</Button>
        {validationError && <p role="alert" className="text-sm text-red-700 md:col-span-3">{validationError}</p>}
      </form>
    </Card>}

    {!studentView && <Card title="Filter renewal requests">
      <div className="flex flex-wrap items-end gap-3"><Field label="Request status">
        {(props) => <Select {...props} value={filter} onChange={(event) => { setFilter((statuses as string[]).includes(event.target.value) ? event.target.value as RenewalRequestStatus : ''); setPageNumber(1) }}>
          <option value="">All statuses</option>{statuses.map((status) => <option key={status} value={status}>{status}</option>)}
        </Select>}
      </Field><span className="pb-2 text-xs text-muted">The queue refreshes when the status changes.</span></div>
    </Card>}

    <Card title={studentView ? 'Request history' : 'Renewal queue'} pad={false}>
      {requestLoading ? <Spinner label="Loading renewal requests" /> : requestError
        ? <div className="p-5"><Alert tone="error" title="Renewal requests could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadRequests()}>Retry</Button>}>{requestError}</Alert></div>
        : requests.length === 0 ? <EmptyState icon="info" title={studentView ? 'No renewal requests yet' : 'No renewal requests'}>{studentView ? 'Submitted requests and their decisions will appear here.' : 'No requests match the selected status.'}</EmptyState>
        : <>
          <Table label={studentView ? 'My renewal request history' : 'Renewal request queue'}>
            <thead><tr>{!studentView && <Th>Student</Th>}<Th>Requested session</Th><Th>Submitted</Th><Th>Proposed end date</Th><Th>Status</Th><Th>Decision</Th><Th>Reason</Th><Th>Actions</Th></tr></thead>
            <tbody>{requests.map((request) => <tr key={request._id}>
              {!studentView && <Td className="font-mono text-xs">{request.studentId}</Td>}
              <Td>{request.requestedSession}</Td><Td className="whitespace-nowrap">{formatCampusTimestamp(request.createdAt)}</Td><Td>{fmtDate(request.proposedAccommodationEndDate)}</Td>
              <Td><Badge tone={renewalStatusTone(request.status)}>{request.status}</Badge></Td>
              <Td className="whitespace-nowrap">{request.decidedAt ? formatCampusTimestamp(request.decidedAt) : request.cancelledAt ? formatCampusTimestamp(request.cancelledAt) : '—'}</Td>
              <Td className="max-w-56">{request.decisionReason || '—'}</Td>
              <Td><div className="flex flex-wrap gap-2">{!studentView && <Button size="sm" variant="secondary" onClick={() => void loadDetails(request)}>Details</Button>}
                {canCancelRenewal(user?.role, request) && <Button size="sm" variant="secondary" disabled={!!busyAction} onClick={() => setCancelling(request)}>Cancel</Button>}
                {canDecideRenewal(user?.role, request) && <><Button size="sm" disabled={!!busyAction} onClick={() => approveRequest(request)}>{busyAction === `approve-${request._id}` ? 'Approving…' : 'Approve'}</Button><Button size="sm" variant="secondary" disabled={!!busyAction} onClick={() => { setRejecting(request); setRejectionReason('') }}>Reject</Button></>}
              </div></Td>
            </tr>)}</tbody>
          </Table>
          {!studentView && adminPage && <div className="flex items-center justify-between border-t border-line p-4 text-sm">
            <Button size="sm" variant="secondary" disabled={requestLoading || pageNumber <= 1} onClick={() => setPageNumber((current) => current - 1)}>Previous</Button>
            <span>{adminPage.total} request{adminPage.total === 1 ? '' : 's'} · Page {adminPage.page} · {adminPage.limit} per page</span>
            <Button size="sm" variant="secondary" disabled={requestLoading || pageNumber * adminPage.limit >= adminPage.total} onClick={() => setPageNumber((current) => current + 1)}>Next</Button>
          </div>}
        </>}
    </Card>

    {!studentView && detailRequest && <Card title="Renewal details">
      {detailLoading ? <Spinner label="Loading request details" /> : detailError ? <Alert tone="error" title="Request details could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadDetails(detailRequest)}>Retry</Button>}>{detailError}</Alert>
        : <div className="space-y-5">
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Student</dt><dd className="mt-1 text-sm">{detailAllotment?.student?.name ?? 'Name unavailable'} <span className="font-mono text-xs text-muted">({detailRequest.studentId})</span></dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Request ID</dt><dd className="mt-1 break-all font-mono text-xs">{detailRequest._id}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Linked allotment</dt><dd className="mt-1 break-all font-mono text-xs">{detailRequest.allotmentId}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Session</dt><dd className="mt-1 text-sm">{detailRequest.requestedSession}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Proposed end</dt><dd className="mt-1 text-sm">{fmtDate(detailRequest.proposedAccommodationEndDate)}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Submitted</dt><dd className="mt-1 text-sm">{formatCampusTimestamp(detailRequest.createdAt)}</dd></div>
          </dl>
          {detailAllotment ? <><h3 className="text-sm font-bold">Linked accommodation</h3><AccommodationSummary allotment={detailAllotment} /></> : <Alert tone="warning">The linked accommodation record is no longer available through the current allotment endpoint.</Alert>}
          {detailRequest.decisionReason && <Alert tone="warning" title="Decision reason">{detailRequest.decisionReason}</Alert>}
          {mayDecide && canDecideRenewal(user?.role, detailRequest) && <div className="flex gap-2"><Button disabled={!!busyAction} onClick={() => approveRequest(detailRequest)}>Approve request</Button><Button variant="secondary" disabled={!!busyAction} onClick={() => { setRejecting(detailRequest); setRejectionReason('') }}>Reject request</Button></div>}
        </div>}
    </Card>}

    <Dialog open={!!rejecting} onClose={() => !busyAction && setRejecting(null)} title="Reject renewal request" footer={<><Button variant="secondary" disabled={!!busyAction} onClick={() => setRejecting(null)}>Keep request pending</Button><Button disabled={!!busyAction || !rejectionReason.trim()} onClick={rejectRequest}>{busyAction.startsWith('reject-') ? 'Rejecting…' : 'Confirm rejection'}</Button></>}>
      <Field label="Reason for rejection" required hint="The backend requires a reason to record a rejection.">
        {(props) => <Input {...props} value={rejectionReason} onChange={(event) => setRejectionReason(event.target.value)} />}
      </Field>
    </Dialog>
    <Dialog open={!!cancelling} onClose={() => !busyAction && setCancelling(null)} title="Cancel pending renewal" footer={<><Button variant="secondary" disabled={!!busyAction} onClick={() => setCancelling(null)}>Keep request</Button><Button disabled={!!busyAction} onClick={cancelRequest}>{busyAction.startsWith('cancel-') ? 'Cancelling…' : 'Confirm cancellation'}</Button></>}>
      <p className="text-sm text-muted">Cancel the pending renewal request for {cancelling?.requestedSession}?</p>
    </Dialog>
  </div>
}
