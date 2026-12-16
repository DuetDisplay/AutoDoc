import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '../../../shared/types'
import { DetectionService } from '../detection'
import { learnAutoRecordSeries, setAutoRecord } from '../auto-record-store'

// The real auto-record store runs here; only what it saves to is replaced.
const mocks = vi.hoisted(() => ({
  saved: new Map<string, unknown>(),
  showNotificationWindow: vi.fn(),
  hideNotificationWindow: vi.fn(),
  getAllWindows: vi.fn(() => []),
  getActiveCaptureProcessIdsWindows: vi.fn(async () => [] as string[])
}))

vi.mock('electron-store', () => ({
  default: class {
    get(key: string, fallback: unknown) {
      return mocks.saved.get(key) ?? fallback
    }
    set(key: string, value: unknown) {
      mocks.saved.set(key, value)
    }
  }
}))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: mocks.getAllWindows },
  desktopCapturer: { getSources: vi.fn(async () => []) }
}))
vi.mock('../../notification-window', () => ({
  showNotificationWindow: mocks.showNotificationWindow,
  hideNotificationWindow: mocks.hideNotificationWindow
}))
vi.mock('../autodoc-log', () => ({ logAutodocEvent: vi.fn(), logAutodocFailure: vi.fn() }))
vi.mock('../mac-meeting-detector', () => ({ getActiveCaptureProcessIdsMac: vi.fn(async () => []) }))
vi.mock('../windows-meeting-detector', () => ({
  getActiveCaptureProcessIdsWindows: mocks.getActiveCaptureProcessIdsWindows
}))
vi.mock('../main-window', () => ({
  focusMainWindow: vi.fn(() => true),
  getMainWindow: vi.fn(() => ({
    isFocused: () => false,
    isVisible: () => true,
    isMinimized: () => false
  }))
}))
vi.mock('child_process', () => ({
  execFile: vi.fn((_file, _args, _options, callback) => callback(null, '', ''))
}))

function liveEvent(extra: Partial<CalendarEvent>): CalendarEvent {
  const startTime = Date.now() - 60_000
  return {
    id: 'google_g2',
    externalId: 'g2',
    accountId: 'acct',
    provider: 'google',
    recurringEventId: 'google-series',
    title: 'Synthetic weekly',
    startTime,
    endTime: startTime + 30 * 60_000,
    attendees: [],
    meetingUrl: 'https://meet.google.com/abc-defg-hij',
    autoRecord: 'off',
    syncedAt: Date.now(),
    ...extra
  }
}

describe('DetectionService auto-record of a series seen through several sources', () => {
  const originalPlatform = process.platform
  const send = vi.fn()

  async function autoRecorded(events: CalendarEvent[]): Promise<boolean> {
    const service = new DetectionService(
      { getState: () => ({ isRecording: false }) } as never,
      () => events
    )
    await (service as unknown as { poll(): Promise<void> }).poll()
    return send.mock.calls.some(([channel]) => channel === 'detection:auto-record')
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-26T14:00:00Z'))
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    mocks.saved.clear()
    send.mockReset()
    mocks.showNotificationWindow.mockReset()
    mocks.getAllWindows.mockReturnValue([{ webContents: { send } }] as never)
    mocks.getActiveCaptureProcessIdsWindows.mockResolvedValue(['teams.exe'])
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    vi.useRealTimers()
  })

  it('does not record an event with nothing saved for it', async () => {
    expect(await autoRecorded([liveEvent({})])).toBe(false)
  })

  it('records the survivor of a merge when the series was chosen under the removed copy', async () => {
    setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
    const survivor = liveEvent({
      mergedFrom: [{ id: 'macos-calendar_m1', recurringEventId: 'mac-series' }]
    })

    expect(await autoRecorded([survivor])).toBe(true)
  })

  it('records a Google-only occurrence of a series chosen on a macOS copy, matched by UID', async () => {
    setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
    const survivor = liveEvent({
      iCalUid: 'U-1@example.test',
      mergedFrom: [
        { id: 'macos-calendar_m1', recurringEventId: 'mac-series', iCalUid: 'u-1@example.test' }
      ]
    })
    learnAutoRecordSeries([survivor])

    const later = liveEvent({ id: 'google_g3', iCalUid: ' u-1@EXAMPLE.test ' })

    expect(await autoRecorded([later])).toBe(true)
  })

  it('does not record a one-off event that only shares the UID', async () => {
    setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
    const survivor = liveEvent({
      iCalUid: 'u-1@example.test',
      mergedFrom: [
        { id: 'macos-calendar_m1', recurringEventId: 'mac-series', iCalUid: 'U-1@example.test' }
      ]
    })
    learnAutoRecordSeries([survivor])

    expect(
      await autoRecorded([liveEvent({ recurringEventId: null, iCalUid: 'u-1@example.test' })])
    ).toBe(false)
  })
})
