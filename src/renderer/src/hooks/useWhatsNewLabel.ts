import { useEffect, useRef, useState, type RefObject } from 'react'
import type { WhatsNewLabel } from '../../../shared/whats-new'

/**
 * Whether to draw the in-context "New" pill for a feature, and the element that must be on screen
 * for the user to have met it. The pill stays for the whole visit; once the element has been
 * visible the main process stops offering it, so it is gone the next time. It also stops 14 days
 * after the user was first told, which the main process decides.
 */
export function useWhatsNewLabel<T extends HTMLElement>(
  label: WhatsNewLabel
): { visible: boolean; targetRef: RefObject<T | null> } {
  const [visible, setVisible] = useState(false)
  const targetRef = useRef<T | null>(null)

  useEffect(() => {
    let active = true
    void Promise.resolve(window.electronAPI.invoke('whats-new:get-labels')).then(
      (labels) => {
        if (active && Array.isArray(labels) && labels.includes(label)) setVisible(true)
      },
      () => {}
    )
    return () => {
      active = false
    }
  }, [label])

  useEffect(() => {
    if (!visible) return
    const markSeen = (): void => {
      void Promise.resolve(window.electronAPI.invoke('whats-new:mark-label-seen', label)).catch(
        () => {}
      )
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
  }, [visible, label])

  return { visible, targetRef }
}
