import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Alert, Badge, Button, Card, Field, Icon, Input, Select, Spinner } from '../components/ui'
import { academicSessionsApi, publicApplicationsApi, type AcademicSession, type ApplicantApplication, type ApplicationReceipt, type ApplicationStatus } from '../lib/api.ts'
import { formatCampusTimestamp, formatDateOnly } from '../lib/dates.ts'
import { applicationErrorMessage, applicationStatusDescription, canSubmitPublicApplication, createRequestEpoch, createSubmissionLock, toApplicationInput, validateApplicationDraft, type ApplicationDraft, type ApplicationFieldErrors } from '../lib/publicApplications.ts'

type PortalMode = 'apply' | 'track'
const emptyDraft: ApplicationDraft = { applicantName: '', registrationNumber: '', email: '', phone: '', department: '' }
const statusTone: Record<ApplicationStatus, string> = { Pending: 'amber', 'Under Review': 'blue', Approved: 'green', Rejected: 'red' }

function PortalNav({ mode, hasReceipt, onNavigate }: { mode: PortalMode; hasReceipt: boolean; onNavigate: (path: string) => void }) {
  const navigate = (path: string) => {
    if (hasReceipt && !window.confirm('Your one-time access secret is visible. Leave this page only after you have saved it. Continue?')) return
    onNavigate(path)
  }
  return <nav className="flex flex-wrap items-center gap-2" aria-label="Public application navigation">
    <a className="rounded-lg px-3 py-2 text-sm font-semibold text-muted hover:bg-canvas" href="#/" onClick={(event) => { event.preventDefault(); navigate('/') }}>Sign in</a>
    <a className={`rounded-lg px-3 py-2 text-sm font-semibold ${mode === 'apply' ? 'bg-brand-50 text-brand-700' : 'text-muted hover:bg-canvas'}`} href="#/apply" onClick={(event) => { event.preventDefault(); navigate('/apply') }}>Apply</a>
    <a className={`rounded-lg px-3 py-2 text-sm font-semibold ${mode === 'track' ? 'bg-brand-50 text-brand-700' : 'text-muted hover:bg-canvas'}`} href="#/track-application" onClick={(event) => { event.preventDefault(); navigate('/track-application') }}>Track application</a>
  </nav>
}

export default function PublicApplications({ mode, onNavigate }: { mode: PortalMode; onNavigate: (path: string) => void }) {
  const [draft, setDraft] = useState(emptyDraft)
  const [fieldErrors, setFieldErrors] = useState<ApplicationFieldErrors>({})
  const [receipt, setReceipt] = useState<ApplicationReceipt | null>(null)
  const [submitError, setSubmitError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [activeSession, setActiveSession] = useState<AcademicSession | null>(null)
  const [sessionLoading, setSessionLoading] = useState(mode === 'apply')
  const [sessionError, setSessionError] = useState('')
  const submitLock = useRef(createSubmissionLock())
  const [reference, setReference] = useState('')
  const [secret, setSecret] = useState('')
  const [showSecret, setShowSecret] = useState(false)
  const [tracking, setTracking] = useState(false)
  const [trackingError, setTrackingError] = useState('')
  const [application, setApplication] = useState<ApplicantApplication | null>(null)
  const requestSequence = useRef(createRequestEpoch())
  const trackingLock = useRef(createSubmissionLock())

  useEffect(() => {
    if (!receipt) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [receipt])

  useEffect(() => () => { requestSequence.current.invalidate() }, [])

  const loadCurrentSession = async () => {
    setSessionLoading(true)
    setSessionError('')
    try {
      setActiveSession(await academicSessionsApi.current())
    } catch (error) {
      setActiveSession(null)
      setSessionError(error instanceof Error && 'status' in error && error.status === 404
        ? 'There is no Active academic session, so applications cannot be submitted right now.'
        : error instanceof Error ? error.message : 'The current academic session could not be loaded.')
    } finally { setSessionLoading(false) }
  }

  useEffect(() => {
    if (mode === 'apply') void loadCurrentSession()
  }, [mode])

  const setValue = (field: keyof ApplicationDraft, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }))
    setFieldErrors((current) => ({ ...current, [field]: undefined }))
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitError('')
    const errors = validateApplicationDraft(draft)
    setFieldErrors(errors)
    if (Object.keys(errors).length || !canSubmitPublicApplication(sessionLoading, activeSession?.name) || !submitLock.current.acquire()) return
    setSubmitting(true)
    try {
      const result = await publicApplicationsApi.submit(toApplicationInput(draft, activeSession?.name ?? ''))
      setReceipt(result)
    } catch (error) {
      setSubmitError(applicationErrorMessage(error, 'submit'))
      // The active session can close between display and the transactionally fenced submission.
      await loadCurrentSession()
    } finally {
      submitLock.current.release()
      setSubmitting(false)
    }
  }

  const track = async (event: FormEvent) => {
    event.preventDefault()
    if (!trackingLock.current.acquire()) return
    const sequence = requestSequence.current.next()
    setTrackingError('')
    setApplication(null)
    if (!reference.trim() || !secret) {
      setTrackingError('Enter both your application reference and access secret.')
      trackingLock.current.release()
      return
    }
    setTracking(true)
    try {
      const result = await publicApplicationsApi.track({ applicationReference: reference.trim(), accessSecret: secret })
      if (requestSequence.current.isCurrent(sequence)) setApplication(result)
    } catch (error) {
      if (requestSequence.current.isCurrent(sequence)) setTrackingError(applicationErrorMessage(error, 'track'))
    } finally {
      if (requestSequence.current.isCurrent(sequence)) {
        trackingLock.current.release()
        setTracking(false)
      }
    }
  }

  const clearTracking = () => {
    requestSequence.current.invalidate()
    trackingLock.current.release()
    setReference('')
    setSecret('')
    setShowSecret(false)
    setApplication(null)
    setTrackingError('')
    setTracking(false)
  }

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value)
      window.alert(`${label} copied. Store it somewhere private.`)
    } catch {
      window.alert('Clipboard access is unavailable. Select and copy the value manually.')
    }
  }

  return <main className="min-h-screen bg-canvas px-4 py-6 sm:px-6 lg:px-8">
    <div className="mx-auto max-w-4xl">
      <header className="mb-8 flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <a href="#/apply" onClick={(event) => { event.preventDefault(); if (!receipt || window.confirm('Your one-time access secret is visible. Leave this page only after saving it. Continue?')) onNavigate('/apply') }} className="flex items-center gap-3 text-ink">
          <span className="grid size-12 place-items-center rounded-2xl bg-brand-700 text-white"><Icon name="home" className="size-7" /></span>
          <span><strong className="block text-lg font-extrabold">QAU HMS</strong><span className="text-sm text-muted">Hostel application portal</span></span>
        </a>
        <PortalNav mode={mode} hasReceipt={!!receipt} onNavigate={onNavigate} />
      </header>

      {mode === 'apply' ? <>
        <div className="mb-6"><h1 className="text-3xl font-extrabold tracking-tight">Apply for hostel accommodation</h1><p className="mt-2 max-w-2xl text-sm text-muted">Submit your details for institutional review. Keep your one-time tracking secret after a successful submission.</p></div>
        {receipt ? <div className="space-y-5">
          <Alert tone="success" title="Application submitted">Save both values below. The access secret is shown only once and is not stored by this browser.</Alert>
          <Card title="Your tracking credentials">
            <div className="grid gap-4 sm:grid-cols-2">
              <div><p className="mb-1 text-xs font-bold uppercase text-muted">Application reference</p><code className="block break-all rounded-lg bg-canvas p-3">{receipt.applicationReference}</code><Button className="mt-2" size="sm" variant="secondary" onClick={() => void copy(receipt.applicationReference, 'Reference')}>Copy reference</Button></div>
              <div><p className="mb-1 text-xs font-bold uppercase text-muted">One-time access secret</p><code className="block break-all rounded-lg bg-canvas p-3">{receipt.accessSecret}</code><Button className="mt-2" size="sm" variant="secondary" onClick={() => void copy(receipt.accessSecret, 'Access secret')}>Copy access secret</Button></div>
            </div>
            <div className="mt-5 flex flex-wrap gap-2"><Button onClick={() => { setReceipt(null); setDraft(emptyDraft) }}>I saved my credentials — clear receipt</Button><Button variant="secondary" onClick={() => { if (window.confirm('The secret will be cleared from this page. Continue to tracking?')) { setReceipt(null); onNavigate('/track-application') } }}>Go to tracking</Button></div>
            <p className="mt-4 text-xs text-muted">Submitted {formatCampusTimestamp(receipt.submittedAt)} · Status: {receipt.status}. This application does not automatically create an account or room assignment.</p>
          </Card>
        </div> : <Card>
          {submitError && <div className="mb-5"><Alert tone="error">{submitError}</Alert></div>}
          <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name" required error={fieldErrors.applicantName}>{(p) => <Input {...p} autoComplete="name" maxLength={120} value={draft.applicantName} onChange={(event) => setValue('applicantName', event.target.value)} />}</Field>
            <Field label="Registration number" required error={fieldErrors.registrationNumber}>{(p) => <Input {...p} maxLength={50} value={draft.registrationNumber} onChange={(event) => setValue('registrationNumber', event.target.value)} />}</Field>
            <Field label="Email address" required error={fieldErrors.email}>{(p) => <Input {...p} type="email" autoComplete="email" maxLength={254} value={draft.email} onChange={(event) => setValue('email', event.target.value)} />}</Field>
            <Field label="Phone" required error={fieldErrors.phone}>{(p) => <Input {...p} type="tel" autoComplete="tel" maxLength={32} value={draft.phone} onChange={(event) => setValue('phone', event.target.value)} />}</Field>
            <Field label="Department" required error={fieldErrors.department}>{(p) => <Input {...p} maxLength={120} value={draft.department} onChange={(event) => setValue('department', event.target.value)} />}</Field>
            <div className="sm:col-span-2 rounded-lg border border-line bg-canvas p-4" aria-live="polite">
              <p className="text-xs font-bold uppercase tracking-wide text-muted">Current academic session</p>
              {sessionLoading ? <p className="mt-1 text-sm">Loading current session…</p>
                : activeSession ? <><p className="mt-1 font-semibold">{activeSession.name}</p><p className="mt-1 text-xs text-muted">{formatDateOnly(activeSession.startDate)} – {formatDateOnly(activeSession.endDate)}</p></>
                  : <div className="mt-2 flex flex-wrap items-center gap-3"><p role="alert" className="text-sm text-red-700">{sessionError || 'No Active academic session is available.'}</p><Button type="button" size="sm" variant="secondary" onClick={() => void loadCurrentSession()}>Refresh</Button></div>}
            </div>
            <p className="text-xs text-muted sm:col-span-2">A Hostel selection is not available in this public form. Your application can be tracked with the reference and secret issued after successful submission.</p>
            <div className="sm:col-span-2"><Button type="submit" disabled={submitting || !canSubmitPublicApplication(sessionLoading, activeSession?.name)}>{submitting ? 'Submitting…' : 'Submit application'}</Button></div>
          </form>
        </Card>}
      </> : <>
        <div className="mb-6"><h1 className="text-3xl font-extrabold tracking-tight">Track your application</h1><p className="mt-2 max-w-2xl text-sm text-muted">Enter the application reference and one-time access secret issued when you submitted.</p></div>
        <Card title="Application credentials">
          {trackingError && <div className="mb-4"><Alert tone="error">{trackingError}</Alert></div>}
          <form onSubmit={track} noValidate className="space-y-4">
            <Field label="Application reference" required>{(p) => <Input {...p} autoComplete="off" value={reference} onChange={(event) => setReference(event.target.value)} />}</Field>
            <Field label="Access secret" required>{(p) => <div className="flex gap-2"><Input {...p} type={showSecret ? 'text' : 'password'} autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} /><Button type="button" variant="secondary" onClick={() => setShowSecret((value) => !value)}>{showSecret ? 'Hide' : 'Show'}</Button></div>}</Field>
            <div className="flex flex-wrap gap-2"><Button type="submit" disabled={tracking}>{tracking ? 'Checking…' : 'Track application'}</Button><Button type="button" variant="secondary" onClick={clearTracking}>Clear</Button></div>
          </form>
        </Card>
        {tracking && <Spinner label="Retrieving application status" />}
        {application && <Card className="mt-5" title="Application status" action={<Badge tone={statusTone[application.status]}>{application.status}</Badge>}>
          <p className="text-sm text-muted">{applicationStatusDescription(application.status)}</p>
          <dl className="mt-5 grid gap-4 sm:grid-cols-2">
            <div><dt className="text-xs font-bold uppercase text-muted">Applicant</dt><dd className="mt-1">{application.applicantName}</dd></div>
            <div><dt className="text-xs font-bold uppercase text-muted">Reference</dt><dd className="mt-1 break-all">{application.applicationReference}</dd></div>
            <div><dt className="text-xs font-bold uppercase text-muted">Registration number</dt><dd className="mt-1">{application.registrationNumber}</dd></div>
            <div><dt className="text-xs font-bold uppercase text-muted">Academic session</dt><dd className="mt-1">{application.academicSession}</dd></div>
            <div><dt className="text-xs font-bold uppercase text-muted">Department</dt><dd className="mt-1">{application.department}</dd></div>
            <div><dt className="text-xs font-bold uppercase text-muted">Email</dt><dd className="mt-1 break-all">{application.email}</dd></div>
            <div><dt className="text-xs font-bold uppercase text-muted">Phone</dt><dd className="mt-1">{application.phone}</dd></div>
            {application.submittedAt && <div><dt className="text-xs font-bold uppercase text-muted">Submitted</dt><dd className="mt-1">{formatCampusTimestamp(application.submittedAt)}</dd></div>}
            {application.reviewedAt && <div><dt className="text-xs font-bold uppercase text-muted">Reviewed</dt><dd className="mt-1">{formatCampusTimestamp(application.reviewedAt)}</dd></div>}
            {application.decidedAt && <div><dt className="text-xs font-bold uppercase text-muted">Decision date</dt><dd className="mt-1">{formatCampusTimestamp(application.decidedAt)}</dd></div>}
          </dl>
          {application.status === 'Rejected' && application.rejectionReason && <Alert tone="warning" title="Review decision reason"><p>{application.rejectionReason}</p></Alert>}
          {application.status === 'Approved' && <Alert tone="info" title="Next steps">An approved application is not yet a student account or accommodation assignment. Follow the separate instructions from the hostel administration.</Alert>}
          {application.preferredHostelId && <p className="mt-4 text-xs text-muted">A preferred Hostel selection was recorded; the identifier is not displayed here.</p>}
          <p className="mt-5 border-t border-line pt-4 text-xs text-muted">The tracking service returns applicant-facing status only. It does not reveal internal identity verification or reviewer information.</p>
        </Card>}
        {!tracking && !application && !trackingError && <p className="mt-4 text-sm text-muted">Your reference and secret are sent in a protected request body. They are not added to the page URL or saved by this portal.</p>}
        <p className="mt-4 text-sm text-muted">If you lose the access secret, contact authorized hostel administration for identity-verified recovery. There is no public reset using email or registration number alone.</p>
      </>}
      <footer className="mt-8 text-center text-xs text-muted">QAU HMS · Public application services may be temporarily unavailable while institutional readiness is completed.</footer>
    </div>
  </main>
}
