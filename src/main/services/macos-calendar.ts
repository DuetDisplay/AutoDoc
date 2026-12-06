import crypto from 'crypto'
import type {
  CalendarAccount,
  CalendarChoice,
  CalendarChoiceKind,
  CalendarChoiceList,
  CalendarEvent
} from '../../shared/types'
import type { CalendarFetchOptions, CalendarProvider } from './calendar-types'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  CalendarTransientError,
  MacCalendarPermissionError,
  ReconnectRequiredCalendarAuthError,
  UnsupportedCalendarAccountError
} from './calendar-error-classification'
import { MACOS_CALENDAR_ACCESS_OFF_MESSAGE } from '../../shared/calendar-errors'
import { extractMeetingUrlFromBody, extractMeetingUrlFromLocation } from './calendar-meeting-url'
import {
  MacCalendarHelperError,
  macCalendarHelper,
  type MacCalendarRaw,
  type MacEventRaw
} from './mac-calendar-helper'

const DAY_MS = 24 * 60 * 60 * 1000
const UPCOMING_DAYS = 7
const MAX_UPCOMING_EVENTS = 100
const MAX_RECENT_EVENTS = 200

// EventKit enum values (EKCalendarType / EKSourceType).
const EK_CALENDAR_TYPE_SUBSCRIPTION = 3
const EK_CALENDAR_TYPE_BIRTHDAY = 4
const EK_SOURCE_TYPE_SUBSCRIBED = 4
const EK_SOURCE_TYPE_BIRTHDAYS = 5

function getMacChoiceKind(calendar: MacCalendarRaw): CalendarChoiceKind {
  if (
    calendar.type === EK_CALENDAR_TYPE_BIRTHDAY ||
    calendar.sourceType === EK_SOURCE_TYPE_BIRTHDAYS
  ) {
    return 'birthday'
  }
  if (
    calendar.type === EK_CALENDAR_TYPE_SUBSCRIPTION ||
    calendar.isSubscribed ||
    calendar.sourceType === EK_SOURCE_TYPE_SUBSCRIBED
  ) {
    return /holiday/i.test(calendar.title) ? 'holiday' : 'subscribed'
  }
  // Read-only CalDAV calendars: Google's holiday calendar, or a colleague's calendar shared
  // read-only. Writable shared or delegate calendars still look owned; the user can untick them.
  if (!calendar.allowsContentModifications) return 'shared'
  return 'owned'
}

export function toMacCalendarChoice(calendar: MacCalendarRaw): CalendarChoice {
  const kind = getMacChoiceKind(calendar)
  return {
    id: calendar.id,
    title: calendar.title.trim() || calendar.id,
    color: calendar.color,
    sourceTitle: calendar.sourceTitle,
    kind,
    defaultSelected: kind === 'owned'
  }
}

export function toMacCalendarEvent(accountId: string, event: MacEventRaw): CalendarEvent {
  // eventIdentifier is shared by every occurrence of a series; occurrenceDate is this
  // occurrence's original start, so the ID survives the user moving one occurrence.
  const externalId = event.isRecurring
    ? `${event.eventIdentifier}:${event.occurrenceMs ?? event.startMs}`
    : event.eventIdentifier
  return {
    id: `macos-calendar_${externalId}`,
    externalId,
    accountId,
    provider: 'macos-calendar',
    recurringEventId: event.isRecurring ? event.eventIdentifier : null,
    title: event.title.trim() || 'Untitled',
    startTime: event.startMs,
    endTime: event.endMs,
    isAllDay: event.isAllDay,
    // Everyone, including the user, as the Google provider does.
    attendees: event.attendees.map((attendee) => attendee.email).filter(Boolean),
    meetingUrl:
      extractMeetingUrlFromLocation(event.url) ??
      extractMeetingUrlFromLocation(event.location) ??
      extractMeetingUrlFromBody(event.notes),
    autoRecord: 'off',
    syncedAt: Date.now(),
    calendarId: event.calendarId,
    iCalUid: event.externalIdentifier
  }
}

/**
 * Reads meetings from macOS Calendar through the bundled EventKit helper. There is no
 * sign-in: the account is this Mac, and access is the macOS Calendars permission.
 */
export class MacosCalendarProvider implements CalendarProvider {
  readonly providerType = 'macos-calendar' as const

  isConnected(): boolean {
    return process.platform === 'darwin'
  }

  async connect(): Promise<CalendarAccount> {
    if (process.platform !== 'darwin') {
      throw new UnsupportedCalendarAccountError('macOS Calendar is only available on a Mac.')
    }

    let { authorization } = await this.readHelper(() => macCalendarHelper.status())
    // write-only means "Add Events Only" was chosen earlier; asking again offers full access.
    if (authorization === 'not-determined' || authorization === 'write-only') {
      try {
        ;({ authorization } = await macCalendarHelper.requestAccess())
      } catch (err) {
        if (err instanceof MacCalendarHelperError && err.code === 'cancelled') {
          throw new Error(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
        }
        throw new CalendarTransientError('Could not ask for calendar access.', { cause: err })
      }
    }
    if (authorization !== 'full') throw new MacCalendarPermissionError(authorization)

    const choices = await this.readChoices()
    const defaults = choices.filter((choice) => choice.defaultSelected).map((choice) => choice.id)
    return {
      id: crypto.randomUUID(),
      provider: 'macos-calendar',
      email: '',
      connectedAt: Date.now(),
      selectedCalendarIds: defaults.length > 0 ? defaults : choices.map((choice) => choice.id)
    }
  }

  async cancelConnect(): Promise<void> {
    macCalendarHelper.cancelAccessRequest()
  }

  async disconnect(): Promise<void> {
    // Nothing is stored. The macOS permission stays until the user changes it in System Settings.
  }

  async fetchAccountEmail(): Promise<string | null> {
    return null
  }

  async refreshTokens(): Promise<void> {
    // No tokens.
  }

  async listCalendars(): Promise<CalendarChoiceList> {
    const result = await this.readHelper(() => macCalendarHelper.listCalendars())
    if (result.authorization !== 'full') return { status: 'permission-denied' }
    return {
      status: 'ok',
      calendars: (result.calendars ?? []).map(toMacCalendarChoice),
      selectedIds: []
    }
  }

  async fetchUpcomingEvents(
    accountId: string,
    options?: CalendarFetchOptions
  ): Promise<CalendarEvent[]> {
    const now = Date.now()
    return this.fetchEvents(
      accountId,
      now,
      now + UPCOMING_DAYS * DAY_MS,
      MAX_UPCOMING_EVENTS,
      options?.calendarIds
    )
  }

  async fetchRecentEvents(
    accountId: string,
    daysBack = 7,
    options?: CalendarFetchOptions
  ): Promise<CalendarEvent[]> {
    const now = Date.now()
    return this.fetchEvents(
      accountId,
      now - daysBack * DAY_MS,
      now,
      MAX_RECENT_EVENTS,
      options?.calendarIds
    )
  }

  private async readChoices(): Promise<CalendarChoice[]> {
    const result = await this.readHelper(() => macCalendarHelper.listCalendars())
    if (result.authorization !== 'full') throw new MacCalendarPermissionError(result.authorization)
    return (result.calendars ?? []).map(toMacCalendarChoice)
  }

  private async fetchEvents(
    accountId: string,
    startMs: number,
    endMs: number,
    maxEvents: number,
    calendarIds: string[] | undefined
  ): Promise<CalendarEvent[]> {
    // Connecting always saves a choice. Without one, read nothing: the helper must never be
    // asked for "all calendars", which is what EventKit does with an empty list.
    if (!calendarIds || calendarIds.length === 0) return []

    const result = await this.readHelper(() =>
      macCalendarHelper.events(startMs, endMs, calendarIds, maxEvents)
    )
    if (result.authorization !== 'full') {
      throw new ReconnectRequiredCalendarAuthError(MACOS_CALENDAR_ACCESS_OFF_MESSAGE)
    }

    return (result.events ?? [])
      .filter((event) => event.status !== 'canceled')
      .filter((event) => event.endMs > startMs && event.startMs < endMs)
      .map((event) => toMacCalendarEvent(accountId, event))
  }

  /** Helper failures are local and usually brief (a timeout, a missing build): retry next sync. */
  private async readHelper<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read()
    } catch (err) {
      throw new CalendarTransientError('Could not read macOS Calendar.', { cause: err })
    }
  }
}
