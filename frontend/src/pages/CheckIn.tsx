import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, Field, Input, PageHeader, Select, Spinner, Stepper, Table, Td, Textarea, Th } from '../components/ui'
import { useStudents } from '../lib/students-context'
import { allotmentsApi, bedsApi, checkInApi, roomsApi, type Allotment, type Bed, type CheckInRecord, type Room } from '../lib/api'
import { fmtDate } from '../lib/sample'
import { useAuth } from '../lib/auth-context'
import { todayInCampusTimeZone } from '../lib/dates'
import { availableBedCandidates } from '../lib/housing'
import { studentCollectionView } from '../lib/studentCollectionState'

const today = todayInCampusTimeZone

function CheckIn({ rooms, roomsLoading, onSuccess }: { rooms: Room[]; roomsLoading: boolean; onSuccess: () => void }) {
  const { students, loading: studentsLoading, error: studentsError, reload: reloadStudents } = useStudents()
  const studentCollection = studentCollectionView(students, studentsLoading, studentsError)
  const studentsReady = studentCollection.status === 'ready'
  const [step, setStep] = useState(0)
  const [d, setD] = useState({ studentId: '', date: today(), id: '', roomId: '', bedId: '', notes: '' })
  const [err, setErr] = useState<Record<string, string>>({})
  const [apiErr, setApiErr] = useState('')
  const [assignmentError, setAssignmentError] = useState('')
  const [assignmentLoading, setAssignmentLoading] = useState(false)
  const [currentAssignment, setCurrentAssignment] = useState<Allotment | null>(null)
  const [beds, setBeds] = useState<Bed[]>([])
  const [unresolvedAssignments, setUnresolvedAssignments] = useState(0)
  const [bedsLoading, setBedsLoading] = useState(false)
  const [bedsError, setBedsError] = useState('')
  const [busy, setBusy] = useState(false)
  const [doneMsg, setDoneMsg] = useState('')
  const selectedStudent = studentCollection.records.find((s) => s._id === d.studentId)
  const selectedRoom = rooms.find((room) => room._id === d.roomId)
  const availableRooms = rooms.filter((room) => room.capacity - room.occupied - room.unavailable > 0)
  const availableBeds = availableBedCandidates(beds)
  const fixedAssignment = !!currentAssignment && currentAssignment.assignmentResolution === 'verified'

  const loadBeds = async (roomId: string) => {
    setBeds([])
    setUnresolvedAssignments(0)
    setBedsError('')
    setD((current) => ({ ...current, roomId, bedId: '' }))
    if (!roomId) return
    setBedsLoading(true)
    try {
      const inventory = await bedsApi.listForRoom(roomId)
      setBeds(inventory.beds)
      setUnresolvedAssignments(inventory.unresolvedAssignments)
    }
    catch (error) { setBedsError(error instanceof Error ? error.message : 'Bed availability could not be loaded.') }
    finally { setBedsLoading(false) }
  }

  useEffect(() => {
    if (!d.studentId || roomsLoading || !studentsReady) return
    let cancelled = false
    const resolveStudentAssignment = async () => {
      setAssignmentLoading(true)
      setAssignmentError('')
      setCurrentAssignment(null)
      setBeds([])
      setUnresolvedAssignments(0)
      setBedsError('')
      setD((current) => ({ ...current, roomId: '', bedId: '' }))
      try {
        const history = await allotmentsApi.listForStudent(d.studentId)
        if (cancelled) return
        const active = history.find((item) => item.status === 'active') ?? null
        if (!active) {
          if (selectedStudent?.roomNumber) setAssignmentError('Student room number has no active canonical Allotment. Resolve the database inconsistency before check-in.')
          return
        }
        setCurrentAssignment(active)
        if (active.assignmentResolution === 'legacy-unresolved') {
          setAssignmentError('This assignment has unresolved Bed occupancy. An authorized operator must resolve it before check-in.')
          return
        }
        const roomId = active.room?._id
        const room = rooms.find((item) => item._id === roomId)
        if (!roomId || !room || !active.bed?._id) {
          setAssignmentError('The active Allotment does not resolve to a current Room and Bed. Refresh inventory or resolve the assignment.')
          return
        }
        setBedsLoading(true)
        const inventory = await bedsApi.listForRoom(roomId)
        const roomBeds = inventory.beds
        if (cancelled) return
        if (!roomBeds.some((bed) => bed._id === active.bed?._id)) {
          setAssignmentError('The assigned Bed is missing from Room inventory. Check-in is blocked until the relationship is corrected.')
          return
        }
        setBeds(roomBeds)
        setUnresolvedAssignments(inventory.unresolvedAssignments)
        setD((current) => ({ ...current, roomId, bedId: active.bed!._id }))
      } catch (error) {
        if (!cancelled) setAssignmentError(error instanceof Error ? error.message : 'Student Allotment could not be verified.')
      } finally {
        if (!cancelled) { setAssignmentLoading(false); setBedsLoading(false) }
      }
    }
    void resolveStudentAssignment()
    return () => { cancelled = true }
  }, [d.studentId, rooms, roomsLoading, selectedStudent?.roomNumber, studentsReady])

  const next = () => {
    const errors: Record<string, string> = {}
    if (step === 0) {
      if (!d.studentId) errors.studentId = 'Select a student.'
      if (!studentsReady) errors.studentId = studentsLoading ? 'Wait for the Student list to finish loading.' : 'Reload the Student list before continuing.'
      if (!d.date) errors.date = 'Choose the arrival date.'
      if (!d.id.trim()) errors.id = 'Record the ID document checked.'
    }
    if (step === 1) {
      if (assignmentLoading) errors.room = 'Wait while the Student assignment is checked.'
      if (assignmentError) errors.room = assignmentError
      if (!d.roomId || !selectedRoom) errors.room = 'Choose a valid Room.'
      if (!d.bedId) errors.bed = 'Choose a verified Bed.'
    }
    setErr(errors)
    if (!Object.keys(errors).length) setStep(step + 1)
  }

  const confirm = async () => {
    if (busy || !studentsReady || assignmentError || !selectedRoom || !d.bedId || !d.studentId) return
    setBusy(true)
    setApiErr('')
    try {
      const result = await checkInApi.checkIn({ studentId: d.studentId, date: d.date, idDocument: d.id, roomNumber: selectedRoom.number, bedId: d.bedId, notes: d.notes })
      setDoneMsg(result.message)
      reloadStudents()
      await onSuccess()
    } catch (error) {
      setApiErr(error instanceof Error ? error.message : 'Check-in could not be recorded.')
    } finally { setBusy(false) }
  }

  const reset = () => { setD({ studentId: '', date: today(), id: '', roomId: '', bedId: '', notes: '' }); setStep(0); setDoneMsg(''); setApiErr(''); setAssignmentError(''); setCurrentAssignment(null); setBeds([]) }

  if (doneMsg) return <div className="space-y-4"><Alert tone="success" title="Check-in recorded">{doneMsg}</Alert><Button onClick={reset}>Start another check-in</Button></div>

  return <div className="space-y-6">
    {studentsLoading && <Alert tone="info" title="Loading Students">The authorized Student list is being loaded.</Alert>}
    {studentsError && <Alert tone="error" title="Student list could not be loaded" action={<Button size="sm" variant="secondary" onClick={reloadStudents}>Retry</Button>}>{studentsError.message}</Alert>}
    {studentsReady && studentCollection.records.filter((student) => !student.isArchived).length === 0 && <Alert tone="info">No active Students are available for check-in.</Alert>}
    <Stepper steps={['Student details', 'Verified Room and Bed', 'Review']} current={step} />
    {apiErr && <Alert tone="error" onClose={() => setApiErr('')}>{apiErr}</Alert>}
    {assignmentError && <Alert tone="error" title="Assignment needs attention">{assignmentError}</Alert>}
    {step === 0 && <div className="grid gap-5 sm:grid-cols-2">
      <div className="sm:col-span-2"><Field label="Student" required error={err.studentId} hint="Selected from the authorized live Student collection.">{(props) => <Select {...props} value={d.studentId} disabled={!studentsReady} onChange={(event) => { setD({ ...d, studentId: event.target.value, roomId: '', bedId: '' }); setErr({ ...err, studentId: '' }); setAssignmentError(''); setCurrentAssignment(null) }}><option value="">{studentsLoading ? 'Loading Students…' : 'Select a student'}</option>{studentCollection.records.filter((student) => !student.isArchived).map((student) => <option key={student._id} value={student._id}>{student.name} ({student.registrationNumber}){student.roomNumber ? ` — current Room ${student.roomNumber}` : ''}</option>)}</Select>}</Field></div>
      <Field label="Arrival date" required error={err.date}>{(props) => <Input {...props} type="date" value={d.date} onChange={(event) => setD({ ...d, date: event.target.value })} />}</Field>
      <Field label="ID document checked" required error={err.id}>{(props) => <Input {...props} value={d.id} onChange={(event) => setD({ ...d, id: event.target.value })} placeholder="e.g. Passport, last 4 digits 3821" />}</Field>
      <div className="sm:col-span-2"><Field label="Notes">{(props) => <Textarea {...props} value={d.notes} onChange={(event) => setD({ ...d, notes: event.target.value })} placeholder="Keys issued, belongings, special requests" />}</Field></div>
    </div>}
    {step === 1 && <div className="grid gap-5 sm:grid-cols-2">
      {assignmentLoading || roomsLoading ? <div className="sm:col-span-2"><Spinner label="Checking Student assignment and inventory" /></div> : fixedAssignment ? <div className="sm:col-span-2 rounded-xl bg-canvas p-4 text-sm"><p className="font-semibold">Verified current assignment</p><p className="mt-1">Room {selectedRoom?.number ?? currentAssignment?.room?.number} · Bed {currentAssignment?.bed?.label}</p><p className="mt-1 text-muted">Check-in will be recorded against this existing canonical assignment. Use the Allotment workflow for transfers.</p></div> : <>
        <Field label="Room" required error={err.room}>{(props) => <Select {...props} value={d.roomId} disabled={bedsLoading || !!assignmentError} onChange={(event) => { void loadBeds(event.target.value); setErr({ ...err, room: '', bed: '' }) }}><option value="">Select a Room</option>{availableRooms.map((room) => <option key={room._id} value={room._id}>Room {room.number}, {room.type}</option>)}</Select>}</Field>
        <Field label="Available Bed" required error={err.bed} hint="Only verified Available Beds can be selected.">{(props) => <Select {...props} value={d.bedId} disabled={!d.roomId || bedsLoading || !!bedsError || availableBeds.length === 0} onChange={(event) => { setD({ ...d, bedId: event.target.value }); setErr({ ...err, bed: '' }) }}><option value="">{bedsLoading ? 'Loading Beds…' : availableBeds.length ? 'Select an Available Bed' : 'No Available Beds'}</option>{availableBeds.map((bed) => <option key={bed._id} value={bed._id}>Bed {bed.label}</option>)}</Select>}</Field>
        {bedsError && <div className="sm:col-span-2"><Alert tone="error" title="Beds could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadBeds(d.roomId)}>Retry</Button>}>{bedsError}</Alert></div>}
        {!bedsError && !bedsLoading && unresolvedAssignments > 0 && <div className="sm:col-span-2"><Alert tone="warning" title="Legacy Room occupancy is unresolved">This Room has {unresolvedAssignments} unresolved assignment{unresolvedAssignments === 1 ? '' : 's'}. Its unassigned physical Beds are not verified as available, so new check-in allocation is blocked until an authorized operator resolves the legacy assignment.</Alert></div>}
        {d.roomId && !bedsLoading && !bedsError && availableBeds.length === 0 && <div className="sm:col-span-2"><Alert tone="warning">This Room has no Beds reported as Available. Choose another Room or refresh inventory.</Alert></div>}
      </>}
    </div>}
    {step === 2 && <dl className="divide-y divide-line rounded-xl border border-line text-sm">
      {[['Student', selectedStudent ? `${selectedStudent.name} (${selectedStudent.registrationNumber})` : ''], ['Arrival', d.date], ['ID checked', d.id], ['Room and Bed', `${selectedRoom?.number ?? ''} / ${fixedAssignment ? currentAssignment?.bed?.label ?? '' : beds.find((bed) => bed._id === d.bedId)?.label ?? ''}`], ['Notes', d.notes || 'None']].map(([label, value]) => <div key={label} className="flex justify-between gap-4 p-3"><dt className="text-muted">{label}</dt><dd className="text-right font-semibold">{value}</dd></div>)}
    </dl>}
    <div className="flex justify-between border-t border-line pt-5"><Button variant="secondary" disabled={step === 0 || busy} onClick={() => setStep(step - 1)}>Back</Button>{step < 2 ? <Button disabled={busy || !studentsReady || assignmentLoading || roomsLoading || !!assignmentError} onClick={next}>Continue</Button> : <Button disabled={busy || !studentsReady || !!assignmentError} onClick={() => void confirm()}>{busy ? 'Saving…' : 'Confirm check-in'}</Button>}</div>
  </div>
}

function CheckOut({ onSuccess }: { onSuccess: () => void | Promise<void> }) {
  const { students, loading: studentsLoading, error: studentsError, reload: reloadStudents } = useStudents()
  const studentCollection = studentCollectionView(students, studentsLoading, studentsError)
  const studentsReady = studentCollection.status === 'ready'
  const occupied = studentCollection.records.filter((student) => student.roomNumber && !student.isArchived)
  const [d, setD] = useState({ studentId: '', date: today(), keys: false, damage: 'None', notes: '' })
  const [err, setErr] = useState<Record<string, string>>({})
  const [apiErr, setApiErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [doneMsg, setDoneMsg] = useState('')

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    const errors: Record<string, string> = {}
    if (!d.studentId) errors.studentId = 'Select a Student.'
    if (!d.date) errors.date = 'Choose a departure date.'
    if (!d.keys) errors.keys = 'Confirm the keys were returned before processing.'
    setErr(errors)
    if (Object.keys(errors).length || busy || !studentsReady) return
    setBusy(true)
    setApiErr('')
    try {
      const result = await checkInApi.checkOut({ studentId: d.studentId, date: d.date, keysReturned: d.keys, condition: d.damage, notes: d.notes })
      setDoneMsg(result.message)
      reloadStudents()
      await onSuccess()
    } catch (error) {
      setApiErr(error instanceof Error ? error.message : 'Check-out could not be processed.')
    } finally { setBusy(false) }
  }

  if (doneMsg) return <div className="space-y-4"><Alert tone="success" title="Check-out processed">{doneMsg}</Alert><p className="text-sm text-muted">The active Room and Bed allotment has ended. The check-in history and any damage report remain recorded.</p><Button onClick={() => { setDoneMsg(''); setD({ studentId: '', date: today(), keys: false, damage: 'None', notes: '' }) }}>Process another</Button></div>
  return <form onSubmit={(event) => void submit(event)} noValidate className="space-y-5">
    {apiErr && <Alert tone="error" onClose={() => setApiErr('')}>{apiErr}</Alert>}
    {studentsLoading && <Alert tone="info" title="Loading Students">The authorized Student list is being loaded.</Alert>}
    {studentsError && <Alert tone="error" title="Student list could not be loaded" action={<Button size="sm" variant="secondary" onClick={reloadStudents}>Retry</Button>}>{studentsError.message}</Alert>}
    {studentsReady && occupied.length === 0 && <Alert tone="info">No active Students with assigned Rooms are available for check-out.</Alert>}
    <Alert tone="info">A successful check-out releases the Student’s active Bed allotment.</Alert>
    <div className="grid gap-5 sm:grid-cols-2">
      <div className="sm:col-span-2"><Field label="Student" required error={err.studentId} hint="Students with an assigned Room in the live Student list.">{(props) => <Select {...props} value={d.studentId} disabled={!studentsReady} onChange={(event) => { setD({ ...d, studentId: event.target.value }); setErr({ ...err, studentId: '' }) }}><option value="">{studentsLoading ? 'Loading Students…' : 'Select a Student'}</option>{occupied.map((student) => <option key={student._id} value={student._id}>{student.name}, Room {student.roomNumber}</option>)}</Select>}</Field></div>
      <Field label="Departure date" required error={err.date}>{(props) => <Input {...props} type="date" value={d.date} onChange={(event) => setD({ ...d, date: event.target.value })} />}</Field>
      <Field label="Room condition" required>{(props) => <Select {...props} value={d.damage} onChange={(event) => setD({ ...d, damage: event.target.value })}><option>None</option><option>Minor wear</option><option>Damage to report</option></Select>}</Field>
      <div className="sm:col-span-2">
        <Field label="Notes">{(props) => <Textarea {...props} value={d.notes} onChange={(event) => setD({ ...d, notes: event.target.value })} />}</Field>
      </div>
    </div>
    <div><label className="flex items-center gap-3 text-sm font-semibold"><input type="checkbox" className="size-5 accent-brand-600" checked={d.keys} onChange={(event) => { setD({ ...d, keys: event.target.checked }); setErr({ ...err, keys: '' }) }} />Keys and access card returned</label>{err.keys && <p className="mt-1.5 text-sm font-medium text-red-700">{err.keys}</p>}</div>
    <div className="flex justify-end border-t border-line pt-5"><Button type="submit" disabled={busy || !studentsReady || occupied.length === 0}>{busy ? 'Processing…' : 'Process check-out'}</Button></div>
  </form>
}

export default function CheckInOut() {
  const { user } = useAuth()
  const isStudent = user?.role === 'student'
  const [tab, setTab] = useState<'in' | 'out'>('in')
  const [rooms, setRooms] = useState<Room[]>([])
  const [roomsLoading, setRoomsLoading] = useState(false)
  const [roomsError, setRoomsError] = useState('')
  const [history, setHistory] = useState<CheckInRecord[]>([])
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState('')

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true)
    setHistoryError('')
    try { setHistory(await checkInApi.list()) }
    catch (error) { setHistoryError(error instanceof Error ? error.message : 'Check-in history could not be loaded.') }
    finally { setHistoryLoading(false) }
  }, [])

  const loadRooms = useCallback(async () => {
    if (isStudent) return
    setRoomsLoading(true)
    setRoomsError('')
    try { setRooms(await roomsApi.list()) }
    catch (error) { setRoomsError(error instanceof Error ? error.message : 'Room list could not be loaded.') }
    finally { setRoomsLoading(false) }
  }, [isStudent])

  const loadData = useCallback(async () => { await Promise.all([loadHistory(), loadRooms()]) }, [loadHistory, loadRooms])
  useEffect(() => { void loadData() }, [loadData])

  return <>
    <PageHeader title={isStudent ? 'My Check-in History' : 'Check-in / check-out'} description={isStudent ? 'Your recent arrivals and departures.' : 'Record arrivals and departures against canonical housing assignments.'} />
    {!isStudent && <Card className="max-w-3xl">
      {roomsError && <div className="mb-4"><Alert tone="error" title="Rooms could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadRooms()}>Retry</Button>}>{roomsError}</Alert></div>}
      <div role="tablist" className="mb-6 inline-flex rounded-lg bg-canvas p-1">{(['in', 'out'] as const).map((value) => <button key={value} role="tab" aria-selected={tab === value} onClick={() => setTab(value)} className={`h-9 rounded-md px-4 text-sm font-semibold ${tab === value ? 'bg-white text-brand-700 shadow-sm' : 'text-muted'}`}>{value === 'in' ? 'Check-in' : 'Check-out'}</button>)}</div>
      {tab === 'in' ? <CheckIn rooms={rooms} roomsLoading={roomsLoading} onSuccess={loadData} /> : <CheckOut onSuccess={loadData} />}
    </Card>}
    {historyLoading ? <Card><p className="py-8 text-center text-sm text-muted">Loading check-in history…</p></Card> : historyError ? <Alert tone="error" title="Check-in history could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadHistory()}>Retry</Button>}>{historyError}</Alert> : history.length > 0 ? <Card title={isStudent ? 'My history' : 'Recent check-in / check-out log'} pad={false}>
      <Table label="Check-in and check-out history"><thead><tr><Th>Student</Th><Th>Type</Th><Th>Room</Th><Th>Date</Th><Th>Details</Th></tr></thead><tbody>{history.slice(0, 10).map((record) => <tr key={record._id}>
        <Td className="font-semibold">{record.studentName}</Td><Td><Badge tone={record.type === 'checkin' ? 'green' : 'slate'}>{record.type === 'checkin' ? 'Check-in' : 'Check-out'}</Badge></Td><Td>Room {record.roomNumber}{record.bed ? ` · Bed ${record.bed}` : ''}</Td><Td className="whitespace-nowrap">{fmtDate(record.date)}</Td><Td className="text-muted">{record.type === 'checkin' ? (record.idDocument || 'ID verified') : `Condition: ${record.condition || 'None'}`}</Td>
      </tr>)}</tbody></Table>
    </Card> : isStudent ? <Card><p className="py-8 text-center text-sm text-muted">No check-in history is available for your account yet.</p></Card> : null}
  </>
}
