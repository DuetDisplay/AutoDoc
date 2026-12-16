import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Spinner } from './Spinner'

describe('Spinner', () => {
  it('is hidden from assistive technology and static under reduced motion', () => {
    const { getByTestId } = render(<Spinner />)
    const el = getByTestId('spinner')
    expect(el).toHaveAttribute('aria-hidden', 'true')
    expect(el.className).toContain('motion-reduce:animate-none')
    expect(el.className).toContain('border-current')
  })
})
