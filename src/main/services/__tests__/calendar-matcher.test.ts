import { describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '../../../shared/types'
import { matchCalendarEvent } from '../calendar-matcher'

vi.mock('../crypto', () => ({ isEncrypted: vi.fn(), decryptJSON: vi.fn() }))

function event(
  overrides: Partial<CalendarEvent> & Pick<CalendarEvent, 'id' | 'startTime' | 'endTime'>
): CalendarEvent {
  return {
    externalId: overrides.id,
    accountId: 'acct-1',
    provider: 'google',
    recurringEventId: null,
    title: overrides.id,
    attendees: [],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: 0,
    ...overrides
  }
}

describe('matchCalendarEvent', () => {
  const recordingStart = Date.parse('2026-06-15T14:00:00.000Z')

  it('prefers a timed meeting over an overlapping all-day event', () => {
    const allDay = event({
      id: 'ooo',
      title: 'Out of Office',
      startTime: Date.parse('2026-06-15T00:00:00.000Z'),
      endTime: Date.parse('2026-06-16T00:00:00.000Z'),
      isAllDay: true
    })
    const standup = event({
      id: 'standup',
      title: 'Standup',
      startTime: Date.parse('2026-06-15T13:55:00.000Z'),
      endTime: Date.parse('2026-06-15T14:30:00.000Z')
    })

    expect(matchCalendarEvent([allDay, standup], recordingStart)?.id).toBe('standup')
  })

  it('still prefers a timed event when the all-day start is equally close', () => {
    const start = Date.parse('2026-06-15T00:00:00.000Z')
    const allDay = event({
      id: 'birthday',
      title: 'Birthday',
      startTime: start,
      endTime: Date.parse('2026-06-16T00:00:00.000Z'),
      isAllDay: true
    })
    const earlyCall = event({
      id: 'early-call',
      title: 'Early call',
      startTime: start,
      endTime: Date.parse('2026-06-15T01:00:00.000Z')
    })

    expect(matchCalendarEvent([allDay, earlyCall], start + 30 * 60_000)?.id).toBe('early-call')
  })

  it('ignores all-day blocks even when no timed meeting overlaps', () => {
    const allDay = event({
      id: 'home',
      title: 'Home',
      startTime: Date.parse('2026-06-15T00:00:00.000Z'),
      endTime: Date.parse('2026-06-16T00:00:00.000Z'),
      isAllDay: true
    })

    expect(matchCalendarEvent([allDay], recordingStart)).toBeNull()
  })
})

describe('matchCalendarEvent with a saved choice', () => {
  const recordingStart = Date.parse('2026-06-15T14:00:00.000Z')
  const near = (id: string, extra: Partial<CalendarEvent> = {}): CalendarEvent =>
    event({
      id,
      startTime: recordingStart - 60_000,
      endTime: recordingStart + 30 * 60_000,
      ...extra
    })

  it('returns the saved event by id, not the closest start', () => {
    const closest = near('closest')
    const saved = near('saved', {
      startTime: recordingStart + 9 * 60_000,
      endTime: recordingStart + 60 * 60_000
    })
    expect(matchCalendarEvent([closest, saved], recordingStart)?.id).toBe('closest')
    expect(matchCalendarEvent([closest, saved], recordingStart, 'saved')?.id).toBe('saved')
  })

  it('never names a recording saved with no event', () => {
    expect(matchCalendarEvent([near('a')], recordingStart, null)).toBeNull()
  })

  it('returns null, not a guess, when the saved id is missing', () => {
    expect(matchCalendarEvent([near('other')], recordingStart, 'gone')).toBeNull()
  })

  it('skips declined and cancelled meetings when it falls back to the closest start', () => {
    const declined = near('declined', { selfResponse: 'declined' })
    const cancelled = near('cancelled', { isCancelled: true })
    const attended = near('attended', { startTime: recordingStart - 5 * 60_000 })
    expect(matchCalendarEvent([declined, cancelled, attended], recordingStart)?.id).toBe('attended')
    expect(matchCalendarEvent([declined, cancelled], recordingStart)).toBeNull()
  })

  it('still returns a saved event that was declined: the user chose it', () => {
    const declined = near('declined', { selfResponse: 'declined' })
    expect(matchCalendarEvent([declined], recordingStart, 'declined')?.id).toBe('declined')
  })
})
