import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'
import { Upcoming } from './Upcoming'
import { useCalendarStore } from '../stores/calendar'
import {
  createCalendarAccount,
  installMockElectronApi,
  resetRendererStores
} from '../test/fixtures'
import { dateLocaleForUiLanguage } from '../../../shared/ui-language'
import type { CalendarAccountStatus } from '../../../shared/types'

const locale = dateLocaleForUiLanguage('en')
const DAY_MS = 24 * 60 * 60 * 1000

const timeOf = (ms: number) =>
  new Date(ms).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
const dateTimeOf = (ms: number) =>
  new Date(ms).toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })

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
  beforeEach(() => resetRendererStores())

  // Same calendar day as "now" by construction, whatever the host time zone.
  const today = Date.now()
  const earlier = today - 3 * DAY_MS

  it.each([
    [
      'Outlook closed with a saved copy',
      status({ reason: 'outlook-closed', syncedAt: today }),
      `Open Outlook (classic) to update. Showing events from ${timeOf(today)}.`
    ],
    [
      'Outlook closed without a copy',
      status({ reason: 'outlook-closed', usingSavedCopy: false }),
      'Open Outlook (classic) to see your events.'
    ],
    [
      'Outlook failed with a copy',
      status({ reason: 'sync-failed', syncedAt: today }),
      `Outlook (classic) calendar couldn’t update. Showing events from ${timeOf(today)}.`
    ],
    [
      'Outlook failed without a copy',
      status({ reason: 'sync-failed', usingSavedCopy: false }),
      'Outlook (classic) calendar couldn’t update.'
    ],
    [
      'Google failed with a copy',
      status({ provider: 'google', reason: 'sync-failed', syncedAt: today }),
      `Google Calendar couldn’t update. Showing events from ${timeOf(today)}.`
    ],
    [
      'Microsoft failed without a copy',
      status({ provider: 'microsoft', reason: 'sync-failed', usingSavedCopy: false }),
      'Microsoft Outlook couldn’t update.'
    ]
  ])('shows the wording for %s', async (_name, input, expected) => {
    setup([input])
    expect(await screen.findByText(expected)).toBeInTheDocument()
  })

  it('includes the date when the copy is from an earlier day', async () => {
    setup([status({ reason: 'outlook-closed', syncedAt: earlier })])
    expect(
      await screen.findByText(
        `Open Outlook (classic) to update. Showing events from ${dateTimeOf(earlier)}.`
      )
    ).toBeInTheDocument()
  })

  it('hides the line when the status clears and shows one line per account', async () => {
    const api = setup([
      status({ accountId: 'a', reason: 'sync-failed', usingSavedCopy: false }),
      status({ accountId: 'b', provider: 'google', reason: 'sync-failed', syncedAt: today })
    ])
    const region = await screen.findByRole('status')
    await waitFor(() => expect(region.querySelectorAll('p')).toHaveLength(2))

    await act(async () => {
      api.emit('calendar:status-updated', [
        status({ accountId: 'b', provider: 'google', reason: 'sync-failed', syncedAt: today })
      ])
    })
    expect(region.querySelectorAll('p')).toHaveLength(1)

    await act(async () => {
      api.emit('calendar:status-updated', [])
    })
    expect(region.querySelectorAll('p')).toHaveLength(0)
    expect(screen.queryByText(/couldn’t update/)).not.toBeInTheDocument()
  })

  it('shows no line for a primary-missing status', async () => {
    setup([status({ provider: 'google', reason: 'primary-missing', usingSavedCopy: false })])
    const region = await screen.findByRole('status')
    await waitFor(() => expect(useCalendarStore.getState().statuses).toHaveLength(1))
    expect(region.querySelectorAll('p')).toHaveLength(0)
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
    expect(await screen.findByText('Google Calendar couldn’t update.')).toBeInTheDocument()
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
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /connect google calendar/i }))
    expect(await screen.findByText('Google Calendar couldn’t update.')).toBeInTheDocument()
  })
})
