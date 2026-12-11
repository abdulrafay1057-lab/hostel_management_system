import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Badge, Button, Card, EmptyState, Field, PageHeader, Select, Table, Td, Textarea, Th } from '../components/ui'
import { maintenanceApi, roomsApi, type Room, type Ticket } from '../lib/api'
import { fmtDate } from '../lib/sample'
import { useAuth } from '../lib/auth-context'
import { canLoadOperationalRecords } from '../lib/router'

const blank = { room: '', issue: '', priority: 'Medium', status: 'Open' }

export default function Maintenance() {
  const { user } = useAuth()
  const isStudent = user?.role === 'student'
  const canManage = canLoadOperationalRecords(user?.role)
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [rooms, setRooms] = useState<Room[]>([])
  const [loading, setLoading] = useState(true)
  const [roomsLoading, setRoomsLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [roomsError, setRoomsError] = useState('')
  const [f, setF] = useState(blank)
  const [editing, setEditing] = useState<Ticket | null>(null)
  const [errs, setErrs] = useState<{ room?: string; issue?: string }>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [cancellingId, setCancellingId] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const loadTickets = useCallback(() => {
    setLoading(true)
    setLoadError('')
    maintenanceApi.list()
      .then(setTickets)
      .catch((e) => setLoadError(e.message || 'Maintenance requests could not be loaded.'))
      .finally(() => setLoading(false))
  }, [])

  const loadRooms = useCallback(() => {
    setRoomsLoading(true)
    setRoomsError('')
    setRooms([])
    roomsApi.list()
      .then(setRooms)
      .catch((e) => setRoomsError(e.message || 'Room choices could not be loaded.'))
      .finally(() => setRoomsLoading(false))
  }, [])

  const load = useCallback(() => {
    loadTickets()
    loadRooms()
  }, [loadRooms, loadTickets])

  useEffect(load, [load])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submittingRef.current) return
    const er = { room: f.room ? undefined : 'Select the room or area.', issue: f.issue.trim().length >= 5 ? undefined : 'Describe the issue in a few words.' }
    setErrs(er)
    if (er.room || er.issue) return

    submittingRef.current = true
    setBusy(true)
    setErr('')
    try {
      if (editing && editing._id) {
        await maintenanceApi.update(editing._id, {
          room: f.room,
          issue: f.issue.trim(),
          priority: f.priority as Ticket['priority'],
          status: f.status as Ticket['status'],
        })
        setMsg(`Request ${editing.id} updated.`)
      } else {
        const created = isStudent
          ? await maintenanceApi.createForStudent({ room: f.room, issue: f.issue.trim() })
          : await maintenanceApi.create({ room: f.room, issue: f.issue.trim(), priority: f.priority as Ticket['priority'] })
        setMsg(`Request ${created.id} submitted.`)
      }
      setEditing(null)
      setF(blank)
      load()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      submittingRef.current = false
      setBusy(false)
    }
  }

  const cancelOwnRequest = async (ticket: Ticket) => {
    if (!isStudent || ticket.status !== 'Open' || !ticket._id || cancellingId === ticket._id) return
    setCancellingId(ticket._id)
    setErr('')
    try {
      await maintenanceApi.cancel(ticket._id)
      setMsg(`Request ${ticket.id} cancelled.`)
      load()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setCancellingId(null)
    }
  }

  return (
    <>
      <PageHeader title={isStudent ? 'My Maintenance' : 'Maintenance'} description={isStudent ? 'View your requests or report a maintenance issue.' : 'Track and resolve room issues.'} />
      {err && <Alert tone="error" onClose={() => setErr('')}>{err}</Alert>}
      {msg && <Alert tone="success" onClose={() => setMsg('')}>{msg}</Alert>}
      <div className={`grid gap-6 ${canManage ? 'xl:grid-cols-3' : ''}`}>
        <Card pad={false} className="xl:col-span-2">
          {loading ? (
            <div className="p-8 text-center text-sm text-muted">Loading requests…</div>
          ) : loadError ? (
            <div className="p-5"><Alert tone="error" title="Maintenance information could not be loaded" action={<Button size="sm" variant="secondary" onClick={load}>Retry</Button>}>{loadError}</Alert></div>
          ) : tickets.length === 0 ? (
            <EmptyState icon="wrench" title={isStudent ? 'No requests yet' : 'No requests'}>{isStudent ? 'Maintenance requests you submit will appear here.' : 'Everything is in working order.'}</EmptyState>
          ) : (
            <Table label="Maintenance requests">
              <thead><tr><Th>ID</Th><Th>Room</Th><Th>Issue</Th><Th>Priority</Th><Th>Reported</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
              <tbody>
                {tickets.map((t) => (
                  <tr key={t.id}>
                    <Td className="font-mono text-xs">{t.id}</Td><Td>{t.room}</Td><Td className="min-w-48">{t.issue}</Td>
                    <Td><Badge>{t.priority}</Badge></Td><Td className="whitespace-nowrap">{fmtDate(t.date)}</Td><Td><Badge>{t.status}</Badge></Td>
                    <Td className="text-right">{canManage ? <Button size="sm" variant="secondary" onClick={() => { setEditing(t); setF({ room: t.room, issue: t.issue, priority: t.priority, status: t.status }); setErrs({}) }}>Update</Button> : isStudent && t.status === 'Open' ? <Button size="sm" variant="secondary" disabled={cancellingId === t._id} onClick={() => cancelOwnRequest(t)}>{cancellingId === t._id ? 'Cancelling…' : 'Cancel request'}</Button> : <span className="text-muted">—</span>}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        <Card title={editing ? `Update ${editing.id}` : 'Submit a request'}>
          <form onSubmit={submit} noValidate className="mt-4 space-y-4">
            {roomsError && <Alert tone="error" title="Room choices could not be loaded" action={<Button size="sm" variant="secondary" disabled={roomsLoading} onClick={loadRooms}>{roomsLoading ? 'Loading…' : 'Retry room list'}</Button>}>{roomsError} You can retry the room list or choose a common area.</Alert>}
            <Field label="Room or area" required error={errs.room}>
              {(p) => <Select {...p} value={f.room} onChange={(e) => setF({ ...f, room: e.target.value })} disabled={roomsLoading}><option value="">{roomsLoading ? 'Loading room choices…' : 'Select'}</option>{[...rooms.map((r) => r.number), 'Laundry', 'Kitchen', 'Common room'].map((r) => <option key={r}>{r}</option>)}</Select>}
            </Field>
            <Field label="Issue" required error={errs.issue}>{(p) => <Textarea {...p} value={f.issue} onChange={(e) => setF({ ...f, issue: e.target.value })} placeholder="What needs fixing?" />}</Field>
            {canManage && <Field label="Priority" required>{(p) => <Select {...p} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}><option>High</option><option>Medium</option><option>Low</option></Select>}</Field>}
            {editing && canManage && <Field label="Status" required>{(p) => <Select {...p} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option>Open</option><option>In progress</option><option>Resolved</option></Select>}</Field>}
            <div className="flex gap-2">
              <Button type="submit" disabled={busy} className="flex-1">{busy ? 'Saving…' : editing ? 'Save update' : 'Submit request'}</Button>
              {editing && <Button type="button" variant="secondary" onClick={() => { setEditing(null); setF(blank) }}>Cancel</Button>}
            </div>
          </form>
        </Card>
      </div>
    </>
  )
}
