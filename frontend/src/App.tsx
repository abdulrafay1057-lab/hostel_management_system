import { useEffect } from 'react'
import { Layout } from './components/Layout'
import { Button, Card, EmptyState } from './components/ui'
import { AuthProvider, useAuth } from './lib/auth-context'
import { fallbackRouteForRole, go, isPublicApplicationRoute, routeAccess, usePath } from './lib/router'
import { StudentsProvider } from './lib/students-context'
import Dashboard from './pages/Dashboard'
import Login from './pages/Login'
import Students from './pages/Students'
import StudentProfile from './pages/StudentProfile'
import StudentForm from './pages/StudentForm'
import Rooms from './pages/Rooms'
import Payments from './pages/Payments'
import Maintenance from './pages/Maintenance'
import CheckInOut from './pages/CheckIn'
import Reports from './pages/Reports'
import MyProfile from './pages/MyProfile'
import AccountManagement from './pages/AccountManagement'
import Activity from './pages/Activity'
import PublicApplications from './pages/PublicApplications'
import Applications, { ApplicationDetail } from './pages/Applications'
import Renewals from './pages/Renewals'
import Transfers from './pages/Transfers'
import Visitors from './pages/Visitors'
import Notices from './pages/Notices'
import Complaints from './pages/Complaints'
import AcademicSessions from './pages/AcademicSessions'
import Fees from './pages/Fees'
import HostelServices from './pages/HostelServices'

function AppContent({ raw }: { raw: string }) {
  const { user, loading } = useAuth()
  const [path, qs] = raw.split('?')
  const parts = path.split('/').filter(Boolean)
  const access = user ? routeAccess(path, user.role) : 'unknown'

  useEffect(() => {
    if (user && access === 'forbidden') go(fallbackRouteForRole(user.role))
  }, [user, access])

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas text-sm font-medium text-muted">
        Loading QAU HMS…
      </div>
    )
  }

  if (!user) {
    return <Login />
  }

  if (access === 'forbidden') {
    return <div className="flex min-h-screen items-center justify-center bg-canvas p-6 text-sm font-medium text-muted">This account does not have access to this area.</div>
  }

  let page
  if (parts.length === 0) page = <Dashboard />
  else if (parts[0] === 'profile' && parts.length === 1) page = <MyProfile />
  else if (parts[0] === 'students') {
    if (parts.length === 1) page = <Students key={qs} query={new URLSearchParams(qs)} />
    else if (parts[1] === 'new') page = <StudentForm key="new" />
    else if (parts[2] === 'edit') page = <StudentForm key={parts[1]} id={parts[1]} />
    else page = <StudentProfile id={parts[1]} />
  } else if (parts[0] === 'rooms') page = <Rooms />
  else if (parts[0] === 'payments') page = <Payments />
  else if (parts[0] === 'fees' && parts.length === 1) page = <Fees />
  else if (parts[0] === 'maintenance') page = <Maintenance />
  else if (parts[0] === 'checkin') page = <CheckInOut />
  else if (parts[0] === 'reports') page = <Reports />
  else if (parts[0] === 'accounts') page = <AccountManagement />
  else if (parts[0] === 'academic-sessions' && parts.length === 1) page = <AcademicSessions />
  else if (parts[0] === 'activity') page = <Activity />
  else if (parts[0] === 'renewals' && parts.length === 1) page = <Renewals />
  else if (parts[0] === 'transfers' && parts.length === 1) page = <Transfers />
  else if (parts[0] === 'hostel-services' && parts.length === 1) page = <HostelServices />
  else if (parts[0] === 'visitors' && parts.length === 1) page = <Visitors />
  else if (parts[0] === 'notices' && parts.length === 1) page = <Notices />
  else if (parts[0] === 'complaints' && parts.length === 1) page = <Complaints />
  else if (parts[0] === 'applications') {
    if (parts.length === 1) page = <Applications key={qs} query={new URLSearchParams(qs)} />
    else if (parts.length === 2) page = <ApplicationDetail key={parts[1]} id={parts[1]} returnTo={new URLSearchParams(qs).get('return') ?? undefined} />
    else page = <Card><EmptyState icon="search" title="Page not found" action={<Button onClick={() => go('/applications')}>Back to applications</Button>}>The application page you requested does not exist.</EmptyState></Card>
  }
  else page = <Card><EmptyState icon="search" title="Page not found" action={<Button onClick={() => (location.hash = '/')}>Go to dashboard</Button>}>The page you are looking for does not exist.</EmptyState></Card>

  return (
    <StudentsProvider>
      <Layout path={path}>{page}</Layout>
    </StudentsProvider>
  )
}

export default function App() {
  const raw = usePath()
  const [path] = raw.split('?')
  if (isPublicApplicationRoute(path)) {
    return <PublicApplications key={path} mode={path === '/apply' ? 'apply' : 'track'} onNavigate={go} />
  }
  return (
    <AuthProvider>
      <AppContent raw={raw} />
    </AuthProvider>
  )
}
