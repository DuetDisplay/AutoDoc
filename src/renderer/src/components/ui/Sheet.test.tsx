import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState, type ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { Sheet } from './Sheet'

function Harness({ onClose = vi.fn() }: { onClose?: () => void }): ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button onClick={() => setOpen(true)}>Open</button>
      <Sheet
        open={open}
        onClose={() => {
          onClose()
          setOpen(false)
        }}
        title="Calendars"
        subtitle={<span>me@example.com</span>}
        action={<button>Done</button>}
      >
        <input aria-label="Search" />
        <button>Last</button>
      </Sheet>
    </div>
  )
}

describe('Sheet', () => {
  it('puts the action below the body, at the bottom of the card', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    const body = screen.getByRole('button', { name: 'Last' })
    const done = screen.getByRole('button', { name: 'Done' })
    expect(body.compareDocumentPosition(done) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByTestId('sheet-actions')).toContainElement(done)
  })

  it('renders nothing when closed', () => {
    render(
      <Sheet open={false} onClose={vi.fn()} title="T">
        body
      </Sheet>
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is a labelled modal dialog with title, subtitle, action and body', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Open' }))
    const dialog = screen.getByRole('dialog', { name: 'Calendars' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveTextContent('me@example.com')
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
  })

  it('moves focus in, traps Tab in both directions, and returns focus on Esc', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    const opener = screen.getByRole('button', { name: 'Open' })
    await user.click(opener)
    // Focus starts on the body; Done comes last, as it sits at the bottom.
    expect(screen.getByRole('textbox', { name: 'Search' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Last' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Done' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('textbox', { name: 'Search' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'Done' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
  })

  it('closes on backdrop click but not on clicks inside the card', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: 'Open' }))
    await user.click(screen.getByRole('dialog'))
    expect(onClose).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('sheet-backdrop'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('pulls focus back into the dialog when it escapes', async () => {
    const user = userEvent.setup()
    render(
      <>
        <button>Outside</button>
        <Harness />
      </>
    )
    await user.click(screen.getByRole('button', { name: 'Open' }))
    act(() => screen.getByRole('button', { name: 'Outside' }).focus())
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)
  })

  it('handles Tab and Esc when focus is on the body', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: 'Open' }))
    act(() => (document.activeElement as HTMLElement).blur())
    expect(document.body).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)
    act(() => (document.activeElement as HTMLElement).blur())
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('ignores Esc while an IME is composing', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: 'Open' }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search' }), {
      key: 'Escape',
      isComposing: true
    })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('returns focus to returnFocusRef when the opener is gone', async () => {
    const user = userEvent.setup()
    function Gone(): ReactElement {
      const [open, setOpen] = useState(false)
      const [showOpener, setShowOpener] = useState(true)
      const ref = useRef<HTMLButtonElement>(null)
      return (
        <div>
          {showOpener ? <button onClick={() => setOpen(true)}>Open</button> : null}
          <button ref={ref}>Fallback</button>
          <Sheet
            open={open}
            onClose={() => setOpen(false)}
            title="T"
            action={
              <button
                onClick={() => {
                  setShowOpener(false)
                  setOpen(false)
                }}
              >
                Done
              </button>
            }
            returnFocusRef={ref}
          >
            x
          </Sheet>
        </div>
      )
    }
    render(<Gone />)
    await user.click(screen.getByRole('button', { name: 'Open' }))
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.getByRole('button', { name: 'Fallback' })).toHaveFocus()
  })
})
