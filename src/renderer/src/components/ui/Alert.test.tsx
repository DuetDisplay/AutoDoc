import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Alert, InfoIcon, LockIcon, SyncIcon, WarnIcon } from './Alert'

describe('Alert', () => {
  it('renders title, body and action with role alert by default', () => {
    render(<Alert tone="warn" title="Problem" body="Details" action={<button>Fix</button>} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Problem')
    expect(alert).toHaveTextContent('Details')
    expect(screen.getByRole('button', { name: 'Fix' })).toBeInTheDocument()
  })

  it('supports role status and omits the body and action when absent', () => {
    render(<Alert tone="info" role="status" title="Note" />)
    const status = screen.getByRole('status')
    expect(status.querySelectorAll('p')).toHaveLength(1)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('leaves the role off when null', () => {
    render(<Alert tone="info" role={null} title="Quiet" />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('Quiet')).toBeInTheDocument()
  })

  it('tints the tile by tone and lets a long title wrap', () => {
    const { rerender } = render(<Alert tone="warn" title="A very long title" />)
    expect(screen.getByText('A very long title')).not.toHaveClass('truncate')
    expect(screen.getByRole('alert').firstElementChild).toHaveClass('bg-clay-light')
    rerender(<Alert tone="info" title="A very long title" />)
    expect(screen.getByRole('alert').firstElementChild).toHaveClass('bg-mist-light')
  })

  it('wraps the action under narrow text', () => {
    render(<Alert tone="warn" title="T" action={<button>Go</button>} />)
    expect(screen.getByRole('alert')).toHaveClass('flex-wrap')
  })

  it('accepts a custom icon and className', () => {
    render(<Alert tone="warn" icon={<span data-testid="custom" />} title="T" className="mt-2" />)
    expect(screen.getByTestId('custom')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveClass('mt-2')
  })

  it('exports decorative icons', () => {
    const { container } = render(
      <>
        <WarnIcon />
        <InfoIcon />
        <LockIcon />
        <SyncIcon />
      </>
    )
    const svgs = container.querySelectorAll('svg')
    expect(svgs).toHaveLength(4)
    svgs.forEach((svg) => expect(svg).toHaveAttribute('aria-hidden', 'true'))
  })
})
