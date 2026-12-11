import type { ReactElement } from 'react'

// Our own date tile (white page, red band, today's day of month); it evokes a desk calendar and is not Apple's artwork.
// The colours are fixed on purpose: the tile reads as a physical page in both light and dark themes.
export function MacosCalendarIcon({ size = 14 }: { size?: number }): ReactElement {
  const day = String(new Date().getDate())
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      data-testid="macos-calendar-icon"
      className="shrink-0"
    >
      <rect
        x="2"
        y="2"
        width="20"
        height="20"
        rx="5"
        fill="#fff"
        stroke="rgba(0,0,0,.14)"
        strokeWidth="0.75"
      />
      <path d="M2 7a5 5 0 0 1 5-5h10a5 5 0 0 1 5 5v1H2z" fill="#f2534a" />
      <text
        x="12"
        y="19"
        textAnchor="middle"
        fontWeight="600"
        fontSize="10.5"
        fill="#1c1c18"
        style={{ fontFamily: 'var(--font-sans)' }}
        data-testid="macos-calendar-icon-day"
      >
        {day}
      </text>
    </svg>
  )
}
