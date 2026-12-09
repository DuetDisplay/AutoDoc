import type { CurrentMeetingSelection } from '../../../shared/types'

/**
 * How long the renderer waits for main's answer. Main bounds its own provider read at 1.5 s, so
 * this only guards a main process that does not answer at all. Recording never waits longer.
 */
export const CURRENT_MEETING_TIMEOUT_MS = 2000

function isCurrentMeetingSelection(value: unknown): value is CurrentMeetingSelection {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<CurrentMeetingSelection>
  return (
    (candidate.kind === 'chosen' || candidate.kind === 'ambiguous' || candidate.kind === 'none') &&
    typeof candidate.key === 'string' &&
    Array.isArray(candidate.candidates)
  )
}

/** Resolves null when `work` fails, is malformed or takes longer than the limit. */
async function withinLimit<T>(
  work: Promise<unknown>,
  accept: (v: unknown) => T | null
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), CURRENT_MEETING_TIMEOUT_MS)
  })
  try {
    const value = await Promise.race([work.catch(() => null), limit])
    return value === null ? null : accept(value)
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Asks main which meeting a manual Record belongs to (naming mode). `windowHint` is the app the
 * renderer read from the window it would record, sent only when main asked for one. Returns null
 * when main fails, is slow or answers with something unexpected: the caller then records as
 * before, naming by start time.
 */
export function requestCurrentMeeting(
  windowHint: string | null = null
): Promise<CurrentMeetingSelection | null> {
  let work: Promise<unknown>
  try {
    work = Promise.resolve(window.electronAPI.invoke('detection:current-meeting', windowHint))
  } catch {
    return Promise.resolve(null)
  }
  return withinLimit(work, (value) => (isCurrentMeetingSelection(value) ? value : null))
}

/**
 * Tells main which meeting the user picked. `true`: accepted. `false`: main did not accept it
 * (the offer went stale). `null`: no usable answer in time.
 */
export function reportMeetingPick(key: string, eventId: string | null): Promise<boolean | null> {
  let work: Promise<unknown>
  try {
    work = Promise.resolve(window.electronAPI.invoke('detection:meeting-picked', { key, eventId }))
  } catch {
    return Promise.resolve(null)
  }
  return withinLimit(work, (value) =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { accepted?: unknown }).accepted === 'boolean'
      ? (value as { accepted: boolean }).accepted
      : null
  )
}
