import type { ReactElement, ReactNode } from 'react'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage'

export interface MeetingRowProps {
  title: string
  /** Localized time range, e.g. "2:00 – 2:30 PM". */
  time: string
  /** Calendar colour (any CSS colour); falls back to `bg-ink-faint`. */
  color?: string | null
  /** Provider icon (13 px) shown before the calendar label. */
  sourceIcon?: ReactNode
  sourceLabel?: string
  selected?: boolean
  disabled?: boolean
  /** When given the row renders as a `<button>`. */
  onClick?: () => void
  /** For a roving tab stop in a group of rows. */
  tabIndex?: number
  onFocus?: () => void
  /** Dimmed and announced as disabled, but still focusable (a pick is in flight). */
  ariaDisabled?: boolean
  className?: string
}

/** A meeting in a chooser: colour bar, one-line title, time range and the calendar it comes from. */
export function MeetingRow({
  title,
  time,
  color,
  sourceIcon,
  sourceLabel,
  selected = false,
  disabled = false,
  onClick,
  tabIndex,
  onFocus,
  ariaDisabled = false,
  className = ''
}: MeetingRowProps): ReactElement {
  const classes = `flex w-full min-w-0 items-center gap-2.5 rounded-[10px] border px-2.5 py-[9px] text-left ${
    selected ? 'border-sage bg-sage-light' : 'border-border-subtle bg-bg-accent'
  } ${disabled || ariaDisabled ? 'opacity-50' : ''} ${onClick ? `${ariaDisabled ? 'cursor-default' : 'enabled:cursor-pointer enabled:hover:border-sage'} ${FOCUS}` : ''} ${className}`
  const content = (
    <>
      <span
        aria-hidden="true"
        data-testid="meeting-row-bar"
        className={`w-1 shrink-0 self-stretch rounded-[3px] ${color ? '' : 'bg-ink-faint'}`}
        style={color ? { backgroundColor: color } : undefined}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold text-ink" title={title}>
          {title}
        </span>
        {time ? <span className="block truncate text-[11.5px] text-ink-muted">{time}</span> : null}
      </span>
      {sourceLabel ? (
        <span
          className="inline-flex min-w-0 max-w-[45%] shrink items-center gap-[5px] text-[11.5px] text-ink-muted"
          title={sourceLabel}
        >
          {sourceIcon}
          <span className="truncate">{sourceLabel}</span>
        </span>
      ) : null}
    </>
  )
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        onFocus={onFocus}
        tabIndex={tabIndex}
        aria-disabled={ariaDisabled || undefined}
        disabled={disabled}
        className={classes}
      >
        {content}
      </button>
    )
  }
  return <div className={classes}>{content}</div>
}

function MicIcon(): ReactElement {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="9" y="3" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  )
}

export interface NoneMeetingRowProps {
  title: string
  hint: string
  onClick?: () => void
  tabIndex?: number
  onFocus?: () => void
  ariaDisabled?: boolean
  disabled?: boolean
  className?: string
}

/** The "None of these" choice: dashed border, mic in an info tile, title and hint. */
export function NoneMeetingRow({
  title,
  hint,
  onClick,
  tabIndex,
  onFocus,
  ariaDisabled = false,
  disabled = false,
  className = ''
}: NoneMeetingRowProps): ReactElement {
  const classes = `flex w-full min-w-0 items-center gap-2.5 rounded-[10px] border border-dashed border-border-strong bg-transparent px-2.5 py-[9px] text-left ${
    disabled || ariaDisabled ? 'opacity-50' : ''
  } ${onClick ? `${ariaDisabled ? 'cursor-default' : 'enabled:cursor-pointer enabled:hover:border-sage'} ${FOCUS}` : ''} ${className}`
  const content = (
    <>
      <span
        aria-hidden="true"
        className="flex size-[30px] shrink-0 items-center justify-center rounded-[9px] bg-mist-light text-mist-dark"
      >
        <MicIcon />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold text-ink" title={title}>
          {title}
        </span>
        <span className="block text-[11.5px] leading-snug text-ink-muted">{hint}</span>
      </span>
    </>
  )
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      onFocus={onFocus}
      tabIndex={tabIndex}
      aria-disabled={ariaDisabled || undefined}
      disabled={disabled}
      className={classes}
    >
      {content}
    </button>
  ) : (
    <div className={classes}>{content}</div>
  )
}
