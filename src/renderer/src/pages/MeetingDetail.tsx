import { useChatStore } from '../stores/chat'
import { useToastStore } from '../stores/toast'
import { useRecordingStore } from '../stores/recording'
import { useAskAiAvailable } from '../stores/ask-ai-availability'
import { formatUiDuration } from '../../../shared/i18n/format'
import { useState, useEffect, useRef, useCallback } from 'react'
import type { SyntheticEvent } from 'react'
import { isWindowsRenderer } from '../services/microphone-access'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { NOTES_WRITER_PROGRESS_END, ROUTES } from '../../../shared/constants'
import type { MessageKey } from '../../../shared/i18n'
import { useI18n, useT } from '../services/i18n'
import { dateLocaleForUiLanguage } from '../../../shared/ui-language'
import type {
  SegmentCategory,
  Segment,
  MeetingSegments,
  MeetingNotesContent,
  MeetingNotesV2,
  MeetingCopyNotesResult,
  MeetingExportFormat,
  MeetingExportResult,
  Transcript,
  TranscriptionStatus,
  SegmentationStatus,
  SegmentationActivity,
  SpeakerMap
} from '../../../shared/types'
import { notesFailureKindFromCode, notesUserCopy } from '../../../shared/notes-user-copy'
import type { MemoryFailure } from '../../../shared/memory-failure'
import { MemoryFailureCallout } from '../components/MemoryFailureCallout'
import { DiskFullCallout } from '../components/DiskFullCallout'
import { CpuFallbackNotice } from '../components/CpuFallbackNotice'
import { TranscriptView } from '../components/TranscriptView'
import { NotesV2Document } from '../components/NotesV2Document'
import { useMeetingSpan } from '../hooks/useMeetingSpan'
import { NotesFeedback } from '../components/NotesFeedback'
import { feedbackGenerationId } from '../../../shared/notes-feedback'
import { TranscriptionBadge } from '../components/TranscriptionBadge'
import { SegmentationBadge } from '../components/SegmentationBadge'
import { SpeakerLegend } from '../components/SpeakerLegend'
import { VideoCaptureWarning } from '../components/VideoCaptureWarning'
import { MeetingExportMenu } from '../components/MeetingExportMenu'
import { MediaPlaybackControls } from '../components/MediaPlaybackControls'
import { VideoWatermarkOverlay } from '../components/VideoWatermarkOverlay'
import { MEDIA_DEBUG_PREFIX, snapshotMediaElement } from '../lib/mediaDiagnostics'
import { trackEvent } from '../services/analytics'
import { MeetingLanguagePicker } from '../components/MeetingLanguagePicker'
import {
  DEFAULT_MEETING_LANGUAGE,
  UNRESTRICTED_MEETING_LANGUAGE_AVAILABILITY,
  type MeetingLanguageAvailability,
  type MeetingLanguageCode
} from '../../../shared/meeting-language'
import {
  classifyMeetingLanguageFailure,
  meetingLanguageFailureMessage,
  useMeetingLanguagePreparation,
  type MeetingLanguageFailure
} from '../hooks/useMeetingLanguagePreparation'
import { useOnlineStatus } from '../hooks/useOnlineStatus'
import { meetingLanguageName } from '../services/meeting-language-name'
import { getWhisperSetupLabel } from '../services/setup-status-labels'

type Tab = 'notes' | 'transcript' | 'settings'

/** One recording's language choice in the Reprocess section. */
interface ReprocessLanguageState {
  /** Picked for the next transcript reprocess; `ready` once its engine is prepared. */
  draft: { language: MeetingLanguageCode; ready: boolean } | null
  failure: MeetingLanguageFailure | null
  /** A reprocess in this language failed, so the recording kept its own language. */
  revertedFrom: MeetingLanguageCode | null
}

const EMPTY_REPROCESS_LANGUAGE_STATE: ReprocessLanguageState = {
  draft: null,
  failure: null,
  revertedFrom: null
}

interface NotesWriteQueue {
  notes: MeetingNotesV2 | null
  pending: MeetingNotesContent | null
  promise: Promise<boolean> | null
}

interface SegmentsWriteQueue {
  failed: boolean
  pending: MeetingSegments | null
  promise: Promise<boolean> | null
  timeout: ReturnType<typeof setTimeout> | undefined
}

function notesWriteQueueFor(
  queues: Map<string, NotesWriteQueue>,
  meetingId: string
): NotesWriteQueue {
  const existing = queues.get(meetingId)
  if (existing) return existing
  const created: NotesWriteQueue = { notes: null, pending: null, promise: null }
  queues.set(meetingId, created)
  return created
}

function segmentsWriteQueueFor(
  queues: Map<string, SegmentsWriteQueue>,
  meetingId: string
): SegmentsWriteQueue {
  const existing = queues.get(meetingId)
  if (existing) return existing
  const created: SegmentsWriteQueue = {
    failed: false,
    pending: null,
    promise: null,
    timeout: undefined
  }
  queues.set(meetingId, created)
  return created
}

function mergeProgress(
  status: TranscriptionStatus,
  current: number | undefined,
  next: number | undefined
): number | undefined {
  if (status !== 'transcribing') return undefined
  if (next == null) return current
  if (current == null) return next
  return Math.max(current, next)
}

const CATEGORY_ORDER: SegmentCategory[] = [
  'information',
  'decision',
  'action_item',
  'discussion',
  'status_update'
]

const CATEGORY_TO_KEY: Record<SegmentCategory, keyof MeetingSegments> = {
  decision: 'decisions',
  action_item: 'actionItems',
  information: 'information',
  discussion: 'discussion',
  status_update: 'statusUpdates'
}

const PLAYBACK_RATES = [1, 1.25, 1.5, 1.75, 2]

/**
 * Ghost of the notes document shown while generation is in flight. Mirrors the
 * V2 layout (overview, then topic sections) instead of the retired five-category
 * cards.
 */
function NotesGeneratingPlaceholder({
  status,
  progress
}: {
  status: SegmentationStatus
  progress?: number
}) {
  const t = useT()
  const label =
    status === 'downloading-model'
      ? t('meeting.settingUpModel')
      : status === 'queued'
        ? t('meeting.queuedForNotes')
        : progress == null
          ? t('meeting.preparingNotes')
          : progress >= NOTES_WRITER_PROGRESS_END
            ? t('meeting.shapingNotes')
            : t('meeting.generatingNotes')

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-bg-card border border-border rounded-xl p-5"
    >
      <div className="flex items-center gap-2.5">
        <span className="relative flex h-2 w-2 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sage/50" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-sage" />
        </span>
        <span className="text-[12.5px] font-semibold text-ink">{label}</span>
        {status === 'segmenting' && progress != null && (
          <span className="text-[11px] tabular-nums text-ink-faint">{progress}%</span>
        )}
      </div>
      <p className="mt-1 pl-[18px] text-[11.5px] leading-relaxed text-ink-faint">
        {t('meeting.writingNotes')}
      </p>
      {status === 'segmenting' && progress != null && (
        <div className="mt-3 ml-[18px] h-1 overflow-hidden rounded-full bg-bg-accent">
          <div
            className="h-full rounded-full bg-sage/60 transition-[width] duration-500 ease-linear"
            style={{ width: `${Math.max(2, progress)}%` }}
          />
        </div>
      )}

      <div className="mt-6 animate-pulse select-none" aria-hidden="true">
        <div className="space-y-2.5">
          <div className="h-3 w-40 rounded bg-border-subtle" />
          <div className="h-2.5 w-full rounded bg-border-subtle/70" />
          <div className="h-2.5 w-[86%] rounded bg-border-subtle/70" />
          <div className="h-2.5 w-[58%] rounded bg-border-subtle/70" />
        </div>
        {[28, 36].map((headingWidth, section) => (
          <div key={section} className="mt-7">
            <div className="flex items-center gap-2">
              <div className={`h-3 rounded bg-sage/25 ${headingWidth === 28 ? 'w-28' : 'w-36'}`} />
              <div className="h-px flex-1 bg-border-subtle" />
            </div>
            <div className="mt-3.5 flex flex-col gap-3 border-l-2 border-border-subtle pl-4">
              {[92, 74, 84].map((lineWidth) => (
                <div key={lineWidth} className="flex items-center gap-2.5">
                  <div className="h-1.5 w-1.5 shrink-0 rounded-full bg-border-subtle" />
                  <div
                    className="h-2.5 rounded bg-border-subtle/70"
                    style={{ width: `${lineWidth}%` }}
                  />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function EditableText({
  value,
  onSave,
  className,
  truncate = false,
  as: Tag = 'span'
}: {
  value: string
  onSave: (newValue: string) => void
  className?: string
  truncate?: boolean
  as?: 'span' | 'div'
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const textRef = useRef<HTMLElement>(null)
  const restoreFocusRef = useRef(false)

  useEffect(() => {
    setDraft(value)
  }, [value])

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.selectionStart = inputRef.current.value.length
      // Auto-resize
      inputRef.current.style.height = 'auto'
      inputRef.current.style.height = inputRef.current.scrollHeight + 'px'
    } else if (!editing && restoreFocusRef.current) {
      restoreFocusRef.current = false
      textRef.current?.focus({ preventScroll: true })
    }
  }, [editing])

  const handleBlur = () => {
    setEditing(false)
    const trimmed = draft.trim()
    if (trimmed && trimmed !== value) {
      onSave(trimmed)
    } else {
      setDraft(value)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      restoreFocusRef.current = true
      inputRef.current?.blur()
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      restoreFocusRef.current = true
      setDraft(value)
      setEditing(false)
    }
  }

  if (editing) {
    return (
      <textarea
        ref={inputRef}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value)
          e.target.style.height = 'auto'
          e.target.style.height = e.target.scrollHeight + 'px'
        }}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        className={`${className} bg-transparent border-b border-sage/40 focus:border-sage outline-none resize-none w-full`}
        rows={1}
      />
    )
  }

  return (
    <Tag
      ref={(element) => {
        textRef.current = element
      }}
      role="button"
      tabIndex={0}
      title={value}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setEditing(true)
        }
      }}
      onClick={() => setEditing(true)}
      className={`${className} ${truncate ? 'line-clamp-2' : ''} cursor-text hover:bg-bg-accent/60 rounded px-0.5 -mx-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-sage`}
    >
      {value}
    </Tag>
  )
}

export function MeetingDetail() {
  const { t, language } = useI18n()
  const { id } = useParams<{ id: string }>()
  const askAiAvailable = useAskAiAvailable()
  const titleLanguageRef = useRef(language)
  useEffect(() => {
    if (titleLanguageRef.current === language) return
    titleLanguageRef.current = language
    let cancelled = false
    if (id) {
      const request = ++detailRequestRef.current
      void window.electronAPI
        .invoke('recording:get-detail', id)
        .then((next) => {
          if (cancelled || request !== detailRequestRef.current) return
          setDetail(next)
          setDetailMeetingId(id)
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [id, language])
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const initialTab = (searchParams.get('tab') as Tab) || 'notes'
  const highlightText = searchParams.get('highlight') || ''
  const seekParam = searchParams.get('t')
  const seekMsParam = seekParam == null || seekParam === '' ? Number.NaN : Number(seekParam)
  const pendingSeekMs = Number.isFinite(seekMsParam) && seekMsParam >= 0 ? seekMsParam : null
  const [activeTab, setActiveTab] = useState<Tab>(initialTab)
  const [transcript, setTranscript] = useState<Transcript[]>([])
  const [transcriptionStatus, setTranscriptionStatus] = useState<TranscriptionStatus>('pending')
  const [reprocessFailed, setReprocessFailed] = useState(false)
  const [transcriptionMemoryFailure, setTranscriptionMemoryFailure] = useState<MemoryFailure>()
  const [segmentationMemoryFailure, setSegmentationMemoryFailure] = useState<MemoryFailure>()
  const [transcriptionErrorCode, setTranscriptionErrorCode] = useState<string | undefined>()
  const [transcriptionCpuFallback, setTranscriptionCpuFallback] = useState(false)
  const transcriptionEventRevisionRef = useRef(0)
  const [transcriptionProgress, setTranscriptionProgress] = useState<number | undefined>()
  const [transcriptionBackendLabel, setTranscriptionBackendLabel] = useState<string | undefined>()
  const [segments, setSegments] = useState<MeetingSegments | null>(null)
  const [notesV2, setNotesV2] = useState<MeetingNotesV2 | null>(null)
  const [segmentationStatus, setSegmentationStatus] = useState<SegmentationStatus>('pending')
  const [segmentationProgress, setSegmentationProgress] = useState<number | undefined>()
  const [segmentationErrorCode, setSegmentationErrorCode] = useState<string | undefined>()
  const [segmentationActivity, setSegmentationActivity] = useState<{
    meetingId: string
    activity: SegmentationActivity
  } | null>(null)
  const [detail, setDetail] = useState<{
    title: string
    sourceName: string | null
    date: number
    durationSeconds: number | null
    isFinalizing?: boolean
    meetingLanguage?: MeetingLanguageCode
    deleteBlocked?: boolean
    videoProcessingFailed?: boolean
    videoStatus?: 'processing' | 'ready' | 'failed'
    videoCaptureEndedEarly?: boolean
  } | null>(null)
  /** Which meeting `detail` describes; it lags behind `id` while the next one loads. */
  const [detailMeetingId, setDetailMeetingId] = useState<string | undefined>()
  /** Only the latest detail request may apply, so an older reply cannot undo a newer state. */
  const detailRequestRef = useRef(0)
  const [media, setMedia] = useState<{
    hasVideo: boolean
    hasAudio: boolean
    audioFile?: string
    videoStatus?: 'processing' | 'ready' | 'failed'
    mediaBaseUrl?: string
  } | null>(null)
  const [videoRetryPending, setVideoRetryPending] = useState(false)
  const [speakers, setSpeakers] = useState<SpeakerMap>({})
  const contentScrollRef = useRef<HTMLDivElement | null>(null)
  const transcriptTopRef = useRef<HTMLDivElement | null>(null)
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null)
  const videoContainerRef = useRef<HTMLDivElement | null>(null)
  const videoWatermarkRef = useRef<HTMLDivElement | null>(null)
  /** Dedupe identical `<video>`/`<audio>` `error` bursts (same code + URL) within this window. */
  const mediaPlayerErrorLastAtRef = useRef<Map<string, number>>(new Map())
  const activeTabRef = useRef<Tab>('notes')
  const activeMeetingIdRef = useRef(id)
  const segmentsWriteQueuesRef = useRef<Map<string, SegmentsWriteQueue>>(new Map())
  const auxiliaryWritePromisesRef = useRef<Map<string, Set<Promise<boolean>>>>(new Map())
  activeMeetingIdRef.current = id
  // --- Language for the Reprocess section ---
  // A pick is prepared (engine downloaded, lock checked) right away and sent
  // with the next transcript reprocess. The recording adopts it only once that
  // transcript succeeds, so the stored language and the transcript never diverge.
  const online = useOnlineStatus()
  const {
    languageStates: reprocessLanguageStates,
    preparingLanguage: preparingReprocessLanguage,
    setupStatus: reprocessLanguageSetupStatus,
    prepareMeetingLanguage
  } = useMeetingLanguagePreparation(isWindowsRenderer() ? 'win32' : 'darwin')
  const [reprocessLanguageByMeeting, setReprocessLanguageByMeeting] = useState<
    Record<string, ReprocessLanguageState>
  >({})
  // Meetings with a preparation or reprocess request in flight. Keyed per
  // meeting, so opening another meeting and coming back keeps the lock.
  const [reprocessLanguagePendingIds, setReprocessLanguagePendingIds] = useState<
    ReadonlySet<string>
  >(() => new Set())
  // Languages sent with a reprocess, until that transcript completes or fails.
  const submittedReprocessLanguagesRef = useRef<Map<string, MeetingLanguageCode>>(new Map())
  const [reprocessLanguageAvailability, setReprocessLanguageAvailability] =
    useState<MeetingLanguageAvailability>(UNRESTRICTED_MEETING_LANGUAGE_AVAILABILITY)
  useEffect(() => {
    let cancelled = false
    void window.electronAPI
      .invoke('prefs:get-meeting-language-availability')
      .then((availability) => {
        if (!cancelled && availability) setReprocessLanguageAvailability(availability)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  const updateReprocessLanguage = useCallback(
    (meetingId: string, patch: Partial<ReprocessLanguageState>) =>
      setReprocessLanguageByMeeting((current) => ({
        ...current,
        [meetingId]: { ...EMPTY_REPROCESS_LANGUAGE_STATE, ...current[meetingId], ...patch }
      })),
    []
  )
  const setReprocessLanguagePending = (meetingId: string, pending: boolean) =>
    setReprocessLanguagePendingIds((current) => {
      const next = new Set(current)
      if (pending) next.add(meetingId)
      else next.delete(meetingId)
      return next
    })
  const detailLoaded = detail !== null && detailMeetingId === id
  const storedMeetingLanguage =
    (detailLoaded ? detail.meetingLanguage : undefined) ?? DEFAULT_MEETING_LANGUAGE
  const reprocessLanguage = id ? reprocessLanguageByMeeting[id] : undefined
  const reprocessLanguageDraft = reprocessLanguage?.draft ?? null
  const reprocessLanguagePending = id ? reprocessLanguagePendingIds.has(id) : false
  // Listens for every meeting: the outcome can arrive while another one is open.
  useEffect(() => {
    return window.electronAPI.on('transcription:status-changed', (payload) => {
      const submitted = submittedReprocessLanguagesRef.current.get(payload.meetingId)
      if (!submitted) return
      if (payload.status === 'complete' && payload.reprocessFailed !== true) {
        submittedReprocessLanguagesRef.current.delete(payload.meetingId)
        updateReprocessLanguage(payload.meetingId, EMPTY_REPROCESS_LANGUAGE_STATE)
        if (activeMeetingIdRef.current === payload.meetingId) {
          // A detail reply still in flight predates this change and must not undo it.
          detailRequestRef.current += 1
          setDetail((prev) => (prev ? { ...prev, meetingLanguage: submitted } : prev))
        }
      } else if (payload.status === 'failed' || payload.reprocessFailed === true) {
        // Main kept the recording's language; show that instead of the pick.
        submittedReprocessLanguagesRef.current.delete(payload.meetingId)
        updateReprocessLanguage(payload.meetingId, {
          draft: null,
          failure: null,
          revertedFrom: submitted
        })
      }
    })
  }, [updateReprocessLanguage])
  const lastProgressLogAtRef = useRef(0)
  const lastTimeUpdateLogAtRef = useRef(0)
  const segmentationEventRevisionRef = useRef(0)
  const [playbackRate, setPlaybackRate] = useState(1)
  const [videoWatermarkVisible, setVideoWatermarkVisible] = useState(true)

  useEffect(() => {
    activeTabRef.current = activeTab
  }, [activeTab])

  useEffect(() => {
    mediaPlayerErrorLastAtRef.current.clear()
  }, [id])

  useEffect(() => {
    const closeFullscreenWatermark = (): void => {
      const watermark = videoWatermarkRef.current
      if (!watermark) return
      if (watermark.hasAttribute('data-fullscreen-watermark-open')) {
        try {
          watermark.hidePopover()
        } catch {
          // The browser may already have closed the top-layer popover with fullscreen.
        }
      }
      watermark.removeAttribute('data-fullscreen-watermark-open')
      watermark.removeAttribute('popover')
    }

    const syncFullscreenWatermark = (): void => {
      const watermark = videoWatermarkRef.current
      const video = mediaRef.current
      if (!watermark || typeof watermark.showPopover !== 'function') return

      if (video instanceof HTMLVideoElement && document.fullscreenElement === video) {
        if (watermark.hasAttribute('data-fullscreen-watermark-open')) return
        watermark.setAttribute('popover', 'manual')
        try {
          watermark.showPopover()
          watermark.setAttribute('data-fullscreen-watermark-open', '')
        } catch {
          watermark.removeAttribute('popover')
        }
        return
      }

      closeFullscreenWatermark()
    }

    document.addEventListener('fullscreenchange', syncFullscreenWatermark)
    syncFullscreenWatermark()
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreenWatermark)
      closeFullscreenWatermark()
    }
  }, [videoWatermarkVisible])

  useEffect(() => {
    let active = true
    void window.electronAPI.invoke('prefs:get-video-watermark-visible').then(
      (visible) => {
        if (active && typeof visible === 'boolean') {
          setVideoWatermarkVisible(visible)
        }
      },
      () => undefined
    )
    const unsubscribe = window.electronAPI.on(
      'prefs:video-watermark-visible-changed',
      setVideoWatermarkVisible
    )

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const reportRendererMediaError = useCallback(
    (kind: 'video' | 'audio') => (e: SyntheticEvent<HTMLVideoElement | HTMLAudioElement>) => {
      if (!id) return
      const el = e.currentTarget
      const me = el.error
      const code = me?.code ?? -1
      const dedupeKey = `${kind}:${code}:${el.currentSrc}`
      const now = Date.now()
      const prev = mediaPlayerErrorLastAtRef.current.get(dedupeKey) ?? 0
      const dedupeMs = 60_000
      if (now - prev < dedupeMs) return
      mediaPlayerErrorLastAtRef.current.set(dedupeKey, now)

      void window.electronAPI.invoke('recording:report-media-player-error', {
        meetingId: id,
        kind,
        mediaErrorCode: me?.code ?? null,
        mediaErrorMessage: me?.message ?? null,
        currentSrc: el.currentSrc,
        networkState: el.networkState,
        readyState: el.readyState
      })
    },
    [id]
  )

  const handleSeek = useCallback(
    (ms: number) => {
      const el = mediaRef.current
      const seconds = ms / 1000
      console.log(MEDIA_DEBUG_PREFIX, 'handleSeek:requested', {
        meetingId: id,
        activeTab: activeTabRef.current,
        targetMs: ms,
        targetSec: seconds,
        mediaMissing: !el,
        ...(el ? snapshotMediaElement(el) : {})
      })
      if (!el) {
        console.warn(
          MEDIA_DEBUG_PREFIX,
          'handleSeek:aborted — no media element (wrong tab or not mounted?)'
        )
        return
      }
      try {
        el.currentTime = seconds
        console.log(MEDIA_DEBUG_PREFIX, 'handleSeek:setCurrentTime', {
          afterAssign: el.currentTime,
          seekableEmpty: el.seekable.length === 0
        })
      } catch (e) {
        console.warn(MEDIA_DEBUG_PREFIX, 'handleSeek:setCurrentTime threw', e)
      }
      void el.play().catch((err) => {
        console.warn(MEDIA_DEBUG_PREFIX, 'handleSeek:play() rejected', err)
      })
    },
    [id]
  )

  const scrollTranscriptIntoView = useCallback(() => {
    if (contentScrollRef.current) {
      contentScrollRef.current.scrollTop = 0
    }
    transcriptTopRef.current?.scrollIntoView({ block: 'start' })
  }, [])

  const seekToSegment = useCallback(
    (ms: number) => {
      const seconds = ms / 1000
      const fromTab = activeTabRef.current
      console.log(MEDIA_DEBUG_PREFIX, 'seekToSegment:requested', {
        meetingId: id,
        fromTab,
        targetMs: ms,
        targetSec: seconds,
        note:
          fromTab !== 'transcript'
            ? 'switching to transcript tab — media may not exist until after React commit'
            : undefined
      })
      setActiveTab('transcript')
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          scrollTranscriptIntoView()
          const el = mediaRef.current
          if (!el) {
            console.warn(MEDIA_DEBUG_PREFIX, 'seekToSegment:post-rAF — media ref still null', {
              meetingId: id,
              fromTab,
              likelyCause:
                'video/audio not mounted yet (tab switch race) or no media for this recording'
            })
            return
          }
          console.log(MEDIA_DEBUG_PREFIX, 'seekToSegment:post-rAF', {
            meetingId: id,
            ...snapshotMediaElement(el)
          })
          try {
            el.currentTime = seconds
            console.log(MEDIA_DEBUG_PREFIX, 'seekToSegment:setCurrentTime', {
              afterAssign: el.currentTime,
              seekableEmpty: el.seekable.length === 0
            })
          } catch (e) {
            console.warn(MEDIA_DEBUG_PREFIX, 'seekToSegment:setCurrentTime threw', e)
          }
          void el.play().catch((err) => {
            console.warn(MEDIA_DEBUG_PREFIX, 'seekToSegment:play() rejected', err)
          })
        })
      })
    },
    [id, scrollTranscriptIntoView]
  )

  const soughtMsRef = useRef<number | null>(null)
  useEffect(() => {
    soughtMsRef.current = null
  }, [id])
  useEffect(() => {
    if (pendingSeekMs == null || !media) return
    if (soughtMsRef.current === pendingSeekMs) return
    soughtMsRef.current = pendingSeekMs
    seekToSegment(pendingSeekMs)
  }, [pendingSeekMs, media, seekToSegment])

  const cyclePlaybackRate = useCallback(() => {
    const el = mediaRef.current
    if (!el) {
      console.warn(MEDIA_DEBUG_PREFIX, 'cyclePlaybackRate:no media element')
      return
    }
    const currentIdx = PLAYBACK_RATES.indexOf(playbackRate)
    const nextIdx = (currentIdx + 1) % PLAYBACK_RATES.length
    const newRate = PLAYBACK_RATES[nextIdx]
    console.log(MEDIA_DEBUG_PREFIX, 'cyclePlaybackRate', { from: playbackRate, to: newRate })
    el.playbackRate = newRate
    setPlaybackRate(newRate)
  }, [playbackRate])

  /** Console diagnostics for HTMLMediaElement lifecycle (load, buffer, seek, stall). */
  useEffect(() => {
    if (activeTab !== 'transcript' || !id || !media) return
    const el = mediaRef.current
    if (!el) return

    const log = (event: string, extra?: Record<string, unknown>) => {
      console.log(MEDIA_DEBUG_PREFIX, `media:${event}`, {
        meetingId: id,
        activeTab,
        ...extra,
        ...(el.isConnected ? snapshotMediaElement(el) : { detached: true })
      })
    }

    const onLoadStart = () => log('loadstart')
    const onLoadedMeta = () => log('loadedmetadata')
    const onLoadedData = () => log('loadeddata')
    const onCanPlay = () => log('canplay')
    const onCanPlayThrough = () => log('canplaythrough')
    const onPlay = () => log('play')
    const onPlaying = () => log('playing')
    const onPause = () => log('pause')
    const onWaiting = () => log('waiting')
    const onStalled = () => log('stalled')
    const onSuspend = () => log('suspend')
    const onEmptied = () => log('emptied')
    const onEnded = () => log('ended')
    const onError = () => {
      log('error', {
        error: el.error ? { code: el.error.code, message: el.error.message } : null
      })
    }
    const onSeeking = () => log('seeking')
    const onSeeked = () => log('seeked')
    const onProgress = () => {
      const now = Date.now()
      if (now - lastProgressLogAtRef.current < 2000) return
      lastProgressLogAtRef.current = now
      log('progress (throttled ~2s)', { bufferedRanges: snapshotMediaElement(el).buffered })
    }
    const onTimeUpdate = () => {
      const now = Date.now()
      if (now - lastTimeUpdateLogAtRef.current < 8000) return
      lastTimeUpdateLogAtRef.current = now
      log('timeupdate (throttled ~8s)', { currentTime: el.currentTime })
    }
    const onRateChange = () => log('ratechange', { playbackRate: el.playbackRate })

    el.addEventListener('loadstart', onLoadStart)
    el.addEventListener('loadedmetadata', onLoadedMeta)
    el.addEventListener('loadeddata', onLoadedData)
    el.addEventListener('canplay', onCanPlay)
    el.addEventListener('canplaythrough', onCanPlayThrough)
    el.addEventListener('play', onPlay)
    el.addEventListener('playing', onPlaying)
    el.addEventListener('pause', onPause)
    el.addEventListener('waiting', onWaiting)
    el.addEventListener('stalled', onStalled)
    el.addEventListener('suspend', onSuspend)
    el.addEventListener('emptied', onEmptied)
    el.addEventListener('ended', onEnded)
    el.addEventListener('error', onError)
    el.addEventListener('seeking', onSeeking)
    el.addEventListener('seeked', onSeeked)
    el.addEventListener('progress', onProgress)
    el.addEventListener('timeupdate', onTimeUpdate)
    el.addEventListener('ratechange', onRateChange)

    console.log(MEDIA_DEBUG_PREFIX, 'media:lifecycle listeners attached', {
      meetingId: id,
      tag: el.tagName,
      src: (el as HTMLMediaElement).currentSrc?.slice(0, 160)
    })

    return () => {
      el.removeEventListener('loadstart', onLoadStart)
      el.removeEventListener('loadedmetadata', onLoadedMeta)
      el.removeEventListener('loadeddata', onLoadedData)
      el.removeEventListener('canplay', onCanPlay)
      el.removeEventListener('canplaythrough', onCanPlayThrough)
      el.removeEventListener('play', onPlay)
      el.removeEventListener('playing', onPlaying)
      el.removeEventListener('pause', onPause)
      el.removeEventListener('waiting', onWaiting)
      el.removeEventListener('stalled', onStalled)
      el.removeEventListener('suspend', onSuspend)
      el.removeEventListener('emptied', onEmptied)
      el.removeEventListener('ended', onEnded)
      el.removeEventListener('error', onError)
      el.removeEventListener('seeking', onSeeking)
      el.removeEventListener('seeked', onSeeked)
      el.removeEventListener('progress', onProgress)
      el.removeEventListener('timeupdate', onTimeUpdate)
      el.removeEventListener('ratechange', onRateChange)
      console.log(MEDIA_DEBUG_PREFIX, 'media:lifecycle listeners detached', { meetingId: id })
    }
  }, [activeTab, id, media])

  const trackAuxiliaryWrite = useCallback(
    (meetingId: string, operation: Promise<unknown>, description: string): Promise<boolean> => {
      let writes = auxiliaryWritePromisesRef.current.get(meetingId)
      if (!writes) {
        writes = new Set()
        auxiliaryWritePromisesRef.current.set(meetingId, writes)
      }

      const tracked: Promise<boolean> = operation
        .then(() => true)
        .catch((error) => {
          console.warn(`Failed to save ${description}:`, error)
          return false
        })
        .finally(() => {
          writes?.delete(tracked)
          if (writes?.size === 0) auxiliaryWritePromisesRef.current.delete(meetingId)
        })
      writes.add(tracked)
      return tracked
    },
    []
  )

  const flushAuxiliaryWrites = useCallback(async (meetingId: string): Promise<boolean> => {
    let succeeded = true
    while (auxiliaryWritePromisesRef.current.get(meetingId)?.size) {
      const writes = Array.from(auxiliaryWritePromisesRef.current.get(meetingId) ?? [])
      const results = await Promise.all(writes)
      succeeded = results.every(Boolean) && succeeded
    }
    return succeeded
  }, [])

  const flushSegmentsWritesFor = useCallback(async (meetingId: string): Promise<boolean> => {
    const queue = segmentsWriteQueueFor(segmentsWriteQueuesRef.current, meetingId)
    if (queue.timeout !== undefined) {
      clearTimeout(queue.timeout)
      queue.timeout = undefined
    }

    if (queue.promise) {
      const activeWriteSucceeded = await queue.promise
      if (queue.pending) {
        return (await flushSegmentsWritesFor(meetingId)) && activeWriteSucceeded
      }
      return activeWriteSucceeded
    }
    if (!queue.pending) return !queue.failed

    const pending = queue.pending
    queue.pending = null
    const writePromise = window.electronAPI
      .invoke('segmentation:save-segments', meetingId, pending)
      .then(
        () => {
          queue.failed = false
          return true
        },
        (error) => {
          queue.failed = true
          console.warn('Failed to save legacy notes:', error)
          return false
        }
      )
    queue.promise = writePromise
    let succeeded: boolean
    try {
      succeeded = await writePromise
    } finally {
      if (queue.promise === writePromise) queue.promise = null
    }

    if (queue.pending) return (await flushSegmentsWritesFor(meetingId)) && succeeded
    if (activeMeetingIdRef.current !== meetingId) segmentsWriteQueuesRef.current.delete(meetingId)
    return succeeded
  }, [])

  const handleRenameSpeaker = useCallback(
    async (speakerId: string, newLabel: string) => {
      if (!id) return
      const meetingId = id
      const saved = await trackAuxiliaryWrite(
        meetingId,
        window.electronAPI.invoke('speakers:rename', meetingId, speakerId, newLabel),
        'speaker name'
      )
      if (!saved || activeMeetingIdRef.current !== meetingId) return
      setSpeakers((prev) => ({
        ...prev,
        [speakerId]: { ...prev[speakerId], label: newLabel }
      }))
    },
    [id, trackAuxiliaryWrite]
  )

  const saveSegments = useCallback(
    (updated: MeetingSegments) => {
      if (!id) return
      setSegments(updated)
      const meetingId = id
      const queue = segmentsWriteQueueFor(segmentsWriteQueuesRef.current, meetingId)
      queue.failed = false
      queue.pending = updated
      clearTimeout(queue.timeout)
      queue.timeout = setTimeout(() => {
        queue.timeout = undefined
        void flushSegmentsWritesFor(meetingId)
      }, 500)
    },
    [flushSegmentsWritesFor, id]
  )

  const updateSegmentField = useCallback(
    (category: SegmentCategory, index: number, field: 'title' | 'content', value: string) => {
      if (!segments) return
      const key = CATEGORY_TO_KEY[category]
      const updated = {
        ...segments,
        [key]: segments[key].map((item, i) => (i === index ? { ...item, [field]: value } : item))
      }
      saveSegments(updated)
    },
    [segments, saveSegments]
  )

  const deleteSegment = useCallback(
    (category: SegmentCategory, index: number) => {
      if (!segments) return
      const key = CATEGORY_TO_KEY[category]
      const updated = {
        ...segments,
        [key]: segments[key].filter((_, i) => i !== index)
      }
      saveSegments(updated)
    },
    [segments, saveSegments]
  )

  const addSegment = useCallback(
    (category: SegmentCategory) => {
      if (!segments || !id) return
      const key = CATEGORY_TO_KEY[category]
      const newItem: Segment = {
        id: `${id}-${key}-${Date.now()}`,
        meetingId: id,
        category,
        topic: null,
        title: t('ui.newItem'),
        content: t('ui.addDetailsHere'),
        assignee: null,
        deadline: null,
        sourceStartMs: 0,
        sourceEndMs: 0
      }
      const updated = {
        ...segments,
        [key]: [...segments[key], newItem]
      }
      saveSegments(updated)
    },
    [segments, id, saveSegments, t]
  )

  useEffect(() => {
    if (!id) return

    let cancelled = false
    segmentationEventRevisionRef.current += 1
    const initialSegmentationRevision = segmentationEventRevisionRef.current
    transcriptionEventRevisionRef.current += 1
    const initialTranscriptionRevision = transcriptionEventRevisionRef.current
    setTranscriptionMemoryFailure(undefined)
    setSegmentationMemoryFailure(undefined)

    const refreshDetail = () => {
      const requestedLanguage = titleLanguageRef.current
      const request = ++detailRequestRef.current
      return window.electronAPI.invoke('recording:get-detail', id).then((nextDetail) => {
        if (cancelled || requestedLanguage !== titleLanguageRef.current) return
        if (request !== detailRequestRef.current) return
        console.info('[meeting-detail] refreshDetail resolved', {
          at: new Date().toISOString(),
          meetingId: id,
          isFinalizing: nextDetail?.isFinalizing ?? false,
          videoStatus: nextDetail?.videoStatus ?? null
        })
        setDetail(nextDetail)
        setDetailMeetingId(id)
        if (nextDetail?.videoStatus === 'ready' || nextDetail?.videoStatus === 'failed') {
          setVideoRetryPending(false)
        }
      })
    }
    const refreshMedia = () => window.electronAPI.invoke('recording:get-media', id).then(setMedia)

    refreshDetail()
    refreshMedia()
    void Promise.all([
      window.electronAPI.invoke('transcription:get-status', id),
      window.electronAPI.invoke('transcription:get-progress', id),
      window.electronAPI.invoke('segmentation:get-status', id),
      window.electronAPI.invoke('segmentation:get-progress', id),
      window.electronAPI.invoke('segmentation:get-error-code', id),
      window.electronAPI.invoke('segmentation:get-activity', id),
      window.electronAPI.invoke('transcription:get-memory-failure', id),
      window.electronAPI.invoke('segmentation:get-memory-failure', id),
      window.electronAPI.invoke('transcription:get-error-code', id),
      window.electronAPI.invoke('transcription:get-cpu-fallback', id)
    ]).then(
      ([
        status,
        progress,
        nextSegmentationStatus,
        nextSegmentationProgress,
        nextSegmentationErrorCode,
        nextSegmentationActivity,
        nextTranscriptionMemoryFailure,
        nextSegmentationMemoryFailure,
        nextTranscriptionErrorCode,
        nextTranscriptionCpuFallback
      ]) => {
        if (cancelled) return

        if (transcriptionEventRevisionRef.current === initialTranscriptionRevision) {
          setTranscriptionStatus(status)
          setTranscriptionProgress((current) => mergeProgress(status, current, progress))
          setTranscriptionMemoryFailure(
            status === 'failed' ? nextTranscriptionMemoryFailure : undefined
          )
          setTranscriptionErrorCode(status === 'failed' ? nextTranscriptionErrorCode : undefined)
          setTranscriptionCpuFallback(nextTranscriptionCpuFallback === true)
        }
        if (segmentationEventRevisionRef.current === initialSegmentationRevision) {
          setSegmentationMemoryFailure(
            nextSegmentationStatus === 'failed' ? nextSegmentationMemoryFailure : undefined
          )
          setSegmentationStatus(nextSegmentationStatus)
          setSegmentationProgress(nextSegmentationProgress)
          setSegmentationErrorCode(
            nextSegmentationStatus === 'failed' ||
              nextSegmentationStatus === 'complete' ||
              nextSegmentationStatus === 'no-notes'
              ? nextSegmentationErrorCode
              : undefined
          )
          setSegmentationActivity(
            nextSegmentationStatus === 'segmenting' && nextSegmentationActivity
              ? { meetingId: id, activity: nextSegmentationActivity }
              : null
          )
          if (nextSegmentationStatus === 'complete') {
            window.electronAPI.invoke('segmentation:get-segments', id).then((nextSegments) => {
              if (
                !cancelled &&
                segmentationEventRevisionRef.current === initialSegmentationRevision
              ) {
                setSegments(nextSegments)
              }
            })
            window.electronAPI.invoke('notes:get-v2', id).then((nextNotes) => {
              if (
                !cancelled &&
                segmentationEventRevisionRef.current === initialSegmentationRevision
              ) {
                setNotesV2(nextNotes)
              }
            })
          } else {
            setSegments(null)
            setNotesV2(null)
          }
        }
      }
    )
    window.electronAPI.invoke('transcription:get-transcript', id).then(setTranscript)
    setReprocessFailed(false)
    if (isWindowsRenderer()) {
      const revision = transcriptionEventRevisionRef.current
      void window.electronAPI.invoke('transcription:get-reprocess-failure', id).then((failed) => {
        if (transcriptionEventRevisionRef.current === revision) setReprocessFailed(failed)
      })
    }
    window.electronAPI.invoke('speakers:get', id).then((s) => s && setSpeakers(s))

    const unsubTranscription = window.electronAPI.on('transcription:status-changed', (payload) => {
      if (payload.meetingId === id) {
        transcriptionEventRevisionRef.current += 1
        setTranscriptionMemoryFailure(
          payload.status === 'failed' ? payload.memoryFailure : undefined
        )
        setTranscriptionErrorCode(payload.status === 'failed' ? payload.errorCode : undefined)
        setTranscriptionCpuFallback(payload.cpuFallback === true)
        setTranscriptionStatus(payload.status)
        if (isWindowsRenderer()) setReprocessFailed(payload.reprocessFailed === true)
        setTranscriptionProgress((current) =>
          mergeProgress(payload.status, current, payload.progress)
        )
        setTranscriptionBackendLabel(payload.backendLabel)
        if (payload.status === 'complete' || payload.status === 'failed') void refreshDetail()
        if (payload.status === 'complete') {
          window.electronAPI.invoke('transcription:get-transcript', id).then(setTranscript)
          window.electronAPI.invoke('speakers:get', id).then((s) => s && setSpeakers(s))
        }
      }
    })

    const unsubSegmentation = window.electronAPI.on('segmentation:status-changed', (payload) => {
      if (payload.meetingId === id) {
        setSegmentationMemoryFailure(
          payload.status === 'failed' ? payload.memoryFailure : undefined
        )
        segmentationEventRevisionRef.current += 1
        setSegmentationStatus(payload.status)
        setSegmentationProgress(payload.progress)
        setSegmentationErrorCode(
          payload.status === 'failed' ||
            payload.status === 'complete' ||
            payload.status === 'no-notes'
            ? payload.errorCode
            : undefined
        )
        if (payload.status !== 'segmenting') {
          setSegmentationActivity(null)
        }
        if (payload.status === 'complete') {
          window.electronAPI.invoke('segmentation:get-segments', id).then(setSegments)
          window.electronAPI.invoke('notes:get-v2', id).then(setNotesV2)
        } else {
          setSegments(null)
          setNotesV2(null)
        }
      }
    })

    const unsubSegmentationActivity = window.electronAPI.on(
      'segmentation:activity-changed',
      (payload) => {
        if (payload.meetingId === id) {
          segmentationEventRevisionRef.current += 1
          setSegmentationActivity(
            payload.activity ? { meetingId: payload.meetingId, activity: payload.activity } : null
          )
        }
      }
    )

    const unsubRecordingEntryUpdated = window.electronAPI.on(
      'recording:entry-updated',
      (payload) => {
        if (payload.meetingId === id) {
          refreshDetail()
          refreshMedia()
        }
      }
    )

    return () => {
      cancelled = true
      unsubRecordingEntryUpdated()
      unsubTranscription()
      unsubSegmentation()
      unsubSegmentationActivity()
      void flushSegmentsWritesFor(id)
    }
  }, [flushSegmentsWritesFor, id])

  // Scroll to highlighted search result after content loads
  useEffect(() => {
    if (!highlightText) return
    const timer = setTimeout(() => {
      const container = document.querySelector('[data-content-scroll]')
      if (!container) return
      const elements = container.querySelectorAll('[data-searchable]')
      for (const el of elements) {
        const text = el.textContent ?? ''
        if (text.includes(highlightText)) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' })
          el.classList.add('ring-2', 'ring-sage/50', 'rounded-lg')
          setTimeout(() => el.classList.remove('ring-2', 'ring-sage/50', 'rounded-lg'), 3000)
          break
        }
      }
    }, 500)
    return () => clearTimeout(timer)
  }, [highlightText, transcript, segments])

  const handleRetryTranscription = () => {
    if (id) window.electronAPI.invoke('transcription:retry', id)
  }

  const handleRetrySegmentation = () => {
    // Notes read the recording's language; an unapplied pick waits for the transcript.
    if (!id || reprocessLanguageDraft) return
    window.electronAPI.invoke('segmentation:retry', id)
  }

  const handleRetryVideo = () => {
    if (!id) return
    setVideoRetryPending(true)
    void window.electronAPI
      .invoke('recording:retry-video', id)
      .then(() => {
        setDetail((current) =>
          current
            ? { ...current, videoStatus: 'processing', videoProcessingFailed: undefined }
            : current
        )
        setMedia((current) =>
          current ? { ...current, hasVideo: false, videoStatus: 'processing' } : current
        )
      })
      .catch((error) => {
        console.error('Failed to retry video processing:', error)
        setVideoRetryPending(false)
      })
  }

  const requestReprocess = (meetingId: string, meetingLanguage?: MeetingLanguageCode) => {
    if (!isWindowsRenderer() && !meetingLanguage) {
      return window.electronAPI.invoke('transcription:retry', meetingId)
    }
    return window.electronAPI.invoke('transcription:retry', meetingId, {
      ...(isWindowsRenderer() ? { reprocess: true } : {}),
      ...(meetingLanguage ? { meetingLanguage } : {})
    })
  }

  const handlePickReprocessLanguage = async (language: MeetingLanguageCode) => {
    if (!id || !detailLoaded || reprocessLanguagePendingIds.has(id)) return
    const meetingId = id
    const currentLanguage = storedMeetingLanguage
    if (language === currentLanguage) {
      updateReprocessLanguage(meetingId, EMPTY_REPROCESS_LANGUAGE_STATE)
      return
    }
    setReprocessLanguagePending(meetingId, true)
    updateReprocessLanguage(meetingId, {
      draft: { language, ready: false },
      failure: null,
      revertedFrom: null
    })
    try {
      // Downloads or checks the engine now, so offline, locked, or disk
      // problems show up here rather than after the transcript is gone.
      await prepareMeetingLanguage(language)
      updateReprocessLanguage(meetingId, { draft: { language, ready: true } })
    } catch (error) {
      console.error('Failed to prepare meeting language:', error)
      updateReprocessLanguage(meetingId, {
        draft: null,
        failure: classifyMeetingLanguageFailure(
          error,
          language,
          reprocessLanguageStates[language]?.firstUseDownloadBytes,
          currentLanguage
        )
      })
    } finally {
      setReprocessLanguagePending(meetingId, false)
    }
  }

  const handleReprocessTranscript = async () => {
    if (!id || reprocessLanguagePendingIds.has(id)) return
    const meetingId = id
    const currentLanguage = storedMeetingLanguage
    const draft = reprocessLanguageByMeeting[meetingId]?.draft
    const meetingLanguage =
      draft?.ready && draft.language !== currentLanguage ? draft.language : undefined
    const resetForReprocess = () => {
      transcriptionEventRevisionRef.current += 1
      segmentationEventRevisionRef.current += 1
      setTranscriptionStatus('queued')
      setTranscriptionProgress(undefined)
      if (!isWindowsRenderer()) {
        setTranscript([])
        setSegments(null)
        setSegmentationStatus('pending')
      }
      setReprocessFailed(false)
      setSegmentationErrorCode(undefined)
      setSegmentationActivity(null)
    }
    if (!meetingLanguage) {
      resetForReprocess()
      void requestReprocess(meetingId)
      return
    }
    setReprocessLanguagePending(meetingId, true)
    updateReprocessLanguage(meetingId, { failure: null, revertedFrom: null })
    // Registered before the request, so an outcome that beats the reply is not missed.
    submittedReprocessLanguagesRef.current.set(meetingId, meetingLanguage)
    try {
      // Main refuses while the recording is busy or the language is unavailable.
      await requestReprocess(meetingId, meetingLanguage)
    } catch (error) {
      submittedReprocessLanguagesRef.current.delete(meetingId)
      console.error('Failed to reprocess in another language:', error)
      // Main refused, so nothing ran or was saved.
      updateReprocessLanguage(meetingId, { revertedFrom: meetingLanguage })
      return
    } finally {
      setReprocessLanguagePending(meetingId, false)
    }
    // The outcome may have arrived before the reply; then the view already shows it.
    if (!submittedReprocessLanguagesRef.current.has(meetingId)) return
    // The job runs either way; only the meeting still on screen resets its view.
    if (activeMeetingIdRef.current === meetingId) resetForReprocess()
  }

  const handleReprocessNotes = () => {
    if (!id || reprocessLanguageDraft) return
    segmentationEventRevisionRef.current += 1
    setSegmentationStatus('queued')
    setSegmentationErrorCode(undefined)
    setSegmentationActivity(null)
    setSegments(null)
    setNotesV2(null)
    trackEvent('notes_generation_retried', {
      failure_code: segmentationErrorCode ?? 'unknown'
    })
    window.electronAPI.invoke('segmentation:retry', id)
  }

  const meetingSpan = useMeetingSpan(detail?.durationSeconds)
  const transcriptionBusy =
    transcriptionStatus === 'transcribing' ||
    transcriptionStatus === 'queued' ||
    transcriptionStatus === 'downloading' ||
    transcriptionStatus === 'diarizing'
  // Shown wherever notes could be regenerated while a picked language is unapplied.
  const reprocessNotesLanguageHint = reprocessLanguageDraft
    ? t('meeting.reprocessNotesLanguageHint', {
        language: meetingLanguageName(reprocessLanguageDraft.language, language)
      })
    : null
  const reprocessLanguageSetupLabel =
    reprocessLanguagePending && preparingReprocessLanguage === reprocessLanguageDraft?.language
      ? getWhisperSetupLabel(reprocessLanguageSetupStatus, t)
      : null
  const layoutDegraded =
    segmentationStatus === 'complete' && segmentationErrorCode === 'scan_or_persist'
  const showHardFailCallout = segmentationStatus === 'no-notes' || segmentationStatus === 'failed'
  const showTranscriptionMemoryFailure =
    transcriptionStatus === 'failed' && transcriptionMemoryFailure != null
  const showNotesMemoryFailure =
    segmentationStatus === 'failed' && segmentationMemoryFailure != null
  const showMemoryCallout = showTranscriptionMemoryFailure || showNotesMemoryFailure
  const memoryCallout = showMemoryCallout ? (
    <MemoryFailureCallout
      stage={showTranscriptionMemoryFailure ? 'transcription' : 'notes'}
      failure={
        (showTranscriptionMemoryFailure ? transcriptionMemoryFailure : segmentationMemoryFailure) ??
        {}
      }
      onRetry={
        showTranscriptionMemoryFailure
          ? () => void handleReprocessTranscript()
          : handleReprocessNotes
      }
      retryDisabled={!showTranscriptionMemoryFailure && reprocessLanguageDraft !== null}
      retryHint={
        showTranscriptionMemoryFailure ? undefined : (reprocessNotesLanguageHint ?? undefined)
      }
      onViewTranscript={
        !showTranscriptionMemoryFailure && transcriptionStatus === 'complete'
          ? () => setActiveTab('transcript')
          : undefined
      }
    />
  ) : null
  const showTranscriptionDiskFull =
    !showMemoryCallout && transcriptionStatus === 'failed' && transcriptionErrorCode === 'disk-full'
  const showNotesDiskFull =
    !showMemoryCallout && segmentationStatus === 'failed' && segmentationErrorCode === 'disk-full'
  const showDiskFullCallout = showTranscriptionDiskFull || showNotesDiskFull
  const diskFullCallout = showDiskFullCallout ? (
    <DiskFullCallout
      stage={showTranscriptionDiskFull ? 'transcription' : 'notes'}
      onRetry={
        showTranscriptionDiskFull ? () => void handleReprocessTranscript() : handleReprocessNotes
      }
      retryDisabled={!showTranscriptionDiskFull && reprocessLanguageDraft !== null}
      retryHint={showTranscriptionDiskFull ? undefined : (reprocessNotesLanguageHint ?? undefined)}
    />
  ) : null
  const showCpuFallbackNotice =
    transcriptionCpuFallback &&
    ['queued', 'downloading', 'transcribing', 'diarizing'].includes(transcriptionStatus)
  const failCopy = notesUserCopy(
    notesFailureKindFromCode(
      segmentationErrorCode === 'ollama-insufficient-memory' && !segmentationMemoryFailure
        ? 'unknown'
        : (segmentationErrorCode ??
            (segmentationStatus === 'no-notes' ? 'no_notes_detected' : undefined))
    ),
    language
  )

  const notesWriteQueuesRef = useRef<Map<string, NotesWriteQueue>>(new Map())
  if (id && notesV2?.meetingId === id) {
    const queue = notesWriteQueueFor(notesWriteQueuesRef.current, id)
    if (!queue.promise && !queue.pending) queue.notes = notesV2
  }

  useEffect(() => {
    const notesQueues = notesWriteQueuesRef.current
    const segmentsQueues = segmentsWriteQueuesRef.current
    return () => {
      if (!id) return
      const notesQueue = notesQueues.get(id)
      if (notesQueue && !notesQueue.pending && !notesQueue.promise) {
        notesQueues.delete(id)
      }
      const segmentsQueue = segmentsQueues.get(id)
      if (
        segmentsQueue &&
        !segmentsQueue.pending &&
        !segmentsQueue.promise &&
        segmentsQueue.timeout === undefined
      ) {
        segmentsQueues.delete(id)
      }
    }
  }, [id])

  const flushNotesWrites = useCallback(async (): Promise<boolean> => {
    if (!id) return false
    const queue = notesWriteQueueFor(notesWriteQueuesRef.current, id)
    const activeWrite = queue.promise
    if (activeWrite) {
      const activeWriteSucceeded = await activeWrite
      if (queue.pending) {
        return (await flushNotesWrites()) && activeWriteSucceeded
      }
      return activeWriteSucceeded
    }

    const writePromise = (async (): Promise<boolean> => {
      let succeeded = true
      while (queue.pending) {
        const draft = queue.pending
        queue.pending = null
        const expected = queue.notes?.revision
        if (!expected) {
          succeeded = false
          break
        }
        try {
          const persisted = await window.electronAPI.invoke('notes:write-v2', id, draft, expected)
          // A later edit can be queued while the IPC promise is in flight.
          const queued = queue.pending as MeetingNotesContent | null
          const merged = queued
            ? { ...persisted, ...queued, revision: persisted.revision }
            : persisted
          queue.notes = merged
          if (activeMeetingIdRef.current === id) setNotesV2(merged)
        } catch (error) {
          succeeded = false
          console.warn('Failed to save notes:', error)
          try {
            const fresh = await window.electronAPI.invoke('notes:get-v2', id)
            queue.notes = fresh
            if (activeMeetingIdRef.current === id) setNotesV2(fresh)
          } catch (refreshError) {
            console.warn('Failed to refresh notes after save failure:', refreshError)
          }
          queue.pending = null
          break
        }
      }
      return succeeded
    })()
    queue.promise = writePromise
    let succeeded: boolean
    try {
      succeeded = await writePromise
    } finally {
      if (queue.promise === writePromise) queue.promise = null
    }
    if (queue.pending) return (await flushNotesWrites()) && succeeded
    if (activeMeetingIdRef.current !== id) notesWriteQueuesRef.current.delete(id)
    return succeeded
  }, [id])

  const handleWriteNotesV2 = (content: MeetingNotesContent): void => {
    if (!id || notesV2?.meetingId !== id) return
    const queue = notesWriteQueueFor(notesWriteQueuesRef.current, id)
    const current = queue.notes ?? notesV2
    const optimistic = { ...current, ...content }
    queue.notes = optimistic
    queue.pending = content
    setNotesV2(optimistic)
    void flushNotesWrites()
  }

  const flushMeetingWrites = useCallback(async (): Promise<boolean> => {
    if (!id) return false
    const [notesSaved, legacyNotesSaved] = await Promise.all([
      flushNotesWrites(),
      flushSegmentsWritesFor(id),
      flushAuxiliaryWrites(id)
    ])
    return notesSaved && legacyNotesSaved
  }, [flushAuxiliaryWrites, flushNotesWrites, flushSegmentsWritesFor, id])

  const handleCopyNotes = useCallback(async (): Promise<MeetingCopyNotesResult> => {
    if (!id) return { status: 'failed', code: 'invalid-request' }
    if (!(await flushMeetingWrites())) return { status: 'failed', code: 'copy-failed' }
    return window.electronAPI.invoke('meeting:copy-notes', { meetingId: id })
  }, [flushMeetingWrites, id])

  const handleMeetingExport = useCallback(
    async (format: MeetingExportFormat): Promise<MeetingExportResult> => {
      if (!id) return { status: 'failed', code: 'invalid-request' }
      if (!(await flushMeetingWrites())) {
        return { status: 'failed', code: 'write-failed' }
      }
      return window.electronAPI.invoke('meeting:export', { meetingId: id, format })
    },
    [flushMeetingWrites, id]
  )

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)

  useEffect(() => {
    if (!id) return

    const isTranscriptionActive =
      transcriptionStatus === 'queued' ||
      transcriptionStatus === 'downloading' ||
      transcriptionStatus === 'transcribing' ||
      transcriptionStatus === 'diarizing'
    const isSegmentationActive =
      segmentationStatus === 'queued' ||
      segmentationStatus === 'downloading-model' ||
      segmentationStatus === 'segmenting'

    if (!isTranscriptionActive && !isSegmentationActive) return

    let cancelled = false

    const refreshProcessingState = async () => {
      try {
        const segmentationSnapshotRevision = segmentationEventRevisionRef.current
        const transcriptionSnapshotRevision = transcriptionEventRevisionRef.current
        const [
          latestTranscriptionStatus,
          latestTranscriptionProgress,
          latestSegmentationStatus,
          latestSegmentationProgress,
          latestSegmentationErrorCode,
          latestSegmentationActivity,
          latestTranscriptionMemoryFailure,
          latestSegmentationMemoryFailure
        ] = await Promise.all([
          window.electronAPI.invoke('transcription:get-status', id),
          window.electronAPI.invoke('transcription:get-progress', id),
          window.electronAPI.invoke('segmentation:get-status', id),
          window.electronAPI.invoke('segmentation:get-progress', id),
          window.electronAPI.invoke('segmentation:get-error-code', id),
          window.electronAPI.invoke('segmentation:get-activity', id),
          window.electronAPI.invoke('transcription:get-memory-failure', id),
          window.electronAPI.invoke('segmentation:get-memory-failure', id)
        ])

        if (cancelled) return

        if (transcriptionEventRevisionRef.current === transcriptionSnapshotRevision) {
          setTranscriptionStatus(latestTranscriptionStatus)
          setTranscriptionProgress((current) =>
            mergeProgress(latestTranscriptionStatus, current, latestTranscriptionProgress)
          )
          setTranscriptionMemoryFailure(
            latestTranscriptionStatus === 'failed' ? latestTranscriptionMemoryFailure : undefined
          )
        }
        const segmentationSnapshotIsCurrent =
          segmentationEventRevisionRef.current === segmentationSnapshotRevision
        if (segmentationSnapshotIsCurrent) {
          setSegmentationMemoryFailure(
            latestSegmentationStatus === 'failed' ? latestSegmentationMemoryFailure : undefined
          )
          setSegmentationStatus(latestSegmentationStatus)
          setSegmentationProgress(latestSegmentationProgress)
          setSegmentationErrorCode(
            latestSegmentationStatus === 'failed' ? latestSegmentationErrorCode : undefined
          )
          setSegmentationActivity(
            latestSegmentationStatus === 'segmenting' && latestSegmentationActivity
              ? { meetingId: id, activity: latestSegmentationActivity }
              : null
          )
        }

        if (latestTranscriptionStatus === 'complete') {
          window.electronAPI.invoke('transcription:get-transcript', id).then((nextTranscript) => {
            if (!cancelled) setTranscript(nextTranscript)
          })
          window.electronAPI.invoke('speakers:get', id).then((nextSpeakers) => {
            if (!cancelled && nextSpeakers) setSpeakers(nextSpeakers)
          })
        }

        if (segmentationSnapshotIsCurrent && latestSegmentationStatus === 'complete') {
          window.electronAPI.invoke('segmentation:get-segments', id).then((nextSegments) => {
            if (
              !cancelled &&
              segmentationEventRevisionRef.current === segmentationSnapshotRevision
            ) {
              setSegments(nextSegments)
            }
          })
        } else if (segmentationSnapshotIsCurrent) {
          setSegments(null)
        }
      } catch (err) {
        console.error('Failed to refresh processing state:', err)
      }
    }

    void refreshProcessingState()
    const interval = setInterval(() => {
      void refreshProcessingState()
    }, 5000)

    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [id, transcriptionStatus, segmentationStatus])

  // This meeting is still being recorded: its language and processing can't change yet.
  const liveRecordingMeetingId = useRecordingStore((s) => (s.isRecording ? s.meetingId : null))
  const recordingBusy = id != null && liveRecordingMeetingId === id

  // Queued jobs are safe to delete: only a running job holds the meeting's files open.
  const deleteBlocked =
    detail?.deleteBlocked === true ||
    ['downloading', 'transcribing', 'diarizing'].includes(transcriptionStatus)

  const handleDelete = async () => {
    if (!id) return
    setShowDeleteConfirm(false)
    try {
      const { status } = await window.electronAPI.invoke('recording:delete', id)
      if (status === 'busy') {
        setDetail((current) => current && { ...current, deleteBlocked: true })
        return
      }
    } catch (err) {
      console.error('Failed to delete recording:', err)
      useToastStore.getState().showToast({
        type: 'warning',
        messageKey: 'meeting.deleteFailed',
        message: "Couldn't delete this recording. Try again."
      })
      return
    }
    trackEvent('recording_deleted')
    navigate('/recordings')
  }

  const getSegmentsForCategory = (category: SegmentCategory): Segment[] => {
    if (!segments) return []
    return segments[CATEGORY_TO_KEY[category]] ?? []
  }

  const hasLegacyItems = CATEGORY_ORDER.some(
    (category) => getSegmentsForCategory(category).length > 0
  )
  const notesGenerationInFlight =
    segmentationStatus === 'queued' ||
    segmentationStatus === 'downloading-model' ||
    segmentationStatus === 'segmenting'
  const hasNotesContent = notesV2 !== null || hasLegacyItems
  const notesActionsDisabled =
    detail?.isFinalizing === true || notesGenerationInFlight || !hasNotesContent
  const notesActionsDisabledReason = detail?.isFinalizing
    ? t('meeting.exportDisabledAfterRecording')
    : notesGenerationInFlight
      ? t('meeting.exportDisabledGenerating')
      : t('meeting.exportDisabledEmpty')

  const groupByTopic = (items: Segment[]): { topic: string | null; items: Segment[] }[] => {
    const groups: { topic: string | null; items: Segment[] }[] = []
    const topicMap = new Map<string, Segment[]>()
    const ungrouped: Segment[] = []

    for (const item of items) {
      if (item.topic) {
        const existing = topicMap.get(item.topic)
        if (existing) {
          existing.push(item)
        } else {
          const group = [item]
          topicMap.set(item.topic, group)
          groups.push({ topic: item.topic, items: group })
        }
      } else {
        ungrouped.push(item)
      }
    }

    // Put ungrouped items at the end
    if (ungrouped.length > 0) {
      groups.push({ topic: null, items: ungrouped })
    }

    return groups
  }

  const formatTimestamp = (ms: number): string => {
    const totalSec = Math.floor(ms / 1000)
    const h = Math.floor(totalSec / 3600)
    const m = Math.floor((totalSec % 3600) / 60)
    const s = totalSec % 60
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    return `${m}:${String(s).padStart(2, '0')}`
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-6 py-4 border-b border-border flex flex-wrap items-start justify-between gap-4 min-w-0">
        <div className="flex-[1_1_14rem] min-w-0 max-w-full">
          <div className="flex items-baseline gap-1.5 text-[12px]">
            <button
              onClick={() => navigate('/recordings')}
              className="text-ink-faint hover:text-ink transition-colors shrink-0"
            >
              {t('recordings.title')}
            </button>
            <span className="text-ink-faint shrink-0">/</span>
            <EditableText
              value={detail?.title ?? t('common.loading')}
              onSave={(newTitle) => {
                if (!id) return
                const meetingId = id
                void trackAuxiliaryWrite(
                  meetingId,
                  window.electronAPI
                    .invoke('recording:update-title', meetingId, newTitle)
                    .then(() => {
                      if (activeMeetingIdRef.current === meetingId) {
                        setDetail((prev) => (prev ? { ...prev, title: newTitle } : prev))
                      }
                    }),
                  'meeting title'
                )
              }}
              truncate
              className="text-ink font-semibold flex-1 min-w-0"
            />
          </div>
          {detail && (
            <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-ink-faint">
              <span>
                {new Date(detail.date).toLocaleDateString(dateLocaleForUiLanguage(language), {
                  weekday: 'short',
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit'
                })}
              </span>
              {detail.durationSeconds != null && (
                <>
                  <span aria-hidden="true" className="text-border">
                    |
                  </span>
                  <span>{formatUiDuration(language, detail.durationSeconds)}</span>
                </>
              )}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          <TranscriptionBadge
            status={transcriptionStatus}
            hasMemoryFailure={transcriptionMemoryFailure != null}
            progress={transcriptionProgress}
            backendLabel={transcriptionBackendLabel}
            onRetry={handleRetryTranscription}
          />
          <SegmentationBadge
            status={segmentationStatus}
            hasMemoryFailure={segmentationMemoryFailure != null}
            progress={segmentationProgress}
            errorCode={segmentationErrorCode}
            onRetry={reprocessLanguageDraft ? undefined : handleRetrySegmentation}
          />
        </div>
      </div>

      {showCpuFallbackNotice && <CpuFallbackNotice />}

      {/* Tabs */}
      {isWindowsRenderer() && reprocessFailed && (
        <p
          role="status"
          className="mb-3 rounded-lg border border-border-subtle px-3 py-2 text-sm text-ink-muted"
        >
          {t('meeting.reprocessFailed')}
        </p>
      )}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-border px-6">
        <div className="flex max-w-full flex-wrap">
          {(['notes', 'transcript', 'settings'] as Tab[]).map((tab) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`shrink-0 px-3.5 py-2.5 text-[11.5px] font-semibold [hyphens:none] transition-colors ${
                activeTab === tab
                  ? 'text-ink border-b-2 border-ink -mb-px'
                  : 'text-ink-faint hover:text-ink-muted'
              }`}
            >
              {tab === 'notes'
                ? t('meeting.notes')
                : tab === 'transcript'
                  ? t('meeting.transcript')
                  : t('meeting.settings')}
            </button>
          ))}
        </div>
        <div className="ml-auto flex max-w-full flex-wrap items-start justify-end gap-2 pb-1.5">
          {askAiAvailable === true && (
            <button
              type="button"
              disabled={!id || !detail}
              onClick={() => {
                if (!id || !detail) return
                useChatStore.getState().startMeetingChat({ meetingId: id, title: detail.title })
                void window.electronAPI.invoke('chat:new')
                navigate(ROUTES.askAi)
              }}
              className="i18n-btn rounded-lg border border-border bg-bg-card px-3 py-1.5 text-[12px] font-medium text-ink hover:border-sage hover:bg-sage/5 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage-dark"
            >
              {t('askAi.askMeeting')}
            </button>
          )}
          <MeetingExportMenu
            disabled={notesActionsDisabled}
            disabledReason={notesActionsDisabledReason}
            onCopyNotes={handleCopyNotes}
            onExport={handleMeetingExport}
          />
        </div>
      </div>

      {/* Content */}
      <div ref={contentScrollRef} className="flex-1 overflow-y-auto p-6" data-content-scroll>
        {detail?.isFinalizing && (
          <div className="mb-4 rounded-xl border border-border bg-bg-card px-4 py-3 text-[12px] text-ink-muted">
            {t('meeting.wrappingUp')}
          </div>
        )}
        {activeTab === 'notes' ? (
          <div ref={transcriptTopRef} className="flex flex-col gap-4">
            {segmentationStatus === 'segmenting' &&
              segmentationActivity?.meetingId === id &&
              segmentationActivity?.activity === 'waiting-for-local-ai' && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-lg border border-clay/30 bg-clay-light px-3 py-2 text-[11.5px] leading-snug text-clay-dark"
                >
                  <svg
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 text-clay-dark"
                    viewBox="0 0 20 20"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <circle cx="10" cy="10" r="6.75" />
                    <path d="M10 6.5v3.9l2.6 1.5" />
                  </svg>
                  <p>
                    <span className="font-semibold">{t('meeting.notesSlowTitle')}</span>{' '}
                    {t('meeting.notesSlowBody')}
                  </p>
                </div>
              )}
            {memoryCallout}
            {diskFullCallout}
            {!showMemoryCallout &&
              !showDiskFullCallout &&
              (showHardFailCallout || layoutDegraded) && (
                <div className="rounded-xl border border-clay/30 bg-clay-light px-4 py-3.5">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-clay/30 bg-bg-card text-clay-dark">
                      <svg
                        aria-hidden="true"
                        className="h-4 w-4"
                        viewBox="0 0 20 20"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                      >
                        <path d="M5.75 2.75h5.5l3 3v9.5a2 2 0 0 1-2 2h-6.5a2 2 0 0 1-2-2V4.75a2 2 0 0 1 2-2Z" />
                        <path d="M11.25 2.75v3h3M9 8.5v3.25M9 14h.01" />
                      </svg>
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-[13px] font-semibold text-ink">
                        {layoutDegraded ? notesUserCopy('layout', language).title : failCopy.title}
                      </h3>
                      <p className="mt-1 text-[12px] text-ink-muted leading-relaxed">
                        {layoutDegraded ? notesUserCopy('layout', language).body : failCopy.body}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 mt-3">
                        <button
                          onClick={handleReprocessNotes}
                          disabled={reprocessLanguageDraft !== null}
                          className="i18n-btn px-3 py-1.5 text-[11.5px] font-semibold rounded-lg bg-sage-light text-sage-dark hover:bg-bg-card disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          {segmentationErrorCode === 'scan_or_persist'
                            ? t('meeting.regenerateNotes')
                            : t('meeting.tryAgain')}
                        </button>
                        <button
                          onClick={() => setActiveTab('transcript')}
                          className="i18n-btn px-3 py-1.5 text-[11.5px] font-semibold rounded-lg border border-border text-ink-muted hover:text-ink hover:bg-bg-accent transition-colors"
                        >
                          {t('meeting.viewTranscript')}
                        </button>
                      </div>
                      {reprocessNotesLanguageHint && (
                        <p className="mt-2 text-[11px] text-ink-muted">
                          {reprocessNotesLanguageHint}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            {notesV2 && segmentationStatus === 'complete' && !layoutDegraded ? (
              <>
                <NotesV2Document
                  notes={notesV2}
                  title={detail?.title}
                  meetingSpan={meetingSpan}
                  onSeek={seekToSegment}
                  onWrite={handleWriteNotesV2}
                />
                <NotesFeedback
                  key={`${notesV2.meetingId}:${feedbackGenerationId(notesV2)}`}
                  meetingId={notesV2.meetingId}
                  generationId={feedbackGenerationId(notesV2)}
                />
              </>
            ) : null}
            {(!notesV2 || layoutDegraded) &&
              !hasLegacyItems &&
              (notesGenerationInFlight ? (
                <NotesGeneratingPlaceholder
                  status={segmentationStatus}
                  progress={segmentationProgress}
                />
              ) : !showHardFailCallout && !showMemoryCallout ? (
                <div className="bg-bg-card border border-border rounded-xl px-5 py-8 text-center">
                  <p className="text-[12.5px] font-medium text-ink-muted">
                    {segmentationStatus === 'pending'
                      ? t('meeting.notesWhenReady')
                      : t('meeting.noNotesYet')}
                  </p>
                  {segmentationStatus !== 'pending' && (
                    <p className="mt-1 text-[11.5px] text-ink-faint">
                      {t('meeting.generateFromSettings')}
                    </p>
                  )}
                </div>
              ) : null)}
            {(!notesV2 || layoutDegraded) &&
              hasLegacyItems &&
              CATEGORY_ORDER.map((category) => {
                const items = getSegmentsForCategory(category)
                return (
                  <div key={category} className="bg-bg-card border border-border rounded-xl p-4">
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-1.5">
                        <div className="w-1.5 h-1.5 rounded-full bg-ink" />
                        <span className="text-[11px] font-bold text-ink tracking-[0.03em] uppercase">
                          {t(`segment.${category}` as MessageKey)}
                        </span>
                        {items.length > 0 && (
                          <span className="text-[10px] text-ink-faint ml-1">({items.length})</span>
                        )}
                      </div>
                      {segmentationStatus === 'complete' && (
                        <button
                          onClick={() => addSegment(category)}
                          className="text-[11px] text-ink-faint hover:text-sage transition-colors"
                        >
                          {t('meeting.add')}
                        </button>
                      )}
                    </div>
                    {items.length === 0 ? (
                      <p className="text-[12px] text-ink-muted leading-relaxed">
                        {segmentationStatus === 'segmenting'
                          ? t('meeting.analyzingTranscript')
                          : segmentationStatus === 'no-notes'
                            ? t('meeting.noStructuredNotes')
                            : segmentationStatus === 'failed'
                              ? segmentationErrorCode === 'ollama-insufficient-memory'
                                ? t('meeting.ollamaMemory')
                                : t('meeting.segmentationFailed')
                              : t('ui.noItemsYet')}
                      </p>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {groupByTopic(items).map((group, groupIdx) => (
                          <div key={group.topic ?? `ungrouped-${groupIdx}`}>
                            {group.topic && (
                              <div className="flex items-center gap-2 mb-1.5">
                                <h4 className="text-[11.5px] font-semibold text-sage tracking-wide">
                                  {group.topic}
                                </h4>
                                <div className="flex-1 h-px bg-border-subtle" />
                              </div>
                            )}
                            <div className="flex flex-col gap-2 pl-2 border-l-2 border-border-subtle">
                              {group.items.map((item) => {
                                const globalIndex = items.indexOf(item)
                                return (
                                  <div
                                    key={item.id}
                                    className="group flex flex-col gap-0.5 pl-2"
                                    data-searchable
                                  >
                                    <div className="flex items-start justify-between gap-2">
                                      <EditableText
                                        value={item.title}
                                        onSave={(v) =>
                                          updateSegmentField(category, globalIndex, 'title', v)
                                        }
                                        className="text-[12.5px] font-semibold text-ink flex-1"
                                      />
                                      <div className="flex items-center gap-1 shrink-0">
                                        {(media?.hasVideo || media?.hasAudio) &&
                                          item.sourceStartMs > 0 && (
                                            <button
                                              onClick={() => seekToSegment(item.sourceStartMs)}
                                              aria-label={t('ui.jumpToTime', {
                                                time: formatTimestamp(item.sourceStartMs)
                                              })}
                                              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded text-[11px] text-ink-faint hover:text-ink transition-all mt-0.5"
                                              title={t('ui.jumpToTime', {
                                                time: formatTimestamp(item.sourceStartMs)
                                              })}
                                            >
                                              ▶ {formatTimestamp(item.sourceStartMs)}
                                            </button>
                                          )}
                                        <button
                                          onClick={() => deleteSegment(category, globalIndex)}
                                          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded text-[11px] text-ink-faint hover:text-clay transition-all mt-0.5"
                                          aria-label={t('common.delete')}
                                          title={t('common.delete')}
                                        >
                                          ×
                                        </button>
                                      </div>
                                    </div>
                                    <EditableText
                                      value={item.content}
                                      onSave={(v) =>
                                        updateSegmentField(category, globalIndex, 'content', v)
                                      }
                                      className="text-[12px] text-ink-muted leading-relaxed"
                                      as="div"
                                    />
                                    {(item.assignee || item.deadline) && (
                                      <div className="flex gap-3 mt-0.5">
                                        {item.assignee && (
                                          <span className="text-[11px] text-ink-faint">
                                            {t('ui.owner3')}
                                            {item.assignee}
                                          </span>
                                        )}
                                        {item.deadline && (
                                          <span className="text-[11px] text-ink-faint">
                                            {t('ui.due')}
                                            {item.deadline}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
          </div>
        ) : activeTab === 'transcript' ? (
          <div className="flex flex-col gap-4">
            {(detail?.videoStatus === 'processing' || videoRetryPending) && (
              <div className="bg-bg-card border border-border rounded-xl px-4 py-6 text-center">
                <p className="text-[13px] text-ink-muted">{t('ui.finishingUpYourVideo')}</p>
                <p className="text-[11.5px] text-ink-faint mt-1">
                  {t('ui.yourTranscriptAndNotesAreReadyToUse')}
                </p>
              </div>
            )}
            {detail?.videoStatus === 'failed' && !videoRetryPending && (
              <div className="bg-bg-card border border-border rounded-xl px-4 py-6 text-center">
                <p className="text-[13px] text-ink-muted">{t('ui.videoProcessingFailed')}</p>
                <button
                  onClick={handleRetryVideo}
                  className="mt-3 text-[11.5px] font-semibold text-sage hover:text-ink transition-colors"
                >
                  {t('ui.retry')}
                </button>
              </div>
            )}
            {media?.hasVideo && media.mediaBaseUrl && (
              <div
                ref={videoContainerRef}
                data-video-player
                className="bg-bg-card border border-border rounded-xl overflow-hidden"
              >
                <div data-video-viewport className="relative">
                  <video
                    ref={mediaRef as React.RefObject<HTMLVideoElement>}
                    aria-label={t('media.video')}
                    className="block w-full"
                    src={`${media.mediaBaseUrl}/media/${id}/screen.webm`}
                    onError={reportRendererMediaError('video')}
                  />
                  {videoWatermarkVisible && <VideoWatermarkOverlay ref={videoWatermarkRef} />}
                </div>
                <MediaPlaybackControls
                  mediaRef={mediaRef}
                  sourceKey={`${media.mediaBaseUrl}/media/${id}/screen.webm`}
                  playbackRate={playbackRate}
                  onCyclePlaybackRate={cyclePlaybackRate}
                  fullscreenTarget={videoContainerRef}
                />
              </div>
            )}
            {media?.hasAudio && !media?.hasVideo && media.mediaBaseUrl && (
              <div className="bg-bg-card border border-border rounded-xl overflow-hidden">
                <audio
                  ref={mediaRef as React.RefObject<HTMLAudioElement>}
                  aria-label={t('media.audio')}
                  className="hidden"
                  src={`${media.mediaBaseUrl}/media/${id}/${media.audioFile ?? 'audio.webm'}`}
                  onError={reportRendererMediaError('audio')}
                />
                <MediaPlaybackControls
                  mediaRef={mediaRef}
                  sourceKey={`${media.mediaBaseUrl}/media/${id}/${media.audioFile ?? 'audio.webm'}`}
                  playbackRate={playbackRate}
                  onCyclePlaybackRate={cyclePlaybackRate}
                />
              </div>
            )}
            {detail?.videoCaptureEndedEarly && <VideoCaptureWarning variant="saved" />}
            {Object.keys(speakers).length > 0 && (
              <SpeakerLegend
                speakers={speakers}
                speakerIds={[...new Set(transcript.map((t) => t.speaker))]}
                onRename={handleRenameSpeaker}
              />
            )}
            {showTranscriptionMemoryFailure ? (
              memoryCallout
            ) : showTranscriptionDiskFull ? (
              diskFullCallout
            ) : (
              <TranscriptView
                segments={transcript}
                status={transcriptionStatus}
                speakers={speakers}
                transcriptionProgress={transcriptionProgress}
                transcriptionBackendLabel={transcriptionBackendLabel}
                onSeek={media?.hasVideo || media?.hasAudio ? handleSeek : undefined}
              />
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-5 max-w-lg">
            {/* Reprocess section */}
            <div className="bg-bg-card border border-border rounded-xl p-5">
              <h3 className="text-[12px] font-bold text-ink tracking-[0.03em] uppercase mb-1">
                {t('meeting.reprocess')}
              </h3>
              <p className="text-[11.5px] text-ink-muted mb-4">
                {t('ui.reRunTranscriptionOrNoteGenerationFromTheOriginalAudio')}
              </p>
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-[1_1_12rem]">
                    <div className="text-[12.5px] font-semibold text-ink">
                      {t('settings.meetingLanguage')}
                    </div>
                  </div>
                  <div className="shrink-0">
                    <MeetingLanguagePicker
                      value={reprocessLanguageDraft?.language ?? storedMeetingLanguage}
                      disabled={
                        // The picker shows this meeting's language only once its detail is in.
                        !detailLoaded ||
                        reprocessLanguagePending ||
                        // One engine download at a time, whichever meeting started it.
                        preparingReprocessLanguage !== null ||
                        detail?.isFinalizing === true ||
                        recordingBusy ||
                        transcriptionBusy
                      }
                      availability={{
                        ...reprocessLanguageAvailability,
                        languageStates: reprocessLanguageStates
                      }}
                      offline={!online}
                      onChange={(language) => void handlePickReprocessLanguage(language)}
                    />
                  </div>
                  {reprocessLanguageSetupLabel && (
                    <p role="status" className="basis-full text-[11px] text-ink-muted">
                      {reprocessLanguageSetupLabel}
                    </p>
                  )}
                  {reprocessLanguage?.failure && (
                    <p role="alert" className="basis-full text-[11px] text-clay-dark text-pretty">
                      {meetingLanguageFailureMessage(reprocessLanguage.failure, t, language)}
                    </p>
                  )}
                  {reprocessLanguage?.revertedFrom && !reprocessLanguage.failure && (
                    <p role="status" className="basis-full text-[11px] text-clay-dark text-pretty">
                      {t('meeting.reprocessLanguageFailed', {
                        language: meetingLanguageName(reprocessLanguage.revertedFrom, language),
                        current: meetingLanguageName(storedMeetingLanguage, language)
                      })}
                    </p>
                  )}
                </div>
                <div className="border-t border-border" />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-[1_1_12rem]">
                    <div className="text-[12.5px] font-semibold text-ink">
                      {t('meeting.transcript')}
                    </div>
                    <div className="text-[11px] text-ink-faint">
                      {t('meeting.reprocessTranscriptHint')}
                    </div>
                  </div>
                  <button
                    onClick={() => void handleReprocessTranscript()}
                    disabled={reprocessLanguagePending || transcriptionBusy || recordingBusy}
                    className="i18n-btn shrink-0 px-3 py-1.5 text-[11.5px] font-semibold rounded-lg bg-sage-light text-sage-dark hover:bg-bg-card disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    {transcriptionStatus === 'transcribing' || transcriptionStatus === 'diarizing'
                      ? t('meeting.processing')
                      : transcriptionStatus === 'queued' || transcriptionStatus === 'downloading'
                        ? t('meeting.queued')
                        : t('meeting.reprocess')}
                  </button>
                </div>
                <div className="border-t border-border" />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-[1_1_12rem]">
                    <div className="text-[12.5px] font-semibold text-ink">{t('meeting.notes')}</div>
                    <div className="text-[11px] text-ink-faint">
                      {reprocessNotesLanguageHint ?? t('meeting.reprocessNotesHint')}
                    </div>
                  </div>
                  <button
                    onClick={handleReprocessNotes}
                    disabled={
                      recordingBusy ||
                      transcriptionStatus !== 'complete' ||
                      // Notes read the recording's language, so a pending pick
                      // would still produce notes in the old one.
                      reprocessLanguageDraft !== null ||
                      segmentationStatus === 'segmenting' ||
                      segmentationStatus === 'queued' ||
                      segmentationStatus === 'downloading-model'
                    }
                    className="i18n-btn shrink-0 px-3 py-1.5 text-[11.5px] font-semibold rounded-lg bg-sage-light text-sage-dark hover:bg-bg-card disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    {segmentationStatus === 'segmenting'
                      ? t('meeting.processing')
                      : segmentationStatus === 'queued' ||
                          segmentationStatus === 'downloading-model'
                        ? t('meeting.queued')
                        : t('meeting.reprocess')}
                  </button>
                </div>
              </div>
            </div>

            {/* Danger zone */}
            <div className="bg-bg-card border border-clay/20 rounded-xl p-5">
              <h3 className="text-[12px] font-bold text-clay tracking-[0.03em] uppercase mb-1">
                {t('meeting.dangerZone')}
              </h3>
              <p className="text-[11.5px] text-ink-muted mb-4">{t('meeting.cannotUndo')}</p>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-[1_1_12rem]">
                  <div className="text-[12.5px] font-semibold text-ink">
                    {t('meeting.deleteRecording')}
                  </div>
                  <div className="text-[11px] text-ink-faint">
                    {deleteBlocked ? t('meeting.deleteBlocked') : t('meeting.deleteRecordingHint')}
                  </div>
                </div>
                {!showDeleteConfirm || deleteBlocked ? (
                  <button
                    onClick={() => setShowDeleteConfirm(true)}
                    disabled={deleteBlocked}
                    className="i18n-btn px-3 py-1.5 text-[11.5px] font-semibold rounded-lg bg-clay/10 text-clay-dark enabled:hover:bg-clay-light disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {t('common.delete')}
                  </button>
                ) : (
                  <div className="flex max-w-full flex-wrap items-center gap-2">
                    <button
                      onClick={() => setShowDeleteConfirm(false)}
                      className="px-3 py-1.5 text-[11.5px] font-semibold rounded-lg text-ink-faint hover:text-ink transition-colors"
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      data-sentry-label="Confirm delete recording"
                      onClick={handleDelete}
                      className="i18n-btn px-3 py-1.5 text-[11.5px] font-semibold rounded-lg bg-clay text-on-brand hover:bg-clay/90 transition-colors"
                    >
                      {t('meeting.confirmDelete')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
