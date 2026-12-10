import type { CalendarEvent } from '../../shared/types'
import type { RecentEventsRead } from './calendar-read-completeness'

/**
 * A short-lived copy of one read of the recent calendar events. `recording:list` runs every couple
 * of seconds while the Recordings page is open, and each run used to cost a real read of every
 * chosen calendar. The copy is reused until it ages out or `getStamp` changes (the accounts, a
 * calendar choice or a sync result changed). A read that threw is never kept. A read that
 * resolved but skipped something (an account or calendar failed, for example offline) is kept
 * only for `incompleteTtlMs`: long enough not to bring back the polling, short enough to recover
 * soon. Callers that arrive while a read is running share it.
 */
export function createRecentEventsCache(options: {
  fetch: (daysBack: number) => Promise<RecentEventsRead>
  getStamp: () => string
  ttlMs: number
  incompleteTtlMs: number
  now?: () => number
}): (daysBack: number) => Promise<CalendarEvent[]> {
  const now = options.now ?? ((): number => Date.now())
  let stored: {
    daysBack: number
    stamp: string
    fetchedAt: number
    ttlMs: number
    events: CalendarEvent[]
  } | null = null
  let inFlight: { daysBack: number; stamp: string; promise: Promise<CalendarEvent[]> } | null = null

  return (daysBack) => {
    const stamp = options.getStamp()
    if (
      stored &&
      stored.daysBack === daysBack &&
      stored.stamp === stamp &&
      now() - stored.fetchedAt < stored.ttlMs
    ) {
      return Promise.resolve(stored.events)
    }
    if (inFlight && inFlight.daysBack === daysBack && inFlight.stamp === stamp) {
      return inFlight.promise
    }

    const promise = options.fetch(daysBack).then(
      ({ events, complete }) => {
        // Keep it under the stamp it was read with: if that changed meanwhile, the next caller
        // sees a mismatch and reads again.
        stored = {
          daysBack,
          stamp,
          fetchedAt: now(),
          ttlMs: complete ? options.ttlMs : options.incompleteTtlMs,
          events
        }
        if (inFlight?.promise === promise) inFlight = null
        return events
      },
      (err: unknown) => {
        if (inFlight?.promise === promise) inFlight = null
        throw err
      }
    )
    inFlight = { daysBack, stamp, promise }
    return promise
  }
}
