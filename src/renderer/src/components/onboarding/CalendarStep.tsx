import { useState, useEffect } from 'react'
import { useLocalCalendarSources } from '../../hooks/useLocalCalendarSources'
import { useCalendarConnect } from '../../hooks/useCalendarConnect'
import { useT } from '../../services/i18n'
import { supportsCalendarChoice } from '../../services/calendar-provider-labels'
import { CalendarProviderIcon } from '../CalendarProviderIcon'
import { OpenCalendarPrivacySettingsButton } from '../OpenCalendarPrivacySettingsButton'
import { CalendarPicker } from '../CalendarPicker'
import type { CalendarAccount } from '../../../../shared/types'

export function CalendarStep({ onNext }: { onNext: () => void }) {
  const t = useT()
  const [connected, setConnected] = useState(false)
  // The Google or macOS Calendar account just connected here (or already connected); the picker keeps its defaults unless changed.
  const [pickerAccount, setPickerAccount] = useState<CalendarAccount | null>(null)
  const [pickerExpanded, setPickerExpanded] = useState(true)
  const [reconnected, setReconnected] = useState(false)
  const [pickerUnavailable, setPickerUnavailable] = useState(false)
  const { localOutlook: localOutlookAvailable, macosCalendar: macosCalendarAvailable } =
    useLocalCalendarSources()

  const {
    connectingProvider,
    error: connectError,
    errorKind: connectErrorKind,
    connect: handleConnect,
    cancel: cancelConnect
  } = useCalendarConnect({
    onConnected: (account) => {
      setConnected(true)
      if (supportsCalendarChoice(account.provider)) {
        setPickerAccount(account)
        setReconnected(true)
        setPickerExpanded(true)
      }
    }
  })
  const connecting = connectingProvider !== null

  useEffect(() => {
    window.electronAPI.invoke('calendar:get-accounts').then((accounts) => {
      if (accounts.length > 0) setConnected(true)
      const choosable = accounts.find((account) => supportsCalendarChoice(account.provider))
      if (choosable) setPickerAccount((current) => current ?? choosable)
    })
  }, [])

  return (
    <div className="text-center">
      <span className="inline-block px-2.5 py-1 bg-mist-light text-ink-muted rounded-md text-[11px] font-semibold uppercase tracking-wider mb-4">
        {t('ui.oPTIONAL')}
      </span>
      <div className="w-16 h-16 rounded-2xl bg-sage-light flex items-center justify-center text-[28px] mx-auto mb-5">
        📅
      </div>
      <h2 className="text-[20px] font-bold text-ink tracking-[-0.02em] mb-2">
        {t('ui.connectCalendar')}
      </h2>
      <p className="text-[14px] text-ink-muted leading-relaxed mb-7">
        {t('ui.connectYourCalendarToAutomaticallyNameRecordingsAfterMeetingsAndSuggestSpea')}
      </p>

      {connected ? (
        <>
          {pickerAccount && (
            <div className="max-w-[360px] mx-auto mb-6 text-left">
              {!pickerUnavailable && (
                <>
                  <h3 className="text-[13px] font-semibold text-ink mb-1">
                    {t('onboarding.chooseCalendarsTitle')}
                  </h3>
                  <p className="text-[12px] text-ink-muted mb-2">
                    {t('onboarding.chooseCalendarsHint')}
                  </p>
                </>
              )}
              <CalendarPicker
                account={pickerAccount}
                onReconnect={() => handleConnect(pickerAccount.provider)}
                expanded={pickerExpanded}
                onExpandedChange={setPickerExpanded}
                reconnected={reconnected}
                reconnecting={connecting}
                reconnectError={connectError}
                indent={false}
                onUnavailableChange={setPickerUnavailable}
              />
            </div>
          )}
          <button
            onClick={onNext}
            className="i18n-btn px-8 py-3 bg-sage text-on-brand rounded-[10px] text-[14px] font-semibold hover:opacity-90 transition-opacity"
          >
            {t('onboarding.continue')}
          </button>
        </>
      ) : (
        <>
          <div className="flex flex-col gap-2 items-center">
            {macosCalendarAvailable && (
              // First on a Mac: it needs no sign-in.
              <button
                onClick={() => handleConnect('macos-calendar')}
                disabled={connecting}
                className="i18n-btn flex items-center justify-center gap-2.5 px-8 py-3 bg-ink text-on-ink rounded-[10px] text-[14px] font-semibold hover:bg-ink-secondary transition-colors disabled:opacity-50 w-full max-w-72"
              >
                <CalendarProviderIcon provider="macos-calendar" size={18} />
                {connecting ? t('settings.connecting') : t('upcoming.connectMacosCalendar')}
              </button>
            )}
            <button
              onClick={() => handleConnect('google')}
              disabled={connecting}
              className="i18n-btn flex items-center justify-center gap-2.5 px-8 py-3 bg-ink text-on-ink rounded-[10px] text-[14px] font-semibold hover:bg-ink-secondary transition-colors disabled:opacity-50 w-full max-w-72"
            >
              <CalendarProviderIcon provider="google" size={18} />
              {connecting ? t('settings.connecting') : t('upcoming.connectGoogle')}
            </button>
            <button
              onClick={() => handleConnect('microsoft')}
              disabled={connecting}
              className="i18n-btn flex items-center justify-center gap-2.5 px-8 py-3 bg-ink text-on-ink rounded-[10px] text-[14px] font-semibold hover:bg-ink-secondary transition-colors disabled:opacity-50 w-full max-w-72"
            >
              <CalendarProviderIcon provider="microsoft" size={18} />
              {connecting ? t('settings.connecting') : t('upcoming.connectMicrosoft')}
            </button>
            {localOutlookAvailable && (
              <button
                onClick={() => handleConnect('local-outlook')}
                disabled={connecting}
                className="i18n-btn flex items-center justify-center gap-2.5 px-8 py-3 bg-ink text-on-ink rounded-[10px] text-[14px] font-semibold hover:bg-ink-secondary transition-colors disabled:opacity-50 w-full max-w-72"
              >
                <CalendarProviderIcon provider="local-outlook" size={18} />
                {connecting ? t('settings.connecting') : t('upcoming.connectLocalOutlook')}
              </button>
            )}
            {connecting && (
              <button
                onClick={cancelConnect}
                className="i18n-btn px-4 py-2 text-[13px] font-medium text-ink-muted hover:text-ink transition-colors"
              >
                {t('common.cancel')}
              </button>
            )}
          </div>
          {connectError && (
            <div
              role="alert"
              className="max-w-[320px] mx-auto mt-4 rounded-[12px] border border-border bg-mist-light/60 px-4 py-3 text-[13px] leading-relaxed text-ink-muted"
            >
              {connectError}
              {connectErrorKind === 'permission-denied' && (
                <div>
                  <OpenCalendarPrivacySettingsButton />
                </div>
              )}
            </div>
          )}
          <button
            onClick={onNext}
            className="block mx-auto mt-3 text-[13px] text-ink-faint hover:text-ink-muted transition-colors"
          >
            {t('onboarding.skipForNow')}
          </button>
        </>
      )}
    </div>
  )
}
