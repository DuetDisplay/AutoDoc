import { execFile } from 'child_process'
import { promisify } from 'util'
import { access } from 'node:fs/promises'
import { OUTLOOK_NOT_READY_MESSAGE, OUTLOOK_STARTING_MESSAGE } from '../../shared/calendar-errors'
import type { CalendarAccount, CalendarEvent, CalendarSelfResponse } from '../../shared/types'
import type { CalendarProvider } from './calendar-types'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  CalendarTransientError,
  OutlookNotRunningError,
  OutlookStartingError,
  isOutlookNotReadyAge,
  ReconnectRequiredCalendarAuthError,
  UnsupportedCalendarAccountError
} from './calendar-error-classification'

const execFileAsync = promisify(execFile)

const COM_TIMEOUT_MS = 30_000
const COM_MAX_BUFFER_BYTES = 16 * 1024 * 1024
const MAX_EVENTS = 100
const DAY_MS = 24 * 60 * 60 * 1000

const ACCOUNT_MISMATCH_ERROR = 'ACCOUNT_MISMATCH_ERROR'
const OUTLOOK_NOT_RUNNING_ERROR = 'OUTLOOK_NOT_RUNNING_ERROR'
const OUTLOOK_STARTING_ERROR = 'OUTLOOK_STARTING_ERROR'

export const OUTLOOK_PATHS = [
  // Click-to-Run — 64-bit (Microsoft 365, Office 2021, Office 2024)
  'C:\\Program Files\\Microsoft Office\\root\\Office16\\OUTLOOK.EXE',

  // Click-to-Run — 32-bit Office on Windows x64
  'C:\\Program Files (x86)\\Microsoft Office\\root\\Office16\\OUTLOOK.EXE',

  // Legacy MSI install
  'C:\\Program Files\\Microsoft Office\\Office16\\OUTLOOK.EXE',
  'C:\\Program Files (x86)\\Microsoft Office\\Office16\\OUTLOOK.EXE'
]

interface ComOutlookAccount {
  Email: string | null
  SmtpAddress: string | null
  UserName: string | null
}

interface ComRecipient {
  Name: string | null
  Email: string | null
}

interface ComAppointment {
  EntryID: string
  Subject: string | null
  Start: string
  End: string
  AllDayEvent: boolean
  Attendees: ComRecipient[] | null
  GlobalAppointmentID: string | null
  AppointmentRecurrenceState: number
  JoinUrl: string | null
  /** OlResponseStatus; null or missing when the script could not read it. */
  ResponseStatus?: number | null
  /** OlMeetingStatus; null or missing when the script could not read it. */
  MeetingStatus?: number | null
}

// OlMeetingStatus: 0 non-meeting and 1 meeting are the user's own; 5 and 7 are cancelled.
const OL_MEETING_NON_MEETING = 0
const OL_MEETING = 1
const OL_MEETING_CANCELED = 5
const OL_MEETING_RECEIVED_AND_CANCELED = 7
// OlResponseStatus.
const OL_RESPONSE_ORGANIZED = 1
const OL_RESPONSE_TENTATIVE = 2
const OL_RESPONSE_ACCEPTED = 3
const OL_RESPONSE_DECLINED = 4
const OL_RESPONSE_NOT_RESPONDED = 5

// The organizer's own response (OL_RESPONSE_ORGANIZED) is handled as an own entry in mapEvent.
function toOutlookSelfResponse(responseStatus: number | null | undefined): CalendarSelfResponse {
  switch (responseStatus) {
    case OL_RESPONSE_ACCEPTED:
      return 'accepted'
    case OL_RESPONSE_TENTATIVE:
      return 'tentative'
    case OL_RESPONSE_DECLINED:
      return 'declined'
    case OL_RESPONSE_NOT_RESPONDED:
      return 'needs-action'
    default:
      return 'unknown'
  }
}

interface ComEventsPayload {
  Events: ComAppointment[]
  Truncated: boolean
}

async function runPowerShell(
  script: string,
  env: NodeJS.ProcessEnv | undefined = undefined
): Promise<string> {
  // -EncodedCommand takes base64 UTF-16LE: argv quoting can never mangle the script.
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const result = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    {
      encoding: 'utf8',
      timeout: COM_TIMEOUT_MS,
      maxBuffer: COM_MAX_BUFFER_BYTES,
      windowsHide: true,
      env: { ...process.env, ...env }
    }
  )
  return result.stdout
}

/**
 * Seconds the windowed Outlook has been running, from the script's `OUTLOOK_STARTING_ERROR:<n>`
 * marker. Undefined when the number is missing or not a plain non-negative integer.
 */
export function parseOutlookRunningSeconds(detail: string | null | undefined): number | undefined {
  const match = detail?.match(new RegExp(`${OUTLOOK_STARTING_ERROR}:(\\d{1,9})(?!\\w)`))
  if (!match) return undefined
  const seconds = Number(match[1])
  return Number.isSafeInteger(seconds) ? seconds : undefined
}

function getStdErrMessage(error: unknown): string | null {
  const stderr = (error as { stderr?: string } | null)?.stderr
  if (!stderr) return null
  const message = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#< CLIXML') && !line.startsWith('<Objs'))
    .join('\n')
  return message || null
}

// Attach to a running Outlook instead of creating one: New-Object -ComObject launches a hidden
// OUTLOOK.EXE -Embedding when Outlook is closed, which blocked the user from opening Outlook.
// Outlook only becomes attachable once its window has lost focus after starting, so a sync that
// runs while a just-opened Outlook still has focus reports "not running" (the manager then shows
// the last good events and says they are old); the next sync attaches. A New-Object fallback for that case was tried and dropped: it
// spawned short-lived -Embedding processes and could leave a hidden Outlook behind a hung one.
// A read-only process check (an Outlook with a window in this session) tells "still starting"
// from "not running".
// Runs when GetActiveObject found no Outlook. A windowed Outlook in this session is "starting"; its
// age (whole seconds since the earliest StartTime) rides on the marker as `<marker>:<seconds>` so
// the app can tell a fresh start from an Outlook that never registered itself. The number is left
// out when StartTime cannot be read (access denied).
const COM_ATTACH_FAILED_PS = [
  `if ($null -eq $outlook) {`,
  `  $sid = (Get-Process -Id $PID).SessionId;`,
  `  $procs = @(Get-Process -Name OUTLOOK -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sid -and $_.MainWindowHandle -ne 0 });`,
  `  if ($procs.Count -gt 0) {`,
  `    $age = $null;`,
  `    try { $earliest = @($procs | ForEach-Object { $_.StartTime } | Sort-Object)[0]; $age = [int][Math]::Floor(((Get-Date) - $earliest).TotalSeconds) } catch { $age = $null };`,
  `    if ($null -ne $age -and $age -ge 0) { throw ($env:AUTODOC_OUTLOOK_STARTING_ERROR + ':' + $age) };`,
  `    throw $env:AUTODOC_OUTLOOK_STARTING_ERROR`,
  `  };`,
  `  throw $env:AUTODOC_OUTLOOK_NOT_RUNNING_ERROR`,
  `};`
].join(' ')

const COM_ACCOUNT_SCRIPT = [
  `try {`,
  `  $ErrorActionPreference = "Stop";`,
  `  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8;`,
  `  $outlook = $null;`,
  `  try { $outlook = [System.Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') } catch { if ($_.Exception.GetBaseException().HResult -ne -2147221021) { throw }; $outlook = $null };`,
  `  ${COM_ATTACH_FAILED_PS}`,
  `  $ns = $outlook.Session;`,
  `  $user = $ns.CurrentUser;`,
  `  if ($null -eq $user) { throw "No default account in the local Outlook profile" };`,
  `  $smtp = $null;`,
  `  try { $smtp = $user.AddressEntry.GetExchangeUser().PrimarySmtpAddress } catch { $smtp = $null };`,
  `  if (-not $smtp) { try { $smtp = $user.Address } catch { $smtp = $null } };`,
  `  if (-not $smtp) { throw "No SMTP address on the local Outlook profile" };`,
  `  [PSCustomObject]@{ Email = $smtp; SmtpAddress = $smtp; UserName = $user.Name } | ConvertTo-Json -Compress;`,
  `} catch {`,
  // Write error message to stderr properly as plain text instead of an XML object representation
  `  [Console]::Error.WriteLine($_.Exception.Message);`,
  `  exit 1;`,
  `}`
  // Final note : no COM cleanup (ReleaseComObject) is done on purpose as the process will end after running
].join(' ')

const COM_CALENDAR_EVENTS_SCRIPT = [
  `try {`,
  `  $ErrorActionPreference = "Stop";`,
  `  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8;`,
  `  $outlook = $null;`,
  `  try { $outlook = [System.Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') } catch { if ($_.Exception.GetBaseException().HResult -ne -2147221021) { throw }; $outlook = $null };`,
  `  ${COM_ATTACH_FAILED_PS}`,
  `  $ns = $outlook.Session;`,
  `  $user = $ns.CurrentUser;`,
  `  if ($null -eq $user) { throw "No default account in the local Outlook profile" };`,
  `  $smtp = $null;`,
  `  try { $smtp = $user.AddressEntry.GetExchangeUser().PrimarySmtpAddress } catch { $smtp = $null };`,
  `  if (-not $smtp) { try { $smtp = $user.Address } catch { $smtp = $null } };`,
  `  if (-not $smtp) { throw "No SMTP address on the local Outlook profile" };`,
  `  $ownerName = $user.Name;`,
  `  if ($env:AUTODOC_OUTLOOK_EMAIL -ne $smtp) { throw $env:AUTODOC_ACCOUNT_MISMATCH_ERROR };`,
  // 9 = OlDefaultFolders.olFolderCalendar
  `  $calendar = $ns.GetDefaultFolder(9);`,
  `  $items = $calendar.Items;`,
  // Sort ascending so recurrences are expanded (see https://learn.microsoft.com/en-us/office/vba/api/outlook.items.includerecurrences)
  `  $items.Sort("[Start]", $false);`,
  `  $items.IncludeRecurrences = $true;`,
  `  $start = ([DateTime]$env:AUTODOC_START_ISO).ToLocalTime();`,
  `  $end = ([DateTime]$env:AUTODOC_END_ISO).ToLocalTime();`,
  // Restrict's date format is locale-dependent: use the current culture's general short date/time pattern
  // Because in any time range startTime<=endTime, a filter with [Start]<=endTime and [End]>=startTime would captures:
  //   - Appointments that start and end within the specified time range
  //   - Appointments that start before the specified time range but end within the time range
  //   - Appointments that start within the specified time range but end after the time range
  //   - Appointments that start before the specified time range and end after the time range
  // See https://learn.microsoft.com/en-us/office/client-developer/outlook/pia/how-to-search-and-obtain-appointments-in-a-time-range
  `  $filter = "[Start] <= '" + $end.ToString('g') + "' AND [End] >= '" + $start.ToString('g') + "'";`,
  `  $restricted = $items.Restrict($filter);`,
  `  $events = [System.Collections.Generic.List[object]]::new();`,
  `  foreach ($appt in $restricted) {`,
  `    try {`,
  //     26 = OlObjectClass.olAppointment
  `      if ($appt.Class -ne 26) { continue };`,
  `      $joinUrl = $null;`,
  //     Identity URL from special meeting property
  `      $propNames = @(`,
  `        'http://schemas.microsoft.com/mapi/string/{00020329-0000-0000-C000-000000000046}/OnlineMeetingExternalLink',`,
  `        'http://schemas.microsoft.com/mapi/string/{00020329-0000-0000-C000-000000000046}/SkypeTeamsMeetingUrl',`,
  `        'http://schemas.microsoft.com/mapi/id/{00062002-0000-0000-C000-000000000046}/00008036',`,
  `        'http://schemas.microsoft.com/mapi/id/{00062008-0000-0000-C000-000000000046}/8240001F'`,
  `      );`,
  `      foreach ($propName in $propNames) {`,
  `        try {`,
  `          $joinUrl = $appt.PropertyAccessor.GetProperty($propName);`,
  `          if ($joinUrl) { break; }`,
  `        }`,
  `        catch {}`,
  `      };`,
  //     Identify URL from location
  `      $eventUrlPattern = 'https?://[^\\s<"'']*(zoom\\.us/j|teams\\.microsoft\\.com/l/meetup-join|meet\\.google\\.com|webex\\.com/meet)[^\\s<"'']*';`,
  `      if (-not $joinUrl) {`,
  `        if ($appt.Location -match $eventUrlPattern) {`,
  `          $joinUrl = $Matches[0].TrimEnd('.', ',', ';', ':', '!', '?', ')', ']', '}'); `,
  `        }`,
  `      }`,
  //     Body is by far the most expensive COM read: fetch it only when we still need to look for a meeting URL.
  `      if (-not $joinUrl) {`,
  `        try {`,
  `          $body = $appt.Body;`,
  `          if ($body -match $eventUrlPattern) {`,
  `            $joinUrl = $Matches[0].TrimEnd('.', ',', ';', ':', '!', '?', ')', ']', '}'); `,
  `          }`,
  `        }`,
  `        catch {}`,
  `      };`,
  //     Resolve each recipient to an SMTP address inside COM: the Required/CC/Optional
  //     string properties are display-name blobs whose commas break naive parsing.
  //     PR_SMTP_ADDRESS (0x39FE001E) covers non-Exchange entries GetExchangeUser
  //     cannot resolve. The connected account's row is skipped here and re-checked
  //     against the stored account email in parseAttendees.
  `      $recips = [System.Collections.Generic.List[object]]::new();`,
  `      foreach ($r in $appt.Recipients) {`,
  `        try {`,
  `          $entry = $r.AddressEntry;`,
  `          $addr = $null;`,
  `          try { $addr = $entry.GetExchangeUser().PrimarySmtpAddress } catch { $addr = $null };`,
  `          if (-not $addr) { try { $addr = $entry.PropertyAccessor.GetProperty("http://schemas.microsoft.com/mapi/proptag/0x39FE001E") } catch { $addr = $null } };`,
  `          if (-not $addr -and $entry.Type -eq "SMTP") { try { $addr = $entry.Address } catch { $addr = $null } };`,
  `          if ($addr -and $addr.Trim() -eq $smtp) { continue };`,
  `          if (-not $addr -and $ownerName -and $r.Name -eq $ownerName) { continue };`,
  `          if (-not $addr -and -not $r.Name) { continue };`,
  `          $recips.Add([PSCustomObject]@{ Name = [string]$r.Name; Email = $addr });`,
  `        } catch { continue };`,
  `      };`,
  //     ResponseStatus and MeetingStatus: each read has its own try, so an item that cannot answer
  //     one still comes back with everything else (null means "unknown" to the app).
  `      $responseStatus = $null;`,
  `      try { $responseStatus = [int]$appt.ResponseStatus } catch { $responseStatus = $null };`,
  `      $meetingStatus = $null;`,
  `      try { $meetingStatus = [int]$appt.MeetingStatus } catch { $meetingStatus = $null };`,
  `      $events.Add([PSCustomObject]@{`,
  `        EntryID = $appt.EntryID;`,
  `        Subject = $appt.Subject;`,
  `        Start = $appt.Start.ToUniversalTime().ToString("o");`,
  `        End = $appt.End.ToUniversalTime().ToString("o");`,
  `        AllDayEvent = $appt.AllDayEvent;`,
  `        Attendees = $recips.ToArray();`,
  `        GlobalAppointmentID = $appt.GlobalAppointmentID;`,
  `        AppointmentRecurrenceState = [int]$appt.RecurrenceState;`,
  `        JoinUrl = $joinUrl;`,
  `        ResponseStatus = $responseStatus;`,
  `        MeetingStatus = $meetingStatus;`,
  `      });`,
  `      if ($events.Count -ge [int]$env:AUTODOC_MAX_EVENTS) { break };`,
  `    } catch {`,
  //     Skip items that fail to read (corrupt, protected, odd types)
  `      continue;`,
  `    }`,
  `  };`,
  `  $payload = [PSCustomObject]@{ Events = $events.ToArray(); Truncated = ($events.Count -ge [int]$env:AUTODOC_MAX_EVENTS) };`,
  `  $payload | ConvertTo-Json -Compress -Depth 6;`,
  `} catch {`,
  // Write error message to stderr properly as plain text instead of an XML object representation
  `  [Console]::Error.WriteLine($_.Exception.Message);`,
  `  exit 1;`,
  `}`
  // Final note : no COM cleanup (ReleaseComObject) is done on purpose as the process will end after running
].join(' ')

function toHexIdentity(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  return /^[0-9a-f]+$/i.test(trimmed) ? trimmed.toLowerCase() : null
}

function toEpochMs(value: string | null | undefined): number {
  if (!value) return 0
  const parsed = new Date(value).getTime()
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Recipients arrive from the COM script pre-resolved: each row is a structured
 * { Name, Email } pair, so nothing is ever split on commas and a display name
 * stands in only when the address book had no SMTP address. The connected
 * account is skipped PowerShell-side; the stored account email is re-checked
 * here so the owner can never leak back into the attendee list.
 */
function parseAttendees(
  recipients: ComRecipient[] | null | undefined,
  ownerEmail: string
): string[] {
  const owner = ownerEmail.toLowerCase()
  const seen = new Set<string>()
  const attendees: string[] = []
  for (const recipient of recipients ?? []) {
    const email = recipient.Email?.trim() || null
    const name = recipient.Name?.trim() || null
    const identity = email ?? name
    if (!identity) continue
    const key = identity.toLowerCase()
    if (key === owner || seen.has(key)) continue
    seen.add(key)
    attendees.push(identity)
  }
  return attendees
}

/**
 * IncludeRecurrences expands recurring masters across the whole sorted
 * sequence, so the Restrict window is padded by a full day at each end:
 * - before: catch occurrences that started before the window but are still
 *   running (kept by the overlap filter in fetchEvents);
 * - after: work around the known quirk where the last occurrence of a series
 *   can be missed when its start falls exactly at the boundary.
 */
function padWindowForRecurrences(
  startMs: number,
  endMs: number
): { startIso: string; endIso: string } {
  return {
    startIso: new Date(startMs - DAY_MS).toISOString(),
    endIso: new Date(endMs + DAY_MS).toISOString()
  }
}

export function isLocalOutlookSupportedPlatform(): boolean {
  return process.platform === 'win32'
}

export async function isOutlookInstalled(): Promise<boolean> {
  if (process.platform !== 'win32') return false

  for (const p of OUTLOOK_PATHS) {
    try {
      await access(p)
      return true
    } catch {
      // continue
    }
  }
  return false
}

export class LocalOutlookCalendarProvider implements CalendarProvider {
  readonly providerType = 'local-outlook' as const
  // Outlook can only be read while it is open: the manager saves each read for use after a restart.
  readonly persistsLastGood = true

  private pendingConnect: { cancelled: boolean } | null = null

  private accounts = new Map<string, string>()

  isConnected(accountId: string): boolean {
    return this.accounts.has(accountId)
  }

  async cancelConnect(): Promise<void> {
    const pending = this.pendingConnect
    if (!pending) return
    pending.cancelled = true
  }

  async connect(): Promise<CalendarAccount> {
    if (process.platform !== 'win32') {
      throw new UnsupportedCalendarAccountError(
        'The local Outlook calendar is only available on Windows.'
      )
    }

    const attempt = { cancelled: false }
    this.pendingConnect = attempt
    try {
      let raw: ComOutlookAccount
      try {
        const parsed: unknown = JSON.parse(
          await runPowerShell(COM_ACCOUNT_SCRIPT, {
            AUTODOC_OUTLOOK_NOT_RUNNING_ERROR: OUTLOOK_NOT_RUNNING_ERROR,
            AUTODOC_OUTLOOK_STARTING_ERROR: OUTLOOK_STARTING_ERROR
          })
        )
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error('Unexpected output from the local Outlook profile read')
        }
        raw = parsed as ComOutlookAccount
      } catch (error) {
        const detail = getStdErrMessage(error)
        if (detail?.includes(OUTLOOK_STARTING_ERROR)) {
          // An Outlook window that has existed for over a minute without registering needs a click.
          const outlookRunningSeconds = parseOutlookRunningSeconds(detail)
          throw new OutlookStartingError(
            isOutlookNotReadyAge(outlookRunningSeconds)
              ? OUTLOOK_NOT_READY_MESSAGE
              : OUTLOOK_STARTING_MESSAGE,
            { cause: error, outlookRunningSeconds }
          )
        }
        if (detail?.includes(OUTLOOK_NOT_RUNNING_ERROR)) {
          throw new OutlookNotRunningError(
            'Outlook (classic) is not running. Open Outlook, then connect again.',
            { cause: error }
          )
        }
        throw new CalendarTransientError(
          detail
            ? `Could not read the local Outlook profile: ${detail}`
            : 'Could not read the local Outlook profile. Make sure classic Outlook is open, then try again.',
          { cause: error }
        )
      }

      // Cancellation is only honoured once the COM read has finished: the
      // superseding attempt rebinds nothing, so there is nothing to tear down
      // first, and accounts must never be updated for a cancelled attempt.
      if (attempt.cancelled) {
        throw new Error(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
      }

      const email = (raw.Email ?? raw.SmtpAddress ?? raw.UserName ?? '').trim()
      if (!email) {
        throw new CalendarTransientError(
          'Could not read the local Outlook account email. Open Outlook once and try again.'
        )
      }

      const accountId = crypto.randomUUID()
      this.accounts.set(accountId, email)
      return {
        id: accountId,
        provider: 'local-outlook',
        email,
        connectedAt: Date.now()
      }
    } finally {
      if (this.pendingConnect === attempt) {
        this.pendingConnect = null
      }
    }
  }

  /** Re-arm a persisted account after an app restart (no tokens exist to restore). */
  restoreAccount(accountId: string, email: string): void {
    this.accounts.set(accountId, email)
  }

  async disconnect(accountId: string): Promise<void> {
    this.accounts.delete(accountId)
  }

  async fetchAccountEmail(accountId: string): Promise<string | null> {
    return this.accounts.get(accountId) ?? null
  }

  async fetchUpcomingEvents(accountId: string): Promise<CalendarEvent[]> {
    const now = Date.now()
    const startIso = new Date(now).toISOString()
    const endIso = new Date(now + 7 * DAY_MS).toISOString()
    // No fallback to earlier reads here: the manager keeps the last good events (and the saved
    // copy) for every provider, and needs the failure to tell the user the list is out of date.
    return this.fetchEvents(accountId, startIso, endIso)
  }

  async fetchRecentEvents(accountId: string, daysBack = 7): Promise<CalendarEvent[]> {
    const now = Date.now()
    const startIso = new Date(now - daysBack * DAY_MS).toISOString()
    const endIso = new Date(now).toISOString()
    return this.fetchEvents(accountId, startIso, endIso)
  }

  async refreshTokens(): Promise<void> {
    // Nothing to refresh for the local Outlook profile.
  }

  private async fetchEvents(
    accountId: string,
    startIso: string,
    endIso: string
  ): Promise<CalendarEvent[]> {
    const email = this.accounts.get(accountId)
    if (!email) throw new Error(`Unknown local Outlook account: ${accountId}`)

    const windowStart = new Date(startIso).getTime()
    const windowEnd = new Date(endIso).getTime()
    const padded = padWindowForRecurrences(windowStart, windowEnd)

    let payload: ComEventsPayload
    try {
      const stdout = await runPowerShell(COM_CALENDAR_EVENTS_SCRIPT, {
        AUTODOC_OUTLOOK_EMAIL: email,
        AUTODOC_START_ISO: padded.startIso,
        AUTODOC_END_ISO: padded.endIso,
        AUTODOC_MAX_EVENTS: MAX_EVENTS.toString(),
        AUTODOC_ACCOUNT_MISMATCH_ERROR: ACCOUNT_MISMATCH_ERROR,
        AUTODOC_OUTLOOK_NOT_RUNNING_ERROR: OUTLOOK_NOT_RUNNING_ERROR,
        AUTODOC_OUTLOOK_STARTING_ERROR: OUTLOOK_STARTING_ERROR
      })
      const parsed: unknown = JSON.parse(stdout)
      // PowerShell prints `null` when it has nothing to serialise: handled below as a temporary
      // failure, like empty or broken output.
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('Unexpected output from the local Outlook calendar read')
      }
      payload = parsed as ComEventsPayload
    } catch (error) {
      const detail = getStdErrMessage(error)

      if (detail?.includes(ACCOUNT_MISMATCH_ERROR)) {
        throw new ReconnectRequiredCalendarAuthError(
          'Local Outlook (classic) needs to be reconnected to resume calendar sync.'
        )
      } else if (detail?.includes(OUTLOOK_STARTING_ERROR)) {
        throw new OutlookStartingError(OUTLOOK_STARTING_MESSAGE, {
          cause: error,
          outlookRunningSeconds: parseOutlookRunningSeconds(detail)
        })
      } else if (detail?.includes(OUTLOOK_NOT_RUNNING_ERROR)) {
        throw new OutlookNotRunningError(
          'Outlook (classic) is not running. Open Outlook to sync the local calendar.',
          { cause: error }
        )
      } else {
        throw new CalendarTransientError(
          detail
            ? `Could not read events from the local Outlook calendar: ${detail}`
            : 'Could not read events from the local Outlook calendar.',
          { cause: error }
        )
      }
    }

    if (payload.Truncated) {
      console.warn(
        `[LocalOutlookCalendarProvider] Truncated at ${MAX_EVENTS} events for ${startIso}..${endIso}`
      )
    }

    // Overlap semantics: an event that started before the window but is still
    // running is kept (this is what the before-padding in the PS script is for).
    return (payload.Events ?? [])
      .map((event) => this.mapEvent(accountId, event, email))
      .filter(
        (event) =>
          event.endTime > windowStart &&
          event.startTime < windowEnd &&
          (event.endTime > event.startTime || event.isAllDay)
      )
  }

  private mapEvent(accountId: string, event: ComAppointment, email: string): CalendarEvent {
    // GlobalAppointmentID is the iCalendar UID: identical for every occurrence
    // of a series. EntryID is unique per stored item, but Outlook returns the
    // master's EntryID for ordinary occurrences (and for exceptions surfaced
    // through folder enumeration), so EntryID cannot distinguish instances.
    // Key occurrences/exceptions by series UID + occurrence start (UTC epoch ms):
    // distinct per instance, stable across syncs, and for exceptions the start
    // is the modified start, which is what the user sees. The master keeps its
    // EntryID (unique to the master item, stable across series edits).
    const seriesId = toHexIdentity(event.GlobalAppointmentID)
    const isRecurring = event.AppointmentRecurrenceState > 0 // 1=master, 2=occurrence, 3=exception

    let externalId: string
    if (isRecurring && event.AppointmentRecurrenceState > 1) {
      // Occurrence or exception: EntryID is shared with the master.
      // We use a composite key so mapping the same occurrence twice returns the same ID,
      // while different occurrence starts return different IDs.
      // Falls back to EntryID, then 'unknown', when GlobalAppointmentID is missing or non-hex.
      externalId = `${seriesId ?? toHexIdentity(event.EntryID) ?? 'unknown'}:${toEpochMs(event.Start)}`
    } else {
      // Non-recurring item, or the series master: EntryID is unique to the item.
      externalId = toHexIdentity(event.EntryID) ?? seriesId ?? crypto.randomUUID()
    }

    // The user's own entries (a plain appointment, or a meeting they organise) are accepted.
    const ownEntry =
      event.MeetingStatus === OL_MEETING_NON_MEETING ||
      event.MeetingStatus === OL_MEETING ||
      event.ResponseStatus === OL_RESPONSE_ORGANIZED
    const isCancelled =
      event.MeetingStatus === OL_MEETING_CANCELED ||
      event.MeetingStatus === OL_MEETING_RECEIVED_AND_CANCELED
    // A missing or null MeetingStatus (an older script, or a read that failed) leaves the
    // organizer unknown rather than "not me".
    const isOrganizer = ownEntry
      ? true
      : typeof event.MeetingStatus === 'number'
        ? false
        : undefined

    return {
      id: `local-outlook_${externalId}`,
      externalId,
      accountId,
      provider: 'local-outlook',
      recurringEventId: isRecurring ? seriesId : null,
      title: event.Subject ?? 'Untitled',
      startTime: toEpochMs(event.Start),
      endTime: toEpochMs(event.End),
      isAllDay: event.AllDayEvent === true,
      attendees: parseAttendees(event.Attendees, email),
      meetingUrl: event.JoinUrl,
      autoRecord: 'off',
      syncedAt: Date.now(),
      selfResponse: ownEntry ? 'accepted' : toOutlookSelfResponse(event.ResponseStatus),
      ...(isOrganizer === undefined ? {} : { isOrganizer }),
      ...(isCancelled ? { isCancelled: true } : {})
    }
  }
}
