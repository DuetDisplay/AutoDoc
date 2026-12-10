import { autoUpdater } from 'electron-updater'
import { BrowserWindow, app } from 'electron'
import { is } from '@electron-toolkit/utils'
import { logAutodocEvent, logAutodocFailure } from './autodoc-log'
import { getConfiguredPublicUpdateFeedUrl } from './distribution-config'
import { isTransientNetworkError } from './network-error-classification'
import { isDiskFullError } from './disk-full'

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error'
  version?: string
  percent?: number
  error?: string
  /** Set with `error` when the update failed because the disk is full (e.g. "ditto: No space left on device"). */
  errorKind?: 'disk-full'
  installBlockedReason?: string
}

const INSTALL_STALL_TIMEOUT_MS = 60_000
let currentStatus: UpdateStatus = { state: 'idle' }
let errorResetToken = 0
let prepareForInstall: (() => void) | undefined
let onUpdateDownloaded: ((status: UpdateStatus) => void) | undefined
let getInstallBlockReason: (() => string | undefined) | undefined
let onInstallFailed: (() => void) | undefined
let installStallTimer: ReturnType<typeof setTimeout> | undefined
// True from the start of an install until it fails. Tracked apart from currentStatus because a
// periodic update check can change the state while the install is still pending, and
// onInstallFailed must still run to end the shutdown it began.
let installInFlight = false

/** Ends an install that did not complete; runs onInstallFailed once per install. */
function failInstall(): void {
  if (!installInFlight) return
  installInFlight = false
  onInstallFailed?.()
}

interface AutoUpdaterOptions {
  recordUpdateDownload?: (version: string) => void
  prepareForInstall?: () => void
  onUpdateDownloaded?: (status: UpdateStatus) => void
  getInstallBlockReason?: () => string | undefined
  onInstallFailed?: () => void
}

function getUpdaterVersion(info: unknown): string | undefined {
  if (!info || typeof info !== 'object') {
    return undefined
  }

  const version = (info as { version?: unknown }).version
  return typeof version === 'string' ? version : undefined
}

function getDownloadPercent(progress: unknown): number | undefined {
  if (!progress || typeof progress !== 'object') {
    return undefined
  }

  const percent = (progress as { percent?: unknown }).percent
  return typeof percent === 'number' ? percent : undefined
}

function normalizeUpdaterError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err))
}

function formatUpdaterError(err: Error): string {
  const message = err.message || 'Unknown update error'
  const normalized = message.toLowerCase()

  if (
    normalized.includes('404') ||
    normalized.includes('401') ||
    normalized.includes('403') ||
    normalized.includes('not found') ||
    normalized.includes('unable to find latest version')
  ) {
    return 'Auto-update feed is not accessible. The published update feed must be reachable by the installed app.'
  }

  return message
}

function broadcast(status: UpdateStatus): void {
  if (status.state !== 'error') {
    errorResetToken += 1
  }
  currentStatus = status
  const windows = BrowserWindow.getAllWindows()
  for (const win of windows) {
    win.webContents.send('updater:status', status)
  }
}

function reportUpdaterError(message: string, err: unknown): void {
  clearTimeout(installStallTimer)
  const failedWhileInstalling = installInFlight || currentStatus.state === 'installing'
  failInstall()
  const error = normalizeUpdaterError(err)
  console.error(`${message}:`, err)
  const context = { channel: 'stable', currentVersion: app.getVersion() }
  // A failed check retries in 4 hours, but a failed install leaves the user without the update.
  if (!failedWhileInstalling && isTransientNetworkError(error)) {
    logAutodocEvent({ area: 'app', level: 'warn', message, context })
  } else {
    logAutodocFailure({ area: 'app', message, error, context })
  }
  broadcast({
    state: 'error',
    error: formatUpdaterError(error),
    ...(isDiskFullError(error) ? { errorKind: 'disk-full' as const } : {})
  })
  // Reset to idle after 30s so it doesn't stay stuck on error
  const resetToken = ++errorResetToken
  setTimeout(() => {
    if (errorResetToken === resetToken && currentStatus.state === 'error') {
      broadcast({ state: 'idle' })
    }
  }, 30_000)
}

function safeCheckForUpdates(): void {
  // A failed check while an install is pending would run failInstall() and cancel a healthy
  // install, so no check starts until it succeeds or fails.
  if (installInFlight) return
  try {
    void Promise.resolve(autoUpdater.checkForUpdates()).catch((err) => {
      reportUpdaterError('Auto-updater failed to check for updates', err)
    })
  } catch (err) {
    reportUpdaterError('Auto-updater failed to check for updates', err)
  }
}

export function getUpdateStatus(): UpdateStatus {
  return currentStatus.state === 'downloaded'
    ? { ...currentStatus, installBlockedReason: getInstallBlockReason?.() }
    : currentStatus
}

function configureUpdateFeedOverride(): void {
  const overrideUrl =
    process.env.AUTODOC_UPDATE_FEED_URL?.trim() ||
    (app.getVersion().includes('-') ? null : getConfiguredPublicUpdateFeedUrl())
  if (!overrideUrl) {
    return
  }
  const normalizedUrl = overrideUrl.endsWith('/') ? overrideUrl : `${overrideUrl}/`

  autoUpdater.setFeedURL({
    provider: 'generic',
    url: normalizedUrl
  })

  if (process.env.AUTODOC_TEST_MODE === '1') {
    console.log(`Auto-updater using smoke feed: ${normalizedUrl}`)
  }
}

function shouldQuitAndInstallAfterDownloadForSmoke(): boolean {
  return (
    process.env.AUTODOC_TEST_MODE === '1' &&
    process.env.AUTODOC_UPDATE_QUIT_AND_INSTALL_ON_DOWNLOAD === '1'
  )
}

export function initAutoUpdater(options: AutoUpdaterOptions = {}): void {
  if (is.dev) {
    console.log('Auto-updater disabled in dev')
    return
  }

  prepareForInstall = options.prepareForInstall
  onUpdateDownloaded = options.onUpdateDownloaded
  getInstallBlockReason = options.getInstallBlockReason
  onInstallFailed = options.onInstallFailed
  installInFlight = false

  try {
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.disableDifferentialDownload = true

    // Internal-flavor builds use prerelease versions (e.g. 1.1.0-internal.7).
    // electron-updater only defaults allowPrerelease to true because the running
    // version happens to have a prerelease component; pin it explicitly so an
    // internal build never silently refuses an internal update. Do NOT set
    // autoUpdater.channel here: electron-builder derives the channel ("internal")
    // from the version's prerelease tag and bakes it into app-update.yml, so the
    // updater already requests internal.yml / internal-mac.yml from the feed.
    if (app.getVersion().includes('-internal')) {
      autoUpdater.allowPrerelease = true
    }

    configureUpdateFeedOverride()

    autoUpdater.on('checking-for-update', () => {
      broadcast({ state: 'checking' })
    })

    autoUpdater.on('update-available', (info) => {
      broadcast({ state: 'available', version: getUpdaterVersion(info) })
    })

    autoUpdater.on('update-not-available', () => {
      broadcast({ state: 'idle' })
    })

    autoUpdater.on('download-progress', (progress) => {
      const percent = getDownloadPercent(progress)
      broadcast({
        state: 'downloading',
        percent: percent == null ? undefined : Math.round(percent)
      })
    })

    autoUpdater.on('update-downloaded', (info) => {
      const status: UpdateStatus = { state: 'downloaded', version: getUpdaterVersion(info) }
      if (status.version) {
        try {
          options.recordUpdateDownload?.(status.version)
        } catch {
          console.warn('Pending update analytics could not be persisted')
        }
      }
      broadcast(status)
      onUpdateDownloaded?.(status)
      if (shouldQuitAndInstallAfterDownloadForSmoke()) {
        console.log('Auto-updater smoke install: update downloaded, calling quitAndInstall')
        setTimeout(() => installUpdate(), 1_000)
      }
    })

    autoUpdater.on('error', (err) => {
      reportUpdaterError('Auto-updater failed', err)
    })

    // Check on launch after a short delay
    setTimeout(() => safeCheckForUpdates(), 5_000)

    // Then check every 4 hours
    setInterval(() => safeCheckForUpdates(), 4 * 60 * 60 * 1000)
    setInterval(() => {
      if (currentStatus.state !== 'downloaded') return
      const status = getUpdateStatus()
      if (status.installBlockedReason !== currentStatus.installBlockedReason) broadcast(status)
    }, 1000)
  } catch (err) {
    reportUpdaterError('Auto-updater failed to initialize', err)
  }
}

export function checkForUpdates(): void {
  safeCheckForUpdates()
}

export function installUpdate(): void {
  // Only a downloaded update can be installed; this also refuses a second install in flight.
  if (currentStatus.state !== 'downloaded') return
  try {
    const installBlockedReason = getInstallBlockReason?.()
    if (installBlockedReason) {
      broadcast({ state: 'downloaded', version: currentStatus.version, installBlockedReason })
      return
    }
    broadcast({ state: 'installing', version: currentStatus.version })
    installInFlight = true
    prepareForInstall?.()
    autoUpdater.quitAndInstall()
    // quitAndInstall can return without quitting or emitting an error, which would otherwise leave
    // the app refusing new recordings until it is force quit.
    clearTimeout(installStallTimer)
    installStallTimer = setTimeout(() => {
      failInstall()
      reportUpdaterError(
        'Auto-updater install did not quit the app',
        new Error('quitAndInstall returned without quitting')
      )
    }, INSTALL_STALL_TIMEOUT_MS)
  } catch (err) {
    reportUpdaterError('Auto-updater failed to install update', err)
  }
}
