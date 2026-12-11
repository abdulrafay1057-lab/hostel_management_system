import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Select, Spinner, Table, Td, Th, Textarea } from '../components/ui'
import { academicSessionsApi, applicationsApi, type AcademicSession, type ApplicationAccessRecoveryReceipt, type ApplicationDecisionInput, type ApplicationStatus, type ReviewerApplication } from '../lib/api.ts'
import { formatCampusTimestamp, formatDateOnly } from '../lib/dates.ts'
import { useAuth } from '../lib/auth-context'
import { useStudents } from '../lib/students-context'
import { go } from '../lib/router'
import {
  APPLICATION_PAGE_SIZE, acquireAction, administrativeApplicationActionError, applicationActionError, applicationDetailsReadyForMutation, approvalPayload, buildApplicationListQuery,
  canAddReviewNote, canAdministerApplicationCredentials, canApproveApplication, canCorrectVerification, canDecideApplications, canRejectApplication, canReviewApplications, canStartReview, canVerifyApplication,
  createRequestEpoch, eligibleStudents, normalizeSessionFilter, recoveryPayload, rejectionPayload,
  releaseAction, startReviewPayload, validApplicationId, validateCorrectionText, validateRecoveryEvidence, validateReviewNote, validateVerificationEvidence,
  verificationCorrectionPayload, verificationPayload, type ApprovalMode, type PendingActionLock,
} from '../lib/applicationReview'

const statuses: ApplicationStatus[] = ['Pending', 'Under Review', 'Approved', 'Rejected']
const statusTone: Record<ApplicationStatus, string> = { Pending: 'amber', 'Under Review': 'blue', Approved: 'green', Rejected: 'red' }
const statusLabel = (status: ApplicationStatus) => status
const parsedStatus = (value: string | null): ApplicationStatus | '' => statuses.find((status) => status === value) ?? ''
const parsedPage = (value: string | null) => {
  const page = value ? Number(value) : 1
  return Number.isSafeInteger(page) && page > 0 ? page : 1
}

export default function Applications({ query }: { query: URLSearchParams }) {
  const { user } = useAuth()
  const [page, setPage] = useState(() => parsedPage(query.get('page')))
  const [status, setStatus] = useState<ApplicationStatus | ''>(() => parsedStatus(query.get('status')))
  const initialSession = query.get('academicSession') ?? ''
  const [academicSession, setAcademicSession] = useState(initialSession)
  const [filterSession, setFilterSession] = useState(initialSession)
  const [filterStatus, setFilterStatus] = useState<ApplicationStatus | ''>(() => parsedStatus(query.get('status')))
  const [filterError, setFilterError] = useState('')
  const [activeSession, setActiveSession] = useState<AcademicSession | null>(null)
  const [currentSessionError, setCurrentSessionError] = useState('')
  const [data, setData] = useState<{ page: number; limit: number; total: number; pages: number; data: ReviewerApplication[] } | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const requestEpoch = useRef(createRequestEpoch())

  const load = useCallback(async () => {
    const queryInput = buildApplicationListQuery({ page, status, academicSession })
    if (!queryInput) {
      setFilterError('Use the approved academic-session format, such as Fall 2027 or Spring 2027.')
      setLoading(false)
      return
    }
    const requestId = requestEpoch.current.next()
    setLoading(true)
    setLoadError('')
    try {
      const result = await applicationsApi.list(queryInput)
      if (requestEpoch.current.isCurrent(requestId)) setData(result)
    } catch (error) {
      if (requestEpoch.current.isCurrent(requestId)) setLoadError(error instanceof Error ? error.message : 'Applications could not be loaded.')
    } finally {
      if (requestEpoch.current.isCurrent(requestId)) setLoading(false)
    }
  }, [academicSession, page, status])

  useEffect(() => {
    void load()
    return () => { requestEpoch.current.invalidate() }
  }, [load])

  useEffect(() => {
    let current = true
    academicSessionsApi.current().then((session) => { if (current) setActiveSession(session) })
      .catch((error: unknown) => { if (current) setCurrentSessionError(error instanceof Error && 'status' in error && error.status === 404 ? 'No Active session is configured.' : 'Current session information is unavailable.') })
    return () => { current = false }
  }, [])

  const applyFilters = (event: FormEvent) => {
    event.preventDefault()
    let normalizedSession = ''
    if (filterSession.trim()) {
      const normalized = normalizeSessionFilter(filterSession)
      if (!normalized) {
        setFilterError('Enter Fall YYYY or Spring YYYY using a four-digit year.')
        return
      }
      normalizedSession = normalized
    }
    setFilterError('')
    setPage(1)
    setStatus(filterStatus)
    setAcademicSession(normalizedSession)
  }

  const clearFilters = () => {
    setFilterError('')
    setFilterStatus('')
    setFilterSession('')
    setStatus('')
    setAcademicSession('')
    setPage(1)
  }

  const returnRoute = () => {
    const params = new URLSearchParams()
    params.set('page', String(page))
    if (status) params.set('status', status)
    if (academicSession) params.set('academicSession', academicSession)
    return `/applications?${params.toString()}`
  }

  if (!canReviewApplications(user?.role)) return <Alert tone="error" title="Access denied">Only Admin, Warden, and Office Staff may review applications.</Alert>

  return <div className="space-y-6">
    <PageHeader title="Applications" description="Review public Hostel applications. Results are paginated by the server." actions={<Button variant="secondary" onClick={() => void load()} disabled={loading}>Refresh</Button>} />
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-white p-4 text-sm"><div><span className="font-semibold">Current Active session: </span>{activeSession ? <>{activeSession.name} <span className="text-muted">({formatDateOnly(activeSession.startDate)} – {formatDateOnly(activeSession.endDate)})</span></> : <span className="text-muted">{currentSessionError || 'Loading…'}</span>}<p className="mt-1 text-xs text-muted">Application records retain their original session labels, including historical legacy values.</p></div>{activeSession && <Button size="sm" variant="secondary" onClick={() => { setFilterSession(activeSession.name); setFilterError('') }}>Use as session filter</Button>}</div>
    {filterError && <Alert tone="error">{filterError}</Alert>}
    <Card title="Filter applications">
      <form onSubmit={applyFilters} className="grid gap-4 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
        <Field label="Status filter">
          {(props) => <Select {...props} value={filterStatus} onChange={(event) => setFilterStatus(parsedStatus(event.target.value))}>
            <option value="">All statuses</option>{statuses.map((value) => <option value={value} key={value}>{value}</option>)}
          </Select>}
        </Field>
        <Field label="Academic session" hint="Optional. Format: Fall YYYY or Spring YYYY.">
          {(props) => <Input {...props} value={filterSession} maxLength={32} placeholder="Fall 2027" onChange={(event) => setFilterSession(event.target.value)} />}
        </Field>
        <Button type="submit" disabled={loading}>Apply filters</Button>
        <Button type="button" variant="secondary" disabled={loading && !status && !academicSession} onClick={clearFilters}>Clear</Button>
      </form>
    </Card>

    <Card title="Application queue" pad={false}>
      {loading ? <Spinner label="Loading applications" /> : loadError ? <div className="p-5"><Alert tone="error" title="Applications could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>}>{loadError}</Alert></div>
        : data?.data.length ? <>
          <div className="p-4 text-sm text-muted" role="status">{data.total} application{data.total === 1 ? '' : 's'} · Page {data.page} of {data.pages} · {data.limit} per page</div>
          <Table label="Application review queue">
            <thead><tr><Th>Reference</Th><Th>Applicant</Th><Th>Registration</Th><Th>Department</Th><Th>Session</Th><Th>Submitted</Th><Th>Status</Th><Th>Identity</Th><Th>Action</Th></tr></thead>
            <tbody>{data.data.map((application) => <tr key={application._id}>
              <Td><span className="break-all font-mono text-xs">{application.applicationReference}</span></Td>
              <Td className="font-semibold">{application.applicantName}</Td>
              <Td>{application.registrationNumber}</Td>
              <Td>{application.department}</Td>
              <Td>{application.academicSession}</Td>
              <Td>{application.submittedAt ? formatCampusTimestamp(application.submittedAt) : 'Not provided'}</Td>
              <Td><Badge tone={statusTone[application.status]}>{statusLabel(application.status)}</Badge></Td>
              <Td><Badge tone={application.identityVerificationState === 'verified' ? 'green' : application.identityVerificationState === 'corrected' ? 'amber' : 'slate'}>{application.identityVerificationState}</Badge></Td>
              <Td><Button size="sm" variant="secondary" onClick={() => go(`/applications/${encodeURIComponent(application._id)}?return=${encodeURIComponent(returnRoute())}`)}>View details</Button></Td>
            </tr>)}</tbody>
          </Table>
          <div className="flex items-center justify-between gap-3 border-t border-line p-4">
            <Button size="sm" variant="secondary" disabled={loading || page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>Previous</Button>
            <span className="text-sm text-muted">{data.page} / {data.pages}</span>
            <Button size="sm" variant="secondary" disabled={loading || page >= data.pages} onClick={() => setPage((current) => current + 1)}>Next</Button>
          </div>
        </> : <>
          {data && <p className="px-5 pt-4 text-sm text-muted" role="status">{data.total} applications · {data.total === 0 ? 'No result pages' : `Page ${data.page} of ${data.pages}`} · {data.limit} per page</p>}
          <EmptyState icon="users" title="No applications found">No applications match the selected filters.</EmptyState>
        </>}
    </Card>
  </div>
}

function safeReturnRoute(value: string | null): string {
  if (!value || !(value === '/applications' || value.startsWith('/applications?'))) return '/applications'
  return value
}

function displayValue(value: string | null | undefined): string {
  return value?.trim() ? value : 'Not provided'
}

function displayDate(value: string | null | undefined): string | null {
  return value ? formatCampusTimestamp(value) : null
}

function InfoField({ label, value, mono = false }: { label: string; value: string | null | undefined; mono?: boolean }) {
  return <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">{label}</dt><dd className={`mt-1 break-words text-sm ${mono ? 'font-mono' : ''}`}>{displayValue(value)}</dd></div>
}

export function ApplicationDetail({ id, returnTo }: { id: string; returnTo?: string }) {
  const { user } = useAuth()
  const { students, loading: studentsLoading, error: studentsError, refresh: refreshStudents } = useStudents()
  const [application, setApplication] = useState<ReviewerApplication | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const [studentRefreshError, setStudentRefreshError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [pendingAction, setPendingAction] = useState('')
  const actionLock = useRef<PendingActionLock>({ current: false })
  const requestEpoch = useRef(createRequestEpoch())
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState('')
  const [verificationOpen, setVerificationOpen] = useState(false)
  const [evidence, setEvidence] = useState('')
  const [verificationConfirmed, setVerificationConfirmed] = useState(false)
  const [verificationError, setVerificationError] = useState('')
  const [approvalOpen, setApprovalOpen] = useState(false)
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>('')
  const [selectedStudentId, setSelectedStudentId] = useState('')
  const [approvalConfirmed, setApprovalConfirmed] = useState(false)
  const [approvalError, setApprovalError] = useState('')
  const [rejectionOpen, setRejectionOpen] = useState(false)
  const [rejectionReason, setRejectionReason] = useState('')
  const [rejectionConfirmed, setRejectionConfirmed] = useState(false)
  const [rejectionError, setRejectionError] = useState('')
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  const [recoveryIdentityConfirmed, setRecoveryIdentityConfirmed] = useState(false)
  const [recoveryMatchConfirmed, setRecoveryMatchConfirmed] = useState(false)
  const [recoveryFinalConfirmed, setRecoveryFinalConfirmed] = useState(false)
  const [recoveryEvidence, setRecoveryEvidence] = useState('')
  const [recoveryError, setRecoveryError] = useState('')
  const [recoveryReceipt, setRecoveryReceipt] = useState<ApplicationAccessRecoveryReceipt | null>(null)
  const [recoveryCopyFeedback, setRecoveryCopyFeedback] = useState('')
  const [receiptDismissOpen, setReceiptDismissOpen] = useState(false)
  const [receiptDismissConfirmed, setReceiptDismissConfirmed] = useState(false)
  const [correctionOpen, setCorrectionOpen] = useState(false)
  const [correctionConfirmed, setCorrectionConfirmed] = useState(false)
  const [correctionReason, setCorrectionReason] = useState('')
  const [freshEvidence, setFreshEvidence] = useState('')
  const [correctionError, setCorrectionError] = useState('')
  const adminAuthority = useRef(user?.role === 'admin')
  const studentsAvailable = useMemo(() => eligibleStudents(students), [students])
  const applicationMutationReady = applicationDetailsReadyForMutation({
    application, loading, refreshing, loadError, refreshError,
  })

  const load = useCallback(async (initial = false) => {
    const requestId = requestEpoch.current.next()
    if (initial) setLoading(true)
    else setRefreshing(true)
    setLoadError('')
    setRefreshError('')
    if (!validApplicationId(id)) {
      if (requestEpoch.current.isCurrent(requestId)) {
        setLoadError('The application identifier is invalid.')
        setLoading(false)
        setRefreshing(false)
      }
      return
    }
    try {
      const result = await applicationsApi.get(id)
      if (requestEpoch.current.isCurrent(requestId)) setApplication(result)
    } catch (error) {
      if (requestEpoch.current.isCurrent(requestId)) setLoadError(error instanceof Error ? error.message : 'Application details could not be loaded.')
    } finally {
      if (requestEpoch.current.isCurrent(requestId)) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [id])

  useEffect(() => {
    void load(true)
    return () => { requestEpoch.current.invalidate() }
  }, [load])

  const authoritativeStateKey = application
    ? [application._id, application.status, application.updatedAt ?? '', application.identityVerificationState,
      application.identityVerifiedBy ?? '', application.identityVerifiedAt ?? '', application.identityVerificationHistory.length].join('|')
    : ''

  useEffect(() => {
    setRecoveryOpen(false)
    setRecoveryIdentityConfirmed(false)
    setRecoveryMatchConfirmed(false)
    setRecoveryFinalConfirmed(false)
    setRecoveryEvidence('')
    setRecoveryError('')
    setCorrectionOpen(false)
    setCorrectionConfirmed(false)
    setCorrectionReason('')
    setFreshEvidence('')
    setCorrectionError('')
  }, [authoritativeStateKey])

  useEffect(() => {
    if (!recoveryReceipt) return
    const warning = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    let acceptedHash = window.location.hash
    const hashChanged = () => {
      const nextHash = window.location.hash
      if (nextHash === acceptedHash) return
      const leave = window.confirm('Leaving this page clears the one-time recovery secret. If you have not securely recorded it for the independently verified applicant, stay on this page.')
      if (leave) acceptedHash = nextHash
      else window.location.hash = acceptedHash
    }
    window.addEventListener('beforeunload', warning)
    window.addEventListener('hashchange', hashChanged)
    return () => {
      window.removeEventListener('beforeunload', warning)
      window.removeEventListener('hashchange', hashChanged)
    }
  }, [recoveryReceipt])

  const refreshCurrent = async (requestId: number) => {
    setRefreshing(true)
    setRefreshError('')
    try {
      const fresh = await applicationsApi.get(id)
      if (requestEpoch.current.isCurrent(requestId)) {
        setApplication(fresh)
        setLoadError('')
      }
    } catch {
      if (requestEpoch.current.isCurrent(requestId)) setRefreshError('The action was confirmed, but the latest application details could not be loaded. Use Refresh; the displayed details may be stale.')
      throw new Error('Application refresh failed.')
    } finally {
      if (requestEpoch.current.isCurrent(requestId)) setRefreshing(false)
    }
  }

  const runAction = async <T,>(name: string, action: () => Promise<T>, successMessage: string, afterApproval = false, onSuccess?: (result: T) => void) => {
    if (!application) return false
    if (!applicationMutationReady) {
      setActionError('Refresh the application details successfully before performing another action. The displayed state may be stale.')
      return false
    }
    if (!acquireAction(actionLock.current)) return false
    const requestId = requestEpoch.current.next()
    setPendingAction(name)
    setActionError('')
    setNotice('')
    setStudentRefreshError('')
    try {
      const result = await action()
      if (!requestEpoch.current.isCurrent(requestId)) return false
      setNotice(successMessage)
      onSuccess?.(result)
      if (name === 'note') setNote('')
      await refreshCurrent(requestId).catch(() => {})
      if (afterApproval) {
        try {
          await refreshStudents()
        } catch {
          if (requestEpoch.current.isCurrent(requestId)) setStudentRefreshError('The application approval succeeded, but the Student collection could not be refreshed. Retry the Student refresh before relying on the list.')
        }
      }
      return true
    } catch (error) {
      if (!requestEpoch.current.isCurrent(requestId)) return false
      const mappedError = name === 'recovery'
        ? administrativeApplicationActionError(error, 'recovery')
        : name === 'correction'
          ? administrativeApplicationActionError(error, 'correction')
          : applicationActionError(error, name === 'verification' ? 'verification' : name === 'approval' ? 'approval' : name === 'rejection' ? 'rejection' : 'review')
      setActionError(mappedError)
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined
      if (status === 409 || status === 404) await refreshCurrent(requestId).catch(() => {})
      return false
    } finally {
      if (requestEpoch.current.isCurrent(requestId)) {
        releaseAction(actionLock.current)
        setPendingAction('')
      }
    }
  }

  const startReview = () => runAction('start-review', () => applicationsApi.review(id, startReviewPayload()), 'Application moved to Under Review.')

  const addNote = (event: FormEvent) => {
    event.preventDefault()
    const error = validateReviewNote(note)
    setNoteError(error ?? '')
    if (error) return
    void runAction('note', () => applicationsApi.review(id, { note: note.trim() }), 'Internal note added.')
  }

  const verifyIdentity = async () => {
    const error = validateVerificationEvidence(evidence, verificationConfirmed)
    setVerificationError(error ?? '')
    if (error) return
    const succeeded = await runAction('verification', () => applicationsApi.review(id, verificationPayload(evidence)), 'Institutional identity verification recorded.')
    if (succeeded) {
      setVerificationOpen(false)
      setEvidence('')
      setVerificationConfirmed(false)
    }
  }

  const approve = async () => {
    if (!application) return
    const payload: ApplicationDecisionInput | null = approvalPayload(approvalMode, selectedStudentId)
    if (!payload) {
      setApprovalError(approvalMode === 'existing-student' ? 'Select an eligible existing Student record.' : 'Choose new Student creation or explicit existing Student linking.')
      return
    }
    if (!approvalConfirmed) {
      setApprovalError('Confirm the approval and its separate onboarding consequences before continuing.')
      return
    }
    const succeeded = await runAction('approval', () => applicationsApi.decide(id, payload), 'Application approved. Student onboarding is complete; account registration and housing allotment remain separate.', true)
    if (succeeded) {
      setApprovalOpen(false)
      setApprovalMode('')
      setSelectedStudentId('')
      setApprovalConfirmed(false)
    }
  }

  const reject = async () => {
    const payload = rejectionPayload(rejectionReason)
    if (!payload) {
      setRejectionError('A rejection reason of 1 to 1000 characters is required.')
      return
    }
    if (!rejectionConfirmed) {
      setRejectionError('Confirm that the reason will be visible to the applicant and the decision is terminal.')
      return
    }
    const succeeded = await runAction('rejection', () => applicationsApi.decide(id, payload), 'Application rejected. The decision and applicant-visible reason are recorded.')
    if (succeeded) {
      setRejectionOpen(false)
      setRejectionReason('')
      setRejectionConfirmed(false)
    }
  }

  const openRecovery = () => {
    if (!canAdministerApplicationCredentials(user?.role) || pendingAction || recoveryReceipt) return
    setRecoveryError('')
    setRecoveryOpen(true)
  }

  const closeRecovery = () => {
    if (pendingAction) return
    setRecoveryOpen(false)
    setRecoveryIdentityConfirmed(false)
    setRecoveryMatchConfirmed(false)
    setRecoveryFinalConfirmed(false)
    setRecoveryEvidence('')
    setRecoveryError('')
  }

  const closeRecoveryDialog = () => {
    if (pendingAction) {
      setRecoveryOpen(false)
      return
    }
    closeRecovery()
  }

  const recoverAccess = async () => {
    if (!canAdministerApplicationCredentials(user?.role) || !application || !validApplicationId(id) || recoveryReceipt) return
    const evidenceError = validateRecoveryEvidence(recoveryEvidence)
    if (evidenceError) {
      setRecoveryError(evidenceError)
      return
    }
    const payload = recoveryPayload({
      identityConfirmed: recoveryIdentityConfirmed,
      applicantMatchConfirmed: recoveryMatchConfirmed,
      finalConfirmation: recoveryFinalConfirmed,
      evidenceDescription: recoveryEvidence,
    })
    if (!payload) {
      setRecoveryError('Confirm the independent identity check, the claimant-to-application match, and final credential replacement.')
      return
    }
    const succeeded = await runAction(
      'recovery',
      () => applicationsApi.recoverAccess(id, payload),
      'Applicant access was recovered. The one-time secret is shown below; the previous secret was replaced after the backend confirmed the transaction.',
      false,
      (receipt) => {
        setRecoveryReceipt(receipt)
        setRecoveryCopyFeedback('')
      },
    )
    if (succeeded) {
      setRecoveryOpen(false)
      setRecoveryIdentityConfirmed(false)
      setRecoveryMatchConfirmed(false)
      setRecoveryFinalConfirmed(false)
      setRecoveryEvidence('')
      setRecoveryError('')
    }
  }

  const openCorrection = () => {
    if (!application || !canCorrectVerification(application, user?.role) || pendingAction) return
    setCorrectionError('')
    setCorrectionOpen(true)
  }

  const closeCorrection = () => {
    if (pendingAction) return
    setCorrectionOpen(false)
    setCorrectionConfirmed(false)
    setCorrectionReason('')
    setFreshEvidence('')
    setCorrectionError('')
  }

  const closeCorrectionDialog = () => {
    if (pendingAction) {
      setCorrectionOpen(false)
      return
    }
    closeCorrection()
  }

  const correctVerification = async () => {
    if (!application || !canCorrectVerification(application, user?.role) || !validApplicationId(id)) return
    const reasonError = validateCorrectionText(correctionReason, 'reason')
    const evidenceError = validateCorrectionText(freshEvidence, 'evidence')
    if (reasonError || evidenceError || !correctionConfirmed) {
      setCorrectionError(reasonError ?? evidenceError ?? 'Confirm that the previous verification was erroneous.')
      return
    }
    const payload = verificationCorrectionPayload({
      confirmedErroneous: correctionConfirmed,
      correctionReason,
      freshEvidenceDescription: freshEvidence,
    })
    if (!payload) {
      setCorrectionError('Confirm the erroneous verification and provide a valid reason and fresh evidence description.')
      return
    }
    const succeeded = await runAction(
      'correction',
      () => applicationsApi.correctVerification(id, payload),
      application.status === 'Rejected'
        ? 'Verification correction was recorded. The Rejected decision remains terminal and unchanged.'
        : 'Verification correction was recorded. Fresh institutional verification is required before approval.',
    )
    if (succeeded) {
      setCorrectionOpen(false)
      setCorrectionConfirmed(false)
      setCorrectionReason('')
      setFreshEvidence('')
      setCorrectionError('')
    }
  }

  const copyRecoverySecret = async () => {
    if (!recoveryReceipt) return
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.')
      await navigator.clipboard.writeText(recoveryReceipt.accessSecret)
      setRecoveryCopyFeedback('Copied by your explicit request. Communicate it only through an approved secure channel.')
    } catch {
      setRecoveryCopyFeedback('Clipboard access failed. You may select and copy the visible secret manually; it has not been copied automatically.')
    }
  }

  const dismissRecoveryReceipt = () => {
    setRecoveryReceipt(null)
    setRecoveryCopyFeedback('')
    setReceiptDismissOpen(false)
    setReceiptDismissConfirmed(false)
  }

  useEffect(() => {
    setRecoveryReceipt(null)
    setRecoveryCopyFeedback('')
    setReceiptDismissOpen(false)
    setReceiptDismissConfirmed(false)
  }, [id])

  useEffect(() => {
    const isAdmin = user?.role === 'admin'
    if (!isAdmin && adminAuthority.current) {
      requestEpoch.current.invalidate()
      releaseAction(actionLock.current)
      setPendingAction('')
      setRecoveryOpen(false)
      setRecoveryIdentityConfirmed(false)
      setRecoveryMatchConfirmed(false)
      setRecoveryFinalConfirmed(false)
      setRecoveryEvidence('')
      setRecoveryError('')
      setRecoveryReceipt(null)
      setRecoveryCopyFeedback('')
      setReceiptDismissOpen(false)
      setReceiptDismissConfirmed(false)
      setCorrectionOpen(false)
      setCorrectionConfirmed(false)
      setCorrectionReason('')
      setFreshEvidence('')
      setCorrectionError('')
    }
    adminAuthority.current = isAdmin
  }, [user?.role])

  if (!canReviewApplications(user?.role)) return <Alert tone="error" title="Access denied">Only Admin, Warden, and Office Staff may view application details.</Alert>
  if (!validApplicationId(id)) return <div className="space-y-4"><Button variant="secondary" onClick={() => go(safeReturnRoute(returnTo ?? null))}>Back to applications</Button><Alert tone="error" title="Invalid application link">The application identifier must be a valid record ID.</Alert></div>
  if (loading) return <Spinner label="Loading application details" />
  if (!application) return <div className="space-y-4"><PageHeader title="Application details" actions={<Button variant="secondary" onClick={() => go(safeReturnRoute(returnTo ?? null))}>Back to applications</Button>} /><Alert tone="error" title="Application details could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void load(true)}>Retry</Button>}>{loadError || 'No application record was returned.'}</Alert></div>

  const reviewerCanReview = canReviewApplications(user?.role)
  const reviewerCanDecide = canDecideApplications(user?.role)
  const adminCanManageCredentials = canAdministerApplicationCredentials(user?.role)
  const correctionAllowed = canCorrectVerification(application, user?.role)
  const decisionReady = canApproveApplication(application, user?.role)
  const rejectionAllowed = canRejectApplication(application, user?.role)
  const terminal = application.status === 'Approved' || application.status === 'Rejected'
  const mutationDisabled = !!pendingAction || !applicationMutationReady
  const selectedStudent = studentsAvailable.find((student) => student._id === selectedStudentId) ?? null
  const resolvedReturn = returnTo && (returnTo === '/applications' || returnTo.startsWith('/applications?')) ? returnTo : '/applications'

  return <div className="space-y-6">
    <PageHeader title="Application details" description={`Reference: ${application.applicationReference}`} actions={<><Button variant="secondary" onClick={() => void load()} disabled={refreshing || !!pendingAction}>Refresh</Button><Button variant="secondary" onClick={() => go(resolvedReturn)}>Back to applications</Button></>} />
    {notice && <Alert tone="success" onClose={() => setNotice('')}>{notice}</Alert>}
    {actionError && <Alert tone="error" title="Application action needs attention" onClose={() => setActionError('')}>{actionError}</Alert>}
    {loadError && <Alert tone="warning" title="Refresh failed; details may be stale" action={<Button size="sm" variant="secondary" onClick={() => void load()}>Retry refresh</Button>}>{loadError}</Alert>}
    {refreshError && <Alert tone="warning" title="Refresh required" action={<Button size="sm" variant="secondary" onClick={() => void load()}>Refresh details</Button>}>{refreshError}</Alert>}
    {studentRefreshError && <Alert tone="warning" title="Student list refresh needed" action={<Button size="sm" variant="secondary" onClick={() => { void refreshStudents().then(() => setStudentRefreshError('')).catch(() => setStudentRefreshError('Student records still could not be refreshed.')) }}>Retry Student refresh</Button>}>{studentRefreshError}</Alert>}
    {refreshing && <p role="status" className="text-sm text-muted">Refreshing authoritative application details…</p>}

    {recoveryReceipt && adminCanManageCredentials && <Card title="One-time Applicant access receipt" className="border-amber-300">
      <div className="space-y-4">
        <Alert tone="warning" title="Disclose once through an approved secure channel">This replacement secret is displayed only in this transient page state. The previous secret was replaced after the backend confirmed recovery. Do not put this secret in notes, email drafts, screenshots, URLs, browser storage, or Activity logs.</Alert>
        <InfoField label="Application reference" value={recoveryReceipt.applicationReference} mono />
        <Field label="New Applicant access secret" required hint="The secret is not saved. Leaving this page or dismissing the receipt clears it permanently.">
          {(props) => <Input {...props} value={recoveryReceipt.accessSecret} readOnly autoComplete="off" spellCheck={false} className="font-mono" />}
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => void copyRecoverySecret()}>Copy secret</Button>
          <Button type="button" variant="danger" onClick={() => { setReceiptDismissConfirmed(false); setReceiptDismissOpen(true) }}>Dismiss receipt</Button>
        </div>
        {recoveryCopyFeedback && <p role="status" className="break-words text-sm text-muted">{recoveryCopyFeedback}</p>}
        <p className="text-xs text-muted">Use only an institution-approved secure channel after confirming the recipient. Recovery does not change application identity, verification ownership, status, decision, or Student linkage.</p>
      </div>
    </Card>}

    <div className="grid gap-6 xl:grid-cols-[1.15fr_.85fr]">
      <Card title="Applicant information">
        <dl className="grid gap-4 sm:grid-cols-2">
          <InfoField label="Applicant name" value={application.applicantName} />
          <InfoField label="Application reference" value={application.applicationReference} mono />
          <InfoField label="Registration number" value={application.registrationNumber} />
          <InfoField label="Email" value={application.email} />
          <InfoField label="Phone" value={application.phone} />
          <InfoField label="Department" value={application.department} />
          <InfoField label="Academic session" value={application.academicSession} />
          {application.preferredHostelId && <InfoField label="Preferred Hostel ID" value={application.preferredHostelId} mono />}
        </dl>
      </Card>
      <Card title="Application status">
        <div className="flex flex-wrap items-center gap-3"><Badge tone={statusTone[application.status]}>{application.status}</Badge><Badge tone={application.identityVerificationState === 'verified' ? 'green' : application.identityVerificationState === 'corrected' ? 'amber' : 'slate'}>{`Identity: ${application.identityVerificationState}`}</Badge></div>
        <dl className="mt-5 grid gap-4">
          <InfoField label="Submitted" value={displayDate(application.submittedAt)} />
          {application.reviewedAt && <InfoField label="Reviewed" value={displayDate(application.reviewedAt)} />}
          {application.decidedAt && <InfoField label="Decision date" value={displayDate(application.decidedAt)} />}
          {application.reviewedBy && <InfoField label="Reviewer user ID" value={application.reviewedBy} mono />}
          {application.decidedBy && <InfoField label="Decision maker user ID" value={application.decidedBy} mono />}
          {application.studentId && <InfoField label="Linked Student ID" value={application.studentId} mono />}
          {application.rejectionReason && <div><dt className="text-xs font-bold uppercase tracking-wide text-muted">Applicant-visible rejection reason</dt><dd className="mt-1 whitespace-pre-wrap break-words text-sm">{application.rejectionReason}</dd></div>}
        </dl>
        {application.identityVerificationState === 'corrected' && application.status === 'Under Review' && <Alert tone="warning" title="Fresh verification required">A previous verification was corrected. Approval remains unavailable until an authorized reviewer records fresh verification.</Alert>}
      </Card>
    </div>

    <Card title="Identity verification">
      {application.identityVerificationState === 'verified' ? <div className="space-y-3">
        <Alert tone="success" title="Institutional verification recorded">This is reviewer-recorded evidence, not an automatic match. The backend verifies claim ownership again before any decision.</Alert>
        <dl className="grid gap-4 sm:grid-cols-2">
          {application.identityVerifiedBy && <InfoField label="Verified by user ID" value={application.identityVerifiedBy} mono />}
          {application.identityVerifiedAt && <InfoField label="Verified at" value={displayDate(application.identityVerifiedAt)} />}
          {application.identityVerificationDescription && <InfoField label="Evidence description" value={application.identityVerificationDescription} />}
        </dl>
      </div> : application.identityVerificationState === 'corrected' ? <Alert tone="warning" title="Verification corrected">The previous evidence remains in history. A fresh independent institutional check is required before approval.</Alert>
        : <p className="text-sm text-muted">No institutional identity verification is recorded. Matching contact or registration fields do not establish identity.</p>}
      {application.identityVerificationHistory.length > 0 && <div className="mt-5 border-t border-line pt-4"><h3 className="font-bold">Verification history</h3><ol className="mt-3 space-y-3">{application.identityVerificationHistory.map((event) => <li key={event._id ?? `${event.eventType}-${event.occurredAt}`} className="rounded-lg bg-canvas p-3 text-sm">
        <div className="flex flex-wrap justify-between gap-2"><strong>{event.eventType === 'verified' ? 'Verification recorded' : 'Verification corrected'}</strong><span className="text-muted">{formatCampusTimestamp(event.occurredAt)}</span></div>
        <p className="mt-1 whitespace-pre-wrap break-words">{event.evidenceDescription}</p>
        {event.correctionReason && <p className="mt-1"><span className="font-semibold">Correction reason:</span> {event.correctionReason}</p>}
        {event.actorId && <p className="mt-1 break-all text-xs text-muted">Actor user ID: {event.actorId}</p>}
        {event.previousVerifierId && <p className="mt-1 break-all text-xs text-muted">Previous verifier user ID: {event.previousVerifierId}</p>}
        {event.previousVerifiedAt && <p className="mt-1 text-xs text-muted">Previous verification time: {formatCampusTimestamp(event.previousVerifiedAt)}</p>}
      </li>)}</ol></div>}
    </Card>

    {application.reviewNotes.length > 0 && <Card title="Internal review notes"><p className="mb-4 text-sm text-muted">These notes are internal and are not visible to applicants.</p><ol className="space-y-3">{application.reviewNotes.map((reviewNote) => <li key={reviewNote._id ?? `${reviewNote.createdAt}-${reviewNote.text}`} className="rounded-lg bg-canvas p-3">
      <p className="whitespace-pre-wrap break-words text-sm">{reviewNote.text}</p><p className="mt-2 break-all text-xs text-muted">{formatCampusTimestamp(reviewNote.createdAt)}{reviewNote.authorId ? ` · Author user ID: ${reviewNote.authorId}` : ''}</p>
    </li>)}</ol></Card>}

    {adminCanManageCredentials && <Card title="Administrative access and verification controls">
      <div className="space-y-5">
        <section className="space-y-3" aria-labelledby="credential-recovery-heading">
          <div><h3 id="credential-recovery-heading" className="font-bold">Recover Applicant access</h3><p className="mt-1 text-sm text-muted">Admin-only credential replacement is available for this application regardless of lifecycle status. It requires fresh independent identity and application-match confirmation.</p></div>
          {!recoveryReceipt && <Button type="button" variant="secondary" disabled={mutationDisabled} onClick={openRecovery}>{pendingAction === 'recovery' ? 'Recovering access…' : 'Recover Applicant access'}</Button>}
        </section>
        <section className="space-y-3 border-t border-line pt-5" aria-labelledby="verification-correction-heading">
          <div><h3 id="verification-correction-heading" className="font-bold">Correct identity verification</h3><p className="mt-1 text-sm text-muted">This separate Admin action is available only when a current verified reservation exists on an Under Review or Rejected application.</p></div>
          {correctionAllowed && <Button type="button" variant="secondary" disabled={mutationDisabled} onClick={openCorrection}>{pendingAction === 'correction' ? 'Correcting verification…' : 'Correct identity verification'}</Button>}
          {application.status === 'Approved' && <Alert tone="info">Approved applications cannot be corrected through this operation. Separate institutional Student remediation is required; no bypass is available here.</Alert>}
          {!correctionAllowed && application.status !== 'Approved' && <p className="text-sm text-muted">Correction is unavailable because this application does not have an eligible current verified claim or its history limit has been reached.</p>}
          {application.status === 'Rejected' && correctionAllowed && <Alert tone="warning">Correction preserves the Rejected decision, its actor, date, reason, and Student linkage. The application will remain terminal.</Alert>}
        </section>
      </div>
    </Card>}

    {reviewerCanReview && !terminal && <Card title="Review actions">
      {application.status === 'Pending' && <div className="flex flex-wrap items-center justify-between gap-4"><p className="text-sm text-muted">Move this application to Under Review before adding notes or verifying identity.</p><Button disabled={mutationDisabled} onClick={() => void startReview()}>{pendingAction === 'start-review' ? 'Updating…' : 'Start review'}</Button></div>}
      {application.status === 'Under Review' && <div className="space-y-6">
        {canAddReviewNote(application) ? <form className="space-y-3 border-b border-line pb-5" onSubmit={addNote}>
          <div><h3 className="font-bold">Add internal note</h3><p className="mt-1 text-sm text-muted">Applicants cannot view these notes. Do not include passwords, access secrets, identity numbers, or unnecessary personal data.</p></div>
          <Field label="Internal review note" required error={noteError}>{(props) => <Textarea {...props} value={note} maxLength={1000} onChange={(event) => { setNote(event.target.value); setNoteError('') }} />}</Field>
          <Button type="submit" disabled={mutationDisabled || !note.trim()}>{pendingAction === 'note' ? 'Saving…' : 'Add note'}</Button>
        </form> : <Alert tone="warning">The internal review-note history limit has been reached.</Alert>}
        {canVerifyApplication(application) && <div className="flex flex-wrap items-center justify-between gap-4"><div><h3 className="font-bold">Verify institutional identity</h3><p className="mt-1 text-sm text-muted">Requires an independent institutional check. Do not upload documents or include sensitive identifiers.</p></div><Button variant="secondary" disabled={mutationDisabled} onClick={() => { setVerificationOpen(true); setVerificationError('') }}>Record verification</Button></div>}
        {application.identityVerificationState === 'verified' && <Alert tone="success">Verification is already recorded. It cannot be replaced through ordinary review.</Alert>}
          {reviewerCanDecide && <div className="border-t border-line pt-5">
          <h3 className="font-bold">Decision</h3>
          {decisionReady ? <p className="mt-1 text-sm text-muted">Current verified state is present. Final decision actions still require backend ownership and lifecycle checks.</p> : <p className="mt-1 text-sm text-muted">Approval is unavailable until current identity verification is valid. Rejection may proceed without verification.</p>}
          <div className="mt-3 flex flex-wrap gap-2"><Button disabled={!!pendingAction || !decisionReady} onClick={() => { setApprovalOpen(true); setApprovalError(''); setApprovalConfirmed(false); setApprovalMode(''); setSelectedStudentId('') }}>Approve application</Button><Button variant="danger" disabled={!!pendingAction || !rejectionAllowed} onClick={() => { setRejectionOpen(true); setRejectionError(''); setRejectionConfirmed(false) }}>Reject application</Button></div>
        </div>}
      </div>}
    </Card>}
    {terminal && <Alert tone="info" title="Terminal decision">This application is read-only. Its decision, verification history, and Student linkage are preserved; it cannot be reopened or edited here.</Alert>}
    {application.status === 'Under Review' && !decisionReady && canDecideApplications(user?.role) && <p className="text-xs text-muted">Office Staff may review and verify applications but cannot approve or reject them.</p>}

    <Dialog open={verificationOpen} onClose={() => { if (!pendingAction) setVerificationOpen(false) }} title="Record institutional identity verification" footer={<><Button variant="secondary" disabled={!!pendingAction} onClick={() => setVerificationOpen(false)}>Cancel</Button><Button disabled={mutationDisabled || !verificationConfirmed || !evidence.trim()} onClick={verifyIdentity}>{pendingAction === 'verification' ? 'Recording…' : 'Confirm verification'}</Button></>}>
      <div className="space-y-4">
        <Alert tone="warning" title="Reviewer responsibility">Confirm only after independently checking a trustworthy institutional record and confirming it belongs to this applicant. Frontend field comparisons do not establish identity.</Alert>
        <Field label="Non-sensitive evidence description" required hint="3 to 300 characters. Do not include names of documents, identity numbers, email addresses, or credentials unless needed; avoid sensitive values.">
          {(props) => <Textarea {...props} maxLength={300} value={evidence} onChange={(event) => { setEvidence(event.target.value); setVerificationError('') }} />}
        </Field>
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={verificationConfirmed} onChange={(event) => { setVerificationConfirmed(event.target.checked); setVerificationError('') }} className="mt-1 size-4 accent-emerald-700" /><span>I independently verified the applicant’s identity against a trustworthy institutional record.</span></label>
        {verificationError && <Alert tone="error">{verificationError}</Alert>}
      </div>
    </Dialog>

    <Dialog open={approvalOpen} onClose={() => { if (!pendingAction) setApprovalOpen(false) }} title="Approve application" footer={<><Button variant="secondary" disabled={!!pendingAction} onClick={() => setApprovalOpen(false)}>Cancel</Button><Button disabled={mutationDisabled || !approvalMode || (approvalMode === 'existing-student' && (!selectedStudentId || studentsLoading || !!studentsError)) || !approvalConfirmed} onClick={approve}>{pendingAction === 'approval' ? 'Approving…' : 'Confirm approval'}</Button></>}>
      <div className="space-y-4">
        <Alert tone="warning" title="Terminal onboarding decision">Approval creates a new Student record or links the explicitly selected existing Student. It does not create a User account, issue a registration code, or allocate a Room or Bed. The decision is terminal.</Alert>
        <fieldset className="space-y-3"><legend className="text-sm font-bold">Student onboarding mode</legend>
          <label className="flex items-start gap-3 text-sm"><input type="radio" name="approval-mode" checked={approvalMode === 'new-student'} onChange={() => { setApprovalMode('new-student'); setSelectedStudentId(''); setApprovalError('') }} className="mt-1 size-4 accent-emerald-700" /><span><strong>Create a new Student record</strong><span className="block text-muted">The backend will create and link the Student in its approval transaction.</span></span></label>
          <label className="flex items-start gap-3 text-sm"><input type="radio" name="approval-mode" checked={approvalMode === 'existing-student'} onChange={() => { setApprovalMode('existing-student'); setSelectedStudentId(''); setApprovalError('') }} className="mt-1 size-4 accent-emerald-700" /><span><strong>Link an existing Student</strong><span className="block text-muted">Select the canonical Student record explicitly. No name-based matching or fallback is performed.</span></span></label>
        </fieldset>
        {approvalMode === 'existing-student' && <div className="space-y-3">
          {studentsLoading ? <Spinner label="Loading eligible Students" /> : studentsError ? <Alert tone="error" title="Student records could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => { void refreshStudents().catch(() => {}) }}>Retry Student list</Button>}>{studentsError.message}</Alert> : studentsAvailable.length === 0 ? <EmptyState title="No eligible Students">All loaded Student records are archived or the collection is empty.</EmptyState> : <>
            <Field label="Existing Student record" required hint="Archived Student records are excluded. The server rechecks identity and ownership before linking.">
              {(props) => <Select {...props} value={selectedStudentId} onChange={(event) => { setSelectedStudentId(event.target.value); setApprovalError('') }}><option value="">Choose a Student</option>{studentsAvailable.map((student) => <option key={student._id} value={student._id}>{student.name} · {student.registrationNumber}</option>)}</Select>}
            </Field>
            {selectedStudent && <dl className="grid gap-3 rounded-lg bg-canvas p-3 sm:grid-cols-2">
              <InfoField label="Selected name" value={selectedStudent.name} /><InfoField label="Registration number" value={selectedStudent.registrationNumber} />
              <InfoField label="Email" value={selectedStudent.email} /><InfoField label="Phone" value={selectedStudent.phone} /><InfoField label="Department" value={selectedStudent.department} />
            </dl>}
            <p className="text-xs text-muted">Displayed fields are advisory context only. Canonical identity and ownership checks by the backend are authoritative.</p>
          </>}
        </div>}
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={approvalConfirmed} onChange={(event) => { setApprovalConfirmed(event.target.checked); setApprovalError('') }} className="mt-1 size-4 accent-emerald-700" /><span>I confirm this terminal approval and the selected Student onboarding mode. I understand user-account registration, registration-code issuance, and housing assignment are separate.</span></label>
        {approvalError && <Alert tone="error">{approvalError}</Alert>}
      </div>
    </Dialog>

    <Dialog open={rejectionOpen} onClose={() => { if (!pendingAction) setRejectionOpen(false) }} title="Reject application" footer={<><Button variant="secondary" disabled={!!pendingAction} onClick={() => setRejectionOpen(false)}>Cancel</Button><Button variant="danger" disabled={mutationDisabled || !rejectionReason.trim() || !rejectionConfirmed} onClick={reject}>{pendingAction === 'rejection' ? 'Rejecting…' : 'Confirm rejection'}</Button></>}>
      <div className="space-y-4">
        <Alert tone="warning" title="Applicant-visible terminal decision">The reason is returned to the applicant. Rejection does not delete the application or automatically release any verified identity reservation.</Alert>
        <Field label="Rejection reason" required hint="1 to 1000 characters. This reason will be visible to the applicant.">
          {(props) => <Textarea {...props} maxLength={1000} value={rejectionReason} onChange={(event) => { setRejectionReason(event.target.value); setRejectionError('') }} />}
        </Field>
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={rejectionConfirmed} onChange={(event) => { setRejectionConfirmed(event.target.checked); setRejectionError('') }} className="mt-1 size-4 accent-red-700" /><span>I confirm the reason is appropriate for the applicant and understand rejection is terminal.</span></label>
        {rejectionError && <Alert tone="error">{rejectionError}</Alert>}
      </div>
    </Dialog>

    <Dialog open={recoveryOpen} onClose={closeRecoveryDialog} title="Recover Applicant access" wide footer={<><Button type="button" variant="secondary" disabled={!!pendingAction} onClick={closeRecovery}>Cancel</Button><Button type="button" disabled={mutationDisabled} onClick={() => void recoverAccess()}>{pendingAction === 'recovery' ? 'Recovering access…' : 'Confirm credential replacement'}</Button></>}>
      <div className="space-y-4">
        <Alert tone="warning" title="Fresh independent checks are required">Do not use a previously known access secret as proof. Recovery is available for terminal applications too. After a confirmed replacement the old secret is invalid. If the outcome is uncertain, do not assume either secret is valid; independently verify the claimant before a fresh attempt.</Alert>
        <Field label="Non-sensitive evidence description" required hint="3 to 300 characters. Do not include emails, long numeric identifiers, access secrets, credential hashes, or sensitive documents.">
          {(props) => <Textarea {...props} maxLength={300} value={recoveryEvidence} onChange={(event) => { setRecoveryEvidence(event.target.value); setRecoveryError('') }} />}
        </Field>
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={recoveryIdentityConfirmed} onChange={(event) => { setRecoveryIdentityConfirmed(event.target.checked); setRecoveryError('') }} className="mt-1 size-4 accent-emerald-700" /><span>I independently verified the claimant’s identity using a trustworthy institutional source.</span></label>
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={recoveryMatchConfirmed} onChange={(event) => { setRecoveryMatchConfirmed(event.target.checked); setRecoveryError('') }} className="mt-1 size-4 accent-emerald-700" /><span>I independently confirmed that this claimant matches this specific application. Matching name, email, or registration fields alone is not sufficient.</span></label>
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={recoveryFinalConfirmed} onChange={(event) => { setRecoveryFinalConfirmed(event.target.checked); setRecoveryError('') }} className="mt-1 size-4 accent-emerald-700" /><span>I confirm replacement of the Applicant credential. Recovery does not change identity, verification ownership, application decision, or Student linkage.</span></label>
        {recoveryError && <Alert tone="error">{recoveryError}</Alert>}
      </div>
    </Dialog>

    <Dialog open={correctionOpen} onClose={closeCorrectionDialog} title="Correct identity verification" wide footer={<><Button type="button" variant="secondary" disabled={!!pendingAction} onClick={closeCorrection}>Cancel</Button><Button type="button" disabled={mutationDisabled} onClick={() => void correctVerification()}>{pendingAction === 'correction' ? 'Recording correction…' : 'Confirm verification correction'}</Button></>}>
      <div className="space-y-4">
        <Alert tone="warning" title="This action corrects an erroneous verification">It releases only this application’s erroneous verified reservation under backend policy. It does not verify or transfer ownership to another application, edit applicant identity, or modify Student accounts, housing, or credentials. Under Review applications require a new independent verification before approval. A Rejected decision remains terminal and unchanged.</Alert>
        <Field label="Correction reason" required hint="3 to 500 characters. Explain why the previous verification was erroneous without including sensitive identifiers or credentials.">
          {(props) => <Textarea {...props} maxLength={500} value={correctionReason} onChange={(event) => { setCorrectionReason(event.target.value); setCorrectionError('') }} />}
        </Field>
        <Field label="Fresh evidence description" required hint="3 to 300 characters. Record the fresh institutional evidence supporting this correction; do not upload documents or include sensitive values.">
          {(props) => <Textarea {...props} maxLength={300} value={freshEvidence} onChange={(event) => { setFreshEvidence(event.target.value); setCorrectionError('') }} />}
        </Field>
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={correctionConfirmed} onChange={(event) => { setCorrectionConfirmed(event.target.checked); setCorrectionError('') }} className="mt-1 size-4 accent-emerald-700" /><span>I confirm that the previous verification was erroneous and that the separate fresh evidence description records a new independent institutional check.</span></label>
        {correctionError && <Alert tone="error">{correctionError}</Alert>}
      </div>
    </Dialog>

    <Dialog open={receiptDismissOpen} onClose={() => { setReceiptDismissOpen(false); setReceiptDismissConfirmed(false) }} title="Clear one-time recovery receipt" footer={<><Button type="button" variant="secondary" onClick={() => { setReceiptDismissOpen(false); setReceiptDismissConfirmed(false) }}>Keep receipt</Button><Button type="button" variant="danger" disabled={!receiptDismissConfirmed} onClick={dismissRecoveryReceipt}>Clear one-time receipt</Button></>}>
      <div className="space-y-4">
        <Alert tone="warning" title="This secret cannot be retrieved again">Clearing the receipt removes the secret from this page. The application service does not display it again automatically; another recovery requires fresh independent claimant verification.</Alert>
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={receiptDismissConfirmed} onChange={(event) => setReceiptDismissConfirmed(event.target.checked)} className="mt-1 size-4 accent-red-700" /><span>I have securely communicated or deliberately chosen to discard this one-time secret.</span></label>
      </div>
    </Dialog>
  </div>
}
