import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '../../../shared/types'
import { DetectionService, formatTimeRange } from '../detection'

const mocks = vi.hoisted(() => ({
  showNotificationWindow: vi.fn(),
  hideNotificationWindow: vi.fn(),
  getAllWindows: vi.fn(() => []),
  getSources: vi.fn(async () => []),
  logAutodocEvent: vi.fn(),
  logAutodocFailure: vi.fn(),
  isAutoRecordEnabled: vi.fn((_eventId: string, _recurringEventId?: string) => false),
  seriesPick: vi.fn((_event: { id: string }): 'preferred' | 'declined' | 'none' => 'none'),
  setSeriesPick: vi.fn(),
  republishLabels: vi.fn(),
  getActiveCaptureProcessIdsMac: vi.fn(async () => [] as string[]),
  getActiveCaptureProcessIdsWindows: vi.fn(async () => [] as string[]),
  focusMainWindow: vi.fn(() => true),
  getMainWindow: vi.fn((): { isFocused: () => boolean } => ({ isFocused: () => false })),
  execFile: vi.fn()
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
  isEventAutoRecordEnabled: (event: { id: string; recurringEventId: string | null }) =>
    mocks.isAutoRecordEnabled(event.id, event.recurringEventId ?? undefined),
  getEventSeriesPick: (event: { id: string }) => mocks.seriesPick(event),
  readSeriesPicks: () => ({}),
  getEventSeriesPickFrom: (_picks: unknown, event: { id: string }) => mocks.seriesPick(event),
  isSeriesEvent: (event: { recurringEventId: string | null }) => event.recurringEventId != null,
  setEventSeriesPick: mocks.setSeriesPick
}))
vi.mock('../calendar-label-refresh', () => ({
  republishCalendarLabels: mocks.republishLabels
}))
vi.mock('../autodoc-log', () => ({
  logAutodocEvent: mocks.logAutodocEvent,
  logAutodocFailure: mocks.logAutodocFailure
}))
vi.mock('../mac-meeting-detector', () => ({
  getActiveCaptureProcessIdsMac: mocks.getActiveCaptureProcessIdsMac
}))
vi.mock('../windows-meeting-detector', () => ({
  getActiveCaptureProcessIdsWindows: mocks.getActiveCaptureProcessIdsWindows
}))
vi.mock('../main-window', () => ({
  focusMainWindow: mocks.focusMainWindow,
  getMainWindow: mocks.getMainWindow
}))
vi.mock('child_process', () => ({ execFile: mocks.execFile }))

const MIN = 60_000

function makeEvent(
  id: string,
  startOffsetMs: number,
  extra: Partial<CalendarEvent> = {}
): CalendarEvent {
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
  }
}

describe('formatTimeRange', () => {
  const fmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

  it('shows times only, also across midnight', () => {
    const start = new Date(2026, 11, 1, 23, 30).getTime()
    const end = new Date(2026, 11, 2, 0, 30).getTime()
    const text = formatTimeRange(fmt, start, end)
    expect(text).toMatch(/11:30\sPM\s–\s12:30\sAM/)
    expect(text).not.toMatch(/\d{1,2}\/\d{1,2}|Dec/)
  })

  it('shortens a same-day range, and copes with bad input', () => {
    const start = new Date(2026, 11, 1, 14, 0).getTime()
    expect(formatTimeRange(fmt, start, start + 30 * 60_000)).toMatch(/2:00.*–.*2:30.*PM/)
    expect(formatTimeRange(fmt, start, NaN)).toMatch(/2:00/)
    expect(formatTimeRange(fmt, NaN, start)).toBe('')
    expect(formatTimeRange(fmt, 8.64e15 + 1, 8.64e15 + 2)).toBe('')
    expect(formatTimeRange(fmt, 8.64e15, 8.64e15 + 5)).toBeTypeOf('string')
  })
})

describe('DetectionService meeting choice', () => {
  const originalPlatform = process.platform
  const send = vi.fn()
  let isRecording = false
  let events: CalendarEvent[] = []

  const newService = (): DetectionService =>
    new DetectionService(
      { getState: () => ({ isRecording, recordingIntent: 'general' }) } as never,
      () => events
    )
  const shown = (): Array<Record<string, any>> =>
    mocks.showNotificationWindow.mock.calls.map((call) => call[0])
  const sent = (channel: string): Array<Record<string, any>> =>
    send.mock.calls.filter((call) => call[0] === channel).map((call) => call[1])
  const decisionReasons = (): string[] =>
    mocks.logAutodocEvent.mock.calls
      .map((call) => call[0])
      .filter((entry) => entry.message === 'Meeting detection decision')
      .map((entry) => entry.context.reason)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-26T14:00:00Z'))
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    for (const fn of [
      mocks.showNotificationWindow,
      mocks.hideNotificationWindow,
      mocks.logAutodocEvent,
      mocks.logAutodocFailure,
      mocks.focusMainWindow,
      send
    ]) {
      fn.mockReset()
    }
    mocks.getAllWindows.mockReturnValue([{ webContents: { send } }] as never)
    mocks.isAutoRecordEnabled.mockReset()
    mocks.isAutoRecordEnabled.mockReturnValue(false)
    mocks.seriesPick.mockReset()
    mocks.seriesPick.mockReturnValue('none')
    mocks.setSeriesPick.mockReset()
    mocks.republishLabels.mockReset()
    mocks.getActiveCaptureProcessIdsWindows.mockReset()
    mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue(['slack.exe'])
    isRecording = false
    events = []
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    vi.useRealTimers()
  })

  describe('chooser', () => {
    beforeEach(() => {
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
    })

    it('asks which meeting when two are in progress and nothing settles it, once per call', async () => {
      const service = newService()
      await service.debugPollNow()
      await service.debugPollNow()

      expect(shown()).toHaveLength(1)
      expect(shown()[0]).toMatchObject({
        kind: 'meeting-detection',
        suppressAppActivationWhileVisible: true,
        choices: {
          items: expect.any(Array),
          noneHint: 'Keep recording without a calendar meeting'
        }
      })
      expect(shown()[0].choices.items).toHaveLength(2)
      // Mouse-only like every banner: it never asks for key focus.
      expect(shown()[0].focusable).not.toBe(true)
      expect(sent('detection:auto-record')).toHaveLength(0)
      expect(decisionReasons()).toContain('meeting_choice_required')
    })

    it('builds rich banner items: title, time range, calendar and provider', async () => {
      events = [
        makeEvent('a', -20 * MIN, {
          title: 'Standup',
          calendarLabel: 'Work',
          calendarColor: '#336699'
        }),
        makeEvent('b', -15 * MIN, { title: 'Standup', provider: 'microsoft' })
      ]
      await newService().debugPollNow()
      const items = shown()[0].choices.items
      expect(items).toHaveLength(2)
      const a = items.find((item: { label: string }) => item.label === 'Work')
      expect(a).toMatchObject({
        title: 'Standup',
        color: '#336699',
        provider: 'google'
      })
      // Identical titles are kept as they are: the time range tells them apart.
      expect(items.map((item: { title: string }) => item.title)).toEqual(['Standup', 'Standup'])
      expect(a.time).toMatch(/\d.*[–-].*\d/)
      const b = items.find((item: { label: string }) => item.label === '')
      expect(b).toMatchObject({ color: null, provider: 'microsoft' })
      expect(a.time).not.toBe(b.time)
    })

    it('redraws the times and provider-name labels in a new language, but never a calendar title', async () => {
      events = [
        makeEvent('a', -20 * MIN, { title: 'Standup', calendarLabel: 'Work' }),
        makeEvent('b', -15 * MIN, { title: 'Standup', calendarLabel: 'Google Calendar' }),
        makeEvent('c', -10 * MIN, {
          title: '',
          provider: 'macos-calendar',
          calendarLabel: 'macOS Calendar'
        })
      ]
      await newService().debugPollNow()
      const banner = shown()[0]
      const before = banner.choices.items
      const { setMainUiLanguage } = await import('../ui-locale')
      const { translate } = await import('../../../shared/i18n')
      try {
        setMainUiLanguage('de')
        const after = banner.localize().items
        expect(after).toHaveLength(3)
        // Same order as before: a calendar's own title stays; a provider name is the German one.
        const expected: Record<string, string> = {
          Work: 'Work',
          'Google Calendar': translate('de', 'upcoming.googleCalendar'),
          'macOS Calendar': translate('de', 'calendar.providerMacos')
        }
        before.forEach((item: { label: string; title: string }, index: number) => {
          expect(after[index].label).toBe(expected[item.label])
          if (item.title !== item.title.match(/\d.*/)?.[0])
            expect(after[index].title).toBe(item.title)
        })
        const untitled = after.find(
          (item: { provider: string }) => item.provider === 'macos-calendar'
        )
        expect(untitled.title).toBe(untitled.time)
      } finally {
        setMainUiLanguage('en')
      }
    })

    it('starts the recording for the meeting the user picks, marked as picked', async () => {
      const service = newService()
      await service.debugPollNow()
      const banner = shown()[0]
      const index = banner.choices.items.findIndex((item: { title: string }) =>
        item.title.includes('b')
      )
      banner.onChoice(index)

      expect(mocks.focusMainWindow).toHaveBeenCalledOnce()
      expect(sent('detection:auto-record')).toEqual([
        expect.objectContaining({
          eventId: 'b',
          hasCalendarEvent: true,
          calendarLink: 'event',
          eventChoice: 'user_picked',
          providerId: 'slack'
        })
      ])
      // The answer is not asked for again.
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
    })

    it('records with no meeting for "None of these", and does not ask again', async () => {
      const service = newService()
      await service.debugPollNow()
      shown()[0].onChoice(null)

      expect(sent('detection:auto-record')).toEqual([
        expect.objectContaining({
          eventId: null,
          hasCalendarEvent: false,
          calendarLink: 'none',
          eventChoice: 'user_picked'
        })
      ])
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
    })

    it('keeps a dismissed chooser dismissed for the call, including a subset of its meetings', async () => {
      const service = newService()
      await service.debugPollNow()
      shown()[0].onDismiss()

      // The earlier meeting ends; only b is left, and b was among those dismissed.
      await service.debugPollNow(12 * MIN)
      expect(decisionReasons()).toContain('already_dismissed_for_call')
      expect(shown()).toHaveLength(1)
      expect(sent('detection:auto-record')).toHaveLength(0)
    })

    it('asks again when a new meeting joins a dismissed set, and for a new call', async () => {
      const service = newService()
      await service.debugPollNow()
      shown()[0].onDismiss()

      events = [...events, makeEvent('c', -10 * MIN)]
      await service.debugPollNow()
      expect(shown()).toHaveLength(2)
      shown()[1].onDismiss()

      // The call ends and a new one starts.
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      await service.debugPollNow()
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue(['slack.exe'])
      await service.debugPollNow()
      expect(shown()).toHaveLength(3)
    })

    it('hides a chooser that no longer matches and prompts for the meeting that is left', async () => {
      const service = newService()
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)

      // a ends after 30 minutes from its start; b is the only one left.
      await service.debugPollNow(10 * MIN + 1)
      expect(mocks.hideNotificationWindow).toHaveBeenCalledWith(
        'meeting-detection',
        'meeting_choice_stale'
      )
      expect(shown()).toHaveLength(2)
      expect(shown()[1].title).toBe('Synthetic b')
      expect(shown()[1].choices).toBeUndefined()
    })

    it('hides the chooser when every meeting has ended', async () => {
      const service = newService()
      await service.debugPollNow()
      await service.debugPollNow(40 * MIN)
      expect(mocks.hideNotificationWindow).toHaveBeenCalledWith(
        'meeting-detection',
        'meeting_choice_stale'
      )
    })

    it('does not let an ambiguous tie hold back an auto-record meeting', async () => {
      mocks.isAutoRecordEnabled.mockImplementation((id: string) => id === 'b')
      const service = newService()
      await service.debugPollNow()
      expect(shown()).toHaveLength(0)
      expect(sent('detection:auto-record')).toEqual([
        expect.objectContaining({ eventId: 'b', eventChoice: 'auto_record', calendarLink: 'event' })
      ])
    })

    it('does not hold back auto-record because the chooser for those meetings was dismissed', async () => {
      const service = newService()
      await service.debugPollNow()
      shown()[0].onDismiss()
      mocks.isAutoRecordEnabled.mockImplementation((id: string) => id === 'b')
      await service.debugPollNow()
      expect(sent('detection:auto-record')).toEqual([
        expect.objectContaining({ eventId: 'b', eventChoice: 'auto_record' })
      ])
    })

    it('shows at most three meetings and logs counts, never titles', async () => {
      events = ['a', 'b', 'c', 'd', 'e'].map((id, index) => makeEvent(id, -(20 - index) * MIN))
      const service = newService()
      await service.debugPollNow()
      expect(shown()[0].choices.items).toHaveLength(3)
      expect(mocks.logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Meeting detection decision',
          context: expect.objectContaining({
            reason: 'meeting_choice_required',
            candidateCount: 5,
            shownCount: 3
          })
        })
      )
      const logged = JSON.stringify(mocks.logAutodocEvent.mock.calls)
      expect(logged).not.toContain('Synthetic')
    })
  })

  describe('manual stop suppression', () => {
    it('does not prompt again for the same meetings, nor for a subset of them', async () => {
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
      isRecording = true
      const service = newService()
      await service.debugPollNow()
      isRecording = false
      await service.debugPollNow()
      expect(shown()).toHaveLength(0)
      expect(decisionReasons()).toContain('suppressed_after_manual_stop')

      // One of the two ends; the call is the same, so it stays quiet.
      await service.debugPollNow(12 * MIN)
      expect(shown()).toHaveLength(0)
    })

    it('prompts again for the same meetings once the call ends and a new one starts', async () => {
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
      isRecording = true
      const service = newService()
      await service.debugPollNow()
      isRecording = false
      await service.debugPollNow()
      expect(shown()).toHaveLength(0)
      expect(decisionReasons()).toContain('suppressed_after_manual_stop')

      // Left the call, then joined again: a new call, so the chooser is offered again.
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      await service.debugPollNow()
      expect(shown()).toHaveLength(0)
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue(['slack.exe'])
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
      expect(shown()[0].choices.items).toHaveLength(2)
    })

    it('prompts again when the call ended before the recording was stopped', async () => {
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
      isRecording = true
      const service = newService()
      await service.debugPollNow()
      // Left the call while still recording, then stopped by hand.
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      isRecording = false
      await service.debugPollNow()
      expect(shown()).toHaveLength(0)
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue(['slack.exe'])
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
    })

    it('prompts again for a single meeting after leaving and rejoining its call', async () => {
      events = [makeEvent('a', -20 * MIN)]
      isRecording = true
      const service = newService()
      await service.debugPollNow()
      isRecording = false
      await service.debugPollNow()
      expect(shown()).toHaveLength(0)

      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      await service.debugPollNow()
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue(['slack.exe'])
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
    })

    it('prompts again once a different meeting is in progress during the same call', async () => {
      events = [makeEvent('a', -20 * MIN)]
      isRecording = true
      const service = newService()
      await service.debugPollNow()
      isRecording = false
      await service.debugPollNow()
      expect(shown()).toHaveLength(0)

      events = [...events, makeEvent('z', -1 * MIN)]
      await service.debugPollNow()
      expect(shown().length + sent('detection:auto-record').length).toBeGreaterThan(0)
    })
  })

  describe('joining a back-to-back meeting early', () => {
    // 10:55: A (10:00-11:00) is in progress, S (11:00-12:00) is next. The call starts now.
    const backToBack = (): void => {
      events = [
        makeEvent('A', -55 * MIN, { endTime: Date.now() + 5 * MIN }),
        makeEvent('S', 5 * MIN, { title: 'Synthetic S' })
      ]
    }

    it('still auto-records S at 11:00 when the 10:55 prompt already named S', async () => {
      backToBack()
      mocks.isAutoRecordEnabled.mockImplementation((id: string) => id === 'S')
      const service = newService()
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
      expect(shown()[0].title).toBe('Synthetic S')
      expect(sent('detection:auto-record')).toHaveLength(0)

      await service.debugPollNow(6 * MIN)
      expect(sent('detection:auto-record')).toEqual([
        expect.objectContaining({ eventId: 'S', eventChoice: 'auto_record', calendarLink: 'event' })
      ])
    })

    it('does not prompt again at 11:00 for a meeting the 10:55 prompt already named', async () => {
      backToBack()
      const service = newService()
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
      expect(shown()[0].title).toBe('Synthetic S')

      await service.debugPollNow(6 * MIN)
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
      expect(sent('detection:auto-record')).toHaveLength(0)
      expect(decisionReasons()).toContain('already_prompted_for_event')
    })

    it('auto-records S at 11:00 after the user dismissed the 10:55 prompt', async () => {
      backToBack()
      mocks.isAutoRecordEnabled.mockImplementation((id: string) => id === 'S')
      const service = newService()
      await service.debugPollNow()
      shown()[0].onDismiss('user')
      await service.debugPollNow(6 * MIN)
      expect(sent('detection:auto-record')).toEqual([expect.objectContaining({ eventId: 'S' })])
    })

    it('auto-records S only once', async () => {
      backToBack()
      mocks.isAutoRecordEnabled.mockImplementation((id: string) => id === 'S')
      const service = newService()
      await service.debugPollNow()
      await service.debugPollNow(6 * MIN)
      await service.debugPollNow()
      expect(sent('detection:auto-record')).toHaveLength(1)
    })
  })

  describe('a chosen meeting that is no longer offerable', () => {
    it('is not recorded when the chooser is answered after the meeting ended', async () => {
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
      const service = newService()
      await service.debugPollNow()
      const banner = shown()[0]
      const index = banner.choices.items.findIndex((item: { title: string }) =>
        item.title.includes('a')
      )
      // a ended 10 minutes from now; the click arrives late.
      vi.advanceTimersByTime(11 * MIN)
      banner.onChoice(index)
      expect(sent('detection:auto-record')).toHaveLength(0)
    })

    it('is not recorded when the meeting was cancelled or declined meanwhile', async () => {
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
      const service = newService()
      await service.debugPollNow()
      const banner = shown()[0]
      const index = banner.choices.items.findIndex((item: { title: string }) =>
        item.title.includes('b')
      )
      events = [events[0], { ...events[1], isCancelled: true }]
      banner.onChoice(index)
      expect(sent('detection:auto-record')).toHaveLength(0)
    })

    it('is recorded with the current copy of the meeting while it is still offerable', async () => {
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
      const service = newService()
      await service.debugPollNow()
      const banner = shown()[0]
      const index = banner.choices.items.findIndex((item: { title: string }) =>
        item.title.includes('b')
      )
      banner.onChoice(index)
      expect(sent('detection:auto-record')).toEqual([expect.objectContaining({ eventId: 'b' })])
    })
  })

  describe('call state ends with the call', () => {
    it('forgets a pick once the recording it started has ended, with or without a native signal', async () => {
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
      const service = newService()
      const offered = await service.getCurrentMeetingSelection('zoom')
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'a' })).toEqual({
        accepted: true
      })
      await expect(service.getCurrentMeetingSelection('zoom')).resolves.toMatchObject({
        kind: 'chosen',
        eventId: 'a'
      })

      isRecording = true
      await service.debugPollNow()
      isRecording = false
      await service.debugPollNow()
      await expect(service.getCurrentMeetingSelection('zoom')).resolves.toMatchObject({
        kind: 'ambiguous'
      })
    })

    it('forgets what was offered when a native call ends', async () => {
      events = [makeEvent('x', 4 * MIN), makeEvent('y', 5 * MIN)]
      const service = newService()
      await service.debugPollNow()
      const offered = await service.getCurrentMeetingSelection()
      expect(offered.kind).toBe('ambiguous')
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      await service.debugPollNow()
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'y' })).toEqual({
        accepted: false
      })
    })
  })

  describe('offers outlive the upcoming-meeting polls', () => {
    it('still accepts a pick one poll after two meetings starting in 4 minutes were offered', async () => {
      events = [makeEvent('x', 4 * MIN), makeEvent('y', 4 * MIN)]
      const service = newService()
      await service.debugPollNow()
      const offered = await service.getCurrentMeetingSelection()
      expect(offered.kind).toBe('ambiguous')
      // The upcoming-meeting branch runs on every poll and resets the provider state.
      await service.debugPollNow()
      await service.debugPollNow()
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'y' })).toEqual({
        accepted: true
      })
    })

    it('forgets the offer when the native call ends after polls in the upcoming branch', async () => {
      events = [makeEvent('x', 4 * MIN), makeEvent('y', 4 * MIN)]
      const service = newService()
      await service.debugPollNow()
      const offered = await service.getCurrentMeetingSelection()
      await service.debugPollNow()
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      await service.debugPollNow()
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'x' })).toEqual({
        accepted: false
      })
    })

    it('forgets the offer when a different call starts', async () => {
      events = [makeEvent('x', 4 * MIN), makeEvent('y', 4 * MIN)]
      const service = newService()
      await service.debugPollNow()
      const offered = await service.getCurrentMeetingSelection()
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue(['teams.exe'])
      await service.debugPollNow()
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'x' })).toEqual({
        accepted: false
      })
    })

    it('forgets the offer when the recording it was for has ended', async () => {
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      events = [makeEvent('x', 4 * MIN), makeEvent('y', 4 * MIN)]
      const service = newService()
      const offered = await service.getCurrentMeetingSelection('zoom')
      expect(offered.kind).toBe('ambiguous')
      isRecording = true
      await service.debugPollNow()
      isRecording = false
      await service.debugPollNow()
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'x' })).toEqual({
        accepted: false
      })
    })
  })

  describe('logs', () => {
    it('never contain event ids, recurring ids, titles or links', async () => {
      const secretEvents = [
        makeEvent('SECRET-ID-A', -20 * MIN, {
          recurringEventId: 'SECRET-SERIES',
          title: 'Secret title A'
        }),
        makeEvent('SECRET-ID-B', -15 * MIN, { recurringEventId: 'SECRET-SERIES-B' })
      ]
      events = secretEvents
      const service = newService()
      await service.debugPollNow()
      expect(shown()[0].choices).toBeDefined()
      shown()[0].onChoice(0)
      // Auto-record, a start prompt, an upcoming meeting and a source-selection banner.
      events = [
        {
          ...secretEvents[0],
          autoRecord: 'once',
          meetingUrl: 'https://zoom.us/j/999999999'
        }
      ]
      mocks.isAutoRecordEnabled.mockReturnValue(true)
      const other = newService()
      await other.debugPollNow()
      other.showSourceSelectionPrompt(1)
      events = [makeEvent('SECRET-SOON', 5 * MIN)]
      mocks.isAutoRecordEnabled.mockReturnValue(false)
      const soon = newService()
      await soon.debugPollNow()

      const logged = JSON.stringify(mocks.logAutodocEvent.mock.calls)
      expect(logged.length).toBeGreaterThan(100)
      for (const secret of ['SECRET', 'zoom.us/j', 'Secret title']) {
        expect(logged).not.toContain(secret)
      }
    })
  })

  describe('prompt mode and naming mode', () => {
    it('keeps the silent branch for a meeting that has not started', async () => {
      events = [makeEvent('soon', 5 * MIN)]
      const service = newService()
      await service.debugPollNow()
      expect(shown()).toHaveLength(0)
      expect(sent('detection:auto-record')).toHaveLength(0)
      expect(decisionReasons()).toContain('upcoming_event_within_10_min')
    })

    it('names the recording after the next meeting at an auto-record boundary, keeping auto-record timing', async () => {
      // The auto-record meeting is about to end, the next one starts, and the call began just before it.
      events = [
        makeEvent('first', -25 * MIN, { endTime: Date.now() + 3 * MIN }),
        makeEvent('second', 2 * MIN)
      ]
      mocks.isAutoRecordEnabled.mockImplementation((id: string) => id === 'first')
      const service = newService()
      await service.debugPollNow()

      // The auto-record decision still comes from the meeting in progress; no prompt appears.
      expect(shown()).toHaveLength(0)
      const naming = await service.getCurrentMeetingSelection()
      expect(naming).toMatchObject({ kind: 'chosen', eventId: 'second' })
      expect(sent('detection:auto-record')).toEqual([
        expect.objectContaining({
          eventId: 'second',
          eventChoice: 'evidence',
          calendarLink: 'event'
        })
      ])
    })

    it('uses the call-ad-hoc payload when no meeting is in progress', async () => {
      const service = newService()
      await service.debugPollNow()
      shown()[0].onPrimaryAction()
      expect(sent('detection:auto-record')).toEqual([
        expect.objectContaining({ eventId: null, calendarLink: 'unknown', eventChoice: null })
      ])
    })

    it('tells the renderer an event only held by declined meetings means none', async () => {
      events = [makeEvent('declined', -5 * MIN, { selfResponse: 'declined' })]
      const service = newService()
      await service.debugPollNow()
      shown()[0].onPrimaryAction()
      expect(sent('detection:auto-record')[0]).toMatchObject({ calendarLink: 'none' })
    })

    it('does not decide a recording from an ad hoc call with only an all-day event', async () => {
      events = [makeEvent('home', -60 * MIN, { isAllDay: true, endTime: Date.now() + 600 * MIN })]
      const service = newService()
      await service.debugPollNow()
      shown()[0].onPrimaryAction()
      expect(sent('detection:auto-record')[0]).toMatchObject({ calendarLink: 'unknown' })
    })
  })

  describe('getCurrentMeetingSelection', () => {
    it('answers chosen for a single meeting in progress', async () => {
      events = [makeEvent('a', -5 * MIN)]
      const service = newService()
      await expect(service.getCurrentMeetingSelection()).resolves.toEqual({
        kind: 'chosen',
        key: 'event:a',
        eventId: 'a',
        candidates: [],
        calendarLink: 'event',
        needsWindowHint: false
      })
    })

    it('maps only_all_day_events to unknown and declined-only to none', async () => {
      events = [makeEvent('home', -60 * MIN, { isAllDay: true, endTime: Date.now() + 600 * MIN })]
      const service = newService()
      await expect(service.getCurrentMeetingSelection()).resolves.toMatchObject({
        kind: 'none',
        calendarLink: 'unknown'
      })
      events = [makeEvent('x', -5 * MIN, { selfResponse: 'declined' })]
      await expect(service.getCurrentMeetingSelection()).resolves.toMatchObject({
        kind: 'none',
        calendarLink: 'none'
      })
    })

    it('counts a meeting that starts within 10 minutes of when the call began, not of when it is asked', async () => {
      events = [makeEvent('soon', 8 * MIN)]
      const near = newService()
      await near.debugPollNow()
      await expect(near.getCurrentMeetingSelection()).resolves.toMatchObject({
        kind: 'chosen',
        eventId: 'soon'
      })

      // The call began 15 minutes before the meeting: too early to belong to it, and still so
      // 6 minutes later, when the meeting is 9 minutes away.
      events = [makeEvent('later', 15 * MIN)]
      const far = newService()
      await far.debugPollNow()
      await expect(far.getCurrentMeetingSelection()).resolves.toMatchObject({ kind: 'none' })
      vi.advanceTimersByTime(6 * MIN)
      await expect(far.getCurrentMeetingSelection()).resolves.toMatchObject({ kind: 'none' })
    })

    it('reads the provider again when its last reading is stale', async () => {
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
      const service = newService()
      await service.debugPollNow()
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      // A fresh reading is trusted without asking the system again.
      await expect(service.getCurrentMeetingSelection()).resolves.toMatchObject({
        needsWindowHint: false
      })
      vi.advanceTimersByTime(60_000)
      await expect(service.getCurrentMeetingSelection()).resolves.toMatchObject({
        needsWindowHint: true
      })
    })

    it('enriches candidates with the calendar label and colour main stamped', async () => {
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      events = [
        makeEvent('a', -20 * MIN, { calendarLabel: 'Work', calendarColor: '#336699' }),
        makeEvent('b', -15 * MIN)
      ]
      const answer = await newService().getCurrentMeetingSelection()
      const byId = (id: string) => answer.candidates.find((c) => c.id === id)
      expect(byId('a')).toMatchObject({ calendarLabel: 'Work', calendarColor: '#336699' })
      expect(byId('b')).not.toHaveProperty('calendarLabel')
    })

    it('returns up to three candidates for a tie and asks for a window hint when none is known', async () => {
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      events = ['a', 'b', 'c', 'd'].map((id, index) => makeEvent(id, -(20 - index) * MIN))
      const service = newService()
      const answer = await service.getCurrentMeetingSelection()
      expect(answer).toMatchObject({
        kind: 'ambiguous',
        calendarLink: 'ask',
        needsWindowHint: true,
        eventId: null
      })
      expect(answer.candidates).toHaveLength(3)
      expect(answer.candidates[0]).toEqual({
        id: expect.any(String),
        title: expect.any(String),
        startTime: expect.any(Number),
        endTime: expect.any(Number),
        meetingUrl: null,
        provider: 'google'
      })
      const withHint = await service.getCurrentMeetingSelection('zoom')
      expect(withHint.needsWindowHint).toBe(false)
    })

    it('uses the window hint as app evidence when main sees no native app', async () => {
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      events = [
        makeEvent('meet', -10 * MIN, { meetingUrl: 'https://meet.google.com/aaa-bbbb-ccc' }),
        makeEvent('zoom', -10 * MIN, { meetingUrl: 'https://zoom.us/j/123456789' })
      ]
      const service = newService()
      await expect(service.getCurrentMeetingSelection('zoom')).resolves.toMatchObject({
        kind: 'chosen',
        eventId: 'zoom'
      })
    })

    it('answers a repeated ask with the pick the user already made', async () => {
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
      const service = newService()
      const first = await service.getCurrentMeetingSelection('zoom')
      expect(first.kind).toBe('ambiguous')
      expect(service.handleMeetingPicked({ key: first.key, eventId: 'a' })).toEqual({
        accepted: true
      })
      await expect(service.getCurrentMeetingSelection('zoom')).resolves.toMatchObject({
        kind: 'chosen',
        eventId: 'a'
      })
    })
  })

  describe('handleMeetingPicked', () => {
    beforeEach(() => {
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN)]
    })

    it('rejects malformed or unoffered picks without touching the banner', async () => {
      const service = newService()
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
      const bad: unknown[] = [
        null,
        'x',
        {},
        { key: 5, eventId: 'a' },
        { key: '', eventId: 'a' },
        { key: 'ambiguous:a,b', eventId: 7 },
        { key: 'ambiguous:a,b', eventId: '' },
        { key: 'ambiguous:a,b', eventId: 'not-offered' },
        { key: 'never-offered', eventId: null }
      ]
      for (const request of bad) {
        expect(service.handleMeetingPicked(request)).toEqual({ accepted: false })
      }
      expect(mocks.hideNotificationWindow).not.toHaveBeenCalledWith(
        'meeting-detection',
        'meeting_picked'
      )
    })

    it('accepts a meeting main offered, rejects one it did not, and then does not prompt again', async () => {
      const service = newService()
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
      const offered = await service.getCurrentMeetingSelection('zoom')
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'not-offered' })).toEqual({
        accepted: false
      })
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'a' })).toEqual({
        accepted: true
      })
      // The chooser on screen was answered in the app: it is not shown again for this call.
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
      expect(sent('detection:auto-record')).toHaveLength(0)
    })

    it('counts a pick for the prompt that is already on screen, even when the renderer saw a different tie', async () => {
      // Two meetings are in progress and a third starts soon: the chooser on screen asks about
      // the first two, while the manual Record also sees the third.
      events = [makeEvent('a', -20 * MIN), makeEvent('b', -15 * MIN), makeEvent('c', 5 * MIN)]
      const service = newService()
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
      const offered = await service.getCurrentMeetingSelection()
      expect(offered.kind).toBe('ambiguous')
      expect(offered.key).not.toBe('ambiguous:a,b')
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'c' })).toEqual({
        accepted: true
      })
      await service.debugPollNow()
      expect(shown()).toHaveLength(1)
    })

    it('accepts a meeting that only naming mode offered', async () => {
      mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue([])
      events = [makeEvent('x', 4 * MIN), makeEvent('y', 5 * MIN)]
      const service = newService()
      const offered = await service.getCurrentMeetingSelection('zoom')
      expect(offered.kind).toBe('ambiguous')
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'y' })).toEqual({
        accepted: true
      })
    })

    it('accepts "none of these" for an offered key', async () => {
      const service = newService()
      const offered = await service.getCurrentMeetingSelection('zoom')
      expect(service.handleMeetingPicked({ key: offered.key, eventId: null })).toEqual({
        accepted: true
      })
      await expect(service.getCurrentMeetingSelection('zoom')).resolves.toMatchObject({
        kind: 'none',
        calendarLink: 'none'
      })
    })

    it('hides the chooser banner on screen once the pick is accepted', async () => {
      const service = newService()
      await service.debugPollNow()
      const offered = await service.getCurrentMeetingSelection('zoom')
      mocks.hideNotificationWindow.mockClear()
      service.handleMeetingPicked({ key: offered.key, eventId: 'a' })
      expect(mocks.hideNotificationWindow).toHaveBeenCalledWith(
        'meeting-detection',
        'meeting_picked'
      )
    })

    it('hides nothing when no chooser is on screen, so a start or select-window prompt stays', async () => {
      const service = newService()
      await service.debugPollNow()
      // The chooser is closed (dismissed); whatever banner is up now is not the chooser.
      shown()[0].onDismiss()
      const offered = await service.getCurrentMeetingSelection('zoom')
      mocks.hideNotificationWindow.mockClear()
      expect(service.handleMeetingPicked({ key: offered.key, eventId: 'a' })).toEqual({
        accepted: true
      })
      expect(mocks.hideNotificationWindow).not.toHaveBeenCalled()
    })
  })
})
