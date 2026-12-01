import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalOutlookCalendarProvider } from '../local-outlook-calendar'
import type { CalendarEvent } from '../../../shared/types'
import { CALENDAR_CONNECTION_CANCELLED_MESSAGE } from '../calendar-error-classification'

const { savedStore } = vi.hoisted(() => ({ savedStore: new Map<string, unknown>() }))

vi.mock('electron-store', () => ({
  default: class {
    get(key: string, fallback: unknown) {
      return savedStore.get(key) ?? fallback
    }
    set(key: string, value: unknown) {
      savedStore.set(key, value)
    }
  }
}))

vi.mock('../token-store', () => ({
  migrateLegacyTokens: () => null,
  hasTokensForAccount: (accountId: string) => savedStore.has(`tokens:${accountId}`),
  loadTokensForAccount: (accountId: string) => savedStore.get(`tokens:${accountId}`) ?? null,
  saveTokensForAccount: (accountId: string, tokens: unknown) =>
    savedStore.set(`tokens:${accountId}`, tokens),
  clearTokensForAccount: (accountId: string) => savedStore.delete(`tokens:${accountId}`)
}))

vi.mock('../autodoc-log', () => ({ logAutodocFailure: () => undefined }))
vi.mock('../sentry-reporter', () => ({ captureMessage: () => undefined }))

const { execFileMock } = vi.hoisted(() => ({ execFileMock: vi.fn() }))

vi.mock('child_process', () => ({ execFile: execFileMock }))

type ExecFileCallback = (error: Error | null, result?: { stdout: string }) => void
const NOW = new Date('2026-12-01T12:00:00.000Z').getTime()

function iso(hoursFromNow: number): string {
  return new Date(NOW + hoursFromNow * 60 * 60 * 1000).toISOString()
}

const ACCOUNT_JSON = JSON.stringify({
  Email: 'user@corp.example',
  SmtpAddress: null,
  UserName: 'User'
})

interface QueuedResponse {
  matches: (file: string, args: string[]) => boolean
  stdout: string
  error?: Error
  /** Hold the spawn's completion back until the test resolves it. */
  gate?: Promise<void>
}

const responses: QueuedResponse[] = []

function respondToAccountWith(stdout: string): void {
  responses.push({
    matches: (file, args) => file === 'powershell.exe' && !args.join(' ').includes('-Command'),
    stdout
  })
}

function respondToEventsWith(payload: unknown): void {
  responses.push({
    matches: (file, args) => file === 'powershell.exe' && !args.join(' ').includes('-Command'),
    stdout: JSON.stringify(payload)
  })
}

function respondWithError(message: string): void {
  responses.push({ matches: () => true, stdout: '', error: new Error(message) })
}

function installResponseQueue(): void {
  execFileMock.mockImplementation(
    (file: string, args: string[], optionsOrCallback: unknown, maybeCallback?: unknown) => {
      const callback =
        typeof optionsOrCallback === 'function'
          ? (optionsOrCallback as ExecFileCallback)
          : (maybeCallback as ExecFileCallback)
      const index = responses.findIndex((response) => response.matches(file, args))
      const response = responses.splice(index === -1 ? 0 : index, 1)[0]
      if (!response) {
        callback?.(new Error('Unexpected process spawn in test'))
        return undefined
      }
      if (response.gate) {
        void response.gate.then(() => {
          callback?.(response.error ?? null, { stdout: response.stdout })
        })
      } else {
        callback?.(response.error ?? null, { stdout: response.stdout })
      }
      return undefined
    }
  )
}

function usePlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

describe('LocalOutlookCalendarProvider', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

  beforeEach(() => {
    responses.length = 0
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    installResponseQueue()
    if (realPlatform) {
      Object.defineProperty(process, 'platform', {
        value: realPlatform.value,
        configurable: true
      })
    }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('connects by reading the local profile SMTP address over COM', async () => {
    usePlatform('win32')
    respondToAccountWith(ACCOUNT_JSON)

    const provider = new LocalOutlookCalendarProvider()
    const account = await provider.connect()

    expect(account.provider).toBe('local-outlook')
    expect(account.email).toBe('user@corp.example')
    expect(provider.isConnected(account.id)).toBe(true)
    const [file, args, options] = execFileMock.mock.calls[0]
    expect(file).toBe('powershell.exe')
    expect(args).toContain('-EncodedCommand')
    expect(options).toMatchObject({ encoding: 'utf8' })
  })

  it('surfaces a transient error when the COM profile read fails', async () => {
    usePlatform('win32')
    respondWithError('Outlook is not installed')

    const provider = new LocalOutlookCalendarProvider()
    await expect(provider.connect()).rejects.toThrow(/Could not read the local Outlook profile/)
  })

  it('rejects connection on non-Windows platforms', async () => {
    usePlatform('darwin')
    const provider = new LocalOutlookCalendarProvider()
    await expect(provider.connect()).rejects.toThrow(/only available on Windows/)
  })

  it('rejects a cancelled connect after the COM read lands and stays usable', async () => {
    usePlatform('win32')
    const { promise: gate, resolve: releaseRead } = Promise.withResolvers<void>()
    responses.push({ matches: () => true, stdout: ACCOUNT_JSON, gate })

    const provider = new LocalOutlookCalendarProvider()
    const connectPromise = provider.connect()
    await provider.cancelConnect()
    releaseRead()

    await expect(connectPromise).rejects.toThrow(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
    expect(provider.isConnected('any-account')).toBe(false)

    // The cancelled attempt left nothing wedged: a superseding connect succeeds.
    respondToAccountWith(ACCOUNT_JSON)
    const account = await provider.connect()
    expect(account.email).toBe('user@corp.example')
    expect(provider.isConnected(account.id)).toBe(true)
  })

  it('maps COM appointments into calendar events and drops the own attendee', async () => {
    usePlatform('win32')
    const provider = new LocalOutlookCalendarProvider()
    respondToAccountWith(ACCOUNT_JSON)
    respondToEventsWith({
      Events: [
        {
          EntryID: 'AABBCC',
          Subject: 'Roadmap Sync',
          Start: iso(2),
          End: iso(3),
          AllDayEvent: false,
          Attendees: [
            { Name: 'Alice', Email: 'alice@corp.example' },
            { Name: 'User', Email: 'user@corp.example' },
            { Name: 'Bob', Email: 'bob@corp.example' }
          ],
          Location: 'Zoom https://zoom.us/j/1234567890',
          Body: null,
          GlobalAppointmentID: '040000008200E000',
          AppointmentRecurrenceState: 0,
          HasOnlineMeeting: false,
          JoinUrl: null
        },
        {
          EntryID: 'DDEEFF',
          Subject: 'Weekly Roadmap Sync',
          Start: iso(6),
          End: iso(7),
          AllDayEvent: false,
          Attendees: null,
          Location: null,
          Body: null,
          GlobalAppointmentID: '001122',
          AppointmentRecurrenceState: 1,
          HasOnlineMeeting: true,
          JoinUrl: 'https://teams.microsoft.com/l/meetup-join/x'
        }
      ],
      Truncated: false
    })
    const account = await provider.connect()
    const events: CalendarEvent[] = await provider.fetchUpcomingEvents(account.id)

    expect(events).toHaveLength(2)

    const [sync, weekly] = events
    expect(sync.id).toBe('local-outlook_aabbcc')
    expect(sync.externalId).toBe('aabbcc')
    expect(sync.recurringEventId).toBeNull()
    expect(sync.attendees).toEqual(['alice@corp.example', 'bob@corp.example'])
    expect(sync.meetingUrl).toBe('https://zoom.us/j/1234567890')
    expect(sync.title).toBe('Roadmap Sync')

    expect(weekly.recurringEventId).toBe('001122')
    expect(weekly.title).toBe('Weekly Roadmap Sync')
    expect(weekly.meetingUrl).toBe('https://teams.microsoft.com/l/meetup-join/x')
    expect(weekly.attendees).toEqual([])
  })

  it('filters events outside the requested window', async () => {
    usePlatform('win32')
    const provider = new LocalOutlookCalendarProvider()
    respondToAccountWith(ACCOUNT_JSON)
    respondToEventsWith({
      Events: [
        {
          EntryID: 'AAAA00',
          Subject: 'Too early',
          Start: iso(-48),
          End: iso(-47),
          AllDayEvent: false,
          Attendees: null,
          Location: null,
          Body: null,
          GlobalAppointmentID: 'AAAA00',
          AppointmentRecurrenceState: 0,
          HasOnlineMeeting: false,
          JoinUrl: null
        }
      ],
      Truncated: false
    })
    const account = await provider.connect()
    const events = await provider.fetchUpcomingEvents(account.id)
    expect(events).toHaveLength(0)
  })

  it('wraps COM fetch failures as transient errors', async () => {
    usePlatform('win32')
    const provider = new LocalOutlookCalendarProvider()
    respondToAccountWith(ACCOUNT_JSON)
    const account = await provider.connect()
    respondWithError('COM failure')
    await expect(provider.fetchUpcomingEvents(account.id)).rejects.toThrow(
      /Could not read events from the local Outlook calendar/
    )
  })

  it('survives an app restart without token-store entries', async () => {
    usePlatform('win32')
    const { CalendarManager } = await import('../calendar-manager')

    // First session: user connects the local Outlook account.
    respondToAccountWith(ACCOUNT_JSON)
    const first = new CalendarManager()
    await first.connect('local-outlook')
    expect(first.getAccounts().map((account) => account.provider)).toEqual(['local-outlook'])

    // Simulated restart: fresh manager, same persisted store, no tokens stored.
    respondToAccountWith(ACCOUNT_JSON)
    const second = new CalendarManager()
    const restored = await second.initialize()
    expect(restored.map((account) => account.provider)).toEqual(['local-outlook'])
    expect(restored[0].email).toBe('user@corp.example')
    expect(second.isConnected()).toBe(true)

    // Events still fetch after the restart.
    respondToEventsWith({ Events: [], Truncated: false })
    await expect(second.fetchAllUpcomingEvents()).resolves.toEqual([])
  })
})
