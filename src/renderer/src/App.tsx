import { updateInstallBlockMessage } from './services/update-install-status'
import { startTimeZoneReporting } from './services/time-zone-report'
import { useT } from './services/i18n'
import { useEffect, useRef, useState } from 'react'
import { HashRouter, Navigate, Routes, Route, useLocation } from 'react-router-dom'
import { Sidebar } from './components/Sidebar'
import { Upcoming } from './pages/Upcoming'
import { Recordings } from './pages/Recordings'
import { MeetingDetail } from './pages/MeetingDetail'
import { Search } from './pages/Search'
import { AskAI } from './pages/AskAI'
import { useAskAiAvailable } from './stores/ask-ai-availability'
import { Settings } from './pages/Settings'
import { ROUTES } from '../../shared/constants'
import { NOTES_ENGINE_VERSION } from '../../shared/notes-feedback'
import { useRecording } from './hooks/useRecording'
import { useRecordingStore } from './stores/recording'
import {
  buildAutoRecordSelectionContext,
  buildRecordingTrackingContext,
  chooseAutoRecordSource,
  type AutoRecordSourceSelection
} from './services/window-detection'
import {
  AUTO_RECORD_WINDOW_POLL_MS,
  AUTO_RECORD_WINDOW_WAIT_MS,
  cancelAutoRecordWait,
  sleepForAutoRecordWait,
  type AutoRecordWindowWait
} from './services/auto-record-wait'
import { RecordingBanner } from './components/RecordingBanner'
import { AudioOnlyReminderBanner } from './components/AudioOnlyReminderBanner'
import { useAudioOnlyReminder } from './hooks/useAudioOnlyReminder'
import { VideoCaptureWarning } from './components/VideoCaptureWarning'
import { MeetingDetectedBanner } from './components/MeetingDetectedBanner'
import { PermissionToast } from './components/PermissionToast'
import { LowSpecMacProcessingBanner } from './components/LowSpecMacProcessingBanner'
import { AnnouncementQueue } from './components/AnnouncementQueue'
import { ReleaseNotesLink } from './components/ReleaseNotesLink'
import { NotesEngineUpgradeBanner } from './components/NotesEngineUpgradeBanner'
import { Onboarding } from './pages/Onboarding'
import type { UpdateStatus } from '../../preload/ipc.d'
import {
  endAnalyticsSession,
  identifyConsentedInstall,
  initAnalytics,
  restoreAnalyticsConsent,
  setAnalyticsContext,
  startAnalyticsSession,
  toDurationBucket,
  trackDailyActiveIfNeeded,
  trackEvent,
  trackFirstEventOnce,
  trackPendingAppUpdate,
  trackPendingUpdateDownload
} from './services/analytics'
import {
  rememberTranscriptionComplete,
  trackMeetingProcessed,
  type MeetingProcessTimes
} from './services/meeting-processed-analytics'
import {
  recordDiagnosticAction,
  recordPersistentDiagnosticAction,
  setDiagnosticConsentEnabled
} from './services/diagnostic-trail'
import { updateRendererSentryConsent } from './services/renderer-sentry'
import { UpdateDiskFullAlert } from './components/UpdateDiskFullAlert'
import { onManualUpdateCheckStarted } from './services/update-check-events'
import { useCalendarStore } from './stores/calendar'
import { getSavedSourcePreference } from './services/recording-source-preferences'
import { useRecordingPickerStore } from './stores/recording-picker'
import { logPickerOpened } from './services/picker-diagnostics'
import { useToastStore } from './stores/toast'
import type { AppRuntimeInfo } from '../../shared/types'
import { hasCurrentOrImminentMeeting } from './services/feedback-prompt-safety'

function RouteDiagnosticTracker() {
  const location = useLocation()

  useEffect(() => {
    recordDiagnosticAction({
      category: 'navigation',
      action: 'route_viewed',
      details: {
        path: location.pathname
      }
    })
  }, [location.pathname])

  return null
}

/** Ask AI is hidden on machines that cannot run it well, so a stale link goes home. */
function AskAiRoute() {
  const available = useAskAiAvailable()
  if (available === null) return null
  return available ? <AskAI /> : <Navigate to={ROUTES.upcoming} replace />
}

function UpdateReadyPrompt({
  onVisibilityChange
}: {
  onVisibilityChange?: (visible: boolean) => void
}) {
  const t = useT()
  const isRecording = useRecordingStore((state) => state.isRecording)
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null)
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null)
  const [showUpToDateBanner, setShowUpToDateBanner] = useState(false)
  const [diskFullDismissed, setDiskFullDismissed] = useState(false)
  const location = useLocation()
  const previousUpdateState = useRef<UpdateStatus['state']>('idle')
  const manualUpdateCheckPending = useRef(false)

  useEffect(() => {
    let cancelled = false

    const applyUpdateStatus = (status: UpdateStatus | undefined) => {
      if (cancelled || !status) {
        return
      }

      setUpdateStatus(status)
      if (status.state !== 'downloaded') {
        setDismissedVersion(null)
      }
      // A later disk-full failure (after a retry) should show the alert again.
      if (status.state !== 'error' || status.errorKind !== 'disk-full') {
        setDiskFullDismissed(false)
      }

      const previousState = previousUpdateState.current
      previousUpdateState.current = status.state

      if (
        status.state === 'idle' &&
        previousState === 'checking' &&
        manualUpdateCheckPending.current
      ) {
        manualUpdateCheckPending.current = false
        setShowUpToDateBanner(true)
        return
      }

      if (status.state === 'checking') {
        setShowUpToDateBanner(false)
        return
      }

      if (status.state !== 'idle') {
        manualUpdateCheckPending.current = false
        setShowUpToDateBanner(false)
      }
    }

    window.electronAPI.invoke('updater:get-status').then(applyUpdateStatus)

    const unsubscribeManualCheck = onManualUpdateCheckStarted(() => {
      manualUpdateCheckPending.current = true
      setShowUpToDateBanner(false)
    })
    const unsubscribeStatus = window.electronAPI.on('updater:status', applyUpdateStatus)
    const unsubscribeOpenSettings = window.electronAPI.on('updater:open-settings', () => {
      window.location.hash = `#${ROUTES.settings}`
    })

    return () => {
      cancelled = true
      unsubscribeManualCheck()
      unsubscribeStatus()
      unsubscribeOpenSettings()
    }
  }, [])

  useEffect(() => {
    if (!showUpToDateBanner) {
      return
    }

    const dismissTimer = window.setTimeout(() => setShowUpToDateBanner(false), 6_000)
    return () => window.clearTimeout(dismissTimer)
  }, [showUpToDateBanner])

  const downloadedPromptVisible = Boolean(
    updateStatus &&
    (updateStatus.state === 'installing' ||
      (updateStatus.state === 'downloaded' &&
        dismissedVersion !== (updateStatus.version ?? 'unknown')))
  )
  const diskFullVisible =
    updateStatus?.state === 'error' &&
    updateStatus.errorKind === 'disk-full' &&
    !diskFullDismissed &&
    // Settings shows its own card in the About area.
    location.pathname !== ROUTES.settings
  const promptVisible = showUpToDateBanner || downloadedPromptVisible || diskFullVisible

  useEffect(() => {
    onVisibilityChange?.(promptVisible)
  }, [onVisibilityChange, promptVisible])

  useEffect(() => () => onVisibilityChange?.(false), [onVisibilityChange])

  if (showUpToDateBanner) {
    return (
      <div className="app-banner mx-6 mt-2 mb-0 bg-sage-light border border-sage/25 rounded-lg px-4 py-3 shadow-sm animate-[slideDown_300ms_ease] min-w-0">
        <div className="app-banner-row">
          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-bg-card text-sage shadow-[inset_0_0_0_1px_rgba(122,158,126,0.34)] [animation:checkCirclePop_420ms_ease-out]">
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              className="size-3.5 [animation:checkStroke_520ms_ease-out_120ms_both]"
              fill="none"
            >
              <path
                d="M5 10.3 8.3 13.5 15.2 6.5"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <div className="app-banner-copy">
            <p className="text-[12px] font-semibold leading-5 text-sage-dark">
              {t('ui.youReUpToDate')}
            </p>
            <p className="text-[11px] leading-5 text-ink-muted">
              {t('ui.autoDocIsRunningTheLatestAvailableVersion')}
            </p>
          </div>
          <div className="app-banner-actions">
            <button
              type="button"
              aria-label={t('ui.dismissUpToDateMessage')}
              onClick={() => setShowUpToDateBanner(false)}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-sage-dark transition-colors hover:bg-bg-card hover:text-sage-dark focus:outline-none focus:ring-2 focus:ring-sage/40"
            >
              <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none">
                <path
                  d="M4 4 12 12M12 4 4 12"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (diskFullVisible) {
    return (
      <UpdateDiskFullAlert
        variant="banner"
        onTryAgain={() => void window.electronAPI.invoke('updater:check')}
        onDismiss={() => setDiskFullDismissed(true)}
      />
    )
  }

  if (
    !updateStatus ||
    (updateStatus.state !== 'downloaded' && updateStatus.state !== 'installing')
  ) {
    return null
  }

  const version = updateStatus.version ?? 'unknown'
  const isInstalling = updateStatus.state === 'installing'
  const installBlockedReason = isRecording
    ? t('settings.finishRecordingBeforeRestart')
    : updateInstallBlockMessage(updateStatus.installBlockedReason, t)

  if (!isInstalling && dismissedVersion === version) {
    return null
  }

  const handleRestart = () => {
    if (installBlockedReason || isInstalling) return
    setUpdateStatus({ state: 'installing', version: updateStatus.version })
    trackEvent('update_install_requested', {
      available_version: updateStatus.version ?? 'unknown',
      surface: location.pathname === ROUTES.settings ? 'settings' : 'update_prompt'
    })
    void window.electronAPI.invoke('updater:install').then((result) => {
      if (result?.blockedReason)
        setUpdateStatus({
          state: 'downloaded',
          version: updateStatus.version,
          installBlockedReason: result.blockedReason
        })
    })
  }

  return (
    <div className="app-banner mx-6 mt-2 mb-0 bg-bg-card border border-sage/30 rounded-lg px-4 py-3 shadow-sm animate-[slideDown_300ms_ease] min-w-0">
      <div className="app-banner-row">
        <span className="mt-1.5 h-2 w-2 rounded-full bg-sage" aria-hidden="true" />
        <div className="app-banner-copy">
          <p className="text-[12px] font-semibold text-ink">
            {isInstalling ? t('settings.restarting') : t('ui.updateReady')}
          </p>
          <p className="text-[11px] text-ink-muted">
            {isInstalling
              ? t('ui.autoDocWillReopenAfterTheUpdateInstalls')
              : (installBlockedReason ?? t('settings.restartToUpdate', { version }))}
          </p>
        </div>
        <div className="app-banner-actions">
          {!isInstalling && (
            <ReleaseNotesLink
              label={t('whatsNew.releaseNotes')}
              version={version}
              external
              className="text-[12px] font-medium text-ink-muted hover:text-ink transition-colors"
            />
          )}
          {!isInstalling && (
            <button
              type="button"
              onClick={() => setDismissedVersion(version)}
              className="text-[12px] font-medium text-ink-muted hover:text-ink transition-colors"
            >
              {t('ui.later')}
            </button>
          )}
          <button
            type="button"
            onClick={handleRestart}
            disabled={isInstalling || Boolean(installBlockedReason)}
            className="i18n-btn text-[12px] font-semibold text-on-brand bg-sage px-3 py-1.5 rounded-lg hover:bg-sage-dark transition-colors disabled:opacity-60"
          >
            {isInstalling ? t('settings.restarting') : t('ui.restart')}
          </button>
        </div>
      </div>
    </div>
  )
}

export default function App() {
  // Keep main's idea of the time zone current whichever page is open.
  useEffect(() => startTimeZoneReporting(), [])
  const [onboardingDone, setOnboardingDone] = useState<boolean | null>(null)
  const [lowSpecBannerVisible, setLowSpecBannerVisible] = useState(false)
  const [notesEngineBannerVisible, setNotesEngineBannerVisible] = useState(false)
  const [languageAnnouncementVisible, setLanguageAnnouncementVisible] = useState(false)
  const [updatePromptVisible, setUpdatePromptVisible] = useState(false)
  const [notificationPromptVisible, setNotificationPromptVisible] = useState(false)
  const [calendarStateReady, setCalendarStateReady] = useState(false)
  const [feedbackClock, setFeedbackClock] = useState(() => Date.now())
  const {
    isRecording,
    meetingId: recordingMeetingId,
    sourceName,
    calendarTitle,
    videoDisabled,
    elapsedSeconds,
    handleStop,
    fetchSources,
    handleStart
  } = useRecording()
  const audioOnlyReminder = useAudioOnlyReminder({
    isRecording,
    meetingId: recordingMeetingId,
    videoDisabled
  })

  const { events, setAccounts, setEvents, beginSync, endSync, subscribeAccounts } =
    useCalendarStore()
  const recordingPickerOpen = useRecordingPickerStore((state) => state.isOpen)
  const permissionToastVisible = useToastStore((state) => state.activeToast !== null)
  const transcriptionFailures = useRef<Record<string, string>>({})
  const transcriptionCompletions = useRef<Set<string>>(new Set())
  const transcriptionStarted = useRef<Record<string, number>>({})
  const segmentationFailures = useRef<Record<string, string>>({})
  const segmentationCompletions = useRef<Set<string>>(new Set())
  const segmentationNoNotes = useRef<Set<string>>(new Set())
  const notesGenerationStarted = useRef<Record<string, number>>({})
  const meetingProcessTimes = useRef(new Map<string, MeetingProcessTimes>())
  const meetingProcessedEmissions = useRef(new Set<string>())
  const whisperFailureKey = useRef<string | null>(null)
  const ollamaFailureKey = useRef<string | null>(null)
  const autoRecordStartInFlight = useRef(false)
  const autoRecordWait = useRef<AutoRecordWindowWait | null>(null)
  const isRecordingRef = useRef(isRecording)
  isRecordingRef.current = isRecording
  const recordingActionsRef = useRef({ fetchSources, handleStart })
  recordingActionsRef.current = { fetchSources, handleStart }
  const runtimeInfoRef = useRef<AppRuntimeInfo | null>(null)

  useEffect(() => {
    // Initialize analytics early (stays opted-out until consent is restored/given)
    initAnalytics()

    window.electronAPI.invoke('prefs:get-onboarding-complete').then(setOnboardingDone)

    // Restore analytics consent for returning users
    void (async () => {
      const [consent, runtimeInfo] = await Promise.all([
        window.electronAPI.invoke('prefs:get-analytics-consent'),
        window.electronAPI.invoke('app:get-runtime-info').catch(() => null)
      ])

      if (runtimeInfo) {
        runtimeInfoRef.current = runtimeInfo
        setAnalyticsContext(runtimeInfo)
      }

      restoreAnalyticsConsent(consent === true)
      setDiagnosticConsentEnabled(consent === true)
      updateRendererSentryConsent(consent === true)
      if (consent === true) {
        await identifyConsentedInstall()
        await trackPendingAppUpdate('observed-after-consent')
        await trackPendingUpdateDownload()
        recordDiagnosticAction({
          category: 'app',
          action: 'app_opened'
        })
        trackEvent('app_opened')
        await startAnalyticsSession()
        await trackDailyActiveIfNeeded()
      }
    })()

    const unsubConsent = window.electronAPI.on('prefs:analytics-consent-changed', (enabled) => {
      restoreAnalyticsConsent(enabled)
      setDiagnosticConsentEnabled(enabled)
      updateRendererSentryConsent(enabled)
      if (enabled) void trackPendingUpdateDownload()
    })
    const unsubUpdateDownload = window.electronAPI.on('updater:status', (status) => {
      if (status.state === 'downloaded') void trackPendingUpdateDownload()
    })
    let unsubE2ETrackAnalytics: (() => void) | null = null
    let disposed = false
    void window.electronAPI
      .invoke('e2e:get-detection-state')
      .then(() => {
        const unsubscribe = window.electronAPI.on(
          'e2e:track-analytics-event',
          ({ event, properties }) => {
            trackEvent(event, properties)
          }
        )
        if (disposed) {
          unsubscribe()
        } else {
          unsubE2ETrackAnalytics = unsubscribe
        }
      })
      .catch(() => {})

    const handleBeforeUnload = () => {
      void endAnalyticsSession()
    }
    window.addEventListener('beforeunload', handleBeforeUnload)

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
      void endAnalyticsSession()
      unsubConsent()
      unsubUpdateDownload()
      disposed = true
      unsubE2ETrackAnalytics?.()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let syncGeneration = 0

    const syncCalendarState = async () => {
      const generation = ++syncGeneration
      setCalendarStateReady(false)
      try {
        const accounts = await window.electronAPI.invoke('calendar:get-accounts')
        if (cancelled || generation !== syncGeneration) return
        setAccounts(accounts)

        if (accounts.length === 0) {
          setEvents([])
          setCalendarStateReady(true)
          return
        }
        // Startup restore reads the calendar (local Outlook goes through COM,
        // which can take seconds). Drive the syncing flag so the Upcoming
        // header shows "Syncing" instead of a non-disabled "Sync" button.
        // This fetch owns one sync token: the shared flag only clears once
        // every in-flight fetch releases, so surfaces cannot clear each other.
        const syncToken = {}
        beginSync(syncToken)
        try {
          const events = await window.electronAPI.invoke('calendar:get-events')
          if (cancelled || generation !== syncGeneration) return
          setEvents(events)
        } finally {
          endSync(syncToken)
        }
        setCalendarStateReady(true)
      } catch (err) {
        console.error('Failed to sync calendar state:', err)
      }
    }

    void syncCalendarState()

    const unsubscribeEvents = window.electronAPI.on('calendar:events-updated', (events) => {
      setEvents(events)
      setCalendarStateReady(true)
    })
    const unsubscribeConnection = window.electronAPI.on('calendar:connection-changed', () => {
      void syncCalendarState()
    })
    // An account marked as needing attention clears, or macOS Calendar resumes, without the
    // user connecting again.
    const unsubscribeAccounts = subscribeAccounts()

    return () => {
      cancelled = true
      unsubscribeEvents()
      unsubscribeConnection()
      unsubscribeAccounts()
    }
  }, [beginSync, endSync, setAccounts, setEvents, subscribeAccounts])

  useEffect(() => {
    const unsubscribe = window.electronAPI.on('feedback:critical-ui-changed', (visible) => {
      setNotificationPromptVisible(visible)
    })
    const interval = window.setInterval(() => setFeedbackClock(Date.now()), 30_000)

    return () => {
      unsubscribe()
      window.clearInterval(interval)
    }
  }, [])

  useEffect(() => {
    const unsubTranscription = window.electronAPI.on('transcription:status-changed', (payload) => {
      if (payload.status !== 'failed') {
        delete transcriptionFailures.current[payload.meetingId]
      }

      if (
        (payload.status === 'downloading' ||
          payload.status === 'transcribing' ||
          payload.status === 'diarizing') &&
        transcriptionStarted.current[payload.meetingId] === undefined
      ) {
        transcriptionStarted.current[payload.meetingId] = performance.now()
        trackEvent('transcription_started', {
          backend: runtimeInfoRef.current?.transcriptionBackend ?? 'unknown',
          model: runtimeInfoRef.current?.whisperModel ?? 'unknown'
        })
      }

      if (payload.status === 'complete') {
        if (!transcriptionCompletions.current.has(payload.meetingId)) {
          transcriptionCompletions.current.add(payload.meetingId)
          const startedAt = transcriptionStarted.current[payload.meetingId]
          delete transcriptionStarted.current[payload.meetingId]
          const transcriptionDurationSec =
            startedAt === undefined ? undefined : (performance.now() - startedAt) / 1000
          trackEvent('transcription_completed', {
            backend: runtimeInfoRef.current?.transcriptionBackend ?? 'unknown',
            model: runtimeInfoRef.current?.whisperModel ?? 'unknown',
            processing_time_bucket:
              transcriptionDurationSec === undefined
                ? undefined
                : toDurationBucket(transcriptionDurationSec)
          })
          if (transcriptionDurationSec !== undefined) {
            rememberTranscriptionComplete(
              meetingProcessTimes.current,
              payload.meetingId,
              payload.recordingDurationSec,
              transcriptionDurationSec
            )
          }
        }
        return
      }

      if (payload.status !== 'failed') return

      const errorCode = payload.errorCode ?? 'unknown'
      if (transcriptionFailures.current[payload.meetingId] === errorCode) return
      transcriptionFailures.current[payload.meetingId] = errorCode
      delete transcriptionStarted.current[payload.meetingId]
      trackEvent('transcription_failed', {
        backend: runtimeInfoRef.current?.transcriptionBackend ?? 'unknown',
        model: runtimeInfoRef.current?.whisperModel ?? 'unknown',
        failure_code: errorCode
      })
    })

    const unsubSegmentation = window.electronAPI.on('segmentation:status-changed', (payload) => {
      // An interrupted job only restates the status on disk; no notes were generated or failed.
      if (payload.interrupted) {
        delete notesGenerationStarted.current[payload.meetingId]
        return
      }
      if (payload.status !== 'failed') {
        delete segmentationFailures.current[payload.meetingId]
      }

      if (
        (payload.status === 'downloading-model' || payload.status === 'segmenting') &&
        notesGenerationStarted.current[payload.meetingId] === undefined
      ) {
        notesGenerationStarted.current[payload.meetingId] = performance.now()
        segmentationCompletions.current.delete(payload.meetingId)
        segmentationNoNotes.current.delete(payload.meetingId)
        trackEvent('notes_generation_started', { notes_engine_version: NOTES_ENGINE_VERSION })
      }

      if (payload.status === 'complete') {
        if (!segmentationCompletions.current.has(payload.meetingId)) {
          segmentationCompletions.current.add(payload.meetingId)
          const startedAt = notesGenerationStarted.current[payload.meetingId]
          delete notesGenerationStarted.current[payload.meetingId]
          const notesDurationSec =
            startedAt === undefined ? undefined : (performance.now() - startedAt) / 1000
          const processing_time_bucket =
            notesDurationSec === undefined ? undefined : toDurationBucket(notesDurationSec)
          if (payload.errorCode === 'scan_or_persist') {
            trackEvent('notes_layout_degraded', {
              notes_engine_version: startedAt === undefined ? 'unknown' : NOTES_ENGINE_VERSION,
              failure_code: 'scan_or_persist',
              notes_layout: 'v1',
              processing_time_bucket
            })
          } else {
            trackEvent('notes_generated', {
              notes_engine_version: startedAt === undefined ? 'unknown' : NOTES_ENGINE_VERSION,
              processing_time_bucket,
              notes_layout: payload.notesLayout ?? 'unknown',
              grouping_fallback: payload.groupingFallback === true
            })
            void trackFirstEventOnce('notes_generated', 'first_notes_generated')
            void trackFirstEventOnce('user_activated', 'user_activated', {
              activation_reason: 'first_notes_generated'
            })
          }
          trackMeetingProcessed({
            store: meetingProcessTimes.current,
            emitted: meetingProcessedEmissions.current,
            meetingId: payload.meetingId,
            runtimeInfo: runtimeInfoRef.current,
            notesOutcome: 'generated',
            notesDurationSec
          })
          if (payload.groupingFallback) {
            trackEvent('notes_step_degraded', {
              step: 'grouping',
              grouping_fallback: true
            })
          }
        }
        return
      }

      if (payload.status === 'no-notes') {
        if (!segmentationNoNotes.current.has(payload.meetingId)) {
          segmentationNoNotes.current.add(payload.meetingId)
          delete notesGenerationStarted.current[payload.meetingId]
          trackEvent('notes_not_generated', {
            reason_code: 'no_notes_detected',
            notes_engine_version: NOTES_ENGINE_VERSION
          })
          trackMeetingProcessed({
            store: meetingProcessTimes.current,
            emitted: meetingProcessedEmissions.current,
            meetingId: payload.meetingId,
            runtimeInfo: runtimeInfoRef.current,
            notesOutcome: 'did_not_run'
          })
        }
        return
      }

      if (payload.status !== 'failed') return

      const errorCode = payload.errorCode ?? 'unknown'
      if (segmentationFailures.current[payload.meetingId] === errorCode) return
      segmentationFailures.current[payload.meetingId] = errorCode
      delete notesGenerationStarted.current[payload.meetingId]
      trackEvent('notes_generation_failed', {
        failure_code: errorCode,
        notes_engine_version: NOTES_ENGINE_VERSION
      })
      trackMeetingProcessed({
        store: meetingProcessTimes.current,
        emitted: meetingProcessedEmissions.current,
        meetingId: payload.meetingId,
        runtimeInfo: runtimeInfoRef.current,
        notesOutcome: 'did_not_run'
      })
    })

    const unsubWhisper = window.electronAPI.on('whisper:setup-progress', (status) => {
      if (status.phase !== 'error') {
        whisperFailureKey.current = null
        return
      }

      const failedStep = status.failedStep ?? 'unknown'
      const errorKey = `${failedStep}:${status.error ?? ''}`
      if (whisperFailureKey.current === errorKey) return
      whisperFailureKey.current = errorKey
      trackEvent('setup_component_failed', {
        component: 'whisper',
        phase: failedStep,
        failure_code: failedStep,
        attempt_number: 1
      })
    })

    const unsubOllama = window.electronAPI.on('ollama:setup-progress', (status) => {
      if (status.phase !== 'error') {
        ollamaFailureKey.current = null
        return
      }

      const failedStep = status.failedStep ?? 'unknown'
      const errorKey = `${failedStep}:${status.error ?? ''}`
      if (ollamaFailureKey.current === errorKey) return
      ollamaFailureKey.current = errorKey
      trackEvent('setup_component_failed', {
        component: 'ollama',
        phase: failedStep,
        failure_code: failedStep,
        attempt_number: 1
      })
    })

    const unsubSegmentationDiagnostic = window.electronAPI.on(
      'segmentation:diagnostic-event',
      (payload) => {
        trackEvent(`segmentation_${payload.event}`, {
          ...payload.properties
        })
      }
    )

    return () => {
      unsubTranscription()
      unsubSegmentation()
      unsubWhisper()
      unsubOllama()
      unsubSegmentationDiagnostic()
    }
  }, [])

  // Auto-start recording when user clicks "Start AI Notes" from floating notification
  useEffect(() => {
    if (isRecording) {
      autoRecordStartInFlight.current = false
      cancelAutoRecordWait(autoRecordWait, 'recording_started')
    }
  }, [isRecording])

  useEffect(() => {
    return () => {
      cancelAutoRecordWait(autoRecordWait, 'unmounted')
    }
  }, [])

  useEffect(() => {
    const unsub = window.electronAPI.on('detection:auto-record', (payload) => {
      const { providerId, hasCalendarEvent } = payload
      // Main's choice wins over an open "Which meeting is this?" step.
      const picker = useRecordingPickerStore.getState()
      if (picker.isOpen && picker.step === 'meeting') picker.closePicker()
      void (async () => {
        if (isRecordingRef.current) return
        // A newer request replaces a pending wait for a meeting window.
        if (cancelAutoRecordWait(autoRecordWait, 'superseded')) {
          autoRecordStartInFlight.current = false
        }
        if (autoRecordStartInFlight.current) return
        autoRecordStartInFlight.current = true
        const selectionContext = buildAutoRecordSelectionContext(payload)
        recordDiagnosticAction({
          category: 'recording',
          action: 'auto_record_requested',
          details: {
            providerId,
            hasCalendarEvent
          }
        })
        // Slack turns the mic on in its pre-join preview, before the huddle window exists, so
        // for Slack keep looking for the meeting window instead of escalating straight away.
        const wait: AutoRecordWindowWait | null =
          providerId === 'slack'
            ? {
                requestId: payload.requestId,
                eventId: payload.eventId,
                attempt: 0,
                cancelled: false,
                wake: null
              }
            : null
        autoRecordWait.current = wait
        try {
          let selection: AutoRecordSourceSelection
          let startsAutomatically = false
          let attempt = 0
          let lastLoggedOutcome: string | null = null
          const waitStartedAt = Date.now()
          for (;;) {
            attempt++
            if (wait) wait.attempt = attempt
            const sources = await recordingActionsRef.current.fetchSources()
            if (wait?.cancelled) return
            selection = chooseAutoRecordSource(
              sources,
              selectionContext,
              getSavedSourcePreference(selectionContext)
            )
            startsAutomatically = selection.source !== null && selection.confidence === 'high'
            const waitingForMeetingWindow =
              wait !== null &&
              !startsAutomatically &&
              Date.now() - waitStartedAt < AUTO_RECORD_WINDOW_WAIT_MS
            const outcome = startsAutomatically ? 'auto_start' : 'selection_required'
            // Log the first attempt, the final outcome and any change, not every tick.
            if (attempt === 1 || !waitingForMeetingWindow || outcome !== lastLoggedOutcome) {
              lastLoggedOutcome = outcome
              // Persistent so the outcome reaches the app log without analytics consent.
              recordPersistentDiagnosticAction({
                category: 'recording',
                action: 'auto_record_decision',
                details: {
                  requestId: payload.requestId,
                  outcome,
                  attempt,
                  waitingForMeetingWindow,
                  hasCalendarEvent,
                  providerHint: selection.providerHint,
                  selectionMethod: selection.method,
                  selectionConfidence: selection.confidence,
                  windowCount: selection.windowCount,
                  meetingWindowCount: selection.meetingWindowCount,
                  browserWindowCount: selection.browserWindowCount,
                  bestScore: selection.bestScore,
                  secondBestScore: selection.secondBestScore,
                  hasEventId: payload.eventId !== null,
                  candidates: selection.candidates,
                  chosenIndex: selection.chosenIndex
                }
              })
            }
            if (!waitingForMeetingWindow || !wait) break
            await sleepForAutoRecordWait(wait, AUTO_RECORD_WINDOW_POLL_MS)
            if (wait.cancelled) return
          }
          if (autoRecordWait.current === wait) autoRecordWait.current = null

          if (selection.source && selection.confidence === 'high') {
            try {
              await recordingActionsRef.current.handleStart(
                selection.source.id,
                selection.source.name,
                selectionContext,
                buildRecordingTrackingContext(
                  selection.source,
                  selection.source,
                  selectionContext,
                  'auto_record'
                )
              )
            } catch (startError) {
              recordPersistentDiagnosticAction({
                category: 'recording',
                action: 'auto_record_start_outcome',
                details: {
                  outcome: 'failed',
                  requestId: payload.requestId,
                  hasEventId: payload.eventId !== null,
                  error: (startError instanceof Error
                    ? startError.message
                    : String(startError)
                  ).slice(0, 300)
                }
              })
              throw startError
            }
            recordPersistentDiagnosticAction({
              category: 'recording',
              action: 'auto_record_start_outcome',
              details: {
                outcome: 'started',
                requestId: payload.requestId,
                hasEventId: payload.eventId !== null
              }
            })
            await window.electronAPI.invoke('detection:auto-record-started', payload.requestId)
            return
          }

          recordDiagnosticAction({
            category: 'recording',
            action: 'meeting_window_detection_failed',
            details: {
              hasCalendarEvent,
              providerId: selection.providerHint,
              windowCount: selection.windowCount,
              browserWindowCount: selection.browserWindowCount,
              meetingWindowCount: selection.meetingWindowCount,
              selectionMethod: selection.method,
              selectionConfidence: selection.confidence
            }
          })
          trackEvent('meeting_window_detection_failed', {
            trigger: 'auto_record',
            has_calendar_event: hasCalendarEvent,
            provider_hint: selection.providerHint ?? 'unknown',
            window_count: selection.windowCount,
            browser_window_count: selection.browserWindowCount,
            meeting_window_count: selection.meetingWindowCount,
            selection_method: selection.method,
            selection_confidence: selection.confidence
          })

          await window.electronAPI.invoke('detection:source-selection-required', payload.requestId)
          recordDiagnosticAction({
            category: 'recording',
            action: 'manual_source_selection_required',
            details: {
              trigger: 'auto_record',
              hasSuggestion: selection.source !== null
            }
          })
          trackEvent('recording_manual_source_selection_required', {
            trigger: 'auto_record',
            has_suggestion: selection.source !== null,
            provider_hint: selection.providerHint ?? 'unknown'
          })
        } catch (err) {
          if (autoRecordWait.current === wait) autoRecordWait.current = null
          if (!wait?.cancelled) autoRecordStartInFlight.current = false
          console.error('Auto-record failed:', err)
          return
        }
        autoRecordStartInFlight.current = false
      })()
    })
    const unsubSelectWindow = window.electronAPI.on('detection:select-window', (payload) => {
      void (async () => {
        if (isRecording) return
        const selectionContext = buildAutoRecordSelectionContext(payload)
        try {
          const sources = await fetchSources()
          const selection = chooseAutoRecordSource(
            sources,
            selectionContext,
            getSavedSourcePreference(selectionContext)
          )
          useRecordingPickerStore.getState().openPicker({
            titleKey: 'ui.selectTheMeetingWindow',
            subtitleKey: 'recording.chooseMeetingWindowSubtitle',
            sources,
            detectedId: selection.source?.id ?? null,
            suggestionLabelKey: selection.source ? 'recording.suggestedWindow' : null,
            selectionContext,
            trigger: 'auto_record',
            scoredSourceIds: selection.candidateSourceIds,
            requestId: payload.requestId,
            diagnosticTrigger: 'select_window'
          })
          logPickerOpened({
            trigger: 'select_window',
            requestId: payload.requestId,
            hasEventId: payload.eventId !== null,
            sourceCount: sources.length,
            suggestionHighlighted: selection.source !== null
          })
          window.location.hash = ROUTES.upcoming
        } catch (error) {
          console.error('Failed to open meeting window picker:', error)
        }
      })()
    })
    // The mic went quiet again, so the user never joined: stop waiting without escalating.
    const unsubMicInactive = window.electronAPI.on('detection:mic-inactive', () => {
      if (cancelAutoRecordWait(autoRecordWait, 'mic_inactive')) {
        autoRecordStartInFlight.current = false
      }
    })
    return () => {
      unsub()
      unsubSelectWindow()
      unsubMicInactive()
    }
  }, [isRecording, fetchSources, handleStart])

  useEffect(() => {
    return window.electronAPI.on('notes:open-meeting', ({ meetingId }) => {
      window.location.hash = `#${ROUTES.recordings}/${encodeURIComponent(meetingId)}`
    })
  }, [])

  // Auto-stop recording when meeting-end signals stay gone long enough to be convincing.
  useEffect(() => {
    const unsub = window.electronAPI.on('detection:auto-stop', (payload) => {
      void (async () => {
        if (!isRecording) return
        console.log('Auto-stopping recording — meeting ended')
        recordDiagnosticAction({
          category: 'recording',
          action: 'auto_stop_triggered',
          details: {
            reason: payload.reason,
            sourceType: payload.sourceType,
            providerDetected: payload.providerDetected,
            meetingWindowVisible: payload.meetingWindowVisible
          }
        })
        trackEvent('recording_auto_stopped', {
          reason: payload.reason,
          duration_seconds: elapsedSeconds,
          source_type: payload.sourceType,
          provider_detected: payload.providerDetected,
          meeting_window_visible: payload.meetingWindowVisible,
          window_missing_polls: payload.windowMissingPolls,
          provider_missing_polls: payload.providerMissingPolls,
          mic_silent_polls: payload.micSilentPolls
        })
        try {
          await handleStop()
        } catch (err) {
          console.error('Auto-stop failed:', err)
        }
      })()
    })
    const unsubCancelled = window.electronAPI.on('detection:auto-stop-cancelled', (payload) => {
      recordDiagnosticAction({
        category: 'recording',
        action: 'auto_stop_cancelled',
        details: {
          reason: payload.reason,
          recoveredSignals: payload.recoveredSignals.join(',')
        }
      })
      trackEvent('recording_auto_stop_cancelled', {
        reason: payload.reason,
        source_type: payload.sourceType,
        provider_detected: payload.providerDetected,
        meeting_window_visible: payload.meetingWindowVisible,
        window_missing_polls: payload.windowMissingPolls,
        provider_missing_polls: payload.providerMissingPolls,
        mic_silent_polls: payload.micSilentPolls,
        recovered_signals: payload.recoveredSignals.join(',')
      })
    })
    return () => {
      unsub()
      unsubCancelled()
    }
  }, [elapsedSeconds, handleStop, isRecording])

  if (onboardingDone === null) return null

  if (!onboardingDone) {
    return <Onboarding onComplete={() => setOnboardingDone(true)} />
  }

  const feedbackPromptSuppressed =
    isRecording ||
    recordingPickerOpen ||
    permissionToastVisible ||
    lowSpecBannerVisible ||
    notesEngineBannerVisible ||
    updatePromptVisible ||
    notificationPromptVisible ||
    languageAnnouncementVisible ||
    !calendarStateReady ||
    hasCurrentOrImminentMeeting(events, feedbackClock)

  return (
    <HashRouter>
      <RouteDiagnosticTracker />
      <AnnouncementQueue
        suppressed={
          isRecording ||
          recordingPickerOpen ||
          permissionToastVisible ||
          updatePromptVisible ||
          notificationPromptVisible ||
          !calendarStateReady ||
          hasCurrentOrImminentMeeting(events, feedbackClock)
        }
        onVisibilityChange={setLanguageAnnouncementVisible}
      />
      <div className="flex h-screen min-w-0 overflow-x-hidden bg-bg-primary relative">
        {/* Top drag region for moving the window */}
        <div
          className="absolute top-0 left-0 right-0 h-[52px] z-10"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        />
        <Sidebar />
        <main className="app-main flex-1 min-w-0 min-h-0 overflow-x-hidden overflow-y-auto flex flex-col mt-[52px]">
          <RecordingBanner
            isRecording={isRecording}
            videoDisabled={videoDisabled}
            elapsedSeconds={elapsedSeconds}
            sourceName={sourceName}
            calendarTitle={calendarTitle}
            onStop={handleStop}
          />
          <AudioOnlyReminderBanner
            visible={audioOnlyReminder.visible}
            minutes={audioOnlyReminder.minutes}
            onStop={handleStop}
            onKeep={audioOnlyReminder.dismiss}
          />
          {isRecording && videoDisabled && (
            <div className="px-5 pt-3">
              <VideoCaptureWarning variant="live" />
            </div>
          )}
          <MeetingDetectedBanner />
          <PermissionToast />
          <LowSpecMacProcessingBanner onVisibilityChange={setLowSpecBannerVisible} />
          <NotesEngineUpgradeBanner onVisibilityChange={setNotesEngineBannerVisible} />
          <UpdateReadyPrompt onVisibilityChange={setUpdatePromptVisible} />
          <div className="app-route flex-1">
            <Routes>
              <Route
                path={ROUTES.upcoming}
                element={<Upcoming feedbackPromptSuppressed={feedbackPromptSuppressed} />}
              />
              <Route
                path={ROUTES.recordings}
                element={<Recordings feedbackPromptSuppressed={feedbackPromptSuppressed} />}
              />
              <Route path={ROUTES.meetingDetail} element={<MeetingDetail />} />
              <Route path={ROUTES.search} element={<Search />} />
              <Route path={ROUTES.askAi} element={<AskAiRoute />} />
              <Route path={ROUTES.settings} element={<Settings />} />
            </Routes>
          </div>
        </main>
      </div>
    </HashRouter>
  )
}
