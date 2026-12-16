import type {
  CalendarAccount,
  CalendarChoiceList,
  CalendarEvent,
  CalendarProviderType
} from '../../shared/types'

export { MAX_SELECTED_CALENDARS } from '../../shared/calendar-limits'

export interface CalendarFetchOptions {
  /** The account's saved calendar choice; undefined means the provider default. */
  calendarIds?: string[]
  /**
   * Called when `calendarIds` was a saved choice and none of those calendars exists any more, so
   * nothing was read. Lets the manager tell the user without the provider returning an error.
   */
  onSavedChoiceGone?: () => void
}

export interface CalendarProvider {
  readonly providerType: CalendarProviderType
  /**
   * The provider's accounts can only be read while another app is open, so the manager also
   * saves each successful upcoming read to disk (encrypted) for use after a restart.
   */
  readonly persistsLastGood?: boolean
  /**
   * A saved calendar choice whose calendars have all disappeared is left as it is (nothing is
   * read, and the picker is told) instead of being swapped for the provider's defaults: the
   * defaults may include calendars the user left out on purpose.
   */
  readonly keepsMissingChoice?: boolean

  connect(): Promise<CalendarAccount>
  cancelConnect?(): void | Promise<void>
  disconnect(accountId: string): Promise<void>
  isConnected(accountId: string): boolean
  fetchAccountEmail(accountId: string): Promise<string | null>

  fetchUpcomingEvents(accountId: string, options?: CalendarFetchOptions): Promise<CalendarEvent[]>
  fetchRecentEvents(
    accountId: string,
    daysBack: number,
    options?: CalendarFetchOptions
  ): Promise<CalendarEvent[]>
  refreshTokens(accountId: string): Promise<void>
  /**
   * For an account marked `reconnect-required` because an operating-system permission was
   * turned off: true once the permission works again, so the account can resume without the user
   * reconnecting. Never throws.
   */
  canResumeWithoutReconnect?(accountId: string): Promise<boolean>
  /** Lists the calendars the user can choose from. Providers without it have no calendar choice. */
  listCalendars?(accountId: string): Promise<CalendarChoiceList>
}
