import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  MACOS_CALENDAR_PERMISSION_MESSAGE,
  OUTLOOK_STARTING_MESSAGE
} from '../../shared/calendar-errors'
import type { CalendarEvent } from '../../shared/types'
import { isTransientNetworkError } from './network-error-classification'

// Defined in shared so the renderer can recognise it; re-exported for main-process callers.
export { CALENDAR_CONNECTION_CANCELLED_MESSAGE }

/** Only unofficial builds lack an auth worker. Polling can't fix that, so it isn't reported. */
export const NO_AUTH_WORKER_MESSAGE = 'Calendar sign-in is not configured for this build'

export class CalendarTransientError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message)
    this.name = 'CalendarTransientError'
    if (options && 'cause' in options) {
      ;(this as Error & { cause?: unknown }).cause = options.cause
    }
  }
}

export class OutlookNotRunningError extends CalendarTransientError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'OutlookNotRunningError'
  }
}

/** Outlook has a window but is not attachable over COM yet (late during startup). */
export class OutlookStartingError extends OutlookNotRunningError {
  /** Whole seconds the Outlook window has existed, when the script could read it. */
  readonly outlookRunningSeconds?: number

  constructor(
    message: string = OUTLOOK_STARTING_MESSAGE,
    options?: { cause?: unknown; outlookRunningSeconds?: number }
  ) {
    super(message, options)
    this.name = 'OutlookStartingError'
    const seconds = options?.outlookRunningSeconds
    if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0) {
      this.outlookRunningSeconds = seconds
    }
  }
}

/** An Outlook window older than this that still cannot be attached has not been focused yet. */
export const OUTLOOK_NOT_READY_AFTER_SECONDS = 60

/** True when the window's age is known and past the not-ready limit. */
export function isOutlookNotReadyAge(seconds: number | undefined): boolean {
  return seconds !== undefined && seconds > OUTLOOK_NOT_READY_AFTER_SECONDS
}

/** The user refused macOS Calendar access, or allowed only adding events. */
export class MacCalendarPermissionError extends Error {
  readonly authorization: string

  constructor(authorization: string) {
    super(MACOS_CALENDAR_PERMISSION_MESSAGE)
    this.name = 'MacCalendarPermissionError'
    this.authorization = authorization
  }
}

/**
 * Google's primary calendar is gone (deleted, or Calendar is disabled for a Workspace user).
 * Not a failure of the whole account: `events` holds what the other chosen calendars returned,
 * which the manager keeps while it reports the missing primary calendar.
 */
export class GooglePrimaryCalendarMissingError extends Error {
  readonly events: CalendarEvent[]

  constructor(message: string, events: CalendarEvent[], options?: { cause?: unknown }) {
    super(message)
    this.name = 'GooglePrimaryCalendarMissingError'
    this.events = events
    if (options && 'cause' in options) {
      ;(this as Error & { cause?: unknown }).cause = options.cause
    }
  }
}

export function isGooglePrimaryCalendarMissingError(
  error: unknown
): error is GooglePrimaryCalendarMissingError {
  return error instanceof GooglePrimaryCalendarMissingError
}

export class UnsupportedCalendarAccountError extends Error {
  readonly reason: 'unsupported-mailbox'

  constructor(message: string, reason: 'unsupported-mailbox' = 'unsupported-mailbox') {
    super(message)
    this.name = 'UnsupportedCalendarAccountError'
    this.reason = reason
  }
}

export class ReconnectRequiredCalendarAuthError extends Error {
  readonly reason: 'reconnect-required'

  constructor(
    message: string,
    reason: 'reconnect-required' = 'reconnect-required',
    options?: { cause?: unknown }
  ) {
    super(message)
    this.name = 'ReconnectRequiredCalendarAuthError'
    this.reason = reason
    if (options && 'cause' in options) {
      ;(this as Error & { cause?: unknown }).cause = options.cause
    }
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }

  if (typeof error === 'string') {
    return error
  }

  return String(error)
}

export function isTransientCalendarError(error: unknown): boolean {
  return isTransientNetworkError(error) || isGoogleRateLimitError(error)
}

export function isUnsupportedMicrosoftMailboxError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase()
  return message.includes('mailboxnotenabledforrestapi')
}

export function isReconnectRequiredMicrosoftAuthError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase()

  return [
    'invalid_grant',
    'interaction_required',
    'insufficient scopes',
    'insufficient scope',
    'insufficient privileges',
    'insufficient privileges to complete the operation',
    'token is expired',
    'access token has expired',
    'invalidauthenticationtoken',
    'error_access_denied'
  ].some((pattern) => message.includes(pattern))
}

type GoogleApiErrorShape = {
  status?: unknown
  code?: unknown
  message?: unknown
  errors?: unknown
  response?: { status?: unknown; data?: { error?: { details?: unknown; errors?: unknown } } }
}

/** googleapis puts the HTTP status in different fields depending on version and error path. */
function hasGoogleStatus(error: GoogleApiErrorShape, ...statuses: number[]): boolean {
  return [error.status, error.code, error.response?.status].some((value) =>
    statuses.includes(Number(value))
  )
}

/** Every `reason` Google attached to an error, from the places googleapis puts them. */
export function getGoogleReasons(error: unknown): string[] {
  const reasons: string[] = []
  if (typeof error !== 'object' || error === null) return reasons
  const collect = (entries: unknown): void => {
    if (!Array.isArray(entries)) return
    for (const entry of entries) {
      const reason = (entry as { reason?: unknown } | null)?.reason
      if (typeof reason === 'string') reasons.push(reason)
    }
  }
  const candidate = error as GoogleApiErrorShape
  collect(candidate.errors)
  collect(candidate.response?.data?.error?.errors)
  collect(candidate.response?.data?.error?.details)
  return reasons
}

function asGoogleError(error: unknown): GoogleApiErrorShape | null {
  return typeof error === 'object' && error !== null ? (error as GoogleApiErrorShape) : null
}

/**
 * A 403 because the token lacks a scope the request needs, e.g. the calendar permission
 * box was unticked, or the account was connected before calendar listing was requested.
 */
export function isInsufficientGoogleScopeError(error: unknown): boolean {
  const candidate = asGoogleError(error)
  if (!candidate || !hasGoogleStatus(candidate, 403)) return false
  if (getErrorMessage(error).toLowerCase().includes('insufficient authentication scopes')) {
    return true
  }
  const reasons = getGoogleReasons(candidate)
  return (
    reasons.includes('insufficientPermissions') ||
    reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT')
  )
}

/**
 * A Google Calendar failure the user can only fix by reconnecting: a 403 caused by
 * missing OAuth scopes (e.g. the calendar permission box was unticked), or a refresh
 * token that Google rejected with invalid_grant. Rate limits, quota, API-disabled,
 * not-found and bare 401s are deliberately not reconnect-required.
 */
export function isReconnectRequiredGoogleAuthError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase()

  // invalid_request means Google refused this refresh token, and retrying won't change that.
  if (message.includes('invalid_grant') || message.includes('invalid_request')) {
    return true
  }

  return isInsufficientGoogleScopeError(error)
}

/**
 * One selected calendar can no longer be read: it was deleted, or it is no longer shared
 * with the user. Not a scope problem, so the rest of the account keeps syncing.
 */
export function isMissingGoogleCalendarError(error: unknown): boolean {
  const candidate = asGoogleError(error)
  if (!candidate) return false
  if (hasGoogleStatus(candidate, 404, 410)) return true
  if (!hasGoogleStatus(candidate, 403) || isInsufficientGoogleScopeError(error)) return false
  const reasons = getGoogleReasons(candidate)
  return reasons.includes('forbidden') || reasons.includes('notFound')
}

/** Google's per-user or per-project rate limits, which Google reports as 403 as well as 429. */
export function isGoogleRateLimitError(error: unknown): boolean {
  const candidate = asGoogleError(error)
  if (!candidate) return false
  if (!hasGoogleStatus(candidate, 403, 429)) return false
  const reasons = getGoogleReasons(candidate)
  return (
    reasons.includes('rateLimitExceeded') ||
    reasons.includes('userRateLimitExceeded') ||
    getErrorMessage(error).toLowerCase().includes('rate limit exceeded')
  )
}

export function isUnsupportedCalendarAccountError(
  error: unknown
): error is UnsupportedCalendarAccountError {
  return error instanceof UnsupportedCalendarAccountError
}

export function isReconnectRequiredCalendarAuthError(
  error: unknown
): error is ReconnectRequiredCalendarAuthError {
  return error instanceof ReconnectRequiredCalendarAuthError
}

export function isCalendarTransientError(error: unknown): error is CalendarTransientError {
  return error instanceof CalendarTransientError
}

export function isOutlookStartingError(error: unknown): error is OutlookStartingError {
  return error instanceof OutlookStartingError
}

export function isOutlookNotRunningError(error: unknown): error is OutlookNotRunningError {
  return error instanceof OutlookNotRunningError
}
