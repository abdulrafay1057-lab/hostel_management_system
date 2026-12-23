import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Select, Spinner, Table, Td, Textarea, Th } from '../components/ui'
import { useAuth } from '../lib/auth-context'
import { hostelsApi, type Hostel } from '../lib/api'
import { formatCampusTimestamp } from '../lib/dates'
import { amountPaisaToInput, parsePkrAmountToPaisa } from '../lib/fees'
import {
  canManageServices, canViewServices, createServiceActionGate, hostelServicesApi, matchesService,
  requestActions, requestStatuses, serviceCategories, servicePriceLabel, serviceRequestsApi, validServiceText,
  type HostelService, type ServiceCategory, type ServiceInput, type ServiceRequest, type ServiceStatus,
} from '../lib/hostel-services'

const PAGE = 25
const blank: ServiceInput = { name: '', category: 'Mess', description: '', hostelId: '', opensAt: '08:00', closesAt: '18:00', availability: 'Available', pricePaisa: null }
const message = (error: unknown) => error instanceof Error ? error.message : 'The operation could not be completed.'
async function allPages<T>(load: (page: number) => Promise<{ data: T[]; total: number; limit: number }>) {
  const first = await load(1)
  const rows = [...first.data]
  for (let page = 2; (page - 1) * first.limit < first.total; page++) rows.push(...(await load(page)).data)
  return rows
}

export default function HostelServices() {
  const { user } = useAuth()
  const student = user?.role === 'student', manager = canManageServices(user?.role)
  const [services, setServices] = useState<HostelService[]>([])
  const [hostels, setHostels] = useState<Hostel[]>([])
  const [requests, setRequests] = useState<ServiceRequest[]>([])
  const [total, setTotal] = useState(0)
  const [counts, setCounts] = useState<Partial<Record<ServiceStatus, number>>>({})
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState<ServiceStatus | ''>('')
  const [hostel, setHostel] = useState('')
  const [category, setCategory] = useState('')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const gate = useRef(createServiceActionGate())
  const sequence = useRef(0)
  const [editing, setEditing] = useState<HostelService | 'new' | null>(null)
  const [form, setForm] = useState<ServiceInput>(blank)
  const [price, setPrice] = useState('')
  const [selected, setSelected] = useState<HostelService | null>(null)
  const [description, setDescription] = useState('')
  const [action, setAction] = useState<{ request: ServiceRequest; action: 'cancel' | 'approve' | 'reject' | 'start' | 'complete' } | null>(null)
  const [reason, setReason] = useState('')
  const [detail, setDetail] = useState<ServiceRequest | null>(null)
  const [tab, setTab] = useState<'catalogue' | 'requests'>('catalogue')
  const [formError, setFormError] = useState('')

  const refresh = useCallback(async () => {
    const current = ++sequence.current
    setLoading(true); setError('')
    try {
      const [catalogue, list, hostelList, summaries] = await Promise.all([
        allPages(p => hostelServicesApi.list({ page: p, limit: 100 })),
        serviceRequestsApi.list({ page, limit: PAGE, ...(status ? { status } : {}), ...(manager && hostel ? { hostelId: hostel } : {}) }),
        manager ? hostelsApi.list() : Promise.resolve([]),
        manager ? Promise.all(requestStatuses.map(async s => [s, (await serviceRequestsApi.list({ page: 1, limit: 1, status: s, ...(hostel ? { hostelId: hostel } : {}) })).total] as const)) : Promise.resolve([]),
      ])
      if (current !== sequence.current) return
      setServices(catalogue); setRequests(list.data); setTotal(list.total); setHostels(hostelList)
      setCounts(Object.fromEntries(summaries))
    } catch (e) { if (current === sequence.current) setError(message(e)) }
    finally { if (current === sequence.current) setLoading(false) }
  }, [page, status, manager, hostel])
  useEffect(() => {
    if (canViewServices(user?.role)) void refresh()
    return () => { sequence.current++ }
  }, [refresh, user?.role])

  const run = async (work: () => Promise<unknown>, success: string, close: () => void) => {
    if (!gate.current.acquire()) return
    setBusy(true); setActionError(''); setFeedback(''); setFormError('')
    try { await work(); close(); setFeedback(success); await refresh() }
    catch (e) { setActionError(message(e)); await refresh() }
    finally { gate.current.release(); setBusy(false) }
  }
  const openEditor = (service: HostelService | 'new') => {
    setActionError(''); setFormError(''); setEditing(service)
    setForm(service === 'new' ? { ...blank, hostelId: hostel } : {
      name: service.name, category: service.category, description: service.description, hostelId: service.hostelId,
      opensAt: service.opensAt, closesAt: service.closesAt, availability: service.availability, pricePaisa: service.pricePaisa,
    })
    setPrice(service === 'new' || service.pricePaisa === null ? '' : amountPaisaToInput(service.pricePaisa))
  }
  const saveService = (event: FormEvent) => {
    event.preventDefault()
    if (!manager || !editing) return
    const paisa = price.trim() === '' ? null : /^0(?:\.0{1,2})?$/.test(price.trim()) ? 0 : parsePkrAmountToPaisa(price)
    if (!validServiceText(form.name, 120) || !validServiceText(form.description, 2000) || !form.hostelId
      || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(form.opensAt) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(form.closesAt)
      || (price.trim() !== '' && paisa === null)) { setFormError('Enter valid service details, hours and an optional nonnegative PKR price.'); return }
    const payload = { ...form, name: form.name.trim(), description: form.description.trim(), pricePaisa: paisa }
    void run(() => {
      if (editing === 'new') return hostelServicesApi.create(payload)
      const { hostelId: _hostelId, ...changes } = payload
      return hostelServicesApi.edit(editing._id, changes)
    }, 'Service catalogue updated.', () => setEditing(null))
  }
  const submitRequest = (event: FormEvent) => {
    event.preventDefault()
    if (!student || !selected) return
    if (!validServiceText(description, 4000)) { setFormError('Enter a plain-text description of up to 4,000 characters.'); return }
    void run(() => serviceRequestsApi.submit(selected._id, description), 'Request submitted.', () => { setSelected(null); setDescription('') })
  }
  const confirmAction = () => {
    if (!action || !requestActions(user?.role, action.request.status).includes(action.action)) return
    if (action.action === 'reject' && !validServiceText(reason, 1000)) { setFormError('A valid rejection reason is required.'); return }
    void run(() => serviceRequestsApi.act(action.request._id, action.action, reason), 'Request updated.', () => { setAction(null); setReason('') })
  }
  const visible = services.filter(s => matchesService(s, search, category) && (!hostel || s.hostelId === hostel))
  const serviceName = (id: string) => services.find(s => s._id === id)?.name ?? 'Service details unavailable'
  const hostelName = (id: string) => hostels.find(h => h._id === id)?.name ?? 'Hostel'
  if (!canViewServices(user?.role)) return <Alert tone="error">Access denied.</Alert>
  return <div className="space-y-6">
    <PageHeader title="Hostel Services" description="Browse the catalogue and manage service requests." actions={<Button variant="secondary" disabled={loading || busy} onClick={() => void refresh()}>Refresh</Button>} />
    {feedback && <Alert tone="success" onClose={() => setFeedback('')}>{feedback}</Alert>}
    {actionError && <Alert tone="error" onClose={() => setActionError('')}>{actionError}</Alert>}
    {error && <Alert tone="error" title="Services could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void refresh()}>Retry</Button>}>{error}</Alert>}
    <div className="flex flex-wrap gap-2">
      <Button variant={tab === 'catalogue' ? 'primary' : 'secondary'} onClick={() => setTab('catalogue')}>Catalogue</Button>
      <Button variant={tab === 'requests' ? 'primary' : 'secondary'} onClick={() => setTab('requests')}>{student ? 'My Requests' : 'Request management'}</Button>
    </div>
    {loading ? <Spinner label="Loading Hostel Services" /> : !error && <>
      {tab === 'catalogue' ? <>
        <Card title="Catalogue filters" action={manager && <Button onClick={() => openEditor('new')}>Create service</Button>}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Search">{p => <Input {...p} value={search} onChange={e => setSearch(e.target.value)} placeholder="Search services" />}</Field>
            <Field label="Category">{p => <Select {...p} value={category} onChange={e => setCategory(e.target.value)}><option value="">All categories</option>{serviceCategories.map(c => <option key={c}>{c}</option>)}</Select>}</Field>
            {manager && <Field label="Hostel">{p => <Select {...p} value={hostel} onChange={e => { setHostel(e.target.value); setPage(1) }}><option value="">All Hostels</option>{hostels.map(h => <option key={h._id} value={h._id}>{h.name}</option>)}</Select>}</Field>}
          </div>
        </Card>
        {!visible.length ? <EmptyState icon="info" title="No services found">No services match the current filters.</EmptyState> :
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{visible.map(s => <Card key={s._id} title={s.name}>
            <div className="space-y-3 text-sm">
              <div className="flex flex-wrap gap-2"><Badge tone="slate">{s.category}</Badge><Badge tone={s.availability === 'Available' ? 'green' : 'amber'}>{s.availability}</Badge></div>
              {manager && <p className="text-muted">{hostelName(s.hostelId)}</p>}
              <p className="whitespace-pre-wrap">{s.description}</p>
              <p>Hours · {s.opensAt} – {s.closesAt}</p>
              <p>Informational price · {servicePriceLabel(s.pricePaisa)}</p>
              {manager ? <Button variant="secondary" size="sm" disabled={busy} onClick={() => openEditor(s)}>Edit / availability</Button>
                : <Button size="sm" disabled={busy || s.availability !== 'Available'} onClick={() => { setSelected(s); setDescription(''); setFormError(''); setActionError('') }}>Request service</Button>}
            </div>
          </Card>)}</div>}
      </> : <>
        {manager && <Card title="Request summary"><div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">{requestStatuses.map(s => <div key={s} className="rounded-xl bg-canvas p-3"><p className="text-xs text-muted">{s}</p><p className="text-xl font-semibold">{counts[s] ?? '—'}</p></div>)}</div></Card>}
        <Card title="Request filters"><div className="grid gap-4 sm:grid-cols-2">
          <Field label="Status">{p => <Select {...p} value={status} onChange={e => { setStatus(e.target.value as ServiceStatus | ''); setPage(1) }}><option value="">All statuses</option>{requestStatuses.map(s => <option key={s}>{s}</option>)}</Select>}</Field>
          {manager && <Field label="Hostel">{p => <Select {...p} value={hostel} onChange={e => { setHostel(e.target.value); setPage(1) }}><option value="">All Hostels</option>{hostels.map(h => <option key={h._id} value={h._id}>{h.name}</option>)}</Select>}</Field>}
        </div></Card>
        <Card title={student ? 'My Requests' : 'Service request queue'} pad={false}>
          {!requests.length ? <EmptyState icon="info" title="No requests found">No requests match the current filters.</EmptyState> :
            <Table label="Service requests"><thead><tr><Th>Service</Th>{manager && <Th>Student</Th>}<Th>Submitted</Th><Th>Status</Th><Th>Actions</Th></tr></thead>
              <tbody>{requests.map(r => <tr key={r._id}>
                <Td>{serviceName(r.serviceId)}</Td>{manager && <Td className="font-mono text-xs">{r.studentId}</Td>}
                <Td>{formatCampusTimestamp(r.requestedAt)}</Td><Td><Badge tone={r.status === 'Pending' ? 'amber' : r.status === 'Rejected' ? 'red' : r.status === 'Cancelled' ? 'slate' : 'green'}>{r.status}</Badge></Td>
                <Td><div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={() => setDetail(r)}>History</Button>
                  {requestActions(user?.role, r.status).map(a => <Button key={a} size="sm" variant="secondary" disabled={busy} onClick={() => { setAction({ request: r, action: a }); setReason(''); setFormError(''); setActionError('') }}>{a[0].toUpperCase() + a.slice(1)}</Button>)}</div></Td>
              </tr>)}</tbody></Table>}
          <div className="flex items-center justify-between border-t border-line p-4 text-sm"><Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</Button><span>Page {page} · {total} requests</span><Button size="sm" variant="secondary" disabled={page * PAGE >= total} onClick={() => setPage(p => p + 1)}>Next</Button></div>
        </Card>
      </>}
    </>}
    <Dialog open={!!editing} title={editing === 'new' ? 'Create service' : 'Edit service'} onClose={() => !busy && setEditing(null)}>
      <form className="space-y-3" onSubmit={saveService}>
        {formError && <Alert tone="error">{formError}</Alert>}
        <Field label="Name" required>{p => <Input {...p} maxLength={120} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />}</Field>
        <Field label="Hostel" required>{p => <Select {...p} disabled={editing !== 'new'} value={form.hostelId} onChange={e => setForm({ ...form, hostelId: e.target.value })}><option value="">Select Hostel</option>{hostels.filter(h => h.status === 'Active' || h._id === form.hostelId).map(h => <option key={h._id} value={h._id}>{h.name}</option>)}</Select>}</Field>
        <Field label="Category">{p => <Select {...p} value={form.category} onChange={e => setForm({ ...form, category: e.target.value as ServiceCategory })}>{serviceCategories.map(c => <option key={c}>{c}</option>)}</Select>}</Field>
        <Field label="Description" required>{p => <Textarea {...p} maxLength={2000} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />}</Field>
        <div className="grid grid-cols-2 gap-3">{(['opensAt', 'closesAt'] as const).map(k => <Field key={k} label={k === 'opensAt' ? 'Opens' : 'Closes'}>{p => <Input {...p} type="time" value={form[k]} onChange={e => setForm({ ...form, [k]: e.target.value })} />}</Field>)}</div>
        <Field label="Informational price in PKR" hint="Optional. No payment or liability is created.">{p => <Input {...p} value={price} inputMode="decimal" onChange={e => setPrice(e.target.value)} />}</Field>
        <Field label="Availability">{p => <Select {...p} value={form.availability} onChange={e => setForm({ ...form, availability: e.target.value as ServiceInput['availability'] })}><option>Available</option><option>Unavailable</option></Select>}</Field>
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save service'}</Button>
      </form>
    </Dialog>
    <Dialog open={!!selected} title={'Request ' + (selected?.name ?? 'service')} onClose={() => !busy && setSelected(null)}>
      <form className="space-y-3" onSubmit={submitRequest}>
        {formError && <Alert tone="error">{formError}</Alert>}
        <Field label="Request description" required>{p => <Textarea {...p} maxLength={4000} value={description} onChange={e => setDescription(e.target.value)} />}</Field>
        <Button type="submit" disabled={busy || !description.trim()}>{busy ? 'Submitting…' : 'Submit request'}</Button>
      </form>
    </Dialog>
    <Dialog open={!!action} title="Confirm request action" onClose={() => !busy && setAction(null)} footer={<>
      <Button variant="secondary" disabled={busy} onClick={() => setAction(null)}>Back</Button>
      <Button disabled={busy || (action?.action === 'reject' && !reason.trim())} onClick={confirmAction}>{busy ? 'Processing…' : 'Confirm'}</Button>
    </>}>
      <p>Confirm {action?.action} for this request?</p>
      {formError && <Alert tone="error">{formError}</Alert>}
      {action?.action === 'reject' && <Field label="Rejection reason" required>{p => <Textarea {...p} maxLength={1000} value={reason} onChange={e => setReason(e.target.value)} />}</Field>}
    </Dialog>
    <Dialog open={!!detail} title="Request history" onClose={() => setDetail(null)}>
      <p className="whitespace-pre-wrap text-sm">{detail?.description}</p>
      <ol className="mt-3 space-y-2">{detail?.statusHistory.map((entry, i) => <li key={i} className="rounded-lg bg-canvas p-3 text-sm"><strong>{entry.status}</strong> · {formatCampusTimestamp(entry.at)}{entry.reason && <p>{entry.reason}</p>}</li>)}</ol>
    </Dialog>
  </div>
}
