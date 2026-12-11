/**
 * "2:00 – 2:30 PM": start and end as times only, never dates. Within one day Intl's own range
 * format; across midnight each end on its own ("11:30 PM – 12:30 AM"). Only the start when the
 * end is missing or not after it; empty when a timestamp is out of range.
 */
export function formatTimeRange(
  formatter: Intl.DateTimeFormat,
  startTime: number,
  endTime: number
): string {
  try {
    if (!Number.isFinite(startTime)) return ''
    if (!Number.isFinite(endTime) || endTime <= startTime) return formatter.format(startTime)
    const start = new Date(startTime)
    const end = new Date(endTime)
    if (start.toDateString() === end.toDateString()) return formatter.formatRange(start, end)
    return `${formatter.format(start)} – ${formatter.format(end)}`
  } catch {
    return ''
  }
}
