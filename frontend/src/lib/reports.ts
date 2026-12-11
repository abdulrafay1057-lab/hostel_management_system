import type { FeeLiability } from './api'

export const canViewReports = (role: string | undefined) => role === 'admin' || role === 'university_management'
export const canViewDetailedReports = (role: string | undefined) => role === 'admin'

export function summarizeOwnFeeLiabilities(records: FeeLiability[]) {
  const total = (field: 'assessedAmountPaisa' | 'settledAmountPaisa' | 'outstandingAmountPaisa' | 'overdueAmountPaisa') => records.reduce((sum, record) => {
    const next = sum + record[field]
    if (!Number.isSafeInteger(next)) throw new RangeError('The Student fee summary exceeds the safe integer range.')
    return next
  }, 0)
  return {
    liabilityCount: records.length,
    assessedAmountPaisa: total('assessedAmountPaisa'),
    settledAmountPaisa: total('settledAmountPaisa'),
    outstandingAmountPaisa: total('outstandingAmountPaisa'),
    overdueAmountPaisa: total('overdueAmountPaisa'),
  }
}

