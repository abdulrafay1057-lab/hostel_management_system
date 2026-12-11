import type { Allotment, Bed, Payment } from './api'

export const availableBedCandidates = (beds: Bed[]) => beds.filter((bed) => bed.state === 'Available')

export const activeAllotment = (allotments: Allotment[]) => allotments.find((item) => item.status === 'active') ?? null

export const studentHousingState = (allotment: Allotment | null): 'unassigned' | 'unresolved' | 'verified' => {
  if (!allotment) return 'unassigned'
  return allotment.assignmentResolution === 'legacy-unresolved' ? 'unresolved' : 'verified'
}

export const verifiedBedLabel = (allotment: Allotment | null) =>
  allotment?.assignmentResolution === 'verified' ? allotment.bed?.label ?? null : null

export const paymentsForStudent = (payments: Payment[], studentId: string) =>
  payments.filter((payment) => payment.studentId === studentId)
