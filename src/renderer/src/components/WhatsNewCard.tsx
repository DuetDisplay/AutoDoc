import { useEffect, useId, useRef, useState } from 'react'
import { useT } from '../services/i18n'
import type { WhatsNewActionTarget, WhatsNewRelease } from '../../../shared/whats-new'
import { goToWhatsNewTarget, markWhatsNewSeen } from '../stores/whats-new'
import { NewPill } from './NewPill'
import { ReleaseNotesLink } from './ReleaseNotesLink'
import { WhatsNewReleases } from './WhatsNewReleases'

/**
 * The card a user sees once, on the first launch after an update that added something. Closing it
 * any way (Got it, Esc, or a button on a row) records the release as seen. The parent mounts it
 * only when it may be shown, and it closes itself by clearing what is pending.
 */
export function WhatsNewCard({ releases }: { releases: WhatsNewRelease[] }) {
  const t = useT()
  const dialog = useRef<HTMLDialogElement>(null)
  const gotIt = useRef<HTMLButtonElement>(null)
  const [saving, setSaving] = useState(false)
  const titleId = useId()
  const bodyId = useId()
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    // A native modal traps keyboard focus, makes the background inert, and restores focus on close.
    element.showModal()
    gotIt.current?.focus()
    return () => element.close()
  }, [])
  const close = async (target?: WhatsNewActionTarget) => {
    if (saving) return
    setSaving(true)
    await markWhatsNewSeen()
    if (target) goToWhatsNewTarget(target)
  }
  const title =
    releases.length === 1
      ? t('whatsNew.cardTitle', { version: releases[0].version })
      : t('whatsNew.title')
  return (
    <dialog
      ref={dialog}
      data-announcement="whats-new"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(event) => {
        event.preventDefault()
        void close()
      }}
      className="fixed inset-0 m-auto max-h-[calc(100%-32px)] w-[440px] max-w-[calc(100%-32px)] flex-col overflow-hidden rounded-2xl border border-border bg-bg-card text-ink shadow-xl backdrop:bg-ink/20 open:flex"
    >
      <div className="flex shrink-0 flex-col items-center gap-3 px-6 pt-6 text-center">
        <NewPill size="large" animate />
        <h2
          id={titleId}
          className="text-[20px] font-bold leading-tight tracking-[-0.03em] text-ink text-pretty [overflow-wrap:anywhere]"
        >
          {title}
        </h2>
      </div>
      <div id={bodyId} className="min-h-0 overflow-y-auto px-6 pb-1 pt-4">
        <WhatsNewReleases
          releases={releases}
          showVersions={releases.length > 1}
          onAction={(target) => void close(target)}
          disabled={saving}
        />
      </div>
      <div
        data-announcement-actions
        className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-6 pb-6 pt-5"
      >
        <ReleaseNotesLink
          label={t('whatsNew.allReleaseNotes')}
          version="installed"
          external
          className="text-[12px] font-medium text-sage-dark hover:underline"
        />
        <button
          ref={gotIt}
          type="button"
          disabled={saving}
          onClick={() => void close()}
          className="i18n-btn rounded-lg bg-sage-dark px-4 py-2 text-[13px] font-semibold text-on-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage disabled:opacity-50"
        >
          {t('ui.gotIt')}
        </button>
      </div>
    </dialog>
  )
}
