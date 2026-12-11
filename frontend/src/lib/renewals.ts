import type { Allotment, RenewalRequest, RenewalSubmission } from './api'
import { fmtDate } from './sample.ts'

export const canViewRenewals = (role: string | undefined) =>
  role === 'student' || role === 'admin' || role === 'warden' || role === 'office_staff'

export const canDecideRenewals = (role: string | undefined) => role === 'admin' || role === 'warden'

export const canSubmitRenewal = (role: string | undefined, allotment: Allotment | null) =>
  role === 'student' && allotment?.status === 'active' && allotment.assignmentResolution === 'verified'

export const canSubmitRenewalRequest = (role: string | undefined, allotment: Allotment | null, activeSessionName: string | null | undefined, sessionLoading: boolean) =>
  canSubmitRenewal(role, allotment) && !sessionLoading && typeof activeSessionName === 'string' && activeSessionName.length > 0

export const canCancelRenewal = (role: string | undefined, request: RenewalRequest) =>
  role === 'student' && request.status === 'Pending'

export const canDecideRenewal = (role: string | undefined, request: RenewalRequest) =>
  canDecideRenewals(role) && request.status === 'Pending'

export function createRenewalActionGate() {
  let active = false
  return {
    acquire() {
      if (active) return false
      active = true
      return true
    },
    release() { active = false },
  }
}

export function validateRenewalInput(session: string, endDate: string): string | null {
  const normalizedSession = session.trim()
  if (!normalizedSession) return 'Enter the requested academic session.'
  if (normalizedSession.length > 100) return 'The academic session must be 100 characters or fewer.'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return 'Choose a valid accommodation end date.'
  const parsed = new Date(`${endDate}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== endDate) return 'Choose a valid accommodation end date.'
  return null
}

export const renewalSubmissionPayload = (session: string, endDate: string): RenewalSubmission => ({
  requestedSession: session.trim(),
  proposedAccommodationEndDate: endDate,
})

const STATUS_TONES: Record<RenewalRequest['status'], 'amber' | 'green' | 'red' | 'slate'> = {
  Pending: 'amber', Approved: 'green', Rejected: 'red', Cancelled: 'slate',
}
export const renewalStatusTone = (status: RenewalRequest['status']) => STATUS_TONES[status]

export const accommodationEndDateLabel = (value: string | null | undefined) =>
  value ? fmtDate(value.slice(0, 10)) : 'Not recorded'
