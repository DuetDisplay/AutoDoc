import { describe, expect, it } from 'vitest'
import { mapSettledWithConcurrency } from '../calendar-concurrency'
import { extractMeetingUrlFromBody, extractMeetingUrlFromLocation } from '../calendar-meeting-url'

describe('mapSettledWithConcurrency', () => {
  it('keeps input order and settles failures without stopping the rest', async () => {
    const results = await mapSettledWithConcurrency([30, 0, 10, 20], 2, async (delay, index) => {
      await new Promise((resolve) => setTimeout(resolve, delay))
      if (index === 1) throw new Error('boom')
      return index
    })

    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled'
    ])
    expect(results.map((result) => (result.status === 'fulfilled' ? result.value : null))).toEqual([
      0,
      null,
      2,
      3
    ])
  })

  it('never runs more than the limit at once', async () => {
    let inFlight = 0
    let peak = 0
    await mapSettledWithConcurrency(Array.from({ length: 9 }), 3, async () => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 2))
      inFlight--
    })
    expect(peak).toBe(3)
  })

  it('still runs every item when the limit is not a usable number', async () => {
    for (const limit of [Number.NaN, 0, 0.5]) {
      const results = await mapSettledWithConcurrency([1, 2], limit, async (value) => value)
      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled'])
    }
  })

  it('handles an empty list', async () => {
    await expect(mapSettledWithConcurrency([], 5, async () => 1)).resolves.toEqual([])
  })
})

describe('meeting link extraction', () => {
  it('stops a location link at a comma', () => {
    expect(extractMeetingUrlFromLocation('Room 4, https://zoom.us/j/123?pwd=abc, Floor 2')).toBe(
      'https://zoom.us/j/123?pwd=abc'
    )
  })

  it('stops a body link at HTML and quotes', () => {
    expect(
      extractMeetingUrlFromBody(
        '<a href="https://teams.microsoft.com/l/meetup-join/19%3a">Join</a>'
      )
    ).toBe('https://teams.microsoft.com/l/meetup-join/19%3a')
  })

  it('stops a body link at a closing angle bracket', () => {
    expect(
      extractMeetingUrlFromBody('Join the meeting now<https://zoom.us/j/123?pwd=abc>\nMeeting ID')
    ).toBe('https://zoom.us/j/123?pwd=abc')
  })

  it('ignores links that are not meetings, and empty input', () => {
    expect(extractMeetingUrlFromLocation('https://example.com/agenda')).toBeNull()
    expect(extractMeetingUrlFromBody(null)).toBeNull()
    expect(extractMeetingUrlFromLocation(undefined)).toBeNull()
  })

  it('finds Google Meet and Webex links', () => {
    expect(extractMeetingUrlFromBody('Join at https://meet.google.com/abc-defg-hij now')).toBe(
      'https://meet.google.com/abc-defg-hij'
    )
    expect(extractMeetingUrlFromLocation('https://acme.webex.com/meet/someone')).toBe(
      'https://acme.webex.com/meet/someone'
    )
  })
})
