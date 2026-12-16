import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Upcoming } from './Upcoming'
import { useCalendarStore } from '../stores/calendar'
import { useCalendarSheetRequest } from '../stores/calendar-sheet-request'
import {
  createCalendarAccount,
  installMockElectronApi,
  resetRendererStores
} from '../test/fixtures'
import type { CalendarAccountStatus } from '../../../shared/types'

function status(overrides: Partial<CalendarAccountStatus>): CalendarAccountStatus {
  return {
    accountId: 'acct-1',
    provider: 'local-outlook',
    reason: 'outlook-closed',
    usingSavedCopy: false,
    syncedAt: null,
    ...overrides
  }
}

function setup(
  statuses: CalendarAccountStatus[],
  handlers: Record<string, unknown> = {},
  accounts = [createCalendarAccount()]
) {
  const api = installMockElectronApi({
    'calendar:get-accounts': () => accounts,
    'calendar:get-events': () => [],
    'calendar:sync': () => [],
    'calendar:get-status': () => statuses,
    ...handlers
  })
  render(
    <MemoryRouter initialEntries={['/upcoming']}>
      <Routes>
        <Route path="/upcoming" element={<Upcoming />} />
        <Route path="/settings" element={<p>Settings page</p>} />
      </Routes>
    </MemoryRouter>
  )
  return api
}

const syncCalls = (api: ReturnType<typeof installMockElectronApi>) =>
  api.invoke.mock.calls.filter(([channel]) => channel === 'calendar:sync').length

describe('Upcoming alert buttons', () => {
  beforeEach(() => resetRendererStores())
  afterEach(() => vi.useRealTimers())

  it('Try again runs the same refresh as the Sync button', async () => {
    const api = setup([status({ provider: 'google', reason: 'sync-failed' })])
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(syncCalls(api)).toBe(1))
  })

  it('keeps Try again focusable (aria-disabled, not disabled) while syncing', async () => {
    setup([status({ provider: 'google', reason: 'sync-failed' })])
    const alert = await screen.findByRole('button', { name: 'Try again' })
    act(() => {
      useCalendarStore.setState({ isSyncing: true })
    })
    expect(alert).toHaveAttribute('aria-disabled', 'true')
    expect(alert).not.toBeDisabled()
  })

  it('Choose calendars asks for the account sheet, then opens Settings', async () => {
    setup([status({ accountId: 'mac-9', provider: 'macos-calendar', reason: 'calendars-changed' })])
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Choose calendars' }))
    expect(await screen.findByText('Settings page')).toBeInTheDocument()
    expect(useCalendarSheetRequest.getState().accountId).toBe('mac-9')
  })

  it('Open Privacy Settings opens the Calendars pane for a macOS account without access', async () => {
    const mac = createCalendarAccount({
      id: 'mac-1',
      provider: 'macos-calendar',
      email: '',
      syncIssue: 'reconnect-required'
    })
    const api = setup([], {}, [mac])
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Open Privacy Settings' }))
    expect(api.invoke).toHaveBeenCalledWith('permissions:open-settings', 'calendars')
  })

  describe('Open Outlook', () => {
    it('starts Outlook once, stays focusable but disabled, and refreshes at about 5 s and 15 s', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const api = setup([status({ reason: 'outlook-closed' })], {
        'calendar:open-local-outlook': () => ({ ok: true })
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      const button = () => screen.getByRole('button', { name: 'Open Outlook' })
      await act(async () => {
        button().click()
        await vi.advanceTimersByTimeAsync(0)
      })
      const opens = () =>
        api.invoke.mock.calls.filter(([c]) => c === 'calendar:open-local-outlook').length
      expect(opens()).toBe(1)
      expect(button()).toHaveAttribute('aria-disabled', 'true')
      expect(button()).not.toBeDisabled()
      await act(async () => {
        button().click()
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(opens()).toBe(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4900)
      })
      expect(syncCalls(api)).toBe(0)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(syncCalls(api)).toBe(1)
      expect(button()).toHaveAttribute('aria-disabled', 'true')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000)
      })
      expect(syncCalls(api)).toBe(2)
      expect(button()).toHaveAttribute('aria-disabled', 'false')
    })

    it('shows Try again from the start when Outlook is not available', async () => {
      setup([status({ reason: 'outlook-closed' })], {
        'calendar:local-outlook-available': () => ({ available: false })
      })
      expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Open Outlook' })).not.toBeInTheDocument()
    })

    it('turns into Try again, and refreshes at once, when there is no executable to start', async () => {
      const api = setup([status({ reason: 'outlook-closed' })], {
        'calendar:open-local-outlook': () => ({ ok: false })
      })
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: 'Open Outlook' }))
      expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Open Outlook' })).not.toBeInTheDocument()
      await waitFor(() => expect(syncCalls(api)).toBe(1))
    })

    it('does not refresh after the page is gone', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const api = installMockElectronApi({
        'calendar:get-accounts': () => [createCalendarAccount()],
        'calendar:get-events': () => [],
        'calendar:sync': () => [],
        'calendar:get-status': () => [status({ reason: 'outlook-closed' })],
        'calendar:open-local-outlook': () => ({ ok: true })
      })
      const view = render(
        <MemoryRouter>
          <Upcoming />
        </MemoryRouter>
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await act(async () => {
        screen.getByRole('button', { name: 'Open Outlook' }).click()
        await vi.advanceTimersByTimeAsync(0)
      })
      view.unmount()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000)
      })
      expect(syncCalls(api)).toBe(0)
    })
  })
})

describe('Upcoming connect error alert', () => {
  beforeEach(() => resetRendererStores())

  it('Try again re-runs that provider’s connect', async () => {
    let attempts = 0
    const api = installMockElectronApi({
      'calendar:get-accounts': () => [],
      'calendar:get-events': () => [],
      'calendar:connect': () => {
        attempts += 1
        throw new Error('OAuth denied')
      }
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /connect microsoft outlook/i }))
    const alert = await screen.findByRole('alert')
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(attempts).toBe(2))
    expect(api.invoke).toHaveBeenLastCalledWith('calendar:connect', 'microsoft')
  })

  it('keeps the alert centred under the buttons with a bounded width', async () => {
    installMockElectronApi({
      'calendar:get-accounts': () => [],
      'calendar:get-events': () => [],
      'calendar:connect': () => {
        throw new Error('nope')
      }
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    await userEvent.setup().click(await screen.findByRole('button', { name: /connect google/i }))
    const alert = await screen.findByRole('alert')
    expect(alert.className).toContain('max-w-[520px]')
    expect(alert.className).toContain('mx-auto')
  })
})
