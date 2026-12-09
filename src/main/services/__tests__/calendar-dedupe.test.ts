import { describe, expect, it } from 'vitest'
import {
  dedupeCalendarEvents,
  getCalendarAccountIdentity,
  isSameCalendarAccount
} from '../calendar-dedupe'
import type { CalendarAccount, CalendarEvent } from '../../../shared/types'

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'google_evt-1',
    externalId: 'evt-1',
    accountId: 'acct-1',
    provider: 'google',
    recurringEventId: null,
    title: 'Standup',
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_180_000,
    attendees: [],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: 100,
    ...overrides
  }
}

function makeAccount(overrides: Partial<CalendarAccount> = {}): CalendarAccount {
  return {
    id: 'acct-1',
    provider: 'google',
    email: 'person@example.com',
    connectedAt: 100,
    ...overrides
  }
}

describe('dedupeCalendarEvents', () => {
  it('collapses identical provider events from duplicate accounts', () => {
    const events = dedupeCalendarEvents([
      makeEvent({ accountId: 'acct-1', id: 'google_evt-1', syncedAt: 100 }),
      makeEvent({ accountId: 'acct-2', id: 'google_evt-1', syncedAt: 200 })
    ])

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      accountId: 'acct-2',
      externalId: 'evt-1'
    })
  })

  it('keeps the copy that says the user attends, whatever the account order', () => {
    const accepted = makeEvent({ accountId: 'work', selfResponse: 'accepted', syncedAt: 100 })
    const declined = makeEvent({ accountId: 'home', selfResponse: 'declined', syncedAt: 200 })
    for (const order of [
      [accepted, declined],
      [declined, accepted]
    ]) {
      const events = dedupeCalendarEvents(order)
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ accountId: 'work', selfResponse: 'accepted' })
    }
  })

  it('ranks attendance organizer, accepted, tentative, needs-action, unknown, not-invited, declined', () => {
    const ranked: Partial<CalendarEvent>[] = [
      { selfResponse: 'needs-action', isOrganizer: true },
      { selfResponse: 'accepted' },
      { selfResponse: 'tentative' },
      { selfResponse: 'needs-action' },
      { selfResponse: 'unknown' },
      { selfResponse: 'not-invited' },
      { selfResponse: 'declined' }
    ]
    ranked.forEach((better, index) => {
      for (const worse of ranked.slice(index + 1)) {
        for (const flip of [false, true]) {
          const a = makeEvent({ accountId: 'better', ...better, syncedAt: flip ? 100 : 200 })
          const b = makeEvent({ accountId: 'worse', ...worse, syncedAt: flip ? 200 : 100 })
          const events = dedupeCalendarEvents(flip ? [b, a] : [a, b])
          expect(events[0].accountId).toBe('better')
        }
      }
    })
    // A copy that says nothing counts as unknown.
    const [event] = dedupeCalendarEvents([
      makeEvent({ accountId: 'silent', syncedAt: 200 }),
      makeEvent({ accountId: 'declined', selfResponse: 'declined', syncedAt: 300 })
    ])
    expect(event.accountId).toBe('silent')
  })

  it('keeps the auto-record choice of either copy', () => {
    const attended = makeEvent({ accountId: 'attended', selfResponse: 'accepted' })
    const chosen = makeEvent({ accountId: 'chosen', selfResponse: 'declined', autoRecord: 'once' })
    for (const order of [
      [attended, chosen],
      [chosen, attended]
    ]) {
      const [event] = dedupeCalendarEvents(order)
      expect(event).toMatchObject({
        accountId: 'attended',
        selfResponse: 'accepted',
        autoRecord: 'once'
      })
    }
  })

  it('carries the meeting link over when the stronger copy has none', () => {
    const link = 'https://zoom.us/j/123'
    const accepted = makeEvent({ accountId: 'work', selfResponse: 'accepted', meetingUrl: null })
    const weaker = makeEvent({
      accountId: 'home',
      selfResponse: 'not-invited',
      meetingUrl: link,
      attendees: ['a@example.com'],
      syncedAt: 500
    })
    for (const order of [
      [accepted, weaker],
      [weaker, accepted]
    ]) {
      const events = dedupeCalendarEvents(order)
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        accountId: 'work',
        selfResponse: 'accepted',
        meetingUrl: link
      })
    }
    // A winner with its own link keeps it.
    const own = makeEvent({
      accountId: 'own',
      selfResponse: 'accepted',
      meetingUrl: 'https://own.example/x'
    })
    const [kept] = dedupeCalendarEvents([own, weaker])
    expect(kept.meetingUrl).toBe('https://own.example/x')
  })

  it('keeps the richer duplicate event payload when one has more meeting data', () => {
    const events = dedupeCalendarEvents([
      makeEvent({ accountId: 'acct-1', meetingUrl: null, attendees: [], syncedAt: 100 }),
      makeEvent({
        accountId: 'acct-2',
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        attendees: ['a@example.com'],
        syncedAt: 90
      })
    ])

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      accountId: 'acct-2',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      attendees: ['a@example.com']
    })
  })

  it('does not collapse separate recurring instances', () => {
    const events = dedupeCalendarEvents([
      makeEvent({ externalId: 'evt-1', startTime: 1_700_000_000_000 }),
      makeEvent({ externalId: 'evt-2', startTime: 1_700_086_400_000 })
    ])

    expect(events).toHaveLength(2)
  })
})

describe('isSameCalendarAccount', () => {
  it('matches accounts with the same provider and real email', () => {
    expect(
      isSameCalendarAccount(
        makeAccount({ id: 'acct-1', email: 'Person@Example.com' }),
        makeAccount({ id: 'acct-2', email: 'person@example.com' })
      )
    ).toBe(true)
  })

  it('does not merge placeholder unknown accounts', () => {
    expect(
      isSameCalendarAccount(
        makeAccount({ id: 'acct-1', email: 'unknown@gmail.com' }),
        makeAccount({ id: 'acct-2', email: 'unknown@gmail.com' })
      )
    ).toBe(false)
  })

  it('matches accounts with the same provider and refresh token when email is unknown', () => {
    expect(
      isSameCalendarAccount(
        makeAccount({ id: 'acct-1', email: 'unknown@gmail.com' }),
        makeAccount({ id: 'acct-2', email: 'unknown@gmail.com' }),
        { refresh_token: 'refresh-123' },
        { refresh_token: 'refresh-123' }
      )
    ).toBe(true)
  })
})

describe('getCalendarAccountIdentity', () => {
  it('prefers real email identity over token identity', () => {
    expect(
      getCalendarAccountIdentity(makeAccount({ provider: 'google', email: 'person@example.com' }), {
        refresh_token: 'refresh-123'
      })
    ).toBe('google:email:person@example.com')
  })

  it('gives macOS Calendar one identity for the whole Mac, with no email or tokens', () => {
    const account = makeAccount({ provider: 'macos-calendar', email: '' })

    expect(getCalendarAccountIdentity(account, null)).toBe('macos-calendar:local')
    expect(getCalendarAccountIdentity({ ...account, id: 'acct-2' }, undefined)).toBe(
      'macos-calendar:local'
    )
  })

  it('does not give the other tokenless source a shared identity', () => {
    expect(
      getCalendarAccountIdentity(makeAccount({ provider: 'local-outlook', email: '' }), null)
    ).toBeNull()
  })
})

describe('isSameCalendarAccount for macOS Calendar', () => {
  it('treats a second macOS Calendar account as the same one, so a reconnect replaces it', () => {
    const first = makeAccount({ id: 'a', provider: 'macos-calendar', email: '' })
    const second = makeAccount({ id: 'b', provider: 'macos-calendar', email: '' })

    expect(isSameCalendarAccount(first, second)).toBe(true)
  })

  it('never matches macOS Calendar with another provider', () => {
    const mac = makeAccount({ id: 'a', provider: 'macos-calendar', email: '' })
    const google = makeAccount({ id: 'b', provider: 'google', email: '' })

    expect(isSameCalendarAccount(mac, google)).toBe(false)
  })
})
