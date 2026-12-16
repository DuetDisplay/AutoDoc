import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MacCalendarRaw, MacEventRaw } from '../mac-calendar-helper'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  CalendarTransientError,
  MacCalendarPermissionError,
  ReconnectRequiredCalendarAuthError,
  UnsupportedCalendarAccountError
} from '../calendar-error-classification'
import {
  MACOS_CALENDAR_PERMISSION_MESSAGE,
  getCalendarConnectErrorKind,
  isMacCalendarPermissionMessage
} from '../../../shared/calendar-errors'

const { helper, logAutodocEvent } = vi.hoisted(() => ({
  logAutodocEvent: vi.fn(),
  helper: {
    isAvailable: vi.fn(() => true),
    status: vi.fn(),
    requestAccess: vi.fn(),
    cancelAccessRequest: vi.fn(),
    listCalendars: vi.fn(),
    events: vi.fn()
  }
}))

vi.mock('../autodoc-log', () => ({ logAutodocEvent, logAutodocFailure: vi.fn() }))

vi.mock('../mac-calendar-helper', async () => {
  const actual =
    await vi.importActual<typeof import('../mac-calendar-helper')>('../mac-calendar-helper')
  return { ...actual, macCalendarHelper: helper }
})

import { MacCalendarHelperError } from '../mac-calendar-helper'
import {
  MacosCalendarProvider,
  defaultMacCalendarIds,
  toMacCalendarChoice,
  toMacCalendarEvent
} from '../macos-calendar'

function calendar(overrides: Partial<MacCalendarRaw> = {}): MacCalendarRaw {
  return {
    id: 'cal-work',
    title: 'Work',
    color: '#1badf8',
    type: 2,
    sourceId: 'src-exchange',
    sourceTitle: 'me@company.com',
    sourceType: 1,
    allowsContentModifications: true,
    isSubscribed: false,
    ...overrides
  }
}

function event(overrides: Partial<MacEventRaw> = {}): MacEventRaw {
  return {
    eventIdentifier: 'evt-1',
    externalIdentifier: 'uid-1@example.com',
    calendarId: 'cal-work',
    title: 'Planning',
    startMs: Date.parse('2026-12-07T10:00:00Z'),
    endMs: Date.parse('2026-12-07T11:00:00Z'),
    occurrenceMs: null,
    isAllDay: false,
    isRecurring: false,
    status: 'confirmed',
    url: null,
    location: null,
    notes: null,
    attendees: [],
    ...overrides
  }
}

const realPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

describe('MacosCalendarProvider', () => {
  let provider: MacosCalendarProvider

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-07T09:00:00Z'))
    setPlatform('darwin')
    provider = new MacosCalendarProvider()
  })

  afterEach(() => {
    vi.useRealTimers()
    setPlatform(realPlatform)
  })

  describe('resuming after access was turned off', () => {
    it('can resume once access is full', async () => {
      helper.status.mockResolvedValue({ authorization: 'full' })

      await expect(provider.canResumeWithoutReconnect()).resolves.toBe(true)
    })

    it.each(['denied', 'restricted', 'write-only', 'not-determined'] as const)(
      'cannot resume while access is %s',
      async (authorization) => {
        helper.status.mockResolvedValue({ authorization })

        await expect(provider.canResumeWithoutReconnect()).resolves.toBe(false)
      }
    )

    it('cannot resume when the helper fails, and never throws', async () => {
      helper.status.mockRejectedValue(new MacCalendarHelperError('status', 'timeout'))

      await expect(provider.canResumeWithoutReconnect()).resolves.toBe(false)
    })

    it('does not start the helper off macOS', async () => {
      setPlatform('win32')

      await expect(provider.canResumeWithoutReconnect()).resolves.toBe(false)
      expect(helper.status).not.toHaveBeenCalled()
    })

    it('says its saved choice is never swapped for defaults', () => {
      expect(provider.keepsMissingChoice).toBe(true)
    })
  })

  describe('connect', () => {
    it('refuses on other platforms', async () => {
      setPlatform('win32')
      await expect(provider.connect()).rejects.toBeInstanceOf(UnsupportedCalendarAccountError)
      expect(helper.status).not.toHaveBeenCalled()
    })

    it('asks for access only when it has not been decided', async () => {
      helper.status.mockResolvedValue({ authorization: 'full' })
      helper.listCalendars.mockResolvedValue({ authorization: 'full', calendars: [calendar()] })

      await provider.connect()

      expect(helper.requestAccess).not.toHaveBeenCalled()
    })

    it.each(['not-determined', 'write-only'] as const)(
      'asks for full access when access is %s',
      async (status) => {
        helper.status.mockResolvedValue({ authorization: status })
        helper.requestAccess.mockResolvedValue({ authorization: 'full' })
        helper.listCalendars.mockResolvedValue({ authorization: 'full', calendars: [calendar()] })

        const account = await provider.connect()

        expect(helper.requestAccess).toHaveBeenCalledTimes(1)
        expect(account).toMatchObject({
          provider: 'macos-calendar',
          email: '',
          selectedCalendarIds: ['cal-work']
        })
      }
    )

    it.each(['denied', 'restricted', 'write-only'] as const)(
      'fails with a permission error when access ends up %s',
      async (status) => {
        helper.status.mockResolvedValue({ authorization: 'not-determined' })
        helper.requestAccess.mockResolvedValue({ authorization: status })

        const error = await provider.connect().catch((err: unknown) => err)

        expect(error).toBeInstanceOf(MacCalendarPermissionError)
        expect(isMacCalendarPermissionMessage(error)).toBe(true)
        // As the renderer sees it after IPC wraps the message.
        expect(
          isMacCalendarPermissionMessage(
            new Error(
              `Error invoking remote method 'calendar:connect': Error: ${MACOS_CALENDAR_PERMISSION_MESSAGE}`
            )
          )
        ).toBe(true)
      }
    )

    it('treats a cancelled prompt as a cancelled connection, and a timeout as temporary', async () => {
      helper.status.mockResolvedValue({ authorization: 'not-determined' })
      helper.requestAccess.mockRejectedValueOnce(
        new MacCalendarHelperError('request-access', 'cancelled')
      )
      await expect(provider.connect()).rejects.toThrow(CALENDAR_CONNECTION_CANCELLED_MESSAGE)

      helper.requestAccess.mockRejectedValueOnce(
        new MacCalendarHelperError('request-access', 'timeout')
      )
      await expect(provider.connect()).rejects.toBeInstanceOf(CalendarTransientError)
    })

    it('treats an unanswered prompt as temporary, not as a refusal', async () => {
      helper.status.mockResolvedValue({ authorization: 'not-determined' })
      helper.requestAccess.mockResolvedValueOnce({
        authorization: 'not-determined',
        timedOut: true
      })
      await expect(provider.connect()).rejects.toBeInstanceOf(CalendarTransientError)

      helper.requestAccess.mockResolvedValueOnce({ authorization: 'not-determined' })
      const error = await provider.connect().catch((err: unknown) => err)
      expect(error).toBeInstanceOf(CalendarTransientError)
      expect(error).not.toBeInstanceOf(MacCalendarPermissionError)
      // The renderer tells the user to try again, not to open System Settings.
      expect(getCalendarConnectErrorKind(error)).toBe('not-answered')
    })

    it('reports a refused permission to the renderer as permission-denied', async () => {
      helper.status.mockResolvedValue({ authorization: 'denied' })

      const error = await provider.connect().catch((err: unknown) => err)

      expect(getCalendarConnectErrorKind(error)).toBe('permission-denied')
    })

    it('stops when cancelled before the prompt appears', async () => {
      let answerStatus: (value: { authorization: string }) => void = () => {}
      helper.status.mockReturnValue(new Promise((resolve) => (answerStatus = resolve)))

      const connecting = provider.connect()
      await provider.cancelConnect()
      answerStatus({ authorization: 'not-determined' })

      await expect(connecting).rejects.toThrow(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
      expect(helper.requestAccess).not.toHaveBeenCalled()
    })

    it('leaves the choice unset when the Mac has no calendars yet', async () => {
      helper.status.mockResolvedValue({ authorization: 'full' })
      helper.listCalendars.mockResolvedValue({ authorization: 'full', calendars: [] })

      const account = await provider.connect()

      expect(account).not.toHaveProperty('selectedCalendarIds')
    })

    it('ticks own calendars and leaves out birthdays, subscriptions and read-only calendars', async () => {
      helper.status.mockResolvedValue({ authorization: 'full' })
      helper.listCalendars.mockResolvedValue({
        authorization: 'full',
        calendars: [
          calendar({ id: 'work' }),
          calendar({ id: 'home', type: 1, sourceType: 3, sourceTitle: 'iCloud' }),
          calendar({ id: 'bday', type: 4, sourceType: 5, allowsContentModifications: false }),
          calendar({ id: 'holidays', title: 'US Holidays', type: 3, isSubscribed: true }),
          calendar({ id: 'ics', title: 'Team rota', type: 3, isSubscribed: true }),
          calendar({ id: 'colleague', type: 1, allowsContentModifications: false })
        ]
      })

      const account = await provider.connect()

      expect(account.selectedCalendarIds).toEqual(['work', 'home'])
    })

    it('ticks everything but birthdays and holidays when none would be ticked by default', async () => {
      helper.status.mockResolvedValue({ authorization: 'full' })
      helper.listCalendars.mockResolvedValue({
        authorization: 'full',
        calendars: [
          calendar({ id: 'ro', allowsContentModifications: false }),
          calendar({ id: 'bday', type: 4, sourceType: 5 }),
          calendar({ id: 'holidays', title: 'US Holidays', type: 3 }),
          calendar({ id: 'rota', title: 'Team rota', type: 3 })
        ]
      })

      await expect(provider.connect()).resolves.toMatchObject({
        selectedCalendarIds: ['ro', 'rota']
      })
    })
  })

  describe('reading events', () => {
    it('reads the default calendars when nothing is chosen, never all calendars', async () => {
      helper.listCalendars.mockResolvedValue({
        authorization: 'full',
        calendars: [calendar({ id: 'work' }), calendar({ id: 'bday', type: 4 })]
      })
      helper.events.mockResolvedValue({ authorization: 'full', events: [] })

      await provider.fetchUpcomingEvents('acct')
      await provider.fetchRecentEvents('acct', 7, { calendarIds: [] })

      expect(helper.events).toHaveBeenCalledTimes(2)
      for (const call of helper.events.mock.calls) expect(call[2]).toEqual(['work'])
    })

    it('reads nothing when there is no choice and no calendars', async () => {
      helper.listCalendars.mockResolvedValue({ authorization: 'full', calendars: [] })
      await expect(provider.fetchUpcomingEvents('acct')).resolves.toEqual([])
      expect(helper.events).not.toHaveBeenCalled()
    })

    it('reads nothing, not other calendars, when none of the chosen calendars exists any more', async () => {
      helper.listCalendars.mockResolvedValue({
        authorization: 'full',
        calendars: [calendar({ id: 'personal' })]
      })
      helper.events.mockResolvedValue({ authorization: 'full', events: [], missingCalendars: 2 })

      const events = await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['old-a', 'old-b']
      })

      expect(events).toEqual([])
      expect(helper.events).toHaveBeenCalledTimes(1)
      expect(helper.listCalendars).not.toHaveBeenCalled()
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          context: { provider: 'macos-calendar', missing: 2, chosen: 2 }
        })
      )
      expect(JSON.stringify(logAutodocEvent.mock.calls)).not.toContain('old-a')
    })

    it('tells the caller when none of the saved choice exists, and only then', async () => {
      const onSavedChoiceGone = vi.fn()
      helper.events.mockResolvedValue({ authorization: 'full', events: [], missingCalendars: 2 })
      await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['old-a', 'old-b'],
        onSavedChoiceGone
      })
      expect(onSavedChoiceGone).toHaveBeenCalledTimes(1)

      onSavedChoiceGone.mockClear()
      helper.events.mockResolvedValue({ authorization: 'full', events: [], missingCalendars: 1 })
      await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['old-a', 'still-here'],
        onSavedChoiceGone
      })
      expect(onSavedChoiceGone).not.toHaveBeenCalled()

      // No saved choice (defaults are read): nothing is "gone".
      helper.listCalendars.mockResolvedValue({
        authorization: 'full',
        calendars: [calendar({ id: 'personal' })]
      })
      helper.events.mockResolvedValue({ authorization: 'full', events: [], missingCalendars: 0 })
      await provider.fetchUpcomingEvents('acct', { onSavedChoiceGone })
      expect(onSavedChoiceGone).not.toHaveBeenCalled()
    })

    it('logs missing calendars once per change, not on every sync', async () => {
      helper.events.mockResolvedValue({ authorization: 'full', events: [], missingCalendars: 1 })
      const options = { calendarIds: ['cal-work', 'gone'] }

      await provider.fetchUpcomingEvents('acct', options)
      await provider.fetchUpcomingEvents('acct', options)
      await provider.fetchRecentEvents('acct', 7, options)
      expect(logAutodocEvent).toHaveBeenCalledTimes(1)

      helper.events.mockResolvedValue({ authorization: 'full', events: [], missingCalendars: 2 })
      await provider.fetchUpcomingEvents('acct', options)
      expect(logAutodocEvent).toHaveBeenCalledTimes(2)
    })

    it('keeps reading the chosen calendars that still exist', async () => {
      helper.events.mockResolvedValue({
        authorization: 'full',
        events: [event()],
        missingCalendars: 1
      })

      const events = await provider.fetchUpcomingEvents('acct', {
        calendarIds: ['cal-work', 'gone']
      })

      expect(helper.events).toHaveBeenCalledTimes(1)
      expect(helper.listCalendars).not.toHaveBeenCalled()
      expect(events).toHaveLength(1)
    })

    it('logs counts when events were left out, once per change', async () => {
      helper.events.mockResolvedValue({
        authorization: 'full',
        events: [],
        truncated: true,
        skipped: 2
      })
      await provider.fetchUpcomingEvents('acct', { calendarIds: ['cal-work'] })
      await provider.fetchUpcomingEvents('acct', { calendarIds: ['cal-work'] })
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          context: { provider: 'macos-calendar', truncated: true, skipped: 2 }
        })
      )
      expect(logAutodocEvent).toHaveBeenCalledTimes(1)
    })

    it('reads the next seven days from the chosen calendars', async () => {
      helper.events.mockResolvedValue({ authorization: 'full', events: [event()] })

      const events = await provider.fetchUpcomingEvents('acct', { calendarIds: ['cal-work'] })

      const now = Date.parse('2026-12-07T09:00:00Z')
      expect(helper.events).toHaveBeenCalledWith(
        now,
        now + 7 * 24 * 60 * 60 * 1000,
        ['cal-work'],
        100
      )
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        id: 'macos-calendar_evt-1',
        provider: 'macos-calendar',
        accountId: 'acct',
        calendarId: 'cal-work',
        iCalUid: 'uid-1@example.com',
        recurringEventId: null
      })
    })

    it('carries what the helper says about the user through the sync', async () => {
      helper.events.mockResolvedValue({
        authorization: 'full',
        events: [
          event({
            organizerIsCurrentUser: false,
            calendarType: 1,
            calendarSourceType: 3,
            calendarIsSubscribed: false,
            calendarAllowsContentModifications: true,
            attendees: [
              { email: 'me@company.com', name: 'Me', isCurrentUser: true, status: 'pending' }
            ]
          })
        ]
      })

      const [mapped] = await provider.fetchUpcomingEvents('acct', { calendarIds: ['cal-work'] })

      expect(mapped).toMatchObject({ selfResponse: 'needs-action', isOrganizer: false })
    })

    it('drops cancelled events and events outside the window', async () => {
      helper.events.mockResolvedValue({
        authorization: 'full',
        events: [
          event({ eventIdentifier: 'kept' }),
          event({ eventIdentifier: 'cancelled', status: 'canceled' }),
          event({
            eventIdentifier: 'ended',
            startMs: Date.parse('2026-12-07T07:00:00Z'),
            endMs: Date.parse('2026-12-07T09:00:00Z')
          }),
          event({
            eventIdentifier: 'running',
            startMs: Date.parse('2026-12-07T08:30:00Z'),
            endMs: Date.parse('2026-12-07T09:30:00Z')
          })
        ]
      })

      const events = await provider.fetchUpcomingEvents('acct', { calendarIds: ['cal-work'] })

      expect(events.map((e) => e.externalId)).toEqual(['kept', 'running'])
    })

    it('asks to reconnect when access was turned off', async () => {
      helper.events.mockResolvedValue({ authorization: 'denied' })
      await expect(
        provider.fetchUpcomingEvents('acct', { calendarIds: ['cal-work'] })
      ).rejects.toBeInstanceOf(ReconnectRequiredCalendarAuthError)
    })

    it('treats a helper failure as temporary', async () => {
      helper.events.mockRejectedValue(new MacCalendarHelperError('events', 'timeout'))
      await expect(
        provider.fetchUpcomingEvents('acct', { calendarIds: ['cal-work'] })
      ).rejects.toBeInstanceOf(CalendarTransientError)
    })
  })

  describe('listing calendars', () => {
    it('reports denied access instead of failing', async () => {
      helper.listCalendars.mockResolvedValue({ authorization: 'denied' })
      await expect(provider.listCalendars()).resolves.toEqual({ status: 'permission-denied' })
    })

    it('groups calendars by their account', async () => {
      helper.listCalendars.mockResolvedValue({
        authorization: 'full',
        calendars: [calendar({ sourceTitle: 'iCloud' })]
      })
      await expect(provider.listCalendars()).resolves.toMatchObject({
        status: 'ok',
        calendars: [{ id: 'cal-work', sourceTitle: 'iCloud', kind: 'owned', defaultSelected: true }]
      })
    })
  })
})

describe('toMacCalendarEvent', () => {
  it('gives each occurrence of a series its own stable ID, keyed by its original start', () => {
    const original = Date.parse('2026-12-08T10:00:00Z')
    const moved = toMacCalendarEvent(
      'acct',
      event({
        eventIdentifier: 'series',
        isRecurring: true,
        occurrenceMs: original,
        startMs: Date.parse('2026-12-08T14:00:00Z'),
        endMs: Date.parse('2026-12-08T15:00:00Z')
      })
    )

    expect(moved.id).toBe(`macos-calendar_series:${original}`)
    expect(moved.recurringEventId).toBe('series')
  })

  it('keeps the series key when a moved occurrence gets a /RID= identifier', () => {
    const original = Date.parse('2026-12-08T10:00:00Z')
    const moved = toMacCalendarEvent(
      'acct',
      event({
        eventIdentifier: 'series/RID=123456',
        isRecurring: true,
        occurrenceMs: original
      })
    )
    expect(moved.recurringEventId).toBe('series')
    expect(moved.id).toBe(`macos-calendar_series:${original}`)
  })

  it('keys all-day occurrences by the date the helper reports, so the ID survives a time zone change', () => {
    // The helper ran in a zone where this midnight is already 9 December; the main process
    // may still be in an older zone where it is the 8th. The helper's date wins.
    const midnight = Date.parse('2026-12-08T15:00:00Z')
    const mapped = toMacCalendarEvent(
      'acct',
      event({
        eventIdentifier: 'holiday-series',
        isRecurring: true,
        isAllDay: true,
        occurrenceMs: midnight,
        occurrenceDay: '2026-12-09',
        startMs: midnight,
        endMs: midnight + 24 * 60 * 60 * 1000
      })
    )
    expect(mapped.id).toBe('macos-calendar_holiday-series:2026-12-09')
  })

  it('falls back to the local date when the helper gives no date', () => {
    const localMidnight = new Date(2026, 11, 8).getTime()
    const mapped = toMacCalendarEvent(
      'acct',
      event({
        eventIdentifier: 'holiday-series',
        isRecurring: true,
        isAllDay: true,
        occurrenceMs: localMidnight,
        startMs: localMidnight,
        endMs: localMidnight + 24 * 60 * 60 * 1000
      })
    )
    expect(mapped.id).toBe('macos-calendar_holiday-series:2026-12-08')
  })

  it('finds a meeting link in the URL, then the location, then the notes', () => {
    expect(
      toMacCalendarEvent(
        'acct',
        event({ url: 'https://zoom.us/j/1', notes: 'https://meet.google.com/x' })
      ).meetingUrl
    ).toBe('https://zoom.us/j/1')
    expect(
      toMacCalendarEvent('acct', event({ location: 'Room 2, https://zoom.us/j/2, floor 3' }))
        .meetingUrl
    ).toBe('https://zoom.us/j/2')
    expect(
      toMacCalendarEvent(
        'acct',
        event({ notes: 'Join: <https://teams.microsoft.com/l/meetup-join/abc>' })
      ).meetingUrl
    ).toBe('https://teams.microsoft.com/l/meetup-join/abc')
    expect(toMacCalendarEvent('acct', event({ url: 'https://example.com' })).meetingUrl).toBeNull()
  })

  it('keeps attendee emails and names untitled events', () => {
    const mapped = toMacCalendarEvent(
      'acct',
      event({
        title: '  ',
        attendees: [
          { email: 'me@company.com', name: 'Me', isCurrentUser: true },
          { email: 'pat@company.com', name: null, isCurrentUser: false }
        ]
      })
    )
    expect(mapped.title).toBe('Untitled')
    expect(mapped.attendees).toEqual(['me@company.com', 'pat@company.com'])
  })
})

describe('toMacCalendarEvent: what the event says about the user', () => {
  const attendees = (status: MacEventRaw['attendees'][number]['status']) => [
    { email: 'pat@company.com', name: null, isCurrentUser: false, status: 'accepted' as const },
    { email: 'me@company.com', name: 'Me', isCurrentUser: true, status }
  ]
  // A helper that reports the calendar and the organizer: an owned (writable CalDAV) calendar.
  const owned = {
    organizerIsCurrentUser: false,
    calendarType: 1,
    calendarSourceType: 3,
    calendarIsSubscribed: false,
    calendarAllowsContentModifications: true
  }
  // A colleague's calendar shared read-only.
  const shared = { ...owned, calendarAllowsContentModifications: false }

  it.each([
    ['pending', 'needs-action'],
    ['inProcess', 'needs-action'],
    ['completed', 'accepted'],
    ['accepted', 'accepted'],
    ['tentative', 'tentative'],
    ['declined', 'declined'],
    ['delegated', 'unknown'],
    ['unknown', 'unknown']
  ] as const)('maps the user\u2019s participant status %s to %s', (status, expected) => {
    const mapped = toMacCalendarEvent(
      'acct',
      event({ ...owned, attendeeCount: 2, currentUserStatus: status, attendees: attendees(status) })
    )
    expect(mapped.selfResponse).toBe(expected)
    expect(mapped.isOrganizer).toBe(false)
  })

  it('reads the user\u2019s status from the listed rows when the helper gives no own status', () => {
    expect(
      toMacCalendarEvent('acct', event({ ...owned, attendees: attendees('declined') })).selfResponse
    ).toBe('declined')
  })

  describe('when no participant has a mailto: address, so none is listed', () => {
    const unlisted = { attendees: [], attendeeCount: 2 }

    it.each([
      ['declined', 'declined'],
      ['pending', 'needs-action'],
      ['accepted', 'accepted'],
      ['tentative', 'tentative']
    ] as const)('still reads the user\u2019s own status %s as %s', (status, expected) => {
      const mapped = toMacCalendarEvent(
        'acct',
        event({ ...owned, ...unlisted, currentUserStatus: status })
      )
      expect(mapped).toMatchObject({ selfResponse: expected, isOrganizer: false })
    })

    it('does not read an invitation as the user\u2019s own entry', () => {
      const mapped = toMacCalendarEvent(
        'acct',
        event({ ...owned, ...unlisted, currentUserStatus: null })
      )
      expect(mapped.selfResponse).toBe('unknown')
      expect(mapped.isOrganizer).toBeUndefined()
      expect(
        toMacCalendarEvent('acct', event({ ...shared, ...unlisted, currentUserStatus: null }))
      ).toMatchObject({ selfResponse: 'not-invited', isOrganizer: false })
    })

    it('still reads the organizer as accepted', () => {
      const mapped = toMacCalendarEvent(
        'acct',
        event({ ...owned, ...unlisted, currentUserStatus: null, organizerIsCurrentUser: true })
      )
      expect(mapped).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
    })
  })

  it('reads the organizer as accepted when the status gives no answer', () => {
    const mapped = toMacCalendarEvent(
      'acct',
      event({ ...owned, organizerIsCurrentUser: true, attendees: attendees('unknown') })
    )
    expect(mapped).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
    // A real answer is kept.
    expect(
      toMacCalendarEvent(
        'acct',
        event({ ...owned, organizerIsCurrentUser: true, attendees: attendees('tentative') })
      ).selfResponse
    ).toBe('tentative')
  })

  it('reads an organizer who has no attendee row as accepted', () => {
    const mapped = toMacCalendarEvent(
      'acct',
      event({
        ...shared,
        organizerIsCurrentUser: true,
        attendees: [
          { email: 'pat@company.com', name: null, isCurrentUser: false, status: 'pending' }
        ]
      })
    )
    expect(mapped).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
  })

  it('says nothing when guests are listed but none is the user, on an owned calendar', () => {
    const mapped = toMacCalendarEvent(
      'acct',
      event({
        ...owned,
        attendees: [
          { email: 'pat@company.com', name: null, isCurrentUser: false, status: 'accepted' }
        ]
      })
    )
    expect(mapped.selfResponse).toBe('unknown')
    expect(mapped.isOrganizer).toBeUndefined()
  })

  it('says not invited when guests are listed but none is the user, on a colleague calendar', () => {
    const mapped = toMacCalendarEvent(
      'acct',
      event({
        ...shared,
        attendees: [
          { email: 'pat@company.com', name: null, isCurrentUser: false, status: 'accepted' }
        ]
      })
    )
    expect(mapped).toMatchObject({ selfResponse: 'not-invited', isOrganizer: false })
  })

  it('reads an event with no attendees as the user\u2019s own on an owned calendar, not on a shared one', () => {
    const nobody = { attendeeCount: 0, currentUserStatus: null }
    expect(toMacCalendarEvent('acct', event({ ...owned, ...nobody }))).toMatchObject({
      selfResponse: 'accepted',
      isOrganizer: true
    })
    expect(toMacCalendarEvent('acct', event({ ...shared, ...nobody }))).toMatchObject({
      selfResponse: 'not-invited',
      isOrganizer: false
    })
    // Subscribed and birthday calendars are never the user's own.
    expect(
      toMacCalendarEvent('acct', event({ ...owned, ...nobody, calendarIsSubscribed: true }))
        .selfResponse
    ).toBe('not-invited')
    expect(
      toMacCalendarEvent('acct', event({ ...owned, ...nobody, calendarType: 4 })).selfResponse
    ).toBe('not-invited')
  })

  it('says nothing for a helper built before the event choice work', () => {
    const mapped = toMacCalendarEvent(
      'acct',
      event({
        attendees: [{ email: 'me@company.com', name: 'Me', isCurrentUser: true }]
      })
    )
    expect(mapped.selfResponse).toBe('unknown')
    expect(mapped.isOrganizer).toBeUndefined()
    expect(toMacCalendarEvent('acct', event()).selfResponse).toBe('unknown')
  })
})

describe('defaultMacCalendarIds', () => {
  it('never picks more than 25 calendars', () => {
    const choices = Array.from({ length: 30 }, (_, i) =>
      toMacCalendarChoice(calendar({ id: `c${i}` }))
    )
    expect(defaultMacCalendarIds(choices)).toHaveLength(25)
  })
})

describe('toMacCalendarChoice', () => {
  it('labels holiday subscriptions separately from other subscriptions', () => {
    expect(toMacCalendarChoice(calendar({ title: 'UK Holidays', type: 3 })).kind).toBe('holiday')
    expect(toMacCalendarChoice(calendar({ title: 'Rota', type: 3 })).kind).toBe('subscribed')
  })

  it('falls back to the ID when a calendar has no title', () => {
    expect(toMacCalendarChoice(calendar({ title: '' })).title).toBe('cal-work')
  })
})
