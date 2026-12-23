// Shared display calculation. The server remains authoritative for deadlines.
export const countdown = (timestamp: string, now: number) => {
  const end = Date.parse(timestamp)
  if (!Number.isFinite(end) || !Number.isFinite(now)) return null
  const seconds = Math.ceil((end - now) / 1000)
  if (seconds <= 0) return { label: 'Expired', tone: 'red' as const, expired: true }
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor(seconds % 86400 / 3600)
  const minutes = Math.floor(seconds % 3600 / 60)
  return { label: `${days}d ${hours}h ${minutes}m ${seconds % 60}s`, tone: seconds <= 21600 ? 'red' as const : seconds <= 86400 ? 'amber' as const : 'green' as const, expired: false }
}

const karachiParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
export const karachiDateTimeInput = (timestamp?: string | null) => {
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return ''
  const parts = Object.fromEntries(karachiParts.formatToParts(new Date(timestamp)).map(({ type, value }) => [type, value]))
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`
}
export const karachiInputToUtc = (input: string) => {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(input)) return null
  // Pakistan currently uses UTC+05:00 without daylight saving. Round-trip
  // through the named zone to reject invalid dates and unsupported offsets.
  const normalized = input.length === 16 ? `${input}:00` : input
  const date = new Date(`${normalized}+05:00`)
  if (!Number.isFinite(date.getTime()) || karachiDateTimeInput(date.toISOString()) !== normalized) return null
  return date.toISOString()
}
export const formatKarachiTime = (timestamp?: string | null) => {
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return ''
  return new Intl.DateTimeFormat('en-PK', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(timestamp))
}
