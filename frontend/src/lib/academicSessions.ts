import type { AcademicSession, AcademicSessionInput } from './api'

export const canManageAcademicSessions = (role: string | undefined) => role === 'admin'

const validCalendarDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function validateAcademicSessionInput(input: AcademicSessionInput): string | null {
  if (!/^(Spring|Fall) [1-9]\d{3}$/.test(input.name.trim())) return 'Use the canonical name Spring YYYY or Fall YYYY.'
  if (!validCalendarDate(input.startDate) || !validCalendarDate(input.endDate)) return 'Choose valid start and end calendar dates.'
  if (input.endDate < input.startDate) return 'The end date must be on or after the start date.'
  return null
}

export function canEditAcademicSession(session: AcademicSession) { return session.status === 'Draft' }
export function canActivateAcademicSession(session: AcademicSession, hasActiveSession = false) { return session.status === 'Draft' && !hasActiveSession }
export function canCloseAcademicSession(session: AcademicSession) { return session.status === 'Active' }

