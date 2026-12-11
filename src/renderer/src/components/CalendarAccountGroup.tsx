import { useEffect, useState } from 'react'
import type { MessageKey } from '../../../shared/i18n'
import type { CalendarAccount, CalendarChoiceList } from '../../../shared/types'
import { useI18n } from '../services/i18n'
import { supportsCalendarChoice } from '../services/calendar-provider-labels'
import { calendarMarkerColor, describeCalendarAccount } from '../services/calendar-account-display'
import { CalendarProviderIcon } from './CalendarProviderIcon'
import { OpenCalendarPrivacySettingsButton } from './OpenCalendarPrivacySettingsButton'
import { Alert } from './ui/Alert'
import { SECONDARY_BUTTON } from './ui/buttons'

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string

/** Colour dots and the names of the first two chosen calendars, then "+n". */
function summarize(
  list: CalendarChoiceList,
  language: string,
  t: Translate
): { colors: string[]; text: string } | null {
  if (list.status !== 'ok') return null
  const chosen = list.selectedIds
    .map((id) => list.calendars.find((calendar) => calendar.id === id))
    .filter((calendar) => calendar !== undefined)
  if (chosen.length === 0) return { colors: [], text: t('settings.calendarsNone') }
  const names: string[] = chosen.slice(0, 2).map((calendar) => calendar.title)
  if (chosen.length > 2) names.push(t('settings.calendarsMore', { count: chosen.length - 2 }))
  let text: string
  try {
    text = new Intl.ListFormat(language, { style: 'short', type: 'unit' }).format(names)
  } catch {
    text = names.join(', ')
  }
  return { colors: chosen.slice(0, 3).map((calendar) => calendarMarkerColor(calendar.color)), text }
}

type SummaryLoad =
  | { phase: 'loading' }
  | { phase: 'failed' }
  | { phase: 'loaded'; list: CalendarChoiceList }

function Chevron() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="shrink-0 text-ink-faint rtl:rotate-180"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  )
}

interface CalendarAccountGroupProps {
  account: CalendarAccount
  /** Sync problem text for this account (already translated), if any. */
  syncIssueMessage: string | null
  /** Google's main calendar can't be found. */
  primaryMissing: boolean
  /** True once this account was (re)connected in this session. */
  reconnected: boolean
  /** Changes whenever the sheet closed, so the summary re-reads the saved choice. */
  refreshKey: number
  onDisconnect: () => void
  onOpenSheet: () => void
}

/** One inset group per account: header with Disconnect, notices as alerts, and the "Calendars AutoDoc uses" row. */
export function CalendarAccountGroup({
  account,
  syncIssueMessage,
  primaryMissing,
  reconnected,
  refreshKey,
  onDisconnect,
  onOpenSheet
}: CalendarAccountGroupProps) {
  const { t, language } = useI18n()
  const [load, setLoad] = useState<SummaryLoad>({ phase: 'loading' })
  const supported = supportsCalendarChoice(account.provider)

  useEffect(() => {
    if (!supported) return
    let cancelled = false
    window.electronAPI.invoke('calendar:list-calendars', account.id).then(
      (list) => {
        if (!cancelled) setLoad(list ? { phase: 'loaded', list } : { phase: 'failed' })
      },
      () => {
        if (!cancelled) setLoad({ phase: 'failed' })
      }
    )
    return () => {
      cancelled = true
    }
  }, [supported, account.id, account.syncIssue, refreshKey])

  const { title, detail } = describeCalendarAccount(account, t)
  const list = load.phase === 'loaded' ? load.list : null
  // No choices to offer for this account: say so instead of showing a row that opens nothing.
  const unavailable =
    list !== null &&
    list.status !== 'ok' &&
    (list.status === 'needs-reconnect'
      ? reconnected
      : !(list.status === 'permission-denied' && account.provider === 'macos-calendar'))
  const summary = list ? summarize(list, language, t) : null
  const showRow = supported && !unavailable
  const hasAlerts = syncIssueMessage !== null || primaryMissing || unavailable

  return (
    <section
      data-testid="calendar-account"
      className="overflow-hidden rounded-xl border border-border-subtle bg-bg-accent"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <CalendarProviderIcon provider={account.provider} size={16} />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium text-ink [overflow-wrap:anywhere]">
            {title}
          </span>
          {detail && <span className="block text-[11.5px] text-ink-muted">{detail}</span>}
        </span>
        <button type="button" onClick={onDisconnect} className={SECONDARY_BUTTON}>
          {t('settings.disconnect')}
        </button>
      </div>
      {hasAlerts && (
        <div className="flex flex-col gap-2 border-t border-border-subtle p-2.5">
          {syncIssueMessage && (
            <Alert
              tone="warn"
              title={syncIssueMessage}
              action={
                account.provider === 'macos-calendar' &&
                account.syncIssue === 'reconnect-required' ? (
                  <OpenCalendarPrivacySettingsButton className={SECONDARY_BUTTON} />
                ) : undefined
              }
            />
          )}
          {primaryMissing && (
            <div data-testid="calendar-primary-missing">
              <Alert
                tone="warn"
                title={t('settings.alertPrimaryMissingTitle')}
                body={t('settings.alertPrimaryMissingBody')}
              />
            </div>
          )}
          {unavailable && (
            <Alert
              role="status"
              tone="info"
              title={t('settings.alertListUnavailableTitle')}
              body={t('settings.alertListUnavailableBody')}
            />
          )}
        </div>
      )}
      {showRow && (
        <button
          type="button"
          data-calendar-row={account.id}
          aria-haspopup="dialog"
          onClick={onOpenSheet}
          className="flex w-full min-w-0 items-center gap-3 border-t border-border-subtle px-4 py-3 text-left transition-colors hover:bg-bg-card focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sage"
        >
          <span className="shrink-0 text-[12.5px] font-medium text-ink">
            {t('settings.calendarsInUse')}
          </span>
          <span className="flex min-w-0 flex-1 items-center justify-end gap-2">
            {summary && summary.colors.length > 0 && (
              <span aria-hidden="true" className="flex shrink-0 items-center">
                {summary.colors.map((color, index) => (
                  <span
                    key={index}
                    className={`size-2 rounded-full ${index > 0 ? '-ml-0.5' : ''}`}
                    style={{ backgroundColor: color }}
                  />
                ))}
              </span>
            )}
            {summary && (
              <span className="min-w-0 truncate text-[12px] text-ink-muted" title={summary.text}>
                {summary.text}
              </span>
            )}
          </span>
          <Chevron />
        </button>
      )}
    </section>
  )
}
