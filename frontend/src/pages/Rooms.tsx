import { useState } from 'react'
import { Alert, Badge, Button, Card, Dialog, EmptyState, FilterSelect, PageHeader, SampleNotice, Select, Table, Td, Th, Field } from '../components/ui'
import { sampleRooms, type Room } from '../lib/sample'
import { useStudents } from '../lib/students-context'

export default function Rooms() {
  const { students } = useStudents()
  const [rooms, setRooms] = useState(sampleRooms)
  const [status, setStatus] = useState('')
  const [type, setType] = useState('')
  const [sel, setSel] = useState<Room | null>(null)
  const [mode, setMode] = useState<'detail' | 'assign' | 'block'>('detail')
  const [pick, setPick] = useState('')
  const [msg, setMsg] = useState('')

  const rows = rooms.filter((r) => (!status || r.status === status) && (!type || r.type === type))
  const open = (r: Room, m: typeof mode) => { setSel(r); setMode(m); setPick('') }
  const free = (r: Room) => r.capacity - r.occupied - r.unavailable

  const update = (fn: (r: Room) => Room, text: string) => {
    setRooms(rooms.map((r) => (r.number === sel!.number ? fn(r) : r)))
    setMsg(text)
    setSel(null)
  }
  const unassigned = students.filter((s) => !s.roomNumber)

  return (
    <>
      <PageHeader title="Rooms & beds" description="Capacity and availability across the hostel." />
      <SampleNotice>Rooms are placeholders. Assigning or blocking a bed only changes this screen and is lost on refresh.</SampleNotice>
      {msg && <Alert tone="success" onClose={() => setMsg('')}>{msg} (sample only, nothing saved)</Alert>}
      <Card pad={false}>
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row">
          <FilterSelect label="Status" value={status} onChange={setStatus} options={['Available', 'Full', 'Maintenance']} />
          <FilterSelect label="Type" value={type} onChange={setType} options={['Single', 'Double', 'Triple', 'Dorm']} />
        </div>
        {rows.length === 0 ? <EmptyState icon="bed" title="No rooms match">Change the filters to see more rooms.</EmptyState> : (
          <Table label="Rooms">
            <thead><tr><Th>Room</Th><Th>Type</Th><Th>Capacity</Th><Th>Occupied</Th><Th>Available</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.number} className="hover:bg-canvas/60">
                  <Td><button className="font-bold text-brand-700 hover:underline" onClick={() => open(r, 'detail')}>Room {r.number}</button></Td>
                  <Td>{r.type}</Td><Td>{r.capacity}</Td><Td>{r.occupied}</Td><Td>{free(r)}</Td>
                  <Td><Badge>{r.status}</Badge></Td>
                  <Td>
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="secondary" disabled={free(r) < 1} onClick={() => open(r, 'assign')}>Assign student</Button>
                      <Button size="sm" variant="ghost" disabled={free(r) < 1} onClick={() => open(r, 'block')}>Mark bed unavailable</Button>
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Dialog open={!!sel && mode === 'detail'} onClose={() => setSel(null)} title={`Room ${sel?.number} details`}
        footer={sel && <><Button variant="secondary" disabled={free(sel) < 1} onClick={() => setMode('assign')}>Assign student</Button><Button onClick={() => setSel(null)}>Done</Button></>}>
        {sel && (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-2 gap-3">
              {[['Type', sel.type], ['Floor', String(sel.floor)], ['Capacity', `${sel.capacity} beds`], ['Unavailable', `${sel.unavailable} beds`]].map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="font-semibold">{v}</dd></div>)}
            </dl>
            <div><p className="mb-1 font-semibold">Occupants</p>{sel.occupants.length ? <ul className="list-inside list-disc text-muted">{sel.occupants.map((o) => <li key={o}>{o}</li>)}</ul> : <p className="text-muted">Empty.</p>}</div>
          </div>
        )}
      </Dialog>
      <Dialog open={!!sel && mode === 'assign'} onClose={() => setSel(null)} title={`Assign student to room ${sel?.number}`}
        footer={<><Button variant="secondary" onClick={() => setSel(null)}>Cancel</Button><Button disabled={!pick} onClick={() => update((r) => ({ ...r, occupied: r.occupied + 1, occupants: [...r.occupants, pick], status: free(r) - 1 < 1 ? 'Full' : r.status }), `${pick} assigned to room ${sel?.number}.`)}>Assign</Button></>}>
        <Field label="Student" required hint={unassigned.length ? 'Students without a room, from the live student list.' : 'No unassigned students found in the live list.'}>
          {(p) => <Select {...p} value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Select a student</option>{unassigned.map((s) => <option key={s._id}>{s.name}</option>)}</Select>}
        </Field>
      </Dialog>
      <Dialog open={!!sel && mode === 'block'} onClose={() => setSel(null)} title={`Mark a bed unavailable in room ${sel?.number}?`}
        footer={<><Button variant="secondary" onClick={() => setSel(null)}>Cancel</Button><Button variant="danger" onClick={() => update((r) => ({ ...r, unavailable: r.unavailable + 1, status: free(r) - 1 < 1 ? 'Full' : r.status }), `One bed in room ${sel?.number} marked unavailable.`)}>Mark unavailable</Button></>}>
        <p className="text-sm">The bed will no longer count toward available capacity until it is released.</p>
      </Dialog>
    </>
  )
}
