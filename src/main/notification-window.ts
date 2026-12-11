import { app, BrowserWindow, nativeTheme, screen, ipcMain } from 'electron'
import { getMainWindow } from './services/main-window'
import { isShuttingDown } from './services/shutdown-state'
import { getMainUiLanguage, tMain } from './services/ui-locale'
import { htmlLangForUiLanguage } from '../shared/ui-language'
import type { CalendarProviderType } from '../shared/types'

let notificationWindow: BrowserWindow | null = null
let notificationLocaleUpdater: (() => void) | null = null
let notificationKind: NotificationKind | null = null
let autoDismissTimer: ReturnType<typeof setTimeout> | null = null
let cleanupListeners: (() => void) | null = null
// Pending notification for programmatic-hide reporting; cleared once the user acts on it.
let notifyHidden: ((reason: NotificationHideReason) => void) | null = null
let suppressAppActivationUntil = 0
let suppressAppActivationWhileNotificationVisible = false
type NotificationActivationSuppressionListener = (isSuppressed: boolean) => void
const notificationActivationSuppressionListeners =
  new Set<NotificationActivationSuppressionListener>()

function setNotificationActivationSuppression(isSuppressed: boolean): void {
  if (suppressAppActivationWhileNotificationVisible === isSuppressed) {
    return
  }

  suppressAppActivationWhileNotificationVisible = isSuppressed
  for (const listener of [...notificationActivationSuppressionListeners]) {
    try {
      listener(isSuppressed)
    } catch {
      // A consumer must not prevent the native notification from being shown or closed.
    }
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** At most this many meetings are offered; the caller ranks them and the window enforces it. */
export const MAX_NOTIFICATION_CHOICES = 3

/** One meeting in a chooser. All text is from calendars and is only ever written as text. */
export interface NotificationChoiceItem {
  title: string
  /** Localized start-end range, e.g. "2:00 – 2:30 PM"; empty when the start is unknown. */
  time: string
  /** Calendar title, account email or provider name; empty when unknown. */
  label: string
  /** `#rrggbb` or a `var(--color-…)` token; null when unknown. */
  color: string | null
  provider: CalendarProviderType
}

/**
 * A chooser: one button per meeting, then "None of these". The titles are meeting titles, which
 * come from other people's invitations, so they are only ever written as text.
 */
export interface NotificationChoices {
  items: NotificationChoiceItem[]
  noneLabel: string
  /** Names the group of buttons for screen readers. */
  groupLabel: string
}

interface NotificationOptions {
  title: string
  body: string
  bodyTitle?: string
  primaryActionLabel: string
  /**
   * Re-renders the text when the app language changes while the notification is open. Only the
   * words AutoDoc supplies are re-rendered; the meeting labels are left as they are.
   */
  localize?: () => {
    title?: string
    body: string
    primaryActionLabel: string
    noneLabel?: string
    groupLabel?: string
  }
  onPrimaryAction: () => void
  /** Replaces the primary action with a chooser. */
  choices?: NotificationChoices
  /** The index of the chosen item, or null for "None of these". Only valid indexes arrive. */
  onChoice?: (index: number | null) => void
  onDismiss: (reason: NotificationDismissReason) => void
  /** Called when the app (not the user) hides or replaces this notification. */
  onHidden?: (reason: NotificationHideReason) => void
  kind?: NotificationKind
  autoDismissMs?: number
  suppressAppActivationWhileVisible?: boolean
}

export type NotificationDismissReason = 'user' | 'timeout'
export type NotificationHideReason = string
export type NotificationKind =
  | 'meeting-detection'
  | 'notes-ready'
  | 'recording-started'
  | 'audio-only-reminder'

export function onNotificationActivationSuppressionChange(
  listener: NotificationActivationSuppressionListener
): () => void {
  notificationActivationSuppressionListeners.add(listener)
  return () => {
    notificationActivationSuppressionListeners.delete(listener)
  }
}

export function shouldSuppressNotificationActivation(): boolean {
  if (suppressAppActivationWhileNotificationVisible) {
    return true
  }

  if (suppressAppActivationUntil > 0) {
    if (Date.now() <= suppressAppActivationUntil) {
      return true
    }
    suppressAppActivationUntil = 0
  }

  return false
}

export function resetNotificationActivationSuppressionForTests(): void {
  suppressAppActivationUntil = 0
  setNotificationActivationSuppression(false)
}

function clearAutoDismissTimer(): void {
  if (autoDismissTimer) {
    clearTimeout(autoDismissTimer)
    autoDismissTimer = null
  }
}

// A non-focusable notification can still cause macOS to raise another app window
// before the dismiss IPC arrives. Preserve the same background state for every kind.
function prepareNotificationDismissal(): () => void {
  const mainWindow = getMainWindow()
  const wasMainWindowVisible = mainWindow?.isVisible() ?? false
  const wasMainWindowMinimized = mainWindow?.isMinimized() ?? false
  const wasMainWindowFocused = mainWindow?.isFocused() ?? false
  if (
    process.platform === 'darwin' &&
    mainWindow &&
    wasMainWindowVisible &&
    !wasMainWindowFocused &&
    !wasMainWindowMinimized
  ) {
    mainWindow.hide()
  }

  return () => {
    const window = getMainWindow()
    if (!window) {
      if (!wasMainWindowFocused && process.platform === 'darwin') {
        app.hide()
      }
      return
    }
    if (process.platform === 'darwin') {
      if (!wasMainWindowFocused) {
        if (wasMainWindowMinimized) {
          window.minimize()
        } else {
          window.hide()
        }
      } else if (wasMainWindowMinimized) {
        window.minimize()
      } else if (!wasMainWindowVisible) {
        window.hide()
      }
    }
    if (!wasMainWindowFocused && process.platform === 'darwin') {
      app.hide()
    }
  }
}

/** Refresh an already-visible notification when the user switches app language. */
export function refreshNotificationLocale(): void {
  notificationLocaleUpdater?.()
}

/** Returns false when no window was created because the app is shutting down. */
export function showNotificationWindow(options: NotificationOptions): boolean {
  // A banner created while Electron is closing windows is never closed and abandons the quit.
  if (isShuttingDown()) return false
  if (notificationWindow) {
    clearAutoDismissTimer()
    notifyHidden?.('superseded')
    notifyHidden = null
    cleanupListeners?.()
    cleanupListeners = null
    notificationWindow.close()
  }

  const preserveMainWindowState = prepareNotificationDismissal()
  const choices: NotificationChoices | undefined = options.choices
    ? { ...options.choices, items: options.choices.items.slice(0, MAX_NOTIFICATION_CHOICES) }
    : undefined

  const primaryDisplay = screen.getPrimaryDisplay()
  const workArea = primaryDisplay.workArea
  const winWidth = 400
  const winHeight = 160 // Sized to the rendered content before showing the window.
  const x = Math.round(workArea.x + (workArea.width - winWidth) / 2)
  const y = workArea.y + 8

  const win = new BrowserWindow({
    width: winWidth,
    height: winHeight,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false, // We draw our own shadow via CSS
    // Never focusable, the chooser included: a click must not activate AutoDoc or take the
    // keyboard from the call. The chooser is mouse-only.
    focusable: false,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  })
  notificationWindow = win
  notificationKind = options.kind ?? null
  setNotificationActivationSuppression(options.suppressAppActivationWhileVisible === true)

  notifyHidden = options.onHidden ?? null
  const ownNotifyHidden = notifyHidden
  const clearHiddenNotifier = (): void => {
    if (notifyHidden === ownNotifyHidden) notifyHidden = null
  }
  let actionHandled = false
  const handlePrimaryAction = (): void => {
    if (actionHandled) return
    actionHandled = true
    clearHiddenNotifier()
    clearAutoDismissTimer()
    try {
      options.onPrimaryAction()
    } finally {
      animateOut()
    }
  }
  const handleDismiss = (reason: NotificationDismissReason = 'user'): void => {
    if (actionHandled) return
    actionHandled = true
    clearHiddenNotifier()
    clearAutoDismissTimer()
    try {
      suppressAppActivationUntil = Date.now() + 1_000
      preserveMainWindowState()
      options.onDismiss(reason)
    } finally {
      animateOut()
    }
  }

  const dismissListener = (): void => handleDismiss('user')
  ipcMain.once('notification:primary-action', handlePrimaryAction)
  ipcMain.once('notification:dismiss', dismissListener)

  // A pick is a decision the user made on this window: another window, or a value that is not a
  // whole number in range, is ignored.
  const choiceListener = (event: Electron.IpcMainEvent, index: unknown): void => {
    if (!choices || event.sender !== win.webContents || win.isDestroyed()) return
    if (typeof index !== 'number' || !Number.isInteger(index)) return
    if (index < -1 || index >= choices.items.length) return
    if (actionHandled) return
    actionHandled = true
    clearHiddenNotifier()
    clearAutoDismissTimer()
    try {
      options.onChoice?.(index === -1 ? null : index)
    } finally {
      animateOut()
    }
  }
  if (choices) ipcMain.on('notification:choice', choiceListener)

  const updateLocale = (): void => {
    if (win.isDestroyed()) return
    const notesReady = options.kind === 'notes-ready'
    const localized = options.localize?.()
    win.webContents.send('notification:locale', {
      lang: htmlLangForUiLanguage(getMainUiLanguage()),
      title: notesReady ? tMain('notesReady.title') : (localized?.title ?? options.title),
      body: notesReady
        ? tMain('notesReady.body')
        : localized
          ? localized.body
          : options.kind === 'meeting-detection'
            ? tMain('recording.wouldYouLikeToStart')
            : options.body,
      action: notesReady
        ? tMain('notesReady.open')
        : localized
          ? localized.primaryActionLabel
          : options.kind === 'meeting-detection'
            ? tMain('recording.startNotes')
            : options.primaryActionLabel,
      dismiss: tMain('common.dismiss'),
      noneLabel: localized?.noneLabel ?? choices?.noneLabel,
      groupLabel: localized?.groupLabel ?? choices?.groupLabel
    })
  }
  notificationLocaleUpdater = updateLocale
  const resize = (event: Electron.IpcMainEvent, height: unknown): void => {
    if (
      event.sender !== win.webContents ||
      win.isDestroyed() ||
      typeof height !== 'number' ||
      !Number.isFinite(height)
    )
      return
    win.setContentSize(winWidth, Math.min(workArea.height - 16, Math.max(100, Math.ceil(height))))
  }
  ipcMain.on('notification:resize', resize)
  const cleanup = (): void => {
    ipcMain.removeListener('notification:primary-action', handlePrimaryAction)
    ipcMain.removeListener('notification:dismiss', dismissListener)
    ipcMain.removeListener('notification:resize', resize)
    ipcMain.removeListener('notification:choice', choiceListener)
    if (notificationLocaleUpdater === updateLocale) notificationLocaleUpdater = null
  }
  cleanupListeners = cleanup

  win.on('closed', () => {
    cleanup()
    nativeTheme.removeListener('updated', updateNotificationTheme)
    if (cleanupListeners === cleanup) {
      cleanupListeners = null
    }
    if (notificationWindow === win) {
      clearAutoDismissTimer()
      notificationWindow = null
      notificationKind = null
      setNotificationActivationSuppression(false)
    }
  })

  const title = escapeHtml(options.title)
  const body = escapeHtml(options.body)
  // Keep the meeting title separate from the complete translated status sentence.
  const subtitle = options.bodyTitle
    ? `<div class="meeting-title" title="${escapeHtml(options.bodyTitle)}">${escapeHtml(options.bodyTitle)}</div><div class="subtitle">${escapeHtml(tMain('notesReady.body'))}</div>`
    : `<div class="subtitle">${body}</div>`
  const primaryActionLabel = escapeHtml(options.primaryActionLabel)
  const dismissButton = `<button class="btn-x" id="dismiss" aria-label="${escapeHtml(tMain('common.dismiss'))}">
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
          <line x1="2" y1="2" x2="10" y2="10"/><line x1="10" y1="2" x2="2" y2="10"/>
        </svg>
      </button>`
  // Meeting titles are other people's text: they are HTML-escaped here and never reach a script.
  const choiceButtons = choices
    ? choices.items
        .map((item, index) => {
          // Until the banner draws the full row, meetings with the same title say apart by time.
          const sameTitle = choices.items.filter(
            (other) => other.title.toLowerCase() === item.title.toLowerCase()
          ).length
          const label =
            item.time && item.title !== item.time && sameTitle > 1
              ? `${item.title} · ${item.time}`
              : item.title
          return `<button class="btn-choice" type="button" data-index="${index}" title="${escapeHtml(label)}"><span class="choice-label">${escapeHtml(label)}</span></button>`
        })
        .join('') +
      `<button class="btn-choice btn-choice-none" type="button" data-index="-1" id="choice-none">${escapeHtml(choices.noneLabel)}</button>`
    : ''
  const choicesHtml = choices
    ? `<div class="choices" role="group" id="choices" aria-label="${escapeHtml(choices.groupLabel)}">${choiceButtons}</div>`
    : ''
  const actionsHtml = choices
    ? `<div class="actions">${dismissButton}</div>`
    : `<div class="actions"><button class="btn-record" id="primary-action">${primaryActionLabel}</button>${dismissButton}</div>`

  const html = `<!DOCTYPE html>
<html lang="${htmlLangForUiLanguage(getMainUiLanguage())}">
<head>
<meta charset="UTF-8">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body {
    background: transparent;
    overflow: hidden;
    -webkit-user-select: none;
    cursor: default;
  }
  body { padding: 6px 12px 20px; }

  .toast {
    display: grid;
    grid-template-columns: 10px minmax(0, 1fr) auto;
    align-items: center;
    gap: 14px;
    padding: 14px 14px 14px 16px;
    background: rgba(255, 255, 255, 0.98);
    backdrop-filter: blur(24px) saturate(1.4);
    -webkit-backdrop-filter: blur(24px) saturate(1.4);
    border: 1px solid rgba(0, 0, 0, 0.06);
    border-radius: 16px;
    box-shadow:
      0 12px 40px rgba(0, 0, 0, 0.10),
      0 4px 12px rgba(0, 0, 0, 0.04),
      0 0 0 0.5px rgba(0, 0, 0, 0.03);
    animation: slideDown 0.35s cubic-bezier(0.16, 1, 0.3, 1);
    font-family: 'DM Sans', system-ui, sans-serif;
  }

  @keyframes slideDown {
    from { transform: translateY(-100%) scale(0.96); opacity: 0; }
    to { transform: translateY(0) scale(1); opacity: 1; }
  }

  @keyframes slideUp {
    from { transform: translateY(0) scale(1); opacity: 1; }
    to { transform: translateY(-100%) scale(0.96); opacity: 0; }
  }

  .toast.dismissing {
    animation: slideUp 0.25s cubic-bezier(0.4, 0, 1, 1) forwards;
  }

  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #7A9E7E;
    animation: pulse 2s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.5; transform: scale(0.85); }
  }

  .text { min-width: 0; }

  .title {
    font-size: 13px;
    font-weight: 600;
    color: #1A1A17;
    letter-spacing: -0.02em;
    line-height: 1.3;
    overflow-wrap: anywhere;
    white-space: normal;
  }

  .title.user-title {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  /* Wraps to at most three lines, which the fixed window height already fits. */
  .subtitle {
    font-size: 11.5px;
    color: #62615a;
    line-height: 1.25;
    margin-top: 1px;
    overflow-wrap: anywhere;
    white-space: normal;
  }

  .meeting-title {
    margin-top: 3px;
    font-size: 11.5px;
    line-height: 1.4;
    color: #62615a;
    white-space: normal;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .actions {
    display: flex;
    max-width: 160px;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .btn-record {
    padding: 7px 16px;
    border-radius: 10px;
    border: none;
    background: #1A1A17;
    color: white;
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: -0.01em;
    cursor: pointer;
    transition: all 0.15s ease;
    white-space: normal;
    min-width: 0;
    max-width: 128px;
    overflow-wrap: anywhere;
    line-height: 1.25;
  }
  .btn-record:hover { background: #3d3b37; }
  .btn-record:active { transform: scale(0.97); }

  .btn-x {
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: #6b6a63;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.15s ease;
    font-family: inherit;
  }
  .btn-x:hover { background: rgba(0,0,0,0.05); color: #62615a; }
  .btn-x svg { width: 12px; height: 12px; }

  .choices {
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .btn-choice {
    width: 100%;
    padding: 8px 12px;
    border-radius: 10px;
    border: 1px solid rgba(0, 0, 0, 0.10);
    background: transparent;
    color: #1A1A17;
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: -0.01em;
    text-align: left;
    cursor: pointer;
    line-height: 1.25;
    overflow-wrap: anywhere;
    white-space: normal;
  }
  .btn-choice .choice-label {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .btn-choice:hover { background: rgba(0, 0, 0, 0.05); }
  .btn-choice:active { transform: scale(0.99); }
  .btn-choice-none { font-weight: 500; color: #62615a; }

  .toast.dark {
    background: rgba(42, 42, 36, 0.96);
    border: 1px solid rgba(245, 245, 240, 0.10);
    box-shadow:
      0 12px 40px rgba(0, 0, 0, 0.36),
      0 4px 12px rgba(0, 0, 0, 0.22);
  }
  .toast.dark .title { color: #F5F5F0; }
  .toast.dark .meeting-title { color: #C8C6BC; }
  .toast.dark .subtitle { color: #9C9B94; }
  .toast.dark .btn-record { background: #F5F5F0; color: #1C1C18; }
  .toast.dark .btn-record:hover { background: #C8C6BC; }
  .toast.dark .btn-x { color: #AAA99F; }
  .toast.dark .btn-x:hover { background: rgba(255,255,255,0.08); color: #C8C6BC; }
  .toast.dark .btn-choice { color: #F5F5F0; border-color: rgba(245, 245, 240, 0.16); }
  .toast.dark .btn-choice:hover { background: rgba(255,255,255,0.08); }
  .toast.dark .btn-choice-none { color: #C8C6BC; }
</style>
</head>
<body>
  <div class="toast${nativeTheme.shouldUseDarkColors ? ' dark' : ''}"${choices ? ' role="dialog" aria-labelledby="notification-title"' : ''}>
    <div class="dot"></div>
    <div class="text">
      <div class="title${options.kind === 'meeting-detection' ? ' user-title' : ''}" id="notification-title" title="${title}">${title}</div>
      ${subtitle}
    </div>
    ${actionsHtml}
    ${choicesHtml}
  </div>
  <script>
    const { ipcRenderer } = require('electron');
    // Layout height is stable during the entrance transform; a scaled bounding
    // rect can under-size the native window and clip wrapped notification text.
    const reportSize = () => ipcRenderer.send('notification:resize', document.querySelector('.toast').offsetHeight + 26);
    new ResizeObserver(reportSize).observe(document.querySelector('.toast'));
    ipcRenderer.on('notification:locale', (_event, copy) => {
      document.documentElement.lang = copy.lang;
      document.querySelector('.title').textContent = copy.title;
      document.querySelector('.title').title = copy.title;
      document.querySelector('.subtitle').textContent = copy.body;
      const primary = document.getElementById('primary-action');
      if (primary) primary.textContent = copy.action;
      document.getElementById('dismiss').setAttribute('aria-label', copy.dismiss);
      const none = document.getElementById('choice-none');
      if (none && copy.noneLabel) none.textContent = copy.noneLabel;
      const group = document.getElementById('choices');
      if (group && copy.groupLabel) group.setAttribute('aria-label', copy.groupLabel);
      reportSize();
    });
    ipcRenderer.on('notification:appearance', (_event, dark) => {
      document.querySelector('.toast').classList.toggle('dark', dark);
    });
    function dismiss(channel) {
      const toast = document.querySelector('.toast');
      if (channel === 'notification:dismiss') {
        ipcRenderer.send(channel);
        return;
      }
      toast.classList.add('dismissing');
      toast.addEventListener('animationend', () => ipcRenderer.send(channel), { once: true });
    }
    const primaryButton = document.getElementById('primary-action');
    if (primaryButton) primaryButton.onclick = () => dismiss('notification:primary-action');
    document.getElementById('dismiss').onclick = () => dismiss('notification:dismiss');
    document.querySelectorAll('.btn-choice').forEach((button) => {
      button.onclick = () => ipcRenderer.send('notification:choice', Number(button.dataset.index));
    });
  </script>
</body>
</html>`

  function updateNotificationTheme(): void {
    if (!win.isDestroyed())
      win.webContents.send('notification:appearance', nativeTheme.shouldUseDarkColors)
  }
  nativeTheme.on('updated', updateNotificationTheme)
  win.webContents.once('did-finish-load', async () => {
    try {
      const height = await win.webContents.executeJavaScript(
        'document.querySelector(".toast").offsetHeight + 26'
      )
      if (!win.isDestroyed() && Number.isFinite(height))
        win.setContentSize(winWidth, Math.min(workArea.height - 16, Math.max(100, height)))
      updateNotificationTheme()
      updateLocale()
    } catch {
      /* The notification may have closed while loading. */
    }
    if (notificationWindow === win && !win.isDestroyed()) win.showInactive()
  })
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)

  const autoDismissMs = options.autoDismissMs ?? 30_000
  // Zero keeps an actionable prompt visible until its owner closes it.
  if (autoDismissMs > 0) {
    autoDismissTimer = setTimeout(() => {
      if (notificationWindow === win) {
        handleDismiss('timeout')
      }
    }, autoDismissMs)
  }
  return true
}

function animateOut(): void {
  if (!notificationWindow) return
  const win = notificationWindow
  win.webContents
    .executeJavaScript(
      `
    new Promise(resolve => {
      const toast = document.querySelector('.toast');
      if (!toast || toast.classList.contains('dismissing')) { resolve(); return; }
      toast.classList.add('dismissing');
      toast.addEventListener('animationend', resolve, { once: true });
    })
  `
    )
    .then(() => {
      if (!win.isDestroyed()) win.close()
    })
    .catch(() => {
      if (!win.isDestroyed()) win.close()
    })
}

export function hideNotificationWindow(
  kind?: NotificationKind,
  reason: NotificationHideReason = 'unspecified'
): void {
  if (kind && notificationKind !== kind) {
    return
  }

  if (notificationWindow) {
    notifyHidden?.(reason)
    notifyHidden = null
    animateOut()
  }
}
