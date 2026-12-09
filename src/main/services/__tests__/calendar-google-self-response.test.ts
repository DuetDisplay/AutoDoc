import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GoogleCalendarProvider } from '../calendar'

const { eventsList, credentials } = vi.hoisted(() => ({
  eventsList: vi.fn(),
  credentials: { current: {} as Record<string, unknown> }
}))

vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))

vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: class {
        credentials: Record<string, unknown> = {}
        on(): void {
          // no-op
        }
        setCredentials(creds: Record<string, unknown>): void {
          this.credentials = creds
        }
      }
    },
    calendar: () => ({
      events: { list: eventsList },
      calendarList: { get: vi.fn(), list: vi.fn() }
    })
  }
}))

vi.mock('../token-store', () => ({
  saveTokensForAccount: vi.fn(),
  loadTokensForAccount: vi.fn(() => credentials.current),
  clearTokensForAccount: vi.fn(),
  hasTokensForAccount: vi.fn(() => true)
}))

vi.mock('../autodoc-log', () => ({
  logAutodocFailure: vi.fn(),
  logAutodocEvent: vi.fn()
}))

const ME = 'me@example.com'
const COLLEAGUE = 'colleague@example.com'
const TEAM_CALENDAR = 'team@group.calendar.google.com'

function idTokenFor(email: string): string {
  const payload = Buffer.from(JSON.stringify({ email })).toString('base64url')
  return `header.${payload}.signature`
}

function setAccountEmail(email: string | null): void {
  credentials.current = {
    access_token: 'access',
    refresh_token: 'refresh',
    expiry_date: Date.now() + 60 * 60_000,
    ...(email === null ? {} : { id_token: idTokenFor(email) })
  }
}

function googleEvent(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    summary: `Meeting ${id}`,
    iCalUID: `${id}@google.com`,
    start: { dateTime: '2026-12-07T09:00:00Z' },
    end: { dateTime: '2026-12-07T10:00:00Z' },
    ...extra
  }
}

/** Each calendar answers with its items and the user's role on it. */
function calendars(map: Record<string, { items: unknown[]; accessRole?: string }>): void {
  eventsList.mockImplementation(({ calendarId }: { calendarId: string }) =>
    Promise.resolve({ data: map[calendarId] ?? { items: [] } })
  )
}

async function read(calendarIds?: string[]) {
  const provider = new GoogleCalendarProvider()
  return provider.fetchUpcomingEvents('acct', calendarIds ? { calendarIds } : undefined)
}

describe('Google events: what they say about the user', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setAccountEmail(ME)
  })

  describe('on the primary calendar, where the self flags are trusted', () => {
    it.each([
      ['accepted', 'accepted'],
      ['tentative', 'tentative'],
      ['needsAction', 'needs-action'],
      ['declined', 'declined']
    ])('maps the user’s own %s to %s', async (responseStatus, expected) => {
      calendars({
        primary: {
          accessRole: 'owner',
          items: [
            googleEvent('a', {
              organizer: { email: COLLEAGUE },
              attendees: [
                { email: COLLEAGUE, responseStatus: 'accepted' },
                // Another person's address on the user's own row would be a bug: only `self` counts.
                { email: ME, self: true, responseStatus }
              ]
            })
          ]
        }
      })
      const [event] = await read()
      expect(event.selfResponse).toBe(expected)
      expect(event.isOrganizer).toBe(false)
    })

    it('reads organizer.self as the user organizing, accepted even without an attendee row', async () => {
      calendars({
        primary: {
          items: [
            googleEvent('a', {
              organizer: { email: ME, self: true },
              attendees: [{ email: COLLEAGUE, responseStatus: 'needsAction' }]
            })
          ]
        }
      })
      const [event] = await read()
      expect(event).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
    })

    it('reads the organizer flag on the user\u2019s own attendee row', async () => {
      calendars({
        primary: {
          items: [
            googleEvent('a', {
              attendees: [
                { email: ME, self: true, organizer: true, responseStatus: 'needsAction' },
                { email: COLLEAGUE, responseStatus: 'accepted' }
              ]
            })
          ]
        }
      })
      const [event] = await read()
      expect(event).toMatchObject({ selfResponse: 'needs-action', isOrganizer: true })
    })

    it('reads an organizer attendee row with no answer as accepted', async () => {
      calendars({
        primary: {
          items: [
            googleEvent('a', {
              organizer: { email: ME, self: true },
              attendees: [{ email: ME, self: true, organizer: true }]
            })
          ]
        }
      })
      const [event] = await read()
      expect(event).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
    })

    it('reads an event with nobody invited as the user’s own', async () => {
      calendars({ primary: { items: [googleEvent('a')] } })
      const [event] = await read()
      expect(event).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
    })

    it('says nothing when others are invited and none of the rows is the user', async () => {
      calendars({
        primary: {
          items: [
            googleEvent('a', {
              organizer: { email: COLLEAGUE },
              attendees: [{ email: COLLEAGUE, responseStatus: 'accepted' }]
            })
          ]
        }
      })
      const [event] = await read()
      expect(event.selfResponse).toBe('unknown')
      expect(event.isOrganizer).toBeUndefined()
    })

    it('trusts the self flags even when the account email is unknown', async () => {
      setAccountEmail(null)
      calendars({
        primary: {
          items: [
            googleEvent('a', {
              attendees: [{ email: ME, self: true, responseStatus: 'declined' }]
            })
          ]
        }
      })
      const [event] = await read()
      expect(event.selfResponse).toBe('declined')
    })
  })

  describe('on a colleague’s ticked calendar, where self describes the colleague', () => {
    it('ignores the self flags and matches the account email, ignoring case', async () => {
      calendars({
        [TEAM_CALENDAR]: {
          accessRole: 'reader',
          items: [
            googleEvent('a', {
              organizer: { email: COLLEAGUE, self: true },
              attendees: [
                { email: COLLEAGUE, self: true, responseStatus: 'accepted' },
                { email: 'Me@Example.COM', responseStatus: 'tentative' }
              ]
            })
          ]
        }
      })
      const [event] = await read([TEAM_CALENDAR])
      expect(event).toMatchObject({ selfResponse: 'tentative', isOrganizer: false })
    })

    it('says the user was not invited when no attendee or organizer is the account', async () => {
      calendars({
        [TEAM_CALENDAR]: {
          accessRole: 'reader',
          items: [
            googleEvent('a', {
              organizer: { email: COLLEAGUE, self: true },
              attendees: [{ email: COLLEAGUE, self: true, responseStatus: 'accepted' }]
            }),
            // A colleague's own entry with nobody invited is not the user's either.
            googleEvent('b', { organizer: { email: COLLEAGUE, self: true } })
          ]
        }
      })
      const events = await read([TEAM_CALENDAR])
      expect(events.map((event) => event.selfResponse)).toEqual(['not-invited', 'not-invited'])
      expect(events.map((event) => event.isOrganizer)).toEqual([false, false])
    })

    it('reads an organizer email that is the account as the user organizing', async () => {
      calendars({
        [TEAM_CALENDAR]: {
          accessRole: 'writer',
          items: [googleEvent('a', { organizer: { email: 'ME@example.com' } })]
        }
      })
      const [event] = await read([TEAM_CALENDAR])
      expect(event).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
    })

    it.each([
      ['a placeholder', 'unknown@gmail.com'],
      ['a missing', null]
    ])('says nothing with %s account email', async (_label, email) => {
      setAccountEmail(email)
      calendars({
        [TEAM_CALENDAR]: {
          accessRole: 'reader',
          items: [
            googleEvent('a', {
              attendees: [{ email: COLLEAGUE, self: true, responseStatus: 'accepted' }]
            })
          ]
        }
      })
      const [event] = await read([TEAM_CALENDAR])
      expect(event.selfResponse).toBe('unknown')
      expect(event.isOrganizer).toBeUndefined()
    })
  })

  describe('on a secondary calendar the user owns', () => {
    it('trusts organizer.self when the user has owner access', async () => {
      calendars({
        [TEAM_CALENDAR]: {
          accessRole: 'owner',
          items: [
            googleEvent('a', {
              organizer: { email: TEAM_CALENDAR, self: true },
              attendees: [{ email: COLLEAGUE, responseStatus: 'accepted' }]
            })
          ]
        }
      })
      const [event] = await read([TEAM_CALENDAR])
      expect(event).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
    })

    it('does not trust organizer.self without owner access', async () => {
      calendars({
        [TEAM_CALENDAR]: {
          accessRole: 'writer',
          items: [
            googleEvent('a', {
              organizer: { email: TEAM_CALENDAR, self: true },
              attendees: [{ email: COLLEAGUE, responseStatus: 'accepted' }]
            })
          ]
        }
      })
      const [event] = await read([TEAM_CALENDAR])
      expect(event.selfResponse).toBe('not-invited')
    })

    it('reads an event with nobody invited as the user’s own', async () => {
      calendars({ [TEAM_CALENDAR]: { accessRole: 'owner', items: [googleEvent('a')] } })
      const [event] = await read([TEAM_CALENDAR])
      expect(event).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
    })

    it('says nothing when others are invited and the user is not among them', async () => {
      calendars({
        [TEAM_CALENDAR]: {
          accessRole: 'owner',
          items: [
            googleEvent('a', {
              organizer: { email: COLLEAGUE },
              attendees: [{ email: COLLEAGUE, responseStatus: 'accepted' }]
            })
          ]
        }
      })
      const [event] = await read([TEAM_CALENDAR])
      expect(event.selfResponse).toBe('unknown')
    })

    it('still finds the user by email among the attendees', async () => {
      calendars({
        [TEAM_CALENDAR]: {
          accessRole: 'owner',
          items: [
            googleEvent('a', {
              organizer: { email: COLLEAGUE },
              attendees: [{ email: ME, responseStatus: 'declined' }]
            })
          ]
        }
      })
      const [event] = await read([TEAM_CALENDAR])
      expect(event.selfResponse).toBe('declined')
    })
  })

  it('keeps the primary calendar’s copy of an event shared into a colleague’s calendar', async () => {
    calendars({
      primary: {
        accessRole: 'owner',
        items: [
          googleEvent('a', {
            attendees: [{ email: ME, self: true, responseStatus: 'accepted' }]
          })
        ]
      },
      [TEAM_CALENDAR]: {
        accessRole: 'reader',
        items: [
          googleEvent('a', {
            attendees: [{ email: COLLEAGUE, self: true, responseStatus: 'declined' }]
          })
        ]
      }
    })
    const events = await read(['primary', TEAM_CALENDAR])
    expect(events).toHaveLength(1)
    expect(events[0].selfResponse).toBe('accepted')
  })

  describe('blocks and cancelled events', () => {
    it.each(['focusTime', 'outOfOffice', 'workingLocation'])(
      'marks %s as a block',
      async (type) => {
        calendars({ primary: { items: [googleEvent('a', { eventType: type })] } })
        const [event] = await read()
        expect(event.isBlock).toBe(true)
      }
    )

    it('leaves ordinary events, birthdays and Gmail events unmarked', async () => {
      calendars({
        primary: {
          items: [
            googleEvent('a', { eventType: 'default' }),
            googleEvent('b', { eventType: 'fromGmail' }),
            googleEvent('c')
          ]
        }
      })
      const events = await read()
      expect(events.map((event) => event.isBlock)).toEqual([undefined, undefined, undefined])
    })

    it('marks a cancelled event and no other', async () => {
      calendars({
        primary: {
          items: [
            googleEvent('a', { status: 'cancelled' }),
            googleEvent('b', { status: 'confirmed' }),
            googleEvent('c', { status: 'tentative' })
          ]
        }
      })
      const events = await read()
      expect(events.map((event) => event.isCancelled)).toEqual([true, undefined, undefined])
    })
  })
})
