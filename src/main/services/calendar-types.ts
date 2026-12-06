import type { CalendarAccount, CalendarChoiceList, CalendarEvent } from '../../shared/types'

/** Most calendars one account may read; bounds API fan-out on every sync. */
export const MAX_SELECTED_CALENDARS = 25

export interface CalendarFetchOptions {
  /** The account's saved calendar choice; undefined means the provider default. */
  calendarIds?: string[]
}

export interface CalendarProvider {
  readonly providerType: 'google' | 'microsoft' | 'local-outlook' | 'macos-calendar'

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
