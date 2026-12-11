import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '../../../shared/types'
import { DetectionService } from '../detection'

const mocks = vi.hoisted(() => ({
  showNotificationWindow: vi.fn(() => true),
  hideNotificationWindow: vi.fn(),
  getAllWindows: vi.fn(() => []),
  getSources: vi.fn(async () => []),
  logAutodocEvent: vi.fn(),
  logAutodocFailure: vi.fn(),
  autoRecordIds: new Set<string>(),
  seriesPick: vi.fn((_event: { id: string }): 'preferred' | 'declined' | 'none' => 'none'),
  setSeriesPick: vi.fn(),
  readPicks: vi.fn(() => ({})),
  republishLabels: vi.fn(),
  getActiveCaptureProcessIdsWindows: vi.fn(async () => [] as string[]),
  focusMainWindow: vi.fn(() => true)
}))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: mocks.getAllWindows },
  desktopCapturer: { getSources: mocks.getSources }
}))
vi.mock('../../notification-window', () => ({
  showNotificationWindow: mocks.showNotificationWindow,
  hideNotificationWindow: mocks.hideNotificationWindow
}))
vi.mock('../auto-record-store', () => ({
  isEventAutoRecordEnabled: (event: { id: string }) => mocks.autoRecordIds.has(event.id),
  getEventSeriesPick: (event: { id: string }) => mocks.seriesPick(event),
  readSeriesPicks: () => mocks.readPicks(),
  getEventSeriesPickFrom: (_picks: unknown, event: { id: string }) => mocks.seriesPick(event),
  isSeriesEvent: (event: {
    recurringEventId: string | null
    mergedFrom?: Array<{ recurringEventId: string | null }>
  }) => event.recurringEventId != null || (event.mergedFrom ?? []).some((c) => c.recurringEventId),
  setEventSeriesPick: mocks.setSeriesPick
}))
vi.mock('../calendar-label-refresh', () => ({ republishCalendarLabels: mocks.republishLabels }))
vi.mock('../autodoc-log', () => ({
  logAutodocEvent: mocks.logAutodocEvent,
  logAutodocFailure: mocks.logAutodocFailure
}))
vi.mock('../mac-meeting-detector', () => ({ getActiveCaptureProcessIdsMac: vi.fn(async () => []) }))
vi.mock('../windows-meeting-detector', () => ({
  getActiveCaptureProcessIdsWindows: mocks.getActiveCaptureProcessIdsWindows
}))
vi.mock('../main-window', () => ({
  focusMainWindow: mocks.focusMainWindow,
  getMainWindow: vi.fn(() => ({ isFocused: () => false }))
}))
vi.mock('child_process', () => ({ execFile: vi.fn() }))

const MIN = 60_000

function makeEvent(id: string, startOffsetMs: number, extra: Partial<CalendarEvent> = {}) {
  const startTime = Date.now() + startOffsetMs
  return {
    id,
    externalId: id,
    accountId: 'acct-1',
    provider: 'google',
    recurringEventId: null,
    title: `Synthetic ${id}`,
    startTime,
    endTime: startTime + 30 * MIN,
    attendees: [],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: Date.now(),
    ...extra
  } as CalendarEvent
}

describe('DetectionService preferred series ("Always pick it")', () => {
  const originalPlatform = process.platform
  const send = vi.fn()
  let isRecording = false
  let recordingEventId: string | null = null
  let events: CalendarEvent[] = []
  // Series choices by event id.
  let picks: Record<string, 'preferred' | 'declined'> = {}

  const newService = (): DetectionService =>
    new DetectionService(
      {
        getState: () => ({
          isRecording,
          recordingIntent: 'general',
          calendarEventId: recordingEventId
        })
      } as never,
      () => events
    )
  const banners = (): Array<Record<string, any>> =>
    mocks.showNotificationWindow.mock.calls.map((call) => (call as unknown[])[0] as any)
  const choosers = (): Array<Record<string, any>> => banners().filter((b) => b.choices)
  const offers = (): Array<Record<string, any>> =>
    banners().filter((b) => b.kind === 'series-preference')
  const sent = (channel: string): Array<Record<string, any>> =>
    send.mock.calls.filter((call) => call[0] === channel).map((call) => call[1])
  const tie = (): CalendarEvent[] => [
    makeEvent('a', -20 * MIN, { recurringEventId: 'series-a', title: 'Planning' }),
    makeEvent('b', -15 * MIN, { recurringEventId: 'series-b', title: 'Review' })
  ]

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-26T14:00:00Z'))
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    for (const fn of [
      mocks.showNotificationWindow,
      mocks.hideNotificationWindow,
      mocks.logAutodocEvent,
      mocks.setSeriesPick,
      mocks.republishLabels,
      mocks.focusMainWindow,
      send
    ]) {
      fn.mockClear()
    }
    mocks.showNotificationWindow.mockReturnValue(true)
    mocks.getAllWindows.mockReturnValue([{ webContents: { send } }] as never)
    picks = {}
    mocks.autoRecordIds.clear()
    mocks.seriesPick.mockImplementation((event) => picks[event.id] ?? 'none')
    mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue(['slack.exe'])
    isRecording = false
    recordingEventId = null
    mocks.readPicks.mockClear()
    events = tie()
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    vi.useRealTimers()
  })

  describe('a tie with one preferred series (prompt mode)', () => {
    it('treats it as the only meeting in progress: the usual start prompt for that meeting, no chooser, no recording', async () => {
      picks = { b: 'preferred' }
      const service = newService()
      await service.debugPollNow()

      expect(choosers()).toHaveLength(0)
      // Auto-record is off: nothing is recorded; the single-meeting prompt names that meeting.
      expect(sent('detection:auto-record')).toHaveLength(0)
      expect(banners()).toHaveLength(1)
      expect(banners()[0]).toMatchObject({
        kind: 'meeting-detection',
        title: 'Review',
        primaryActionLabel: 'Start AI Notes'
      })
      // Starting from that prompt records the preferred meeting, marked as a preferred series.
      banners()[0].onPrimaryAction()
      expect(sent('detection:auto-record')).toEqual([
        expect.objectContaining({
          eventId: 'b',
          recurringEventId: 'series-b',
          calendarLink: 'event',
          eventChoice: 'preferred_series',
          providerId: 'slack'
        })
      ])
      // A later in-app Record for the same tie keeps the label of how the meeting was settled.
      expect(await service.getCurrentMeetingSelection('slack')).toMatchObject({
        kind: 'chosen',
        eventId: 'b',
        eventChoice: 'preferred_series'
      })
      // Not asked again for the same tie, and no follow-up for a series that is already chosen.
      await service.debugPollNow()
      vi.advanceTimersByTime(5_000)
      expect(banners()).toHaveLength(1)
      const logged = JSON.stringify(mocks.logAutodocEvent.mock.calls)
      expect(logged).toContain('preferred_series_picked')
      expect(logged).not.toContain('Review')
    })

    it('records it when auto-record is on for that meeting, and tells the user a recording started', async () => {
      // Selection never leaves a tie open while a candidate has auto-record on, so the choice
      // appears between the selection and the preferred lookup: the branch is defensive.
      picks = { a: 'preferred' }
      mocks.seriesPick.mockImplementation((event) => {
        mocks.autoRecordIds.add('a')
        return picks[event.id] ?? 'none'
      })
      const service = newService()
      await service.debugPollNow()

      expect(choosers()).toHaveLength(0)
      expect(banners()).toHaveLength(0)
      const [request] = sent('detection:auto-record')
      expect(request).toMatchObject({
        eventId: 'a',
        calendarLink: 'event',
        eventChoice: 'preferred_series'
      })
      expect(sent('detection:auto-record')).toHaveLength(1)
      isRecording = true
      service.showAutoRecordStartedNotice(request.requestId)
      expect(banners().some((b) => b.kind === 'recording-started')).toBe(true)
    })

    it('asks as today when two or more candidates are preferred, or none', async () => {
      picks = { a: 'preferred', b: 'preferred' }
      await newService().debugPollNow()
      expect(choosers()).toHaveLength(1)
      expect(sent('detection:auto-record')).toHaveLength(0)

      mocks.showNotificationWindow.mockClear()
      picks = {}
      await newService().debugPollNow()
      expect(choosers()).toHaveLength(1)
    })

    it('treats a declined series like any other: it is asked about', async () => {
      picks = { a: 'declined' }
      await newService().debugPollNow()
      expect(choosers()).toHaveLength(1)
      expect(sent('detection:auto-record')).toHaveLength(0)
    })
  })

  describe('naming mode (the in-app Record)', () => {
    it('skips the chooser when exactly one candidate is preferred', async () => {
      picks = { a: 'preferred' }
      const selection = await newService().getCurrentMeetingSelection('zoom')
      expect(selection).toMatchObject({
        kind: 'chosen',
        eventId: 'a',
        eventChoice: 'preferred_series',
        calendarLink: 'event',
        candidates: [],
        needsWindowHint: false
      })
    })

    it('still asks with two preferred, none, or only a declined series', async () => {
      for (const setup of [{ a: 'preferred', b: 'preferred' }, {}, { a: 'declined' }] as Array<
        Record<string, 'preferred' | 'declined'>
      >) {
        picks = setup
        const selection = await newService().getCurrentMeetingSelection('zoom')
        expect(selection.kind).toBe('ambiguous')
        expect(selection.candidates).toHaveLength(2)
      }
    })
  })

  describe('the follow-up question', () => {
    async function pickInBanner(service: DetectionService, title: string): Promise<void> {
      await service.debugPollNow()
      const banner = choosers()[0]
      const index = banner.choices.items.findIndex(
        (item: { title: string }) => item.title === title
      )
      banner.onChoice(index)
    }

    // The recording the pick asked for really runs: the question follows a moment later.
    async function pickAndStart(
      service: DetectionService,
      title: string,
      eventId: string
    ): Promise<void> {
      await pickInBanner(service, title)
      isRecording = true
      recordingEventId = eventId
      await service.debugPollNow()
      vi.advanceTimersByTime(500)
    }

    it('is offered after a banner pick of a repeating meeting, once that recording runs', async () => {
      const service = newService()
      await pickInBanner(service, 'Review')

      // Requested, but not running yet (the window picker may still be cancelled): no question.
      expect(sent('detection:auto-record')).toHaveLength(1)
      vi.advanceTimersByTime(1_000)
      expect(offers()).toHaveLength(0)
      isRecording = true
      recordingEventId = 'b'
      await service.debugPollNow()
      expect(offers()).toHaveLength(0)
      vi.advanceTimersByTime(500)
      expect(offers()).toHaveLength(1)
      const offer = offers()[0]
      expect(offer).toMatchObject({
        title: 'Recording “Review”',
        body: 'It repeats. Pick it automatically when it overlaps with another meeting?',
        primaryActionLabel: 'Always pick it',
        secondaryActionLabel: 'Ask each time',
        autoDismissMs: 20_000,
        onlyWhenIdle: true,
        suppressAppActivationWhileVisible: true
      })
      // Metadata only: no title in any log line.
      expect(JSON.stringify(mocks.logAutodocEvent.mock.calls)).not.toContain('Review')
    })

    it('saves the series as preferred on "Always pick it" and republishes the events', async () => {
      const service = newService()
      await pickAndStart(service, 'Review', 'b')
      offers()[0].onPrimaryAction()
      expect(mocks.setSeriesPick).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'b' }),
        'preferred',
        events
      )
      expect(mocks.republishLabels).toHaveBeenCalled()
    })

    it('saves it as declined on "Ask each time"', async () => {
      const service = newService()
      await pickAndStart(service, 'Planning', 'a')
      offers()[0].onSecondaryAction()
      expect(mocks.setSeriesPick).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'a' }),
        'declined',
        events
      )
    })

    it('decides nothing when it closes or times out, so it is offered again next time', async () => {
      const service = newService()
      await pickAndStart(service, 'Review', 'b')
      offers()[0].onDismiss('timeout')
      offers()[0].onDismiss('user')
      expect(mocks.setSeriesPick).not.toHaveBeenCalled()
    })

    it('is not offered for one-off meetings, a preferred or declined series, or "None of these"', async () => {
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN, { recurringEventId: 's' })]
      await pickInBanner(newService(), 'Synthetic a')
      vi.advanceTimersByTime(1_000)
      expect(offers()).toHaveLength(0)

      for (const choice of ['preferred', 'declined'] as const) {
        mocks.showNotificationWindow.mockClear()
        events = tie()
        picks = { a: choice }
        // A preferred series settles the tie by itself when alone; pick the declined side.
        const service = newService()
        await service.debugPollNow()
        const banner = choosers()[0]
        if (banner) {
          banner.onChoice(
            banner.choices.items.findIndex((i: { title: string }) => i.title === 'Planning')
          )
        }
        vi.advanceTimersByTime(1_000)
        expect(offers()).toHaveLength(0)
      }

      mocks.showNotificationWindow.mockClear()
      picks = {}
      const service = newService()
      await service.debugPollNow()
      choosers()[0].onChoice(null)
      vi.advanceTimersByTime(1_000)
      expect(offers()).toHaveLength(0)
      expect(sent('detection:auto-record').at(-1)).toMatchObject({ calendarLink: 'none' })
    })

    it('is offered after a pick in the in-app chooser too, once that recording really runs', async () => {
      const service = newService()
      const offered = await service.getCurrentMeetingSelection('zoom')
      expect(offered.kind).toBe('ambiguous')
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'a' })).toEqual({
        accepted: true
      })
      // The window picker may still be cancelled: nothing is asked while no recording runs.
      vi.advanceTimersByTime(500)
      await service.debugPollNow()
      expect(offers()).toHaveLength(0)
      isRecording = true
      recordingEventId = 'a'
      await service.debugPollNow()
      expect(offers()).toHaveLength(0)
      vi.advanceTimersByTime(500)
      expect(offers()).toHaveLength(1)
      expect(offers()[0].title).toBe('Recording “Planning”')
    })

    it('is never offered when the in-app pick ends without a recording (picker cancelled)', async () => {
      const service = newService()
      const offered = await service.getCurrentMeetingSelection('zoom')
      service.handleMeetingPicked({ key: offered.key, eventId: 'a' })
      for (let i = 0; i < 5; i += 1) {
        vi.advanceTimersByTime(30_000)
        await service.debugPollNow()
      }
      expect(offers()).toHaveLength(0)
      // A recording of something else later does not bring it back.
      isRecording = true
      recordingEventId = 'b'
      await service.debugPollNow()
      vi.advanceTimersByTime(1_000)
      expect(offers()).toHaveLength(0)
    })

    it('is dropped when the in-app pick is replaced by "None of these"', async () => {
      const service = newService()
      const offered = await service.getCurrentMeetingSelection('zoom')
      service.handleMeetingPicked({ key: offered.key, eventId: 'a' })
      service.handleMeetingPicked({ key: offered.key, eventId: null })
      isRecording = true
      recordingEventId = 'a'
      await service.debugPollNow()
      vi.advanceTimersByTime(1_000)
      expect(offers()).toHaveLength(0)
    })

    it('asks nothing when the banner pick start is cleared before the question is due', async () => {
      const service = newService()
      await pickInBanner(service, 'Review')
      // The start was dismissed or failed.
      service.dismissPrompt()
      vi.advanceTimersByTime(1_000)
      expect(offers()).toHaveLength(0)
      expect(mocks.hideNotificationWindow).toHaveBeenCalledWith(
        'series-preference',
        'start_cleared'
      )
    })

    it('asks nothing when the pending start expires without a recording', async () => {
      const service = newService()
      await pickInBanner(service, 'Review')
      vi.advanceTimersByTime(399)
      vi.setSystemTime(Date.now() + 20_000)
      vi.advanceTimersByTime(2)
      expect(offers()).toHaveLength(0)
    })

    it('stays up while the recording runs and is hidden when it stops', async () => {
      const service = newService()
      await pickAndStart(service, 'Review', 'b')
      expect(offers()).toHaveLength(1)
      mocks.hideNotificationWindow.mockClear()
      isRecording = true
      recordingEventId = 'b'
      await service.debugPollNow()
      await service.debugPollNow()
      expect(mocks.hideNotificationWindow).not.toHaveBeenCalledWith(
        'series-preference',
        expect.anything()
      )
      expect(offers()).toHaveLength(1)
      isRecording = false
      recordingEventId = null
      await service.debugPollNow()
      expect(mocks.hideNotificationWindow).toHaveBeenCalledWith(
        'series-preference',
        'recording_stopped'
      )
    })

    it('is hidden when the call ends', async () => {
      const service = newService()
      await service.debugPollNow()
      const offered = await service.getCurrentMeetingSelection('zoom')
      service.handleMeetingPicked({ key: offered.key, eventId: 'a' })
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      await service.debugPollNow()
      expect(mocks.hideNotificationWindow).toHaveBeenCalledWith('series-preference', 'call_ended')
      // The recording that starts afterwards is not asked about.
      isRecording = true
      recordingEventId = 'a'
      await service.debugPollNow()
      vi.advanceTimersByTime(1_000)
      expect(offers()).toHaveLength(0)
    })

    it('never saves "Always pick it" for a start that no longer exists', async () => {
      const service = newService()
      await service.debugPollNow()
      const offered = await service.getCurrentMeetingSelection('zoom')
      service.handleMeetingPicked({ key: offered.key, eventId: 'a' })
      isRecording = true
      recordingEventId = 'a'
      await service.debugPollNow()
      vi.advanceTimersByTime(500)
      expect(offers()).toHaveLength(1)
      // The recording ended between polls, then the button was pressed.
      isRecording = false
      recordingEventId = null
      offers()[0].onPrimaryAction()
      expect(mocks.setSeriesPick).not.toHaveBeenCalled()
    })

    it('logs only whether the question was shown', async () => {
      const service = newService()
      await pickAndStart(service, 'Review', 'b')
      const shown = mocks.logAutodocEvent.mock.calls
        .map((call) => call[0] as { message: string; context?: Record<string, unknown> })
        .find((entry) => entry.message === 'Series pick question shown')
      expect(shown?.context).toEqual({ shown: true })
    })

    it('is not offered when the choice was made meanwhile, or when the service stops', async () => {
      const service = newService()
      await pickInBanner(service, 'Review')
      picks = { b: 'declined' }
      isRecording = true
      recordingEventId = 'b'
      await service.debugPollNow()
      vi.advanceTimersByTime(500)
      expect(offers()).toHaveLength(0)

      mocks.showNotificationWindow.mockClear()
      picks = {}
      const second = newService()
      const offered = await second.getCurrentMeetingSelection('zoom')
      second.handleMeetingPicked({ key: offered.key, eventId: 'a' })
      second.stop()
      vi.advanceTimersByTime(1_000)
      expect(offers()).toHaveLength(0)
    })

    it('goes away when its recording stops and another starts between two polls', async () => {
      const service = newService()
      await pickAndStart(service, 'Review', 'b')
      expect(offers()).toHaveLength(1)
      mocks.hideNotificationWindow.mockClear()
      // The next poll already sees a different meeting recording.
      recordingEventId = 'a'
      await service.debugPollNow()
      expect(mocks.hideNotificationWindow).toHaveBeenCalledWith(
        'series-preference',
        'other_recording'
      )
    })

    it('drops a waiting pick when a different meeting starts recording', async () => {
      const service = newService()
      await pickInBanner(service, 'Review')
      isRecording = true
      recordingEventId = 'a'
      await service.debugPollNow()
      vi.advanceTimersByTime(500)
      // The meeting it waited for starts later: nothing is asked any more.
      recordingEventId = 'b'
      await service.debugPollNow()
      vi.advanceTimersByTime(500)
      expect(offers()).toHaveLength(0)
    })

    it('logs a busy window once, not on every retry', async () => {
      mocks.showNotificationWindow.mockReturnValue(false)
      const service = newService()
      await pickAndStart(service, 'Review', 'b')
      for (let i = 0; i < 4; i++) {
        await service.debugPollNow()
        vi.advanceTimersByTime(500)
      }
      const skipped = mocks.logAutodocEvent.mock.calls.filter(
        ([entry]) => entry?.message === 'Series pick question skipped'
      )
      expect(offers().length).toBeGreaterThan(1)
      expect(skipped).toHaveLength(1)
    })

    it('never takes the place of another banner that waits for an answer; it asks on a later poll', async () => {
      mocks.showNotificationWindow.mockReturnValue(false)
      const service = newService()
      await pickAndStart(service, 'Review', 'b')
      // The window refuses (it is busy): the pick stands and nothing else happens.
      expect(offers()).toHaveLength(1)
      expect(offers()[0].onlyWhenIdle).toBe(true)
      expect(mocks.setSeriesPick).not.toHaveBeenCalled()
      expect(sent('detection:auto-record')).toHaveLength(1)
      // The window is free again on a later poll while the recording still runs.
      mocks.showNotificationWindow.mockReturnValue(true)
      await service.debugPollNow()
      vi.advanceTimersByTime(500)
      expect(offers()).toHaveLength(2)
      // Asked once only.
      await service.debugPollNow()
      vi.advanceTimersByTime(500)
      expect(offers()).toHaveLength(2)
    })

    it('stops trying after the wait limit', async () => {
      mocks.showNotificationWindow.mockReturnValue(false)
      const service = newService()
      await pickAndStart(service, 'Review', 'b')
      expect(offers()).toHaveLength(1)
      vi.setSystemTime(Date.now() + 121_000)
      mocks.showNotificationWindow.mockReturnValue(true)
      await service.debugPollNow()
      vi.advanceTimersByTime(500)
      expect(offers()).toHaveLength(1)
    })

    it('never asks or saves when the window picker was cancelled after a banner pick', async () => {
      const service = newService()
      await pickInBanner(service, 'Review')
      // The select-window step ran and the user closed the picker: no recording ever starts.
      for (let i = 0; i < 6; i += 1) {
        vi.advanceTimersByTime(30_000)
        await service.debugPollNow()
      }
      expect(offers()).toHaveLength(0)
      expect(mocks.setSeriesPick).not.toHaveBeenCalled()
    })

    it('does not cancel a new wait because the earlier recording stopped (stale poll state)', async () => {
      const service = newService()
      await pickAndStart(service, 'Review', 'b')
      expect(offers()).toHaveLength(1)
      // That recording stops; before the next poll the user picks another meeting in the app.
      isRecording = false
      recordingEventId = null
      const offered = await service.getCurrentMeetingSelection('zoom')
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'a' })).toEqual({
        accepted: true
      })
      await service.debugPollNow()
      isRecording = true
      recordingEventId = 'a'
      await service.debugPollNow()
      vi.advanceTimersByTime(500)
      expect(offers()).toHaveLength(2)
      expect(offers()[1].title).toBe('Recording “Planning”')
    })

    it('a new pick always ends an older wait, even one that is not asked about', async () => {
      const service = newService()
      // A one-off meeting joins the tie: nothing to ask about it, but the wait for 'a' must go.
      events = [...tie(), makeEvent('c', -10 * MIN)]
      const offered = await service.getCurrentMeetingSelection('zoom')
      service.handleMeetingPicked({ key: offered.key, eventId: 'a' })
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'c' })).toEqual({
        accepted: true
      })
      isRecording = true
      recordingEventId = 'a'
      await service.debugPollNow()
      vi.advanceTimersByTime(1_000)
      expect(offers()).toHaveLength(0)
    })

    it("redraws in a new language, with the language's own quotation marks", async () => {
      const service = newService()
      await pickAndStart(service, 'Review', 'b')
      const { setMainUiLanguage } = await import('../ui-locale')
      try {
        setMainUiLanguage('de')
        expect(offers()[0].localize()).toMatchObject({
          title: '„Review“ wird aufgenommen',
          primaryActionLabel: 'Immer auswählen',
          secondaryActionLabel: 'Jedes Mal fragen'
        })
      } finally {
        setMainUiLanguage('en')
      }
    })
  })
})
