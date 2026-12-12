import { BrowserWindow, desktopCapturer } from 'electron'
import { execFile } from 'child_process'
import { BROWSER_PATTERNS, MEETING_APP_PATTERNS } from '../../shared/constants'
import type {
  CalendarEvent,
  CalendarEventChoice,
  CalendarLink,
  CurrentMeetingCandidate,
  CurrentMeetingSelection,
  DetectionAutoRecordPayload,
  MeetingPickedResult
} from '../../shared/types'
import {
  isEligibleMeeting,
  selectCurrentMeeting,
  type CalendarSelection
} from '../../shared/calendar-selection'
import { meetingAppFromUrl } from '../../shared/meeting-app'
import { dateLocaleForUiLanguage, UI_LANGUAGE_CODES } from '../../shared/ui-language'
import { translate, type MessageKey } from '../../shared/i18n'
import { formatTimeRange } from '../../shared/time-range'
import type { RecordingService } from './recording'
import {
  showNotificationWindow,
  hideNotificationWindow,
  type NotificationChoiceItem,
  type NotificationKind
} from '../notification-window'
import {
  getEventSeriesPick,
  getEventSeriesPickFrom,
  isEventAutoRecordEnabled,
  isSeriesEvent,
  readSeriesPicks,
  setEventSeriesPick,
  type SeriesPick
} from './auto-record-store'
import { republishCalendarLabels } from './calendar-label-refresh'
import { getActiveCaptureProcessIdsMac } from './mac-meeting-detector'
import { getActiveCaptureProcessIdsWindows } from './windows-meeting-detector'
import { logAutodocEvent, logAutodocFailure } from './autodoc-log'
import { getE2EDetectionState } from './e2e-fixtures'
import { focusMainWindow, getMainWindow } from './main-window'
import { getMainUiLanguage, tMain } from './ui-locale'

const PROVIDER_FALLBACK_LABEL_KEYS: Partial<Record<CalendarEvent['provider'], MessageKey>> = {
  google: 'upcoming.googleCalendar',
  microsoft: 'upcoming.microsoftOutlook',
  'local-outlook': 'calendar.providerLocalOutlook',
  'macos-calendar': 'calendar.providerMacos'
}
const POLL_INTERVAL_MS = 3_000
const EVENT_WINDOW_MS = 10 * 60_000 // Suppress pre-start prompts when an event begins within 10 minutes
const AUTO_STOP_GRACE_MS = 30_000
const AUTO_STOP_CONFIRM_MS = 6_000
const AUTO_RECORD_START_GRACE_MS = 15_000 // Suppress duplicate prompts while start is in flight
const WINDOW_MISSING_POLLS_THRESHOLD = 2
const PROVIDER_MISSING_POLLS_THRESHOLD = 2
const MEETING_WINDOW_MISSING_POLLS_THRESHOLD = 3
const MEETING_CHOICE_TIMEOUT_MS = 120_000 // An unanswered chooser counts as a dismiss
const MAX_MEETING_CHOICES = 3
const NAMING_WINDOW_MS = 10 * 60_000
const CURRENT_MEETING_OBSERVATION_TIMEOUT_MS = 1_500
const MAX_OFFERED_KEYS = 8
// The "Always pick it" question waits a moment after a pick, so the recording starts first and
// the chooser has closed; it then goes away on its own, which counts as no decision.
const SERIES_OFFER_DELAY_MS = 400
const SERIES_OFFER_TIMEOUT_MS = 20_000
// How long a pick made in the app waits for its recording to really start (the window picker
// may be open) before the question is dropped.
const SERIES_OFFER_START_WAIT_MS = 120_000
const isE2E = process.env.AUTODOC_E2E === '1'

type BannerKind = 'start_prompt' | 'select_window' | 'recording_started' | 'meeting_choice'
type DetectionDecision = 'skip' | 'prompt' | 'auto_record'

type AutoStopReason = 'window_closed' | 'mic_idle' | 'provider_gone'

interface AutoStopPendingState {
  reason: AutoStopReason
  startedAt: number
}

interface AutoStopSnapshot {
  sourceType: 'window' | 'screen'
  providerDetected: boolean
  meetingWindowVisible: boolean
  strongMeetingWindowVisible: boolean
  windowMissingPolls: number
  providerMissingPolls: number
  micSilentPolls: number
}

interface MeetingWindowObservation {
  visible: boolean
  strongVisible: boolean
  diagnostics?: Record<string, unknown>
}

interface MeetingProviderObservation {
  provider: MeetingProvider | null
  activeIds: string[]
  detector: 'mac_helper' | 'windows_helper' | 'unsupported'
}

interface MeetingProvider {
  id: string
  name: string
  identifiers: readonly string[]
  titleTokens: readonly string[]
  genericWindowTitles: readonly string[]
}

const MEETING_PROVIDERS: readonly MeetingProvider[] = [
  {
    id: 'zoom',
    name: 'Zoom',
    identifiers: ['zoom', 'zoom.exe', 'us.zoom.xos'],
    titleTokens: ['zoom'],
    genericWindowTitles: ['zoom', 'zoom workplace', 'zoom meetings']
  },
  {
    id: 'teams',
    name: 'Microsoft Teams',
    identifiers: [
      'teams',
      'teams.exe',
      'ms-teams',
      'ms-teams.exe',
      'com.microsoft.teams',
      'com.microsoft.teams2'
    ],
    titleTokens: ['microsoft', 'teams'],
    genericWindowTitles: ['teams', 'microsoft teams']
  },
  {
    id: 'slack',
    name: 'Slack',
    identifiers: ['slack', 'slack.exe', 'com.tinyspeck.slackmacgap'],
    titleTokens: ['slack'],
    genericWindowTitles: ['slack']
  },
  {
    id: 'webex',
    name: 'Webex',
    identifiers: ['webex', 'webex.exe', 'ciscowebexstart', 'com.cisco.webexmeetingsapp'],
    titleTokens: ['webex', 'cisco'],
    genericWindowTitles: ['webex', 'webex meetings', 'cisco webex meetings']
  },
  {
    id: 'discord',
    name: 'Discord',
    identifiers: ['discord', 'discord.exe', 'com.hnc.discord'],
    titleTokens: ['discord'],
    genericWindowTitles: ['discord']
  }
]

// Browser bundle ids / process names (lowercase) that hold the mic during a web meeting; channel builds match by prefix.
const BROWSER_CAPTURE_IDENTIFIERS: readonly string[] = [
  'com.google.chrome',
  'com.apple.safari',
  'com.apple.webkit.gpu',
  'org.mozilla.firefox',
  'com.microsoft.edgemac',
  'com.brave.browser',
  'company.thebrowser.browser',
  'com.operasoftware.opera',
  'com.vivaldi.vivaldi',
  'org.chromium.chromium',
  'org.mozilla.firefoxdeveloperedition',
  'org.mozilla.nightly',
  'com.apple.safaritechnologypreview',
  'company.thebrowser.dia',
  'chrome.exe',
  'msedge.exe',
  'firefox.exe',
  'brave.exe',
  'opera.exe',
  'vivaldi.exe',
  'arc.exe',
  'zen.exe'
]

function normalize(value: string): string {
  return value.trim().toLowerCase()
}

function hasBrowserCapture(ids: string[]): boolean {
  return ids.some((id) => {
    const normalizedId = normalize(id)
    return BROWSER_CAPTURE_IDENTIFIERS.some(
      (browser) => normalizedId === browser || normalizedId.startsWith(`${browser}.`)
    )
  })
}

function matchProviderFromIds(ids: string[]): MeetingProvider | null {
  for (const id of ids) {
    const normalizedId = normalize(id)
    const matched = MEETING_PROVIDERS.find((provider) =>
      provider.identifiers.includes(normalizedId)
    )
    if (matched) return matched
  }

  return null
}

function getMeetingProviderById(providerId: string | null | undefined): MeetingProvider | null {
  if (!providerId) return null
  return MEETING_PROVIDERS.find((provider) => provider.id === providerId) ?? null
}

function tokenizeTitle(value: string): string[] {
  return normalize(value)
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function isGenericProviderWindowTitle(
  name: string | null | undefined,
  providerId: string | null | undefined
): boolean {
  if (!name) return false
  const provider = getMeetingProviderById(providerId)
  if (!provider) return false

  return provider.genericWindowTitles.includes(normalize(name))
}

function getMeaningfulTitleTokens(
  name: string | null | undefined,
  providerId: string | null | undefined
): string[] {
  if (!name) return []

  const provider = getMeetingProviderById(providerId)
  const providerTokens = new Set(provider?.titleTokens ?? [])
  return tokenizeTitle(name).filter((token) => !providerTokens.has(token))
}

function hasTrackedMeetingTitleContinuity(
  currentName: string | null | undefined,
  trackedName: string | null | undefined,
  providerId: string | null | undefined
): boolean {
  if (!currentName || !trackedName) return true

  const normalizedCurrent = normalize(currentName)
  const normalizedTracked = normalize(trackedName)
  if (normalizedCurrent === normalizedTracked) {
    return true
  }

  // A browser window keeps its browser name after the meeting tab closes; the meeting title pattern is what identifies it.
  const trackedMeetingPatterns = MEETING_APP_PATTERNS.filter(({ pattern }) =>
    pattern.test(trackedName)
  )
  if (
    trackedMeetingPatterns.length > 0 &&
    !trackedMeetingPatterns.some(({ pattern }) => pattern.test(currentName))
  ) {
    return false
  }

  const trackedWasGeneric = isGenericProviderWindowTitle(trackedName, providerId)
  const currentIsGeneric = isGenericProviderWindowTitle(currentName, providerId)
  if (!trackedWasGeneric && currentIsGeneric) {
    return false
  }

  const trackedTokens = getMeaningfulTitleTokens(trackedName, providerId)
  if (trackedTokens.length === 0) {
    return true
  }

  const currentTokens = new Set(getMeaningfulTitleTokens(currentName, providerId))
  return trackedTokens.some((token) => currentTokens.has(token))
}

// Electron reports a minimized Windows window as focused but not visible, so focus alone does
// not mean the user can see AutoDoc. Only a visible, un-minimized, focused window counts.
function isMainWindowForegrounded(): boolean {
  const mainWindow = getMainWindow()
  return Boolean(
    mainWindow && mainWindow.isFocused() && mainWindow.isVisible() && !mainWindow.isMinimized()
  )
}

function truncateNoticeTitle(title: string, maxLength = 56): string {
  const trimmed = title.trim()
  if (trimmed.length <= maxLength) return trimmed
  return `${trimmed.slice(0, maxLength - 3).trimEnd()}...`
}

/** Key of the selection a prompt was shown for: the event, or the set of meetings in a tie. */
function selectionKey(selection: CalendarSelection): string | null {
  if (selection.kind === 'chosen') return `event:${selection.event.id}`
  if (selection.kind === 'ambiguous') return selection.key
  return null
}

/** The meetings a selection is about; null when it names none. */
function selectionIds(selection: CalendarSelection): string[] | null {
  if (selection.kind === 'chosen') return [selection.event.id]
  if (selection.kind === 'ambiguous') return selection.candidates.map((event) => event.id)
  return null
}

/** `none` saves "no event" when the only meetings were ones the user declined or that were cancelled. */
function calendarLinkForNone(selection: CalendarSelection): CalendarLink {
  return selection.kind === 'none' && selection.rule === 'declined_or_cancelled_only'
    ? 'none'
    : 'unknown'
}

/** An auto-record request as it may be logged: no event ids. */
function loggablePayload(
  payload: DetectionAutoRecordPayload
): Omit<DetectionAutoRecordPayload, 'eventId' | 'recurringEventId'> & { hasEventId: boolean } {
  const { eventId, recurringEventId, ...rest } = payload
  void recurringEventId
  return { ...rest, hasEventId: eventId !== null }
}

export { formatTimeRange }

function toCandidate(event: CalendarEvent): CurrentMeetingCandidate {
  return {
    id: event.id,
    title: event.title,
    startTime: event.startTime,
    endTime: event.endTime,
    meetingUrl: event.meetingUrl,
    provider: event.provider,
    ...(event.calendarLabel ? { calendarLabel: event.calendarLabel } : {}),
    ...(event.calendarColor ? { calendarColor: event.calendarColor } : {})
  }
}

export class DetectionService {
  private pollTimer: ReturnType<typeof setInterval> | null = null
  // Bumped by stop(): a poll already waiting on an await must not act on what it read once the
  // service was stopped (a quit began), or it would mark a meeting prompted without a banner.
  private stopGeneration = 0
  private lastProviderSignalKey = ''
  // What the current prompt was shown for: the prompt-mode key it answers, and separately the
  // key of the meeting it named when that differs (naming mode). A named key stops a second
  // plain prompt for that meeting but never auto-record. Each prompt replaces both sets.
  private promptedSelectionKeys = new Set<string>()
  private namedSelectionKeys = new Set<string>()
  // The provider signal as observed (not as prompted for), and when it first appeared.
  private lastObservedSignalKey = ''
  private providerSignalStartedAt: number | null = null
  private lastProviderObservation: { observation: MeetingProviderObservation; at: number } | null =
    null
  // The prompt-mode selection of the latest poll.
  private lastPromptKey: string | null = null
  private lastPromptIds = new Set<string>()
  // The chooser banner on screen, if any, and what the user did with this call's choosers.
  private chooserShownKey: string | null = null
  private pickedEventIdByKey = new Map<string, string | null>()
  private dismissedCandidateIds = new Set<string>()
  // Meetings offered by key to the manual chooser, so a pick can be checked.
  private offeredByKey = new Map<string, Set<string>>()
  // The pending or visible "Always pick it" question, if any.
  private seriesOfferTimer: ReturnType<typeof setTimeout> | null = null
  // The meeting that question is about, and a pick made in the app that waits for its recording.
  private seriesOfferEventId: string | null = null
  private seriesOfferAwaiting: { eventId: string; until: number } | null = null
  // The waiting meeting's recording has been seen running: only then does its end cancel the question.
  private seriesOfferRecordingSeen = false
  // A refusal to show the question (busy window) was already logged for the current pick.
  private seriesOfferSkipLogged = false
  // How an earlier preferred-series pick of a tie was reached, so a later Record keeps the label.
  private pickedChoiceByKey = new Map<string, CalendarEventChoice>()
  private autoRecordPendingUntil = 0
  private autoRecordRequestId = 0
  private pendingAutoRecord: {
    payload: DetectionAutoRecordPayload
    title: string
    confirmed: boolean
  } | null = null
  // The renderer reports that its silent start finished only after the capture is live, which
  // can take longer than several polls; the pending request is cleared by then, so keep the last
  // unconfirmed request until its notice is shown, a newer request replaces it, or recording ends.
  private unconfirmedAutoRecord: {
    requestId: number
    title: string
    eventId: string | null
    providerId: string | null
  } | null = null
  private recordingStartedNoticeVisible = false
  private sourceSelectionPending = false
  private pendingAutoStop: AutoStopPendingState | null = null
  private windowMissingPolls = 0
  private providerMissingPolls = 0
  private meetingWindowMissingPolls = 0
  private micSilentPolls = 0
  private sawNativeProvider = false
  private wasRecording = false
  private loggedFocusSwitchSuppression = false
  private loggedLingeringWindowBlock = false
  private loggedStrongMeetingProviderGuardBlock = false
  private loggedStrongMeetingMicIdleGuardBlock = false
  private lastAutoStopSignalLogKey = ''
  // Diagnostic keys so each observation or decision is logged once on change, not every poll.
  private lastProviderObservationLogKey: string | null = null
  private lastProviderObservationId: string | null = null
  private lastDecisionLogKey = ''
  private lastSelectionLogKeys = new Map<string, string>()
  private suppressedProviderSignalKey = ''
  private suppressedSelectionIds: Set<string> | null = null
  private debugNowOffsetMs = 0
  private getCalendarEvents: () => CalendarEvent[]

  constructor(
    private recordingService: RecordingService,
    getCalendarEvents: () => CalendarEvent[],
    private stopRecording: () => Promise<void> = async () => {}
  ) {
    this.getCalendarEvents = getCalendarEvents
  }

  start(): void {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => this.poll(), POLL_INTERVAL_MS)
    this.poll()
  }

  isRunning(): boolean {
    return this.pollTimer !== null
  }

  stop(): void {
    this.stopGeneration += 1
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    this.resetAutoStopState()
    this.clearAutoRecordPending()
    this.unconfirmedAutoRecord = null
    this.hideBanner('meeting-detection', 'service_stopped')
    this.cancelSeriesOffer('service_stopped')
    this.hideRecordingStartedNotice('service_stopped')
  }

  // Called by the renderer after a silent auto-record start succeeded. The notice is only for
  // starts the user did not confirm, so they always know AutoDoc is recording and can stop it.
  showAutoRecordStartedNotice(requestId: number): void {
    const request = this.unconfirmedAutoRecord
    if (!request || request.requestId !== requestId) return
    if (!this.recordingService.getState().isRecording) return
    this.unconfirmedAutoRecord = null
    // A quick Stop must still count as a manual stop before the next poll sees the recording.
    this.wasRecording = true
    const displayTitle = truncateNoticeTitle(request.title)
    logAutodocEvent({
      area: 'detection',
      message: 'Auto-record started notice shown',
      context: { requestId }
    })
    this.recordingStartedNoticeVisible = true
    const noticeShown = this.showBanner(
      'recording_started',
      { requestId, hasCalendarEvent: request.eventId !== null, providerId: request.providerId },
      {
        title: displayTitle,
        body: tMain('recording.startedNoticeBody'),
        primaryActionLabel: tMain('recording.stop'),
        localize: () => ({
          body: tMain('recording.startedNoticeBody'),
          primaryActionLabel: tMain('recording.stop')
        }),
        kind: 'recording-started',
        autoDismissMs: 15_000,
        suppressAppActivationWhileVisible: true,
        onPrimaryAction: () => {
          this.recordingStartedNoticeVisible = false
          logAutodocEvent({
            area: 'detection',
            message: 'Auto-record stopped from notice',
            context: { requestId }
          })
          this.stopRecording().catch((error) => {
            logAutodocFailure({
              area: 'detection',
              message: 'Could not stop auto-record from notice',
              error,
              context: { requestId }
            })
          })
        },
        onDismiss: () => {
          this.recordingStartedNoticeVisible = false
        }
      }
    )
    if (!noticeShown) this.recordingStartedNoticeVisible = false
  }

  private hideRecordingStartedNotice(reason = 'recording_stopped'): void {
    if (!this.recordingStartedNoticeVisible) return
    this.recordingStartedNoticeVisible = false
    this.hideBanner('recording-started', reason)
  }

  /** The latest provider reading, or a fresh one that is given up on after 1.5 s. */
  private async readProviderForRequest(): Promise<MeetingProviderObservation | null> {
    const cached = this.lastProviderObservation
    if (cached && this.getNow() - cached.at < 2 * POLL_INTERVAL_MS) return cached.observation

    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), CURRENT_MEETING_OBSERVATION_TIMEOUT_MS)
    })
    try {
      const observation = await Promise.race([this.getActiveProvider().catch(() => null), timeout])
      if (observation) this.observeProviderSignal(observation)
      return observation
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private rememberOffered(key: string, ids: string[]): void {
    this.offeredByKey.delete(key)
    this.offeredByKey.set(key, new Set(ids))
    while (this.offeredByKey.size > MAX_OFFERED_KEYS) {
      const oldest = this.offeredByKey.keys().next().value
      if (oldest === undefined) break
      this.offeredByKey.delete(oldest)
    }
  }

  /**
   * The meeting a manual Record belongs to (`detection:current-meeting`). Naming mode: the call
   * began when the provider signal appeared, or now when main sees no native meeting app, and a
   * meeting that starts within 10 minutes of that counts. `windowHint` is the app the renderer
   * read from the window it would record; it is used only when main sees no native app.
   */
  async getCurrentMeetingSelection(windowHint?: string | null): Promise<CurrentMeetingSelection> {
    const observation = await this.readProviderForRequest()
    const nativeId = observation?.provider?.id ?? null
    const hint = windowHint ? windowHint : null
    const appId = nativeId ?? hint
    const now = this.getNow()
    const anchor = nativeId ? (this.providerSignalStartedAt ?? now) : now
    const events = this.getCalendarEvents()
    const selection = this.selectNamingMode(events, appId, anchor)

    if (selection.kind === 'chosen') {
      return {
        kind: 'chosen',
        key: `event:${selection.event.id}`,
        eventId: selection.event.id,
        candidates: [],
        calendarLink: 'event',
        needsWindowHint: false
      }
    }
    if (selection.kind === 'none') {
      return {
        kind: 'none',
        key: `none:${selection.rule}`,
        eventId: null,
        candidates: [],
        calendarLink: calendarLinkForNone(selection),
        needsWindowHint: false
      }
    }

    // An earlier pick for this tie answers it.
    if (this.pickedEventIdByKey.has(selection.key)) {
      const pickedId = this.pickedEventIdByKey.get(selection.key) ?? null
      const picked = selection.candidates.find((event) => event.id === pickedId)
      if (picked) {
        const choice = this.pickedChoiceByKey.get(selection.key)
        return {
          kind: 'chosen',
          key: selection.key,
          eventId: picked.id,
          ...(choice ? { eventChoice: choice } : {}),
          candidates: [],
          calendarLink: 'event',
          needsWindowHint: false
        }
      }
      if (pickedId === null) {
        return {
          kind: 'none',
          key: selection.key,
          eventId: null,
          candidates: [],
          calendarLink: 'none',
          needsWindowHint: false
        }
      }
    }

    // Exactly one of the meetings is from a series the user asked to pick automatically.
    const preferred = this.preferredCandidates(selection.candidates)
    if (preferred.length === 1) {
      return {
        kind: 'chosen',
        key: selection.key,
        eventId: preferred[0].id,
        eventChoice: 'preferred_series',
        candidates: [],
        calendarLink: 'event',
        needsWindowHint: false
      }
    }

    const offered = selection.candidates.slice(0, MAX_MEETING_CHOICES)
    this.rememberOffered(
      selection.key,
      offered.map((event) => event.id)
    )
    return {
      kind: 'ambiguous',
      key: selection.key,
      eventId: null,
      candidates: offered.map(toCandidate),
      calendarLink: 'ask',
      needsWindowHint: nativeId === null && hint === null
    }
  }

  /**
   * The manual chooser's pick (`detection:meeting-picked`). The request is validated first. It
   * is accepted when main offered that meeting, in the renderer's naming-mode set or the
   * prompt-mode set; then the chooser banner on screen (and only that banner) is hidden, and the
   * pick counts for the renderer's key and for the prompt-mode key, so the prompt does not ask
   * again. `eventId` null is "None of these".
   */
  handleMeetingPicked(request: unknown): MeetingPickedResult {
    if (typeof request !== 'object' || request === null) return { accepted: false }
    const { key, eventId } = request as { key?: unknown; eventId?: unknown }
    if (typeof key !== 'string' || key.length === 0 || key.length > 4096) return { accepted: false }
    if (
      eventId !== null &&
      (typeof eventId !== 'string' || eventId.length === 0 || eventId.length > 1024)
    ) {
      return { accepted: false }
    }

    const offered = this.offeredByKey.get(key)
    const promptKey = this.lastPromptKey
    const known = offered !== undefined || key === promptKey
    const isOffered =
      eventId === null
        ? known
        : (offered?.has(eventId) ?? false) || (key === promptKey && this.lastPromptIds.has(eventId))
    if (!isOffered) return { accepted: false }

    this.pickedEventIdByKey.set(key, eventId)
    this.pickedChoiceByKey.delete(key)
    if (promptKey) {
      this.pickedEventIdByKey.set(promptKey, eventId)
      this.pickedChoiceByKey.delete(promptKey)
    }
    this.setPrompted(promptKey ? [promptKey] : [], eventId ? [`event:${eventId}`] : [])
    // Only the chooser on screen is answered here; a start or select-window prompt stays.
    if (this.chooserShownKey !== null) this.hideBanner('meeting-detection', 'meeting_picked')
    logAutodocEvent({
      area: 'detection',
      message: 'Meeting picked in the recording controls',
      context: { choice: eventId === null ? 'none' : 'meeting' }
    })
    // The recording starts after the window picker: the question waits until it really runs.
    if (eventId !== null) this.scheduleSeriesOffer(eventId)
    else this.cancelSeriesOffer('none_picked')
    return { accepted: true }
  }

  dismissPrompt(): void {
    this.clearAutoRecordPending()
    this.hideBanner('meeting-detection', 'renderer_dismiss')
  }

  // Wraps showNotificationWindow so every banner logs how it was shown and how it ended.
  // Context holds ids and booleans only; titles are deliberately never logged.
  private showBanner(
    bannerKind: BannerKind,
    context: Record<string, unknown>,
    options: Parameters<typeof showNotificationWindow>[0]
  ): boolean {
    const base = { bannerKind, notificationKind: options.kind ?? null, ...context }
    // Any other banner replaces a chooser on screen.
    if (bannerKind !== 'meeting_choice') this.chooserShownKey = null
    const shown = showNotificationWindow({
      ...options,
      onChoice: options.onChoice
        ? (index) => {
            logAutodocEvent({
              area: 'detection',
              message: 'Notification banner choice selected',
              context: { ...base, choice: index === null ? 'none' : 'meeting' }
            })
            options.onChoice?.(index)
          }
        : undefined,
      onPrimaryAction: () => {
        logAutodocEvent({
          area: 'detection',
          message: 'Notification banner primary action clicked',
          context: base
        })
        options.onPrimaryAction()
      },
      onDismiss: (reason) => {
        logAutodocEvent({
          area: 'detection',
          message:
            reason === 'timeout'
              ? 'Notification banner auto-dismissed by timeout'
              : 'Notification banner dismissed by user',
          context: base
        })
        options.onDismiss(reason)
      },
      onHidden: (reason) => {
        logAutodocEvent({
          area: 'detection',
          message: 'Notification banner hidden by app',
          context: { ...base, reason }
        })
      }
    })
    // No window was created (the app is shutting down). Forget the prompt the caller recorded
    // so the meeting is offered again if the quit is abandoned.
    if (shown === false) {
      if (bannerKind !== 'recording_started') this.clearPrompted()
      if (bannerKind === 'select_window') this.clearAutoRecordPending()
      this.chooserShownKey = null
      return false
    }
    logAutodocEvent({ area: 'detection', message: 'Notification banner shown', context: base })
    return true
  }

  private hideBanner(kind: NotificationKind, reason: string): void {
    // The detection banner is the chooser too.
    if (kind === 'meeting-detection') this.chooserShownKey = null
    hideNotificationWindow(kind, reason)
  }

  private logProviderObservation(observation: MeetingProviderObservation): void {
    const activeProcessNames = [...observation.activeIds].sort()
    const providerId = observation.provider?.id ?? null
    const key = `${providerId ?? ''}|${observation.detector}|${activeProcessNames.join(',')}`
    if (key === this.lastProviderObservationLogKey) return
    const previousProviderId = this.lastProviderObservationId
    const isFirst = this.lastProviderObservationLogKey === null
    this.lastProviderObservationLogKey = key
    this.lastProviderObservationId = providerId
    let message: string
    if (providerId && !previousProviderId) message = 'Meeting provider signal appeared'
    else if (!providerId && previousProviderId) message = 'Meeting provider signal disappeared'
    else if (providerId) message = 'Meeting provider signal changed'
    else if (isFirst) message = 'No meeting provider signal'
    else message = 'Capture processes changed without a meeting provider'
    logAutodocEvent({
      area: 'detection',
      message,
      context: {
        providerId,
        previousProviderId,
        detector: observation.detector,
        activeProcessNames
      }
    })
  }

  /**
   * Logs what a selection weighed, once on change. Enums, booleans and counts only: never a
   * title, an address or an event id.
   */
  private logCalendarSelection(
    eventCount: number,
    selection: CalendarSelection,
    appId: string | null
  ): void {
    const context = {
      mode: selection.diagnostics.mode,
      appId,
      calendarEventCount: eventCount,
      selectionKind: selection.kind,
      rule: selection.kind === 'ambiguous' ? null : selection.rule,
      startsSoon: selection.kind === 'chosen' ? selection.startsSoon : null,
      candidateCount: selection.diagnostics.candidates.length,
      candidates: selection.diagnostics.candidates
    }
    const key = JSON.stringify(context)
    if (this.lastSelectionLogKeys.get(context.mode) === key) return
    this.lastSelectionLogKeys.set(context.mode, key)
    logAutodocEvent({ area: 'detection', message: 'Calendar candidates changed', context })
  }

  private logDecision(
    decision: DetectionDecision,
    reason: string,
    context: Record<string, unknown> = {}
  ): void {
    const key = JSON.stringify({ decision, reason, ...context })
    if (key === this.lastDecisionLogKey) return
    this.lastDecisionLogKey = key
    logAutodocEvent({
      area: 'detection',
      message: 'Meeting detection decision',
      context: { decision, reason, ...context }
    })
  }

  showSourceSelectionPrompt(requestId: number): void {
    const request = this.pendingAutoRecord
    if (!request || request.payload.requestId !== requestId || this.sourceSelectionPending) return
    if (this.recordingService.getState().isRecording) return
    this.sourceSelectionPending = true
    logAutodocEvent({
      area: 'detection',
      message: 'Meeting window selection required',
      context: {
        ...loggablePayload(request.payload),
        mainWindowFocused: isMainWindowForegrounded()
      }
    })
    const openPicker = (): void => {
      if (this.pendingAutoRecord !== request) return
      this.sourceSelectionPending = false
      this.markAutoRecordPending()
      focusMainWindow()
      logAutodocEvent({
        area: 'detection',
        message: 'Meeting window picker opened',
        context: loggablePayload(request.payload)
      })
      this.broadcast('detection:select-window', { ...request.payload })
    }
    if (isMainWindowForegrounded()) {
      openPicker()
      return
    }
    this.showBanner(
      'select_window',
      {
        requestId,
        hasCalendarEvent: request.payload.eventId !== null,
        providerId: request.payload.providerId
      },
      {
        title: request.title,
        body: tMain('recording.chooseWindow'),
        primaryActionLabel: tMain('recording.selectWindow'),
        localize: () => ({
          body: tMain('recording.chooseWindow'),
          primaryActionLabel: tMain('recording.selectWindow')
        }),
        kind: 'meeting-detection',
        autoDismissMs: 0,
        suppressAppActivationWhileVisible: true,
        onPrimaryAction: openPicker,
        onDismiss: () => this.clearAutoRecordPending()
      }
    )
  }

  async debugPollNow(advanceMs = 0): Promise<void> {
    this.debugNowOffsetMs += advanceMs
    await this.poll()
  }

  private async poll(): Promise<void> {
    const generation = this.stopGeneration
    const stopped = (): boolean => generation !== this.stopGeneration
    try {
      this.checkAwaitedSeriesOffer()
      if (this.recordingService.getState().isRecording) {
        this.wasRecording = true
        this.clearAutoRecordPending(true)
        this.logDecision('skip', 'recording_in_progress')
        if (!this.shouldUseMeetingAutoStop()) {
          this.resetAutoStopState()
          this.hideBanner('meeting-detection', 'recording_started')
          return
        }
        const windowClosed = await this.isRecordedWindowClosed()
        const providerObservation = await this.getActiveProvider()
        if (stopped()) return
        this.observeProviderSignal(providerObservation)
        const recordingState = this.recordingService.getState()
        const trackedProviderId = recordingState.trackedMeetingProviderId ?? null
        // The calendar link can name a different provider than the app that owns the recorded window
        // (a Meet link on a call held in native Zoom), so also match the observed app to that window.
        // Only an unambiguous title counts: "Meet - Zoom sync" names two apps and is not Zoom's window.
        const trackedWindowName = recordingState.trackedMeetingSourceName ?? ''
        const matchingApps = MEETING_APP_PATTERNS.filter(({ pattern }) =>
          pattern.test(trackedWindowName)
        )
        const observedOwnsTrackedWindow =
          matchingApps.length === 1 && matchingApps[0].name === providerObservation.provider?.name
        if (
          providerObservation.provider &&
          (!trackedProviderId ||
            providerObservation.provider.id === trackedProviderId ||
            observedOwnsTrackedWindow)
        ) {
          this.sawNativeProvider = true
        }
        // A browser on the mic counts as the meeting host unless the tracked native meeting app was seen during this recording.
        const browserHostLive =
          !this.sawNativeProvider && hasBrowserCapture(providerObservation.activeIds)
        const providerDetected = providerObservation.provider !== null || browserHostLive
        const meetingWindowObservation =
          await this.getMeetingWindowVisibleForAutoStop(providerDetected)
        const meetingWindowVisible = meetingWindowObservation.visible
        const micActive = process.platform === 'darwin' ? await this.isMicInUseMac() : null
        if (stopped()) return

        this.updateAutoStopCounters({
          windowClosed,
          providerDetected,
          meetingWindowVisible,
          micActive
        })

        const snapshot = this.getAutoStopSnapshot(providerDetected, meetingWindowObservation)
        this.recognizeAutoStopEdgeCases(snapshot)
        const reason = this.getAutoStopReason(snapshot)
        this.logAutoStopSignalSnapshot(snapshot, reason, {
          windowClosed,
          providerId: providerObservation.provider?.id ?? null,
          providerName: providerObservation.provider?.name ?? null,
          providerDetector: providerObservation.detector,
          browserHostLive,
          providerActiveIds: providerObservation.activeIds,
          micActive,
          ...(meetingWindowObservation.diagnostics ?? {})
        })
        if (reason) {
          this.maybeBroadcastAutoStop(reason, snapshot)
        } else {
          this.cancelPendingAutoStop(snapshot)
        }

        this.hideBanner('meeting-detection', 'recording_started')
        return
      }

      this.resetAutoStopState()
      this.hideRecordingStartedNotice()
      // Recording ended before the renderer reported its start, so there is nothing to announce.
      if (this.wasRecording) {
        this.unconfirmedAutoRecord = null
        // The question was about a recording that is over. A wait made since, for a recording
        // that has not started yet, is a different question and stays.
        if (this.seriesOfferRecordingSeen) this.cancelSeriesOffer('recording_stopped')
      }

      if (this.sourceSelectionPending) {
        const observation = await this.getActiveProvider()
        if (stopped()) return
        this.logProviderObservation(observation)
        const signalKey = this.observeProviderSignal(observation)
        if (signalKey !== this.lastProviderSignalKey) {
          this.clearAutoRecordPending()
          this.hideBanner('meeting-detection', 'provider_signal_changed')
          this.resetProviderState()
        } else {
          this.logDecision('skip', 'source_selection_pending', {
            requestId: this.pendingAutoRecord?.payload.requestId ?? null
          })
          return
        }
      }

      if (this.isAutoRecordPending()) {
        this.logDecision('skip', 'auto_record_pending', {
          requestId: this.pendingAutoRecord?.payload.requestId ?? null
        })
        this.hideBanner('meeting-detection', 'auto_record_pending')
        return
      }

      // The provider is read first: the app the call runs in is evidence for the selection. It
      // never changes when the prompt appears, which depends on the meetings in progress only.
      const providerObservation = await this.getActiveProvider()
      if (stopped()) return
      this.logProviderObservation(providerObservation)
      const providerSignalKey = this.observeProviderSignal(providerObservation)
      const events = this.getCalendarEvents()
      const selection = this.selectPromptMode(events, providerObservation.provider?.id ?? null)
      this.lastPromptKey = selectionKey(selection)
      this.lastPromptIds = new Set(selectionIds(selection) ?? [])
      this.reconcileChooser(selection)
      if (this.wasRecording) {
        this.suppressCurrentMeetingSignal(providerSignalKey, selection)
        // The recording ended the call as far as picks go; this covers a call with no native
        // signal (a browser), which has no other end.
        this.clearCallSelectionState()
        this.clearOffers()
        this.wasRecording = false
      }
      if (selection.kind !== 'none') {
        await this.handleCalendarSelection(selection, providerObservation, providerSignalKey)
        return
      }

      // A meeting about to start keeps today's silent branch: nothing prompts before it starts.
      const upcomingEvent = this.findUpcomingEventSoon()
      if (upcomingEvent) {
        this.logDecision('skip', 'upcoming_event_within_10_min', {
          hasUpcomingEvent: true,
          providerId: providerObservation.provider?.id ?? null
        })
        this.clearPrompted()
        this.resetProviderState()
        this.hideBanner('meeting-detection', 'upcoming_event_within_10_min')
        return
      }

      this.clearPrompted()
      await this.handleAdHocDetection(
        providerObservation.provider,
        providerSignalKey,
        calendarLinkForNone(selection)
      )
    } catch (err) {
      logAutodocFailure({
        area: 'detection',
        message: 'Meeting detection poll failed',
        error: err,
        context: {
          isRecording: this.recordingService.getState().isRecording,
          providerSignalKey: this.lastProviderSignalKey || null
        }
      })
    }
  }

  private resetAutoStopState(): void {
    this.pendingAutoStop = null
    this.windowMissingPolls = 0
    this.providerMissingPolls = 0
    this.meetingWindowMissingPolls = 0
    this.micSilentPolls = 0
    this.sawNativeProvider = false
    this.loggedFocusSwitchSuppression = false
    this.loggedLingeringWindowBlock = false
    this.loggedStrongMeetingProviderGuardBlock = false
    this.loggedStrongMeetingMicIdleGuardBlock = false
    this.lastAutoStopSignalLogKey = ''
  }

  private shouldUseMeetingAutoStop(): boolean {
    return (this.recordingService.getState().recordingIntent ?? 'meeting') === 'meeting'
  }

  private updateAutoStopCounters(params: {
    windowClosed: boolean
    providerDetected: boolean
    meetingWindowVisible: boolean
    micActive: boolean | null
  }): void {
    this.windowMissingPolls = params.windowClosed ? this.windowMissingPolls + 1 : 0
    this.providerMissingPolls = params.providerDetected ? 0 : this.providerMissingPolls + 1
    this.meetingWindowMissingPolls = params.meetingWindowVisible
      ? 0
      : this.meetingWindowMissingPolls + 1

    if (params.micActive === null) {
      this.micSilentPolls = 0
    } else {
      this.micSilentPolls = params.micActive ? 0 : this.micSilentPolls + 1
    }
  }

  private getAutoStopSnapshot(
    providerDetected: boolean,
    meetingWindowObservation: MeetingWindowObservation
  ): AutoStopSnapshot {
    return {
      sourceType: this.getRecordedSourceType(),
      providerDetected,
      meetingWindowVisible: meetingWindowObservation.visible,
      strongMeetingWindowVisible: meetingWindowObservation.strongVisible,
      windowMissingPolls: this.windowMissingPolls,
      providerMissingPolls: this.providerMissingPolls,
      micSilentPolls: this.micSilentPolls
    }
  }

  private getAutoStopReason(snapshot: AutoStopSnapshot): AutoStopReason | null {
    const micIdleStrong = this.micSilentPolls * POLL_INTERVAL_MS >= AUTO_STOP_GRACE_MS
    const meetingWindowGoneStrong =
      this.meetingWindowMissingPolls >= MEETING_WINDOW_MISSING_POLLS_THRESHOLD
    const providerGoneStrong = this.providerMissingPolls >= PROVIDER_MISSING_POLLS_THRESHOLD
    const windowGoneStrong =
      snapshot.sourceType === 'window' && this.windowMissingPolls >= WINDOW_MISSING_POLLS_THRESHOLD
    const browserLikeSource = this.isBrowserLikeSource()
    const blockWeakMacStop =
      process.platform === 'darwin' &&
      snapshot.strongMeetingWindowVisible &&
      snapshot.windowMissingPolls === 0
    const allowWindowClosedStop = snapshot.providerMissingPolls >= PROVIDER_MISSING_POLLS_THRESHOLD

    if (allowWindowClosedStop && windowGoneStrong && meetingWindowGoneStrong) {
      return 'window_closed'
    }

    if (blockWeakMacStop) {
      return null
    }

    if (micIdleStrong && (providerGoneStrong || meetingWindowGoneStrong)) {
      return 'mic_idle'
    }

    if (providerGoneStrong && windowGoneStrong) {
      return 'provider_gone'
    }

    if (providerGoneStrong) {
      if (snapshot.sourceType === 'screen' || browserLikeSource) {
        if (micIdleStrong || meetingWindowGoneStrong) {
          return 'provider_gone'
        }
      } else if (micIdleStrong || meetingWindowGoneStrong) {
        return 'provider_gone'
      }
    }

    return null
  }

  private recognizeAutoStopEdgeCases(snapshot: AutoStopSnapshot): void {
    const meetingId = this.recordingService.getState().meetingId ?? undefined
    const micIdleStrong = this.micSilentPolls * POLL_INTERVAL_MS >= AUTO_STOP_GRACE_MS
    const providerGoneStrong = snapshot.providerMissingPolls >= PROVIDER_MISSING_POLLS_THRESHOLD

    if (
      !this.loggedFocusSwitchSuppression &&
      snapshot.sourceType === 'window' &&
      snapshot.windowMissingPolls >= WINDOW_MISSING_POLLS_THRESHOLD &&
      snapshot.meetingWindowVisible
    ) {
      this.loggedFocusSwitchSuppression = true
      logAutodocEvent({
        area: 'detection',
        message:
          'Auto-stop suppressed — possible focus or desktop switch while meeting remains visible',
        meetingId,
        context: { ...snapshot }
      })
    }

    if (
      !this.loggedStrongMeetingProviderGuardBlock &&
      process.platform === 'darwin' &&
      snapshot.strongMeetingWindowVisible &&
      snapshot.windowMissingPolls === 0 &&
      providerGoneStrong
    ) {
      this.loggedStrongMeetingProviderGuardBlock = true
      logAutodocEvent({
        area: 'detection',
        message:
          'Auto-stop blocked — tracked meeting window still looks active on macOS despite missing provider signals',
        meetingId,
        context: { ...snapshot }
      })
    }

    if (
      !this.loggedStrongMeetingMicIdleGuardBlock &&
      process.platform === 'darwin' &&
      snapshot.strongMeetingWindowVisible &&
      snapshot.windowMissingPolls === 0 &&
      micIdleStrong
    ) {
      this.loggedStrongMeetingMicIdleGuardBlock = true
      logAutodocEvent({
        area: 'detection',
        message:
          'Auto-stop blocked — tracked meeting window still looks active on macOS despite idle mic/provider signals',
        meetingId,
        context: { ...snapshot }
      })
    }

    if (
      !this.loggedLingeringWindowBlock &&
      snapshot.sourceType === 'window' &&
      !snapshot.strongMeetingWindowVisible &&
      !snapshot.providerDetected &&
      snapshot.providerMissingPolls >= PROVIDER_MISSING_POLLS_THRESHOLD &&
      snapshot.meetingWindowVisible &&
      snapshot.windowMissingPolls === 0
    ) {
      this.loggedLingeringWindowBlock = true
      logAutodocEvent({
        area: 'detection',
        message: micIdleStrong
          ? 'Auto-stop blocked — meeting may be over, but the meeting window is still visible'
          : 'Auto-stop blocked — meeting provider disappeared, but the meeting window is still visible',
        meetingId,
        context: { ...snapshot }
      })
    }
  }

  private maybeBroadcastAutoStop(reason: AutoStopReason, snapshot: AutoStopSnapshot): void {
    if (!this.recordingService.getState().isRecording) return

    if (!this.pendingAutoStop || this.pendingAutoStop.reason !== reason) {
      this.pendingAutoStop = {
        reason,
        startedAt: this.getNow()
      }
      return
    }

    if (
      this.getNow() - this.pendingAutoStop.startedAt <
      this.getAutoStopConfirmMs(reason, snapshot)
    ) {
      return
    }

    this.pendingAutoStop = null
    logAutodocEvent({
      area: 'detection',
      message: 'Auto-stop confirmed after sustained missing meeting signals',
      meetingId: this.recordingService.getState().meetingId ?? undefined,
      context: {
        reason,
        ...snapshot
      }
    })
    this.broadcast('detection:auto-stop', {
      reason,
      ...snapshot
    })
  }

  private cancelPendingAutoStop(snapshot: AutoStopSnapshot): void {
    if (!this.pendingAutoStop) return

    const pending = this.pendingAutoStop
    this.pendingAutoStop = null
    const recoveredSignals = this.getRecoveredSignals(snapshot)
    logAutodocEvent({
      area: 'detection',
      message: 'Auto-stop cancelled after meeting signals recovered',
      meetingId: this.recordingService.getState().meetingId ?? undefined,
      context: {
        reason: pending.reason,
        ...snapshot,
        recoveredSignals
      }
    })
    this.broadcast('detection:auto-stop-cancelled', {
      reason: pending.reason,
      ...snapshot,
      recoveredSignals
    })
  }

  private getRecoveredSignals(snapshot: AutoStopSnapshot): string[] {
    const recovered: string[] = []

    if (snapshot.windowMissingPolls === 0 && snapshot.sourceType === 'window') {
      recovered.push('window_visible')
    }

    if (snapshot.providerDetected) {
      recovered.push('provider_detected')
    }

    if (snapshot.meetingWindowVisible) {
      recovered.push('meeting_window_visible')
    }

    if (snapshot.micSilentPolls === 0 && process.platform === 'darwin') {
      recovered.push('mic_active')
    }

    return recovered.length > 0 ? recovered : ['signal_recovered']
  }

  private getAutoStopConfirmMs(reason: AutoStopReason, snapshot: AutoStopSnapshot): number {
    if (reason === 'window_closed') {
      return 0
    }

    if (
      reason === 'provider_gone' &&
      snapshot.windowMissingPolls >= WINDOW_MISSING_POLLS_THRESHOLD
    ) {
      return 0
    }

    return AUTO_STOP_CONFIRM_MS
  }

  private async getMeetingWindowVisibleForAutoStop(
    providerDetected: boolean
  ): Promise<MeetingWindowObservation> {
    const trackedMeetingObservation = await this.isTrackedMeetingWindowVisible(providerDetected)
    if (trackedMeetingObservation !== null) {
      return trackedMeetingObservation
    }

    return this.isMeetingWindowOpen()
  }

  private async isTrackedMeetingWindowVisible(
    providerDetected: boolean
  ): Promise<MeetingWindowObservation | null> {
    const state = this.recordingService.getState()
    const trackedSourceId = state.trackedMeetingSourceId ?? null
    const trackedSourceName = state.trackedMeetingSourceName ?? null
    const trackedProviderId = state.trackedMeetingProviderId ?? null

    if (!trackedSourceId && !trackedSourceName) {
      return null
    }

    try {
      const sources = await this.getWindowSourcesForDetection()
      const relevantWindowNames = this.getRelevantSourceNames(sources)

      if (trackedSourceId) {
        const trackedSource = sources.find((source) => source.id === trackedSourceId)
        if (trackedSource) {
          if (
            !providerDetected &&
            !hasTrackedMeetingTitleContinuity(
              trackedSource.name,
              trackedSourceName,
              trackedProviderId
            )
          ) {
            return {
              visible: false,
              strongVisible: false,
              diagnostics: {
                trackedSourceId,
                trackedSourceName,
                trackedProviderId,
                matchedTrackedSourceId: trackedSource.id,
                matchedTrackedSourceName: trackedSource.name,
                trackedWindowMatchedBy: 'id',
                trackedWindowTitleContinuity: false,
                totalWindowCount: sources.length,
                relevantWindowNames
              }
            }
          }

          return {
            visible: true,
            strongVisible: true,
            diagnostics: {
              trackedSourceId,
              trackedSourceName,
              trackedProviderId,
              matchedTrackedSourceId: trackedSource.id,
              matchedTrackedSourceName: trackedSource.name,
              trackedWindowMatchedBy: 'id',
              trackedWindowTitleContinuity: true,
              totalWindowCount: sources.length,
              relevantWindowNames
            }
          }
        }
      }

      if (trackedSourceName) {
        const normalizedTrackedName = normalize(trackedSourceName)
        const trackedSource = sources.find(
          (source) => normalize(source.name) === normalizedTrackedName
        )
        return {
          visible: Boolean(trackedSource),
          strongVisible: Boolean(trackedSource),
          diagnostics: {
            trackedSourceId,
            trackedSourceName,
            trackedProviderId,
            matchedTrackedSourceId: trackedSource?.id ?? null,
            matchedTrackedSourceName: trackedSource?.name ?? null,
            trackedWindowMatchedBy: trackedSource ? 'name' : 'none',
            trackedWindowTitleContinuity: trackedSource ? true : null,
            totalWindowCount: sources.length,
            relevantWindowNames
          }
        }
      }

      return {
        visible: false,
        strongVisible: false,
        diagnostics: {
          trackedSourceId,
          trackedSourceName,
          trackedProviderId,
          matchedTrackedSourceId: null,
          matchedTrackedSourceName: null,
          trackedWindowMatchedBy: 'none',
          trackedWindowTitleContinuity: null,
          totalWindowCount: sources.length,
          relevantWindowNames
        }
      }
    } catch {
      return null
    }
  }

  private async isMeetingWindowOpen(): Promise<MeetingWindowObservation> {
    try {
      const sources = await this.getWindowSourcesForDetection()
      return {
        visible: sources.some((s) =>
          MEETING_APP_PATTERNS.some(({ pattern }) => pattern.test(s.name))
        ),
        strongVisible: false,
        diagnostics: {
          trackedSourceId: null,
          trackedSourceName: null,
          trackedProviderId: null,
          matchedTrackedSourceId: null,
          matchedTrackedSourceName: null,
          trackedWindowMatchedBy: 'fallback',
          trackedWindowTitleContinuity: null,
          totalWindowCount: sources.length,
          relevantWindowNames: this.getRelevantSourceNames(sources)
        }
      }
    } catch {
      return {
        visible: true,
        strongVisible: false,
        diagnostics: {
          trackedSourceId: null,
          trackedSourceName: null,
          trackedProviderId: null,
          matchedTrackedSourceId: null,
          matchedTrackedSourceName: null,
          trackedWindowMatchedBy: 'fallback-error',
          trackedWindowTitleContinuity: null,
          totalWindowCount: null,
          relevantWindowNames: []
        }
      }
    }
  }

  private getRelevantSourceNames(sources: Array<{ name: string }>): string[] {
    return sources
      .map((source) => source.name)
      .filter((name) => MEETING_APP_PATTERNS.some(({ pattern }) => pattern.test(name)))
      .slice(0, 10)
  }

  private async getWindowSourcesForDetection(): Promise<Array<{ id: string; name: string }>> {
    if (isE2E) {
      return getE2EDetectionState().windowSources
    }

    return await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 0, height: 0 }
    })
  }

  private logAutoStopSignalSnapshot(
    snapshot: AutoStopSnapshot,
    reason: AutoStopReason | null,
    diagnostics: Record<string, unknown>
  ): void {
    if (process.platform !== 'win32' && process.platform !== 'darwin') return

    const key = JSON.stringify({
      platform: process.platform,
      reason,
      ...snapshot,
      trackedWindowMatchedBy: diagnostics.trackedWindowMatchedBy ?? null,
      trackedWindowTitleContinuity: diagnostics.trackedWindowTitleContinuity ?? null,
      matchedTrackedSourceId: diagnostics.matchedTrackedSourceId ?? null,
      matchedTrackedSourceName: diagnostics.matchedTrackedSourceName ?? null,
      providerId: diagnostics.providerId ?? null,
      providerDetector: diagnostics.providerDetector ?? null,
      providerActiveIds: diagnostics.providerActiveIds ?? null,
      micActive: diagnostics.micActive ?? null,
      windowClosed: diagnostics.windowClosed ?? null
    })

    if (key === this.lastAutoStopSignalLogKey) {
      return
    }

    this.lastAutoStopSignalLogKey = key
    logAutodocEvent({
      area: 'detection',
      message:
        process.platform === 'darwin'
          ? 'macOS auto-stop signal snapshot'
          : 'Windows auto-stop signal snapshot',
      meetingId: this.recordingService.getState().meetingId ?? undefined,
      level: reason ? 'warn' : 'info',
      context: {
        reason,
        ...snapshot,
        ...diagnostics
      }
    })
  }

  private async isRecordedWindowClosed(): Promise<boolean> {
    const state = this.recordingService.getState()
    if (!state.sourceId || state.sourceId.startsWith('screen:')) {
      return false
    }

    try {
      const sources = await this.getWindowSourcesForDetection()
      return !sources.some((s) => s.id === state.sourceId)
    } catch {
      return false
    }
  }

  private getRecordedSourceType(): 'window' | 'screen' {
    const sourceId = this.recordingService.getState().sourceId
    return sourceId?.startsWith('screen:') ? 'screen' : 'window'
  }

  private isBrowserLikeSource(): boolean {
    const sourceName = this.recordingService.getState().sourceName ?? ''
    return (
      BROWSER_PATTERNS.some((pattern) => pattern.test(sourceName)) ||
      /\b(safari|chrome|firefox|edge|brave|arc|opera|vivaldi)\b/i.test(sourceName)
    )
  }

  private getNow(): number {
    return Date.now() + this.debugNowOffsetMs
  }

  /** Records the provider signal as observed, and when a new one appeared. Returns its key. */
  private observeProviderSignal(observation: MeetingProviderObservation): string {
    const key = observation.provider ? `${observation.provider.id}:mic` : ''
    if (key !== this.lastObservedSignalKey) {
      this.lastObservedSignalKey = key
      this.providerSignalStartedAt = key ? this.getNow() : null
      // The call ended or a new one began.
      this.clearOffers()
    }
    this.lastProviderObservation = { observation, at: this.getNow() }
    return key
  }

  private isAutoRecordMeeting = (event: CalendarEvent): boolean => isEventAutoRecordEnabled(event)

  /** Prompt mode: the meetings in progress. It decides when a prompt or an auto-record happens. */
  private selectPromptMode(events: CalendarEvent[], appId: string | null): CalendarSelection {
    const selection = selectCurrentMeeting({
      events,
      now: this.getNow(),
      appId,
      isAutoRecordEnabled: this.isAutoRecordMeeting,
      namingAnchor: null
    })
    this.logCalendarSelection(events.length, selection, appId)
    return selection
  }

  /**
   * Naming mode: which meeting a call that began at `anchor` belongs to. A meeting that starts
   * within 10 minutes of the call counts too. It only picks the name; it never decides whether
   * to prompt or record.
   */
  private selectNamingMode(
    events: CalendarEvent[],
    appId: string | null,
    anchor: number
  ): CalendarSelection {
    const selection = selectCurrentMeeting({
      events,
      now: this.getNow(),
      appId,
      isAutoRecordEnabled: this.isAutoRecordMeeting,
      namingAnchor: anchor
    })
    this.logCalendarSelection(events.length, selection, appId)
    return selection
  }

  /** A chooser that no longer matches the selection is hidden, or replaced when a new tie appears. */
  private reconcileChooser(selection: CalendarSelection): void {
    if (this.chooserShownKey === null) return
    if (selection.kind === 'ambiguous' && selection.key === this.chooserShownKey) return
    this.logDecision('skip', 'meeting_choice_stale', { selectionKind: selection.kind })
    this.hideBanner('meeting-detection', 'meeting_choice_stale')
  }

  /** What the user decided about this call's choosers ends with the call. */
  private clearCallSelectionState(): void {
    this.pickedEventIdByKey.clear()
    this.pickedChoiceByKey.clear()
    this.dismissedCandidateIds.clear()
  }

  /**
   * What was offered to the manual chooser lives until the call really ends (the observed
   * provider signal changes, or the recording ends). It is not cleared by `resetProviderState`:
   * the upcoming-meeting branch runs that on every poll, which would turn a pick that arrives a
   * poll after the offer into `accepted: false`.
   */
  private clearOffers(): void {
    this.offeredByKey.clear()
  }

  private clearPrompted(): void {
    this.promptedSelectionKeys.clear()
    this.namedSelectionKeys.clear()
  }

  private setPrompted(promptKeys: string[], namedKeys: string[] = []): void {
    this.promptedSelectionKeys = new Set(promptKeys)
    this.namedSelectionKeys = new Set(namedKeys)
  }

  private async handleCalendarSelection(
    selection: Extract<CalendarSelection, { kind: 'chosen' | 'ambiguous' }>,
    observation: MeetingProviderObservation,
    providerSignalKey: string
  ): Promise<void> {
    const subject =
      selection.kind === 'chosen'
        ? { hasEvent: true }
        : { candidateCount: selection.candidates.length }
    if (!providerSignalKey) {
      this.logDecision('skip', 'no_provider_signal', subject)
      // The call ended: a manual stop only keeps that call quiet, so a rejoin prompts again.
      this.suppressedProviderSignalKey = ''
      this.suppressedSelectionIds = null
      if (this.lastProviderSignalKey) {
        this.broadcast('detection:mic-inactive', {})
        this.lastProviderSignalKey = ''
        this.clearCallSelectionState()
        this.cancelSeriesOffer('call_ended')
      }
      this.hideBanner('meeting-detection', 'call_ended')
      return
    }

    const providerId = providerSignalKey.split(':')[0]
    const ids = selectionIds(selection) ?? []
    if (this.shouldSuppressPrompt(providerSignalKey, ids)) {
      this.logDecision('skip', 'suppressed_after_manual_stop', { ...subject, providerId })
      return
    }

    const providerJustActivated = providerSignalKey !== this.lastProviderSignalKey
    this.lastProviderSignalKey = providerSignalKey
    // A new call starts with no pick and no dismissal from the one before.
    if (providerJustActivated) this.clearCallSelectionState()

    const key = selectionKey(selection) as string
    const autoRecord = selection.kind === 'chosen' && selection.rule === 'auto_record'
    // A meeting only named by an earlier prompt (joined early, before it started) still
    // auto-records when it starts; it only stops a second plain prompt.
    if (
      !providerJustActivated &&
      (this.promptedSelectionKeys.has(key) || (!autoRecord && this.namedSelectionKeys.has(key)))
    ) {
      this.logDecision('skip', 'already_prompted_for_event', { ...subject, providerId })
      return
    }
    // A chooser the user dismissed stays dismissed while the meetings are among those it offered.
    // Auto-record is never held back by it.
    if (
      !providerJustActivated &&
      !autoRecord &&
      ids.length > 0 &&
      ids.every((id) => this.dismissedCandidateIds.has(id))
    ) {
      this.logDecision('skip', 'already_dismissed_for_call', { ...subject, providerId })
      return
    }

    if (selection.kind === 'ambiguous') {
      // Exactly one meeting from a preferred series settles the tie without asking; two or more
      // (or none) ask as usual.
      const preferred = this.preferredCandidates(selection.candidates)
      if (preferred.length === 1) {
        this.pickPreferredSeries(selection, preferred[0], providerId)
        return
      }
      this.showMeetingChooser(selection, providerId)
      return
    }

    // The meeting in progress decides to prompt or record. The name the user sees and the
    // recording carries comes from naming mode, which also counts a meeting about to start.
    const naming = this.selectNamingMode(
      this.getCalendarEvents(),
      observation.provider?.id ?? null,
      this.providerSignalStartedAt ?? this.getNow()
    )
    const namedEvent = naming.kind === 'chosen' ? naming.event : selection.event
    this.setPrompted([key], [`event:${namedEvent.id}`])
    this.promptForCalendarEvent(namedEvent, providerId, {
      autoRecord,
      eventChoice: autoRecord && namedEvent.id === selection.event.id ? 'auto_record' : 'evidence'
    })
  }

  private async handleAdHocDetection(
    provider: MeetingProvider | null,
    providerSignalKey: string,
    calendarLink: CalendarLink
  ): Promise<void> {
    if (!provider) {
      this.logDecision('skip', 'no_provider_signal')
      this.resetProviderState()
      this.hideBanner('meeting-detection', 'call_ended')
      return
    }

    if (this.shouldSuppressPrompt(providerSignalKey, null)) {
      this.logDecision('skip', 'suppressed_after_manual_stop', { providerId: provider.id })
      this.lastProviderSignalKey = providerSignalKey
      return
    }

    if (providerSignalKey === this.lastProviderSignalKey) {
      this.logDecision('skip', 'already_prompted_for_provider_signal', { providerId: provider.id })
      return
    }

    this.lastProviderSignalKey = providerSignalKey
    this.logDecision('prompt', 'ad_hoc_provider_signal', { providerId: provider.id })
    this.showPrompt(provider.name, provider.id, null, { calendarLink })
  }

  private async getActiveProvider(): Promise<MeetingProviderObservation> {
    if (isE2E) {
      const activeIds = getE2EDetectionState().providerActiveIds
      return {
        provider: matchProviderFromIds(activeIds),
        activeIds,
        detector: process.platform === 'win32' ? 'windows_helper' : 'mac_helper'
      }
    }

    if (process.platform === 'darwin') {
      const activeIds = await getActiveCaptureProcessIdsMac()
      return {
        provider: matchProviderFromIds(activeIds),
        activeIds,
        detector: 'mac_helper'
      }
    }

    if (process.platform === 'win32') {
      const activeIds = await getActiveCaptureProcessIdsWindows()
      return {
        provider: matchProviderFromIds(activeIds),
        activeIds,
        detector: 'windows_helper'
      }
    }

    return {
      provider: null,
      activeIds: [],
      detector: 'unsupported'
    }
  }

  private isMicInUseMac(): Promise<boolean | null> {
    if (isE2E) {
      return Promise.resolve(getE2EDetectionState().micActive)
    }

    return new Promise((resolve) => {
      execFile('pmset', ['-g', 'assertions'], { timeout: 2_000 }, (err, stdout) => {
        if (err) {
          resolve(null)
          return
        }
        resolve(stdout.includes('audio-in'))
      })
    })
  }

  private showPrompt(
    title: string,
    providerId: string | null,
    event: CalendarEvent | null = null,
    extra: { calendarLink?: CalendarLink; eventChoice?: CalendarEventChoice | null } = {}
  ): void {
    const body = tMain('recording.wouldYouLikeToStart')

    this.showBanner(
      'start_prompt',
      {
        requestId: null,
        nextRequestId: this.autoRecordRequestId + 1,
        providerId,
        hasCalendarEvent: event !== null
      },
      {
        title,
        body,
        primaryActionLabel: tMain('recording.startNotes'),
        kind: 'meeting-detection',
        suppressAppActivationWhileVisible: true,
        onPrimaryAction: () => {
          focusMainWindow()
          this.requestAutoRecord(title, providerId, event, true, extra)
        },
        onDismiss: () => {}
      }
    )
  }

  /**
   * Prompts for, or auto-records, the meeting in progress. `event` is the meeting that names the
   * recording (naming mode); `autoRecord` comes from the meeting in progress (prompt mode).
   */
  private promptForCalendarEvent(
    event: CalendarEvent,
    detectedProviderId: string,
    options: { autoRecord: boolean; eventChoice: CalendarEventChoice }
  ): void {
    const providerId = meetingAppFromUrl(event.meetingUrl) ?? detectedProviderId
    const extra = { calendarLink: 'event' as const, eventChoice: options.eventChoice }
    if (options.autoRecord) {
      this.logDecision('auto_record', 'auto_record_enabled_for_event', {
        hasEvent: true,
        providerId
      })
      this.requestAutoRecord(event.title, providerId, event, false, extra)
      return
    }

    this.logDecision('prompt', 'calendar_event_without_auto_record', {
      hasEvent: true,
      providerId
    })
    this.showPrompt(event.title, providerId, event, extra)
  }

  /**
   * The calendar's name as stamped on the event. When that is only the provider's name (no
   * calendar title or address was known) it is shown in the current language, so a language
   * change redraws it; a calendar title or an email address is left exactly as it is.
   */
  private choiceLabel(event: CalendarEvent): string {
    const label = event.calendarLabel ?? ''
    const key = PROVIDER_FALLBACK_LABEL_KEYS[event.provider]
    if (!label || !key) return label
    const isFallback = UI_LANGUAGE_CODES.some((code) => translate(code, key) === label)
    return isFallback ? tMain(key) : label
  }

  /**
   * The meetings as banner rows. Titles are other people's text, cut to 200 characters. The time
   * is the localized start-end range ("2:00 – 2:30 PM"); it also tells apart meetings with the
   * same title. A meeting with no title shows its time as the title.
   */
  private choiceItems(events: CalendarEvent[]): NotificationChoiceItem[] {
    const locale = dateLocaleForUiLanguage(getMainUiLanguage())
    const formatter = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
    return events.map((event) => {
      const time = formatTimeRange(formatter, event.startTime, event.endTime)
      const title = event.title.trim().slice(0, 200) || time
      return {
        title,
        time,
        label: this.choiceLabel(event),
        color: event.calendarColor ?? null,
        provider: event.provider
      }
    })
  }

  /** Two or more meetings in progress and nothing settles it: ask which one. */
  private showMeetingChooser(
    selection: Extract<CalendarSelection, { kind: 'ambiguous' }>,
    providerId: string
  ): void {
    const shown = selection.candidates.slice(0, MAX_MEETING_CHOICES)
    // The chooser is this tie's prompt; it is not shown again for it.
    this.setPrompted([selection.key])
    this.chooserShownKey = selection.key
    this.logDecision('prompt', 'meeting_choice_required', {
      providerId,
      candidateCount: selection.candidates.length,
      shownCount: shown.length
    })
    const copy = (): {
      title: string
      body: string
      noneLabel: string
      noneHint: string
      groupLabel: string
    } => ({
      title: tMain('recording.whichMeetingTitle'),
      body: tMain('recording.whichMeetingBody'),
      noneLabel: tMain('recording.noneOfTheseMeetings'),
      noneHint: tMain('recording.noneOfTheseMeetingsHint'),
      groupLabel: tMain('recording.meetingChoicesLabel')
    })
    const text = copy()
    this.showBanner(
      'meeting_choice',
      {
        requestId: null,
        nextRequestId: this.autoRecordRequestId + 1,
        providerId,
        candidateCount: selection.candidates.length,
        shownCount: shown.length
      },
      {
        title: text.title,
        body: text.body,
        primaryActionLabel: '',
        choices: {
          items: this.choiceItems(shown),
          noneLabel: text.noneLabel,
          noneHint: text.noneHint,
          groupLabel: text.groupLabel
        },
        localize: () => ({
          ...copy(),
          primaryActionLabel: '',
          items: this.choiceItems(shown)
        }),
        kind: 'meeting-detection',
        autoDismissMs: MEETING_CHOICE_TIMEOUT_MS,
        suppressAppActivationWhileVisible: true,
        onPrimaryAction: () => {},
        onChoice: (index) => this.handleMeetingChoice(selection, shown, providerId, index),
        onDismiss: () => {
          this.chooserShownKey = null
          for (const event of selection.candidates) this.dismissedCandidateIds.add(event.id)
        }
      }
    )
  }

  private handleMeetingChoice(
    selection: Extract<CalendarSelection, { kind: 'ambiguous' }>,
    shown: CalendarEvent[],
    providerId: string,
    index: number | null
  ): void {
    this.chooserShownKey = null
    const offered = index === null ? null : (shown[index] ?? null)
    // The chooser may have been open for a while: a meeting that has since ended is not recorded.
    const event = offered ? this.stillOfferable(offered.id) : null
    if (offered && !event) {
      this.logDecision('skip', 'meeting_choice_stale', { selectionKind: 'ambiguous' })
      return
    }
    this.pickedEventIdByKey.set(selection.key, event?.id ?? null)
    this.pickedChoiceByKey.delete(selection.key)
    // The pick is this tie's answer: a cancelled start does not bring the chooser back.
    this.setPrompted([selection.key], event ? [`event:${event.id}`] : [])
    focusMainWindow()
    if (event) {
      this.requestAutoRecord(
        event.title,
        meetingAppFromUrl(event.meetingUrl) ?? providerId,
        event,
        true,
        { calendarLink: 'event', eventChoice: 'user_picked' }
      )
      this.scheduleSeriesOffer(event.id)
      return
    }
    this.requestAutoRecord(getMeetingProviderById(providerId)?.name ?? '', providerId, null, true, {
      calendarLink: 'none',
      eventChoice: 'user_picked'
    })
  }

  /** The tied meetings whose series the user asked to pick automatically. */
  private preferredCandidates(candidates: CalendarEvent[]): CalendarEvent[] {
    const picks = readSeriesPicks()
    return candidates.filter((event) => getEventSeriesPickFrom(picks, event) === 'preferred')
  }

  /**
   * A tie settled by a preferred series: that meeting is treated as the only one in progress, so
   * whether to record follows the same rule as a single meeting (auto-record on records, otherwise
   * the usual "start AI notes?" prompt). The preference only answers which meeting it is.
   */
  private pickPreferredSeries(
    selection: Extract<CalendarSelection, { kind: 'ambiguous' }>,
    event: CalendarEvent,
    providerId: string
  ): void {
    this.logDecision('prompt', 'preferred_series_picked', {
      providerId,
      candidateCount: selection.candidates.length
    })
    this.pickedEventIdByKey.set(selection.key, event.id)
    this.pickedChoiceByKey.set(selection.key, 'preferred_series')
    this.setPrompted([selection.key], [`event:${event.id}`])
    this.promptForCalendarEvent(event, providerId, {
      autoRecord: this.isAutoRecordMeeting(event),
      eventChoice: 'preferred_series'
    })
  }

  /**
   * After the user picked a meeting that repeats and nothing is remembered for its series, asks
   * once whether to pick it automatically. It is only asked about a recording that really runs:
   * the window picker may still be cancelled, or the start may fail. So the pick waits (up to
   * `SERIES_OFFER_START_WAIT_MS`) and `checkAwaitedSeriesOffer` asks once the recording of that
   * meeting is running. The same for a pick made in the banner and one made in the app.
   */
  private scheduleSeriesOffer(eventId: string): void {
    // A new pick always ends an older wait, whatever it is about.
    this.cancelSeriesOffer('replaced')
    const event = this.getCalendarEvents().find((candidate) => candidate.id === eventId)
    if (!event || !isSeriesEvent(event) || getEventSeriesPick(event) !== 'none') return
    this.seriesOfferEventId = eventId
    this.seriesOfferAwaiting = { eventId, until: this.getNow() + SERIES_OFFER_START_WAIT_MS }
  }

  private startSeriesOfferTimer(eventId: string): void {
    const generation = this.stopGeneration
    this.seriesOfferTimer = setTimeout(() => {
      this.seriesOfferTimer = null
      if (generation !== this.stopGeneration) return
      // The recording may have ended meanwhile: then nothing is asked.
      if (!this.isRecordingEvent(eventId)) return
      // Asked, or no longer wanted: the wait is over. A busy window leaves it for a later poll.
      if (this.offerSeriesPreference(eventId)) this.seriesOfferAwaiting = null
    }, SERIES_OFFER_DELAY_MS)
  }

  /** A recording of this meeting is running. */
  private isRecordingEvent(eventId: string): boolean {
    const state = this.recordingService.getState()
    return state.isRecording && state.calendarEventId === eventId
  }

  /** Polled: a waiting pick is asked about once its recording runs, or dropped. */
  private checkAwaitedSeriesOffer(): void {
    const awaiting = this.seriesOfferAwaiting
    if (!awaiting) {
      // A question on screen whose recording is no longer the one running (it stopped and another
      // started between two polls) goes away; answering it would save nothing anyway.
      const shownFor = this.seriesOfferEventId
      if (
        shownFor !== null &&
        this.recordingService.getState().isRecording &&
        !this.isRecordingEvent(shownFor)
      ) {
        this.cancelSeriesOffer('other_recording')
      }
      return
    }
    if (this.getNow() > awaiting.until) {
      this.cancelSeriesOffer('start_expired')
      return
    }
    const state = this.recordingService.getState()
    if (!state.isRecording) return
    if (state.calendarEventId !== awaiting.eventId) {
      this.cancelSeriesOffer('other_recording')
      return
    }
    this.seriesOfferRecordingSeen = true
    if (this.seriesOfferTimer) return
    this.startSeriesOfferTimer(awaiting.eventId)
  }

  private cancelSeriesOffer(reason: string): void {
    const timerPending = this.seriesOfferTimer !== null
    if (this.seriesOfferTimer) {
      clearTimeout(this.seriesOfferTimer)
      this.seriesOfferTimer = null
    }
    const active =
      timerPending || this.seriesOfferAwaiting !== null || this.seriesOfferEventId !== null
    this.seriesOfferAwaiting = null
    this.seriesOfferEventId = null
    this.seriesOfferRecordingSeen = false
    this.seriesOfferSkipLogged = false
    // Nothing was waiting or on screen: nothing to hide.
    if (active) this.hideBanner('series-preference', reason)
  }

  /** Returns false only when the window refused (busy), so the question can be tried again. */
  private offerSeriesPreference(eventId: string): boolean {
    // Read again: the choice may have been made elsewhere (the Upcoming card) in the meantime.
    const event = this.getCalendarEvents().find((candidate) => candidate.id === eventId)
    if (!event || !isSeriesEvent(event) || getEventSeriesPick(event) !== 'none') {
      this.seriesOfferEventId = null
      return true
    }
    const title = truncateNoticeTitle(this.choiceItems([event])[0].title, 80)
    const copy = (): {
      title: string
      body: string
      primaryActionLabel: string
      secondaryActionLabel: string
    } => ({
      title: tMain('recording.alwaysPickTitle', { title }),
      body: tMain('recording.alwaysPickBody'),
      primaryActionLabel: tMain('recording.alwaysPickYes'),
      secondaryActionLabel: tMain('recording.alwaysPickNo')
    })
    const save = (pick: Exclude<SeriesPick, 'none'>): void => {
      this.seriesOfferEventId = null
      // Never remember a preference for a recording that is not running.
      if (!this.isRecordingEvent(eventId)) {
        logAutodocEvent({
          area: 'detection',
          message: 'Series pick preference not saved',
          context: { reason: 'no_start' }
        })
        return
      }
      const known = this.getCalendarEvents()
      setEventSeriesPick(known.find((candidate) => candidate.id === eventId) ?? event, pick, known)
      // Upcoming shows the pin right away.
      republishCalendarLabels()
      logAutodocEvent({
        area: 'detection',
        message: 'Series pick preference saved',
        context: { preferred: pick === 'preferred' }
      })
    }
    const text = copy()
    // It never replaces a banner that still waits for an answer: then it is simply not asked now.
    const shown = showNotificationWindow({
      ...text,
      localize: copy,
      kind: 'series-preference',
      autoDismissMs: SERIES_OFFER_TIMEOUT_MS,
      suppressAppActivationWhileVisible: true,
      onlyWhenIdle: true,
      onPrimaryAction: () => save('preferred'),
      onSecondaryAction: () => save('declined'),
      onDismiss: (reason) => {
        this.seriesOfferEventId = null
        logAutodocEvent({
          area: 'detection',
          message: 'Series pick question left unanswered',
          context: { reason }
        })
      }
    })
    // While the window is busy this is retried on every poll: log the first refusal only.
    if (shown || !this.seriesOfferSkipLogged) {
      logAutodocEvent({
        area: 'detection',
        message: shown ? 'Series pick question shown' : 'Series pick question skipped',
        context: { shown }
      })
    }
    this.seriesOfferSkipLogged = !shown
    return shown
  }

  /**
   * The current copy of a meeting the chooser offered, if it can still be recorded: not
   * cancelled or declined, and in progress or starting within the naming window of the call.
   */
  private stillOfferable(eventId: string): CalendarEvent | null {
    const event = this.getCalendarEvents().find((candidate) => candidate.id === eventId)
    if (!event || !isEligibleMeeting(event)) return null
    const now = this.getNow()
    if (event.startTime <= now && event.endTime >= now) return event
    const anchor = this.providerSignalStartedAt ?? now
    const soon =
      event.startTime > now &&
      event.startTime - NAMING_WINDOW_MS <= anchor &&
      anchor < event.startTime
    return soon ? event : null
  }

  private requestAutoRecord(
    title: string,
    providerId: string | null,
    event: CalendarEvent | null,
    confirmed: boolean,
    extra: { calendarLink?: CalendarLink; eventChoice?: CalendarEventChoice | null } = {}
  ): void {
    const payload: DetectionAutoRecordPayload = {
      requestId: ++this.autoRecordRequestId,
      providerId,
      hasCalendarEvent: event !== null,
      eventId: event?.id ?? null,
      recurringEventId: event?.recurringEventId ?? null,
      calendarLink: extra.calendarLink ?? (event ? 'event' : 'unknown'),
      eventChoice: extra.eventChoice ?? null
    }
    this.pendingAutoRecord = { title, payload, confirmed }
    this.unconfirmedAutoRecord = confirmed
      ? null
      : {
          requestId: payload.requestId,
          title,
          eventId: payload.eventId,
          providerId: payload.providerId
        }
    this.markAutoRecordPending()
    logAutodocEvent({
      area: 'detection',
      message: 'Auto-record requested',
      context: { ...loggablePayload(payload), confirmedByUser: confirmed }
    })
    this.broadcast('detection:auto-record', { ...payload })
  }

  private findUpcomingEventSoon(): CalendarEvent | null {
    const now = this.getNow()
    const events = this.getCalendarEvents()

    return (
      events.find(
        (event) =>
          !event.isAllDay && event.startTime > now && event.startTime - now < EVENT_WINDOW_MS
      ) ?? null
    )
  }

  private resetProviderState(): void {
    if (this.lastProviderSignalKey) {
      this.broadcast('detection:mic-inactive', {})
      this.lastProviderSignalKey = ''
    }
    this.suppressedProviderSignalKey = ''
    this.suppressedSelectionIds = null
    this.clearCallSelectionState()
  }

  private suppressCurrentMeetingSignal(
    providerSignalKey: string,
    selection: CalendarSelection
  ): void {
    const ids = selectionIds(selection)
    this.suppressedProviderSignalKey = providerSignalKey
    this.suppressedSelectionIds = ids ? new Set(ids) : null
    if (providerSignalKey) {
      this.lastProviderSignalKey = providerSignalKey
    }
    const key = selectionKey(selection)
    if (key) {
      this.setPrompted([key])
    }
  }

  /**
   * After a manual stop the same call does not prompt again for the same meetings: a choice that
   * is among the meetings suppressed counts as them.
   */
  private shouldSuppressPrompt(providerSignalKey: string, ids: string[] | null): boolean {
    if (!this.suppressedProviderSignalKey) {
      return false
    }

    if (providerSignalKey !== this.suppressedProviderSignalKey) {
      this.suppressedProviderSignalKey = ''
      this.suppressedSelectionIds = null
      return false
    }

    if (ids === null) {
      return true
    }

    const suppressed = this.suppressedSelectionIds
    if (suppressed && ids.length > 0 && ids.every((id) => suppressed.has(id))) {
      return true
    }

    this.suppressedSelectionIds = null
    return false
  }

  private markAutoRecordPending(): void {
    this.autoRecordPendingUntil = this.getNow() + AUTO_RECORD_START_GRACE_MS
  }

  private clearAutoRecordPending(startedRecording = false): void {
    const request = this.pendingAutoRecord
    this.autoRecordPendingUntil = 0
    this.pendingAutoRecord = null
    this.sourceSelectionPending = false
    // A pending start that ends without a recording leaves nothing to ask a preference about.
    if (
      !startedRecording &&
      request !== null &&
      request.payload.eventId !== null &&
      request.payload.eventId === this.seriesOfferEventId &&
      !this.isRecordingEvent(request.payload.eventId)
    ) {
      this.cancelSeriesOffer('start_cleared')
    }
  }

  private isAutoRecordPending(): boolean {
    if (this.autoRecordPendingUntil === 0) return false
    if (this.getNow() < this.autoRecordPendingUntil) return true
    this.autoRecordPendingUntil = 0
    return false
  }

  private broadcast(channel: string, payload: Record<string, unknown>): void {
    const windows = BrowserWindow.getAllWindows()
    for (const win of windows) {
      win.webContents.send(channel, payload)
    }
  }
}
