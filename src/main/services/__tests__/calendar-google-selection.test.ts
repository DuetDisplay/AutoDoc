import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GooglePrimaryCalendarMissingError,
  ReconnectRequiredCalendarAuthError,
  isGoogleRateLimitError,
  isInsufficientGoogleScopeError,
  isMissingGoogleCalendarError,
  isReconnectRequiredGoogleAuthError,
  isTransientCalendarError
} from '../calendar-error-classification'
import { GoogleCalendarProvider, grantsGoogleCalendarList } from '../calendar'
import { dedupeCalendarEvents } from '../calendar-dedupe'
import { isIncompleteRead } from '../calendar-read-completeness'

const { eventsList, calendarListList, logAutodocEvent, credentials } = vi.hoisted(() => ({
  eventsList: vi.fn(),
  calendarListList: vi.fn(),
  logAutodocEvent: vi.fn(),
  credentials: { current: {} as Record<string, unknown> }
}))

vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))

vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: class {
        credentials: Record<string, unknown> = {}
        on(): void {
          // no-op
        }
        setCredentials(creds: Record<string, unknown>): void {
          this.credentials = creds
        }
      }
    },
    calendar: () => ({
      events: { list: eventsList },
      calendarList: { get: vi.fn(), list: calendarListList }
    })
  }
}))

vi.mock('../token-store', () => ({
  saveTokensForAccount: vi.fn(),
  loadTokensForAccount: vi.fn(() => credentials.current),
  clearTokensForAccount: vi.fn(),
  hasTokensForAccount: vi.fn(() => true)
}))

vi.mock('../autodoc-log', () => ({
  logAutodocFailure: vi.fn(),
  logAutodocEvent
}))

const LIST_SCOPE = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
const EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events.readonly'

function idTokenFor(email: string): string {
  const payload = Buffer.from(JSON.stringify({ email })).toString('base64url')
  return `header.${payload}.signature`
}

/** Shaped like a real GaxiosError: the reasons live only in the response body. */
function googleError(status: number, reason: string, message = 'Request failed'): Error {
  const url = 'https://www.googleapis.com/calendar/v3/calendars/colleague%40example.com/events'
  return Object.assign(new Error(message), {
    name: 'GaxiosError',
    status,
    config: { url, headers: { Authorization: 'Bearer secret' } },
    response: {
      status,
      config: { url },
      data: { error: { code: status, message, errors: [{ reason, message, domain: 'global' }] } }
    }
  })
}

function googleEvent(id: string, startHour: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    summary: `Meeting ${id}`,
    iCalUID: `${id}@google.com`,
    start: { dateTime: `2026-12-07T${String(startHour).padStart(2, '0')}:00:00Z` },
    end: { dateTime: `2026-12-07T${String(startHour + 1).padStart(2, '0')}:00:00Z` },
    ...extra
  }
}

function eventsResponse(items: unknown[]) {
  return Promise.resolve({ data: { items } })
}

function eventsByCalendar(map: Record<string, unknown[] | Error>) {
  eventsList.mockImplementation(({ calendarId }: { calendarId: string }) => {
    const value = map[calendarId]
    if (value instanceof Error) return Promise.reject(value)
    return eventsResponse(value ?? [])
  })
}

describe('GoogleCalendarProvider calendar choice', () => {
  let provider: GoogleCalendarProvider

  beforeEach(() => {
    vi.clearAllMocks()
    credentials.current = {
      access_token: 'access',
      refresh_token: 'refresh',
      expiry_date: Date.now() + 60 * 60_000,
      scope: `${EVENTS_SCOPE} ${LIST_SCOPE} email`,
      id_token: idTokenFor('me@example.com')
    }
    provider = new GoogleCalendarProvider()
  })

  describe('fetching events', () => {
    it('reads only the primary calendar when nothing is chosen', async () => {
      eventsByCalendar({ primary: [googleEvent('a', 9)] })

      const events = await provider.fetchUpcomingEvents('acct')

      expect(eventsList).toHaveBeenCalledTimes(1)
      expect(eventsList.mock.calls[0][0].calendarId).toBe('primary')
      expect(events.map((event) => event.id)).toEqual(['google_a'])
      expect(events[0].calendarId).toBeNull()
      expect(events[0].iCalUid).toBe('a@google.com')
    })

    it('treats an empty choice like no choice', async () => {
      eventsByCalendar({ primary: [] })
      await provider.fetchUpcomingEvents('acct', { calendarIds: [] })
      expect(eventsList.mock.calls[0][0].calendarId).toBe('primary')
    })

    it('reads every chosen calendar and returns events in start order', async () => {
      eventsByCalendar({
        'me@example.com': [googleEvent('late', 15)],
        'team@group.calendar.google.com': [googleEvent('early', 8)]
      })

      const events = await provider.fetchRecentEvents('acct', 7, {
        calendarIds: ['me@example.com', 'team@group.calendar.google.com']
      })

      expect(eventsList.mock.calls.map((call) => call[0].calendarId)).toEqual([
        'me@example.com',
        'team@group.calendar.google.com'
      ])
      expect(events.map((event) => event.id)).toEqual(['google_early', 'google_late'])
      expect(events[0].calendarId).toBe('team@group.calendar.google.com')
    })

    it('keeps event IDs free of the calendar ID so saved auto-record choices still match', async () => {
      eventsByCalendar({ 'team@group.calendar.google.com': [googleEvent('shared', 10)] })
      const [event] = await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['team@group.calendar.google.com']
      })
      expect(event.id).toBe('google_shared')
      expect(event.externalId).toBe('shared')
    })

    it('shows an event shared into two chosen calendars once', async () => {
      eventsByCalendar({
        'me@example.com': [googleEvent('same', 10)],
        'team@group.calendar.google.com': [googleEvent('same', 10)]
      })
      const events = await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['me@example.com', 'team@group.calendar.google.com']
      })
      expect(dedupeCalendarEvents(events)).toHaveLength(1)
    })

    it('reads at most five calendars at a time', async () => {
      let inFlight = 0
      let peak = 0
      eventsList.mockImplementation(async () => {
        inFlight++
        peak = Math.max(peak, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 5))
        inFlight--
        return { data: { items: [] } }
      })

      const calendarIds = Array.from({ length: 12 }, (_, i) => `cal-${i}@group.calendar.google.com`)
      await provider.fetchUpcomingEvents('acct', { calendarIds })

      expect(eventsList).toHaveBeenCalledTimes(12)
      expect(peak).toBe(5)
    })

    it('skips a calendar that was deleted and keeps the others', async () => {
      eventsByCalendar({
        'me@example.com': [googleEvent('kept', 9)],
        'gone@group.calendar.google.com': googleError(404, 'notFound', 'Not Found')
      })

      const events = await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['me@example.com', 'gone@group.calendar.google.com']
      })

      expect(events.map((event) => event.id)).toEqual(['google_kept'])
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'A chosen Google calendar is no longer readable',
          context: { provider: 'google', calendarIndex: 1, calendarCount: 2 }
        })
      )
    })

    describe('the warning for a calendar that cannot be read', () => {
      const MISSING = 'A chosen Google calendar is no longer readable'
      const GONE = 'gone@group.calendar.google.com'
      const missingWarnings = (): unknown[] =>
        logAutodocEvent.mock.calls.filter(([entry]) => entry.message === MISSING)
      const fetchWith = (
        map: Record<string, unknown[] | Error>,
        calendarIds = ['me@example.com', GONE]
      ) => {
        eventsByCalendar(map)
        return provider.fetchUpcomingEvents('acct', { calendarIds })
      }
      const gone = { 'me@example.com': [googleEvent('kept', 9)], [GONE]: googleError(404, 'x') }

      it('is logged once while the calendar stays missing', async () => {
        for (let i = 0; i < 4; i++) await fetchWith(gone)

        expect(missingWarnings()).toHaveLength(1)
        expect(JSON.stringify(logAutodocEvent.mock.calls)).not.toContain('gone@')
      })

      it('is logged again after the calendar choice changes', async () => {
        await fetchWith(gone)
        await fetchWith(gone)
        await fetchWith(gone, ['me@example.com', GONE, 'team@group.calendar.google.com'])
        await fetchWith(gone, ['me@example.com', GONE, 'team@group.calendar.google.com'])

        expect(missingWarnings()).toHaveLength(2)
      })

      it('is logged again when the calendar read successfully and then went missing again', async () => {
        await fetchWith(gone)
        await fetchWith({ 'me@example.com': [], [GONE]: [] })
        await fetchWith(gone)
        await fetchWith(gone)

        expect(missingWarnings()).toHaveLength(2)
      })

      it('is kept apart for each missing calendar', async () => {
        const two = {
          ...gone,
          'other@group.calendar.google.com': googleError(404, 'x')
        }
        const ids = ['me@example.com', GONE, 'other@group.calendar.google.com']
        await fetchWith(two, ids)
        await fetchWith(two, ids)

        expect(missingWarnings()).toHaveLength(2)
      })
    })

    describe('whether a read that skipped a calendar counts as complete', () => {
      it('is incomplete when a calendar failed for a reason that may pass', async () => {
        eventsByCalendar({
          'me@example.com': [googleEvent('kept', 9)],
          'team@group.calendar.google.com': googleError(503, 'backendError')
        })

        const events = await provider.fetchRecentEvents('acct', 7, {
          calendarIds: ['me@example.com', 'team@group.calendar.google.com']
        })

        expect(events).toHaveLength(1)
        expect(isIncompleteRead(events)).toBe(true)
      })

      it('stays complete when the skipped calendar no longer exists', async () => {
        eventsByCalendar({
          'me@example.com': [googleEvent('kept', 9)],
          'gone@group.calendar.google.com': googleError(404, 'notFound', 'Not Found')
        })

        const events = await provider.fetchRecentEvents('acct', 7, {
          calendarIds: ['me@example.com', 'gone@group.calendar.google.com']
        })

        expect(isIncompleteRead(events)).toBe(false)
      })

      it('is incomplete when the primary is missing and another calendar failed', async () => {
        eventsByCalendar({
          primary: googleError(404, 'notFound', 'Not Found'),
          'a@group.calendar.google.com': [googleEvent('kept', 9)],
          'b@group.calendar.google.com': googleError(503, 'backendError')
        })

        const events = await provider.fetchRecentEvents('acct', 7, {
          calendarIds: ['primary', 'a@group.calendar.google.com', 'b@group.calendar.google.com']
        })

        expect(events).toHaveLength(1)
        expect(isIncompleteRead(events)).toBe(true)
      })

      it('is complete when every calendar was read', async () => {
        eventsByCalendar({ primary: [googleEvent('a', 9)] })
        const events = await provider.fetchRecentEvents('acct', 7)
        expect(isIncompleteRead(events)).toBe(false)
      })
    })

    it('does not lock the account when a scope error hits one secondary calendar', async () => {
      eventsByCalendar({
        'me@example.com': [googleEvent('kept', 9)],
        'colleague@example.com': googleError(403, 'insufficientPermissions')
      })

      const events = await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['me@example.com', 'colleague@example.com']
      })

      expect(events.map((event) => event.id)).toEqual(['google_kept'])
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Could not read one chosen Google calendar' })
      )
    })

    it('asks to reconnect when the scope error hits the primary calendar', async () => {
      eventsByCalendar({
        'me@example.com': googleError(403, 'insufficientPermissions'),
        'team@group.calendar.google.com': [googleEvent('other', 9)]
      })

      await expect(
        provider.fetchUpcomingEvents('acct', {
          calendarIds: ['me@example.com', 'team@group.calendar.google.com']
        })
      ).rejects.toBeInstanceOf(ReconnectRequiredCalendarAuthError)
    })

    it('asks to reconnect when every chosen calendar has a scope error', async () => {
      eventsByCalendar({
        'a@group.calendar.google.com': googleError(403, 'insufficientPermissions'),
        'b@group.calendar.google.com': googleError(403, 'insufficientPermissions')
      })

      await expect(
        provider.fetchUpcomingEvents('acct', {
          calendarIds: ['a@group.calendar.google.com', 'b@group.calendar.google.com']
        })
      ).rejects.toBeInstanceOf(ReconnectRequiredCalendarAuthError)
    })

    it('returns what it could read when one calendar fails briefly', async () => {
      eventsByCalendar({
        'me@example.com': [googleEvent('kept', 9)],
        'team@group.calendar.google.com': new Error('socket hang up')
      })

      const events = await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['me@example.com', 'team@group.calendar.google.com']
      })

      expect(events.map((event) => event.id)).toEqual(['google_kept'])
    })

    it('rethrows without the request URL when nothing could be read', async () => {
      eventsByCalendar({
        'colleague@example.com': googleError(500, 'backendError', 'Backend Error')
      })

      const error = await provider
        .fetchUpcomingEvents('acct', { calendarIds: ['colleague@example.com'] })
        .catch((err: unknown) => err)

      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('Backend Error')
      expect(error).not.toHaveProperty('config')
      expect(JSON.stringify(error)).not.toContain('colleague')
    })

    it('keeps the other calendars when the primary calendar fails briefly', async () => {
      eventsByCalendar({
        'me@example.com': googleError(503, 'backendError', 'Backend Error'),
        'team@group.calendar.google.com': [googleEvent('other', 9)]
      })

      const events = await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['me@example.com', 'team@group.calendar.google.com']
      })

      expect(events.map((event) => event.id)).toEqual(['google_other'])
    })

    it('still reports a rate limit as temporary once request details are removed', async () => {
      eventsByCalendar({
        primary: googleError(
          403,
          'rateLimitExceeded',
          "Quota exceeded for quota metric 'Queries' and limit 'Queries per minute per user'"
        )
      })

      const error = await provider.fetchUpcomingEvents('acct').catch((err: unknown) => err)

      expect(isTransientCalendarError(error)).toBe(true)
      expect(JSON.stringify(error)).not.toContain('colleague')
      expect(JSON.stringify(error)).not.toContain('Bearer')
    })

    it('reports a missing chosen primary calendar with what the other calendars returned', async () => {
      eventsByCalendar({
        'me@example.com': googleError(404, 'notFound', 'Not Found'),
        'team@group.calendar.google.com': [googleEvent('other', 9)]
      })

      const error = await provider
        .fetchUpcomingEvents('acct', {
          calendarIds: ['me@example.com', 'team@group.calendar.google.com']
        })
        .catch((err: unknown) => err)

      expect(error).toBeInstanceOf(GooglePrimaryCalendarMissingError)
      expect((error as GooglePrimaryCalendarMissingError).events.map((event) => event.id)).toEqual([
        'google_other'
      ])
      expect(JSON.stringify(error)).not.toContain('me@example.com')
    })

    it('reports a missing default primary calendar with no events', async () => {
      eventsByCalendar({ primary: googleError(404, 'notFound', 'Not Found') })

      const error = await provider.fetchUpcomingEvents('acct').catch((err: unknown) => err)

      expect(error).toBeInstanceOf(GooglePrimaryCalendarMissingError)
      expect((error as GooglePrimaryCalendarMissingError).events).toEqual([])
    })

    it('returns the other calendars for recent events when the primary is missing', async () => {
      eventsByCalendar({
        'me@example.com': googleError(404, 'notFound', 'Not Found'),
        'team@group.calendar.google.com': [googleEvent('other', 9)]
      })

      const events = await provider.fetchRecentEvents('acct', 7, {
        calendarIds: ['me@example.com', 'team@group.calendar.google.com']
      })

      expect(events.map((event) => event.id)).toEqual(['google_other'])
    })

    it('does not call a missing non-primary calendar a missing primary when none could be read', async () => {
      eventsByCalendar({ 'team@group.calendar.google.com': googleError(404, 'notFound') })

      const error = await provider
        .fetchUpcomingEvents('acct', { calendarIds: ['team@group.calendar.google.com'] })
        .catch((err: unknown) => err)

      expect(error).not.toBeInstanceOf(GooglePrimaryCalendarMissingError)
      expect(isMissingGoogleCalendarError(error)).toBe(true)
    })

    it('fails the sync when no chosen calendar can be read', async () => {
      eventsByCalendar({
        'a@group.calendar.google.com': googleError(404, 'notFound'),
        'b@group.calendar.google.com': googleError(403, 'forbidden')
      })

      const error = await provider
        .fetchUpcomingEvents('acct', {
          calendarIds: ['a@group.calendar.google.com', 'b@group.calendar.google.com']
        })
        .catch((err: unknown) => err)

      expect(isMissingGoogleCalendarError(error)).toBe(true)
      expect(error).not.toHaveProperty('config')
      expect(error).not.toHaveProperty('response')
    })

    it('keeps one copy of an event found in two calendars under different titles, preferring the primary', async () => {
      eventsByCalendar({
        'team@group.calendar.google.com': [googleEvent('same', 10, { summary: undefined })],
        'me@example.com': [googleEvent('same', 10, { summary: 'Design review' })]
      })

      const events = await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['team@group.calendar.google.com', 'me@example.com']
      })

      expect(events).toHaveLength(1)
      expect(events[0].title).toBe('Design review')
    })

    it('reads a calendar chosen twice only once', async () => {
      eventsByCalendar({ primary: [googleEvent('a', 9)] })
      await provider.fetchUpcomingEvents('acct', { calendarIds: ['primary', 'primary'] })
      expect(eventsList).toHaveBeenCalledTimes(1)
    })

    it('keeps request details out of the reconnect error it raises', async () => {
      eventsByCalendar({ primary: googleError(403, 'insufficientPermissions') })

      const error = await provider.fetchUpcomingEvents('acct').catch((err: unknown) => err)

      expect(error).toBeInstanceOf(ReconnectRequiredCalendarAuthError)
      expect((error as Error).cause).not.toHaveProperty('config')
      expect((error as Error).cause).not.toHaveProperty('response')
    })

    it('never logs calendar IDs', async () => {
      eventsByCalendar({
        'me@example.com': [googleEvent('kept', 9)],
        'colleague@example.com': googleError(404, 'notFound')
      })
      await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['me@example.com', 'colleague@example.com']
      })
      expect(JSON.stringify(logAutodocEvent.mock.calls)).not.toContain('colleague')
    })
  })

  describe('listing calendars', () => {
    it('lists every page and defaults to the primary calendar', async () => {
      calendarListList
        .mockResolvedValueOnce({
          data: {
            items: [
              {
                id: 'me@example.com',
                summary: 'Me',
                primary: true,
                accessRole: 'owner',
                backgroundColor: '#9fe1e7'
              },
              { id: 'team@group.calendar.google.com', summary: 'Team', accessRole: 'reader' }
            ],
            nextPageToken: 'page-2'
          }
        })
        .mockResolvedValueOnce({
          data: {
            items: [
              {
                id: 'side@group.calendar.google.com',
                summary: 'Side project',
                summaryOverride: 'Mine',
                accessRole: 'owner'
              },
              {
                id: 'en.usa#holiday@group.v.calendar.google.com',
                summary: 'Holidays',
                accessRole: 'reader'
              },
              {
                id: 'addressbook#contacts@group.v.calendar.google.com',
                summary: 'Birthdays',
                accessRole: 'reader'
              },
              {
                id: 'old@group.calendar.google.com',
                summary: 'Old',
                deleted: true,
                accessRole: 'owner'
              }
            ]
          }
        })

      const result = await provider.listCalendars('acct')

      expect(calendarListList).toHaveBeenCalledTimes(2)
      expect(calendarListList.mock.calls[0][0]).toMatchObject({
        minAccessRole: 'reader',
        maxResults: 250
      })
      expect(calendarListList.mock.calls[1][0]).toMatchObject({ pageToken: 'page-2' })
      expect(result).toEqual({
        status: 'ok',
        selectedIds: [],
        calendars: [
          {
            id: 'primary',
            title: 'Me',
            color: '#9fe1e7',
            sourceTitle: null,
            kind: 'primary',
            defaultSelected: true
          },
          {
            id: 'team@group.calendar.google.com',
            title: 'Team',
            color: null,
            sourceTitle: null,
            kind: 'shared',
            defaultSelected: false
          },
          {
            id: 'side@group.calendar.google.com',
            title: 'Mine',
            color: null,
            sourceTitle: null,
            kind: 'owned',
            defaultSelected: false
          },
          {
            id: 'en.usa#holiday@group.v.calendar.google.com',
            title: 'Holidays',
            color: null,
            sourceTitle: null,
            kind: 'holiday',
            defaultSelected: false
          },
          {
            id: 'addressbook#contacts@group.v.calendar.google.com',
            title: 'Birthdays',
            color: null,
            sourceTitle: null,
            kind: 'birthday',
            defaultSelected: false
          }
        ]
      })
    })

    it('asks to reconnect without a network call when the saved scope cannot list calendars', async () => {
      credentials.current = { ...credentials.current, scope: `${EVENTS_SCOPE} email` }
      provider = new GoogleCalendarProvider()

      await expect(provider.listCalendars('acct')).resolves.toEqual({ status: 'needs-reconnect' })
      expect(calendarListList).not.toHaveBeenCalled()
    })

    it('tries when the saved token never recorded its scope, and asks to reconnect on a scope error', async () => {
      credentials.current = { ...credentials.current, scope: undefined }
      provider = new GoogleCalendarProvider()
      calendarListList.mockRejectedValue(
        googleError(
          403,
          'insufficientPermissions',
          'Request had insufficient authentication scopes.'
        )
      )

      await expect(provider.listCalendars('acct')).resolves.toEqual({ status: 'needs-reconnect' })
      expect(calendarListList).toHaveBeenCalledTimes(1)
    })

    it('marks the account for reconnect when Google rejects the sign-in itself', async () => {
      calendarListList.mockRejectedValue(new Error('invalid_grant'))
      await expect(provider.listCalendars('acct')).rejects.toBeInstanceOf(
        ReconnectRequiredCalendarAuthError
      )
    })
  })
})

describe('grantsGoogleCalendarList', () => {
  it.each([
    [`${EVENTS_SCOPE} ${LIST_SCOPE} email`, true],
    ['https://www.googleapis.com/auth/calendar.readonly', true],
    ['https://www.googleapis.com/auth/calendar', true],
    [`${EVENTS_SCOPE} email`, false],
    [undefined, null],
    ['', null]
  ])('%s → %s', (scope, expected) => {
    expect(grantsGoogleCalendarList(scope)).toBe(expected)
  })
})

describe('Google error classification for calendar choice', () => {
  it('recognises a missing scope', () => {
    const error = googleError(403, 'insufficientPermissions')
    expect(isInsufficientGoogleScopeError(error)).toBe(true)
    expect(isReconnectRequiredGoogleAuthError(error)).toBe(true)
    expect(isMissingGoogleCalendarError(error)).toBe(false)
  })

  it('recognises a calendar that is gone or no longer shared', () => {
    expect(isMissingGoogleCalendarError(googleError(404, 'notFound'))).toBe(true)
    expect(isMissingGoogleCalendarError(googleError(410, 'deleted'))).toBe(true)
    expect(isMissingGoogleCalendarError(googleError(403, 'forbidden'))).toBe(true)
    expect(isReconnectRequiredGoogleAuthError(googleError(403, 'forbidden'))).toBe(false)
  })

  it('treats Google rate limits as temporary, whether sent as 403 or 429', () => {
    expect(isGoogleRateLimitError(googleError(403, 'rateLimitExceeded'))).toBe(true)
    expect(isGoogleRateLimitError(googleError(403, 'userRateLimitExceeded'))).toBe(true)
    expect(isTransientCalendarError(googleError(403, 'rateLimitExceeded'))).toBe(true)
    expect(isTransientCalendarError(googleError(403, 'forbidden'))).toBe(false)
    expect(isReconnectRequiredGoogleAuthError(googleError(403, 'rateLimitExceeded'))).toBe(false)
  })

  it('reads reasons from the response body too', () => {
    const error = Object.assign(new Error('Forbidden'), {
      response: {
        status: 403,
        data: { error: { errors: [{ reason: 'insufficientPermissions' }] } }
      }
    })
    expect(isInsufficientGoogleScopeError(error)).toBe(true)
  })
})
