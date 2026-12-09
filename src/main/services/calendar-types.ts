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
}

export interface CalendarProvider {
  readonly providerType: CalendarProviderType
  /**
   * The provider's accounts can only be read while another app is open, so the manager also
   * saves each successful upcoming read to disk (encrypted) for use after a restart.
   */
  readonly persistsLastGood?: boolean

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
  /** Lists the calendars the user can choose from. Providers without it have no calendar choice. */
  listCalendars?(accountId: string): Promise<CalendarChoiceList>
}
