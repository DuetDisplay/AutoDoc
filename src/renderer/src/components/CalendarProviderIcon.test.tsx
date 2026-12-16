import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { CalendarProviderType } from '../../../shared/types'
import { CalendarProviderIcon } from './CalendarProviderIcon'

describe('CalendarProviderIcon', () => {
  it.each<CalendarProviderType>(['google', 'microsoft', 'local-outlook', 'macos-calendar'])(
    'hides the %s mark from assistive technology and keyboard focus',
    (provider) => {
      const { container } = render(<CalendarProviderIcon provider={provider} />)

      const svg = container.querySelector('svg')
      expect(svg).not.toBeNull()
      expect(svg).toHaveAttribute('aria-hidden', 'true')
      expect(svg).toHaveAttribute('focusable', 'false')
    }
  )

  it('draws the macOS date tile with today\u2019s day of the month', () => {
    const { getByTestId } = render(<CalendarProviderIcon provider="macos-calendar" />)
    expect(getByTestId('macos-calendar-icon')).toBeInTheDocument()
    expect(getByTestId('macos-calendar-icon-day')).toHaveTextContent(String(new Date().getDate()))
  })
})
