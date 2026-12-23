const DEFAULT_API_BASE_URL = 'http://localhost:5000/api'

export const normalizeApiBaseUrl = (configuredUrl?: string) => {
  const configured = configuredUrl?.trim()
  const base = (configured || DEFAULT_API_BASE_URL).replace(/\/+$/, '')
  const withoutApiSuffix = base.replace(/(?:\/api)+$/i, '')
  return withoutApiSuffix ? `${withoutApiSuffix}/api` : DEFAULT_API_BASE_URL
}

const configuredApiBaseUrl = typeof import.meta.env === 'undefined' ? undefined : import.meta.env.VITE_API_BASE_URL
export const API_BASE = normalizeApiBaseUrl(configuredApiBaseUrl)
export const API_URL = `${API_BASE}/students`

const TOKEN_KEY = 'hms_auth_token'
type UnauthorizedHandler = () => void
let unauthorizedHandler: UnauthorizedHandler | null = null
let notifiedUnauthorizedToken: string | null = null

export const getToken = () => localStorage.getItem(TOKEN_KEY)
export const setToken = (t: string | null) => {
  if (t) {
    localStorage.setItem(TOKEN_KEY, t)
    notifiedUnauthorizedToken = null
  }
  else localStorage.removeItem(TOKEN_KEY)
}

export const registerUnauthorizedHandler = (handler: UnauthorizedHandler) => {
  unauthorizedHandler = handler
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = null
  }
}

export const AUTH_USER_ROLES = [
  'admin',
  'warden',
  'office_staff',
  'security_staff',
  'university_management',
  'student',
  'staff',
] as const

export type AuthUserRole = (typeof AUTH_USER_ROLES)[number]

export const AUTH_ROLE_LABELS: Record<AuthUserRole, string> = {
  admin: 'Administrator',
  warden: 'Warden',
  office_staff: 'Office Staff',
  security_staff: 'Security Staff',
  university_management: 'University Management',
  student: 'Student',
  staff: 'Legacy Staff',
}

export const isAuthUserRole = (value: unknown): value is AuthUserRole =>
  typeof value === 'string' && AUTH_USER_ROLES.some((role) => role === value)

export const authRoleLabel = (role: string | undefined) =>
  role && isAuthUserRole(role) ? AUTH_ROLE_LABELS[role] : 'Unrecognized role'

export type AuthUser = {
  _id: string
  name: string
  email: string
  role: AuthUserRole
  studentId?: string
  institutionalPosition?: InstitutionalPosition | null
}

export type AcademicSessionStatus = 'Draft' | 'Active' | 'Closed'
export type AcademicSession = {
  _id: string
  name: string
  semester: 'Spring' | 'Fall'
  year: number
  startDate: string
  endDate: string
  status: AcademicSessionStatus
  createdAt?: string
  updatedAt?: string
  createdBy?: string
  updatedBy?: string
  activatedBy?: string | null
  activatedAt?: string | null
  closedBy?: string | null
  closedAt?: string | null
}
export type AcademicSessionInput = { name: string; startDate: string; endDate: string }

export type InstitutionalRole = Extract<AuthUserRole, 'warden' | 'office_staff' | 'security_staff' | 'university_management'>
export const INSTITUTIONAL_POSITIONS = ['Provost', 'Deputy Provost', 'Senior Warden', 'Warden', 'Assistant Warden', 'Resident Warden'] as const
export type InstitutionalPosition = (typeof INSTITUTIONAL_POSITIONS)[number]
export const isInstitutionalPosition = (value: unknown): value is InstitutionalPosition =>
  typeof value === 'string' && INSTITUTIONAL_POSITIONS.some((position) => position === value)
export type ManagedAccountRole = InstitutionalRole | 'staff' | 'admin'

export type InstitutionalAccount = {
  _id: string
  name: string
  email: string
  role: ManagedAccountRole
  institutionalPosition?: InstitutionalPosition | null
  isActive: boolean
  createdAt?: string
}

export type ApplicationStatus = 'Pending' | 'Under Review' | 'Approved' | 'Rejected'
export type PublicApplicationInput = {
  applicantName: string
  registrationNumber: string
  email: string
  phone: string
  department: string
  academicSession: string
  preferredHostelId?: string | null
}
export type ApplicationTrackingInput = { applicationReference: string; accessSecret: string }
export type ApplicationReceipt = {
  applicationReference: string
  accessSecret: string
  status: ApplicationStatus
  submittedAt: string
  message: string
}
export type ApplicantApplication = {
  _id?: string
  applicationReference: string
  applicantName: string
  registrationNumber: string
  email: string
  phone: string
  department: string
  academicSession: string
  preferredHostelId?: string | null
  status: ApplicationStatus
  submittedAt?: string
  reviewedAt?: string | null
  decidedAt?: string | null
  rejectionReason?: string | null
  createdAt?: string
  updatedAt?: string
}

export type ApplicationIdentityVerificationState = 'unverified' | 'verified' | 'corrected'
export type ApplicationReviewNote = { _id?: string; authorId: string | null; text: string; createdAt: string }
export type ApplicationVerificationEvent = {
  _id?: string
  eventType: 'verified' | 'corrected'
  actorId: string | null
  occurredAt: string
  evidenceDescription: string
  correctionReason: string | null
  previousVerifierId: string | null
  previousVerifiedAt: string | null
}
export type ReviewerApplication = ApplicantApplication & {
  _id: string
  reviewedBy?: string | null
  decidedBy?: string | null
  identityVerifiedBy?: string | null
  identityVerifiedAt?: string | null
  identityVerificationDescription?: string | null
  identityVerificationState: ApplicationIdentityVerificationState
  identityVerificationHistory: ApplicationVerificationEvent[]
  studentId?: string | null
  reviewNotes: ApplicationReviewNote[]
}
export type ApplicationListQuery = {
  page: number
  limit: number
  status?: ApplicationStatus
  academicSession?: string | null
}
export type ApplicationListResult = { page: number; limit: number; total: number; pages: number; data: ReviewerApplication[] }
export type ApplicationReviewInput =
  | { status: 'Under Review'; note?: string }
  | { note: string }
  | { identityVerification: { confirmed: true; evidenceDescription: string } }
export type ApplicationDecisionInput =
  | { decision: 'approve' }
  | { decision: 'approve'; studentId: string }
  | { decision: 'reject'; rejectionReason: string }
export type ApplicationAccessRecoveryInput = {
  identityVerification: {
    confirmed: true
    applicantMatchConfirmed: true
    evidenceDescription: string
  }
}
export type ApplicationAccessRecoveryReceipt = {
  applicationReference: string
  accessSecret: string
  message: string
}
export type ApplicationVerificationCorrectionInput = {
  confirmedPreviousVerificationErroneous: true
  correctionReason: string
  freshEvidenceDescription: string
}

const APPLICATION_STATUSES: ReadonlySet<string> = new Set(['Pending', 'Under Review', 'Approved', 'Rejected'])
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const isApplicationStatus = (value: unknown): value is ApplicationStatus =>
  typeof value === 'string' && APPLICATION_STATUSES.has(value)

function parseApplicationReceipt(value: unknown): ApplicationReceipt {
  if (!isRecord(value) || value.success !== true || typeof value.applicationReference !== 'string'
    || !/^HMA-[A-F\d]{32}$/.test(value.applicationReference)
    || typeof value.accessSecret !== 'string' || !/^hmsa_v1\.[A-Za-z\d_-]{43}$/.test(value.accessSecret)
    || value.status !== 'Pending'
    || typeof value.submittedAt !== 'string' || !Number.isFinite(Date.parse(value.submittedAt))
    || typeof value.message !== 'string' || !value.message) {
    throw new ApiError('The application service returned an invalid receipt. The submission outcome could not be confirmed.', { status: 502 })
  }
  return {
    applicationReference: value.applicationReference,
    accessSecret: value.accessSecret,
    status: 'Pending',
    submittedAt: value.submittedAt,
    message: value.message,
  }
}

function parseApplicantApplication(value: unknown): ApplicantApplication {
  if (!isRecord(value) || typeof value.applicationReference !== 'string'
    || !isApplicationStatus(value.status)
    || typeof value.applicantName !== 'string' || typeof value.registrationNumber !== 'string'
    || typeof value.email !== 'string' || typeof value.phone !== 'string'
    || typeof value.department !== 'string' || typeof value.academicSession !== 'string') {
    throw new ApiError('The application tracking response is invalid.', { status: 502 })
  }
  const optionalDates = ['submittedAt', 'reviewedAt', 'decidedAt', 'createdAt', 'updatedAt'] as const
  for (const key of optionalDates) {
    if (value[key] !== undefined && value[key] !== null
      && (typeof value[key] !== 'string' || !Number.isFinite(Date.parse(value[key])))) {
      throw new ApiError('The application tracking response is invalid.', { status: 502 })
    }
  }
  if (value.preferredHostelId !== undefined && value.preferredHostelId !== null && typeof value.preferredHostelId !== 'string') {
    throw new ApiError('The application tracking response is invalid.', { status: 502 })
  }
  if (value.rejectionReason !== undefined && value.rejectionReason !== null && typeof value.rejectionReason !== 'string') {
    throw new ApiError('The application tracking response is invalid.', { status: 502 })
  }
  const result: ApplicantApplication = {
    ...(typeof value._id === 'string' ? { _id: value._id } : {}),
    applicationReference: value.applicationReference,
    applicantName: value.applicantName,
    registrationNumber: value.registrationNumber,
    email: value.email,
    phone: value.phone,
    department: value.department,
    academicSession: value.academicSession,
    status: value.status,
  }
  if (typeof value.preferredHostelId === 'string' || value.preferredHostelId === null) result.preferredHostelId = value.preferredHostelId
  if (typeof value.rejectionReason === 'string' || value.rejectionReason === null) result.rejectionReason = value.rejectionReason
  if (typeof value.submittedAt === 'string') result.submittedAt = value.submittedAt
  if (typeof value.reviewedAt === 'string' || value.reviewedAt === null) result.reviewedAt = value.reviewedAt
  if (typeof value.decidedAt === 'string' || value.decidedAt === null) result.decidedAt = value.decidedAt
  if (typeof value.createdAt === 'string') result.createdAt = value.createdAt
  if (typeof value.updatedAt === 'string') result.updatedAt = value.updatedAt
  return result
}

const nullableString = (value: unknown): value is string | null => value === null || typeof value === 'string'
const validDateString = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))

const MANAGED_ACCOUNT_ROLES: ReadonlySet<string> = new Set([
  'warden', 'office_staff', 'security_staff', 'university_management', 'staff', 'admin',
])

function parseInstitutionalAccount(value: unknown): InstitutionalAccount {
  if (!isRecord(value)
    || typeof value._id !== 'string' || !/^[a-f\d]{24}$/i.test(value._id)
    || typeof value.name !== 'string' || !value.name.trim()
    || typeof value.email !== 'string' || !value.email.trim()
    || typeof value.role !== 'string' || !MANAGED_ACCOUNT_ROLES.has(value.role)
    || typeof value.isActive !== 'boolean'
    || (value.institutionalPosition != null && !isInstitutionalPosition(value.institutionalPosition))
    || (value.createdAt !== undefined && !validDateString(value.createdAt))) {
    throw new ApiError('The institutional account service returned an invalid account record.', { status: 502 })
  }

  return {
    _id: value._id,
    name: value.name,
    email: value.email,
    role: value.role as ManagedAccountRole,
    ...(value.institutionalPosition !== undefined ? { institutionalPosition: isInstitutionalPosition(value.institutionalPosition) ? value.institutionalPosition : null } : {}),
    isActive: value.isActive,
    ...(typeof value.createdAt === 'string' ? { createdAt: value.createdAt } : {}),
  }
}

function parseInstitutionalAccountResponse(value: unknown): InstitutionalAccount {
  if (!isRecord(value) || value.success !== true) {
    throw new ApiError('The institutional account service returned an invalid response.', { status: 502 })
  }
  return parseInstitutionalAccount(value.data)
}

function parseInstitutionalAccountList(value: unknown): InstitutionalAccount[] {
  if (!isRecord(value) || value.success !== true || !Array.isArray(value.data)) {
    throw new ApiError('The institutional account list response is invalid.', { status: 502 })
  }
  return value.data.map(parseInstitutionalAccount)
}

function assertInstitutionalAccountId(id: string): void {
  if (!/^[a-f\d]{24}$/i.test(id)) throw new ApiError('A valid institutional account ID is required.', { status: 400 })
}

function parseReviewerApplication(value: unknown): ReviewerApplication {
  if (!isRecord(value) || typeof value._id !== 'string' || !/^[a-f\d]{24}$/i.test(value._id)) {
    throw new ApiError('The reviewer application response is invalid.', { status: 502 })
  }
  const applicant = parseApplicantApplication(value)
  const state = value.identityVerificationState === undefined ? 'unverified' : value.identityVerificationState
  if (state !== 'unverified' && state !== 'verified' && state !== 'corrected') {
    throw new ApiError('The reviewer application response is invalid.', { status: 502 })
  }
  for (const key of ['reviewedBy', 'decidedBy', 'identityVerifiedBy', 'studentId'] as const) {
    if (value[key] !== undefined && !nullableString(value[key])) {
      throw new ApiError('The reviewer application response is invalid.', { status: 502 })
    }
  }
  const identityVerifiedAt = value.identityVerifiedAt
  if (identityVerifiedAt !== undefined && identityVerifiedAt !== null && !validDateString(identityVerifiedAt)) {
    throw new ApiError('The reviewer application response is invalid.', { status: 502 })
  }
  if (value.identityVerificationDescription !== undefined && !nullableString(value.identityVerificationDescription)) {
    throw new ApiError('The reviewer application response is invalid.', { status: 502 })
  }
  const reviewedBy = value.reviewedBy
  const decidedBy = value.decidedBy
  const identityVerifiedBy = value.identityVerifiedBy
  const studentId = value.studentId
  if (!Array.isArray(value.reviewNotes) || !Array.isArray(value.identityVerificationHistory)) {
    throw new ApiError('The reviewer application response is invalid.', { status: 502 })
  }
  const reviewNotes = value.reviewNotes.map((note): ApplicationReviewNote => {
    if (!isRecord(note) || !nullableString(note.authorId) || typeof note.text !== 'string' || !validDateString(note.createdAt)) {
      throw new ApiError('The reviewer application response is invalid.', { status: 502 })
    }
    return { ...(typeof note._id === 'string' ? { _id: note._id } : {}), authorId: note.authorId, text: note.text, createdAt: note.createdAt }
  })
  const identityVerificationHistory = value.identityVerificationHistory.map((event): ApplicationVerificationEvent => {
    if (!isRecord(event) || (event.eventType !== 'verified' && event.eventType !== 'corrected')
      || !nullableString(event.actorId) || !validDateString(event.occurredAt)
      || typeof event.evidenceDescription !== 'string' || !nullableString(event.correctionReason)
      || !nullableString(event.previousVerifierId) || !nullableString(event.previousVerifiedAt)
      || (typeof event.previousVerifiedAt === 'string' && !validDateString(event.previousVerifiedAt))) {
      throw new ApiError('The reviewer application response is invalid.', { status: 502 })
    }
    return {
      ...(typeof event._id === 'string' ? { _id: event._id } : {}),
      eventType: event.eventType,
      actorId: event.actorId,
      occurredAt: event.occurredAt,
      evidenceDescription: event.evidenceDescription,
      correctionReason: event.correctionReason,
      previousVerifierId: event.previousVerifierId,
      previousVerifiedAt: event.previousVerifiedAt,
    }
  })
  return {
    ...applicant,
    _id: value._id,
    ...(reviewedBy !== undefined && nullableString(reviewedBy) ? { reviewedBy } : {}),
    ...(decidedBy !== undefined && nullableString(decidedBy) ? { decidedBy } : {}),
    ...(identityVerifiedBy !== undefined && nullableString(identityVerifiedBy) ? { identityVerifiedBy } : {}),
    ...(typeof identityVerifiedAt === 'string' || identityVerifiedAt === null ? { identityVerifiedAt } : {}),
    ...(value.identityVerificationDescription !== undefined ? { identityVerificationDescription: value.identityVerificationDescription } : {}),
    identityVerificationState: state,
    identityVerificationHistory,
    ...(studentId !== undefined && nullableString(studentId) ? { studentId } : {}),
    reviewNotes,
  }
}

function parseApplicationList(value: unknown): ApplicationListResult {
  if (!isRecord(value) || value.success !== true || !isSafeInteger(value.page) || value.page < 1
    || !isSafeInteger(value.limit) || value.limit < 1 || value.limit > 100
    || !isSafeInteger(value.total) || value.total < 0 || !isSafeInteger(value.pages) || value.pages < 0
    || value.pages !== Math.ceil(value.total / value.limit) || !Array.isArray(value.data) || value.data.length > value.limit) {
    throw new ApiError('The application list response is invalid.', { status: 502 })
  }
  return {
    page: value.page,
    limit: value.limit,
    total: value.total,
    pages: value.pages,
    data: value.data.map(parseReviewerApplication),
  }
}

const isSafeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)

function parseAuthUser(value: unknown): AuthUser {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError('The authenticated account response is invalid.', { status: 502 })
  }
  const user = value as Record<string, unknown>
  if (typeof user._id !== 'string' || typeof user.name !== 'string' || typeof user.email !== 'string' || !isAuthUserRole(user.role)
    || (user.institutionalPosition != null && !isInstitutionalPosition(user.institutionalPosition))
    || (user.studentId !== undefined && typeof user.studentId !== 'string')) {
    throw new ApiError('The authenticated account has an unsupported role or invalid account data.', { status: 502 })
  }
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    ...(user.institutionalPosition !== undefined ? { institutionalPosition: isInstitutionalPosition(user.institutionalPosition) ? user.institutionalPosition : null } : {}),
    ...(typeof user.studentId === 'string' ? { studentId: user.studentId } : {}),
  }
}

export type CheckInRecord = {
  _id: string
  studentId?: string
  allotmentId?: string | null
  bedId?: string | null
  studentName: string
  type: 'checkin' | 'checkout'
  date: string
  roomNumber: string
  bed?: string
  idDocument?: string
  condition?: string
  notes?: string
  createdAt?: string
}

export type Student = {
  _id: string
  name: string
  registrationNumber: string
  email: string
  phone: string
  department: string
  roomNumber: string
  isArchived?: boolean
  archivedAt?: string | null
}
export type StudentInput = Omit<Student, '_id' | 'isArchived' | 'archivedAt'>
export type StudentContactInput =
  | (Pick<Student, 'email'> & Partial<Pick<Student, 'phone'>>)
  | (Pick<Student, 'phone'> & Partial<Pick<Student, 'email'>>)

export type Room = {
  _id: string
  hostelId: string
  number: string
  type: 'Single' | 'Double' | 'Triple' | 'Dorm'
  floor: number
  capacity: number
  occupied: number
  unavailable: number
  status: 'Available' | 'Full' | 'Maintenance' | 'Archived'
  occupants?: string[]
  archivedAt?: string | null
  assignmentResolution?: 'verified' | 'legacy-unresolved'
  assignedBed?: Pick<Bed, '_id' | 'label' | 'state'> | null
}

export type Hostel = {
  _id: string
  code: string
  name: string
  address: string
  status: 'Active' | 'Inactive' | 'Archived'
  archivedAt?: string | null
  createdAt?: string
  updatedAt?: string
}

export type Bed = {
  _id: string
  roomId: string
  label: string
  state: 'Available' | 'Occupied' | 'Maintenance' | 'Unverified'
  allocatable?: boolean
}

export type RoomBedInventory = {
  beds: Bed[]
  unresolvedAssignments: number
  allocationBlockedByUnresolved: boolean
}

export type Allotment = {
  _id: string
  studentId: string
  student: { _id: string; name: string; registrationNumber: string } | null
  hostel?: { _id: string; name: string; code: string } | null
  room: { _id: string; number: string; hostelId: string } | null
  bed: { _id: string; label: string; state: Bed['state'] } | null
  status: 'active' | 'released' | 'transferred' | 'cancelled'
  assignmentResolution: 'verified' | 'legacy-unresolved'
  assignedAt?: string | null
  resolvedAt?: string | null
  releasedAt?: string | null
  academicSession?: string | null
  accommodationEndDate?: string | null
}

export type RenewalRequestStatus = 'Pending' | 'Approved' | 'Rejected' | 'Cancelled'
export type RenewalRequest = {
  _id: string
  studentId: string
  allotmentId: string
  requestedSession: string
  proposedAccommodationEndDate: string
  status: RenewalRequestStatus
  decidedBy: string | null
  decidedAt: string | null
  decisionReason: string | null
  cancelledBy: string | null
  cancelledAt: string | null
  createdAt: string
  updatedAt: string
}
export type RenewalListResult = { page: number; limit: number; total: number; data: RenewalRequest[] }
export type RenewalListQuery = { page: number; limit: number; status?: RenewalRequestStatus }
export type RenewalSubmission = { requestedSession: string; proposedAccommodationEndDate: string }

export type TransferRequestStatus = 'Pending' | 'Approved' | 'Rejected' | 'Cancelled'
export type TransferRequest = {
  _id: string
  studentId: string
  sourceAllotmentId: string
  destinationBedId: string
  status: TransferRequestStatus
  decidedBy: string | null
  decidedAt: string | null
  decisionReason: string | null
  cancelledBy: string | null
  cancelledAt: string | null
  createdAt: string
  updatedAt: string
}

export type VisitorStatus = 'Pending' | 'Checked In' | 'Checked Out' | 'Denied' | 'Cancelled'
export type VisitorVisit = {
  _id: string
  studentId: string
  hostStudent?: { name: string; registrationNumber: string } | null
  visitorName: string
  visitorPhone?: string
  purpose: string
  registrationType: 'pre_registered' | 'walk_in'
  status: VisitorStatus
  expectedArrivalAt: string | null
  expectedDepartureAt: string | null
  registeredBy?: string
  checkedInAt: string | null
  checkedInBy?: string | null
  checkedOutAt: string | null
  checkedOutBy?: string | null
  deniedAt: string | null
  deniedBy?: string | null
  denialReason: string | null
  cancelledAt: string | null
  cancelledBy?: string | null
  createdAt: string
  updatedAt: string
}
export type VisitorListResult = { page: number; limit: number; total: number; data: VisitorVisit[] }
export type NoticeCategory = 'General' | 'Academic' | 'Maintenance' | 'Fees' | 'Emergency'
export type NoticePriority = 'Normal' | 'Important'
export type NoticeStatus = 'Draft' | 'Published' | 'Archived'
export type Notice = { _id: string; title: string; body: string; category: NoticeCategory; priority: NoticePriority; audienceType: 'all' | 'roles'; audienceRoles: AuthUserRole[]; status: NoticeStatus; publishedAt: string | null; expiresAt: string | null; createdAt: string; updatedAt: string }
export type NoticePage = { page: number; limit: number; total: number; data: Notice[] }
export type NoticeInput = Pick<Notice, 'title' | 'body' | 'category'> & Partial<Pick<Notice, 'priority' | 'audienceType' | 'audienceRoles' | 'expiresAt'>>
export type ComplaintCategory = 'Safety and Security' | 'Conduct and Interpersonal' | 'Student Welfare' | 'Hostel Administration' | 'Other'
export type ComplaintStatus = 'Submitted' | 'In Progress' | 'Awaiting Student' | 'Resolved' | 'Closed' | 'Cancelled' | 'Rejected'
export type ComplaintHistoryEntry = { fromStatus?: ComplaintStatus | null; toStatus?: ComplaintStatus; actorRole?: AuthUserRole; at?: string; reason?: string; content?: string; resolutionNotes?: string }
export type ComplaintResponseEntry = { authorId?: string; authorRole?: AuthUserRole; content: string; createdAt: string }
export type ComplaintInternalNote = { authorId: string; authorRole: 'admin' | 'warden'; content: string; createdAt: string }
export type ComplaintAssignmentEntry = { assigneeId: string; assignedBy: string; assignedAt: string }
export type ComplaintResolutionEntry = { notes: string; resolvedBy?: string; resolvedAt: string }
export type Complaint = {
  _id: string
  studentId?: string
  subject: string
  description: string
  category: ComplaintCategory
  location?: string
  status: ComplaintStatus
  resolutionDueAt?: string | null
  deadlineHistory?: { previousDueAt: string; dueAt: string; reason: string; changedBy: string; changedAt: string }[]
  createdAt: string
  updatedAt: string
  createdBy?: string
  updatedBy?: string
  assignedTo?: string | null
  assignedBy?: string | null
  assignedAt?: string | null
  assignmentHistory?: ComplaintAssignmentEntry[]
  responses: ComplaintResponseEntry[]
  internalNotes?: ComplaintInternalNote[]
  statusHistory: ComplaintHistoryEntry[]
  resolutionHistory: ComplaintResolutionEntry[]
  informationRequest?: string | null
  informationRequestedBy?: string | null
  informationRequestedAt?: string | null
  resolutionNotes?: string | null
  resolvedBy?: string | null
  resolvedAt?: string | null
  rejectionReason?: string | null
  rejectedBy?: string | null
  rejectedAt?: string | null
  cancellationReason?: string
  cancelledBy?: string | null
  cancelledAt?: string | null
  reopeningReason?: string | null
  closedBy?: string | null
  closedAt?: string | null
}

export type FeeCategory = 'Hostel Accommodation Fee' | 'Admission Fee' | 'Security Deposit' | 'Utility Fee' | 'Other'
export type FeeStructure = {
  _id: string
  academicSessionId: string
  name: string
  category: FeeCategory
  description: string
  amountPaisa: number
  currency: 'PKR'
  dueDate: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}
export type FeeStructureInput = { name: string; category: FeeCategory; description?: string; amount: string; dueDate: string; isActive?: boolean }
export type FeeLiability = {
  _id: string
  studentId: string
  academicSessionId: string
  feeStructureId: string
  assessedAmountPaisa: number
  settledAmountPaisa: number
  outstandingAmountPaisa: number
  overdueAmountPaisa: number
  category: FeeCategory
  description: string
  currency: 'PKR'
  dueDate: string
  assessedAt: string
}
export type FeeReceipt = {
  transactionId: string
  recordType: 'fee_settlement'
  student: { id: string; name: string; registrationNumber: string }
  fee: { category: FeeCategory; description: string }
  academicSession: { id: string; name: string }
  amountPaisa: number
  currency: 'PKR'
  method: 'Cash' | 'Bank Transfer' | 'Bank Deposit'
  date: string
  receivedAt: string
  status: 'Paid' | 'Reversed'
}
export type FeePage<T> = { page: number; limit: number; total: number; data: T[] }
export type FeeListQuery = { page: number; limit: number; academicSessionId?: string; studentId?: string; isActive?: boolean }
export type ReportFilters = { academicSessionId?: string; hostelId?: string; from?: string; to?: string }
export type ReportPageQuery = ReportFilters & { page: number; limit: number }
export type FinancialReport = {
  scope: 'canonical_fee_liabilities_and_fee_settlement_payments'
  currency: 'PKR'
  filters: { academicSessionId: string | null; from: string | null; to: string | null }
  definitions: Record<string, string>
  current: {
    assessedAmountPaisa: number; grossCollectedPaisa: number; reversedAmountPaisa: number
    netCollectedPaisa: number; outstandingAmountPaisa: number; overdueAmountPaisa: number
    collectionRatePercent: number; liabilityCount: number
  }
  period: {
    grossCollectedPaisa: number; reversedAmountPaisa: number; netActivityPaisa: number
    settlementCount: number; reversalCount: number
  }
  legacyPayments: { count: number; amountTotal: number; currency: string }
  unassociated: { liabilitiesWithoutCanonicalSession: number; settlementsWithoutCanonicalSession: number; hostelFilterSupported: boolean; aggregateOnly?: boolean }
  byCategory?: { category: string; liabilityCount: number; assessedAmountPaisa: number; settledAmountPaisa: number; outstandingAmountPaisa: number }[]
  details?: FinancialReportDetail[]
  pagination?: { page: number; limit: number; total: number }
}
export type FinancialReportDetail = {
  _id: string
  student: { name?: string; registrationNumber?: string }
  academicSession?: string
  category: FeeCategory
  description: string
  currency: 'PKR'
  assessedAmountPaisa: number
  settledAmountPaisa: number
  dueDate: string
  assessedAt: string
  outstandingAmountPaisa: number
}
export type OperationalReport = {
  filters: { academicSessionId: string | null; hostelId: string | null; from: string | null; to: string | null }
  inventory: {
    rooms: number; capacity: number; occupiedAssignments: number; verifiedAssignments: number; unresolvedAssignments: number
    maintenanceBeds: number; freeRoomCapacity: number; totalNamedBeds: number; occupiedVerifiedBeds: number
    availableNamedBeds: number; allocatableNamedBeds: number; bedsWithheldForUnresolvedOccupancy: number
    capacityInconsistencies: number; roomsWithBedInventoryMismatch: number
  }
  students: { nonArchivedInstitutionalTotal: number; assignedToActiveAllotment: number; withoutActiveAllotment: number; sessionFilterApplied: false }
  workflows: Record<'applications' | 'renewals' | 'transfers' | 'maintenance', { byStatus: Record<string, number>; sessionFilterApplied: boolean; hostelFilterApplied?: boolean; hostelFilterMeaning?: string | null }>
  unassociated: { applicationsWithoutCanonicalSession: number; renewalsWithoutCanonicalSession: number; activeAllotmentsWithoutCanonicalSession: number; historicalAllotmentsWithoutStoredHostelReference: number }
  limitations: string[]
  hostels?: {
    hostel: { id: string; code: string; name: string; status: string }
    rooms: number; totalCapacity: number; occupiedAssignments: number; verifiedAssignments: number; unresolvedAssignments: number
    maintenanceBeds: number; freeRoomCapacity: number; totalNamedBeds: number; occupiedVerifiedBeds: number
    availableNamedBeds: number; bedsWithheldForUnresolvedOccupancy: number; allocatableNamedBeds: number
    capacityInconsistency: boolean; bedInventoryMismatch: boolean
  }[]
}
export type OperationalReportDetail = {
  _id: string
  hostel: { name?: string; code?: string }
  number: string
  capacity: number
  status: string
  assignmentCounts: { _id: string | null; count: number }[]
  bedCounts: { _id: string | null; count: number }[]
}
export type ReportPage<T> = { page: number; limit: number; total: number; data: T[] }
export type ComplaintPage = { page: number; limit: number; total: number; count: number; data: Complaint[] }
export type ComplaintListQuery = { page: number; limit: number; status?: ComplaintStatus; category?: ComplaintCategory }
export type ComplaintSubmission = { subject: string; description: string; category: ComplaintCategory; location?: string }
export type ComplaintAssignee = { _id: string; name: string; email: string; role: 'admin' | 'warden' }
export type VisitorHostStudent = {
  studentId: string
  name: string
  registrationNumber: string
  accommodation: { hostelName: string; hostelCode: string; roomNumber: string; bedLabel: string }
}
export type VisitorListQuery = {
  page: number
  limit: number
  status?: VisitorStatus
  studentId?: string
  from?: string
  to?: string
}
export type StudentVisitorRegistration = {
  visitorName: string
  visitorPhone?: string
  purpose: string
  expectedArrivalAt: string
  expectedDepartureAt?: string
}
export type WalkInVisitorRegistration = {
  studentId: string
  visitorName: string
  visitorPhone?: string
  purpose: string
  expectedArrivalAt?: string
  expectedDepartureAt?: string
}
export type TransferListResult = { page: number; limit: number; total: number; data: TransferRequest[] }
export type TransferListQuery = { page: number; limit: number; status?: TransferRequestStatus }
export type TransferDestination = {
  bedId: string
  bedLabel: string
  roomId: string
  roomNumber: string
  hostelId: string
  hostelName: string
}
export type TransferDestinationPage = { page: number; limit: number; total: number; data: TransferDestination[] }

export type Payment = {
  _id?: string
  studentId?: string
  id: string
  student: string
  reg: string
  description: string
  amount: number
  date: string
  status: 'Paid' | 'Overdue' | 'Upcoming'
}

export type Ticket = {
  _id?: string
  id: string
  room: string
  issue: string
  priority: 'High' | 'Medium' | 'Low'
  date: string
  status: 'Open' | 'In progress' | 'Resolved' | 'Cancelled'
  notes?: string
}

export type ActivityItem = {
  _id?: string
  text: string
  tone: 'brand' | 'green' | 'amber' | 'slate' | 'red'
  actorId?: string
  actorName?: string
  actorRole?: AuthUser['role']
  action?: string
  resourceType?: string
  resourceId?: string
  createdAt?: string
}

export class ApiError extends Error {
  field?: 'registrationNumber' | 'email'
  network: boolean
  status?: number
  code?: string
  constructor(message: string, opts: { field?: 'registrationNumber' | 'email'; network?: boolean; status?: number; code?: string } = {}) {
    super(message)
    this.field = opts.field
    this.network = !!opts.network
    this.status = opts.status
    this.code = opts.code
  }
}

function normalizeStudent(r: any): Student {
  return {
    _id: String(r._id ?? r.id),
    name: r.name ?? r.fullName ?? '',
    registrationNumber: r.registrationNumber ?? r.regNo ?? r.registration_number ?? r.regNumber ?? '',
    email: r.email ?? '',
    phone: r.phone ?? r.phoneNumber ?? '',
    department: r.department ?? '',
    roomNumber: r.roomNumber ?? r.room ?? '',
    isArchived: !!r.isArchived,
    archivedAt: r.archivedAt ?? null,
  }
}

function normalizePayment(p: any): Payment {
  return {
    _id: p._id ? String(p._id) : undefined,
    studentId: p.studentId ? String(p.studentId) : undefined,
    id: p.transactionId ?? p.id ?? '',
    student: p.student ?? '',
    reg: p.reg ?? '',
    description: p.description ?? '',
    amount: Number(p.amount ?? 0),
    date: p.date ?? '',
    status: p.status ?? 'Upcoming',
  }
}

function normalizeTicket(t: any): Ticket {
  return {
    _id: t._id ? String(t._id) : undefined,
    id: t.ticketId ?? t.id ?? '',
    room: t.room ?? '',
    issue: t.issue ?? '',
    priority: t.priority ?? 'Medium',
    date: t.date ?? '',
    status: t.status ?? 'Open',
    notes: t.notes ?? '',
  }
}

const RENEWAL_STATUSES: ReadonlySet<string> = new Set(['Pending', 'Approved', 'Rejected', 'Cancelled'])
const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i
const validNullableDate = (value: unknown): value is string | null => value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)))

function assertRenewalId(id: string): void {
  if (!OBJECT_ID_PATTERN.test(id)) throw new ApiError('A valid renewal request ID is required.', { status: 400 })
}

function parseRenewalRequest(value: unknown): RenewalRequest {
  if (!isRecord(value) || typeof value._id !== 'string' || !OBJECT_ID_PATTERN.test(value._id)
    || typeof value.studentId !== 'string' || !OBJECT_ID_PATTERN.test(value.studentId)
    || typeof value.allotmentId !== 'string' || !OBJECT_ID_PATTERN.test(value.allotmentId)
    || typeof value.requestedSession !== 'string' || !value.requestedSession.trim()
    || typeof value.proposedAccommodationEndDate !== 'string' || !Number.isFinite(Date.parse(value.proposedAccommodationEndDate))
    || typeof value.status !== 'string' || !RENEWAL_STATUSES.has(value.status)
    || !nullableString(value.decidedBy) || !validNullableDate(value.decidedAt) || !nullableString(value.decisionReason)
    || !nullableString(value.cancelledBy) || !validNullableDate(value.cancelledAt)
    || typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))
    || typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) {
    throw new ApiError('The renewal service returned an invalid request record.', { status: 502 })
  }
  return value as RenewalRequest
}

function parseRenewalMutation(value: unknown): RenewalRequest {
  if (!isRecord(value) || value.success !== true) throw new ApiError('The renewal service returned an invalid response.', { status: 502 })
  return parseRenewalRequest(value.data)
}

function parseRenewalList(value: unknown): RenewalListResult {
  if (!isRecord(value) || value.success !== true || !isSafeInteger(value.page) || value.page < 1
    || !isSafeInteger(value.limit) || value.limit < 1 || value.limit > 100
    || !isSafeInteger(value.total) || value.total < 0 || !Array.isArray(value.data) || value.data.length > value.limit) {
    throw new ApiError('The renewal request list response is invalid.', { status: 502 })
  }
  return { page: value.page, limit: value.limit, total: value.total, data: value.data.map(parseRenewalRequest) }
}

const TRANSFER_STATUSES: ReadonlySet<string> = new Set(['Pending', 'Approved', 'Rejected', 'Cancelled'])

function assertTransferId(id: string): void {
  if (!OBJECT_ID_PATTERN.test(id)) throw new ApiError('A valid transfer request ID is required.', { status: 400 })
}

function parseTransferRequest(value: unknown): TransferRequest {
  if (!isRecord(value) || typeof value._id !== 'string' || !OBJECT_ID_PATTERN.test(value._id)
    || typeof value.studentId !== 'string' || !OBJECT_ID_PATTERN.test(value.studentId)
    || typeof value.sourceAllotmentId !== 'string' || !OBJECT_ID_PATTERN.test(value.sourceAllotmentId)
    || typeof value.destinationBedId !== 'string' || !OBJECT_ID_PATTERN.test(value.destinationBedId)
    || typeof value.status !== 'string' || !TRANSFER_STATUSES.has(value.status)
    || !nullableString(value.decidedBy) || !validNullableDate(value.decidedAt) || !nullableString(value.decisionReason)
    || !nullableString(value.cancelledBy) || !validNullableDate(value.cancelledAt)
    || typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))
    || typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) {
    throw new ApiError('The transfer service returned an invalid request record.', { status: 502 })
  }
  return value as TransferRequest
}

function parseTransferMutation(value: unknown): TransferRequest {
  if (!isRecord(value) || value.success !== true) throw new ApiError('The transfer service returned an invalid response.', { status: 502 })
  return parseTransferRequest(value.data)
}

function parseTransferList(value: unknown): TransferListResult {
  if (!isRecord(value) || value.success !== true || !isSafeInteger(value.page) || value.page < 1
    || !isSafeInteger(value.limit) || value.limit < 1 || value.limit > 100
    || !isSafeInteger(value.total) || value.total < 0 || !Array.isArray(value.data) || value.data.length > value.limit) {
    throw new ApiError('The transfer request list response is invalid.', { status: 502 })
  }
  return { page: value.page, limit: value.limit, total: value.total, data: value.data.map(parseTransferRequest) }
}

function parseTransferDestinationPage(value: unknown): TransferDestinationPage {
  if (!isRecord(value) || value.success !== true || !isSafeInteger(value.page) || value.page < 1
    || !isSafeInteger(value.limit) || value.limit < 1 || value.limit > 100
    || !isSafeInteger(value.total) || value.total < 0 || !Array.isArray(value.data) || value.data.length > value.limit) {
    throw new ApiError('The transfer destination response is invalid.', { status: 502 })
  }
  const data = value.data.map((item): TransferDestination => {
    if (!isRecord(item) || typeof item.bedId !== 'string' || !OBJECT_ID_PATTERN.test(item.bedId)
      || typeof item.roomId !== 'string' || !OBJECT_ID_PATTERN.test(item.roomId)
      || typeof item.hostelId !== 'string' || !OBJECT_ID_PATTERN.test(item.hostelId)
      || typeof item.bedLabel !== 'string' || !item.bedLabel.trim()
      || typeof item.roomNumber !== 'string' || !item.roomNumber.trim()
      || typeof item.hostelName !== 'string' || !item.hostelName.trim()) {
      throw new ApiError('The transfer destination response contains an invalid Bed record.', { status: 502 })
    }
    return item as TransferDestination
  })
  return { page: value.page, limit: value.limit, total: value.total, data }
}

const VISITOR_STATUSES: ReadonlySet<string> = new Set(['Pending', 'Checked In', 'Checked Out', 'Denied', 'Cancelled'])
const VISITOR_REGISTRATION_TYPES: ReadonlySet<string> = new Set(['pre_registered', 'walk_in'])

function assertVisitorId(id: string): void {
  if (!OBJECT_ID_PATTERN.test(id)) throw new ApiError('A valid visitor visit ID is required.', { status: 400 })
}

function parseVisitorVisit(value: unknown): VisitorVisit {
  if (!isRecord(value) || typeof value._id !== 'string' || !OBJECT_ID_PATTERN.test(value._id)
    || typeof value.studentId !== 'string' || !OBJECT_ID_PATTERN.test(value.studentId)
    || typeof value.visitorName !== 'string' || !value.visitorName.trim()
    || (value.visitorPhone !== undefined && typeof value.visitorPhone !== 'string')
    || typeof value.purpose !== 'string' || !value.purpose.trim()
    || typeof value.registrationType !== 'string' || !VISITOR_REGISTRATION_TYPES.has(value.registrationType)
    || typeof value.status !== 'string' || !VISITOR_STATUSES.has(value.status)
    || !validNullableDate(value.expectedArrivalAt) || !validNullableDate(value.expectedDepartureAt)
    || !validNullableDate(value.checkedInAt) || !validNullableDate(value.checkedOutAt)
    || !validNullableDate(value.deniedAt) || !validNullableDate(value.cancelledAt)
    || (value.registeredBy !== undefined && !nullableString(value.registeredBy))
    || (value.checkedInBy !== undefined && !nullableString(value.checkedInBy))
    || (value.checkedOutBy !== undefined && !nullableString(value.checkedOutBy))
    || (value.deniedBy !== undefined && !nullableString(value.deniedBy))
    || (value.cancelledBy !== undefined && !nullableString(value.cancelledBy))
    || !nullableString(value.denialReason)
    || typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))
    || typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) {
    throw new ApiError('The visitor service returned an invalid visit record.', { status: 502 })
  }
  if (value.hostStudent !== undefined && value.hostStudent !== null
    && (!isRecord(value.hostStudent) || typeof value.hostStudent.name !== 'string' || !value.hostStudent.name.trim()
      || typeof value.hostStudent.registrationNumber !== 'string' || !value.hostStudent.registrationNumber.trim())) {
    throw new ApiError('The visitor queue contains invalid host Student details.', { status: 502 })
  }
  return value as VisitorVisit
}

function parseVisitorMutation(value: unknown): VisitorVisit {
  if (!isRecord(value) || value.success !== true) throw new ApiError('The visitor service returned an invalid response.', { status: 502 })
  return parseVisitorVisit(value.data)
}

function parseVisitorList(value: unknown): VisitorListResult {
  if (!isRecord(value) || value.success !== true || !isSafeInteger(value.page) || value.page < 1
    || !isSafeInteger(value.limit) || value.limit < 1 || value.limit > 100
    || !isSafeInteger(value.total) || value.total < 0 || !Array.isArray(value.data) || value.data.length > value.limit) {
    throw new ApiError('The visitor queue response is invalid.', { status: 502 })
  }
  return { page: value.page, limit: value.limit, total: value.total, data: value.data.map(parseVisitorVisit) }
}

function parseVisitorHostStudents(value: unknown): VisitorHostStudent[] {
  if (!isRecord(value) || value.success !== true || !Array.isArray(value.data) || value.data.length > 20) {
    throw new ApiError('The eligible host search response is invalid.', { status: 502 })
  }
  return value.data.map((item) => {
    if (!isRecord(item) || typeof item.studentId !== 'string' || !OBJECT_ID_PATTERN.test(item.studentId)
      || typeof item.name !== 'string' || !item.name.trim()
      || typeof item.registrationNumber !== 'string' || !item.registrationNumber.trim()
      || !isRecord(item.accommodation)) {
      throw new ApiError('The eligible host search contains an invalid Student record.', { status: 502 })
    }
    const accommodation = item.accommodation
    if (['hostelName', 'hostelCode', 'roomNumber', 'bedLabel'].some((key) => typeof accommodation[key] !== 'string' || !(accommodation[key] as string).trim())) {
      throw new ApiError('The eligible host search contains incomplete accommodation details.', { status: 502 })
    }
    return item as unknown as VisitorHostStudent
  })
}

async function requestResponse(path: string, init?: RequestInit, base = API_URL, authenticated = true, tokenOverride?: string) {
  let res: Response
  const token = authenticated ? (tokenOverride ?? getToken()) : null
  try {
    res = await fetch(base + path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init?.headers ?? {}),
      },
    })
  } catch {
    throw new ApiError('Cannot reach the backend. Check that it is running and allows requests from this page (CORS).', { network: true })
  }
  if (authenticated && res.status === 401 && token && getToken() === token && path !== '/auth/login' && path !== '/auth/register' && notifiedUnauthorizedToken !== token) {
    notifiedUnauthorizedToken = token
    setToken(null)
    unauthorizedHandler?.()
  }
  return res
}

export async function request(path: string, init?: RequestInit, base = API_URL, authenticated = true, tokenOverride?: string) {
  const res = await requestResponse(path, init, base, authenticated, tokenOverride)
  const text = await res.text()
  let body: any = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  if (!res.ok) throw toError(res.status, body)
  return body
}

async function requestCsv(path: string) {
  const res = await requestResponse(path, undefined, API_BASE, true)
  if (!res.ok) {
    const text = await res.text()
    let body: unknown = text
    try { body = text ? JSON.parse(text) : null } catch { /* Keep plain-text server errors. */ }
    throw toError(res.status, body)
  }
  if (!res.headers.get('Content-Type')?.toLowerCase().includes('text/csv')) throw new ApiError('The reporting service returned an invalid CSV response.', { status: 502 })
  return res.blob()
}

function toError(status: number, body: any) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body ?? {})
  const lower = raw.toLowerCase()
  const duplicate = lower.includes('e11000') || lower.includes('duplicate') || lower.includes('already exist') || lower.includes('unique')
  if (duplicate) {
    if (lower.includes('email')) return new ApiError('A student with this email address already exists.', { field: 'email', status })
    if (lower.includes('registration')) return new ApiError('A student with this registration number already exists.', { field: 'registrationNumber', status })
    const message = body && typeof body === 'object' ? body.message || body.error : null
    return new ApiError(typeof message === 'string' ? message : `The server returned a conflict (${status}).`, { status })
  }
  if (status === 404) return new ApiError('Record not found. It may have been deleted.', { status })
  const msg = body && typeof body === 'object' ? body.message || body.error : null
  const code = isRecord(body) && typeof body.code === 'string' ? body.code : undefined
  return new ApiError(typeof msg === 'string' ? msg : `The server returned an error (${status}). Please try again.`, { status, code })
}

const unwrap = (b: any) => (b && !Array.isArray(b) && typeof b === 'object' && (b.student || b.data) ? b.student ?? b.data : b)

export const studentsApi = {
  async list(): Promise<Student[]> {
    const b = await request('')
    const arr = Array.isArray(b) ? b : Array.isArray(b?.students) ? b.students : Array.isArray(b?.data) ? b.data : []
    return arr.map(normalizeStudent)
  },
  async get(id: string): Promise<Student> {
    return normalizeStudent(unwrap(await request('/' + encodeURIComponent(id))))
  },
  async create(input: StudentInput): Promise<Student> {
    return normalizeStudent(unwrap(await request('', { method: 'POST', body: JSON.stringify(input) })))
  },
  async update(id: string, input: StudentInput | StudentContactInput): Promise<Student> {
    return normalizeStudent(unwrap(await request('/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(input) })))
  },
  async archive(id: string): Promise<{ message: string; data: Student }> {
    return request('/' + encodeURIComponent(id), { method: 'DELETE' })
  },
}

export const roomsApi = {
  async list(options: { hostelId?: string; includeArchived?: boolean } = {}): Promise<Room[]> {
    const params = new URLSearchParams()
    if (options.hostelId) params.set('hostelId', options.hostelId)
    if (options.includeArchived) params.set('includeArchived', 'true')
    const encoded = params.toString()
    const query = encoded ? `?${encoded}` : ''
    const b = await request(`/rooms${query}`, undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async create(input: { hostelId: string; number: string; type: Room['type']; floor: number; capacity: number }): Promise<Room> {
    const b = await request('/rooms', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async update(id: string, input: Partial<Pick<Room, 'number' | 'type' | 'floor'>>): Promise<Room> {
    const b = await request(`/rooms/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async archive(id: string): Promise<Room> {
    const b = await request(`/rooms/${encodeURIComponent(id)}/archive`, { method: 'POST' }, API_BASE)
    return b.data
  },
  async assign(roomNumber: string, studentId: string): Promise<{ message: string; data: Room }> {
    return request(`/rooms/${encodeURIComponent(roomNumber)}/assign`, { method: 'POST', body: JSON.stringify({ studentId }) }, API_BASE)
  },
  async blockBed(roomNumber: string): Promise<{ message: string; data: Room }> {
    return request(`/rooms/${encodeURIComponent(roomNumber)}/block`, { method: 'POST' }, API_BASE)
  },
  async releaseBed(roomNumber: string): Promise<{ message: string; data: Room }> {
    return request(`/rooms/${encodeURIComponent(roomNumber)}/release`, { method: 'POST' }, API_BASE)
  },
}

export const hostelsApi = {
  async list(): Promise<Hostel[]> {
    const b = await request('/hostels', undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async get(id: string): Promise<Hostel> {
    const b = await request(`/hostels/${encodeURIComponent(id)}`, undefined, API_BASE)
    return b.data
  },
  async create(input: Pick<Hostel, 'code' | 'name'> & Partial<Pick<Hostel, 'address'>>): Promise<Hostel> {
    const b = await request('/hostels', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async update(id: string, input: Partial<Pick<Hostel, 'name' | 'address' | 'status'>>): Promise<Hostel> {
    const b = await request(`/hostels/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async archive(id: string): Promise<Hostel> {
    const b = await request(`/hostels/${encodeURIComponent(id)}/archive`, { method: 'POST' }, API_BASE)
    return b.data
  },
}

export const bedsApi = {
  async listForRoom(roomId: string): Promise<RoomBedInventory> {
    const b = await request(`/beds/rooms/${encodeURIComponent(roomId)}`, undefined, API_BASE)
    return {
      beds: Array.isArray(b?.data) ? b.data : [],
      unresolvedAssignments: Number.isSafeInteger(b?.unresolvedAssignments) ? b.unresolvedAssignments : 0,
      allocationBlockedByUnresolved: b?.allocationBlockedByUnresolved === true,
    }
  },
  async setMaintenance(id: string, state: Extract<Bed['state'], 'Available' | 'Maintenance'>): Promise<Bed> {
    const b = await request(`/beds/${encodeURIComponent(id)}/maintenance`, { method: 'PATCH', body: JSON.stringify({ state }) }, API_BASE)
    return b.data
  },
}

export const allotmentsApi = {
  async listMine(): Promise<Allotment[]> {
    const b = await request('/allotments/me', undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async listForStudent(studentId: string): Promise<Allotment[]> {
    const b = await request(`/allotments/students/${encodeURIComponent(studentId)}`, undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async allocate(input: { studentId: string; roomId: string; bedId: string; academicSession?: string | null }): Promise<Allotment> {
    const b = await request('/allotments', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async release(id: string, reason?: string): Promise<Allotment> {
    const b = await request(`/allotments/${encodeURIComponent(id)}/release`, {
      method: 'POST',
      ...(reason ? { body: JSON.stringify({ reason }) } : {}),
    }, API_BASE)
    return b.data
  },
  async transfer(id: string, input: { roomId: string; bedId: string; academicSession?: string | null }): Promise<Allotment> {
    const b = await request(`/allotments/${encodeURIComponent(id)}/transfer`, { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return b.data
  },
  async resolveLegacy(id: string, bedId: string): Promise<Allotment> {
    const b = await request(`/allotments/${encodeURIComponent(id)}/resolve-legacy`, { method: 'POST', body: JSON.stringify({ bedId }) }, API_BASE)
    return b.data
  },
}

export const authApi = {
  async login(email: string, password: string): Promise<{ token: string; user: AuthUser }> {
    const body = await request('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }, API_BASE)
    if (typeof body?.token !== 'string' || !body.token) throw new ApiError('The authentication response is invalid.', { status: 502 })
    return { token: body.token, user: parseAuthUser(body.user) }
  },
  async register(input: { registrationCode: string; email: string; password: string }): Promise<{ token: string; user: AuthUser }> {
    const body = await request('/auth/register', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    if (typeof body?.token !== 'string' || !body.token) throw new ApiError('The authentication response is invalid.', { status: 502 })
    return { token: body.token, user: parseAuthUser(body.user) }
  },
  async me(): Promise<{ user: AuthUser }> {
    const body = await request('/auth/me', undefined, API_BASE)
    return { user: parseAuthUser(body?.user) }
  },
  async logout(token: string): Promise<void> {
    if (!token) throw new ApiError('An authenticated session is required to sign out.', { status: 401 })
    const body = await request('/auth/logout', { method: 'POST' }, API_BASE, true, token)
    if (body?.success !== true) throw new ApiError('The server did not confirm sign-out.', { status: 502 })
  },
  async issueRegistrationCode(studentId: string): Promise<{ success: true; registrationCode: string; expiresAt: string; student: Pick<Student, '_id' | 'name' | 'email'> }> {
    return request(`/auth/registration-codes/${encodeURIComponent(studentId)}`, { method: 'POST' }, API_BASE)
  },
}

export const publicApplicationsApi = {
  async submit(input: PublicApplicationInput): Promise<ApplicationReceipt> {
    const body = await request('/applications', { method: 'POST', body: JSON.stringify({
      applicantName: input.applicantName,
      registrationNumber: input.registrationNumber,
      email: input.email,
      phone: input.phone,
      department: input.department,
      academicSession: input.academicSession,
      ...(input.preferredHostelId !== undefined ? { preferredHostelId: input.preferredHostelId } : {}),
    }) }, API_BASE, false)
    return parseApplicationReceipt(body)
  },
  async track(input: ApplicationTrackingInput): Promise<ApplicantApplication> {
    const body = await request('/applications/track', {
      method: 'POST',
      body: JSON.stringify({ applicationReference: input.applicationReference, accessSecret: input.accessSecret }),
    }, API_BASE, false)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The application tracking response is invalid.', { status: 502 })
    return parseApplicantApplication(body.data)
  },
}

function parseAcademicSession(value: unknown, management: boolean): AcademicSession {
  if (!isRecord(value) || typeof value._id !== 'string' || !/^[a-f\d]{24}$/i.test(value._id)
    || typeof value.name !== 'string' || !/^(Spring|Fall) [1-9]\d{3}$/.test(value.name)
    || (value.semester !== 'Spring' && value.semester !== 'Fall')
    || !isSafeInteger(value.year) || value.year < 1000 || value.year > 9999
    || typeof value.startDate !== 'string' || !validDateString(value.startDate)
    || typeof value.endDate !== 'string' || !validDateString(value.endDate)
    || (value.status !== 'Draft' && value.status !== 'Active' && value.status !== 'Closed')) {
    throw new ApiError('The academic-session service returned an invalid session.', { status: 502 })
  }
  const result: AcademicSession = {
    _id: value._id,
    name: value.name,
    semester: value.semester,
    year: value.year,
    startDate: value.startDate,
    endDate: value.endDate,
    status: value.status,
  }
  if (!management) return result
  for (const field of ['createdBy', 'updatedBy'] as const) {
    if (typeof value[field] !== 'string' || !/^[a-f\d]{24}$/i.test(value[field])) throw new ApiError('The academic-session management record is invalid.', { status: 502 })
    result[field] = value[field]
  }
  for (const field of ['activatedBy', 'closedBy'] as const) {
    if (value[field] !== undefined && value[field] !== null && (typeof value[field] !== 'string' || !/^[a-f\d]{24}$/i.test(value[field]))) throw new ApiError('The academic-session management record is invalid.', { status: 502 })
    if (value[field] !== undefined) result[field] = value[field]
  }
  for (const field of ['createdAt', 'updatedAt', 'activatedAt', 'closedAt'] as const) {
    if (value[field] !== undefined && value[field] !== null && !validDateString(value[field])) throw new ApiError('The academic-session management record is invalid.', { status: 502 })
    if ((field === 'createdAt' || field === 'updatedAt') && typeof value[field] === 'string') result[field] = value[field]
    if ((field === 'activatedAt' || field === 'closedAt') && (typeof value[field] === 'string' || value[field] === null)) result[field] = value[field]
  }
  return result
}

const FEE_CATEGORIES: ReadonlySet<string> = new Set(['Hostel Accommodation Fee', 'Admission Fee', 'Security Deposit', 'Utility Fee', 'Other'])
const FEE_METHODS: ReadonlySet<string> = new Set(['Cash', 'Bank Transfer', 'Bank Deposit'])
const isFeeCategory = (value: unknown): value is FeeCategory => typeof value === 'string' && FEE_CATEGORIES.has(value)
function assertFeeObjectId(id: string, label: string) {
  if (!OBJECT_ID_PATTERN.test(id)) throw new ApiError(`A valid ${label} ID is required.`, { status: 400 })
}
function parseFeeStructure(value: unknown): FeeStructure {
  if (!isRecord(value) || typeof value._id !== 'string' || !OBJECT_ID_PATTERN.test(value._id)
    || typeof value.academicSessionId !== 'string' || !OBJECT_ID_PATTERN.test(value.academicSessionId)
    || typeof value.name !== 'string' || !value.name.trim() || !isFeeCategory(value.category)
    || typeof value.description !== 'string' || !isSafeInteger(value.amountPaisa) || value.amountPaisa < 1
    || value.currency !== 'PKR' || typeof value.dueDate !== 'string' || !validDateString(value.dueDate)
    || typeof value.isActive !== 'boolean' || !validDateString(value.createdAt) || !validDateString(value.updatedAt)) {
    throw new ApiError('The fee structure service returned an invalid record.', { status: 502 })
  }
  return { _id: value._id, academicSessionId: value.academicSessionId, name: value.name, category: value.category, description: value.description, amountPaisa: value.amountPaisa, currency: 'PKR', dueDate: value.dueDate, isActive: value.isActive, createdAt: value.createdAt, updatedAt: value.updatedAt }
}
function parseFeeLiability(value: unknown): FeeLiability {
  if (!isRecord(value) || typeof value._id !== 'string' || !OBJECT_ID_PATTERN.test(value._id)
    || typeof value.studentId !== 'string' || !OBJECT_ID_PATTERN.test(value.studentId)
    || typeof value.academicSessionId !== 'string' || !OBJECT_ID_PATTERN.test(value.academicSessionId)
    || typeof value.feeStructureId !== 'string' || !OBJECT_ID_PATTERN.test(value.feeStructureId)
    || !isSafeInteger(value.assessedAmountPaisa) || value.assessedAmountPaisa < 1
    || !isSafeInteger(value.settledAmountPaisa) || value.settledAmountPaisa < 0 || value.settledAmountPaisa > value.assessedAmountPaisa
    || !isSafeInteger(value.outstandingAmountPaisa) || value.outstandingAmountPaisa !== value.assessedAmountPaisa - value.settledAmountPaisa
    || !isSafeInteger(value.overdueAmountPaisa) || value.overdueAmountPaisa < 0 || value.overdueAmountPaisa > value.outstandingAmountPaisa
    || !isFeeCategory(value.category) || typeof value.description !== 'string' || value.currency !== 'PKR'
    || typeof value.dueDate !== 'string' || !validDateString(value.dueDate) || !validDateString(value.assessedAt)) {
    throw new ApiError('The fee liability service returned an invalid record.', { status: 502 })
  }
  return { _id: value._id, studentId: value.studentId, academicSessionId: value.academicSessionId, feeStructureId: value.feeStructureId, assessedAmountPaisa: value.assessedAmountPaisa, settledAmountPaisa: value.settledAmountPaisa, outstandingAmountPaisa: value.outstandingAmountPaisa, overdueAmountPaisa: value.overdueAmountPaisa, category: value.category, description: value.description, currency: 'PKR', dueDate: value.dueDate, assessedAt: value.assessedAt }
}
function parseFeeReceipt(value: unknown): FeeReceipt {
  if (!isRecord(value) || typeof value.transactionId !== 'string' || !/^TX-\d+$/.test(value.transactionId)
    || value.recordType !== 'fee_settlement' || !isRecord(value.student) || !OBJECT_ID_PATTERN.test(String(value.student.id))
    || typeof value.student.name !== 'string' || typeof value.student.registrationNumber !== 'string'
    || !isRecord(value.fee) || !isFeeCategory(value.fee.category) || typeof value.fee.description !== 'string'
    || !isRecord(value.academicSession) || !OBJECT_ID_PATTERN.test(String(value.academicSession.id)) || typeof value.academicSession.name !== 'string'
    || !isSafeInteger(value.amountPaisa) || value.amountPaisa < 1 || value.currency !== 'PKR'
    || typeof value.method !== 'string' || !FEE_METHODS.has(value.method)
    || typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)
    || !validDateString(value.receivedAt) || (value.status !== 'Paid' && value.status !== 'Reversed')) {
    throw new ApiError('The fee receipt service returned an invalid receipt.', { status: 502 })
  }
  // bankReference is intentionally omitted from the frontend DTO.
  return { transactionId: value.transactionId, recordType: 'fee_settlement', student: { id: String(value.student.id), name: value.student.name, registrationNumber: value.student.registrationNumber }, fee: { category: value.fee.category, description: value.fee.description }, academicSession: { id: String(value.academicSession.id), name: value.academicSession.name }, amountPaisa: value.amountPaisa, currency: 'PKR', method: value.method as FeeReceipt['method'], date: value.date, receivedAt: value.receivedAt, status: value.status }
}
function parseFeePage<T>(value: unknown, parseItem: (item: unknown) => T): FeePage<T> {
  if (!isRecord(value) || value.success !== true || !isSafeInteger(value.page) || value.page < 1
    || !isSafeInteger(value.limit) || value.limit < 1 || value.limit > 100 || !isSafeInteger(value.total) || value.total < 0
    || !Array.isArray(value.data) || value.data.length > value.limit) throw new ApiError('The fee list response is invalid.', { status: 502 })
  return { page: value.page, limit: value.limit, total: value.total, data: value.data.map(parseItem) }
}

export const academicSessionsApi = {
  async current(): Promise<AcademicSession> {
    const body = await request('/academic-sessions/current', undefined, API_BASE, false)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The current academic-session response is invalid.', { status: 502 })
    const current = parseAcademicSession(body.data, false)
    if (current.status !== 'Active') throw new ApiError('The current academic-session response is invalid.', { status: 502 })
    return current
  },
  async list(): Promise<AcademicSession[]> {
    const body = await request('/academic-sessions', undefined, API_BASE)
    if (!isRecord(body) || body.success !== true || !Array.isArray(body.data)) throw new ApiError('The academic-session list response is invalid.', { status: 502 })
    return body.data.map((record) => parseAcademicSession(record, true))
  },
  async get(id: string): Promise<AcademicSession> {
    assertAcademicSessionId(id)
    const body = await request(`/academic-sessions/${encodeURIComponent(id)}`, undefined, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The academic-session detail response is invalid.', { status: 502 })
    return parseAcademicSession(body.data, true)
  },
  async create(input: AcademicSessionInput): Promise<AcademicSession> {
    return parseAcademicSession(await request('/academic-sessions', { method: 'POST', body: JSON.stringify(academicSessionBody(input)) }, API_BASE).then((body) => {
      if (!isRecord(body) || body.success !== true) throw new ApiError('The academic-session create response is invalid.', { status: 502 })
      return body.data
    }), true)
  },
  async update(id: string, input: Partial<AcademicSessionInput>): Promise<AcademicSession> {
    assertAcademicSessionId(id)
    const body = await request(`/academic-sessions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(academicSessionBody(input)) }, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The academic-session update response is invalid.', { status: 502 })
    return parseAcademicSession(body.data, true)
  },
  async activate(id: string): Promise<AcademicSession> {
    return academicSessionTransition(id, 'activate')
  },
  async close(id: string): Promise<AcademicSession> {
    return academicSessionTransition(id, 'close')
  },
}

const reportDateOnly = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00.000Z`))
  && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value

function reportQuery(filters: ReportFilters = {}) {
  const params = new URLSearchParams()
  for (const key of ['academicSessionId', 'hostelId'] as const) {
    const value = filters[key]
    if (value !== undefined) {
      if (!/^[a-f\d]{24}$/i.test(value)) throw new ApiError(`A valid ${key === 'hostelId' ? 'Hostel' : 'academic session'} filter is required.`, { status: 400 })
      params.set(key, value.toLowerCase())
    }
  }
  for (const key of ['from', 'to'] as const) {
    const value = filters[key]
    if (value !== undefined) {
      if (!reportDateOnly(value)) throw new ApiError(`Report ${key} date must be a valid YYYY-MM-DD calendar date.`, { status: 400 })
      params.set(key, value)
    }
  }
  if (filters.from && filters.to && filters.from > filters.to) throw new ApiError('Report start date must be on or before the end date.', { status: 400 })
  return params
}

const reportInteger = (value: unknown) => isSafeInteger(value) && value >= 0
const reportAmountFields = ['assessedAmountPaisa', 'grossCollectedPaisa', 'reversedAmountPaisa', 'netCollectedPaisa', 'outstandingAmountPaisa', 'overdueAmountPaisa', 'liabilityCount'] as const
const reportPeriodFields = ['grossCollectedPaisa', 'reversedAmountPaisa', 'netActivityPaisa', 'settlementCount', 'reversalCount'] as const
const invalidReport = (scope: string) => new ApiError(`The ${scope} report response is invalid.`, { status: 502 })

function parseFinancialReport(value: unknown): FinancialReport {
  if (!isRecord(value) || value.scope !== 'canonical_fee_liabilities_and_fee_settlement_payments' || value.currency !== 'PKR'
    || !isRecord(value.current) || !isRecord(value.period) || !isRecord(value.legacyPayments)
    || !isRecord(value.filters) || !isRecord(value.definitions) || !isRecord(value.unassociated)) throw invalidReport('financial')
  const current = value.current as Record<string, unknown>
  const period = value.period as Record<string, unknown>
  const legacy = value.legacyPayments as Record<string, unknown>
  const unassociated = value.unassociated as Record<string, unknown>
  const definitions = value.definitions as Record<string, unknown>
  if (reportAmountFields.some((field) => !reportInteger(current[field])) || !reportPeriodFields.every((field) => reportInteger(period[field]))
    || typeof current.collectionRatePercent !== 'number' || !Number.isFinite(current.collectionRatePercent) || current.collectionRatePercent < 0
    || !reportInteger(legacy.count) || typeof legacy.amountTotal !== 'number' || !Number.isFinite(legacy.amountTotal)
    || typeof legacy.currency !== 'string' || typeof unassociated.hostelFilterSupported !== 'boolean'
    || !['liabilitiesWithoutCanonicalSession', 'settlementsWithoutCanonicalSession'].every((field) => reportInteger(unassociated[field]))
    || !Object.values(definitions).every((definition) => typeof definition === 'string')) throw invalidReport('financial')
  const sessionId = value.filters.academicSessionId
  const from = value.filters.from
  const to = value.filters.to
  if (!(sessionId === null || typeof sessionId === 'string' && /^[a-f\d]{24}$/i.test(sessionId))
    || !(from === null || typeof from === 'string' && reportDateOnly(from))
    || !(to === null || typeof to === 'string' && reportDateOnly(to))) throw invalidReport('financial')
  if (value.byCategory !== undefined && (!Array.isArray(value.byCategory) || value.byCategory.some((item) => !isRecord(item) || typeof item.category !== 'string'
    || !['liabilityCount', 'assessedAmountPaisa', 'settledAmountPaisa', 'outstandingAmountPaisa'].every((field) => reportInteger(item[field]))))) throw invalidReport('financial')
  return value as unknown as FinancialReport
}

function parseOperationalReport(value: unknown): OperationalReport {
  const integerFields = ['rooms', 'capacity', 'occupiedAssignments', 'verifiedAssignments', 'unresolvedAssignments', 'maintenanceBeds', 'freeRoomCapacity', 'totalNamedBeds', 'occupiedVerifiedBeds', 'availableNamedBeds', 'allocatableNamedBeds', 'bedsWithheldForUnresolvedOccupancy', 'capacityInconsistencies', 'roomsWithBedInventoryMismatch']
  if (!isRecord(value) || !isRecord(value.filters) || !isRecord(value.inventory) || !isRecord(value.students) || !isRecord(value.workflows)
    || !isRecord(value.unassociated) || !Array.isArray(value.limitations)) throw invalidReport('operational')
  const inventory = value.inventory as Record<string, unknown>
  const students = value.students as Record<string, unknown>
  const unassociated = value.unassociated as Record<string, unknown>
  const filters = value.filters as Record<string, unknown>
  const validNullableId = (item: unknown) => item === null || typeof item === 'string' && /^[a-f\d]{24}$/i.test(item)
  const validNullableDate = (item: unknown) => item === null || typeof item === 'string' && reportDateOnly(item)
  if (integerFields.some((field) => !reportInteger(inventory[field]))
    || !['nonArchivedInstitutionalTotal', 'assignedToActiveAllotment', 'withoutActiveAllotment'].every((field) => reportInteger(students[field]))
    || !['applicationsWithoutCanonicalSession', 'renewalsWithoutCanonicalSession', 'activeAllotmentsWithoutCanonicalSession', 'historicalAllotmentsWithoutStoredHostelReference'].every((field) => reportInteger(unassociated[field]))
    || !value.limitations.every((item) => typeof item === 'string')
    || !validNullableId(filters.academicSessionId) || !validNullableId(filters.hostelId)
    || !validNullableDate(filters.from) || !validNullableDate(filters.to)) throw invalidReport('operational')
  for (const key of ['applications', 'renewals', 'transfers', 'maintenance']) {
    const group = value.workflows[key]
    if (!isRecord(group) || !isRecord(group.byStatus) || !Object.values(group.byStatus).every(reportInteger)
      || typeof group.sessionFilterApplied !== 'boolean') throw invalidReport('operational')
  }
  const hostelIntegerFields = ['rooms', 'totalCapacity', 'occupiedAssignments', 'verifiedAssignments', 'unresolvedAssignments', 'maintenanceBeds', 'freeRoomCapacity', 'totalNamedBeds', 'occupiedVerifiedBeds', 'availableNamedBeds', 'allocatableNamedBeds', 'bedsWithheldForUnresolvedOccupancy']
  if (value.hostels !== undefined && (!Array.isArray(value.hostels) || value.hostels.some((item) => !isRecord(item) || !isRecord(item.hostel)
    || typeof item.hostel.id !== 'string' || !/^[a-f\d]{24}$/i.test(item.hostel.id) || typeof item.hostel.name !== 'string' || typeof item.hostel.code !== 'string' || typeof item.hostel.status !== 'string'
    || hostelIntegerFields.some((field) => !reportInteger(item[field])) || typeof item.capacityInconsistency !== 'boolean' || typeof item.bedInventoryMismatch !== 'boolean'))) throw invalidReport('operational')
  return value as unknown as OperationalReport
}

function parseReportPage<T>(body: unknown, parseItem: (item: unknown) => T): ReportPage<T> {
  if (!isRecord(body) || !Array.isArray(body.data) || !Number.isSafeInteger(body.page) || !Number.isSafeInteger(body.limit) || !reportInteger(body.total)) throw invalidReport('detail')
  return { page: body.page as number, limit: body.limit as number, total: body.total as number, data: body.data.map(parseItem) }
}

function parseFinancialReportDetail(value: unknown): FinancialReportDetail {
  if (!isRecord(value) || typeof value._id !== 'string' || !isRecord(value.student) || !(value.academicSession === undefined || value.academicSession === null || typeof value.academicSession === 'string')
    || typeof value.category !== 'string' || typeof value.description !== 'string' || value.currency !== 'PKR'
    || !['assessedAmountPaisa', 'settledAmountPaisa', 'outstandingAmountPaisa'].every((field) => reportInteger(value[field]))
    || typeof value.dueDate !== 'string' || !Number.isFinite(Date.parse(value.dueDate)) || typeof value.assessedAt !== 'string' || !Number.isFinite(Date.parse(value.assessedAt))) throw invalidReport('financial detail')
  return value as unknown as FinancialReportDetail
}

function parseOperationalReportDetail(value: unknown): OperationalReportDetail {
  if (!isRecord(value) || typeof value._id !== 'string' || !isRecord(value.hostel) || typeof value.number !== 'string' || !reportInteger(value.capacity)
    || typeof value.status !== 'string' || !Array.isArray(value.assignmentCounts) || !Array.isArray(value.bedCounts)) throw invalidReport('operational detail')
  for (const list of [value.assignmentCounts, value.bedCounts]) if (list.some((row) => !isRecord(row) || !(row._id === null || typeof row._id === 'string') || !reportInteger(row.count))) throw invalidReport('operational detail')
  return value as unknown as OperationalReportDetail
}

export const reportsApi = {
  async financial(filters: ReportFilters = {}): Promise<FinancialReport> {
    const body = await request(`/reports/financial?${reportQuery(filters).toString()}`, undefined, API_BASE)
    if (!isRecord(body) || body.success !== true) throw invalidReport('financial')
    return parseFinancialReport(body.data)
  },
  async operational(filters: ReportFilters = {}): Promise<OperationalReport> {
    const body = await request(`/reports/operational?${reportQuery(filters).toString()}`, undefined, API_BASE)
    if (!isRecord(body) || body.success !== true) throw invalidReport('operational')
    return parseOperationalReport(body.data)
  },
  async financialDetails(query: ReportPageQuery): Promise<ReportPage<FinancialReportDetail>> {
    if (!isSafeInteger(query.page) || query.page < 1 || !isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100) throw new ApiError('Report page must be positive and limit must be between 1 and 100.', { status: 400 })
    const params = reportQuery({ academicSessionId: query.academicSessionId, from: query.from, to: query.to })
    params.set('page', String(query.page)); params.set('limit', String(query.limit))
    return parseReportPage(await request(`/reports/financial/details?${params}`, undefined, API_BASE), parseFinancialReportDetail)
  },
  async operationalDetails(query: Pick<ReportPageQuery, 'hostelId' | 'page' | 'limit'>): Promise<ReportPage<OperationalReportDetail>> {
    if (!isSafeInteger(query.page) || query.page < 1 || !isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100) throw new ApiError('Report page must be positive and limit must be between 1 and 100.', { status: 400 })
    const params = reportQuery({ hostelId: query.hostelId }); params.set('page', String(query.page)); params.set('limit', String(query.limit))
    return parseReportPage(await request(`/reports/operational/details?${params}`, undefined, API_BASE), parseOperationalReportDetail)
  },
  async exportCsv(type: 'financial' | 'operational', filters: ReportFilters = {}): Promise<Blob> {
    const params = reportQuery(filters); params.set('type', type)
    return requestCsv(`/reports/export?${params.toString()}`)
  },
}

function feeQuery(query: FeeListQuery): URLSearchParams {
  if (!isSafeInteger(query.page) || query.page < 1 || !isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100) throw new ApiError('Fee page must be positive and limit must be between 1 and 100.', { status: 400 })
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) })
  if (query.academicSessionId) { assertFeeObjectId(query.academicSessionId, 'academic session'); params.set('academicSessionId', query.academicSessionId) }
  if (query.studentId) { assertFeeObjectId(query.studentId, 'Student'); params.set('studentId', query.studentId) }
  if (query.isActive !== undefined) params.set('isActive', String(query.isActive))
  return params
}

export const feeStructuresApi = {
  async list(query: FeeListQuery): Promise<FeePage<FeeStructure>> {
    return parseFeePage(await request(`/fees/structures?${feeQuery(query).toString()}`, undefined, API_BASE), parseFeeStructure)
  },
  async create(academicSessionId: string, input: FeeStructureInput): Promise<FeeStructure> {
    assertFeeObjectId(academicSessionId, 'academic session')
    const body = await request('/fees/structures', { method: 'POST', body: JSON.stringify({ academicSessionId, name: input.name, category: input.category, description: input.description ?? '', amount: input.amount, dueDate: input.dueDate, ...(input.isActive !== undefined ? { isActive: input.isActive } : {}) }) }, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The fee structure response is invalid.', { status: 502 })
    return parseFeeStructure(body.data)
  },
  async update(id: string, input: Partial<FeeStructureInput>): Promise<FeeStructure> {
    assertFeeObjectId(id, 'fee structure')
    const allowed = ['name', 'category', 'description', 'amount', 'dueDate', 'isActive']
    if (!input || Object.keys(input).some((key) => !allowed.includes(key))) throw new ApiError('Fee structure details are invalid.', { status: 400 })
    const body = await request(`/fees/structures/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The fee structure update response is invalid.', { status: 502 })
    return parseFeeStructure(body.data)
  },
}

export const feeLiabilitiesApi = {
  async list(query: FeeListQuery): Promise<FeePage<FeeLiability>> {
    return parseFeePage(await request(`/fees/liabilities?${feeQuery(query).toString()}`, undefined, API_BASE), parseFeeLiability)
  },
  async listMine(query: Pick<FeeListQuery, 'page' | 'limit'>): Promise<FeePage<FeeLiability>> {
    const params = feeQuery(query)
    return parseFeePage(await request(`/fees/liabilities/me?${params.toString()}`, undefined, API_BASE), parseFeeLiability)
  },
  async get(id: string): Promise<FeeLiability> {
    assertFeeObjectId(id, 'fee liability')
    const body = await request(`/fees/liabilities/${encodeURIComponent(id)}`, undefined, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The fee liability response is invalid.', { status: 502 })
    return parseFeeLiability(body.data)
  },
  async assess(studentId: string, feeStructureId: string): Promise<FeeLiability> {
    assertFeeObjectId(studentId, 'Student'); assertFeeObjectId(feeStructureId, 'fee structure')
    const body = await request('/fees/liabilities', { method: 'POST', body: JSON.stringify({ studentId, feeStructureId }) }, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The fee assessment response is invalid.', { status: 502 })
    return parseFeeLiability(body.data)
  },
}

export const feeSettlementsApi = {
  async record(liabilityId: string, input: { amount: string; method: FeeReceipt['method']; bankReference?: string }, idempotencyKey: string): Promise<FeeReceipt> {
    assertFeeObjectId(liabilityId, 'fee liability')
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) throw new ApiError('A valid idempotency key is required.', { status: 400 })
    const body = await request(`/fees/liabilities/${encodeURIComponent(liabilityId)}/settlements`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ amount: input.amount, method: input.method, ...(input.bankReference !== undefined ? { bankReference: input.bankReference } : {}) }) }, API_BASE)
    if (!isRecord(body) || body.success !== true || typeof body.replayed !== 'boolean') throw new ApiError('The fee settlement response is invalid.', { status: 502 })
    return parseFeeReceipt(body.data)
  },
  async reverse(transactionId: string, reason: string): Promise<FeeReceipt> {
    if (!/^TX-\d+$/.test(transactionId)) throw new ApiError('A valid fee settlement transaction ID is required.', { status: 400 })
    if (typeof reason !== 'string' || !reason.trim()) throw new ApiError('A reversal reason is required.', { status: 400 })
    const body = await request(`/fees/settlements/${encodeURIComponent(transactionId)}/reverse`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The fee reversal response is invalid.', { status: 502 })
    return parseFeeReceipt(body.data)
  },
}

export const feeReceiptsApi = {
  async list(query: Pick<FeeListQuery, 'page' | 'limit'>): Promise<FeePage<FeeReceipt>> {
    const params = feeQuery(query)
    return parseFeePage(await request(`/fees/receipts?${params.toString()}`, undefined, API_BASE), parseFeeReceipt)
  },
  async listMine(query: Pick<FeeListQuery, 'page' | 'limit'>): Promise<FeePage<FeeReceipt>> {
    const params = feeQuery(query)
    return parseFeePage(await request(`/fees/receipts/me?${params.toString()}`, undefined, API_BASE), parseFeeReceipt)
  },
  async get(transactionId: string): Promise<FeeReceipt> {
    if (!/^TX-\d+$/.test(transactionId)) throw new ApiError('A valid fee settlement transaction ID is required.', { status: 400 })
    const body = await request(`/fees/receipts/${encodeURIComponent(transactionId)}`, undefined, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The fee receipt response is invalid.', { status: 502 })
    return parseFeeReceipt(body.data)
  },
}

function assertAcademicSessionId(id: string) {
  if (!/^[a-f\d]{24}$/i.test(id)) throw new ApiError('A valid academic-session ID is required.', { status: 400 })
}
function academicSessionBody(input: Partial<AcademicSessionInput>): Partial<AcademicSessionInput> {
  if (!input || typeof input !== 'object' || Object.keys(input).some((field) => !['name', 'startDate', 'endDate'].includes(field))) throw new ApiError('Academic-session details are invalid.', { status: 400 })
  return { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.startDate !== undefined ? { startDate: input.startDate } : {}), ...(input.endDate !== undefined ? { endDate: input.endDate } : {}) }
}
async function academicSessionTransition(id: string, action: 'activate' | 'close'): Promise<AcademicSession> {
  assertAcademicSessionId(id)
  const body = await request(`/academic-sessions/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: '{}' }, API_BASE)
  if (!isRecord(body) || body.success !== true) throw new ApiError('The academic-session transition response is invalid.', { status: 502 })
  return parseAcademicSession(body.data, true)
}

function parseReviewerMutation(value: unknown): { message: string; data: ReviewerApplication } {
  if (!isRecord(value) || value.success !== true || typeof value.message !== 'string') {
    throw new ApiError('The application service returned an invalid reviewer response.', { status: 502 })
  }
  return { message: value.message, data: parseReviewerApplication(value.data) }
}

function parseApplicationAccessRecoveryReceipt(value: unknown): ApplicationAccessRecoveryReceipt {
  if (!isRecord(value) || value.success !== true
    || typeof value.applicationReference !== 'string' || !/^HMA-[A-F\d]{32}$/.test(value.applicationReference)
    || typeof value.accessSecret !== 'string' || !/^hmsa_v1\.[A-Za-z\d_-]{43}$/.test(value.accessSecret)
    || typeof value.message !== 'string' || value.message.length === 0) {
    throw new ApiError('The recovery outcome could not be confirmed. No replacement secret was disclosed; independently verify the claimant before a fresh recovery.', { status: 502 })
  }
  return {
    applicationReference: value.applicationReference,
    accessSecret: value.accessSecret,
    message: value.message,
  }
}

function assertApplicationObjectId(id: string): void {
  if (!/^[a-f\d]{24}$/i.test(id)) throw new ApiError('A valid application ID is required.', { status: 400 })
}

function applicationReviewRequestBody(input: ApplicationReviewInput): Record<string, unknown> {
  if (!input || typeof input !== 'object') throw new ApiError('Review details are invalid.', { status: 400 })
  if ('status' in input && input.status === 'Under Review') {
    return { status: input.status, ...(input.note !== undefined ? { note: input.note } : {}) }
  }
  if ('note' in input) return { note: input.note }
  const verification = 'identityVerification' in input ? input.identityVerification : undefined
  if (!verification || typeof verification !== 'object') throw new ApiError('Review details are invalid.', { status: 400 })
  return {
    identityVerification: {
      confirmed: verification.confirmed,
      evidenceDescription: verification.evidenceDescription,
    },
  }
}

function applicationDecisionRequestBody(input: ApplicationDecisionInput): Record<string, unknown> {
  if (!input || typeof input !== 'object') throw new ApiError('Decision details are invalid.', { status: 400 })
  if (input.decision === 'approve') {
    return { decision: 'approve', ...('studentId' in input && input.studentId !== undefined ? { studentId: input.studentId } : {}) }
  }
  if (input.decision === 'reject') return { decision: 'reject', rejectionReason: input.rejectionReason }
  throw new ApiError('Decision details are invalid.', { status: 400 })
}

export const applicationsApi = {
  async list(query: ApplicationListQuery): Promise<ApplicationListResult> {
    const params = new URLSearchParams()
    params.set('page', String(query.page))
    params.set('limit', String(query.limit))
    if (query.status) params.set('status', query.status)
    if (query.academicSession) params.set('academicSession', query.academicSession)
    return parseApplicationList(await request(`/applications?${params.toString()}`, undefined, API_BASE))
  },
  async get(id: string): Promise<ReviewerApplication> {
    assertApplicationObjectId(id)
    const body = await request(`/applications/${encodeURIComponent(id)}`, undefined, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The application detail response is invalid.', { status: 502 })
    return parseReviewerApplication(body.data)
  },
  async review(id: string, input: ApplicationReviewInput): Promise<{ message: string; data: ReviewerApplication }> {
    assertApplicationObjectId(id)
    return parseReviewerMutation(await request(`/applications/${encodeURIComponent(id)}/review`, {
      method: 'PATCH', body: JSON.stringify(applicationReviewRequestBody(input)),
    }, API_BASE))
  },
  async decide(id: string, input: ApplicationDecisionInput): Promise<{ message: string; data: ReviewerApplication }> {
    assertApplicationObjectId(id)
    return parseReviewerMutation(await request(`/applications/${encodeURIComponent(id)}/decision`, {
      method: 'POST', body: JSON.stringify(applicationDecisionRequestBody(input)),
    }, API_BASE))
  },
  async recoverAccess(id: string, input: ApplicationAccessRecoveryInput): Promise<ApplicationAccessRecoveryReceipt> {
    assertApplicationObjectId(id)
    const identityVerification = input.identityVerification
    const body = await request(`/applications/${encodeURIComponent(id)}/recover-access`, {
      method: 'POST', body: JSON.stringify({
        identityVerification: {
          confirmed: identityVerification.confirmed,
          applicantMatchConfirmed: identityVerification.applicantMatchConfirmed,
          evidenceDescription: identityVerification.evidenceDescription,
        },
      }),
    }, API_BASE)
    return parseApplicationAccessRecoveryReceipt(body)
  },
  async correctVerification(id: string, input: ApplicationVerificationCorrectionInput): Promise<{ message: string; data: ReviewerApplication }> {
    assertApplicationObjectId(id)
    return parseReviewerMutation(await request(`/applications/${encodeURIComponent(id)}/correct-verification`, {
      method: 'POST', body: JSON.stringify({
        confirmedPreviousVerificationErroneous: input.confirmedPreviousVerificationErroneous,
        correctionReason: input.correctionReason,
        freshEvidenceDescription: input.freshEvidenceDescription,
      }),
    }, API_BASE))
  },
}

export const accountsApi = {
  async listStaff(filter?: { role?: ManagedAccountRole; institutionalPosition?: InstitutionalPosition }): Promise<InstitutionalAccount[]> {
    const query = new URLSearchParams()
    if (filter?.role) query.set('role', filter.role)
    if (filter?.institutionalPosition) query.set('institutionalPosition', filter.institutionalPosition)
    const suffix = query.size ? `?${query.toString()}` : ''
    return parseInstitutionalAccountList(await request(`/accounts/staff${suffix}`, undefined, API_BASE))
  },
  async createStaff(input: { name: string; email: string; password: string; role: InstitutionalRole; institutionalPosition?: InstitutionalPosition }): Promise<InstitutionalAccount> {
    const account = parseInstitutionalAccountResponse(await request('/accounts/staff', {
      method: 'POST',
      body: JSON.stringify({ name: input.name, email: input.email, password: input.password, role: input.role, ...(input.institutionalPosition ? { institutionalPosition: input.institutionalPosition } : {}) }),
    }, API_BASE))
    if (account.role !== input.role) throw new ApiError('The created account has an unexpected role.', { status: 502 })
    return account
  },
  async disableStaff(id: string): Promise<InstitutionalAccount> {
    assertInstitutionalAccountId(id)
    return parseInstitutionalAccountResponse(await request(`/accounts/staff/${encodeURIComponent(id)}/disable`, { method: 'PATCH' }, API_BASE))
  },
  async updatePosition(id: string, institutionalPosition: InstitutionalPosition | null): Promise<InstitutionalAccount> {
    assertInstitutionalAccountId(id)
    if (institutionalPosition !== null && !isInstitutionalPosition(institutionalPosition)) throw new ApiError('Select a valid institutional position.', { status: 400 })
    return parseInstitutionalAccountResponse(await request(`/accounts/staff/${encodeURIComponent(id)}/position`, {
      method: 'PATCH', body: JSON.stringify({ institutionalPosition }),
    }, API_BASE))
  },
}

export const renewalsApi = {
  async listMine(): Promise<RenewalRequest[]> {
    const body = await request('/renewals/me', undefined, API_BASE)
    if (!isRecord(body) || body.success !== true || !Array.isArray(body.data)) {
      throw new ApiError('The Student renewal history response is invalid.', { status: 502 })
    }
    return body.data.map(parseRenewalRequest)
  },
  async list(query: RenewalListQuery): Promise<RenewalListResult> {
    const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) })
    if (query.status) params.set('status', query.status)
    return parseRenewalList(await request(`/renewals?${params.toString()}`, undefined, API_BASE))
  },
  async get(id: string): Promise<RenewalRequest> {
    assertRenewalId(id)
    const body = await request(`/renewals/${encodeURIComponent(id)}`, undefined, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The renewal request detail response is invalid.', { status: 502 })
    return parseRenewalRequest(body.data)
  },
  async submit(input: RenewalSubmission): Promise<RenewalRequest> {
    return parseRenewalMutation(await request('/renewals', {
      method: 'POST',
      body: JSON.stringify({ requestedSession: input.requestedSession, proposedAccommodationEndDate: input.proposedAccommodationEndDate }),
    }, API_BASE))
  },
  async approve(id: string): Promise<RenewalRequest> {
    assertRenewalId(id)
    return parseRenewalMutation(await request(`/renewals/${encodeURIComponent(id)}/approve`, { method: 'POST' }, API_BASE))
  },
  async reject(id: string, reason: string): Promise<RenewalRequest> {
    assertRenewalId(id)
    if (typeof reason !== 'string' || !reason.trim()) throw new ApiError('A rejection reason is required.', { status: 400 })
    return parseRenewalMutation(await request(`/renewals/${encodeURIComponent(id)}/reject`, {
      method: 'POST', body: JSON.stringify({ reason: reason.trim() }),
    }, API_BASE))
  },
  async cancel(id: string): Promise<RenewalRequest> {
    assertRenewalId(id)
    return parseRenewalMutation(await request(`/renewals/${encodeURIComponent(id)}/cancel`, { method: 'POST' }, API_BASE))
  },
}

export const transfersApi = {
  async listMine(): Promise<TransferRequest[]> {
    const body = await request('/transfers/me', undefined, API_BASE)
    if (!isRecord(body) || body.success !== true || !Array.isArray(body.data)) {
      throw new ApiError('The Student transfer history response is invalid.', { status: 502 })
    }
    return body.data.map(parseTransferRequest)
  },
  async list(query: TransferListQuery): Promise<TransferListResult> {
    const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) })
    if (query.status) params.set('status', query.status)
    return parseTransferList(await request(`/transfers?${params.toString()}`, undefined, API_BASE))
  },
  async get(id: string): Promise<TransferRequest> {
    assertTransferId(id)
    const body = await request(`/transfers/${encodeURIComponent(id)}`, undefined, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The transfer request detail response is invalid.', { status: 502 })
    return parseTransferRequest(body.data)
  },
  async availableBeds(query: { page: number; limit: number }): Promise<TransferDestinationPage> {
    if (!isSafeInteger(query.page) || query.page < 1 || !isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100) {
      throw new ApiError('Transfer destination page must be positive and limit must be between 1 and 100.', { status: 400 })
    }
    const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) })
    return parseTransferDestinationPage(await request(`/transfers/available-beds?${params.toString()}`, undefined, API_BASE))
  },
  async submit(destinationBedId: string): Promise<TransferRequest> {
    if (!OBJECT_ID_PATTERN.test(destinationBedId)) throw new ApiError('A valid destination Bed ID is required.', { status: 400 })
    return parseTransferMutation(await request('/transfers', {
      method: 'POST', body: JSON.stringify({ destinationBedId }),
    }, API_BASE))
  },
  async approve(id: string): Promise<TransferRequest> {
    assertTransferId(id)
    return parseTransferMutation(await request(`/transfers/${encodeURIComponent(id)}/approve`, { method: 'POST' }, API_BASE))
  },
  async reject(id: string, reason: string): Promise<TransferRequest> {
    assertTransferId(id)
    if (typeof reason !== 'string' || !reason.trim()) throw new ApiError('A rejection reason is required.', { status: 400 })
    return parseTransferMutation(await request(`/transfers/${encodeURIComponent(id)}/reject`, {
      method: 'POST', body: JSON.stringify({ reason: reason.trim() }),
    }, API_BASE))
  },
  async cancel(id: string): Promise<TransferRequest> {
    assertTransferId(id)
    return parseTransferMutation(await request(`/transfers/${encodeURIComponent(id)}/cancel`, { method: 'POST' }, API_BASE))
  },
}

const parseNoticePage = (value: unknown): NoticePage => {
  if (!isRecord(value) || value.success !== true || !isSafeInteger(value.page) || !isSafeInteger(value.limit) || value.limit > 100 || !isSafeInteger(value.total) || !Array.isArray(value.data)) throw new ApiError('The notice list response is invalid.', { status: 502 })
  const data = value.data.map((item): Notice => {
    if (!isRecord(item) || typeof item._id !== 'string' || !OBJECT_ID_PATTERN.test(item._id) || typeof item.title !== 'string' || typeof item.body !== 'string' || !['General','Academic','Maintenance','Fees','Emergency'].includes(String(item.category)) || !['Normal','Important'].includes(String(item.priority)) || !['Draft','Published','Archived'].includes(String(item.status)) || !['all','roles'].includes(String(item.audienceType)) || !Array.isArray(item.audienceRoles) || !validNullableDate(item.publishedAt) || !validNullableDate(item.expiresAt) || typeof item.createdAt !== 'string' || typeof item.updatedAt !== 'string') throw new ApiError('The notice service returned an invalid record.', { status: 502 })
    return item as unknown as Notice
  })
  return { page: value.page, limit: value.limit, total: value.total, data }
}
const parseNoticeRecord = (value: unknown): Notice => parseNoticePage({ success: true, page: 1, limit: 1, total: 1, data: [value] }).data[0]

export const noticesApi = {
  async list(page = 1, limit = 20): Promise<NoticePage> { return parseNoticePage(await request(`/notices?page=${page}&limit=${limit}`, undefined, API_BASE)) },
  async manage(page = 1, limit = 25, status?: NoticeStatus): Promise<NoticePage> { const q = new URLSearchParams({ page: String(page), limit: String(limit) }); if (status) q.set('status', status); return parseNoticePage(await request(`/notices/manage?${q}`, undefined, API_BASE)) },
  async create(input: NoticeInput): Promise<Notice> { const body = await request('/notices', { method: 'POST', body: JSON.stringify(input) }, API_BASE); return parseNoticeRecord(body.data) },
  async edit(id: string, input: NoticeInput): Promise<Notice> { assertVisitorId(id); const body = await request(`/notices/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }, API_BASE); return parseNoticeRecord(body.data) },
  async publish(id: string): Promise<Notice> { assertVisitorId(id); const body = await request(`/notices/${encodeURIComponent(id)}/publish`, { method: 'POST' }, API_BASE); return parseNoticeRecord(body.data) },
  async archive(id: string): Promise<Notice> { assertVisitorId(id); const body = await request(`/notices/${encodeURIComponent(id)}/archive`, { method: 'POST' }, API_BASE); return parseNoticeRecord(body.data) },
}

const COMPLAINT_CATEGORIES: ReadonlySet<string> = new Set(['Safety and Security', 'Conduct and Interpersonal', 'Student Welfare', 'Hostel Administration', 'Other'])
const COMPLAINT_STATUSES: ReadonlySet<string> = new Set(['Submitted', 'In Progress', 'Awaiting Student', 'Resolved', 'Closed', 'Cancelled', 'Rejected'])
const assertComplaintId = (id: string) => {
  if (typeof id !== 'string' || !OBJECT_ID_PATTERN.test(id)) throw new ApiError('A valid complaint ID is required.', { status: 400 })
}
const validOptionalDate = (value: unknown): boolean => value === undefined || value === null || validDateString(value)
const validOptionalText = (value: unknown): boolean => value === undefined || value === null || typeof value === 'string'

function parseComplaintRecord(value: unknown): Complaint {
  if (!isRecord(value) || typeof value._id !== 'string' || !OBJECT_ID_PATTERN.test(value._id)
    || typeof value.subject !== 'string' || typeof value.description !== 'string'
    || typeof value.category !== 'string' || !COMPLAINT_CATEGORIES.has(value.category)
    || typeof value.status !== 'string' || !COMPLAINT_STATUSES.has(value.status)
    || !validDateString(value.createdAt) || !validDateString(value.updatedAt)
    || !validOptionalText(value.location)) {
    throw new ApiError('The complaint service returned an invalid complaint record.', { status: 502 })
  }
  const optionalIds = ['studentId', 'createdBy', 'updatedBy', 'assignedTo', 'assignedBy', 'informationRequestedBy', 'resolvedBy', 'rejectedBy', 'cancelledBy', 'closedBy'] as const
  if (optionalIds.some((key) => value[key] !== undefined && !nullableString(value[key]))) throw new ApiError('The complaint service returned invalid complaint metadata.', { status: 502 })
  const optionalDates = ['assignedAt', 'informationRequestedAt', 'resolvedAt', 'rejectedAt', 'cancelledAt', 'closedAt', 'resolutionDueAt'] as const
  if (optionalDates.some((key) => !validOptionalDate(value[key]))) throw new ApiError('The complaint service returned invalid complaint dates.', { status: 502 })
  const nullableTextFields = ['informationRequest', 'resolutionNotes', 'rejectionReason', 'reopeningReason'] as const
  if (nullableTextFields.some((key) => !validOptionalText(value[key]))) throw new ApiError('The complaint service returned invalid complaint communication.', { status: 502 })
    if (!Array.isArray(value.responses) || !Array.isArray(value.statusHistory) || !Array.isArray(value.resolutionHistory)) {
      throw new ApiError('The complaint service returned invalid complaint history.', { status: 502 })
    }
    const responses = (value.responses as unknown[]).map((item): ComplaintResponseEntry => {
    if (!isRecord(item) || typeof item.content !== 'string' || !validDateString(item.createdAt)
      || !validOptionalText(item.authorRole) || !validOptionalText(item.authorId)) throw new ApiError('The complaint response history is invalid.', { status: 502 })
    return { content: item.content, createdAt: item.createdAt, ...(typeof item.authorId === 'string' ? { authorId: item.authorId } : {}), ...(typeof item.authorRole === 'string' ? { authorRole: item.authorRole as AuthUserRole } : {}) }
  })
    const statusHistory = (value.statusHistory as unknown[]).map((item): ComplaintHistoryEntry => {
    if (!isRecord(item) || !COMPLAINT_STATUSES.has(String(item.toStatus))
      || (item.fromStatus !== null && item.fromStatus !== undefined && !COMPLAINT_STATUSES.has(String(item.fromStatus)))
      || !validOptionalText(item.actorRole) || !validDateString(item.at)
      || !validOptionalText(item.reason) || !validOptionalText(item.content) || !validOptionalText(item.resolutionNotes)) {
      throw new ApiError('The complaint status history is invalid.', { status: 502 })
    }
    return { fromStatus: (item.fromStatus ?? null) as ComplaintStatus | null, toStatus: item.toStatus as ComplaintStatus, actorRole: item.actorRole as AuthUserRole, at: item.at, ...(typeof item.reason === 'string' ? { reason: item.reason } : {}), ...(typeof item.content === 'string' ? { content: item.content } : {}), ...(typeof item.resolutionNotes === 'string' ? { resolutionNotes: item.resolutionNotes } : {}) }
  })
    const resolutionHistory = (value.resolutionHistory as unknown[]).map((item): ComplaintResolutionEntry => {
    if (!isRecord(item) || typeof item.notes !== 'string' || !validDateString(item.resolvedAt) || !validOptionalText(item.resolvedBy)) throw new ApiError('The complaint resolution history is invalid.', { status: 502 })
    return { notes: item.notes, resolvedAt: item.resolvedAt, ...(typeof item.resolvedBy === 'string' ? { resolvedBy: item.resolvedBy } : {}) }
  })
  if (value.internalNotes !== undefined && (!Array.isArray(value.internalNotes) || value.internalNotes.some((item) => !isRecord(item)
    || typeof item.content !== 'string' || typeof item.authorId !== 'string' || !['admin', 'warden'].includes(String(item.authorRole)) || !validDateString(item.createdAt)))) {
    throw new ApiError('The complaint internal-note history is invalid.', { status: 502 })
  }
  if (value.assignmentHistory !== undefined && (!Array.isArray(value.assignmentHistory) || value.assignmentHistory.some((item) => !isRecord(item)
    || typeof item.assigneeId !== 'string' || typeof item.assignedBy !== 'string' || !validDateString(item.assignedAt)))) {
    throw new ApiError('The complaint assignment history is invalid.', { status: 502 })
  }
  if (value.deadlineHistory !== undefined && (!Array.isArray(value.deadlineHistory) || value.deadlineHistory.some((item) => !isRecord(item)
    || !validDateString(item.previousDueAt) || !validDateString(item.dueAt) || !validDateString(item.changedAt)
    || typeof item.reason !== 'string' || typeof item.changedBy !== 'string'))) {
    throw new ApiError('The complaint deadline history is invalid.', { status: 502 })
  }
  return {
    ...value as unknown as Complaint,
    responses,
    statusHistory,
    resolutionHistory,
    ...(Array.isArray(value.internalNotes) ? { internalNotes: value.internalNotes as ComplaintInternalNote[] } : {}),
    ...(Array.isArray(value.assignmentHistory) ? { assignmentHistory: value.assignmentHistory as ComplaintAssignmentEntry[] } : {}),
  }
}

function parseComplaintPage(value: unknown): ComplaintPage {
  if (!isRecord(value) || value.success !== true || !isSafeInteger(value.page) || value.page < 1
    || !isSafeInteger(value.limit) || value.limit < 1 || value.limit > 100
    || !isSafeInteger(value.total) || value.total < 0 || !isSafeInteger(value.count) || value.count < 0
    || !Array.isArray(value.data) || value.data.length > value.limit) {
    throw new ApiError('The complaint list response is invalid.', { status: 502 })
  }
  return { page: value.page, limit: value.limit, total: value.total, count: value.count, data: value.data.map(parseComplaintRecord) }
}

function parseComplaintMutation(value: unknown): Complaint {
  if (!isRecord(value) || value.success !== true) throw new ApiError('The complaint service returned an invalid response.', { status: 502 })
  return parseComplaintRecord(value.data)
}

const complaintPageQuery = (query: ComplaintListQuery) => {
  if (!isSafeInteger(query.page) || query.page < 1 || !isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100) {
    throw new ApiError('Complaint page must be positive and limit must be between 1 and 100.', { status: 400 })
  }
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) })
  if (query.status) params.set('status', query.status)
  if (query.category) params.set('category', query.category)
  return params.toString()
}

export const complaintsApi = {
  async listMine(page = 1, limit = 25): Promise<ComplaintPage> { return parseComplaintPage(await request(`/complaints/me?page=${page}&limit=${limit}`, undefined, API_BASE)) },
  async listManaged(query: ComplaintListQuery): Promise<ComplaintPage> { return parseComplaintPage(await request(`/complaints/manage?${complaintPageQuery(query)}`, undefined, API_BASE)) },
  async get(id: string): Promise<Complaint> { assertComplaintId(id); const body = await request(`/complaints/${encodeURIComponent(id)}`, undefined, API_BASE); if (!isRecord(body) || body.success !== true) throw new ApiError('The complaint detail response is invalid.', { status: 502 }); return parseComplaintRecord(body.data) },
  async eligibleAssignees(): Promise<ComplaintAssignee[]> {
    const body = await request('/complaints/manage/assignees', undefined, API_BASE)
    if (!isRecord(body) || body.success !== true || !Array.isArray(body.data) || body.data.length > 100) throw new ApiError('The complaint assignee response is invalid.', { status: 502 })
    return body.data.map((item) => {
      if (!isRecord(item) || typeof item._id !== 'string' || !OBJECT_ID_PATTERN.test(item._id) || typeof item.name !== 'string'
        || typeof item.email !== 'string' || !['admin', 'warden'].includes(String(item.role))) throw new ApiError('The complaint assignee response is invalid.', { status: 502 })
      return item as unknown as ComplaintAssignee
    })
  },
  async submit(input: ComplaintSubmission): Promise<Complaint> { return parseComplaintMutation(await request('/complaints', { method: 'POST', body: JSON.stringify({ subject: input.subject, description: input.description, category: input.category, ...(input.location ? { location: input.location } : {}) }) }, API_BASE)) },
  async respond(id: string, content: string): Promise<Complaint> { assertComplaintId(id); return parseComplaintMutation(await request(`/complaints/${encodeURIComponent(id)}/respond`, { method: 'POST', body: JSON.stringify({ content }) }, API_BASE)) },
  async cancel(id: string, reason?: string): Promise<Complaint> { assertComplaintId(id); return parseComplaintMutation(await request(`/complaints/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: JSON.stringify(reason?.trim() ? { reason: reason.trim() } : {}) }, API_BASE)) },
  async acceptResolution(id: string): Promise<Complaint> { assertComplaintId(id); return parseComplaintMutation(await request(`/complaints/${encodeURIComponent(id)}/accept-resolution`, { method: 'POST' }, API_BASE)) },
  async reopen(id: string, reason: string): Promise<Complaint> { assertComplaintId(id); if (!reason.trim()) throw new ApiError('A reopening reason is required.', { status: 400 }); return parseComplaintMutation(await request(`/complaints/${encodeURIComponent(id)}/reopen`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }, API_BASE)) },
  async assign(id: string, assigneeId: string): Promise<Complaint> { assertComplaintId(id); if (!OBJECT_ID_PATTERN.test(assigneeId)) throw new ApiError('Choose an eligible Admin or Warden assignee.', { status: 400 }); return parseComplaintMutation(await request(`/complaints/manage/${encodeURIComponent(id)}/assign`, { method: 'POST', body: JSON.stringify({ assigneeId }) }, API_BASE)) },
  async extendDeadline(id: string, dueAt: string, reason: string): Promise<Complaint> { assertComplaintId(id); if (!reason.trim() || !validDateString(dueAt)) throw new ApiError('A valid deadline and reason are required.', { status: 400 }); return parseComplaintMutation(await request(`/complaints/manage/${encodeURIComponent(id)}/extend-deadline`, { method: 'POST', body: JSON.stringify({ dueAt, reason: reason.trim() }) }, API_BASE)) },
  async start(id: string): Promise<Complaint> { assertComplaintId(id); return parseComplaintMutation(await request(`/complaints/manage/${encodeURIComponent(id)}/start`, { method: 'POST' }, API_BASE)) },
  async requestInformation(id: string, content: string): Promise<Complaint> { assertComplaintId(id); if (!content.trim()) throw new ApiError('Information request content is required.', { status: 400 }); return parseComplaintMutation(await request(`/complaints/manage/${encodeURIComponent(id)}/request-information`, { method: 'POST', body: JSON.stringify({ content: content.trim() }) }, API_BASE)) },
  async addInternalNote(id: string, content: string): Promise<Complaint> { assertComplaintId(id); if (!content.trim()) throw new ApiError('Internal note content is required.', { status: 400 }); return parseComplaintMutation(await request(`/complaints/manage/${encodeURIComponent(id)}/internal-notes`, { method: 'POST', body: JSON.stringify({ content: content.trim() }) }, API_BASE)) },
  async resolve(id: string, resolutionNotes: string): Promise<Complaint> { assertComplaintId(id); if (!resolutionNotes.trim()) throw new ApiError('Resolution notes are required.', { status: 400 }); return parseComplaintMutation(await request(`/complaints/manage/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify({ resolutionNotes: resolutionNotes.trim() }) }, API_BASE)) },
  async reject(id: string, reason: string): Promise<Complaint> { assertComplaintId(id); if (!reason.trim()) throw new ApiError('A rejection reason is required.', { status: 400 }); return parseComplaintMutation(await request(`/complaints/manage/${encodeURIComponent(id)}/reject`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }, API_BASE)) },
}

export const visitorsApi = {
  async searchEligibleHosts(query: string): Promise<VisitorHostStudent[]> {
    const search = query.trim()
    if ([...search].length < 2 || [...search].length > 80) throw new ApiError('Search using 2 to 80 characters.', { status: 400 })
    return parseVisitorHostStudents(await request(`/visitors/eligible-hosts?q=${encodeURIComponent(search)}`, undefined, API_BASE))
  },
  async listMine(): Promise<VisitorVisit[]> {
    const body = await request('/visitors/me', undefined, API_BASE)
    if (!isRecord(body) || body.success !== true || !Array.isArray(body.data) || body.data.length > 100) {
      throw new ApiError('The Student visitor history response is invalid.', { status: 502 })
    }
    return body.data.map(parseVisitorVisit)
  },
  async list(query: VisitorListQuery): Promise<VisitorListResult> {
    if (!isSafeInteger(query.page) || query.page < 1 || !isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100) {
      throw new ApiError('Visitor page must be positive and limit must be between 1 and 100.', { status: 400 })
    }
    const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) })
    if (query.status) params.set('status', query.status)
    if (query.studentId) {
      if (!OBJECT_ID_PATTERN.test(query.studentId)) throw new ApiError('A canonical Student ID is required.', { status: 400 })
      params.set('studentId', query.studentId)
    }
    for (const key of ['from', 'to'] as const) {
      const date = query[key]
      if (date !== undefined) {
        if (!date || !Number.isFinite(Date.parse(date))) throw new ApiError(`The ${key} visitor date filter is invalid.`, { status: 400 })
        params.set(key, date)
      }
    }
    return parseVisitorList(await request(`/visitors?${params.toString()}`, undefined, API_BASE))
  },
  async get(id: string): Promise<VisitorVisit> {
    assertVisitorId(id)
    const body = await request(`/visitors/${encodeURIComponent(id)}`, undefined, API_BASE)
    if (!isRecord(body) || body.success !== true) throw new ApiError('The visitor detail response is invalid.', { status: 502 })
    return parseVisitorVisit(body.data)
  },
  async registerStudent(input: StudentVisitorRegistration): Promise<VisitorVisit> {
    return parseVisitorMutation(await request('/visitors', {
      method: 'POST', body: JSON.stringify({
        visitorName: input.visitorName,
        ...(input.visitorPhone?.trim() ? { visitorPhone: input.visitorPhone.trim() } : {}),
        purpose: input.purpose,
        expectedArrivalAt: input.expectedArrivalAt,
        ...(input.expectedDepartureAt ? { expectedDepartureAt: input.expectedDepartureAt } : {}),
      }),
    }, API_BASE))
  },
  async registerWalkIn(input: WalkInVisitorRegistration): Promise<VisitorVisit> {
    if (!OBJECT_ID_PATTERN.test(input.studentId)) throw new ApiError('A canonical Student ID is required for walk-in registration.', { status: 400 })
    return parseVisitorMutation(await request('/visitors', {
      method: 'POST', body: JSON.stringify({
        studentId: input.studentId,
        visitorName: input.visitorName,
        ...(input.visitorPhone?.trim() ? { visitorPhone: input.visitorPhone.trim() } : {}),
        purpose: input.purpose,
        ...(input.expectedArrivalAt ? { expectedArrivalAt: input.expectedArrivalAt } : {}),
        ...(input.expectedDepartureAt ? { expectedDepartureAt: input.expectedDepartureAt } : {}),
      }),
    }, API_BASE))
  },
  async checkIn(id: string): Promise<VisitorVisit> {
    assertVisitorId(id)
    return parseVisitorMutation(await request(`/visitors/${encodeURIComponent(id)}/check-in`, { method: 'POST' }, API_BASE))
  },
  async checkOut(id: string): Promise<VisitorVisit> {
    assertVisitorId(id)
    return parseVisitorMutation(await request(`/visitors/${encodeURIComponent(id)}/check-out`, { method: 'POST' }, API_BASE))
  },
  async deny(id: string, reason: string): Promise<VisitorVisit> {
    assertVisitorId(id)
    if (typeof reason !== 'string' || !reason.trim()) throw new ApiError('A denial reason is required.', { status: 400 })
    return parseVisitorMutation(await request(`/visitors/${encodeURIComponent(id)}/deny`, {
      method: 'POST', body: JSON.stringify({ reason: reason.trim() }),
    }, API_BASE))
  },
  async cancel(id: string): Promise<VisitorVisit> {
    assertVisitorId(id)
    return parseVisitorMutation(await request(`/visitors/${encodeURIComponent(id)}/cancel`, { method: 'POST' }, API_BASE))
  },
}

export const checkInApi = {
  async list(): Promise<CheckInRecord[]> {
    const b = await request('/checkin', undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
  async checkIn(input: { studentId: string; date: string; idDocument: string; roomNumber: string; bedId: string; notes: string }): Promise<{ message: string; data: CheckInRecord }> {
    return request('/checkin/in', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
  },
  async checkOut(input: { studentId: string; date: string; keysReturned: boolean; condition: string; notes: string }): Promise<{ message: string; data: CheckInRecord }> {
    return request('/checkin/out', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
  },
}

export const paymentsApi = {
  async list(): Promise<Payment[]> {
    const b = await request('/payments', undefined, API_BASE)
    return (Array.isArray(b?.data) ? b.data : []).map(normalizePayment)
  },
  async create(input: { student: string; reg: string; description: string; amount: number; date: string; status: Payment['status'] }): Promise<Payment> {
    const b = await request('/payments', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return normalizePayment(b.data)
  },
  async updateStatus(id: string, status: Payment['status']): Promise<Payment> {
    const b = await request(`/payments/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) }, API_BASE)
    return normalizePayment(b.data)
  },
}

export const maintenanceApi = {
  async list(): Promise<Ticket[]> {
    const b = await request('/maintenance', undefined, API_BASE)
    return (Array.isArray(b?.data) ? b.data : []).map(normalizeTicket)
  },
  async create(input: { room: string; issue: string; priority: Ticket['priority']; notes?: string }): Promise<Ticket> {
    const b = await request('/maintenance', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return normalizeTicket(b.data)
  },
  async createForStudent(input: { room: string; issue: string; notes?: string }): Promise<Ticket> {
    const b = await request('/maintenance', { method: 'POST', body: JSON.stringify(input) }, API_BASE)
    return normalizeTicket(b.data)
  },
  async update(id: string, input: Partial<Ticket>): Promise<Ticket> {
    const b = await request(`/maintenance/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }, API_BASE)
    return normalizeTicket(b.data)
  },
  async cancel(id: string): Promise<Ticket> {
    const b = await request(`/maintenance/${encodeURIComponent(id)}/cancel`, { method: 'PATCH' }, API_BASE)
    return normalizeTicket(b.data)
  },
}

export const activityApi = {
  async list(limit = 50): Promise<ActivityItem[]> {
    const b = await request(`/activity?limit=${encodeURIComponent(String(limit))}`, undefined, API_BASE)
    return Array.isArray(b?.data) ? b.data : []
  },
}
