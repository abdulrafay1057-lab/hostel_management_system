import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner, Textarea } from '../components/ui'
import { noticesApi, type Notice, type NoticeCategory, type NoticeInput, type NoticePage, type NoticePriority, type NoticeStatus } from '../lib/api'
import { useAuth } from '../lib/auth-context'
import { countdown, formatKarachiTime, karachiDateTimeInput, karachiInputToUtc } from '../lib/countdown'

const categories: NoticeCategory[] = ['General', 'Academic', 'Maintenance', 'Fees', 'Emergency']
const roles = ['admin', 'warden', 'office_staff', 'security_staff', 'university_management', 'student', 'staff'] as const
const statuses: NoticeStatus[] = ['Draft', 'Published', 'Archived']
const emptyForm = { title: '', body: '', category: 'General' as NoticeCategory, priority: 'Normal' as NoticePriority, audienceType: 'all' as 'all' | 'roles', audienceRoles: [] as string[], expiresAt: '' }

export default function Notices() {
  const { user } = useAuth()
  const manager = user?.role === 'admin' || user?.role === 'warden'
  const [page, setPage] = useState<NoticePage | null>(null)
  const [status, setStatus] = useState<NoticeStatus | ''>('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState(emptyForm)
  const [editing, setEditing] = useState<Notice | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try { setPage(manager ? await noticesApi.manage(1, 25, status || undefined) : await noticesApi.list(1, 25)) }
    catch (e) { setPage(null); setError(e instanceof Error ? e.message : 'Notices could not be loaded.') }
    finally { setLoading(false) }
  }, [manager, status])
  useEffect(() => { void load() }, [load])
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) return
    const expiry = form.expiresAt ? (editing?.expiresAt && form.expiresAt === karachiDateTimeInput(editing.expiresAt)
      ? editing.expiresAt : karachiInputToUtc(form.expiresAt)) : null
    if (form.expiresAt && (!expiry || (editing?.publishedAt && Date.parse(expiry) <= Date.parse(editing.publishedAt)))) {
      setError('Expiry must be a valid Pakistan date and time after publication.'); return
    }
    setBusy(true); setError(''); setMessage('')
    const input: NoticeInput = { title: form.title, body: form.body, category: form.category, priority: form.priority, audienceType: form.audienceType, audienceRoles: form.audienceType === 'roles' ? form.audienceRoles as NoticeInput['audienceRoles'] : [], expiresAt: expiry }
    try { if (editing) await noticesApi.edit(editing._id, input); else await noticesApi.create(input); setEditing(null); setForm(emptyForm); setMessage('Draft saved.'); await load() }
    catch (e) { setError(e instanceof Error ? e.message : 'Notice could not be saved.') }
    finally { setBusy(false) }
  }
  const act = async (notice: Notice, action: 'publish' | 'archive') => { if (busy) return; setBusy(true); setError(''); setMessage(''); try { await noticesApi[action](notice._id); setMessage(action === 'publish' ? 'Notice published.' : 'Notice archived.'); await load() } catch (e) { setError(e instanceof Error ? e.message : 'Notice action failed.') } finally { setBusy(false) } }
  const edit = (notice: Notice) => { setEditing(notice); setForm({ title: notice.title, body: notice.body, category: notice.category, priority: notice.priority, audienceType: notice.audienceType, audienceRoles: notice.audienceRoles, expiresAt: karachiDateTimeInput(notice.expiresAt) }) }
  const visibleNotices = (page?.data || []).filter((notice) => manager || (notice.status === 'Published' && (!notice.expiresAt || Date.parse(notice.expiresAt) > now)))
  return <div className="space-y-5">
    <PageHeader title="Notices" description={manager ? 'Publish and manage institutional notices.' : 'Current notices for your account audience.'} />
    {error && <Alert tone="error" title="Notice request failed" action={<Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>}>{error}</Alert>}
    {message && <Alert tone="success">{message}</Alert>}
    {manager && <Card title={editing ? 'Edit notice' : 'Create draft'}><form className="grid gap-4 md:grid-cols-2" onSubmit={(e) => void save(e)}>
      <Field label="Title">{({ id }) => <Input id={id} required maxLength={160} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}</Field>
      <Field label="Category">{({ id }) => <Select id={id} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as NoticeCategory })}>{categories.map((x) => <option key={x}>{x}</option>)}</Select>}</Field>
      <Field label="Priority">{({ id }) => <Select id={id} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as NoticePriority })}><option>Normal</option><option>Important</option></Select>}</Field>
      <Field label="Audience">{({ id }) => <Select id={id} value={form.audienceType} onChange={(e) => setForm({ ...form, audienceType: e.target.value as 'all' | 'roles' })}><option value="all">All authenticated users</option><option value="roles">Selected roles</option></Select>}</Field>
      {form.audienceType === 'roles' && <fieldset className="md:col-span-2"><legend className="text-sm font-semibold">Audience roles</legend><div className="mt-2 flex flex-wrap gap-3">{roles.map((role) => <label key={role} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.audienceRoles.includes(role)} onChange={(e) => setForm({ ...form, audienceRoles: e.target.checked ? [...form.audienceRoles, role] : form.audienceRoles.filter((x) => x !== role) })} />{role.replace('_', ' ')}</label>)}</div></fieldset>}
      <Field label="Expiry date and time (Pakistan, optional)">{({ id }) => <Input id={id} type="datetime-local" step="1" value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} />}</Field>
      <div className="md:col-span-2"><Field label="Plain-text notice">{({ id }) => <Textarea id={id} required maxLength={10000} rows={5} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />}</Field></div>
      <div className="flex gap-2 md:col-span-2"><Button type="submit" disabled={busy || (form.audienceType === 'roles' && form.audienceRoles.length === 0)}>{busy ? 'Saving…' : editing ? 'Save draft changes' : 'Save draft'}</Button>{editing && <Button type="button" variant="secondary" onClick={() => { setEditing(null); setForm(emptyForm) }}>Cancel edit</Button>}</div>
    </form></Card>}
    {manager && <Field label="Management status filter">{({ id }) => <Select id={id} value={status} onChange={(e) => setStatus(e.target.value as NoticeStatus | '')}><option value="">All statuses</option>{statuses.map((x) => <option key={x}>{x}</option>)}</Select>}</Field>}
    {loading ? <Spinner label="Loading notices" /> : !visibleNotices.length ? <EmptyState title="No notices">There are no notices in this view.</EmptyState> : <div className="grid gap-4">{visibleNotices.map((notice) => {
      const expired = notice.status === 'Published' && !!notice.expiresAt && Date.parse(notice.expiresAt) <= now
      const remaining = notice.status === 'Published' && notice.expiresAt ? countdown(notice.expiresAt, now) : null
      return <Card key={notice._id} title={notice.title} action={<div className="flex flex-wrap gap-2"><Badge>{notice.category}</Badge><Badge tone={notice.priority === 'Important' ? 'amber' : undefined}>{notice.priority}</Badge><Badge>{expired ? 'Expired' : notice.status}</Badge></div>}>
        <p className="whitespace-pre-wrap text-sm text-ink">{notice.body}</p><p className="mt-3 text-xs text-muted">{notice.publishedAt ? `Published ${formatKarachiTime(notice.publishedAt)} PKT` : `Created ${formatKarachiTime(notice.createdAt)} PKT`}{notice.expiresAt ? ` · Expires ${formatKarachiTime(notice.expiresAt)} PKT` : ''}</p>
        {remaining && <p className={`mt-2 font-semibold ${remaining.tone === 'green' ? 'text-emerald-700' : remaining.tone === 'amber' ? 'text-amber-700' : 'text-red-700'}`}>{remaining.expired ? 'Expired' : `Expires in ${remaining.label}`}</p>}
        {manager && <div className="mt-4 flex gap-2">{!expired && (notice.status === 'Draft' || notice.status === 'Published') && <Button size="sm" variant="secondary" disabled={busy} onClick={() => edit(notice)}>Edit</Button>}{notice.status === 'Draft' && <Button size="sm" disabled={busy} onClick={() => void act(notice, 'publish')}>Publish</Button>}{notice.status !== 'Archived' && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(notice, 'archive')}>Archive</Button>}</div>}
      </Card>
    })}</div>}
    {page && page.total > page.data.length && <div className="flex justify-center gap-3"><Button variant="secondary" disabled={page.page <= 1 || loading} onClick={async () => { setLoading(true); try { setPage(manager ? await noticesApi.manage(page.page - 1, page.limit, status || undefined) : await noticesApi.list(page.page - 1, page.limit)) } catch (e) { setError(e instanceof Error ? e.message : 'Page could not load.') } finally { setLoading(false) } }}>Previous</Button><span className="py-2 text-sm">Page {page.page}</span><Button variant="secondary" disabled={page.page * page.limit >= page.total || loading} onClick={async () => { setLoading(true); try { setPage(manager ? await noticesApi.manage(page.page + 1, page.limit, status || undefined) : await noticesApi.list(page.page + 1, page.limit)) } catch (e) { setError(e instanceof Error ? e.message : 'Page could not load.') } finally { setLoading(false) } }}>Next</Button></div>}
  </div>
}
