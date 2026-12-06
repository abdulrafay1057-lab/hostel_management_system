import assert from 'node:assert/strict'
import test from 'node:test'
import { CAMPUS_TIME_ZONE, formatCampusTimestamp, todayInCampusTimeZone } from '../src/lib/dates.ts'
import { fmtDate } from '../src/lib/sample.ts'

test('campus date default follows Asia/Karachi across the UTC midnight boundary', () => {
  assert.equal(CAMPUS_TIME_ZONE, 'Asia/Karachi')
  assert.equal(todayInCampusTimeZone(new Date('2026-12-05T18:59:59.999Z')), '2026-12-05')
  assert.equal(todayInCampusTimeZone(new Date('2026-12-05T19:00:00.000Z')), '2026-12-06')
})

test('date-only values render as their stored calendar day independent of host timezone', () => {
  const originalTimeZone = process.env.TZ
  process.env.TZ = 'America/Los_Angeles'
  try {
    assert.equal(fmtDate('2026-12-05'), new Date('2026-12-05T00:00:00.000Z').toLocaleDateString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    }))
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }
  assert.equal(fmtDate('2026-02-30'), 'Date unavailable')
})

test('activity timestamps use the explicit campus timezone', () => {
  const timestamp = '2026-12-05T19:00:00.000Z'
  assert.equal(formatCampusTimestamp(timestamp), new Date(timestamp).toLocaleString(undefined, { timeZone: CAMPUS_TIME_ZONE }))
})
