import type { MessageKey } from '../../../shared/i18n'
import type { CalendarAccount } from '../../../shared/types'

type Translate = (key: MessageKey) => string

/** What an account is called in Settings and in the sheet: the address, else the provider (with "on this PC/Mac"). */
export function describeCalendarAccount(
  account: CalendarAccount,
  t: Translate
): { title: string; detail: string | null } {
  const email = account.email.trim()
  if (email) return { title: email, detail: null }
  switch (account.provider) {
    case 'google':
      return { title: t('settings.googleAccount'), detail: null }
    case 'microsoft':
      return { title: t('settings.microsoftAccount'), detail: null }
    case 'local-outlook':
      return { title: t('calendar.providerLocalOutlook'), detail: t('calendar.onThisPc') }
    case 'macos-calendar':
      return { title: t('calendar.providerMacos'), detail: t('calendar.onThisMac') }
  }
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i

/** The calendar's own colour when it is a plain hex value, else a neutral token. */
export function calendarMarkerColor(color: string | null | undefined): string {
  return color && HEX_COLOR.test(color) ? color : 'var(--color-ink-faint)'
}
