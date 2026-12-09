import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { CalendarAccount, CalendarChoice, CalendarChoiceList } from '../../../shared/types'
import { MAX_SELECTED_CALENDARS } from '../../../shared/calendar-limits'
import { useT } from '../services/i18n'
import { supportsCalendarChoice } from '../services/calendar-provider-labels'
import { OpenCalendarPrivacySettingsButton } from './OpenCalendarPrivacySettingsButton'

/** How long toggles settle before the full selection is saved. */
const CALENDAR_SAVE_DEBOUNCE_MS = 600

const SECONDARY_BUTTON_CLASS =
  'i18n-btn text-[12px] font-medium leading-snug text-ink-muted bg-bg-accent px-3 py-1.5 rounded-lg border border-border-subtle hover:border-ink-muted transition-colors'

interface CalendarPickerProps {
  account: CalendarAccount
  /** Starts the provider's connect flow again; the caller owns it so `onConnected` runs once. */
  onReconnect: () => void
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  /** True once this account was (re)connected in this session; a still-missing scope then can't be fixed by reconnecting. */
  reconnected?: boolean
  /** A connect flow is running; the Reconnect button waits for it. */
  reconnecting?: boolean
  /** Why the last connect attempt failed, shown next to the Reconnect button. */
  reconnectError?: string | null
  /** Indent under an account row (Settings); onboarding turns it off. */
  indent?: boolean
  /** Reports whether the picker is showing the "can't see your calendar list" line instead of choices. */
  onUnavailableChange?: (unavailable: boolean) => void
  /** Reports whether the list is loaded and offers choices; false once it is known to be unusable. */
  onChoosableChange?: (choosable: boolean) => void
}

type LoadState =
  | { phase: 'idle' }
  | { phase: 'failed' }
  | { phase: 'loaded'; list: CalendarChoiceList }

function groupBySource(
  calendars: CalendarChoice[]
): { title: string | null; items: CalendarChoice[] }[] {
  const groups: { title: string | null; items: CalendarChoice[] }[] = []
  for (const calendar of calendars) {
    const group = groups.find((g) => g.title === calendar.sourceTitle)
    if (group) group.items.push(calendar)
    else groups.push({ title: calendar.sourceTitle, items: [calendar] })
  }
  return groups
}

export function CalendarPicker({
  account,
  onReconnect,
  expanded,
  onExpandedChange,
  reconnected = false,
  reconnecting = false,
  reconnectError = null,
  indent = true,
  onUnavailableChange,
  onChoosableChange
}: CalendarPickerProps) {
  const t = useT()
  const panelId = useId()
  const [load, setLoad] = useState<LoadState>({ phase: 'idle' })
  const [selected, setSelected] = useState<string[]>([])
  const [saveFailed, setSaveFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const disclosureRef = useRef<HTMLButtonElement>(null)
  const focusAfterLoadRef = useRef(false)
  const inFlightRef = useRef(0)
  const savedRef = useRef<string[]>([])
  const pendingRef = useRef<string[] | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveSeqRef = useRef(0)
  const savedSeqRef = useRef(0)
  const accountIdRef = useRef(account.id)
  useEffect(() => {
    accountIdRef.current = account.id
  }, [account.id])
  const supported = supportsCalendarChoice(account.provider)

  const save = useCallback(async (ids: string[], accountId: string, notify: boolean) => {
    const seq = ++saveSeqRef.current
    inFlightRef.current += 1
    try {
      await window.electronAPI.invoke('calendar:set-selected-calendars', accountId, ids)
      // Saves can finish out of order: the newest success decides what counts as saved.
      if (seq > savedSeqRef.current) {
        savedSeqRef.current = seq
        savedRef.current = ids
      }
    } catch (err) {
      console.error('Failed to save calendar choice:', err)
      if (notify && seq === saveSeqRef.current && pendingRef.current === null) {
        setSelected(savedRef.current)
        setSaveFailed(true)
      }
    } finally {
      inFlightRef.current -= 1
    }
  }, [])

  useEffect(() => {
    if (!supported || !expanded) return
    let cancelled = false
    window.electronAPI.invoke('calendar:list-calendars', account.id).then(
      (list) => {
        if (cancelled) return
        if (!list) {
          setLoad({ phase: 'failed' })
          return
        }
        // A toggle still waiting to be saved (or being saved) is newer than this reply.
        if (list.status === 'ok' && pendingRef.current === null && inFlightRef.current === 0) {
          savedRef.current = list.selectedIds
          setSelected(list.selectedIds)
        }
        setLoad({ phase: 'loaded', list })
        if (focusAfterLoadRef.current) {
          focusAfterLoadRef.current = false
          disclosureRef.current?.focus()
        }
      },
      (err) => {
        if (cancelled) return
        console.error('Failed to list calendars:', err)
        setLoad({ phase: 'failed' })
      }
    )
    return () => {
      cancelled = true
      // Never show a list from an earlier expand or another account id.
      setLoad({ phase: 'idle' })
    }
  }, [supported, expanded, account.id, retry, account.syncIssue])

  // Leaving with a toggle still waiting must not lose it.
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      const ids = pendingRef.current
      if (ids) {
        pendingRef.current = null
        void save(ids, accountIdRef.current, false)
      }
    },
    [save]
  )

  const list = load.phase === 'loaded' ? load.list : null
  const unavailable =
    list !== null && list.status !== 'ok' && (list.status !== 'needs-reconnect' || reconnected)
  useEffect(() => {
    onUnavailableChange?.(unavailable)
  }, [unavailable, onUnavailableChange])
  const choosable = list === null || list.status === 'ok'
  useEffect(() => {
    onChoosableChange?.(choosable)
  }, [choosable, onChoosableChange])

  if (!supported) return null

  const toggle = (id: string, checked: boolean): void => {
    const next = checked ? [...selected, id] : selected.filter((value) => value !== id)
    setSelected(next)
    setSaveFailed(false)
    pendingRef.current = next
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      const ids = pendingRef.current
      pendingRef.current = null
      if (ids) void save(ids, account.id, true)
    }, CALENDAR_SAVE_DEBOUNCE_MS)
  }

  // macOS Calendar: every saved calendar is gone, so nothing is read until one is chosen again.
  // Ticking one clears the notice; a failed save puts the empty choice (and the notice) back.
  const showChoiceGone =
    list?.status === 'ok' && list.savedChoiceGone === true && selected.length === 0
  const atLimit = selected.length >= MAX_SELECTED_CALENDARS
  const keepOneId = `${panelId}-keep-one`
  const limitId = `${panelId}-limit`
  const handleReconnect = (): void => {
    // The button disappears once the list reloads; hand focus to the disclosure button.
    focusAfterLoadRef.current = true
    onReconnect()
  }

  return (
    <div className={`flex flex-col gap-1${indent ? ' ml-[26px]' : ''}`}>
      <button
        ref={disclosureRef}
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => onExpandedChange(!expanded)}
        className="i18n-btn self-start text-[12px] font-medium text-ink-muted underline-offset-2 hover:text-ink hover:underline"
      >
        {t('settings.chooseCalendars')}
      </button>
      {expanded && (
        <div id={panelId} className="flex flex-col gap-2">
          {/* One live region for the loading line and the notice. It is mounted before the list
              arrives, so the notice is announced when it appears. The negative margin cancels
              the gap an empty region would add. */}
          <div
            role="status"
            className={load.phase === 'idle' || showChoiceGone ? undefined : '-mb-2'}
          >
            {load.phase === 'idle' && (
              <p className="text-[12px] text-ink-muted">{t('settings.calendarsLoading')}</p>
            )}
            {showChoiceGone && (
              <p className="text-[12px] text-ink-muted text-pretty">
                {t('settings.calendarsChoiceGone')}
              </p>
            )}
          </div>
          {load.phase === 'failed' && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="min-w-0 flex-1 text-[11px] text-clay-dark text-pretty">
                {t('settings.calendarsLoadFailed')}
              </p>
              <button
                type="button"
                onClick={() => setRetry((count) => count + 1)}
                className={SECONDARY_BUTTON_CLASS}
              >
                {t('settings.calendarsRetry')}
              </button>
            </div>
          )}
          {list?.status === 'permission-denied' && account.provider === 'macos-calendar' && (
            <div className="flex flex-col items-start gap-1">
              <p role="alert" className="text-[12px] text-ink-muted text-pretty">
                {t('settings.calendarsPermissionDenied')}
              </p>
              <OpenCalendarPrivacySettingsButton
                className={`${SECONDARY_BUTTON_CLASS} self-start`}
              />
            </div>
          )}
          {list &&
            list.status !== 'ok' &&
            list.status !== 'needs-reconnect' &&
            !(list.status === 'permission-denied' && account.provider === 'macos-calendar') && (
              <p className="text-[12px] text-ink-muted text-pretty">
                {t('settings.calendarsListUnavailable')}
              </p>
            )}
          {list?.status === 'needs-reconnect' &&
            (reconnected ? (
              <p className="text-[12px] text-ink-muted text-pretty">
                {t('settings.calendarsListUnavailable')}
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-[12px] text-ink-muted text-pretty">
                  {t('settings.calendarsReconnectGoogle')}
                </p>
                <button
                  type="button"
                  onClick={handleReconnect}
                  disabled={reconnecting}
                  className={`${SECONDARY_BUTTON_CLASS} disabled:opacity-50`}
                >
                  {reconnecting ? t('settings.connecting') : t('settings.reconnect')}
                </button>
                {reconnectError && (
                  <p role="alert" className="basis-full text-[11px] text-clay-dark text-pretty">
                    {reconnectError}
                  </p>
                )}
              </div>
            ))}
          {list?.status === 'ok' &&
            groupBySource(list.calendars).map((group) => (
              <fieldset key={group.title ?? ''} className="flex flex-col gap-1 border-0 p-0 m-0">
                <legend className="text-[11px] font-semibold text-ink-faint mb-1">
                  {group.title || account.email || t('settings.macosCalendarAccount')}
                </legend>
                {group.items.map((calendar) => {
                  const checked = selected.includes(calendar.id)
                  const isLast = checked && selected.length === 1
                  const blockedByLimit = !checked && atLimit
                  const describedBy = isLast ? keepOneId : blockedByLimit ? limitId : undefined
                  return (
                    <label
                      key={calendar.id}
                      className="flex items-center gap-2 text-[12px] text-ink-muted"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={isLast || blockedByLimit}
                        aria-describedby={describedBy}
                        onChange={(event) => toggle(calendar.id, event.target.checked)}
                      />
                      <span
                        aria-hidden="true"
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-ink-faint"
                        style={calendar.color ? { backgroundColor: calendar.color } : undefined}
                      />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{calendar.title}</span>
                      {calendar.kind === 'primary' && (
                        <span className="text-[11px] text-ink-faint">
                          {t('settings.calendarMain')}
                        </span>
                      )}
                    </label>
                  )
                })}
              </fieldset>
            ))}
          {list?.status === 'ok' && selected.length === 1 && (
            <p id={keepOneId} className="text-[11px] text-ink-faint text-pretty">
              {t('settings.calendarsKeepOne')}
            </p>
          )}
          {list?.status === 'ok' && atLimit && (
            <p id={limitId} className="text-[11px] text-ink-faint text-pretty">
              {t('settings.calendarsLimit', { count: MAX_SELECTED_CALENDARS })}
            </p>
          )}
          {saveFailed && (
            <p role="alert" className="text-[11px] text-clay-dark text-pretty">
              {t('settings.calendarsSaveFailed')}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
