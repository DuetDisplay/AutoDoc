import { OUTLOOK_STARTING_MESSAGE } from '../../shared/calendar-errors'
import { isTransientNetworkError } from './network-error-classification'

export const CALENDAR_CONNECTION_CANCELLED_MESSAGE = 'Calendar connection cancelled'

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
  constructor(message: string = OUTLOOK_STARTING_MESSAGE, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'OutlookStartingError'
  }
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
  return isTransientNetworkError(error)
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
  response?: { status?: unknown; data?: { error?: { details?: unknown } } }
}

function hasStringField(value: unknown, field: string, expected: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)[field] === expected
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

  if (typeof error !== 'object' || error === null) {
    return false
  }

  const candidate = error as GoogleApiErrorShape
  const is403 =
    Number(candidate.status) === 403 ||
    Number(candidate.code) === 403 ||
    Number(candidate.response?.status) === 403
  if (!is403) {
    return false
  }

  if (message.includes('insufficient authentication scopes')) {
    return true
  }

  if (
    Array.isArray(candidate.errors) &&
    candidate.errors.some((entry) => hasStringField(entry, 'reason', 'insufficientPermissions'))
  ) {
    return true
  }

  const details = candidate.response?.data?.error?.details
  return (
    Array.isArray(details) &&
    details.some((entry) => hasStringField(entry, 'reason', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'))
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
