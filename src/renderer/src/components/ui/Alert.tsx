import type { ReactElement, ReactNode } from 'react'

type IconProps = { size?: number; className?: string }

function Svg({
  size = 16,
  className,
  children
}: IconProps & { children: ReactNode }): ReactElement {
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
      className={`shrink-0 ${className ?? ''}`}
    >
      {children}
    </svg>
  )
}

export function WarnIcon(props: IconProps): ReactElement {
  return (
    <Svg {...props}>
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <path d="M12 9v4M12 17h.01" />
    </Svg>
  )
}

export function InfoIcon(props: IconProps): ReactElement {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 11v6M12 7.5h.01" />
    </Svg>
  )
}

export function LockIcon(props: IconProps): ReactElement {
  return (
    <Svg {...props}>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </Svg>
  )
}

export function SyncIcon(props: IconProps): ReactElement {
  return (
    <Svg {...props}>
      <path d="M4 11a8 8 0 0 1 14-4.9L20 8M20 3v5h-5M20 13a8 8 0 0 1-14 4.9L4 16M4 21v-5h5" />
    </Svg>
  )
}

const TONE_TILE = {
  warn: 'bg-clay-light text-clay',
  info: 'bg-mist-light text-mist-dark'
} as const

export type AlertTone = keyof typeof TONE_TILE

export interface AlertProps {
  tone: AlertTone
  /** Shown in the 30 px tinted tile; defaults to the tone's icon. */
  icon?: ReactNode
  /** Bold title; wraps when a translation is long. */
  title: ReactNode
  body?: ReactNode
  /** Usually a button; wraps under the text when the alert is narrow. */
  action?: ReactNode
  /** `null` leaves the role off, for an alert inside a live region that already announces it. */
  role?: 'alert' | 'status' | null
  className?: string
}

/** A rounded notice with a tinted icon tile, a wrapping title and body and an optional action. */
export function Alert({
  tone,
  icon,
  title,
  body,
  action,
  role = 'alert',
  className = ''
}: AlertProps): ReactElement {
  return (
    <div
      role={role ?? undefined}
      className={`flex flex-wrap items-center gap-3 rounded-xl border border-border bg-bg-card px-3 py-[11px] ${className}`}
    >
      <span
        className={`flex size-[30px] shrink-0 items-center justify-center rounded-[9px] ${TONE_TILE[tone]}`}
      >
        {icon ?? (tone === 'warn' ? <WarnIcon /> : <InfoIcon />)}
      </span>
      <div className="min-w-[170px] flex-1">
        <p className="text-[13px] font-semibold leading-snug text-ink [overflow-wrap:anywhere]">
          {title}
        </p>
        {body ? <p className="mt-0.5 text-[12px] leading-snug text-ink-muted">{body}</p> : null}
      </div>
      {action ? <div className="ml-[42px] shrink-0">{action}</div> : null}
    </div>
  )
}
