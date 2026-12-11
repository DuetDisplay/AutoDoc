import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '../../../shared/types'

const saved = vi.hoisted(() => new Map<string, unknown>())
const reads = vi.hoisted(() => ({ count: 0 }))

vi.mock('electron-store', () => ({
  default: class {
    get(key: string, fallback: unknown) {
      reads.count += 1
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
  getEventSeriesPick,
  getEventSeriesPickFrom,
  isSeriesEvent,
  readSeriesPicks,
  learnAutoRecordSeries,
  learnSeriesPicks,
  normalizeICalUid,
  setAutoRecord,
  setEventAutoRecord,
  setEventSeriesPick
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
      mergedFrom: [
        { id: 'macos-calendar_m1', recurringEventId: 'mac-series', iCalUid: 'U-1@example.test' }
      ]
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
  describe('off and once on an event that does not carry the series UID', () => {
    // A survivor from a source with no UID, holding the macOS copy it replaced.
    const survivor = (): Ev => ({
      id: 'microsoft_s1',
      recurringEventId: 'ms-series',
      iCalUid: null,
      mergedFrom: [{ id: 'macos-calendar_m1', recurringEventId: 'mac-series' }]
    })
    const learnMacSeries = (): void => {
      setEventAutoRecord(mac(1), 'series')
      learnAutoRecordSeries([mac(1), mac(2)])
    }

    it.each(['off', 'once'] as const)(
      'ends the series for macOS-only occurrences when %s is chosen on a UID-less survivor',
      (mode) => {
        learnMacSeries()
        expect(getEventAutoRecordMode(mac(2))).toBe('series')

        setEventAutoRecord(survivor(), mode, [survivor()])
        learnAutoRecordSeries([survivor(), mac(2)])

        expect(getEventAutoRecordMode(mac(2))).toBe('off')
        expect(getEventAutoRecordMode(mac(3))).toBe('off')
        expect(getEventAutoRecordMode(survivor())).toBe(mode)
      }
    )

    it('ends a series whose copies merged by time slot carry different UIDs', () => {
      const m2 = mac(2, { iCalUid: 'uid-m' })
      const g2 = google(2, { iCalUid: 'uid-g' })
      setEventAutoRecord(m2, 'series')
      learnAutoRecordSeries([m2])
      setEventAutoRecord(g2, 'series')
      // The Google survivor replaced the macOS copy of the same slot.
      const merged = { ...g2, mergedFrom: [{ id: m2.id, recurringEventId: 'mac-series' }] }
      learnAutoRecordSeries([merged])

      setEventAutoRecord(merged, 'off', [merged])

      expect(getEventAutoRecordMode(mac(5, { iCalUid: 'uid-m' }))).toBe('off')
      expect(getEventAutoRecordMode(google(5, { iCalUid: 'uid-g' }))).toBe('off')
    })

    it('ends the series when the event is not among the known events but its ID is in an entry', () => {
      learnMacSeries()

      setEventAutoRecord({ id: 'macos-calendar_gone', recurringEventId: 'mac-series' }, 'off')

      expect(getEventAutoRecordMode(mac(2))).toBe('off')
    })
  })
  describe('series linked by a time-slot merge', () => {
    it('does not file a removed copy of another series under the survivor UID', () => {
      setAutoRecord('macos-calendar_b9', 'series-b', 'series')
      const a1: Ev = {
        id: 'google_a1',
        recurringEventId: 'series-a',
        iCalUid: 'uid-a',
        mergedFrom: [{ id: 'macos-calendar_b9', recurringEventId: 'series-b', iCalUid: 'uid-b' }]
      }
      const a2: Ev = { id: 'google_a2', recurringEventId: 'series-a', iCalUid: 'uid-a' }

      learnAutoRecordSeries([a1, a2])

      expect(getEventAutoRecordMode(a1)).toBe('series') // the merged row keeps B's choice
      expect(getEventAutoRecordMode(a2)).toBe('off')
    })

    it('ignores a removed copy whose UID is unknown', () => {
      setAutoRecord('macos-calendar_b9', 'series-b', 'series')
      const a1: Ev = {
        id: 'google_a1',
        recurringEventId: 'series-a',
        iCalUid: 'uid-a',
        mergedFrom: [{ id: 'macos-calendar_b9', recurringEventId: 'series-b' }]
      }

      learnAutoRecordSeries([a1])

      expect(getEventAutoRecordMode({ id: 'x', recurringEventId: 'z', iCalUid: 'uid-a' })).toBe(
        'off'
      )
    })
  })

  it('ends the series on every listed event when Off is chosen on one with no UID and no copy', () => {
    const s1: Ev = {
      id: 'microsoft_s1',
      recurringEventId: 'ms-series',
      iCalUid: null,
      mergedFrom: [{ id: 'macos-calendar_m1', recurringEventId: 'mac-series' }]
    }
    const s2: Ev = { id: 'microsoft_s2', recurringEventId: 'ms-series', iCalUid: null }
    const m3 = mac(3)
    setEventAutoRecord(s1, 'series', [s1, s2, m3])
    learnAutoRecordSeries([s1, s2, m3])
    setAutoRecord('macos-calendar_m3', 'mac-series', 'series')

    setEventAutoRecord(s2, 'off', [s1, s2, m3])
    learnAutoRecordSeries([s1, s2, m3])

    expect([s1, s2, m3].map(getEventAutoRecordMode)).toEqual(['off', 'off', 'off'])
  })
})

describe('series picked automatically when meetings overlap', () => {
  beforeEach(() => saved.clear())

  it('starts with nothing chosen, and never for a meeting that does not repeat', () => {
    expect(getEventSeriesPick(google(1))).toBe('none')
    const oneOff = { id: 'google_x', recurringEventId: null, iCalUid: 'u-1@example.test' }
    setEventSeriesPick(oneOff, 'preferred')
    expect(getEventSeriesPick(oneOff)).toBe('none')
  })

  it('remembers "Always pick it" for every occurrence of the series', () => {
    setEventSeriesPick(google(1), 'preferred')
    expect(getEventSeriesPick(google(1))).toBe('preferred')
    expect(getEventSeriesPick(google(2))).toBe('preferred')
    expect(getEventSeriesPick({ id: 'other', recurringEventId: 'another-series' })).toBe('none')
  })

  it('remembers "Ask each time" as declined, apart from preferred', () => {
    setEventSeriesPick(google(1), 'declined')
    expect(getEventSeriesPick(google(2))).toBe('declined')
    // A series is in one list only: choosing again replaces the earlier choice.
    setEventSeriesPick(google(1), 'preferred')
    expect(getEventSeriesPick(google(2))).toBe('preferred')
    setEventSeriesPick(google(1), 'declined')
    expect(getEventSeriesPick(google(2))).toBe('declined')
  })

  it('forgets the choice on none, so the series can be offered again', () => {
    setEventSeriesPick(google(1), 'preferred')
    setEventSeriesPick(google(3), 'none')
    expect(getEventSeriesPick(google(1))).toBe('none')
    setEventSeriesPick(google(1), 'declined')
    setEventSeriesPick(google(1), 'none')
    expect(getEventSeriesPick(google(1))).toBe('none')
  })

  it('reads the store a fixed number of times for any number of events', () => {
    setEventSeriesPick(google(1), 'preferred')
    const events = Array.from({ length: 50 }, (_, i) => google(i + 2))
    reads.count = 0
    const picks = readSeriesPicks()
    const results = events.map((event) => getEventSeriesPickFrom(picks, event))
    expect(results.every((pick) => pick === 'preferred')).toBe(true)
    expect(reads.count).toBe(4)
    // With nothing saved the answer needs no scan of the lists at all.
    saved.clear()
    const empty = readSeriesPicks()
    expect(empty.empty).toBe(true)
    expect(getEventSeriesPickFrom(empty, google(1))).toBe('none')
  })

  it('has one rule for "belongs to a series", counting a recurring ID carried by a removed copy', () => {
    expect(isSeriesEvent({ id: 'a', recurringEventId: null })).toBe(false)
    expect(isSeriesEvent({ id: 'a', recurringEventId: 's' })).toBe(true)
    const merged = {
      id: 'a',
      recurringEventId: null,
      mergedFrom: [{ id: 'b', recurringEventId: 'mac-series' }]
    }
    expect(isSeriesEvent(merged)).toBe(true)
    setEventSeriesPick(merged, 'preferred')
    expect(getEventSeriesPick(merged)).toBe('preferred')
    setEventSeriesPick(merged, 'none')
    expect(getEventSeriesPick(merged)).toBe('none')
  })

  it('does not touch the auto-record choice, and is not changed by it', () => {
    setEventAutoRecord(google(1), 'series')
    expect(getEventSeriesPick(google(1))).toBe('none')
    setEventSeriesPick(google(1), 'preferred')
    setEventAutoRecord(google(1), 'off')
    expect(getEventSeriesPick(google(1))).toBe('preferred')
  })

  it('carries the choice across sources through the iCalendar UID', () => {
    // Chosen on a Google copy; the macOS copy of the same series has another recurring ID.
    setEventSeriesPick(google(1), 'preferred')
    expect(getEventSeriesPick(mac(1))).toBe('preferred')
    // A copy with no UID of its own and another recurring ID is not the series.
    expect(
      getEventSeriesPick({ id: 'macos-calendar_z', recurringEventId: 'mac-series', iCalUid: null })
    ).toBe('none')
    // Learning brings that source's own ID in, so it still resolves without the UID.
    learnSeriesPicks([mac(1)])
    expect(
      getEventSeriesPick({ id: 'macos-calendar_z', recurringEventId: 'mac-series', iCalUid: null })
    ).toBe('preferred')
  })

  it('saves under the removed copies of a merged event too', () => {
    setEventSeriesPick(
      google(1, { mergedFrom: [{ id: mac(1).id, recurringEventId: 'mac-series' }] }),
      'preferred'
    )
    expect(getEventSeriesPick({ id: 'macos-calendar_q', recurringEventId: 'mac-series' })).toBe(
      'preferred'
    )
  })

  it('ends the series everywhere on none, including a key only the UID entry knows', () => {
    setEventSeriesPick(google(1), 'preferred')
    learnSeriesPicks([mac(1)])
    // A Google-only view: the mac key is not on any listed event.
    setEventSeriesPick(google(3), 'none', [google(2), google(3)])
    expect(getEventSeriesPick(google(2))).toBe('none')
    expect(getEventSeriesPick(mac(1))).toBe('none')
    expect(getEventSeriesPick({ id: 'z', recurringEventId: 'mac-series' })).toBe('none')
  })

  it('loads data saved before these keys existed', () => {
    saved.set('auto_record_series', ['old-series'])
    expect(getEventSeriesPick({ id: 'x', recurringEventId: 'old-series' })).toBe('none')
    learnSeriesPicks([google(1)])
    expect(saved.has('series_pick_preferred')).toBe(false)
  })
})
