import type { CalendarProviderType } from './types'

/**
 * Providers with no sign-in: the account record is the whole connection, so there are no OAuth
 * tokens to look for and no account email to fetch.
 */
export const TOKENLESS_PROVIDERS: ReadonlySet<CalendarProviderType> = new Set([
  'local-outlook',
  'macos-calendar'
])

/** Providers that sign in through the browser and keep OAuth tokens. */
export const OAUTH_PROVIDERS: ReadonlySet<CalendarProviderType> = new Set(['google', 'microsoft'])

export function isTokenlessCalendarProvider(provider: CalendarProviderType): boolean {
  return TOKENLESS_PROVIDERS.has(provider)
}

export function isOAuthCalendarProvider(provider: CalendarProviderType): boolean {
  return OAUTH_PROVIDERS.has(provider)
}
