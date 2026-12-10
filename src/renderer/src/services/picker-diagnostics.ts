import { recordPersistentDiagnosticAction } from './diagnostic-trail'
import type { PickerDiagnosticTrigger } from '../stores/recording-picker'

// Booleans and counts only: no calendar event ids. Window and event titles must never be logged here.

// Diagnostics must never get in the way of the user picking a window.
function safeRecord(action: string, details: Record<string, unknown>): void {
  try {
    recordPersistentDiagnosticAction({ category: 'recording', action, details })
  } catch {
    // Ignore: the picker keeps working without the log line.
  }
}

export function logPickerOpened(params: {
  trigger: PickerDiagnosticTrigger
  requestId: number | null
  hasEventId: boolean
  sourceCount: number
  suggestionHighlighted: boolean
  /** Only set for the "Which meeting is this?" step. */
  step?: 'meeting'
}): void {
  safeRecord('recording_picker_opened', { ...params })
}

export function logPickerResult(params: {
  trigger: PickerDiagnosticTrigger
  requestId: number | null
  hasEventId: boolean
  result: 'picked' | 'cancelled'
  /** Index of the picked source in the scored list, or null when it was not scored. */
  pickedIndex?: number | null
  pickedWasSuggested?: boolean
  sourceType?: 'window' | 'screen'
  /** Only set for the "Which meeting is this?" step. */
  step?: 'meeting'
  /** How many meetings were offered (meeting step only). */
  choiceCount?: number
}): void {
  safeRecord('recording_picker_result', { ...params })
}

export function logWindowHintInferred(params: {
  appId: string | null
  distinctApps: number
  windowsConsidered: number
}): void {
  // Name the fields so nothing else (such as window names) can ever ride along.
  safeRecord('recording_window_hint_inferred', {
    appId: params.appId,
    distinctApps: params.distinctApps,
    windowsConsidered: params.windowsConsidered
  })
}
