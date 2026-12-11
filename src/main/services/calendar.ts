import { shell } from 'electron'
import http from 'http'
import { google, type calendar_v3 } from 'googleapis'
import { OAuth2Client } from 'google-auth-library'
import crypto from 'crypto'
import { URL } from 'url'
import {
  saveTokensForAccount,
  loadTokensForAccount,
  clearTokensForAccount,
  hasTokensForAccount
} from './token-store'
import type {
  CalendarEvent,
  CalendarAccount,
  CalendarChoice,
  CalendarChoiceKind,
  CalendarChoiceList,
  CalendarSelfResponse
} from '../../shared/types'
import type { CalendarFetchOptions, CalendarProvider } from './calendar-types'
import { logAutodocEvent } from './autodoc-log'
import { markIncompleteRead } from './calendar-read-completeness'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  NO_AUTH_WORKER_MESSAGE,
  CalendarTransientError,
  GooglePrimaryCalendarMissingError,
  isGooglePrimaryCalendarMissingError,
  ReconnectRequiredCalendarAuthError,
  isInsufficientGoogleScopeError,
  isMissingGoogleCalendarError,
  isReconnectRequiredGoogleAuthError,
  isTransientCalendarError,
  getGoogleReasons
} from './calendar-error-classification'
import { mapSettledWithConcurrency } from './calendar-concurrency'
import { extractMeetingUrlFromBody, extractMeetingUrlFromLocation } from './calendar-meeting-url'
import { getConfiguredAuthWorkerUrl, requireConfiguredAuthWorkerUrl } from './distribution-config'
import { parseGoogleEventTime } from './calendar-time'
import { isPlaceholderCalendarEmail } from './calendar-dedupe'

const OAUTH_PORT = 42813
const OAUTH_CALLBACK_TIMEOUT_MS = 10 * 60 * 1000
const GOOGLE_RECONNECT_MESSAGE = 'Google Calendar needs to be reconnected to resume calendar sync.'
const GOOGLE_CALENDAR_READ_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar'
]
// Any of these lets calendarList.list run; calendar.events.readonly alone does not.
const GOOGLE_CALENDAR_LIST_SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.calendarlist',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar'
]
const PRIMARY_CALENDAR_ID = 'primary'
// Calendars read at once per account; a sync can cover up to MAX_SELECTED_CALENDARS.
const CALENDAR_FETCH_CONCURRENCY = 5
const MISSING_CALENDAR_SCOPE_MESSAGE =
  'AutoDoc needs permission to read your calendar. Connect again and leave the calendar access box ticked.'
const CLIENT_ID = '610162912921-4k5ljde2b6bf70idvq4kpdit343c1v8g.apps.googleusercontent.com'
function extractEmailFromIdToken(idToken: string | undefined): string | null {
  if (!idToken) return null

  try {
    const [, payload] = idToken.split('.')
    if (!payload) return null

    const normalizedPayload = payload.replace(/-/g, '+').replace(/_/g, '/')
    const paddedPayload = normalizedPayload.padEnd(Math.ceil(normalizedPayload.length / 4) * 4, '=')
    const parsed = JSON.parse(Buffer.from(paddedPayload, 'base64').toString('utf-8')) as {
      email?: string
    }
    return parsed.email?.trim() || null
  } catch {
    return null
  }
}

/**
 * Whether the saved token's scope allows listing calendars. Null when the token never
 * recorded its scope (older accounts), in which case the only way to know is to try.
 */
export function grantsGoogleCalendarList(scope: string | null | undefined): boolean | null {
  if (!scope) return null
  const granted = scope.split(/\s+/)
  return GOOGLE_CALENDAR_LIST_SCOPES.some((listScope) => granted.includes(listScope))
}

function getGoogleChoiceKind(entry: calendar_v3.Schema$CalendarListEntry): CalendarChoiceKind {
  const id = entry.id ?? ''
  if (entry.primary) return 'primary'
  if (id.endsWith('#holiday@group.v.calendar.google.com')) return 'holiday'
  if (id.endsWith('#contacts@group.v.calendar.google.com')) return 'birthday'
  if (entry.accessRole === 'owner') return 'owned'
  return 'shared'
}

function toGoogleCalendarChoice(entry: calendar_v3.Schema$CalendarListEntry): CalendarChoice {
  const kind = getGoogleChoiceKind(entry)
  return {
    // Save the primary calendar as "primary", not its email-address ID, so the provider
    // can always tell it apart (aliases and renamed domains change the address).
    id: kind === 'primary' ? PRIMARY_CALENDAR_ID : (entry.id as string),
    title: entry.summaryOverride?.trim() || entry.summary?.trim() || (entry.id as string),
    color: entry.backgroundColor ?? null,
    // One Google account is one group; the account row in Settings is its heading.
    sourceTitle: null,
    kind,
    defaultSelected: kind === 'primary'
  }
}

// Google event types that are time blocks, not meetings.
const GOOGLE_BLOCK_EVENT_TYPES = new Set(['focusTime', 'outOfOffice', 'workingLocation'])

function toGoogleSelfResponse(status: string | null | undefined): CalendarSelfResponse {
  switch (status) {
    case 'accepted':
      return 'accepted'
    case 'tentative':
      return 'tentative'
    case 'needsAction':
      return 'needs-action'
    case 'declined':
      return 'declined'
    default:
      return 'unknown'
  }
}

/**
 * What the event says about the user. Google's `self` flags describe the calendar being read,
 * which is a colleague on a ticked colleague calendar, so they are trusted only on the user's own
 * calendars (the primary, or one with owner access). Elsewhere the account email decides, and a
 * missing or placeholder email decides nothing.
 */
function googleSelfFields(
  event: calendar_v3.Schema$Event,
  calendar: { owned: boolean; accountEmail: string | null }
): Pick<CalendarEvent, 'selfResponse' | 'isOrganizer'> {
  const attendees = event.attendees ?? []
  const { owned, accountEmail } = calendar
  const isAccount = (email: string | null | undefined): boolean =>
    accountEmail !== null && !!email && email.trim().toLowerCase() === accountEmail

  const selfAttendee =
    (owned ? attendees.find((attendee) => attendee.self === true) : undefined) ??
    attendees.find((attendee) => isAccount(attendee.email))
  const organizerIsUser =
    (owned && event.organizer?.self === true) ||
    isAccount(event.organizer?.email) ||
    (selfAttendee !== undefined && selfAttendee.organizer === true)

  if (selfAttendee) {
    const response = toGoogleSelfResponse(selfAttendee.responseStatus)
    return {
      selfResponse: response === 'unknown' && organizerIsUser ? 'accepted' : response,
      isOrganizer: organizerIsUser
    }
  }
  if (organizerIsUser) return { selfResponse: 'accepted', isOrganizer: true }
  if (owned) {
    // Nobody else invited: the user's own entry. Invitees but not the user: say nothing.
    return attendees.length === 0
      ? { selfResponse: 'accepted', isOrganizer: true }
      : { selfResponse: 'unknown' }
  }
  return accountEmail === null
    ? { selfResponse: 'unknown' }
    : { selfResponse: 'not-invited', isOrganizer: false }
}

/**
 * Copy of a Google API error without its request details. Gaxios errors carry the request
 * config, whose URL names the calendar (often someone's email address), and the response,
 * whose body can echo it; the manager logs fetch failures. Keep only what the error
 * classifiers read: message, status, code and Google's reasons, which Gaxios leaves in
 * the response body.
 */
function withoutRequestDetails(error: unknown): unknown {
  if (!(error instanceof Error) || !('config' in error || 'response' in error)) return error
  const source = error as Error & { status?: unknown; code?: unknown }
  const reasons = getGoogleReasons(error)
  return Object.assign(new Error(error.message), {
    name: error.name,
    status: source.status,
    code: source.code,
    errors: reasons.length > 0 ? reasons.map((reason) => ({ reason })) : undefined
  })
}

export class GoogleCalendarProvider implements CalendarProvider {
  readonly providerType = 'google' as const

  // Per-account OAuth clients — created on demand
  private clients = new Map<string, OAuth2Client>()
  private pendingConnect: { cancel: () => void; closed: Promise<void> } | null = null
  // Skipped chosen calendars already warned about, per account, so a calendar that stays
  // unreadable is logged once rather than on every sync. In memory only: it holds calendar IDs,
  // which must never reach a log. Reset when the account's choice changes, and a calendar leaves
  // it when it reads successfully again.
  private warnedSkips = new Map<string, { choiceKey: string; warned: Map<string, string> }>()

  private getClient(accountId: string): OAuth2Client {
    let client = this.clients.get(accountId)
    if (!client) {
      client = new google.auth.OAuth2(CLIENT_ID)
      client.on('tokens', (newTokens) => {
        const existing = loadTokensForAccount(accountId) ?? {}
        saveTokensForAccount(accountId, { ...existing, ...newTokens })
      })
      // Load existing tokens if available
      const tokens = loadTokensForAccount(accountId)
      if (tokens) client.setCredentials(tokens)
      this.clients.set(accountId, client)
    }
    return client
  }

  isConnected(accountId: string): boolean {
    return hasTokensForAccount(accountId)
  }

  async connect(): Promise<CalendarAccount> {
    const state = crypto.randomBytes(16).toString('hex')
    const authWorkerUrl = requireConfiguredAuthWorkerUrl()
    const authUrl = `${authWorkerUrl}/auth/google?state=${encodeURIComponent(state)}`
    const callbackPromise = this.waitForCallback(state)
    // A cancel during openExternal rejects this before the await below; the await still sees it.
    callbackPromise.catch(() => {})
    await shell.openExternal(authUrl)

    const result = await callbackPromise

    const accountId = crypto.randomUUID()
    const client = new google.auth.OAuth2(CLIENT_ID)
    client.on('tokens', (newTokens) => {
      const existing = loadTokensForAccount(accountId) ?? {}
      saveTokensForAccount(accountId, { ...existing, ...newTokens })
    })
    client.setCredentials(result.tokens)
    this.clients.set(accountId, client)
    saveTokensForAccount(accountId, result.tokens)

    // The OAuth id_token already carries the account email, so read it locally to
    // return immediately. Only fall back to the network lookup (calendar list /
    // userinfo) when the token doesn't include it, so a successful sign-in surfaces
    // to the UI without waiting on an extra round-trip.
    const idToken = (result.tokens as { id_token?: string }).id_token
    const email =
      extractEmailFromIdToken(idToken) ?? (await this.fetchAccountEmail(accountId)) ?? ''

    return {
      id: accountId,
      provider: 'google',
      email,
      connectedAt: Date.now()
    }
  }

  async cancelConnect(): Promise<void> {
    const pending = this.pendingConnect
    if (!pending) return
    pending.cancel()
    // Wait for the loopback server to fully close so a superseding attempt can
    // rebind the OAuth port without hitting EADDRINUSE.
    await pending.closed
  }

  private waitForCallback(expectedState: string): Promise<{ tokens: object }> {
    return new Promise((resolve, reject) => {
      let settled = false
      let markClosed: () => void = () => {}
      const closed = new Promise<void>((resolveClosed) => {
        markClosed = resolveClosed
      })
      const server = http.createServer((req, res) => {
        const url = new URL(req.url!, `http://127.0.0.1:${OAUTH_PORT}`)
        const returnedState = url.searchParams.get('state')
        const error = url.searchParams.get('error')
        const tokenData = url.searchParams.get('tokens')

        // If state doesn't match, ignore — might be for another provider
        if (returnedState !== expectedState) {
          res.writeHead(404, { 'Content-Type': 'text/html' })
          res.end('<html><body><p>Unknown calendar authorization request.</p></body></html>')
          return
        }

        if (error) {
          res.writeHead(200, { 'Content-Type': 'text/html' })
          res.end('<html><body><p>Authorization failed. You may close this tab.</p></body></html>')
          rejectAndClose(new Error(error))
          return
        }

        if (!tokenData) {
          res.writeHead(200, { 'Content-Type': 'text/html' })
          res.end('<html><body><p>Missing token data. Please try again.</p></body></html>')
          rejectAndClose(new Error('Missing token data'))
          return
        }

        let tokens: Record<string, unknown>
        try {
          tokens = JSON.parse(atob(tokenData))
        } catch {
          res.writeHead(200, { 'Content-Type': 'text/html' })
          res.end('<html><body><p>Invalid token data. Please try again.</p></body></html>')
          rejectAndClose(new Error('Invalid token data'))
          return
        }

        if (tokens.expires_in && !tokens.expiry_date) {
          tokens.expiry_date = Date.now() + (tokens.expires_in as number) * 1000
        }

        if (typeof tokens.scope === 'string') {
          const granted = tokens.scope.split(/\s+/).filter(Boolean)
          if (!GOOGLE_CALENDAR_READ_SCOPES.some((scope) => granted.includes(scope))) {
            res.writeHead(200, { 'Content-Type': 'text/html' })
            res.end(`<html><body><p>${MISSING_CALENDAR_SCOPE_MESSAGE}</p></body></html>`)
            rejectAndClose(new Error(MISSING_CALENDAR_SCOPE_MESSAGE))
            return
          }
        } else {
          logAutodocEvent({
            area: 'calendar',
            level: 'warn',
            message: 'Google calendar scope could not be verified from the token response',
            context: { provider: 'google' }
          })
        }

        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end(
          '<html><body><p>Connected to Google Calendar! You may close this tab.</p></body></html>'
        )
        resolveAndClose({ tokens })
      })

      const timeout = setTimeout(() => {
        rejectAndClose(new Error('Calendar connection timed out'))
      }, OAUTH_CALLBACK_TIMEOUT_MS)
      const cancel = (): void => rejectAndClose(new Error(CALENDAR_CONNECTION_CANCELLED_MESSAGE))
      this.pendingConnect = { cancel, closed }

      const closeServer = (): Promise<void> => {
        return new Promise((resolveClose) => {
          try {
            server.close(() => resolveClose())
            // The browser keeps the loopback socket alive, so server.close() would
            // otherwise wait for its idle timeout (the 2-3s "stuck connecting" lag).
            // Drop those sockets so close() resolves right away.
            ;(server as { closeAllConnections?: () => void }).closeAllConnections?.()
          } catch {
            // The server may not have started listening yet.
            resolveClose()
          }
        })
      }

      const cleanup = async (): Promise<void> => {
        clearTimeout(timeout)
        if (this.pendingConnect?.cancel === cancel) {
          this.pendingConnect = null
        }
        await closeServer()
        markClosed()
      }

      function resolveAndClose(result: { tokens: object }): void {
        if (settled) return
        settled = true
        // Surface the result immediately; tokens are already in hand. Tearing down
        // the loopback server is just cleanup and must not delay the UI.
        resolve(result)
        void cleanup()
      }

      function rejectAndClose(error: Error): void {
        if (settled) return
        settled = true
        reject(error)
        void cleanup()
      }

      server.listen(OAUTH_PORT, '127.0.0.1')
      server.on('error', rejectAndClose)
    })
  }

  async disconnect(accountId: string): Promise<void> {
    clearTokensForAccount(accountId)
    this.clients.delete(accountId)
    this.warnedSkips.delete(accountId)
  }

  async fetchUpcomingEvents(
    accountId: string,
    options?: CalendarFetchOptions
  ): Promise<CalendarEvent[]> {
    return this.fetchEvents(
      accountId,
      { timeMin: new Date().toISOString(), maxResults: 20 },
      options?.calendarIds
    )
  }

  async fetchRecentEvents(
    accountId: string,
    daysBack = 7,
    options?: CalendarFetchOptions
  ): Promise<CalendarEvent[]> {
    const since = new Date()
    since.setDate(since.getDate() - daysBack)
    try {
      // Return fetchEvents' array itself, never a copy: its "incomplete read" mark is held by
      // reference (calendar-read-completeness.ts) and the manager reads it off this array.
      return await this.fetchEvents(
        accountId,
        {
          timeMin: since.toISOString(),
          timeMax: new Date().toISOString(),
          maxResults: 50
        },
        options?.calendarIds
      )
    } catch (err) {
      // Past meetings for Ask AI: the other chosen calendars still count. The missing primary
      // calendar is reported as an Upcoming status, which only the upcoming fetch sets.
      if (isGooglePrimaryCalendarMissingError(err)) return err.events
      throw err
    }
  }

  async listCalendars(accountId: string): Promise<CalendarChoiceList> {
    await this.refreshIfNeeded(accountId)
    const client = this.getClient(accountId)
    if (grantsGoogleCalendarList(client.credentials.scope) === false) {
      return { status: 'needs-reconnect' }
    }

    const calendar = google.calendar({ version: 'v3', auth: client })
    const entries: calendar_v3.Schema$CalendarListEntry[] = []
    let pageToken: string | undefined
    try {
      do {
        const response = await calendar.calendarList.list({
          // Free/busy-only calendars can't be read event by event, so leave them out.
          minAccessRole: 'reader',
          maxResults: 250,
          pageToken
        })
        entries.push(...(response.data.items ?? []))
        pageToken = response.data.nextPageToken ?? undefined
      } while (pageToken)
    } catch (err) {
      // Check the scope first: the reconnect check below also matches a missing scope,
      // and a missing scope only hides the picker; it must not stop calendar sync.
      if (isInsufficientGoogleScopeError(err)) return { status: 'needs-reconnect' }
      if (isReconnectRequiredGoogleAuthError(err)) {
        throw new ReconnectRequiredCalendarAuthError(
          GOOGLE_RECONNECT_MESSAGE,
          'reconnect-required',
          { cause: withoutRequestDetails(err) }
        )
      }
      throw withoutRequestDetails(err)
    }

    const calendars = entries
      .filter((entry) => entry.id && !entry.deleted)
      .map(toGoogleCalendarChoice)
    // The manager works out what is selected from the saved choice and these defaults.
    return { status: 'ok', calendars, selectedIds: [] }
  }

  async refreshTokens(accountId: string): Promise<void> {
    await this.refreshIfNeeded(accountId)
  }

  private async fetchEvents(
    accountId: string,
    opts: { timeMin: string; timeMax?: string; maxResults: number },
    calendarIds?: string[]
  ): Promise<CalendarEvent[]> {
    await this.refreshIfNeeded(accountId)

    const client = this.getClient(accountId)
    const calendar = google.calendar({ version: 'v3', auth: client })
    const ids =
      calendarIds && calendarIds.length > 0 ? [...new Set(calendarIds)] : [PRIMARY_CALENDAR_ID]

    // The account's own address tells its events from a colleague's calendar's. The manager does
    // not pass it, so read it from the sign-in token, as isPrimaryCalendarId does.
    const tokenEmail = extractEmailFromIdToken(
      (client.credentials as { id_token?: string | null }).id_token ?? undefined
    )
    const accountEmail =
      tokenEmail && !isPlaceholderCalendarEmail(tokenEmail) ? tokenEmail.trim().toLowerCase() : null

    const results = await mapSettledWithConcurrency(ids, CALENDAR_FETCH_CONCURRENCY, (calendarId) =>
      this.fetchCalendarEvents(calendar, accountId, calendarId, opts, {
        isPrimary: this.isPrimaryCalendarId(client, calendarId),
        accountEmail
      })
    )

    // The same event can sit in two chosen calendars (a colleague's and yours) with different
    // titles, for example when it is private in theirs. Keep one copy per event ID, so auto-record
    // choices and list keys stay unique, and prefer the copy from the primary calendar. Google
    // event IDs are only unique per calendar, so two unrelated imported events could share one;
    // that is rare, and losing one of them beats duplicate IDs.
    const byId = new Map<string, CalendarEvent>()
    const failures: { index: number; calendarId: string; reason: unknown }[] = []
    const choiceKey = ids.join('\n')
    let skipState = this.warnedSkips.get(accountId)
    if (skipState?.choiceKey !== choiceKey) {
      skipState = { choiceKey, warned: new Map() }
      this.warnedSkips.set(accountId, skipState)
    }
    const warned = skipState.warned
    results.forEach((result, index) => {
      const calendarId = ids[index]
      if (result.status === 'rejected') {
        failures.push({ index, calendarId, reason: result.reason })
        return
      }
      warned.delete(calendarId)
      const isPrimary = this.isPrimaryCalendarId(client, calendarId)
      for (const event of result.value) {
        if (!byId.has(event.id) || isPrimary) byId.set(event.id, event)
      }
    })
    const events = [...byId.values()].sort((a, b) => a.startTime - b.startTime)
    if (failures.length === 0) return events

    // An account problem (rejected token, missing scope) fails the sync, as it did before calendar
    // choice: the manager marks or logs the account. So does a sync where nothing could be read.
    // Otherwise skip the calendars that failed, including a primary that failed briefly: the manager
    // drops a failed account's events for the cycle, so failing here would also hide the calendars
    // that were read. One calendar someone stopped sharing must not lock the whole account into
    // "reconnect".
    const logSkipped = (skipped: typeof failures): void => {
      for (const failure of skipped) {
        const message = isMissingGoogleCalendarError(failure.reason)
          ? 'A chosen Google calendar is no longer readable'
          : 'Could not read one chosen Google calendar'
        // The same calendar fails the same way on every sync: say so once.
        if (warned.get(failure.calendarId) === message) continue
        warned.set(failure.calendarId, message)
        // Index only: calendar IDs and titles are often people's email addresses.
        logAutodocEvent({
          area: 'calendar',
          level: 'warn',
          message,
          context: { provider: 'google', calendarIndex: failure.index, calendarCount: ids.length }
        })
      }
    }
    const primaryFailure = failures.find(
      (failure) =>
        this.isPrimaryCalendarId(client, failure.calendarId) &&
        (failure.reason instanceof ReconnectRequiredCalendarAuthError ||
          isMissingGoogleCalendarError(failure.reason))
    )
    if (primaryFailure) {
      if (primaryFailure.reason instanceof ReconnectRequiredCalendarAuthError) {
        throw withoutRequestDetails(primaryFailure.reason)
      }
      // The primary calendar is gone but the others were read: hand the manager what they
      // returned along with the reason, so it can keep them and report the missing calendar.
      const otherFailures = failures.filter((failure) => failure !== primaryFailure)
      logSkipped(otherFailures)
      if (otherFailures.some((failure) => !isMissingGoogleCalendarError(failure.reason))) {
        markIncompleteRead(events)
      }
      throw new GooglePrimaryCalendarMissingError('Google primary calendar is missing', events, {
        cause: withoutRequestDetails(primaryFailure.reason)
      })
    }
    if (failures.length === ids.length) {
      const authFailure = failures.find(
        (failure) => failure.reason instanceof ReconnectRequiredCalendarAuthError
      )
      const otherFailure = failures.find((failure) => !isMissingGoogleCalendarError(failure.reason))
      throw withoutRequestDetails((authFailure ?? otherFailure ?? failures[0]).reason)
    }

    logSkipped(failures)
    // A calendar that is gone stays gone; any other failure may pass, so the read is incomplete.
    if (failures.some((failure) => !isMissingGoogleCalendarError(failure.reason))) {
      markIncompleteRead(events)
    }
    return events
  }

  private isPrimaryCalendarId(client: OAuth2Client, calendarId: string): boolean {
    if (calendarId === PRIMARY_CALENDAR_ID) return true
    // Older choices may hold the primary calendar's real ID, the account's email address.
    const idToken = (client.credentials as { id_token?: string | null }).id_token ?? undefined
    const email = extractEmailFromIdToken(idToken)
    return email !== null && email.toLowerCase() === calendarId.toLowerCase()
  }

  private async fetchCalendarEvents(
    calendar: calendar_v3.Calendar,
    accountId: string,
    calendarId: string,
    opts: { timeMin: string; timeMax?: string; maxResults: number },
    self: { isPrimary: boolean; accountEmail: string | null }
  ): Promise<CalendarEvent[]> {
    const response = await calendar.events
      .list({
        calendarId,
        timeMin: opts.timeMin,
        ...(opts.timeMax ? { timeMax: opts.timeMax } : {}),
        maxResults: opts.maxResults,
        singleEvents: true,
        orderBy: 'startTime'
      })
      .catch((err: unknown) => {
        if (isReconnectRequiredGoogleAuthError(err)) {
          throw new ReconnectRequiredCalendarAuthError(
            GOOGLE_RECONNECT_MESSAGE,
            'reconnect-required',
            { cause: withoutRequestDetails(err) }
          )
        }
        throw err
      })

    const items = response.data.items ?? []
    const owned = self.isPrimary || response.data.accessRole === 'owner'

    return items.map((event) => ({
      // Keep IDs free of the calendar ID: auto-record choices are keyed by this ID, and the
      // same event shared into two selected calendars should collapse into one.
      id: `google_${event.id ?? crypto.randomUUID()}`,
      externalId: event.id ?? '',
      accountId,
      provider: 'google' as const,
      recurringEventId: event.recurringEventId ?? null,
      title: event.summary ?? 'Untitled',
      startTime: parseGoogleEventTime(event.start),
      endTime: parseGoogleEventTime(event.end),
      isAllDay: Boolean(event.start?.date && event.end?.date),
      attendees: (event.attendees ?? []).map((a) => a.email ?? '').filter(Boolean),
      meetingUrl: this.extractMeetingUrl(event),
      autoRecord: 'off' as const,
      syncedAt: Date.now(),
      calendarId: calendarId === PRIMARY_CALENDAR_ID ? null : calendarId,
      iCalUid: event.iCalUID ?? null,
      ...googleSelfFields(event, { owned, accountEmail: self.accountEmail }),
      ...(event.status === 'cancelled' ? { isCancelled: true } : {}),
      ...(event.eventType && GOOGLE_BLOCK_EVENT_TYPES.has(event.eventType) ? { isBlock: true } : {})
    }))
  }

  async fetchAccountEmail(accountId: string): Promise<string | null> {
    await this.refreshIfNeeded(accountId)
    const client = this.getClient(accountId)

    try {
      const calendar = google.calendar({ version: 'v3', auth: client })
      const primaryCalendar = await calendar.calendarList.get({ calendarId: 'primary' })
      const calendarId = primaryCalendar.data.id?.trim()
      if (calendarId?.includes('@')) {
        return calendarId
      }
    } catch {
      // Fall through to user info and token claims.
    }

    const tokens = client.credentials as typeof client.credentials & { id_token?: string }
    try {
      const res = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` }
      })
      if (res.ok) {
        const data = (await res.json()) as { email?: string }
        if (data.email) return data.email
      }
    } catch {
      // Fall through to token claims.
    }

    return extractEmailFromIdToken(tokens.id_token)
  }

  private async refreshIfNeeded(accountId: string): Promise<void> {
    const client = this.getClient(accountId)
    const creds = client.credentials
    if (!creds.refresh_token) return
    if (creds.expiry_date && creds.expiry_date > Date.now() + 5 * 60_000) return

    const authWorkerUrl = getConfiguredAuthWorkerUrl()
    if (!authWorkerUrl) throw new CalendarTransientError(NO_AUTH_WORKER_MESSAGE)

    try {
      const response = await fetch(`${authWorkerUrl}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: creds.refresh_token })
      })

      if (!response.ok) {
        const responseText = await response.text()
        const error = new Error(`Google token refresh failed: ${response.status} ${responseText}`)
        if (isTransientCalendarError(error)) {
          throw new CalendarTransientError(
            'Google token refresh failed due to transient network conditions',
            {
              cause: error
            }
          )
        }
        if (isReconnectRequiredGoogleAuthError(error)) {
          throw new ReconnectRequiredCalendarAuthError(
            GOOGLE_RECONNECT_MESSAGE,
            'reconnect-required',
            { cause: error }
          )
        }
        // Don't carry on with the expired token: the auth library would try its own refresh, which
        // needs our client secret and fails with invalid_request.
        throw error
      }

      const newTokens = (await response.json()) as { access_token: string; expires_in: number }
      const updated = {
        ...creds,
        access_token: newTokens.access_token,
        expiry_date: Date.now() + newTokens.expires_in * 1000
      }

      client.setCredentials(updated)
      saveTokensForAccount(accountId, updated)
    } catch (err) {
      if (
        err instanceof ReconnectRequiredCalendarAuthError ||
        err instanceof CalendarTransientError
      ) {
        throw err
      }
      if (isTransientCalendarError(err)) {
        throw new CalendarTransientError(
          'Google token refresh failed due to transient network conditions',
          {
            cause: err
          }
        )
      }
      throw err
    }
  }

  private extractMeetingUrl(event: {
    hangoutLink?: string | null
    conferenceData?: {
      entryPoints?: { entryPointType?: string | null; uri?: string | null }[]
    } | null
    location?: string | null
    description?: string | null
  }): string | null {
    if (event.hangoutLink) return event.hangoutLink

    const entryPoints = event.conferenceData?.entryPoints ?? []
    const videoEntry = entryPoints.find((ep) => ep.entryPointType === 'video')
    if (videoEntry?.uri) return videoEntry.uri

    return (
      extractMeetingUrlFromLocation(event.location) ?? extractMeetingUrlFromBody(event.description)
    )
  }
}
