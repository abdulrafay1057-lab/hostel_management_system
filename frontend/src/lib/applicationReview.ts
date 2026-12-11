import type { ApplicationListQuery, ApplicationReviewInput, ApplicationStatus, ReviewerApplication, Student } from './api.ts'

export const APPLICATION_PAGE_SIZE = 25

export function canReviewApplications(role: string | undefined): boolean {
  return role === 'admin' || role === 'warden' || role === 'office_staff'
}

export function applicationDetailsReadyForMutation(state: {
  application: ReviewerApplication | null
  loading: boolean
  refreshing: boolean
  loadError: string
  refreshError: string
}): boolean {
  return Boolean(state.application)
    && !state.loading
    && !state.refreshing
    && !state.loadError
    && !state.refreshError
}

export function canDecideApplications(role: string | undefined): boolean {
  return role === 'admin' || role === 'warden'
}

export function canAdministerApplicationCredentials(role: string | undefined): boolean {
  return role === 'admin'
}

export function validApplicationId(id: string): boolean {
  return /^[a-f\d]{24}$/i.test(id)
}

export function normalizeSessionFilter(value: string): string | null {
  const normalized = value.trim().replace(/\s+/g, ' ')
  const match = /^(Fall|Spring) ([1-9]\d{3})$/i.exec(normalized)
  if (!match) return null
  const season = match[1].toLowerCase() === 'fall' ? 'Fall' : 'Spring'
  return `${season} ${match[2]}`
}

export function buildApplicationListQuery(input: {
  page: number
  status: ApplicationStatus | ''
  academicSession: string
}): ApplicationListQuery | null {
  if (!Number.isSafeInteger(input.page) || input.page < 1) return null
  const session = input.academicSession.trim() ? normalizeSessionFilter(input.academicSession) : undefined
  if (input.academicSession.trim() && !session) return null
  return {
    page: input.page,
    limit: APPLICATION_PAGE_SIZE,
    ...(input.status ? { status: input.status } : {}),
    ...(session ? { academicSession: session } : {}),
  }
}

export function startReviewPayload(): ApplicationReviewInput {
  return { status: 'Under Review' }
}

export function validateReviewNote(note: string): string | null {
  const value = note.trim()
  return value.length >= 1 && value.length <= 1000 ? null : 'Internal notes must contain 1 to 1000 characters.'
}

export function validateVerificationEvidence(value: string, confirmed: boolean): string | null {
  const evidence = value.trim()
  if (!confirmed) return 'Confirm that identity was independently checked against a trustworthy institutional record.'
  if (evidence.length < 3 || evidence.length > 300) return 'Provide a brief evidence description of 3 to 300 characters.'
  if (/[\u0000-\u001f\u007f]/.test(evidence) || /[^\s@]+@[^\s@]+\.[^\s@]+/.test(evidence) || /\d{7,}/.test(evidence)) {
    return 'Do not include email addresses, long numeric identifiers, or control characters in the evidence description.'
  }
  return null
}

export function verificationPayload(evidenceDescription: string): ApplicationReviewInput {
  return { identityVerification: { confirmed: true, evidenceDescription: evidenceDescription.trim() } }
}

export type ApprovalMode = 'new-student' | 'existing-student' | ''
export type ApplicationDecisionPayload = { decision: 'approve' } | { decision: 'approve'; studentId: string } | { decision: 'reject'; rejectionReason: string }

export function approvalPayload(mode: ApprovalMode, studentId: string): ApplicationDecisionPayload | null {
  if (mode === 'new-student') return { decision: 'approve' }
  if (mode === 'existing-student' && validApplicationId(studentId)) return { decision: 'approve', studentId }
  return null
}

export function rejectionPayload(reason: string): ApplicationDecisionPayload | null {
  const rejectionReason = reason.trim()
  return rejectionReason.length >= 1 && rejectionReason.length <= 1000
    ? { decision: 'reject', rejectionReason }
    : null
}

export function eligibleStudents(students: Student[]): Student[] {
  return students.filter((student) => student.isArchived !== true)
}

export function canStartReview(application: ReviewerApplication): boolean {
  return application.status === 'Pending'
}

export function canAddReviewNote(application: ReviewerApplication): boolean {
  return application.status === 'Under Review' && application.reviewNotes.length < 20
}

export function canVerifyApplication(application: ReviewerApplication): boolean {
  return application.status === 'Under Review'
    && application.identityVerificationState !== 'verified'
    && application.identityVerificationHistory.length < 50
}

export function hasCurrentVerification(application: ReviewerApplication): boolean {
  return application.status === 'Under Review'
    && application.identityVerificationState === 'verified'
    && !!application.identityVerifiedBy
    && !!application.identityVerifiedAt
    && !!application.identityVerificationDescription
}

export function canApproveApplication(application: ReviewerApplication, role: string | undefined): boolean {
  return canDecideApplications(role) && hasCurrentVerification(application)
}

export function canRejectApplication(application: ReviewerApplication, role: string | undefined): boolean {
  return canDecideApplications(role) && application.status === 'Under Review'
}

export type AdministrativeApplicationAction = 'recovery' | 'correction'

function nonSensitiveApplicationText(value: string, maximum: number): string | null {
  const normalized = value.normalize('NFKC').trim()
  const digits = (normalized.match(/\d/g) ?? []).length
  if (normalized.length < 3 || normalized.length > maximum
    || /[\u0000-\u001f\u007f]/.test(normalized)
    || /[^\s@]+@[^\s@]+\.[^\s@]+/.test(normalized)
    || digits >= 7
    || /hmsa_v1\.|sha256:[a-f\d]{64}|HMA-[A-F\d]{32}/i.test(normalized)) return null
  return normalized
}

export type RecoveryVerificationInput = {
  identityVerification: {
    confirmed: true
    applicantMatchConfirmed: true
    evidenceDescription: string
  }
}

export type VerificationCorrectionInput = {
  confirmedPreviousVerificationErroneous: true
  correctionReason: string
  freshEvidenceDescription: string
}

export function validateRecoveryEvidence(value: string): string | null {
  return nonSensitiveApplicationText(value, 300)
    ? null
    : 'Evidence must be 3 to 300 characters and must not contain contact details, long numeric identifiers, or credential material.'
}

export function recoveryPayload(input: {
  identityConfirmed: boolean
  applicantMatchConfirmed: boolean
  finalConfirmation: boolean
  evidenceDescription: string
}): RecoveryVerificationInput | null {
  const evidenceDescription = nonSensitiveApplicationText(input.evidenceDescription, 300)
  if (!input.identityConfirmed || !input.applicantMatchConfirmed || !input.finalConfirmation || !evidenceDescription) return null
  return { identityVerification: { confirmed: true, applicantMatchConfirmed: true, evidenceDescription } }
}

export function validateCorrectionText(value: string, field: 'reason' | 'evidence'): string | null {
  const maximum = field === 'reason' ? 500 : 300
  return nonSensitiveApplicationText(value, maximum)
    ? null
    : `${field === 'reason' ? 'Correction reason' : 'Fresh evidence'} must be 3 to ${maximum} characters and must not contain contact details, long numeric identifiers, or credential material.`
}

export function verificationCorrectionPayload(input: {
  confirmedErroneous: boolean
  correctionReason: string
  freshEvidenceDescription: string
}): VerificationCorrectionInput | null {
  const correctionReason = nonSensitiveApplicationText(input.correctionReason, 500)
  const freshEvidenceDescription = nonSensitiveApplicationText(input.freshEvidenceDescription, 300)
  if (!input.confirmedErroneous || !correctionReason || !freshEvidenceDescription) return null
  return { confirmedPreviousVerificationErroneous: true, correctionReason, freshEvidenceDescription }
}

export function hasVerifiedCorrectionMetadata(application: ReviewerApplication): boolean {
  return application.identityVerificationState === 'verified'
    && !!application.identityVerifiedBy
    && !!application.identityVerifiedAt
    && !!application.identityVerificationDescription
}

export function canCorrectVerification(application: ReviewerApplication, role: string | undefined): boolean {
  return canAdministerApplicationCredentials(role)
    && (application.status === 'Under Review' || application.status === 'Rejected')
    && hasVerifiedCorrectionMetadata(application)
    && application.identityVerificationHistory.length < 50
}

export function administrativeApplicationActionError(error: unknown, action: AdministrativeApplicationAction): string {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined
  if (status === 400) return error instanceof Error ? error.message : 'The administrative confirmation or evidence is invalid.'
  if (status === 403) return 'Only an authorized Admin can perform this operation.'
  if (status === 404) return 'This application could not be found. Refresh the details before continuing.'
  if (status === 409) {
    return action === 'recovery'
      ? 'The application credential changed or recovery was refused. Refresh the record and independently verify the claimant again before any new recovery attempt.'
      : 'The application changed or is not eligible for correction. Its authoritative state will be refreshed; no ownership transfer was attempted.'
  }
  if (status === 429) return 'Too many credential recovery attempts. Wait before trying again; no automatic retry was made.'
  if (status === 500 || status === 502 || status === 503
    || (error && typeof error === 'object' && 'network' in error && error.network === true)) {
    return action === 'recovery'
      ? 'The recovery outcome could not be confirmed and no replacement secret was disclosed. Do not assume the credential state. Independently verify the claimant again before a fresh recovery; no automatic retry was made.'
      : 'The correction outcome could not be confirmed. Refresh the application before deciding what to do next; no automatic retry or ownership transfer was made.'
  }
  return action === 'recovery'
    ? 'The recovery result could not be confirmed. No secret was displayed; independently verify the claimant before a fresh recovery.'
    : 'The correction result could not be confirmed. Refresh the application before continuing.'
}

export function applicationActionError(error: unknown, action: 'review' | 'verification' | 'approval' | 'rejection'): string {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  if (action === 'verification' && status === 409 && code === 'VERIFIED_IDENTITY_CONFLICT') {
    return 'This identity and academic session has a verified reservation. Keep this application Under Review and refer it to an Admin for investigation. No automatic transfer or retry was attempted.'
  }
  if (status === 400) return error instanceof Error ? error.message : 'Review details are invalid.'
  if (status === 403) return 'Your account is not authorized to perform this application action.'
  if (status === 404) return 'This application could not be found. Refresh the details or return to the list.'
  if (status === 409) return 'The application changed or a review limit was reached. Its current state will be refreshed before another action.'
  if (status === 429) return 'Too many requests. Wait before trying again.'
  if (status === 503) return 'Application services are temporarily unavailable. The result may need confirmation; refresh before retrying.'
  if (status === 500 || status === 502 || (error && typeof error === 'object' && 'network' in error && error.network === true)) {
    return 'The action outcome could not be confirmed. Refresh the application before deciding whether to try again.'
  }
  return error instanceof Error ? error.message : 'The application action could not be completed.'
}

export type PendingActionLock = { current: boolean }
export function acquireAction(lock: PendingActionLock): boolean {
  if (lock.current) return false
  lock.current = true
  return true
}
export function releaseAction(lock: PendingActionLock): void { lock.current = false }

export function createRequestEpoch() {
  let current = 0
  return {
    next: () => ++current,
    invalidate: () => { current += 1 },
    isCurrent: (value: number) => value === current,
  }
}
