import type { AskAiIndexStatus } from '../shared/ask-ai-index-status'
import type { ChatCountSummary, RecordingChunkResult } from '../shared/types'
import type { SpeechLicenseNotice } from '../shared/speech-licenses'
import type { MemoryFailure } from '../shared/memory-failure'
import type {
  NotesFeedbackRequest,
  NotesFeedbackResult,
  NotesFeedbackState
} from '../shared/notes-feedback'
import type {
  AnalyticsConsentSnapshot,
  AnalyticsDailyActiveResult,
  AnalyticsLocalSignal,
  AnalyticsSessionEndResult,
  AnalyticsSessionStartResult,
  AnalyticsState,
  AnalyticsUpgradeTransition,
  AnalyticsUpdateDownload,
  AutoRecordMode,
  CalendarAccount,
  CalendarAccountStatus,
  CalendarChoiceList,
  CalendarEvent,
  CalendarProviderType,
  LocalCalendarSources,
  RecordingEntry,
  RecordingSource,
  RecordingState,
  RecordingTrackingContext,
  RecordingPaths,
  RecordingMediaPlayerErrorReport,
  CopySupportEmailResult,
  FeedbackPromptAction,
  FeedbackPromptConfirmationResponse,
  FeedbackPromptQAScenario,
  FeedbackPromptQASnapshot,
  FeedbackPromptReservationResponse,
  FeedbackPromptSurface,
  OpenSupportEmailResult,
  SupportEmailSurface,
  Transcript,
  TranscriptionStatus,
  MeetingNotesContent,
  MeetingNotesV2,
  MeetingCopyNotesRequest,
  MeetingCopyNotesResult,
  MeetingExportRequest,
  MeetingExportResult,
  MeetingSegments,
  NotesRevision,
  SegmentationStatus,
  SpeakerMap,
  OllamaSetupStatus,
  WhisperSetupStatus,
  AppRuntimeInfo,
  AppStorageInfo,
  CurrentMeetingSelection,
  DetectionAutoRecordPayload,
  MeetingPickedRequest,
  MeetingPickedResult,
  DetectionAutoStopPayload,
  DetectionAutoStopCancelledPayload,
  TranscriptionStatusPayload,
  SegmentationActivity,
  SegmentationActivityPayload,
  SegmentationStatusPayload,
  SegmentationDiagnosticPayload,
  VideoStatus
} from '../shared/types'
import type { AppearanceMode } from '../shared/appearance'
import type { WhatsNewPending, WhatsNewRelease, WhatsNewVisibleLabel } from '../shared/whats-new'
import type {
  MeetingLanguageAvailability,
  MeetingLanguageCode,
  MeetingLanguageEngineState,
  WindowsMeetingLanguageAvailabilityInfo,
  WindowsMultilingualEngineReadyInfo
} from '../shared/meeting-language'
import type { UiLanguageCode } from '../shared/ui-language'
import type {
  E2EDetectionState,
  E2EFeedbackPromptDebugState,
  E2EFeedbackPromptFixture,
  E2EPermissionRequestState
} from '../shared/e2e'
import type { DiagnosticActionPayload } from '../shared/diagnostics'

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error'
  version?: string
  percent?: number
  error?: string
  /** Set with `error` when the update failed because the disk is full. */
  errorKind?: 'disk-full'
  installBlockedReason?: string
}

export interface SearchResult {
  meetingId: string
  title: string
  date: number
  matches: { type: 'transcript' | 'segment'; text: string; category?: string; startMs?: number }[]
}

export interface ChatHistoryMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatClarificationOption {
  meetingId: string
  title: string
  subtitle: string
  date: number
  sourceName: string | null
  calendarTitle: string | null
  slackChannel: string | null
  participants: string[]
  notePreview: string | null
  score: number
}

export interface ChatSourceCard {
  n: number
  meetingId: string
  title: string
  quote: string
  startMs: number | null
  category: string
}

export interface IpcSendEvents {
  'recording:quit-ready': [requestId: string, error?: string]
  'recording:audio-only-reminder': [title: string, body: string]
  'window:minimize': []
  'window:maximize': []
  'window:close': []
}

export interface IpcInvokeEvents {
  'app:get-version': []
  'app:time-zone-changed': [payload: { timeZone: string }]
  'app:get-speech-runtime-licenses': []
  'app:get-locale': []
  'prefs:get-ui-appearance-announcement-pending': []
  'prefs:dismiss-ui-appearance-announcement': []
  'prefs:get-ask-ai-beta-notice-pending': []
  'prefs:dismiss-ask-ai-beta-notice': []
  'prefs:get-meeting-language-announcement-pending': []
  'prefs:dismiss-meeting-language-announcement': []
  'prefs:get-onboarding-language-confirmed': []
  'prefs:confirm-onboarding-language': []
  'whisper:get-meeting-language-states': []
  'whisper:prepare-meeting-language': [language: MeetingLanguageCode]
  'app:get-runtime-info': []
  'app:get-storage-info': []
  'app:clear-downloaded-components': []
  'app:reset-local-data': []
  'analytics:get-state': []
  'analytics:record-local-signal': [signal: AnalyticsLocalSignal]
  'analytics:mark-daily-active': []
  'analytics:start-session': []
  'analytics:end-session': []
  'analytics:get-consent-snapshot': []
  'analytics:get-pending-upgrade': []
  'analytics:get-pending-update-download': []
  'analytics:acknowledge-update-download': [report: AnalyticsUpdateDownload]
  'analytics:release-update-download': []
  'analytics:acknowledge-upgrade': [transition: AnalyticsUpgradeTransition]
  'diagnostics:record-action': [payload: DiagnosticActionPayload]
  'diagnostics:clear-trail': []
  'support:get-availability': []
  'support:open-email': [surface: SupportEmailSurface]
  'support:copy-email': [surface: SupportEmailSurface]
  'github-star:reserve': []
  'github-star:confirm': [reservationId: string]
  'github-star:cancel': [reservationId: string]
  'github-star:open': []
  'whats-new:get-pending': []
  'whats-new:get-all': []
  'whats-new:mark-seen': []
  'whats-new:get-labels': []
  'whats-new:mark-label-seen': [itemId: string]
  'whats-new:open-release-notes': [version?: string]
  'whats-new:open-credit': [itemId: string]
  'feedback:observe-foreground': []
  'feedback:reserve-prompt': [surface: FeedbackPromptSurface]
  'feedback:confirm-prompt': [reservationId: string, surface: FeedbackPromptSurface]
  'feedback:cancel-prompt': [reservationId: string, surface: FeedbackPromptSurface]
  'feedback:record-action': [impressionId: string, action: FeedbackPromptAction]
  'qa:feedback-prompt:get-state': []
  'qa:feedback-prompt:set-scenario': [scenario: FeedbackPromptQAScenario]
  'calendar:get-local-sources': []
  'calendar:connect': [providerType: CalendarProviderType]
  'calendar:cancel-connect': []
  'calendar:open-local-outlook': []
  'calendar:local-outlook-available': []
  'calendar:list-calendars': [accountId: string]
  'calendar:set-selected-calendars': [accountId: string, calendarIds: string[]]
  'calendar:disconnect': [accountId: string]
  'calendar:get-accounts': []
  'calendar:get-events': []
  'calendar:get-status': []
  'calendar:sync': []
  'calendar:set-auto-record': [
    eventId: string,
    recurringEventId: string | null,
    mode: AutoRecordMode
  ]
  'calendar:set-preferred-series': [eventId: string, preferred: boolean]
  'permissions:check': []
  'permissions:request-microphone-access': []
  'permissions:open-settings': [panel: 'screen' | 'microphone' | 'calendars']
  'recording:list': []
  'recording:get-sources': []
  'recording:start': [
    sourceId: string,
    sourceName: string,
    trackingContext?: RecordingTrackingContext | null
  ]
  'recording:stop': []
  'recording:finalize-stop': [meetingId: string]
  'recording:get-state': []
  'recording:save-chunk': [
    meetingId: string,
    type: 'video' | 'mic' | 'system',
    chunk: ArrayBuffer,
    segmentIndex?: number
  ]
  'recording:save-segment-timing': [
    meetingId: string,
    type: 'video' | 'mic' | 'system',
    segmentIndex: number,
    offsetMs: number
  ]
  'recording:save-segment-end': [
    meetingId: string,
    type: 'video' | 'mic' | 'system',
    segmentIndex: number,
    endOffsetMs: number
  ]
  'recording:video-capture-ended-early': [meetingId: string]
  'recording:update-title': [meetingId: string, customTitle: string]
  'recording:delete': [meetingId: string]
  'recording:retry-video': [meetingId: string]
  'transcription:get-status': [meetingId: string]
  'transcription:get-memory-failure': [meetingId: string]
  'transcription:get-progress': [meetingId: string]
  'transcription:get-error-code': [meetingId: string]
  'transcription:get-cpu-fallback': [meetingId: string]
  'transcription:get-transcript': [meetingId: string]
  'transcription:retry': [
    meetingId: string,
    options?: { reprocess?: boolean; meetingLanguage?: MeetingLanguageCode }
  ]
  'transcription:get-reprocess-failure': [meetingId: string]
  'ollama:check-status': []
  'ollama:get-model': []
  'segmentation:get-status': [meetingId: string]
  'segmentation:get-memory-failure': [meetingId: string]
  'segmentation:get-error-code': [meetingId: string]
  'segmentation:get-progress': [meetingId: string]
  'segmentation:get-activity': [meetingId: string]
  'segmentation:get-segments': [meetingId: string]
  'segmentation:retry': [meetingId: string]
  'segmentation:save-segments': [meetingId: string, segments: MeetingSegments]
  'notes:get-v2': [meetingId: string]
  'notes-feedback:state': [meetingId: string, generationId: string]
  'notes-feedback:send': [request: NotesFeedbackRequest]
  'notes:set-next-step-completed': [meetingId: string, itemId: string, completed: boolean]
  'notes:write-v2': [
    meetingId: string,
    content: MeetingNotesContent,
    expectedRevision: NotesRevision
  ]
  'meeting:export': [request: MeetingExportRequest]
  'meeting:copy-notes': [request: MeetingCopyNotesRequest]
  'recording:get-media': [meetingId: string]
  'recording:report-media-player-error': [payload: RecordingMediaPlayerErrorReport]
  'recording:get-detail': [meetingId: string]
  'search:query': [query: string]
  'chat:send': [question: string]
  'chat:new': []
  'chat:activity': [typedAt: number]
  'chat:close': []
  'chat:notes-work': []
  'chat:cancel': [requestId: string]
  'chat:send-stream': [
    requestId: string,
    question: string,
    history?: ChatHistoryMessage[],
    scopedMeetingIds?: string[],
    searchAll?: boolean
  ]
  'chat:availability': []
  'chat:index-status': []
  'chat:inventory-count': []
  'chat:warmup': []
  'chat:select-recording-stream': [
    requestId: string,
    meetingId: string,
    question: string,
    history?: ChatHistoryMessage[]
  ]
  'detection:dismiss': []
  'detection:source-selection-required': [requestId: number]
  'detection:auto-record-started': [requestId: number]
  /** `windowHint`: the meeting app the renderer read from the window it would record. */
  'detection:current-meeting': [windowHint?: string | null]
  'detection:meeting-picked': [request: MeetingPickedRequest]
  'speakers:get': [meetingId: string]
  'speakers:rename': [meetingId: string, speakerId: string, newLabel: string]
  'prefs:get-onboarding-complete': []
  'prefs:set-onboarding-complete': []
  'prefs:get-onboarding-step': []
  'prefs:set-onboarding-step': [step: number]
  'prefs:get-onboarding-permission-settings-opened': [panel: 'microphone' | 'screen']
  'prefs:set-onboarding-permission-settings-opened': [
    panel: 'microphone' | 'screen',
    opened: boolean
  ]
  'prefs:get-launch-at-login': []
  'prefs:set-launch-at-login': [enabled: boolean]
  'prefs:get-analytics-consent': []
  'prefs:set-analytics-consent': [enabled: boolean]
  'prefs:get-diagnostic-log-upload-consent': []
  'prefs:set-diagnostic-log-upload-consent': [enabled: boolean]
  'prefs:get-video-watermark-visible': []
  'prefs:set-video-watermark-visible': [visible: boolean]
  'prefs:get-appearance': []
  'prefs:set-appearance': [appearance: AppearanceMode]
  'prefs:get-ui-language': []
  'prefs:set-ui-language': [language: UiLanguageCode]
  'prefs:get-meeting-language': []
  'prefs:get-meeting-language-availability': []
  'prefs:set-meeting-language': [language: MeetingLanguageCode]
  'prefs:get-experimental-speaker-diarization': []
  'prefs:set-experimental-speaker-diarization': [enabled: boolean]
  'prefs:get-low-spec-mac-processing-banner-dismissed': []
  'prefs:set-low-spec-mac-processing-banner-dismissed': [dismissed: boolean]
  'prefs:get-notes-engine-upgrade-eligible': []
  'prefs:get-notes-engine-ready-dismissed': []
  'prefs:set-notes-engine-ready-dismissed': [dismissed: boolean]
  'ollama:get-setup-status': []
  'ollama:retry-setup': []
  'whisper:get-setup-status': []
  'whisper:retry-setup': []
  'whisper:get-windows-meeting-language-availability': [language: MeetingLanguageCode]
  'whisper:ensure-windows-multilingual-engine': [language: MeetingLanguageCode]
  'e2e:set-whisper-status': [status: WhisperSetupStatus]
  'e2e:set-ollama-status': [status: OllamaSetupStatus]
  'e2e:get-detection-state': []
  'e2e:get-permission-request-state': []
  'e2e:set-detection-state': [state: Partial<E2EDetectionState>]
  'e2e:set-feedback-prompt-fixture': [fixture: E2EFeedbackPromptFixture]
  'e2e:get-feedback-prompt-debug': []
  'e2e:detection-poll': [advanceMs?: number]
  'e2e:trigger-main-error': []
  'e2e:trigger-notes-ready-notification': [
    options?: {
      meetingId?: string
      title?: string
      status?: 'complete' | 'failed'
      allowRepeat?: boolean
    }
  ]
  'updater:get-status': []
  'updater:check': []
  'updater:install': []
}

export interface IpcInvokeReturns {
  'app:get-version': string
  'app:time-zone-changed': boolean
  'app:get-speech-runtime-licenses': SpeechLicenseNotice[]
  'app:get-locale': string
  'prefs:get-ui-appearance-announcement-pending': boolean
  'prefs:dismiss-ui-appearance-announcement': void
  'prefs:get-ask-ai-beta-notice-pending': boolean
  'prefs:dismiss-ask-ai-beta-notice': void
  'prefs:get-meeting-language-announcement-pending': boolean
  'prefs:dismiss-meeting-language-announcement': void
  'prefs:get-onboarding-language-confirmed': boolean
  'prefs:confirm-onboarding-language': void
  'whisper:get-meeting-language-states': Partial<
    Record<MeetingLanguageCode, MeetingLanguageEngineState>
  >
  'whisper:prepare-meeting-language': void
  'app:get-runtime-info': AppRuntimeInfo
  'app:get-storage-info': AppStorageInfo
  'app:clear-downloaded-components': AppStorageInfo
  'app:reset-local-data': void
  'analytics:get-state': AnalyticsState
  'analytics:record-local-signal': boolean
  'analytics:mark-daily-active': AnalyticsDailyActiveResult
  'analytics:start-session': AnalyticsSessionStartResult
  'analytics:end-session': AnalyticsSessionEndResult | null
  'analytics:get-consent-snapshot': AnalyticsConsentSnapshot
  'analytics:get-pending-upgrade': AnalyticsUpgradeTransition | null
  'analytics:get-pending-update-download': AnalyticsUpdateDownload | null
  'analytics:acknowledge-update-download': boolean
  'analytics:release-update-download': void
  'analytics:acknowledge-upgrade': boolean
  'diagnostics:record-action': void
  'diagnostics:clear-trail': void
  'support:get-availability': boolean
  'support:open-email': OpenSupportEmailResult
  'support:copy-email': CopySupportEmailResult
  'github-star:reserve': string | null
  'github-star:confirm': boolean
  'github-star:cancel': void
  'github-star:open': boolean
  'whats-new:get-pending': WhatsNewPending
  'whats-new:get-all': WhatsNewRelease[]
  'whats-new:mark-seen': void
  'whats-new:get-labels': WhatsNewVisibleLabel[]
  'whats-new:mark-label-seen': void
  'whats-new:open-release-notes': boolean
  'whats-new:open-credit': boolean
  'feedback:observe-foreground': void
  'feedback:reserve-prompt': FeedbackPromptReservationResponse
  'feedback:confirm-prompt': FeedbackPromptConfirmationResponse
  'feedback:cancel-prompt': boolean
  'feedback:record-action': boolean
  'qa:feedback-prompt:get-state': FeedbackPromptQASnapshot | null
  'qa:feedback-prompt:set-scenario': FeedbackPromptQASnapshot | null
  'calendar:connect': CalendarAccount
  'calendar:cancel-connect': void
  'calendar:open-local-outlook': { ok: boolean }
  'calendar:local-outlook-available': { available: boolean }
  'calendar:list-calendars': CalendarChoiceList
  'calendar:set-selected-calendars': CalendarAccount
  'calendar:disconnect': void
  'calendar:get-accounts': CalendarAccount[]
  'calendar:get-events': CalendarEvent[]
  'calendar:get-status': CalendarAccountStatus[]
  'calendar:sync': CalendarEvent[]
  'calendar:set-auto-record': void
  'calendar:set-preferred-series': void
  'calendar:get-local-sources': LocalCalendarSources
  'permissions:check': { screen: boolean; microphone: boolean }
  'permissions:request-microphone-access': boolean
  'permissions:open-settings': void
  'recording:list': RecordingEntry[]
  'recording:get-sources': RecordingSource[]
  'recording:start': RecordingPaths
  'recording:stop': { meetingId: string; startedAt: number; sourceName: string | null }
  'recording:finalize-stop': void
  'recording:get-state': RecordingState
  'recording:save-chunk': RecordingChunkResult
  'recording:save-segment-timing': void
  'recording:save-segment-end': void
  'recording:video-capture-ended-early': void
  'recording:update-title': void
  'recording:delete': { status: 'deleted' | 'busy' }
  'recording:retry-video': void
  'transcription:get-status': TranscriptionStatus
  'transcription:get-memory-failure': MemoryFailure | undefined
  'transcription:get-progress': number | undefined
  'transcription:get-error-code': string | undefined
  'transcription:get-cpu-fallback': boolean
  'transcription:get-transcript': Transcript[]
  'transcription:retry': void
  'transcription:get-reprocess-failure': boolean
  'ollama:check-status': boolean
  'ollama:get-model': string
  'segmentation:get-status': SegmentationStatus
  'segmentation:get-memory-failure': MemoryFailure | undefined
  'segmentation:get-error-code': string | undefined
  'segmentation:get-progress': number | undefined
  'segmentation:get-activity': SegmentationActivity | null
  'segmentation:get-segments': MeetingSegments | null
  'notes:get-v2': MeetingNotesV2 | null
  'notes-feedback:state': NotesFeedbackState
  'notes-feedback:send': NotesFeedbackResult
  'notes:set-next-step-completed': MeetingNotesV2 | null
  'notes:write-v2': MeetingNotesV2
  'meeting:export': MeetingExportResult
  'meeting:copy-notes': MeetingCopyNotesResult
  'segmentation:retry': void
  'segmentation:save-segments': void
  'recording:get-media': {
    hasVideo: boolean
    hasAudio: boolean
    audioFile?: string
    videoStatus?: VideoStatus
    mediaBaseUrl?: string
  }
  'recording:report-media-player-error': void
  'recording:get-detail': {
    title: string
    sourceName: string | null
    date: number
    durationSeconds: number | null
    isFinalizing?: boolean
    meetingLanguage?: MeetingLanguageCode
    deleteBlocked?: boolean
    videoProcessingFailed?: boolean
    videoStatus?: VideoStatus
    videoCaptureEndedEarly?: boolean
  }
  'search:query': SearchResult[]
  'chat:send': string
  'chat:new': void
  'chat:activity': void
  'chat:close': void
  'chat:notes-work': Array<{ meetingId: string; title: string }>
  'chat:cancel': void
  'chat:send-stream': void
  'chat:availability': boolean
  'chat:index-status': AskAiIndexStatus
  'chat:inventory-count': number
  'chat:warmup': { warmed: boolean; reason?: string }
  'chat:select-recording-stream': void
  'detection:dismiss': void
  'detection:source-selection-required': void
  'detection:auto-record-started': void
  'detection:current-meeting': CurrentMeetingSelection
  'detection:meeting-picked': MeetingPickedResult
  'speakers:get': SpeakerMap
  'speakers:rename': void
  'prefs:get-onboarding-complete': boolean
  'prefs:set-onboarding-complete': void
  'prefs:get-onboarding-step': number
  'prefs:set-onboarding-step': void
  'prefs:get-onboarding-permission-settings-opened': boolean
  'prefs:set-onboarding-permission-settings-opened': void
  'prefs:get-launch-at-login': boolean
  'prefs:set-launch-at-login': void
  'prefs:get-analytics-consent': boolean | null
  'prefs:set-analytics-consent': void
  'prefs:get-diagnostic-log-upload-consent': boolean
  'prefs:set-diagnostic-log-upload-consent': void
  'prefs:get-video-watermark-visible': boolean
  'prefs:set-video-watermark-visible': void
  'prefs:get-appearance': AppearanceMode
  'prefs:set-appearance': void
  'prefs:get-ui-language': UiLanguageCode
  'prefs:set-ui-language': void
  'prefs:get-meeting-language': MeetingLanguageCode
  'prefs:get-meeting-language-availability': MeetingLanguageAvailability
  'prefs:set-meeting-language': void
  'prefs:get-experimental-speaker-diarization': boolean
  'prefs:set-experimental-speaker-diarization': void
  'prefs:get-low-spec-mac-processing-banner-dismissed': boolean
  'prefs:set-low-spec-mac-processing-banner-dismissed': void
  'prefs:get-notes-engine-upgrade-eligible': boolean
  'prefs:get-notes-engine-ready-dismissed': boolean
  'prefs:set-notes-engine-ready-dismissed': void
  'ollama:get-setup-status': OllamaSetupStatus
  'ollama:retry-setup': void
  'whisper:get-setup-status': WhisperSetupStatus
  'whisper:retry-setup': void
  'whisper:get-windows-meeting-language-availability': WindowsMeetingLanguageAvailabilityInfo
  'whisper:ensure-windows-multilingual-engine': WindowsMultilingualEngineReadyInfo
  'e2e:set-whisper-status': void
  'e2e:set-ollama-status': void
  'e2e:get-detection-state': E2EDetectionState
  'e2e:get-permission-request-state': E2EPermissionRequestState
  'e2e:set-detection-state': E2EDetectionState
  'e2e:set-feedback-prompt-fixture': boolean
  'e2e:get-feedback-prompt-debug': E2EFeedbackPromptDebugState
  'e2e:detection-poll': void
  'e2e:trigger-main-error': void
  'e2e:trigger-notes-ready-notification': string
  'updater:get-status': UpdateStatus
  'updater:check': void
  'updater:install': { blockedReason?: string }
}

export interface IpcOnEvents {
  'chat:availability-changed': [available: boolean]
  'chat:index-status-changed': [status: AskAiIndexStatus]
  'recording:prepare-to-quit': [requestId: string]
  'recording:status-changed': [state: RecordingState]
  'recording:entry-updated': [payload: { meetingId: string }]
  'calendar:events-updated': [events: CalendarEvent[]]
  // Full list of per-account notices, sent whenever it changes. May arrive before or after the
  // events it relates to; use `calendar:get-status` for the current list on mount.
  'calendar:status-updated': [statuses: CalendarAccountStatus[]]
  // Full account list, sent when an account changes without the user acting on it: it was marked
  // as needing a reconnect, or resumed by itself when macOS Calendar access came back.
  'calendar:accounts-updated': [accounts: CalendarAccount[]]
  'calendar:connection-changed': [connected: boolean]
  'transcription:status-changed': [payload: TranscriptionStatusPayload]
  'segmentation:status-changed': [payload: SegmentationStatusPayload]
  'segmentation:activity-changed': [payload: SegmentationActivityPayload]
  'segmentation:diagnostic-event': [payload: SegmentationDiagnosticPayload]
  'detection:meeting-detected': [payload: { title: string; body: string }]
  'detection:auto-record': [payload: DetectionAutoRecordPayload]
  'detection:select-window': [payload: DetectionAutoRecordPayload]
  'notes:open-meeting': [payload: { meetingId: string }]
  'detection:mic-inactive': [payload: Record<string, never>]
  'detection:auto-stop': [payload: DetectionAutoStopPayload]
  'detection:auto-stop-cancelled': [payload: DetectionAutoStopCancelledPayload]
  'chat:chunk': [payload: { requestId: string; content: string }]
  'chat:sources': [
    payload: { requestId: string; sources: ChatSourceCard[]; inventoryCount: number }
  ]
  'chat:count-result': [payload: { requestId: string; summary: ChatCountSummary }]
  'chat:done': [
    payload: {
      requestId: string
      content: string
      clarificationOptions?: ChatClarificationOption[]
      offerSearchAll?: boolean
      sources?: ChatSourceCard[]
      inventoryCount?: number
    }
  ]
  'chat:error': [payload: { requestId: string; error: string }]
  'chat:canceled': [payload: { requestId: string }]
  'ollama:setup-progress': [status: OllamaSetupStatus]
  'whisper:setup-progress': [status: WhisperSetupStatus]
  'updater:status': [status: UpdateStatus]
  'updater:open-settings': []
  'prefs:analytics-consent-changed': [enabled: boolean]
  'prefs:diagnostic-log-upload-consent-changed': [enabled: boolean]
  'prefs:video-watermark-visible-changed': [visible: boolean]
  'prefs:appearance-changed': [appearance: AppearanceMode]
  'prefs:ui-language-changed': [language: UiLanguageCode]
  'prefs:experimental-speaker-diarization-changed': [enabled: boolean]
  'feedback:contact-initiated': [surface: SupportEmailSurface]
  'feedback:critical-ui-changed': [suppressed: boolean]
  'e2e:track-analytics-event': [payload: { event: string; properties?: Record<string, unknown> }]
}
