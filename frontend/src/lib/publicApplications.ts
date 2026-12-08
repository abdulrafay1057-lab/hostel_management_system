import type { PublicApplicationInput } from './api.ts'

export type ApplicationDraft = Pick<PublicApplicationInput, 'applicantName' | 'registrationNumber' | 'email' | 'phone' | 'department'> & {
  sessionTerm: 'Fall' | 'Spring' | ''
  sessionYear: string
}

export type ApplicationFieldErrors = Partial<Record<keyof ApplicationDraft, string>>

const textFields = [
  ['applicantName', 120],
  ['registrationNumber', 50],
  ['email', 254],
  ['phone', 32],
  ['department', 120],
] as const

export function validateApplicationDraft(draft: ApplicationDraft): ApplicationFieldErrors {
  const errors: ApplicationFieldErrors = {}
  for (const [field, limit] of textFields) {
    const value = draft[field].trim()
    if (!value) errors[field] = 'This field is required.'
    else if (value.length > limit) errors[field] = `Must be ${limit} characters or fewer.`
    else if (/[\u0000-\u001f\u007f]/.test(value)) errors[field] = 'Control characters are not allowed.'
  }
  if (draft.email.trim() && draft.email.trim().length <= 254 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) {
    errors.email = 'Enter a valid email address.'
  }
  if (draft.sessionTerm !== 'Fall' && draft.sessionTerm !== 'Spring') errors.sessionTerm = 'Choose Fall or Spring.'
  if (!/^[1-9]\d{3}$/.test(draft.sessionYear)) errors.sessionYear = 'Enter a four-digit year from 1000 to 9999.'
  return errors
}

export function toApplicationInput(draft: ApplicationDraft): PublicApplicationInput {
  return {
    applicantName: draft.applicantName.trim(),
    registrationNumber: draft.registrationNumber.trim(),
    email: draft.email.trim().toLowerCase(),
    phone: draft.phone.trim(),
    department: draft.department.trim(),
    academicSession: `${draft.sessionTerm} ${draft.sessionYear}`,
  }
}

export function applicationErrorMessage(error: unknown, context: 'submit' | 'track'): string {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined
  if (status === 400) return error instanceof Error ? error.message : 'Check the information and try again.'
  if (status === 401 && context === 'track') return 'Application reference or access secret is invalid.'
  if (status === 409 && context === 'submit') return 'The application could not be submitted because a conflicting record exists. Contact the hostel office for help.'
  if (status === 429) return 'Too many attempts. Please wait before trying again.'
  if (status === 503) return 'Application services are temporarily unavailable. Please try again later.'
  if (status === 502) return error instanceof Error ? error.message : 'The application service returned an invalid response.'
  if (context === 'submit') return 'The submission outcome could not be confirmed. Do not submit again immediately; contact the hostel office before retrying.'
  return 'The application status could not be retrieved. Please try again.'
}

export function applicationStatusDescription(status: 'Pending' | 'Under Review' | 'Approved' | 'Rejected'): string {
  if (status === 'Approved') return 'Approval does not automatically create a student account or housing assignment. Student account registration requires the existing Admin-issued registration-code process, and accommodation allotment is separate.'
  if (status === 'Rejected') return 'If a reason was provided, it appears below. Contact the hostel administration for questions.'
  return status === 'Under Review'
    ? 'Your application is being reviewed by the hostel administration.'
    : 'Your application has been received and is awaiting review.'
}

export function createRequestEpoch() {
  let current = 0
  return {
    next: () => ++current,
    invalidate: () => { current += 1 },
    isCurrent: (value: number) => value === current,
  }
}

export function createSubmissionLock() {
  let locked = false
  return {
    acquire: () => {
      if (locked) return false
      locked = true
      return true
    },
    release: () => { locked = false },
  }
}
