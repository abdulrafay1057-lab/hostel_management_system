import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner, Textarea } from '../components/ui'
import { complaintsApi, type Complaint, type ComplaintAssignee, type ComplaintCategory, type ComplaintListQuery, type ComplaintPage, type ComplaintStatus } from '../lib/api'
import { useAuth } from '../lib/auth-context'
import { useStudents } from '../lib/students-context'
import { COMPLAINT_CATEGORIES, complaintActions, complaintDeadline, complaintStatusTone, createComplaintActionGate, validateComplaintDraft } from '../lib/complaints'
import { go } from '../lib/router'

const statuses: ComplaintStatus[] = ['Submitted', 'In Progress', 'Awaiting Student', 'Resolved', 'Closed', 'Cancelled', 'Rejected']
const dateLabel = (value?: string | null) => value ? new Date(value).toLocaleString() : 'Not recorded'
const text = (value: string | undefined | null) => value || '—'

export default function Complaints() {
  const { user } = useAuth()
  const manager = user?.role === 'admin' || user?.role === 'warden'
  const { students } = useStudents()
  const studentById = useMemo(() => new Map(students.map((student) => [student._id, student])), [students])
  const [page, setPage] = useState<ComplaintPage | null>(null)
  const [selected, setSelected] = useState<Complaint | null>(null)
  const [assignees, setAssignees] = useState<ComplaintAssignee[]>([])
  const [assigneeId, setAssigneeId] = useState('')
  const [status, setStatus] = useState<ComplaintStatus | ''>('')
  const [category, setCategory] = useState<ComplaintCategory | ''>('')
  const [pageNumber, setPageNumber] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const actionGate = useRef(createComplaintActionGate())
  const [draft, setDraft] = useState({ subject: '', category: '' as ComplaintCategory | '', description: '', location: '' })
  const [content, setContent] = useState('')
  const [reason, setReason] = useState('')

  const load = useCallback(async (nextPage = pageNumber) => {
    setLoading(true); setError('')
    try {
      const query: ComplaintListQuery = { page: nextPage, limit: 25, ...(status ? { status } : {}), ...(category ? { category } : {}) }
      setPage(manager ? await complaintsApi.listManaged(query) : await complaintsApi.listMine(nextPage, 25))
      setPageNumber(nextPage)
    } catch (e) { setPage(null); setError(e instanceof Error ? e.message : 'Complaints could not be loaded.') }
    finally { setLoading(false) }
  }, [manager, pageNumber, status, category])
  useEffect(() => { void load(1) }, [manager, status, category])
  useEffect(() => {
    if (manager) void complaintsApi.eligibleAssignees().then(setAssignees).catch((e) => setError(e instanceof Error ? e.message : 'Assignees could not be loaded.'))
  }, [manager])

  const run = async (label: string, action: () => Promise<unknown>, refresh = true) => {
    if (!actionGate.current.acquire()) return false
    setBusy(true); setError(''); setMessage('')
    try {
      await action()
      setMessage(label)
      if (refresh) {
        await load(pageNumber)
        if (selected) setSelected(await complaintsApi.get(selected._id))
      }
      setContent(''); setReason('')
      return true
    } catch (e) {
      const statusCode = (e as { status?: number })?.status
      setError(statusCode === 409 ? 'This complaint changed since it was loaded. The latest record has been refreshed.' : e instanceof Error ? e.message : 'The complaint action failed.')
      if (statusCode === 409) {
        await load(pageNumber)
        if (selected) { try { setSelected(await complaintsApi.get(selected._id)) } catch { setSelected(null) } }
      }
      return false
    } finally { actionGate.current.release(); setBusy(false) }
  }
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    const validation = validateComplaintDraft({ ...draft, category: draft.category })
    if (validation) { setError(validation); return }
    void run('Complaint submitted.', () => complaintsApi.submit({ subject: draft.subject.trim(), description: draft.description.trim(), category: draft.category as ComplaintCategory, ...(draft.location.trim() ? { location: draft.location.trim() } : {}) }))
      .then((success) => { if (success) setDraft({ subject: '', category: '', description: '', location: '' }) })
  }
  const choose = async (item: Complaint) => {
    setError(''); setSelected(null)
    try { setSelected(await complaintsApi.get(item._id)); setAssigneeId(item.assignedTo || '') }
    catch (e) { setError(e instanceof Error ? e.message : 'Complaint details could not be loaded.') }
  }
  const act = (item: Complaint, action: string) => {
    const protectedActions: Record<string, () => Promise<Complaint>> = {
      start: () => complaintsApi.start(item._id), cancel: () => complaintsApi.cancel(item._id),
      accept: () => complaintsApi.acceptResolution(item._id),
      assign: () => complaintsApi.assign(item._id, assigneeId),
      respond: () => complaintsApi.respond(item._id, content),
      reopen: () => complaintsApi.reopen(item._id, reason),
      request: () => complaintsApi.requestInformation(item._id, content),
      note: () => complaintsApi.addInternalNote(item._id, content),
      resolve: () => complaintsApi.resolve(item._id, content),
      reject: () => complaintsApi.reject(item._id, reason),
    }
    const labels: Record<string, string> = { start: 'Investigation started.', cancel: 'Complaint cancelled.', accept: 'Resolution accepted and complaint closed.', assign: 'Assignee updated.', respond: 'Response sent.', reopen: 'Complaint reopened.', request: 'Information requested.', note: 'Private note added.', resolve: 'Complaint resolved.', reject: 'Complaint rejected.' }
    const operation = protectedActions[action]
    if (operation) void run(labels[action], operation)
  }
  const studentName = (id?: string) => { const match = id ? studentById.get(id) : null; return match ? `${match.name} · ${match.registrationNumber}` : 'Student record' }

  return <div className="space-y-5">
    <PageHeader title={manager ? 'Complaints' : 'My Complaints'} description={manager ? 'Confidential student complaint management.' : 'Submit and follow up on your complaints.'} />
    {error && <Alert tone="error" title="Complaint request failed" action={<Button size="sm" variant="secondary" onClick={() => void load(pageNumber)}>Retry</Button>}>{error}</Alert>}
    {message && <Alert tone="success">{message}</Alert>}
    {!manager && <>
      <Card title="Submit a complaint"><form className="grid gap-4 md:grid-cols-2" onSubmit={submit}>
        <Field label="Subject" required>{({ id }) => <Input id={id} maxLength={160} required value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />}</Field>
        <Field label="Category" required>{({ id }) => <Select id={id} required value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as ComplaintCategory | '' })}><option value="">Choose a category</option>{COMPLAINT_CATEGORIES.map((item) => <option key={item}>{item}</option>)}</Select>}</Field>
        <Field label="Location">{({ id }) => <Input id={id} maxLength={240} value={draft.location} onChange={(e) => setDraft({ ...draft, location: e.target.value })} />}</Field>
        <div className="md:col-span-2"><Field label="Description" required>{({ id }) => <Textarea id={id} required maxLength={10000} rows={5} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />}</Field></div>
        <div className="md:col-span-2"><Button type="submit" disabled={busy}>{busy ? 'Submitting…' : 'Submit complaint'}</Button></div>
      </form><p className="mt-3 text-sm text-muted">For routine repairs, use <button className="font-semibold text-brand-700 underline" onClick={() => go('/maintenance')}>Maintenance</button>.</p></Card>
    </>}
    {manager && <Card><div className="flex flex-wrap gap-3"><Field label="Status">{({ id }) => <Select id={id} value={status} onChange={(e) => setStatus(e.target.value as ComplaintStatus | '')}><option value="">All statuses</option>{statuses.map((s) => <option key={s}>{s}</option>)}</Select>}</Field><Field label="Category">{({ id }) => <Select id={id} value={category} onChange={(e) => setCategory(e.target.value as ComplaintCategory | '')}><option value="">All categories</option>{COMPLAINT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</Select>}</Field></div></Card>}
    {loading ? <Spinner label="Loading complaints" /> : !page?.data.length ? <EmptyState title="No complaints">There are no complaints in this view.</EmptyState> : <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="space-y-3">{page.data.map((item) => <button key={item._id} onClick={() => void choose(item)} className={`w-full rounded-2xl border bg-white p-4 text-left shadow-sm hover:border-brand-400 ${selected?._id === item._id ? 'border-brand-500 ring-2 ring-brand-100' : 'border-line'}`}><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-bold">{item.subject}</span><Badge tone={complaintStatusTone(item.status)}>{item.status}</Badge></div><p className="mt-1 text-sm text-muted">{item.category} · {dateLabel(item.createdAt)}</p>{manager && <p className="mt-1 text-xs text-muted">{studentName(item.studentId)}</p>}</button>)}
        {page.total > page.limit && <div className="flex items-center justify-between"><Button variant="secondary" disabled={page.page <= 1 || busy} onClick={() => void load(page.page - 1)}>Previous</Button><span className="text-sm">Page {page.page}</span><Button variant="secondary" disabled={page.page * page.limit >= page.total || busy} onClick={() => void load(page.page + 1)}>Next</Button></div>}</div>
      <div>{selected ? <ComplaintDetails key={selected._id} item={selected} manager={manager} assignees={assignees} assigneeId={assigneeId} setAssigneeId={setAssigneeId} studentLabel={studentName(selected.studentId)} busy={busy} content={content} setContent={setContent} reason={reason} setReason={setReason} onAction={(key) => act(selected, key)} onExtend={(dueAt, explanation) => run('Deadline extended.', () => complaintsApi.extendDeadline(selected._id, dueAt, explanation))} /> : <Card><EmptyState title="Select a complaint">Choose a complaint to view its history and available actions.</EmptyState></Card>}</div>
    </div>}
  </div>
}

function ComplaintDetails({ item, manager, assignees, assigneeId, setAssigneeId, studentLabel, busy, content, setContent, reason, setReason, onAction, onExtend }: { item: Complaint; manager: boolean; assignees: ComplaintAssignee[]; assigneeId: string; setAssigneeId: (value: string) => void; studentLabel: string; busy: boolean; content: string; setContent: (value: string) => void; reason: string; setReason: (value: string) => void; onAction: (action: string) => void; onExtend: (dueAt: string, reason: string) => Promise<boolean> }) {
  const actions = complaintActions(manager ? 'admin' : 'student', item)
  const [clock, setClock] = useState(Date.now)
  const [newDue, setNewDue] = useState('')
  const [extensionReason, setExtensionReason] = useState('')
  const deadline = complaintDeadline(item, clock)
  useEffect(() => {
    if (!item.resolutionDueAt || ['Resolved', 'Closed', 'Cancelled', 'Rejected'].includes(item.status)) return
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [item.resolutionDueAt, item.status])
  const extend = async (event: React.FormEvent) => {
    event.preventDefault()
    const date = new Date(newDue)
    if (!Number.isFinite(date.getTime()) || !extensionReason.trim() || date.getTime() <= Date.parse(item.resolutionDueAt || '')) return
    if (await onExtend(date.toISOString(), extensionReason.trim())) { setNewDue(''); setExtensionReason('') }
  }
  const assignee = assignees.find((x) => x._id === item.assignedTo)
  const form = (label: string, action: string, required = true, buttonLabel = label) => <div className="space-y-2"><Field label={label} required={required}>{({ id }) => <Textarea id={id} maxLength={4000} rows={3} required={required} value={action === 'reopen' || action === 'reject' ? reason : content} onChange={(e) => (action === 'reopen' || action === 'reject' ? setReason : setContent)(e.target.value)} />}</Field><Button size="sm" disabled={busy || !(action === 'reopen' || action === 'reject' ? reason.trim() : content.trim())} onClick={() => onAction(action)}>{busy ? 'Saving…' : buttonLabel}</Button></div>
  return <Card title={item.subject} action={<Badge tone={complaintStatusTone(item.status)}>{item.status}</Badge>}>
    <div className="space-y-4 text-sm"><p className="text-muted">{item.category}{item.location ? ` · ${item.location}` : ''} · Submitted {dateLabel(item.createdAt)}</p>{manager && <p><span className="font-semibold">Student:</span> {studentLabel}</p>}<p className="whitespace-pre-wrap">{item.description}</p>
      <section className="rounded-lg border border-line p-3"><h3 className="font-bold">Resolution deadline</h3>
        {deadline ? <><p className={`mt-1 font-semibold ${deadline.tone === 'green' ? 'text-emerald-700' : deadline.tone === 'amber' ? 'text-amber-700' : 'text-red-700'}`}>{deadline.label}</p><p className="text-xs text-muted">Due {dateLabel(item.resolutionDueAt)}</p></> : <p className="text-muted">No deadline recorded.</p>}
        {manager && deadline && !deadline.stopped && <form className="mt-3 space-y-2" onSubmit={(event) => void extend(event)}>
          <Field label="New deadline" required>{({ id }) => <Input id={id} type="datetime-local" required value={newDue} onChange={(e) => setNewDue(e.target.value)} />}</Field>
          <Field label="Extension reason" required>{({ id }) => <Textarea id={id} required maxLength={1000} value={extensionReason} onChange={(e) => setExtensionReason(e.target.value)} />}</Field>
          <Button size="sm" type="submit" disabled={busy || !newDue || !extensionReason.trim() || Date.parse(newDue) <= Date.parse(item.resolutionDueAt || '')}>Extend deadline</Button>
        </form>}
        {manager && !!item.deadlineHistory?.length && <History title="Deadline changes" entries={item.deadlineHistory.map((entry) => ({ text: `${dateLabel(entry.previousDueAt)} → ${dateLabel(entry.dueAt)} · ${entry.reason}`, at: entry.changedAt, who: 'Management' }))} />}
      </section>
      {item.informationRequest && <section className="rounded-lg bg-amber-50 p-3"><h3 className="font-bold">Information requested</h3><p className="mt-1 whitespace-pre-wrap">{item.informationRequest}</p></section>}
      {item.responses.length > 0 && <History title="Communication" entries={item.responses.map((x) => ({ text: x.content, at: x.createdAt, who: x.authorRole === 'student' ? 'Student' : 'Management' }))} />}
      {item.statusHistory.length > 0 && <History title="Status history" entries={item.statusHistory.map((x) => ({ text: `${x.fromStatus ?? 'New'} → ${x.toStatus}${x.reason ? ` · ${x.reason}` : ''}${x.content ? ` · ${x.content}` : ''}${x.resolutionNotes ? ` · ${x.resolutionNotes}` : ''}`, at: x.at, who: x.actorRole === 'student' ? 'Student' : 'Management' }))} />}
      {item.resolutionHistory.length > 0 && <History title="Resolution history" entries={item.resolutionHistory.map((x) => ({ text: x.notes, at: x.resolvedAt, who: 'Management' }))} />}
      {manager && item.assignmentHistory?.length ? <History title="Assignment history" entries={item.assignmentHistory.map((x) => ({ text: 'Assignment updated', at: x.assignedAt, who: x.assigneeId === assignee?._id ? assignee.name : 'Admin or Warden' }))} /> : null}
      {item.resolutionNotes && <section className="rounded-lg bg-emerald-50 p-3"><h3 className="font-bold">Resolution</h3><p className="mt-1 whitespace-pre-wrap">{item.resolutionNotes}</p></section>}
      {!manager && item.rejectionReason && <p><span className="font-semibold">Decision:</span> {item.rejectionReason}</p>}
      {manager && item.internalNotes?.length ? <section className="rounded-lg border border-amber-300 bg-amber-50 p-3"><h3 className="font-bold">Private internal notes — management only</h3><div className="mt-2 space-y-2">{item.internalNotes.map((n, i) => <p key={`${n.createdAt}-${i}`} className="whitespace-pre-wrap">{n.content}<span className="block text-xs text-muted">{n.authorRole} · {dateLabel(n.createdAt)}</span></p>)}</div></section> : null}
      {!manager && actions.respond && form('Respond to information request', 'respond')}
      {!manager && actions.cancel && <Button variant="secondary" disabled={busy} onClick={() => onAction('cancel')}>Cancel complaint</Button>}
      {!manager && actions.acceptResolution && <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => onAction('accept')}>Accept resolution and close</Button>{form('Reason for reopening', 'reopen', true, 'Reopen complaint')}</div>}
      {manager && <>
        {actions.assign && <div className="flex flex-wrap items-end gap-2"><Field label="Assigned handler">{({ id }) => <Select id={id} value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}><option value="">Unassigned</option>{assignees.map((a) => <option key={a._id} value={a._id}>{a.name} · {a.role}</option>)}</Select>}</Field><Button size="sm" variant="secondary" disabled={busy || !assigneeId || assigneeId === item.assignedTo} onClick={() => onAction('assign')}>Assign</Button></div>}
        {actions.start && <Button disabled={busy} onClick={() => onAction('start')}>Start investigation</Button>}
        {actions.requestInformation && form('Information requested from Student', 'request')}
        {actions.addInternalNote && form('Private internal note', 'note')}
        {actions.resolve && form('Resolution notes', 'resolve')}
        {actions.reject && form('Rejection reason', 'reject', true, 'Reject complaint')}
      </>}
    </div>
  </Card>
}

function History({ title, entries }: { title: string; entries: { text: string; at?: string; who: string }[] }) {
  return <section><h3 className="font-bold">{title}</h3><ol className="mt-2 space-y-2 border-l-2 border-line pl-3">{entries.map((entry, index) => <li key={`${entry.at}-${index}`}><p className="whitespace-pre-wrap">{entry.text}</p><p className="text-xs text-muted">{entry.who} · {dateLabel(entry.at)}</p></li>)}</ol></section>
}
