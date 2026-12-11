import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi } from 'vitest'
import { EventCard } from './EventCard'
import type { CalendarEvent } from '../../../shared/types'

const mockEvent: CalendarEvent = {
  id: 'evt-1',
  externalId: 'google-1',
  accountId: 'account-1',
  provider: 'google' as const,
  recurringEventId: null,
  title: 'Sprint Planning',
  startTime: new Date('2026-03-24T10:00:00').getTime(),
  endTime: new Date('2026-03-24T10:30:00').getTime(),
  attendees: ['alice@example.com', 'bob@example.com'],
  meetingUrl: 'https://meet.google.com/abc-defg-hij',
  autoRecord: 'off',
  syncedAt: Date.now()
}

describe('EventCard', () => {
  it('renders event title and time', () => {
    render(<EventCard event={mockEvent} onSetAutoRecord={vi.fn()} />)
    expect(screen.getByText('Sprint Planning')).toBeInTheDocument()
    expect(screen.getByText(/10:00/)).toBeInTheDocument()
  })

  it('renders meeting platform when URL is present', () => {
    render(<EventCard event={mockEvent} onSetAutoRecord={vi.fn()} />)
    expect(screen.getByText(/Google Meet/i)).toBeInTheDocument()
  })

  it('always labels the pill "Auto-record" and exposes the full state to screen readers', () => {
    const { rerender } = render(<EventCard event={mockEvent} onSetAutoRecord={vi.fn()} />)
    const pill = () => screen.getByRole('button', { name: /^Auto-record: / })
    expect(pill()).toHaveAccessibleName('Auto-record: Off')
    expect(pill()).toHaveTextContent('Auto-record')
    expect(pill()).toHaveAttribute('data-state', 'off')

    rerender(<EventCard event={{ ...mockEvent, autoRecord: 'once' }} onSetAutoRecord={vi.fn()} />)
    expect(pill()).toHaveAccessibleName('Auto-record: On')
    expect(pill()).toHaveAttribute('data-state', 'once')

    rerender(
      <EventCard
        event={{ ...mockEvent, recurringEventId: 'series-1', autoRecord: 'series' }}
        onSetAutoRecord={vi.fn()}
      />
    )
    expect(pill()).toHaveAccessibleName('Auto-record: Series')
    expect(pill()).toHaveAttribute('data-state', 'series')
    expect(pill().querySelector('svg')).not.toBeNull()
  })

  it('drops the inline "Auto-recording" and "Recurring" texts', () => {
    render(
      <EventCard
        event={{ ...mockEvent, recurringEventId: 'series-1', autoRecord: 'series' }}
        onSetAutoRecord={vi.fn()}
      />
    )
    expect(screen.queryByText('Auto-recording')).not.toBeInTheDocument()
    expect(screen.queryByText('Auto-recording series')).not.toBeInTheDocument()
    expect(screen.queryByText('Recurring')).not.toBeInTheDocument()
  })

  it('draws the calendar colour bar and falls back to a neutral bar', () => {
    const { rerender } = render(
      <EventCard event={{ ...mockEvent, calendarColor: '#aa5522' }} onSetAutoRecord={vi.fn()} />
    )
    expect(screen.getByTestId('event-card-bar')).toHaveStyle({ backgroundColor: '#aa5522' })
    rerender(<EventCard event={mockEvent} onSetAutoRecord={vi.fn()} />)
    expect(screen.getByTestId('event-card-bar')).toHaveClass('bg-ink-faint')
  })

  it('shows the provider icon and calendar label, with the full label as a tooltip', () => {
    render(
      <EventCard
        event={{ ...mockEvent, calendarLabel: 'Team calendar' }}
        onSetAutoRecord={vi.fn()}
      />
    )
    const source = screen.getByTestId('event-source')
    expect(source).toHaveTextContent('Team calendar')
    expect(source).toHaveAttribute('title', 'Team calendar')
    expect(source.querySelector('svg')).not.toBeNull()
  })

  it('shows no source when main stamped no label', () => {
    render(<EventCard event={mockEvent} onSetAutoRecord={vi.fn()} />)
    expect(screen.queryByTestId('event-source')).not.toBeInTheDocument()
  })

  it('truncates a long title to one line and keeps the full text', () => {
    const title = 'A very long meeting title '.repeat(10)
    render(<EventCard event={{ ...mockEvent, title }} onSetAutoRecord={vi.fn()} />)
    const el = screen.getByText(title.trim())
    expect(el).toHaveClass('truncate')
    expect(el).toHaveAttribute('title', title)
  })

  describe('repeat icon', () => {
    it('is absent for a one-off meeting', () => {
      render(<EventCard event={mockEvent} onSetAutoRecord={vi.fn()} />)
      expect(screen.queryByTestId('event-repeat')).not.toBeInTheDocument()
    })

    it('is a labelled, focusable control whose tip opens on keyboard focus and closes on Esc', async () => {
      const user = userEvent.setup()
      render(
        <EventCard
          event={{ ...mockEvent, recurringEventId: 'series-1' }}
          onSetAutoRecord={vi.fn()}
        />
      )
      const icon = screen.getByRole('button', { name: 'Repeats' })
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
      await user.tab()
      expect(icon).toHaveFocus()
      const tip = await screen.findByRole('tooltip')
      expect(tip).toHaveTextContent('Repeats')
      expect(tip).toHaveTextContent('This meeting is part of a series.')
      expect(icon).toHaveAttribute('aria-describedby', tip.id)
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    })

    it('opens the tip on hover after a short pause', async () => {
      const user = userEvent.setup()
      render(
        <EventCard
          event={{ ...mockEvent, recurringEventId: 'series-1' }}
          onSetAutoRecord={vi.fn()}
        />
      )
      await user.hover(screen.getByRole('button', { name: 'Repeats' }))
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Repeats')
    })
  })

  describe('pin for a series picked automatically', () => {
    const preferred = { ...mockEvent, recurringEventId: 'series-1', preferredSeries: true }

    it('follows the preferred stamp alone, also for a repeating meeting known only through a removed copy', () => {
      const { rerender } = render(
        <EventCard
          event={{ ...mockEvent, recurringEventId: 'series-1' }}
          onSetAutoRecord={vi.fn()}
        />
      )
      expect(screen.queryByTestId('event-preferred-pin')).not.toBeInTheDocument()
      rerender(<EventCard event={preferred} onSetAutoRecord={vi.fn()} />)
      expect(screen.getByTestId('event-preferred-pin')).toBeInTheDocument()
      // The recurring ID of a deduped event may come only from a merged copy: main stamps it.
      rerender(
        <EventCard event={{ ...mockEvent, preferredSeries: true }} onSetAutoRecord={vi.fn()} />
      )
      expect(screen.getByTestId('event-preferred-pin')).toBeInTheDocument()
    })

    it('is a labelled control whose tip opens on keyboard focus and on hover, and closes on Esc', async () => {
      const user = userEvent.setup()
      render(<EventCard event={preferred} onSetAutoRecord={vi.fn()} />)
      const pin = screen.getByRole('button', { name: 'Picked automatically when meetings overlap' })
      await user.hover(pin)
      const tip = await screen.findByRole('tooltip')
      expect(tip).toHaveTextContent('Picked automatically')
      expect(tip).toHaveTextContent(
        'When this meeting overlaps another, AutoDoc picks it without asking.'
      )
      expect(pin).toHaveAttribute('aria-describedby', tip.id)
      await user.unhover(pin)
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

      await user.tab() // the repeat icon
      await user.tab()
      expect(pin).toHaveFocus()
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Picked automatically')
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    })

    it('opens a menu with "Stop picking automatically", which stops the preference', async () => {
      const user = userEvent.setup()
      const onStop = vi.fn()
      render(
        <EventCard event={preferred} onSetAutoRecord={vi.fn()} onStopPreferredSeries={onStop} />
      )
      const pin = screen.getByTestId('event-preferred-pin')
      expect(pin).toHaveAttribute('aria-expanded', 'false')
      await user.click(pin)
      expect(pin).toHaveAttribute('aria-expanded', 'true')
      const item = await screen.findByRole('menuitem', { name: 'Stop picking automatically' })
      expect(screen.getByRole('menu')).toBeInTheDocument()
      await user.click(item)
      expect(onStop).toHaveBeenCalledWith('evt-1')
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })

    it('moves focus to the auto-record pill only after the stop was saved', async () => {
      const user = userEvent.setup()
      const onStop = vi.fn().mockResolvedValue(true)
      render(
        <EventCard event={preferred} onSetAutoRecord={vi.fn()} onStopPreferredSeries={onStop} />
      )
      await user.click(screen.getByTestId('event-preferred-pin'))
      await user.click(await screen.findByRole('menuitem', { name: 'Stop picking automatically' }))
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Auto-record: Off' })).toHaveFocus()
      )
    })

    it('keeps focus off the auto-record pill when the stop could not be saved', async () => {
      const user = userEvent.setup()
      const onStop = vi.fn().mockResolvedValue(false)
      render(
        <EventCard event={preferred} onSetAutoRecord={vi.fn()} onStopPreferredSeries={onStop} />
      )
      await user.click(screen.getByTestId('event-preferred-pin'))
      await user.click(await screen.findByRole('menuitem', { name: 'Stop picking automatically' }))
      await waitFor(() => expect(onStop).toHaveBeenCalled())
      await Promise.resolve()
      expect(screen.getByRole('button', { name: 'Auto-record: Off' })).not.toHaveFocus()
    })

    it('closes the menu on Escape and returns focus to the pin without stopping', async () => {
      const user = userEvent.setup()
      const onStop = vi.fn()
      render(
        <EventCard event={preferred} onSetAutoRecord={vi.fn()} onStopPreferredSeries={onStop} />
      )
      await user.click(screen.getByTestId('event-preferred-pin'))
      await screen.findByRole('menuitem', { name: 'Stop picking automatically' })
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      expect(screen.getByTestId('event-preferred-pin')).toHaveFocus()
      expect(onStop).not.toHaveBeenCalled()
    })

    it('leaves the auto-record pill and its menu alone', async () => {
      const user = userEvent.setup()
      const onSet = vi.fn()
      render(<EventCard event={preferred} onSetAutoRecord={onSet} />)
      await user.click(screen.getByRole('button', { name: 'Auto-record: Off' }))
      expect(screen.getByText('All in series')).toBeInTheDocument()
      expect(screen.queryByText('Stop picking automatically')).not.toBeInTheDocument()
    })
  })

  it('toggles auto-record on for non-recurring event', async () => {
    const onSet = vi.fn()
    const user = userEvent.setup()
    render(<EventCard event={mockEvent} onSetAutoRecord={onSet} />)

    await user.click(screen.getByRole('button', { name: 'Auto-record: Off' }))
    expect(onSet).toHaveBeenCalledWith('evt-1', null, 'once')
  })

  it('toggles auto-record off when already enabled', async () => {
    const onSet = vi.fn()
    const user = userEvent.setup()
    const enabledEvent = { ...mockEvent, autoRecord: 'once' as const }
    render(<EventCard event={enabledEvent} onSetAutoRecord={onSet} />)

    await user.click(screen.getByRole('button', { name: 'Auto-record: On' }))
    expect(onSet).toHaveBeenCalledWith('evt-1', null, 'off')
  })

  it('shows menu for recurring events', async () => {
    const user = userEvent.setup()
    const recurringEvent = { ...mockEvent, recurringEventId: 'series-1' }
    render(<EventCard event={recurringEvent} onSetAutoRecord={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: 'Auto-record: Off' }))
    expect(screen.getByText('This meeting')).toBeInTheDocument()
    expect(screen.getByText('All in series')).toBeInTheDocument()
  })

  it('supports keyboard navigation and Escape without changing auto-record', async () => {
    const user = userEvent.setup()
    const onSet = vi.fn()
    render(
      <EventCard event={{ ...mockEvent, recurringEventId: 'series-1' }} onSetAutoRecord={onSet} />
    )
    const trigger = screen.getByRole('button', { name: 'Auto-record: Off' })
    await user.click(trigger)
    expect(screen.getByRole('menuitem', { name: /This meeting/ })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: /All in series/ })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(onSet).not.toHaveBeenCalled()
  })
})

it('returns focus to the auto-record trigger after keyboard selection', async () => {
  const user = userEvent.setup()
  const onSet = vi.fn()
  render(
    <EventCard event={{ ...mockEvent, recurringEventId: 'series-1' }} onSetAutoRecord={onSet} />
  )
  const trigger = screen.getByRole('button', { name: 'Auto-record: Off' })
  await user.click(trigger)
  await user.keyboard('{End}{Enter}')
  expect(onSet).toHaveBeenCalledWith('evt-1', 'series-1', 'series')
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
})
