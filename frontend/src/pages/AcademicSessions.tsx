import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Spinner, Table, Td, Th } from '../components/ui'
import { academicSessionsApi, type AcademicSession, type AcademicSessionInput } from '../lib/api'
import { formatCampusTimestamp, formatDateOnly } from '../lib/dates'
import { canActivateAcademicSession, canCloseAcademicSession, canEditAcademicSession, canManageAcademicSessions, validateAcademicSessionInput } from '../lib/academicSessions'
import { useAuth } from '../lib/auth-context'

const emptyForm: AcademicSessionInput = { name: '', startDate: '', endDate: '' }
const tone = { Draft: 'slate', Active: 'green', Closed: 'slate' } as const

export default function AcademicSessions() {
  const { user } = useAuth()
  const [sessions, setSessions] = useState<AcademicSession[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [form, setForm] = useState(emptyForm)
  const [editing, setEditing] = useState<AcademicSession | null>(null)
  const [formError, setFormError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try { setSessions(await academicSessionsApi.list()) }
    catch (error) { setSessions(null); setLoadError(error instanceof Error ? error.message : 'Academic sessions could not be loaded.') }
    finally { setLoading(false) }
  }, [])

  useEffect(() => { if (canManageAcademicSessions(user?.role)) void load() }, [load, user?.role])

  if (!canManageAcademicSessions(user?.role)) return <Alert tone="error" title="Access denied">Academic session management is available to Admin only.</Alert>

  const clearForm = () => { setForm(emptyForm); setEditing(null); setFormError('') }
  const startEdit = (session: AcademicSession) => {
    if (!canEditAcademicSession(session)) return
    setEditing(session)
    setForm({ name: session.name, startDate: session.startDate.slice(0, 10), endDate: session.endDate.slice(0, 10) })
    setFormError('')
    setNotice('')
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    const validation = validateAcademicSessionInput(form)
    setFormError(validation ?? '')
    if (validation || busy) return
    setBusy(true); setActionError(''); setNotice('')
    try {
      if (editing) await academicSessionsApi.update(editing._id, form)
      else await academicSessionsApi.create(form)
      setNotice(editing ? 'Draft session updated.' : 'Draft session created.')
      clearForm()
      await load()
    } catch (error) { setActionError(error instanceof Error ? error.message : 'The session could not be saved. Refresh and review its current state.'); await load() }
    finally { setBusy(false) }
  }
  const transition = async (session: AcademicSession, action: 'activate' | 'close') => {
    const hasActiveSession = !!sessions?.some((item) => item.status === 'Active')
    if (busy || (action === 'activate' ? !canActivateAcademicSession(session, hasActiveSession) : !canCloseAcademicSession(session))) return
    const message = action === 'activate'
      ? `Activate ${session.name}? This becomes the single Active session for new applications and renewal submissions.`
      : `Close ${session.name}? Closing affects new submissions only; it does not end accommodation or remove historical records.`
    if (!window.confirm(message)) return
    setBusy(true); setActionError(''); setNotice('')
    try {
      await academicSessionsApi[action](session._id)
      setNotice(action === 'activate' ? `${session.name} is now Active.` : `${session.name} is Closed.`)
      await load()
    } catch (error) { setActionError(error instanceof Error ? error.message : 'The session changed before this action completed. Refresh and try again.'); await load() }
    finally { setBusy(false) }
  }

  const activeSession = sessions?.find((session) => session.status === 'Active')
  return <div className="space-y-6">
    <PageHeader title="Academic Sessions" description="Manage the institutional session lifecycle. The Active session governs new applications and renewal submissions." actions={<Button variant="secondary" onClick={() => void load()} disabled={loading || busy}>Refresh</Button>} />
    {actionError && <Alert tone="error" onClose={() => setActionError('')}>{actionError}</Alert>}
    {notice && <Alert tone="success" onClose={() => setNotice('')}>{notice}</Alert>}
    <Card title="Current Active session">
      {loading && !sessions ? <Spinner label="Loading current session" /> : activeSession
        ? <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="font-semibold">{activeSession.name}</p><p className="mt-1 text-sm text-muted">{formatDateOnly(activeSession.startDate)} – {formatDateOnly(activeSession.endDate)}</p></div><Badge tone="green">Active</Badge></div>
        : <Alert tone="warning">No session is Active. New applications and renewal submissions are unavailable until a Draft session is activated.</Alert>}
    </Card>

    <Card title={editing ? `Edit Draft — ${editing.name}` : 'Create a Draft session'}>
      <form onSubmit={save} className="grid gap-4 md:grid-cols-4 md:items-end" noValidate>
        <Field label="Canonical session name" required hint="Use Spring YYYY or Fall YYYY." error={formError && !/^(Spring|Fall) [1-9]\d{3}$/.test(form.name.trim()) ? formError : undefined}>
          {(props) => <Input {...props} maxLength={16} placeholder="Fall 2027" value={form.name} disabled={busy} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} />}
        </Field>
        <Field label="Start date" required error={formError && !form.startDate ? formError : undefined}>{(props) => <Input {...props} type="date" value={form.startDate} disabled={busy} onChange={(event) => setForm((current) => ({ ...current, startDate: event.target.value }))} />}</Field>
        <Field label="End date" required error={formError && !form.endDate ? formError : undefined}>{(props) => <Input {...props} type="date" value={form.endDate} disabled={busy} onChange={(event) => setForm((current) => ({ ...current, endDate: event.target.value }))} />}</Field>
        <div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save Draft' : 'Create Draft'}</Button>{editing && <Button type="button" variant="secondary" disabled={busy} onClick={clearForm}>Cancel</Button>}</div>
        {formError && <p role="alert" className="text-sm text-red-700 md:col-span-4">{formError}</p>}
      </form>
    </Card>

    <Card title="Session history" pad={false}>
      {loading ? <div className="p-5"><Spinner label="Loading academic sessions" /></div>
        : loadError ? <div className="p-5"><Alert tone="error" title="Sessions could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>}>{loadError}</Alert></div>
          : !sessions?.length ? <EmptyState icon="info" title="No academic sessions">Create a Draft to begin the session lifecycle.</EmptyState>
            : <Table label="Academic session history"><thead><tr><Th>Session</Th><Th>Dates</Th><Th>Status</Th><Th>History</Th><Th>Actions</Th></tr></thead><tbody>
              {sessions.map((session) => <tr key={session._id}>
                <Td className="font-semibold">{session.name}</Td>
                <Td className="whitespace-nowrap">{formatDateOnly(session.startDate)} – {formatDateOnly(session.endDate)}</Td>
                <Td><Badge tone={tone[session.status]}>{session.status}</Badge></Td>
                <Td className="text-xs text-muted"><div>Created {formatCampusTimestamp(session.createdAt ?? '')}</div>{session.activatedAt && <div>Activated {formatCampusTimestamp(session.activatedAt)}</div>}{session.closedAt && <div>Closed {formatCampusTimestamp(session.closedAt)}</div>}</Td>
                <Td><div className="flex flex-wrap gap-2">
                  {canEditAcademicSession(session) && <Button size="sm" variant="secondary" disabled={busy} onClick={() => startEdit(session)}>Edit</Button>}
                  {session.status === 'Draft' && <Button size="sm" disabled={busy || !!activeSession} title={activeSession ? 'Close the current Active session before activating another.' : undefined} onClick={() => void transition(session, 'activate')}>Activate</Button>}
                  {canCloseAcademicSession(session) && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void transition(session, 'close')}>Close</Button>}
                </div></Td>
              </tr>)}
            </tbody></Table>}
    </Card>
    <Alert tone="info">Closing a session does not terminate accommodation, change historical session labels, or prevent settlement of existing fees.</Alert>
  </div>
}
