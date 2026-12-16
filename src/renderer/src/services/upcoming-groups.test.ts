import { describe, expect, it } from 'vitest'
import { groupUpcomingEvents } from './upcoming-groups'
import { createCalendarEvent } from '../test/fixtures'

const labels = { today: 'Today', tomorrow: 'Tomorrow' }
const at = (d: number, h: number) => new Date(2026, 11, d, h, 0).getTime()

describe('groupUpcomingEvents', () => {
  const events = [
    createCalendarEvent({ id: 'a', title: 'A', startTime: at(8, 10) }),
    createCalendarEvent({ id: 'b', title: 'B', startTime: at(9, 10) }),
    createCalendarEvent({ id: 'c', title: 'C', startTime: at(12, 10) })
  ]

  it('labels today, tomorrow and later days', () => {
    const groups = groupUpcomingEvents(events, new Date(2026, 11, 8, 9, 0), labels, 'en-US')
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Tomorrow', 'Saturday, December 12'])
    expect(groups.map((g) => g.events.map((e) => e.id))).toEqual([['a'], ['b'], ['c']])
  })

  it('moves groups when now advances past midnight', () => {
    const groups = groupUpcomingEvents(events, new Date(2026, 11, 9, 0, 1), labels, 'en-US')
    expect(groups.map((g) => g.label)).toEqual([
      'Tuesday, December 8',
      'Today',
      'Saturday, December 12'
    ])
    expect(groups[1].events[0].id).toBe('b')
  })
})
