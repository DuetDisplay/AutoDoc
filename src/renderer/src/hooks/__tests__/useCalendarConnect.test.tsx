import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCalendarConnect } from '../useCalendarConnect'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  MACOS_CALENDAR_NOT_ANSWERED_MESSAGE,
  MACOS_CALENDAR_PERMISSION_MESSAGE
} from '../../../../shared/calendar-errors'
import { createCalendarAccount, installMockElectronApi } from '../../test/fixtures'

// Errors cross IPC wrapped like this, so the hook has to match with includes().
const wrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'calendar:connect': Error: ${message}`)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// Ends a pending attempt inside act so its late state updates are not reported as stray.
async function settle(pending: ReturnType<typeof deferred<unknown>>): Promise<void> {
  await act(async () => {
    pending.reject(new Error('stop'))
    await pending.promise.catch(() => undefined)
  })
}

describe('useCalendarConnect', () => {
  beforeEach(() => {
    installMockElectronApi({})
  })

  describe('macOS Calendar connect errors', () => {
    it('explains a refused permission and marks it so a surface can offer Open Privacy Settings', async () => {
      installMockElectronApi({
        'calendar:connect': () => {
          throw wrapped(MACOS_CALENDAR_PERMISSION_MESSAGE)
        }
      })
      const { result } = renderHook(() => useCalendarConnect())

      await act(async () => {
        await result.current.connect('macos-calendar')
      })

      expect(result.current.errorProvider).toBe('macos-calendar')
      expect(result.current.errorKind).toBe('permission-denied')
      expect(result.current.error).toBe(
        'AutoDoc needs access to your calendars. Allow it in System Settings, then try again.'
      )
    })

    it('says an unanswered prompt was not answered, and does not point at System Settings', async () => {
      installMockElectronApi({
        'calendar:connect': () => {
          throw wrapped(MACOS_CALENDAR_NOT_ANSWERED_MESSAGE)
        }
      })
      const { result } = renderHook(() => useCalendarConnect())

      await act(async () => {
        await result.current.connect('macos-calendar')
      })

      expect(result.current.errorKind).toBe('not-answered')
      expect(result.current.error).toBe(
        'The calendar access request wasn’t answered. Try connecting again.'
      )
    })

    it('names macOS Calendar for any other failure, never Microsoft Outlook', async () => {
      installMockElectronApi({
        'calendar:connect': () => {
          throw new Error('Could not read the calendar')
        }
      })
      const { result } = renderHook(() => useCalendarConnect())

      await act(async () => {
        await result.current.connect('macos-calendar')
      })

      expect(result.current.errorKind).toBe('generic')
      expect(result.current.error).toContain('macOS Calendar (local)')
      expect(result.current.error).not.toContain('Microsoft')
    })

    it('clears the error and its kind when a new attempt starts', async () => {
      let fail = true
      installMockElectronApi({
        'calendar:connect': () => {
          if (fail) throw wrapped(MACOS_CALENDAR_PERMISSION_MESSAGE)
          return createCalendarAccount({ id: 'acct-mac', provider: 'macos-calendar', email: '' })
        }
      })
      const { result } = renderHook(() => useCalendarConnect())
      await act(async () => {
        await result.current.connect('macos-calendar')
      })
      expect(result.current.errorKind).toBe('permission-denied')

      fail = false
      await act(async () => {
        await result.current.connect('macos-calendar')
      })

      expect(result.current.error).toBeNull()
      expect(result.current.errorKind).toBeNull()
    })

    it('treats the macOS permission text from another provider as a plain failure', async () => {
      installMockElectronApi({
        'calendar:connect': () => {
          throw wrapped(MACOS_CALENDAR_PERMISSION_MESSAGE)
        }
      })
      const { result } = renderHook(() => useCalendarConnect())

      await act(async () => {
        await result.current.connect('google')
      })

      expect(result.current.errorKind).toBe('generic')
      expect(result.current.error).toContain('Google Calendar')
    })
  })

  describe('window focus while connecting', () => {
    const focusWindow = (): void => {
      act(() => {
        window.dispatchEvent(new Event('focus'))
      })
    }

    it('keeps "connecting" for macOS Calendar when the permission prompt hands focus back', async () => {
      const pending = deferred<unknown>()
      installMockElectronApi({ 'calendar:connect': () => pending.promise })
      const { result } = renderHook(() => useCalendarConnect())

      act(() => {
        void result.current.connect('macos-calendar')
      })
      await waitFor(() => expect(result.current.connectingProvider).toBe('macos-calendar'))

      focusWindow()

      expect(result.current.connectingProvider).toBe('macos-calendar')
      expect(result.current.isConnecting).toBe(true)

      await act(async () => {
        pending.resolve(
          createCalendarAccount({ id: 'acct-mac', provider: 'macos-calendar', email: '' })
        )
        await pending.promise
      })
      expect(result.current.connectingProvider).toBeNull()
    })

    it('keeps "connecting" for Local Outlook', async () => {
      const pending = deferred<unknown>()
      installMockElectronApi({ 'calendar:connect': () => pending.promise })
      const { result } = renderHook(() => useCalendarConnect())

      act(() => {
        void result.current.connect('local-outlook')
      })
      await waitFor(() => expect(result.current.connectingProvider).toBe('local-outlook'))

      focusWindow()

      expect(result.current.connectingProvider).toBe('local-outlook')
      await settle(pending)
    })

    it.each(['google', 'microsoft'] as const)(
      'still drops "connecting" for %s when the user comes back from the browser',
      async (provider) => {
        const pending = deferred<unknown>()
        installMockElectronApi({ 'calendar:connect': () => pending.promise })
        const { result } = renderHook(() => useCalendarConnect())

        act(() => {
          void result.current.connect(provider)
        })
        await waitFor(() => expect(result.current.connectingProvider).toBe(provider))

        focusWindow()

        expect(result.current.connectingProvider).toBeNull()
        await settle(pending)
      }
    )
  })

  describe('cancel', () => {
    it('clears connecting, calls calendar:cancel-connect once, and ignores the rejection', async () => {
      const pending = deferred<unknown>()
      const api = installMockElectronApi({
        'calendar:connect': () => pending.promise,
        'calendar:cancel-connect': undefined
      })
      const onError = vi.fn()
      const { result } = renderHook(() => useCalendarConnect({ onError }))

      act(() => {
        void result.current.connect('macos-calendar')
      })
      await waitFor(() => expect(result.current.connectingProvider).toBe('macos-calendar'))

      act(() => result.current.cancel())
      expect(result.current.connectingProvider).toBeNull()
      expect(api.invoke).toHaveBeenCalledWith('calendar:cancel-connect')
      expect(api.invoke.mock.calls.filter(([c]) => c === 'calendar:cancel-connect')).toHaveLength(1)

      await act(async () => {
        pending.reject(wrapped(CALENDAR_CONNECTION_CANCELLED_MESSAGE))
        await pending.promise.catch(() => undefined)
      })
      expect(result.current.error).toBeNull()
      expect(onError).not.toHaveBeenCalled()
    })

    it('ignores a late success after cancel', async () => {
      const pending = deferred<unknown>()
      installMockElectronApi({
        'calendar:connect': () => pending.promise,
        'calendar:cancel-connect': undefined
      })
      const onConnected = vi.fn()
      const { result } = renderHook(() => useCalendarConnect({ onConnected }))

      act(() => {
        void result.current.connect('google')
      })
      await waitFor(() => expect(result.current.connectingProvider).toBe('google'))
      act(() => result.current.cancel())

      await act(async () => {
        pending.resolve(createCalendarAccount())
        await pending.promise
      })
      expect(onConnected).not.toHaveBeenCalled()
      expect(result.current.connectingProvider).toBeNull()
    })

    it('shows no error for a cancelled rejection that did not come from cancel()', async () => {
      installMockElectronApi({
        'calendar:connect': () => {
          throw wrapped(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
        }
      })
      const { result } = renderHook(() => useCalendarConnect())

      await act(async () => {
        await result.current.connect('macos-calendar')
      })

      expect(result.current.error).toBeNull()
      expect(result.current.errorProvider).toBeNull()
      expect(result.current.connectingProvider).toBeNull()
    })
  })
})
