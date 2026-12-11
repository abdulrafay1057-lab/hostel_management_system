import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Spinner, Table, Td, Th } from './ui'
import { allotmentsApi, type Allotment } from '../lib/api'
import { fmtDate } from '../lib/sample'
import { activeAllotment, studentHousingState, verifiedBedLabel } from '../lib/housing'

export default function StudentHousingView() {
  const [history, setHistory] = useState<Allotment[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const active = activeAllotment(history)
  const state = studentHousingState(active)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const records = await allotmentsApi.listMine()
      setHistory(records)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Your housing information could not be loaded.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  if (loading) return <><PageHeader title="My Room" description="Your current housing assignment and allotment history." /><Spinner label="Loading your housing information" /></>
  if (error) return <><PageHeader title="My Room" description="Your current housing assignment and allotment history." /><Alert tone="error" title="Housing information could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>}>{error}</Alert></>

  return <div className="space-y-6">
    <PageHeader title="My Room" description="Your current housing assignment and allotment history." actions={<Button variant="secondary" onClick={() => void load()}>Refresh</Button>} />
    <Card title="Current housing assignment">
      {state === 'unassigned' ? <EmptyState icon="bed" title="No active allotment">There is no current Room or Bed assignment linked to your account.</EmptyState> : active && state === 'unresolved' ? <div className="space-y-3">
        <Badge>Legacy assignment — unresolved</Badge>
        <p className="text-sm">{active.hostel?.name ?? 'Hostel unavailable'}{active.room?.number ? ` · Room ${active.room.number}` : ''}</p>
        <p className="text-sm text-amber-800">The physical Bed has not been verified, so no Bed label is shown.</p>
        <p className="text-sm">Status: {active.status}</p>
        {active.assignedAt && <p className="text-sm">Assigned: {fmtDate(active.assignedAt)}</p>}
        {active.academicSession && <p className="text-sm">Academic session: {active.academicSession}</p>}
      </div> : active ? <div className="grid gap-4 sm:grid-cols-2">
        <div><p className="text-xs text-muted">Hostel</p><p className="font-semibold">{active.hostel?.name ?? 'Unavailable'}</p></div>
        <div><p className="text-xs text-muted">Room</p><p className="font-semibold">{active.room?.number ? `Room ${active.room.number}` : 'Unavailable'}</p></div>
        <div><p className="text-xs text-muted">Verified Bed</p><p className="font-semibold">{verifiedBedLabel(active) ?? 'Bed unavailable'}</p></div>
        <div><p className="text-xs text-muted">Status</p><Badge>{active.status}</Badge></div>
        {active.assignedAt && <div><p className="text-xs text-muted">Assigned</p><p className="font-semibold">{fmtDate(active.assignedAt)}</p></div>}
        {active.releasedAt && <div><p className="text-xs text-muted">Released</p><p className="font-semibold">{fmtDate(active.releasedAt)}</p></div>}
        {active.academicSession && <div><p className="text-xs text-muted">Academic session</p><p className="font-semibold">{active.academicSession}</p></div>}
      </div> : null}
    </Card>
    <Card title="Allotment history" pad={false}>
      {history.length === 0 ? <EmptyState icon="bed" title="No allotment history">Your previous Room and Bed assignments will appear here.</EmptyState> : <Table label="My allotment history">
        <thead><tr><Th>Status</Th><Th>Assignment</Th><Th>Hostel</Th><Th>Room</Th><Th>Bed</Th><Th>Assigned</Th><Th>Released</Th><Th>Academic session</Th></tr></thead>
        <tbody>{history.map((item) => <tr key={item._id}>
          <Td><Badge>{item.status}</Badge></Td>
          <Td>{item.assignmentResolution === 'legacy-unresolved' ? 'Unresolved legacy assignment' : 'Verified'}</Td>
          <Td>{item.hostel?.name ?? 'Unavailable'}</Td>
          <Td>{item.room?.number ? `Room ${item.room.number}` : 'Unavailable'}</Td>
          <Td>{verifiedBedLabel(item) ?? (item.assignmentResolution === 'legacy-unresolved' ? 'Unresolved' : 'Unavailable')}</Td>
          <Td>{item.assignedAt ? fmtDate(item.assignedAt) : '—'}</Td>
          <Td>{item.releasedAt ? fmtDate(item.releasedAt) : '—'}</Td>
          <Td>{item.academicSession || '—'}</Td>
        </tr>)}</tbody>
      </Table>}
    </Card>
  </div>
}
