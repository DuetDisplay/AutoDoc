import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Tooltip } from './Tooltip'

function setup(placement?: 'top' | 'bottom'): void {
  render(
    <Tooltip
      placement={placement}
      title="Repeats"
      body="This meeting is part of a series."
      icon={<i data-testid="ic" />}
    >
      <button aria-label="Repeats">r</button>
    </Tooltip>
  )
}

// fireEvent.focus does not move real focus, so treat every focus as keyboard focus unless a test says otherwise.
function allowFocusVisible(): void {
  const original = Element.prototype.matches
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, sel: string) {
    return sel === ':focus-visible' ? true : original.call(this, sel)
  })
}

describe('Tooltip', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    allowFocusVisible()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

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

  it('merges the child aria-describedby while open and restores it when closed', () => {
    render(
      <Tooltip title="T">
        <button aria-describedby="own">x</button>
      </Tooltip>
    )
    const btn = screen.getByRole('button')
    expect(btn).toHaveAttribute('aria-describedby', 'own')
    fireEvent.focus(btn)
    const tip = screen.getByRole('tooltip')
    expect(btn.getAttribute('aria-describedby')).toBe(`own ${tip.id}`)
    fireEvent.blur(btn)
    expect(btn).toHaveAttribute('aria-describedby', 'own')
  })

  it('opens on focus only for :focus-visible targets', () => {
    setup()
    const btn = screen.getByRole('button')
    const spy = vi.spyOn(btn, 'matches').mockReturnValue(false)
    fireEvent.focus(btn)
    expect(screen.queryByRole('tooltip')).toBeNull()
    spy.mockReturnValue(true)
    fireEvent.focus(btn)
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
  })

  it('closes on scroll and on resize', () => {
    setup()
    const btn = screen.getByRole('button')
    fireEvent.focus(btn)
    fireEvent.scroll(document.body)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.focus(btn)
    fireEvent(window, new Event('resize'))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('stops Esc from reaching ancestors when it closes a tip', () => {
    const outer = vi.fn()
    render(
      <div onKeyDown={outer}>
        <Tooltip title="T">
          <button>x</button>
        </Tooltip>
      </div>
    )
    const doc = vi.fn()
    document.addEventListener('keydown', doc)
    fireEvent.focus(screen.getByRole('button'))
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(outer).not.toHaveBeenCalled()
    expect(doc).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Escape' })
    expect(doc).toHaveBeenCalled()
    document.removeEventListener('keydown', doc)
  })
})

describe('Tooltip placement', () => {
  const rect = (o: Partial<DOMRect>): DOMRect =>
    ({ x: 0, y: 0, toJSON: () => ({}), ...o }) as DOMRect

  function place(
    triggerRect: DOMRect,
    placement?: 'top' | 'bottom'
  ): { tip: HTMLElement; arrow: HTMLElement } {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(triggerRect)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(50)
    setup(placement)
    fireEvent.focus(screen.getByRole('button'))
    return { tip: screen.getByRole('tooltip'), arrow: screen.getByTestId('tooltip-arrow') }
  }

  beforeEach(() => allowFocusVisible())
  afterEach(() => vi.restoreAllMocks())

  it('flips below when there is no room above', () => {
    const { tip, arrow } = place(
      rect({ top: 10, bottom: 30, left: 400, right: 420, width: 20, height: 20 })
    )
    expect(parseFloat(tip.style.top)).toBe(38)
    expect(arrow.className).toContain('border-t')
  })

  it('goes above when there is room, centred on the trigger', () => {
    const { tip, arrow } = place(
      rect({ top: 300, bottom: 320, left: 400, right: 420, width: 20, height: 20 })
    )
    expect(parseFloat(tip.style.top)).toBe(300 - 8 - 50)
    expect(parseFloat(tip.style.left)).toBe(310)
    expect(arrow.className).toContain('border-b')
  })

  it('placement bottom opens below the trigger even with room above', () => {
    const { tip, arrow } = place(
      rect({ top: 300, bottom: 320, left: 400, right: 420, width: 20, height: 20 }),
      'bottom'
    )
    expect(parseFloat(tip.style.top)).toBe(328)
    expect(arrow.className).toContain('border-t')
  })

  it('placement bottom flips above when there is no room below', () => {
    const vh = window.innerHeight
    const { tip } = place(
      rect({ top: vh - 40, bottom: vh - 20, left: 400, right: 420, width: 20, height: 20 }),
      'bottom'
    )
    expect(parseFloat(tip.style.top)).toBe(vh - 40 - 8 - 50)
  })

  it('clamps at the right edge and keeps the arrow on the trigger', () => {
    const vw = window.innerWidth
    const { tip, arrow } = place(
      rect({ top: 300, bottom: 320, left: vw - 20, right: vw, width: 20, height: 20 })
    )
    expect(parseFloat(tip.style.left)).toBe(vw - 200 - 8)
    const centre = vw - 10
    expect(parseFloat(arrow.style.left)).toBe(Math.min(centre - (vw - 208), 188) - 5)
  })
})
