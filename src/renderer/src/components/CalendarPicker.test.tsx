import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarChoice, CalendarChoiceList } from '../../../shared/types'
import { MAX_SELECTED_CALENDARS } from '../../../shared/calendar-limits'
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
  const onExpandedChange = vi.fn()
  const element = (overrides: Partial<React.ComponentProps<typeof CalendarPicker>> = {}) => (
    <CalendarPicker
      account={createCalendarAccount()}
      onReconnect={onReconnect}
      expanded
      onExpandedChange={onExpandedChange}
      {...props}
      {...overrides}
    />
  )
  const view = render(element())
  return {
    api,
    onReconnect,
    onExpandedChange,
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

  it('lists calendars grouped by source with the main label and fieldset legends', async () => {
    renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })

    const team = await screen.findByRole('group', { name: 'team@example.com' })
    expect(within(team).getByRole('checkbox', { name: /Team/ })).toBeChecked()
    expect(within(team).getByText('main')).toBeInTheDocument()
    expect(within(team).getByRole('checkbox', { name: /Work/ })).not.toBeChecked()
    const google = screen.getByRole('group', { name: 'Google' })
    expect(within(google).getByRole('checkbox', { name: /Holidays/ })).not.toBeChecked()
  })

  it('exposes the disclosure state and toggles it through the callback', async () => {
    const { onExpandedChange } = renderPicker(
      { expanded: false },
      { 'calendar:list-calendars': okList(calendars, ['primary']) }
    )
    const button = screen.getByRole('button', { name: 'Choose calendars' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    fireEvent.click(button)
    expect(onExpandedChange).toHaveBeenCalledWith(true)
  })

  it('only lists calendars once it is expanded', async () => {
    const { api } = renderPicker(
      { expanded: false },
      { 'calendar:list-calendars': okList(calendars, ['primary']) }
    )
    expect(api.invoke).not.toHaveBeenCalledWith('calendar:list-calendars', expect.anything())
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
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Couldn’t save your calendar choice. Try again.'
    )
  })

  it('disables the last ticked calendar so the choice is never empty', async () => {
    renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })
    const primary = await screen.findByRole('checkbox', { name: /Team/ })
    expect(primary).toBeDisabled()
    const hint = screen.getByText('Keep at least one calendar selected.')
    expect(primary).toHaveAttribute('aria-describedby', hint.id)
    expect(screen.getByRole('checkbox', { name: /Work/ })).toBeEnabled()
  })

  it('disables unticked calendars once the limit is reached', async () => {
    const many = Array.from({ length: MAX_SELECTED_CALENDARS + 1 }, (_, i) => choice(`c${i}`))
    const ids = many.slice(0, MAX_SELECTED_CALENDARS).map((c) => c.id)
    renderPicker({}, { 'calendar:list-calendars': okList(many, ids) })
    const extra = await screen.findByRole('checkbox', {
      name: `Calendar c${MAX_SELECTED_CALENDARS}`
    })
    expect(extra).toBeDisabled()
    const hint = screen.getByText(`You can choose up to ${MAX_SELECTED_CALENDARS} calendars.`)
    expect(extra).toHaveAttribute('aria-describedby', hint.id)
    expect(screen.getByRole('checkbox', { name: 'Calendar c0' })).toBeEnabled()
  })

  it('asks to reconnect when the Google scope is missing', async () => {
    const { onReconnect } = renderPicker(
      {},
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    expect(
      await screen.findByText(/reconnect Google Calendar and allow AutoDoc/)
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(onReconnect).toHaveBeenCalledTimes(1)
  })

  it('shows the unavailable text and no button after a reconnect in this session', async () => {
    renderPicker(
      { reconnected: true },
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    expect(
      await screen.findByText(/can’t see your calendar list for this account/)
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument()
  })

  it('renders nothing for providers without a picker', async () => {
    const { api } = renderPicker(
      { account: createCalendarAccount({ provider: 'microsoft' }) },
      { 'calendar:list-calendars': { status: 'unsupported' } }
    )
    expect(screen.queryByRole('button', { name: 'Choose calendars' })).not.toBeInTheDocument()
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
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load your calendars.')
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
    expect(await screen.findByText(/can’t see your calendar list/)).toBeInTheDocument()
  })

  it('disables Reconnect while connecting and shows why a reconnect failed', async () => {
    renderPicker(
      { reconnecting: true, reconnectError: 'Could not connect Google Calendar.' },
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    expect(await screen.findByRole('button', { name: 'Connecting...' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Could not connect Google Calendar.')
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

  it('keeps a pending toggle when the list is refetched after re-expanding', async () => {
    const { api, rerenderWith } = renderPicker(
      {},
      { 'calendar:list-calendars': okList(calendars, ['primary']) }
    )
    const work = await screen.findByRole('checkbox', { name: /Work/ })
    fireEvent.click(work)
    rerenderWith({ expanded: false })
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    rerenderWith({ expanded: true })
    // The refetch is stale (it does not know about the toggle) and must not undo it.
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
    expect(await screen.findByText(/can’t see your calendar list/)).toBeInTheDocument()
    rerenderWith({ account: createCalendarAccount({ id: 'acct-new' }) })
    expect(screen.queryByText(/can’t see your calendar list/)).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('moves focus to the disclosure button once a reconnect has reloaded the list', async () => {
    const { rerenderWith } = renderPicker(
      {},
      {
        'calendar:list-calendars': (id: string) =>
          id === 'acct-google' ? { status: 'needs-reconnect' } : okList(calendars, ['primary'])
      }
    )
    const reconnect = await screen.findByRole('button', { name: 'Reconnect' })
    reconnect.focus()
    fireEvent.click(reconnect)
    rerenderWith({ account: createCalendarAccount({ id: 'acct-new' }) })
    await screen.findByRole('checkbox', { name: /Team/ })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Choose calendars' })).toHaveFocus()
    )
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
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('reports when it shows the unavailable line instead of choices', async () => {
    const onUnavailableChange = vi.fn()
    renderPicker(
      { reconnected: true, onUnavailableChange },
      { 'calendar:list-calendars': { status: 'needs-reconnect' } }
    )
    await screen.findByText(/can’t see your calendar list/)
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

      expect(await screen.findByText('Your calendars changed. Choose again.')).toBeInTheDocument()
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
      await screen.findByText('Your calendars changed. Choose again.')

      fireEvent.click(screen.getByRole('checkbox', { name: /Work/ }))
      await act(async () => {
        vi.advanceTimersByTime(600)
      })

      expect(screen.queryByText('Your calendars changed. Choose again.')).not.toBeInTheDocument()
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
      await screen.findByText('Your calendars changed. Choose again.')

      fireEvent.click(screen.getByRole('checkbox', { name: /Work/ }))
      await act(async () => {
        vi.advanceTimersByTime(600)
      })

      await screen.findByText('Your calendars changed. Choose again.')
    })

    it('announces the notice: its live region is there before the list arrives', async () => {
      const list = deferred<CalendarChoiceList>()
      renderPicker({ account: macAccount }, { 'calendar:list-calendars': () => list.promise })

      // The loading line sits in the region the notice will appear in.
      const region = screen.getByRole('status')
      expect(region).toHaveTextContent('Loading calendars…')

      await act(async () => list.resolve({ ...okList(macCalendars, []), savedChoiceGone: true }))

      await screen.findByText('Your calendars changed. Choose again.')
      expect(region).toHaveTextContent('Your calendars changed. Choose again.')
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
      expect(screen.queryByText('Your calendars changed. Choose again.')).not.toBeInTheDocument()
    })

    it('explains denied access and opens the Calendars privacy pane', async () => {
      const { api } = renderPicker(
        { account: macAccount },
        { 'calendar:list-calendars': { status: 'permission-denied' } }
      )

      expect(
        await screen.findByText(
          'AutoDoc can’t read your calendars. Allow it in System Settings › Privacy & Security › Calendars.'
        )
      ).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Open Privacy Settings' }))
      expect(api.invoke).toHaveBeenCalledWith('permissions:open-settings', 'calendars')
    })
  })

  it('does not show the macOS notice for a Google list', async () => {
    renderPicker({}, { 'calendar:list-calendars': okList(calendars, ['primary']) })

    await screen.findByRole('group', { name: 'team@example.com' })
    expect(screen.queryByText('Your calendars changed. Choose again.')).not.toBeInTheDocument()
  })
})
