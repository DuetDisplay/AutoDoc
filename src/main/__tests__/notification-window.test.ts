import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const ipcHandlers = new Map<string, (...args: any[]) => void>()
  const themeHandlers = new Set<() => void>()
  const theme = {
    shouldUseDarkColors: false,
    themeSource: 'system',
    on: vi.fn((_event: string, fn: () => void) => themeHandlers.add(fn)),
    removeListener: vi.fn((_event: string, fn: () => void) => themeHandlers.delete(fn))
  }
  const windows: FakeNotificationWindow[] = []

  class FakeNotificationWindow {
    private listeners = new Map<string, () => void>()
    destroyed = false
    deferClosedEvent = false
    isDestroyed = vi.fn(() => this.destroyed)
    showInactive = vi.fn()
    setContentSize = vi.fn()
    loaded: (() => Promise<void>) | undefined
    loadURL = vi.fn()
    options: Record<string, unknown>
    close = vi.fn(() => {
      this.destroyed = true
      if (!this.deferClosedEvent) {
        this.emitClosed()
      }
    })
    webContents = {
      executeJavaScript: vi.fn(() => Promise.resolve()),
      send: vi.fn(),
      once: vi.fn((_event: string, fn: () => Promise<void>) => {
        this.loaded = fn
      })
    }

    constructor(options: Record<string, unknown> = {}) {
      this.options = options
      windows.push(this)
    }

    on(event: string, handler: () => void): this {
      this.listeners.set(event, handler)
      return this
    }

    once(event: string, handler: () => void): this {
      this.listeners.set(event, handler)
      return this
    }

    emitClosed(): void {
      this.listeners.get('closed')?.()
    }
  }

  return {
    FakeNotificationWindow,
    theme,
    themeHandlers,
    getMainWindow: vi.fn(),
    appHide: vi.fn(),
    ipcHandlers,
    windows,
    ipcOn: vi.fn((channel: string, handler: (...args: any[]) => void) => {
      ipcHandlers.set(channel, handler)
    }),
    ipcOnce: vi.fn((channel: string, handler: () => void) => {
      ipcHandlers.set(channel, handler)
    }),
    ipcRemoveListener: vi.fn((channel: string, handler: () => void) => {
      if (ipcHandlers.get(channel) === handler) {
        ipcHandlers.delete(channel)
      }
    })
  }
})

vi.mock('../services/main-window', () => ({ getMainWindow: mocks.getMainWindow }))

vi.mock('electron', () => ({
  app: { hide: mocks.appHide },
  BrowserWindow: mocks.FakeNotificationWindow,
  nativeTheme: mocks.theme,
  screen: {
    getPrimaryDisplay: () => ({
      workArea: { x: 0, y: 0, width: 1440, height: 900 }
    })
  },
  ipcMain: {
    once: mocks.ipcOnce,
    on: mocks.ipcOn,
    removeListener: mocks.ipcRemoveListener
  }
}))

const {
  refreshNotificationLocale,
  hideNotificationWindow,
  onNotificationActivationSuppressionChange,
  resetNotificationActivationSuppressionForTests,
  safeChoiceColor,
  shouldSuppressNotificationActivation,
  showNotificationWindow
} = await import('../notification-window')
const { ACCOUNT_COLOR_TOKENS } = await import('../../shared/calendar-labels')
const { beginShutdown, cancelShutdown } = await import('../services/shutdown-state')
const { setMainUiLanguage } = await import('../services/ui-locale')
const { translate } = await import('../../shared/i18n')
const suppressionUnsubscribers: Array<() => void> = []
const originalPlatform = process.platform
function setPlatform(platform: string): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}
function createMainWindow(
  state: { visible?: boolean; minimized?: boolean; focused?: boolean } = {}
) {
  return {
    isVisible: () => state.visible ?? true,
    isMinimized: () => state.minimized ?? false,
    isFocused: () => state.focused ?? false,
    hide: vi.fn(),
    minimize: vi.fn()
  }
}

function subscribeToSuppressionChanges(listener: (isSuppressed: boolean) => void): () => void {
  const unsubscribe = onNotificationActivationSuppressionChange(listener)
  suppressionUnsubscribers.push(unsubscribe)
  return unsubscribe
}

function showTestNotification(
  options: Partial<Parameters<typeof showNotificationWindow>[0]> = {}
): void {
  showNotificationWindow({
    title: 'Notes Ready',
    body: 'Notes are ready.',
    primaryActionLabel: 'Open Notes',
    onPrimaryAction: vi.fn(),
    onDismiss: vi.fn(),
    autoDismissMs: 30_000,
    ...options
  })
}

describe('notification window activation suppression', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    setMainUiLanguage('en')
    mocks.theme.shouldUseDarkColors = false
    mocks.themeHandlers.clear()
    mocks.getMainWindow.mockReturnValue(null)
    mocks.ipcHandlers.clear()
    mocks.windows.length = 0
    resetNotificationActivationSuppressionForTests()
  })

  afterEach(() => {
    for (const window of mocks.windows) {
      if (!window.destroyed) window.close()
    }
    for (const unsubscribe of suppressionUnsubscribers.splice(0)) {
      unsubscribe()
    }
    vi.clearAllTimers()
    vi.useRealTimers()
    setPlatform(originalPlatform)
  })

  it('creates no window while the app is shutting down, and works again after a cancelled quit', () => {
    beginShutdown()
    try {
      showTestNotification({ kind: 'meeting-detection' })
      expect(mocks.windows).toHaveLength(0)
    } finally {
      cancelShutdown()
    }
    showTestNotification({ kind: 'meeting-detection' })
    expect(mocks.windows).toHaveLength(1)
  })

  it.each(['meeting-detection', 'notes-ready', 'recording-started', undefined] as const)(
    'protects an unfocused visible macOS window for %s notifications',
    async (kind) => {
      setPlatform('darwin')
      const main = createMainWindow()
      mocks.getMainWindow.mockReturnValue(main)
      const onDismiss = vi.fn()
      showTestNotification({ kind, onDismiss })
      expect(main.hide).toHaveBeenCalledTimes(1)
      expect(main.hide.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.windows[0].loadURL.mock.invocationCallOrder[0]
      )
      mocks.ipcHandlers.get('notification:dismiss')?.()
      await Promise.resolve()
      expect(main.hide).toHaveBeenCalledTimes(2)
      expect(main.minimize).not.toHaveBeenCalled()
      expect(mocks.appHide).toHaveBeenCalledTimes(1)
      expect(onDismiss).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    { visible: false, minimized: false },
    { visible: true, minimized: true }
  ])('preserves hidden/minimized macOS state on close: %j', (state) => {
    setPlatform('darwin')
    const main = createMainWindow(state)
    mocks.getMainWindow.mockReturnValue(main)
    showTestNotification({ kind: 'meeting-detection' })
    expect(main.hide).not.toHaveBeenCalled()
    mocks.ipcHandlers.get('notification:dismiss')?.()
    expect(main.minimize).toHaveBeenCalledTimes(state.minimized ? 1 : 0)
    expect(main.hide).toHaveBeenCalledTimes(state.minimized ? 0 : 1)
    expect(mocks.appHide).toHaveBeenCalledTimes(1)
  })

  it('leaves a foreground main window alone on dismiss', () => {
    setPlatform('darwin')
    const main = createMainWindow({ focused: true })
    mocks.getMainWindow.mockReturnValue(main)
    showTestNotification()
    mocks.ipcHandlers.get('notification:dismiss')?.()
    expect(main.hide).not.toHaveBeenCalled()
    expect(main.minimize).not.toHaveBeenCalled()
    expect(mocks.appHide).not.toHaveBeenCalled()
  })

  it('keeps existing Windows visibility behavior on dismiss', () => {
    setPlatform('win32')
    const main = createMainWindow()
    mocks.getMainWindow.mockReturnValue(main)
    showTestNotification()
    mocks.ipcHandlers.get('notification:dismiss')?.()
    expect(main.hide).not.toHaveBeenCalled()
    expect(main.minimize).not.toHaveBeenCalled()
    expect(mocks.appHide).not.toHaveBeenCalled()
  })

  it('does not let a timeout or second click dismiss after the primary action', () => {
    setPlatform('darwin')
    const main = createMainWindow({ visible: false })
    mocks.getMainWindow.mockReturnValue(main)
    const onPrimaryAction = vi.fn(),
      onDismiss = vi.fn()
    showTestNotification({ onPrimaryAction, onDismiss, autoDismissMs: 100 })
    mocks.ipcHandlers.get('notification:primary-action')?.()
    mocks.ipcHandlers.get('notification:dismiss')?.()
    vi.advanceTimersByTime(100)
    expect(onPrimaryAction).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled()
    expect(main.hide).not.toHaveBeenCalled()
    expect(mocks.appHide).not.toHaveBeenCalled()
  })

  it('keeps a selection prompt open when auto dismissal is disabled', () => {
    const onDismiss = vi.fn()
    showTestNotification({ onDismiss, autoDismissMs: 0 })
    vi.advanceTimersByTime(60_000)
    expect(onDismiss).not.toHaveBeenCalled()
    expect(mocks.windows.at(-1)?.close).not.toHaveBeenCalled()
  })

  it('keeps the background app hidden on auto-dismiss', () => {
    setPlatform('darwin')
    const main = createMainWindow({ visible: false })
    mocks.getMainWindow.mockReturnValue(main)
    showTestNotification({ autoDismissMs: 100 })
    vi.advanceTimersByTime(100)
    expect(main.hide).toHaveBeenCalledTimes(1)
    expect(mocks.appHide).toHaveBeenCalledTimes(1)
  })

  it('does not suppress app activation merely because a notification is visible', () => {
    showTestNotification()

    expect(shouldSuppressNotificationActivation()).toBe(false)
  })

  it('suppresses app activation before dismiss IPC for an opted-in notification', () => {
    showTestNotification({
      kind: 'meeting-detection',
      suppressAppActivationWhileVisible: true
    })

    expect(shouldSuppressNotificationActivation()).toBe(true)
  })

  it('notifies subscribers when visible suppression starts and ends', () => {
    const listener = vi.fn()
    subscribeToSuppressionChanges(listener)

    showTestNotification({
      kind: 'meeting-detection',
      suppressAppActivationWhileVisible: true
    })

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenLastCalledWith(true)

    mocks.windows[0].close()

    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenLastCalledWith(false)
  })

  it('isolates subscriber failures from notification lifecycle updates', () => {
    const healthyListener = vi.fn()
    subscribeToSuppressionChanges(() => {
      throw new Error('listener failed')
    })
    subscribeToSuppressionChanges(healthyListener)

    expect(() =>
      showTestNotification({
        kind: 'meeting-detection',
        suppressAppActivationWhileVisible: true
      })
    ).not.toThrow()
    expect(healthyListener).toHaveBeenLastCalledWith(true)

    expect(() => mocks.windows[0].close()).not.toThrow()
    expect(healthyListener).toHaveBeenLastCalledWith(false)
  })

  it('stops notifying a subscriber after it unsubscribes', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToSuppressionChanges(listener)

    unsubscribe()
    showTestNotification({
      kind: 'meeting-detection',
      suppressAppActivationWhileVisible: true
    })
    mocks.windows[0].close()

    expect(listener).not.toHaveBeenCalled()
  })

  it('notifies subscribers when visible suppression is reset', () => {
    const listener = vi.fn()
    subscribeToSuppressionChanges(listener)
    showTestNotification({
      kind: 'meeting-detection',
      suppressAppActivationWhileVisible: true
    })

    resetNotificationActivationSuppressionForTests()

    expect(listener).toHaveBeenLastCalledWith(false)
  })

  it('briefly suppresses app activation after notification dismiss', () => {
    showTestNotification()

    mocks.ipcHandlers.get('notification:dismiss')?.()

    expect(shouldSuppressNotificationActivation()).toBe(true)

    vi.advanceTimersByTime(1_001)

    expect(shouldSuppressNotificationActivation()).toBe(false)
  })

  it('clears visible suppression when the active notification closes', () => {
    showTestNotification({ suppressAppActivationWhileVisible: true })

    mocks.windows[0].close()

    expect(shouldSuppressNotificationActivation()).toBe(false)
  })

  it('does not let a replaced window clear the newer notification policy', () => {
    showTestNotification({ suppressAppActivationWhileVisible: true })
    const replacedWindow = mocks.windows[0]
    replacedWindow.deferClosedEvent = true

    showTestNotification({ suppressAppActivationWhileVisible: true })
    replacedWindow.emitClosed()

    expect(shouldSuppressNotificationActivation()).toBe(true)

    mocks.windows[1].close()
    expect(shouldSuppressNotificationActivation()).toBe(false)
  })

  it('does not emit false when a replaced window closes after its opted-in replacement', () => {
    const listener = vi.fn()
    subscribeToSuppressionChanges(listener)
    showTestNotification({
      kind: 'meeting-detection',
      suppressAppActivationWhileVisible: true
    })
    const replacedWindow = mocks.windows[0]
    replacedWindow.deferClosedEvent = true

    showTestNotification({
      kind: 'meeting-detection',
      suppressAppActivationWhileVisible: true
    })
    replacedWindow.emitClosed()

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenLastCalledWith(true)

    mocks.windows[1].close()
    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenLastCalledWith(false)
  })

  it('emits false when an opted-in notification is replaced by a non-suppressing one', () => {
    const listener = vi.fn()
    subscribeToSuppressionChanges(listener)
    showTestNotification({
      kind: 'meeting-detection',
      suppressAppActivationWhileVisible: true
    })
    const replacedWindow = mocks.windows[0]
    replacedWindow.deferClosedEvent = true

    showTestNotification({ kind: 'notes-ready' })

    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenNthCalledWith(1, true)
    expect(listener).toHaveBeenNthCalledWith(2, false)

    replacedWindow.emitClosed()
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('preserves trailing suppression after an opted-in notification closes', async () => {
    showTestNotification({ suppressAppActivationWhileVisible: true })

    mocks.ipcHandlers.get('notification:dismiss')?.()
    await Promise.resolve()
    await Promise.resolve()

    expect(mocks.windows[0].destroyed).toBe(true)
    expect(shouldSuppressNotificationActivation()).toBe(true)

    vi.advanceTimersByTime(1_001)
    expect(shouldSuppressNotificationActivation()).toBe(false)
  })

  it('clears visible suppression after a programmatic hide without adding a trailing delay', async () => {
    showTestNotification({
      kind: 'meeting-detection',
      suppressAppActivationWhileVisible: true
    })

    hideNotificationWindow('meeting-detection')
    await Promise.resolve()
    await Promise.resolve()

    expect(mocks.windows[0].destroyed).toBe(true)
    expect(shouldSuppressNotificationActivation()).toBe(false)
  })

  it('keeps trailing suppression after auto-dismiss closes the notification', async () => {
    showTestNotification({
      suppressAppActivationWhileVisible: true,
      autoDismissMs: 100
    })

    vi.advanceTimersByTime(100)
    await Promise.resolve()
    await Promise.resolve()

    expect(mocks.windows[0].destroyed).toBe(true)
    expect(shouldSuppressNotificationActivation()).toBe(true)

    vi.advanceTimersByTime(1_001)
    expect(shouldSuppressNotificationActivation()).toBe(false)
  })

  it('does not suppress app activation after the primary action', () => {
    showTestNotification()

    mocks.ipcHandlers.get('notification:primary-action')?.()

    expect(shouldSuppressNotificationActivation()).toBe(false)
  })

  it('waits for rendered content and sizes the notification before showing it', async () => {
    showTestNotification({ kind: 'notes-ready', bodyTitle: 'A very long meeting title' })
    const win = mocks.windows[0]
    expect(win.showInactive).not.toHaveBeenCalled()
    win.webContents.executeJavaScript.mockResolvedValueOnce(219 as never)
    await win.loaded?.()
    expect(win.webContents.executeJavaScript).toHaveBeenCalledWith(
      'document.querySelector(".toast").offsetHeight + 26'
    )
    expect(win.setContentSize).toHaveBeenCalledWith(400, 219)
    expect(win.setContentSize.mock.invocationCallOrder[0]).toBeLessThan(
      win.showInactive.mock.invocationCallOrder[0]
    )
  })

  it('only accepts finite, bounded content heights from its own renderer', () => {
    showTestNotification()
    const win = mocks.windows[0]
    const resize = mocks.ipcHandlers.get('notification:resize')!
    resize({ sender: {} }, 200)
    resize({ sender: win.webContents }, Number.NaN)
    expect(win.setContentSize).not.toHaveBeenCalled()
    resize({ sender: win.webContents }, 2000)
    expect(win.setContentSize).toHaveBeenLastCalledWith(400, 884)
    resize({ sender: win.webContents }, 151.2)
    expect(win.setContentSize).toHaveBeenLastCalledWith(400, 152)
    win.close()
    expect(mocks.ipcHandlers.has('notification:resize')).toBe(false)
  })

  it('updates visible notification copy and theme and removes listeners on close', () => {
    showTestNotification({ kind: 'notes-ready' })
    const win = mocks.windows[0]
    setMainUiLanguage('de')
    refreshNotificationLocale()
    expect(win.webContents.send).toHaveBeenCalledWith('notification:locale', {
      lang: 'de',
      title: translate('de', 'notesReady.title'),
      body: translate('de', 'notesReady.body'),
      action: translate('de', 'notesReady.open'),
      dismiss: translate('de', 'common.dismiss')
    })
    mocks.theme.shouldUseDarkColors = true
    for (const listener of mocks.themeHandlers) listener()
    expect(win.webContents.send).toHaveBeenCalledWith('notification:appearance', true)
    win.close()
    expect(mocks.themeHandlers.size).toBe(0)
    const calls = win.webContents.send.mock.calls.length
    refreshNotificationLocale()
    expect(win.webContents.send).toHaveBeenCalledTimes(calls)
  })

  it('re-renders localized body and action text for a banner that supplies its own copy', () => {
    showTestNotification({
      kind: 'meeting-detection',
      localize: () => ({
        body: translate('de', 'recording.chooseWindow'),
        primaryActionLabel: translate('de', 'recording.selectWindow')
      })
    })
    const win = mocks.windows[0]
    setMainUiLanguage('de')
    refreshNotificationLocale()
    expect(win.webContents.send).toHaveBeenCalledWith(
      'notification:locale',
      expect.objectContaining({
        body: translate('de', 'recording.chooseWindow'),
        action: translate('de', 'recording.selectWindow')
      })
    )
  })
})

describe('notification window dismiss and hide reasons', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mocks.getMainWindow.mockReturnValue(null)
    mocks.ipcHandlers.clear()
    mocks.windows.length = 0
    resetNotificationActivationSuppressionForTests()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('tells a user dismiss from an auto-dismiss timeout', () => {
    const userDismiss = vi.fn()
    showTestNotification({ onDismiss: userDismiss })
    mocks.ipcHandlers.get('notification:dismiss')?.()
    expect(userDismiss).toHaveBeenCalledWith('user')

    const timedOut = vi.fn()
    showTestNotification({ onDismiss: timedOut, autoDismissMs: 100 })
    vi.advanceTimersByTime(100)
    expect(timedOut).toHaveBeenCalledWith('timeout')
  })

  it('reports a programmatic hide once with its reason, and never after a user action', () => {
    const onHidden = vi.fn()
    showTestNotification({ kind: 'meeting-detection', onHidden })
    hideNotificationWindow('recording-started', 'ignored')
    expect(onHidden).not.toHaveBeenCalled()
    hideNotificationWindow('meeting-detection', 'call_ended')
    hideNotificationWindow('meeting-detection', 'call_ended')
    expect(onHidden).toHaveBeenCalledTimes(1)
    expect(onHidden).toHaveBeenCalledWith('call_ended')

    const afterClick = vi.fn()
    showTestNotification({ kind: 'meeting-detection', onHidden: afterClick })
    mocks.ipcHandlers.get('notification:primary-action')?.()
    hideNotificationWindow('meeting-detection', 'call_ended')
    expect(afterClick).not.toHaveBeenCalled()
  })

  it('reports a replaced notification as superseded', () => {
    const onHidden = vi.fn()
    showTestNotification({ onHidden })
    showTestNotification()
    expect(onHidden).toHaveBeenCalledWith('superseded')
  })
})

describe('notification window meeting chooser', () => {
  // A title written to break out of the markup, the way an invitation could.
  const hostileTitle = '<img src=x onerror=alert(1)>"\'&amp;</b>'
  const choices = (titles: string[]) => ({
    items: titles.map((title) => ({
      title,
      time: '',
      label: '',
      color: null,
      provider: 'google' as const
    })),
    noneLabel: 'None of these',
    noneHint: 'Keep recording without a calendar meeting',
    groupLabel: 'Meetings in progress'
  })
  const pageOf = (index = 0): string =>
    decodeURIComponent(
      String(mocks.windows[index].loadURL.mock.calls[0][0]).replace(
        'data:text/html;charset=utf-8,',
        ''
      )
    )
  const choose = (index: unknown, sender: unknown = mocks.windows[0].webContents): void => {
    mocks.ipcHandlers.get('notification:choice')?.({ sender }, index)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    setMainUiLanguage('en')
    mocks.theme.shouldUseDarkColors = false
    mocks.themeHandlers.clear()
    mocks.getMainWindow.mockReturnValue(null)
    mocks.ipcHandlers.clear()
    mocks.windows.length = 0
    resetNotificationActivationSuppressionForTests()
  })

  afterEach(() => {
    for (const window of mocks.windows) {
      if (!window.destroyed) window.close()
    }
    vi.clearAllTimers()
    vi.useRealTimers()
    setPlatform(originalPlatform)
  })

  it('escapes meeting titles and writes no markup from them', () => {
    showTestNotification({
      kind: 'meeting-detection',
      title: 'Which meeting is this?',
      choices: choices([hostileTitle, 'Plain meeting']),
      onChoice: vi.fn()
    })
    const page = pageOf()
    expect(page).not.toContain('<img src=x')
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;amp;&lt;/b&gt;')
    // The script is fixed text: it never contains a title.
    const script = page.slice(page.indexOf('<script>'))
    expect(script).not.toContain('alert(1)')
    expect(script).not.toContain('Plain meeting')
    // Choices, then "None of these", in a labelled group inside a labelled dialog.
    expect(page).toContain('role="dialog" aria-labelledby="notification-title"')
    expect(page).toContain('role="group" id="choices" aria-label="Meetings in progress"')
    expect(page.match(/class="btn-choice/g)).toHaveLength(3)
    expect(page).toContain('data-index="-1"')
    expect(page).not.toContain('id="primary-action"')
  })

  it('draws each meeting as a row: colour bar, title, time range, provider icon and calendar', () => {
    const item = (title: string, time: string, label: string, color: string | null) => ({
      title,
      time,
      label,
      color,
      provider: 'google' as const
    })
    showTestNotification({
      kind: 'meeting-detection',
      choices: {
        items: [
          item('Sync', '2:00 – 2:30 PM', 'Work', '#336699'),
          item('Sync', '2:15 – 3:00 PM', 'Home', 'var(--color-clay)'),
          item('Solo', '', '', null)
        ],
        noneLabel: 'None of these',
        noneHint: 'Keep recording without a calendar meeting',
        groupLabel: 'Meetings in progress'
      },
      onChoice: vi.fn()
    })
    const page = pageOf()
    // Two meetings with the same title are told apart by their own time line.
    expect(page).toContain('<span class="ctime">2:00 – 2:30 PM</span>')
    expect(page).toContain('<span class="ctime">2:15 – 3:00 PM</span>')
    expect(page).toContain('<span class="clabel">Work</span>')
    expect(page).toContain('<span class="clabel">Home</span>')
    expect(page).toContain('style="background:#336699"')
    expect(page).toContain('style="background:var(--color-clay)"')
    expect(page).toContain('<svg width="13" height="13" viewBox="0 0 24 24" fill="none"')
    // No calendar or time known: no source and no time line, a neutral bar.
    const solo = page.slice(page.indexOf('>Solo<'), page.indexOf('data-index="-1"'))
    expect(solo).not.toContain('csrc')
    expect(solo).not.toContain('class="ctime"')
    expect(page).toContain('cbar cbar-none')
    // The dashed None row: mic tile, title and hint.
    expect(page).toContain('class="btn-choice btn-choice-none"')
    expect(page).toContain('<span class="mic"')
    expect(page).toContain('id="choice-none-hint">Keep recording without a calendar meeting</span>')
  })

  it('shows no time line for an untitled meeting whose title is its time', () => {
    showTestNotification({
      kind: 'meeting-detection',
      choices: {
        items: [
          {
            title: '2:00 – 2:30 PM',
            time: '2:00 – 2:30 PM',
            label: 'Work',
            color: null,
            provider: 'google'
          },
          { title: 'Sync', time: '2:00 – 2:30 PM', label: 'Work', color: null, provider: 'google' }
        ],
        noneLabel: 'None of these',
        noneHint: 'Keep recording without a calendar meeting',
        groupLabel: 'Meetings'
      },
      onChoice: vi.fn()
    })
    const page = pageOf()
    const firstRow = page.slice(page.indexOf('data-index="0"'), page.indexOf('data-index="1"'))
    expect(firstRow).not.toContain('class="ctime"')
    const secondRow = page.slice(page.indexOf('data-index="1"'), page.indexOf('data-index="-1"'))
    expect(secondRow).toContain('<span class="ctime">2:00 – 2:30 PM</span>')
  })

  it('re-renders the time ranges and labels of the rows by index when the language changes', async () => {
    showTestNotification({
      kind: 'meeting-detection',
      choices: choices(['a']),
      onChoice: vi.fn(),
      localize: () => ({
        title: 'T',
        body: 'B',
        primaryActionLabel: '',
        items: [
          {
            title: 'a',
            time: '14:00 – 14:30',
            label: 'Google Kalender',
            color: null,
            provider: 'google'
          }
        ]
      })
    })
    await mocks.windows[0].loaded?.()
    refreshNotificationLocale()
    const payload = (mocks.windows[0].webContents.send.mock.calls as unknown[][]).find(
      (call) => call[0] === 'notification:locale'
    )![1] as { items: unknown }
    // Only the text that changes with the language is sent, never a title or a colour.
    expect(payload.items).toEqual([{ time: '14:00 – 14:30', label: 'Google Kalender' }])
    const script = pageOf().slice(pageOf().indexOf('<script>'))
    expect(script).toContain("'.btn-choice[data-index=\"' + index + '\"]'")
    expect(script).toContain('label.textContent = item.label')
    expect(script).toContain("setAttribute('title', item.label)")
  })

  it('has a reduced-motion block and never waits for an animation that cannot end', async () => {
    showTestNotification({ choices: choices(['a']), onChoice: vi.fn() })
    const page = pageOf()
    const block = page.slice(page.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(block).toContain('.toast, .toast.dismissing { animation: none; }')
    expect(block).toContain('.dot { animation: none; }')
    expect(block).toContain('.btn-choice:active')
    expect(block).toContain('transform: none')
    // The window's own dismiss path falls back to a timeout, immediate under reduced motion.
    expect(page).toContain(
      "window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600"
    )
    // And so does the close animation main waits for.
    mocks.ipcHandlers.get('notification:dismiss')?.()
    const script = String(
      (mocks.windows[0].webContents.executeJavaScript.mock.calls as unknown[][]).at(-1)?.[0]
    )
    expect(script).toContain('prefers-reduced-motion: reduce')
    expect(script).toContain('setTimeout(resolve')
  })

  it('draws a colour only when it is a validated hex colour or an app colour token', () => {
    const hostile = [
      'red; background: url(x)',
      '#12345',
      '#12345g',
      '" onmouseover="alert(1)',
      'var(--color-evil)',
      'var(--color-sage); x:y'
    ]
    showTestNotification({
      kind: 'meeting-detection',
      choices: {
        items: [
          ...hostile.map((color) => ({
            title: 'T',
            time: '',
            label: '',
            color,
            provider: 'google' as const
          })),
          { title: 'Upper', time: '', label: '', color: '#ABCDEF', provider: 'google' as const }
        ],
        noneLabel: 'None of these',
        noneHint: 'Keep recording without a calendar meeting',
        groupLabel: 'Meetings'
      },
      onChoice: vi.fn()
    })
    const page = pageOf()
    // Only the first three rows are drawn; none of them has a style attribute.
    const body = page.slice(page.indexOf('<body>'))
    expect(body).not.toContain('style=')
    expect(safeChoiceColor('#ABCDEF')).toBe('#abcdef')
    for (const token of ACCOUNT_COLOR_TOKENS) expect(safeChoiceColor(token)).toBe(token)
    for (const color of [...hostile, null, undefined, 5]) expect(safeChoiceColor(color)).toBeNull()
  })

  it('defines the six app colour tokens for the light and the dark banner', () => {
    showTestNotification({ choices: choices(['a']), onChoice: vi.fn() })
    const page = pageOf()
    const dark = page.slice(page.indexOf('.toast.dark {\n    --color-sage'))
    expect(page).toContain('--color-sage: #4a6b4e;')
    expect(dark).toContain('--color-sage: #8fb392;')
    for (const name of ['clay', 'dusk', 'mist', 'beta-blue', 'beta-orange']) {
      expect(page.match(new RegExp(`--color-${name}:`, 'g'))).toHaveLength(2)
    }
  })

  it('escapes the calendar label and shows the macOS tile with the day of the month', () => {
    showTestNotification({
      kind: 'meeting-detection',
      choices: {
        items: [
          {
            title: 'A',
            time: '1:00 PM',
            label: '<b>x</b>"',
            color: null,
            provider: 'macos-calendar'
          }
        ],
        noneLabel: 'None of these',
        noneHint: 'Keep recording without a calendar meeting',
        groupLabel: 'Meetings'
      },
      onChoice: vi.fn()
    })
    const page = pageOf()
    expect(page).toContain('<span class="clabel">&lt;b&gt;x&lt;/b&gt;&quot;</span>')
    expect(page).toContain(`>${new Date().getDate()}</text>`)
  })

  it('offers at most three meetings', () => {
    const onChoice = vi.fn()
    showTestNotification({ choices: choices(['a', 'b', 'c', 'd', 'e']), onChoice })
    expect(pageOf().match(/data-index="-?\d"/g)).toHaveLength(4)
    choose(3)
    expect(onChoice).not.toHaveBeenCalled()
    choose(2)
    expect(onChoice).toHaveBeenCalledWith(2)
  })

  it('reports the picked index, and null for "None of these"', () => {
    const onChoice = vi.fn()
    showTestNotification({ choices: choices(['a', 'b']), onChoice })
    choose(1)
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(onChoice).toHaveBeenCalledWith(1)
    // The window closes after a pick and answers once.
    choose(0)
    expect(onChoice).toHaveBeenCalledTimes(1)

    const none = vi.fn()
    showTestNotification({ choices: choices(['a']), onChoice: none })
    choose(-1, mocks.windows[1].webContents)
    expect(none).toHaveBeenCalledWith(null)
  })

  it('ignores a pick from another window', () => {
    const onChoice = vi.fn()
    const dismiss = vi.fn()
    showTestNotification({ choices: choices(['a', 'b']), onChoice, onDismiss: dismiss })
    choose(0, { id: 'another-window' })
    choose(0, null)
    expect(onChoice).not.toHaveBeenCalled()
    expect(dismiss).not.toHaveBeenCalled()
    // The real window can still pick afterwards.
    choose(0)
    expect(onChoice).toHaveBeenCalledWith(0)
  })

  it.each([1.5, NaN, Infinity, -2, 2, 99, '1', null, undefined, {}, [0]])(
    'ignores the index %j',
    (index) => {
      const onChoice = vi.fn()
      showTestNotification({ choices: choices(['a', 'b']), onChoice })
      choose(index)
      expect(onChoice).not.toHaveBeenCalled()
      // The chooser is still waiting for a real pick.
      choose(1)
      expect(onChoice).toHaveBeenCalledWith(1)
    }
  )

  it('removes the choice listener when the window closes', () => {
    showTestNotification({ choices: choices(['a']), onChoice: vi.fn() })
    expect(mocks.ipcHandlers.has('notification:choice')).toBe(true)
    mocks.windows[0].close()
    expect(mocks.ipcHandlers.has('notification:choice')).toBe(false)
  })

  it('removes the listener of a chooser that another notification replaces', () => {
    const onChoice = vi.fn()
    showTestNotification({ choices: choices(['a']), onChoice })
    showTestNotification({ kind: 'notes-ready' })
    expect(mocks.ipcHandlers.has('notification:choice')).toBe(false)
    choose(0, mocks.windows[0].webContents)
    expect(onChoice).not.toHaveBeenCalled()
  })

  it('treats the timeout as a dismiss after about two minutes', () => {
    const onDismiss = vi.fn()
    const onChoice = vi.fn()
    showTestNotification({
      choices: choices(['a']),
      onChoice,
      onDismiss,
      autoDismissMs: 120_000
    })
    vi.advanceTimersByTime(119_000)
    expect(onDismiss).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2_000)
    expect(onDismiss).toHaveBeenCalledWith('timeout')
    expect(onChoice).not.toHaveBeenCalled()
  })

  it('closes with the dismiss button and has no keyboard handling', () => {
    const onDismiss = vi.fn()
    showTestNotification({ choices: choices(['a']), onChoice: vi.fn(), onDismiss })
    expect(pageOf()).not.toContain('keydown')
    mocks.ipcHandlers.get('notification:dismiss')?.()
    expect(onDismiss).toHaveBeenCalledWith('user')
  })

  it('stays unfocusable and mouse-only, the chooser included, on every platform', () => {
    for (const [index, platform] of (['darwin', 'win32'] as const).entries()) {
      setPlatform(platform)
      showTestNotification({ choices: choices(['a']), onChoice: vi.fn() })
      expect(mocks.windows[index].options).toMatchObject({ focusable: false })
      expect(mocks.windows[index].options).not.toHaveProperty('acceptFirstMouse')
    }
  })

  it('re-renders the title, the none label and the group label when the language changes', async () => {
    showTestNotification({
      kind: 'meeting-detection',
      title: 'Which meeting is this?',
      choices: choices([hostileTitle]),
      onChoice: vi.fn(),
      localize: () => ({
        title: 'Welches Meeting ist das?',
        body: 'Wähle eines aus.',
        primaryActionLabel: '',
        noneLabel: 'Keines davon',
        noneHint: 'Aufnahme ohne Kalendertermin fortsetzen',
        groupLabel: 'Laufende Meetings'
      })
    })
    await mocks.windows[0].loaded?.()
    refreshNotificationLocale()
    expect(mocks.windows[0].webContents.send).toHaveBeenCalledWith(
      'notification:locale',
      expect.objectContaining({
        title: 'Welches Meeting ist das?',
        body: 'Wähle eines aus.',
        noneLabel: 'Keines davon',
        noneHint: 'Aufnahme ohne Kalendertermin fortsetzen',
        groupLabel: 'Laufende Meetings'
      })
    )
  })
})

describe('notification window with a second answer (the "Always pick it" question)', () => {
  const pageOf = (index = 0): string =>
    decodeURIComponent(
      String(mocks.windows[index].loadURL.mock.calls[0][0]).replace(
        'data:text/html;charset=utf-8,',
        ''
      )
    )
  const question = (extra: Partial<Parameters<typeof showNotificationWindow>[0]> = {}) =>
    showTestNotification({
      kind: 'series-preference',
      title: 'Recording “<b>Weekly</b>”',
      body: 'It repeats.',
      primaryActionLabel: 'Always pick it',
      secondaryActionLabel: 'Ask <each> time',
      onSecondaryAction: vi.fn(),
      autoDismissMs: 20_000,
      ...extra
    })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    setMainUiLanguage('en')
    mocks.theme.shouldUseDarkColors = false
    mocks.themeHandlers.clear()
    mocks.getMainWindow.mockReturnValue(null)
    mocks.ipcHandlers.clear()
    mocks.windows.length = 0
    resetNotificationActivationSuppressionForTests()
  })

  afterEach(() => {
    for (const window of mocks.windows) {
      if (!window.destroyed) window.close()
    }
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('draws a secondary and a primary button on their own row, with escaped text, light and dark', () => {
    question()
    const page = pageOf()
    expect(page).toContain('id="secondary-action"')
    expect(page).toContain('Ask &lt;each&gt; time')
    expect(page).not.toContain('<each>')
    expect(page).not.toContain('<b>Weekly</b>')
    expect(page).toContain('id="primary-action"')
    expect(page).toContain('class="toast followup"')
    expect(page).toContain('role="dialog" aria-labelledby="notification-title"')
    // Styled for both appearances, and still with the dismiss button.
    expect(page).toContain('.toast.dark .btn-secondary')
    expect(page).toContain('.toast.dark .btn-record.btn-sage')
    expect(page).toContain('id="dismiss"')
    expect(page).toContain("'notification:secondary-action'")
  })

  it('draws no secondary button for an ordinary banner', () => {
    showTestNotification({})
    expect(pageOf()).not.toContain('id="secondary-action"')
    expect(pageOf()).not.toContain('class="toast followup"')
    expect(mocks.ipcHandlers.has('notification:secondary-action')).toBe(false)
  })

  it('answers once through the secondary button, and never as a primary action or dismiss', () => {
    const onSecondaryAction = vi.fn()
    const onPrimaryAction = vi.fn()
    const onDismiss = vi.fn()
    question({ onSecondaryAction, onPrimaryAction, onDismiss })
    mocks.ipcHandlers.get('notification:secondary-action')?.()
    mocks.ipcHandlers.get('notification:primary-action')?.()
    vi.advanceTimersByTime(21_000)
    expect(onSecondaryAction).toHaveBeenCalledTimes(1)
    expect(onPrimaryAction).not.toHaveBeenCalled()
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('goes away after 20 seconds as a timeout, which is no answer', () => {
    const onSecondaryAction = vi.fn()
    const onPrimaryAction = vi.fn()
    const onDismiss = vi.fn()
    question({ onSecondaryAction, onPrimaryAction, onDismiss })
    vi.advanceTimersByTime(19_000)
    expect(onDismiss).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2_000)
    expect(onDismiss).toHaveBeenCalledWith('timeout')
    expect(onSecondaryAction).not.toHaveBeenCalled()
    expect(onPrimaryAction).not.toHaveBeenCalled()
  })

  it('re-renders the title, body and both buttons when the language changes', async () => {
    question({
      localize: () => ({
        title: '„Weekly“ wird aufgenommen',
        body: 'Der Termin wiederholt sich.',
        primaryActionLabel: 'Immer auswählen',
        secondaryActionLabel: 'Jedes Mal fragen'
      })
    })
    await mocks.windows[0].loaded?.()
    refreshNotificationLocale()
    expect(mocks.windows[0].webContents.send).toHaveBeenCalledWith(
      'notification:locale',
      expect.objectContaining({
        title: '„Weekly“ wird aufgenommen',
        action: 'Immer auswählen',
        secondary: 'Jedes Mal fragen'
      })
    )
    expect(pageOf()).toContain("getElementById('secondary-action')")
  })

  it('shows only when idle if asked to: never over a banner still waiting for an answer', () => {
    showTestNotification({})
    expect(showNotificationWindow({ ...questionOptions(), onlyWhenIdle: true })).toBe(false)
    expect(mocks.windows).toHaveLength(1)
    expect(mocks.windows[0].close).not.toHaveBeenCalled()
  })

  it('replaces a banner that was already answered or hidden, and the old one cannot close it', async () => {
    const onChoice = vi.fn()
    showTestNotification({
      kind: 'meeting-detection',
      choices: {
        items: [{ title: 'a', time: '', label: '', color: null, provider: 'google' }],
        noneLabel: 'None',
        noneHint: '',
        groupLabel: 'Meetings'
      },
      onChoice: () => {
        onChoice()
        // The answer starts the question straight away, inside the answering call.
        expect(showNotificationWindow({ ...questionOptions(), onlyWhenIdle: true })).toBe(true)
      }
    })
    mocks.ipcHandlers.get('notification:choice')?.({ sender: mocks.windows[0].webContents }, 0)
    expect(onChoice).toHaveBeenCalled()
    expect(mocks.windows).toHaveLength(2)
    await Promise.resolve()
    await Promise.resolve()
    // The question is the live window: finishing the answer did not close it.
    expect(mocks.windows[1].close).not.toHaveBeenCalled()

    // A hidden banner no longer waits either.
    hideNotificationWindow()
    expect(showNotificationWindow({ ...questionOptions(), onlyWhenIdle: true })).toBe(true)
  })

  it('hides only a question when asked for its own kind', () => {
    question()
    hideNotificationWindow('meeting-detection', 'recording_started')
    expect(mocks.windows[0].webContents.executeJavaScript).not.toHaveBeenCalled()
    hideNotificationWindow('series-preference', 'service_stopped')
    expect(mocks.windows[0].webContents.executeJavaScript).toHaveBeenCalled()
  })
})

function questionOptions(): Parameters<typeof showNotificationWindow>[0] {
  return {
    kind: 'series-preference',
    title: 'Recording',
    body: 'It repeats.',
    primaryActionLabel: 'Always pick it',
    secondaryActionLabel: 'Ask each time',
    onPrimaryAction: vi.fn(),
    onSecondaryAction: vi.fn(),
    onDismiss: vi.fn()
  }
}
