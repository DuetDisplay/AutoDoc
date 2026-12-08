import { create } from 'zustand'
import type { MeetingLanguageCode } from '../../../shared/meeting-language'
import type { MeetingLanguageFailure } from '../hooks/useMeetingLanguagePreparation'

/**
 * One recording's language choice in the Reprocess section. It lives here, not in
 * the meeting page, so leaving the page mid-download or mid-reprocess keeps it.
 */
export interface ReprocessLanguageState {
  /** Picked for the next transcript reprocess; `ready` once its engine is prepared. */
  draft: { language: MeetingLanguageCode; ready: boolean } | null
  failure: MeetingLanguageFailure | null
  /** A reprocess in this language failed, so the recording kept its own language. */
  revertedFrom: MeetingLanguageCode | null
}

export const EMPTY_REPROCESS_LANGUAGE_STATE: ReprocessLanguageState = {
  draft: null,
  failure: null,
  revertedFrom: null
}

interface ReprocessLanguageStore {
  byMeeting: Record<string, ReprocessLanguageState>
  /** Meetings with a preparation or reprocess request in flight. */
  pendingIds: ReadonlySet<string>
  /** Languages sent with a reprocess, until that transcript completes or fails. */
  submitted: Readonly<Record<string, MeetingLanguageCode>>

  update: (meetingId: string, patch: Partial<ReprocessLanguageState>) => void
  setPending: (meetingId: string, pending: boolean) => void
  /** Records a sent language and makes sure its outcome is heard on any page. */
  markSubmitted: (meetingId: string, language: MeetingLanguageCode) => void
  clearSubmitted: (meetingId: string) => void
}

export const useReprocessLanguageStore = create<ReprocessLanguageStore>((set, get) => ({
  byMeeting: {},
  pendingIds: new Set(),
  submitted: {},

  update: (meetingId, patch) =>
    set((state) => ({
      byMeeting: {
        ...state.byMeeting,
        [meetingId]: { ...EMPTY_REPROCESS_LANGUAGE_STATE, ...state.byMeeting[meetingId], ...patch }
      }
    })),

  setPending: (meetingId, pending) =>
    set((state) => {
      const next = new Set(state.pendingIds)
      if (pending) next.add(meetingId)
      else next.delete(meetingId)
      return { pendingIds: next }
    }),

  markSubmitted: (meetingId, language) => {
    ensureOutcomeListener()
    set((state) => ({ submitted: { ...state.submitted, [meetingId]: language } }))
  },

  clearSubmitted: (meetingId) => {
    if (!(meetingId in get().submitted)) return
    set((state) => {
      const rest = { ...state.submitted }
      delete rest[meetingId]
      return { submitted: rest }
    })
  }
}))

/** The language whose engine is being prepared for any meeting, if one is. */
export function selectPreparingReprocessLanguage(
  state: Pick<ReprocessLanguageStore, 'byMeeting' | 'pendingIds'>
): MeetingLanguageCode | null {
  for (const meetingId of state.pendingIds) {
    const draft = state.byMeeting[meetingId]?.draft
    if (draft && !draft.ready) return draft.language
  }
  return null
}

type AdoptedListener = (meetingId: string, language: MeetingLanguageCode) => void
const adoptedListeners = new Set<AdoptedListener>()

/** Called when a reprocess in a picked language completes; returns the unsubscribe. */
export function subscribeToReprocessLanguageAdopted(listener: AdoptedListener): () => void {
  // Register the outcome listener before the page's own status listener, so an adopted language
  // invalidates in-flight detail reads before the page starts its refresh.
  ensureOutcomeListener()
  adoptedListeners.add(listener)
  return () => {
    adoptedListeners.delete(listener)
  }
}

// One listener for every meeting, whichever page is open when the outcome arrives.
// Registered when a language is first submitted and kept for the app's lifetime;
// it is replaced only if `window.electronAPI` itself is (tests).
let outcomeListener: { api: Window['electronAPI']; unsubscribe: () => void } | null = null

function ensureOutcomeListener(): void {
  const api = window.electronAPI
  if (outcomeListener?.api === api) return
  outcomeListener?.unsubscribe()
  outcomeListener = {
    api,
    unsubscribe: api.on('transcription:status-changed', (payload) => {
      const { submitted, clearSubmitted, update } = useReprocessLanguageStore.getState()
      const language = submitted[payload.meetingId]
      if (!language) return
      if (payload.status === 'complete' && payload.reprocessFailed !== true) {
        clearSubmitted(payload.meetingId)
        update(payload.meetingId, EMPTY_REPROCESS_LANGUAGE_STATE)
        for (const listener of adoptedListeners) listener(payload.meetingId, language)
      } else if (payload.status === 'failed' || payload.reprocessFailed === true) {
        // Main kept the recording's language; show that instead of the pick.
        clearSubmitted(payload.meetingId)
        update(payload.meetingId, { draft: null, failure: null, revertedFrom: language })
      }
    })
  }
}

/** Clears all state and the outcome listener, so tests start clean. */
export function resetReprocessLanguageStore(): void {
  outcomeListener?.unsubscribe()
  outcomeListener = null
  useReprocessLanguageStore.setState({ byMeeting: {}, pendingIds: new Set(), submitted: {} })
}
