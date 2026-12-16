import type { MessageKey } from '../../../shared/i18n'
import type {
  CalendarAccount,
  CalendarAccountStatus,
  CalendarProviderType
} from '../../../shared/types'
import { getCalendarProviderName } from '../services/calendar-provider-labels'

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string

/** What an Upcoming alert's button does. */
export type UpcomingAlertAction =
  | 'try-again'
  | 'open-outlook'
  | 'choose-calendars'
  | 'open-privacy-settings'

export interface UpcomingAlert {
  key: string
  tone: 'warn' | 'info'
  /** Tile icon; the tone's own when absent. */
  icon?: 'lock' | 'sync'
  title: string
  /** Wrapped lines under the title (empty when there is nothing more to say). */
  body: string[]
  action: UpcomingAlertAction
  /** The account the alert is about (where "Choose calendars" opens its sheet). */
  accountId: string
  provider: CalendarProviderType
}

/** Local time, with the date when the copy is from an earlier day. */
export function formatSavedCopyTime(syncedAt: number, locale: string, now: Date): string {
  const at = new Date(syncedAt)
  return at.toDateString() === now.toDateString()
    ? at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
    : at.toLocaleString(locale, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
      })
}

/**
 * One alert per affected account; accounts with nothing to say yield none. The body says when the
 * saved events were read if any are shown, otherwise to try again.
 */
export function calendarStatusAlerts(
  statuses: CalendarAccountStatus[],
  accounts: CalendarAccount[],
  t: Translate,
  locale: string,
  now: Date = new Date()
): UpcomingAlert[] {
  const alerts: UpcomingAlert[] = []
  // macOS Calendar access turned off in System Settings: the account stays connected but cannot
  // be read. It resumes on its own once access is back.
  for (const account of accounts) {
    if (account.provider === 'macos-calendar' && account.syncIssue === 'reconnect-required') {
      alerts.push({
        key: `access-${account.id}`,
        tone: 'warn',
        icon: 'lock',
        title: t('upcoming.alertNoAccessTitle'),
        body: [t('upcoming.alertNoAccessBody')],
        action: 'open-privacy-settings',
        accountId: account.id,
        provider: account.provider
      })
    }
  }
  for (const status of statuses) {
    const time = status.syncedAt === null ? null : formatSavedCopyTime(status.syncedAt, locale, now)
    const saved = time === null ? null : t('upcoming.alertSavedAt', { time })
    const base = { key: status.accountId, accountId: status.accountId, provider: status.provider }
    if (status.provider === 'local-outlook') {
      if (status.reason === 'outlook-closed') {
        alerts.push({
          ...base,
          tone: 'warn',
          title: t('upcoming.alertOutlookClosedTitle'),
          body: [saved ?? t('upcoming.alertOutlookClosedBody')],
          action: 'open-outlook'
        })
      } else if (status.reason === 'outlook-not-ready') {
        alerts.push({
          ...base,
          tone: 'info',
          title: t('upcoming.alertOutlookWaitingTitle'),
          body: saved
            ? [t('upcoming.alertOutlookWaitingBody'), saved]
            : [t('upcoming.alertOutlookWaitingBody')],
          action: 'try-again'
        })
      } else if (status.reason === 'sync-failed') {
        alerts.push({
          ...base,
          tone: 'info',
          icon: 'sync',
          title: t('upcoming.alertOutlookFailedTitle'),
          body: [saved ?? t('upcoming.alertTryLater')],
          action: 'try-again'
        })
      }
    } else if (status.reason === 'calendars-changed') {
      alerts.push({
        ...base,
        tone: 'warn',
        title: t('upcoming.alertMacosChangedTitle'),
        body: [t('upcoming.alertMacosChangedBody')],
        action: 'choose-calendars'
      })
    } else if (status.reason === 'sync-failed') {
      alerts.push({
        ...base,
        tone: 'info',
        icon: 'sync',
        title: t('upcoming.alertProviderFailedTitle', {
          provider: getCalendarProviderName(status.provider, t)
        }),
        body: [saved ?? t('upcoming.alertTryLater')],
        action: 'try-again'
      })
    }
  }
  return alerts
}
