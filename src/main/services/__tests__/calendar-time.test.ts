import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../autodoc-log', () => ({ logAutodocEvent: vi.fn() }))

import { parseGoogleEventTime, zonedMidnightMs } from '../calendar-time'
import { applyRendererTimeZone, resetReportedTimeZoneForTests } from '../time-zone'

const iso = (ms: number) => new Date(ms).toISOString()

describe('zonedMidnightMs', () => {
  it('handles New York in summer and winter', () => {
    expect(iso(zonedMidnightMs(2026, 6, 15, 'America/New_York'))).toBe('2026-06-15T04:00:00.000Z')
    expect(iso(zonedMidnightMs(2026, 1, 15, 'America/New_York'))).toBe('2026-01-15T05:00:00.000Z')
  })

  it('handles Tokyo', () => {
    expect(iso(zonedMidnightMs(2026, 6, 15, 'Asia/Tokyo'))).toBe('2026-06-14T15:00:00.000Z')
  })

  it('uses the offset in force at midnight on DST transition days', () => {
    // Spring forward 2026-03-08 02:00: midnight is still EST (-5).
    expect(iso(zonedMidnightMs(2026, 3, 8, 'America/New_York'))).toBe('2026-03-08T05:00:00.000Z')
    expect(iso(zonedMidnightMs(2026, 3, 9, 'America/New_York'))).toBe('2026-03-09T04:00:00.000Z')
    // Fall back 2026-11-01 02:00: midnight is still EDT (-4).
    expect(iso(zonedMidnightMs(2026, 11, 1, 'America/New_York'))).toBe('2026-11-01T04:00:00.000Z')
    expect(iso(zonedMidnightMs(2026, 11, 2, 'America/New_York'))).toBe('2026-11-02T05:00:00.000Z')
  })

  it('finds the first instant of a day whose midnight is skipped', () => {
    expect(iso(zonedMidnightMs(2026, 9, 6, 'America/Santiago'))).toBe('2026-09-06T04:00:00.000Z')
    expect(iso(zonedMidnightMs(2026, 3, 8, 'America/Havana'))).toBe('2026-03-08T05:00:00.000Z')
    expect(iso(zonedMidnightMs(2026, 3, 29, 'Atlantic/Azores'))).toBe('2026-03-29T01:00:00.000Z')
  })

  it('handles half-hour and 45-minute offsets', () => {
    expect(iso(zonedMidnightMs(2026, 6, 15, 'Asia/Kolkata'))).toBe('2026-06-14T18:30:00.000Z')
    // Chatham is +12:45 in winter (June) and +13:45 in summer.
    expect(iso(zonedMidnightMs(2026, 6, 15, 'Pacific/Chatham'))).toBe('2026-06-14T11:15:00.000Z')
    expect(iso(zonedMidnightMs(2026, 1, 15, 'Pacific/Chatham'))).toBe('2026-01-14T10:15:00.000Z')
  })
})

describe('parseGoogleEventTime with a reported zone', () => {
  afterEach(() => resetReportedTimeZoneForTests())

  it('uses local midnight of this process when no zone was reported', () => {
    expect(parseGoogleEventTime({ date: '2026-06-15' })).toBe(new Date(2026, 5, 15).getTime())
  })

  it('places all-day starts and ends at midnight of the reported zone', () => {
    applyRendererTimeZone('Asia/Tokyo')
    expect(iso(parseGoogleEventTime({ date: '2026-06-15' }))).toBe('2026-06-14T15:00:00.000Z')
    expect(iso(parseGoogleEventTime({ date: '2026-06-16' }))).toBe('2026-06-15T15:00:00.000Z')
  })

  it('leaves timed events alone', () => {
    applyRendererTimeZone('Asia/Tokyo')
    expect(iso(parseGoogleEventTime({ dateTime: '2026-06-15T09:30:00-04:00' }))).toBe(
      '2026-06-15T13:30:00.000Z'
    )
  })
})
