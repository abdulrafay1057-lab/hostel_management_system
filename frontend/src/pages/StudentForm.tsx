import { useEffect, useState } from 'react'
import { Alert, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner } from '../components/ui'
import { ApiError, studentsApi, type StudentInput } from '../lib/api'
import { useStudents } from '../lib/students-context'
import { go } from '../lib/router'
import { departments } from '../lib/sample'

const empty: StudentInput = { name: '', registrationNumber: '', email: '', phone: '', department: '', roomNumber: '' }
type Errs = Partial<Record<keyof StudentInput, string>>

function validate(v: StudentInput): Errs {
  const e: Errs = {}
  if (!v.name.trim()) e.name = 'Enter the student’s full name.'
  if (!v.registrationNumber.trim()) e.registrationNumber = 'Enter a registration number.'
  if (!v.email.trim()) e.email = 'Enter an email address.'
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) e.email = 'This does not look like a valid email, e.g. name@example.com.'
  if (!v.phone.trim()) e.phone = 'Enter a phone number.'
  else if (!/^[+()\d\s-]{7,20}$/.test(v.phone)) e.phone = 'Use 7 to 20 digits. You may include +, spaces or dashes.'
  if (!v.department.trim()) e.department = 'Choose or enter a department.'
  return e
}

export default function StudentForm({ id }: { id?: string }) {
  const { reload, setFlash } = useStudents()
  const [v, setV] = useState<StudentInput>(empty)
  const [errs, setErrs] = useState<Errs>({})
  const [formErr, setFormErr] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(!!id)
  const [loadErr, setLoadErr] = useState<ApiError | null>(null)

  useEffect(() => {
    if (!id) return
    studentsApi.get(id).then(({ _id, ...rest }) => setV(rest)).catch(setLoadErr).finally(() => setLoading(false))
  }, [id])

  const set = (k: keyof StudentInput) => (e: { target: { value: string } }) => {
    setV({ ...v, [k]: e.target.value })
    if (errs[k]) setErrs({ ...errs, [k]: undefined })
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormErr('')
    const found = validate(v)
    setErrs(found)
    if (Object.keys(found).length) return
    setSaving(true)
    const body = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim()])) as StudentInput
    try {
      const saved = id ? await studentsApi.update(id, body) : await studentsApi.create(body)
      setFlash(id ? `${body.name} was updated.` : `${body.name} was added successfully.`)
      reload()
      go('/students/' + (saved._id && saved._id !== 'undefined' ? saved._id : id ?? ''))
    } catch (err) {
      const a = err as ApiError
      if (a.field) setErrs({ [a.field]: a.message })
      else setFormErr(a.message)
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <Spinner label="Loading student" />
  if (loadErr)
    return <Card><EmptyState icon="search" title={loadErr.status === 404 ? 'Student not found' : 'Could not load student'} action={<Button onClick={() => go('/students')}>Back to students</Button>}>{loadErr.message}</EmptyState></Card>

  return (
    <>
      <PageHeader title={id ? 'Edit student' : 'Add student'} description="Fields marked with * are required." />
      <Card className="max-w-3xl">
        <form onSubmit={submit} noValidate className="space-y-5">
          {(formErr || Object.values(errs).some(Boolean)) && (
            <Alert tone="error" title={formErr ? 'Could not save' : 'Please fix the highlighted fields'}>{formErr}</Alert>
          )}
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label="Full name" required error={errs.name}>{(p) => <Input {...p} value={v.name} onChange={set('name')} autoComplete="off" placeholder="e.g. Amara Okafor" />}</Field>
            </div>
            <Field label="Registration number" required error={errs.registrationNumber} hint="Must be unique.">{(p) => <Input {...p} value={v.registrationNumber} onChange={set('registrationNumber')} placeholder="e.g. REG-2201" />}</Field>
            <Field label="Department" required error={errs.department}>
              {(p) => (
                <Select {...p} value={v.department} onChange={set('department')}>
                  <option value="">Select department</option>
                  {[...new Set([...(v.department ? [v.department] : []), ...departments])].map((d) => <option key={d}>{d}</option>)}
                </Select>
              )}
            </Field>
            <Field label="Email" required error={errs.email} hint="Must be unique.">{(p) => <Input {...p} type="email" value={v.email} onChange={set('email')} placeholder="name@example.com" />}</Field>
            <Field label="Phone number" required error={errs.phone}>{(p) => <Input {...p} type="tel" value={v.phone} onChange={set('phone')} placeholder="+1 555 010 2030" />}</Field>
            <Field label="Room number" error={errs.roomNumber} hint="Leave empty if no room is assigned yet.">{(p) => <Input {...p} value={v.roomNumber} onChange={set('roomNumber')} placeholder="e.g. 102" />}</Field>
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-line pt-5 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" onClick={() => history.back()}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving…' : id ? 'Save changes' : 'Add student'}</Button>
          </div>
        </form>
      </Card>
    </>
  )
}
