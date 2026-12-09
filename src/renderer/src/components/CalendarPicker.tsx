import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { CalendarAccount, CalendarChoice, CalendarChoiceList } from '../../../shared/types'
import { MAX_SELECTED_CALENDARS } from '../../../shared/calendar-limits'
import { useT } from '../services/i18n'

/** How long toggles settle before the full selection is saved. */
const CALENDAR_SAVE_DEBOUNCE_MS = 600

interface CalendarPickerProps {
  account: CalendarAccount
  /** Starts the provider's connect flow again; the caller owns it so `onConnected` runs once. */
  onReconnect: () => void
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  /** True once this account was (re)connected in this session; a still-missing scope then can't be fixed by reconnecting. */
  reconnected?: boolean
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
  reconnected = false
}: CalendarPickerProps) {
  const t = useT()
  const panelId = useId()
  const [load, setLoad] = useState<LoadState>({ phase: 'idle' })
  const [selected, setSelected] = useState<string[]>([])
  const [saveFailed, setSaveFailed] = useState(false)
  const savedRef = useRef<string[]>([])
  const pendingRef = useRef<string[] | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveSeqRef = useRef(0)
  const accountIdRef = useRef(account.id)
  useEffect(() => {
    accountIdRef.current = account.id
  }, [account.id])
  const supported = account.provider === 'google'

  const save = useCallback(async (ids: string[], accountId: string, notify: boolean) => {
    const seq = ++saveSeqRef.current
    try {
      await window.electronAPI.invoke('calendar:set-selected-calendars', accountId, ids)
      savedRef.current = ids
    } catch (err) {
      console.error('Failed to save calendar choice:', err)
      // A newer toggle will send the full set again; only roll back when nothing newer is queued.
      if (notify && seq === saveSeqRef.current && pendingRef.current === null) {
        setSelected(savedRef.current)
        setSaveFailed(true)
      }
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
        if (list.status === 'ok') {
          savedRef.current = list.selectedIds
          setSelected(list.selectedIds)
        }
        setLoad({ phase: 'loaded', list })
      },
      (err) => {
        if (cancelled) return
        console.error('Failed to list calendars:', err)
        setLoad({ phase: 'failed' })
      }
    )
    return () => {
      cancelled = true
    }
  }, [supported, expanded, account.id])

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

  const atLimit = selected.length >= MAX_SELECTED_CALENDARS
  const list = load.phase === 'loaded' ? load.list : null

  return (
    <div className="ml-[26px] flex flex-col gap-1">
      <button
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
          {load.phase === 'idle' && (
            <p className="text-[12px] text-ink-muted">{t('settings.calendarsLoading')}</p>
          )}
          {load.phase === 'failed' && (
            <p role="alert" className="text-[11px] text-clay-dark text-pretty">
              {t('settings.calendarsLoadFailed')}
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
                  onClick={onReconnect}
                  className="i18n-btn text-[12px] font-medium leading-snug text-ink-muted bg-bg-accent px-3 py-1.5 rounded-lg border border-border-subtle hover:border-ink-muted transition-colors"
                >
                  {t('settings.reconnect')}
                </button>
              </div>
            ))}
          {list?.status === 'ok' &&
            groupBySource(list.calendars).map((group) => (
              <fieldset key={group.title ?? ''} className="flex flex-col gap-1 border-0 p-0 m-0">
                <legend className="text-[11px] font-semibold text-ink-faint mb-1">
                  {group.title ?? account.email}
                </legend>
                {group.items.map((calendar) => {
                  const checked = selected.includes(calendar.id)
                  const isLast = checked && selected.length === 1
                  const blockedByLimit = !checked && atLimit
                  const title = isLast
                    ? t('settings.calendarsKeepOne')
                    : blockedByLimit
                      ? t('settings.calendarsLimit', { count: MAX_SELECTED_CALENDARS })
                      : undefined
                  return (
                    <label
                      key={calendar.id}
                      title={title}
                      className="flex items-center gap-2 text-[12px] text-ink-muted"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={isLast || blockedByLimit}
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
