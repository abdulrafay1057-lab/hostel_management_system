import type { AuthUserRole, Complaint, ComplaintStatus } from './api'
import { countdown } from './countdown.ts'

export const complaintDeadline = (complaint: Pick<Complaint, 'status' | 'resolutionDueAt' | 'resolvedAt' | 'cancelledAt' | 'closedAt' | 'rejectedAt'>, now: number) => {
  if (!complaint.resolutionDueAt) return null
  const remaining = countdown(complaint.resolutionDueAt, now)
  if (!remaining) return null
  const stopped = ['Resolved', 'Closed', 'Cancelled', 'Rejected'].includes(complaint.status)
  if (stopped) return { label: complaint.status === 'Resolved' || complaint.status === 'Closed' ? 'Resolved' : complaint.status, tone: 'green' as const, stopped: true }
  return { label: remaining.expired ? 'Overdue' : remaining.label, tone: remaining.tone, stopped: false }
}

export const COMPLAINT_CATEGORIES = [
  'Safety and Security', 'Conduct and Interpersonal', 'Student Welfare', 'Hostel Administration', 'Other',
] as const

export const canViewComplaints = (role: string | undefined): boolean => role === 'student' || role === 'admin' || role === 'warden'
export const canManageComplaints = (role: string | undefined): boolean => role === 'admin' || role === 'warden'

export const complaintActions = (role: AuthUserRole | undefined, complaint: Pick<Complaint, 'status'>) => {
  const student = role === 'student'
  const manager = canManageComplaints(role)
  const status = complaint.status
  return {
    respond: student && status === 'Awaiting Student',
    cancel: student && status === 'Submitted',
    acceptResolution: student && status === 'Resolved',
    reopen: student && status === 'Resolved',
    assign: manager && ['Submitted', 'In Progress', 'Awaiting Student'].includes(status),
    start: manager && status === 'Submitted',
    requestInformation: manager && status === 'In Progress',
    resolve: manager && status === 'In Progress',
    reject: manager && ['Submitted', 'In Progress', 'Awaiting Student'].includes(status),
    addInternalNote: manager && !['Closed', 'Cancelled', 'Rejected'].includes(status),
  }
}

export const complaintStatusTone = (status: ComplaintStatus) => status === 'Resolved' || status === 'Closed'
  ? 'green' : status === 'Rejected' || status === 'Cancelled' ? 'slate'
    : status === 'Awaiting Student' ? 'amber' : 'blue'

export function validateComplaintDraft(input: { subject: string; description: string; category: string; location: string }): string | null {
  if (!input.subject.trim()) return 'Enter a subject.'
  if ([...input.subject.trim()].length > 160) return 'Subject must be 160 characters or fewer.'
  if (!input.description.trim()) return 'Describe the complaint.'
  if ([...input.description.trim()].length > 10_000) return 'Description must be 10,000 characters or fewer.'
  if (!COMPLAINT_CATEGORIES.includes(input.category as (typeof COMPLAINT_CATEGORIES)[number])) return 'Choose a valid category.'
  if ([...input.location.trim()].length > 240) return 'Location must be 240 characters or fewer.'
  return null
}

export function createComplaintActionGate() {
  let busy = false
  return {
    acquire() { if (busy) return false; busy = true; return true },
    release() { busy = false },
  }
}

