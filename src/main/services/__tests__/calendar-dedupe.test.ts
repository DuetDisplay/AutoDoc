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

function macEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  // Each calendar gives the same meeting its own eventIdentifier, which is what the ID is made of.
  const id = overrides.id ?? 'macos-calendar_mac-1'
  return makeEvent({
    accountId: 'mac-acct',
    provider: 'macos-calendar',
    iCalUid: 'uid-1@example.com',
    calendarId: 'cal-a',
    ...overrides,
    id,
    externalId: overrides.externalId ?? id.replace('macos-calendar_', '')
  })
}

describe('dedupeCalendarEvents across macOS Calendar and other sources', () => {
  describe('the same meeting in two macOS calendars (pass 2)', () => {
    it('collapses copies that share an iCal UID and start, keeping one and remembering the other', () => {
      const own = macEvent({ id: 'macos-calendar_own', externalId: 'own', calendarId: 'cal-a' })
      const delegate = macEvent({
        id: 'macos-calendar_delegate',
        externalId: 'delegate',
        calendarId: 'cal-b',
        recurringEventId: 'series-b'
      })

      const events = dedupeCalendarEvents([own, delegate])

      expect(events).toHaveLength(1)
      expect(events[0].mergedFrom).toHaveLength(1)
      const survivor = events[0].id
      const other = survivor === own.id ? delegate : own
      expect(events[0].mergedFrom).toEqual([
        {
          id: other.id,
          recurringEventId: other.recurringEventId,
          iCalUid: other.iCalUid
        }
      ])
    })

    it('keeps the copy that says the user attends, even when the other has more detail', () => {
      const attending = macEvent({
        id: 'macos-calendar_own',
        calendarId: 'cal-a',
        selfResponse: 'accepted'
      })
      const colleagues = macEvent({
        id: 'macos-calendar_shared',
        calendarId: 'cal-b',
        selfResponse: 'not-invited',
        meetingUrl: 'https://meet.example.com/abc',
        attendees: ['a@example.com']
      })

      for (const order of [
        [attending, colleagues],
        [colleagues, attending]
      ]) {
        const events = dedupeCalendarEvents(order)
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({
          id: 'macos-calendar_own',
          selfResponse: 'accepted',
          // The survivor still gets the link the removed copy had.
          meetingUrl: 'https://meet.example.com/abc'
        })
        expect(events[0].mergedFrom?.map((m) => m.id)).toEqual(['macos-calendar_shared'])
      }
    })

    it('keeps two different macOS meetings, and two occurrences of one series', () => {
      const events = dedupeCalendarEvents([
        macEvent({ id: 'macos-calendar_a', iCalUid: 'uid-a', calendarId: 'cal-a' }),
        macEvent({ id: 'macos-calendar_b', iCalUid: 'uid-b', calendarId: 'cal-b' }),
        macEvent({
          id: 'macos-calendar_a2',
          iCalUid: 'uid-a',
          calendarId: 'cal-a',
          startTime: 1_700_086_400_000,
          endTime: 1_700_086_580_000
        })
      ])

      expect(events.map((e) => e.id).sort()).toEqual([
        'macos-calendar_a',
        'macos-calendar_a2',
        'macos-calendar_b'
      ])
      expect(events.every((e) => e.mergedFrom === undefined)).toBe(true)
    })

    it('does not merge macOS events that have no iCal UID', () => {
      const events = dedupeCalendarEvents([
        macEvent({ id: 'macos-calendar_a', iCalUid: null, calendarId: 'cal-a' }),
        macEvent({ id: 'macos-calendar_b', iCalUid: null, calendarId: 'cal-b' })
      ])

      expect(events).toHaveLength(2)
    })

    it('compares UIDs without regard to case or spaces', () => {
      const events = dedupeCalendarEvents([
        macEvent({ id: 'macos-calendar_a', iCalUid: ' UID-1@Example.com ', calendarId: 'cal-a' }),
        macEvent({ id: 'macos-calendar_b', iCalUid: 'uid-1@example.com', calendarId: 'cal-b' })
      ])

      expect(events).toHaveLength(1)
    })
  })

  describe('a macOS copy of a meeting another source has (pass 3)', () => {
    it('drops the macOS copy when a Google event has the same iCal UID and start', () => {
      const google = makeEvent({ id: 'google_g1', externalId: 'g1', iCalUid: 'UID-1@example.com' })
      const mac = macEvent({ title: 'Renamed locally' })

      const events = dedupeCalendarEvents([mac, google])

      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ id: 'google_g1', provider: 'google' })
      expect(events[0].mergedFrom).toEqual([
        { id: mac.id, recurringEventId: null, iCalUid: mac.iCalUid }
      ])
    })

    it('drops it on matching start, end and title when the UIDs differ (Microsoft series)', () => {
      const microsoft = makeEvent({
        id: 'microsoft_occurrence-7',
        externalId: 'occurrence-7',
        provider: 'microsoft',
        iCalUid: 'per-occurrence-uid',
        title: ' Weekly Sync '
      })
      const mac = macEvent({ iCalUid: 'series-uid', title: 'weekly sync' })

      const events = dedupeCalendarEvents([microsoft, mac])

      expect(events).toHaveLength(1)
      expect(events[0].provider).toBe('microsoft')
    })

    it('matches an all-day macOS event with the same all-day Google event', () => {
      const day = Date.UTC(2026, 11, 8)
      const google = makeEvent({
        id: 'google_holiday',
        isAllDay: true,
        title: 'Team offsite',
        startTime: day,
        endTime: day + 86_400_000,
        iCalUid: null
      })
      const mac = macEvent({
        isAllDay: true,
        title: 'Team offsite',
        startTime: day,
        endTime: day + 86_400_000,
        iCalUid: null
      })

      expect(dedupeCalendarEvents([google, mac])).toHaveLength(1)
    })

    it('drops it for a Local Outlook event too', () => {
      const outlook = makeEvent({
        id: 'local-outlook_o1',
        provider: 'local-outlook',
        iCalUid: null
      })
      const mac = macEvent({ iCalUid: null })

      const events = dedupeCalendarEvents([mac, outlook])

      expect(events.map((e) => e.provider)).toEqual(['local-outlook'])
    })

    it('keeps a macOS meeting that no other source has', () => {
      const google = makeEvent({ iCalUid: 'other-uid', title: 'Different' })
      const mac = macEvent()

      expect(dedupeCalendarEvents([google, mac])).toHaveLength(2)
    })

    it('never drops a Google, Microsoft or Local Outlook event for a macOS copy', () => {
      const mac = macEvent({ selfResponse: 'unknown' })
      for (const provider of ['google', 'microsoft', 'local-outlook'] as const) {
        const other = makeEvent({
          id: `${provider}_x`,
          provider,
          iCalUid: 'uid-1@example.com',
          selfResponse: 'unknown'
        })
        const events = dedupeCalendarEvents([mac, other])
        expect(events.map((e) => e.provider)).toEqual([provider])
      }
    })

    it('does not merge a Google event with a Microsoft event', () => {
      const google = makeEvent({ id: 'google_x', provider: 'google', iCalUid: 'same-uid' })
      const microsoft = makeEvent({
        id: 'microsoft_x',
        externalId: 'x',
        provider: 'microsoft',
        iCalUid: 'same-uid'
      })

      expect(dedupeCalendarEvents([google, microsoft])).toHaveLength(2)
    })

    it('keeps the macOS copy when it says the user attends and the other source says declined', () => {
      const google = makeEvent({
        id: 'google_g1',
        iCalUid: 'uid-1@example.com',
        selfResponse: 'declined'
      })
      const mac = macEvent({ selfResponse: 'accepted' })

      const events = dedupeCalendarEvents([google, mac])

      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ id: mac.id, selfResponse: 'accepted' })
      expect(events[0].mergedFrom).toEqual([
        { id: 'google_g1', recurringEventId: null, iCalUid: 'uid-1@example.com' }
      ])
    })

    it('carries the meeting link over from the dropped copy', () => {
      const google = makeEvent({ id: 'google_g1', iCalUid: 'uid-1@example.com', meetingUrl: null })
      const mac = macEvent({ meetingUrl: 'https://zoom.example.com/j/1' })

      const events = dedupeCalendarEvents([google, mac])

      expect(events[0]).toMatchObject({
        id: 'google_g1',
        meetingUrl: 'https://zoom.example.com/j/1'
      })
    })

    it('carries an auto-record choice over from the dropped copy', () => {
      const google = makeEvent({ id: 'google_g1', iCalUid: 'uid-1@example.com', autoRecord: 'off' })
      const mac = macEvent({ autoRecord: 'series' })

      expect(dedupeCalendarEvents([google, mac])[0].autoRecord).toBe('series')
    })

    it('records the IDs of every copy it absorbed, including a macOS pair collapsed first', () => {
      const google = makeEvent({
        id: 'google_g1',
        iCalUid: 'uid-1@example.com',
        recurringEventId: 'google-series'
      })
      const macOwn = macEvent({
        id: 'macos-calendar_own',
        calendarId: 'cal-a',
        recurringEventId: 'mac-series',
        selfResponse: 'accepted'
      })
      const macShared = macEvent({
        id: 'macos-calendar_shared',
        calendarId: 'cal-b',
        recurringEventId: 'mac-series-shared',
        selfResponse: 'not-invited'
      })

      const events = dedupeCalendarEvents([macOwn, macShared, google])

      expect(events).toHaveLength(1)
      // The macOS copy that attends outranks Google's unknown answer and absorbs it.
      const merged = events[0].mergedFrom ?? []
      const ids = merged.map((m) => m.id).sort()
      const survivorId = events[0].id
      expect([survivorId, ...ids].sort()).toEqual(
        ['google_g1', 'macos-calendar_own', 'macos-calendar_shared'].sort()
      )
      expect(merged).toContainEqual({
        id: 'macos-calendar_shared',
        recurringEventId: 'mac-series-shared',
        iCalUid: 'uid-1@example.com'
      })
      // The Google loser's UID is carried too.
      expect(merged).toContainEqual({
        id: 'google_g1',
        recurringEventId: 'google-series',
        iCalUid: 'uid-1@example.com'
      })
    })

    it('keeps the events sorted by start time', () => {
      const early = makeEvent({
        id: 'google_early',
        iCalUid: 'e',
        startTime: 1_000,
        endTime: 2_000,
        title: 'Early'
      })
      const late = makeEvent({
        id: 'google_late',
        iCalUid: 'l',
        startTime: 9_000,
        endTime: 9_500,
        title: 'Late'
      })
      const mac = macEvent({ iCalUid: 'm', startTime: 5_000, endTime: 6_000, title: 'Middle' })

      expect(dedupeCalendarEvents([late, mac, early]).map((e) => e.title)).toEqual([
        'Early',
        'Middle',
        'Late'
      ])
    })
  })
})
