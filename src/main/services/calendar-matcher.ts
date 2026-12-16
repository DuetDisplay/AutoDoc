import type { CalendarEvent, MeetingMetadata } from '../../shared/types'
import { join } from 'path'
import { readFile } from 'fs/promises'
import { isEncrypted, decryptJSON } from './crypto'
import { isEligibleMeeting } from '../../shared/calendar-selection'

/**
 * Find the calendar event a recording belongs to.
 *
 * `preferredEventId` is what the recording saved when it started:
 * - a string is that event; if it is not in `events` the result is null (the caller falls back
 *   to the title saved with the recording), never a guess by start time;
 * - null means "no event": nothing is named;
 * - undefined (a recording from before the choice was saved, or a caller with no recording)
 *   finds the event whose start is closest to the recording start (±10 min), among meetings
 *   the user can have been in: not all-day, cancelled or declined.
 */
export function matchCalendarEvent(
  events: CalendarEvent[],
  recordingStartMs: number,
  preferredEventId?: string | null
): CalendarEvent | null {
  if (preferredEventId === null) return null
  if (typeof preferredEventId === 'string') {
    return events.find((event) => event.id === preferredEventId) ?? null
  }

  const buffer = 10 * 60 * 1000
  let best: CalendarEvent | null = null
  let bestOverlap = Number.POSITIVE_INFINITY
  for (const event of events) {
    // All-day blocks such as "Home" or "Out of Office" never own a recording, and neither does
    // a meeting the user declined or that was cancelled.
    if (!isEligibleMeeting(event)) continue
    const overlapStart = Math.max(event.startTime - buffer, recordingStartMs)
    const overlapEnd = Math.min(event.endTime + buffer, recordingStartMs + 1)
    if (overlapStart > overlapEnd) {
      continue
    }

    const closeness = Math.abs(event.startTime - recordingStartMs)
    if (!best) {
      best = event
      bestOverlap = closeness
      continue
    }

    if (closeness < bestOverlap) {
      best = event
      bestOverlap = closeness
    }
  }
  return best
}

export async function readMetadata(meetingDir: string): Promise<MeetingMetadata | null> {
  const metaPath = join(meetingDir, 'metadata.json')
  try {
    if (await isEncrypted(metaPath)) {
      return await decryptJSON<MeetingMetadata>(metaPath)
    }
    return JSON.parse(await readFile(metaPath, 'utf-8'))
  } catch {
    return null
  }
}
