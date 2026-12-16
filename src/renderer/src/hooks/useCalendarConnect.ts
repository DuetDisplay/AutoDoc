import { useT } from '../services/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CalendarAccount, CalendarProviderType } from '../../../shared/types'
import {
  getCalendarConnectErrorKind,
  isCalendarConnectCancelled,
  OUTLOOK_NOT_READY_MESSAGE,
  OUTLOOK_STARTING_MESSAGE,
  type CalendarConnectErrorKind
} from '../../../shared/calendar-errors'
import { isOAuthCalendarProvider } from '../../../shared/calendar-providers'
import { getCalendarProviderName } from '../services/calendar-provider-labels'
import { recordPersistentDiagnosticAction } from '../services/diagnostic-trail'

interface UseCalendarConnectOptions {
  /** Called after a connection completes and is still the active attempt. */
  onConnected?: (account: CalendarAccount, provider: CalendarProviderType) => void | Promise<void>
  /** Called when an active attempt fails (superseded attempts are ignored). */
  onError?: (provider: CalendarProviderType, error: unknown) => void
  /** Builds the user-facing error message for a failed attempt. */
  formatError?: (provider: CalendarProviderType) => string
}

interface UseCalendarConnectResult {
  connectingProvider: CalendarProviderType | null
  isConnecting: boolean
  error: string | null
  /** The provider whose attempt produced `error`. */
  errorProvider: CalendarProviderType | null
  /**
   * How the attempt failed. A surface offers "Open Privacy Settings" for `permission-denied`
   * (macOS Calendar only).
   */
  errorKind: CalendarConnectErrorKind | null
  /** Classic Outlook only: still starting, or open but not ready (drives the error's wording). */
  outlookState: 'starting' | 'not-ready' | null
  connect: (provider: CalendarProviderType) => Promise<void>
  clearError: () => void
  /** Cancels the pending attempt: clears "Connecting", tells main, shows no error. */
  cancel: () => void
}

/**
 * Shared calendar-connect handling for every surface (onboarding, homepage banner,
 * settings). There are exactly three states, driven directly by the OAuth result:
 *
 *  1. Connecting — pressing connect opens the external OAuth browser and shows a
 *     disabled "Connecting" button until the attempt settles. We intentionally do
 *     NOT clear this when the browser opens (a window `blur`): doing so flips the
 *     button back the instant it was pressed, which reads as a visual hitch. While
 *     the user is off in the browser the app is backgrounded, so the disabled state
 *     isn't even visible — and the connect IPC now resolves the moment tokens
 *     arrive, so it clears on its own right as they return.
 *  2. Success — the awaited `calendar:connect` resolves with the account, which we
 *     surface through `onConnected` (e.g. onboarding shows Continue; settings adds
 *     the account to the list).
 *  3. Failure — the awaited `calendar:connect` rejects, which we surface as `error`.
 *
 * Abandoned OAuth (the user closes the tab without finishing) is the one case the
 * IPC can't settle quickly, so we clear "Connecting" when the window regains focus
 * — i.e. the user came back without completing the flow. That fires on return, not
 * on hand-off, so it never causes the click-time flash. A successful attempt has
 * already resolved by then, making this a no-op for the happy path. Only the browser
 * sign-in providers (Google, Microsoft) do this: Local Outlook has no sign-in, and the
 * macOS permission prompt takes focus and gives it back when answered, so clearing
 * there would reset the button mid-flow. An `attemptId` token makes a superseded
 * attempt's late resolution/rejection a no-op so it can't surface a stale success or error.
 */
export function useCalendarConnect(
  options: UseCalendarConnectOptions = {}
): UseCalendarConnectResult {
  const t = useT()
  const [connectingProvider, setConnectingProvider] = useState<CalendarProviderType | null>(null)
  const [errorProvider, setErrorProvider] = useState<CalendarProviderType | null>(null)
  const [errorKind, setErrorKind] = useState<CalendarConnectErrorKind | null>(null)
  const [outlookStarting, setOutlookStarting] = useState<'starting' | 'not-ready' | null>(null)
  const attemptRef = useRef<symbol | null>(null)
  // Mirrors `connectingProvider` so the focus listener is subscribed once, not on every change.
  const connectingRef = useRef<CalendarProviderType | null>(null)

  // Keep callbacks in a ref so the connect callback stays stable.
  const optionsRef = useRef(options)
  optionsRef.current = options

  useEffect(() => {
    // Returning to the app while still "Connecting" means the user came back without
    // finishing OAuth (a successful attempt would already have resolved). Providers
    // without a browser sign-in (Local Outlook, macOS Calendar) never do this: their
    // permission prompt or COM read keeps running while the window changes focus.
    // Drop the disabled state so they can retry. We only clear the display, NOT the attempt
    // token: if the awaited IPC is about to resolve (they returned a beat early), the
    // success still surfaces. A re-press supersedes any genuinely abandoned flow.
    const handleFocus = (): void => {
      const provider = connectingRef.current
      if (provider !== null && isOAuthCalendarProvider(provider)) {
        connectingRef.current = null
        setConnectingProvider(null)
      }
    }
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [])

  const connect = useCallback(async (provider: CalendarProviderType): Promise<void> => {
    // A new attempt supersedes any previous one (the main process cancels the
    // earlier loopback flow), so we don't block re-presses.
    const attemptId = Symbol(provider)
    attemptRef.current = attemptId
    connectingRef.current = provider
    setConnectingProvider(provider)
    setErrorProvider(null)
    setErrorKind(null)
    setOutlookStarting(null)

    try {
      const account = await window.electronAPI.invoke('calendar:connect', provider)
      if (attemptRef.current !== attemptId) return
      // Definitive marker that the UI surfaced a connected calendar without a relaunch.
      recordPersistentDiagnosticAction({
        category: 'system',
        action: 'calendar_connected',
        details: { provider }
      })
      await optionsRef.current.onConnected?.(account, provider)
    } catch (err) {
      // A superseded attempt is no longer the active one — stay quiet.
      if (attemptRef.current !== attemptId) return
      // Cancelling is never an error, whoever cancelled (the user here, or main elsewhere).
      if (isCalendarConnectCancelled(err)) return
      console.error('Failed to connect calendar:', err)
      optionsRef.current.onError?.(provider, err)
      // Electron wraps the main-process message ("Error invoking remote method ..."), so use includes.
      const message = provider === 'local-outlook' && err instanceof Error ? err.message : ''
      setOutlookStarting(
        message.includes(OUTLOOK_NOT_READY_MESSAGE)
          ? 'not-ready'
          : message.includes(OUTLOOK_STARTING_MESSAGE)
            ? 'starting'
            : null
      )
      // Only macOS Calendar has permission outcomes; any other provider's failure is plain.
      setErrorKind(provider === 'macos-calendar' ? getCalendarConnectErrorKind(err) : 'generic')
      setErrorProvider(provider)
    } finally {
      if (attemptRef.current === attemptId) {
        attemptRef.current = null
        connectingRef.current = null
        setConnectingProvider(null)
      }
    }
  }, [])

  const cancel = useCallback((): void => {
    const provider = connectingRef.current
    if (attemptRef.current === null && provider === null) return
    // Invalidate the attempt so its late resolve/reject is ignored.
    attemptRef.current = null
    connectingRef.current = null
    setConnectingProvider(null)
    if (provider !== null) {
      recordPersistentDiagnosticAction({
        category: 'system',
        action: 'calendar_connect_cancelled',
        details: { provider }
      })
    }
    void window.electronAPI.invoke('calendar:cancel-connect').catch((err: unknown) => {
      console.error('Failed to cancel calendar connection:', err)
    })
  }, [])

  const clearError = useCallback(() => {
    setErrorProvider(null)
    setErrorKind(null)
    setOutlookStarting(null)
  }, [])

  const connectErrorMessage = (provider: CalendarProviderType): string => {
    if (provider === 'local-outlook') {
      // Local Outlook has no permission prompt; its usual failure is classic Outlook not
      // running (or still starting), so it always gets its own message (even over a custom
      // formatError).
      return outlookStarting === 'not-ready'
        ? t('upcoming.localOutlookNotReady')
        : outlookStarting === 'starting'
          ? t('upcoming.localOutlookStarting')
          : t('upcoming.connectLocalOutlookFailed')
    }
    if (provider === 'macos-calendar') {
      // macOS asks for permission, so a refusal and an unanswered prompt each get their own text.
      if (errorKind === 'permission-denied') return t('upcoming.macosCalendarPermissionDenied')
      if (errorKind === 'not-answered') return t('upcoming.macosCalendarNotAnswered')
    }
    return (
      options.formatError?.(provider) ??
      t('upcoming.connectFailed', { provider: getCalendarProviderName(provider, t) })
    )
  }

  return {
    connectingProvider,
    isConnecting: connectingProvider !== null,
    error: errorProvider ? connectErrorMessage(errorProvider) : null,
    errorProvider,
    errorKind: errorProvider ? errorKind : null,
    outlookState: errorProvider === 'local-outlook' ? outlookStarting : null,
    connect,
    clearError,
    cancel
  }
}
