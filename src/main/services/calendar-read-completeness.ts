import type { CalendarEvent } from '../../shared/types'

/** What a read of the recent events found; `complete` is false when part of it was skipped. */
export interface RecentEventsRead {
  events: CalendarEvent[]
  complete: boolean
}

// Reads that returned events but skipped something that could be read later (one chosen Google
// calendar failed for a reason other than being gone). Marked on the array itself, so provider
// signatures stay as they are.
const incompleteReads = new WeakSet<CalendarEvent[]>()

export function markIncompleteRead(events: CalendarEvent[]): CalendarEvent[] {
  incompleteReads.add(events)
  return events
}

export function isIncompleteRead(events: CalendarEvent[]): boolean {
  return incompleteReads.has(events)
}
