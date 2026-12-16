import { describe, it, expect, vi, beforeEach } from 'vitest'
import { RecordingService, RecordingShutdownError } from '../recording'

// Mock electron
vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/mock/home')
  }
}))

// Mock fs/promises
vi.mock('fs/promises', () => ({
  mkdir: vi.fn()
}))

// Mock crypto
vi.mock('crypto', () => ({
  randomUUID: vi.fn(() => 'test-uuid-1234')
}))

describe('RecordingService', () => {
  let service: RecordingService

  beforeEach(() => {
    service = new RecordingService()
  })

  it('starts with idle state', () => {
    const state = service.getState()
    expect(state.isRecording).toBe(false)
    expect(state.meetingId).toBeNull()
    expect(state.startedAt).toBeNull()
  })

  it('counts capture startup as active before the recording state is published', async () => {
    const pending = service.startRecording('source-123', 'Synthetic workshop')
    expect(service.getState().isRecording).toBe(false)
    expect(service.hasActiveCapture()).toBe(true)
    await pending
    service.stopRecording()
    expect(service.hasActiveCapture()).toBe(false)
  })

  it('keeps capture admission closed between stop and processing handoff, releasing on completion or failure', async () => {
    await service.startRecording('source-123', 'Synthetic workshop')
    const stopped = service.stopRecording(true)
    expect(service.getState().isRecording).toBe(false)
    expect(service.hasActiveCapture()).toBe(true)
    service.completeProcessingHandoff(stopped.meetingId)
    expect(service.hasActiveCapture()).toBe(false)
  })

  it('transitions to recording state on start', async () => {
    const paths = await service.startRecording('source-123', 'Zoom Meeting', {
      meetingSourceId: 'window:zoom',
      meetingSourceName: 'Zoom Meeting',
      providerId: 'zoom',
      recordingIntent: 'meeting'
    })
    const state = service.getState()

    expect(state.isRecording).toBe(true)
    expect(state.meetingId).toBe('test-uuid-1234')
    expect(state.sourceId).toBe('source-123')
    expect(state.sourceName).toBe('Zoom Meeting')
    expect(state.meetingLanguage).toBe('en')
    expect(state.recordingIntent).toBe('meeting')
    expect(state.trackedMeetingSourceId).toBe('window:zoom')
    expect(state.trackedMeetingSourceName).toBe('Zoom Meeting')
    expect(state.trackedMeetingProviderId).toBe('zoom')
    expect(paths.meetingId).toBe('test-uuid-1234')
    expect(paths.video).toContain('test-uuid-1234')
    expect(paths.video).toContain('screen.webm')
    expect(paths.audio).toContain('audio.webm')
  })

  it('transitions back to idle on stop', async () => {
    await service.startRecording('source-123', 'Zoom Meeting')
    const result = service.stopRecording()

    expect(result.meetingId).toBe('test-uuid-1234')
    expect(result.sourceId).toBe('source-123')
    expect(service.getState().isRecording).toBe(false)
    expect(service.getState().meetingId).toBeNull()
    expect(service.getState().recordingIntent).toBeNull()
  })

  it('snapshots the selected language for exactly one recording', async () => {
    await service.startRecording('source-123', 'French Meeting', null, 'fr')

    expect(service.getState().meetingLanguage).toBe('fr')
    expect(service.stopRecording().meetingLanguage).toBe('fr')
    expect(service.getState().meetingLanguage).toBeNull()

    await service.startRecording('source-456', 'English Meeting')

    expect(service.getState().meetingLanguage).toBe('en')
    expect(service.stopRecording().meetingLanguage).toBe('en')
  })

  it('throws if starting while already recording', async () => {
    await service.startRecording('source-123', 'Zoom Meeting')
    await expect(service.startRecording('source-456', 'Teams')).rejects.toThrow('Already recording')
  })

  it('throws if stopping when not recording', () => {
    expect(() => service.stopRecording()).toThrow('Not recording')
  })
})

describe('RecordingService during shutdown', () => {
  it('refuses a new recording with an identifiable error', async () => {
    const service = new RecordingService()
    service.setShutdownPending(true)

    await expect(service.startRecording('window:1', 'Zoom')).rejects.toBeInstanceOf(
      RecordingShutdownError
    )
  })
})

describe('RecordingService calendar event choice', () => {
  let service: RecordingService
  beforeEach(() => {
    service = new RecordingService()
  })

  it('starts with the chosen event and returns it when recording stops', async () => {
    await service.startRecording('source-1', 'Synthetic workshop', {
      meetingSourceId: 'source-1',
      meetingSourceName: 'Synthetic workshop',
      providerId: 'zoom',
      recordingIntent: 'meeting',
      selectionEventId: 'evt-1',
      calendarLink: 'event',
      calendarTitle: 'Synthetic title',
      eventChoice: 'user_picked'
    })
    expect(service.getState()).toMatchObject({
      calendarEventId: 'evt-1',
      calendarTitle: 'Synthetic title',
      calendarLink: 'event',
      eventChoice: 'user_picked'
    })
    expect(service.stopRecording()).toMatchObject({
      calendarEventId: 'evt-1',
      calendarTitle: 'Synthetic title',
      calendarLink: 'event',
      eventChoice: 'user_picked'
    })
    expect(service.getState().calendarEventId).toBeUndefined()
  })

  it('keeps an explicit "none" as null and an unknown link as undefined', async () => {
    const context = (
      calendarLink: 'none' | 'unknown' | 'event',
      selectionEventId: string | null
    ) => ({
      meetingSourceId: null,
      meetingSourceName: null,
      providerId: null,
      recordingIntent: 'general' as const,
      selectionEventId,
      calendarLink,
      calendarTitle: 'Ignored'
    })
    await service.startRecording('s', 'n', context('none', 'evt-1'))
    expect(service.stopRecording()).toMatchObject({ calendarEventId: null, calendarTitle: null })
    await service.startRecording('s', 'n', context('unknown', 'evt-1'))
    expect(service.stopRecording().calendarEventId).toBeUndefined()
    // An event link with no id cannot name anything.
    await service.startRecording('s', 'n', context('event', null))
    expect(service.stopRecording().calendarEventId).toBeUndefined()
    await service.startRecording('s', 'n')
    expect(service.stopRecording()).toMatchObject({
      calendarEventId: undefined,
      calendarLink: 'unknown'
    })
  })
})
