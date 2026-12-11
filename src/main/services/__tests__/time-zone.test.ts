import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { logAutodocEvent } = vi.hoisted(() => ({ logAutodocEvent: vi.fn() }))
vi.mock('../autodoc-log', () => ({ logAutodocEvent }))

import { applyRendererTimeZone } from '../time-zone'

describe('applyRendererTimeZone', () => {
  const originalTz = process.env.TZ

  beforeEach(() => {
    logAutodocEvent.mockClear()
  })
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })

  it.each([
    ['not a string', 42],
    ['empty', ''],
    ['unknown zone', 'Mars/Olympus_Mons'],
    ['overlong', 'A'.repeat(65)],
    ['missing', undefined]
  ])('rejects %s', (_name, value) => {
    process.env.TZ = 'UTC'
    expect(applyRendererTimeZone(value)).toBe(false)
    expect(process.env.TZ).toBe('UTC')
    expect(logAutodocEvent).not.toHaveBeenCalled()
  })

  it('sets TZ for a valid different zone and logs without the zone', () => {
    process.env.TZ = 'UTC'
    expect(applyRendererTimeZone('Pacific/Auckland')).toBe(true)
    expect(process.env.TZ).toBe('Pacific/Auckland')
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('Pacific/Auckland')
    expect(logAutodocEvent).toHaveBeenCalledTimes(1)
    const entry = logAutodocEvent.mock.calls[0][0]
    expect(entry.message).toBe('time zone changed')
    expect(entry.context).toEqual({ changed: true })
  })

  it('is a no-op for the zone already in use', () => {
    process.env.TZ = 'Pacific/Auckland'
    expect(applyRendererTimeZone('Pacific/Auckland')).toBe(false)
    expect(process.env.TZ).toBe('Pacific/Auckland')
    expect(logAutodocEvent.mock.calls[0][0].context).toEqual({ changed: false })
  })
})
