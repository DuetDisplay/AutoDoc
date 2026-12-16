import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Upcoming } from './Upcoming'
import { useCalendarStore } from '../stores/calendar'
import {
  createCalendarAccount,
  installMockElectronApi,
  resetRendererStores
} from '../test/fixtures'
import type { CalendarAccountStatus } from '../../../shared/types'

// Newer ICU puts a narrow no-break space before AM/PM; compare with plain spaces.
const lineText = (text: string) =>
  screen.findByText((content) => content.replace(/\s/g, ' ') === text)

function status(overrides: Partial<CalendarAccountStatus>): CalendarAccountStatus {
  return {
    accountId: 'acct-1',
    provider: 'local-outlook',
    reason: 'outlook-closed',
    usingSavedCopy: true,
    syncedAt: null,
    ...overrides
  }
}

function setup(statuses: CalendarAccountStatus[]) {
  const api = installMockElectronApi({
    'calendar:get-accounts': () => [createCalendarAccount()],
    'calendar:get-events': () => [],
    'calendar:get-status': () => statuses
  })
  render(
    <MemoryRouter>
      <Upcoming />
    </MemoryRouter>
  )
  return api
}

describe('Upcoming calendar status line', () => {
  // Local time throughout, so the expectations hold in any host time zone.
  const today = new Date(2026, 11, 8, 9, 5).getTime()
  const earlier = new Date(2026, 11, 5, 9, 5).getTime()

  beforeEach(() => {
    resetRendererStores()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 8, 15, 0))
  })
  afterEach(() => vi.useRealTimers())

  it.each([
    [
      'Outlook closed with a saved copy',
      status({ reason: 'outlook-closed', syncedAt: today }),
      'Outlook (classic) is closed',
      ['Showing events saved at 9:05 AM.']
    ],
    [
      'Outlook closed without a copy',
      status({ reason: 'outlook-closed', usingSavedCopy: false }),
      'Outlook (classic) is closed',
      ['Open it to see your events.']
    ],
    [
      'Outlook not ready with a saved copy',
      status({ reason: 'outlook-not-ready', syncedAt: today }),
      'Outlook (classic) is waiting for you',
      ['Click into the Outlook window once, then try again.', 'Showing events saved at 9:05 AM.']
    ],
    [
      'Outlook not ready without a copy',
      status({ reason: 'outlook-not-ready', usingSavedCopy: false }),
      'Outlook (classic) is waiting for you',
      ['Click into the Outlook window once, then try again.']
    ],
    [
      'Outlook failed with a copy',
      status({ reason: 'sync-failed', syncedAt: today }),
      'Outlook (classic) couldn’t update',
      ['Showing events saved at 9:05 AM.']
    ],
    [
      'Outlook failed without a copy',
      status({ reason: 'sync-failed', usingSavedCopy: false }),
      'Outlook (classic) couldn’t update',
      ['Try again in a moment.']
    ],
    [
      'Google failed with a copy',
      status({ provider: 'google', reason: 'sync-failed', syncedAt: today }),
      'Google Calendar couldn’t update',
      ['Showing events saved at 9:05 AM.']
    ],
    [
      'macOS Calendar failed with a copy',
      status({ provider: 'macos-calendar', reason: 'sync-failed', syncedAt: today }),
      'macOS Calendar (local) couldn’t update',
      ['Showing events saved at 9:05 AM.']
    ],
    [
      'macOS Calendar failed without a copy',
      status({ provider: 'macos-calendar', reason: 'sync-failed', usingSavedCopy: false }),
      'macOS Calendar (local) couldn’t update',
      ['Try again in a moment.']
    ],
    [
      'macOS Calendar with every chosen calendar gone',
      status({ provider: 'macos-calendar', reason: 'calendars-changed', usingSavedCopy: false }),
      'Your macOS calendars changed',
      ['Choose which ones AutoDoc should show.']
    ],
    [
      'Microsoft failed without a copy',
      status({ provider: 'microsoft', reason: 'sync-failed', usingSavedCopy: false }),
      'Microsoft Outlook couldn’t update',
      ['Try again in a moment.']
    ]
  ])('shows the wording for %s', async (_name, input, title, body) => {
    setup([input])
    expect(await lineText(title)).toBeInTheDocument()
    for (const line of body) expect(await lineText(line)).toBeInTheDocument()
  })

  it('includes the date when the copy is from an earlier day', async () => {
    setup([status({ reason: 'outlook-closed', syncedAt: earlier })])
    expect(await lineText('Showing events saved at Dec 5, 9:05 AM.')).toBeInTheDocument()
  })

  it('hides the line when the status clears and shows one line per account', async () => {
    const api = setup([
      status({ accountId: 'a', reason: 'sync-failed', usingSavedCopy: false }),
      status({ accountId: 'b', provider: 'google', reason: 'sync-failed', syncedAt: today })
    ])
    const region = await screen.findByRole('status')
    await waitFor(() => expect(region.children).toHaveLength(2))

    await act(async () => {
      api.emit('calendar:status-updated', [
        status({ accountId: 'b', provider: 'google', reason: 'sync-failed', syncedAt: today })
      ])
    })
    expect(region.children).toHaveLength(1)

    await act(async () => {
      api.emit('calendar:status-updated', [])
    })
    expect(region.children).toHaveLength(0)
    expect(screen.queryByText(/couldn’t update/)).not.toBeInTheDocument()
  })

  it('says where to allow macOS Calendar when its account needs access, and drops the line once it resumes', async () => {
    const mac = createCalendarAccount({
      id: 'acct-mac',
      provider: 'macos-calendar',
      email: '',
      syncIssue: 'reconnect-required'
    })
    installMockElectronApi({
      'calendar:get-accounts': () => [mac],
      'calendar:get-events': () => [],
      'calendar:get-status': () => []
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    const accessOff = 'AutoDoc can’t see your calendars'
    expect(await lineText(accessOff)).toBeInTheDocument()
    expect(screen.getByText('Turn on calendar access in System Settings.')).toBeInTheDocument()

    await act(async () => {
      useCalendarStore.getState().setAccounts([{ ...mac, syncIssue: null }])
    })

    expect(screen.queryByText(accessOff)).not.toBeInTheDocument()
  })

  it('shows no line for a primary-missing status', async () => {
    setup([status({ provider: 'google', reason: 'primary-missing', usingSavedCopy: false })])
    const region = await screen.findByRole('status')
    await waitFor(() => expect(useCalendarStore.getState().statuses).toHaveLength(1))
    expect(region.children).toHaveLength(0)
  })
})

describe('Upcoming status refresh after get-events', () => {
  beforeEach(() => resetRendererStores())

  it('reads the status again once events have loaded', async () => {
    let calls = 0
    installMockElectronApi({
      'calendar:get-accounts': () => [createCalendarAccount()],
      'calendar:get-events': () => [],
      'calendar:get-status': () => {
        calls += 1
        return calls === 1
          ? []
          : [status({ provider: 'google', reason: 'sync-failed', usingSavedCopy: false })]
      }
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    expect(await screen.findByText('Google Calendar couldn’t update')).toBeInTheDocument()
  })

  it('stops following pushes once the page unmounts', async () => {
    const api = installMockElectronApi({
      'calendar:get-accounts': () => [createCalendarAccount()],
      'calendar:get-events': () => [],
      'calendar:get-status': () => []
    })
    const view = render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    await screen.findByRole('status')
    view.unmount()
    api.emit('calendar:status-updated', [status({ reason: 'sync-failed' })])
    expect(useCalendarStore.getState().statuses).toEqual([])
  })

  it('reads the status again after connecting a calendar', async () => {
    const account = createCalendarAccount()
    let connected = false
    installMockElectronApi({
      'calendar:get-accounts': () => (connected ? [account] : []),
      'calendar:get-events': () => [],
      'calendar:connect': () => {
        connected = true
        return account
      },
      'calendar:get-status': () =>
        connected
          ? [status({ provider: 'google', reason: 'sync-failed', usingSavedCopy: false })]
          : []
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    const user = userEvent.setup({ delay: null })
    await user.click(await screen.findByRole('button', { name: /connect google calendar/i }))
    expect(await screen.findByText('Google Calendar couldn’t update')).toBeInTheDocument()
  })
})

describe('Upcoming status line over time and updates', () => {
  const failedCopy = (syncedAt: number | null) =>
    status({ provider: 'google', reason: 'sync-failed', syncedAt })
  const grab = () => screen.getByRole('status').querySelector('p')

  beforeEach(() => resetRendererStores())
  afterEach(() => vi.useRealTimers())

  async function renderAt(now: Date, statuses: CalendarAccountStatus[]) {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(now)
    const api = installMockElectronApi({
      'calendar:get-accounts': () => [createCalendarAccount()],
      'calendar:get-events': () => [],
      'calendar:get-status': () => statuses
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    return api
  }
  const bodyText = () =>
    screen.getByRole('status').querySelectorAll('p')[1]?.textContent?.replace(/\s/g, ' ')

  it('adds the date once local midnight passes', async () => {
    await renderAt(new Date(2026, 11, 8, 23, 50), [
      failedCopy(new Date(2026, 11, 8, 16, 50).getTime())
    ])
    expect(bodyText()).toBe('Showing events saved at 4:50 PM.')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20 * 60 * 1000)
    })
    expect(bodyText()).toBe('Showing events saved at Dec 8, 4:50 PM.')
  })

  it('re-evaluates the day when the window regains focus', async () => {
    await renderAt(new Date(2026, 11, 8, 23, 50), [
      failedCopy(new Date(2026, 11, 8, 16, 50).getTime())
    ])
    vi.setSystemTime(new Date(2026, 11, 9, 8, 0))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(bodyText()).toBe('Showing events saved at Dec 8, 4:50 PM.')
  })

  it('leaves the line untouched when an identical status is pushed again', async () => {
    const api = await renderAt(new Date(2026, 11, 8, 12, 0), [failedCopy(null)])
    const before = grab()
    expect(before).not.toBeNull()
    await act(async () => {
      api.emit('calendar:status-updated', [failedCopy(null)])
    })
    expect(grab()).toBe(before)
  })

  it('removes the line when a push drops its account', async () => {
    const api = await renderAt(new Date(2026, 11, 8, 12, 0), [
      failedCopy(null),
      status({
        accountId: 'other',
        provider: 'microsoft',
        reason: 'sync-failed',
        usingSavedCopy: false
      })
    ])
    expect(screen.getByRole('status').children).toHaveLength(2)
    await act(async () => {
      api.emit('calendar:status-updated', [failedCopy(null)])
    })
    expect(screen.getByRole('status').children).toHaveLength(1)
    expect(screen.queryByText('Microsoft Outlook couldn’t update')).not.toBeInTheDocument()
  })

  it('reads the status again after the Sync button', async () => {
    vi.useRealTimers()
    let reads = 0
    installMockElectronApi({
      'calendar:get-accounts': () => [createCalendarAccount()],
      'calendar:get-events': () => [],
      'calendar:sync': () => [],
      'calendar:get-status': () => (++reads > 1 ? [failedCopy(null)] : [])
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2))
    const before = reads
    useCalendarStore.setState({ statuses: [] })
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Sync' }))
    await waitFor(() => expect(reads).toBeGreaterThan(before))
    expect(await screen.findByText('Google Calendar couldn’t update')).toBeInTheDocument()
  })
})
