import { useAnchoredPopover } from '../hooks/useAnchoredPopover'
import { createPortal } from 'react-dom'
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement
} from 'react'
import type {
  CurrentMeetingCandidate,
  CurrentMeetingSelection,
  RecordingSource,
  RecordingTrackingContext
} from '../../../shared/types'
import { dateLocaleForUiLanguage } from '../../../shared/ui-language'
import { formatTimeRange } from '../../../shared/time-range'
import { CalendarProviderIcon } from './CalendarProviderIcon'
import { MeetingRow, NoneMeetingRow } from './ui/MeetingRow'
import { SECONDARY_BUTTON } from './ui/buttons'
import { useCalendarStore } from '../stores/calendar'
import {
  useRecordingPickerStore,
  type MeetingChoice,
  type RecordingPickerStep
} from '../stores/recording-picker'
import {
  logPickerOpened,
  logPickerResult,
  logWindowHintInferred
} from '../services/picker-diagnostics'
import { useToastStore } from '../stores/toast'
import type { RecordingStartOptions } from '../hooks/useRecording'
import {
  buildCurrentMeetingContext,
  buildPickedMeetingContext,
  buildRecordingSelectionContext,
  buildRecordingTrackingContext,
  chooseAutoRecordSource,
  findActiveCalendarEvent,
  inferMeetingAppHintFromSources,
  type RecordingSelectionContext
} from '../services/window-detection'
import { requestCurrentMeeting, reportMeetingPick } from '../services/current-meeting'
import { getSavedSourcePreference } from '../services/recording-source-preferences'
import { useI18n } from '../services/i18n'

function isUsableImageDataUrl(value: string | null | undefined): value is string {
  if (!value?.startsWith('data:image/')) return false
  const payloadStart = value.indexOf(',')
  return payloadStart >= 0 && value.slice(payloadStart + 1).trim().length > 0
}

function SourcePlaceholder({ isScreen }: { isScreen: boolean }): ReactElement {
  return (
    <span
      aria-hidden="true"
      data-testid={isScreen ? 'screen-source-placeholder' : 'window-source-placeholder'}
      className="w-20 h-12 shrink-0 rounded border border-border-subtle bg-bg-accent flex items-center justify-center text-ink-faint"
    >
      {isScreen ? (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          className="w-7 h-7"
        >
          <rect x="3.5" y="4.5" width="17" height="12" rx="1.5" />
          <path d="M9 20h6M12 16.5V20" strokeLinecap="round" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          className="w-7 h-7"
        >
          <rect x="4" y="4.5" width="16" height="15" rx="2" />
          <path d="M4 8.5h16M7 6.5h.01M10 6.5h.01" strokeLinecap="round" />
        </svg>
      )}
    </span>
  )
}

function SourcePreview({ source }: { source: RecordingSource }): ReactElement {
  const [failedDataUrls, setFailedDataUrls] = useState<string[]>([])
  const candidates = [
    ...(isUsableImageDataUrl(source.iconDataUrl)
      ? [{ dataUrl: source.iconDataUrl, kind: 'icon' as const }]
      : []),
    ...(isUsableImageDataUrl(source.thumbnailDataUrl)
      ? [{ dataUrl: source.thumbnailDataUrl, kind: 'thumbnail' as const }]
      : [])
  ]
  const preview = candidates.find(({ dataUrl }) => !failedDataUrls.includes(dataUrl))
  const isScreen = source.id.startsWith('screen:')

  if (!preview) {
    return <SourcePlaceholder isScreen={isScreen} />
  }

  return (
    <img
      src={preview.dataUrl}
      alt=""
      aria-hidden="true"
      data-testid="recording-source-preview"
      onError={() => setFailedDataUrls((failed) => [...failed, preview.dataUrl])}
      className={`w-20 h-12 shrink-0 rounded border border-border-subtle ${
        preview.kind === 'icon' ? 'object-contain p-2 bg-bg-accent' : 'object-cover'
      }`}
    />
  )
}

interface MeetingStepProps {
  choice: MeetingChoice
  disabled: boolean
  onPick: (candidate: CurrentMeetingCandidate | null) => void
}

/**
 * "Which meeting is this?": the keyboard and screen-reader route for a tie. One roving
 * tab stop: Up and Down move between the meetings and "None of these", Enter picks, Tab leaves.
 */
function MeetingStep({ choice, disabled, onPick }: MeetingStepProps): ReactElement {
  const { t, language } = useI18n()
  const groupRef = useRef<HTMLDivElement>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const timeFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(dateLocaleForUiLanguage(language), {
        hour: 'numeric',
        minute: '2-digit'
      }),
    [language]
  )
  const count = choice.candidates.length + 1

  const move = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const keys: Record<string, (from: number) => number> = {
      ArrowDown: (from) => (from + 1) % count,
      ArrowUp: (from) => (from - 1 + count) % count,
      Home: () => 0,
      End: () => count - 1
    }
    const step = keys[event.key]
    if (!step) return
    const buttons = groupRef.current?.querySelectorAll<HTMLButtonElement>('button')
    if (!buttons?.length) return
    const current = Array.from(buttons).indexOf(document.activeElement as HTMLButtonElement)
    event.preventDefault()
    const next = step(current < 0 ? activeIndex : current)
    setActiveIndex(next)
    buttons[next]?.focus()
  }

  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={t('recording.meetingChoicesLabel')}
      onKeyDown={move}
      className="flex flex-col gap-1.5"
    >
      {choice.candidates.map((candidate, index) => {
        const time = formatTimeRange(timeFormat, candidate.startTime, candidate.endTime)
        const title = candidate.title.trim()
        return (
          <MeetingRow
            key={candidate.id}
            title={title || time}
            // An untitled meeting shows its time as the title, so no second time line.
            time={title ? time : ''}
            color={candidate.calendarColor ?? null}
            sourceIcon={
              candidate.calendarLabel ? (
                <CalendarProviderIcon provider={candidate.provider} size={13} />
              ) : undefined
            }
            sourceLabel={candidate.calendarLabel}
            ariaDisabled={disabled}
            tabIndex={index === activeIndex ? 0 : -1}
            onFocus={() => setActiveIndex(index)}
            onClick={() => {
              if (!disabled) onPick(candidate)
            }}
          />
        )
      })}
      <NoneMeetingRow
        title={t('recording.noneOfTheseMeetings')}
        hint={t('recording.noneOfTheseMeetingsHint')}
        ariaDisabled={disabled}
        tabIndex={activeIndex === count - 1 ? 0 : -1}
        onFocus={() => setActiveIndex(count - 1)}
        onClick={() => {
          if (!disabled) onPick(null)
        }}
      />
    </div>
  )
}

interface RecordingControlsProps {
  isRecording: boolean
  onStartRecording: (
    sourceId: string,
    sourceName: string,
    selectionContext?: ReturnType<typeof buildRecordingSelectionContext>,
    trackingContext?: RecordingTrackingContext | null,
    startOptions?: RecordingStartOptions
  ) => Promise<unknown>
  onStopRecording: () => void
  onFetchSources: () => Promise<RecordingSource[]>
}

export function RecordingControls({
  isRecording,
  onStartRecording,
  onStopRecording,
  onFetchSources
}: RecordingControlsProps): ReactElement {
  const { t } = useI18n()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const pickerRef = useRef<HTMLDivElement>(null)
  const pickerTitleId = useId()
  const pickerBodyId = useId()
  const headingRef = useRef<HTMLParagraphElement>(null)
  const previousStepRef = useRef<RecordingPickerStep | null>(null)
  // The popover (by its store generation) whose pick is awaiting main, if any.
  const pickInFlightRef = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const isRecordingRef = useRef(isRecording)
  isRecordingRef.current = isRecording
  const [loading, setLoading] = useState(false)
  const [pickInFlight, setPickInFlight] = useState<number | null>(null)
  const events = useCalendarStore((state) => state.events)
  const {
    isOpen: showPicker,
    step,
    meetingChoice,
    titleKey,
    subtitleKey,
    sources,
    detectedId,
    suggestionLabelKey,
    selectionContext: pickerSelectionContext,
    trigger,
    scoredSourceIds,
    requestId: pickerRequestId,
    diagnosticTrigger,
    openPicker,
    closePicker
  } = useRecordingPickerStore()
  const generation = useRecordingPickerStore((state) => state.generation)
  const placement = useAnchoredPopover(showPicker, triggerRef, step === 'meeting' ? 400 : 320, 384)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const cancelPickerRef = useRef<() => void>(closePicker)
  useEffect(() => {
    if (!showPicker) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancelPickerRef.current()
        triggerRef.current?.focus()
      } else if (event.key === 'Tab') {
        // Modal: Tab never leaves the dialog. The meeting step has one tab stop in its group
        // (the other choices are tabindex -1), then Cancel. Focus on the heading, or lost to
        // the page, comes back in at the first or last stop.
        const dialog = pickerRef.current
        if (!dialog) return
        const stops = Array.from(
          dialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not([tabindex="-1"])')
        )
        const active = document.activeElement
        const index = stops.findIndex((stop) => stop === active)
        const wrapTo =
          stops.length === 0
            ? headingRef.current
            : index === -1
              ? event.shiftKey
                ? stops[stops.length - 1]
                : stops[0]
              : event.shiftKey && index === 0
                ? stops[stops.length - 1]
                : !event.shiftKey && index === stops.length - 1
                  ? stops[0]
                  : null
        if (wrapTo) {
          event.preventDefault()
          wrapTo.focus()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      closePicker()
    }
  }, [showPicker, closePicker])
  // A refetched tie has the same key but is a new question: focus it again.
  const meetingChoiceToken = meetingChoice
    ? `${meetingChoice.key}|${meetingChoice.refetched}`
    : null
  useEffect(() => {
    if (!showPicker) {
      previousStepRef.current = null
      return
    }
    if (placement.visibility === 'hidden') return
    // After the meeting answer, a screen reader announces the new step's heading, and the
    // first window is one Tab away. Otherwise focus the first button.
    if (step === 'source' && previousStepRef.current === 'meeting') {
      headingRef.current?.focus({ preventScroll: true })
    } else {
      pickerRef.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
    }
    previousStepRef.current = step
  }, [showPicker, placement.visibility, step, meetingChoiceToken])
  const orderedSources = useMemo(() => {
    if (!detectedId) return sources

    const detectedSource = sources.find((source) => source.id === detectedId)
    if (!detectedSource) return sources

    return [detectedSource, ...sources.filter((source) => source.id !== detectedId)]
  }, [detectedId, sources])
  const selectionContext = useMemo(
    () => pickerSelectionContext ?? buildRecordingSelectionContext(findActiveCalendarEvent(events)),
    [events, pickerSelectionContext]
  )

  /**
   * A popover must not appear for an answer that arrived after the recording started (an
   * auto-record won) or after this component went away: it would come back when the recording stops.
   */
  const canOpenPicker = (): boolean => mountedRef.current && !isRecordingRef.current

  const openSourceStep = (
    fetchedSources: RecordingSource[],
    context: RecordingSelectionContext
  ): void => {
    if (!canOpenPicker()) return
    const selection = chooseAutoRecordSource(
      fetchedSources,
      context,
      getSavedSourcePreference(context)
    )
    openPicker({
      step: 'source',
      titleKey: 'recording.selectWindowToRecord',
      selectionContext: context,
      subtitleKey:
        selection.source && selection.confidence === 'high' ? 'recording.highlightedWindow' : null,
      sources: fetchedSources,
      detectedId: selection.source?.id ?? null,
      suggestionLabelKey: selection.source
        ? selection.confidence === 'high'
          ? 'recording.detectedMeeting'
          : 'recording.suggestedWindow'
        : null,
      scoredSourceIds: selection.candidateSourceIds,
      diagnosticTrigger: 'manual'
    })
    logPickerOpened({
      trigger: 'manual',
      requestId: null,
      hasEventId: context.eventId !== null,
      sourceCount: fetchedSources.length,
      suggestionHighlighted: selection.source !== null
    })
  }

  const openMeetingStep = (
    fetchedSources: RecordingSource[],
    answer: CurrentMeetingSelection,
    windowHint: string | null,
    refetched: boolean
  ): void => {
    if (!canOpenPicker()) return
    openPicker({
      step: 'meeting',
      meetingChoice: { key: answer.key, candidates: answer.candidates, windowHint, refetched },
      titleKey: 'recording.whichMeetingTitle',
      subtitleKey: 'recording.whichMeetingBody',
      sources: fetchedSources,
      selectionContext: null,
      diagnosticTrigger: 'manual'
    })
    logPickerOpened({
      trigger: 'manual',
      requestId: null,
      hasEventId: false,
      sourceCount: fetchedSources.length,
      suggestionHighlighted: false,
      step: 'meeting'
    })
  }

  /** Whether the answer is a tie to ask the user about. */
  const asksWhichMeeting = (
    answer: CurrentMeetingSelection | null
  ): answer is CurrentMeetingSelection & { kind: 'ambiguous' } =>
    answer !== null &&
    answer.kind === 'ambiguous' &&
    answer.calendarLink === 'ask' &&
    answer.candidates.length > 0

  const handleRecordClick = async (): Promise<void> => {
    setLoading(true)
    try {
      // The meeting question runs beside the window list, so a slow calendar never adds a wait
      // of its own: it is bounded, and any failure falls back to naming by start time.
      const [fetchedSources, firstAnswer] = await Promise.all([
        onFetchSources(),
        requestCurrentMeeting(null)
      ])
      if (fetchedSources.length === 0) {
        throw new Error(
          'No capture sources were available. Screen recording permission may be missing.'
        )
      }

      let answer = firstAnswer
      let windowHint: string | null = null
      if (answer?.kind === 'ambiguous' && answer.needsWindowHint) {
        // Main saw no native meeting app. Ask again with the one app evident from the open windows.
        const inferred = inferMeetingAppHintFromSources(fetchedSources)
        logWindowHintInferred(inferred)
        windowHint = inferred.appId
        if (windowHint) answer = (await requestCurrentMeeting(windowHint)) ?? answer
      }

      if (asksWhichMeeting(answer)) {
        openMeetingStep(fetchedSources, answer, windowHint, false)
        return
      }
      const context = answer
        ? buildCurrentMeetingContext(answer, events)
        : buildRecordingSelectionContext(findActiveCalendarEvent(events))
      openSourceStep(
        fetchedSources,
        context ?? buildRecordingSelectionContext(findActiveCalendarEvent(events))
      )
    } catch (err) {
      console.warn('Failed to list recording sources:', err)
      useToastStore.getState().showToast({
        type: 'screen',
        message: t('recording.screenPermission'),
        messageKey: 'recording.screenPermission',
        action: {
          label: t('upcoming.openSettings'),
          labelKey: 'upcoming.openSettings',
          type: 'open-settings',
          target: 'screen'
        }
      })
    } finally {
      setLoading(false)
    }
  }

  const handleMeetingPick = async (candidate: CurrentMeetingCandidate | null): Promise<void> => {
    const opened = useRecordingPickerStore.getState()
    const choice = opened.meetingChoice
    const openedGeneration = opened.generation
    if (!choice || opened.step !== 'meeting' || pickInFlightRef.current === openedGeneration) return
    pickInFlightRef.current = openedGeneration
    setPickInFlight(openedGeneration)
    // Any open or close since the pick (Esc, an auto-record, Record again) makes it stale.
    const isCurrent = (): boolean =>
      useRecordingPickerStore.getState().generation === openedGeneration
    try {
      const accepted = await reportMeetingPick(choice.key, candidate?.id ?? null)
      if (!isCurrent()) return

      if (accepted === false && !choice.refetched) {
        // The offer went stale (a meeting ended, or the call did). Ask once more.
        const fresh = await requestCurrentMeeting(choice.windowHint)
        if (!isCurrent()) return
        if (fresh) {
          if (asksWhichMeeting(fresh)) {
            openMeetingStep(opened.sources, fresh, choice.windowHint, true)
            return
          }
          const context = buildCurrentMeetingContext(fresh, events)
          // "None of these" stays an explicit none when main only has no evidence either.
          if (context && !(candidate === null && fresh.kind === 'none')) {
            openSourceStep(opened.sources, context)
            return
          }
        }
      }
      // Accepted, or main cannot confirm (rejected twice, slow, failed): the user's pick stands.
      // `recording:start` still checks the event against main's own calendar cache.
      openSourceStep(opened.sources, buildPickedMeetingContext(candidate, events))
    } finally {
      if (pickInFlightRef.current === openedGeneration) {
        pickInFlightRef.current = null
        if (mountedRef.current) setPickInFlight(null)
      }
    }
  }

  const handleCancelPicker = (): void => {
    const atMeetingStep = step === 'meeting'
    logPickerResult({
      trigger: diagnosticTrigger,
      requestId: pickerRequestId,
      hasEventId: !atMeetingStep && selectionContext.eventId !== null,
      result: 'cancelled',
      ...(atMeetingStep
        ? { step: 'meeting' as const, choiceCount: meetingChoice?.candidates.length ?? 0 }
        : {})
    })
    closePicker()
  }
  cancelPickerRef.current = handleCancelPicker

  const handleCancelButton = (): void => {
    handleCancelPicker()
    triggerRef.current?.focus()
  }

  const handleSourceSelect = (source: RecordingSource): void => {
    const scoredIndex = scoredSourceIds.indexOf(source.id)
    logPickerResult({
      trigger: diagnosticTrigger,
      requestId: pickerRequestId,
      hasEventId: selectionContext.eventId !== null,
      result: 'picked',
      pickedIndex: scoredIndex >= 0 ? scoredIndex : null,
      pickedWasSuggested: source.id === detectedId,
      sourceType: source.id.startsWith('screen:') ? 'screen' : 'window'
    })
    closePicker()
    const detectedSource = detectedId
      ? (sources.find((candidate) => candidate.id === detectedId) ?? null)
      : null
    void onStartRecording(
      source.id,
      source.name,
      selectionContext,
      buildRecordingTrackingContext(source, detectedSource, selectionContext, trigger),
      // The user picked this window, so remember it for the meeting.
      { rememberSource: true }
    )
  }

  if (isRecording) {
    return (
      <button
        onClick={onStopRecording}
        className="i18n-btn text-[11px] font-medium text-on-brand bg-status-recording px-3 py-1.5 rounded-md hover:opacity-90 transition-opacity"
      >
        {t('recording.stopRecording')}
      </button>
    )
  }

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        data-sentry-label="Record"
        aria-haspopup="dialog"
        aria-expanded={showPicker}
        onClick={handleRecordClick}
        disabled={loading}
        className="i18n-btn text-[11px] font-medium text-on-brand bg-sage px-3 py-1.5 rounded-md hover:opacity-90 transition-opacity disabled:opacity-50"
      >
        {loading ? t('common.loading') : t('recording.record')}
      </button>

      {showPicker &&
        createPortal(
          <>
            <div className="fixed inset-0 z-40" onClick={handleCancelPicker} />
            <div
              ref={pickerRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={pickerTitleId}
              aria-describedby={step === 'meeting' && subtitleKey ? pickerBodyId : undefined}
              style={placement}
              className={`fixed z-50 bg-bg-card border border-border rounded-xl shadow-lg overflow-y-auto ${
                step === 'meeting' ? 'p-4' : 'p-3'
              }`}
            >
              <p
                ref={headingRef}
                id={pickerTitleId}
                tabIndex={-1}
                className={`text-pretty [overflow-wrap:anywhere] focus:outline-none ${
                  step === 'meeting'
                    ? 'text-[15px] font-semibold text-ink mb-0.5'
                    : 'text-[11px] font-medium text-ink-muted mb-1'
                }`}
              >
                {t(titleKey)}
              </p>
              {subtitleKey && (
                <p
                  id={pickerBodyId}
                  className={`text-pretty [overflow-wrap:anywhere] ${
                    step === 'meeting'
                      ? 'text-[12px] text-ink-muted mb-3'
                      : 'text-[10px] text-ink-faint mb-2'
                  }`}
                >
                  {t(subtitleKey)}
                </p>
              )}
              {step === 'meeting' && meetingChoice ? (
                <>
                  <MeetingStep
                    key={meetingChoiceToken ?? undefined}
                    choice={meetingChoice}
                    disabled={pickInFlight === generation}
                    onPick={(candidate) => void handleMeetingPick(candidate)}
                  />
                  <div className="flex justify-end mt-3">
                    <button type="button" onClick={handleCancelButton} className={SECONDARY_BUTTON}>
                      {t('common.cancel')}
                    </button>
                  </div>
                </>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {orderedSources.map((source) => (
                    <button
                      key={source.id}
                      onClick={() => handleSourceSelect(source)}
                      className={`flex items-center gap-3 p-2 rounded-lg hover:bg-bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage transition-colors text-left ${
                        source.id === detectedId ? 'ring-2 ring-ink bg-bg-accent' : ''
                      }`}
                    >
                      <SourcePreview source={source} />
                      <div className="flex flex-col flex-1 min-w-0">
                        <span className="i18n-ellipsis text-[12px] text-ink" title={source.name}>
                          {source.name}
                        </span>
                        {source.id === detectedId && suggestionLabelKey && (
                          <span className="text-[10px] text-status-connected font-medium text-pretty [overflow-wrap:anywhere]">
                            {t(suggestionLabelKey)}
                          </span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>,
          document.body
        )}
    </div>
  )
}
