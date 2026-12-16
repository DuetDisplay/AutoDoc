import { ipcMain, type WebContents } from 'electron'

export type PermissionSettingsPanel = 'screen' | 'microphone' | 'calendars'

// Fixed targets: the renderer names a panel, never a URL.
const MACOS_PANEL_URLS: Record<PermissionSettingsPanel, string> = {
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  calendars: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars'
}
const WINDOWS_MICROPHONE_URL = 'ms-settings:privacy-microphone'

/** The settings page to open for a panel on this platform, or null when there is none. */
export function getPermissionSettingsUrl(panel: unknown, platform: NodeJS.Platform): string | null {
  if (platform === 'darwin') {
    return typeof panel === 'string' && Object.hasOwn(MACOS_PANEL_URLS, panel)
      ? MACOS_PANEL_URLS[panel as PermissionSettingsPanel]
      : null
  }
  if (platform === 'win32' && panel === 'microphone') return WINDOWS_MICROPHONE_URL
  return null
}

export function registerPermissionSettingsIpc(options: {
  isE2E: boolean
  /** Only the main window may open a settings page. */
  isTrustedSender: (sender: WebContents) => boolean
  openExternal: (url: string) => unknown
  log: (message: string, context?: Record<string, unknown>) => void
}): void {
  ipcMain.handle('permissions:open-settings', (event, panel: unknown) => {
    if (!options.isTrustedSender(event.sender)) return
    if (options.isE2E) {
      options.log('permissions_open_settings_e2e_skipped', { panel })
      return
    }

    const url = getPermissionSettingsUrl(panel, process.platform)
    if (!url) return
    options.log('permissions_open_settings_requested', { panel, url })
    void options.openExternal(url)
  })
}
