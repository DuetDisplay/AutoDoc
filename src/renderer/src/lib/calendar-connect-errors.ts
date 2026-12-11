import type { MessageKey } from '../../../shared/i18n'
import type { CalendarConnectErrorKind } from '../../../shared/calendar-errors'
import type { CalendarProviderType } from '../../../shared/types'
import { getCalendarProviderName } from '../services/calendar-provider-labels'

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string

/**
 * How a failed connect is explained: the hook's kind plus the two classic Outlook outcomes that
 * need their own wording (still starting, open but not ready).
 */
export type ConnectErrorKind = CalendarConnectErrorKind | 'outlook-starting' | 'outlook-not-ready'

/** What the alert's button does: connect again, or open the macOS Calendars privacy pane. */
export type ConnectErrorAction = 'try-again' | 'open-privacy-settings'

export interface ConnectErrorDescription {
  title: string
  body: string
  action: ConnectErrorAction
  /** `info` when waiting is the answer (Outlook still starting), `warn` when the user must act. */
  tone: 'warn' | 'info'
  /** A specific tile icon; the tone's own icon when absent. */
  icon?: 'lock'
}

/** Folds the hook's error kind and its classic Outlook state into one kind. */
export function toConnectErrorKind(
  provider: CalendarProviderType,
  errorKind: CalendarConnectErrorKind | null,
  outlookState: 'starting' | 'not-ready' | null
): ConnectErrorKind {
  if (provider === 'local-outlook') {
    if (outlookState === 'starting') return 'outlook-starting'
    if (outlookState === 'not-ready') return 'outlook-not-ready'
  }
  return errorKind ?? 'generic'
}

/** Alert title, body and button for a failed connect of `provider`. */
export function describeConnectError(
  kind: ConnectErrorKind,
  provider: CalendarProviderType,
  t: Translate
): ConnectErrorDescription {
  if (provider === 'local-outlook') {
    if (kind === 'outlook-starting') {
      return {
        title: t('upcoming.alertOutlookStartingTitle'),
        body: t('upcoming.alertOutlookStartingBody'),
        action: 'try-again',
        tone: 'info'
      }
    }
    if (kind === 'outlook-not-ready') {
      return {
        title: t('upcoming.alertOutlookNotReadyTitle'),
        body: t('upcoming.alertOutlookWaitingBody'),
        action: 'try-again',
        tone: 'info'
      }
    }
    return {
      title: t('upcoming.alertConnectOutlookTitle'),
      body: t('upcoming.alertConnectOutlookBody'),
      action: 'try-again',
      tone: 'warn'
    }
  }
  if (provider === 'macos-calendar') {
    if (kind === 'permission-denied') {
      return {
        title: t('upcoming.alertNeedsAccessTitle'),
        body: t('upcoming.alertNeedsAccessBody'),
        action: 'open-privacy-settings',
        tone: 'warn',
        icon: 'lock'
      }
    }
    if (kind === 'not-answered') {
      return {
        title: t('upcoming.alertNotAnsweredTitle'),
        body: t('upcoming.alertNotAnsweredBody'),
        action: 'try-again',
        tone: 'warn'
      }
    }
  }
  return {
    title: t('upcoming.alertConnectFailedTitle', {
      provider: getCalendarProviderName(provider, t)
    }),
    body: t('upcoming.alertConnectFailedBody'),
    action: 'try-again',
    tone: 'warn'
  }
}
