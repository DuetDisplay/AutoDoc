import { describe, expect, it } from 'vitest'
import { linkAgreement, meetingAppFromUrl } from '../meeting-app'

describe('meetingAppFromUrl', () => {
  it.each([
    ['https://zoom.us/j/123', 'zoom'],
    ['https://us02web.zoom.us/j/123?pwd=abc', 'zoom'],
    ['https://example.zoomgov.com/j/9', 'zoom'],
    ['https://teams.microsoft.com/l/meetup-join/19%3ameeting', 'teams'],
    ['https://teams.live.com/meet/9', 'teams'],
    ['https://meet.google.com/abc-defg-hij', 'google_meet'],
    ['https://acme.webex.com/meet/jane', 'webex'],
    ['https://app.slack.com/huddle/T1/C1', 'slack'],
    ['HTTPS://MEET.GOOGLE.COM/ABC', 'google_meet'],
    ['  https://zoom.us/j/1  ', 'zoom'],
    ['zoom.us/j/123', 'zoom']
  ])('names %s as %s', (url, app) => {
    expect(meetingAppFromUrl(url)).toBe(app)
  })

  it.each([
    null,
    undefined,
    '',
    '   ',
    'https://example.com/join',
    // Only the host counts: another app's name in the path or query names nothing.
    'https://example.com/redirect?to=https://zoom.us/j/1',
    'https://example.com/zoom.us',
    // Whole labels only.
    'https://notzoom.us/j/1',
    'https://zoom.us.evil.example/j/1',
    'https://teams.microsoft.com.example.org/x'
  ])('names nothing for %s', (url) => {
    expect(meetingAppFromUrl(url)).toBeNull()
  })
})

describe('linkAgreement', () => {
  const zoom = { meetingUrl: 'https://zoom.us/j/1' }
  const teams = { meetingUrl: 'https://teams.microsoft.com/l/meetup-join/x' }

  it('matches when the link opens the app the call runs in', () => {
    expect(linkAgreement(zoom, 'zoom')).toBe('match')
    expect(linkAgreement({ meetingUrl: 'https://meet.google.com/a' }, 'google_meet')).toBe('match')
  })

  it('conflicts when the link opens a different known app', () => {
    expect(linkAgreement(teams, 'zoom')).toBe('conflict')
    expect(linkAgreement(zoom, 'facetime')).toBe('conflict')
  })

  it('is neutral with no link', () => {
    expect(linkAgreement({ meetingUrl: null }, 'zoom')).toBe('none')
  })

  it('is neutral when a native app runs a call and the link is not one we recognise', () => {
    expect(linkAgreement({ meetingUrl: 'https://go.example.com/join/42' }, 'zoom')).toBe('none')
    expect(linkAgreement({ meetingUrl: 'https://example.com/zoom.us/j/1' }, 'teams')).toBe('none')
  })

  it('is neutral when no app is known', () => {
    expect(linkAgreement(zoom, null)).toBe('none')
    expect(linkAgreement(zoom, undefined)).toBe('none')
  })
})
