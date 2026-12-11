import { useLocalCalendarSources } from '../hooks/useLocalCalendarSources'
import { useT } from '../services/i18n'
import { CalendarProviderIcon } from './CalendarProviderIcon'
import { OpenCalendarPrivacySettingsButton } from './OpenCalendarPrivacySettingsButton'
import type { CalendarProviderType } from '../../../shared/types'
import { describeConnectError, type ConnectErrorKind } from '../lib/calendar-connect-errors'
import { Alert, LockIcon } from './ui/Alert'
import { SECONDARY_BUTTON } from './ui/buttons'

export const CALENDAR_CONNECT_BUTTON_CLASS =
  'i18n-btn inline-flex items-center gap-2 text-[12px] font-medium leading-snug text-on-ink bg-ink px-4 py-2 rounded-lg hover:bg-ink-secondary transition-colors disabled:opacity-50'

interface ConnectCalendarProps {
  isConnecting: boolean
  connectingProvider: CalendarProviderType | null
  /** The provider whose connect failed; shows the error alert under the buttons. */
  errorProvider?: CalendarProviderType | null
  /** Picks the alert's wording and button (`permission-denied` offers Open Privacy Settings). */
  errorKind?: ConnectErrorKind | null
  onConnect: (provider: CalendarProviderType) => void
  /** Cancels the pending connection; the Cancel button shows only while connecting. */
  onCancel?: () => void
}

export function ConnectCalendar({
  isConnecting,
  connectingProvider,
  errorProvider,
  errorKind,
  onConnect,
  onCancel
}: ConnectCalendarProps) {
  const t = useT()
  const { localOutlook: showLocalOutlook, macosCalendar: showMacosCalendar } =
    useLocalCalendarSources()

  return (
    <div className="flex-1 flex items-center justify-center p-6 min-w-0">
      <div className="text-center min-w-0 w-full">
        <p className="text-ink-muted text-[13px] mb-4 text-pretty [overflow-wrap:anywhere]">
          {t('upcoming.connectPrompt')}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 min-w-0">
          <button
            onClick={() => onConnect('google')}
            disabled={isConnecting}
            className={CALENDAR_CONNECT_BUTTON_CLASS}
          >
            <CalendarProviderIcon provider="google" />
            {connectingProvider === 'google'
              ? t('settings.connecting')
              : t('upcoming.connectGoogle')}
          </button>
          <button
            onClick={() => onConnect('microsoft')}
            disabled={isConnecting}
            className={CALENDAR_CONNECT_BUTTON_CLASS}
          >
            <CalendarProviderIcon provider="microsoft" />
            {connectingProvider === 'microsoft'
              ? t('settings.connecting')
              : t('upcoming.connectMicrosoft')}
          </button>
          {showLocalOutlook && (
            <button
              onClick={() => onConnect('local-outlook')}
              disabled={isConnecting}
              className={CALENDAR_CONNECT_BUTTON_CLASS}
            >
              <CalendarProviderIcon provider="local-outlook" />
              {connectingProvider === 'local-outlook'
                ? t('settings.connecting')
                : t('upcoming.connectLocalOutlook')}
            </button>
          )}
          {showMacosCalendar && (
            <button
              onClick={() => onConnect('macos-calendar')}
              disabled={isConnecting}
              className={CALENDAR_CONNECT_BUTTON_CLASS}
            >
              <CalendarProviderIcon provider="macos-calendar" />
              {connectingProvider === 'macos-calendar'
                ? t('settings.connecting')
                : t('upcoming.connectMacosCalendar')}
            </button>
          )}
          {isConnecting && onCancel && (
            <button
              onClick={onCancel}
              className="i18n-btn inline-flex items-center text-[12px] font-medium leading-snug text-ink-muted border border-border px-4 py-2 rounded-lg hover:bg-mist-light/60 transition-colors"
            >
              {t('common.cancel')}
            </button>
          )}
        </div>
        {errorProvider && (
          <ConnectErrorAlert
            provider={errorProvider}
            kind={errorKind ?? 'generic'}
            isConnecting={isConnecting}
            onTryAgain={onConnect}
          />
        )}
      </div>
    </div>
  )
}

function ConnectErrorAlert({
  provider,
  kind,
  isConnecting,
  onTryAgain
}: {
  provider: CalendarProviderType
  kind: ConnectErrorKind
  isConnecting: boolean
  onTryAgain: (provider: CalendarProviderType) => void
}) {
  const t = useT()
  const { title, body, action, tone, icon } = describeConnectError(kind, provider, t)
  return (
    <Alert
      tone={tone}
      icon={icon === 'lock' ? <LockIcon /> : undefined}
      title={title}
      body={body}
      className="mx-auto mt-4 w-full max-w-[520px] text-left"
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
