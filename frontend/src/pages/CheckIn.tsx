import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, Field, Input, PageHeader, Select, Stepper, Table, Td, Textarea, Th } from '../components/ui'
import { useStudents } from '../lib/students-context'
import { checkInApi, roomsApi, type CheckInRecord, type Room } from '../lib/api'
import { fmtDate } from '../lib/sample'
import { useAuth } from '../lib/auth-context'
import { todayInCampusTimeZone } from '../lib/dates'

const today = todayInCampusTimeZone

function CheckIn({ rooms, onSuccess }: { rooms: Room[]; onSuccess: () => void }) {
  const { students, reload: reloadStudents } = useStudents()
  const [step, setStep] = useState(0)
  const [d, setD] = useState({ studentId: '', date: today(), id: '', room: '', bed: '', notes: '' })
  const [err, setErr] = useState<Record<string, string>>({})
  const [apiErr, setApiErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [doneMsg, setDoneMsg] = useState('')

  const availableRooms = rooms.filter((r) => r.capacity - r.occupied - r.unavailable > 0)
  const selectedStudent = students.find((s) => s._id === d.studentId)
  const set = (k: string) => (e: { target: { value: string } }) => { setD({ ...d, [k]: e.target.value }); setErr({ ...err, [k]: '' }) }

  const next = () => {
    const e: Record<string, string> = {}
    if (step === 0) { if (!d.studentId) e.studentId = 'Select a student.'; if (!d.date) e.date = 'Choose the arrival date.'; if (!d.id.trim()) e.id = 'Record the ID document checked.' }
    if (step === 1) { if (!d.room) e.room = 'Choose a room.'; if (!d.bed) e.bed = 'Choose a bed.' }
    setErr(e)
    if (!Object.keys(e).length) setStep(step + 1)
  }

  const confirm = async () => {
    setBusy(true)
    setApiErr('')
    try {
      const res = await checkInApi.checkIn({
        studentId: d.studentId,
        date: d.date,
        idDocument: d.id,
        roomNumber: d.room,
        bed: d.bed,
        notes: d.notes,
      })
      setDoneMsg(res.message)
      reloadStudents()
      onSuccess()
    } catch (e: any) {
      setApiErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  const reset = () => { setD({ studentId: '', date: today(), id: '', room: '', bed: '', notes: '' }); setStep(0); setDoneMsg(''); setApiErr('') }

  if (doneMsg) return (
    <div className="space-y-4">
      <Alert tone="success" title="Check-in recorded">{doneMsg}</Alert>
      <Button onClick={reset}>Start another check-in</Button>
    </div>
  )
  return (
    <div className="space-y-6">
      <Stepper steps={['Student details', 'Assign room', 'Review']} current={step} />
      {apiErr && <Alert tone="error" onClose={() => setApiErr('')}>{apiErr}</Alert>}
      {step === 0 && (
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Student" required error={err.studentId} hint="Loaded from the live student list.">{(p) => <Select {...p} value={d.studentId} onChange={set('studentId')}><option value="">Select a student</option>{students.map((s) => <option key={s._id} value={s._id}>{s.name} ({s.registrationNumber}){s.roomNumber ? ` — currently Room ${s.roomNumber}` : ''}</option>)}</Select>}</Field></div>
          <Field label="Arrival date" required error={err.date}>{(p) => <Input {...p} type="date" value={d.date} onChange={set('date')} />}</Field>
          <Field label="ID document checked" required error={err.id}>{(p) => <Input {...p} value={d.id} onChange={set('id')} placeholder="e.g. Passport, last 4 digits 3821" />}</Field>
          <div className="sm:col-span-2"><Field label="Notes">{(p) => <Textarea {...p} value={d.notes} onChange={set('notes')} placeholder="Keys issued, belongings, special requests" />}</Field></div>
        </div>
      )}
      {step === 1 && (
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Room" required error={err.room}>{(p) => <Select {...p} value={d.room} onChange={set('room')}><option value="">Select a room</option>{availableRooms.map((r) => <option key={r.number} value={r.number}>Room {r.number}, {r.type} ({r.capacity - r.occupied - r.unavailable} free)</option>)}</Select>}</Field>
          <Field label="Bed" required error={err.bed}>{(p) => <Select {...p} value={d.bed} onChange={set('bed')}><option value="">Select a bed</option>{['A', 'B', 'C', 'D', 'E', 'F'].map((b) => <option key={b}>{b}</option>)}</Select>}</Field>
        </div>
      )}
      {step === 2 && (
        <dl className="divide-y divide-line rounded-xl border border-line text-sm">
          {[['Student', selectedStudent ? `${selectedStudent.name} (${selectedStudent.registrationNumber})` : ''], ['Arrival', d.date], ['ID checked', d.id], ['Room and bed', `${d.room} / ${d.bed}`], ['Notes', d.notes || 'None']].map(([k, v]) => <div key={k} className="flex justify-between gap-4 p-3"><dt className="text-muted">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>)}
        </dl>
      )}
      <div className="flex justify-between border-t border-line pt-5">
        <Button variant="secondary" disabled={step === 0 || busy} onClick={() => setStep(step - 1)}>Back</Button>
        {step < 2 ? <Button onClick={next}>Continue</Button> : <Button disabled={busy} onClick={confirm}>{busy ? 'Saving…' : 'Confirm check-in'}</Button>}
      </div>
    </div>
  )
}

function CheckOut({ onSuccess }: { onSuccess: () => void }) {
  const { students, reload: reloadStudents } = useStudents()
  const occupied = students.filter((s) => s.roomNumber)
  const [d, setD] = useState({ studentId: '', date: today(), keys: false, damage: 'None', notes: '' })
  const [err, setErr] = useState<Record<string, string>>({})
  const [apiErr, setApiErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [doneMsg, setDoneMsg] = useState('')

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const er: Record<string, string> = {}
    if (!d.studentId) er.studentId = 'Select a student.'
    if (!d.keys) er.keys = 'Confirm the keys were returned before processing.'
    setErr(er)
    if (Object.keys(er).length) return

    setBusy(true)
    setApiErr('')
    try {
      const res = await checkInApi.checkOut({
        studentId: d.studentId,
        date: d.date,
        keysReturned: d.keys,
        condition: d.damage,
        notes: d.notes,
      })
      setDoneMsg(res.message)
      reloadStudents()
      onSuccess()
    } catch (e: any) {
      setApiErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (doneMsg) return (
    <div className="space-y-4">
      <Alert tone="success" title="Check-out processed">{doneMsg}</Alert>
      <Button onClick={() => { setDoneMsg(''); setD({ studentId: '', date: today(), keys: false, damage: 'None', notes: '' }) }}>Process another</Button>
    </div>
  )
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {apiErr && <Alert tone="error" onClose={() => setApiErr('')}>{apiErr}</Alert>}
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Student" required error={err.studentId} hint="Students with a room number in the live list.">{(p) => <Select {...p} value={d.studentId} onChange={(e) => { setD({ ...d, studentId: e.target.value }); setErr({ ...err, studentId: '' }) }}><option value="">Select a student</option>{occupied.map((s) => <option key={s._id} value={s._id}>{s.name}, room {s.roomNumber}</option>)}</Select>}</Field></div>
        <Field label="Departure date" required>{(p) => <Input {...p} type="date" value={d.date} onChange={(e) => setD({ ...d, date: e.target.value })} />}</Field>
        <Field label="Room condition" required>{(p) => <Select {...p} value={d.damage} onChange={(e) => setD({ ...d, damage: e.target.value })}><option>None</option><option>Minor wear</option><option>Damage to report</option></Select>}</Field>
        <div className="sm:col-span-2"><Field label="Notes">{(p) => <Textarea {...p} value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} />}</Field></div>
      </div>
      <div>
        <label className="flex items-center gap-3 text-sm font-semibold"><input type="checkbox" className="size-5 accent-brand-600" checked={d.keys} onChange={(e) => { setD({ ...d, keys: e.target.checked }); setErr({ ...err, keys: '' }) }} /> Keys and access card returned</label>
        {err.keys && <p className="mt-1.5 text-sm font-medium text-red-700">{err.keys}</p>}
      </div>
      <div className="flex justify-end border-t border-line pt-5"><Button type="submit" disabled={busy}>{busy ? 'Processing…' : 'Process check-out'}</Button></div>
    </form>
  )
}

export default function CheckInOut() {
  const { user } = useAuth()
  const isStudent = user?.role === 'student'
  const [tab, setTab] = useState<'in' | 'out'>('in')
  const [rooms, setRooms] = useState<Room[]>([])
  const [history, setHistory] = useState<CheckInRecord[]>([])
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState('')
  const [roomsError, setRoomsError] = useState('')

  const loadData = useCallback(async () => {
    setHistoryLoading(true)
    setHistoryError('')
    const historyRequest = checkInApi.list()
      .then(setHistory)
      .catch((e: unknown) => setHistoryError(e instanceof Error ? e.message : 'Check-in history could not be loaded.'))
      .finally(() => setHistoryLoading(false))
    const roomsRequest = isStudent ? Promise.resolve() : roomsApi.list()
      .then((data) => { setRooms(data); setRoomsError('') })
      .catch((e: unknown) => setRoomsError(e instanceof Error ? e.message : 'Room list could not be loaded.'))
    await Promise.all([historyRequest, roomsRequest])
  }, [isStudent])
  useEffect(() => { void loadData() }, [loadData])

  return (
    <>
      <PageHeader title={isStudent ? 'My Check-in History' : 'Check-in / check-out'} description={isStudent ? 'Your recent arrivals and departures.' : 'Guided steps for arrivals and departures.'} />
      {!isStudent && <Card className="max-w-3xl">
        {roomsError && <div className="mb-4"><Alert tone="error" title="Rooms could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadData()}>Retry</Button>}>{roomsError}</Alert></div>}
        <div role="tablist" className="mb-6 inline-flex rounded-lg bg-canvas p-1">
          {(['in', 'out'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`h-9 rounded-md px-4 text-sm font-semibold ${tab === t ? 'bg-white text-brand-700 shadow-sm' : 'text-muted'}`}>{t === 'in' ? 'Check-in' : 'Check-out'}</button>
          ))}
        </div>
        {tab === 'in' ? <CheckIn rooms={rooms} onSuccess={loadData} /> : <CheckOut onSuccess={loadData} />}
      </Card>}

      {historyLoading ? <Card><p className="py-8 text-center text-sm text-muted">Loading check-in history…</p></Card> : historyError ? <Alert tone="error" title="Check-in history could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadData()}>Retry</Button>}>{historyError}</Alert> : history.length > 0 ? (
        <Card title={isStudent ? 'My history' : 'Recent check-in / check-out log'} pad={false}>
          <Table label="Check-in and check-out history">
            <thead><tr><Th>Student</Th><Th>Type</Th><Th>Room</Th><Th>Date</Th><Th>Details</Th></tr></thead>
            <tbody>
              {history.slice(0, 10).map((h) => (
                <tr key={h._id}>
                  <Td className="font-semibold">{h.studentName}</Td>
                  <Td><Badge tone={h.type === 'checkin' ? 'green' : 'slate'}>{h.type === 'checkin' ? 'Check-in' : 'Check-out'}</Badge></Td>
                  <Td>Room {h.roomNumber}{h.bed ? ` · Bed ${h.bed}` : ''}</Td>
                  <Td className="whitespace-nowrap">{fmtDate(h.date)}</Td>
                  <Td className="text-muted">{h.type === 'checkin' ? (h.idDocument || 'ID verified') : (`Condition: ${h.condition || 'None'}`)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : isStudent ? <Card><p className="py-8 text-center text-sm text-muted">No check-in history is available for your account yet.</p></Card> : null}
    </>
  )
}
