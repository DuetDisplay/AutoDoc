import { app, BrowserWindow, nativeTheme, screen, ipcMain } from 'electron'
import { getMainWindow } from './services/main-window'
import { isShuttingDown } from './services/shutdown-state'
import { getMainUiLanguage, tMain } from './services/ui-locale'
import { htmlLangForUiLanguage } from '../shared/ui-language'
import type { CalendarProviderType } from '../shared/types'
import { ACCOUNT_COLOR_TOKENS } from '../shared/calendar-labels'

let notificationWindow: BrowserWindow | null = null
let notificationLocaleUpdater: (() => void) | null = null
let notificationKind: NotificationKind | null = null
let autoDismissTimer: ReturnType<typeof setTimeout> | null = null
// The current window was answered, hidden or is animating out: it no longer asks for anything,
// so a banner that only wants an idle screen may replace it.
let notificationSettled = false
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

const HEX_COLOR = /^#[0-9a-f]{6}$/i

/**
 * A calendar colour for a `style` attribute: `#rrggbb` or one of the six app colour tokens, and
 * nothing else. Anything from a calendar that does not match is dropped, never written.
 */
export function safeChoiceColor(color: unknown): string | null {
  if (typeof color !== 'string') return null
  if (HEX_COLOR.test(color)) return color.toLowerCase()
  return (ACCOUNT_COLOR_TOKENS as readonly string[]).includes(color) ? color : null
}

const GOOGLE_ICON =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18A10.96 10.96 0 0 0 1 12c0 1.77.42 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>'
const MICROSOFT_ICON =
  '<svg width="13" height="13" viewBox="0 0 23 23" fill="none" aria-hidden="true" focusable="false"><rect x="1" y="1" width="10" height="10" fill="#F25022"/><rect x="12" y="1" width="10" height="10" fill="#7FBA00"/><rect x="1" y="12" width="10" height="10" fill="#00A4EF"/><rect x="12" y="12" width="10" height="10" fill="#FFB900"/></svg>'
const OUTLOOK_CLASSIC_ICON =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><rect x="8" y="3" width="15" height="18" rx="1.5" fill="#0364B8"/><rect x="13" y="3" width="5" height="5" fill="#0078D4"/><path d="M18 3h3.5A1.5 1.5 0 0 1 23 4.5V8h-5z" fill="#28A8EA"/><rect x="8" y="8" width="5" height="5" fill="#0078D4"/><rect x="13" y="8" width="5" height="5" fill="#28A8EA"/><rect x="18" y="8" width="5" height="5" fill="#50D9FF"/><path d="M8 11h15v8.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 8 19.5z" fill="#1490DF"/><path d="M8 11l7.5 5L23 11z" fill="#0A5BB8"/><path d="M8.4 20.6L15.5 15.4l7.1 5.2z" fill="#28A8EA"/><rect x="1" y="6" width="12" height="12" rx="1.5" fill="#0F5CBF"/><ellipse cx="7" cy="12" rx="2.7" ry="3.4" stroke="#FFFFFF" stroke-width="1.8"/></svg>'
const MIC_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>'

/** The provider mark beside a calendar name; the same artwork as the app's CalendarProviderIcon. */
function providerIconSvg(provider: CalendarProviderType): string {
  switch (provider) {
    case 'google':
      return GOOGLE_ICON
    case 'microsoft':
      return MICROSOFT_ICON
    case 'local-outlook':
      return OUTLOOK_CLASSIC_ICON
    case 'macos-calendar':
      // Our own date tile (not Apple's artwork); the day is a number we format ourselves.
      return `<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="2" y="2" width="20" height="20" rx="5" fill="#fff" stroke="rgba(0,0,0,.14)" stroke-width="0.75"/><path d="M2 7a5 5 0 0 1 5-5h10a5 5 0 0 1 5 5v1H2z" fill="#f2534a"/><text x="12" y="19" text-anchor="middle" font-weight="600" font-size="10.5" fill="#1c1c18" style="font-family:inherit">${new Date().getDate()}</text></svg>`
    default:
      return ''
  }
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
  /** The second line of the "None of these" row: what picking it does. */
  noneHint: string
  /** Names the group of buttons for screen readers. */
  groupLabel: string
}

interface NotificationOptions {
  title: string
  body: string
  bodyTitle?: string
  primaryActionLabel: string
  /** A second, quieter button beside the primary one (e.g. "Ask each time"). */
  secondaryActionLabel?: string
  onSecondaryAction?: () => void
  /**
   * Show only when no other banner is waiting for an answer, so this one never replaces a prompt
   * the user has not dealt with. Returns false when it was not shown.
   */
  onlyWhenIdle?: boolean
  /**
   * Re-renders the text when the app language changes while the notification is open. Only the
   * words AutoDoc supplies are re-rendered; the meeting labels are left as they are.
   */
  localize?: () => {
    title?: string
    body: string
    primaryActionLabel: string
    secondaryActionLabel?: string
    noneLabel?: string
    noneHint?: string
    groupLabel?: string
    /** The rows again in the new language: only `time` and `label` are redrawn, by index. */
    items?: NotificationChoiceItem[]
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
  | 'series-preference'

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
  if (options.onlyWhenIdle && notificationWindow && !notificationSettled) return false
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
  notificationSettled = false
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
    if (notificationWindow === win) notificationSettled = true
    clearHiddenNotifier()
    clearAutoDismissTimer()
    try {
      options.onPrimaryAction()
    } finally {
      animateOut(win)
    }
  }
  const handleSecondaryAction = (): void => {
    if (actionHandled || !options.secondaryActionLabel) return
    actionHandled = true
    if (notificationWindow === win) notificationSettled = true
    clearHiddenNotifier()
    clearAutoDismissTimer()
    try {
      options.onSecondaryAction?.()
    } finally {
      animateOut(win)
    }
  }
  const handleDismiss = (reason: NotificationDismissReason = 'user'): void => {
    if (actionHandled) return
    actionHandled = true
    if (notificationWindow === win) notificationSettled = true
    clearHiddenNotifier()
    clearAutoDismissTimer()
    try {
      suppressAppActivationUntil = Date.now() + 1_000
      preserveMainWindowState()
      options.onDismiss(reason)
    } finally {
      animateOut(win)
    }
  }

  const dismissListener = (): void => handleDismiss('user')
  ipcMain.once('notification:primary-action', handlePrimaryAction)
  if (options.secondaryActionLabel) {
    ipcMain.once('notification:secondary-action', handleSecondaryAction)
  }
  ipcMain.once('notification:dismiss', dismissListener)

  // A pick is a decision the user made on this window: another window, or a value that is not a
  // whole number in range, is ignored.
  const choiceListener = (event: Electron.IpcMainEvent, index: unknown): void => {
    if (!choices || event.sender !== win.webContents || win.isDestroyed()) return
    if (typeof index !== 'number' || !Number.isInteger(index)) return
    if (index < -1 || index >= choices.items.length) return
    if (actionHandled) return
    actionHandled = true
    if (notificationWindow === win) notificationSettled = true
    clearHiddenNotifier()
    clearAutoDismissTimer()
    try {
      options.onChoice?.(index === -1 ? null : index)
    } finally {
      animateOut(win)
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
      secondary: localized?.secondaryActionLabel ?? options.secondaryActionLabel,
      dismiss: tMain('common.dismiss'),
      noneLabel: localized?.noneLabel ?? choices?.noneLabel,
      noneHint: localized?.noneHint ?? choices?.noneHint,
      groupLabel: localized?.groupLabel ?? choices?.groupLabel,
      items: localized?.items?.slice(0, MAX_NOTIFICATION_CHOICES).map((item) => ({
        time: item.time,
        label: item.label
      }))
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
    ipcMain.removeListener('notification:secondary-action', handleSecondaryAction)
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
          const color = safeChoiceColor(item.color)
          const bar = color
            ? `<span class="cbar" style="background:${color}" aria-hidden="true"></span>`
            : '<span class="cbar cbar-none" aria-hidden="true"></span>'
          const source = item.label
            ? `<span class="csrc" title="${escapeHtml(item.label)}">${providerIconSvg(item.provider)}<span class="clabel">${escapeHtml(item.label)}</span></span>`
            : ''
          const time =
            item.time && item.time !== item.title
              ? `<span class="ctime">${escapeHtml(item.time)}</span>`
              : ''
          return `<button class="btn-choice" type="button" data-index="${index}">${bar}<span class="ctext"><span class="ctitle" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>${time}</span>${source}</button>`
        })
        .join('') +
      `<button class="btn-choice btn-choice-none" type="button" data-index="-1" id="choice-none"><span class="mic" aria-hidden="true">${MIC_ICON}</span><span class="ctext"><span class="ctitle" id="choice-none-title">${escapeHtml(choices.noneLabel)}</span><span class="ctime" id="choice-none-hint">${escapeHtml(choices.noneHint)}</span></span></button>`
    : ''
  const choicesHtml = choices
    ? `<div class="choices" role="group" id="choices" aria-label="${escapeHtml(choices.groupLabel)}">${choiceButtons}</div>`
    : ''
  // A question with two answers keeps the close button beside the text and puts the buttons on
  // their own row, so long translations wrap instead of squeezing the text.
  const hasSecondary = !choices && Boolean(options.secondaryActionLabel)
  const actionsHtml = choices
    ? `<div class="actions">${dismissButton}</div>`
    : hasSecondary
      ? `<div class="actions">${dismissButton}</div><div class="answers"><button class="btn-secondary" id="secondary-action" type="button">${escapeHtml(options.secondaryActionLabel ?? '')}</button><button class="btn-record btn-sage" id="primary-action" type="button">${primaryActionLabel}</button></div>`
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

  /* The two-answer follow-up ("Ask each time" / "Always pick it"). */
  .answers {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
  }
  .answers .btn-record, .answers .btn-secondary {
    max-width: none;
    padding: 7px 14px;
    border-radius: 10px;
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1.25;
    cursor: pointer;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .btn-secondary {
    border: 1px solid rgba(0, 0, 0, 0.12);
    background: rgba(0, 0, 0, 0.04);
    color: #1A1A17;
  }
  .btn-secondary:hover { background: rgba(0, 0, 0, 0.08); }
  .btn-secondary:active { transform: scale(0.97); }
  .btn-record.btn-sage { background: #4a6b4e; color: #fff; }
  .btn-record.btn-sage:hover { background: #3d5a41; }
  .toast.followup .dot { background: #8b5e48; animation: none; align-self: start; margin-top: 4px; }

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
  .toast {
    --color-sage: #4a6b4e;
    --color-clay: #8b5e48;
    --color-dusk: #8b7eaa;
    --color-mist: #a3b4c0;
    --color-beta-blue: #2f7bf6;
    --color-beta-orange: #f08a24;
    --row-bg: rgba(0, 0, 0, 0.03);
    --row-border: rgba(0, 0, 0, 0.07);
    --row-selected-bg: rgba(74, 107, 78, 0.09);
    --row-dashed: rgba(0, 0, 0, 0.22);
    --tile-bg: #e8eef2;
    --tile-ink: #4a5f6d;
    --muted: #62615a;
  }
  .btn-choice {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-width: 0;
    padding: 9px 10px;
    border-radius: 10px;
    border: 1px solid var(--row-border);
    background: var(--row-bg);
    color: #1A1A17;
    font-family: inherit;
    text-align: left;
    cursor: pointer;
  }
  .btn-choice:hover, .btn-choice:focus-visible {
    border-color: var(--color-sage);
    background: var(--row-selected-bg);
    outline: none;
  }
  .btn-choice:active { transform: scale(0.99); }
  .cbar {
    width: 4px;
    align-self: stretch;
    flex: none;
    border-radius: 3px;
  }
  .cbar-none { background: rgba(128, 127, 118, 0.55); }
  .ctext { flex: 1; min-width: 0; display: block; }
  .ctitle {
    display: block;
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1.3;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ctime {
    display: block;
    font-size: 11.5px;
    line-height: 1.3;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .csrc {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: 0 1 auto;
    min-width: 0;
    max-width: 45%;
    font-size: 11.5px;
    color: var(--muted);
  }
  .csrc svg { flex: none; }
  .clabel { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .btn-choice-none {
    background: transparent;
    border: 1px dashed var(--row-dashed);
  }
  .btn-choice-none:hover, .btn-choice-none:focus-visible { background: transparent; }
  .btn-choice-none .ctime { white-space: normal; overflow-wrap: anywhere; }
  .mic {
    width: 30px;
    height: 30px;
    flex: none;
    border-radius: 9px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--tile-bg);
    color: var(--tile-ink);
  }

  @media (prefers-reduced-motion: reduce) {
    .toast, .toast.dismissing { animation: none; }
    .toast.dismissing { opacity: 0; }
    .dot { animation: none; }
    .btn-choice:active, .btn-record:active, .btn-secondary:active { transform: none; }
  }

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
  .toast.dark .btn-secondary {
    border-color: rgba(245, 245, 240, 0.14);
    background: rgba(255, 255, 255, 0.05);
    color: #F5F5F0;
  }
  .toast.dark .btn-secondary:hover { background: rgba(255, 255, 255, 0.10); }
  .toast.dark .btn-record.btn-sage { background: #8fb392; color: #1C1C18; }
  .toast.dark .btn-record.btn-sage:hover { background: #a3c4a6; }
  .toast.dark.followup .dot { background: #d4a08a; }
  .toast.dark .btn-x { color: #AAA99F; }
  .toast.dark .btn-x:hover { background: rgba(255,255,255,0.08); color: #C8C6BC; }
  .toast.dark {
    --color-sage: #8fb392;
    --color-clay: #d4a08a;
    --color-dusk: #a89bc4;
    --color-mist: #8a9ba8;
    --color-beta-blue: #6ea4ff;
    --color-beta-orange: #ffa655;
    --row-bg: rgba(255, 255, 255, 0.04);
    --row-border: rgba(245, 245, 240, 0.07);
    --row-selected-bg: rgba(143, 179, 146, 0.16);
    --row-dashed: rgba(245, 245, 240, 0.25);
    --tile-bg: #252a2e;
    --tile-ink: #8a9ba8;
    --muted: #9C9B94;
  }
  .toast.dark .btn-choice { color: #F5F5F0; }
  .toast.dark .btn-choice-none:hover, .toast.dark .btn-choice-none:focus-visible { background: transparent; }
</style>
</head>
<body>
  <div class="toast${nativeTheme.shouldUseDarkColors ? ' dark' : ''}${hasSecondary ? ' followup' : ''}"${choices || hasSecondary ? ' role="dialog" aria-labelledby="notification-title"' : ''}>
    <div class="dot"></div>
    <div class="text">
      <div class="title${options.kind === 'meeting-detection' || options.kind === 'series-preference' ? ' user-title' : ''}" id="notification-title" title="${title}">${title}</div>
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
      const secondary = document.getElementById('secondary-action');
      if (secondary && copy.secondary) secondary.textContent = copy.secondary;
      document.getElementById('dismiss').setAttribute('aria-label', copy.dismiss);
      const noneTitle = document.getElementById('choice-none-title');
      if (noneTitle && copy.noneLabel) noneTitle.textContent = copy.noneLabel;
      const noneHint = document.getElementById('choice-none-hint');
      if (noneHint && copy.noneHint) noneHint.textContent = copy.noneHint;
      const group = document.getElementById('choices');
      if (group && copy.groupLabel) group.setAttribute('aria-label', copy.groupLabel);
      if (copy.items) copy.items.forEach((item, index) => {
        const row = document.querySelector('.btn-choice[data-index="' + index + '"]');
        if (!row) return;
        const time = row.querySelector('.ctime');
        if (time) time.textContent = item.time;
        const label = row.querySelector('.clabel');
        if (label) {
          label.textContent = item.label;
          label.parentElement.setAttribute('title', item.label);
        }
      });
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
      // With reduced motion there is no animation to end; a timeout also covers a lost event.
      let sent = false;
      const send = () => { if (!sent) { sent = true; ipcRenderer.send(channel); } };
      toast.addEventListener('animationend', send, { once: true });
      setTimeout(send, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600);
    }
    const primaryButton = document.getElementById('primary-action');
    if (primaryButton) primaryButton.onclick = () => dismiss('notification:primary-action');
    const secondaryButton = document.getElementById('secondary-action');
    if (secondaryButton) secondaryButton.onclick = () => dismiss('notification:secondary-action');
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

function animateOut(win: BrowserWindow | null = notificationWindow): void {
  if (!win || win.isDestroyed()) return
  win.webContents
    .executeJavaScript(
      `
    new Promise(resolve => {
      const toast = document.querySelector('.toast');
      if (!toast || toast.classList.contains('dismissing')) { resolve(); return; }
      toast.classList.add('dismissing');
      toast.addEventListener('animationend', resolve, { once: true });
      setTimeout(resolve, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600);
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
    notificationSettled = true
    notifyHidden?.(reason)
    notifyHidden = null
    animateOut()
  }
}
