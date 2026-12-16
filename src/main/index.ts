import {
  GithubStarPromptService,
  createGithubStarPromptStore,
  isSuccessfulStarMeeting
} from './services/github-star-prompt'
import { registerGithubStarIpc } from './ipc/github-star-ipc'
import { registerWhatsNewIpc } from './ipc/whats-new-ipc'
import { WhatsNewService } from './services/whats-new'
import { hasMeetingExportNotes } from './services/meeting-export'
import { loadMeetingExportSnapshot } from './services/meeting-export-sources'
import {
  app,
  BrowserWindow,
  ipcMain,
  shell,
  systemPreferences,
  powerMonitor,
  Notification,
  dialog,
  type WebContents
} from 'electron'
import { join } from 'path'
import { homedir } from 'os'
import { execFileSync, spawn } from 'child_process'
import { createRequire } from 'module'
import { readdirSync, rmSync } from 'fs'
import { stat, readdir, rename, mkdir, access, rmdir, writeFile } from 'fs/promises'
import {
  migrateRecordings,
  cleanupTempFiles,
  initializeEncryption,
  encryptJSON
} from './services/crypto'
import {
  startRecordingMediaHttpServer,
  stopRecordingMediaHttpServer
} from './services/media-http-server'
import { is } from '@electron-toolkit/utils'
import { CalendarManager } from './services/calendar-manager'
import { registerCalendarIpc } from './ipc/calendar-ipc'
import { registerPermissionSettingsIpc } from './ipc/permission-settings-ipc'
import { RecordingService } from './services/recording'
import { SafeQuitCoordinator } from './services/safe-quit'
import { createSentryEventCap } from './services/sentry-event-cap'
import { reportOllamaSetupFailure } from './services/ollama-setup-report'
import { registerRecordingIpc } from './ipc/recording-ipc'
import { registerDetectionMeetingIpc } from './ipc/detection-ipc'
import { WhisperManager } from './services/whisper-manager'
import { selectWindowsProcessingProfile } from './services/windows-processing-profile'
import { getRuntimeAnalyticsHardware } from './services/analytics-hardware'
import { AudioConverter } from './services/audio-converter'
import { TranscriptionService } from './services/transcription'
import { DiarizationService } from './services/diarization'
import { registerTranscriptionIpc } from './ipc/transcription-ipc'
import {
  isTightWriterEnabled,
  OllamaProvider,
  shouldSanitizeWindowsWriterRecords
} from './services/llm'
import { isOllamaStartCancelledError, OllamaManager } from './services/ollama-manager'
import { useAskAiGenerationPriority } from './services/ask-ai-policy'
import { OllamaSetupCoordinator } from './services/ollama-setup-coordinator'
import {
  createOllamaRuntimeRecovery,
  OLLAMA_MODEL_LOAD_FAILED_MESSAGE
} from './services/ollama-runtime-recovery'
import { SegmentationService, shouldUseLosslessPresentation } from './services/segmentation'
import { LocalProcessingCoordinator } from './services/local-processing-coordinator'
import { registerLlmIpc } from './ipc/llm-ipc'
import { DetectionService } from './services/detection'
import { registerSearchIpc } from './ipc/search-ipc'
import { registerChatIpc, type OllamaRuntime } from './ipc/chat-ipc'
import { MeetingIndexService } from './services/meeting-index'
import { registerSpeakersIpc } from './ipc/speakers-ipc'
import {
  PrefsStore,
  readInitialAnalyticsConsent,
  readInitialAppearance,
  readInitialUiLanguage,
  readInitialDiagnosticLogUploadConsent
} from './services/prefs-store'
import { windowBackgroundForAppearance } from './services/appearance-runtime'
import { tMain, setMainUiLanguage } from './services/ui-locale'
import { refreshApplicationMenu } from './services/application-menu'
import { getMeetingLanguageBlockReason, registerPrefsIpc } from './ipc/prefs-ipc'
import {
  bindMeetingLanguagePreferenceStore,
  bindWindowsNotesModelSource,
  resolveRecordingMeetingLanguage
} from './services/meeting-language-availability'
import { bindWindowsMultilingualReadiness } from './services/windows-multilingual-readiness'
import { AnalyticsStateStore } from './services/analytics-state-store'
import { registerAnalyticsIpc } from './ipc/analytics-ipc'
import { speechRuntimeLicenseNotices } from './services/speech-runtime-licenses'
import { registerWhisperIpc } from './ipc/whisper-ipc'
import { registerSupportIpc } from './ipc/support-ipc'
import { registerNotesFeedbackIpc } from './ipc/notes-feedback-ipc'
import { registerMeetingExportIpc } from './ipc/meeting-export-ipc'
import { registerFeedbackPromptIpc } from './ipc/feedback-prompt-ipc'
import {
  FEEDBACK_REMINDER_DELAY_MS,
  FeedbackPromptService,
  toLocalDateKey
} from './services/feedback-prompt-service'
import { FeedbackForegroundSessionTracker } from './services/feedback-foreground-session'
import {
  createDefaultFeedbackPromptState,
  FeedbackPromptStore
} from './services/feedback-prompt-store'
import { getSupportEmail } from './services/distribution-config'
import { createTray, updateTrayMenu } from './services/tray'
import {
  logAutodocEvent,
  logAutodocFailure,
  setDiagnosticLogUploadForErrorsEnabled,
  flushAutodocLogWrites
} from './services/autodoc-log'
import type {
  AppRuntimeInfo,
  AppStorageInfo,
  OllamaSetupStatus,
  WhisperSetupStatus,
  DiarizationSetupStatus,
  RecordingMediaPlayerErrorReport,
  SegmentationDiagnosticPayload
} from '../shared/types'
import type { E2EDetectionState, E2EFeedbackPromptFixture } from '../shared/e2e'
import {
  initAutoUpdater,
  getUpdateStatus,
  checkForUpdates,
  installUpdate
} from './services/auto-updater'
import {
  closeSentry,
  initSentryReporter,
  resetSentryScopes,
  setGlobalContext,
  setGlobalTag
} from './services/sentry-reporter'
import {
  clearDiagnosticTrail,
  recordMainDiagnosticAction,
  recordRendererDiagnosticAction
} from './services/diagnostic-trail'
import {
  createOllamaPostWakeScheduler,
  getOllamaPostWakePolicy,
  isOllamaPostWakeSchedulerActive,
  runOllamaWakeCheck
} from './services/ollama-post-wake'
import { createOllamaBackgroundRecovery } from './services/ollama-background-recovery'
import { markOllamaResumed } from './services/ollama-resume'
import {
  areBackgroundOllamaRestartsPaused,
  recordOllamaPostWakeCheckFailed,
  recordOllamaPostWakeCheckSucceeded
} from './services/ollama-start-failures'
import { normalizeSentryBreadcrumb } from '../shared/sentry-breadcrumbs'
import { shouldLogRendererDiagnosticToAppLog } from '../shared/diagnostics'
import {
  buildSingleInstanceLaunchData,
  enforceInstalledApplicationPolicy,
  handleSecondInstanceLaunch,
  traceInstallPolicy,
  warnIfUnsupportedMacOS
} from './services/application-install'
import { focusMainWindow, getMainWindow, registerMainWindow } from './services/main-window'
import {
  getE2EDetectionState,
  getE2EOllamaStatus,
  getE2EPermissionRequestState,
  getE2EPermissions,
  getE2EPlatform,
  requestE2EMicrophoneAccess,
  setE2EDetectionState,
  setE2EOllamaStatus,
  setE2EWhisperStatus
} from './services/e2e-fixtures'
import {
  clearDownloadedComponents,
  getAppStorageInfo,
  getStorageDiagnostics
} from './services/storage-manager'
import { getResetLocalDataTargets } from './services/reset-local-data'
import { createSentryStubRuntime } from './services/sentry-stub'
import { notifyNotesReady } from './services/notes-ready-notifier'
import { readMetadata } from './services/calendar-matcher'
import { getScopedTestUserDataDir, isScopedTestRuntime } from './services/test-runtime'
import {
  hideNotificationWindow,
  onNotificationActivationSuppressionChange,
  shouldSuppressNotificationActivation,
  showNotificationWindow
} from './notification-window'
import {
  beginAppShutdown as beginShutdownAndPauseDetection,
  isShuttingDown,
  markQuitAllowed,
  resumeAfterAbandonedShutdown,
  windowAllClosedAction
} from './services/shutdown-state'
import { DEFAULT_OLLAMA_MODEL, LOW_SPEC_MAC_OLLAMA_MODEL } from '../shared/constants'
import { isOfficialAutoDocBuild } from './services/distribution-config'

const APP_NAME = __AUTODOC_QA_BUILD__ ? 'AutoDoc QA' : 'AutoDoc'
const EXPECTED_APP_ID = __AUTODOC_QA_BUILD__ ? 'com.kairos.autodoc.qa' : 'com.kairos.autodoc'

// Keep the safeStorage keychain service and profile identity stable within each build flavor.
app.setName(APP_NAME)
const isE2E = process.env.AUTODOC_E2E === '1'
const testUserDataDir = getScopedTestUserDataDir()
const isTestRuntime = process.env.NODE_ENV === 'test' || process.env.AUTODOC_TEST_MODE === '1'
const isRealSetupTest = process.env.AUTODOC_TEST_REAL_SETUP === '1'
const skipInstalledApplicationPolicy =
  __AUTODOC_QA_BUILD__ ||
  (process.env.AUTODOC_SKIP_INSTALL_POLICY === '1' && (is.dev || isE2E || isRealSetupTest))
const RESET_LOCAL_DATA_ARG = '--reset-local-data'

interface MacBundleMetadata {
  bundlePath: string | null
  infoPlistPath: string | null
  bundleIdentifier: string | null
  bundleName: string | null
  bundleDisplayName: string | null
}

let cachedMacBundleMetadata: MacBundleMetadata | null | undefined

function readMacBundlePlistValue(infoPlistPath: string, key: string): string | null {
  try {
    const value = execFileSync('/usr/bin/defaults', ['read', infoPlistPath, key], {
      encoding: 'utf8'
    }).trim()
    return value || null
  } catch {
    return null
  }
}

function getMacBundleMetadata(): MacBundleMetadata | null {
  if (process.platform !== 'darwin') return null
  if (cachedMacBundleMetadata !== undefined) return cachedMacBundleMetadata

  const executablePath = app.getPath('exe')
  const contentsMarker = '/Contents/MacOS/'
  const markerIndex = executablePath.indexOf(contentsMarker)

  if (markerIndex === -1) {
    cachedMacBundleMetadata = null
    return cachedMacBundleMetadata
  }

  const bundlePath = executablePath.slice(0, markerIndex)
  const infoPlistPath = join(bundlePath, 'Contents', 'Info.plist')

  cachedMacBundleMetadata = {
    bundlePath,
    infoPlistPath,
    bundleIdentifier: readMacBundlePlistValue(infoPlistPath, 'CFBundleIdentifier'),
    bundleName: readMacBundlePlistValue(infoPlistPath, 'CFBundleName'),
    bundleDisplayName: readMacBundlePlistValue(infoPlistPath, 'CFBundleDisplayName')
  }

  return cachedMacBundleMetadata
}

if (testUserDataDir) {
  app.setPath('userData', testUserDataDir)
} else if (isE2E) {
  app.setPath('userData', join(app.getPath('temp'), `autodoc-e2e-${process.pid}`))
} else if (__AUTODOC_QA_BUILD__) {
  app.setPath('userData', join(app.getPath('appData'), 'AutoDoc QA'))
} else if (is.dev) {
  // Keep local dev/testing isolated from the installed app's recordings, models, and key store.
  app.setPath('userData', join(app.getPath('appData'), 'AutoDoc Dev'))
}

if (process.argv.includes(RESET_LOCAL_DATA_ARG)) {
  const userDataPath = app.getPath('userData')
  const appDataPath = app.getPath('appData')
  for (const targetPath of getResetLocalDataTargets({
    userDataPath,
    appDataPath,
    testUserDataDir: testUserDataDir ?? undefined,
    isE2E,
    isRealSetupTest,
    isQABuild: __AUTODOC_QA_BUILD__
  })) {
    rmSync(targetPath, { recursive: true, force: true })
  }
  process.argv = process.argv.filter((arg) => arg !== RESET_LOCAL_DATA_ARG)
}
if (process.platform === 'win32') {
  app.setAppUserModelId(__AUTODOC_QA_BUILD__ ? 'com.kairos.autodoc.qa' : 'com.autodoc.app')
}
if (process.platform === 'darwin' && is.dev) {
  // Electron 39+ uses macOS CoreAudio Tap for desktop audio on 14.2+.
  // When we launch from Terminal/IDE in dev, the parent app often lacks the
  // required NSAudioCaptureUsageDescription key, so force the older screen/system
  // audio permission flow for local testing.
  app.commandLine.appendSwitch('disable-features', 'MacCatapLoopbackAudioForScreenShare')
}

const SENTRY_DSN = process.env.AUTODOC_SENTRY_DSN
const SENTRY_STUB_PATH = process.env.AUTODOC_SENTRY_STUB_PATH
const shouldAllowSentryInEnv =
  !!SENTRY_STUB_PATH ||
  (!__AUTODOC_QA_BUILD__ && !isE2E && (!is.dev || !!process.env.AUTODOC_SENTRY_DEV))
const homeDir = homedir()

function deepScrub<T>(value: T, scrubString: (input: string) => string): T {
  if (typeof value === 'string') {
    return scrubString(value) as T
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepScrub(item, scrubString)) as T
  }
  if (value && typeof value === 'object') {
    const scrubbed: Record<string, unknown> = {}
    for (const [key, nestedValue] of Object.entries(value as Record<string, unknown>)) {
      scrubbed[key] = deepScrub(nestedValue, scrubString)
    }
    return scrubbed as T
  }
  return value
}

// Set dock icon in dev (production uses the bundled .icns)
if (is.dev && process.platform === 'darwin' && app.dock) {
  app.dock.setIcon(join(__dirname, '../../build/icon.png'))
}

let ollamaManager: OllamaManager | null = null
let ollamaPostWakeScheduler: ReturnType<typeof createOllamaPostWakeScheduler> | null = null
let shutdownTranscriptionWorker: (() => void) | null = null
let shutdownAskAiConversationHolds: () => void = () => {}
let refreshAskAiPassageIndex: (
  trigger: 'launch' | 'notes' | 'model',
  model?: string
) => void = () => {}
let isQuitting = false
let prepareRecordingQuit: () => Promise<void> = async () => {}
// Stops Ollama once the quit can no longer be abandoned; set once the managers exist.
let stopServicesForQuit: () => Promise<void> = async () => {}
// Restarts managed Ollama if an abandoned quit already stopped it; set once the managers exist.
let restartOllamaIfStoppedForQuit: () => void = () => {}
let getUpdateInstallBlockReason: () => string | undefined = () =>
  'AutoDoc is starting. Try again shortly.'
let prepareIdleUpdateInstall: () => void = () => {}
let cancelIdleUpdateInstall: () => void = () => {}
// Pauses detection, hides banners and blocks new windows; set once detection exists.
let beginAppShutdown: () => void = () => {}
const safeQuit = new SafeQuitCoordinator({
  prepare: () => prepareRecordingQuit(),
  beforeQuitAllowed: () => stopServicesForQuit(),
  onQuitAllowed: () => shutdownAskAiConversationHolds(),
  quit: () => app.quit(),
  onError: (error) => {
    isQuitting = false
    // Also ends the shutdown state, so detection, banners and the main window work again.
    cancelIdleUpdateInstall()
    restartOllamaIfStoppedForQuit()
    logAutodocFailure({
      area: 'recording',
      message: 'Could not finish recording before quit',
      error
    })
    dialog.showErrorBox(tMain('quit.savingTitle'), tMain('quit.savingBody'))
  },
  onQuitStalled: () => {
    logAutodocFailure({ area: 'app', message: 'AutoDoc did not exit after quitting; forcing exit' })
    forceExit()
  }
})

/** Flush the log and Sentry, then leave without waiting for Electron's own shutdown. */
function forceExit(): void {
  void flushAutodocLogWrites()
    .then(() => closeSentry(2_000))
    .catch(() => {})
    .finally(() => app.exit(0))
}
let mainSentry: MainSentryRuntimeModule | null = null
const sentryEventCap = createSentryEventCap()
let mainSentryEnabled = false
let onMainSentryReady: (() => void) | null = null
let analyticsConsentEnabled = false
let diagnosticLogUploadConsentEnabled = false
let onFeedbackWindowActive: (() => void) | null = null
let onFeedbackWindowInactive: (() => void) | null = null

function syncDiagnosticLogUploadForErrors(): void {
  setDiagnosticLogUploadForErrorsEnabled(
    analyticsConsentEnabled && diagnosticLogUploadConsentEnabled
  )
}

const gotSingleInstanceLock = app.requestSingleInstanceLock(buildSingleInstanceLaunchData())
traceInstallPolicy('index: single-instance lock result', {
  gotLock: gotSingleInstanceLock,
  execPath: process.execPath,
  pid: process.pid
})
const PENDING_RECOVERY_INTERVAL_MS = 2 * 60 * 1000
const WINDOWS_OLLAMA_SETUP_RETRY_DELAYS_MS =
  isTestRuntime && isRealSetupTest && process.env.AUTODOC_TEST_OLLAMA_SETUP_RETRY_DELAYS_MS
    ? process.env.AUTODOC_TEST_OLLAMA_SETUP_RETRY_DELAYS_MS.split(',')
        .map((value) => Number(value.trim()))
        .filter((value) => Number.isFinite(value) && value >= 0)
    : [0, 5_000, 30_000, 120_000]
const require = createRequire(import.meta.url)

function scheduleWindowsE2ETestResetCleanup(targetPaths: string[]): void {
  const escapedTargets = targetPaths
    .map((targetPath) => `'${targetPath.replaceAll("'", "''")}'`)
    .join(', ')
  const script = [
    `$targets = @(${escapedTargets})`,
    'for ($attempt = 0; $attempt -lt 60; $attempt++) {',
    '  $remaining = @($targets | Where-Object { Test-Path -LiteralPath $_ })',
    '  if ($remaining.Count -eq 0) { exit 0 }',
    '  foreach ($target in $remaining) { Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue }',
    '  Start-Sleep -Milliseconds 200',
    '}'
  ].join('; ')

  spawn(
    'powershell',
    ['-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      detached: true,
      stdio: 'ignore'
    }
  ).unref()
}

function clearWindowsE2ETestUserDataContents(userDataPath: string): void {
  try {
    const entries = readdirSync(userDataPath, { withFileTypes: true })
    for (const entry of entries) {
      try {
        rmSync(join(userDataPath, entry.name), { recursive: true, force: true })
      } catch {
        // Some Chromium-managed files may still be locked during shutdown.
      }
    }
  } catch {
    // Best-effort only. The detached cleanup process removes any leftovers after exit.
  }
}

type MainSentryRuntimeModule = {
  init(options: Record<string, unknown>): void
  withScope(callback: (scope: unknown) => void): void
  captureException(error: Error): void
  captureMessage?: (message: string, level?: 'info' | 'warning' | 'error') => void
  setContext(key: string, data: Record<string, unknown>): void
  setTag(key: string, value: string): void
  getIsolationScope(): { clear(): void }
  getCurrentScope(): { clear(): void }
  getDefaultIntegrations?: (options: Record<string, unknown>) => Array<{ name: string }>
}

function initializeMainSentry(): void {
  if ((!SENTRY_DSN && !SENTRY_STUB_PATH) || !shouldAllowSentryInEnv || mainSentryEnabled) return

  try {
    if (!mainSentry) {
      if (SENTRY_STUB_PATH) {
        mainSentry = createSentryStubRuntime(SENTRY_STUB_PATH) as MainSentryRuntimeModule
      } else {
        mainSentry = require('@sentry/electron/main') as MainSentryRuntimeModule
      }
    }

    const sentryRuntime = mainSentry
    const scrubString = (input: string): string => input.replaceAll(homeDir, '[home]')
    const integrations =
      sentryRuntime
        .getDefaultIntegrations?.({ sendDefaultPii: false })
        .filter((integration) => integration.name !== 'MainProcessSession') ?? []

    const initOptions = {
      dsn: SENTRY_DSN ?? 'stub://autodoc',
      environment: is.dev ? 'development' : 'production',
      release: `autodoc@${app.getVersion()}`,
      enabled: true,
      sendDefaultPii: false,
      integrations,
      beforeBreadcrumb: normalizeSentryBreadcrumb,
      beforeSend(event) {
        if (!analyticsConsentEnabled || !sentryEventCap.allow(event)) {
          return null
        }
        delete event.server_name
        return deepScrub(event, scrubString)
      }
    }

    sentryRuntime.init(initOptions)
    initSentryReporter(mainSentry as unknown as typeof import('@sentry/electron/main'))
    mainSentryEnabled = true
    logAutodocEvent({
      area: 'app',
      message: 'Sentry initialized',
      context: {
        environment: initOptions.environment,
        release: initOptions.release
      }
    })
    onMainSentryReady?.()
  } catch (err) {
    console.warn('Failed to initialize Sentry:', err)
    logAutodocEvent({
      area: 'app',
      level: 'warn',
      message: 'Sentry initialization failed',
      context: {
        error: err instanceof Error ? err.message : String(err)
      }
    })
  }
}

if (!gotSingleInstanceLock) {
  traceInstallPolicy('index: secondary instance exiting (lock failed)')
  // This exit must be visible in QA logs: flush the async log queue before dying, or
  // launch-failure investigations see nothing (log writes are queued and app.exit kills them).
  logAutodocEvent({
    area: 'app',
    level: 'warn',
    message:
      'single-instance lock unavailable; this launch is exiting (another AutoDoc process is running or still exiting)',
    context: { pid: process.pid, execPath: process.execPath }
  })
  void flushAutodocLogWrites()
    .catch(() => {})
    .finally(() => app.exit(0))
  // app.exit(0) may not terminate on macOS when app.whenReady() hasn't fired yet
  setTimeout(() => process.exit(0), 2000).unref()
} else {
  app.on('second-instance', (_event, argv, _workingDirectory, additionalData) => {
    void handleSecondInstanceLaunch(additionalData, argv)
      .then((handled) => {
        if (!handled) {
          focusMainWindow()
        }
      })
      .catch((error) => {
        console.warn('Failed to handle second AutoDoc launch:', error)
        focusMainWindow()
      })
  })
}

// Sentry must be initialized before the app 'ready' event fires —
// @sentry/electron v7 throws if init() runs after 'ready', which previously
// left Sentry permanently disabled in packaged builds. Consent is read here
// too (safe pre-ready: the prefs store only depends on
// app.getPath('userData'), which is available before 'ready') so early crash
// events from consenting users aren't dropped. The beforeSend hook still
// gates every outgoing event on analyticsConsentEnabled.
try {
  analyticsConsentEnabled = readInitialAnalyticsConsent() === true
  diagnosticLogUploadConsentEnabled = readInitialDiagnosticLogUploadConsent()
  syncDiagnosticLogUploadForErrors()
} catch (err) {
  console.warn('Failed to read initial diagnostics consent for Sentry:', err)
}
initializeMainSentry()

function createWindow(): void {
  // A window created while Electron is closing windows is never closed and abandons the quit.
  if (isShuttingDown()) return
  recordMainDiagnosticAction({ category: 'app', action: 'main_window_created' })
  const windowIcon = is.dev
    ? join(
        __dirname,
        process.platform === 'win32' ? '../../build/icon.ico' : '../../build/icon.png'
      )
    : undefined

  const mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 800,
    minHeight: 600,
    show: false,
    title: APP_NAME,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: windowBackgroundForAppearance(readInitialAppearance()),
    icon: windowIcon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  registerMainWindow(mainWindow)

  mainWindow.on('focus', () => onFeedbackWindowActive?.())
  mainWindow.on('show', () => onFeedbackWindowActive?.())
  mainWindow.on('restore', () => onFeedbackWindowActive?.())
  mainWindow.on('blur', () => onFeedbackWindowInactive?.())
  mainWindow.on('hide', () => onFeedbackWindowInactive?.())
  mainWindow.on('minimize', () => onFeedbackWindowInactive?.())

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  // Hide to tray instead of closing (unless user is quitting)
  mainWindow.on('close', (e) => {
    if (!isQuitting && !isE2E && !isRealSetupTest) {
      e.preventDefault()
      mainWindow.hide()
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return
  setMainUiLanguage(readInitialUiLanguage())
  refreshApplicationMenu()
  if (!(await warnIfUnsupportedMacOS())) return

  if (!skipInstalledApplicationPolicy && !(await enforceInstalledApplicationPolicy())) return
  logAutodocEvent({ area: 'app', message: 'startup: install policy passed; continuing launch' })

  const buildPermissionLogContext = (
    context?: Record<string, unknown>
  ): Record<string, unknown> => {
    const macBundleMetadata = getMacBundleMetadata()

    return {
      platform: process.platform,
      isPackaged: app.isPackaged,
      appName: app.getName(),
      appVersion: app.getVersion(),
      expectedAppId: EXPECTED_APP_ID,
      executablePath: app.getPath('exe'),
      appPath: app.getAppPath(),
      userDataPath: app.getPath('userData'),
      pid: process.pid,
      bundlePath: macBundleMetadata?.bundlePath ?? null,
      infoPlistPath: macBundleMetadata?.infoPlistPath ?? null,
      bundleIdentifier: macBundleMetadata?.bundleIdentifier ?? null,
      bundleName: macBundleMetadata?.bundleName ?? null,
      bundleDisplayName: macBundleMetadata?.bundleDisplayName ?? null,
      ...context
    }
  }

  const logPermissionEvent = (message: string, context?: Record<string, unknown>): void => {
    logAutodocEvent({
      area: 'app',
      message,
      context: buildPermissionLogContext(context)
    })
  }

  ipcMain.handle('app:get-speech-runtime-licenses', () => speechRuntimeLicenseNotices())

  ipcMain.handle('app:get-version', () => app.getVersion())
  ipcMain.handle('diagnostics:record-action', (_event, payload) => {
    recordRendererDiagnosticAction(payload)

    if (shouldLogRendererDiagnosticToAppLog(payload)) {
      logAutodocEvent({
        area: payload.category === 'recording' ? 'recording' : 'app',
        message: `renderer_diagnostic:${payload.action}`,
        context: buildPermissionLogContext({
          category: payload.category,
          details: payload.details ?? null
        })
      })
    }
  })
  ipcMain.handle('diagnostics:clear-trail', () => {
    clearDiagnosticTrail()
  })
  recordMainDiagnosticAction({ category: 'app', action: 'app_ready' })

  const prefsStore = new PrefsStore()
  const analyticsStateStore = new AnalyticsStateStore()
  analyticsStateStore.observeAppVersion(app.getVersion())
  registerAnalyticsIpc(analyticsStateStore)
  const runtimeContext = {
    platform: process.platform,
    arch: process.arch,
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node
  }
  let whisperContext: Record<string, unknown> = { ready: false, modelFilename: null }
  let ollamaContext: Record<string, unknown> = { ready: false, modelName: null }
  let calendarContext: Record<string, unknown> = {
    connected: false,
    providerCount: 0,
    accountCount: 0
  }

  const applyCurrentSentryContext = (): void => {
    setGlobalTag('platform', process.platform)
    setGlobalTag('arch', process.arch)
    setGlobalTag('app_version', app.getVersion())
    setGlobalTag('electron_version', process.versions.electron)
    setGlobalTag(
      'diagnostic_log_upload_consent',
      diagnosticLogUploadConsentEnabled ? 'enabled' : 'disabled'
    )
    setGlobalContext('runtime', runtimeContext)
    setGlobalContext('whisper', whisperContext)
    setGlobalContext('ollama', ollamaContext)
    setGlobalContext('calendar', calendarContext)
    setGlobalContext('privacy', {
      analyticsConsentEnabled,
      diagnosticLogUploadConsentEnabled
    })
  }
  onMainSentryReady = applyCurrentSentryContext
  if (mainSentryEnabled) {
    applyCurrentSentryContext()
  }

  const updateWhisperSentryContext = (context: Record<string, unknown>): void => {
    whisperContext = context
    applyCurrentSentryContext()
  }

  const updateOllamaSentryContext = (context: Record<string, unknown>): void => {
    ollamaContext = context
    applyCurrentSentryContext()
  }

  const updateCalendarSentryContext = (context: Record<string, unknown>): void => {
    calendarContext = context
    applyCurrentSentryContext()
  }

  const isExperimentalSpeakerDiarizationEnabled = (): boolean => {
    // Speaker diarization is intentionally hard-disabled for now, so release
    // builds skip bundling the pyannote/lightning runtime until we re-enable it.
    return false
  }

  const openSettingsFromUpdateNotification = (): void => {
    if (!focusMainWindow()) {
      createWindow()
    }

    const mainWindow = getMainWindow()
    if (!mainWindow) {
      return
    }

    const openSettings = (): void => {
      mainWindow.webContents.send('updater:open-settings')
    }

    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', openSettings)
      return
    }

    openSettings()
  }

  const notifyUpdateReadyIfHidden = (): void => {
    const mainWindow = getMainWindow()
    const isHidden = !mainWindow || !mainWindow.isVisible() || mainWindow.isMinimized()

    if (!isHidden || !Notification.isSupported()) {
      return
    }

    const notification = new Notification({
      title: tMain('update.readyTitle'),
      body: tMain('update.readyBody')
    })
    notification.on('click', openSettingsFromUpdateNotification)
    notification.show()
  }

  // Auto-updater
  if (!isE2E && !__AUTODOC_QA_BUILD__) {
    initAutoUpdater({
      recordUpdateDownload: (version) => {
        analyticsStateStore.recordPendingUpdateDownload(version)
      },
      getInstallBlockReason: () => getUpdateInstallBlockReason(),
      onInstallFailed: () => {
        cancelIdleUpdateInstall()
        isQuitting = false
        safeQuit.cancelPreparedQuit()
        restartOllamaIfStoppedForQuit()
      },
      prepareForInstall: () => {
        prepareIdleUpdateInstall()
        isQuitting = true
        safeQuit.allowQuit()
      },
      onUpdateDownloaded: notifyUpdateReadyIfHidden
    })
  }
  // Reminder that a recording kept running audio-only; opening AutoDoc shows the in-app banner.
  // Uses the app's own notification window like notes-ready and meeting detection, because
  // native toasts don't appear reliably on Windows (e.g. unregistered dev builds).
  ipcMain.on('recording:audio-only-reminder', (event, title: unknown, body: unknown) => {
    if (event.sender !== getMainWindow()?.webContents) return
    if (typeof title !== 'string' || typeof body !== 'string') return
    showNotificationWindow({
      title: title.slice(0, 200),
      body: body.slice(0, 500),
      primaryActionLabel: tMain('ui.openAutoDoc'),
      kind: 'audio-only-reminder',
      onPrimaryAction: () => {
        focusMainWindow()
      },
      onDismiss: () => {}
    })
  })
  ipcMain.handle('updater:get-status', () => getUpdateStatus())
  ipcMain.handle('updater:check', () => {
    if (!isE2E && !__AUTODOC_QA_BUILD__) {
      checkForUpdates()
    }
  })
  ipcMain.handle('updater:install', () => {
    const blockedReason = getUpdateInstallBlockReason()
    if (blockedReason) return { blockedReason }
    if (!isE2E && !__AUTODOC_QA_BUILD__) {
      installUpdate()
    }
    return {}
  })

  ipcMain.handle('permissions:check', async () => {
    if (isE2E) {
      const permissions = getE2EPermissions()
      logPermissionEvent('permissions_check_e2e', permissions)
      return permissions
    }

    if (process.platform === 'darwin') {
      const microphoneStatus = systemPreferences.getMediaAccessStatus('microphone')
      const screenStatus = systemPreferences.getMediaAccessStatus('screen')
      const microphone = microphoneStatus === 'granted'
      const screen = screenStatus === 'granted'
      logPermissionEvent('permissions_check_completed', {
        microphoneStatus,
        screenStatus,
        microphoneGranted: microphone,
        screenGranted: screen
      })
      return { screen, microphone }
    }

    if (process.platform === 'win32') {
      const microphoneStatus = systemPreferences.getMediaAccessStatus('microphone')
      const microphone = microphoneStatus !== 'denied' && microphoneStatus !== 'restricted'
      logPermissionEvent('permissions_check_windows_completed', {
        microphoneStatus,
        microphoneGranted: microphone,
        screenGranted: true
      })
      return { screen: true, microphone }
    }

    logPermissionEvent('permissions_check_non_darwin_default_granted')
    return { screen: true, microphone: true }
  })

  ipcMain.handle('permissions:request-microphone-access', async () => {
    if (isE2E) {
      const granted = requestE2EMicrophoneAccess()
      logPermissionEvent('microphone_access_request_e2e_completed', { granted })
      return granted
    }

    if (process.platform === 'darwin') {
      try {
        const preRequestStatus = systemPreferences.getMediaAccessStatus('microphone')
        logPermissionEvent('microphone_access_request_started', { preRequestStatus })
        const granted = await systemPreferences.askForMediaAccess('microphone')
        const postRequestStatus = systemPreferences.getMediaAccessStatus('microphone')
        logPermissionEvent('microphone_access_request_completed', {
          granted,
          preRequestStatus,
          postRequestStatus
        })
        return granted
      } catch (error) {
        console.warn('Failed to request macOS microphone access:', error)
        logAutodocFailure({
          area: 'app',
          message: 'microphone_access_request_failed',
          error,
          context: buildPermissionLogContext({
            preRequestStatus: systemPreferences.getMediaAccessStatus('microphone')
          })
        })
        return false
      }
    }

    if (process.platform === 'win32') {
      const microphoneStatus = systemPreferences.getMediaAccessStatus('microphone')
      const granted = microphoneStatus !== 'denied' && microphoneStatus !== 'restricted'
      logPermissionEvent('microphone_access_request_windows_status_checked', {
        microphoneStatus,
        granted
      })
      return granted
    }

    logPermissionEvent('microphone_access_request_non_darwin_default_granted')
    return true
  })

  registerPermissionSettingsIpc({
    isE2E,
    isTrustedSender: (sender) => getMainWindow()?.webContents === sender,
    openExternal: (url) => shell.openExternal(url),
    log: logPermissionEvent
  })

  const calendarManager = new CalendarManager()
  const publishCalendarEvents = registerCalendarIpc(
    calendarManager,
    (events) => {
      cachedEvents = events
      updateTrayMenu()
    },
    (connected) => {
      updateCalendarSentryContext({
        connected,
        providerCount: connected
          ? new Set(calendarManager.getAccounts().map((account) => account.provider)).size
          : 0,
        accountCount: calendarManager.getAccounts().length
      })
    }
  )

  const recordingService = new RecordingService()

  let recordingMediaBaseUrl: string | null = null
  try {
    const port = await startRecordingMediaHttpServer(() => recordingService.getRecordingsBaseDir())
    recordingMediaBaseUrl = `http://127.0.0.1:${port}`
  } catch {
    // Failure already reported via logAutodocFailure inside startRecordingMediaHttpServer
  }

  ipcMain.handle('recording:get-media', async (_event, meetingId: string) => {
    const baseDir = recordingService.getRecordingsBaseDir()
    const meetingDir = join(baseDir, meetingId)
    const videoPath = join(meetingDir, 'screen.webm')
    const micPath = join(meetingDir, 'mic.webm')
    const systemPath = join(meetingDir, 'system.webm')
    const legacyAudioPath = join(meetingDir, 'audio.webm')
    const metadata = await readMetadata(meetingDir)
    const videoStatus = metadata?.videoStatus
    const hasVideoFile = await stat(videoPath)
      .then(() => true)
      .catch(() => false)
    const hasVideo = videoStatus === 'processing' ? false : hasVideoFile
    const hasMicAudio = await stat(micPath)
      .then(() => true)
      .catch(() => false)
    const hasSystemAudio = await stat(systemPath)
      .then(() => true)
      .catch(() => false)
    const hasLegacyAudio = await stat(legacyAudioPath)
      .then(() => true)
      .catch(() => false)
    const audioFile = hasSystemAudio
      ? 'system.webm'
      : hasMicAudio
        ? 'mic.webm'
        : hasLegacyAudio
          ? 'audio.webm'
          : undefined
    return {
      hasVideo,
      hasAudio: Boolean(audioFile),
      audioFile,
      videoStatus,
      mediaBaseUrl: recordingMediaBaseUrl ?? undefined
    }
  })

  ipcMain.handle(
    'recording:report-media-player-error',
    (_event, payload: RecordingMediaPlayerErrorReport) => {
      logAutodocFailure({
        area: 'recording',
        message: 'Renderer media element error (video/audio)',
        meetingId: payload.meetingId,
        context: { surface: 'renderer', ...payload }
      })
    }
  )

  const whisperManager = new WhisperManager()
  bindWindowsMultilingualReadiness({ whisperManager })
  bindMeetingLanguagePreferenceStore(prefsStore)
  bindWindowsNotesModelSource(
    () => {
      const profile = whisperManager.getWindowsProcessingProfile()
      return profile ? { id: profile.id, hardware: profile.hardware } : null
    },
    () => whisperManager.getEffectiveWindowsProcessingProfile()
  )
  const localProcessingCoordinator = new LocalProcessingCoordinator(async () => {
    if (process.platform === 'darwin') {
      return (
        (await whisperManager.getEffectiveMacProcessingProfile())?.serializeLocalProcessing === true
      )
    }

    if (process.platform === 'win32') {
      const profile = await whisperManager.getEffectiveWindowsProcessingProfile()
      if (!profile) {
        return false
      }
      if (profile.id === 'win-low-spec') {
        return true
      }
      return profile.serializeLocalProcessing
    }

    return false
  })
  const audioConverter = new AudioConverter()
  const diarizationService =
    isE2E || isExperimentalSpeakerDiarizationEnabled() ? new DiarizationService() : null
  const transcriptionService = new TranscriptionService(
    whisperManager,
    audioConverter,
    recordingService.getRecordingsBaseDir(),
    calendarManager,
    (meetingId) => {
      const state = recordingService.getState()
      return state.isRecording && state.meetingId === meetingId
    },
    diarizationService,
    isExperimentalSpeakerDiarizationEnabled,
    localProcessingCoordinator,
    () => whisperManager.getEffectiveWindowsProcessingProfile()
  )
  shutdownTranscriptionWorker = () => transcriptionService.shutdown()
  ollamaManager = new OllamaManager({
    retainLowSpecModel: async () => {
      if (process.platform !== 'win32') return false
      const profile = await whisperManager.getEffectiveWindowsProcessingProfile()
      return (
        profile != null &&
        selectWindowsProcessingProfile(profile.hardware, 'cpu').notesModel ===
          LOW_SPEC_MAC_OLLAMA_MODEL
      )
    },
    resolveModel: async () => {
      if (process.platform === 'win32') {
        return (
          (await whisperManager.getEffectiveWindowsProcessingProfile())?.notesModel ??
          DEFAULT_OLLAMA_MODEL
        )
      }
      return (
        (await whisperManager.getEffectiveMacProcessingProfile())?.notesModel ??
        DEFAULT_OLLAMA_MODEL
      )
    }
  })
  const managedOllamaManager = ollamaManager
  if (process.env.AUTODOC_TEST_NOTES_CPU === '1') {
    managedOllamaManager.latchCpuAccelerator('dev-only CPU notes validation')
  }

  // Mutable state tracking Ollama setup progress
  const ollamaSetupState: OllamaSetupStatus = isE2E
    ? getE2EOllamaStatus()
    : { phase: 'starting', percent: 0 }
  let lastSuccessfulOllamaPhase: OllamaSetupStatus['phase'] = isE2E
    ? ollamaSetupState.phase
    : 'starting'

  function broadcastOllamaStatus(): void {
    updateOllamaSentryContext({
      ready: ollamaSetupState.phase === 'ready',
      modelName: managedOllamaManager.getModel(),
      phase: ollamaSetupState.phase,
      failedStep: ollamaSetupState.failedStep ?? null
    })
    const windows = BrowserWindow.getAllWindows()
    for (const win of windows) {
      win.webContents.send('ollama:setup-progress', { ...ollamaSetupState })
    }
  }

  managedOllamaManager.on('download-start', () => {
    lastSuccessfulOllamaPhase = 'downloading'
    ollamaSetupState.phase = 'downloading'
    ollamaSetupState.percent = 0
    delete ollamaSetupState.error
    delete ollamaSetupState.failedStep
    broadcastOllamaStatus()
  })

  managedOllamaManager.on('download-progress', (data: { percent: number }) => {
    lastSuccessfulOllamaPhase = 'downloading'
    ollamaSetupState.phase = 'downloading'
    ollamaSetupState.percent = data.percent
    delete ollamaSetupState.error
    delete ollamaSetupState.failedStep
    broadcastOllamaStatus()
  })

  managedOllamaManager.on('download-complete', () => {
    lastSuccessfulOllamaPhase = 'downloading'
    ollamaSetupState.phase = 'downloading'
    ollamaSetupState.percent = 100
    delete ollamaSetupState.error
    delete ollamaSetupState.failedStep
    broadcastOllamaStatus()
  })

  managedOllamaManager.on('pull-start', (model: string) => {
    lastSuccessfulOllamaPhase = 'pulling'
    ollamaSetupState.phase = 'pulling'
    ollamaSetupState.percent = 0
    ollamaSetupState.pullModel = model
    delete ollamaSetupState.error
    delete ollamaSetupState.failedStep
    broadcastOllamaStatus()
  })

  managedOllamaManager.on('pull-progress', (data: { percent: number; model?: string }) => {
    lastSuccessfulOllamaPhase = 'pulling'
    ollamaSetupState.phase = 'pulling'
    ollamaSetupState.percent = data.percent
    if (data.model) {
      ollamaSetupState.pullModel = data.model
    }
    delete ollamaSetupState.error
    delete ollamaSetupState.failedStep
    broadcastOllamaStatus()
  })

  // Set while the notes model is known not to load; the status stays failed until the
  // user retries, instead of reporting ready just because the serve answers.
  let ollamaModelLoadLatched = false
  let ollamaHasBeenReady = false

  const markOllamaSetupReady = (): void => {
    if (ollamaModelLoadLatched) {
      if (ollamaSetupState.phase !== 'error') {
        ollamaSetupState.phase = 'error'
        ollamaSetupState.percent = 0
        ollamaSetupState.error = OLLAMA_MODEL_LOAD_FAILED_MESSAGE
        ollamaSetupState.failedStep = 'model_load'
        broadcastOllamaStatus()
      }
      return
    }
    ollamaHasBeenReady = true
    lastSuccessfulOllamaPhase = 'ready'
    ollamaSetupState.phase = 'ready'
    ollamaSetupState.percent = 100
    delete ollamaSetupState.pullModel
    delete ollamaSetupState.error
    delete ollamaSetupState.failedStep
    broadcastOllamaStatus()
  }

  managedOllamaManager.on('pull-complete', () => {
    markOllamaSetupReady()
  })

  const markOllamaSetupStarting = (): void => {
    lastSuccessfulOllamaPhase = 'starting'
    ollamaSetupState.phase = 'starting'
    ollamaSetupState.percent = 0
    delete ollamaSetupState.error
    delete ollamaSetupState.failedStep
    broadcastOllamaStatus()
  }

  const markOllamaSetupFailed = (
    err: unknown,
    failedStep?: OllamaSetupStatus['failedStep']
  ): void => {
    // A start cancelled by stop() or quit is not a failure; leave the setup state alone.
    if (isOllamaStartCancelledError(err)) return
    ollamaSetupState.phase = 'error'
    ollamaSetupState.percent = 0
    ollamaSetupState.error = err instanceof Error ? err.message : String(err)
    ollamaSetupState.failedStep =
      failedStep ?? (lastSuccessfulOllamaPhase === 'error' ? 'starting' : lastSuccessfulOllamaPhase)
    broadcastOllamaStatus()
    reportOllamaSetupFailure(err, ollamaSetupState.failedStep)
    console.error('Failed to start Ollama:', err)
  }

  const windowsOllamaSetupCoordinator =
    process.platform === 'win32'
      ? new OllamaSetupCoordinator(managedOllamaManager, {
          retryDelaysMs: WINDOWS_OLLAMA_SETUP_RETRY_DELAYS_MS,
          onAttemptStart: (attempt) => {
            logAutodocEvent({
              area: 'ollama',
              message: 'ollama setup attempt started',
              context: { attempt }
            })
            markOllamaSetupStarting()
          },
          onFinalError: markOllamaSetupFailed,
          isCancellationError: isOllamaStartCancelledError
        })
      : null

  let ollamaRecoveryPromise: Promise<void> | null = null

  // `force` is honored only by the Windows setup coordinator; the non-Windows
  // path keeps its existing single recovery flow unchanged. `userInitiated` marks an
  // explicit user retry, which re-enables recovery after a model-load failure.
  const startOllama = (
    options: { force?: boolean; userInitiated?: boolean } = {}
  ): Promise<void> => {
    if (options.userInitiated) {
      ollamaRuntimeRecovery.clearModelLoadLatch()
      ollamaBackgroundRecovery.resetBudget()
    }
    if (windowsOllamaSetupCoordinator) {
      return windowsOllamaSetupCoordinator.ensureRunning(options).then(() => {
        markOllamaSetupReady()
      })
    }

    if (ollamaRecoveryPromise) return ollamaRecoveryPromise

    managedOllamaManager.resetReady()
    markOllamaSetupStarting()

    ollamaRecoveryPromise = managedOllamaManager
      .startAndPull()
      .then(() => {
        markOllamaSetupReady()
      })
      .catch((err) => {
        markOllamaSetupFailed(err)
        throw err
      })
      .finally(() => {
        ollamaRecoveryPromise = null
      })
    return ollamaRecoveryPromise
  }

  const ensureOllamaRunning = (
    options: { force?: boolean; userInitiated?: boolean } = {}
  ): void => {
    void startOllama(options).catch(() => {})
  }

  // The quit was abandoned: bring back what the quit-time cleanup took down, and resume notes
  // jobs it left pending.
  restartOllamaIfStoppedForQuit = () => {
    if (!managedOllamaManager.hasStoppedForQuit()) {
      recoverPendingWork()
      return
    }
    logAutodocEvent({ area: 'ollama', message: 'quit abandoned; restarting ollama' })
    // Let the stop settle first, and drop the cancelled start it left behind (macOS startOllama
    // would return that rejected promise and ignore force), then start fresh.
    void managedOllamaManager.stopForQuit().then(async () => {
      await ollamaRecoveryPromise?.catch(() => {})
      // Another quit began while the stop settled; do not bring Ollama back.
      if (isQuitting) return
      // Recover pending work after the start settles, so the notes jobs it enqueues find a
      // started (or failed) Ollama rather than a stopped one.
      void startOllama({ force: true })
        .catch(() => {})
        .finally(() => recoverPendingWork())
    })
  }

  const broadcastSegmentationDiagnostic = (payload: SegmentationDiagnosticPayload): void => {
    const windows = BrowserWindow.getAllWindows()
    for (const win of windows) {
      win.webContents.send('segmentation:diagnostic-event', payload)
    }
  }

  const createOllamaProvider = (): OllamaProvider =>
    new OllamaProvider(managedOllamaManager.getBaseUrl(), managedOllamaManager.getModel(), {
      onTelemetry: broadcastSegmentationDiagnostic,
      maybeRecycleRunner: async (meetingId?: string) => {
        await managedOllamaManager.maybeRecycleBloatedRunners(meetingId, { betweenChunks: true })
      },
      recoverRuntimeOnce: () => recoverUnhealthyOllamaRuntime(),
      onModelLoadFailure: (message) => ollamaRuntimeRecovery.reportModelLoadFailure(message),
      snapshotRunners: () => managedOllamaManager.snapshotManagedRunners()
    })
  const ollamaProvider = createOllamaProvider()
  // Windows jobs bind their model through scan, retries and unload. Keep the
  // existing shared-provider behavior on macOS and Linux.
  const notesOllamaProvider = process.platform === 'win32' ? createOllamaProvider() : ollamaProvider
  managedOllamaManager.on('notes-model-plan', (plan: { usingLegacyFallback: boolean }) => {
    if (plan.usingLegacyFallback && prefsStore.isOnboardingComplete()) {
      prefsStore.setNotesEngineUpgradeEligible(true)
    }
  })
  managedOllamaManager.on('model-selected', (model: string) => {
    ollamaProvider.setModel(model)
    updateOllamaSentryContext({
      ready: ollamaSetupState.phase === 'ready',
      modelName: model,
      phase: ollamaSetupState.phase,
      failedStep: ollamaSetupState.failedStep ?? null
    })
  })
  const ollamaReadiness = windowsOllamaSetupCoordinator ?? managedOllamaManager
  const waitUntilOllamaReady = async (): Promise<void> => {
    const lifecycleEpoch = managedOllamaManager.captureLifecycleEpoch()
    managedOllamaManager.assertLifecycleEpoch(lifecycleEpoch)
    await ollamaReadiness.waitUntilReady()
    managedOllamaManager.assertLifecycleEpoch(lifecycleEpoch)
    if (
      windowsOllamaSetupCoordinator &&
      (await managedOllamaManager.isServerRunning()) &&
      (await managedOllamaManager.hasUsableNotesModel())
    ) {
      managedOllamaManager.assertLifecycleEpoch(lifecycleEpoch)
      markOllamaSetupReady()
    }
  }
  const ollamaRuntimeRecovery = createOllamaRuntimeRecovery({
    manager: managedOllamaManager,
    markSetupStarting: markOllamaSetupStarting,
    markSetupReady: markOllamaSetupReady,
    markSetupFailed: markOllamaSetupFailed,
    isCancellationError: isOllamaStartCancelledError,
    onLatchChange: (latched) => {
      ollamaModelLoadLatched = latched
    }
  })
  const recoverUnhealthyOllamaRuntime = (): Promise<void> => ollamaRuntimeRecovery.recover()
  const postWakePolicy = getOllamaPostWakePolicy()
  const ensureOllamaRunningIfNeeded = async (): Promise<void> => {
    const lifecycleEpoch = managedOllamaManager.captureLifecycleEpoch()
    try {
      managedOllamaManager.assertLifecycleEpoch(lifecycleEpoch)
    } catch {
      return
    }
    const onAlreadyRunningAfterWake = (): void => {
      if (windowsOllamaSetupCoordinator) {
        ensureOllamaRunning()
      } else {
        markOllamaSetupReady()
      }
    }
    try {
      await runOllamaWakeCheck({
        isBackgroundRestartPaused: () =>
          postWakePolicy.pauseEnabled && areBackgroundOllamaRestartsPaused(),
        isServerRunning: async () => {
          try {
            const running = await managedOllamaManager.isServerRunning()
            managedOllamaManager.assertLifecycleEpoch(lifecycleEpoch)
            return running
          } catch (error) {
            if (isOllamaStartCancelledError(error)) throw error
            logAutodocFailure({
              area: 'ollama',
              message: 'Failed to check Ollama after system resume',
              error
            })
            throw error
          }
        },
        onAlreadyRunning: onAlreadyRunningAfterWake,
        startIfNeeded: async () => {
          // A serve still discovering GPUs is healthy; wait for it instead of replacing it.
          if (
            managedOllamaManager.isServeStarting() &&
            (await managedOllamaManager.waitForStartingServe())
          ) {
            onAlreadyRunningAfterWake()
            return
          }
          await startOllama({ force: true })
        }
      })
    } catch (error) {
      if (isOllamaStartCancelledError(error)) return
      throw error
    }
  }
  const isOllamaLifecycleEpochCurrent = (epoch: number): boolean => {
    try {
      managedOllamaManager.assertLifecycleEpoch(epoch)
      return true
    } catch {
      return false
    }
  }
  ollamaPostWakeScheduler = createOllamaPostWakeScheduler({
    checkOllama: ensureOllamaRunningIfNeeded,
    isServerRunning: () => managedOllamaManager.isServerRunning(),
    isServeStarting: () => managedOllamaManager.isServeStarting(),
    waitForStartingServe: () => managedOllamaManager.waitForStartingServe(),
    captureEpoch: () => managedOllamaManager.captureLifecycleEpoch(),
    isEpochCurrent: isOllamaLifecycleEpochCurrent,
    isPaused: postWakePolicy.pauseEnabled ? areBackgroundOllamaRestartsPaused : undefined,
    delayMs: postWakePolicy.delayMs,
    retryDelaysMs: postWakePolicy.retryDelaysMs,
    readyHoldMs: postWakePolicy.readyHoldMs,
    onWakeSucceeded: postWakePolicy.pauseEnabled ? recordOllamaPostWakeCheckSucceeded : undefined,
    onWakeFailed: postWakePolicy.pauseEnabled ? recordOllamaPostWakeCheckFailed : undefined
  })
  const scheduleOllamaCheckAfterWake = (): void => {
    if (isQuitting) return
    ollamaPostWakeScheduler?.scheduleAfterWake()
  }
  const shouldDeferOllamaRestart = (): boolean =>
    isOllamaPostWakeSchedulerActive(ollamaPostWakeScheduler) ||
    (postWakePolicy.pauseEnabled && areBackgroundOllamaRestartsPaused())
  const ollamaBackgroundRecovery = createOllamaBackgroundRecovery({
    isServerRunning: () => managedOllamaManager.isServerRunning(),
    isStarting: () =>
      managedOllamaManager.isServeStarting() ||
      (windowsOllamaSetupCoordinator?.isSetupInFlight() ?? ollamaRecoveryPromise !== null),
    captureEpoch: () => managedOllamaManager.captureLifecycleEpoch(),
    isEpochCurrent: isOllamaLifecycleEpochCurrent,
    shouldDefer: () => isQuitting || ollamaModelLoadLatched || shouldDeferOllamaRestart(),
    start: () => startOllama({ force: true })
  })
  managedOllamaManager.on('unexpected-exit', () => ollamaBackgroundRecovery.scheduleAfterExit())
  const segmentationOllamaReadiness = {
    waitUntilReady: waitUntilOllamaReady,
    ...(process.platform === 'win32'
      ? {
          beginNotesGeneration: () => managedOllamaManager.beginNotesGeneration(),
          endNotesGeneration: () => managedOllamaManager.endNotesGeneration(),
          prepareModelForGeneration: async (preferredModel?: string) =>
            (await managedOllamaManager.ensureNotesModelReady(preferredModel)).activeModel
        }
      : {}),
    isServerRunning: () => managedOllamaManager.isServerRunning(),
    isReadyForGeneration: async (model?: string) =>
      (await managedOllamaManager.isServerRunning()) &&
      (await (process.platform === 'win32'
        ? managedOllamaManager.hasUsableNotesModel(model)
        : managedOllamaManager.hasUsableNotesModel())),
    recoverUnhealthyRuntime: recoverUnhealthyOllamaRuntime,
    reapLeftoverRunners: (reason?: string, meetingId?: string) =>
      managedOllamaManager.reapLeftoverRunners(reason, meetingId),
    recycleBloatedRunners: (_reason?: string, meetingId?: string) =>
      managedOllamaManager.maybeRecycleBloatedRunners(meetingId),
    getNotesAccelerator: () => managedOllamaManager.getNotesAccelerator()
  }
  const ollamaRuntime: Required<OllamaRuntime> = {
    beginInteractiveRequest: () => managedOllamaManager.beginInteractiveRequest(),
    waitUntilReady: waitUntilOllamaReady,
    isServerRunning: () => managedOllamaManager.isServerRunning(),
    getBaseUrl: () => managedOllamaManager.getBaseUrl(),
    getAskAiModel: () => managedOllamaManager.getAskAiModel(),
    getAskAiAvailability: () => managedOllamaManager.getAskAiAvailability(),
    resolveAskAiAvailability: () => managedOllamaManager.resolveAskAiAvailability(),
    on: (event, listener) => managedOllamaManager.on(event, listener)
  }
  const segmentationService = new SegmentationService(
    notesOllamaProvider,
    segmentationOllamaReadiness,
    recordingService.getRecordingsBaseDir(),
    localProcessingCoordinator,
    () => whisperManager.getMacProcessingProfile(),
    () => whisperManager.getEffectiveMacProcessingProfile(),
    () => whisperManager.getWindowsProcessingProfile(),
    () => whisperManager.getEffectiveWindowsProcessingProfile()
  )
  ipcMain.handle(
    'app:get-runtime-info',
    (): AppRuntimeInfo => ({
      appVersion: app.getVersion(),
      platform: isE2E ? getE2EPlatform() : process.platform,
      arch: process.arch,
      officialBuild: isOfficialAutoDocBuild(),
      qaBuild: __AUTODOC_QA_BUILD__,
      buildChannel: __AUTODOC_QA_BUILD__
        ? 'qa'
        : is.dev
          ? 'development'
          : isOfficialAutoDocBuild()
            ? 'official'
            : 'custom',
      storagePath: app.getPath('userData'),
      whisperModel: whisperManager.getModelName(),
      transcriptionBackend: whisperManager.getTranscriptionBackend(),
      ollamaModel: managedOllamaManager.getModel(),
      ...getRuntimeAnalyticsHardware(whisperManager)
    })
  )
  ipcMain.handle('app:get-storage-info', async (): Promise<AppStorageInfo> => {
    return await getAppStorageInfo()
  })
  ipcMain.handle('app:clear-downloaded-components', async (): Promise<AppStorageInfo> => {
    logAutodocEvent({
      area: 'app',
      message: 'app:clear-downloaded-components requested',
      context: {
        diagnostics: await getStorageDiagnostics({
          whisperBinaryPath: whisperManager.getWhisperPath(),
          ffmpegPath: whisperManager.getFfmpegPath(),
          whisperModelPath: whisperManager.getModelPath()
        })
      }
    })
    managedOllamaManager.stop()
    ollamaPostWakeScheduler?.clearPending()
    managedOllamaManager.resetReady()
    await clearDownloadedComponents()
    logAutodocEvent({
      area: 'app',
      message: 'app:clear-downloaded-components completed',
      context: {
        diagnostics: await getStorageDiagnostics({
          whisperBinaryPath: whisperManager.getWhisperPath(),
          ffmpegPath: whisperManager.getFfmpegPath(),
          whisperModelPath: whisperManager.getModelPath()
        })
      }
    })
    return await getAppStorageInfo()
  })
  ipcMain.handle('app:reset-local-data', (): void => {
    if (recordingService.getState().isRecording) {
      throw new Error('Stop the current recording before deleting local AutoDoc data.')
    }

    managedOllamaManager.stop()
    ollamaPostWakeScheduler?.clearPending()
    managedOllamaManager.resetReady()

    void getStorageDiagnostics({
      whisperBinaryPath: whisperManager.getWhisperPath(),
      ffmpegPath: whisperManager.getFfmpegPath(),
      whisperModelPath: whisperManager.getModelPath()
    })
      .then((diagnostics) => {
        logAutodocEvent({
          area: 'app',
          message: 'app:reset-local-data requested',
          context: {
            diagnostics,
            testUserDataDir: testUserDataDir ?? null,
            isE2E,
            isRealSetupTest
          }
        })
      })
      .catch(() => {})

    if (process.platform === 'win32' && isE2E && testUserDataDir) {
      const userDataPath = app.getPath('userData')
      const targetPaths = getResetLocalDataTargets({
        userDataPath,
        appDataPath: app.getPath('appData'),
        testUserDataDir,
        isE2E,
        isRealSetupTest,
        isQABuild: __AUTODOC_QA_BUILD__
      })
      // In Windows-hosted E2E runs, deleting the temp profile after process exit
      // avoids relaunching an unmanaged second app instance that Playwright can't own.
      clearWindowsE2ETestUserDataContents(userDataPath)
      scheduleWindowsE2ETestResetCleanup(targetPaths)
      setTimeout(() => app.exit(0), 100)
      return
    }

    const relaunchArgs = process.argv.slice(1).filter((arg) => arg !== RESET_LOCAL_DATA_ARG)

    app.relaunch({ args: [...relaunchArgs, RESET_LOCAL_DATA_ARG] })
    setTimeout(() => app.exit(0), 100)
  })
  let pendingRecoveryPromise: Promise<unknown> | null = null
  let recoverInterruptedRecordings: () => Promise<void> = async () => {}

  const recoverPendingWork = (): void => {
    if (pendingRecoveryPromise || isQuitting) return

    pendingRecoveryPromise = (async () => {
      await recoverInterruptedRecordings()
      if (isE2E && process.env.AUTODOC_E2E_SKIP_LOCAL_PROCESSING === '1') return
      await Promise.all([
        transcriptionService.scanAndEnqueuePending(),
        segmentationService.scanAndEnqueuePending()
      ])
    })()
      .catch((err) => {
        logAutodocFailure({
          area: 'app',
          message: 'Pending meeting recovery failed',
          error: err
        })
        console.error('Pending meeting recovery failed:', err)
      })
      .finally(() => {
        pendingRecoveryPromise = null
      })
  }

  transcriptionService.onComplete((meetingId) => {
    segmentationService.enqueue(meetingId)
  })
  const pendingReprocessNotificationMeetingIds = new Set<string>()
  const markReprocessNotificationPending = (meetingId: string): void => {
    pendingReprocessNotificationMeetingIds.add(meetingId)
  }
  const maybeStartDevTranscriptionRetry = (): void => {
    const meetingId = process.env.AUTODOC_TEST_RETRY_TRANSCRIPTION_MEETING_ID?.trim()
    if (!meetingId) return
    void (async () => {
      try {
        await waitUntilOllamaReady()
        if (pendingRecoveryPromise) {
          await pendingRecoveryPromise
        }
        markReprocessNotificationPending(meetingId)
        logAutodocEvent({
          area: 'transcription',
          message: 'dev-only transcription retry starting',
          meetingId,
          context: {
            cpuLatch: process.env.AUTODOC_TEST_NOTES_CPU === '1',
            tightWriter: isTightWriterEnabled(),
            losslessPresentation: shouldUseLosslessPresentation(),
            scanPolicy: process.env.AUTODOC_TEST_NOTES_SCAN_POLICY ?? null,
            captureDir: process.env.AUTODOC_TEST_NOTES_CAPTURE_DIR ?? null
          }
        })
        if (process.platform === 'win32') {
          transcriptionService.retry(meetingId, 'reprocess')
        } else {
          transcriptionService.retry(meetingId)
        }
      } catch (error) {
        logAutodocFailure({
          area: 'transcription',
          message: 'dev-only transcription retry failed to start',
          meetingId,
          error
        })
      }
    })()
  }
  const maybeStartDevNotesRetry = (): void => {
    if (process.env.AUTODOC_TEST_RETRY_TRANSCRIPTION_MEETING_ID?.trim()) return
    const meetingId = process.env.AUTODOC_TEST_RETRY_NOTES_MEETING_ID?.trim()
    if (!meetingId) return
    void (async () => {
      try {
        await waitUntilOllamaReady()
        if (pendingRecoveryPromise) {
          await pendingRecoveryPromise
        }
        const requestedModel = process.env.AUTODOC_TEST_NOTES_MODEL?.trim()
        if (requestedModel) {
          await ollamaManager?.pullModel(requestedModel)
        }
        markReprocessNotificationPending(meetingId)
        logAutodocEvent({
          area: 'segmentation',
          message: 'dev-only notes retry starting',
          meetingId,
          context: {
            cpuLatch: process.env.AUTODOC_TEST_NOTES_CPU === '1',
            numCtxOverride: process.env.AUTODOC_TEST_NOTES_NUM_CTX ?? null,
            chunkCharsOverride: process.env.AUTODOC_TEST_NOTES_CHUNK_CHARS ?? null,
            compactWriter: process.env.AUTODOC_TEST_NOTES_COMPACT === '1',
            tightWriter: isTightWriterEnabled(),
            losslessPresentation: shouldUseLosslessPresentation(),
            writerGrounding: shouldSanitizeWindowsWriterRecords(),
            wholeMeetingBudget: process.env.AUTODOC_TEST_NOTES_WHOLE_MEETING_BUDGET === '1',
            scanPolicy: process.env.AUTODOC_TEST_NOTES_SCAN_POLICY ?? null,
            captureDir: process.env.AUTODOC_TEST_NOTES_CAPTURE_DIR ?? null,
            notesModel: process.env.AUTODOC_TEST_NOTES_MODEL ?? null,
            numBatch: process.env.AUTODOC_TEST_NOTES_NUM_BATCH ?? null,
            numThread: process.env.AUTODOC_TEST_NOTES_NUM_THREAD ?? null,
            shortPrompt: process.env.AUTODOC_TEST_NOTES_SHORT_PROMPT === '1',
            skipScanRewrites: process.env.AUTODOC_TEST_NOTES_SKIP_SCAN_REWRITES === '1'
          }
        })
        segmentationService.retry(meetingId)
      } catch (error) {
        logAutodocFailure({
          area: 'segmentation',
          message: 'dev-only notes retry failed to start',
          meetingId,
          error
        })
      }
    })()
  }
  let githubStarPromptService: GithubStarPromptService | null = null
  segmentationService.onComplete((meetingId) => {
    refreshAskAiPassageIndex('notes')
    void githubStarPromptService?.recordCompletedMeeting(meetingId)
    const allowRepeat = pendingReprocessNotificationMeetingIds.has(meetingId)
    void notifyNotesReady(recordingService.getRecordingsBaseDir(), meetingId, { allowRepeat })
      .catch((err) => {
        logAutodocFailure({
          area: 'segmentation',
          message: 'Failed to show notes ready notification',
          error: err,
          meetingId
        })
      })
      .finally(() => {
        if (allowRepeat) {
          pendingReprocessNotificationMeetingIds.delete(meetingId)
        }
      })
  })

  let cachedEvents: import('../shared/types').CalendarEvent[] = []

  const detectionService = new DetectionService(
    recordingService,
    () => cachedEvents,
    // Same path as the tray Stop: the renderer runs its normal stop and the meeting is kept.
    () => flushRecordingForQuit()
  )

  ipcMain.handle('detection:dismiss', () => {
    detectionService.dismissPrompt()
  })
  ipcMain.handle('detection:source-selection-required', (_event, requestId: number) => {
    if (getMainWindow()?.webContents !== _event.sender) return
    detectionService.showSourceSelectionPrompt(requestId)
  })
  ipcMain.handle('detection:auto-record-started', (_event, requestId: number) => {
    if (getMainWindow()?.webContents !== _event.sender) return
    detectionService.showAutoRecordStartedNotice(requestId)
  })
  registerDetectionMeetingIpc(detectionService, () => getMainWindow()?.webContents)

  const whisperEngineSetupState: WhisperSetupStatus = { phase: 'checking', percent: 0 }
  const isSpeakerDiarizationSetupEnabled = (): boolean =>
    isE2E || isExperimentalSpeakerDiarizationEnabled()
  const diarizationSetupState: DiarizationSetupStatus = isSpeakerDiarizationSetupEnabled()
    ? isE2E
      ? { phase: 'ready', percent: 100 }
      : { phase: 'checking', percent: 0 }
    : { phase: 'ready', percent: 100 }
  let lastSuccessfulWhisperPhase: WhisperSetupStatus['phase'] = 'checking'
  let lastSuccessfulDiarizationPhase: DiarizationSetupStatus['phase'] =
    isSpeakerDiarizationSetupEnabled() ? (isE2E ? 'ready' : 'checking') : 'ready'
  const getWhisperFailedStep = (): WhisperSetupStatus['failedStep'] =>
    lastSuccessfulWhisperPhase === 'downloading-ffmpeg' ||
    lastSuccessfulWhisperPhase === 'downloading-model' ||
    lastSuccessfulWhisperPhase === 'ready'
      ? lastSuccessfulWhisperPhase
      : 'downloading-whisper'

  const getDiarizationFailedStep = (): DiarizationSetupStatus['failedStep'] =>
    lastSuccessfulDiarizationPhase === 'installing-speaker-id' ||
    lastSuccessfulDiarizationPhase === 'downloading-speaker-model' ||
    lastSuccessfulDiarizationPhase === 'ready'
      ? lastSuccessfulDiarizationPhase
      : 'preparing-speaker-runtime'

  const mapDiarizationToTranscriptionStatus = (
    status: DiarizationSetupStatus,
    whisperStatus: WhisperSetupStatus
  ): WhisperSetupStatus => ({
    phase: status.phase,
    percent: status.percent,
    error: status.error,
    meetingLanguage: whisperStatus.meetingLanguage,
    backend: whisperStatus.backend,
    backendLabel: whisperStatus.backendLabel,
    failedStep: status.failedStep
  })

  const getCurrentWhisperEngineSetupStatus = (): WhisperSetupStatus => {
    if (isE2E) {
      return { ...whisperEngineSetupState }
    }

    const status = whisperManager.getSetupStatus()
    if (status.phase === 'error') {
      return {
        ...status,
        failedStep: status.failedStep ?? getWhisperFailedStep()
      }
    }

    return { ...status }
  }

  const getCurrentDiarizationSetupStatus = (): DiarizationSetupStatus => {
    if (!isSpeakerDiarizationSetupEnabled()) {
      return { phase: 'ready', percent: 100 }
    }

    const status = { ...diarizationSetupState }
    if (status.phase === 'error') {
      return {
        ...status,
        failedStep: status.failedStep ?? getDiarizationFailedStep()
      }
    }

    return { ...status }
  }

  const getCombinedTranscriptionSetupStatus = (): WhisperSetupStatus => {
    const whisperStatus = getCurrentWhisperEngineSetupStatus()
    if (whisperStatus.phase === 'error') {
      return whisperStatus
    }
    if (whisperStatus.phase !== 'ready') {
      return whisperStatus
    }
    if (!isSpeakerDiarizationSetupEnabled()) {
      return { ...whisperStatus, phase: 'ready', percent: 100 }
    }

    const diarizationAsTranscription = mapDiarizationToTranscriptionStatus(
      getCurrentDiarizationSetupStatus(),
      whisperStatus
    )
    if (
      diarizationAsTranscription.phase === 'error' ||
      diarizationAsTranscription.phase !== 'ready'
    ) {
      return diarizationAsTranscription
    }

    return { ...whisperStatus, phase: 'ready', percent: 100 }
  }

  const broadcastTranscriptionSetupStatus = (): void => {
    const combined = getCombinedTranscriptionSetupStatus()
    updateWhisperSentryContext({
      ready: combined.phase === 'ready',
      modelFilename: whisperManager.getModelInfo().filename,
      whisperVersion: 'v1.8.4',
      phase: combined.phase,
      failedStep: combined.failedStep ?? null,
      diarizationPhase: diarizationSetupState.phase,
      diarizationFailedStep: diarizationSetupState.failedStep ?? null
    })
    const windows = BrowserWindow.getAllWindows()
    for (const win of windows) {
      win.webContents.send('whisper:setup-progress', combined)
    }
  }

  whisperManager.on('setup-status', (status: WhisperSetupStatus) => {
    if (status.phase !== 'error') {
      lastSuccessfulWhisperPhase = status.phase
    }
    whisperEngineSetupState.meetingLanguage = status.meetingLanguage
    whisperEngineSetupState.phase = status.phase
    whisperEngineSetupState.percent = status.percent
    whisperEngineSetupState.error = status.error
    whisperEngineSetupState.backend = status.backend
    whisperEngineSetupState.backendLabel = status.backendLabel
    whisperEngineSetupState.failedStep =
      status.phase === 'error' ? getWhisperFailedStep() : undefined
    broadcastTranscriptionSetupStatus()
  })

  diarizationService?.on('setup-status', (status: DiarizationSetupStatus) => {
    if (!isSpeakerDiarizationSetupEnabled()) {
      return
    }
    if (status.phase !== 'error') {
      lastSuccessfulDiarizationPhase = status.phase
    }
    diarizationSetupState.phase = status.phase
    diarizationSetupState.percent = status.percent
    diarizationSetupState.error = status.error
    diarizationSetupState.failedStep =
      status.phase === 'error' ? getDiarizationFailedStep() : undefined
    broadcastTranscriptionSetupStatus()
  })

  const startDiarizationSetup = async (): Promise<void> => {
    if (!isSpeakerDiarizationSetupEnabled() || !diarizationService) {
      lastSuccessfulDiarizationPhase = 'ready'
      diarizationSetupState.phase = 'ready'
      diarizationSetupState.percent = 100
      delete diarizationSetupState.error
      delete diarizationSetupState.failedStep
      broadcastTranscriptionSetupStatus()
      return
    }
    await diarizationService.startSetup()
  }

  if (isE2E) {
    ipcMain.handle('e2e:set-whisper-status', (_event, status: WhisperSetupStatus) => {
      const nextStatus = setE2EWhisperStatus(status)
      const windows = BrowserWindow.getAllWindows()
      for (const win of windows) {
        win.webContents.send('whisper:setup-progress', nextStatus)
      }
    })

    ipcMain.handle('e2e:set-ollama-status', (_event, status: OllamaSetupStatus) => {
      const nextStatus = setE2EOllamaStatus(status)
      ollamaSetupState.phase = nextStatus.phase
      ollamaSetupState.percent = nextStatus.percent
      ollamaSetupState.error = nextStatus.error
      ollamaSetupState.failedStep = nextStatus.failedStep
      broadcastOllamaStatus()
    })

    ipcMain.handle('e2e:get-detection-state', () => {
      return getE2EDetectionState()
    })

    ipcMain.handle('e2e:get-permission-request-state', () => {
      return getE2EPermissionRequestState()
    })

    ipcMain.handle('e2e:set-detection-state', (_event, state: Partial<E2EDetectionState>) => {
      return setE2EDetectionState(state)
    })

    ipcMain.handle('e2e:detection-poll', async (_event, advanceMs?: number) => {
      await detectionService.debugPollNow(advanceMs ?? 0)
    })

    ipcMain.handle('e2e:trigger-main-error', async () => {
      logAutodocFailure({
        area: 'app',
        message: 'E2E controlled failure',
        error: new Error('E2E controlled failure'),
        context: {
          sourceName: 'Quarterly Planning with jane@example.com',
          trackedSourceName: 'Zoom Meeting - Product Review',
          relevantWindowNames: ['Zoom Meeting - Product Review', 'Slack | Team Channel'],
          access_token: 'secret-token-value',
          path: '/Users/tester/Documents/meeting-notes.txt'
        }
      })
      await flushAutodocLogWrites()
    })

    ipcMain.handle(
      'e2e:trigger-notes-ready-notification',
      async (
        _event,
        options?: {
          meetingId?: string
          title?: string
          status?: 'complete' | 'failed'
          allowRepeat?: boolean
        }
      ) => {
        const meetingId = options?.meetingId ?? `e2e-notes-ready-${Date.now()}`
        const meetingDir = join(recordingService.getRecordingsBaseDir(), meetingId)
        const existingMetadata = await readMetadata(meetingDir)
        if (!existingMetadata) {
          await mkdir(meetingDir, { recursive: true })
          await encryptJSON(
            {
              sourceName: options?.title ?? 'Weekly Sync',
              startedAt: Date.now() - 60_000,
              stoppedAt: Date.now(),
              durationSeconds: 60
            },
            join(meetingDir, 'metadata.json')
          )
          await encryptJSON(
            [
              {
                id: `${meetingId}-transcript-1`,
                meetingId,
                speaker: 'Speaker 1',
                text: 'AutoDoc finished the transcript and notes.',
                startMs: 0,
                endMs: 5_000,
                confidence: 0.99
              }
            ],
            join(meetingDir, 'transcript.json')
          )
          if (options?.status === 'failed') {
            await writeFile(
              join(meetingDir, 'segments.error'),
              JSON.stringify({
                error: 'E2E segmentation failure',
                retries: 1,
                status: 'failed'
              }),
              'utf-8'
            )
          } else {
            await encryptJSON(
              {
                decisions: [],
                actionItems: [],
                information: [
                  {
                    id: `${meetingId}-segment-1`,
                    meetingId,
                    category: 'information',
                    topic: 'Follow-up',
                    title: 'Summary ready',
                    content: 'The transcript and notes are ready to review.',
                    assignee: null,
                    deadline: null,
                    sourceStartMs: 0,
                    sourceEndMs: 5_000
                  }
                ],
                discussion: [],
                statusUpdates: []
              },
              join(meetingDir, 'segments.json')
            )
          }
        }

        if (options?.status !== 'failed') {
          await notifyNotesReady(recordingService.getRecordingsBaseDir(), meetingId, {
            allowRepeat: options?.allowRepeat
          })
        }
        return meetingId
      }
    )
  }

  if (isRealSetupTest) {
    ipcMain.handle('e2e:install-bundled-mac-whisper-runtime', async () => {
      await whisperManager.installBundledMacWhisperRuntimeOnly()
      return {
        storagePath: app.getPath('userData'),
        whisperPath: whisperManager.getWhisperPath(),
        modelsDir: whisperManager.getModelsDir()
      }
    })
  }

  const {
    recoverInterruptedRecordings: recoverInterruptedRecordingsImpl,
    hasPostProcessingWork,
    clearDiskFullHold,
    isRecordingBusy
  } = registerRecordingIpc(
    recordingService,
    transcriptionService,
    whisperManager,
    calendarManager,
    () => resolveRecordingMeetingLanguage(prefsStore.getMeetingLanguage()),
    () => cachedEvents
  )
  recoverInterruptedRecordings = recoverInterruptedRecordingsImpl
  getUpdateInstallBlockReason = () => {
    if (recordingService.hasActiveCapture()) return 'Finish your recording before restarting.'
    if (
      pendingRecoveryPromise !== null ||
      hasPostProcessingWork() ||
      transcriptionService.hasActiveOrQueuedWork() ||
      segmentationService.hasActiveOrQueuedWork()
    ) {
      return 'AutoDoc is processing your meeting. Restart when it finishes.'
    }
    const phase = whisperManager.getSetupStatus().phase
    if (phase !== 'ready' && phase !== 'checking' && phase !== 'error')
      return 'Wait for the model download to finish before restarting.'
    if (isQuitting) return 'AutoDoc is saving your recording.'
    return undefined
  }
  beginAppShutdown = () =>
    beginShutdownAndPauseDetection({
      detection: detectionService,
      hideBanner: hideNotificationWindow
    })
  prepareIdleUpdateInstall = () => {
    recordingService.setShutdownPending(true)
    beginAppShutdown()
  }
  cancelIdleUpdateInstall = () => {
    recordingService.setShutdownPending(false)
    resumeAfterAbandonedShutdown()
  }
  whisperManager.on('setup-status', (status) => {
    if (status.phase === 'ready' && !isQuitting) recoverPendingWork()
  })

  let pendingQuitStop: {
    requestId: string
    resolve: () => void
    reject: (error: Error) => void
  } | null = null
  ipcMain.on('recording:quit-ready', (event, requestId: string, error?: string) => {
    if (event.sender !== getMainWindow()?.webContents || pendingQuitStop?.requestId !== requestId)
      return
    if (error) pendingQuitStop.reject(new Error(error))
    else pendingQuitStop.resolve()
  })
  const requestRendererRecordingStop = async (): Promise<void> => {
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) {
      if (recordingService.hasActiveCapture()) throw new Error('Recording window is unavailable')
      return
    }
    const requestId = `quit-${Date.now()}`
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingQuitStop = null
        reject(new Error('Timed out waiting for recording capture to flush'))
      }, 20_000)
      pendingQuitStop = {
        requestId,
        resolve: () => {
          clearTimeout(timer)
          pendingQuitStop = null
          resolve()
        },
        reject: (error) => {
          clearTimeout(timer)
          pendingQuitStop = null
          reject(error)
        }
      }
      mainWindow.webContents.send('recording:prepare-to-quit', requestId)
    })
  }
  let pendingRecordingFlush: Promise<void> | null = null
  const flushRecordingForQuit = (): Promise<void> => {
    if (pendingRecordingFlush) return pendingRecordingFlush
    const pending = requestRendererRecordingStop()
    pendingRecordingFlush = pending
    void pending.then(
      () => {
        pendingRecordingFlush = null
      },
      () => {
        pendingRecordingFlush = null
      }
    )
    return pending
  }
  prepareRecordingQuit = async () => {
    isQuitting = true
    recordingService.setShutdownPending(true)
    beginAppShutdown()
    const startedAt = Date.now()
    try {
      if (recordingService.hasActiveCapture() || hasPostProcessingWork())
        await flushRecordingForQuit()
      if (pendingRecoveryPromise) await pendingRecoveryPromise
      const deadline = Date.now() + 60_000
      while (recordingService.hasActiveCapture() || hasPostProcessingWork()) {
        if (Date.now() >= deadline) throw new Error('Recording finalization has not finished')
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      logAutodocEvent({
        area: 'app',
        message: 'quit: prepare done',
        context: { elapsedMs: Date.now() - startedAt }
      })
    } catch (error) {
      recordingService.setShutdownPending(false)
      // The quit's onError handler restores detection and the shutdown state.
      throw error
    }
  }

  // Runs only once prepare has succeeded and the quit is going ahead (a prepare that timed out
  // must not stop Ollama in a live app). Off the main thread and capped, so before-quit never
  // blocks on lsof/ps/netstat.
  stopServicesForQuit = async () => {
    const startedAt = Date.now()
    ollamaPostWakeScheduler?.cancel()
    await ollamaManager?.stopForQuit()
    logAutodocEvent({
      area: 'app',
      message: 'quit: ollama stopped',
      context: { elapsedMs: Date.now() - startedAt }
    })
  }

  const isPromptBusy = (): boolean => {
    const mainWindow = getMainWindow()
    const updateState = getUpdateStatus().state
    const updateBusy =
      updateState === 'checking' ||
      updateState === 'available' ||
      updateState === 'downloading' ||
      updateState === 'downloaded' ||
      updateState === 'installing'

    return (
      !mainWindow ||
      mainWindow.isDestroyed() ||
      !mainWindow.isVisible() ||
      mainWindow.isMinimized() ||
      !mainWindow.isFocused() ||
      recordingService.getState().isRecording ||
      hasPostProcessingWork() ||
      transcriptionService.hasActiveOrQueuedWork() ||
      segmentationService.hasActiveOrQueuedWork() ||
      shouldSuppressNotificationActivation() ||
      updateBusy
    )
  }

  const feedbackPromptStore = new FeedbackPromptStore()
  const feedbackPromptService = new FeedbackPromptService({
    store: feedbackPromptStore,
    getEligibilityBaselineAt: () => {
      const baseline = new Date(analyticsStateStore.getState().firstLaunchDate).getTime()
      return Number.isFinite(baseline) ? baseline : null
    },
    isOnboardingComplete: () => prefsStore.isOnboardingComplete(),
    isBusy: isPromptBusy,
    isOtherPromptSuppressed: () => githubStarPromptService?.blocksFeedback() ?? false,
    isSupportAvailable: () => getSupportEmail() !== null
  })

  githubStarPromptService = new GithubStarPromptService({
    store: createGithubStarPromptStore(Date.now()),
    isBusy: isPromptBusy,
    isOnboardingComplete: () => prefsStore.isOnboardingComplete(),
    feedbackTakesPriority: async () =>
      (await feedbackPromptService.wasShownThisSessionOrToday()) ||
      (await feedbackPromptService.getEligibility()).eligible,
    isGoodMeeting: async (meetingId) => {
      try {
        const metadata = await readMetadata(
          join(recordingService.getRecordingsBaseDir(), meetingId)
        )
        return isSuccessfulStarMeeting(
          metadata,
          await transcriptionService.getStatus(meetingId),
          await segmentationService.getStatus(meetingId),
          hasMeetingExportNotes(
            await loadMeetingExportSnapshot(recordingService.getRecordingsBaseDir(), meetingId)
          ),
          await segmentationService.getErrorCode(meetingId)
        )
      } catch {
        return false
      }
    }
  })

  const qualifyingFocusMs =
    isE2E && process.env.AUTODOC_E2E_FEEDBACK_FOCUS_MS
      ? Math.max(0, Number(process.env.AUTODOC_E2E_FEEDBACK_FOCUS_MS) || 0)
      : 60_000

  const isMainWindowForegrounded = (): boolean => {
    const mainWindow = getMainWindow()
    return Boolean(
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      !mainWindow.isMinimized() &&
      mainWindow.isFocused()
    )
  }

  const feedbackSessionTracker = new FeedbackForegroundSessionTracker({
    recorder: feedbackPromptService,
    isOnboardingComplete: () => prefsStore.isOnboardingComplete(),
    isForegrounded: isMainWindowForegrounded,
    qualifyingFocusMs
  })

  onFeedbackWindowActive = () => feedbackSessionTracker.observeActive()
  onFeedbackWindowInactive = () => feedbackSessionTracker.observeInactive()

  const isTrustedMainWindowSender = (sender: WebContents): boolean =>
    getMainWindow()?.webContents === sender

  registerMeetingExportIpc({
    recordingsBaseDir: recordingService.getRecordingsBaseDir(),
    isTrustedSender: isTrustedMainWindowSender
  })

  registerGithubStarIpc(githubStarPromptService, isTrustedMainWindowSender)
  registerWhatsNewIpc(
    new WhatsNewService(prefsStore, {
      getPlatform: () => (isE2E ? getE2EPlatform() : process.platform)
    }),
    isTrustedMainWindowSender
  )

  registerFeedbackPromptIpc(feedbackPromptService, {
    isTrustedSender: isTrustedMainWindowSender,
    observeForeground: () => feedbackSessionTracker.observeActive()
  })
  if (__AUTODOC_QA_BUILD__) {
    const { registerFeedbackPromptQAIpc } = await import('./ipc/feedback-prompt-qa-ipc')
    registerFeedbackPromptQAIpc(feedbackPromptService, feedbackPromptStore, {
      isTrustedSender: isTrustedMainWindowSender,
      isWindowForegrounded: isMainWindowForegrounded,
      isSupportAvailable: () => getSupportEmail() !== null
    })
  }
  registerSupportIpc({
    isTrustedSender: isTrustedMainWindowSender,
    onContactInitiated: async (surface) => {
      await feedbackPromptService.recordContactInitiated()
      const mainWindow = getMainWindow()
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('feedback:contact-initiated', surface)
      }
    }
  })
  registerNotesFeedbackIpc({
    recordingsBaseDir: recordingService.getRecordingsBaseDir(),
    isTrustedSender: isTrustedMainWindowSender,
    analyticsEnabled: () => analyticsConsentEnabled
  })
  onNotificationActivationSuppressionChange((suppressed) => {
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('feedback:critical-ui-changed', suppressed)
    }
  })

  if (isE2E) {
    ipcMain.handle(
      'e2e:set-feedback-prompt-fixture',
      async (_event, fixture: E2EFeedbackPromptFixture): Promise<boolean> => {
        const allowedFixtures: E2EFeedbackPromptFixture[] = [
          'ineligible',
          'initial-eligible',
          'reminder-eligible',
          'never-ask-again',
          'contact-initiated'
        ]
        if (!allowedFixtures.includes(fixture)) return false

        const now = Date.now()
        const previousDay = new Date(now)
        previousDay.setDate(previousDay.getDate() - 1)
        const initialShownAt = now - FEEDBACK_REMINDER_DELAY_MS - 1_000
        const state = await feedbackPromptService.replaceStateForFixture({
          ...createDefaultFeedbackPromptState(),
          qualifyingSessionCount: fixture === 'ineligible' || fixture === 'never-ask-again' ? 0 : 3,
          qualifyingSessionDates:
            fixture === 'ineligible' || fixture === 'never-ask-again'
              ? []
              : [toLocalDateKey(now), toLocalDateKey(previousDay.getTime())],
          lastQualifiedSessionAt:
            fixture === 'ineligible' || fixture === 'never-ask-again' ? null : now,
          initialPromptShownAt: fixture === 'reminder-eligible' ? initialShownAt : null,
          contactInitiatedAt: fixture === 'contact-initiated' ? now : null,
          neverAskAgain: fixture === 'never-ask-again'
        })
        return state !== null
      }
    )
    ipcMain.handle('e2e:get-feedback-prompt-debug', async () => {
      const eligibility = await feedbackPromptService.getEligibility()
      return {
        eligible: eligibility.eligible,
        kind: eligibility.kind,
        reason: eligibility.reason,
        windowForegrounded: isMainWindowForegrounded(),
        supportAvailable: getSupportEmail() !== null
      }
    })
  }

  registerTranscriptionIpc(
    transcriptionService,
    (meetingId) => {
      // A manual retry means the user freed space (or wants another attempt), so lift the
      // disk-full hold that stops automatic recovery from re-running this meeting's post-processing.
      clearDiskFullHold(meetingId)
      markReprocessNotificationPending(meetingId)
    },
    {
      isRecordingBusy,
      // Same refusals as the global preference in Settings.
      getMeetingLanguageBlockReason: (language) => getMeetingLanguageBlockReason(language)
    }
  )
  registerLlmIpc(
    segmentationService,
    managedOllamaManager,
    ollamaProvider,
    () => ({ ...ollamaSetupState }),
    (options) => {
      // First-run setup keeps retrying freely; a server that was ready shares the restart budget.
      if (options?.force && !options.userInitiated && ollamaHasBeenReady) {
        ollamaBackgroundRecovery.requestFromPoll()
      } else {
        ensureOllamaRunning(options)
      }
    },
    !windowsOllamaSetupCoordinator,
    (meetingId) => {
      clearDiskFullHold(meetingId)
      // A manual notes retry is an explicit user action; allow one fresh attempt.
      ollamaRuntimeRecovery.clearModelLoadLatch()
      markReprocessNotificationPending(meetingId)
    },
    recordingService.getRecordingsBaseDir(),
    shouldDeferOllamaRestart
  )
  let preparedMeetingLanguage = 'en'
  // A failed preparation must read as an error, not as "checking", so the
  // setup screens can offer Retry instead of waiting forever.
  let meetingLanguageSetupFailure: { language: string; error: string } | null = null
  registerWhisperIpc(
    whisperManager,
    () => {
      const language = prefsStore.getMeetingLanguage()
      const status = getCombinedTranscriptionSetupStatus()
      if (language === preparedMeetingLanguage || status.meetingLanguage === language) return status
      if (meetingLanguageSetupFailure?.language === language) {
        return {
          phase: 'error',
          percent: 0,
          error: meetingLanguageSetupFailure.error,
          meetingLanguage: language
        }
      }
      return { phase: 'checking', percent: 0 }
    },
    async (language = prefsStore.getMeetingLanguage(), options) => {
      const results = await Promise.allSettled([
        whisperManager.prepareMeetingLanguage(language, options),
        startDiarizationSetup()
      ])
      const failure = results.find((result) => result.status === 'rejected')
      if (failure?.status === 'rejected') {
        meetingLanguageSetupFailure = {
          language,
          error: failure.reason instanceof Error ? failure.reason.message : String(failure.reason)
        }
        throw failure.reason
      }
      meetingLanguageSetupFailure = null
      preparedMeetingLanguage = language
    }
  )
  const meetingIndex = new MeetingIndexService(recordingService.getRecordingsBaseDir())
  registerSearchIpc(recordingService.getRecordingsBaseDir(), meetingIndex)
  const chatCleanup = registerChatIpc(
    recordingService.getRecordingsBaseDir(),
    ollamaRuntime,
    ollamaProvider,
    calendarManager,
    () => prefsStore.getMeetingLanguage(),
    {
      meetingIndex,
      getWriterContextTokens: () => notesOllamaProvider.getGenerationContextTokens(),
      getPendingNotesIds: () => segmentationService.getPendingMeetingIds(),
      isProcessing: () =>
        transcriptionService.hasActiveOrQueuedWork() ||
        (segmentationService.hasActiveOrQueuedWork() &&
          !segmentationService.isHeldForInteractiveAnswer()),
      acquireGenerationPriority: async (signal) => {
        if (
          !useAskAiGenerationPriority() ||
          recordingService.getState().isRecording ||
          transcriptionService.hasActiveOrQueuedWork()
        )
          return undefined
        return segmentationService.holdForInteractiveAnswer(signal)
      },
      canWarmup: () =>
        !recordingService.hasActiveCapture() &&
        !transcriptionService.hasActiveOrQueuedWork() &&
        !segmentationService.hasActiveOrQueuedWork() &&
        localProcessingCoordinator.getActiveKind() == null
    }
  )
  shutdownAskAiConversationHolds = chatCleanup
  refreshAskAiPassageIndex = chatCleanup.indexChanged
  managedOllamaManager.on('pull-complete', (model: string) =>
    refreshAskAiPassageIndex('model', model)
  )
  app.on('will-quit', shutdownAskAiConversationHolds)
  registerSpeakersIpc(recordingService.getRecordingsBaseDir())

  cleanupTempFiles().catch(() => {})
  if (!__AUTODOC_QA_BUILD__ && !isScopedTestRuntime()) {
    try {
      await migrateDataDir()
    } catch (err) {
      logAutodocFailure({
        area: 'app',
        message: 'Data dir migration failed',
        error: err
      })
      console.error('Data dir migration failed:', err)
    }
  }

  try {
    await initializeEncryption(recordingService.getRecordingsBaseDir())
  } catch (err) {
    logAutodocFailure({
      area: 'app',
      message: 'Encryption key initialization failed',
      error: err
    })
    console.error('Encryption key initialization failed:', err)
  }

  // After the encryption key is ready: the saved Local Outlook events are encrypted with it,
  // and reading them earlier could create a new key where the old one was lost.
  const restoredAccounts = await calendarManager.initialize()
  updateCalendarSentryContext({
    connected: restoredAccounts.length > 0,
    providerCount: new Set(restoredAccounts.map((account) => account.provider)).size,
    accountCount: restoredAccounts.length
  })
  if (restoredAccounts.length > 0) {
    calendarManager.startSync(publishCalendarEvents)
  }

  try {
    await migrateRecordings(recordingService.getRecordingsBaseDir())
  } catch (err) {
    logAutodocFailure({
      area: 'app',
      message: 'Encryption migration failed',
      error: err
    })
    console.error('Encryption migration failed:', err)
  }

  refreshAskAiPassageIndex('launch')

  registerPrefsIpc(
    prefsStore,
    (enabled) => {
      analyticsConsentEnabled = enabled
      syncDiagnosticLogUploadForErrors()
      if (mainSentryEnabled) {
        resetSentryScopes()
        applyCurrentSentryContext()
      }
    },
    (enabled) => {
      diagnosticLogUploadConsentEnabled = enabled
      syncDiagnosticLogUploadForErrors()
      if (mainSentryEnabled) {
        applyCurrentSentryContext()
      }
    },
    (enabled) => {
      if (!enabled) {
        lastSuccessfulDiarizationPhase = 'ready'
        diarizationSetupState.phase = 'ready'
        diarizationSetupState.percent = 100
        delete diarizationSetupState.error
        delete diarizationSetupState.failedStep
        broadcastTranscriptionSetupStatus()
        return
      }

      lastSuccessfulDiarizationPhase = 'checking'
      diarizationSetupState.phase = 'checking'
      diarizationSetupState.percent = 0
      delete diarizationSetupState.error
      delete diarizationSetupState.failedStep
      broadcastTranscriptionSetupStatus()

      startDiarizationSetup().catch((err) => {
        diarizationSetupState.phase = 'error'
        diarizationSetupState.error = err instanceof Error ? err.message : String(err)
        diarizationSetupState.failedStep = getDiarizationFailedStep()
        broadcastTranscriptionSetupStatus()
        logAutodocFailure({
          area: 'diarization',
          message: 'Failed to set up speaker diarization after enabling the experimental feature',
          error: err
        })
        console.error('Failed to set up speaker diarization after enabling experimental mode:', err)
      })
    }
  )

  createWindow()

  if (isE2E && process.env.AUTODOC_E2E_RECOVER_INTERRUPTED_RECORDINGS === '1') {
    recoverPendingWork()
  }

  // System tray — show upcoming meetings, open app, quit
  if (!isE2E) {
    const showWindow = () => {
      // An existing window may still be shown during a long quit; createWindow() refuses to
      // make a new one while shutting down.
      if (!focusMainWindow()) {
        createWindow()
      }
    }
    if (!isRealSetupTest) {
      createTray(() => cachedEvents, showWindow, {
        getIsRecording: () => recordingService.getState().isRecording,
        stopRecording: () => {
          if (!recordingService.getState().isRecording) return
          try {
            void flushRecordingForQuit().catch((error) => {
              logAutodocFailure({
                area: 'recording',
                message: 'Could not stop recording from tray',
                error
              })
            })
          } catch {
            // Failure already logged in recording IPC
          }
        }
      })
    }

    recoverPendingWork()
    if (process.platform === 'win32' && !isRealSetupTest) {
      ensureOllamaRunning()
      void whisperManager.resolveWindowsTranscriptionBackend()
    }
    maybeStartDevTranscriptionRetry()
    maybeStartDevNotesRetry()
    if (!isRealSetupTest) {
      detectionService.start()
    }

    if (!isRealSetupTest) {
      powerMonitor.on('suspend', () => {
        recordMainDiagnosticAction({ category: 'system', action: 'suspend' })
      })

      powerMonitor.on('resume', () => {
        recordMainDiagnosticAction({ category: 'system', action: 'resume' })
        markOllamaResumed()
        scheduleOllamaCheckAfterWake()
        recoverPendingWork()
      })

      powerMonitor.on('unlock-screen', () => {
        recordMainDiagnosticAction({ category: 'system', action: 'unlock-screen' })
        scheduleOllamaCheckAfterWake()
        recoverPendingWork()
      })

      setInterval(() => {
        recoverPendingWork()
      }, PENDING_RECOVERY_INTERVAL_MS)
    }
  }

  app.on('activate', () => {
    if (!isE2E) {
      recoverPendingWork()
    }
    if (shouldSuppressNotificationActivation()) {
      return
    }
    if (!focusMainWindow()) {
      createWindow()
    }
  })
})

app.on('before-quit', (event) => {
  if (!safeQuit.beforeQuit(event)) return
  isQuitting = true
  markQuitAllowed()
  const cleanupStartedAt = Date.now()
  try {
    ollamaPostWakeScheduler?.cancel()
    // Already done during prepare for a normal quit (this returns the same promise). Quits that
    // skip prepare, such as an update install, start it here. It never blocks this handler.
    void ollamaManager?.stopForQuit()
    shutdownTranscriptionWorker?.()
    stopRecordingMediaHttpServer()
  } finally {
    logAutodocEvent({
      area: 'app',
      message: 'quit: cleanup done',
      context: { elapsedMs: Date.now() - cleanupStartedAt }
    })
    // Armed last: the synchronous cleanup above can take seconds and is not a stalled quit, but
    // it must be armed even if a cleanup step throws.
    safeQuit.startStallTimer()
  }
})
;(app as unknown as { on(event: 'before-quit-for-update', listener: () => void): void }).on(
  'before-quit-for-update',
  () => {
    isQuitting = true
    ollamaPostWakeScheduler?.cancel()
  }
)

app.on('window-all-closed', () => {
  const action = windowAllClosedAction({ trayKeepsAlive: !isE2E && !isRealSetupTest })
  // Don't quit while the tray keeps the app alive.
  if (action === 'keep-alive') return
  // A quit that was already allowed through must not leave the process idling until the stall
  // timer fires.
  if (action === 'exit') forceExit()
  else app.quit()
})

process.on('uncaughtException', (error) => {
  logAutodocFailure({
    area: 'app',
    message: 'Uncaught exception in main process',
    error
  })
  console.error('Uncaught exception in main process:', error)
})

process.on('unhandledRejection', (reason) => {
  logAutodocFailure({
    area: 'app',
    message: 'Unhandled rejection in main process',
    error: reason
  })
  console.error('Unhandled rejection in main process:', reason)
})

/**
 * One-time migration: move data from legacy ~/AutoDoc/ to app.getPath('userData').
 * Moves recordings/, models/, and ollama-data/ subdirectories.
 */
async function migrateDataDir(): Promise<void> {
  const legacyBase = join(app.getPath('home'), 'AutoDoc')
  try {
    await access(legacyBase)
  } catch {
    return // No legacy dir, nothing to migrate
  }

  const newBase = app.getPath('userData')
  const subdirs = ['recordings', 'models', 'ollama-data']
  logAutodocEvent({
    area: 'app',
    message: 'legacy data migration started',
    context: {
      legacyBase,
      newBase,
      subdirs
    }
  })

  for (const subdir of subdirs) {
    const src = join(legacyBase, subdir)
    const dest = join(newBase, subdir)
    try {
      await access(src)
    } catch {
      continue // Subdir doesn't exist in legacy location
    }
    logAutodocEvent({
      area: 'app',
      message: 'legacy data migration inspecting subdir',
      context: {
        subdir,
        src,
        dest
      }
    })
    try {
      await access(dest)
      // Dest already exists — merge by moving individual entries
      const entries = await readdir(src)
      const movedEntries: string[] = []
      const skippedEntries: string[] = []
      for (const entry of entries) {
        const entrySrc = join(src, entry)
        const entryDest = join(dest, entry)
        try {
          await access(entryDest)
          // Already exists at dest, skip
          skippedEntries.push(entry)
        } catch {
          await rename(entrySrc, entryDest)
          movedEntries.push(entry)
        }
      }
      // Remove legacy subdir if now empty
      const remaining = await readdir(src)
      if (remaining.length === 0) await rmdir(src)
      logAutodocEvent({
        area: 'app',
        message: 'legacy data migration merged subdir entries',
        context: {
          subdir,
          src,
          dest,
          movedEntries,
          skippedEntries,
          remainingEntries: remaining
        }
      })
    } catch {
      // Dest doesn't exist — simple rename
      await mkdir(newBase, { recursive: true })
      await rename(src, dest)
      logAutodocEvent({
        area: 'app',
        message: 'legacy data migration moved whole subdir',
        context: {
          subdir,
          src,
          dest
        }
      })
    }
  }

  // Remove legacy base dir if now empty
  try {
    const remaining = await readdir(legacyBase)
    if (remaining.length === 0) await rmdir(legacyBase)
  } catch {
    // Ignore
  }

  console.log('Migrated data from ~/AutoDoc/ to', newBase)
}
