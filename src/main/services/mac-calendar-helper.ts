import { execFile, type ChildProcess } from 'child_process'
import { join } from 'path'
import { resolveNativeHelperPath } from './native-helper-path'

const HELPER_RELATIVE_PATH = join('native', 'mac-calendar-helper', 'bin', 'mac-calendar-helper')
// 200 events with 32 KB of non-ASCII notes each come to about 20 MB of JSON.
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

export type MacCalendarAuthorization =
  | 'full'
  | 'write-only'
  | 'denied'
  | 'restricted'
  | 'not-determined'

/** One calendar as the helper reports it (EKCalendar). */
export interface MacCalendarRaw {
  id: string
  title: string
  color: string | null
  /** EKCalendarType: 0 local, 1 CalDAV, 2 Exchange, 3 subscription, 4 birthday. */
  type: number
  sourceId: string | null
  sourceTitle: string | null
  /** EKSourceType: 0 local, 1 Exchange, 2 CalDAV, 3 iCloud, 4 subscribed, 5 birthdays. */
  sourceType: number | null
  allowsContentModifications: boolean
  isSubscribed: boolean
}

/** EKParticipantStatus, by name. */
export type MacParticipantStatus =
  | 'unknown'
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'tentative'
  | 'delegated'
  | 'completed'
  | 'inProcess'

/** One event occurrence as the helper reports it (EKEvent). */
export interface MacEventRaw {
  /** Shared by every occurrence of a recurring series. */
  eventIdentifier: string
  /** calendarItemExternalIdentifier: usually the iCalendar UID, shared by a series. */
  externalIdentifier: string | null
  calendarId: string
  title: string
  /** Whole seconds, in ms. All-day events start and end at local midnight (end exclusive). */
  startMs: number
  endMs: number
  /** The occurrence's original start, which stays put if one occurrence is moved. */
  occurrenceMs: number | null
  /** All-day events only: the occurrence's local date (YYYY-MM-DD) as the helper saw it. */
  occurrenceDay?: string | null
  isAllDay: boolean
  isRecurring: boolean
  status: 'none' | 'confirmed' | 'tentative' | 'canceled'
  url: string | null
  location: string | null
  notes: string | null
  attendees: {
    email: string
    name: string | null
    isCurrentUser: boolean
    /** Missing from a helper built before the event choice work. */
    status?: MacParticipantStatus
  }[]
  /**
   * How many participants EventKit lists, including those the helper cannot show (no mailto:
   * address), so `attendees` can be shorter. Missing from an older helper.
   */
  attendeeCount?: number
  /**
   * The user's own answer, from any participant including one without a mailto: address; null
   * when the user is not a participant. Missing from an older helper.
   */
  currentUserStatus?: MacParticipantStatus | null
  /** Missing from a helper built before the event choice work. */
  organizerIsCurrentUser?: boolean
  /** The event's calendar, as in MacCalendarRaw; missing from an older helper. */
  calendarType?: number
  calendarSourceType?: number | null
  calendarIsSubscribed?: boolean
  calendarAllowsContentModifications?: boolean
}

export class MacCalendarHelperError extends Error {
  constructor(
    readonly command: string,
    readonly code: 'not-found' | 'cancelled' | 'timeout' | 'failed' | 'bad-output',
    /** The helper's exit code when it ran and failed: 2 is a usage error, 1 an output error. */
    readonly exitCode: number | null = null
  ) {
    // Deliberately no arguments, stdout or stderr in the message: execFile's own error text
    // is "Command failed: <path> events … --calendar <id> …", and failures get logged.
    super(`macOS calendar helper ${command} ${code}`)
    this.name = 'MacCalendarHelperError'
  }
}

let pendingAccessRequest: { child: ChildProcess; cancelled: boolean } | null = null

function run<T>(args: string[], timeoutMs: number, trackAsAccessRequest = false): Promise<T> {
  const command = args[0]
  const helperPath = resolveNativeHelperPath(HELPER_RELATIVE_PATH)
  if (!helperPath) return Promise.reject(new MacCalendarHelperError(command, 'not-found'))

  return new Promise((resolve, reject) => {
    const entry: { child: ChildProcess | null; cancelled: boolean } = {
      child: null,
      cancelled: false
    }
    try {
      entry.child = execFile(
        helperPath,
        args,
        { timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, encoding: 'utf8' },
        (error, stdout) => {
          if (pendingAccessRequest?.child === entry.child) pendingAccessRequest = null
          // A cancel that lands after the helper exited still counts: the caller gave up.
          if (entry.cancelled) {
            reject(new MacCalendarHelperError(command, 'cancelled'))
            return
          }
          if (error) {
            // error.killed is true for both kill() and a timeout; the flag above tells them apart.
            const failure = error as { killed?: boolean; code?: unknown }
            reject(
              failure.killed
                ? new MacCalendarHelperError(command, 'timeout')
                : new MacCalendarHelperError(
                    command,
                    'failed',
                    typeof failure.code === 'number' ? failure.code : null
                  )
            )
            return
          }
          try {
            resolve(JSON.parse(stdout) as T)
          } catch {
            reject(new MacCalendarHelperError(command, 'bad-output'))
          }
        }
      )
    } catch {
      // execFile throws synchronously for some arguments (a NUL byte), with the arguments in
      // its message. Report it without them.
      reject(new MacCalendarHelperError(command, 'failed'))
      return
    }
    if (trackAsAccessRequest) {
      pendingAccessRequest = entry as { child: ChildProcess; cancelled: boolean }
    }
  })
}

export const macCalendarHelper = {
  isAvailable(): boolean {
    return process.platform === 'darwin' && resolveNativeHelperPath(HELPER_RELATIVE_PATH) !== null
  },

  status(): Promise<{ authorization: MacCalendarAuthorization }> {
    return run(['status'], 5_000)
  },

  /** Shows the macOS permission prompt when access is undecided or write-only; waits for the answer. */
  requestAccess(): Promise<{ authorization: MacCalendarAuthorization; timedOut?: boolean }> {
    return run(['request-access'], 180_000, true)
  },

  cancelAccessRequest(): void {
    if (!pendingAccessRequest) return
    pendingAccessRequest.cancelled = true
    pendingAccessRequest.child.kill()
  },

  listCalendars(): Promise<{
    authorization: MacCalendarAuthorization
    calendars?: MacCalendarRaw[]
  }> {
    return run(['list-calendars'], 15_000)
  },

  events(
    startMs: number,
    endMs: number,
    calendarIds: string[],
    maxEvents: number
  ): Promise<{
    authorization: MacCalendarAuthorization
    events?: MacEventRaw[]
    truncated?: boolean
    skipped?: number
    /** Chosen calendars that no longer exist on this Mac. */
    missingCalendars?: number
  }> {
    return run(
      [
        'events',
        '--start',
        String(Math.floor(startMs)),
        '--end',
        String(Math.ceil(endMs)),
        '--max',
        String(maxEvents),
        ...calendarIds.flatMap((id) => ['--calendar', id])
      ],
      20_000
    )
  }
}
