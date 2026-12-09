import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MicrosoftCalendarProvider } from '../microsoft-calendar'

vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))

vi.mock('../token-store', () => ({
  saveTokensForAccount: vi.fn(),
  loadTokensForAccount: vi.fn(() => ({
    access_token: 'access',
    // No refresh token: nothing to refresh, so no auth worker is needed.
    expiry_date: Date.now() + 60 * 60_000
  })),
  clearTokensForAccount: vi.fn(),
  hasTokensForAccount: vi.fn(() => true)
}))

function graphEvent(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    subject: `Meeting ${id}`,
    start: { dateTime: '2026-12-07T09:00:00.0000000' },
    end: { dateTime: '2026-12-07T10:00:00.0000000' },
    attendees: [{ emailAddress: { address: 'colleague@example.com' } }],
    ...extra
  }
}

function respondWith(events: unknown[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ value: events })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('Microsoft Graph events: what they say about the user', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['accepted', false, 'accepted'],
    ['organizer', true, 'accepted'],
    ['tentativelyAccepted', false, 'tentative'],
    ['notResponded', false, 'needs-action'],
    ['declined', false, 'declined']
  ])('maps the response %s (organizer: %s) to %s', async (response, isOrganizer, expected) => {
    respondWith([graphEvent('a', { responseStatus: { response }, isOrganizer })])
    const [event] = await new MicrosoftCalendarProvider().fetchUpcomingEvents('acct')
    expect(event.selfResponse).toBe(expected)
    expect(event.isOrganizer).toBe(isOrganizer)
  })

  it('reads response none as accepted for the organizer and as unknown on an invitation', async () => {
    respondWith([
      graphEvent('mine', { responseStatus: { response: 'none' }, isOrganizer: true }),
      graphEvent('invite', { responseStatus: { response: 'none' }, isOrganizer: false })
    ])
    const [mine, invite] = await new MicrosoftCalendarProvider().fetchUpcomingEvents('acct')
    expect(mine).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
    expect(invite).toMatchObject({ selfResponse: 'unknown', isOrganizer: false })
  })

  it('reads response organizer as the user organizing even when isOrganizer is missing', async () => {
    respondWith([graphEvent('a', { responseStatus: { response: 'organizer' } })])
    const [event] = await new MicrosoftCalendarProvider().fetchUpcomingEvents('acct')
    expect(event).toMatchObject({ selfResponse: 'accepted', isOrganizer: true })
  })

  it('says nothing when Graph sends no response', async () => {
    respondWith([graphEvent('a')])
    const [event] = await new MicrosoftCalendarProvider().fetchUpcomingEvents('acct')
    expect(event.selfResponse).toBe('unknown')
    expect(event.isOrganizer).toBeUndefined()
    expect(event.isCancelled).toBeUndefined()
    expect(event.isBlock).toBeUndefined()
  })

  it('passes isCancelled through', async () => {
    respondWith([graphEvent('a', { isCancelled: true }), graphEvent('b', { isCancelled: false })])
    const events = await new MicrosoftCalendarProvider().fetchUpcomingEvents('acct')
    expect(events.map((event) => event.isCancelled)).toEqual([true, undefined])
  })

  it('marks out of office with nobody invited as a block', async () => {
    respondWith([
      graphEvent('oof', { showAs: 'oof', attendees: [] }),
      graphEvent('oof-with-guests', { showAs: 'oof' }),
      graphEvent('busy', { showAs: 'busy', attendees: [] })
    ])
    const events = await new MicrosoftCalendarProvider().fetchUpcomingEvents('acct')
    expect(events.map((event) => event.isBlock)).toEqual([true, undefined, undefined])
  })

  it('reads the default calendar without a $select, so these fields come with the event', async () => {
    const fetchMock = respondWith([])
    await new MicrosoftCalendarProvider().fetchUpcomingEvents('acct')
    const url = String(fetchMock.mock.calls[0][0])
    expect(url).toContain('/me/calendarView?')
    expect(url).not.toContain('$select')
  })
})
