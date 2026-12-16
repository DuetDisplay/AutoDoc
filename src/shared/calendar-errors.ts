// Calendar error messages the renderer also needs to recognise. Errors cross IPC as text
// ("Error invoking remote method 'calendar:connect': Error: …"), so match with includes().

/**
 * Message of the error `calendar:connect` rejects with when classic Outlook is open but cannot be
 * attached yet. Shared so the renderer can tell it apart from other local Outlook connect
 * failures (Electron wraps the message, so match with `includes`).
 */
export const OUTLOOK_STARTING_MESSAGE =
  'Outlook (classic) is still starting. Wait a minute or two, then try again.'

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
  'macOS Calendar (local) access was turned off. Allow it in System Settings to resume calendar sync.'

/** The macOS permission prompt was shown but nobody answered it (so access is neither given nor refused). */
export const MACOS_CALENDAR_NOT_ANSWERED_MESSAGE = 'The calendar access request was not answered.'

/** Message `calendar:connect` rejects with when the user cancels a pending connection. */
export const CALENDAR_CONNECTION_CANCELLED_MESSAGE = 'Calendar connection cancelled'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** True for the cancelled rejection (Electron wraps the message, so match with includes). */
export function isCalendarConnectCancelled(error: unknown): boolean {
  return errorText(error).includes(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
}

export function isMacCalendarPermissionMessage(error: unknown): boolean {
  return errorText(error).includes(MACOS_CALENDAR_PERMISSION_MESSAGE)
}

/**
 * How a failed `calendar:connect` should be explained. Cancelling is not an error and is not
 * classified here.
 * - `permission-denied`: macOS Calendar access was refused or limited; offer to open System
 *   Settings (`permissions:open-settings` with `calendars`).
 * - `not-answered`: the macOS prompt timed out unanswered; trying again is enough.
 * - `generic`: anything else.
 */
export type CalendarConnectErrorKind = 'permission-denied' | 'not-answered' | 'generic'

export function getCalendarConnectErrorKind(error: unknown): CalendarConnectErrorKind {
  const message = errorText(error)
  if (message.includes(MACOS_CALENDAR_PERMISSION_MESSAGE)) return 'permission-denied'
  if (message.includes(MACOS_CALENDAR_NOT_ANSWERED_MESSAGE)) return 'not-answered'
  return 'generic'
}
