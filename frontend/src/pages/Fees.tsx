import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { academicSessionsApi, feeLiabilitiesApi, feeReceiptsApi, feeSettlementsApi, feeStructuresApi, type AcademicSession, type FeeLiability, type FeePage, type FeeReceipt, type FeeStructure, type FeeStructureInput, type Student } from '../lib/api'
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Select, Spinner, Table, Td, Th, Textarea } from '../components/ui'
import { useAuth } from '../lib/auth-context'
import { useStudents } from '../lib/students-context'
import { fmtDate } from '../lib/sample'
import { amountPaisaToInput, canAssessFees, canRecordFeeSettlements, canReverseFeeSettlements, canViewFees, createSettlementIntentStore, feeSessionLabel, formatPaisa, isValidFeeDateOnly, parsePkrAmountToPaisa } from '../lib/fees'

const FEE_CATEGORIES = ['Hostel Accommodation Fee', 'Admission Fee', 'Security Deposit', 'Utility Fee', 'Other'] as const
const METHODS = ['Cash', 'Bank Transfer', 'Bank Deposit'] as const
const LIMIT = 25
const emptyStructure: FeeStructureInput = { name: '', category: 'Hostel Accommodation Fee', description: '', amount: '', dueDate: '', isActive: true }
const emptySettlement = { amount: '', method: 'Cash' as FeeReceipt['method'], bankReference: '' }

function PageControls({ page, limit, total, loading, onPage }: { page: number; limit: number; total: number; loading: boolean; onPage: (page: number) => void }) {
  if (total <= limit) return null
  return <div className="flex items-center justify-between border-t border-line p-4 text-sm"><Button size="sm" variant="secondary" disabled={loading || page <= 1} onClick={() => onPage(page - 1)}>Previous</Button><span>Page {page} · {total} records</span><Button size="sm" variant="secondary" disabled={loading || page * limit >= total} onClick={() => onPage(page + 1)}>Next</Button></div>
}

export default function Fees() {
  const { user } = useAuth()
  const { students, loading: studentsLoading, error: studentsError, reload: reloadStudents } = useStudents()
  const admin = user?.role === 'admin'
  const studentView = user?.role === 'student'
  const canRecord = canRecordFeeSettlements(user?.role)
  const [sessions, setSessions] = useState<AcademicSession[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(true)
  const [sessionsError, setSessionsError] = useState('')
  const [activeSession, setActiveSession] = useState<AcademicSession | null>(null)
  const [structureSessionFilter, setStructureSessionFilter] = useState('')
  const [liabilitySessionFilter, setLiabilitySessionFilter] = useState('')
  const [liabilityStudentFilter, setLiabilityStudentFilter] = useState('')
  const [structurePageNumber, setStructurePageNumber] = useState(1)
  const [liabilityPageNumber, setLiabilityPageNumber] = useState(1)
  const [receiptPageNumber, setReceiptPageNumber] = useState(1)
  const [structures, setStructures] = useState<FeePage<FeeStructure> | null>(null)
  const [assessmentStructures, setAssessmentStructures] = useState<FeePage<FeeStructure> | null>(null)
  const [liabilities, setLiabilities] = useState<FeePage<FeeLiability> | null>(null)
  const [receipts, setReceipts] = useState<FeePage<FeeReceipt> | null>(null)
  const [loadingStructures, setLoadingStructures] = useState(false)
  const [loadingAssessmentStructures, setLoadingAssessmentStructures] = useState(false)
  const [loadingLiabilities, setLoadingLiabilities] = useState(true)
  const [loadingReceipts, setLoadingReceipts] = useState(true)
  const [structuresError, setStructuresError] = useState('')
  const [assessmentStructuresError, setAssessmentStructuresError] = useState('')
  const [liabilitiesError, setLiabilitiesError] = useState('')
  const [receiptsError, setReceiptsError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [structureDialog, setStructureDialog] = useState(false)
  const [editingStructure, setEditingStructure] = useState<FeeStructure | null>(null)
  const [structureForm, setStructureForm] = useState<FeeStructureInput>(emptyStructure)
  const [structureFormError, setStructureFormError] = useState('')
  const [assessing, setAssessing] = useState(false)
  const [assessmentStudentId, setAssessmentStudentId] = useState('')
  const [assessmentStructureId, setAssessmentStructureId] = useState('')
  const [settlementLiability, setSettlementLiability] = useState<FeeLiability | null>(null)
  const [settlementForm, setSettlementForm] = useState(emptySettlement)
  const [settlementError, setSettlementError] = useState('')
  const [selectedReceipt, setSelectedReceipt] = useState<FeeReceipt | null>(null)
  const [receiptLoading, setReceiptLoading] = useState(false)
  const [reversalReason, setReversalReason] = useState('')
  const [reversalError, setReversalError] = useState('')
  const intentStore = useRef(createSettlementIntentStore())

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true); setSessionsError('')
    try {
      if (admin) {
        const result = await academicSessionsApi.list()
        setSessions(result)
        setActiveSession(result.find((session) => session.status === 'Active') ?? null)
      } else {
        try {
          const current = await academicSessionsApi.current()
          setSessions([current]); setActiveSession(current)
        } catch (currentError) {
          if (currentError instanceof Error && 'status' in currentError && currentError.status === 404) { setSessions([]); setActiveSession(null) }
          else throw currentError
        }
      }
    } catch (loadError) { setSessionsError(loadError instanceof Error ? loadError.message : 'Academic sessions could not be loaded.') }
    finally { setSessionsLoading(false) }
  }, [admin])

  const loadStructures = useCallback(async () => {
    if (!admin) return
    setLoadingStructures(true); setStructuresError('')
    try { setStructures(await feeStructuresApi.list({ page: structurePageNumber, limit: LIMIT, ...(structureSessionFilter ? { academicSessionId: structureSessionFilter } : {}) })) }
    catch (loadError) { setStructures(null); setStructuresError(loadError instanceof Error ? loadError.message : 'Fee structures could not be loaded.') }
    finally { setLoadingStructures(false) }
  }, [admin, structurePageNumber, structureSessionFilter])

  const loadAssessmentStructures = useCallback(async () => {
    if (!admin || !activeSession) { setAssessmentStructures(null); return }
    setLoadingAssessmentStructures(true); setAssessmentStructuresError('')
    try { setAssessmentStructures(await feeStructuresApi.list({ page: 1, limit: 100, academicSessionId: activeSession._id, isActive: true })) }
    catch (loadError) { setAssessmentStructures(null); setAssessmentStructuresError(loadError instanceof Error ? loadError.message : 'Current-session fee structures could not be loaded.') }
    finally { setLoadingAssessmentStructures(false) }
  }, [admin, activeSession])

  const loadLiabilities = useCallback(async () => {
    if (!canViewFees(user?.role)) return
    setLoadingLiabilities(true); setLiabilitiesError('')
    try {
      const query = { page: liabilityPageNumber, limit: LIMIT, ...(!studentView && liabilitySessionFilter ? { academicSessionId: liabilitySessionFilter } : {}), ...(admin && liabilityStudentFilter ? { studentId: liabilityStudentFilter } : {}) }
      setLiabilities(studentView ? await feeLiabilitiesApi.listMine({ page: liabilityPageNumber, limit: LIMIT }) : await feeLiabilitiesApi.list(query))
    } catch (loadError) { setLiabilities(null); setLiabilitiesError(loadError instanceof Error ? loadError.message : 'Fee liabilities could not be loaded.') }
    finally { setLoadingLiabilities(false) }
  }, [admin, liabilityPageNumber, liabilitySessionFilter, liabilityStudentFilter, studentView, user?.role])

  const loadReceipts = useCallback(async () => {
    if (!canViewFees(user?.role)) return
    setLoadingReceipts(true); setReceiptsError('')
    try { setReceipts(studentView ? await feeReceiptsApi.listMine({ page: receiptPageNumber, limit: LIMIT }) : await feeReceiptsApi.list({ page: receiptPageNumber, limit: LIMIT })) }
    catch (loadError) { setReceipts(null); setReceiptsError(loadError instanceof Error ? loadError.message : 'Fee receipts could not be loaded.') }
    finally { setLoadingReceipts(false) }
  }, [receiptPageNumber, studentView, user?.role])

  useEffect(() => { if (canViewFees(user?.role)) void loadSessions() }, [loadSessions, user?.role])
  useEffect(() => { if (admin) void loadStructures() }, [admin, loadStructures])
  useEffect(() => { if (admin) void loadAssessmentStructures() }, [admin, loadAssessmentStructures])
  useEffect(() => { if (canViewFees(user?.role)) void loadLiabilities() }, [loadLiabilities, user?.role])
  useEffect(() => { if (canViewFees(user?.role)) void loadReceipts() }, [loadReceipts, user?.role])

  const refreshFinancialData = async () => { await Promise.allSettled([loadLiabilities(), loadReceipts(), loadStructures(), loadAssessmentStructures()]) }
  const studentById = useMemo(() => new Map(students.map((student) => [student._id, student])), [students])
  const structureRows = structures?.data ?? []
  const liabilityRows = liabilities?.data ?? []
  const receiptRows = receipts?.data ?? []
  const assessableStructures = assessmentStructures?.data ?? []
  const eligibleStudents = students.filter((student) => !student.isArchived)

  if (!canViewFees(user?.role)) return <Alert tone="error" title="Access denied">Fee information is available only to Admin, Office Staff and Students.</Alert>

  const openCreateStructure = () => { setEditingStructure(null); setStructureForm(emptyStructure); setStructureFormError(''); setStructureDialog(true) }
  const openEditStructure = (structure: FeeStructure) => {
    setEditingStructure(structure)
    setStructureForm({ name: structure.name, category: structure.category, description: structure.description, amount: amountPaisaToInput(structure.amountPaisa), dueDate: structure.dueDate.slice(0, 10), isActive: structure.isActive })
    setStructureFormError(''); setStructureDialog(true)
  }
  const saveStructure = async (event: FormEvent) => {
    event.preventDefault()
    if (!structureForm.name.trim() || structureForm.name.length > 120 || !isValidFeeDateOnly(structureForm.dueDate) || parsePkrAmountToPaisa(structureForm.amount) === null) {
      setStructureFormError('Enter a name, valid due date, and positive PKR amount with at most two decimal places.'); return
    }
    if (!editingStructure && !structureSessionFilter) { setStructureFormError('Select an academic session before creating a structure.'); return }
    setBusy(true); setStructureFormError(''); setError(''); setFeedback('')
    try {
      const payload = { ...structureForm, description: structureForm.description ?? '' }
      if (editingStructure) await feeStructuresApi.update(editingStructure._id, payload)
      else await feeStructuresApi.create(structureSessionFilter, payload)
      setStructureDialog(false); setFeedback(editingStructure ? 'Fee structure updated.' : 'Fee structure created.')
      await Promise.all([loadStructures(), loadAssessmentStructures()])
    } catch (saveError) { setStructureFormError(saveError instanceof Error ? saveError.message : 'Fee structure could not be saved. Refresh before retrying.') }
    finally { setBusy(false) }
  }
  const deactivateStructure = async (structure: FeeStructure) => {
    if (!structure.isActive || busy || !window.confirm(`Deactivate ${structure.name}? Existing assessed liabilities and payments will be preserved.`)) return
    setBusy(true); setError(''); setFeedback('')
    try { await feeStructuresApi.update(structure._id, { isActive: false }); setFeedback('Fee structure deactivated. Existing liabilities remain unchanged.'); await Promise.all([loadStructures(), loadAssessmentStructures()]) }
    catch (deactivateError) { setError(deactivateError instanceof Error ? deactivateError.message : 'Fee structure could not be deactivated.'); await Promise.all([loadStructures(), loadAssessmentStructures()]) }
    finally { setBusy(false) }
  }
  const assess = async (event: FormEvent) => {
    event.preventDefault()
    if (!canAssessFees(user?.role) || !activeSession || !assessmentStudentId || !assessmentStructureId || busy) return
    setBusy(true); setError(''); setFeedback('')
    try { await feeLiabilitiesApi.assess(assessmentStudentId, assessmentStructureId); setAssessing(false); setAssessmentStudentId(''); setAssessmentStructureId(''); setFeedback('Fee liability assessed. The backend verified Student account and session eligibility.'); await loadLiabilities() }
    catch (assessmentError) { setError(assessmentError instanceof Error ? assessmentError.message : 'Assessment was not confirmed. Refresh the liability list before retrying.'); await loadLiabilities() }
    finally { setBusy(false) }
  }
  const openSettlement = (liability: FeeLiability) => {
    if (!canRecord || liability.outstandingAmountPaisa <= 0) return
    setSettlementLiability(liability); setSettlementForm({ ...emptySettlement, amount: amountPaisaToInput(liability.outstandingAmountPaisa) }); setSettlementError('')
  }
  const recordSettlement = async (event: FormEvent) => {
    event.preventDefault()
    if (!settlementLiability || !canRecord || busy) return
    const amountPaisa = parsePkrAmountToPaisa(settlementForm.amount)
    if (amountPaisa === null) { setSettlementError('Enter a positive PKR amount with at most two decimal places.'); return }
    if (amountPaisa > settlementLiability.outstandingAmountPaisa) { setSettlementError(`Amount exceeds the current outstanding balance of ${formatPaisa(settlementLiability.outstandingAmountPaisa)}.`); return }
    if (settlementForm.method !== 'Cash' && !settlementForm.bankReference.trim()) { setSettlementError('A bank reference is required for bank payments.'); return }
    setBusy(true); setSettlementError(''); setError('')
    const input = { liabilityId: settlementLiability._id, amount: settlementForm.amount.trim(), method: settlementForm.method, ...(settlementForm.method !== 'Cash' ? { bankReference: settlementForm.bankReference } : {}) }
    const key = intentStore.current.keyFor(input)
    try {
      const receipt = await feeSettlementsApi.record(settlementLiability._id, { amount: input.amount, method: input.method, ...(input.bankReference ? { bankReference: input.bankReference } : {}) }, key)
      intentStore.current.reset(); setSettlementLiability(null); setFeedback(`Settlement ${receipt.transactionId} recorded.`); await refreshFinancialData()
    } catch (settlementError) {
      setSettlementError(settlementError instanceof Error ? settlementError.message : 'Settlement outcome could not be confirmed. Retry with this unchanged payment to reuse its idempotency key.')
      await loadLiabilities()
    } finally { setBusy(false) }
  }
  const viewReceipt = async (receipt: FeeReceipt) => {
    setSelectedReceipt(receipt); setReceiptLoading(true); setError('')
    try { setSelectedReceipt(await feeReceiptsApi.get(receipt.transactionId)) }
    catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Receipt could not be loaded.') }
    finally { setReceiptLoading(false) }
  }
  const reverseReceipt = async (event: FormEvent) => {
    event.preventDefault()
    if (!selectedReceipt || !canReverseFeeSettlements(user?.role) || selectedReceipt.status !== 'Paid' || !reversalReason.trim() || busy) return
    if (!window.confirm(`Reverse settlement ${selectedReceipt.transactionId} as an accounting correction? This does not issue a refund.`)) return
    setBusy(true); setReversalError(''); setError('')
    try {
      const updated = await feeSettlementsApi.reverse(selectedReceipt.transactionId, reversalReason)
      setSelectedReceipt(updated); setReversalReason(''); setFeedback('Settlement reversed as an accounting correction; no refund was issued.'); await refreshFinancialData()
    } catch (reverseError) { setReversalError(reverseError instanceof Error ? reverseError.message : 'Reversal was not confirmed. Refresh the receipt and balance before retrying.'); await refreshFinancialData() }
    finally { setBusy(false) }
  }

  const sessionList = sessions.map((session) => <option key={session._id} value={session._id}>{session.name}{session.status === 'Active' ? ' · Active' : session.status === 'Closed' ? ' · Closed' : ' · Draft'}</option>)
  return <div className="space-y-6">
    <PageHeader title={studentView ? 'My Fees' : 'Fee Management'} description={studentView ? 'Your assessed liabilities, balances and managed settlement receipts.' : 'Manage assessed fee liabilities and PKR settlements. Legacy Payments remain in the separate Payments module.'} actions={<Button variant="secondary" onClick={() => { void loadSessions(); void loadLiabilities(); void loadReceipts(); if (admin) { void loadStructures(); void loadAssessmentStructures() } }} disabled={loadingLiabilities || loadingReceipts}>Refresh</Button>} />
    {error && <Alert tone="error" onClose={() => setError('')}>{error}</Alert>}
    {feedback && <Alert tone="success" onClose={() => setFeedback('')}>{feedback}</Alert>}
    {sessionsError && <Alert tone="warning" title="Session labels unavailable" action={<Button size="sm" variant="secondary" onClick={() => void loadSessions()}>Retry</Button>}>{sessionsError} Existing liabilities and settlements remain available; the UI will not infer historical session names.</Alert>}
    {!studentView && activeSession && <div className="rounded-xl border border-line bg-white p-4 text-sm"><span className="font-semibold">Current Active session: </span>{activeSession.name}</div>}
    {studentView && <Alert tone="info" title="Managed fee ledger">These assessed liabilities and receipts are separate from legacy payment history. View legacy records in <a className="font-semibold underline" href="#/payments">My Payments</a>.</Alert>}

    {admin && <Card title="Fee structures" action={<Button icon="plus" onClick={openCreateStructure} disabled={sessionsLoading || sessions.length === 0}>Create structure</Button>}>
      <div className="mb-4 flex flex-wrap items-end gap-3"><Field label="Structure session">{(props) => <Select {...props} value={structureSessionFilter} onChange={(event) => { setStructureSessionFilter(event.target.value); setStructurePageNumber(1) }}><option value="">All sessions</option>{sessionList}</Select>}</Field><span className="pb-2 text-xs text-muted">Assessments are allowed only for active structures in the current Active session.</span></div>
      {sessionsLoading ? <Spinner label="Loading academic sessions" /> : !sessions.length ? <Alert tone="warning">No academic sessions are available for fee structures.</Alert>
        : loadingStructures ? <Spinner label="Loading fee structures" /> : structuresError ? <Alert tone="error" title="Fee structures could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadStructures()}>Retry</Button>}>{structuresError}</Alert>
          : !structureRows.length ? <EmptyState icon="card" title="No fee structures">Create a session-specific structure to assess liabilities explicitly.</EmptyState>
            : <><Table label="Fee structures"><thead><tr><Th>Name</Th><Th>Session</Th><Th>Category</Th><Th>Amount</Th><Th>Due date</Th><Th>Status</Th><Th>Actions</Th></tr></thead><tbody>{structureRows.map((structure) => <tr key={structure._id}><Td className="font-semibold">{structure.name}<span className="block text-xs text-muted">{structure.description}</span></Td><Td>{feeSessionLabel(structure.academicSessionId, sessions)}</Td><Td>{structure.category}</Td><Td>{formatPaisa(structure.amountPaisa)}</Td><Td>{fmtDate(structure.dueDate.slice(0, 10))}</Td><Td><Badge tone={structure.isActive ? 'green' : 'slate'}>{structure.isActive ? 'Active' : 'Inactive'}</Badge></Td><Td><div className="flex gap-2"><Button size="sm" variant="secondary" disabled={busy} onClick={() => openEditStructure(structure)}>Edit</Button>{structure.isActive && <Button size="sm" variant="danger" disabled={busy} onClick={() => void deactivateStructure(structure)}>Deactivate</Button>}</div></Td></tr>)}</tbody></Table><PageControls page={structurePageNumber} limit={LIMIT} total={structures?.total ?? 0} loading={loadingStructures} onPage={setStructurePageNumber} /></>}
    </Card>}

    {(admin || user?.role === 'office_staff') && <Card title="Fee liabilities">
      <div className="mb-4 flex flex-wrap items-end gap-3"><Field label="Academic session">{(props) => <Select {...props} value={liabilitySessionFilter} onChange={(event) => { setLiabilitySessionFilter(event.target.value); setLiabilityPageNumber(1) }}><option value="">All available sessions</option>{sessionList}</Select>}</Field>{admin && <Field label="Student">{(props) => <Select {...props} value={liabilityStudentFilter} onChange={(event) => { setLiabilityStudentFilter(event.target.value); setLiabilityPageNumber(1) }}><option value="">All Students</option>{students.filter((student) => !student.isArchived).map((student) => <option key={student._id} value={student._id}>{student.name} ({student.registrationNumber})</option>)}</Select>}</Field>}{studentsError && <Button size="sm" variant="secondary" onClick={reloadStudents}>Retry Student list</Button>}</div>
      {loadingLiabilities ? <Spinner label="Loading fee liabilities" /> : liabilitiesError ? <Alert tone="error" title="Liabilities could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadLiabilities()}>Retry</Button>}>{liabilitiesError}</Alert>
        : !liabilityRows.length ? <EmptyState icon="card" title="No fee liabilities">No assessed fees match these filters.</EmptyState>
          : <><Table label="Fee liabilities"><thead><tr>{!studentView && <Th>Student</Th>}<Th>Session</Th><Th>Fee</Th><Th>Due date</Th><Th>Assessed</Th><Th>Settled</Th><Th>Outstanding</Th><Th>Overdue</Th>{canRecord && <Th>Action</Th>}</tr></thead><tbody>{liabilityRows.map((liability) => { const student = studentById.get(liability.studentId); return <tr key={liability._id}>{!studentView && <Td>{student ? <>{student.name}<span className="block text-xs text-muted">{student.registrationNumber}</span></> : 'Student record unavailable'}</Td>}<Td>{feeSessionLabel(liability.academicSessionId, sessions)}</Td><Td>{liability.description}<span className="block text-xs text-muted">{liability.category}</span></Td><Td className="whitespace-nowrap">{fmtDate(liability.dueDate.slice(0, 10))}</Td><Td>{formatPaisa(liability.assessedAmountPaisa)}</Td><Td>{formatPaisa(liability.settledAmountPaisa)}</Td><Td className="font-semibold">{formatPaisa(liability.outstandingAmountPaisa)}</Td><Td>{liability.overdueAmountPaisa > 0 ? <Badge tone="red">{formatPaisa(liability.overdueAmountPaisa)}</Badge> : formatPaisa(0)}</Td>{canRecord && <Td><Button size="sm" disabled={busy || liability.outstandingAmountPaisa === 0} onClick={() => openSettlement(liability)}>Record payment</Button></Td>}</tr> })}</tbody></Table><PageControls page={liabilityPageNumber} limit={LIMIT} total={liabilities?.total ?? 0} loading={loadingLiabilities} onPage={setLiabilityPageNumber} /></>}
    </Card>}

    {admin && <Card title="Assess a fee">
      {!activeSession && !sessionsLoading && <Alert tone="warning">No Active academic session is configured. New assessments are unavailable, but existing liabilities can still be settled.</Alert>}
      {assessmentStructuresError && <Alert tone="error" title="Assessable structures could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadAssessmentStructures()}>Retry</Button>}>{assessmentStructuresError}</Alert>}
      {loadingAssessmentStructures && activeSession && <Spinner label="Loading active-session fee structures" />}
      <Button disabled={!activeSession || sessionsLoading || loadingAssessmentStructures || !!assessmentStructuresError || assessableStructures.length === 0} onClick={() => setAssessing(true)}>Assess fee for a Student</Button>
    </Card>}

    <Card title={studentView ? 'My managed-fee receipts' : 'Settlement receipts'} pad={false}>
      {loadingReceipts ? <div className="p-5"><Spinner label="Loading settlement receipts" /></div> : receiptsError ? <div className="p-5"><Alert tone="error" title="Receipts could not be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadReceipts()}>Retry</Button>}>{receiptsError}</Alert></div>
        : !receiptRows.length ? <EmptyState icon="card" title="No managed-fee receipts">Settlements for assessed fee liabilities appear here. Legacy payments are shown separately.</EmptyState>
          : <><Table label="Fee settlement receipts"><thead><tr><Th>Transaction</Th>{!studentView && <Th>Student</Th>}<Th>Fee</Th><Th>Session</Th><Th>Date</Th><Th>Amount</Th><Th>Method</Th><Th>Status</Th><Th>Receipt</Th></tr></thead><tbody>{receiptRows.map((receipt) => <tr key={receipt.transactionId}><Td className="font-mono text-xs">{receipt.transactionId}</Td>{!studentView && <Td>{receipt.student.name}<span className="block text-xs text-muted">{receipt.student.registrationNumber}</span></Td>}<Td>{receipt.fee.description}</Td><Td>{receipt.academicSession.name}</Td><Td>{fmtDate(receipt.date)}</Td><Td>{formatPaisa(receipt.amountPaisa)}</Td><Td>{receipt.method}</Td><Td><Badge tone={receipt.status === 'Paid' ? 'green' : 'red'}>{receipt.status}</Badge></Td><Td><Button size="sm" variant="secondary" onClick={() => void viewReceipt(receipt)}>View</Button></Td></tr>)}</tbody></Table><PageControls page={receiptPageNumber} limit={LIMIT} total={receipts?.total ?? 0} loading={loadingReceipts} onPage={setReceiptPageNumber} /></>}
    </Card>

    {admin && <Card title="Legacy payment records"><p className="text-sm text-muted">Legacy payments are not included in fee-liability balances or settlement totals. Use the existing Payments page to review or manage those records.</p><a className="mt-2 inline-block text-sm font-semibold text-brand-700 underline" href="#/payments">Open Payments</a></Card>}

    <Dialog open={structureDialog} onClose={() => { if (!busy) setStructureDialog(false) }} title={editingStructure ? 'Edit fee structure' : 'Create fee structure'} footer={<><Button variant="secondary" disabled={busy} onClick={() => setStructureDialog(false)}>Cancel</Button><Button type="submit" form="fee-structure-form" disabled={busy || (!editingStructure && !structureSessionFilter)}>{busy ? 'Saving…' : 'Save structure'}</Button></>}>
      <form id="fee-structure-form" onSubmit={saveStructure} className="space-y-4">
        {!editingStructure && <Field label="Academic session" required>{(props) => <Select {...props} value={structureSessionFilter} onChange={(event) => setStructureSessionFilter(event.target.value)}><option value="">Select a session</option>{sessionList}</Select>}</Field>}
        <Field label="Name" required>{(props) => <Input {...props} maxLength={120} value={structureForm.name} onChange={(event) => setStructureForm((form) => ({ ...form, name: event.target.value }))} />}</Field>
        <Field label="Category" required>{(props) => <Select {...props} value={structureForm.category} onChange={(event) => setStructureForm((form) => ({ ...form, category: event.target.value as FeeStructureInput['category'] }))}>{FEE_CATEGORIES.map((category) => <option key={category}>{category}</option>)}</Select>}</Field>
        <Field label="Description" hint="Optional. Plain text, up to 500 characters.">{(props) => <Textarea {...props} maxLength={500} value={structureForm.description} onChange={(event) => setStructureForm((form) => ({ ...form, description: event.target.value }))} />}</Field>
        <Field label="Amount (PKR)" required hint="Enter rupees with at most two paisa digits.">{(props) => <Input {...props} inputMode="decimal" value={structureForm.amount} onChange={(event) => setStructureForm((form) => ({ ...form, amount: event.target.value }))} />}</Field>
        <Field label="Due date" required>{(props) => <Input {...props} type="date" value={structureForm.dueDate} onChange={(event) => setStructureForm((form) => ({ ...form, dueDate: event.target.value }))} />}</Field>
        {editingStructure && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!structureForm.isActive} onChange={(event) => setStructureForm((form) => ({ ...form, isActive: event.target.checked }))} />Structure active</label>}
        {structureFormError && <Alert tone="error">{structureFormError}</Alert>}
      </form>
    </Dialog>

    <Dialog open={assessing} onClose={() => { if (!busy) setAssessing(false) }} title="Assess fee liability" footer={<><Button variant="secondary" disabled={busy} onClick={() => setAssessing(false)}>Cancel</Button><Button type="submit" form="assess-fee-form" disabled={busy || studentsLoading || !assessmentStudentId || !assessmentStructureId}>{busy ? 'Assessing…' : 'Assess fee'}</Button></>}>
      <form id="assess-fee-form" onSubmit={assess} className="space-y-4">
        <Alert tone="info">The selected fee must be active in the current session. The server verifies that the Student is non-archived and has a linked account before assessing.</Alert>
        {studentsLoading && <Spinner label="Loading Students" />}{studentsError && <Alert tone="error" action={<Button size="sm" onClick={reloadStudents}>Retry</Button>}>{studentsError.message}</Alert>}
        <Field label="Student" required>{(props) => <Select {...props} value={assessmentStudentId} disabled={studentsLoading || !!studentsError} onChange={(event) => setAssessmentStudentId(event.target.value)}><option value="">Select Student</option>{eligibleStudents.map((student) => <option key={student._id} value={student._id}>{student.name} ({student.registrationNumber})</option>)}</Select>}</Field>
        <Field label="Current-session fee" required>{(props) => <Select {...props} value={assessmentStructureId} onChange={(event) => setAssessmentStructureId(event.target.value)}><option value="">Select fee</option>{assessableStructures.map((structure) => <option key={structure._id} value={structure._id}>{structure.name} · {formatPaisa(structure.amountPaisa)}</option>)}</Select>}</Field>
      </form>
    </Dialog>

    <Dialog open={!!settlementLiability} onClose={() => { if (!busy) setSettlementLiability(null) }} title="Record fee settlement" footer={<><Button variant="secondary" disabled={busy} onClick={() => setSettlementLiability(null)}>Cancel</Button><Button type="submit" form="fee-settlement-form" disabled={busy}>{busy ? 'Recording…' : 'Record settlement'}</Button></>}>
      {settlementLiability && <form id="fee-settlement-form" onSubmit={recordSettlement} className="space-y-4">
        <Alert tone="info" title="Current outstanding balance">{formatPaisa(settlementLiability.outstandingAmountPaisa)}. Settlements remain available for liabilities from closed academic sessions.</Alert>
        <Field label="Amount (PKR)" required>{(props) => <Input {...props} inputMode="decimal" value={settlementForm.amount} onChange={(event) => setSettlementForm((form) => ({ ...form, amount: event.target.value }))} />}</Field>
        <Field label="Method" required>{(props) => <Select {...props} value={settlementForm.method} onChange={(event) => setSettlementForm((form) => ({ ...form, method: event.target.value as FeeReceipt['method'] }))}>{METHODS.map((method) => <option key={method}>{method}</option>)}</Select>}</Field>
        {settlementForm.method !== 'Cash' && <Field label="Bank reference" required>{(props) => <Input {...props} maxLength={120} value={settlementForm.bankReference} onChange={(event) => setSettlementForm((form) => ({ ...form, bankReference: event.target.value }))} />}</Field>}
        <p className="text-xs text-muted">If a response is uncertain, retry the same unchanged payment here; its idempotency key remains stable while the details do not change.</p>
        {settlementError && <Alert tone="error">{settlementError}</Alert>}
      </form>}
    </Dialog>

    <Dialog open={!!selectedReceipt} onClose={() => { if (!busy) { setSelectedReceipt(null); setReversalReason(''); setReversalError('') } }} title="Managed-fee receipt" footer={<Button variant="secondary" disabled={busy} onClick={() => setSelectedReceipt(null)}>Close</Button>}>
      {receiptLoading ? <Spinner label="Loading receipt" /> : selectedReceipt && <div className="space-y-4">
        <dl className="grid gap-3 sm:grid-cols-2"><div><dt className="text-xs font-bold uppercase text-muted">Transaction</dt><dd className="font-mono">{selectedReceipt.transactionId}</dd></div><div><dt className="text-xs font-bold uppercase text-muted">Student</dt><dd>{selectedReceipt.student.name} ({selectedReceipt.student.registrationNumber})</dd></div><div><dt className="text-xs font-bold uppercase text-muted">Fee</dt><dd>{selectedReceipt.fee.description} · {selectedReceipt.fee.category}</dd></div><div><dt className="text-xs font-bold uppercase text-muted">Session</dt><dd>{selectedReceipt.academicSession.name}</dd></div><div><dt className="text-xs font-bold uppercase text-muted">Amount</dt><dd>{formatPaisa(selectedReceipt.amountPaisa)}</dd></div><div><dt className="text-xs font-bold uppercase text-muted">Method</dt><dd>{selectedReceipt.method}</dd></div><div><dt className="text-xs font-bold uppercase text-muted">Received</dt><dd>{fmtDate(selectedReceipt.date)}</dd></div><div><dt className="text-xs font-bold uppercase text-muted">Status</dt><dd><Badge tone={selectedReceipt.status === 'Paid' ? 'green' : 'red'}>{selectedReceipt.status}</Badge></dd></div></dl>
        {canReverseFeeSettlements(user?.role) && selectedReceipt.status === 'Paid' && <form onSubmit={reverseReceipt} className="border-t border-line pt-4"><Alert tone="warning" title="Accounting correction only">Reversal adjusts the ledger; it is not a refund and does not disburse money.</Alert><Field label="Reversal reason" required>{(props) => <Textarea {...props} maxLength={500} value={reversalReason} onChange={(event) => setReversalReason(event.target.value)} />}</Field>{reversalError && <Alert tone="error">{reversalError}</Alert>}<Button className="mt-3" variant="danger" disabled={busy || !reversalReason.trim()}>{busy ? 'Reversing…' : 'Reverse settlement'}</Button></form>}
      </div>}
    </Dialog>
  </div>
}
