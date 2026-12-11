import type { StudentVisitorRegistration, VisitorHostStudent, VisitorStatus, VisitorVisit, WalkInVisitorRegistration } from './api.ts'

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i

export function canViewVisitors(role: string | undefined): boolean {
  return ['student', 'admin', 'warden', 'office_staff', 'security_staff'].includes(role ?? '')
}

export function canRegisterVisitor(role: string | undefined): boolean {
  return canViewVisitors(role) && role !== 'office_staff'
}

export function canRegisterWalkIn(role: string | undefined): boolean {
  return role === 'admin' || role === 'warden' || role === 'security_staff'
}

export function selectedVisitorHostId(host: VisitorHostStudent): string {
  if (!OBJECT_ID_PATTERN.test(host.studentId)) throw new Error('The selected host Student ID is invalid.')
  return host.studentId
}

export function visitorHostDisplay(host: VisitorVisit['hostStudent']): { name: string; registrationNumber: string } {
  return host
    ? { name: host.name, registrationNumber: host.registrationNumber }
    : { name: 'Host details unavailable', registrationNumber: '' }
}

export function canCheckInVisitor(role: string | undefined, visit: VisitorVisit): boolean {
  return ['admin', 'warden', 'security_staff'].includes(role ?? '') && visit.status === 'Pending'
}

export function canCheckOutVisitor(role: string | undefined, visit: VisitorVisit): boolean {
  return ['admin', 'warden', 'security_staff'].includes(role ?? '') && visit.status === 'Checked In'
}

export function canDenyVisitor(role: string | undefined, visit: VisitorVisit): boolean {
  return ['admin', 'warden', 'security_staff'].includes(role ?? '') && visit.status === 'Pending'
}

export function canCancelVisitor(role: string | undefined, visit: VisitorVisit): boolean {
  return (role === 'student' || role === 'admin' || role === 'warden') && visit.status === 'Pending'
}

export function visitorStatusTone(status: VisitorStatus): string {
  if (status === 'Checked Out') return 'green'
  if (status === 'Checked In') return 'blue'
  if (status === 'Denied') return 'red'
  if (status === 'Cancelled') return 'slate'
  return 'amber'
}

export function campusDateTimeToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) return null
  const normalized = value.length === 16 ? `${value}:00` : value
  const date = new Date(`${normalized}+05:00`)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export type VisitorRegistrationDraft = {
  studentId?: string
  visitorName: string
  visitorPhone: string
  purpose: string
  expectedArrivalAt: string
  expectedDepartureAt: string
}

export function validateVisitorRegistrationDraft(draft: VisitorRegistrationDraft, { walkIn = false } = {}): string | null {
  if (walkIn && !OBJECT_ID_PATTERN.test(draft.studentId ?? '')) return 'Select an eligible host Student.'
  if (!draft.visitorName.trim()) return 'Visitor name is required.'
  if ([...draft.visitorName.trim()].length > 120) return 'Visitor name must not exceed 120 characters.'
  if (draft.visitorPhone.trim() && [...draft.visitorPhone.trim()].length > 32) return 'Phone number must not exceed 32 characters.'
  if (!draft.purpose.trim()) return 'Visit purpose is required.'
  if ([...draft.purpose.trim()].length > 500) return 'Visit purpose must not exceed 500 characters.'
  if (!walkIn && !draft.expectedArrivalAt) return 'Expected arrival is required for pre-registration.'
  const arrival = draft.expectedArrivalAt ? campusDateTimeToIso(draft.expectedArrivalAt) : null
  const departure = draft.expectedDepartureAt ? campusDateTimeToIso(draft.expectedDepartureAt) : null
  if (draft.expectedArrivalAt && !arrival) return 'Enter a valid expected arrival date and time.'
  if (draft.expectedDepartureAt && !departure) return 'Enter a valid expected departure date and time.'
  if (departure && (!arrival || Date.parse(departure) <= Date.parse(arrival))) return 'Expected departure must be after expected arrival.'
  return null
}

export function visitorRegistrationPayload(draft: VisitorRegistrationDraft, options: { walkIn: true }): WalkInVisitorRegistration
export function visitorRegistrationPayload(draft: VisitorRegistrationDraft, options?: { walkIn?: false }): StudentVisitorRegistration
export function visitorRegistrationPayload(draft: VisitorRegistrationDraft, { walkIn = false }: { walkIn?: boolean } = {}): StudentVisitorRegistration | WalkInVisitorRegistration {
  const expectedArrivalAt = draft.expectedArrivalAt ? campusDateTimeToIso(draft.expectedArrivalAt) : undefined
  const expectedDepartureAt = draft.expectedDepartureAt ? campusDateTimeToIso(draft.expectedDepartureAt) : undefined
  const common = {
    visitorName: draft.visitorName.trim(),
    ...(draft.visitorPhone.trim() ? { visitorPhone: draft.visitorPhone.trim() } : {}),
    purpose: draft.purpose.trim(),
    ...(expectedArrivalAt ? { expectedArrivalAt } : {}),
    ...(expectedDepartureAt ? { expectedDepartureAt } : {}),
  }
  if (walkIn) {
    if (!draft.studentId) throw new Error('A canonical Student ID is required for a walk-in.')
    return { studentId: draft.studentId.trim(), ...common }
  }
  if (!expectedArrivalAt) throw new Error('An expected arrival is required for Student pre-registration.')
  return { ...common, expectedArrivalAt }
}

export function createVisitorActionGate() {
  let busy = false
  return {
    acquire() {
      if (busy) return false
      busy = true
      return true
    },
    release() { busy = false },
  }
}
