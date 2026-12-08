import { useEffect, useState, type ReactNode } from 'react'
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Spinner, Table, Td, Th } from '../components/ui'
import { ApiError, allotmentsApi, paymentsApi, studentsApi, type Allotment, type Payment, type Student } from '../lib/api'
import { useStudents } from '../lib/students-context'
import { canLoadOperationalRecords, canOperateAllotments, go } from '../lib/router'
import { fmtDate, money } from '../lib/sample'
import { useAuth } from '../lib/auth-context'
import { paymentsForStudent } from '../lib/housing'
import { formatCampusTimestamp } from '../lib/dates'
import StudentAllotmentManager from '../components/StudentAllotmentManager'

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="py-3 sm:grid sm:grid-cols-3 sm:gap-4">
    <dt className="text-sm font-semibold text-muted">{label}</dt>
    <dd className="mt-0.5 break-words text-sm font-medium sm:col-span-2 sm:mt-0">{children || <span className="text-muted">Not provided</span>}</dd>
  </div>
)

export default function StudentProfile({ id }: { id: string }) {
  const { user } = useAuth()
  const { flash, setFlash, reload: reloadStudents } = useStudents()
  const [s, setS] = useState<Student | null>(null)
  const [err, setErr] = useState<ApiError | null>(null)
  const [allotments, setAllotments] = useState<Allotment[]>([])
  const [housingLoading, setHousingLoading] = useState(true)
  const [housingError, setHousingError] = useState('')
  const [payments, setPayments] = useState<Payment[]>([])
  const [paymentsLoading, setPaymentsLoading] = useState(true)
  const [paymentsError, setPaymentsError] = useState('')
  const [tick, setTick] = useState(0)
  const [manageHousing, setManageHousing] = useState(false)
  const activeAllotment = allotments.find((item) => item.status === 'active') ?? null
  const canSeePayments = canLoadOperationalRecords(user?.role)

  useEffect(() => {
    let cancelled = false
    setS(null)
    setErr(null)
    setHousingLoading(true)
    setHousingError('')
    setPaymentsLoading(canSeePayments)
    setPaymentsError('')

    studentsApi.get(id).then((student) => { if (!cancelled) setS(student) }).catch((error) => { if (!cancelled) setErr(error) })
    allotmentsApi.listForStudent(id).then((records) => { if (!cancelled) setAllotments(records) }).catch((error) => {
      if (!cancelled) setHousingError(error instanceof Error ? error.message : 'Housing assignment could not be loaded.')
    }).finally(() => { if (!cancelled) setHousingLoading(false) })

    if (canSeePayments) {
      paymentsApi.list().then((records) => { if (!cancelled) setPayments(paymentsForStudent(records, id)) }).catch((error) => {
        if (!cancelled) setPaymentsError(error instanceof Error ? error.message : 'Payment history could not be loaded.')
      }).finally(() => { if (!cancelled) setPaymentsLoading(false) })
    } else {
      setPayments([])
      setPaymentsLoading(false)
    }
    return () => { cancelled = true }
  }, [id, tick, canSeePayments])

  if (err?.status === 404 || (err && err.status === 400))
    return <Card><EmptyState icon="search" title="Student not found" action={<Button onClick={() => go('/students')}>Back to students</Button>}>No student exists with this ID. They may have been archived or the ID is invalid.</EmptyState></Card>
  if (err) return <Alert tone="error" title="Could not load this student" action={<Button size="sm" variant="secondary" icon="refresh" onClick={() => setTick((current) => current + 1)}>Try again</Button>}>{err.message}</Alert>
  if (!s) return <Spinner label="Loading profile" />

  const retry = () => setTick((current) => current + 1)
  return (
    <>
      <a href="#/students" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 hover:underline"><span className="size-4"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M20 11H7.830l5.590-5.590L12 4l-8 8 8 8 1.410-1.410L7.830 13H20z" /></svg></span>All students</a>
      <PageHeader title={s.name} description={`Registration ${s.registrationNumber}`} actions={<Button icon="edit" onClick={() => go(`/students/${s._id}/edit`)}>Edit student</Button>} />
      {flash && <Alert tone="success" onClose={() => setFlash(null)}>{flash}</Alert>}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Student record" className="lg:col-span-2">
          <dl className="mt-2 divide-y divide-line">
            <Row label="Full name">{s.name}</Row>
            <Row label="Registration number"><span className="font-mono">{s.registrationNumber}</span></Row>
            <Row label="Email"><a className="text-brand-700 hover:underline" href={'mailto:' + s.email}>{s.email}</a></Row>
            <Row label="Phone">{s.phone}</Row>
            <Row label="Department">{s.department}</Row>
          </dl>
        </Card>
        <Card title="Housing assignment" action={canOperateAllotments(user?.role) ? <Button size="sm" variant="secondary" onClick={() => setManageHousing(true)}>Manage allotment</Button> : undefined}>
          {housingLoading ? <Spinner label="Loading canonical housing assignment" /> : housingError ? <Alert tone="error" title="Housing assignment unavailable" action={<Button size="sm" variant="secondary" onClick={retry}>Retry</Button>}>{housingError}</Alert> : activeAllotment ? <div className="mt-2 space-y-2">
            <p className="text-3xl font-extrabold">{activeAllotment.room?.number ? `Room ${activeAllotment.room.number}` : 'Room unavailable'}</p>
            <Badge tone={activeAllotment.assignmentResolution === 'verified' ? 'blue' : 'amber'}>{activeAllotment.assignmentResolution === 'verified' ? 'Verified assignment' : 'Unresolved legacy assignment'}</Badge>
            <p className="text-sm">{activeAllotment.hostel?.name ?? 'Hostel unavailable'} · {activeAllotment.bed?.label ? `Bed ${activeAllotment.bed.label}` : 'Physical Bed unknown'}</p>
            {activeAllotment.assignedAt ? <p className="text-sm text-muted">Assigned {formatCampusTimestamp(activeAllotment.assignedAt)}</p> : activeAllotment.assignmentResolution === 'legacy-unresolved' && <p className="text-sm text-muted">Original assignment date unknown.</p>}
            {activeAllotment.resolvedAt && <p className="text-sm text-muted">Bed verified {formatCampusTimestamp(activeAllotment.resolvedAt)}</p>}
            {activeAllotment.academicSession && <p className="text-sm text-muted">Academic session: {activeAllotment.academicSession}</p>}
          </div> : s.roomNumber ? <Alert tone="warning" title="Canonical assignment not found">The legacy Student room reference says {s.roomNumber}, but no active canonical Allotment is linked. Review the data rather than treating it as unassigned.</Alert> : <div className="mt-2"><Badge>Unassigned</Badge><p className="mt-3 text-sm text-muted">No active canonical Room and Bed assignment.</p></div>}
        </Card>
        <Card title="Payment history" className="lg:col-span-3">
          {paymentsLoading ? <Spinner label="Loading linked payment history" /> : !canSeePayments ? <p className="text-sm text-muted">Payment history is available to Admin and Staff through the current backend API.</p> : paymentsError ? <Alert tone="error" title="Payment history could not be loaded" action={<Button size="sm" variant="secondary" onClick={retry}>Retry</Button>}>{paymentsError}</Alert> : payments.length === 0 ? <EmptyState icon="card" title="No linked payments">No payment records linked to this Student were returned by the API.</EmptyState> : <Table label={`${s.name} payment history`}>
            <thead><tr><Th>Transaction</Th><Th>Description</Th><Th>Date</Th><Th>Amount</Th><Th>Status</Th></tr></thead>
            <tbody>{payments.map((payment) => <tr key={payment._id ?? payment.id}><Td>{payment.id}</Td><Td>{payment.description}</Td><Td>{fmtDate(payment.date)}</Td><Td>{money(payment.amount)}</Td><Td><Badge>{payment.status}</Badge></Td></tr>)}</tbody>
          </Table>}
          {canSeePayments && !paymentsLoading && !paymentsError && <p className="mt-3 text-xs text-muted">Only payments with a canonical Student link are included. Legacy unlinked payments are not attributed to this profile.</p>}
        </Card>
      </div>
      {manageHousing && <StudentAllotmentManager student={s} onClose={() => setManageHousing(false)} onChanged={() => { setTick((current) => current + 1); reloadStudents() }} />}
    </>
  )
}
