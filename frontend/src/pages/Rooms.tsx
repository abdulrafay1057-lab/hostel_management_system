import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, Dialog, EmptyState, FilterSelect, Input, PageHeader, Select, Table, Td, Th, Field } from '../components/ui'
import { roomsApi, type Room } from '../lib/api'
import { useStudents } from '../lib/students-context'
import { useAuth } from '../lib/auth-context'

export default function Rooms() {
  const { user } = useAuth()
  const isStudent = user?.role === 'student'
  const { students, reload: reloadStudents } = useStudents()
  const [rooms, setRooms] = useState<Room[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [status, setStatus] = useState('')
  const [type, setType] = useState('')
  const [sel, setSel] = useState<Room | null>(null)
  const [mode, setMode] = useState<'detail' | 'assign' | 'block'>('detail')
  const [adding, setAdding] = useState(false)
  const [newRoom, setNewRoom] = useState({ number: '', type: 'Double' as Room['type'], floor: '1', capacity: '2' })
  const [pick, setPick] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  const load = useCallback(() => {
    setLoading(true)
    setLoadError('')
    roomsApi.list().then(setRooms).catch((e) => setLoadError(e.message || 'Room information could not be loaded.')).finally(() => setLoading(false))
  }, [])

  useEffect(load, [load])

  const rows = rooms.filter((r) => (!status || r.status === status) && (!type || r.type === type))
  const open = (r: Room, m: typeof mode) => { setSel(r); setMode(m); setPick('') }
  const free = (r: Room) => r.capacity - r.occupied - r.unavailable
  const unassigned = students.filter((s) => !s.roomNumber)

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newRoom.number.trim() || Number(newRoom.floor) < 1 || Number(newRoom.capacity) < 1) {
      setErr('Enter a valid room number, floor, and capacity.')
      return
    }
    setBusy(true)
    setErr('')
    try {
      const created = await roomsApi.create({
        number: newRoom.number.trim(),
        type: newRoom.type,
        floor: Number(newRoom.floor),
        capacity: Number(newRoom.capacity),
      })
      setMsg(`Room ${created.number} (${created.type}) created.`)
      setAdding(false)
      setNewRoom({ number: '', type: 'Double', floor: '1', capacity: '2' })
      load()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  const handleAssign = async () => {
    if (!sel || !pick) return
    setBusy(true)
    setErr('')
    try {
      const res = await roomsApi.assign(sel.number, pick)
      setMsg(res.message)
      setSel(null)
      load()
      reloadStudents()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  const handleBlock = async () => {
    if (!sel) return
    setBusy(true)
    setErr('')
    try {
      const res = await roomsApi.blockBed(sel.number)
      setMsg(res.message)
      setSel(null)
      load()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  const handleRelease = async (r: Room) => {
    setBusy(true)
    setErr('')
    try {
      const res = await roomsApi.releaseBed(r.number)
      setMsg(res.message)
      load()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        title={isStudent ? 'My Room' : 'Rooms & beds'}
        description={isStudent ? 'View your current room assignment.' : 'Capacity and availability across the hostel.'}
        actions={!isStudent && <Button icon="plus" onClick={() => setAdding(true)}>Add room</Button>}
      />
      {err && <Alert tone="error" onClose={() => setErr('')}>{err}</Alert>}
      {msg && <Alert tone="success" onClose={() => setMsg('')}>{msg}</Alert>}
      <Card pad={false}>
        {!isStudent && <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row">
          <FilterSelect label="Status" value={status} onChange={setStatus} options={['Available', 'Full', 'Maintenance']} />
          <FilterSelect label="Type" value={type} onChange={setType} options={['Single', 'Double', 'Triple', 'Dorm']} />
        </div>}
        {loading ? (
          <div className="p-8 text-center text-sm text-muted">Loading rooms…</div>
        ) : loadError ? (
          <div className="p-5"><Alert tone="error" title={isStudent ? 'Your room information could not be loaded' : 'Could not load rooms'} action={<Button size="sm" variant="secondary" onClick={load}>Retry</Button>}>{loadError}</Alert></div>
        ) : rows.length === 0 ? (
          isStudent
            ? <EmptyState icon="bed" title="No room assigned">There is no room assignment linked to your account yet. Contact hostel staff if you think this is an error.</EmptyState>
            : <EmptyState icon="bed" title="No rooms match">Change the filters or add a new room.</EmptyState>
        ) : (
          <Table label="Rooms">
            <thead><tr><Th>Room</Th><Th>Type</Th><Th>Floor</Th><Th>Capacity</Th><Th>Occupied</Th><Th>Available</Th><Th>Status</Th>{!isStudent && <Th className="text-right">Actions</Th>}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.number} className="hover:bg-canvas/60">
                  <Td><button className="font-bold text-brand-700 hover:underline" onClick={() => open(r, 'detail')}>Room {r.number}</button></Td>
                  <Td>{r.type}</Td><Td>{r.floor}</Td><Td>{r.capacity}</Td><Td>{r.occupied}</Td><Td>{free(r)}</Td>
                  <Td><Badge>{r.status}</Badge></Td>
                  {!isStudent && <Td>
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="secondary" disabled={free(r) < 1 || busy} onClick={() => open(r, 'assign')}>Assign student</Button>
                      {r.unavailable > 0 && (
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => handleRelease(r)}>Release bed</Button>
                      )}
                      <Button size="sm" variant="ghost" disabled={free(r) < 1 || busy} onClick={() => open(r, 'block')}>Mark bed unavailable</Button>
                    </div>
                  </Td>}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {!isStudent && <Dialog open={adding} onClose={() => setAdding(false)} title="Add a new room"
        footer={<><Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button><Button disabled={busy} onClick={handleCreateRoom}>{busy ? 'Creating…' : 'Create room'}</Button></>}>
        <form onSubmit={handleCreateRoom} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Room number" required>{(p) => <Input {...p} value={newRoom.number} onChange={(e) => setNewRoom({ ...newRoom, number: e.target.value })} placeholder="e.g. 204" />}</Field>
            <Field label="Room type" required>
              {(p) => (
                <Select {...p} value={newRoom.type} onChange={(e) => setNewRoom({ ...newRoom, type: e.target.value as Room['type'] })}>
                  <option value="Single">Single</option>
                  <option value="Double">Double</option>
                  <option value="Triple">Triple</option>
                  <option value="Dorm">Dorm</option>
                </Select>
              )}
            </Field>
            <Field label="Floor" required>{(p) => <Input {...p} type="number" min="1" value={newRoom.floor} onChange={(e) => setNewRoom({ ...newRoom, floor: e.target.value })} />}</Field>
            <Field label="Capacity (beds)" required>{(p) => <Input {...p} type="number" min="1" max="20" value={newRoom.capacity} onChange={(e) => setNewRoom({ ...newRoom, capacity: e.target.value })} />}</Field>
          </div>
        </form>
      </Dialog>}

      <Dialog open={!!sel && mode === 'detail'} onClose={() => setSel(null)} title={`Room ${sel?.number} details`}
        footer={sel && <>{!isStudent && <Button variant="secondary" disabled={free(sel) < 1} onClick={() => setMode('assign')}>Assign student</Button>}<Button onClick={() => setSel(null)}>Done</Button></>}>
        {sel && (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-2 gap-3">
              {[['Type', sel.type], ['Floor', String(sel.floor)], ['Capacity', `${sel.capacity} beds`], ['Unavailable', `${sel.unavailable} beds`]].map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="font-semibold">{v}</dd></div>)}
            </dl>
            {!isStudent && <div><p className="mb-1 font-semibold">Occupants</p>{sel.occupants.length ? <ul className="list-inside list-disc text-muted">{sel.occupants.map((o) => <li key={o}>{o}</li>)}</ul> : <p className="text-muted">Empty.</p>}</div>}
          </div>
        )}
      </Dialog>
      {!isStudent && <Dialog open={!!sel && mode === 'assign'} onClose={() => setSel(null)} title={`Assign student to room ${sel?.number}`}
        footer={<><Button variant="secondary" onClick={() => setSel(null)}>Cancel</Button><Button disabled={!pick || busy} onClick={handleAssign}>{busy ? 'Assigning…' : 'Assign'}</Button></>}>
        <Field label="Student" required hint={unassigned.length ? 'Students without a room, from the live student list.' : 'No unassigned students found in the live list.'}>
          {(p) => <Select {...p} value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Select a student</option>{unassigned.map((s) => <option key={s._id} value={s._id}>{s.name} ({s.registrationNumber})</option>)}</Select>}
        </Field>
      </Dialog>}
      {!isStudent && <Dialog open={!!sel && mode === 'block'} onClose={() => setSel(null)} title={`Mark a bed unavailable in room ${sel?.number}?`}
        footer={<><Button variant="secondary" onClick={() => setSel(null)}>Cancel</Button><Button variant="danger" disabled={busy} onClick={handleBlock}>{busy ? 'Saving…' : 'Mark unavailable'}</Button></>}>
        <p className="text-sm">The bed will no longer count toward available capacity until it is released.</p>
      </Dialog>}
    </>
  )
}
