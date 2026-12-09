import type { CalendarAccount } from '../../../shared/types'

// Same placeholders the main process treats as "no identity" (calendar-dedupe.ts).
const PLACEHOLDER_EMAILS = new Set(['unknown@gmail.com', 'unknown@outlook.com'])

/**
 * Settings keys an account by provider and email, so a reconnect (new id) is still the same row.
 * An account without a real email (empty or a placeholder) falls back to its id so unrelated
 * accounts never share a key.
 */
export function calendarAccountKey(
  account: Pick<CalendarAccount, 'id' | 'provider' | 'email'>
): string {
  const email = account.email.trim().toLowerCase()
  return `${account.provider}:${email && !PLACEHOLDER_EMAILS.has(email) ? email : account.id}`
}
