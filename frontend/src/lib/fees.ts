import type { FeeReceipt } from './api'

export const canViewFees = (role: string | undefined) => role === 'admin' || role === 'office_staff' || role === 'student'
export const canManageFeeStructures = (role: string | undefined) => role === 'admin'
export const canAssessFees = (role: string | undefined) => role === 'admin'
export const canRecordFeeSettlements = (role: string | undefined) => role === 'admin' || role === 'office_staff'
export const canReverseFeeSettlements = (role: string | undefined) => role === 'admin'
export const canViewLegacyPayments = (role: string | undefined) => role === 'admin' || role === 'office_staff' || role === 'student'

export function parsePkrAmountToPaisa(value: string): number | null {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return null
  const [rupees, fractional = ''] = value.trim().split('.')
  const paisa = BigInt(rupees) * 100n + BigInt(fractional.padEnd(2, '0'))
  if (paisa <= 0n || paisa > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(paisa)
}

export function formatPaisa(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) return 'Amount unavailable'
  const rupees = Math.floor(value / 100)
  const paisa = value % 100
  return `Rs. ${new Intl.NumberFormat('en-PK', { maximumFractionDigits: 0 }).format(rupees)}.${String(paisa).padStart(2, '0')}`
}

export function amountPaisaToInput(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) return ''
  return `${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`
}

export function isValidFeeDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function createSettlementIntentStore(generate: () => string = () => {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
}) {
  let fingerprint = ''
  let key = ''
  return {
    keyFor(input: { liabilityId: string; amount: string; method: string; bankReference?: string }) {
      const nextFingerprint = JSON.stringify(input)
      if (!key || fingerprint !== nextFingerprint) {
        key = generate()
        fingerprint = nextFingerprint
      }
      return key
    },
    reset() { fingerprint = ''; key = '' },
  }
}

export const feeSessionLabel = (sessionId: string, sessions: { _id: string; name: string }[]) =>
  sessions.find((session) => session._id === sessionId)?.name ?? 'Historical session (label unavailable)'

export const receiptStatusTone = (receipt: FeeReceipt) => receipt.status === 'Paid' ? 'green' as const : 'red' as const
