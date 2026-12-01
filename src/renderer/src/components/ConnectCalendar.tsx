import { useEffect, useState } from 'react'
import { useT } from '../services/i18n'
import type { LocalOutlookAvailability } from '../../../shared/types'

export const CALENDAR_CONNECT_BUTTON_CLASS =
  'i18n-btn inline-flex items-center gap-2 text-[12px] font-medium leading-snug text-on-ink bg-ink px-4 py-2 rounded-lg hover:bg-ink-secondary transition-colors disabled:opacity-50'

interface ConnectCalendarProps {
  isConnecting: boolean
  connectingProvider: 'google' | 'microsoft' | 'local-outlook' | null
  error?: string | null
  onConnect: (provider: 'google' | 'microsoft' | 'local-outlook') => void
}

export function ConnectCalendar({
  isConnecting,
  connectingProvider,
  error,
  onConnect
}: ConnectCalendarProps) {
  const t = useT()
  const [localOutlookAvailability, setLocalOutlookAvailability] =
    useState<LocalOutlookAvailability | null>(null)

  useEffect(() => {
    let cancelled = false
    window.electronAPI
      .invoke('calendar:get-local-outlook-availability')
      .then((availability) => {
        if (cancelled || availability == null) return
        setLocalOutlookAvailability(availability)
      })
      .catch(() => {
        // Availability stays unknown; the button simply never appears.
      })
    return () => {
      cancelled = true
    }
  }, [])

  const showLocalOutlook =
    localOutlookAvailability !== null &&
    localOutlookAvailability.platform === 'win32' &&
    localOutlookAvailability.outlookInstalled

  return (
    <div className="flex-1 flex items-center justify-center p-6 min-w-0">
      <div className="text-center min-w-0 max-w-full">
        <p className="text-ink-muted text-[13px] mb-4 text-pretty [overflow-wrap:anywhere]">
          {t('upcoming.connectPrompt')}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 min-w-0">
          <button
            onClick={() => onConnect('google')}
            disabled={isConnecting}
            className={CALENDAR_CONNECT_BUTTON_CLASS}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" className="shrink-0">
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
            {connectingProvider === 'google' ? t('settings.connecting') : t('upcoming.connectGoogle')}
          </button>
          <button
            onClick={() => onConnect('microsoft')}
            disabled={isConnecting}
            className={CALENDAR_CONNECT_BUTTON_CLASS}
          >
            <svg width="14" height="14" viewBox="0 0 23 23" fill="none" className="shrink-0">
              <rect x="1" y="1" width="10" height="10" fill="#F25022" />
              <rect x="12" y="1" width="10" height="10" fill="#7FBA00" />
              <rect x="1" y="12" width="10" height="10" fill="#00A4EF" />
              <rect x="12" y="12" width="10" height="10" fill="#FFB900" />
            </svg>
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
              <svg width="14" height="14" viewBox="0 0 23 23" fill="none" className="shrink-0">
                <rect x="1" y="1" width="10" height="10" fill="#F25022" />
                <rect x="12" y="1" width="10" height="10" fill="#7FBA00" />
                <rect x="1" y="12" width="10" height="10" fill="#00A4EF" />
                <rect x="12" y="12" width="10" height="10" fill="#FFB900" />
              </svg>
              {connectingProvider === 'local-outlook'
                ? t('settings.connecting')
                : t('upcoming.connectLocalOutlook')}
            </button>
          )}
        </div>
        {error && (
          <div
            role="alert"
            className="w-full max-w-[min(18.75rem,100%)] mt-4 rounded-[12px] border border-border bg-mist-light/60 px-4 py-3 text-[13px] leading-relaxed text-ink-muted text-pretty [overflow-wrap:anywhere]"
          >
            {error}
          </div>
        )}
      </div>
    </div>
  )
}
