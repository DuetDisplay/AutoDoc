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
  render(
    <CalendarPicker
      account={createCalendarAccount()}
      onReconnect={onReconnect}
      expanded
      onExpandedChange={onExpandedChange}
      {...props}
    />
  )
  return { api, onReconnect, onExpandedChange }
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
    expect(primary.closest('label')).toHaveAttribute(
      'title',
      'Keep at least one calendar selected.'
    )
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
    expect(extra.closest('label')).toHaveAttribute(
      'title',
      `You can choose up to ${MAX_SELECTED_CALENDARS} calendars.`
    )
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

  it('shows an error when the list cannot be loaded', async () => {
    renderPicker(
      {},
      {
        'calendar:list-calendars': () => Promise.reject(new Error('offline'))
      }
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t load your calendars. Try again.'
    )
  })
})
