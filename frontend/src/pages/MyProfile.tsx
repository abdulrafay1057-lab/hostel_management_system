import { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Card, EmptyState, Field, Input, PageHeader, Spinner } from '../components/ui'
import { ApiError, authRoleLabel, studentsApi, type Student, type StudentContactInput } from '../lib/api'
import { institutionalPositionLabel } from '../lib/institutionalAccounts'
import { useAuth } from '../lib/auth-context'

type ProfileState = 'loading' | 'ready' | 'missing-link' | 'not-found' | 'error'

export default function MyProfile() {
  const { user, refreshUser } = useAuth()
  const studentId = user?.role === 'student' ? user.studentId : undefined
  const [student, setStudent] = useState<Student | null>(null)
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [state, setState] = useState<ProfileState>('loading')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [saving, setSaving] = useState(false)

  const loadProfile = useCallback(async () => {
    if (!studentId) {
      setStudent(null)
      setState('missing-link')
      return
    }
    setState('loading')
    setError('')
    try {
      const profile = await studentsApi.get(studentId)
      setStudent(profile)
      setEmail(profile.email)
      setPhone(profile.phone)
      setState('ready')
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Unable to load your profile.'
      setError(message)
      setState(e instanceof ApiError && (e.status === 404 || e.status === 400) ? 'not-found' : 'error')
    }
  }, [studentId])

  useEffect(() => { if (user?.role === 'student') void loadProfile() }, [loadProfile, user?.role])

  const saveContactDetails = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!student || !studentId || saving) return
    const nextEmail = email.trim()
    const nextPhone = phone.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
      setError('Please enter a valid email address.')
      return
    }
    if (!nextPhone) {
      setError('Please enter a phone number.')
      return
    }

    const updates: StudentContactInput | null = nextEmail !== student.email && nextPhone !== student.phone
      ? { email: nextEmail, phone: nextPhone }
      : nextEmail !== student.email
        ? { email: nextEmail }
        : nextPhone !== student.phone
          ? { phone: nextPhone }
          : null
    if (!updates) return

    setSaving(true)
    setError('')
    setSuccess('')
    let updateSaved = false
    try {
      const updatedStudent = await studentsApi.update(studentId, updates)
      updateSaved = true
      setStudent(updatedStudent)
      setEmail(updatedStudent.email)
      setPhone(updatedStudent.phone)
      if ('email' in updates) await refreshUser()
      await loadProfile()
      setSuccess('Your contact details were updated.')
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Request failed.'
      setError(updateSaved
        ? `Contact details were saved, but the account could not be refreshed: ${message}`
        : `Unable to update your contact details: ${message}`)
    } finally {
      setSaving(false)
    }
  }

  if (user && user.role !== 'student') return <>
    <PageHeader title="My Profile" description="Your authenticated account details." />
    <Card title="Account information">
      <dl className="space-y-3 text-sm">
        <div><dt className="font-semibold text-muted">Name</dt><dd>{user.name}</dd></div>
        <div><dt className="font-semibold text-muted">Email</dt><dd className="break-words">{user.email}</dd></div>
        <div><dt className="font-semibold text-muted">Authorization role</dt><dd>{authRoleLabel(user.role)}</dd></div>
        <div><dt className="font-semibold text-muted">Institutional position</dt><dd>{institutionalPositionLabel(user.institutionalPosition)}</dd></div>
      </dl>
    </Card>
  </>
  if (state === 'loading') return <><PageHeader title="My Profile" description="View your student record and update your contact details." /><Spinner label="Loading your profile" /></>
  if (state === 'missing-link') return <><PageHeader title="My Profile" description="View your student record and update your contact details." /><Alert tone="error" title="Student profile is not linked">Your account is not linked to a student record. Contact a hostel administrator to resolve the account link.</Alert></>
  if (state === 'not-found') return <><PageHeader title="My Profile" /><Card><EmptyState icon="search" title="Student record unavailable">The student record linked to your account could not be found. Contact a hostel administrator for help.</EmptyState></Card></>
  if (state === 'error' || !student) return <><PageHeader title="My Profile" /><Alert tone="error" title="Could not load your profile" action={<Button size="sm" variant="secondary" onClick={() => void loadProfile()}>Retry</Button>}>{error || 'Please try again.'}</Alert></>

  return (
    <>
      <PageHeader title="My Profile" description="Read-only student information and editable contact details." />
      {success && <Alert tone="success" onClose={() => setSuccess('')}>{success}</Alert>}
      {error && <Alert tone="error" onClose={() => setError('')}>{error}</Alert>}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Student information">
          <dl className="mt-2 divide-y divide-line">
            <div className="py-3 sm:grid sm:grid-cols-3 sm:gap-4"><dt className="text-sm font-semibold text-muted">Name</dt><dd className="mt-0.5 break-words text-sm font-medium sm:col-span-2 sm:mt-0">{student.name}</dd></div>
            <div className="py-3 sm:grid sm:grid-cols-3 sm:gap-4"><dt className="text-sm font-semibold text-muted">Registration number</dt><dd className="mt-0.5 break-words font-mono text-sm font-medium sm:col-span-2 sm:mt-0">{student.registrationNumber}</dd></div>
            <div className="py-3 sm:grid sm:grid-cols-3 sm:gap-4"><dt className="text-sm font-semibold text-muted">Department</dt><dd className="mt-0.5 break-words text-sm font-medium sm:col-span-2 sm:mt-0">{student.department || 'Not provided'}</dd></div>
            <div className="py-3 sm:grid sm:grid-cols-3 sm:gap-4"><dt className="text-sm font-semibold text-muted">Room assignment</dt><dd className="mt-0.5 break-words text-sm font-medium sm:col-span-2 sm:mt-0">{student.roomNumber || 'Unassigned'}</dd></div>
          </dl>
        </Card>
        <Card title="Contact details">
          <form onSubmit={saveContactDetails} className="space-y-4">
            <Field label="Email address" required>
              {(props) => <Input {...props} type="email" autoComplete="email" value={email} disabled={saving} onChange={(event) => setEmail(event.target.value)} />}
            </Field>
            <Field label="Phone number" required>
              {(props) => <Input {...props} type="tel" autoComplete="tel" value={phone} disabled={saving} onChange={(event) => setPhone(event.target.value)} />}
            </Field>
            <Button type="submit" disabled={saving || (email.trim() === student.email && phone.trim() === student.phone)}>
              {saving ? 'Saving…' : 'Save contact details'}
            </Button>
          </form>
        </Card>
      </div>
    </>
  )
}
