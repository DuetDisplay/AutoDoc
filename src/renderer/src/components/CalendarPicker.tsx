import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { CalendarAccount, CalendarChoice, CalendarChoiceList } from '../../../shared/types'
import { CALENDAR_COUNT_FROM, MAX_SELECTED_CALENDARS } from '../../../shared/calendar-limits'
import { useT } from '../services/i18n'
import { supportsCalendarChoice } from '../services/calendar-provider-labels'
import { calendarMarkerColor } from '../services/calendar-account-display'
import { OpenCalendarPrivacySettingsButton } from './OpenCalendarPrivacySettingsButton'
import type { ConnectErrorKind } from '../lib/calendar-connect-errors'
import { ConnectErrorAlert } from './ConnectErrorAlert'
import { Alert, LockIcon } from './ui/Alert'
import { SECONDARY_BUTTON } from './ui/buttons'
import { Spinner } from './ui/Spinner'

/** How long toggles settle before the full selection is saved. */
const CALENDAR_SAVE_DEBOUNCE_MS = 600
/** The search field only helps once a list is long. */
const SEARCH_MIN_CALENDARS = 8
/** How long the "one calendar has to stay on" bubble stays, and how much of it is the fade-out. */
const KEEP_ONE_HINT_MS = 2000
const KEEP_ONE_HINT_FADE_MS = 300

interface CalendarPickerProps {
  account: CalendarAccount
  /** Starts the provider's connect flow again; the caller owns it so `onConnected` runs once. */
  onReconnect: () => void
  /** True once this account was (re)connected in this session; a still-missing scope then can't be fixed by reconnecting. */
  reconnected?: boolean
  /** A connect flow is running; the Reconnect button waits for it. */
  reconnecting?: boolean
  /** Stops the connect flow that is running (shown as Cancel next to the waiting Reconnect button). */
  onCancelReconnect?: () => void
  /** Why the last reconnect failed (`null` when it did not); shown as a compact alert with Try again. */
  reconnectErrorKind?: ConnectErrorKind | null
  /** Show the "n of 25 shown" counter (the limit message always shows once reached). */
  showCount?: boolean
  /** Reports whether the picker is showing the "can't see your calendar list" notice instead of choices. */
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

/** Case- and accent-insensitive form used to match the search field. */
function foldForSearch(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase()
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i

/** A dark or white tick, whichever reads on the marker's fill. */
function tickColor(color: string): string {
  if (!HEX_COLOR.test(color)) return 'var(--color-bg-card)'
  const channel = (offset: number): number => parseInt(color.slice(offset, offset + 2), 16) / 255
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
  return luminance > 0.55 ? '#1c1c18' : '#ffffff'
}

function SearchIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

/** The calendars of one account as rows with a round colour marker; used in the sheet and inline in onboarding. */
export function CalendarPicker({
  account,
  onReconnect,
  reconnected = false,
  reconnecting = false,
  onCancelReconnect,
  reconnectErrorKind = null,
  showCount = true,
  onUnavailableChange,
  onChoosableChange
}: CalendarPickerProps) {
  const t = useT()
  const panelId = useId()
  const [load, setLoad] = useState<LoadState>({ phase: 'idle' })
  const [selected, setSelected] = useState<string[]>([])
  const [failedSave, setFailedSave] = useState<string[] | null>(null)
  const [retry, setRetry] = useState(0)
  const [query, setQuery] = useState('')
  const [keepOneFor, setKeepOneFor] = useState<{ id: string; fading: boolean } | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const focusAfterLoadRef = useRef(false)
  const inFlightRef = useRef(0)
  const savedRef = useRef<string[]>([])
  const pendingRef = useRef<string[] | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hintTimersRef = useRef<ReturnType<typeof setTimeout>[]>([])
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
        setFailedSave(ids)
      }
    } finally {
      inFlightRef.current -= 1
    }
  }, [])

  useEffect(() => {
    if (!supported) return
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
          // The Reconnect button is gone; hand focus to the first choice.
          requestAnimationFrame(() =>
            panelRef.current?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus()
          )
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
      // Never show a list from an earlier load or another account id.
      setLoad({ phase: 'idle' })
    }
  }, [supported, account.id, retry, account.syncIssue])

  // Leaving (the sheet's Done, Esc, or a page change) with a toggle still waiting must not lose it.
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      for (const timer of hintTimersRef.current) clearTimeout(timer)
      const ids = pendingRef.current
      if (ids) {
        pendingRef.current = null
        void save(ids, accountIdRef.current, false)
      }
    },
    [save]
  )

  // A reconnect that ended without connecting (cancelled or failed) has nothing to focus afterwards.
  const wasReconnecting = useRef(false)
  useEffect(() => {
    if (wasReconnecting.current && !reconnecting && !reconnected) focusAfterLoadRef.current = false
    wasReconnecting.current = reconnecting
  }, [reconnecting, reconnected])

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
    setFailedSave(null)
    pendingRef.current = next
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      const ids = pendingRef.current
      pendingRef.current = null
      if (ids) void save(ids, account.id, true)
    }, CALENDAR_SAVE_DEBOUNCE_MS)
  }

  /** The last ticked row stays on: say so next to it, with a short shake unless motion is reduced. */
  const explainKeepOne = (id: string, row: HTMLElement | null): void => {
    for (const timer of hintTimersRef.current) clearTimeout(timer)
    setKeepOneFor({ id, fading: false })
    hintTimersRef.current = [
      setTimeout(
        () => setKeepOneFor((current) => (current ? { ...current, fading: true } : current)),
        KEEP_ONE_HINT_MS - KEEP_ONE_HINT_FADE_MS
      ),
      setTimeout(() => setKeepOneFor(null), KEEP_ONE_HINT_MS)
    ]
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    if (!reduceMotion && row && typeof row.animate === 'function') {
      row.animate(
        [
          { transform: 'translateX(0)' },
          { transform: 'translateX(-4px)' },
          { transform: 'translateX(4px)' },
          { transform: 'translateX(-3px)' },
          { transform: 'translateX(0)' }
        ],
        { duration: 280, easing: 'ease-in-out' }
      )
    }
  }

  // macOS Calendar: every saved calendar is gone, so nothing is read until one is chosen again.
  // Ticking one clears the notice; a failed save puts the empty choice (and the notice) back.
  const showChoiceGone =
    list?.status === 'ok' && list.savedChoiceGone === true && selected.length === 0
  const atLimit = selected.length >= MAX_SELECTED_CALENDARS
  const limitId = `${panelId}-limit`
  const keepOneId = `${panelId}-keep-one`
  const handleReconnect = (): void => {
    focusAfterLoadRef.current = true
    onReconnect()
  }
  const retryButton = (onClick: () => void) => (
    <button type="button" onClick={onClick} className={SECONDARY_BUTTON}>
      {t('common.tryAgain')}
    </button>
  )

  const okList = list?.status === 'ok' ? list : null
  const showSearch = okList !== null && okList.calendars.length > SEARCH_MIN_CALENDARS
  const needle = foldForSearch(query.trim())
  const visible =
    okList === null
      ? []
      : needle
        ? okList.calendars.filter((calendar) => foldForSearch(calendar.title).includes(needle))
        : okList.calendars
  const groups = groupBySource(visible)

  return (
    <div ref={panelRef} className="flex flex-col gap-3">
      {/* One live region for the loading line and the notice. It is mounted before the list
          arrives, so the notice is announced when it appears. */}
      <div role="status" className={load.phase === 'idle' || showChoiceGone ? undefined : '-mb-3'}>
        {load.phase === 'idle' && (
          <p className="flex items-center gap-2 text-[12px] text-ink-muted">
            <Spinner />
            {t('settings.calendarsLoading')}
          </p>
        )}
        {showChoiceGone && (
          <Alert
            role="status"
            tone="warn"
            title={t('settings.alertChoiceGoneTitle')}
            body={t('settings.alertChoiceGoneBody')}
          />
        )}
      </div>
      {load.phase === 'failed' && (
        <Alert
          tone="warn"
          title={t('settings.alertLoadFailedTitle')}
          action={retryButton(() => setRetry((count) => count + 1))}
        />
      )}
      {list?.status === 'permission-denied' && account.provider === 'macos-calendar' && (
        <Alert
          tone="warn"
          icon={<LockIcon />}
          title={t('settings.alertNoCalendarAccessTitle')}
          body={t('settings.alertNoCalendarAccessBody')}
          action={<OpenCalendarPrivacySettingsButton className={SECONDARY_BUTTON} />}
        />
      )}
      {list &&
        list.status !== 'ok' &&
        list.status !== 'needs-reconnect' &&
        !(list.status === 'permission-denied' && account.provider === 'macos-calendar') && (
          <Alert
            role="status"
            tone="info"
            title={t('settings.alertListUnavailableTitle')}
            body={t('settings.alertListUnavailableBody')}
          />
        )}
      {list?.status === 'needs-reconnect' &&
        (reconnected ? (
          <Alert
            role="status"
            tone="info"
            title={t('settings.alertListUnavailableTitle')}
            body={t('settings.alertListUnavailableBody')}
          />
        ) : (
          <>
            <Alert
              tone="warn"
              icon={<LockIcon />}
              title={t('settings.alertReconnectGoogleTitle')}
              body={t('settings.alertReconnectGoogleBody')}
              action={
                <span className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleReconnect}
                    disabled={reconnecting}
                    className={SECONDARY_BUTTON}
                  >
                    {reconnecting ? t('settings.connecting') : t('settings.reconnect')}
                  </button>
                  {reconnecting && onCancelReconnect && (
                    <button type="button" onClick={onCancelReconnect} className={SECONDARY_BUTTON}>
                      {t('common.cancel')}
                    </button>
                  )}
                </span>
              }
            />
            {reconnectErrorKind && (
              <ConnectErrorAlert
                provider={account.provider}
                kind={reconnectErrorKind}
                isConnecting={reconnecting}
                onTryAgain={handleReconnect}
              />
            )}
          </>
        ))}
      {showSearch && (
        <label className="flex h-9 items-center gap-2 rounded-[10px] border border-border-subtle bg-bg-accent px-3 text-ink-muted focus-within:border-sage">
          <SearchIcon />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Esc first clears the query; with nothing typed it closes the sheet as usual.
              if (event.key === 'Escape' && query !== '') {
                event.preventDefault()
                event.stopPropagation()
                setQuery('')
              }
            }}
            placeholder={t('settings.calendarsSearch')}
            aria-label={t('settings.calendarsSearch')}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-faint"
          />
        </label>
      )}
      {okList && visible.length === 0 && (
        <p className="px-1 text-[12px] text-ink-muted text-pretty [overflow-wrap:anywhere]">
          {needle
            ? t('settings.calendarsNoMatch', { query: query.trim() })
            : t('settings.calendarsNone')}
        </p>
      )}
      <div
        data-testid="calendar-list"
        className={`flex flex-col gap-3 ${showCount ? 'max-h-[min(52vh,440px)] overflow-y-auto' : ''}`}
      >
        {groups.map((group) => (
          <fieldset key={group.title ?? ''} className="m-0 min-w-0 border-0 p-0">
            <legend
              className={
                groups.length > 1
                  ? 'mb-1.5 px-1 text-[11px] font-semibold text-ink-faint'
                  : 'sr-only'
              }
            >
              {group.title || account.email || t('settings.macosCalendarAccount')}
            </legend>
            <div className="overflow-hidden rounded-xl border border-border-subtle bg-bg-accent">
              {group.items.map((calendar, index) => {
                const checked = selected.includes(calendar.id)
                const isLast = checked && selected.length === 1
                const blockedByLimit = !checked && atLimit
                const showHint = keepOneFor?.id === calendar.id
                const describedBy = showHint ? keepOneId : blockedByLimit ? limitId : undefined
                const color = calendarMarkerColor(calendar.color)
                return (
                  <div key={calendar.id} className="relative">
                    <label
                      className={`flex min-h-11 items-center gap-3 px-3.5 py-2 ${
                        index > 0 ? 'border-t border-border-subtle' : ''
                      } ${blockedByLimit ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'} has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-sage`}
                    >
                      <input
                        type="checkbox"
                        className="peer sr-only"
                        checked={checked}
                        disabled={blockedByLimit}
                        aria-describedby={describedBy}
                        onChange={(event) => {
                          if (isLast) {
                            explainKeepOne(calendar.id, event.target.closest('label'))
                            return
                          }
                          toggle(calendar.id, event.target.checked)
                        }}
                      />
                      <span
                        aria-hidden="true"
                        data-testid="calendar-marker"
                        data-checked={checked}
                        className="flex size-[18px] shrink-0 items-center justify-center rounded-full border-2"
                        style={{
                          borderColor: color,
                          boxShadow: '0 0 0 1px var(--color-border-strong)',
                          backgroundColor: checked ? color : undefined,
                          color: tickColor(color)
                        }}
                      >
                        {checked && (
                          <svg
                            width="10"
                            height="10"
                            viewBox="0 0 12 12"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="m2.5 6.4 2.4 2.4 4.6-5.2" />
                          </svg>
                        )}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate text-[13px] text-ink"
                        title={calendar.title}
                      >
                        {calendar.title}
                      </span>
                      {calendar.kind === 'primary' && (
                        <span className="shrink-0 rounded-full border border-border bg-bg-accent px-[7px] py-px text-[10.5px] text-ink-muted">
                          {t('settings.calendarMainTag')}
                        </span>
                      )}
                    </label>
                    {showHint && (
                      // Outside the label so it never narrows the title or joins the checkbox's name.
                      <span
                        id={keepOneId}
                        role="status"
                        className={`pointer-events-none absolute end-3 top-1/2 z-10 max-w-[60%] -translate-y-1/2 rounded-lg border border-border bg-bg-card px-2.5 py-1 text-[12px] leading-snug text-ink shadow-md transition-opacity motion-reduce:transition-none ${
                          keepOneFor?.fading ? 'opacity-0' : 'opacity-100'
                        }`}
                      >
                        {t('settings.calendarsKeepOneHint')}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          </fieldset>
        ))}
      </div>
      {okList && ((showCount && selected.length >= CALENDAR_COUNT_FROM) || atLimit) && (
        <p
          id={limitId}
          data-testid="calendar-count"
          className={`px-1 text-[11.5px] text-pretty ${atLimit ? 'text-clay-dark' : 'text-ink-faint'}`}
        >
          {atLimit
            ? t('settings.calendarsLimit', { count: MAX_SELECTED_CALENDARS })
            : t('settings.calendarsChosenCount', {
                selected: selected.length,
                max: MAX_SELECTED_CALENDARS
              })}
        </p>
      )}
      {failedSave && (
        <Alert
          tone="warn"
          title={t('settings.alertSaveFailedTitle')}
          action={retryButton(() => {
            const ids = failedSave
            setFailedSave(null)
            setSelected(ids)
            void save(ids, account.id, true)
          })}
        />
      )}
    </div>
  )
}
