import type { CalendarAccount } from '../../../shared/types'

/** Settings keys an account by provider and email, so a reconnect (new id) is still the same row. */
export function calendarAccountKey(account: Pick<CalendarAccount, 'provider' | 'email'>): string {
  return `${account.provider}:${account.email.toLowerCase()}`
}
