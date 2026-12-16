import type { ReactNode } from 'react'
import type { WhatsNewIcon } from '../../../shared/whats-new'

type AnnouncementIcon = 'microphone' | 'language' | 'appearance' | WhatsNewIcon

const ICONS: Record<AnnouncementIcon, ReactNode> = {
  microphone: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>
  ),
  language: (
    <>
      <path d="m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6" />
    </>
  ),
  appearance: (
    <>
      <path d="M12 8a2.83 2.83 0 0 0 4 4 4 4 0 1 1-4-4M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </>
  ),
  'calendar-check': (
    <>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18M9 16l2 2 4-4" />
    </>
  ),
  mail: (
    <>
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m22 7-10 6L2 7" />
    </>
  ),
  overlap: (
    <>
      <rect x="8" y="8" width="14" height="14" rx="2" />
      <path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6v6l4 2" />
    </>
  )
}

/** Grouped rows share one rounded container; dividers come from the group. */
export function AnnouncementGroup({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-border-subtle rounded-xl border border-border bg-bg-primary">
      {children}
    </div>
  )
}

function RowIcon({ name }: { name: AnnouncementIcon }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-bg-card text-ink-secondary"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="size-[15px]"
      >
        {ICONS[name]}
      </svg>
    </span>
  )
}

/**
 * Icon badge beside a text column. The label and its control share one wrapping line, so a
 * control that does not fit drops under the label (aligned with the text, not the icon).
 */
export function AnnouncementRow({
  icon,
  headingId,
  title,
  control,
  children
}: {
  icon: AnnouncementIcon
  headingId: string
  title: string
  control?: ReactNode
  children?: ReactNode
}) {
  return (
    <section className="flex items-start gap-3 px-4 py-3.5" aria-labelledby={headingId}>
      <RowIcon name={icon} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <h3 id={headingId} className="min-w-0 text-[13px] font-semibold leading-7 text-ink">
            {title}
          </h3>
          {control}
        </div>
        {children}
      </div>
    </section>
  )
}
