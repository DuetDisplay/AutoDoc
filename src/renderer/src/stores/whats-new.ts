import { useEffect } from 'react'
import { create } from 'zustand'
import { ROUTES } from '../../../shared/constants'
import type {
  WhatsNewActionTarget,
  WhatsNewPending,
  WhatsNewRelease
} from '../../../shared/whats-new'

interface WhatsNewState {
  /** Releases the user has not seen, newest first. Null until the main process has answered. */
  pending: WhatsNewRelease[] | null
  /** One of the pending releases wants the first-launch card. */
  hasCard: boolean
}

const useWhatsNewStore = create<WhatsNewState>(() => ({ pending: null, hasCard: false }))

let requested = false
// Bumped when the user marks everything seen, so an answer that was still on its way cannot undo it.
let generation = 0

function parsePending(value: unknown): WhatsNewState {
  const releases = (value as Partial<WhatsNewPending> | null | undefined)?.releases
  if (!Array.isArray(releases) || releases.length === 0) return { pending: [], hasCard: false }
  return {
    pending: releases,
    hasCard: releases.some((release) => release.prompt === 'card')
  }
}

function loadPending(): void {
  if (requested) return
  requested = true
  const started = generation
  void window.electronAPI.invoke('whats-new:get-pending').then(
    (value) => {
      if (started === generation) useWhatsNewStore.setState(parsePending(value))
    },
    (error) => {
      console.error('Could not read what is new:', error)
      if (started === generation) useWhatsNewStore.setState({ pending: [], hasCard: false })
    }
  )
}

/** The unseen releases (null while unknown). Every caller shares one request. */
export function useWhatsNewPending(): WhatsNewState {
  useEffect(loadPending, [])
  return useWhatsNewStore()
}

/**
 * Records that the user has been told. The card and the sidebar dot go once this settles; if the
 * save fails they go anyway, so a broken preferences file never traps the user in the card.
 */
export async function markWhatsNewSeen(): Promise<void> {
  generation += 1
  try {
    await window.electronAPI.invoke('whats-new:mark-seen')
  } catch (error) {
    console.error('Could not save that what is new was seen:', error)
  }
  useWhatsNewStore.setState({ pending: [], hasCard: false })
}

/** Opens the release notes page in the user's browser. Resolves false when it could not open. */
export async function openReleaseNotes(): Promise<boolean> {
  try {
    return (await window.electronAPI.invoke('whats-new:open-release-notes')) === true
  } catch (error) {
    console.error('Could not open the release notes:', error)
    return false
  }
}

/**
 * Takes the user where an item's button points. Settings scrolls and focuses the Calendars
 * section itself when it sees the hash, and for `picker=google` it also opens the Google
 * account's "Calendars AutoDoc uses" sheet when that account can show it right now. The move waits one tick so the card or sheet the button
 * was in has closed first: a closing dialog gives focus back to where it came from, and an open
 * sheet traps focus, and either would pull focus off the section we are going to.
 */
export function goToWhatsNewTarget(target: WhatsNewActionTarget): void {
  const hash =
    target === 'upcoming'
      ? `#${ROUTES.upcoming}`
      : target === 'calendar-picker-google'
        ? `#${ROUTES.settings}?section=calendars&picker=google`
        : `#${ROUTES.settings}?section=calendars`
  window.setTimeout(() => {
    if (window.location.hash === hash) {
      // Already there: assigning the same hash fires nothing, so nudge the page to look again.
      window.dispatchEvent(new HashChangeEvent('hashchange'))
      return
    }
    // Already in Settings: replace the entry, so each click does not add a step to Back.
    if (window.location.hash.startsWith(`#${ROUTES.settings}`)) window.location.replace(hash)
    else window.location.hash = hash
  }, 0)
}

/** Test seam: forget what was loaded so the next hook asks again. */
export function resetWhatsNewForTests(): void {
  requested = false
  generation = 0
  useWhatsNewStore.setState({ pending: null, hasCard: false })
}
