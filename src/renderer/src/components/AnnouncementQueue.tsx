import { useEffect, useState } from 'react'
import { UiAppearanceAnnouncement } from './UiAppearanceAnnouncement'
import { WhatsNewCard } from './WhatsNewCard'
import { useWhatsNewPending } from '../stores/whats-new'

export function AnnouncementQueue({
  suppressed,
  onVisibilityChange
}: {
  suppressed: boolean
  onVisibilityChange: (visible: boolean) => void
}) {
  const [pending, setPending] = useState<{ meeting: boolean; appearance: boolean } | null>(null)
  const [otherModalOpen, setOtherModalOpen] = useState(false)
  const whatsNew = useWhatsNewPending()
  useEffect(() => {
    let active = true
    void Promise.all([
      window.electronAPI.invoke('prefs:get-meeting-language-announcement-pending'),
      window.electronAPI.invoke('prefs:get-ui-appearance-announcement-pending')
    ])
      .then(([meeting, appearance]) => {
        if (active) setPending({ meeting: meeting === true, appearance: appearance === true })
      })
      .catch(() => {
        if (active) setPending({ meeting: false, appearance: false })
      })
    const check = () =>
      setOtherModalOpen(
        Array.from(
          document.querySelectorAll('dialog[open], [role="dialog"], [role="listbox"]')
        ).some((element) => !element.closest('[data-announcement]'))
      )
    const observer = new MutationObserver(check)
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open', 'role']
    })
    check()
    return () => {
      active = false
      observer.disconnect()
    }
  }, [])
  const blocked = suppressed || otherModalOpen
  // One card covers every pending update, including upgrades that need meeting-language setup.
  const legacyPending = !!(pending?.meeting || pending?.appearance)
  const visible = legacyPending && !blocked
  // "What's new" never shares the screen with that card: it waits until the legacy card is
  // answered (or postponed), which can be the same launch. It also waits until the legacy
  // preferences are known, so it cannot open first and then be joined by the other card.
  const whatsNewVisible =
    pending !== null &&
    !legacyPending &&
    !blocked &&
    whatsNew.hasCard &&
    (whatsNew.pending?.length ?? 0) > 0
  const anyVisible = visible || whatsNewVisible
  useEffect(() => {
    onVisibilityChange(anyVisible)
    return () => onVisibilityChange(false)
  }, [anyVisible, onVisibilityChange])
  return (
    <>
      {pending && (
        <UiAppearanceAnnouncement
          visible={visible}
          includeMeetingLanguage={pending.meeting}
          onDismiss={() => setPending({ meeting: false, appearance: false })}
        />
      )}
      {whatsNewVisible && whatsNew.pending && <WhatsNewCard releases={whatsNew.pending} />}
    </>
  )
}
