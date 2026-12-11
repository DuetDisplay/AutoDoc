import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Tooltip } from './Tooltip'

function setup(): void {
  render(
    <Tooltip title="Repeats" body="This meeting is part of a series." icon={<i data-testid="ic" />}>
      <button aria-label="Repeats">r</button>
    </Tooltip>
  )
}

describe('Tooltip', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('opens after ~350 ms of hover, not before, and links the trigger with aria-describedby', () => {
    setup()
    const btn = screen.getByRole('button')
    fireEvent.mouseEnter(btn)
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => {
      vi.advanceTimersByTime(60)
    })
    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent('Repeats')
    expect(tip).toHaveTextContent('This meeting is part of a series.')
    expect(screen.getByTestId('ic')).toBeInTheDocument()
    expect(btn.getAttribute('aria-describedby')).toBe(tip.id)
    expect(document.body.contains(tip) && !tip.closest('button')).toBe(true)
  })

  it('opens immediately on keyboard focus and closes on blur', () => {
    setup()
    const btn = screen.getByRole('button')
    fireEvent.focus(btn)
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    fireEvent.blur(btn)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(btn).not.toHaveAttribute('aria-describedby')
  })

  it('closes on mouse leave, on Esc, and cancels a pending hover', () => {
    setup()
    const btn = screen.getByRole('button')
    fireEvent.mouseEnter(btn)
    fireEvent.mouseLeave(btn)
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(screen.queryByRole('tooltip')).toBeNull()

    fireEvent.focus(btn)
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('keeps the trigger own handlers and stays inside the viewport', () => {
    const onFocus = vi.fn()
    render(
      <Tooltip title="T">
        <button onFocus={onFocus}>x</button>
      </Tooltip>
    )
    const btn = screen.getByRole('button')
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 120,
      left: 2,
      right: 22,
      width: 20,
      height: 20,
      x: 2,
      y: 100,
      toJSON: () => ({})
    })
    fireEvent.focus(btn)
    expect(onFocus).toHaveBeenCalled()
    const tip = screen.getByRole('tooltip')
    expect(parseFloat(tip.style.left)).toBeGreaterThanOrEqual(8)
    expect(tip.style.visibility).toBe('visible')
  })
})
