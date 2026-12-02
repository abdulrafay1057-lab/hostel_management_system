import { useState } from 'react'
import { Alert, Button, Card, Field, Input, PageHeader, SampleNotice, Select, Stepper, Textarea } from '../components/ui'
import { useStudents } from '../lib/students-context'
import { sampleRooms } from '../lib/sample'

const today = () => new Date().toISOString().slice(0, 10)

function CheckIn() {
  const { students } = useStudents()
  const [step, setStep] = useState(0)
  const [d, setD] = useState({ student: '', date: today(), id: '', room: '', bed: '', notes: '' })
  const [err, setErr] = useState<Record<string, string>>({})
  const [done, setDone] = useState(false)
  const rooms = sampleRooms.filter((r) => r.capacity - r.occupied - r.unavailable > 0)
  const set = (k: string) => (e: { target: { value: string } }) => { setD({ ...d, [k]: e.target.value }); setErr({ ...err, [k]: '' }) }

  const next = () => {
    const e: Record<string, string> = {}
    if (step === 0) { if (!d.student) e.student = 'Select a student.'; if (!d.date) e.date = 'Choose the arrival date.'; if (!d.id.trim()) e.id = 'Record the ID document checked.' }
    if (step === 1) { if (!d.room) e.room = 'Choose a room.'; if (!d.bed) e.bed = 'Choose a bed.' }
    setErr(e)
    if (!Object.keys(e).length) setStep(step + 1)
  }
  const reset = () => { setD({ student: '', date: today(), id: '', room: '', bed: '', notes: '' }); setStep(0); setDone(false) }

  if (done) return (
    <div className="space-y-4">
      <Alert tone="success" title="Check-in recorded (sample)">{d.student} was checked in to room {d.room}, bed {d.bed}. Nothing was saved because the check-in service is not built yet.</Alert>
      <Button onClick={reset}>Start another check-in</Button>
    </div>
  )
  return (
    <div className="space-y-6">
      <Stepper steps={['Student details', 'Assign room', 'Review']} current={step} />
      {step === 0 && (
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Student" required error={err.student} hint="Loaded from the live student list.">{(p) => <Select {...p} value={d.student} onChange={set('student')}><option value="">Select a student</option>{students.map((s) => <option key={s._id} value={s.name}>{s.name} ({s.registrationNumber})</option>)}</Select>}</Field></div>
          <Field label="Arrival date" required error={err.date}>{(p) => <Input {...p} type="date" value={d.date} onChange={set('date')} />}</Field>
          <Field label="ID document checked" required error={err.id}>{(p) => <Input {...p} value={d.id} onChange={set('id')} placeholder="e.g. Passport, last 4 digits 3821" />}</Field>
          <div className="sm:col-span-2"><Field label="Notes">{(p) => <Textarea {...p} value={d.notes} onChange={set('notes')} placeholder="Keys issued, belongings, special requests" />}</Field></div>
        </div>
      )}
      {step === 1 && (
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Room" required error={err.room}>{(p) => <Select {...p} value={d.room} onChange={set('room')}><option value="">Select a room</option>{rooms.map((r) => <option key={r.number} value={r.number}>Room {r.number}, {r.type} ({r.capacity - r.occupied - r.unavailable} free)</option>)}</Select>}</Field>
          <Field label="Bed" required error={err.bed}>{(p) => <Select {...p} value={d.bed} onChange={set('bed')}><option value="">Select a bed</option>{['A', 'B', 'C', 'D'].map((b) => <option key={b}>{b}</option>)}</Select>}</Field>
        </div>
      )}
      {step === 2 && (
        <dl className="divide-y divide-line rounded-xl border border-line text-sm">
          {[['Student', d.student], ['Arrival', d.date], ['ID checked', d.id], ['Room and bed', `${d.room} / ${d.bed}`], ['Notes', d.notes || 'None']].map(([k, v]) => <div key={k} className="flex justify-between gap-4 p-3"><dt className="text-muted">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>)}
        </dl>
      )}
      <div className="flex justify-between border-t border-line pt-5">
        <Button variant="secondary" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</Button>
        {step < 2 ? <Button onClick={next}>Continue</Button> : <Button onClick={() => setDone(true)}>Confirm check-in</Button>}
      </div>
    </div>
  )
}

function CheckOut() {
  const { students } = useStudents()
  const occupied = students.filter((s) => s.roomNumber)
  const [d, setD] = useState({ student: '', date: today(), keys: false, damage: 'None', notes: '' })
  const [err, setErr] = useState<Record<string, string>>({})
  const [done, setDone] = useState(false)
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const er: Record<string, string> = {}
    if (!d.student) er.student = 'Select a student.'
    if (!d.keys) er.keys = 'Confirm the keys were returned before processing.'
    setErr(er)
    if (!Object.keys(er).length) setDone(true)
  }
  if (done) return (
    <div className="space-y-4">
      <Alert tone="success" title="Check-out processed (sample)">{d.student} was checked out on {d.date}. Nothing was saved; the room would be released once the backend exists.</Alert>
      <Button onClick={() => { setDone(false); setD({ ...d, student: '', keys: false }) }}>Process another</Button>
    </div>
  )
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Student" required error={err.student} hint="Students with a room number in the live list.">{(p) => <Select {...p} value={d.student} onChange={(e) => setD({ ...d, student: e.target.value })}><option value="">Select a student</option>{occupied.map((s) => <option key={s._id} value={s.name}>{s.name}, room {s.roomNumber}</option>)}</Select>}</Field></div>
        <Field label="Departure date" required>{(p) => <Input {...p} type="date" value={d.date} onChange={(e) => setD({ ...d, date: e.target.value })} />}</Field>
        <Field label="Room condition" required>{(p) => <Select {...p} value={d.damage} onChange={(e) => setD({ ...d, damage: e.target.value })}><option>None</option><option>Minor wear</option><option>Damage to report</option></Select>}</Field>
        <div className="sm:col-span-2"><Field label="Notes">{(p) => <Textarea {...p} value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} />}</Field></div>
      </div>
      <div>
        <label className="flex items-center gap-3 text-sm font-semibold"><input type="checkbox" className="size-5 accent-brand-600" checked={d.keys} onChange={(e) => setD({ ...d, keys: e.target.checked })} /> Keys and access card returned</label>
        {err.keys && <p className="mt-1.5 text-sm font-medium text-red-700">{err.keys}</p>}
      </div>
      <div className="flex justify-end border-t border-line pt-5"><Button type="submit">Process check-out</Button></div>
    </form>
  )
}

export default function CheckInOut() {
  const [tab, setTab] = useState<'in' | 'out'>('in')
  return (
    <>
      <PageHeader title="Check-in / check-out" description="Guided steps for arrivals and departures." />
      <SampleNotice>These forms are previews. Submitting them does not change student or room records.</SampleNotice>
      <Card className="max-w-3xl">
        <div role="tablist" className="mb-6 inline-flex rounded-lg bg-canvas p-1">
          {(['in', 'out'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`h-9 rounded-md px-4 text-sm font-semibold ${tab === t ? 'bg-white text-brand-700 shadow-sm' : 'text-muted'}`}>{t === 'in' ? 'Check-in' : 'Check-out'}</button>
          ))}
        </div>
        {tab === 'in' ? <CheckIn /> : <CheckOut />}
      </Card>
    </>
  )
}
