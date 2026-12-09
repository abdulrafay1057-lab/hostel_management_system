import { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Card, PageHeader, StatCard } from '../components/ui'
import { useStudents } from '../lib/students-context'
import { activityApi, checkInApi, maintenanceApi, paymentsApi, roomsApi, noticesApi, type ActivityItem, type CheckInRecord, type Payment, type Room, type Ticket, type Notice } from '../lib/api'
import { money } from '../lib/sample'
import { useAuth } from '../lib/auth-context'
import { formatCampusTimestamp } from '../lib/dates'
import { activeMaintenanceCount, assignedStudentCount, overdueBalance } from '../lib/dashboardMetrics'
import { authRoleLabel } from '../lib/api'
import { canCreateStudents, canLoadOperationalDashboard, isRestrictedLandingRole } from '../lib/router'

const dot: Record<string, string> = { brand: 'bg-brand-500', green: 'bg-emerald-500', amber: 'bg-amber-500', slate: 'bg-slate-400', red: 'bg-red-500' }

function fmtTime(iso?: string) {
  if (!iso) return 'Recently'
  const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000))
  if (diff < 1) return 'Just now'
  if (diff < 60) return `${diff} min ago`
  const hrs = Math.floor(diff / 60)
  if (hrs < 24) return `${hrs} hr ago`
  return `${Math.floor(hrs / 24)} d ago`
}

export default function Dashboard() {
  const { user, logout } = useAuth()
  const { students, loading, error, reload: reloadStudents } = useStudents()
  const [rooms, setRooms] = useState<Room[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [activity, setActivity] = useState<ActivityItem[]>([])
  const [activityError, setActivityError] = useState('')
  const [checkIns, setCheckIns] = useState<CheckInRecord[]>([])
  const [recentNotices, setRecentNotices] = useState<Notice[]>([])
  const [noticesError, setNoticesError] = useState('')
  const [loadState, setLoadState] = useState({ rooms: 'loading', payments: 'loading', maintenance: 'loading', checkIns: 'loading', activity: 'loading' } as Record<string, 'loading' | 'loaded' | 'error'>)
  const [loadErrors, setLoadErrors] = useState<Record<string, string>>({})

  const loadData = useCallback(async () => {
    if (!canLoadOperationalDashboard(user?.role) && user?.role !== 'student') return
    const keys = ['rooms', 'payments', 'maintenance']
    if (user?.role === 'student') keys.push('checkIns')
    if (user?.role === 'admin') keys.push('activity')
    setLoadState((current) => ({ ...current, ...Object.fromEntries(keys.map((key) => [key, 'loading'])) }))
    setLoadErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !keys.includes(key))))

    const requests = await Promise.allSettled([roomsApi.list(), paymentsApi.list(), maintenanceApi.list()])
    const setters = [setRooms, setPayments, setTickets] as const
    const dataKeys = ['rooms', 'payments', 'maintenance']
    requests.forEach((result, index) => {
      const key = dataKeys[index]
      if (result.status === 'fulfilled') {
        setters[index](result.value as never)
        setLoadState((current) => ({ ...current, [key]: 'loaded' }))
      } else {
        setLoadState((current) => ({ ...current, [key]: 'error' }))
        setLoadErrors((current) => ({ ...current, [key]: result.reason instanceof Error ? result.reason.message : 'Request failed.' }))
      }
    })
    if (user?.role === 'admin') {
      setActivityError('')
      try {
        setActivity(await activityApi.list())
        setLoadState((current) => ({ ...current, activity: 'loaded' }))
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Request failed.'
        setActivityError(message)
        setLoadErrors((current) => ({ ...current, activity: message }))
        setLoadState((current) => ({ ...current, activity: 'error' }))
      }
    }
    if (user?.role === 'student') {
      try {
        setCheckIns(await checkInApi.list())
        setLoadState((current) => ({ ...current, checkIns: 'loaded' }))
      } catch (e) {
        setLoadState((current) => ({ ...current, checkIns: 'error' }))
        setLoadErrors((current) => ({ ...current, checkIns: e instanceof Error ? e.message : 'Request failed.' }))
      }
    }
  }, [user?.role])
  useEffect(() => { void loadData() }, [loadData])
  useEffect(() => {
    if (user?.role !== 'student') return
    void noticesApi.list(1, 3).then((result) => setRecentNotices(result.data)).catch((e) => setNoticesError(e instanceof Error ? e.message : 'Notices could not be loaded.'))
  }, [user?.role])

  const dataValue = (key: string, value: string | number) => loadState[key] === 'loading' ? '…' : loadState[key] === 'error' ? 'Unavailable' : String(value)
  const failedData = Object.entries(loadErrors).filter(([key]) => key !== 'activity')

  if (isRestrictedLandingRole(user?.role)) {
    return (
      <>
        <PageHeader title={`Welcome, ${user?.name || 'account holder'}`} description="Your account is active. Dedicated functionality for this institutional role is not available in the current milestone." />
        <Card title="Access availability">
          <p className="text-sm text-muted">Signed in as <strong className="text-ink">{authRoleLabel(user?.role)}</strong>. This landing page does not request student, room, payment, maintenance, activity, or other operational records.</p>
          <Button className="mt-4" variant="secondary" onClick={logout}>Sign out</Button>
        </Card>
      </>
    )
  }

  if (user?.role === 'student') {
    return (
      <>
        <PageHeader title={`Welcome, ${user.name}`} description="Your hostel account at a glance." />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label="My room" value={dataValue('rooms', rooms[0]?.number ? `Room ${rooms[0].number}` : 'Unassigned')} icon="bed" />
          <StatCard label="My payments" value={dataValue('payments', payments.length)} hint="Your payment records" icon="card" />
          <StatCard label="Check-in history" value={dataValue('checkIns', checkIns.length)} hint="Your recent records" icon="door" tone="blue" />
          <StatCard label="My maintenance" value={dataValue('maintenance', activeMaintenanceCount(tickets))} hint="Open or in progress" icon="wrench" tone="amber" />
        </div>
        {failedData.length > 0 && <Alert tone="error" title="Some dashboard data could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadData()}>Retry</Button>}>{failedData.map(([key, message]) => <p key={key}>{key === 'checkIns' ? 'Check-in history' : key}: {message}</p>)}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Card title="Recent notices" action={<Button size="sm" variant="ghost" onClick={() => (location.hash = '/notices')}>View all</Button>}>
            {noticesError ? <p role="alert" className="text-sm text-red-700">Notices could not be loaded.</p> : recentNotices.length ? <ul className="space-y-3">{recentNotices.map((notice) => <li key={notice._id}><p className="font-semibold">{notice.title}</p><p className="line-clamp-2 whitespace-pre-wrap text-sm text-muted">{notice.body}</p></li>)}</ul> : <p className="text-sm text-muted">No active notices.</p>}
          </Card>
          <Card title="Room">
            <p className="text-sm text-muted">{loadState.rooms === 'error' ? 'Room assignment could not be loaded.' : loadState.rooms === 'loading' ? 'Loading room assignment…' : rooms[0] ? `${rooms[0].type} · Floor ${rooms[0].floor}` : 'No room is currently assigned to your account.'}</p>
            <Button className="mt-4" variant="secondary" onClick={() => (location.hash = '/rooms')}>View my room</Button>
          </Card>
          <Card title="Maintenance">
            <p className="text-sm text-muted">View your requests or submit a new maintenance request.</p>
            <Button className="mt-4" variant="secondary" onClick={() => (location.hash = '/maintenance')}>View my requests</Button>
          </Card>
        </div>
      </>
    )
  }

  const live = (v: number) => (loading ? '…' : error ? 'Unavailable' : String(v))
  const assigned = assignedStudentCount(students)
  const cap = rooms.reduce((a, r) => a + r.capacity, 0)
  const occ = rooms.reduce((a, r) => a + r.occupied, 0)
  const unavail = rooms.reduce((a, r) => a + r.unavailable, 0)
  const pending = overdueBalance(payments)
  const revenue = payments.filter((p) => p.status === 'Paid').reduce((a, p) => a + p.amount, 0)
  const open = activeMaintenanceCount(tickets)
  const pct = cap > 0 ? Math.round((occ / cap) * 100) : 0
  const floors = Array.from(new Set(rooms.map((r) => r.floor))).sort((a, b) => a - b)

  return (
    <>
      <PageHeader title="Good day, welcome back" description="Here is what is happening across the hostel today." actions={canCreateStudents(user?.role) ? <Button icon="plus" onClick={() => (location.hash = '/students/new')}>Add student</Button> : undefined} />
      {(error || failedData.length > 0) && <Alert tone="error" title="Some live dashboard data is unavailable" action={<Button size="sm" variant="secondary" onClick={() => { void loadData(); void reloadStudents() }}>Retry failed data</Button>}>{error && <p>Students: {error.message}</p>}{failedData.map(([key, message]) => <p key={key}>{key}: {message}</p>)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <StatCard label="Total students" value={live(students.length)} hint="Live from /api/students" icon="users" />
        <StatCard label="Assigned students" value={live(assigned)} hint="Students with a room number" icon="door" tone="blue" />
        <StatCard label="Free Room capacity" value={dataValue('rooms', Math.max(0, cap - occ - unavail))} hint={loadState.rooms === 'loaded' ? `${cap} total units less occupied and unavailable capacity; unresolved legacy assignments can still block allocation of named Beds.` : undefined} icon="bed" />
        <StatCard label="Revenue collected" value={dataValue('payments', money(revenue))} hint="Paid transactions" icon="card" />
        <StatCard label="Overdue balance" value={dataValue('payments', money(pending))} hint="Payments past due" icon="alert" tone="red" />
        <StatCard label="Maintenance requests" value={dataValue('maintenance', open)} hint="Open or in progress" icon="wrench" tone="amber" />
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card title="Occupancy by floor" className="lg:col-span-3">
          {loadState.rooms === 'loading' ? <p className="py-8 text-center text-sm text-muted">Loading room occupancy…</p> : loadState.rooms === 'error' ? <p role="alert" className="py-8 text-center text-sm text-red-700">Room occupancy could not be loaded: {loadErrors.rooms}</p> : <>
          <div className="flex items-end gap-6">
            <div>
              <p className="text-4xl font-extrabold">{pct}%</p>
              <p className="text-sm text-muted">{occ} of {cap} beds occupied</p>
            </div>
          </div>
          <div className="mt-6 space-y-4" role="list">
            {(floors.length ? floors : [1, 2, 3]).map((f) => {
              const rs = rooms.filter((r) => r.floor === f)
              const c = rs.reduce((a, r) => a + r.capacity, 0)
              const o = rs.reduce((a, r) => a + r.occupied, 0)
              const p = c > 0 ? Math.round((o / c) * 100) : 0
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
          </>}
        </Card>
        {user?.role === 'admin' && <Card title="Recent activity" action={<Button size="sm" variant="ghost" onClick={() => (location.hash = '/activity')}>View history</Button>} className="lg:col-span-2">
          {loadState.activity === 'loading' ? <p className="text-sm text-muted">Loading activity…</p> : activityError ? (
            <div role="alert" className="space-y-3 text-sm text-red-700"><p>Activity could not be loaded: {activityError}</p><Button size="sm" variant="secondary" onClick={() => void loadData()}>Retry</Button></div>
          ) : activity.length === 0 ? (
            <p className="text-sm text-muted">No recent activity recorded yet.</p>
          ) : (
            <ul className="space-y-4">
              {activity.slice(0, 6).map((a, idx) => (
                <li key={a._id ?? idx} className="flex gap-3">
                  <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${dot[a.tone] ?? dot.brand}`} />
                  <div>
                    {a.action && <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">{a.action.replace(/\./g, ' ')}</p>}
                    <p className="text-sm font-medium">{a.text}</p>
                    {(a.actorName || a.actorRole || a.resourceType) && <p className="text-xs text-muted">{[a.actorName, a.actorRole, a.resourceType && `${a.resourceType}${a.resourceId ? ` · ${a.resourceId}` : ''}`].filter(Boolean).join(' · ')}</p>}
                    <p className="text-xs text-muted" title={a.createdAt ? formatCampusTimestamp(a.createdAt) : undefined}>{fmtTime(a.createdAt)}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>}
      </div>
    </>
  )
}
