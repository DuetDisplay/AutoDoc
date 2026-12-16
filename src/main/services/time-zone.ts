import { logAutodocEvent } from './autodoc-log'

const MAX_TIME_ZONE_LENGTH = 64

let reportedTimeZone: string | null = null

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

/** The IANA zone the renderer last reported, or null when it never reported a change. */
export function getReportedTimeZone(): string | null {
  return reportedTimeZone
}

/**
 * The main process can keep using the time zone it started with after the system zone changes
 * (V8 caches the local offset), which would put Google all-day events built from `new Date(y, m, d)`
 * at the old zone's midnight. The renderer sees the change first and reports its IANA zone here;
 * Google date parsing then uses it explicitly. This deliberately never touches `process.env.TZ`,
 * which child processes inherit (and which Windows C runtimes read in POSIX form).
 * `changed` says whether the stored zone differs; `firstReport` marks the first accepted report
 * (startup), which is not a real change. Invalid input is rejected without side effects.
 */
export function applyRendererTimeZone(timeZone: unknown): {
  accepted: boolean
  changed: boolean
  firstReport: boolean
} {
  if (!isValidTimeZone(timeZone)) return { accepted: false, changed: false, firstReport: false }
  const firstReport = reportedTimeZone === null
  const changed = timeZone !== reportedTimeZone
  reportedTimeZone = timeZone
  // Never log the zone itself.
  logAutodocEvent({
    area: 'app',
    message: 'time zone reported',
    context: { changed, firstReport }
  })
  return { accepted: true, changed, firstReport }
}

/** Test hook: forget the reported zone. */
export function resetReportedTimeZoneForTests(): void {
  reportedTimeZone = null
}
