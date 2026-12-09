import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPermissionSettingsUrl, registerPermissionSettingsIpc } from '../permission-settings-ipc'

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }))

vi.mock('electron', () => ({ ipcMain: { handle } }))

const CALENDARS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars'

const realPlatform = process.platform
function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

describe('getPermissionSettingsUrl', () => {
  it('opens the Calendars privacy page, on a Mac only', () => {
    expect(getPermissionSettingsUrl('calendars', 'darwin')).toBe(CALENDARS_URL)
    expect(getPermissionSettingsUrl('calendars', 'win32')).toBeNull()
    expect(getPermissionSettingsUrl('calendars', 'linux')).toBeNull()
  })

  it('keeps the screen and microphone pages as they were', () => {
    expect(getPermissionSettingsUrl('screen', 'darwin')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    )
    expect(getPermissionSettingsUrl('microphone', 'darwin')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
    )
    expect(getPermissionSettingsUrl('microphone', 'win32')).toBe('ms-settings:privacy-microphone')
    expect(getPermissionSettingsUrl('screen', 'win32')).toBeNull()
  })

  it.each([
    'https://example.com',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
    '__proto__',
    'constructor',
    '',
    undefined,
    null,
    42,
    { toString: () => 'calendars' }
  ])('never turns an unknown panel (%s) into a URL', (panel) => {
    expect(getPermissionSettingsUrl(panel, 'darwin')).toBeNull()
    expect(getPermissionSettingsUrl(panel, 'win32')).toBeNull()
  })
})

describe('permissions:open-settings', () => {
  const openExternal = vi.fn()
  const log = vi.fn()

  const mainWindow = { id: 'main' }
  const isTrustedSender = vi.fn((sender: unknown) => sender === mainWindow)

  function open(panel: unknown, isE2E = false, sender: unknown = mainWindow): unknown {
    handle.mockClear()
    registerPermissionSettingsIpc({
      isE2E,
      isTrustedSender: isTrustedSender as never,
      openExternal,
      log
    })
    expect(handle).toHaveBeenCalledWith('permissions:open-settings', expect.any(Function))
    const handler = handle.mock.calls[0][1] as (event: unknown, panel: unknown) => unknown
    return handler({ sender }, panel)
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => setPlatform(realPlatform))

  it('opens the fixed Calendars URL on a Mac', () => {
    setPlatform('darwin')

    open('calendars')

    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledWith(CALENDARS_URL)
  })

  it('opens nothing for any panel when the sender is not the main window', () => {
    setPlatform('darwin')

    open('calendars', false, { id: 'other-window' })
    open('screen', false, { id: 'other-window' })

    expect(openExternal).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('opens nothing for Calendars on Windows', () => {
    setPlatform('win32')

    open('calendars')

    expect(openExternal).not.toHaveBeenCalled()
  })

  it('never opens a URL the renderer supplies', () => {
    setPlatform('darwin')

    open('https://example.com/phish')
    open('file:///etc/passwd')

    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens nothing in E2E mode, and says so', () => {
    setPlatform('darwin')

    open('calendars', true)

    expect(openExternal).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('permissions_open_settings_e2e_skipped', {
      panel: 'calendars'
    })
  })

  it('logs the request with the page it opens', () => {
    setPlatform('darwin')

    open('calendars')

    expect(log).toHaveBeenCalledWith('permissions_open_settings_requested', {
      panel: 'calendars',
      url: CALENDARS_URL
    })
  })
})
