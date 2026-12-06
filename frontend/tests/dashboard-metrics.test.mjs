import assert from 'node:assert/strict'
import test from 'node:test'
import { activeMaintenanceCount, assignedStudentCount, overdueBalance } from '../src/lib/dashboardMetrics.ts'

test('assigned-student metric counts assigned people, not distinct rooms', () => {
  assert.equal(assignedStudentCount([
    { roomNumber: '101' }, { roomNumber: '101' }, { roomNumber: null }, { roomNumber: '' },
  ]), 2)
})

test('active maintenance total includes only Open and In progress requests', () => {
  assert.equal(activeMaintenanceCount([
    { status: 'Open' }, { status: 'In progress' }, { status: 'Resolved' }, { status: 'Cancelled' },
  ]), 2)
})

test('overdue balance includes only overdue payment amounts', () => {
  assert.equal(overdueBalance([
    { status: 'Overdue', amount: 125 }, { status: 'Paid', amount: 80 }, { status: 'Upcoming', amount: 40 },
  ]), 125)
})
