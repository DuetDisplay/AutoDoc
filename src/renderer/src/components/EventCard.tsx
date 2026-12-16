import { createPortal } from 'react-dom'
import { useAnchoredPopover } from '../hooks/useAnchoredPopover'
import { translatePlural } from '../../../shared/i18n'
import { useState, useRef, useEffect } from 'react'
import type { AutoRecordMode, CalendarEvent } from '../../../shared/types'
import { dateLocaleForUiLanguage } from '../../../shared/ui-language'
import { useI18n } from '../services/i18n'
import { CalendarProviderIcon } from './CalendarProviderIcon'
import { Tooltip } from './ui/Tooltip'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage'

/** Two arrows chasing each other: a meeting that repeats. */
function RepeatIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
    >
      <path d="m17 2 4 4-4 4" />
      <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <path d="m7 22-4-4 4-4" />
      <path d="M21 13v1a4 4 0 0 1-4 4H3" />
    </svg>
  )
}

/** A pin: this series is picked automatically when meetings overlap. */
function PinIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
    >
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  )
}

interface EventCardProps {
  event: CalendarEvent
  onSetAutoRecord: (eventId: string, recurringEventId: string | null, mode: AutoRecordMode) => void
  /** Ends "Always pick it" for the event's series; resolves false when it could not be saved. */
  onStopPreferredSeries?: (eventId: string) => Promise<boolean> | void
}

/**
 * The pin on a card whose series AutoDoc picks automatically when meetings overlap. It has a
 * hover tip, and opens a one-item menu that undoes the choice.
 */
function PreferredPin({ onStop }: { onStop: () => void | Promise<void> }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const placement = useAnchoredPopover(open, triggerRef, 208, 120, 'start')

  useEffect(() => {
    if (!open) return
    const handleClick = (e: MouseEvent) => {
      if (
        !wrapRef.current?.contains(e.target as Node) &&
        !panelRef.current?.contains(e.target as Node)
      ) {
        setOpen(false)
      }
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open])

  useEffect(() => {
    if (open && placement.visibility !== 'hidden')
      panelRef.current?.querySelector('button')?.focus()
  }, [open, placement.visibility])

  return (
    <span ref={wrapRef} className="inline-flex">
      <Tooltip
        placement="bottom"
        title={t('upcoming.pickedAutoTipTitle')}
        body={t('upcoming.pickedAutoTipBody')}
        icon={<PinIcon size={13} />}
      >
        <button
          ref={triggerRef}
          type="button"
          data-testid="event-preferred-pin"
          aria-label={t('upcoming.pickedAutoLabel')}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className={`inline-flex size-4 items-center justify-center rounded text-ink-faint hover:text-ink ${FOCUS}`}
        >
          <PinIcon />
        </button>
      </Tooltip>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            style={placement}
            role="menu"
            aria-label={t('upcoming.pickedAutoLabel')}
            className="z-50 bg-bg-card border border-border rounded-xl shadow-lg py-1.5 overflow-y-auto"
          >
            <button
              role="menuitem"
              onClick={() => {
                setOpen(false)
                void onStop()
              }}
              className="w-full text-left px-3.5 py-2 hover:bg-bg-accent transition-colors"
            >
              <p className="text-[12px] font-medium text-ink text-pretty [overflow-wrap:anywhere]">
                {t('upcoming.stopPickingAutomatically')}
              </p>
            </button>
          </div>,
          document.body
        )}
    </span>
  )
}

function formatTime(timestamp: number, locale: string): string {
  return new Date(timestamp).toLocaleTimeString(locale, {
    hour: 'numeric',
    minute: '2-digit'
  })
}

function getPlatform(url: string | null): string | null {
  if (!url) return null
  if (url.includes('meet.google.com')) return 'Google Meet'
  if (url.includes('zoom.us')) return 'Zoom'
  if (url.includes('teams.microsoft.com')) return 'Teams'
  if (url.includes('webex.com')) return 'Webex'
  return null
}

export function EventCard({ event, onSetAutoRecord, onStopPreferredSeries }: EventCardProps) {
  const { language, t } = useI18n()
  const platform = getPlatform(event.meetingUrl)
  const [showMenu, setShowMenu] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const placement = useAnchoredPopover(showMenu, triggerRef, 208, 320)
  const dateLocale = dateLocaleForUiLanguage(language)

  useEffect(() => {
    if (!showMenu) return
    const handleClick = (e: MouseEvent) => {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target as Node) &&
        !panelRef.current?.contains(e.target as Node)
      ) {
        setShowMenu(false)
      }
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setShowMenu(false)
        triggerRef.current?.focus({ preventScroll: true })
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        const buttons = [...(panelRef.current?.querySelectorAll('button') ?? [])]
        if (!buttons.length) return
        event.preventDefault()
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? buttons.length - 1
              : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
        buttons[next].focus()
      }
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [showMenu])

  useEffect(() => {
    if (showMenu && placement.visibility !== 'hidden')
      panelRef.current?.querySelector('button')?.focus()
  }, [showMenu, placement.visibility])

  const isActive = event.autoRecord !== 'off'
  const isRecurring = event.recurringEventId !== null

  const handleSelect = (mode: AutoRecordMode) => {
    onSetAutoRecord(event.id, event.recurringEventId, mode)
    setShowMenu(false)
    triggerRef.current?.focus({ preventScroll: true })
  }

  const pillLabel = isActive
    ? event.autoRecord === 'series'
      ? t('upcoming.autoRecordSeries')
      : t('upcoming.autoRecordOn')
    : t('upcoming.autoRecordOff')

  return (
    <div
      data-testid="event-card"
      className="@container flex min-w-0 items-center gap-3 rounded-xl border border-border bg-bg-card px-3.5 py-3"
    >
      <span
        aria-hidden="true"
        data-testid="event-card-bar"
        className={`w-1 shrink-0 self-stretch rounded-[3px] ${event.calendarColor ? '' : 'bg-ink-faint'}`}
        style={event.calendarColor ? { backgroundColor: event.calendarColor } : undefined}
      />
      <div className="min-w-0 flex-1">
        <div
          title={event.title}
          className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-ink"
        >
          {event.title}
        </div>
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-[11.5px] text-ink-faint [overflow-wrap:anywhere]">
          <span>
            {event.isAllDay
              ? t('upcoming.allDay')
              : `${formatTime(event.startTime, dateLocale)} - ${formatTime(event.endTime, dateLocale)}`}
            {platform && <span> · {platform}</span>}
            {event.attendees.length > 0 && (
              <span> · {translatePlural(language, 'attendees', event.attendees.length)}</span>
            )}
          </span>
          {isRecurring && (
            <Tooltip
              placement="bottom"
              title={t('upcoming.repeatsTipTitle')}
              body={t('upcoming.repeatsTipBody')}
              icon={<RepeatIcon size={13} />}
            >
              <button
                type="button"
                data-testid="event-repeat"
                aria-label={t('upcoming.repeatsTipTitle')}
                className={`inline-flex size-4 items-center justify-center rounded text-ink-faint hover:text-ink ${FOCUS}`}
              >
                <RepeatIcon />
              </button>
            </Tooltip>
          )}
          {event.preferredSeries === true && (
            <PreferredPin
              onStop={async () => {
                const saved = await onStopPreferredSeries?.(event.id)
                // Focus moves on only once the pin is really gone; after a failure it stays put.
                if (saved !== false) triggerRef.current?.focus({ preventScroll: true })
              }}
            />
          )}
        </div>
      </div>
      {event.calendarLabel && (
        <span
          data-testid="event-source"
          title={event.calendarLabel}
          className="inline-flex min-w-0 max-w-[10rem] shrink items-center gap-[5px] text-[11.5px] text-ink-muted"
        >
          <CalendarProviderIcon provider={event.provider} size={13} />
          <span className="truncate @max-[420px]:sr-only">{event.calendarLabel}</span>
        </span>
      )}
      <div className="relative shrink-0" ref={menuRef}>
        <button
          ref={triggerRef}
          aria-haspopup={isRecurring ? 'menu' : undefined}
          aria-expanded={isRecurring ? showMenu : undefined}
          onClick={() =>
            isActive
              ? handleSelect('off')
              : isRecurring
                ? setShowMenu(!showMenu)
                : handleSelect('once')
          }
          aria-label={pillLabel}
          data-state={isActive ? event.autoRecord : 'off'}
          className={`inline-flex h-7 max-w-[12rem] items-center gap-1.5 whitespace-nowrap rounded-full border px-[11px] text-[11.5px] font-medium transition-colors ${FOCUS} ${
            isActive
              ? 'border-sage/35 bg-sage-light text-sage'
              : 'border-border-subtle bg-bg-accent text-ink-muted hover:border-ink-muted'
          }`}
        >
          <span
            aria-hidden="true"
            className={`size-[9px] shrink-0 rounded-full border-[1.6px] border-current ${isActive ? 'bg-current' : ''}`}
          />
          <span aria-hidden="true" className="truncate">
            {t('upcoming.autoRecordPill')}
          </span>
          {isActive && event.autoRecord === 'series' && <RepeatIcon />}
        </button>
        {showMenu &&
          createPortal(
            <div
              ref={panelRef}
              style={placement}
              role="menu"
              aria-label={t('upcoming.enableAutoRecord')}
              className="z-50 bg-bg-card border border-border rounded-xl shadow-lg py-1.5 overflow-y-auto"
            >
              <button
                role="menuitem"
                onClick={() => handleSelect('once')}
                className="w-full text-left px-3.5 py-2 hover:bg-bg-accent transition-colors"
              >
                <p className="text-[12px] font-medium text-ink text-pretty [overflow-wrap:anywhere]">
                  {t('upcoming.thisMeeting')}
                </p>
                <p className="text-[10.5px] text-ink-faint text-pretty [overflow-wrap:anywhere]">
                  {t('upcoming.thisMeetingHint')}
                </p>
              </button>
              <button
                role="menuitem"
                onClick={() => handleSelect('series')}
                className="w-full text-left px-3.5 py-2 hover:bg-bg-accent transition-colors"
              >
                <p className="text-[12px] font-medium text-ink text-pretty [overflow-wrap:anywhere]">
                  {t('upcoming.allInSeries')}
                </p>
                <p className="text-[10.5px] text-ink-faint text-pretty [overflow-wrap:anywhere]">
                  {t('upcoming.allInSeriesHint')}
                </p>
              </button>
            </div>,
            document.body
          )}
      </div>
    </div>
  )
}
