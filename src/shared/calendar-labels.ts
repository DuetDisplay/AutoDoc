import type { CalendarAccount, CalendarEvent, CalendarProviderType } from './types'

/** Key under which a Google account's primary calendar is stored (events carry `null` for it). */
export const PRIMARY_CALENDAR_META_KEY = 'primary'

/** What is kept of one calendar: enough to name and colour its events. */
export interface CalendarMetaEntry {
  title: string
  /** `#rrggbb`, or null when the provider gives no colour. */
  color: string | null
}

/** A per-account cache: calendar ID (Google primary: `primary`) to its title and colour. */
export type CalendarMetaMap = Record<string, CalendarMetaEntry>

/** The per-account cache as it is saved with the account record. */
export interface CalendarMetaSnapshot {
  /** When the list was read (epoch ms). */
  fetchedAt: number
  calendars: CalendarMetaMap
}

export type CalendarLabelKey =
  | 'calendar.providerLocalOutlook'
  | 'calendar.providerMacos'
  | 'upcoming.googleCalendar'
  | 'upcoming.microsoftOutlook'

const ENGLISH_LABELS: Record<CalendarLabelKey, string> = {
  'calendar.providerLocalOutlook': 'Outlook (classic)',
  'calendar.providerMacos': 'macOS Calendar',
  'upcoming.googleCalendar': 'Google Calendar',
  'upcoming.microsoftOutlook': 'Microsoft Outlook'
}

/** Six app colour tokens, used when a calendar has no colour of its own. */
export const ACCOUNT_COLOR_TOKENS = [
  'var(--color-sage)',
  'var(--color-clay)',
  'var(--color-dusk)',
  'var(--color-mist)',
  'var(--color-beta-blue)',
  'var(--color-beta-orange)'
] as const

export interface EventCalendarDescription {
  label: string
  /** `#rrggbb` when the calendar's own colour is known, else a `var(--color-…)` token. */
  color: string
  provider: CalendarProviderType
}

/** Stand-ins saved when the real address could not be read. */
const PLACEHOLDER_EMAILS = new Set(['unknown@gmail.com', 'unknown@outlook.com'])

const HEX_COLOR = /^#[0-9a-f]{6}$/i

/** A stable index from an account ID (FNV-1a), so an account keeps its colour across runs. */
function hashIndex(value: string, size: number): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash % size
}

export function accountFallbackColor(accountId: string): string {
  return ACCOUNT_COLOR_TOKENS[hashIndex(accountId ?? '', ACCOUNT_COLOR_TOKENS.length)]
}

function providerLabelKey(provider: CalendarProviderType): CalendarLabelKey {
  switch (provider) {
    case 'local-outlook':
      return 'calendar.providerLocalOutlook'
    case 'macos-calendar':
      return 'calendar.providerMacos'
    case 'google':
      return 'upcoming.googleCalendar'
    default:
      return 'upcoming.microsoftOutlook'
  }
}

/**
 * Which calendar an event comes from, for a meeting row: the calendar's title when known, else
 * the account email (Google, Microsoft), else the provider's name. The colour is the calendar's
 * own when known, else one of six app colours chosen by the account so accounts differ.
 * `t` translates the provider-name keys; without it the English names are used.
 */
export function describeEventCalendar(
  event: Pick<CalendarEvent, 'accountId' | 'provider' | 'calendarId'>,
  meta: CalendarMetaMap | null | undefined,
  accounts: readonly Pick<CalendarAccount, 'id' | 'email' | 'provider'>[],
  t: (key: CalendarLabelKey) => string = (key) => ENGLISH_LABELS[key]
): EventCalendarDescription {
  const entry = meta?.[event.calendarId ?? PRIMARY_CALENDAR_META_KEY]
  const account = accounts.find((a) => a.id === event.accountId)
  const title = entry?.title?.trim()
  const email = account?.email?.trim()
  const emailUsable =
    email &&
    (event.provider === 'google' || event.provider === 'microsoft') &&
    !PLACEHOLDER_EMAILS.has(email.toLowerCase())
      ? email
      : ''
  const label = title || emailUsable || t(providerLabelKey(event.provider))
  const color =
    entry?.color && HEX_COLOR.test(entry.color)
      ? entry.color.toLowerCase()
      : accountFallbackColor(event.accountId)
  return { label, color, provider: event.provider }
}

/**
 * An account as the renderer may see it: without the calendar-name cache, which is only for
 * labelling events in main. Every path that returns an account to the renderer goes through this.
 */
export function toPublicAccount<T extends { calendarMeta?: unknown }>(
  account: T
): Omit<T, 'calendarMeta'> {
  const { calendarMeta, ...rest } = account
  void calendarMeta
  return rest
}

/**
 * Where an event's calendar is looked up in the cache: a Google event read under the account's
 * email address (a saved choice made before the primary was stored as `primary`) is the primary.
 */
export function calendarMetaKey(
  event: Pick<CalendarEvent, 'provider' | 'calendarId'>,
  accountEmail: string | undefined
): string {
  const id = event.calendarId ?? PRIMARY_CALENDAR_META_KEY
  return event.provider === 'google' &&
    accountEmail &&
    id.toLowerCase() === accountEmail.trim().toLowerCase()
    ? PRIMARY_CALENDAR_META_KEY
    : id
}
