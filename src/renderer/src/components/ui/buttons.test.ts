import { describe, expect, it } from 'vitest'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './buttons'

describe('button class strings', () => {
  it('share the 32 px, 9 px radius, 12.5 px medium base', () => {
    for (const cls of [PRIMARY_BUTTON, SECONDARY_BUTTON]) {
      expect(cls).toContain('h-8')
      expect(cls).toContain('rounded-[9px]')
      expect(cls).toContain('text-[12.5px]')
      expect(cls).toContain('font-medium')
    }
  })

  it('uses theme tokens, never hard-coded colours', () => {
    expect(SECONDARY_BUTTON).toContain('bg-bg-accent')
    expect(SECONDARY_BUTTON).toContain('border-border')
    expect(SECONDARY_BUTTON).toContain('text-ink')
    expect(PRIMARY_BUTTON).toContain('bg-sage')
    expect(`${PRIMARY_BUTTON} ${SECONDARY_BUTTON}`).not.toMatch(/#[0-9a-f]{3,6}/i)
  })
})
