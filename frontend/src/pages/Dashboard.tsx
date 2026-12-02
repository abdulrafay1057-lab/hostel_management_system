import { Badge, Card, PageHeader, SampleNotice, StatCard, Button } from '../components/ui'
import { useStudents } from '../lib/students-context'
import { money, sampleActivity, samplePayments, sampleRooms, sampleTickets } from '../lib/sample'

const dot: Record<string, string> = { brand: 'bg-brand-500', green: 'bg-emerald-500', amber: 'bg-amber-500', slate: 'bg-slate-400', red: 'bg-red-500' }

export default function Dashboard() {
  const { students, loading, error } = useStudents()
  const live = (v: number) => (loading ? '…' : error ? '–' : String(v))
  const assigned = students.filter((s) => s.roomNumber).length
  const cap = sampleRooms.reduce((a, r) => a + r.capacity, 0)
  const occ = sampleRooms.reduce((a, r) => a + r.occupied, 0)
  const unavail = sampleRooms.reduce((a, r) => a + r.unavailable, 0)
  const pending = samplePayments.filter((p) => p.status === 'Overdue').reduce((a, p) => a + p.amount, 0)
  const revenue = samplePayments.filter((p) => p.status === 'Paid').reduce((a, p) => a + p.amount, 0)
  const open = sampleTickets.filter((t) => t.status !== 'Resolved').length
  const pct = Math.round((occ / cap) * 100)

  return (
    <>
      <PageHeader title="Good day, welcome back" description="Here is what is happening across the hostel today." actions={<Button icon="plus" onClick={() => (location.hash = '/students/new')}>Add student</Button>} />
      {error && <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Live student numbers are unavailable because the API cannot be reached. Open the Students page for details.</p>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <StatCard label="Total students" value={live(students.length)} hint="Live from /api/students" icon="users" />
        <StatCard label="Assigned rooms" value={live(assigned)} hint="Students with a room number (live)" icon="door" tone="blue" />
        <StatCard label="Available beds" value={String(cap - occ - unavail)} hint={`${cap} beds in sample rooms`} icon="bed" sample />
        <StatCard label="Monthly revenue" value={money(revenue)} hint="Sample figure" icon="card" sample />
        <StatCard label="Pending payments" value={money(pending)} hint="Overdue, sample figure" icon="alert" tone="red" sample />
        <StatCard label="Maintenance requests" value={String(open)} hint="Open or in progress" icon="wrench" tone="amber" sample />
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card title="Occupancy by floor" className="lg:col-span-3" action={<Badge tone="amber">Sample</Badge>}>
          <div className="flex items-end gap-6">
            <div>
              <p className="text-4xl font-extrabold">{pct}%</p>
              <p className="text-sm text-muted">{occ} of {cap} beds occupied</p>
            </div>
          </div>
          <div className="mt-6 space-y-4" role="list">
            {[1, 2, 3].map((f) => {
              const rs = sampleRooms.filter((r) => r.floor === f)
              const c = rs.reduce((a, r) => a + r.capacity, 0)
              const o = rs.reduce((a, r) => a + r.occupied, 0)
              const p = Math.round((o / c) * 100)
              return (
                <div key={f} role="listitem">
                  <div className="mb-1.5 flex justify-between text-sm"><span className="font-semibold">Floor {f}</span><span className="text-muted">{o}/{c} beds, {p}%</span></div>
                  <div className="h-3 overflow-hidden rounded-full bg-brand-50" role="img" aria-label={`Floor ${f} ${p}% occupied`}>
                    <div className="h-full rounded-full bg-brand-500" style={{ width: p + '%' }} />
                  </div>
                </div>
              )
            })}
          </div>
        </Card>
        <Card title="Recent activity" className="lg:col-span-2" action={<Badge tone="amber">Sample</Badge>}>
          <ul className="space-y-4">
            {sampleActivity.map((a) => (
              <li key={a.text} className="flex gap-3">
                <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${dot[a.tone]}`} />
                <div><p className="text-sm font-medium">{a.text}</p><p className="text-xs text-muted">{a.time}</p></div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <SampleNotice>Rooms, beds, payments, maintenance and activity are sample values. Student counts come from the live API.</SampleNotice>
    </>
  )
}
