import { logAutodocEvent } from './autodoc-log'

const MAX_TIME_ZONE_LENGTH = 64

function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TIME_ZONE_LENGTH) {
    return false
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/**
 * The main process can keep using the time zone it started with after the system zone changes
 * (V8 caches the local offset), which would put all-day events built with `new Date(y, m, d)` at
 * the old zone's midnight. The renderer sees the change first and passes its IANA zone here.
 * Assigning `process.env.TZ` makes Node reset V8's date/time-zone cache. This is safe on Windows
 * too: V8 uses ICU zone data on every platform when built with Intl, so an IANA name works there.
 * Returns whether the zone was applied; invalid input is rejected without side effects.
 */
export function applyRendererTimeZone(timeZone: unknown): boolean {
  if (!isValidTimeZone(timeZone)) return false
  const current = Intl.DateTimeFormat().resolvedOptions().timeZone
  const changed = timeZone !== current || timeZone !== process.env.TZ
  if (changed) process.env.TZ = timeZone
  logAutodocEvent({ area: 'app', message: 'time zone changed', context: { changed } })
  return changed
}
