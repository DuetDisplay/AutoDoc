import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkForUpdates as checkForUpdatesNow,
  initAutoUpdater,
  installUpdate
} from '../auto-updater'

const {
  logAutodocEvent,
  logAutodocFailure,
  checkForUpdates,
  send,
  on,
  quitAndInstall,
  setFeedURL,
  autoUpdater,
  setThrowOnConfigure,
  setAppVersion,
  getAppVersion
} = vi.hoisted(() => {
  let throwOnConfigure = false
  let appVersion = '0.1.19'
  return {
    logAutodocEvent: vi.fn(),
    logAutodocFailure: vi.fn(),
    checkForUpdates: vi.fn(),
    send: vi.fn(),
    on: vi.fn(),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
    setThrowOnConfigure: (enabled: boolean) => {
      throwOnConfigure = enabled
    },
    setAppVersion: (version: string) => {
      appVersion = version
    },
    getAppVersion: () => appVersion,
    autoUpdater: {
      get autoDownload() {
        return false
      },
      set autoDownload(_enabled: boolean) {
        if (throwOnConfigure) {
          throw new Error('App version is not a valid semver version: "0.1.27b"')
        }
      },
      autoInstallOnAppQuit: false,
      disableDifferentialDownload: false,
      allowPrerelease: false,
      channel: null as string | null,
      on: (...args: unknown[]) => on(...args),
      setFeedURL: (...args: unknown[]) => setFeedURL(...args),
      checkForUpdates: (...args: unknown[]) => checkForUpdates(...args),
      quitAndInstall: (...args: unknown[]) => quitAndInstall(...args)
    }
  }
})

vi.mock('electron-updater', () => ({
  autoUpdater
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { send } }]
  },
  app: {
    getVersion: () => getAppVersion()
  }
}))

vi.mock('@electron-toolkit/utils', () => ({
  is: {
    dev: false
  }
}))

vi.mock('../autodoc-log', () => ({
  logAutodocEvent,
  logAutodocFailure
}))

const originalPlatform = process.platform

// installUpdate only acts on a downloaded update, so tests report the download first.
function markDownloaded(): void {
  const downloaded = on.mock.calls.findLast(
    ([eventName]) => eventName === 'update-downloaded'
  )?.[1] as (info: { version: string }) => void
  downloaded({ version: '0.1.24' })
}

describe('Auto-updater validity characterization', () => {
  it('keeps a downloaded update available when active work blocks installation', () => {
    const prepareForInstall = vi.fn()
    initAutoUpdater({
      prepareForInstall,
      getInstallBlockReason: () => 'Finish your recording first.'
    })
    markDownloaded()
    installUpdate()
    expect(quitAndInstall).not.toHaveBeenCalled()
    expect(prepareForInstall).not.toHaveBeenCalled()
    expect(send).toHaveBeenLastCalledWith(
      'updater:status',
      expect.objectContaining({
        state: 'downloaded',
        installBlockedReason: 'Finish your recording first.'
      })
    )
  })
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    vi.clearAllMocks()
    vi.useFakeTimers()
    setThrowOnConfigure(false)
    setAppVersion('0.1.19')
    autoUpdater.allowPrerelease = false
    autoUpdater.channel = null
    delete process.env.AUTODOC_TEST_MODE
    delete process.env.AUTODOC_UPDATE_FEED_URL
    delete process.env.AUTODOC_PUBLIC_UPDATE_FEED_URL
    delete process.env.AUTODOC_OFFICIAL_BUILD
    vi.stubGlobal('__AUTODOC_QA_BUILD__', false)
    delete process.env.AUTODOC_UPDATE_QUIT_AND_INSTALL_ON_DOWNLOAD
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    vi.useRealTimers()
    vi.unstubAllGlobals()
    delete process.env.AUTODOC_PUBLIC_UPDATE_FEED_URL
    delete process.env.AUTODOC_OFFICIAL_BUILD
  })

  it('keeps Linux on its existing distribution feed', () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    process.env.AUTODOC_OFFICIAL_BUILD = '1'
    process.env.AUTODOC_PUBLIC_UPDATE_FEED_URL = 'https://updates.example.com/stable/'
    initAutoUpdater()
    expect(setFeedURL).not.toHaveBeenCalled()
  })

  it('routes official stable builds to the configured mirror without consent or identifiers', () => {
    process.env.AUTODOC_OFFICIAL_BUILD = '1'
    process.env.AUTODOC_PUBLIC_UPDATE_FEED_URL = 'https://updates.example.com/stable'
    setAppVersion('1.3.1')
    initAutoUpdater()
    expect(setFeedURL).toHaveBeenCalledWith({
      provider: 'generic',
      url: 'https://updates.example.com/stable/'
    })
    expect(autoUpdater.disableDifferentialDownload).toBe(true)
  })

  it.each(['1.3.1-internal.1', '1.3.1-beta.1'])(
    'keeps prerelease %s on its existing feed',
    (version) => {
      process.env.AUTODOC_OFFICIAL_BUILD = '1'
      process.env.AUTODOC_PUBLIC_UPDATE_FEED_URL = 'https://updates.example.com/stable/'
      setAppVersion(version)
      initAutoUpdater()
      expect(setFeedURL).not.toHaveBeenCalled()
    }
  )

  it.each(['unofficial', 'qa', 'disabled'])(
    'preserves the existing feed for %s builds',
    (flavor) => {
      process.env.AUTODOC_PUBLIC_UPDATE_FEED_URL = 'https://updates.example.com/stable/'
      if (flavor !== 'unofficial') process.env.AUTODOC_OFFICIAL_BUILD = '1'
      if (flavor === 'qa') vi.stubGlobal('__AUTODOC_QA_BUILD__', true)
      if (flavor === 'disabled') delete process.env.AUTODOC_PUBLIC_UPDATE_FEED_URL
      initAutoUpdater()
      expect(setFeedURL).not.toHaveBeenCalled()
    }
  )

  it.each([
    'http://updates.example.com/stable/',
    'https://user:password@updates.example.com/stable/',
    'https://updates.example.com/stable/?client=123'
  ])('rejects an unsafe configured mirror %s', (url) => {
    process.env.AUTODOC_OFFICIAL_BUILD = '1'
    process.env.AUTODOC_PUBLIC_UPDATE_FEED_URL = url
    initAutoUpdater()
    expect(setFeedURL).not.toHaveBeenCalled()
    expect(logAutodocFailure).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Auto-updater failed to initialize' })
    )
  })

  it('still reports inaccessible update feeds as application failures', () => {
    initAutoUpdater()

    const errorHandler = on.mock.calls.find(([eventName]) => eventName === 'error')?.[1] as
      | ((error: Error) => void)
      | undefined

    expect(errorHandler).toBeTypeOf('function')

    errorHandler?.(new Error('404 Not Found'))

    expect(logAutodocFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        area: 'app',
        message: 'Auto-updater failed',
        error: expect.any(Error)
      })
    )
    expect(send).toHaveBeenCalledWith(
      'updater:status',
      expect.objectContaining({
        state: 'error',
        error: expect.stringContaining('Auto-update feed is not accessible')
      })
    )
  })

  it('flags disk-full updater failures with errorKind for the renderer', () => {
    initAutoUpdater()
    const errorHandler = on.mock.calls.find(([eventName]) => eventName === 'error')?.[1] as
      | ((error: Error) => void)
      | undefined

    errorHandler?.(new Error('ditto: /Applications/AutoDoc.app/Contents: No space left on device'))

    expect(send).toHaveBeenLastCalledWith(
      'updater:status',
      expect.objectContaining({
        state: 'error',
        errorKind: 'disk-full',
        error: expect.stringContaining('No space left on device')
      })
    )
  })

  it('does not set errorKind for other updater failures', () => {
    initAutoUpdater()
    const errorHandler = on.mock.calls.find(([eventName]) => eventName === 'error')?.[1] as
      | ((error: Error) => void)
      | undefined

    errorHandler?.(new Error('404 Not Found'))

    const status = send.mock.calls.at(-1)?.[1] as Record<string, unknown>
    expect(status.state).toBe('error')
    expect(status).not.toHaveProperty('errorKind')
  })

  it('keeps startup alive when updater initialization rejects the app version', () => {
    setThrowOnConfigure(true)

    expect(() => initAutoUpdater()).not.toThrow()

    expect(logAutodocFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        area: 'app',
        message: 'Auto-updater failed to initialize',
        error: expect.any(Error)
      })
    )
    expect(send).toHaveBeenCalledWith(
      'updater:status',
      expect.objectContaining({
        state: 'error',
        error: expect.stringContaining('valid semver')
      })
    )
  })

  it('handles rejected update checks without unhandled rejections', async () => {
    checkForUpdates.mockRejectedValueOnce(new Error('404 Not Found'))

    initAutoUpdater()
    vi.advanceTimersByTime(5_000)
    await Promise.resolve()

    expect(logAutodocFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        area: 'app',
        message: 'Auto-updater failed to check for updates',
        error: expect.any(Error)
      })
    )
  })

  it('pins prerelease updates for internal-flavor builds', () => {
    setAppVersion('1.1.0-internal.7')

    initAutoUpdater()

    expect(autoUpdater.allowPrerelease).toBe(true)
    // channel must stay unset: electron-builder bakes channel "internal" (derived
    // from the prerelease tag) into app-update.yml, and overriding it in code
    // would make the updater request the wrong feed file.
    expect(autoUpdater.channel).toBeNull()
  })

  it('keeps default prerelease behavior for public builds', () => {
    setAppVersion('1.1.0')

    initAutoUpdater()

    expect(autoUpdater.allowPrerelease).toBe(false)
    expect(autoUpdater.channel).toBeNull()
  })

  it('uses a generic update feed override for smoke tests', () => {
    process.env.AUTODOC_UPDATE_FEED_URL = 'http://127.0.0.1:18765'

    initAutoUpdater()

    expect(setFeedURL).toHaveBeenCalledWith({
      provider: 'generic',
      url: 'http://127.0.0.1:18765/'
    })
  })

  it('can run the same install path as Settings after a smoke-test download', () => {
    process.env.AUTODOC_TEST_MODE = '1'
    process.env.AUTODOC_UPDATE_QUIT_AND_INSTALL_ON_DOWNLOAD = '1'
    const prepareForInstall = vi.fn()

    initAutoUpdater({ prepareForInstall })

    const downloadedHandler = on.mock.calls.find(
      ([eventName]) => eventName === 'update-downloaded'
    )?.[1] as ((info: { version: string }) => void) | undefined

    expect(downloadedHandler).toBeTypeOf('function')

    downloadedHandler?.({ version: '0.1.24' })
    vi.advanceTimersByTime(1_000)

    expect(quitAndInstall).toHaveBeenCalled()
    expect(prepareForInstall.mock.invocationCallOrder[0]).toBeLessThan(
      quitAndInstall.mock.invocationCallOrder[0]
    )
  })

  it('notifies the app shell when an update is downloaded', () => {
    const onUpdateDownloaded = vi.fn()

    initAutoUpdater({ onUpdateDownloaded })

    const downloadedHandler = on.mock.calls.find(
      ([eventName]) => eventName === 'update-downloaded'
    )?.[1] as ((info: { version: string }) => void) | undefined

    downloadedHandler?.({ version: '0.1.24' })

    expect(onUpdateDownloaded).toHaveBeenCalledWith({
      state: 'downloaded',
      version: '0.1.24'
    })
  })

  it('persists the downloaded version before notifying renderer windows', () => {
    const recordUpdateDownload = vi.fn()
    initAutoUpdater({ recordUpdateDownload })
    const downloaded = on.mock.calls.find(
      ([event]) => event === 'update-downloaded'
    )?.[1] as (info: { version: string }) => void
    downloaded({ version: '1.3.2' })
    expect(recordUpdateDownload).toHaveBeenCalledWith('1.3.2')
    expect(recordUpdateDownload.mock.invocationCallOrder[0]).toBeLessThan(
      send.mock.invocationCallOrder[0]
    )
  })

  it('keeps update delivery functional when pending analytics cannot be persisted', () => {
    const onUpdateDownloaded = vi.fn()
    initAutoUpdater({
      recordUpdateDownload: () => {
        throw new Error('disk unavailable')
      },
      onUpdateDownloaded
    })
    const downloaded = on.mock.calls.find(
      ([event]) => event === 'update-downloaded'
    )?.[1] as (info: { version: string }) => void
    expect(() => downloaded({ version: '1.3.2' })).not.toThrow()
    expect(onUpdateDownloaded).toHaveBeenCalledWith({ state: 'downloaded', version: '1.3.2' })
  })

  it('prepares the app to fully quit before installing an update', () => {
    const prepareForInstall = vi.fn()

    initAutoUpdater({ prepareForInstall })

    markDownloaded()

    installUpdate()

    expect(quitAndInstall).toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith(
      'updater:status',
      expect.objectContaining({ state: 'installing' })
    )
    expect(prepareForInstall.mock.invocationCallOrder[0]).toBeLessThan(
      quitAndInstall.mock.invocationCallOrder[0]
    )
  })

  it('does not auto-install after download outside smoke tests', () => {
    process.env.AUTODOC_UPDATE_QUIT_AND_INSTALL_ON_DOWNLOAD = '1'

    initAutoUpdater()

    const downloadedHandler = on.mock.calls.find(
      ([eventName]) => eventName === 'update-downloaded'
    )?.[1] as ((info: { version: string }) => void) | undefined

    downloadedHandler?.({ version: '0.1.24' })
    vi.advanceTimersByTime(1_000)

    expect(quitAndInstall).not.toHaveBeenCalled()
  })

  it.each([
    'HttpError: 503 ',
    'Cannot parse releases feed: HttpError: 504 ',
    'net::ERR_INTERNET_DISCONNECTED',
    'read ETIMEDOUT'
  ])('logs "%s" locally without reporting it', (message) => {
    initAutoUpdater()
    const errorHandler = on.mock.calls.findLast(([eventName]) => eventName === 'error')?.[1] as (
      error: Error
    ) => void

    errorHandler(new Error(message))

    expect(logAutodocFailure).not.toHaveBeenCalled()
    expect(logAutodocEvent).toHaveBeenCalledWith(
      expect.objectContaining({ area: 'app', level: 'warn', message: 'Auto-updater failed' })
    )
    expect(send).toHaveBeenLastCalledWith(
      'updater:status',
      expect.objectContaining({ state: 'error' })
    )
  })

  it('still reports a network-looking failure while installing', () => {
    initAutoUpdater()
    quitAndInstall.mockImplementationOnce(() => {
      throw new Error('read ETIMEDOUT')
    })

    markDownloaded()

    installUpdate()

    expect(logAutodocFailure).toHaveBeenCalledOnce()
  })

  it('releases the recording shutdown lock if native installation fails', () => {
    const onInstallFailed = vi.fn()
    initAutoUpdater({ onInstallFailed })
    quitAndInstall.mockImplementationOnce(() => {
      throw new Error('installer failed')
    })
    markDownloaded()
    installUpdate()
    expect(onInstallFailed).toHaveBeenCalledOnce()
    expect(send).toHaveBeenLastCalledWith(
      'updater:status',
      expect.objectContaining({ state: 'error' })
    )
  })

  it('releases the recording shutdown lock if installing returns without quitting', () => {
    const onInstallFailed = vi.fn()
    initAutoUpdater({ onInstallFailed })

    markDownloaded()

    installUpdate()
    vi.advanceTimersByTime(59_999)
    expect(onInstallFailed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)

    expect(onInstallFailed).toHaveBeenCalledOnce()
    expect(logAutodocFailure).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Auto-updater install did not quit the app' })
    )
    expect(send).toHaveBeenLastCalledWith(
      'updater:status',
      expect.objectContaining({ state: 'error' })
    )
  })

  it('releases the shutdown even when an update check changed the status during the install', () => {
    const onInstallFailed = vi.fn()
    initAutoUpdater({ onInstallFailed })
    markDownloaded()
    installUpdate()
    const handlerFor = (name: string) =>
      on.mock.calls.findLast(([eventName]) => eventName === name)?.[1] as (error?: Error) => void
    handlerFor('checking-for-update')()

    handlerFor('error')(new Error('native install failed'))
    vi.advanceTimersByTime(60_000)

    expect(onInstallFailed).toHaveBeenCalledOnce()
  })

  it('releases the shutdown when the install stalls after the status changed', () => {
    const onInstallFailed = vi.fn()
    initAutoUpdater({ onInstallFailed })
    markDownloaded()
    installUpdate()
    on.mock.calls.findLast(([eventName]) => eventName === 'checking-for-update')?.[1]()

    vi.advanceTimersByTime(60_000)

    expect(onInstallFailed).toHaveBeenCalledOnce()
  })

  it('starts no update check while an install is in flight and does not fail the install', () => {
    const onInstallFailed = vi.fn()
    initAutoUpdater({ onInstallFailed })
    markDownloaded()
    installUpdate()
    checkForUpdates.mockClear()
    checkForUpdates.mockRejectedValue(new Error('feed unreachable'))

    checkForUpdatesNow()
    vi.advanceTimersByTime(30_000)
    checkForUpdatesNow()

    expect(checkForUpdates).not.toHaveBeenCalled()
    expect(onInstallFailed).not.toHaveBeenCalled()
  })

  it('does nothing when installUpdate is called before an update was downloaded', () => {
    const prepareForInstall = vi.fn()
    initAutoUpdater({ prepareForInstall })
    const error = on.mock.calls.findLast(([eventName]) => eventName === 'error')?.[1] as (
      error: Error
    ) => void
    // An error puts the status in a non-downloaded state.
    error(new Error('some failure'))
    quitAndInstall.mockClear()
    prepareForInstall.mockClear()

    installUpdate()

    expect(prepareForInstall).not.toHaveBeenCalled()
    expect(quitAndInstall).not.toHaveBeenCalled()
  })

  it('does not report a stalled install after the install already failed', () => {
    const onInstallFailed = vi.fn()
    initAutoUpdater({ onInstallFailed })
    markDownloaded()
    installUpdate()
    const errorHandler = on.mock.calls.findLast(([eventName]) => eventName === 'error')?.[1] as (
      error: Error
    ) => void

    errorHandler(new Error('native install failed'))
    vi.advanceTimersByTime(60_000)

    expect(onInstallFailed).toHaveBeenCalledOnce()
  })
})
