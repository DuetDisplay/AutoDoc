import { useEffect, useState } from 'react'
import { useT } from '../services/i18n'
import type { WhatsNewActionTarget, WhatsNewRelease } from '../../../shared/whats-new'
import { goToWhatsNewTarget } from '../stores/whats-new'
import { ReleaseNotesLink } from './ReleaseNotesLink'
import { WhatsNewReleases } from './WhatsNewReleases'
import { Sheet } from './ui/Sheet'
import { PRIMARY_BUTTON } from './ui/buttons'

/**
 * Every release for this platform, newest first, so a user can reread what the card said. The
 * sheet opens once the list has arrived, so on every open the focus trap starts from the rows
 * (the first button, or the first link when the content has none) and never from the footer.
 */
export function WhatsNewSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT()
  const [releases, setReleases] = useState<WhatsNewRelease[] | null>(null)
  useEffect(() => {
    if (!open) return
    let active = true
    void Promise.resolve(window.electronAPI.invoke('whats-new:get-all')).then(
      (value) => {
        if (active) setReleases(Array.isArray(value) ? value : [])
      },
      (error) => {
        console.error('Could not read the release list:', error)
        if (active) setReleases([])
      }
    )
    return () => {
      active = false
      // Read the list afresh on every open, so focus always starts from loaded rows.
      setReleases(null)
    }
  }, [open])
  const act = (target: WhatsNewActionTarget) => {
    onClose()
    goToWhatsNewTarget(target)
  }
  return (
    <Sheet
      open={open && releases !== null}
      onClose={onClose}
      title={t('whatsNew.title')}
      action={
        <>
          <ReleaseNotesLink
            label={t('whatsNew.allReleaseNotes')}
            external
            className="mr-auto self-center text-[12px] font-medium text-sage-dark hover:underline"
          />
          <button type="button" onClick={onClose} className={PRIMARY_BUTTON}>
            {t('settings.done')}
          </button>
        </>
      }
    >
      <WhatsNewReleases releases={releases ?? []} showVersions onAction={act} />
    </Sheet>
  )
}
