import { useT } from '../services/i18n'

const BUTTON_CLASS =
  'i18n-btn mt-2 text-[12px] font-medium leading-snug text-ink-muted bg-bg-accent px-3 py-1.5 rounded-lg border border-border-subtle hover:border-ink-muted transition-colors'

/** Opens the macOS Calendars privacy pane (macOS Calendar (local) only; the main process refuses it elsewhere). */
export function OpenCalendarPrivacySettingsButton({ className }: { className?: string }) {
  const t = useT()
  return (
    <button
      type="button"
      onClick={() => {
        void window.electronAPI.invoke('permissions:open-settings', 'calendars').catch((err) => {
          console.error('Failed to open the Calendars privacy settings:', err)
        })
      }}
      className={className ?? BUTTON_CLASS}
    >
      {t('settings.openPrivacySettings')}
    </button>
  )
}
