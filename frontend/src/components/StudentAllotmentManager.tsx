import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Badge, Button, Dialog, EmptyState, Field, Select, Spinner, Table, Td, Th } from './ui'
import { allotmentsApi, bedsApi, hostelsApi, roomsApi, type Allotment, type Bed, type Hostel, type Room, type Student } from '../lib/api'
import { useAuth } from '../lib/auth-context'
import { canOperateAllotments, canResolveLegacyAllotments } from '../lib/router'
import { availableBedCandidates } from '../lib/housing'
import { formatCampusTimestamp } from '../lib/dates'

type PlacementMode = 'allocate' | 'transfer' | 'resolve'

export default function StudentAllotmentManager({ student, onClose, onChanged }: { student: Student; onClose: () => void; onChanged: () => void }) {
  const { user } = useAuth()
  const canOperate = canOperateAllotments(user?.role)
  const canResolve = canResolveLegacyAllotments(user?.role)
  const [history, setHistory] = useState<Allotment[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [hostels, setHostels] = useState<Hostel[]>([])
  const [placement, setPlacement] = useState<PlacementMode | null>(null)
  const [selectedHostelId, setSelectedHostelId] = useState('')
  const [rooms, setRooms] = useState<Room[]>([])
  const [selectedRoomId, setSelectedRoomId] = useState('')
  const [beds, setBeds] = useState<Bed[]>([])
  const [unresolvedAssignments, setUnresolvedAssignments] = useState(0)
  const [selectedBedId, setSelectedBedId] = useState('')
  const [choiceLoading, setChoiceLoading] = useState(false)
  const [choiceError, setChoiceError] = useState('')
  const [releaseTarget, setReleaseTarget] = useState<Allotment | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [actionError, setActionError] = useState('')
  const mutationLock = useRef(false)

  const active = history.find((item) => item.status === 'active') ?? null
  const selectedRoom = rooms.find((room) => room._id === selectedRoomId) ?? null
  const availableBeds = placement === 'resolve'
    ? beds.filter((bed) => bed.state === 'Available' || bed.state === 'Unverified')
    : availableBedCandidates(beds)

  const loadHistory = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try { setHistory(await allotmentsApi.listForStudent(student._id)) }
    catch (error) { setLoadError(error instanceof Error ? error.message : 'Allotment history could not be loaded.') }
    finally { setLoading(false) }
  }, [student._id])

  useEffect(() => { void loadHistory() }, [loadHistory])

  const loadHostels = async () => {
    setChoiceLoading(true)
    setChoiceError('')
    try {
      const list = await hostelsApi.list()
      const activeHostels = list.filter((hostel) => hostel.status === 'Active')
      const selected = activeHostels.find((hostel) => hostel._id === selectedHostelId) ?? activeHostels[0]
      setHostels(activeHostels)
      setSelectedHostelId(selected?._id ?? '')
      if (selected) await loadRooms(selected._id)
    } catch (error) {
      setChoiceError(error instanceof Error ? error.message : 'Hostels could not be loaded.')
    } finally { setChoiceLoading(false) }
  }

  const loadRooms = useCallback(async (hostelId: string) => {
    setRooms([])
    setBeds([])
    setUnresolvedAssignments(0)
    setSelectedRoomId('')
    setSelectedBedId('')
    if (!hostelId) return
    setChoiceLoading(true)
    setChoiceError('')
    try { setRooms(await roomsApi.list({ hostelId })) }
    catch (error) { setChoiceError(error instanceof Error ? error.message : 'Rooms could not be loaded.') }
    finally { setChoiceLoading(false) }
  }, [])

  const loadBeds = async (roomId: string) => {
    setSelectedRoomId(roomId)
    setBeds([])
    setUnresolvedAssignments(0)
    setSelectedBedId('')
    if (!roomId) return
    setChoiceLoading(true)
    setChoiceError('')
    try {
      const inventory = await bedsApi.listForRoom(roomId)
      setBeds(inventory.beds)
      setUnresolvedAssignments(inventory.unresolvedAssignments)
    }
    catch (error) { setChoiceError(error instanceof Error ? error.message : 'Bed availability could not be loaded.') }
    finally { setChoiceLoading(false) }
  }

  const openPlacement = async (mode: PlacementMode) => {
    setPlacement(mode)
    setActionError('')
    setChoiceError('')
    setSelectedBedId('')
    if (mode === 'resolve' && active?.room?._id) {
      setSelectedRoomId(active.room._id)
      setSelectedHostelId(active.room.hostelId)
      setUnresolvedAssignments(0)
      setChoiceLoading(true)
      try {
        const inventory = await bedsApi.listForRoom(active.room._id)
        setBeds(inventory.beds)
        setUnresolvedAssignments(inventory.unresolvedAssignments)
      }
      catch (error) { setChoiceError(error instanceof Error ? error.message : 'Bed availability could not be loaded.') }
      finally { setChoiceLoading(false) }
      return
    }
    setSelectedRoomId('')
    setRooms([])
    setBeds([])
    await loadHostels()
  }

  const submitPlacement = async () => {
    if (!placement || !selectedBedId || !selectedRoomId || mutationLock.current) return
    if (placement === 'resolve' && (!active || active.assignmentResolution !== 'legacy-unresolved')) return
    mutationLock.current = true
    setBusy(true)
    setActionError('')
    setMessage('')
    try {
      if (placement === 'allocate') await allotmentsApi.allocate({ studentId: student._id, roomId: selectedRoomId, bedId: selectedBedId })
      else if (placement === 'transfer' && active) await allotmentsApi.transfer(active._id, { roomId: selectedRoomId, bedId: selectedBedId })
      else if (placement === 'resolve' && active) await allotmentsApi.resolveLegacy(active._id, selectedBedId)
      else return
      setMessage(placement === 'allocate' ? 'Student allocated to the selected Bed.' : placement === 'transfer' ? 'Student transferred to the selected Bed.' : 'Legacy assignment linked to the selected Bed.')
      setPlacement(null)
      await loadHistory()
      onChanged()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The allotment operation could not be completed.')
    } finally {
      mutationLock.current = false
      setBusy(false)
    }
  }

  const release = async () => {
    if (!releaseTarget || mutationLock.current) return
    mutationLock.current = true
    setBusy(true)
    setActionError('')
    try {
      await allotmentsApi.release(releaseTarget._id, 'Released by authorized staff.')
      setMessage('Active Bed allotment released.')
      setReleaseTarget(null)
      await loadHistory()
      onChanged()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The allotment could not be released.')
    } finally {
      mutationLock.current = false
      setBusy(false)
    }
  }

  const closePlacement = () => { if (!busy) setPlacement(null) }
  const bedPrompt = availableBeds.length === 0
    ? 'No eligible Beds'
    : placement === 'resolve' ? 'Select the verified physical Bed' : 'Select an Available Bed'
  const retryChoices = () => {
    if (placement === 'resolve' && active?.room?._id) return void loadBeds(active.room._id)
    if (selectedRoomId) return void loadBeds(selectedRoomId)
    if (selectedHostelId) return void loadRooms(selectedHostelId)
    return void loadHostels()
  }

  return <>
    <Dialog open title={`Housing assignment — ${student.name}`} onClose={onClose} wide footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      <div className="space-y-4">
        {message && <Alert tone="success" onClose={() => setMessage('')}>{message}</Alert>}
        {actionError && <Alert tone="error" onClose={() => setActionError('')}>{actionError}</Alert>}
        {loadError ? <Alert tone="error" title="Could not load allotment history" action={<Button size="sm" variant="secondary" onClick={() => void loadHistory()}>Retry</Button>}>{loadError}</Alert>
          : loading ? <Spinner label="Loading allotment history" />
            : <>
              <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl bg-canvas p-4">
                <div><p className="text-sm font-bold">Current assignment</p>
                  {active ? <p className="mt-1 text-sm">Room {active.room?.number ?? 'unavailable'} · Bed {active.bed?.label ?? (active.assignmentResolution === 'legacy-unresolved' ? 'unresolved' : 'unavailable')}</p> : <p className="mt-1 text-sm text-muted">No active Bed allotment.</p>}
                  {active?.assignmentResolution === 'legacy-unresolved' && <p className="mt-2 text-sm text-amber-800">This legacy assignment blocks new allocation in its Room until resolved.</p>}
                </div>
                {canOperate && !active && <Button disabled={busy} onClick={() => void openPlacement('allocate')}>Allocate Student</Button>}
                {canOperate && active?.assignmentResolution === 'verified' && <div className="flex gap-2"><Button variant="secondary" disabled={busy} onClick={() => void openPlacement('transfer')}>Transfer Bed</Button><Button variant="danger" disabled={busy} onClick={() => setReleaseTarget(active)}>Release Bed</Button></div>}
                {canResolve && active?.assignmentResolution === 'legacy-unresolved' && <Button variant="secondary" disabled={busy} onClick={() => void openPlacement('resolve')}>Resolve legacy assignment</Button>}
                {!canOperate && <Badge>View only</Badge>}
              </div>
              {history.length === 0 ? <EmptyState icon="bed" title="No allotment history">No allocation records are linked to this Student.</EmptyState> : <Table label={`${student.name} allotment history`}>
                <thead><tr><Th>Status</Th><Th>Resolution</Th><Th>Room</Th><Th>Bed</Th><Th>Assigned</Th><Th>Resolved at</Th><Th>Released</Th></tr></thead>
                <tbody>{history.map((item) => <tr key={item._id}>
                  <Td><Badge>{item.status}</Badge></Td><Td>{item.assignmentResolution === 'legacy-unresolved' ? <Badge>Unresolved</Badge> : 'Verified'}</Td>
                  <Td>{item.room ? `Room ${item.room.number}` : 'Room unavailable'}</Td><Td>{item.bed?.label ?? '—'}</Td>
                  <Td>{item.assignedAt ? formatCampusTimestamp(item.assignedAt) : 'Unknown'}</Td><Td>{item.resolvedAt ? formatCampusTimestamp(item.resolvedAt) : '—'}</Td><Td>{item.releasedAt ? formatCampusTimestamp(item.releasedAt) : '—'}</Td>
                </tr>)}</tbody>
              </Table>}
            </>}
      </div>
    </Dialog>

    <Dialog open={!!placement} title={placement === 'allocate' ? 'Allocate Student to a Bed' : placement === 'transfer' ? 'Transfer Student to a Bed' : 'Resolve legacy assignment'} onClose={closePlacement} wide footer={<><Button variant="secondary" disabled={busy} onClick={closePlacement}>Cancel</Button><Button disabled={busy || choiceLoading || !selectedBedId} onClick={() => void submitPlacement()}>{busy ? 'Saving…' : placement === 'allocate' ? 'Allocate' : placement === 'transfer' ? 'Transfer' : 'Resolve'}</Button></>}>
      <div className="space-y-4">
        {choiceError && <Alert tone="error" title="Inventory choices unavailable" action={<Button size="sm" variant="secondary" onClick={retryChoices}>Retry</Button>}>{choiceError}</Alert>}
        {placement === 'resolve' ? <p className="text-sm text-muted">This Room has unresolved physical occupancy. Choose a Bed only after physically confirming it is the Student's actual Bed; the resolution timestamp will be recorded separately and the unknown original assignment date will remain unknown.</p> : <>
          <Field label="Hostel" required>{(props) => <Select {...props} value={selectedHostelId} disabled={choiceLoading} onChange={(event) => { setSelectedHostelId(event.target.value); void loadRooms(event.target.value) }}><option value="">Select a Hostel</option>{hostels.map((hostel) => <option key={hostel._id} value={hostel._id}>{hostel.code} — {hostel.name}</option>)}</Select>}</Field>
          {selectedHostelId && <Field label="Room" required>{(props) => <Select {...props} value={selectedRoomId} disabled={choiceLoading} onChange={(event) => void loadBeds(event.target.value)}><option value="">Select a Room</option>{rooms.map((room) => <option key={room._id} value={room._id}>Room {room.number} — {room.type}</option>)}</Select>}</Field>}
        </>}
        {selectedRoomId && <Field label={placement === 'resolve' ? 'Physically verified Bed' : 'Available Bed'} required hint={placement === 'resolve' ? 'Only select a Bed after confirming the physical assignment on site.' : 'Occupied and Maintenance Beds are not selectable.'}>
          {(props) => <Select {...props} value={selectedBedId} disabled={choiceLoading || availableBeds.length === 0} onChange={(event) => setSelectedBedId(event.target.value)}>
            <option value="">{bedPrompt}</option>
            {availableBeds.map((bed) => <option key={bed._id} value={bed._id}>Bed {bed.label}{bed.state === 'Unverified' ? ' — physical verification required' : ''}</option>)}
          </Select>}
        </Field>}
        {choiceLoading && <Spinner label="Loading housing inventory" />}
        {!choiceLoading && !choiceError && unresolvedAssignments > 0 && placement !== 'resolve' && <Alert tone="warning" title="Room assignment is blocked">This Room has unresolved legacy occupancy. Resolve it before creating or changing allotments.</Alert>}
        {!choiceLoading && !choiceError && placement === 'resolve' && unresolvedAssignments > 0 && <Alert tone="warning">The Bed inventory is not a record of the Student's historical physical Bed. Confirm the correct Bed on site before resolving.</Alert>}
        {!choiceLoading && !choiceError && selectedRoomId && availableBeds.length === 0 && <Alert tone="warning">This Room has no Beds currently reported as Available. Refresh inventory before retrying.</Alert>}
      </div>
    </Dialog>

    <Dialog open={!!releaseTarget} onClose={() => { if (!busy) setReleaseTarget(null) }} title="Release this Bed allotment?" footer={<><Button variant="secondary" disabled={busy} onClick={() => setReleaseTarget(null)}>Cancel</Button><Button variant="danger" disabled={busy} onClick={() => void release()}>{busy ? 'Releasing…' : 'Confirm release'}</Button></>}>
      <p className="text-sm">This ends the active Room and Bed assignment for {student.name}. Historical allotment and check-in records remain available.</p>
      {actionError && <div className="mt-4"><Alert tone="error">{actionError}</Alert></div>}
    </Dialog>
  </>
}
