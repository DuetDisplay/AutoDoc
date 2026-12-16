import { useId } from 'react'
import { useT } from '../services/i18n'
import type { WhatsNewActionTarget, WhatsNewRelease } from '../../../shared/whats-new'
import { openCredit } from '../stores/whats-new'
import { AnnouncementGroup, AnnouncementRow } from './AnnouncementRow'

const NAME = '\u0001'

/** "Contributed by @name", the name a link that opens their GitHub profile through the main process. */
function Credit({ id, name, url }: { id: string; name: string; url: string }) {
  const t = useT()
  const [before, after] = t('whatsNew.contributedBy', { name: NAME }).split(NAME)
  return (
    <p className="mt-1 text-[12px] leading-relaxed text-ink-muted [overflow-wrap:anywhere]">
      {before}
      <a
        href={url}
        onClick={(event) => {
          event.preventDefault()
          // The second click of a double-click (detail 2+) must not open another tab.
          if (event.detail > 1) return
          void openCredit(id)
        }}
        className="inline-flex items-center gap-0.5 rounded-sm font-medium text-sage-dark hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage"
      >
        {name}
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
      </a>
      {after}
    </p>
  )
}

/**
 * The rows of one or more releases, in the announcement card's style. Used by the first-launch
 * card and by the sheet that reopens it, so both read the same.
 */
export function WhatsNewReleases({
  releases,
  showVersions,
  onAction,
  disabled = false
}: {
  releases: WhatsNewRelease[]
  /** Put "AutoDoc x.y.z" above each release's rows. */
  showVersions: boolean
  onAction: (target: WhatsNewActionTarget) => void
  disabled?: boolean
}) {
  const t = useT()
  const prefix = useId()
  return (
    <div className="flex flex-col gap-4">
      {releases.map((release) => {
        const headingId = `${prefix}-${release.version}`
        return (
          <section
            key={release.version}
            data-whats-new-release={release.version}
            aria-labelledby={showVersions ? headingId : undefined}
          >
            {showVersions && (
              <h3
                id={headingId}
                className="mb-2 px-1 text-[12px] font-semibold text-ink-secondary [overflow-wrap:anywhere]"
              >
                {t('whatsNew.releaseHeading', { version: release.version })}
              </h3>
            )}
            <AnnouncementGroup>
              {release.items.map((item) => (
                <AnnouncementRow
                  key={item.id}
                  icon={item.icon}
                  headingId={`${prefix}-${item.id}`}
                  title={t(item.titleKey)}
                  control={
                    item.action ? (
                      <button
                        type="button"
                        disabled={disabled}
                        data-whats-new-action={item.id}
                        onClick={() => onAction(item.action!.target)}
                        className="i18n-btn rounded-lg border border-border bg-bg-accent px-3 py-1 text-left text-[12px] font-medium text-ink hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage disabled:opacity-50"
                      >
                        {t(item.action.labelKey)}
                      </button>
                    ) : undefined
                  }
                >
                  <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary [overflow-wrap:anywhere]">
                    {t(item.bodyKey)}
                  </p>
                  {item.credit && (
                    <Credit id={item.id} name={item.credit.name} url={item.credit.url} />
                  )}
                </AnnouncementRow>
              ))}
            </AnnouncementGroup>
          </section>
        )
      })}
    </div>
  )
}
