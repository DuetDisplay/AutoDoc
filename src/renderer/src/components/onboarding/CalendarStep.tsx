import { useState, useEffect } from 'react'
import { useLocalOutlookAvailability } from '../../hooks/useLocalOutlookAvailability'
import { useCalendarConnect } from '../../hooks/useCalendarConnect'
import { useT } from '../../services/i18n'
import { OutlookClassicIcon } from '../OutlookClassicIcon'
import { CalendarPicker } from '../CalendarPicker'
import type { CalendarAccount } from '../../../../shared/types'

export function CalendarStep({ onNext }: { onNext: () => void }) {
  const t = useT()
  const [connected, setConnected] = useState(false)
  // The Google account just connected here (or already connected); the picker keeps its defaults unless changed.
  const [googleAccount, setGoogleAccount] = useState<CalendarAccount | null>(null)
  const [pickerExpanded, setPickerExpanded] = useState(true)
  const [reconnected, setReconnected] = useState(false)
  const [pickerUnavailable, setPickerUnavailable] = useState(false)
  const localOutlookAvailable = useLocalOutlookAvailability()

  const {
    connectingProvider,
    error: connectError,
    connect: handleConnect
  } = useCalendarConnect({
    onConnected: (account) => {
      setConnected(true)
      if (account.provider === 'google') {
        setGoogleAccount(account)
        setReconnected(true)
        setPickerExpanded(true)
      }
    }
  })
  const connecting = connectingProvider !== null

  useEffect(() => {
    window.electronAPI.invoke('calendar:get-accounts').then((accounts) => {
      if (accounts.length > 0) setConnected(true)
      const google = accounts.find((account) => account.provider === 'google')
      if (google) setGoogleAccount((current) => current ?? google)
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
          {googleAccount && (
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
                account={googleAccount}
                onReconnect={() => handleConnect('google')}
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
            <button
              onClick={() => handleConnect('google')}
              disabled={connecting}
              className="i18n-btn flex items-center justify-center gap-2.5 px-8 py-3 bg-ink text-on-ink rounded-[10px] text-[14px] font-semibold hover:bg-ink-secondary transition-colors disabled:opacity-50 w-full max-w-72"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                <path
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
                  fill="#4285F4"
                />
                <path
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  fill="#34A853"
                />
                <path
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18A10.96 10.96 0 0 0 1 12c0 1.77.42 3.45 1.18 4.93l3.66-2.84z"
                  fill="#FBBC05"
                />
                <path
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                  fill="#EA4335"
                />
              </svg>
              {connecting ? t('settings.connecting') : t('upcoming.connectGoogle')}
            </button>
            <button
              onClick={() => handleConnect('microsoft')}
              disabled={connecting}
              className="i18n-btn flex items-center justify-center gap-2.5 px-8 py-3 bg-ink text-on-ink rounded-[10px] text-[14px] font-semibold hover:bg-ink-secondary transition-colors disabled:opacity-50 w-full max-w-72"
            >
              <svg width="18" height="18" viewBox="0 0 23 23" fill="none">
                <rect x="1" y="1" width="10" height="10" fill="#F25022" />
                <rect x="12" y="1" width="10" height="10" fill="#7FBA00" />
                <rect x="1" y="12" width="10" height="10" fill="#00A4EF" />
                <rect x="12" y="12" width="10" height="10" fill="#FFB900" />
              </svg>
              {connecting ? t('settings.connecting') : t('upcoming.connectMicrosoft')}
            </button>
            {localOutlookAvailable && (
              <button
                onClick={() => handleConnect('local-outlook')}
                disabled={connecting}
                className="i18n-btn flex items-center justify-center gap-2.5 px-8 py-3 bg-ink text-on-ink rounded-[10px] text-[14px] font-semibold hover:bg-ink-secondary transition-colors disabled:opacity-50 w-full max-w-72"
              >
                <OutlookClassicIcon size={18} />
                {connecting ? t('settings.connecting') : t('upcoming.connectLocalOutlook')}
              </button>
            )}
          </div>
          {connectError && (
            <div
              role="alert"
              className="max-w-[320px] mx-auto mt-4 rounded-[12px] border border-border bg-mist-light/60 px-4 py-3 text-[13px] leading-relaxed text-ink-muted"
            >
              {connectError}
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
