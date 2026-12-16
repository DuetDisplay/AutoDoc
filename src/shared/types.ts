import type { MemoryFailure } from './memory-failure'
import type { MeetingLanguageCode } from './meeting-language'
import type { CalendarMetaSnapshot } from './calendar-labels'

export type MeetingStatus = 'recording' | 'processing' | 'complete' | 'failed'

export type SegmentCategory =
  | 'decision'
  | 'action_item'
  | 'information'
  | 'discussion'
  | 'status_update'

export interface Meeting {
  id: string
  title: string
  startTime: number
  endTime: number | null
  calendarEventId: string | null
  recordingPath: string | null
  audioPath: string | null
  status: MeetingStatus
  createdAt: number
}

export interface Transcript {
  id: string
  meetingId: string
  speaker: string
  text: string
  startMs: number
  endMs: number
  confidence: number
}

export interface Segment {
  id: string
  meetingId: string
  category: SegmentCategory
  topic: string | null
  title: string
  content: string
  assignee: string | null
  deadline: string | null
  sourceStartMs: number
  sourceEndMs: number
  /** Grounded writer title for Next Steps; kept out of summary ranking and ownership. */
  actionContext?: {
    title: string
    sourceStartMs: number
    sourceEndMs: number
  }
}

export type AutoRecordMode = 'off' | 'once' | 'series'

export type CalendarProviderType = 'google' | 'microsoft' | 'local-outlook' | 'macos-calendar'

/**
 * Which calendar sources that read from another app on this computer can be offered here, from
 * `calendar:get-local-sources`. Each is false where the source cannot work: Local Outlook off
 * Windows or without classic Outlook installed, macOS Calendar (local) off macOS or without the
 * bundled helper.
 */
export interface LocalCalendarSources {
  localOutlook: boolean
  macosCalendar: boolean
}

export interface CalendarAccount {
  id: string
  provider: CalendarProviderType
  email: string
  connectedAt: number
  syncIssue?: 'unsupported-mailbox' | 'reconnect-required' | null
  /**
   * Calendars the user chose to read. `undefined` means the provider default
   * (Google: the primary calendar only, as before calendar choice existed). Never saved as [].
   */
  selectedCalendarIds?: string[]
  /**
   * Titles and colours of the account's calendars, so events can say where they come from.
   * Saved with the account; main-process only (never sent to the renderer).
   */
  calendarMeta?: CalendarMetaSnapshot
}

/**
 * Why Upcoming may not be showing a fresh read for an account:
 * - `outlook-closed`: Local Outlook could not be read because Outlook (classic) is not open.
 * - `outlook-not-ready`: Outlook (classic) is open but cannot be read until the user clicks into
 *   its window once.
 * - `sync-failed`: a temporary failure (any provider, including a Local Outlook read that failed
 *   for another reason than Outlook being closed).
 * - `primary-missing`: Google's primary calendar was deleted or is disabled for the user.
 * - `calendars-changed`: macOS Calendar only: every calendar the user chose is gone (an account was
 *   removed and added again), so nothing is read until they choose again. Needs no saved copy.
 */
export type CalendarStatusReason =
  | 'outlook-closed'
  | 'outlook-not-ready'
  | 'sync-failed'
  | 'primary-missing'
  | 'calendars-changed'

/**
 * A non-blocking, per-account notice for Upcoming. Held in memory only and recomputed on every
 * sync; the account keeps syncing (unlike `CalendarAccount.syncIssue`). Absent when the last
 * read succeeded.
 */
export interface CalendarAccountStatus {
  accountId: string
  provider: CalendarProviderType
  reason: CalendarStatusReason
  /** True when the account's events shown are an earlier read (saved or last good copy). */
  usingSavedCopy: boolean
  /** When that copy was read (epoch ms), or null when no copy is shown. */
  syncedAt: number | null
}

export type CalendarChoiceKind =
  | 'primary'
  | 'owned'
  | 'shared'
  | 'subscribed'
  | 'holiday'
  | 'birthday'
  | 'other'

/** One calendar the user can choose to include, as listed by the provider. */
export interface CalendarChoice {
  id: string
  title: string
  /** `#rrggbb`, or null when the provider gives no colour. */
  color: string | null
  /** Group heading in the picker: an account email or source name such as "iCloud". */
  sourceTitle: string | null
  kind: CalendarChoiceKind
  /** Whether the picker ticks this calendar when the account has no saved choice. */
  defaultSelected: boolean
}

export type CalendarChoiceList =
  | {
      status: 'ok'
      calendars: CalendarChoice[]
      selectedIds: string[]
      /**
       * macOS Calendar only: calendars were chosen before, but none of them exists any more (an
       * account was removed and added again, which gives its calendars new IDs). Nothing is read
       * until the user chooses again, so `selectedIds` is empty and the picker should say "Your
       * calendars changed. Choose again." Absent otherwise.
       */
      savedChoiceGone?: boolean
    }
  /** The account's sign-in doesn't allow listing calendars; reconnecting can grant it. */
  | { status: 'needs-reconnect' }
  /** The operating system denied calendar access. */
  | { status: 'permission-denied' }
  /** This provider has no calendar choice yet. */
  | { status: 'unsupported' }

export interface CalendarEvent {
  id: string // `{provider}_{externalId}` — unique across providers
  externalId: string // provider's native event ID
  accountId: string // which connected account owns this event
  provider: CalendarProviderType // source provider
  recurringEventId: string | null
  title: string
  startTime: number
  endTime: number
  isAllDay?: boolean
  attendees: string[]
  meetingUrl: string | null
  autoRecord: AutoRecordMode
  /** Stamped by main: this meeting's series is picked automatically when meetings overlap. */
  preferredSeries?: boolean
  syncedAt: number
  /** The calendar this event was read from, when the provider reads more than one. */
  calendarId?: string | null
  /** The iCalendar UID, when the provider exposes one. */
  iCalUid?: string | null
  /**
   * The user's own answer to this event. Missing means `unknown`, which counts for nothing
   * either way. `not-invited` means the event is on a calendar the user ticked (a colleague's)
   * and the user is neither an attendee nor the organizer. A personal event on the user's own
   * calendar is `accepted` with `isOrganizer`.
   */
  selfResponse?: CalendarSelfResponse
  /** The user organised this event. */
  isOrganizer?: boolean
  /**
   * Copies of this event from other sources that were removed as duplicates. Auto-record choices
   * made on a removed copy still apply to this event.
   */
  mergedFrom?: CalendarMergedEvent[]
  /** The organizer cancelled the event but the calendar still lists it. */
  isCancelled?: boolean
  /** A focus time, out-of-office or working-location block rather than a meeting. */
  isBlock?: boolean
  /**
   * Which calendar the event comes from, stamped by main on events sent to the renderer and to
   * detection (never saved): the calendar's title, else the account email, else the provider name.
   */
  calendarLabel?: string
  /** `#rrggbb` of the calendar, or a `var(--color-…)` token chosen by account; stamped like the label. */
  calendarColor?: string
}

/** What is kept of a duplicate that was removed: the keys auto-record may have been saved under. */
export interface CalendarMergedEvent {
  id: string
  recurringEventId: string | null
  /** The removed copy's iCalendar UID, when it had one. Absent in older shapes. */
  iCalUid?: string | null
}

export type CalendarSelfResponse =
  | 'accepted'
  | 'tentative'
  | 'needs-action'
  | 'declined'
  | 'not-invited'
  | 'unknown'

export interface MeetingSegments {
  decisions: Segment[]
  actionItems: Segment[]
  information: Segment[]
  discussion: Segment[]
  statusUpdates: Segment[]
}

export interface MeetingSegmentsWithCandidates extends MeetingSegments {
  /** Unaccepted Mac writer drafts; never include in canonical notes or summary ranking. */
  nextStepCandidates?: Segment[]
}

/** A canonical hash of a complete Notes V2 document. */
export type NotesRevision = `sha256:${string}`

/** A canonical hash of legacy `segments.json` content. */
export type LegacyNotesRevision = `legacy-sha256:${string}`

/** A canonical hash of the transcript from which a V2 document was generated. */
export type TranscriptRevision = `transcript-sha256:${string}`

/** A canonical hash of confirmed speaker labels used to generate a V2 document. */
export type NotesAttributionRevision = `notes-attribution-sha256:${string}`

/** Deterministic IDs used only inside the Notes V2 generation pipeline. */
export type NoteSourceId = `source:${string}`
export type NoteEvidenceId = `evidence:${string}`
export type NotesCacheSignature = `notes-cache-sha256:${string}`

export interface NoteSourceRange {
  startMs: number
  endMs: number
}

/**
 * `user-edited` means the retained ranges are original evidence, not proof of
 * the current user-authored wording. `legacy` is only produced by the adapter.
 */
export type PersistedNoteBlockProvenance = 'generated' | 'user-created' | 'user-edited'
export type NoteBlockProvenance = PersistedNoteBlockProvenance | 'legacy'

export interface NoteTextBlock<
  TProvenance extends NoteBlockProvenance = PersistedNoteBlockProvenance
> {
  text: string
  sources: NoteSourceRange[]
  provenance: TProvenance
}

export interface NoteItem<
  TProvenance extends NoteBlockProvenance = PersistedNoteBlockProvenance
> extends NoteTextBlock<TProvenance> {
  id: string
  title: string | null
  topic: string | null
  owner: string | null
  deadline: string | null
  /** Next-step checkbox. Optional on older documents; default false. */
  completed?: boolean
}

export interface NoteSection<
  TProvenance extends NoteBlockProvenance = PersistedNoteBlockProvenance,
  TItem extends NoteItem<TProvenance> = NoteItem<TProvenance>
> {
  id: string
  title: string
  summary: NoteTextBlock<TProvenance> | null
  keyPoints: TItem[]
  supportingDetails: TItem[]
}

export interface MeetingNotesContent<
  TProvenance extends NoteBlockProvenance = PersistedNoteBlockProvenance,
  TItem extends NoteItem<TProvenance> = NoteItem<TProvenance>
> {
  overview: NoteTextBlock<TProvenance> | null
  keyTakeaways: TItem[]
  sections: NoteSection<TProvenance, TItem>[]
  decisions: TItem[]
  nextSteps: TItem[]
}

export interface MeetingNotesV2 extends MeetingNotesContent {
  /** Generated once by the pipeline and preserved through manual edits. Local identity only. */
  generation?: import('./notes-feedback').NotesGeneration
  schemaVersion: 2
  meetingId: string
  /** Required for V2; a later transcript replacement makes its evidence stale. */
  sourceTranscriptRevision: TranscriptRevision
  /** Required for V2; a confirmed-speaker change makes attribution-bearing evidence stale. */
  sourceAttributionRevision: NotesAttributionRevision
  revision: NotesRevision
}

export interface LegacySegmentOrigin {
  adapterVersion: 1
  bucket: keyof MeetingSegments
  itemIndex: number
  segmentId: string | null
  meetingId: string | null
  category: SegmentCategory
  topic: string | null
  sourceStartMs: number
  sourceEndMs: number
}

export interface NormalizedNoteItem extends NoteItem<NoteBlockProvenance> {
  legacySource: LegacySegmentOrigin | null
}

interface NormalizedNotesBase extends MeetingNotesContent<NoteBlockProvenance, NormalizedNoteItem> {
  normalizedSchemaVersion: 1
  meetingId: string
}

/** Legacy notes cannot claim a V2 transcript binding, and V2 cannot carry a legacy revision. */
export type NormalizedNotes = NormalizedNotesBase &
  (
    | {
        source: { format: 'notes-v2'; schemaVersion: 2 }
        sourceTranscriptRevision: TranscriptRevision
        sourceAttributionRevision: NotesAttributionRevision
        revision: NotesRevision
      }
    | {
        source: { format: 'legacy-segments'; adapterVersion: 1 }
        sourceTranscriptRevision: null
        sourceAttributionRevision: null
        revision: LegacyNotesRevision
      }
  )

export type MeetingExportFormat = 'markdown' | 'pdf' | 'docx'

export interface MeetingExportRequest {
  meetingId: string
  format: MeetingExportFormat
}

export type MeetingExportFailureCode =
  | 'invalid-request'
  | 'nothing-to-export'
  | 'disk-full'
  | 'permission-denied'
  | 'render-failed'
  | 'write-failed'

export type MeetingExportResult =
  | { status: 'saved' }
  | { status: 'cancelled' }
  | { status: 'failed'; code: MeetingExportFailureCode }

export interface MeetingCopyNotesRequest {
  meetingId: string
}

export type MeetingCopyNotesFailureCode = 'invalid-request' | 'nothing-to-copy' | 'copy-failed'

export type MeetingCopyNotesResult =
  | { status: 'copied' }
  | { status: 'failed'; code: MeetingCopyNotesFailureCode }

/** Stable, serializable address for any semantic block in a normalized note document. */
export type NoteBlockRef =
  | { kind: 'overview' }
  | { kind: 'section-summary'; sectionId: string }
  | { kind: 'item'; itemId: string }

export type NoteBlockLocation =
  | 'overview'
  | 'key-takeaway'
  | 'section-summary'
  | 'key-point'
  | 'supporting-detail'
  | 'decision'
  | 'next-step'

export type NoteEvidenceStatus = 'current' | 'stale' | 'unknown'

export interface NormalizedNoteBlock {
  ref: NoteBlockRef
  revision: NotesRevision | LegacyNotesRevision
  sourceTranscriptRevision: TranscriptRevision | null
  sourceAttributionRevision: NotesAttributionRevision | null
  evidenceStatus: NoteEvidenceStatus
  location: NoteBlockLocation
  /** The section containing this block, where applicable. */
  sectionId: string | null
  sectionTitle: string | null
  title: string | null
  topic: string | null
  text: string
  owner: string | null
  deadline: string | null
  sources: NoteSourceRange[]
  provenance: NoteBlockProvenance
  legacySource: LegacySegmentOrigin | null
}

export interface OAuthTokens {
  access_token: string
  refresh_token?: string
  expiry_date?: number
  token_type?: string
  scope?: string
}

export type VideoStatus = 'processing' | 'ready' | 'failed'

export interface RecordingEntry {
  meetingId: string
  title: string
  date: number
  duration: number | null
  hasVideo: boolean
  hasAudio: boolean
  isFinalizing?: boolean
  videoStatus?: VideoStatus
  transcriptionStatus: TranscriptionStatus
}

export interface MeetingMetadata {
  sourceName: string | null
  startedAt: number
  stoppedAt: number
  durationSeconds: number
  /** Drives transcription routing and notes language. Missing legacy values resolve to English. */
  meetingLanguage?: MeetingLanguageCode
  isFinalizing?: boolean
  /**
   * The calendar event the recording was named after. A string is that event, null is "no
   * event" (the user chose none, or none was in progress), and a missing value is a recording
   * from before the choice was saved: it is matched by start time as before.
   */
  calendarEventId?: string | null
  calendarTitle?: string
  customTitle?: string
  notesReadyNotificationSentAt?: number
  videoProcessingFailed?: boolean
  videoStatus?: VideoStatus
  videoCaptureEndedEarly?: boolean
}

export interface RecordingSource {
  id: string
  name: string
  thumbnailDataUrl: string
  iconDataUrl?: string
}

export type RecordingIntent = 'meeting' | 'general'

/**
 * How a recording relates to the calendar: `event` is the selected event, `none` means the user
 * chose no meeting or no meeting was in progress, and `unknown` is no information (the
 * recording is matched by start time).
 */
export type CalendarLink = 'event' | 'none' | 'unknown'

/**
 * Why the event was chosen: the evidence, the auto-record flag, the user's pick, or a series the
 * user asked to pick automatically when meetings overlap.
 */
export type CalendarEventChoice = 'evidence' | 'auto_record' | 'user_picked' | 'preferred_series'

export interface RecordingTrackingContext {
  meetingSourceId: string | null
  meetingSourceName: string | null
  providerId: string | null
  recordingIntent: RecordingIntent
  /** Calendar event the renderer's selection context pointed at. */
  selectionEventId?: string | null
  /** With `event` the selection event names the recording; `none` saves "no event". */
  calendarLink?: CalendarLink
  eventChoice?: CalendarEventChoice | null
  /** Set by the main process from its own calendar cache; a value from the renderer is ignored. */
  calendarTitle?: string | null
}

export type RecordingChunkResult =
  | { status: 'written' }
  | { status: 'ignored' }
  | { status: 'failed'; code: string }

export interface RecordingState {
  isRecording: boolean
  meetingId: string | null
  startedAt: number | null
  sourceId: string | null
  sourceName: string | null
  /** Snapshotted for the active recording; null while idle. */
  meetingLanguage?: MeetingLanguageCode | null
  recordingIntent?: RecordingIntent | null
  trackedMeetingSourceId?: string | null
  trackedMeetingSourceName?: string | null
  trackedMeetingProviderId?: string | null
  /** The event the recording is named after: a string, null for none, undefined for unknown. */
  calendarEventId?: string | null
  /** Title of that event, resolved when the recording started. */
  calendarTitle?: string | null
  calendarLink?: CalendarLink
  eventChoice?: CalendarEventChoice | null
}

export interface RecordingPaths {
  meetingId: string
  dir: string
  video: string
  audio: string
}

export type OpenSupportEmailResult =
  | { status: 'opened' }
  | { status: 'copy-required'; address: string }
  | { status: 'unavailable' }

export type SupportEmailSurface = 'sidebar' | 'onboarding' | 'upcoming' | 'ai_notes'

export type CopySupportEmailResult =
  | { status: 'copied' }
  | { status: 'copy-failed' }
  | { status: 'unavailable' }

export type FeedbackPromptSurface = Extract<SupportEmailSurface, 'upcoming' | 'ai_notes'>
export type FeedbackPromptAppearance = 'initial' | 'reminder'
export type FeedbackPromptAction = 'later' | 'dismiss' | 'never'

export type FeedbackPromptQAScenario = 'reset' | 'initial' | 'reminder' | 'contacted' | 'never'

export interface FeedbackPromptQASnapshot {
  stateAvailable: boolean
  eligible: boolean
  kind: FeedbackPromptAppearance | null
  reason: string
  windowForegrounded: boolean
  supportAvailable: boolean
  state: {
    qualifyingSessionCount: number
    qualifyingSessionDates: string[]
    lastQualifiedSessionAt: number | null
    initialPromptShownAt: number | null
    reminderPromptShownAt: number | null
    contactInitiatedAt: number | null
    neverAskAgain: boolean
  } | null
}

export type FeedbackPromptReservationResponse =
  | {
      status: 'reserved'
      reservationId: string
      appearance: FeedbackPromptAppearance
    }
  | { status: 'suppressed' }

export type FeedbackPromptConfirmationResponse = { status: 'confirmed' } | { status: 'rejected' }

/** Renderer reports `<video>` / `<audio>` `error` for main-process logging and Sentry. */
export interface RecordingMediaPlayerErrorReport {
  meetingId: string
  kind: 'video' | 'audio'
  mediaErrorCode: number | null
  mediaErrorMessage: string | null
  currentSrc: string
  networkState: number
  readyState: number
}

export interface TranscriptionStatusPayload {
  meetingId: string
  status: TranscriptionStatus
  progress?: number
  errorCode?: string
  memoryFailure?: MemoryFailure
  backendLabel?: string
  etaSeconds?: number | null
  recordingDurationSec?: number | null
  reprocessFailed?: boolean
  /** True while and after this recording is transcribed on CPU after the GPU failed or lacked memory. */
  cpuFallback?: boolean
}

export type TranscriptionStatus =
  | 'pending'
  | 'queued'
  | 'downloading'
  | 'transcribing'
  | 'diarizing'
  | 'complete'
  | 'failed'

export interface SpeakerInfo {
  label: string
  /** Explicit names must never be translated, even if they match a default label. */
  customLabel?: boolean
  suggestions?: string[]
}

export type SpeakerMap = Record<string, SpeakerInfo>

export interface SegmentationStatusPayload {
  meetingId: string
  status: SegmentationStatus
  progress?: number
  errorCode?: string
  memoryFailure?: MemoryFailure
  userReason?: string
  notesLayout?: 'v1' | 'v2'
  groupingFallback?: boolean
  /** Only restates the status on disk after a job was interrupted; no notes work happened. */
  interrupted?: true
}

export type SegmentationActivity = 'waiting-for-local-ai'

export interface SegmentationActivityPayload {
  meetingId: string
  activity: SegmentationActivity | null
}

export interface SegmentationDiagnosticPayload {
  meetingId: string
  event:
    | 'ollama_low_memory_fallback_triggered'
    | 'ollama_low_memory_fallback_succeeded'
    | 'ollama_low_memory_fallback_failed'
  properties: Record<string, unknown>
}

export type SegmentationStatus =
  | 'pending'
  | 'queued'
  | 'downloading-model'
  | 'segmenting'
  | 'no-notes'
  | 'complete'
  | 'failed'

export interface OllamaSetupStatus {
  phase: 'starting' | 'downloading' | 'pulling' | 'ready' | 'error'
  percent: number
  /** Model name when phase is pulling (e.g. llama3.1 vs qwen3-embedding:0.6b). */
  pullModel?: string
  error?: string
  failedStep?: 'starting' | 'downloading' | 'pulling' | 'ready' | 'model_load'
}

export interface WhisperSetupStatus {
  meetingLanguage?: MeetingLanguageCode
  phase:
    | 'checking'
    | 'downloading-whisper'
    | 'downloading-ffmpeg'
    | 'downloading-model'
    | 'preparing-speaker-runtime'
    | 'installing-speaker-id'
    | 'downloading-speaker-model'
    | 'ready'
    | 'error'
  percent: number
  error?: string
  /** Set with `error` when the failure was caused by a full disk (e.g. extract/download ENOSPC). */
  errorKind?: 'disk-full'
  backend?:
    | 'mlx-whisper'
    | 'faster-whisper-cuda'
    | 'faster-whisper-cpu'
    | 'parakeet-gpu'
    | 'parakeet-cpu'
    | 'whisper-cpp'
    | 'canary-cpu'
    | 'canary-cuda'
    | 'whisper-turbo-cuda'
    | 'whisper-turbo-cpu'
    | 'whisper-turbo-vulkan'
  backendLabel?: string
  macProcessingProfileId?: 'mac-normal' | 'mac-low-spec'
  macProcessingProfileReason?: string
  windowsProcessingProfileId?: 'win-gpu' | 'win-cpu-normal' | 'win-low-spec'
  windowsProcessingProfileReason?: string
  notesModel?: string
  failedStep?:
    | 'downloading-whisper'
    | 'downloading-ffmpeg'
    | 'downloading-model'
    | 'preparing-speaker-runtime'
    | 'installing-speaker-id'
    | 'downloading-speaker-model'
    | 'ready'
}

export interface DiarizationSetupStatus {
  phase:
    | 'checking'
    | 'preparing-speaker-runtime'
    | 'installing-speaker-id'
    | 'downloading-speaker-model'
    | 'ready'
    | 'error'
  percent: number
  error?: string
  failedStep?:
    | 'preparing-speaker-runtime'
    | 'installing-speaker-id'
    | 'downloading-speaker-model'
    | 'ready'
}

export interface DetectionAutoRecordPayload {
  providerId: string | null
  hasCalendarEvent: boolean
  requestId: number
  eventId: string | null
  recurringEventId: string | null
  /** `event` when `eventId` names the recording, `none` when the user chose no meeting. */
  calendarLink: CalendarLink
  eventChoice: CalendarEventChoice | null
}

/** One meeting the user can pick in a chooser; the renderer shows it, main validates the pick. */
export interface CurrentMeetingCandidate {
  id: string
  title: string
  startTime: number
  endTime: number
  meetingUrl: string | null
  provider: CalendarProviderType
  /** Calendar title, account email or provider name; absent when main did not stamp the event. */
  calendarLabel?: string
  /** `#rrggbb` or a `var(--color-…)` token. */
  calendarColor?: string
}

/**
 * Answer to `detection:current-meeting`: which meeting the call or recording belongs to, from
 * the evidence main holds (naming mode: a meeting that starts within 10 minutes counts when the
 * call began inside that window).
 */
export interface CurrentMeetingSelection {
  kind: 'chosen' | 'ambiguous' | 'none'
  /** `event:<id>`, `ambiguous:<sorted ids>` or `none:<rule>`; send it back with the pick. */
  key: string
  /** The chosen event; null unless `kind` is `chosen`. */
  eventId: string | null
  /** Why a `chosen` event was chosen when it was not plain evidence (a preferred series). */
  eventChoice?: CalendarEventChoice
  /** At most three meetings, only when `kind` is `ambiguous`. */
  candidates: CurrentMeetingCandidate[]
  /** `ask`: show "Which meeting is this?". `event`: use `eventId`. `none`: record with no event. */
  calendarLink: CalendarLink | 'ask'
  /** The answer is ambiguous, main saw no native meeting app and was given no window hint: ask again with one. */
  needsWindowHint: boolean
}

/** `detection:meeting-picked`: the pick made in the manual chooser (`eventId` null is "None of these"). */
export interface MeetingPickedRequest {
  key: string
  eventId: string | null
}

export interface MeetingPickedResult {
  /** False when main did not offer that meeting; the banner is hidden either way. */
  accepted: boolean
}

export interface DetectionAutoStopPayload {
  reason: 'window_closed' | 'mic_idle' | 'provider_gone'
  sourceType: 'window' | 'screen'
  providerDetected: boolean
  meetingWindowVisible: boolean
  windowMissingPolls: number
  providerMissingPolls: number
  micSilentPolls: number
}

export interface DetectionAutoStopCancelledPayload extends DetectionAutoStopPayload {
  recoveredSignals: string[]
}

export interface AppRuntimeInfo {
  appVersion: string
  platform: NodeJS.Platform
  arch: string
  officialBuild: boolean
  qaBuild: boolean
  buildChannel: 'development' | 'official' | 'custom' | 'qa'
  storagePath: string
  whisperModel: string
  transcriptionBackend?: string
  ollamaModel: string
  ramBucket?: '8gb' | '16gb' | '32gb+'
  cpuClass?: 'low' | 'recommended'
  hasGpu?: boolean
}

export type AnalyticsLocalSignal =
  | 'onboarding_started'
  | 'onboarding_completed'
  | 'whisper_setup_completed'
  | 'ollama_setup_completed'
  | 'recording_completed'
  | 'notes_generated'
  | 'user_activated'

export interface AnalyticsState {
  installId: string
  firstLaunchDate: string
  lastDailyActiveDate: string | null
  sessionId: string | null
  sessionStartedAt: string | null
  onboardingStarted: boolean
  onboardingCompleted: boolean
  whisperSetupCompleted: boolean
  ollamaSetupCompleted: boolean
  setupCompleted: boolean
  firstRecordingCompleted: boolean
  firstNotesGenerated: boolean
  userActivated: boolean
  recordingsCompletedCount: number
  notesGeneratedCount: number
  firstSeenAppVersion: string | null
  lastSeenAppVersion: string | null
  pendingUpgradeFromVersion: string | null
  pendingUpgradeToVersion: string | null
}

export interface AnalyticsUpgradeTransition {
  previousVersion: string
  currentVersion: string
}

export interface AnalyticsUpdateDownload {
  version: string
  downloadedAt: string
}

export interface AnalyticsConsentSnapshot {
  days_since_first_launch: number
  onboarding_started: boolean
  onboarding_completed: boolean
  setup_completed: boolean
  first_recording_completed: boolean
  first_notes_generated: boolean
  user_activated: boolean
  recordings_completed_bucket: string
  notes_generated_bucket: string
}

export interface AnalyticsDailyActiveResult {
  tracked: boolean
  daysSinceFirstLaunch: number
}

export interface AnalyticsSessionStartResult {
  sessionId: string
  daysSinceFirstLaunch: number
}

export interface AnalyticsSessionEndResult {
  sessionId: string
  sessionDurationBucket: string
}

export interface AppStorageInfo {
  storagePath: string
  downloadedComponentsBytes: number
  recordingsBytes: number
  logsBytes: number
  otherLocalDataBytes: number
  totalBytes: number
}

/** Native saved-recording count metadata shown independently of model prose. */
export interface ChatCountSummary {
  count: number
  // Retained unchanged for the writer's native count history.
  filterDescription: string
  // Display metadata only; never added to the native tool's result or prompt.
  filter?: {
    from?: string
    through?: string
    title?: string
    participant?: string
    keyword?: string
    list?: boolean
  }
  scoped?: boolean
}
