import { CHANGELOG_URL } from '../../../shared/whats-new'
import { openReleaseNotes } from '../stores/whats-new'

/**
 * A link to the public changelog. The click goes through the main process, which opens only
 * the fixed changelog address (anchored to a version heading) in the user's browser; the page itself never navigates.
 */
export function ReleaseNotesLink({
  label,
  version,
  external = false,
  className = ''
}: {
  label: string
  /** A version to open the changelog at, or 'installed' for this build's. None: the top. */
  version?: string
  /** Draw the external-link glyph after the label. */
  external?: boolean
  className?: string
}) {
  return (
    <a
      href={CHANGELOG_URL}
      onClick={(event) => {
        event.preventDefault()
        // The second click of a double-click (detail 2+) must not open another tab.
        if (event.detail > 1) return
        void openReleaseNotes(version)
      }}
      className={`i18n-btn inline-flex items-center gap-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage ${className}`}
    >
      {label}
      {external && (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="size-3 shrink-0"
        >
          <path d="M7 17 17 7M8 7h9v9" />
        </svg>
      )}
    </a>
  )
}
