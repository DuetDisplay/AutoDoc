import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MeetingRow, NoneMeetingRow } from './MeetingRow'

describe('MeetingRow', () => {
  it('shows title, time range and source, with the full title in a title attribute', () => {
    render(
      <MeetingRow
        title="Sprint planning"
        time="2:00 – 2:30 PM"
        color="#336699"
        sourceIcon={<i data-testid="src" />}
        sourceLabel="Work"
      />
    )
    expect(screen.getByText('Sprint planning')).toHaveAttribute('title', 'Sprint planning')
    expect(screen.getByText('Sprint planning')).toHaveClass('truncate')
    expect(screen.getByText('2:00 – 2:30 PM')).toBeInTheDocument()
    expect(screen.getByText('Work')).toHaveClass('truncate')
    expect(screen.getByTestId('src')).toBeInTheDocument()
    expect(screen.getByTestId('meeting-row-bar')).toHaveStyle({ backgroundColor: '#336699' })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('falls back to a neutral bar without a colour', () => {
    render(<MeetingRow title="A" time="t" />)
    expect(screen.getByTestId('meeting-row-bar')).toHaveClass('bg-ink-faint')
  })

  it('renders a button when clickable and reflects selected and disabled', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    const { rerender } = render(<MeetingRow title="A" time="t" onClick={onClick} selected />)
    const btn = screen.getByRole('button')
    expect(btn).toHaveClass('border-sage', 'bg-sage-light')
    expect(btn).not.toHaveAttribute('aria-pressed')
    await user.click(btn)
    expect(onClick).toHaveBeenCalledTimes(1)
    rerender(<MeetingRow title="A" time="t" onClick={onClick} disabled />)
    expect(screen.getByRole('button').className).toContain('enabled:hover:border-sage')
    expect(screen.getByRole('button').className).not.toMatch(/(^| )hover:/)
    expect(screen.getByRole('button')).toBeDisabled()
    await user.click(screen.getByRole('button'))
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('NoneMeetingRow', () => {
  it('has a dashed border, title and hint, and is clickable', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<NoneMeetingRow title="None of these" hint="Keep recording" onClick={onClick} />)
    const btn = screen.getByRole('button', { name: /None of these/ })
    expect(btn).toHaveClass('border-dashed')
    expect(btn).toHaveTextContent('Keep recording')
    await user.click(btn)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('supports a roving tab stop and a focusable aria-disabled state', async () => {
    const onFocus = vi.fn()
    render(
      <>
        <MeetingRow title="A" time="1:00 PM" onClick={() => {}} tabIndex={-1} ariaDisabled />
        <NoneMeetingRow
          title="None"
          hint="Keep recording"
          onClick={() => {}}
          tabIndex={0}
          onFocus={onFocus}
        />
      </>
    )
    const row = screen.getByRole('button', { name: /^A/ })
    expect(row).toHaveAttribute('tabindex', '-1')
    expect(row).toHaveAttribute('aria-disabled', 'true')
    expect(row).not.toBeDisabled()
    screen.getByRole('button', { name: /^None/ }).focus()
    expect(onFocus).toHaveBeenCalledTimes(1)
  })

  it('has no hover border or pointer cursor while aria-disabled, and no empty time line', () => {
    const { container } = render(<MeetingRow title="A" time="" onClick={() => {}} ariaDisabled />)
    const row = screen.getByRole('button')
    expect(row.className).toContain('cursor-default')
    expect(row.className).not.toContain('hover:border-sage')
    expect(row.className).not.toContain('cursor-pointer')
    expect(container.querySelectorAll('span.text-ink-muted')).toHaveLength(0)
  })
})
