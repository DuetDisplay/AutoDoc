import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarChoice, CalendarChoiceList } from '../../../shared/types'
import { CALENDAR_COUNT_FROM, MAX_SELECTED_CALENDARS } from '../../../shared/calendar-limits'
import { createCalendarAccount, installMockElectronApi } from '../test/fixtures'
import { CalendarPicker } from './CalendarPicker'

function choice(id: string, overrides: Partial<CalendarChoice> = {}): CalendarChoice {
  return {
    id,
    title: `Calendar ${id}`,
    color: '#336699',
    sourceTitle: 'team@example.com',
    kind: 'owned',
    defaultSelected: false,
    ...overrides
  }
}

const okList = (calendars: CalendarChoice[], selectedIds: string[]): CalendarChoiceList => ({
  status: 'ok',
  calendars,
  selectedIds
})

function renderPicker(
  props: Partial<React.ComponentProps<typeof CalendarPicker>> = {},
  handlers: Record<string, unknown> = {}
) {
  const api = installMockElectronApi(handlers)
  const onReconnect = vi.fn()
  const element = (overrides: Partial<React.ComponentProps<typeof CalendarPicker>> = {}) => (
    <CalendarPicker
      account={createCalendarAccount()}
      onReconnect={onReconnect}
      {...props}
      {...overrides}
    />
  )
  const view = render(element())
  return {
    api,
    onReconnect,
    view,
    rerenderWith: (overrides: Partial<React.ComponentProps<typeof CalendarPicker>>) =>
      view.rerender(element(overrides))
  }
}

const saves = (api: { invoke: { mock: { calls: unknown[][] } } }) =>
  api.invoke.mock.calls.filter(([c]) => c === 'calendar:set-selected-calendars')

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('CalendarPicker', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
  afterEach(() => vi.useRealTimers())

  const calendars = [
    choice('primary', { title: 'Team', kind: 'primary', defaultSelected: true }),
    choice('work', { title: 'Work' }),
    choice('holidays', { title: 'Holidays', sourceTitle: 'Google', kind: 'holiday' })
  ]

  it('lists calendars grouped by source with the Main tag and fieldset legends', async () => {
    renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })

    const team = await screen.findByRole('group', { name: 'team@example.com' })
    expect(within(team).getByRole('checkbox', { name: /Team/ })).toBeChecked()
    expect(within(team).getByText('Main')).toBeInTheDocument()
    expect(within(team).getByRole('checkbox', { name: /Work/ })).not.toBeChecked()
    const google = screen.getByRole('group', { name: 'Google' })
    expect(within(google).getByRole('checkbox', { name: /Holidays/ })).not.toBeChecked()
  })

  it('draws a round marker in the calendar colour that fills with a tick when ticked', async () => {
    renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })
    const team = await screen.findByRole('checkbox', { name: /Team/ })
    const marker = within(team.closest('label')!).getByTestId('calendar-marker')
    expect(marker).toHaveAttribute('data-checked', 'true')
    expect(marker).toHaveStyle({ backgroundColor: '#336699', borderColor: '#336699' })
    expect(marker.querySelector('svg')).not.toBeNull()
    const work = within(
      screen.getByRole('checkbox', { name: /Work/ }).closest('label')!
    ).getByTestId('calendar-marker')
    expect(work).toHaveAttribute('data-checked', 'false')
    expect(work.querySelector('svg')).toBeNull()
  })

  it('toggles a row with the Space key', async () => {
    const { api } = renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })
    const work = await screen.findByRole('checkbox', { name: /Work/ })
    work.focus()
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).keyboard(' ')
    expect(work).toBeChecked()
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    expect(saves(api)).toEqual([
      ['calendar:set-selected-calendars', 'acct-google', ['primary', 'work']]
    ])
  })

  it('saves the full set once after the debounce', async () => {
    const { api } = renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })
    fireEvent.click(await screen.findByRole('checkbox', { name: /Work/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Holidays/ }))

    expect(api.invoke).not.toHaveBeenCalledWith(
      'calendar:set-selected-calendars',
      expect.anything(),
      expect.anything()
    )
    await act(async () => {
      vi.advanceTimersByTime(599)
    })
    expect(api.invoke).not.toHaveBeenCalledWith(
      'calendar:set-selected-calendars',
      expect.anything(),
      expect.anything()
    )
    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    const saves = api.invoke.mock.calls.filter(([c]) => c === 'calendar:set-selected-calendars')
    expect(saves).toEqual([
      ['calendar:set-selected-calendars', 'acct-google', ['primary', 'work', 'holidays']]
    ])
  })

  it('rolls back and shows an error when the save fails', async () => {
    renderPicker(
      {},
      {
        'calendar:list-calendars': okList(calendars, ['primary']),
        'calendar:set-selected-calendars': () => Promise.reject(new Error('disk full'))
      }
    )
    const work = await screen.findByRole('checkbox', { name: /Work/ })
    fireEvent.click(work)
    expect(work).toBeChecked()
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    await waitFor(() => expect(work).not.toBeChecked())
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Couldn’t save your choice')
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('Try again after a failed save puts the choice back and saves it again', async () => {
    let attempts = 0
    const { api } = renderPicker(
      {},
      {
        'calendar:list-calendars': okList(calendars, ['primary']),
        'calendar:set-selected-calendars': () =>
          ++attempts === 1 ? Promise.reject(new Error('disk full')) : undefined
      }
    )
    const work = await screen.findByRole('checkbox', { name: /Work/ })
    fireEvent.click(work)
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    await waitFor(() => expect(work).not.toBeChecked())
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => expect(work).toBeChecked())
    expect(saves(api)).toHaveLength(2)
    expect(saves(api)[1]).toEqual([
      'calendar:set-selected-calendars',
      'acct-google',
      ['primary', 'work']
    ])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows no keep-one text at rest', async () => {
    renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })
    await screen.findByRole('checkbox', { name: /Team/ })
    expect(screen.queryByText(/Keep at least one calendar selected/)).not.toBeInTheDocument()
    expect(screen.queryByText('One calendar has to stay on')).not.toBeInTheDocument()
  })

  describe('the last ticked calendar', () => {
    it('cannot be unticked: a bubble says why, it shakes, then the bubble fades', async () => {
      const animate = vi.fn()
      const original = HTMLElement.prototype.animate
      HTMLElement.prototype.animate = animate as never
      try {
        const { api } = renderPicker(
          {},
          { 'calendar:list-calendars': okList(calendars, ['primary']) }
        )
        const primary = await screen.findByRole('checkbox', { name: /Team/ })
        fireEvent.click(primary)

        expect(primary).toBeChecked()
        const bubble = screen.getByText('One calendar has to stay on')
        expect(bubble).toHaveAttribute('role', 'status')
        expect(primary).toHaveAttribute('aria-describedby', bubble.id)
        expect(animate).toHaveBeenCalledTimes(1)
        await act(async () => {
          vi.advanceTimersByTime(1750)
        })
        expect(screen.getByText('One calendar has to stay on')).toHaveClass('opacity-0')
        await act(async () => {
          vi.advanceTimersByTime(300)
        })
        expect(screen.queryByText('One calendar has to stay on')).not.toBeInTheDocument()
        await act(async () => {
          vi.advanceTimersByTime(1000)
        })
        expect(saves(api)).toHaveLength(0)
      } finally {
        HTMLElement.prototype.animate = original
      }
    })

    it('does not shake under reduced motion but still shows the bubble', async () => {
      const animate = vi.fn()
      const original = HTMLElement.prototype.animate
      HTMLElement.prototype.animate = animate as never
      const matchMedia = window.matchMedia
      window.matchMedia = ((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
        onchange: null
      })) as never
      try {
        renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })
        fireEvent.click(await screen.findByRole('checkbox', { name: /Team/ }))
        expect(screen.getByText('One calendar has to stay on')).toBeInTheDocument()
        expect(animate).not.toHaveBeenCalled()
      } finally {
        HTMLElement.prototype.animate = original
        window.matchMedia = matchMedia
      }
    })

    it('can be unticked again once another calendar is ticked', async () => {
      renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })
      const primary = await screen.findByRole('checkbox', { name: /Team/ })
      fireEvent.click(screen.getByRole('checkbox', { name: /Work/ }))
      fireEvent.click(primary)
      expect(primary).not.toBeChecked()
      expect(screen.queryByText('One calendar has to stay on')).not.toBeInTheDocument()
    })
  })

  describe('the counter', () => {
    const counterFor = async (ticked: number) => {
      const many = Array.from({ length: MAX_SELECTED_CALENDARS + 1 }, (_, i) => choice(`k${i}`))
      renderPicker(
        {},
        {
          'calendar:list-calendars': okList(
            many,
            many.slice(0, ticked).map((c) => c.id)
          )
        }
      )
      await screen.findByRole('checkbox', { name: 'Calendar k0' })
    }

    it('is absent below 20 ticked calendars', async () => {
      await counterFor(CALENDAR_COUNT_FROM - 1)
      expect(screen.queryByTestId('calendar-count')).not.toBeInTheDocument()
    })

    it('reads "n of 25 calendars chosen" from 20 up to 24', async () => {
      await counterFor(CALENDAR_COUNT_FROM)
      const count = await screen.findByTestId('calendar-count')
      expect(count).toHaveTextContent(
        `${CALENDAR_COUNT_FROM} of ${MAX_SELECTED_CALENDARS} calendars chosen`
      )
      expect(count).not.toHaveClass('text-clay-dark')
    })

    it('turns into the limit message in clay at 25', async () => {
      await counterFor(MAX_SELECTED_CALENDARS)
      const count = await screen.findByTestId('calendar-count')
      expect(count).toHaveTextContent(`You can choose up to ${MAX_SELECTED_CALENDARS} calendars.`)
      expect(count).toHaveClass('text-clay-dark')
    })
  })

  it('hides the counter when asked, apart from the limit message', async () => {
    renderPicker(
      { showCount: false },
      { 'calendar:list-calendars': okList(calendars, ['primary']) }
    )
    await screen.findByRole('checkbox', { name: /Team/ })
    expect(screen.queryByTestId('calendar-count')).not.toBeInTheDocument()
  })

  it('disables unticked calendars once the limit is reached and turns the counter into the limit message', async () => {
    const many = Array.from({ length: MAX_SELECTED_CALENDARS + 1 }, (_, i) => choice(`c${i}`))
    const ids = many.slice(0, MAX_SELECTED_CALENDARS).map((c) => c.id)
    renderPicker({}, { 'calendar:list-calendars': okList(many, ids) })
    const extra = await screen.findByRole('checkbox', {
      name: `Calendar c${MAX_SELECTED_CALENDARS}`
    })
    expect(extra).toBeDisabled()
    const hint = screen.getByText(`You can choose up to ${MAX_SELECTED_CALENDARS} calendars.`)
    expect(hint).toHaveClass('text-clay-dark')
    expect(extra).toHaveAttribute('aria-describedby', hint.id)
    expect(screen.getByRole('checkbox', { name: 'Calendar c0' })).toBeEnabled()
  })

  describe('search', () => {
    const nine = [
      choice('c0', { title: 'Café Rota' }),
      choice('c1', { title: 'Zürich Office' }),
      ...Array.from({ length: 7 }, (_, i) => choice(`x${i}`, { title: `Team ${i}` }))
    ]

    it('is not offered for eight calendars or fewer', async () => {
      renderPicker({}, { 'calendar:list-calendars': okList(nine.slice(0, 8), ['c0']) })
      await screen.findByRole('checkbox', { name: /Café Rota/ })
      expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    })

    it('appears above eight and filters case- and accent-insensitively', async () => {
      renderPicker({}, { 'calendar:list-calendars': okList(nine, ['c0']) })
      const search = await screen.findByRole('searchbox', { name: 'Search calendars' })
      expect(search).toHaveAttribute('placeholder', 'Search calendars')

      fireEvent.change(search, { target: { value: 'CAFE' } })
      expect(screen.getByRole('checkbox', { name: /Café Rota/ })).toBeInTheDocument()
      expect(screen.queryByRole('checkbox', { name: /Team 0/ })).not.toBeInTheDocument()

      fireEvent.change(search, { target: { value: 'zurich' } })
      expect(screen.getByRole('checkbox', { name: /Zürich Office/ })).toBeInTheDocument()
      expect(screen.queryByRole('checkbox', { name: /Café Rota/ })).not.toBeInTheDocument()
    })

    it('Esc clears a typed query and stays in the sheet; with nothing typed it is left to the caller', async () => {
      const onKeyDown = vi.fn()
      document.addEventListener('keydown', onKeyDown)
      try {
        renderPicker({}, { 'calendar:list-calendars': okList(nine, ['c0']) })
        const search = await screen.findByRole('searchbox')
        fireEvent.change(search, { target: { value: 'zur' } })
        fireEvent.keyDown(search, { key: 'Escape' })
        expect(search).toHaveValue('')
        expect(onKeyDown).not.toHaveBeenCalled()
        fireEvent.keyDown(search, { key: 'Escape' })
        expect(onKeyDown).toHaveBeenCalledTimes(1)
      } finally {
        document.removeEventListener('keydown', onKeyDown)
      }
    })

    it('keeps the limit counter outside the scrolling list', async () => {
      const many = Array.from({ length: MAX_SELECTED_CALENDARS + 1 }, (_, i) => choice(`m${i}`))
      renderPicker(
        {},
        {
          'calendar:list-calendars': okList(
            many,
            many.slice(0, MAX_SELECTED_CALENDARS).map((c) => c.id)
          )
        }
      )
      const counter = await screen.findByTestId('calendar-count')
      expect(screen.getByTestId('calendar-list').contains(counter)).toBe(false)
    })

    it('says so when nothing matches', async () => {
      renderPicker({}, { 'calendar:list-calendars': okList(nine, ['c0']) })
      fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'nope' } })
      expect(screen.getByText('No calendars match “nope”.')).toBeInTheDocument()
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
      expect(screen.queryByTestId('calendar-count')).not.toBeInTheDocument()
    })
  })

  it('offers to sign in to Google when the Google scope is missing', async () => {
    const { onReconnect } = renderPicker(
      {},
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    const title = await screen.findByText('Choose more of your Google calendars')
    const alert = title.closest('[role="status"]') as HTMLElement
    expect(alert).toHaveTextContent('Choose more of your Google calendars')
    expect(alert).toHaveTextContent(
      'Sign in to Google once more to pick which calendars AutoDoc reads, like shared or team calendars.'
    )
    // An offer, not a problem: the info tone with its circle icon, not the warning lock.
    expect(alert.querySelector('.bg-mist-light')).not.toBeNull()
    expect(alert.querySelector('.bg-clay-light')).toBeNull()
    expect(alert.querySelector('rect')).toBeNull()
    expect(alert.querySelector('circle')).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Google' }))
    expect(onReconnect).toHaveBeenCalledTimes(1)
  })

  it('shows the unavailable text and no button after a reconnect in this session', async () => {
    renderPicker(
      { reconnected: true },
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    const status = await screen.findByText('Only your main calendar')
    expect(status.closest('[role="status"]')).toHaveTextContent(
      'AutoDoc can’t see the calendar list for this account.'
    )
    expect(screen.queryByRole('button', { name: 'Sign in to Google' })).not.toBeInTheDocument()
  })

  it('renders nothing for providers without a picker', async () => {
    const { api } = renderPicker(
      { account: createCalendarAccount({ provider: 'microsoft' }) },
      { 'calendar:list-calendars': { status: 'unsupported' } }
    )
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(api.invoke).not.toHaveBeenCalledWith('calendar:list-calendars', expect.anything())
  })

  it('renders nothing when the list says unsupported', async () => {
    const { api } = renderPicker({}, { 'calendar:list-calendars': { status: 'unsupported' } })
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-google')
    )
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows an error with a retry button when the list cannot be loaded', async () => {
    let attempts = 0
    renderPicker(
      {},
      {
        'calendar:list-calendars': () =>
          ++attempts === 1 ? Promise.reject(new Error('offline')) : okList(calendars, ['primary'])
      }
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load your calendars')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('checkbox', { name: /Team/ })).toBeChecked()
    expect(attempts).toBe(2)
  })

  it('announces loading as a status', async () => {
    const pending = deferred<CalendarChoiceList>()
    renderPicker({}, { 'calendar:list-calendars': () => pending.promise })
    expect(screen.getByRole('status')).toHaveTextContent('Loading calendars…')
  })

  it('shows a neutral line instead of an empty panel when a Google account has no list', async () => {
    renderPicker({}, { 'calendar:list-calendars': { status: 'permission-denied' } })
    expect(await screen.findByText('Only your main calendar')).toBeInTheDocument()
  })

  it('disables Reconnect while connecting and shows why a reconnect failed', async () => {
    renderPicker(
      { reconnecting: true, reconnectErrorKind: 'generic' },
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    expect(await screen.findByRole('button', { name: 'Connecting...' })).toBeDisabled()
    const failure = screen
      .getAllByRole('alert')
      .find((alert) => alert.textContent?.includes('Couldn’t connect Google Calendar'))
    expect(failure).toBeDefined()
    expect(failure).toHaveTextContent(/try again/i)
  })

  it('re-runs the reconnect from the failure alert’s Try again', async () => {
    const onReconnect = vi.fn()
    renderPicker(
      { reconnectErrorKind: 'generic', onReconnect },
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    await screen.findByRole('button', { name: 'Sign in to Google' })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onReconnect).toHaveBeenCalledTimes(1)
  })

  it('words a failed reconnect by its kind', async () => {
    renderPicker(
      { reconnectErrorKind: 'permission-denied' },
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    await screen.findByRole('button', { name: 'Sign in to Google' })
    // Only macOS Calendar has the permission wording; a Google account gets the plain failure.
    expect(screen.queryByRole('button', { name: 'Open Privacy Settings' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('offers Cancel next to the waiting Reconnect button', async () => {
    const onCancelReconnect = vi.fn()
    renderPicker(
      { reconnecting: true, onCancelReconnect },
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    expect(await screen.findByRole('button', { name: 'Connecting...' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancelReconnect).toHaveBeenCalledTimes(1)
  })

  it('does not move focus into the list after a reconnect that was cancelled', async () => {
    const handlers = { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    const { rerenderWith, api } = renderPicker({}, handlers)
    const reconnect = await screen.findByRole('button', { name: 'Sign in to Google' })
    fireEvent.click(reconnect)
    rerenderWith({ reconnecting: true })
    rerenderWith({ reconnecting: false })
    api.invoke.mockImplementation(async (channel: string) =>
      channel === 'calendar:list-calendars' ? okList(calendars, ['primary']) : undefined
    )
    rerenderWith({ account: createCalendarAccount({ syncIssue: 'reconnect-required' }) })
    const team = await screen.findByRole('checkbox', { name: /Team/ })
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    })
    expect(team).not.toHaveFocus()
  })

  it('keeps the keep-one bubble out of the checkbox name and the row label', async () => {
    renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })
    const primary = await screen.findByRole('checkbox', { name: /Team/ })
    fireEvent.click(primary)
    const bubble = screen.getByText('One calendar has to stay on')
    expect(bubble.closest('label')).toBeNull()
    expect(bubble).toHaveClass('absolute')
    expect(screen.getByRole('checkbox', { name: /Team/ })).toBe(primary)
    expect(primary.closest('label')).not.toHaveTextContent('One calendar')
  })

  it('shows "None" rather than "No calendars match" for an account with no calendars', async () => {
    renderPicker({}, { 'calendar:list-calendars': okList([], []) })
    expect(await screen.findByText('None')).toBeInTheDocument()
    expect(screen.queryByText(/No calendars match/)).not.toBeInTheDocument()
  })

  it('sends a toggle that is still waiting when the picker unmounts', async () => {
    const { api, view } = renderPicker(
      {},
      { 'calendar:list-calendars': okList(calendars, ['primary']) }
    )
    fireEvent.click(await screen.findByRole('checkbox', { name: /Work/ }))
    expect(saves(api)).toHaveLength(0)
    view.unmount()
    expect(saves(api)).toEqual([
      ['calendar:set-selected-calendars', 'acct-google', ['primary', 'work']]
    ])
  })

  it('does not roll back over a newer save when an older one fails late', async () => {
    const first = deferred<void>()
    const second = deferred<void>()
    let call = 0
    const { api } = renderPicker(
      {},
      {
        'calendar:list-calendars': okList(calendars, ['primary']),
        'calendar:set-selected-calendars': () => (++call === 1 ? first.promise : second.promise)
      }
    )
    const work = await screen.findByRole('checkbox', { name: /Work/ })
    fireEvent.click(work)
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    const holidays = screen.getByRole('checkbox', { name: /Holidays/ })
    fireEvent.click(holidays)
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    expect(saves(api)).toHaveLength(2)

    await act(async () => {
      first.reject(new Error('late failure'))
    })
    expect(work).toBeChecked()
    expect(holidays).toBeChecked()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await act(async () => {
      second.resolve()
    })
  })

  it('keeps a pending toggle when the list is refetched for the same account', async () => {
    const { api, rerenderWith } = renderPicker(
      {},
      { 'calendar:list-calendars': okList(calendars, ['primary']) }
    )
    const work = await screen.findByRole('checkbox', { name: /Work/ })
    fireEvent.click(work)
    // A sync issue changing makes the picker read the list again; that reply is stale.
    rerenderWith({ account: createCalendarAccount({ syncIssue: 'reconnect-required' }) })
    expect(await screen.findByRole('checkbox', { name: /Work/ })).toBeChecked()
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    expect(saves(api)).toEqual([
      ['calendar:set-selected-calendars', 'acct-google', ['primary', 'work']]
    ])
    expect(screen.getByRole('checkbox', { name: /Work/ })).toBeChecked()
  })

  it('does not show the previous list while an account is reloaded', async () => {
    const pending = deferred<CalendarChoiceList>()
    let call = 0
    const { rerenderWith } = renderPicker(
      { reconnected: true },
      {
        'calendar:list-calendars': () =>
          ++call === 1 ? { status: 'needs-reconnect' } : pending.promise
      }
    )
    expect(await screen.findByText('Only your main calendar')).toBeInTheDocument()
    rerenderWith({ account: createCalendarAccount({ id: 'acct-new' }) })
    expect(screen.queryByText('Only your main calendar')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('moves focus to the first calendar once a reconnect has reloaded the list', async () => {
    const { rerenderWith } = renderPicker(
      {},
      {
        'calendar:list-calendars': (id: string) =>
          id === 'acct-google' ? { status: 'needs-reconnect' } : okList(calendars, ['primary'])
      }
    )
    const reconnect = await screen.findByRole('button', { name: 'Sign in to Google' })
    reconnect.focus()
    fireEvent.click(reconnect)
    rerenderWith({ account: createCalendarAccount({ id: 'acct-new' }) })
    const team = await screen.findByRole('checkbox', { name: /Team/ })
    await waitFor(() => expect(team).toHaveFocus())
  })

  it('rolls back to the newest successful save when a later save fails', async () => {
    const first = deferred<void>()
    const second = deferred<void>()
    let call = 0
    renderPicker(
      {},
      {
        'calendar:list-calendars': okList(calendars, ['primary']),
        'calendar:set-selected-calendars': () => (++call === 1 ? first.promise : second.promise)
      }
    )
    const work = await screen.findByRole('checkbox', { name: /Work/ })
    fireEvent.click(work)
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    const holidays = screen.getByRole('checkbox', { name: /Holidays/ })
    fireEvent.click(holidays)
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    await act(async () => {
      first.resolve()
    })
    await act(async () => {
      second.reject(new Error('later failure'))
    })

    await waitFor(() => expect(holidays).not.toBeChecked())
    expect(work).toBeChecked()
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save your choice')
  })

  it('reports when it shows the unavailable line instead of choices', async () => {
    const onUnavailableChange = vi.fn()
    renderPicker(
      { reconnected: true, onUnavailableChange },
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    await screen.findByText('Only your main calendar')
    expect(onUnavailableChange).toHaveBeenLastCalledWith(true)
  })

  describe('macOS Calendar (local)', () => {
    const macAccount = createCalendarAccount({
      id: 'acct-mac',
      provider: 'macos-calendar',
      email: ''
    })
    const macCalendars = [
      choice('icloud-1', { title: 'Home', sourceTitle: 'iCloud', defaultSelected: true }),
      choice('icloud-2', { title: 'Work', sourceTitle: 'iCloud' })
    ]

    it('offers the picker for a macOS Calendar account, grouped by its source', async () => {
      const { api } = renderPicker(
        { account: macAccount },
        { 'calendar:list-calendars': okList(macCalendars, ['icloud-1']) }
      )

      const group = await screen.findByRole('group', { name: 'iCloud' })
      expect(within(group).getByRole('checkbox', { name: /Home/ })).toBeChecked()
      expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-mac')
    })

    it('says "Your calendars changed. Choose again." with nothing ticked when the saved choice is gone', async () => {
      renderPicker(
        { account: macAccount },
        {
          'calendar:list-calendars': {
            ...okList(macCalendars, []),
            savedChoiceGone: true
          } satisfies CalendarChoiceList
        }
      )

      const notice = (await screen.findByText('Your calendars changed')).closest('[role="status"]')
      expect(notice).toHaveTextContent('Choose again below.')
      expect(await screen.findByRole('checkbox', { name: /Home/ })).not.toBeChecked()
      expect(screen.getByRole('checkbox', { name: /Work/ })).not.toBeChecked()
    })

    it('drops the notice once a calendar is ticked, and saves the new choice', async () => {
      const { api } = renderPicker(
        { account: macAccount },
        {
          'calendar:list-calendars': { ...okList(macCalendars, []), savedChoiceGone: true }
        }
      )
      await screen.findByText('Your calendars changed')

      fireEvent.click(screen.getByRole('checkbox', { name: /Work/ }))
      await act(async () => {
        vi.advanceTimersByTime(600)
      })

      expect(screen.queryByText('Your calendars changed')).not.toBeInTheDocument()
      expect(saves(api)).toEqual([['calendar:set-selected-calendars', 'acct-mac', ['icloud-2']]])
    })

    it('brings the notice back when saving the new choice fails', async () => {
      renderPicker(
        { account: macAccount },
        {
          'calendar:list-calendars': { ...okList(macCalendars, []), savedChoiceGone: true },
          'calendar:set-selected-calendars': () => Promise.reject(new Error('disk full'))
        }
      )
      await screen.findByText('Your calendars changed')

      fireEvent.click(screen.getByRole('checkbox', { name: /Work/ }))
      await act(async () => {
        vi.advanceTimersByTime(600)
      })

      await screen.findByText('Your calendars changed')
    })

    it('announces the notice: its live region is there before the list arrives', async () => {
      const list = deferred<CalendarChoiceList>()
      renderPicker({ account: macAccount }, { 'calendar:list-calendars': () => list.promise })

      // The loading line sits in the region the notice will appear in.
      const region = screen.getByRole('status')
      expect(region).toHaveTextContent('Loading calendars…')

      await act(async () => list.resolve({ ...okList(macCalendars, []), savedChoiceGone: true }))

      await screen.findByText('Your calendars changed')
      expect(region).toHaveTextContent('Your calendars changed')
      expect(region).toBeInTheDocument()
    })

    it('reads the list again once access is back (the account stops needing a reconnect)', async () => {
      const handler = vi
        .fn()
        .mockResolvedValueOnce({ status: 'permission-denied' })
        .mockResolvedValue(okList(macCalendars, ['icloud-1']))
      const denied = createCalendarAccount({
        id: 'acct-mac',
        provider: 'macos-calendar',
        email: '',
        syncIssue: 'reconnect-required'
      })
      const { rerenderWith } = renderPicker(
        { account: denied },
        { 'calendar:list-calendars': handler }
      )
      await screen.findByRole('button', { name: 'Open Privacy Settings' })

      rerenderWith({ account: macAccount })

      expect(await screen.findByRole('group', { name: 'iCloud' })).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Open Privacy Settings' })
      ).not.toBeInTheDocument()
      expect(handler).toHaveBeenCalledTimes(2)
    })

    it('does not show the notice for an ordinary list', async () => {
      renderPicker(
        { account: macAccount },
        { 'calendar:list-calendars': okList(macCalendars, ['icloud-1']) }
      )

      await screen.findByRole('group', { name: 'iCloud' })
      expect(screen.queryByText('Your calendars changed')).not.toBeInTheDocument()
    })

    it('explains denied access and opens the Calendars privacy pane', async () => {
      const { api } = renderPicker(
        { account: macAccount },
        { 'calendar:list-calendars': { status: 'permission-denied' } }
      )

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('AutoDoc can’t read your calendars')
      expect(alert).toHaveTextContent(
        'Allow it in System Settings › Privacy & Security › Calendars.'
      )
      fireEvent.click(screen.getByRole('button', { name: 'Open Privacy Settings' }))
      expect(api.invoke).toHaveBeenCalledWith('permissions:open-settings', 'calendars')
    })
  })

  it('does not show the macOS notice for a Google list', async () => {
    renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })

    await screen.findByRole('group', { name: 'team@example.com' })
    expect(screen.queryByText('Your calendars changed')).not.toBeInTheDocument()
  })
})
