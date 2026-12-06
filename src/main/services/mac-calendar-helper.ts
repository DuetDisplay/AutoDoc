import { execFile, type ChildProcess } from 'child_process'
import { join } from 'path'
import { resolveNativeHelperPath } from './native-helper-path'

const HELPER_RELATIVE_PATH = join('native', 'mac-calendar-helper', 'bin', 'mac-calendar-helper')
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024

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
  isAllDay: boolean
  isRecurring: boolean
  status: 'none' | 'confirmed' | 'tentative' | 'canceled'
  url: string | null
  location: string | null
  notes: string | null
  attendees: { email: string; name: string | null; isCurrentUser: boolean }[]
}

export class MacCalendarHelperError extends Error {
  constructor(
    readonly command: string,
    readonly code: 'not-found' | 'cancelled' | 'timeout' | 'failed' | 'bad-output'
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
    entry.child = execFile(
      helperPath,
      args,
      { timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, encoding: 'utf8' },
      (error, stdout) => {
        if (pendingAccessRequest?.child === entry.child) pendingAccessRequest = null
        if (error) {
          // error.killed is true for both kill() and a timeout; our flag tells them apart.
          const code = entry.cancelled
            ? 'cancelled'
            : (error as { killed?: boolean }).killed
              ? 'timeout'
              : 'failed'
          reject(new MacCalendarHelperError(command, code))
          return
        }
        try {
          resolve(JSON.parse(stdout) as T)
        } catch {
          reject(new MacCalendarHelperError(command, 'bad-output'))
        }
      }
    )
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
  requestAccess(): Promise<{ authorization: MacCalendarAuthorization }> {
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
