import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: { handle: vi.fn() }
}))

const getWindowsMeetingLanguageAvailability = vi.fn()
const ensureWindowsMultilingualEngineReady = vi.fn()

vi.mock('../../services/windows-multilingual-readiness', () => ({
  getWindowsMeetingLanguageAvailability: (...args: unknown[]) =>
    getWindowsMeetingLanguageAvailability(...args),
  ensureWindowsMultilingualEngineReady: (...args: unknown[]) =>
    ensureWindowsMultilingualEngineReady(...args)
}))

vi.mock('../../services/e2e-fixtures', () => ({
  getE2EWhisperStatus: vi.fn(),
  retryE2EWhisperSetup: vi.fn()
}))

import { ipcMain } from 'electron'
import { registerWhisperIpc } from '../whisper-ipc'
import { bindMeetingLanguagePreferenceStore } from '../../services/meeting-language-availability'

function handler(channel: string) {
  const registration = vi
    .mocked(ipcMain.handle)
    .mock.calls.findLast(([registered]) => registered === channel)
  if (!registration) throw new Error(`Expected ${channel} to be registered`)
  return registration[1] as (...args: unknown[]) => unknown
}

describe('whisper Windows multilingual IPC', () => {
  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockClear()
    getWindowsMeetingLanguageAvailability.mockReset()
    ensureWindowsMultilingualEngineReady.mockReset()
    bindMeetingLanguagePreferenceStore(null)
    registerWhisperIpc(
      { startSetup: vi.fn() } as never,
      () => ({ phase: 'ready', percent: 100 })
    )
  })

  it('marks only language-picker setup requests as coming from a picker', async () => {
    const retryTranscriptionSetup = vi.fn().mockResolvedValue(undefined)
    registerWhisperIpc(
      { startSetup: vi.fn() } as never,
      () => ({ phase: 'ready', percent: 100 }),
      retryTranscriptionSetup
    )
    await handler('whisper:prepare-meeting-language')({}, 'en')
    expect(retryTranscriptionSetup).toHaveBeenLastCalledWith('en', { fromLanguagePicker: true })
    await handler('whisper:retry-setup')({})
    expect(retryTranscriptionSetup).toHaveBeenLastCalledWith()
  })

  it('registers availability and ensure handlers', () => {
    expect(handler('whisper:get-windows-meeting-language-availability')).toEqual(
      expect.any(Function)
    )
    expect(handler('whisper:ensure-windows-multilingual-engine')).toEqual(expect.any(Function))
  })

  it('returns Windows availability on win32', async () => {
    if (process.platform !== 'win32') return
    getWindowsMeetingLanguageAvailability.mockResolvedValue({
      availability: 'slower',
      reason: null,
      engineId: 'whisper-turbo-cpu',
      firstUseDownloadBytes: 0
    })

    await expect(handler('whisper:get-windows-meeting-language-availability')({}, 'es')).resolves.toEqual(
      {
        availability: 'slower',
        reason: null,
        engineId: 'whisper-turbo-cpu',
        firstUseDownloadBytes: 0
      }
    )
    expect(getWindowsMeetingLanguageAvailability).toHaveBeenCalledWith('es')
  })

  it('returns a trimmed ready result on win32', async () => {
    if (process.platform !== 'win32') return
    ensureWindowsMultilingualEngineReady.mockResolvedValue({
      engineId: 'canary-cpu',
      availability: 'slower',
      reason: null,
      fallbackFrom: 'canary-cuda',
      fallbackReason: 'canary-cuda self-test failed',
      pythonPath: '/hidden',
      processEnv: { SECRET: '1' }
    })

    await expect(handler('whisper:ensure-windows-multilingual-engine')({}, 'de')).resolves.toEqual({
      engineId: 'canary-cpu',
      availability: 'slower',
      reason: null,
      reasonCode: null,
      fallbackFrom: 'canary-cuda',
      fallbackReason: 'canary-cuda self-test failed'
    })
    expect(ensureWindowsMultilingualEngineReady).toHaveBeenCalledWith('de')
  })

  it('restores the previous saved language when ensure returns locked', async () => {
    if (process.platform !== 'win32') return
    let current: 'en' | 'de' = 'de'
    bindMeetingLanguagePreferenceStore({
      getMeetingLanguage: () => current,
      restorePreviousMeetingLanguageIfCurrent(locked) {
        if (current !== locked) return current
        current = 'en'
        return current
      }
    })
    ensureWindowsMultilingualEngineReady.mockResolvedValue({
      engineId: null,
      availability: 'locked',
      reason: 'German needs a supported graphics card on this PC.',
      reasonCode: 'needs-supported-graphics-card'
    })

    await expect(handler('whisper:ensure-windows-multilingual-engine')({}, 'de')).resolves.toEqual({
      engineId: null,
      availability: 'locked',
      reason: 'German needs a supported graphics card on this PC.',
      reasonCode: 'needs-supported-graphics-card',
      fallbackFrom: undefined,
      fallbackReason: undefined
    })
    expect(current).toBe('en')
    bindMeetingLanguagePreferenceStore(null)
  })

  it('does not restore when ensure throws a download error', async () => {
    if (process.platform !== 'win32') return
    let current: 'en' | 'de' = 'de'
    bindMeetingLanguagePreferenceStore({
      getMeetingLanguage: () => current,
      restorePreviousMeetingLanguageIfCurrent(locked) {
        if (current !== locked) return current
        current = 'en'
        return current
      }
    })
    ensureWindowsMultilingualEngineReady.mockRejectedValue(new Error('Failed to download the speech model.'))
    getWindowsMeetingLanguageAvailability.mockResolvedValue({
      availability: 'available',
      reason: null,
      engineId: 'whisper-turbo-cuda',
      firstUseDownloadBytes: 100,
      needsSelfTest: true
    })

    await expect(handler('whisper:ensure-windows-multilingual-engine')({}, 'de')).rejects.toThrow(
      'Failed to download the speech model.'
    )
    expect(current).toBe('de')
    bindMeetingLanguagePreferenceStore(null)
  })
})
