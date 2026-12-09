import { create } from 'zustand'
import type { MessageKey } from '../../../shared/i18n'
import type { CurrentMeetingCandidate, RecordingSource } from '../../../shared/types'
import type { RecordingSelectionContext } from '../services/window-detection'

export type PickerDiagnosticTrigger = 'manual' | 'auto_record' | 'select_window'

/** The popover's first step asks "Which meeting is this?"; the second picks the window. */
export type RecordingPickerStep = 'meeting' | 'source'

/** The tie main asked about. `key` goes back with the pick. */
export interface MeetingChoice {
  key: string
  candidates: CurrentMeetingCandidate[]
  /** The window hint main was last given, so a refetch asks the same question. */
  windowHint: string | null
  /** The answer went stale once and was asked again; a second rejection is not asked about again. */
  refetched: boolean
}

interface RecordingPickerState {
  isOpen: boolean
  /** Bumped on every open and every close, so an answer awaited for one popover can tell it is stale. */
  generation: number
  step: RecordingPickerStep
  meetingChoice: MeetingChoice | null
  titleKey: MessageKey
  subtitleKey: MessageKey | null
  sources: RecordingSource[]
  detectedId: string | null
  suggestionLabelKey: MessageKey | null
  selectionContext: RecordingSelectionContext | null
  trigger: 'manual' | 'auto_record'
  /** Diagnostics only: ids in score order, the opening request and where the picker came from. */
  scoredSourceIds: string[]
  requestId: number | null
  diagnosticTrigger: PickerDiagnosticTrigger
  openPicker: (params: {
    step?: RecordingPickerStep
    meetingChoice?: MeetingChoice | null
    titleKey: MessageKey
    subtitleKey?: MessageKey | null
    sources: RecordingSource[]
    detectedId?: string | null
    suggestionLabelKey?: MessageKey | null
    selectionContext?: RecordingSelectionContext | null
    trigger?: 'manual' | 'auto_record'
    scoredSourceIds?: string[]
    requestId?: number | null
    diagnosticTrigger?: PickerDiagnosticTrigger
  }) => void
  closePicker: () => void
}

export const useRecordingPickerStore = create<RecordingPickerState>((set) => ({
  isOpen: false,
  generation: 0,
  step: 'source',
  meetingChoice: null,
  titleKey: 'recording.selectWindowToRecord',
  subtitleKey: null,
  sources: [],
  detectedId: null,
  suggestionLabelKey: null,
  selectionContext: null,
  trigger: 'manual',
  scoredSourceIds: [],
  requestId: null,
  diagnosticTrigger: 'manual',

  openPicker: ({
    step = 'source',
    meetingChoice = null,
    titleKey,
    subtitleKey = null,
    sources,
    detectedId = null,
    suggestionLabelKey = null,
    selectionContext = null,
    trigger = 'manual',
    scoredSourceIds = [],
    requestId = null,
    diagnosticTrigger = trigger
  }) =>
    set((state) => ({
      generation: state.generation + 1,
      isOpen: true,
      step,
      meetingChoice,
      titleKey,
      subtitleKey,
      sources,
      detectedId,
      suggestionLabelKey,
      selectionContext,
      trigger,
      scoredSourceIds,
      requestId,
      diagnosticTrigger
    })),

  closePicker: () =>
    set((state) => ({
      generation: state.generation + 1,
      isOpen: false,
      step: 'source',
      meetingChoice: null,
      subtitleKey: null,
      sources: [],
      detectedId: null,
      suggestionLabelKey: null,
      selectionContext: null,
      trigger: 'manual',
      scoredSourceIds: [],
      requestId: null,
      diagnosticTrigger: 'manual'
    }))
}))
