import type {
  CalendarAccount,
  CalendarAccountStatus,
  CalendarChoice,
  CalendarEvent,
  OllamaSetupStatus,
  RecordingSource,
  WhisperSetupStatus
} from './types'

export interface E2EDetectionWindowSource {
  id: string
  name: string
}

export interface E2EDetectionState {
  providerActiveIds: string[]
  micActive: boolean | null
  windowSources: E2EDetectionWindowSource[]
}

export interface E2EPermissionRequestState {
  microphoneRequests: number
}

export type E2EFeedbackPromptFixture =
  | 'ineligible'
  | 'initial-eligible'
  | 'reminder-eligible'
  | 'never-ask-again'
  | 'contact-initiated'

export interface E2EFeedbackPromptDebugState {
  eligible: boolean
  kind: 'initial' | 'reminder' | null
  reason: string
  windowForegrounded: boolean
  supportAvailable: boolean
}

export interface E2EScenario {
  platform?: 'darwin' | 'win32'
  permissions?: {
    microphone?: boolean
    screen?: boolean
  }
  permissionRequests?: {
    microphone?: boolean
  }
  whisper?: {
    status?: WhisperSetupStatus
    retryStatus?: WhisperSetupStatus
    retryStatuses?: WhisperSetupStatus[]
  }
  ollama?: {
    status?: OllamaSetupStatus
    retryStatus?: OllamaSetupStatus
    retryStatuses?: OllamaSetupStatus[]
  }
  calendar?: {
    accounts?: CalendarAccount[]
    events?: CalendarEvent[]
    /** What `calendar:get-status` returns (the per-account Upcoming notices). */
    statuses?: CalendarAccountStatus[]
    /** Calendars the picker lists for an account, keyed by account ID. */
    calendarChoices?: Record<string, CalendarChoice[]>
    connectSucceeds?: boolean
    // redesign P5
    /** How a failed connect is explained (only with `connectSucceeds: false`); default generic. */
    connectError?: 'permission-denied' | 'not-answered' | 'outlook-starting' | 'outlook-not-ready'
    /** What `calendar:open-local-outlook` answers; nothing is ever launched under e2e. */
    openOutlookOk?: boolean
  }
  recording?: {
    sources?: RecordingSource[]
  }
  detection?: Partial<E2EDetectionState>
}
