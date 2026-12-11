import type { InstitutionalRole } from './api'
import { isNewPasswordValid } from './password.ts'

export const PROVISIONABLE_INSTITUTIONAL_ROLES: InstitutionalRole[] = [
  'warden',
  'office_staff',
  'security_staff',
  'university_management',
]
export const isInstitutionalRole = (value: string): value is InstitutionalRole =>
  PROVISIONABLE_INSTITUTIONAL_ROLES.some((role) => role === value)

export const INSTITUTIONAL_ROLE_DESCRIPTIONS: Record<InstitutionalRole, string> = {
  warden: 'Operational housing and Student workflows, plus application review and decisions. No account administration or activity history.',
  office_staff: 'Approved Student and daily operational workflows, plus application review and identity verification. No application decisions, account administration or activity history.',
  security_staff: 'Authenticated account access only in the current milestone. Dedicated Security Staff functionality is not available yet.',
  university_management: 'Authenticated account access only in the current milestone. Dedicated University Management functionality is not available yet.',
}
export const institutionalRoleDescription = (role: string | undefined) =>
  role && isInstitutionalRole(role) ? INSTITUTIONAL_ROLE_DESCRIPTIONS[role] : ''

export type InstitutionalAccountDraft = {
  name: string
  email: string
  password: string
  role: string
}

export type PendingActionLock = { current: boolean }
export const acquirePendingAction = (lock: PendingActionLock) => {
  if (lock.current) return false
  lock.current = true
  return true
}
export const releasePendingAction = (lock: PendingActionLock) => { lock.current = false }

export const validateInstitutionalAccountDraft = (draft: InstitutionalAccountDraft) => {
  const name = draft.name.trim()
  const email = draft.email.trim()
  if (!name || name.length > 120) return 'Enter a name of 1 to 120 characters.'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return 'Enter a valid email address.'
  if (!isNewPasswordValid(draft.password)) return 'Password must contain 15 to 128 characters.'
  if (!isInstitutionalRole(draft.role)) return 'Select an institutional role.'
  return null
}

export const institutionalAccountPayload = (draft: InstitutionalAccountDraft) => {
  if (validateInstitutionalAccountDraft(draft)) return null
  if (!isInstitutionalRole(draft.role)) return null
  const role = draft.role
  return { name: draft.name.trim(), email: draft.email.trim(), password: draft.password, role }
}
