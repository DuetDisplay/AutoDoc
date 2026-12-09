import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalOutlookCalendarProvider, parseOutlookRunningSeconds } from '../local-outlook-calendar'
import {
  OUTLOOK_NOT_READY_MESSAGE,
  OUTLOOK_STARTING_MESSAGE
} from '../../../shared/calendar-errors'
import type { CalendarEvent } from '../../../shared/types'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  CalendarTransientError,
  OutlookNotRunningError,
  OutlookStartingError,
  ReconnectRequiredCalendarAuthError
} from '../calendar-error-classification'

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

vi.mock('../autodoc-log', () => ({
  logAutodocFailure: () => undefined,
  logAutodocEvent: () => undefined
}))
vi.mock('../crypto', () => ({
  EncryptionKeyUnavailableError: class extends Error {},
  encryptJSON: async () => undefined,
  decryptJSON: async () => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
}))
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
  matches: (file: string, args: string[], options?: Record<string, unknown>) => boolean
  stdout: string
  error?: Error
  /** Hold the spawn's completion back until the test resolves it. */
  gate?: Promise<void>
}

const responses: QueuedResponse[] = []

function respondToAccountWith(stdout: string): void {
  responses.push({
    matches: (file, args) => file === 'powershell.exe' && args.includes('-EncodedCommand'),
    stdout
  })
}

function respondToEventsWith(payload: unknown): void {
  responses.push({
    matches: (file, args) => file === 'powershell.exe' && args.includes('-EncodedCommand'),
    stdout: JSON.stringify(payload)
  })
}

function respondWithError(message: string): void {
  responses.push({ matches: () => true, stdout: '', error: new Error(message) })
}

/** Decode the last spawned PowerShell script + its env */
function lastSpawnedScript(): { script: string; env: Record<string, unknown> } {
  const [, args, options] = execFileMock.mock.calls.at(-1) as [
    string,
    string[],
    { env?: Record<string, unknown> } | undefined
  ]
  return {
    script: Buffer.from(args.at(-1) ?? '', 'base64').toString('utf16le'),
    env: options?.env ?? {}
  }
}

function expectEnvContract(script: string, env: Record<string, unknown>): void {
  // Variables inherited unchanged from process.env (e.g. AUTODOC_SENTRY_DSN) are ignored.
  const autodocEnvs = Object.keys(env).filter(
    (k) => k.startsWith('AUTODOC_') && env[k] !== process.env[k]
  )
  for (const autodocEnv of autodocEnvs) {
    expect(script).toContain(`$env:${autodocEnv}`)
  }
  const autodocEnvRefs = script.match(/\$env:(AUTODOC_[A-Z0-9_]+)/g) ?? []
  const missingAutodocEnvs = [
    ...new Set(autodocEnvRefs.map((ref) => ref.slice('$env:'.length)))
  ].filter((name) => !(name in env))
  expect(
    missingAutodocEnvs,
    `Missing AUTODOC_ env variables: ${missingAutodocEnvs.join(', ')}`
  ).toEqual([])
}

function expectAttachOnly(script: string): void {
  expect(script).not.toMatch(/New-Object[^;]*-Com|CreateInstance|Start-Process|GetObject\(/i)
  expect(script).toContain("GetActiveObject('Outlook.Application')")
  // Only MK_E_UNAVAILABLE (0x800401E3) means "not running"; other COM errors must surface.
  expect(script).toContain('HResult -ne -2147221021')
  const notRunningIdx = script.indexOf('throw $env:AUTODOC_OUTLOOK_NOT_RUNNING_ERROR')
  expect(notRunningIdx).toBeGreaterThan(0)
  expect(notRunningIdx).toBeLessThan(script.indexOf('$outlook.Session'))
  // A user-visible Outlook in this session that is not attachable yet is "starting", read-only.
  expect(script).toContain('Get-Process -Name OUTLOOK')
  expect(script).toContain('$_.MainWindowHandle -ne 0')
  expect(script).toContain('$_.SessionId -eq $sid')
  const startingIdx = script.indexOf('throw $env:AUTODOC_OUTLOOK_STARTING_ERROR')
  expect(startingIdx).toBeGreaterThan(0)
  expect(startingIdx).toBeLessThan(notRunningIdx)
}

const CLIXML_PREFIX =
  '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><S S="progress">x</S></Objs>\r\n'

function respondWithStderr(stderr: string): void {
  const error = Object.assign(new Error('Command failed'), { stderr })
  responses.push({ matches: () => true, stdout: '', error })
}

function installResponseQueue(): void {
  execFileMock.mockImplementation(
    (file: string, args: string[], optionsOrCallback: unknown, maybeCallback?: unknown) => {
      const callback =
        typeof optionsOrCallback === 'function'
          ? (optionsOrCallback as ExecFileCallback)
          : (maybeCallback as ExecFileCallback)
      const options =
        typeof optionsOrCallback === 'function'
          ? undefined
          : (optionsOrCallback as Record<string, unknown>)

      const index = responses.findIndex((response) => response.matches(file, args, options))
      if (index === -1) {
        throw new Error(`No queued response matched the spawn: ${file} ${args.join(' ')}`)
      }
      const [response] = responses.splice(index, 1)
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
    const { script, env } = lastSpawnedScript()
    expectAttachOnly(script)
    expectEnvContract(script, env)
  })

  it.each([
    ['plain stderr', 'OUTLOOK_NOT_RUNNING_ERROR\r\n'],
    ['CLIXML-wrapped stderr', `${CLIXML_PREFIX}OUTLOOK_NOT_RUNNING_ERROR\r\n`]
  ])('connect reports Outlook not running (%s) without adding an account', async (_n, stderr) => {
    usePlatform('win32')
    respondWithStderr(stderr)
    const provider = new LocalOutlookCalendarProvider()
    const result = provider.connect()
    await expect(result).rejects.toBeInstanceOf(OutlookNotRunningError)
    await expect(result).rejects.toBeInstanceOf(CalendarTransientError)
    await expect(result).rejects.toThrow(/Outlook \(classic\) is not running/)

    // Nothing leaked: the next successful connect registers exactly one fresh account.
    respondToAccountWith(ACCOUNT_JSON)
    const account = await provider.connect()
    expect(await provider.fetchAccountEmail(account.id)).toBe('user@corp.example')
  })

  it.each([
    ['plain stderr', 'OUTLOOK_NOT_RUNNING_ERROR\r\n'],
    ['CLIXML-wrapped stderr', `${CLIXML_PREFIX}OUTLOOK_NOT_RUNNING_ERROR\r\n`]
  ])('fetch reports Outlook not running (%s) as transient, not reconnect', async (_n, stderr) => {
    usePlatform('win32')
    const provider = new LocalOutlookCalendarProvider()
    respondToAccountWith(ACCOUNT_JSON)
    const account = await provider.connect()
    respondWithStderr(stderr)
    const result = provider.fetchUpcomingEvents(account.id)
    await expect(result).rejects.toBeInstanceOf(OutlookNotRunningError)
    await expect(result).rejects.not.toBeInstanceOf(ReconnectRequiredCalendarAuthError)
    await expect(result).rejects.toThrow(/Outlook \(classic\) is not running/)
  })

  it('connect reports Outlook still starting as a not-running subclass', async () => {
    usePlatform('win32')
    respondWithStderr('OUTLOOK_STARTING_ERROR\r\n')
    const result = new LocalOutlookCalendarProvider().connect()
    await expect(result).rejects.toBeInstanceOf(OutlookStartingError)
    await expect(result).rejects.toBeInstanceOf(OutlookNotRunningError)
    await expect(result).rejects.toThrow(
      'Classic Outlook is still starting. Wait a minute or two, then try again.'
    )
  })

  describe('how long the Outlook window has existed', () => {
    it.each([
      ['OUTLOOK_STARTING_ERROR:75\r\n', 75],
      ['OUTLOOK_STARTING_ERROR:0', 0],
      ['OUTLOOK_STARTING_ERROR\r\n', undefined],
      ['OUTLOOK_STARTING_ERROR:abc', undefined],
      ['OUTLOOK_STARTING_ERROR:-5', undefined],
      ['OUTLOOK_STARTING_ERROR:12abc', undefined],
      ['OUTLOOK_STARTING_ERROR:99999999999999999999', undefined],
      [null, undefined]
    ])('parses %j as %s', (detail, expected) => {
      expect(parseOutlookRunningSeconds(detail)).toBe(expected)
    })

    it('connect carries the age on the starting error', async () => {
      usePlatform('win32')
      respondWithStderr('OUTLOOK_STARTING_ERROR:75\r\n')
      await expect(new LocalOutlookCalendarProvider().connect()).rejects.toMatchObject({
        outlookRunningSeconds: 75
      })
    })

    it('connect tells an Outlook open for over a minute to be clicked into', async () => {
      usePlatform('win32')
      respondWithStderr('OUTLOOK_STARTING_ERROR:61\r\n')
      await expect(new LocalOutlookCalendarProvider().connect()).rejects.toThrow(
        OUTLOOK_NOT_READY_MESSAGE
      )
    })

    it.each([
      'OUTLOOK_STARTING_ERROR:60\r\n',
      'OUTLOOK_STARTING_ERROR:5\r\n',
      'OUTLOOK_STARTING_ERROR\r\n',
      'OUTLOOK_STARTING_ERROR:x\r\n'
    ])('connect keeps the starting message for %j', async (stderr) => {
      usePlatform('win32')
      respondWithStderr(stderr)
      await expect(new LocalOutlookCalendarProvider().connect()).rejects.toThrow(
        OUTLOOK_STARTING_MESSAGE
      )
    })

    it('a calendar read carries the age, or none when it is missing or garbage', async () => {
      usePlatform('win32')
      const provider = new LocalOutlookCalendarProvider()
      respondToAccountWith(ACCOUNT_JSON)
      const account = await provider.connect()
      const read = async (stderr: string): Promise<unknown> => {
        respondWithStderr(stderr)
        return provider.fetchUpcomingEvents(account.id).catch((e: OutlookStartingError) => e)
      }

      expect(await read('OUTLOOK_STARTING_ERROR:300\r\n')).toMatchObject({
        outlookRunningSeconds: 300
      })
      expect(await read('OUTLOOK_STARTING_ERROR\r\n')).toHaveProperty(
        'outlookRunningSeconds',
        undefined
      )
      expect(await read('OUTLOOK_STARTING_ERROR:oops\r\n')).toHaveProperty(
        'outlookRunningSeconds',
        undefined
      )
    })

    it('the scripts report the earliest StartTime and still never start Outlook', async () => {
      usePlatform('win32')
      const provider = new LocalOutlookCalendarProvider()
      respondToAccountWith(ACCOUNT_JSON)
      const account = await provider.connect()
      const accountScript = lastSpawnedScript().script
      respondToEventsWith({ Events: [], Truncated: false })
      await provider.fetchUpcomingEvents(account.id)
      const eventsScript = lastSpawnedScript().script
      expect(eventsScript).not.toBe(accountScript)
      for (const script of [accountScript, eventsScript]) {
        expect(script).toContain('$_.StartTime')
        expect(script).toContain("$env:AUTODOC_OUTLOOK_STARTING_ERROR + ':' + $age")
        expectAttachOnly(script)
      }
    })
  })

  describe('while Outlook is closed', () => {
    const NOT_RUNNING = 'OUTLOOK_NOT_RUNNING_ERROR\r\n'

    async function connectedProvider() {
      usePlatform('win32')
      const provider = new LocalOutlookCalendarProvider()
      respondToAccountWith(ACCOUNT_JSON)
      const account = await provider.connect()
      return { provider, account }
    }

    it('asks the manager to save its reads, and keeps no cache of its own', async () => {
      const { provider, account } = await connectedProvider()
      expect(provider.persistsLastGood).toBe(true)

      respondToEventsWith({
        Events: [
          {
            EntryID: 'AAA111',
            Subject: 'Planning',
            Start: iso(1),
            End: iso(2),
            AllDayEvent: false,
            Attendees: null,
            GlobalAppointmentID: 'AAA111',
            AppointmentRecurrenceState: 0,
            JoinUrl: null
          }
        ],
        Truncated: false
      })
      await expect(provider.fetchUpcomingEvents(account.id)).resolves.toHaveLength(1)

      // The failure must reach the manager, which decides what to show and says it is old.
      respondWithStderr(NOT_RUNNING)
      await expect(provider.fetchUpcomingEvents(account.id)).rejects.toBeInstanceOf(
        OutlookNotRunningError
      )
    })

    it('reports Outlook still starting as a not-running error, with no events', async () => {
      const { provider, account } = await connectedProvider()
      respondWithStderr('OUTLOOK_STARTING_ERROR\r\n')
      await expect(provider.fetchUpcomingEvents(account.id)).rejects.toBeInstanceOf(
        OutlookStartingError
      )
    })

    it('rejects when Outlook is not running and nothing was fetched before', async () => {
      const { provider, account } = await connectedProvider()
      respondWithStderr(NOT_RUNNING)
      await expect(provider.fetchUpcomingEvents(account.id)).rejects.toBeInstanceOf(
        OutlookNotRunningError
      )
    })

    it('does not serve the cache on an account mismatch', async () => {
      const { provider, account } = await connectedProvider()
      respondWithStderr('ACCOUNT_MISMATCH_ERROR\r\n')
      await expect(provider.fetchUpcomingEvents(account.id)).rejects.toBeInstanceOf(
        ReconnectRequiredCalendarAuthError
      )
    })

    it.each(['null', '', 'not json', '42', '[]'])(
      'treats events output %j as a temporary failure, not a crash',
      async (stdout) => {
        const { provider, account } = await connectedProvider()
        responses.push({
          matches: (file, args) => file === 'powershell.exe' && args.includes('-EncodedCommand'),
          stdout
        })

        const result = provider.fetchUpcomingEvents(account.id)

        await expect(result).rejects.toBeInstanceOf(CalendarTransientError)
        await expect(result).rejects.not.toBeInstanceOf(TypeError)
        await expect(result).rejects.not.toBeInstanceOf(OutlookNotRunningError)
      }
    )

    it('reports generic transient failures apart from Outlook being closed', async () => {
      const { provider, account } = await connectedProvider()
      respondWithStderr('COM exploded\r\n')
      const result = provider.fetchUpcomingEvents(account.id)
      await expect(result).rejects.toBeInstanceOf(CalendarTransientError)
      await expect(result).rejects.not.toBeInstanceOf(OutlookNotRunningError)
    })
  })

  it('surfaces a transient error when the COM profile read fails', async () => {
    usePlatform('win32')
    respondWithError('Outlook is not installed')

    const provider = new LocalOutlookCalendarProvider()
    await expect(provider.connect()).rejects.toThrow(/Could not read the local Outlook profile/)
  })

  it('treats a null profile read as a temporary failure, not a crash', async () => {
    usePlatform('win32')
    respondToAccountWith('null')

    const provider = new LocalOutlookCalendarProvider()
    const result = provider.connect()

    await expect(result).rejects.toBeInstanceOf(CalendarTransientError)
    await expect(result).rejects.toThrow(/Could not read the local Outlook profile/)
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
          GlobalAppointmentID: '040000008200E000',
          AppointmentRecurrenceState: 0,
          JoinUrl: null
        },
        {
          EntryID: 'DDEEFF',
          Subject: 'Weekly Roadmap Sync',
          Start: iso(6),
          End: iso(7),
          AllDayEvent: false,
          Attendees: null,
          GlobalAppointmentID: '001122',
          AppointmentRecurrenceState: 1,
          JoinUrl: 'https://teams.microsoft.com/l/meetup-join/x'
        }
      ],
      Truncated: false
    })
    const account = await provider.connect()
    const events: CalendarEvent[] = await provider.fetchUpcomingEvents(account.id)

    // Check script contract
    const { script, env } = lastSpawnedScript()
    expectEnvContract(script, env)
    expectAttachOnly(script)
    // Verify that the sorting order is ascending and that IncludeRecurrences is set after Sort
    const sortIdx = script.indexOf('Sort("[Start]", $false)')
    const recurrencesIdx = script.indexOf('IncludeRecurrences = $true')
    expect(sortIdx).toBeGreaterThan(0)
    expect(recurrencesIdx).toBeGreaterThan(sortIdx)

    expect(events).toHaveLength(2)

    const [sync, weekly] = events
    expect(sync.id).toBe('local-outlook_aabbcc')
    expect(sync.externalId).toBe('aabbcc')
    expect(sync.recurringEventId).toBeNull()
    expect(sync.attendees).toEqual(['alice@corp.example', 'bob@corp.example'])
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
          GlobalAppointmentID: 'AAAA00',
          AppointmentRecurrenceState: 0,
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

  it('falls back to the EntryID for occurrence IDs when GlobalAppointmentID is missing', async () => {
    usePlatform('win32')
    const provider = new LocalOutlookCalendarProvider()
    respondToAccountWith(ACCOUNT_JSON)
    const occurrence = {
      EntryID: 'AABB11',
      Subject: 'Standup',
      Start: iso(4),
      End: iso(5),
      AllDayEvent: false,
      Attendees: null,
      GlobalAppointmentID: null,
      AppointmentRecurrenceState: 2,
      JoinUrl: null
    }
    const account = await provider.connect()
    respondToEventsWith({ Events: [occurrence], Truncated: false })
    const [first] = await provider.fetchUpcomingEvents(account.id)
    respondToEventsWith({ Events: [occurrence], Truncated: false })
    const [second] = await provider.fetchUpcomingEvents(account.id)

    expect(first.id.startsWith('local-outlook_null:')).toBe(false)
    expect(first.id).toBe(second.id)
  })

  it('reads the account mismatch marker from CLIXML-wrapped stderr', async () => {
    usePlatform('win32')
    const provider = new LocalOutlookCalendarProvider()
    respondToAccountWith(ACCOUNT_JSON)
    const account = await provider.connect()
    const error = Object.assign(new Error('Command failed'), {
      stderr:
        '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><S S="progress">x</S></Objs>\r\nACCOUNT_MISMATCH_ERROR\r\n'
    })
    responses.push({ matches: () => true, stdout: '', error })
    await expect(provider.fetchUpcomingEvents(account.id)).rejects.toBeInstanceOf(
      ReconnectRequiredCalendarAuthError
    )
  })

  it('trims trailing punctuation from regex-matched meeting links only', async () => {
    usePlatform('win32')
    const provider = new LocalOutlookCalendarProvider()
    respondToAccountWith(ACCOUNT_JSON)
    const account = await provider.connect()
    respondToEventsWith({ Events: [], Truncated: false })
    await provider.fetchUpcomingEvents(account.id)
    const { script } = lastSpawnedScript()
    expect(script.split(".TrimEnd('.'")).toHaveLength(3)
  })

  describe('what an appointment says about the user', () => {
    function comAppointment(extra: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        EntryID: 'AABBCC',
        Subject: 'Roadmap Sync',
        Start: iso(2),
        End: iso(3),
        AllDayEvent: false,
        Attendees: null,
        GlobalAppointmentID: '040000008200E000',
        AppointmentRecurrenceState: 0,
        JoinUrl: null,
        ...extra
      }
    }

    async function read(appointments: Record<string, unknown>[]): Promise<CalendarEvent[]> {
      usePlatform('win32')
      const provider = new LocalOutlookCalendarProvider()
      respondToAccountWith(ACCOUNT_JSON)
      const account = await provider.connect()
      respondToEventsWith({
        Events: appointments.map((appointment, index) => ({
          ...appointment,
          EntryID: `AA${index}`
        })),
        Truncated: false
      })
      return provider.fetchUpcomingEvents(account.id)
    }

    it('reads ResponseStatus and MeetingStatus, each in its own try, and returns them', async () => {
      usePlatform('win32')
      const provider = new LocalOutlookCalendarProvider()
      respondToAccountWith(ACCOUNT_JSON)
      const account = await provider.connect()
      respondToEventsWith({ Events: [], Truncated: false })
      await provider.fetchUpcomingEvents(account.id)
      const { script, env } = lastSpawnedScript()
      expectEnvContract(script, env)
      expect(script).toContain(
        'try { $responseStatus = [int]$appt.ResponseStatus } catch { $responseStatus = $null }'
      )
      expect(script).toContain(
        'try { $meetingStatus = [int]$appt.MeetingStatus } catch { $meetingStatus = $null }'
      )
      expect(script).toContain('ResponseStatus = $responseStatus;')
      expect(script).toContain('MeetingStatus = $meetingStatus;')
      // Both reads sit before the item is added, inside the per-item try.
      const addIdx = script.indexOf('$events.Add(')
      expect(script.indexOf('$responseStatus = [int]')).toBeLessThan(addIdx)
      expect(script.indexOf('$meetingStatus = [int]')).toBeLessThan(addIdx)
      expectAttachOnly(script)
    })

    it.each([
      [2, 'tentative'],
      [3, 'accepted'],
      [4, 'declined'],
      [5, 'needs-action'],
      [0, 'unknown']
    ])('maps a received meeting with ResponseStatus %i to %s', async (ResponseStatus, expected) => {
      const [event] = await read([comAppointment({ ResponseStatus, MeetingStatus: 3 })])
      expect(event.selfResponse).toBe(expected)
      expect(event.isOrganizer).toBe(false)
      expect(event.isCancelled).toBeUndefined()
    })

    it.each([0, 1])(
      'reads MeetingStatus %i as the user\u2019s own accepted entry',
      async (MeetingStatus) => {
        const [event] = await read([comAppointment({ ResponseStatus: 0, MeetingStatus })])
        expect(event).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
      }
    )

    it('reads ResponseStatus 1 (organized) as the user organizing, whatever MeetingStatus says', async () => {
      const events = await read([
        comAppointment({ ResponseStatus: 1, MeetingStatus: 1 }),
        comAppointment({ ResponseStatus: 1, MeetingStatus: 3 }),
        comAppointment({ ResponseStatus: 1, MeetingStatus: null })
      ])
      for (const event of events) {
        expect(event).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
      }
    })

    it.each([5, 7])('reads MeetingStatus %i as cancelled', async (MeetingStatus) => {
      const [event] = await read([comAppointment({ ResponseStatus: 0, MeetingStatus })])
      expect(event.isCancelled).toBe(true)
    })

    it('keeps the event and says nothing when either read failed or was missing', async () => {
      const events = await read([
        comAppointment({ ResponseStatus: null, MeetingStatus: 3 }),
        comAppointment({ ResponseStatus: 3, MeetingStatus: null }),
        comAppointment()
      ])
      expect(events).toHaveLength(3)
      expect(events[0]).toMatchObject({ selfResponse: 'unknown', isOrganizer: false })
      expect(events[1].selfResponse).toBe('accepted')
      expect(events[1].isOrganizer).toBeUndefined()
      expect(events[2].selfResponse).toBe('unknown')
      expect(events[2].isOrganizer).toBeUndefined()
      expect(events[2].isCancelled).toBeUndefined()
    })
  })

  it('survives an app restart without token-store entries', async () => {
    usePlatform('win32')
    const { CalendarManager } = await import('../calendar-manager')
    const { SavedCalendarEventsStore } = await import('../calendar-saved-events')
    const cacheDir = mkdtempSync(join(tmpdir(), 'autodoc-outlook-restart-'))
    const savedEvents = new SavedCalendarEventsStore(() => cacheDir)

    // First session: user connects the local Outlook account.
    respondToAccountWith(ACCOUNT_JSON)
    const first = new CalendarManager({ savedEvents })
    await first.connect('local-outlook')
    expect(first.getAccounts().map((account) => account.provider)).toEqual(['local-outlook'])

    // Simulated restart: fresh manager, same persisted store, no tokens stored.
    respondToAccountWith(ACCOUNT_JSON)
    const second = new CalendarManager({ savedEvents })
    const restored = await second.initialize()
    expect(restored.map((account) => account.provider)).toEqual(['local-outlook'])
    expect(restored[0].email).toBe('user@corp.example')
    expect(second.isConnected()).toBe(true)

    // Events still fetch after the restart.
    respondToEventsWith({ Events: [], Truncated: false })
    await expect(second.fetchAllUpcomingEvents()).resolves.toEqual([])
    await savedEvents.idle()
    rmSync(cacheDir, { recursive: true, force: true })
  }, 20_000) // cold dynamic imports are slow under full-suite load on Windows
})
