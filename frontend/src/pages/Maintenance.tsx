import { useState } from 'react'
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, SampleNotice, Select, Table, Td, Textarea, Th } from '../components/ui'
import { fmtDate, sampleRooms, sampleTickets, type Ticket } from '../lib/sample'

const blank = { room: '', issue: '', priority: 'Medium', status: 'Open' }

export default function Maintenance() {
  const [tickets, setTickets] = useState<Ticket[]>(sampleTickets)
  const [f, setF] = useState(blank)
  const [editing, setEditing] = useState<string | null>(null)
  const [errs, setErrs] = useState<{ room?: string; issue?: string }>({})
  const [msg, setMsg] = useState('')

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const er = { room: f.room ? undefined : 'Select the room or area.', issue: f.issue.trim().length >= 5 ? undefined : 'Describe the issue in a few words.' }
    setErrs(er)
    if (er.room || er.issue) return
    if (editing) {
      setTickets(tickets.map((t) => (t.id === editing ? { ...t, ...f, priority: f.priority as Ticket['priority'], status: f.status as Ticket['status'] } : t)))
      setMsg(`Request ${editing} updated.`)
    } else {
      const id = 'MR-' + (32 + tickets.length - sampleTickets.length)
      setTickets([{ id, ...f, date: new Date().toISOString().slice(0, 10), priority: f.priority as Ticket['priority'], status: 'Open' }, ...tickets])
      setMsg(`Request ${id} submitted.`)
    }
    setEditing(null)
    setF(blank)
  }

  return (
    <>
      <PageHeader title="Maintenance" description="Track and resolve room issues." />
      <SampleNotice>Requests exist only in this browser session. No maintenance API is connected yet.</SampleNotice>
      {msg && <Alert tone="success" onClose={() => setMsg('')}>{msg} (sample only, nothing saved)</Alert>}
      <div className="grid gap-6 xl:grid-cols-3">
        <Card pad={false} className="xl:col-span-2">
          {tickets.length === 0 ? <EmptyState icon="wrench" title="No requests">Everything is in working order.</EmptyState> : (
            <Table label="Maintenance requests">
              <thead><tr><Th>ID</Th><Th>Room</Th><Th>Issue</Th><Th>Priority</Th><Th>Reported</Th><Th>Status</Th><Th className="text-right">Update</Th></tr></thead>
              <tbody>
                {tickets.map((t) => (
                  <tr key={t.id}>
                    <Td className="font-mono text-xs">{t.id}</Td><Td>{t.room}</Td><Td className="min-w-48">{t.issue}</Td>
                    <Td><Badge>{t.priority}</Badge></Td><Td className="whitespace-nowrap">{fmtDate(t.date)}</Td><Td><Badge>{t.status}</Badge></Td>
                    <Td className="text-right"><Button size="sm" variant="secondary" onClick={() => { setEditing(t.id); setF({ room: t.room, issue: t.issue, priority: t.priority, status: t.status }); setErrs({}) }}>Update</Button></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        <Card title={editing ? `Update ${editing}` : 'Submit a request'}>
          <form onSubmit={submit} noValidate className="mt-4 space-y-4">
            <Field label="Room or area" required error={errs.room}>
              {(p) => <Select {...p} value={f.room} onChange={(e) => setF({ ...f, room: e.target.value })}><option value="">Select</option>{[...sampleRooms.map((r) => r.number), 'Laundry', 'Kitchen', 'Common room'].map((r) => <option key={r}>{r}</option>)}</Select>}
            </Field>
            <Field label="Issue" required error={errs.issue}>{(p) => <Textarea {...p} value={f.issue} onChange={(e) => setF({ ...f, issue: e.target.value })} placeholder="What needs fixing?" />}</Field>
            <Field label="Priority" required>{(p) => <Select {...p} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}><option>High</option><option>Medium</option><option>Low</option></Select>}</Field>
            {editing && <Field label="Status" required>{(p) => <Select {...p} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option>Open</option><option>In progress</option><option>Resolved</option></Select>}</Field>}
            <div className="flex gap-2">
              <Button type="submit" className="flex-1">{editing ? 'Save update' : 'Submit request'}</Button>
              {editing && <Button type="button" variant="secondary" onClick={() => { setEditing(null); setF(blank) }}>Cancel</Button>}
            </div>
          </form>
        </Card>
      </div>
    </>
  )
}
