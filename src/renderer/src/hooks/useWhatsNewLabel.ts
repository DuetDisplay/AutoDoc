import { useEffect, useRef, useState, type RefObject } from 'react'
import type { WhatsNewLabel, WhatsNewVisibleLabel } from '../../../shared/whats-new'

/**
 * Whether to draw the in-context "New" pill for a place in the app, and the element that must be
 * on screen for the user to have met it. The pill stays for the whole visit; once the element has
 * been visible the main process stops offering it, so it is gone the next time. It also stops 14
 * days after the user was first told, which the main process decides. The state belongs to the
 * item that announced the feature, so the place can be reused by a later release.
 */
export function useWhatsNewLabel<T extends HTMLElement>(
  label: WhatsNewLabel
): { visible: boolean; targetRef: RefObject<T | null> } {
  const [itemIds, setItemIds] = useState<string[]>([])
  const targetRef = useRef<T | null>(null)
  const visible = itemIds.length > 0

  useEffect(() => {
    let active = true
    void Promise.resolve(window.electronAPI.invoke('whats-new:get-labels')).then(
      (labels: WhatsNewVisibleLabel[] | undefined) => {
        if (!active || !Array.isArray(labels)) return
        setItemIds(labels.filter((entry) => entry?.label === label).map((entry) => entry.itemId))
      },
      () => {}
    )
    return () => {
      active = false
    }
  }, [label])

  useEffect(() => {
    if (itemIds.length === 0) return
    const markSeen = (): void => {
      for (const itemId of itemIds) {
        void Promise.resolve(window.electronAPI.invoke('whats-new:mark-label-seen', itemId)).catch(
          () => {}
        )
      }
    }
    const target = targetRef.current
    if (!target || typeof IntersectionObserver === 'undefined') {
      markSeen()
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      markSeen()
    })
    observer.observe(target)
    return () => observer.disconnect()
  }, [itemIds])

  return { visible, targetRef }
}
