/**
 * Pure date/time parsing for calendar providers, kept dependency-free so it can
 * be unit-tested without loading the electron/googleapis-heavy provider module.
 */

import { getReportedTimeZone } from './time-zone'

/** Offset (ms, local minus UTC) of `timeZone` at the instant `utcMs`. */
function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric'
  }).formatToParts(new Date(utcMs))
  const get = (type: string): number => Number(parts.find((p) => p.type === type)!.value)
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second')
  )
  return asUtc - Math.floor(utcMs / 1000) * 1000
}

/** Epoch ms of local midnight at the start of y-m-d (m is 1-12) in the IANA `timeZone`. */
export function zonedMidnightMs(y: number, m: number, d: number, timeZone: string): number {
  const DAY = 86_400_000
  const wall = Date.UTC(y, m - 1, d)
  const before = wall - zoneOffsetMs(wall - DAY, timeZone)
  const after = wall - zoneOffsetMs(wall + DAY, timeZone)
  if (before === after) return before
  const valid = [before, after].filter((t) => t + zoneOffsetMs(t, timeZone) === wall)
  // Midnight twice: the first. Midnight skipped: the first instant of the day.
  return valid.length ? Math.min(...valid) : Math.max(before, after)
}

// Google returns timed events as `dateTime` (RFC3339 with offset) and all-day
// events (e.g. birthdays) as a date-only `date` ("2026-06-15"). `new Date(
// "2026-06-15")` parses as UTC midnight, which renders as the PREVIOUS day in
// any negative-offset timezone (Mon Jun 15 -> Sun Jun 14). Parse date-only
// values as LOCAL midnight so all-day events keep their calendar date.
export function parseGoogleEventTime(
  slot: { dateTime?: string | null; date?: string | null } | undefined | null
): number {
  if (!slot) return 0
  if (slot.dateTime) return new Date(slot.dateTime).getTime()
  if (slot.date) {
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(slot.date)
    if (dateOnly) {
      const [y, m, d] = [Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3])]
      // After a reported zone change this process's own zone may be stale, so use the reported one.
      const zone = getReportedTimeZone()
      return zone ? zonedMidnightMs(y, m, d, zone) : new Date(y, m - 1, d).getTime()
    }
    return new Date(slot.date).getTime()
  }
  return 0
}
