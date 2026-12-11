import { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, FilterSelect, Input, PageHeader, Select, Table, Td, Th } from '../components/ui'
import { bedsApi, hostelsApi, roomsApi, type Bed, type Hostel, type Room } from '../lib/api'
import { useAuth } from '../lib/auth-context'
import { canManageHousingInventory, canViewHousingInventory } from '../lib/router'
import StudentHousingView from '../components/StudentHousingView'

type RoomDraft = { number: string; type: Room['type']; floor: string; capacity: string }
const blankRoom: RoomDraft = { number: '', type: 'Double', floor: '1', capacity: '2' }

export default function Rooms() {
  const { user } = useAuth()
  const isStudent = user?.role === 'student'
  const canManage = canManageHousingInventory(user?.role)
  const [hostels, setHostels] = useState<Hostel[]>([])
  const [hostelsLoading, setHostelsLoading] = useState(!isStudent)
  const [hostelsError, setHostelsError] = useState('')
  const [selectedHostelId, setSelectedHostelId] = useState('')
  const selectedHostel = hostels.find((hostel) => hostel._id === selectedHostelId) ?? null
  const [rooms, setRooms] = useState<Room[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [status, setStatus] = useState('')
  const [type, setType] = useState('')
  const [selectedRoom, setSelectedRoom] = useState<Room | null>(null)
  const [beds, setBeds] = useState<Bed[]>([])
  const [unresolvedAssignments, setUnresolvedAssignments] = useState(0)
  const [bedsLoading, setBedsLoading] = useState(false)
  const [bedsError, setBedsError] = useState('')
  const [busyBedId, setBusyBedId] = useState('')
  const [hostelDialog, setHostelDialog] = useState<'create' | 'edit' | 'archive' | null>(null)
  const [roomDialog, setRoomDialog] = useState<'create' | 'edit' | 'archive' | null>(null)
  const [hostelDraft, setHostelDraft] = useState({ code: '', name: '', address: '', status: 'Active' as 'Active' | 'Inactive' })
  const [roomDraft, setRoomDraft] = useState<RoomDraft>(blankRoom)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [actionError, setActionError] = useState('')

  const loadHostels = useCallback(async () => {
    if (isStudent) return
    setHostelsLoading(true)
    setHostelsError('')
    try {
      const records = await hostelsApi.list()
      setHostels(records)
      setSelectedHostelId((current) => records.some((item) => item._id === current) ? current : records[0]?._id ?? '')
    } catch (error) {
      setHostelsError(error instanceof Error ? error.message : 'Hostels could not be loaded.')
    } finally {
      setHostelsLoading(false)
    }
  }, [isStudent])

  const loadRooms = useCallback(async () => {
    if (isStudent) {
      setRooms([])
      setLoading(false)
      setLoadError('')
      return
    }
    if (!isStudent && !selectedHostelId) {
      setRooms([])
      setLoading(false)
      setLoadError('')
      return
    }
    setLoading(true)
    setLoadError('')
    try {
      setRooms(await roomsApi.list(isStudent ? {} : { hostelId: selectedHostelId }))
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Room information could not be loaded.')
    } finally {
      setLoading(false)
    }
  }, [isStudent, selectedHostelId])

  useEffect(() => { void loadHostels() }, [loadHostels])
  useEffect(() => { void loadRooms() }, [loadRooms])
  useEffect(() => {
    setSelectedRoom(null)
    setBeds([])
    setUnresolvedAssignments(0)
    setHostels([])
    setSelectedHostelId('')
  }, [user?._id, user?.role])

  const rows = useMemo(() => rooms.filter((room) => (!status || room.status === status) && (!type || room.type === type)), [rooms, status, type])
  const freeBeds = (room: Room) => room.capacity - room.occupied - room.unavailable

  if (isStudent) return <StudentHousingView />

  const showRoom = async (room: Room) => {
    setSelectedRoom(room)
    setBeds([])
    setUnresolvedAssignments(0)
    setBedsError('')
    if (isStudent) return
    setBedsLoading(true)
    try {
      const inventory = await bedsApi.listForRoom(room._id)
      setBeds(inventory.beds)
      setUnresolvedAssignments(inventory.unresolvedAssignments)
    } catch (error) {
      setBedsError(error instanceof Error ? error.message : 'Bed inventory could not be loaded.')
    } finally {
      setBedsLoading(false)
    }
  }

  const loadBeds = async () => {
    if (!selectedRoom || isStudent) return
    setBedsLoading(true)
    setBedsError('')
    setUnresolvedAssignments(0)
    try {
      const inventory = await bedsApi.listForRoom(selectedRoom._id)
      setBeds(inventory.beds)
      setUnresolvedAssignments(inventory.unresolvedAssignments)
    }
    catch (error) { setBedsError(error instanceof Error ? error.message : 'Bed inventory could not be loaded.') }
    finally { setBedsLoading(false) }
  }

  const runAction = async (action: () => Promise<unknown>, success: string, refresh: () => Promise<void>) => {
    setBusy(true)
    setActionError('')
    setMessage('')
    try {
      await action()
      setMessage(success)
      await refresh()
      return true
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The request could not be completed.')
      return false
    } finally { setBusy(false) }
  }

  const submitHostel = async (event: React.FormEvent) => {
    event.preventDefault()
    const input = { code: hostelDraft.code.trim(), name: hostelDraft.name.trim(), address: hostelDraft.address.trim() }
    if (!input.name || (hostelDialog === 'create' && !input.code)) { setActionError('Enter the required Hostel name and code.'); return }
    const ok = await runAction(
      () => hostelDialog === 'edit' && selectedHostel
        ? hostelsApi.update(selectedHostel._id, { name: input.name, address: input.address, status: hostelDraft.status })
        : hostelsApi.create(input),
      hostelDialog === 'edit' ? 'Hostel details updated.' : 'Hostel created.',
      loadHostels,
    )
    if (ok) setHostelDialog(null)
  }

  const archiveHostel = async () => {
    if (!selectedHostel) return
    const ok = await runAction(() => hostelsApi.archive(selectedHostel._id), 'Hostel archived.', loadHostels)
    if (ok) setHostelDialog(null)
  }

  const submitRoom = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!roomDraft.number.trim() || Number(roomDraft.floor) < 1 || Number(roomDraft.capacity) < 1 || !Number.isInteger(Number(roomDraft.floor)) || !Number.isInteger(Number(roomDraft.capacity))) {
      setActionError('Enter a valid room number, floor, and capacity.')
      return
    }
    const ok = await runAction(
      () => roomDialog === 'edit' && selectedRoom
        ? roomsApi.update(selectedRoom._id, { number: roomDraft.number.trim(), type: roomDraft.type, floor: Number(roomDraft.floor) })
        : roomsApi.create({ hostelId: selectedHostelId, number: roomDraft.number.trim(), type: roomDraft.type, floor: Number(roomDraft.floor), capacity: Number(roomDraft.capacity) }),
      roomDialog === 'edit' ? 'Room details updated.' : 'Room created with its Bed inventory.',
      loadRooms,
    )
    if (ok) setRoomDialog(null)
  }

  const archiveRoom = async () => {
    if (!selectedRoom) return
    const ok = await runAction(() => roomsApi.archive(selectedRoom._id), 'Room archived.', loadRooms)
    if (ok) { setRoomDialog(null); setSelectedRoom(null) }
  }

  const toggleBedMaintenance = async (bed: Bed) => {
    setBusyBedId(bed._id)
    setBedsError('')
    try {
      await bedsApi.setMaintenance(bed._id, bed.state === 'Maintenance' ? 'Available' : 'Maintenance')
      await loadBeds()
    } catch (error) {
      setBedsError(error instanceof Error ? error.message : 'Bed state could not be updated.')
    } finally { setBusyBedId('') }
  }

  const startHostelEdit = () => {
    if (!selectedHostel) return
    setHostelDraft({ code: selectedHostel.code, name: selectedHostel.name, address: selectedHostel.address ?? '', status: selectedHostel.status === 'Inactive' ? 'Inactive' : 'Active' })
    setActionError('')
    setHostelDialog('edit')
  }

  if (!canViewHousingInventory(user?.role)) return <Alert tone="error">This account does not have access to housing inventory.</Alert>

  return <div className="space-y-6">
    <PageHeader title={isStudent ? 'My Room' : 'Rooms & beds'} description={isStudent ? 'View your assigned room and Bed.' : 'Manage Hostel, Room, and Bed inventory.'} actions={<>
      {canManage && <Button variant="secondary" onClick={() => { setHostelDraft({ code: '', name: '', address: '', status: 'Active' }); setHostelDialog('create'); setActionError('') }}>Add Hostel</Button>}
      {canManage && selectedHostel?.status === 'Active' && <Button icon="plus" onClick={() => { setRoomDraft(blankRoom); setRoomDialog('create'); setActionError('') }}>Add room</Button>}
    </>} />
    {actionError && <Alert tone="error" onClose={() => setActionError('')}>{actionError}</Alert>}
    {message && <Alert tone="success" onClose={() => setMessage('')}>{message}</Alert>}

    {!isStudent && <Card pad={false}>
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-end">
        <Field label="Hostel" required hint="Select the Hostel whose Rooms and Beds you want to view.">
          {(props) => <Select {...props} value={selectedHostelId} disabled={hostelsLoading || !!hostelsError} onChange={(event) => setSelectedHostelId(event.target.value)}>
            <option value="">Select a Hostel</option>
            {hostels.map((hostel) => <option key={hostel._id} value={hostel._id}>{hostel.code} — {hostel.name}</option>)}
          </Select>}
        </Field>
        {canManage && selectedHostel && <>
          <Button variant="secondary" disabled={busy} onClick={startHostelEdit}>Edit Hostel</Button>
          <Button variant="danger" disabled={busy} onClick={() => { setHostelDialog('archive'); setActionError('') }}>Archive Hostel</Button>
        </>}
      </div>
      {hostelsLoading && <p className="px-4 pb-4 text-sm text-muted">Loading Hostels…</p>}
      {hostelsError && <div className="p-4 pt-0"><Alert tone="error" title="Hostels could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadHostels()}>Retry</Button>}>{hostelsError}</Alert></div>}
      {!hostelsLoading && !hostelsError && hostels.length === 0 && <div className="p-4 pt-0"><EmptyState icon="home" title="No active Hostels">{canManage ? 'Create a Hostel before adding Rooms.' : 'No Hostel inventory is available.'}</EmptyState></div>}
    </Card>}

    {loadError && <Alert tone="error" title={isStudent ? 'Your room information could not be loaded' : 'Rooms could not be loaded'} action={<Button size="sm" variant="secondary" onClick={() => void loadRooms()}>Retry</Button>}>{loadError}</Alert>}
    {!isStudent && !selectedHostelId ? null : <Card pad={false}>
      {!isStudent && <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row">
        <FilterSelect label="Status" value={status} onChange={setStatus} options={['Available', 'Full', 'Maintenance']} />
        <FilterSelect label="Type" value={type} onChange={setType} options={['Single', 'Double', 'Triple', 'Dorm']} />
      </div>}
      {loading ? <div className="p-8 text-center text-sm text-muted">Loading rooms…</div>
        : loadError ? null
          : rows.length === 0
            ? <EmptyState icon="bed" title={isStudent ? 'No room assigned' : 'No rooms in this Hostel'}>{isStudent ? 'There is no room assignment linked to your account yet. Contact hostel staff if you think this is an error.' : 'Create a Room or adjust the filters.'}</EmptyState>
            : <Table label={isStudent ? 'My room' : 'Rooms'}>
              <thead><tr><Th>Room</Th><Th>Type</Th><Th>Floor</Th><Th>Capacity</Th><Th>Occupied</Th><Th>Available</Th><Th>Status</Th>{canManage && <Th className="text-right">Actions</Th>}</tr></thead>
              <tbody>{rows.map((room) => <tr key={room._id} className="hover:bg-canvas/60">
                <Td><button className="font-bold text-brand-700 hover:underline" onClick={() => void showRoom(room)}>Room {room.number}</button></Td>
                <Td>{room.type}</Td><Td>{room.floor}</Td><Td>{room.capacity}</Td><Td>{room.occupied}</Td><Td>{freeBeds(room)}</Td><Td><Badge>{room.status}</Badge></Td>
                {canManage && <Td><div className="flex justify-end gap-2"><Button size="sm" variant="secondary" disabled={busy} onClick={() => { setSelectedRoom(room); setRoomDraft({ number: room.number, type: room.type, floor: String(room.floor), capacity: String(room.capacity) }); setRoomDialog('edit'); setActionError('') }}>Edit</Button><Button size="sm" variant="danger" disabled={busy} onClick={() => { setSelectedRoom(room); setRoomDialog('archive'); setActionError('') }}>Archive</Button></div></Td>}
              </tr>)}</tbody>
            </Table>}
    </Card>}

    <Dialog open={hostelDialog === 'create' || hostelDialog === 'edit'} onClose={() => setHostelDialog(null)} title={hostelDialog === 'edit' ? 'Edit Hostel details' : 'Create Hostel'} footer={<><Button variant="secondary" disabled={busy} onClick={() => setHostelDialog(null)}>Cancel</Button><Button disabled={busy} onClick={(event) => { const form = (event.currentTarget.closest('dialog')?.querySelector('form')); form?.requestSubmit() }}>{busy ? 'Saving…' : 'Save'}</Button></>}>
      <form onSubmit={(event) => void submitHostel(event)} className="space-y-4">
        {hostelDialog === 'create' && <Field label="Hostel code" required>{(props) => <Input {...props} value={hostelDraft.code} onChange={(event) => setHostelDraft({ ...hostelDraft, code: event.target.value })} />}</Field>}
        <Field label="Hostel name" required>{(props) => <Input {...props} value={hostelDraft.name} onChange={(event) => setHostelDraft({ ...hostelDraft, name: event.target.value })} />}</Field>
        <Field label="Address">{(props) => <Input {...props} value={hostelDraft.address} onChange={(event) => setHostelDraft({ ...hostelDraft, address: event.target.value })} />}</Field>
        {hostelDialog === 'edit' && <Field label="Status" required>{(props) => <Select {...props} value={hostelDraft.status} onChange={(event) => setHostelDraft({ ...hostelDraft, status: event.target.value as 'Active' | 'Inactive' })}><option>Active</option><option>Inactive</option></Select>}</Field>}
      </form>
    </Dialog>
    <Dialog open={hostelDialog === 'archive'} onClose={() => setHostelDialog(null)} title="Archive this Hostel?" footer={<><Button variant="secondary" disabled={busy} onClick={() => setHostelDialog(null)}>Cancel</Button><Button variant="danger" disabled={busy} onClick={() => void archiveHostel()}>{busy ? 'Archiving…' : 'Confirm archive'}</Button></>}>
      <p className="text-sm text-muted">{selectedHostel?.name} will be archived. The backend will reject this if active Rooms or allotments remain.</p>
    </Dialog>
    <Dialog open={roomDialog === 'create' || roomDialog === 'edit'} onClose={() => setRoomDialog(null)} title={roomDialog === 'edit' ? `Edit Room ${selectedRoom?.number}` : 'Add a new room'} wide footer={<><Button variant="secondary" disabled={busy} onClick={() => setRoomDialog(null)}>Cancel</Button><Button disabled={busy} onClick={(event) => { const form = event.currentTarget.closest('dialog')?.querySelector('form'); form?.requestSubmit() }}>{busy ? 'Saving…' : 'Save room'}</Button></>}>
      <form onSubmit={(event) => void submitRoom(event)} className="grid gap-4 sm:grid-cols-2">
        <Field label="Room number" required>{(props) => <Input {...props} value={roomDraft.number} onChange={(event) => setRoomDraft({ ...roomDraft, number: event.target.value })} />}</Field>
        <Field label="Room type" required>{(props) => <Select {...props} value={roomDraft.type} onChange={(event) => setRoomDraft({ ...roomDraft, type: event.target.value as Room['type'] })}><option>Single</option><option>Double</option><option>Triple</option><option>Dorm</option></Select>}</Field>
        <Field label="Floor" required>{(props) => <Input {...props} type="number" min="1" value={roomDraft.floor} onChange={(event) => setRoomDraft({ ...roomDraft, floor: event.target.value })} />}</Field>
        {roomDialog === 'create' && <Field label="Capacity (Beds)" required hint="The server creates alphabetical Bed labels for this capacity.">{(props) => <Input {...props} type="number" min="1" max="20" value={roomDraft.capacity} onChange={(event) => setRoomDraft({ ...roomDraft, capacity: event.target.value })} />}</Field>}
      </form>
    </Dialog>
    <Dialog open={roomDialog === 'archive'} onClose={() => setRoomDialog(null)} title="Archive this Room?" footer={<><Button variant="secondary" disabled={busy} onClick={() => setRoomDialog(null)}>Cancel</Button><Button variant="danger" disabled={busy} onClick={() => void archiveRoom()}>{busy ? 'Archiving…' : 'Confirm archive'}</Button></>}>
      <p className="text-sm text-muted">Room {selectedRoom?.number} will be archived. The backend will prevent archival while active allotments remain.</p>
    </Dialog>
    <Dialog open={!!selectedRoom && !roomDialog} onClose={() => setSelectedRoom(null)} title={`Room ${selectedRoom?.number ?? ''} inventory`} wide footer={<><Button variant="secondary" onClick={() => void loadBeds()} disabled={bedsLoading || isStudent}>Refresh Beds</Button><Button onClick={() => setSelectedRoom(null)}>Done</Button></>}>
      {selectedRoom && <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">{[['Hostel', hostels.find((item) => item._id === selectedRoom.hostelId)?.name ?? (isStudent ? 'Assigned Hostel' : '—')], ['Type', selectedRoom.type], ['Floor', String(selectedRoom.floor)], ['Capacity', `${selectedRoom.capacity} beds`]].map(([label, value]) => <div key={label}><dt className="text-muted">{label}</dt><dd className="font-semibold">{value}</dd></div>)}</dl>
        {isStudent
          ? <div className="rounded-lg bg-canvas p-4 text-sm"><p className="font-semibold">Your Bed</p><p className="mt-1">{selectedRoom.assignedBed?.label ?? 'No verified Bed is linked to this assignment.'}</p><Badge>{selectedRoom.assignedBed?.state ?? 'Unassigned'}</Badge></div>
          : <>
            {bedsError && <Alert tone="error" title="Bed inventory could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadBeds()}>Retry</Button>}>{bedsError}</Alert>}
            {unresolvedAssignments > 0 && <Alert tone="warning" title="Legacy occupancy is unresolved">
              {unresolvedAssignments} active legacy assignment{unresolvedAssignments === 1 ? '' : 's'} reserve capacity in this Room without a verified physical Bed. Unassigned Beds are shown as Unverified. Allocation, capacity changes, and Bed maintenance remain blocked until an authorized operator verifies the legacy assignment.
            </Alert>}
            {bedsLoading ? <p className="py-4 text-center text-sm text-muted">Loading Beds…</p> : bedsError ? null : beds.length === 0 ? <EmptyState icon="bed" title="No Beds found">This Room has no active Bed inventory.</EmptyState> : <Table label={`Beds in room ${selectedRoom.number}`}>
              <thead><tr><Th>Bed</Th><Th>State</Th>{canManage && <Th className="text-right">Maintenance</Th>}</tr></thead>
              <tbody>{beds.map((bed) => <tr key={bed._id}><Td className="font-semibold">{bed.label}</Td><Td><Badge>{bed.state}</Badge></Td>{canManage && <Td className="text-right">{!unresolvedAssignments && bed.state !== 'Occupied' && bed.state !== 'Unverified' && <Button size="sm" variant={bed.state === 'Maintenance' ? 'secondary' : 'danger'} disabled={busyBedId === bed._id} onClick={() => void toggleBedMaintenance(bed)}>{busyBedId === bed._id ? 'Saving…' : bed.state === 'Maintenance' ? 'Restore Bed' : 'Mark maintenance'}</Button>}</Td>}</tr>)}</tbody>
            </Table>}
          </>}
      </div>}
    </Dialog>
  </div>
}
