// Calendar error messages the renderer also needs to recognise. Errors cross IPC as text
// ("Error invoking remote method 'calendar:connect': Error: …"), so match with includes().

/**
 * Message of the error `calendar:connect` rejects with when classic Outlook is open but cannot be
 * attached yet. Shared so the renderer can tell it apart from other local Outlook connect
 * failures (Electron wraps the message, so match with `includes`).
 */
export const OUTLOOK_STARTING_MESSAGE =
  'Classic Outlook is still starting. Wait a minute or two, then try again.'

/**
 * Message of the error `calendar:connect` rejects with when classic Outlook has had a window for
 * over a minute but still cannot be attached: it only becomes attachable after it has been
 * clicked into once. Match with `includes`, as for the starting message.
 */
export const OUTLOOK_NOT_READY_MESSAGE =
  'Outlook (classic) is open but not ready. Click into the Outlook window once, then try again.'

/** macOS Calendar access was refused, or limited to adding events. */
export const MACOS_CALENDAR_PERMISSION_MESSAGE = 'AutoDoc needs full access to your calendars.'

/** macOS Calendar access was turned off after the calendar was connected. */
export const MACOS_CALENDAR_ACCESS_OFF_MESSAGE =
  'macOS Calendar access was turned off. Allow it in System Settings to resume calendar sync.'

export function isMacCalendarPermissionMessage(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes(MACOS_CALENDAR_PERMISSION_MESSAGE)
}
