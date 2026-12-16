import type { ReactElement } from 'react'

// Simplified SVG inspired by the Outlook (classic) icon (blue calendar grid and envelope behind a dark blue tile with a white "O")
export function OutlookClassicIcon({ size = 14 }: { size?: number }): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
    >
      {/* Back panel: calendar grid */}
      <rect x="8" y="3" width="15" height="18" rx="1.5" fill="#0364B8" />
      <rect x="13" y="3" width="5" height="5" fill="#0078D4" />
      <path d="M18 3h3.5A1.5 1.5 0 0 1 23 4.5V8h-5z" fill="#28A8EA" />
      <rect x="8" y="8" width="5" height="5" fill="#0078D4" />
      <rect x="13" y="8" width="5" height="5" fill="#28A8EA" />
      <rect x="18" y="8" width="5" height="5" fill="#50D9FF" />

      {/* Envelope */}
      <path d="M8 11h15v8.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 8 19.5z" fill="#1490DF" />
      <path d="M8 11l7.5 5L23 11z" fill="#0A5BB8" />
      <path d="M8.4 20.6L15.5 15.4l7.1 5.2z" fill="#28A8EA" />

      {/* Front tile with "O" */}
      <rect x="1" y="6" width="12" height="12" rx="1.5" fill="#0F5CBF" />
      <ellipse cx="7" cy="12" rx="2.7" ry="3.4" stroke="#FFFFFF" strokeWidth="1.8" />
    </svg>
  )
}
