import { useEffect, useState, type ReactNode } from 'react'
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Spinner } from '../components/ui'
import { ApiError, studentsApi, type Student } from '../lib/api'
import { useStudents } from '../lib/students-context'
import { go } from '../lib/router'
import { fmtDate, money, samplePayments } from '../lib/sample'

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="py-3 sm:grid sm:grid-cols-3 sm:gap-4">
    <dt className="text-sm font-semibold text-muted">{label}</dt>
    <dd className="mt-0.5 break-words text-sm font-medium sm:col-span-2 sm:mt-0">{children || <span className="text-muted">Not provided</span>}</dd>
  </div>
)

export default function StudentProfile({ id }: { id: string }) {
  const { flash, setFlash } = useStudents()
  const [s, setS] = useState<Student | null>(null)
  const [err, setErr] = useState<ApiError | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    setS(null)
    setErr(null)
    studentsApi.get(id).then(setS).catch(setErr)
  }, [id, tick])

  if (err?.status === 404 || (err && err.status === 400))
    return <Card><EmptyState icon="search" title="Student not found" action={<Button onClick={() => go('/students')}>Back to students</Button>}>No student exists with this ID. They may have been deleted.</EmptyState></Card>
  if (err) return <Alert tone="error" title="Could not load this student" action={<Button size="sm" variant="secondary" icon="refresh" onClick={() => setTick(tick + 1)}>Try again</Button>}>{err.message}</Alert>
  if (!s) return <Spinner label="Loading profile" />

  const hist = samplePayments.slice(0, 3)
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
        <Card title="Room assignment">
          {s.roomNumber ? (
            <div className="mt-2">
              <p className="text-4xl font-extrabold">{s.roomNumber}</p>
              <div className="mt-2"><Badge tone="blue">Assigned</Badge></div>
              <p className="mt-3 text-sm text-muted">Bed and room type details will appear once the rooms service is available.</p>
            </div>
          ) : (
            <div className="mt-2"><Badge>Unassigned</Badge><p className="mt-3 text-sm text-muted">No room yet. Add one by editing this student.</p></div>
          )}
          <Button className="mt-4 w-full" variant="secondary" onClick={() => go(`/students/${s._id}/edit`)}>{s.roomNumber ? 'Change room' : 'Assign room'}</Button>
        </Card>
        <Card title="Payment history" className="lg:col-span-3" action={<Badge tone="amber">Sample</Badge>}>
          <ul className="mt-3 divide-y divide-line text-sm">
            {hist.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 py-2.5"><span>{p.description} <span className="text-muted">· {fmtDate(p.date)}</span></span><span className="flex items-center gap-3 font-semibold">{money(p.amount)}<Badge>{p.status}</Badge></span></li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted">Placeholder rows. Payments are not connected to this student yet.</p>
        </Card>
      </div>
    </>
  )
}
