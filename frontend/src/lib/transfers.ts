import type { Allotment, TransferDestination, TransferRequest } from './api'

export const canViewTransfers = (role: string | undefined) =>
  role === 'student' || role === 'admin' || role === 'warden' || role === 'office_staff'

export const canDecideTransfers = (role: string | undefined) => role === 'admin' || role === 'warden'

export const canSubmitTransfer = (role: string | undefined, allotment: Allotment | null, hasPending: boolean) =>
  role === 'student' && !hasPending && allotment?.status === 'active' && allotment.assignmentResolution === 'verified'

export const canCancelTransfer = (role: string | undefined, request: TransferRequest) =>
  role === 'student' && request.status === 'Pending'

export const canDecideTransfer = (role: string | undefined, request: TransferRequest) =>
  canDecideTransfers(role) && request.status === 'Pending'

export function createTransferActionGate() {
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

export const transferDestinationLabel = (destination: TransferDestination) =>
  `${destination.hostelName} · Room ${destination.roomNumber} · Bed ${destination.bedLabel}`

const TRANSFER_STATUS_TONES: Record<TransferRequest['status'], 'amber' | 'green' | 'red' | 'slate'> = {
  Pending: 'amber',
  Approved: 'green',
  Rejected: 'red',
  Cancelled: 'slate',
}

export const transferStatusTone = (status: TransferRequest['status']) => TRANSFER_STATUS_TONES[status]
