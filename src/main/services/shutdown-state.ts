/**
 * Whether the app is shutting down (quit or update install under way).
 *
 * Electron closes the windows that exist when a quit starts and then exits. A window created
 * after that point (a detection banner, a Dock "activate" reopening the main window) is never
 * closed, so the quit is abandoned and the process lingers. While this flag is set nothing may
 * create a window.
 */
let shuttingDown = false
let quitAllowed = false

export function beginShutdown(): void {
  shuttingDown = true
}

/** A quit or update install that began cleanly was abandoned (it failed); the app keeps running. */
export function cancelShutdown(): void {
  shuttingDown = false
  quitAllowed = false
}

export function isShuttingDown(): boolean {
  return shuttingDown
}

/** `before-quit` let a quit through: Electron is now closing windows and will exit. */
export function markQuitAllowed(): void {
  shuttingDown = true
  quitAllowed = true
}

export type WindowAllClosedAction = 'keep-alive' | 'quit' | 'exit'

/**
 * What to do once the last window is gone. Normally the tray keeps the app alive. When a quit
 * was already allowed through, staying alive would leave the process running until the stall
 * timer force-exits it, so exit right away.
 */
export function windowAllClosedAction(options: { trayKeepsAlive: boolean }): WindowAllClosedAction {
  if (quitAllowed) return 'exit'
  return options.trayKeepsAlive ? 'keep-alive' : 'quit'
}
