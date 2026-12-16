import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import {
  expect,
  type ElectronApplication,
  type Page,
  _electron as electron
} from '@playwright/test'
import type { E2EDetectionState, E2EScenario } from '../../src/shared/e2e'
import type { OllamaSetupStatus, WhisperSetupStatus } from '../../src/shared/types'

function resolveMainEntry(appRoot: string): string {
  return path.join(appRoot, 'out', 'main', 'index.js')
}

async function waitForAppDocument(
  electronApp: Awaited<ReturnType<typeof electron.launch>>
): Promise<void> {
  const page = await electronApp.firstWindow()
  // Electron can expose about:blank before the main window starts loading the app.
  await page.waitForURL((url) => /^(file|https?):$/.test(url.protocol))
  await page.waitForLoadState('domcontentloaded')
}

async function launchApp(options: {
  appRoot?: string
  extraEnv?: Record<string, string>
  scenario?: E2EScenario
  userDataDir?: string
  realSetup?: boolean
}) {
  const appRoot = options.appRoot ?? process.env.AUTODOC_E2E_APP_ROOT ?? process.cwd()
  const mainEntry = resolveMainEntry(appRoot)
  expect(existsSync(mainEntry)).toBeTruthy()
  const profileMarker = options.userDataDir ? `--autodoc-e2e-profile=${options.userDataDir}` : null

  const electronApp = await electron.launch({
    args: [mainEntry, ...(profileMarker ? [profileMarker] : [])],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AUTODOC_TEST_MODE: '1',
      // UI tests must not start Ask AI indexing; extraEnv can opt back in.
      AUTODOC_ASK_AI_INDEX_PREWARM: '0',
      // CI machines have no GPU, and Ask AI is hidden without one.
      AUTODOC_ASK_AI_AVAILABLE: '1',
      ...(options.realSetup ? { AUTODOC_TEST_REAL_SETUP: '1' } : { AUTODOC_E2E: '1' }),
      ...(options.scenario ? { AUTODOC_E2E_SCENARIO: JSON.stringify(options.scenario) } : {}),
      ...(options.userDataDir ? { AUTODOC_TEST_USER_DATA_DIR: options.userDataDir } : {}),
      ...(options.extraEnv ?? {})
    }
  })
  await waitForAppDocument(electronApp)
  return electronApp
}

export async function launchE2EApp(scenario?: E2EScenario) {
  return await launchApp({ scenario })
}

export async function launchExternalE2EApp(appRoot: string, scenario?: E2EScenario) {
  return await launchApp({ appRoot, scenario })
}

export function killProcessesForUserDataDir(userDataDir: string): void {
  const terminatePid = (pid: number): void => {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      return
    }

    try {
      process.kill(pid, 0)
      process.kill(pid, 'SIGKILL')
    } catch {
      // Process already exited after SIGTERM.
    }
  }

  try {
    if (process.platform === 'win32') {
      execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          '$marker = $env:AUTODOC_E2E_PROCESS_MARKER; ' +
            'Get-CimInstance Win32_Process | ' +
            "Where-Object { $_.CommandLine -like ('*' + $marker + '*') } | " +
            'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }'
        ],
        {
          stdio: 'ignore',
          env: {
            ...process.env,
            AUTODOC_E2E_PROCESS_MARKER: `--autodoc-e2e-profile=${userDataDir}`
          }
        }
      )
      return
    }

    const output = execFileSync('ps', ['eww', '-ax', '-o', 'pid=,command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })

    for (const pid of output
      .split(/\r?\n/)
      .filter((line) => line.includes(userDataDir))
      .map((line) => Number(line.trim().split(/\s+/, 1)[0]))
      .filter(Boolean)) {
      terminatePid(pid)
    }
  } catch {
    // Best-effort cleanup for already-terminated test processes.
  }
}

/** Retry transient Windows file locks after the owning Electron instance has closed. */
export function removeE2EUserDataDir(userDataDir: string): void {
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

export async function closeE2EAppKeepingUserData(
  electronApp: Awaited<ReturnType<typeof electron.launch>>,
  userDataDir: string
): Promise<void> {
  try {
    await electronApp.close()
  } finally {
    killProcessesForUserDataDir(userDataDir)
  }
}

export async function launchIsolatedE2EApp(scenario?: E2EScenario) {
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'autodoc-e2e-isolated-'))
  const electronApp = await launchApp({ scenario, userDataDir })

  return {
    electronApp,
    userDataDir,
    async cleanup(): Promise<void> {
      try {
        await electronApp.close()
      } finally {
        killProcessesForUserDataDir(userDataDir)
        removeE2EUserDataDir(userDataDir)
      }
    }
  }
}

export async function launchIsolatedE2EAppWithEnv(
  extraEnv: Record<string, string>,
  scenario?: E2EScenario
) {
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'autodoc-e2e-isolated-'))
  const electronApp = await launchApp({ scenario, userDataDir, extraEnv })

  return {
    electronApp,
    userDataDir,
    async cleanup(): Promise<void> {
      try {
        await electronApp.close()
      } finally {
        killProcessesForUserDataDir(userDataDir)
        removeE2EUserDataDir(userDataDir)
      }
    }
  }
}

export async function relaunchIsolatedE2EApp(
  userDataDir: string,
  scenario?: E2EScenario,
  extraEnv?: Record<string, string>
) {
  const electronApp = await launchApp({ scenario, userDataDir, extraEnv })

  return {
    electronApp,
    userDataDir,
    async cleanup(): Promise<void> {
      try {
        await electronApp.close()
      } finally {
        killProcessesForUserDataDir(userDataDir)
        removeE2EUserDataDir(userDataDir)
      }
    }
  }
}

export async function launchIsolatedExternalE2EApp(appRoot: string, scenario?: E2EScenario) {
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'autodoc-e2e-isolated-'))
  const electronApp = await launchApp({ appRoot, scenario, userDataDir })

  return {
    electronApp,
    userDataDir,
    async cleanup(): Promise<void> {
      try {
        await electronApp.close()
      } finally {
        killProcessesForUserDataDir(userDataDir)
        removeE2EUserDataDir(userDataDir)
      }
    }
  }
}

export async function launchRealSetupApp(
  extraEnv?: Record<string, string>,
  options: { userDataDir?: string; cleanupUserDataDir?: boolean } = {}
) {
  const userDataDir =
    options.userDataDir ?? mkdtempSync(path.join(os.tmpdir(), 'autodoc-real-setup-'))
  const cleanupUserDataDir = options.cleanupUserDataDir ?? !options.userDataDir
  const electronApp = await launchApp({ realSetup: true, userDataDir, extraEnv })

  return {
    electronApp,
    userDataDir,
    async cleanup(): Promise<void> {
      try {
        await electronApp.close()
      } finally {
        killProcessesForUserDataDir(userDataDir)
        if (cleanupUserDataDir) {
          removeE2EUserDataDir(userDataDir)
        }
      }
    }
  }
}

export async function launchPackagedRealSetupApp(
  appBundlePath: string,
  extraEnv?: Record<string, string>
) {
  const executablePath =
    process.platform === 'darwin'
      ? path.join(appBundlePath, 'Contents', 'MacOS', path.basename(appBundlePath, '.app'))
      : appBundlePath
  expect(existsSync(executablePath)).toBeTruthy()

  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'autodoc-packaged-real-setup-'))
  const electronApp = await electron.launch({
    executablePath,
    args: [`--autodoc-e2e-profile=${userDataDir}`],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AUTODOC_E2E: '0',
      AUTODOC_TEST_REAL_SETUP: '1',
      AUTODOC_TEST_USER_DATA_DIR: userDataDir,
      AUTODOC_SKIP_INSTALL_POLICY: '1',
      ...(extraEnv ?? {})
    }
  })

  await waitForAppDocument(electronApp)

  return {
    electronApp,
    userDataDir,
    async cleanup(): Promise<void> {
      try {
        await electronApp.close()
      } finally {
        killProcessesForUserDataDir(userDataDir)
        removeE2EUserDataDir(userDataDir)
      }
    }
  }
}

export async function launchPackagedDefaultProfileApp(appBundlePath: string) {
  const executablePath =
    process.platform === 'darwin'
      ? path.join(appBundlePath, 'Contents', 'MacOS', path.basename(appBundlePath, '.app'))
      : appBundlePath
  expect(existsSync(executablePath)).toBeTruthy()

  const electronApp = await electron.launch({
    executablePath,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AUTODOC_E2E: '0',
      AUTODOC_TEST_REAL_SETUP: '1',
      AUTODOC_SKIP_INSTALL_POLICY: '1'
    }
  })

  await waitForAppDocument(electronApp)

  return {
    electronApp,
    async cleanup(): Promise<void> {
      await electronApp.close()
    }
  }
}

export async function stubMediaCapture(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (!navigator.mediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {}
      })
    }

    navigator.mediaDevices.getUserMedia = async () => {
      throw new Error('E2E media capture is stubbed')
    }
  })
}

export async function setWhisperStatus(page: Page, status: WhisperSetupStatus): Promise<void> {
  await page.evaluate(async (nextStatus) => {
    await window.electronAPI.invoke('e2e:set-whisper-status', nextStatus)
  }, status)
}

export async function setOllamaStatus(page: Page, status: OllamaSetupStatus): Promise<void> {
  await page.evaluate(async (nextStatus) => {
    await window.electronAPI.invoke('e2e:set-ollama-status', nextStatus)
  }, status)
}

export async function getDetectionState(page: Page): Promise<E2EDetectionState> {
  return await page.evaluate(async () => {
    return await window.electronAPI.invoke('e2e:get-detection-state')
  })
}

export async function setDetectionState(
  page: Page,
  state: Partial<E2EDetectionState>
): Promise<E2EDetectionState> {
  return await page.evaluate(async (nextState) => {
    return await window.electronAPI.invoke('e2e:set-detection-state', nextState)
  }, state)
}

export async function pollDetection(page: Page, advanceMs = 0): Promise<void> {
  await page.evaluate(async (nextAdvanceMs) => {
    await window.electronAPI.invoke('e2e:detection-poll', nextAdvanceMs)
  }, advanceMs)
}

export async function installFakeCaptureDevices(
  page: Page,
  options: { useRealMediaRecorder?: boolean } = {}
): Promise<void> {
  await page.evaluate(({ useRealMediaRecorder }) => {
    const qaWindow = window as typeof window & {
      __qaCaptureRequests: unknown[]
      __qaSwitchDefaultMic: () => void
      __qaAudioContexts: AudioContext[]
    }
    qaWindow.__qaCaptureRequests = []
    qaWindow.__qaAudioContexts = []

    let micVersion = 1
    const listeners = new Set<EventListenerOrEventListenerObject>()

    const makeVideoStream = () => {
      const canvas = document.createElement('canvas')
      canvas.width = 160
      canvas.height = 90
      const context = canvas.getContext('2d')
      context!.fillStyle = '#4A6B4E'
      context!.fillRect(0, 0, canvas.width, canvas.height)
      context!.fillStyle = '#ffffff'
      context!.fillRect(16, 16, 48, 24)
      const stream = canvas.captureStream(5)
      if (useRealMediaRecorder) {
        // A static canvas painted only before captureStream can produce no
        // video frames. Model a live capture source for the real recorder.
        const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack
        let frame = 0
        const timer = setInterval(() => {
          if (track.readyState === 'ended') {
            clearInterval(timer)
            return
          }
          context!.fillStyle = frame++ % 2 ? '#ffffff' : '#4A6B4E'
          context!.fillRect(0, 0, 8, 8)
          track.requestFrame()
        }, 200)
      }
      return stream
    }

    const makeAudioStream = () => {
      const AudioContextCtor = window.AudioContext ?? window.webkitAudioContext
      const audioContext = new AudioContextCtor()
      qaWindow.__qaAudioContexts.push(audioContext)
      const oscillator = audioContext.createOscillator()
      oscillator.frequency.value = 440
      const destination = audioContext.createMediaStreamDestination()
      oscillator.connect(destination)
      oscillator.start()
      void audioContext.resume().catch(() => {})
      return destination.stream
    }

    const mediaDevices = navigator.mediaDevices ?? ({} as MediaDevices)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: mediaDevices
    })

    mediaDevices.getUserMedia = async (constraints) => {
      qaWindow.__qaCaptureRequests.push(constraints)
      const wantsVideo = Boolean((constraints as MediaStreamConstraints).video)
      const wantsAudio = Boolean((constraints as MediaStreamConstraints).audio)
      const tracks: MediaStreamTrack[] = []

      if (wantsVideo) {
        tracks.push(...makeVideoStream().getVideoTracks())
      }
      if (wantsAudio) {
        tracks.push(...makeAudioStream().getAudioTracks())
      }

      return new MediaStream(tracks)
    }
    mediaDevices.enumerateDevices = async () =>
      [
        {
          kind: 'audioinput',
          deviceId: 'default',
          groupId: `mic-${micVersion}`,
          label: `Default Microphone ${micVersion}`
        },
        {
          kind: 'audiooutput',
          deviceId: 'default',
          groupId: 'speaker-1',
          label: 'Default Speaker'
        }
      ] as MediaDeviceInfo[]
    mediaDevices.addEventListener = (_type, listener) => {
      listeners.add(listener)
    }
    mediaDevices.removeEventListener = (_type, listener) => {
      listeners.delete(listener)
    }

    qaWindow.__qaSwitchDefaultMic = () => {
      micVersion += 1
      const event = new Event('devicechange')
      for (const listener of listeners) {
        if (typeof listener === 'function') {
          listener(event)
        } else {
          listener.handleEvent(event)
        }
      }
    }

    if (!useRealMediaRecorder) {
      class FakeMediaRecorder extends EventTarget {
        static isTypeSupported() {
          return true
        }

        state: RecordingState = 'inactive'
        ondataavailable: ((event: { data: Blob }) => void) | null = null

        constructor(_stream: MediaStream, _options?: MediaRecorderOptions) {
          super()
        }

        start() {
          this.state = 'recording'
        }

        requestData() {
          this.ondataavailable?.({ data: new Blob(['qa'], { type: 'video/webm' }) })
        }

        stop() {
          this.state = 'inactive'
          this.dispatchEvent(new Event('stop'))
        }
      }

      Object.defineProperty(window, 'MediaRecorder', {
        configurable: true,
        value: FakeMediaRecorder
      })
    }
  }, options)
}

export async function jumpToOnboardingStep(page: Page, step: number): Promise<void> {
  await page.evaluate(async (nextStep) => {
    await window.electronAPI.invoke('prefs:set-onboarding-step', nextStep)
  }, step)
  await page.reload()
}

export async function completeOnboarding(page: Page): Promise<void> {
  // Electron can expose the initial about:blank document before loadFile starts.
  // Wait for the app document before invoking IPC, so navigation cannot destroy it.
  await page.waitForURL((url) => /^(file|https?):$/.test(url.protocol))
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(async () => {
    await window.electronAPI.invoke('prefs:set-onboarding-complete')
  })
  await page.reload()
}

/**
 * On macOS the app deliberately hides an unfocused main window once a notification
 * banner (for example the auto-record "AI Notes Started" notice) is dismissed, and a
 * hidden window never paints, so page.screenshot() hangs. Bring it forward first.
 */
export async function bringMainWindowForward(
  electronApp: ElectronApplication,
  page: Page
): Promise<void> {
  await electronApp.evaluate(async ({ app, BrowserWindow }) => {
    if (process.platform === 'darwin') app.focus({ steal: true })
    const main = BrowserWindow.getAllWindows().find((window) => window.isFocusable())
    if (!main) return
    if (main.isMinimized()) main.restore()
    main.show()
    main.focus()
  })
  await page.bringToFront()
}

export async function installStableScreenshotBackground(page: Page): Promise<void> {
  await page.addStyleTag({
    content: 'html, body, #root { background: #f8f7f2 !important; }'
  })
}
