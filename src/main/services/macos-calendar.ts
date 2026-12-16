import crypto from 'crypto'
import type {
  CalendarAccount,
  CalendarChoice,
  CalendarChoiceKind,
  CalendarChoiceList,
  CalendarEvent,
  CalendarSelfResponse
} from '../../shared/types'
import {
  MAX_SELECTED_CALENDARS,
  type CalendarFetchOptions,
  type CalendarProvider
} from './calendar-types'
import { logAutodocEvent } from './autodoc-log'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  CalendarTransientError,
  MacCalendarPermissionError,
  ReconnectRequiredCalendarAuthError,
  UnsupportedCalendarAccountError
} from './calendar-error-classification'
import {
  MACOS_CALENDAR_ACCESS_OFF_MESSAGE,
  MACOS_CALENDAR_NOT_ANSWERED_MESSAGE
} from '../../shared/calendar-errors'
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

type MacCalendarKindInput = Pick<
  MacCalendarRaw,
  'type' | 'sourceType' | 'isSubscribed' | 'allowsContentModifications' | 'title'
>

function getMacChoiceKind(calendar: MacCalendarKindInput): CalendarChoiceKind {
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

/**
 * The calendars read when the user has not chosen (or none of their choice still exists):
 * their own calendars, else everything except birthdays and holidays. At most
 * MAX_SELECTED_CALENDARS, and never "all calendars" by omission.
 */
export function defaultMacCalendarIds(choices: CalendarChoice[]): string[] {
  const own = choices.filter((choice) => choice.defaultSelected)
  const pool =
    own.length > 0
      ? own
      : choices.filter((choice) => choice.kind !== 'birthday' && choice.kind !== 'holiday')
  return pool.slice(0, MAX_SELECTED_CALENDARS).map((choice) => choice.id)
}

function localDateKey(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function toMacSelfResponse(
  status: MacEventRaw['attendees'][number]['status']
): CalendarSelfResponse {
  switch (status) {
    case 'accepted':
    case 'completed':
      return 'accepted'
    case 'tentative':
      return 'tentative'
    case 'declined':
      return 'declined'
    case 'pending':
    case 'inProcess':
      return 'needs-action'
    default:
      // delegated and unknown: the answer is somebody else's, or not given.
      return 'unknown'
  }
}

/** What the event says about the user, from the attendee marked as them and the organizer. */
function macSelfFields(event: MacEventRaw): Pick<CalendarEvent, 'selfResponse' | 'isOrganizer'> {
  // A helper built before the event choice work reports neither: say nothing.
  if (typeof event.organizerIsCurrentUser !== 'boolean') return { selfResponse: 'unknown' }

  const owned =
    event.calendarType !== undefined &&
    getMacChoiceKind({
      type: event.calendarType,
      sourceType: event.calendarSourceType ?? null,
      isSubscribed: event.calendarIsSubscribed === true,
      allowsContentModifications: event.calendarAllowsContentModifications === true,
      title: ''
    }) === 'owned'

  // The helper reports the user's own answer from every participant, including one it cannot
  // list (no mailto: address); a helper that does not falls back to the listed rows.
  const listedSelf = event.attendees.find((attendee) => attendee.isCurrentUser)
  const selfStatus =
    event.currentUserStatus !== undefined ? event.currentUserStatus : (listedSelf?.status ?? null)
  const isParticipant =
    event.currentUserStatus !== undefined ? event.currentUserStatus !== null : !!listedSelf
  if (isParticipant) {
    const response = toMacSelfResponse(selfStatus ?? undefined)
    return {
      selfResponse: response === 'unknown' && event.organizerIsCurrentUser ? 'accepted' : response,
      isOrganizer: event.organizerIsCurrentUser
    }
  }
  if (event.organizerIsCurrentUser) return { selfResponse: 'accepted', isOrganizer: true }
  // Count every participant, not only the listed ones: invitees without a mailto: address are
  // still invitees.
  if ((event.attendeeCount ?? event.attendees.length) > 0) {
    // Invitees, none of them the user: a colleague's calendar says "not invited"; on the user's
    // own calendar the invitation may simply have no entry for them, so say nothing.
    return owned ? { selfResponse: 'unknown' } : { selfResponse: 'not-invited', isOrganizer: false }
  }
  // Nobody invited: the user's own entry on their own calendar, someone else's elsewhere.
  return owned
    ? { selfResponse: 'accepted', isOrganizer: true }
    : { selfResponse: 'not-invited', isOrganizer: false }
}

export function toMacCalendarEvent(accountId: string, event: MacEventRaw): CalendarEvent {
  // eventIdentifier is shared by every occurrence of a series; occurrenceDate is this
  // occurrence's original start, so the ID survives the user moving one occurrence. Some
  // servers may mark a detached occurrence with a "/RID=" suffix: keep the series key the same.
  // (Spike: confirm against a real moved occurrence.)
  const seriesId = event.eventIdentifier.replace(/\/RID=.*$/, '')
  // All-day occurrences are floating: EventKit reports them at midnight in the Mac's current
  // time zone, so key them by date to keep the ID when the Mac changes time zone. The helper
  // gives the date in its own (current) zone; the main process may still hold an older zone.
  const occurrenceMs = event.occurrenceMs ?? event.startMs
  const occurrenceKey = event.isAllDay
    ? (event.occurrenceDay ?? localDateKey(occurrenceMs))
    : String(occurrenceMs)
  const externalId = event.isRecurring ? `${seriesId}:${occurrenceKey}` : event.eventIdentifier
  return {
    id: `macos-calendar_${externalId}`,
    externalId,
    accountId,
    provider: 'macos-calendar',
    recurringEventId: event.isRecurring ? seriesId : null,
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
    iCalUid: event.externalIdentifier,
    ...macSelfFields(event)
  }
}

/**
 * Reads meetings from macOS Calendar through the bundled EventKit helper. There is no
 * sign-in: the account is this Mac, and access is the macOS Calendars permission.
 */
export class MacosCalendarProvider implements CalendarProvider {
  readonly providerType = 'macos-calendar' as const

  readonly keepsMissingChoice = true

  private connectAttempt: { cancelled: boolean } | null = null
  private lastMissingCount = 0
  private lastLeftOut = 'false:0'

  isConnected(): boolean {
    return process.platform === 'darwin'
  }

  async connect(): Promise<CalendarAccount> {
    if (process.platform !== 'darwin') {
      throw new UnsupportedCalendarAccountError(
        'macOS Calendar (local) is only available on a Mac.'
      )
    }

    const attempt = { cancelled: false }
    this.connectAttempt = attempt
    const stopIfCancelled = (): void => {
      if (attempt.cancelled) throw new Error(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
    }

    try {
      let { authorization } = await this.readHelper(() => macCalendarHelper.status())
      stopIfCancelled()
      // write-only means "Add Events Only" was chosen earlier; asking again offers full access.
      if (authorization === 'not-determined' || authorization === 'write-only') {
        let answer: Awaited<ReturnType<typeof macCalendarHelper.requestAccess>>
        try {
          answer = await macCalendarHelper.requestAccess()
        } catch (err) {
          if (err instanceof MacCalendarHelperError && err.code === 'cancelled') {
            throw new Error(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
          }
          throw new CalendarTransientError('Could not ask for calendar access.', { cause: err })
        }
        stopIfCancelled()
        // Nobody answered the prompt: that is not a refusal, and AutoDoc isn't in System
        // Settings yet for the user to change, so let them try again.
        if (answer.timedOut || answer.authorization === 'not-determined') {
          throw new CalendarTransientError(MACOS_CALENDAR_NOT_ANSWERED_MESSAGE)
        }
        authorization = answer.authorization
      }
      if (authorization !== 'full') throw new MacCalendarPermissionError(authorization)

      const defaults = defaultMacCalendarIds(await this.readChoices())
      stopIfCancelled()
      return {
        id: crypto.randomUUID(),
        provider: 'macos-calendar',
        email: '',
        connectedAt: Date.now(),
        // No calendars yet: leave the choice unset and read the defaults once some exist.
        ...(defaults.length > 0 ? { selectedCalendarIds: defaults } : {})
      }
    } finally {
      if (this.connectAttempt === attempt) this.connectAttempt = null
    }
  }

  async cancelConnect(): Promise<void> {
    if (this.connectAttempt) this.connectAttempt.cancelled = true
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

  /** Access is a toggle in System Settings, so turning it back on needs no reconnect. */
  async canResumeWithoutReconnect(): Promise<boolean> {
    if (process.platform !== 'darwin') return false
    try {
      return (await macCalendarHelper.status()).authorization === 'full'
    } catch {
      // Cannot tell: stay marked, and look again at the next sync.
      return false
    }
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
      options
    )
  }

  async fetchRecentEvents(
    accountId: string,
    daysBack = 7,
    options?: CalendarFetchOptions
  ): Promise<CalendarEvent[]> {
    const now = Date.now()
    return this.fetchEvents(accountId, now - daysBack * DAY_MS, now, MAX_RECENT_EVENTS, options)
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
    options: CalendarFetchOptions | undefined
  ): Promise<CalendarEvent[]> {
    const calendarIds = options?.calendarIds
    // Never ask the helper for "all calendars", which is what EventKit does with an empty
    // list: without a choice, read the defaults.
    const chosen =
      calendarIds && calendarIds.length > 0
        ? [...new Set(calendarIds)]
        : defaultMacCalendarIds(await this.readChoicesForFetch())
    if (chosen.length === 0) return []

    const result = await this.readEvents(startMs, endMs, chosen, maxEvents)
    const missing = result.missingCalendars ?? 0
    if (missing !== this.lastMissingCount) {
      this.lastMissingCount = missing
      if (missing > 0) {
        // Once per change, and counts only: calendar IDs and titles stay out of logs.
        logAutodocEvent({
          area: 'calendar',
          level: 'warn',
          message: 'Some chosen macOS calendars no longer exist',
          context: { provider: 'macos-calendar', missing, chosen: chosen.length }
        })
      }
    }
    // When none of the choice exists any more (a full account resync gives calendars new IDs),
    // the helper reads nothing. Never fall back to other calendars here: the user may have
    // left them out on purpose. Upcoming and the picker say so and ask them to choose again.
    if (calendarIds && calendarIds.length > 0 && missing >= chosen.length) {
      options?.onSavedChoiceGone?.()
    }

    const leftOut = `${Boolean(result.truncated)}:${result.skipped ?? 0}`
    if (leftOut !== this.lastLeftOut && (result.truncated || (result.skipped ?? 0) > 0)) {
      logAutodocEvent({
        area: 'calendar',
        level: 'warn',
        message: 'Some macOS Calendar events were left out',
        context: {
          provider: 'macos-calendar',
          truncated: Boolean(result.truncated),
          skipped: result.skipped ?? 0
        }
      })
    }

    this.lastLeftOut = leftOut

    return (result.events ?? [])
      .filter((event) => event.status !== 'canceled')
      .filter((event) => event.endMs > startMs && event.startMs < endMs)
      .map((event) => toMacCalendarEvent(accountId, event))
  }

  private async readEvents(
    startMs: number,
    endMs: number,
    calendarIds: string[],
    maxEvents: number
  ): ReturnType<typeof macCalendarHelper.events> {
    const result = await this.readHelper(() =>
      macCalendarHelper.events(startMs, endMs, calendarIds, maxEvents)
    )
    if (result.authorization !== 'full') {
      throw new ReconnectRequiredCalendarAuthError(MACOS_CALENDAR_ACCESS_OFF_MESSAGE)
    }
    return result
  }

  /** Like readChoices, but a lost permission during sync asks the user to reconnect. */
  private async readChoicesForFetch(): Promise<CalendarChoice[]> {
    const result = await this.readHelper(() => macCalendarHelper.listCalendars())
    if (result.authorization !== 'full') {
      throw new ReconnectRequiredCalendarAuthError(MACOS_CALENDAR_ACCESS_OFF_MESSAGE)
    }
    return (result.calendars ?? []).map(toMacCalendarChoice)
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
