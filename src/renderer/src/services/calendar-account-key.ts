import type { CalendarAccount } from '../../../shared/types'

/**
 * Settings keys an account by provider and email, so a reconnect (new id) is still the same row.
 * An account without an email falls back to its id so unrelated accounts never share a key.
 */
export function calendarAccountKey(
  account: Pick<CalendarAccount, 'id' | 'provider' | 'email'>
): string {
  const email = account.email.trim().toLowerCase()
  return `${account.provider}:${email || account.id}`
}
