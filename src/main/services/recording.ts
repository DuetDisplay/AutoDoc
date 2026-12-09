import { app } from 'electron'
import { mkdir } from 'fs/promises'
import { join } from 'path'
import { randomUUID } from 'crypto'
import type {
  CalendarEventChoice,
  CalendarLink,
  RecordingState,
  RecordingPaths,
  RecordingTrackingContext
} from '../../shared/types'
import { RECORDING_SUBDIR } from '../../shared/constants'
import { normalizeMeetingLanguage, type MeetingLanguageCode } from '../../shared/meeting-language'

/** A start refused because AutoDoc is shutting down. Expected, so it isn't reported. */
export class RecordingShutdownError extends Error {
  constructor() {
    super('AutoDoc is finishing your recording before quitting.')
  }
}

/**
 * The event a recording is named after, from the tracking context. An event link needs an id;
 * `none` is an explicit "no event"; anything else leaves the recording to be matched by start time.
 */
function calendarEventIdFor(context: RecordingTrackingContext | null): string | null | undefined {
  if (context?.calendarLink === 'event' && context.selectionEventId) return context.selectionEventId
  if (context?.calendarLink === 'none') return null
  return undefined
}

export class RecordingService {
  private shutdownPending = false
  private starting = false
  private processingHandoffs = new Set<string>()
  completeProcessingHandoff(meetingId: string): void {
    this.processingHandoffs.delete(meetingId)
  }

  setShutdownPending(pending: boolean): void {
    this.shutdownPending = pending
  }
  hasActiveCapture(): boolean {
    return this.starting || this.state.isRecording || this.processingHandoffs.size > 0
  }
  private state: RecordingState = {
    isRecording: false,
    meetingId: null,
    startedAt: null,
    sourceId: null,
    sourceName: null,
    meetingLanguage: null,
    recordingIntent: null,
    trackedMeetingSourceId: null,
    trackedMeetingSourceName: null,
    trackedMeetingProviderId: null,
    calendarEventId: undefined,
    calendarTitle: null,
    calendarLink: 'unknown',
    eventChoice: null
  }

  getState(): RecordingState {
    return { ...this.state }
  }

  async startRecording(
    sourceId: string,
    sourceName: string,
    trackingContext: RecordingTrackingContext | null = null,
    meetingLanguage: MeetingLanguageCode = 'en'
  ): Promise<RecordingPaths> {
    if (this.shutdownPending) throw new RecordingShutdownError()
    if (this.starting || this.state.isRecording) {
      throw new Error('Already recording')
    }

    const meetingId = randomUUID()
    const dir = this.getMeetingDir(meetingId)
    this.starting = true
    try {
      await mkdir(dir, { recursive: true })
      if (this.shutdownPending) throw new RecordingShutdownError()
    } finally {
      this.starting = false
    }

    this.state = {
      isRecording: true,
      meetingId,
      startedAt: Date.now(),
      sourceId,
      sourceName,
      meetingLanguage: normalizeMeetingLanguage(meetingLanguage),
      recordingIntent: trackingContext?.recordingIntent ?? 'general',
      trackedMeetingSourceId: trackingContext?.meetingSourceId ?? null,
      trackedMeetingSourceName: trackingContext?.meetingSourceName ?? null,
      trackedMeetingProviderId: trackingContext?.providerId ?? null,
      calendarEventId: calendarEventIdFor(trackingContext),
      calendarTitle: calendarEventIdFor(trackingContext)
        ? (trackingContext?.calendarTitle ?? null)
        : null,
      calendarLink: trackingContext?.calendarLink ?? 'unknown',
      eventChoice: trackingContext?.eventChoice ?? null
    }

    return {
      meetingId,
      dir,
      video: join(dir, 'screen.webm'),
      audio: join(dir, 'audio.webm')
    }
  }

  stopRecording(handoffToProcessing = false): {
    meetingId: string
    startedAt: number
    sourceId: string | null
    sourceName: string | null
    meetingLanguage: MeetingLanguageCode
    recordingIntent: RecordingState['recordingIntent']
    calendarEventId: string | null | undefined
    calendarTitle: string | null
    calendarLink: CalendarLink
    eventChoice: CalendarEventChoice | null
  } {
    if (!this.state.isRecording || !this.state.meetingId || !this.state.startedAt) {
      throw new Error('Not recording')
    }

    const { meetingId, startedAt, sourceId, sourceName, recordingIntent, calendarEventId } =
      this.state
    const calendarTitle = this.state.calendarTitle ?? null
    const calendarLink = this.state.calendarLink ?? 'unknown'
    const eventChoice = this.state.eventChoice ?? null
    const meetingLanguage = normalizeMeetingLanguage(this.state.meetingLanguage)

    if (handoffToProcessing) this.processingHandoffs.add(meetingId)
    this.state = {
      isRecording: false,
      meetingId: null,
      startedAt: null,
      sourceId: null,
      sourceName: null,
      meetingLanguage: null,
      recordingIntent: null,
      trackedMeetingSourceId: null,
      trackedMeetingSourceName: null,
      trackedMeetingProviderId: null,
      calendarEventId: undefined,
      calendarTitle: null,
      calendarLink: 'unknown',
      eventChoice: null
    }

    return {
      meetingId,
      startedAt,
      sourceId,
      sourceName,
      meetingLanguage,
      recordingIntent,
      calendarEventId,
      calendarTitle,
      calendarLink,
      eventChoice
    }
  }

  getRecordingsBaseDir(): string {
    return join(app.getPath('userData'), RECORDING_SUBDIR)
  }

  private getMeetingDir(meetingId: string): string {
    return join(this.getRecordingsBaseDir(), meetingId)
  }
}
