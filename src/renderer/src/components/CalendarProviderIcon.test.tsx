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
})
