import { Layout } from './components/Layout'
import { Button, Card, EmptyState } from './components/ui'
import { usePath } from './lib/router'
import { StudentsProvider } from './lib/students-context'
import Dashboard from './pages/Dashboard'
import Students from './pages/Students'
import StudentProfile from './pages/StudentProfile'
import StudentForm from './pages/StudentForm'
import Rooms from './pages/Rooms'
import Payments from './pages/Payments'
import Maintenance from './pages/Maintenance'
import CheckInOut from './pages/CheckIn'

export default function App() {
  const raw = usePath()
  const [path, qs] = raw.split('?')
  const parts = path.split('/').filter(Boolean)

  let page
  if (parts.length === 0) page = <Dashboard />
  else if (parts[0] === 'students') {
    if (parts.length === 1) page = <Students key={qs} query={new URLSearchParams(qs)} />
    else if (parts[1] === 'new') page = <StudentForm key="new" />
    else if (parts[2] === 'edit') page = <StudentForm key={parts[1]} id={parts[1]} />
    else page = <StudentProfile id={parts[1]} />
  } else if (parts[0] === 'rooms') page = <Rooms />
  else if (parts[0] === 'payments') page = <Payments />
  else if (parts[0] === 'maintenance') page = <Maintenance />
  else if (parts[0] === 'checkin') page = <CheckInOut />
  else page = <Card><EmptyState icon="search" title="Page not found" action={<Button onClick={() => (location.hash = '/')}>Go to dashboard</Button>}>The page you are looking for does not exist.</EmptyState></Card>

  return (
    <StudentsProvider>
      <Layout path={path}>{page}</Layout>
    </StudentsProvider>
  )
}
