import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, PageHeader, Spinner, StatCard, Table, Td, Th } from '../components/ui'
import { maintenanceApi, paymentsApi, roomsApi, type Payment, type Room, type Ticket } from '../lib/api'
import { money } from '../lib/sample'
import { useStudents } from '../lib/students-context'

function downloadCsv(filename: string, headers: string[], rows: (string | number)[][]) {
  const esc = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const csv = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export default function Reports() {
  const { students, loading: studentsLoading, error: studentsError, reload: reloadStudents } = useStudents()
  const [rooms, setRooms] = useState<Room[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [loading, setLoading] = useState(true)
  const [errors, setErrors] = useState<string[]>([])

  const loadData = useCallback(async () => {
    setLoading(true)
    setErrors([])
    const results = await Promise.allSettled([roomsApi.list(), paymentsApi.list(), maintenanceApi.list()])
    const labels = ['Rooms', 'Payments', 'Maintenance']
    const failures: string[] = []
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        failures.push(`${labels[index]}: ${result.reason instanceof Error ? result.reason.message : 'Request failed.'}`)
        return
      }
      if (index === 0) setRooms(result.value as Room[])
      else if (index === 1) setPayments(result.value as Payment[])
      else setTickets(result.value as Ticket[])
    })
    setErrors(failures)
    setLoading(false)
  }, [])
  useEffect(() => { void loadData() }, [loadData])

  if (loading || studentsLoading) return <><PageHeader title="Reports & exports" description="Operational summaries and CSV downloads from live hostel records." /><Spinner label="Loading report data" /></>
  if (errors.length > 0 || studentsError) return <><PageHeader title="Reports & exports" description="Operational summaries and CSV downloads from live hostel records." /><Alert tone="error" title="The report could not be completed" action={<Button size="sm" variant="secondary" onClick={() => { void loadData(); reloadStudents() }}>Retry</Button>}>{studentsError && <p>Students: {studentsError.message}</p>}{errors.map((message) => <p key={message}>{message}</p>)}</Alert></>

  const totalBeds = rooms.reduce((a, r) => a + r.capacity, 0)
  const occupiedBeds = rooms.reduce((a, r) => a + r.occupied, 0)
  const occupancyRate = totalBeds ? Math.round((occupiedBeds / totalBeds) * 100) : 0
  const paidTotal = payments.filter((p) => p.status === 'Paid').reduce((a, p) => a + p.amount, 0)
  const overdueTotal = payments.filter((p) => p.status === 'Overdue').reduce((a, p) => a + p.amount, 0)
  const resolvedCount = tickets.filter((t) => t.status === 'Resolved').length

  const roomTypes = ['Single', 'Double', 'Triple', 'Dorm'] as const

  return (
    <>
      <PageHeader
        title="Reports & exports"
        description="Operational summaries and CSV downloads from live hostel records."
        actions={<Button variant="secondary" onClick={() => window.print()}>Print summary</Button>}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Occupancy rate" value={`${occupancyRate}%`} hint={`${occupiedBeds} of ${totalBeds} beds`} icon="bed" />
        <StatCard label="Assigned students" value={`${students.filter((s) => s.roomNumber).length}/${students.length}`} hint="Active residents" icon="users" tone="blue" />
        <StatCard label="Collected / Overdue" value={money(paidTotal)} hint={`${money(overdueTotal)} overdue`} icon="card" />
        <StatCard label="Maintenance resolved" value={`${resolvedCount}/${tickets.length}`} hint="Completed requests" icon="wrench" tone="amber" />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Occupancy by room type" pad={false}>
          <Table label="Occupancy by room type">
            <thead><tr><Th>Type</Th><Th>Rooms</Th><Th>Capacity</Th><Th>Occupied</Th><Th>Status</Th></tr></thead>
            <tbody>
              {roomTypes.map((t) => {
                const list = rooms.filter((r) => r.type === t)
                const cap = list.reduce((a, r) => a + r.capacity, 0)
                const occ = list.reduce((a, r) => a + r.occupied, 0)
                const free = list.reduce((a, r) => a + Math.max(0, r.capacity - r.occupied - r.unavailable), 0)
                return (
                  <tr key={t}>
                    <Td className="font-semibold">{t}</Td>
                    <Td>{list.length}</Td>
                    <Td>{cap}</Td>
                    <Td>{occ}</Td>
                    <Td><Badge tone={free > 0 ? 'green' : 'slate'}>{free > 0 ? `${free} free` : 'Full'}</Badge></Td>
                  </tr>
                )
              })}
            </tbody>
          </Table>
        </Card>

        <Card title="Export CSV reports">
          <p className="mt-1 text-sm text-muted">Download current records for offline reporting or academic submission.</p>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <Button variant="secondary" onClick={() => downloadCsv('students-report.csv', ['Name', 'Registration No', 'Email', 'Phone', 'Department', 'Room'], students.map((s) => [s.name, s.registrationNumber, s.email, s.phone, s.department, s.roomNumber || 'Unassigned']))}>
              Export students ({students.length})
            </Button>
            <Button variant="secondary" onClick={() => downloadCsv('rooms-report.csv', ['Room', 'Type', 'Floor', 'Capacity', 'Occupied', 'Unavailable', 'Status', 'Occupants'], rooms.map((r) => [r.number, r.type, r.floor, r.capacity, r.occupied, r.unavailable, r.status, r.occupants?.join('; ') ?? '']))}>
              Export rooms ({rooms.length})
            </Button>
            <Button variant="secondary" onClick={() => downloadCsv('payments-report.csv', ['Transaction ID', 'Student', 'Reg No', 'Description', 'Amount (PKR)', 'Date', 'Status'], payments.map((p) => [p.id, p.student, p.reg, p.description, p.amount, p.date, p.status]))}>
              Export payments ({payments.length})
            </Button>
            <Button variant="secondary" onClick={() => downloadCsv('maintenance-report.csv', ['Ticket ID', 'Room', 'Issue', 'Priority', 'Date', 'Status'], tickets.map((t) => [t.id, t.room, t.issue, t.priority, t.date, t.status]))}>
              Export maintenance ({tickets.length})
            </Button>
          </div>
        </Card>
      </div>
    </>
  )
}
