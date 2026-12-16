import { beforeEach, describe, expect, it, vi } from 'vitest'

const { logAutodocEvent } = vi.hoisted(() => ({ logAutodocEvent: vi.fn() }))
vi.mock('../autodoc-log', () => ({ logAutodocEvent }))

import {
  applyRendererTimeZone,
  getReportedTimeZone,
  resetReportedTimeZoneForTests
} from '../time-zone'

describe('applyRendererTimeZone', () => {
  const envTz = process.env.TZ

  beforeEach(() => {
    logAutodocEvent.mockClear()
    resetReportedTimeZoneForTests()
  })

  it.each([
    ['not a string', 42],
    ['empty', ''],
    ['unknown zone', 'Mars/Olympus_Mons'],
    ['overlong', 'A'.repeat(65)],
    ['missing', undefined]
  ])('rejects %s', (_name, value) => {
    expect(applyRendererTimeZone(value).accepted).toBe(false)
    expect(getReportedTimeZone()).toBeNull()
    expect(logAutodocEvent).not.toHaveBeenCalled()
  })

  it('stores a valid zone, logs without the zone, and never touches TZ', () => {
    expect(applyRendererTimeZone('Pacific/Auckland')).toEqual({
      accepted: true,
      changed: true,
      firstReport: true
    })
    expect(getReportedTimeZone()).toBe('Pacific/Auckland')
    expect(process.env.TZ).toBe(envTz)
    expect(logAutodocEvent).toHaveBeenCalledTimes(1)
    const entry = logAutodocEvent.mock.calls[0][0]
    expect(entry.message).toBe('time zone reported')
    expect(entry.context).toEqual({ changed: true, firstReport: true })
  })

  it('reports no change for the zone already stored', () => {
    applyRendererTimeZone('Pacific/Auckland')
    expect(applyRendererTimeZone('Pacific/Auckland')).toEqual({
      accepted: true,
      changed: false,
      firstReport: false
    })
    expect(logAutodocEvent.mock.calls[1][0].context).toEqual({ changed: false, firstReport: false })
    expect(applyRendererTimeZone('Asia/Tokyo')).toEqual({
      accepted: true,
      changed: true,
      firstReport: false
    })
    expect(getReportedTimeZone()).toBe('Asia/Tokyo')
    expect(process.env.TZ).toBe(envTz)
  })
})
