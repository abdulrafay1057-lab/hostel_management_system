import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, PageHeader, Select, Spinner, Table, Td, Textarea, Th } from '../components/ui'
import {
  allotmentsApi, bedsApi, hostelsApi, roomsApi, transfersApi,
  type Allotment, type Bed, type Hostel, type Room, type TransferDestination,
  type TransferListResult, type TransferRequest, type TransferRequestStatus,
} from '../lib/api'
import { ApiError } from '../lib/api'
import { formatCampusTimestamp } from '../lib/dates'
import { fmtDate } from '../lib/sample'
import { activeAllotment, studentHousingState } from '../lib/housing'
import { useAuth } from '../lib/auth-context'
import {
  canCancelTransfer, canDecideTransfer, canSubmitTransfer, canViewTransfers,
  createTransferActionGate, transferDestinationLabel, transferStatusTone,
} from '../lib/transfers'

const statuses: TransferRequestStatus[] = ['Pending', 'Approved', 'Rejected', 'Cancelled']
const PAGE_SIZE = 25
const DESTINATION_PAGE_SIZE = 50

type RequestDetails = {
  request: TransferRequest
  source: Allotment | null
  currentAccommodation: Allotment | null
  destination: TransferDestination | null
  historicalDestination: Allotment | null
}

const accommodationEndDateLabel = (value: string | null | undefined) => value ? fmtDate(value.slice(0, 10)) : 'Not recorded'

function AccommodationSummary({ allotment }: { allotment: Allotment | null }) {
  if (!allotment) return <EmptyState icon="bed" title="No active accommodation">A transfer can be requested only from an active, verified accommodation assignment.</EmptyState>
  const state = studentHousingState(allotment)
  return <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Hostel</dt><dd className="mt-1 text-sm font-semibold">{allotment.hostel?.name ?? 'Not available'}</dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Room</dt><dd className="mt-1 text-sm font-semibold">{allotment.room?.number ?? 'Not available'}</dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Bed</dt><dd className="mt-1 text-sm font-semibold">{state === 'unresolved' ? 'Legacy assignment — Bed not verified' : allotment.bed?.label ?? 'Not available'}</dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Assignment</dt><dd className="mt-1"><Badge tone={state === 'verified' ? 'green' : 'amber'}>{state === 'verified' ? 'Verified' : 'Legacy unresolved'}</Badge></dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Academic session</dt><dd className="mt-1 text-sm">{allotment.academicSession || 'Not recorded'}</dd></div>
    <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Accommodation end date</dt><dd className="mt-1 text-sm">{accommodationEndDateLabel(allotment.accommodationEndDate)}</dd></div>
  </dl>
}

export default function Transfers() {
  const { user } = useAuth()
  const studentView = user?.role === 'student'
  const mayDecide = user?.role === 'admin' || user?.role === 'warden'
  const [ownRequests, setOwnRequests] = useState<TransferRequest[] | null>(null)
  const [adminPage, setAdminPage] = useState<TransferListResult | null>(null)
  const [requestLoading, setRequestLoading] = useState(true)
  const [requestError, setRequestError] = useState('')
  const [allotment, setAllotment] = useState<Allotment | null>(null)
  const [accommodationLoading, setAccommodationLoading] = useState(true)
  const [accommodationError, setAccommodationError] = useState('')
  const [destinations, setDestinations] = useState<TransferDestination[] | null>(null)
  const [destinationPage, setDestinationPage] = useState(1)
  const [destinationTotal, setDestinationTotal] = useState(0)
  const [destinationLoading, setDestinationLoading] = useState(false)
  const [destinationError, setDestinationError] = useState('')
  const [selectedBedId, setSelectedBedId] = useState('')
  const [filter, setFilter] = useState<TransferRequestStatus | ''>('')
  const [pageNumber, setPageNumber] = useState(1)
  const [actionError, setActionError] = useState<{ message: string; conflict: boolean } | null>(null)
  const [notice, setNotice] = useState('')
  const [busyAction, setBusyAction] = useState('')
  const [detail, setDetail] = useState<RequestDetails | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [rejecting, setRejecting] = useState<TransferRequest | null>(null)
  const [rejectionReason, setRejectionReason] = useState('')
  const [cancelling, setCancelling] = useState<TransferRequest | null>(null)
  const actionGate = useRef(createTransferActionGate())
  const requestSequence = useRef(0)
  const accommodationSequence = useRef(0)
  const destinationSequence = useRef(0)
  const detailSequence = useRef(0)

  const loadRequests = useCallback(async () => {
    const sequence = ++requestSequence.current
    setRequestLoading(true)
    setRequestError('')
    try {
      if (studentView) {
        const result = await transfersApi.listMine()
        if (sequence === requestSequence.current) setOwnRequests(result)
      } else {
        const result = await transfersApi.list({ page: pageNumber, limit: PAGE_SIZE, ...(filter ? { status: filter } : {}) })
        if (sequence === requestSequence.current) setAdminPage(result)
      }
    } catch (error) {
      if (sequence === requestSequence.current) {
        if (studentView) setOwnRequests(null)
        else setAdminPage(null)
        setRequestError(error instanceof Error ? error.message : 'Transfer requests could not be loaded.')
      }
    } finally {
      if (sequence === requestSequence.current) setRequestLoading(false)
    }
  }, [filter, pageNumber, studentView])

  const loadAccommodation = useCallback(async () => {
    const sequence = ++accommodationSequence.current
    setAccommodationLoading(true)
    setAccommodationError('')
    try {
      const history = await allotmentsApi.listMine()
      if (sequence === accommodationSequence.current) setAllotment(activeAllotment(history))
    } catch (error) {
      if (sequence === accommodationSequence.current) {
        setAllotment(null)
        setAccommodationError(error instanceof Error ? error.message : 'Accommodation details could not be loaded.')
      }
    } finally {
      if (sequence === accommodationSequence.current) setAccommodationLoading(false)
    }
  }, [])

  const hasPending = !!ownRequests?.some((request) => request.status === 'Pending')
  const loadDestinations = useCallback(async () => {
    if (!studentView || !allotment || allotment.status !== 'active' || allotment.assignmentResolution !== 'verified' || hasPending) {
      setDestinations(null)
      setDestinationTotal(0)
      setDestinationError('')
      setDestinationLoading(false)
      return
    }
    const sequence = ++destinationSequence.current
    setDestinationLoading(true)
    setDestinationError('')
    try {
      const result = await transfersApi.availableBeds({ page: destinationPage, limit: DESTINATION_PAGE_SIZE })
      if (sequence !== destinationSequence.current) return
      setDestinations(result.data)
      setDestinationTotal(result.total)
      setSelectedBedId((current) => result.data.some((item) => item.bedId === current) ? current : '')
    } catch (error) {
      if (sequence === destinationSequence.current) {
        setDestinations(null)
        setDestinationError(error instanceof Error ? error.message : 'Eligible destination Beds could not be loaded.')
      }
    } finally {
      if (sequence === destinationSequence.current) setDestinationLoading(false)
    }
  }, [allotment, destinationPage, hasPending, studentView])

  useEffect(() => {
    if (!canViewTransfers(user?.role)) return
    void loadRequests()
    return () => { requestSequence.current += 1 }
  }, [loadRequests, user?.role])

  useEffect(() => {
    if (studentView) void loadAccommodation()
    return () => { accommodationSequence.current += 1 }
  }, [loadAccommodation, studentView])

  useEffect(() => {
    if (studentView && ownRequests !== null && !accommodationLoading) void loadDestinations()
    return () => { destinationSequence.current += 1 }
  }, [accommodationLoading, loadDestinations, ownRequests, studentView])

  const withAction = async (key: string, operation: () => Promise<void>) => {
    if (!actionGate.current.acquire()) return
    setBusyAction(key)
    setActionError(null)
    setNotice('')
    try { await operation() }
    catch (error) {
      setActionError({
        message: error instanceof Error ? error.message : 'The transfer action could not be completed.',
        conflict: error instanceof ApiError && error.status === 409,
      })
    } finally { actionGate.current.release(); setBusyAction('') }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!selectedBedId || !canSubmitTransfer(user?.role, allotment, hasPending)) return
    const bedId = selectedBedId
    void withAction('submit', async () => {
      await transfersApi.submit(bedId)
      setNotice('Your transfer request was submitted. The destination is not reserved until an authorized decision is made.')
      setSelectedBedId('')
      await loadRequests()
    })
  }

  const cancelRequest = () => {
    if (!cancelling || !canCancelTransfer(user?.role, cancelling)) return
    const request = cancelling
    void withAction(`cancel-${request._id}`, async () => {
      await transfersApi.cancel(request._id)
      setNotice('The pending transfer request was cancelled.')
      setCancelling(null)
      await loadRequests()
    })
  }

  const loadDetails = useCallback(async (requested: TransferRequest) => {
    const sequence = ++detailSequence.current
    setDetail({ request: requested, source: null, currentAccommodation: null, destination: null, historicalDestination: null })
    setDetailLoading(true)
    setDetailError('')
    try {
      const [request, history, rooms, hostels] = await Promise.all([
        transfersApi.get(requested._id),
        allotmentsApi.listForStudent(requested.studentId),
        roomsApi.list({ includeArchived: true }),
        hostelsApi.list(),
      ])
      const inventories: Array<{ room: Room; beds: Bed[] }> = []
      for (let index = 0; index < rooms.length; index += 8) {
        const chunk = rooms.slice(index, index + 8)
        inventories.push(...await Promise.all(chunk.map(async (room) => ({ room, beds: (await bedsApi.listForRoom(room._id)).beds }))))
      }
      if (sequence !== detailSequence.current) return
      const located = inventories.flatMap(({ room, beds }) => {
        const bed = beds.find((item) => item._id === request.destinationBedId)
        if (!bed) return []
        const hostel = hostels.find((item: Hostel) => item._id === room.hostelId)
        return [{ bed, room, hostel }]
      })[0]
      setDetail({
        request,
        source: history.find((item) => item._id === request.sourceAllotmentId) ?? null,
        currentAccommodation: activeAllotment(history),
        destination: located ? {
          bedId: located.bed._id, bedLabel: located.bed.label, roomId: located.room._id,
          roomNumber: located.room.number, hostelId: located.room.hostelId,
          hostelName: located.hostel?.name ?? 'Hostel details unavailable',
        } : null,
        historicalDestination: history.find((item) => item.bed?._id === request.destinationBedId) ?? null,
      })
    } catch (error) {
      if (sequence === detailSequence.current) setDetailError(error instanceof Error ? error.message : 'Transfer details could not be loaded.')
    } finally {
      if (sequence === detailSequence.current) setDetailLoading(false)
    }
  }, [])

  const approveRequest = (request: TransferRequest) => {
    if (!canDecideTransfer(user?.role, request)) return
    void withAction(`approve-${request._id}`, async () => {
      const updated = await transfersApi.approve(request._id)
      setNotice('Transfer request approved. Accommodation details have been refreshed.')
      await Promise.all([loadRequests(), loadDetails(updated), ...(studentView ? [loadAccommodation()] : [])])
    })
  }

  const rejectRequest = () => {
    if (!rejecting || !canDecideTransfer(user?.role, rejecting) || !rejectionReason.trim()) return
    const request = rejecting
    void withAction(`reject-${request._id}`, async () => {
      await transfersApi.reject(request._id, rejectionReason)
      setNotice('Transfer request rejected.')
      setRejecting(null)
      setRejectionReason('')
      await loadRequests()
      if (detail?.request._id === request._id) await loadDetails({ ...request, status: 'Rejected', decisionReason: rejectionReason.trim() })
    })
  }

  if (!canViewTransfers(user?.role)) return <Alert tone="error" title="Access denied">Transfers are available to Students, Admin, Warden and Office Staff.</Alert>

  const requests = studentView ? ownRequests ?? [] : adminPage?.data ?? []
  const destinationByBedId = useMemo(() => new Map((destinations ?? []).map((item) => [item.bedId, transferDestinationLabel(item)])), [destinations])
  const maySubmit = canSubmitTransfer(user?.role, allotment, hasPending)

  return <div className="space-y-6">
    <PageHeader title={studentView ? 'My Transfers' : 'Transfer Requests'} description={studentView
      ? 'Request a move to another eligible Hostel, Room and Bed, and review transfer decisions.'
      : 'Review transfer requests and manage authorized decisions.'}
    actions={<Button variant="secondary" disabled={requestLoading || !!busyAction} onClick={() => { void loadRequests(); if (studentView) void loadAccommodation() }}>Refresh</Button>} />
    {actionError && <Alert tone="error" title={actionError.conflict ? 'Availability changed' : 'Transfer action failed'} onClose={() => setActionError(null)}>{actionError.message}</Alert>}
    {notice && <Alert tone="success" onClose={() => setNotice('')}>{notice}</Alert>}

    {studentView && <Card title="Current verified accommodation">
      {accommodationLoading ? <Spinner label="Loading accommodation" /> : accommodationError
        ? <Alert tone="error" title="Accommodation details could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadAccommodation()}>Retry</Button>}>{accommodationError}</Alert>
        : <AccommodationSummary allotment={allotment} />}
      {allotment?.assignmentResolution === 'legacy-unresolved' && <Alert tone="warning" title="Assignment needs verification">A transfer can be requested only from a verified Bed assignment.</Alert>}
    </Card>}

    {studentView && <Card title="Request a transfer">
      {hasPending && <Alert tone="warning" title="A transfer request is pending">Wait for the existing request to be decided or cancel it before submitting another.</Alert>}
      {!accommodationLoading && !accommodationError && !allotment && <Alert tone="warning">You need an active, verified accommodation assignment before requesting a transfer.</Alert>}
      {maySubmit && <Alert tone="info" title="Destination availability is not reserved">A Bed remains available to other students until an authorized reviewer approves your request. Availability is checked again at approval.</Alert>}
      {destinationError && <Alert tone="error" title="Eligible destination Beds could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadDestinations()}>Retry</Button>}>{destinationError}</Alert>}
      {destinationLoading && <Spinner label="Loading eligible destination Beds" />}
      {!destinationLoading && !destinationError && maySubmit && destinations?.length === 0 && destinationTotal === 0
        && <EmptyState icon="bed" title="No eligible destination Beds">There are currently no available destinations for this accommodation.</EmptyState>}
      <form onSubmit={submit} className="mt-4 space-y-4">
        <Field label="Destination Hostel, Room and Bed" required hint="Only eligible available Beds are listed.">
          {(props) => <Select {...props} value={selectedBedId} disabled={destinationLoading || !!busyAction || !maySubmit || !destinations?.length}
            onChange={(event) => setSelectedBedId(event.target.value)}>
            <option value="">Select a destination</option>
            {(destinations ?? []).map((item) => <option key={item.bedId} value={item.bedId}>{transferDestinationLabel(item)}</option>)}
          </Select>}
        </Field>
        {destinations && destinationTotal > DESTINATION_PAGE_SIZE && <div className="flex items-center justify-between text-sm">
          <Button type="button" size="sm" variant="secondary" disabled={destinationLoading || destinationPage <= 1}
            onClick={() => { setSelectedBedId(''); setDestinationPage((current) => current - 1) }}>Previous destinations</Button>
          <span>Page {destinationPage} · {destinationTotal} eligible Beds</span>
          <Button type="button" size="sm" variant="secondary" disabled={destinationLoading || destinationPage * DESTINATION_PAGE_SIZE >= destinationTotal}
            onClick={() => { setSelectedBedId(''); setDestinationPage((current) => current + 1) }}>Next destinations</Button>
        </div>}
        <Button type="submit" disabled={!maySubmit || !selectedBedId || !!busyAction || destinationLoading || !!destinationError}>
          {busyAction === 'submit' ? 'Submitting…' : 'Submit transfer request'}
        </Button>
      </form>
    </Card>}

    {!studentView && <Card title="Filter transfer requests">
      <Field label="Request status">
        {(props) => <Select {...props} value={filter} onChange={(event) => {
          setFilter((statuses as string[]).includes(event.target.value) ? event.target.value as TransferRequestStatus : '')
          setPageNumber(1)
        }}><option value="">All statuses</option>{statuses.map((status) => <option key={status} value={status}>{status}</option>)}</Select>}
      </Field>
      {!mayDecide && <p className="mt-3 text-sm text-muted">Office Staff access is read-only.</p>}
    </Card>}

    <Card title={studentView ? 'Transfer history' : 'Transfer queue'} pad={false}>
      {requestLoading ? <Spinner label="Loading transfer requests" /> : requestError
        ? <div className="p-5"><Alert tone="error" title="Transfer requests could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadRequests()}>Retry</Button>}>{requestError}</Alert></div>
        : requests.length === 0 ? <EmptyState icon="info" title={studentView ? 'No transfer requests yet' : 'No transfer requests'}>{studentView ? 'Your submitted requests and decisions will appear here.' : 'No requests match the selected status.'}</EmptyState>
        : <>
          <Table label={studentView ? 'My transfer history' : 'Transfer request queue'}>
            <thead><tr>{!studentView && <Th>Student ID</Th>}<Th>Destination</Th><Th>Submitted</Th><Th>Status</Th><Th>Decision</Th><Th>Reason</Th><Th>Actions</Th></tr></thead>
            <tbody>{requests.map((request) => <tr key={request._id}>
              {!studentView && <Td className="font-mono text-xs">{request.studentId}</Td>}
              <Td className="max-w-64">{destinationByBedId.get(request.destinationBedId) ?? `Bed ID ${request.destinationBedId}`}</Td>
              <Td className="whitespace-nowrap">{formatCampusTimestamp(request.createdAt)}</Td>
              <Td><Badge tone={transferStatusTone(request.status)}>{request.status}</Badge></Td>
              <Td className="whitespace-nowrap">{request.decidedAt ? formatCampusTimestamp(request.decidedAt) : request.cancelledAt ? formatCampusTimestamp(request.cancelledAt) : '—'}</Td>
              <Td className="max-w-56">{request.decisionReason || '—'}</Td>
              <Td><div className="flex flex-wrap gap-2">
                {!studentView && <Button size="sm" variant="secondary" disabled={!!busyAction} onClick={() => void loadDetails(request)}>Details</Button>}
                {canCancelTransfer(user?.role, request) && <Button size="sm" variant="secondary" disabled={!!busyAction} onClick={() => setCancelling(request)}>Cancel</Button>}
                {canDecideTransfer(user?.role, request) && <><Button size="sm" disabled={!!busyAction} onClick={() => approveRequest(request)}>{busyAction === `approve-${request._id}` ? 'Approving…' : 'Approve'}</Button>
                  <Button size="sm" variant="secondary" disabled={!!busyAction} onClick={() => { setRejecting(request); setRejectionReason('') }}>Reject</Button></>}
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

    {!studentView && detail && <Card title="Transfer request details" action={<Button size="sm" variant="secondary" onClick={() => { setDetail(null); setDetailError('') }}>Close</Button>}>
      {detailLoading ? <Spinner label="Loading transfer details" /> : detailError
        ? <Alert tone="error" title="Transfer details could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadDetails(detail.request)}>Retry</Button>}>{detailError}</Alert>
        : <div className="space-y-5">
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Student</dt><dd className="mt-1 text-sm">{detail.source?.student?.name ?? 'Name unavailable'} <span className="font-mono text-xs text-muted">({detail.request.studentId})</span></dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Request ID</dt><dd className="mt-1 break-all font-mono text-xs">{detail.request._id}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Status</dt><dd className="mt-1"><Badge tone={transferStatusTone(detail.request.status)}>{detail.request.status}</Badge></dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Submitted</dt><dd className="mt-1 text-sm">{formatCampusTimestamp(detail.request.createdAt)}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Decision</dt><dd className="mt-1 text-sm">{detail.request.decidedAt ? formatCampusTimestamp(detail.request.decidedAt) : detail.request.cancelledAt ? formatCampusTimestamp(detail.request.cancelledAt) : 'Not decided'}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Decision reason</dt><dd className="mt-1 text-sm">{detail.request.decisionReason || 'Not provided'}</dd></div>
          </dl>
          <div><h3 className="mb-3 text-sm font-bold">Source accommodation</h3>{detail.source
            ? <AccommodationSummary allotment={detail.source} />
            : <Alert tone="warning">The original source allotment is no longer available through the authorized allotment endpoint.</Alert>}</div>
          {detail.request.status === 'Approved' && <div><h3 className="mb-3 text-sm font-bold">Current accommodation after decision</h3>
            {detail.currentAccommodation ? <AccommodationSummary allotment={detail.currentAccommodation} />
              : <Alert tone="warning">No active accommodation was returned for this Student.</Alert>}</div>}
          <div><h3 className="mb-3 text-sm font-bold">Destination accommodation</h3>
            {detail.destination ? <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Hostel</dt><dd className="mt-1 text-sm">{detail.destination.hostelName}</dd></div>
              <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Room</dt><dd className="mt-1 text-sm">{detail.destination.roomNumber}</dd></div>
              <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Bed</dt><dd className="mt-1 text-sm">{detail.destination.bedLabel}</dd></div>
            </dl> : detail.historicalDestination
              ? <AccommodationSummary allotment={detail.historicalDestination} />
              : <p className="text-sm text-muted">Destination details are unavailable; Bed ID <span className="font-mono">{detail.request.destinationBedId}</span></p>}
          </div>
          {canDecideTransfer(user?.role, detail.request) && <div className="flex flex-wrap gap-2">
            <Button disabled={!!busyAction} onClick={() => approveRequest(detail.request)}>Approve request</Button>
            <Button variant="secondary" disabled={!!busyAction} onClick={() => { setRejecting(detail.request); setRejectionReason('') }}>Reject request</Button>
          </div>}
        </div>}
    </Card>}

    <Dialog open={!!rejecting} onClose={() => !busyAction && setRejecting(null)} title="Reject transfer request" footer={<>
      <Button variant="secondary" disabled={!!busyAction} onClick={() => setRejecting(null)}>Keep request pending</Button>
      <Button disabled={!!busyAction || !rejectionReason.trim()} onClick={rejectRequest}>{busyAction.startsWith('reject-') ? 'Rejecting…' : 'Confirm rejection'}</Button>
    </>}>
      <Field label="Reason for rejection" required hint="A reason is required to record this decision.">
        {(props) => <Textarea {...props} value={rejectionReason} maxLength={500} onChange={(event) => setRejectionReason(event.target.value)} />}
      </Field>
    </Dialog>
    <Dialog open={!!cancelling} onClose={() => !busyAction && setCancelling(null)} title="Cancel pending transfer" footer={<>
      <Button variant="secondary" disabled={!!busyAction} onClick={() => setCancelling(null)}>Keep request</Button>
      <Button disabled={!!busyAction} onClick={cancelRequest}>{busyAction.startsWith('cancel-') ? 'Cancelling…' : 'Confirm cancellation'}</Button>
    </>}>
      <p className="text-sm text-muted">Cancel this pending transfer request for Bed ID {cancelling?.destinationBedId}?</p>
    </Dialog>
  </div>
}
