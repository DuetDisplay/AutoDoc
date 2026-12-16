import { useT } from '../services/i18n'
import type { CalendarProviderType } from '../../../shared/types'
import { describeConnectError, type ConnectErrorKind } from '../lib/calendar-connect-errors'
import { OpenCalendarPrivacySettingsButton } from './OpenCalendarPrivacySettingsButton'
import { Alert, LockIcon } from './ui/Alert'
import { SECONDARY_BUTTON } from './ui/buttons'

interface ConnectErrorAlertProps {
  provider: CalendarProviderType
  kind: ConnectErrorKind
  /** A connect is running; Try again waits for it. */
  isConnecting: boolean
  onTryAgain: (provider: CalendarProviderType) => void
  /** Placement classes (margin, max width, alignment); the alert is always full width. */
  className?: string
}

/** A failed calendar connect as an Alert: wording from the shared helper, plus its button. */
export function ConnectErrorAlert({
  provider,
  kind,
  isConnecting,
  onTryAgain,
  className = ''
}: ConnectErrorAlertProps) {
  const t = useT()
  const { title, body, action, tone, icon } = describeConnectError(kind, provider, t)
  return (
    <Alert
      tone={tone}
      icon={icon === 'lock' ? <LockIcon /> : undefined}
      title={title}
      body={body}
      className={`w-full text-left ${className}`}
      action={
        action === 'open-privacy-settings' ? (
          <OpenCalendarPrivacySettingsButton className={SECONDARY_BUTTON} />
        ) : (
          <button
            type="button"
            className={SECONDARY_BUTTON}
            disabled={isConnecting}
            onClick={() => onTryAgain(provider)}
          >
            {t('common.tryAgain')}
          </button>
        )
      }
    />
  )
}
