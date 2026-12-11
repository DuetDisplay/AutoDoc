import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '../../../shared/types'

const saved = vi.hoisted(() => new Map<string, unknown>())

vi.mock('electron-store', () => ({
  default: class {
    get(key: string, fallback: unknown) {
      return saved.get(key) ?? fallback
    }
    set(key: string, value: unknown) {
      saved.set(key, value)
    }
  }
}))

import {
  getAutoRecordMode,
  getEventAutoRecordMode,
  learnAutoRecordSeries,
  normalizeICalUid,
  setAutoRecord,
  setEventAutoRecord
} from '../auto-record-store'

type Ev = Pick<CalendarEvent, 'id' | 'recurringEventId' | 'iCalUid' | 'mergedFrom'>

const mac = (n: number, extra: Partial<Ev> = {}): Ev => ({
  id: `macos-calendar_m${n}`,
  recurringEventId: 'mac-series',
  iCalUid: 'U-1@example.test',
  ...extra
})
const google = (n: number, extra: Partial<Ev> = {}): Ev => ({
  id: `google_g${n}`,
  recurringEventId: 'google-series',
  iCalUid: 'u-1@example.test',
  ...extra
})

describe('auto-record store', () => {
  beforeEach(() => saved.clear())

  it('normalizes UIDs by trimming and lowercasing, and ignores empty ones', () => {
    expect(normalizeICalUid('  AbC@X ')).toBe('abc@x')
    expect(normalizeICalUid('   ')).toBeNull()
    expect(normalizeICalUid(undefined)).toBeNull()
  })

  it('loads data saved before UID keys existed', () => {
    saved.set('auto_record_once', ['google_a'])
    saved.set('auto_record_series', ['old-series'])

    expect(getEventAutoRecordMode({ id: 'google_a', recurringEventId: null })).toBe('once')
    expect(getEventAutoRecordMode({ id: 'x', recurringEventId: 'old-series' })).toBe('series')
    expect(getEventAutoRecordMode({ id: 'y', recurringEventId: 'other', iCalUid: 'u' })).toBe('off')
    learnAutoRecordSeries([{ id: 'x', recurringEventId: 'old-series', iCalUid: 'u' }])
    expect(getEventAutoRecordMode({ id: 'z', recurringEventId: 'zz', iCalUid: 'U' })).toBe('series')
    expect(getAutoRecordMode('x', 'old-series')).toBe('series')
  })

  it('keeps the older per-key API working', () => {
    setAutoRecord('e1', 'r1', 'series')
    expect(getAutoRecordMode('e2', 'r1')).toBe('series')
    setAutoRecord('e1', 'r1', 'off')
    expect(getAutoRecordMode('e2', 'r1')).toBe('off')
  })

  it('spreads a series to every source through the UID once it is learned', () => {
    setEventAutoRecord(mac(1), 'series')

    // The Google occurrence has no twin and a different recurring ID: not known yet.
    expect(getEventAutoRecordMode(google(2))).toBe('series')
    expect(getEventAutoRecordMode(google(2, { iCalUid: 'other' }))).toBe('off')
    expect(getEventAutoRecordMode(google(2, { iCalUid: null }))).toBe('off')
    expect(getEventAutoRecordMode(google(2, { iCalUid: '  ' }))).toBe('off')
  })

  it('learns the series from a merged event so a later view without the twin resolves', () => {
    setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
    const survivor = google(1, {
      mergedFrom: [{ id: 'macos-calendar_m1', recurringEventId: 'mac-series' }]
    })
    // Before learning, only the survivor resolves.
    expect(getEventAutoRecordMode(survivor)).toBe('series')
    expect(getEventAutoRecordMode(google(3))).toBe('off')

    learnAutoRecordSeries([survivor, google(3)])

    expect(getEventAutoRecordMode(google(3))).toBe('series')
    expect(getEventAutoRecordMode(mac(9))).toBe('series')
  })

  it('does not learn a series from an unrelated or one-off event', () => {
    setAutoRecord('macos-calendar_m1', 'mac-series', 'series')

    learnAutoRecordSeries([
      google(1, { iCalUid: 'other' }),
      google(2, { recurringEventId: null, iCalUid: 'U-1@example.test' })
    ])

    expect(getEventAutoRecordMode(google(3, { iCalUid: 'other' }))).toBe('off')
    expect(
      getEventAutoRecordMode(google(3, { recurringEventId: null, iCalUid: 'u-1@example.test' }))
    ).toBe('off')
  })

  it('never spreads a once choice', () => {
    setEventAutoRecord(google(2), 'once')
    learnAutoRecordSeries([google(2), google(3)])

    expect(getEventAutoRecordMode(google(2))).toBe('once')
    expect(getEventAutoRecordMode(google(3))).toBe('off')
  })

  it('ends the series everywhere on off, including a key only the UID entry knows', () => {
    setEventAutoRecord(mac(1), 'series')
    learnAutoRecordSeries([
      google(1, { mergedFrom: [{ id: mac(1).id, recurringEventId: 'mac-series' }] })
    ])

    // A Google-only view: the mac key is not on any listed event.
    setEventAutoRecord(google(3), 'off', [google(2), google(3)])
    learnAutoRecordSeries([google(2), google(3)])

    expect(getEventAutoRecordMode(google(2))).toBe('off')
    expect(getEventAutoRecordMode(google(3))).toBe('off')
    expect(getAutoRecordMode('macos-calendar_m1', 'mac-series')).toBe('off')
    expect(getEventAutoRecordMode(mac(5))).toBe('off')
  })

  it('ends the series for listed events that share the UID but were never learned', () => {
    setAutoRecord('google_g1', 'google-series', 'series')
    const listed = [mac(1), google(2)]
    setAutoRecord('macos-calendar_m1', 'mac-series', 'series')

    setEventAutoRecord(google(2), 'off', listed)

    expect(getAutoRecordMode('macos-calendar_m1', 'mac-series')).toBe('off')
    expect(getAutoRecordMode('google_g1', 'google-series')).toBe('off')
  })

  it('leaves a series with another UID alone', () => {
    setEventAutoRecord(mac(1, { recurringEventId: 'other', iCalUid: 'other-uid' }), 'series')

    setEventAutoRecord(google(2), 'off', [google(2)])

    expect(getEventAutoRecordMode({ id: 'z', recurringEventId: 'zz', iCalUid: 'other-uid' })).toBe(
      'series'
    )
  })
})
