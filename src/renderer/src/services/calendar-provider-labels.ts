import type { CalendarProviderType } from '../../../shared/types'
import type { MessageKey } from '../../../shared/i18n'

type Translate = (key: MessageKey) => string

/** The provider's name as shown in connect errors and status lines. */
export function getCalendarProviderName(provider: CalendarProviderType, t: Translate): string {
  switch (provider) {
    case 'google':
      return t('upcoming.googleCalendar')
    case 'local-outlook':
      return t('calendar.providerLocalOutlook')
    case 'macos-calendar':
      return t('upcoming.macosCalendar')
    case 'microsoft':
      return t('upcoming.microsoftOutlook')
  }
}

/** Providers whose accounts offer the calendar picker ("Choose calendars"). */
export function supportsCalendarChoice(provider: CalendarProviderType): boolean {
  return provider === 'google' || provider === 'macos-calendar'
}
