import { execFile } from 'child_process'
import { promisify } from 'util'
import { access } from 'node:fs/promises'
import type { CalendarAccount, CalendarEvent } from '../../shared/types'
import type { CalendarProvider } from './calendar-types'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  CalendarTransientError,
  UnsupportedCalendarAccountError
} from './calendar-error-classification'

const execFileAsync = promisify(execFile)

const COM_TIMEOUT_MS = 30_000
const COM_MAX_BUFFER_BYTES = 16 * 1024 * 1024
const MAX_EVENTS = 100
const DAY_MS = 24 * 60 * 60 * 1000
const EVENT_URL_PATTERN =
  /https?:\/\/[^\s<"']*(zoom\.us\/j|teams\.microsoft\.com\/l\/meetup-join|meet\.google\.com|webex\.com\/meet)[^\s<"']*/i
const ONLINE_MEETING_JOIN_URL_PROPERTY =
  'http://schemas.microsoft.com/mapi/id/{00062008-0000-0000-C000-000000000046}/8240001F'

const OUTLOOK_PATHS = [
  // Click-to-Run — 64-bit (Microsoft 365, Office 2021, Office 2024)
  "C:\\Program Files\\Microsoft Office\\root\\Office16\\OUTLOOK.EXE",

  // Click-to-Run — 32-bit Office on Windows x64
  "C:\\Program Files (x86)\\Microsoft Office\\root\\Office16\\OUTLOOK.EXE",

  // Legacy MSI install
  "C:\\Program Files\\Microsoft Office\\Office16\\OUTLOOK.EXE",
  "C:\\Program Files (x86)\\Microsoft Office\\Office16\\OUTLOOK.EXE",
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
  Location: string | null
  Body: string | null
  GlobalAppointmentID: string | null
  AppointmentRecurrenceState: number
  HasOnlineMeeting: boolean
  JoinUrl: string | null
}

interface ComEventsPayload {
  Events: ComAppointment[]
  Truncated: boolean
}

async function runPowerShell(script: string): Promise<string> {
  // -EncodedCommand takes base64 UTF-16LE: argv quoting can never mangle the script.
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const result = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    {
      encoding: 'utf8',
      timeout: COM_TIMEOUT_MS,
      maxBuffer: COM_MAX_BUFFER_BYTES,
      windowsHide: true
    }
  )
  return result.stdout
}

function firstStderrLine(error: unknown): string | null {
  const stderr = (error as { stderr?: string } | null)?.stderr
  if (!stderr) return null
  const line = stderr
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean)
  return line && line.length <= 300 ? line : null
}

const COM_ACCOUNT_SCRIPT = [
  '$ErrorActionPreference = "Stop";',
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
  '$outlook = New-Object -ComObject Outlook.Application;',
  'try {',
  '  $ns = $outlook.Session;',
  '  $user = $ns.CurrentUser;',
  '  if ($null -eq $user) { throw "No default account in the local Outlook profile" };',
  '  $smtp = $null;',
  '  try { $smtp = $user.AddressEntry.GetExchangeUser().PrimarySmtpAddress } catch { $smtp = $null };',
  '  if (-not $smtp) { try { $smtp = $user.Address } catch { $smtp = $null } };',
  '  if (-not $smtp) { throw "No SMTP address on the local Outlook profile" };',
  '  [PSCustomObject]@{ Email = $smtp; SmtpAddress = $smtp; UserName = $user.Name } | ConvertTo-Json -Compress;',
  '} finally {',
  '  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($ns);',
  '  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($user);',
  '  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($outlook);',
  '}'
].join(' ')

function buildCalendarEventsScript(email: string, startIso: string, endIso: string): string {
  const escapedQuotesEmail = email.replaceAll('"', '`"')
  return [
    '$ErrorActionPreference = "Stop";',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
    '$outlook = New-Object -ComObject Outlook.Application;',
    'try {',
    '  $ns = $outlook.Session;',
    '  $user = $ns.CurrentUser;',
    '  if ($null -eq $user) { throw "No default account in the local Outlook profile" };',
    '  $smtp = $null;',
    '  try { $smtp = $user.AddressEntry.GetExchangeUser().PrimarySmtpAddress } catch { $smtp = $null };',
    '  if (-not $smtp) { try { $smtp = $user.Address } catch { $smtp = $null } };',
    '  if (-not $smtp) { throw "No SMTP address on the local Outlook profile" };',
    '  $ownerName = $user.Name;',
    `  if ("${escapedQuotesEmail}" -ne $smtp) { throw "Account mismatch - expected ${escapedQuotesEmail}, got $smtp" };`,
    // 9 = OlDefaultFolders.olFolderCalendar
    '  $calendar = $ns.GetDefaultFolder(9);',
    '  $items = $calendar.Items;',
    '  $items.Sort("[Start]", $true);',
    '  $items.IncludeRecurrences = $true;',
    `  $start = ([DateTime]'${startIso}').ToLocalTime();`,
    `  $end = ([DateTime]'${endIso}').ToLocalTime();`,
    // Restrict's date format is locale-dependent: use the current culture's general short date/time pattern
    // Because in any time range startTime<=endTime, a filter with [Start]<=endTime and [End]>=startTime would captures:
    //   - Appointments that start and end within the specified time range
    //   - Appointments that start before the specified time range but end within the time range
    //   - Appointments that start within the specified time range but end after the time range
    //   - Appointments that start before the specified time range and end after the time range
    // See https://learn.microsoft.com/en-us/office/client-developer/outlook/pia/how-to-search-and-obtain-appointments-in-a-time-range
    "  $filter = \"[Start] <= '\" + $end.ToString('g') + \"' AND [End] >= '\" + $start.ToString('g') + \"'\";",
    '  $restricted = $items.Restrict($filter);',
    '  $events = [System.Collections.Generic.List[object]]::new();',
    '  foreach ($appt in $restricted) {',
    '    try {',
    //     26 = OlObjectClass.olAppointment
    '      if ($appt.Class -ne 26) { continue };',
    '      $joinUrl = $null;',
    `      try { $joinUrl = $appt.PropertyAccessor.GetProperty("${ONLINE_MEETING_JOIN_URL_PROPERTY}") } catch { $joinUrl = $null }`,
    // Body is by far the most expensive COM read: fetch it only when we still need to look for a meeting URL.
    '      $body = $null;',
    '      if (-not $joinUrl) { try { $body = $appt.Body } catch { $body = $null } };',
    // Resolve each recipient to an SMTP address inside COM: the Required/CC/Optional
    // string properties are display-name blobs whose commas break naive parsing.
    // PR_SMTP_ADDRESS (0x39FE001E) covers non-Exchange entries GetExchangeUser
    // cannot resolve. The connected account's row is skipped here and re-checked
    // against the stored account email in parseAttendees.
    '      $recips = [System.Collections.Generic.List[object]]::new();',
    '      foreach ($r in $appt.Recipients) {',
    '        try {',
    '          $entry = $r.AddressEntry;',
    '          $addr = $null;',
    '          try { $addr = $entry.GetExchangeUser().PrimarySmtpAddress } catch { $addr = $null };',
    '          if (-not $addr) { try { $addr = $entry.PropertyAccessor.GetProperty("http://schemas.microsoft.com/mapi/proptag/0x39FE001E") } catch { $addr = $null } };',
    '          if (-not $addr -and $entry.Type -eq "SMTP") { try { $addr = $entry.Address } catch { $addr = $null } };',
    '          if ($addr -and $addr.Trim() -eq $smtp) { continue };',
    '          if (-not $addr -and $ownerName -and $r.Name -eq $ownerName) { continue };',
    '          if (-not $addr -and -not $r.Name) { continue };',
    '          $recips.Add([PSCustomObject]@{ Name = [string]$r.Name; Email = $addr });',
    '        } catch { continue };',
    '      };',
    '      $events.Add([PSCustomObject]@{',
    '        EntryID = $appt.EntryID;',
    '        Subject = $appt.Subject;',
    '        Start = $appt.Start.ToUniversalTime().ToString("o");',
    '        End = $appt.End.ToUniversalTime().ToString("o");',
    '        AllDayEvent = $appt.AllDayEvent;',
    '        Attendees = $recips.ToArray();',
    '        Location = $appt.Location;',
    '        Body = $body;',
    '        GlobalAppointmentID = $appt.GlobalAppointmentID;',
    '        AppointmentRecurrenceState = [int]$appt.RecurrenceState;',
    '        HasOnlineMeeting = ($null -ne $joinUrl);',
    '        JoinUrl = $joinUrl;',
    '      });',
    `      if ($events.Count -ge ${MAX_EVENTS}) { break };`,
    '    } catch {',
    //     Skip items that fail to read (corrupt, protected, odd types)
    '      continue;',
    '    }',
    '  };',
    `  $payload = [PSCustomObject]@{ Events = $events.ToArray(); Truncated = ($events.Count -ge ${MAX_EVENTS}) };`,
    '  $payload | ConvertTo-Json -Compress -Depth 6;',
    '} finally {',
    '  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($ns);',
    '  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($calendar);',
    '  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($items);',
    '  if ($null -ne $restricted) { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($restricted) };',
    '  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($outlook);',
    '}'
  ].join(' ')
}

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

function extractMeetingUrl(
  event: Pick<ComAppointment, 'HasOnlineMeeting' | 'JoinUrl' | 'Location' | 'Body'>
): string | null {
  if (event.HasOnlineMeeting && event.JoinUrl) return event.JoinUrl

  for (const text of [event.Location ?? '', event.Body ?? '']) {
    const match = text.match(EVENT_URL_PATTERN)
    if (match) return match[0].replace(/[.,;:!?)\]}]+$/, '')
  }

  return null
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
        raw = JSON.parse(await runPowerShell(COM_ACCOUNT_SCRIPT)) as ComOutlookAccount
      } catch (error) {
        const detail = firstStderrLine(error)
        throw new CalendarTransientError(
          detail
            ? `Could not read the local Outlook profile: ${detail}`
            : 'Could not read the local Outlook profile. Make sure Outlook is installed and open it once.',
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
      const stdout = await runPowerShell(
        buildCalendarEventsScript(email, padded.startIso, padded.endIso)
      )
      payload = JSON.parse(stdout) as ComEventsPayload
    } catch (error) {
      const detail = firstStderrLine(error)
      throw new CalendarTransientError(
        detail
          ? `Could not read events from the local Outlook calendar: ${detail}`
          : 'Could not read events from the local Outlook calendar.',
        { cause: error }
      )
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
      // while different occurrence starts return different IDs
      externalId = `${seriesId}:${toEpochMs(event.Start)}`
    } else {
      // Non-recurring item, or the series master: EntryID is unique to the item.
      externalId = toHexIdentity(event.EntryID) ?? seriesId ?? crypto.randomUUID()
    }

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
      meetingUrl: extractMeetingUrl(event),
      autoRecord: 'off',
      syncedAt: Date.now()
    }
  }
}
