import type { Payment, Ticket } from './api'

export const assignedStudentCount = (students: Array<{ roomNumber?: string | null }>) =>
  students.filter((student) => Boolean(student.roomNumber)).length

export const activeMaintenanceCount = (tickets: Ticket[]) =>
  tickets.filter((ticket) => ticket.status === 'Open' || ticket.status === 'In progress').length

export const overdueBalance = (payments: Payment[]) =>
  payments.filter((payment) => payment.status === 'Overdue').reduce((total, payment) => total + payment.amount, 0)

export function createDashboardAlertRequestGate() {
  let currentRequest = 0
  return {
    begin: () => ++currentRequest,
    invalidate: (requestId: number) => {
      if (currentRequest === requestId) currentRequest += 1
    },
    isCurrent: (requestId: number) => requestId === currentRequest,
  }
}
