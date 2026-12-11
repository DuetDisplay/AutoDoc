import type { CalendarEvent } from '../../../shared/types'

export interface UpcomingGroup {
  label: string
  events: CalendarEvent[]
}

/**
 * Groups events by local calendar day relative to `now`. Pure so the page can regroup whenever
 * the day or the time zone moves while the event list stays the same.
 */
export function groupUpcomingEvents(
  events: CalendarEvent[],
  now: Date,
  labels: { today: string; tomorrow: string },
  locale: string
): UpcomingGroup[] {
  const todayStr = now.toDateString()
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const tomorrowStr = tomorrow.toDateString()

  const buckets = new Map<string, CalendarEvent[]>()
  for (const event of events) {
    const dateStr = new Date(event.startTime).toDateString()
    if (!buckets.has(dateStr)) buckets.set(dateStr, [])
    buckets.get(dateStr)!.push(event)
  }

  const groups: UpcomingGroup[] = []
  for (const [dateStr, dayEvents] of buckets) {
    let label: string
    if (dateStr === todayStr) {
      label = labels.today
    } else if (dateStr === tomorrowStr) {
      label = labels.tomorrow
    } else {
      label = new Date(dateStr).toLocaleDateString(locale, {
        weekday: 'long',
        month: 'long',
        day: 'numeric'
      })
    }
    groups.push({ label, events: dayEvents })
  }
  return groups
}
