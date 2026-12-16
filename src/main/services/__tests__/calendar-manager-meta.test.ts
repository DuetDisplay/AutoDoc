import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarManager, CALENDAR_META_MAX_AGE_MS } from '../calendar-manager'
import type {
  CalendarAccount,
  CalendarChoice,
  CalendarChoiceList,
  CalendarEvent,
  CalendarProviderType
} from '../../../shared/types'

const { store, logAutodocEvent } = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  logAutodocEvent: vi.fn()
}))

vi.mock('electron-store', () => ({
  default: class {
    get(key: string, fallback?: unknown) {
      return store.get(key) ?? fallback
    }
    set(key: string, value: unknown) {
      store.set(key, JSON.parse(JSON.stringify(value)))
    }
  }
}))
vi.mock('../token-store', () => ({
  migrateLegacyTokens: () => null,
  hasTokensForAccount: () => true,
  loadTokensForAccount: () => null
}))
vi.mock('../sentry-reporter', () => ({ captureMessage: vi.fn() }))
vi.mock('../autodoc-log', () => ({ logAutodocFailure: vi.fn(), logAutodocEvent }))

interface ManagerInternals {
  providers: Map<string, unknown>
  accounts: CalendarAccount[]
}

const internals = (cm: CalendarManager): ManagerInternals => cm as unknown as ManagerInternals

const account = (id = 'a1', extra: Partial<CalendarAccount> = {}): CalendarAccount => ({
  id,
  provider: 'google',
  email: 'me@example.test',
  connectedAt: 1,
  ...extra
})

function choice(id: string, title: string, color: string | null): CalendarChoice {
  return { id, title, color, sourceTitle: null, kind: 'other', defaultSelected: false }
}

function event(id: string, calendarId: string | null | undefined): CalendarEvent {
  return {
    id,
    externalId: id,
    accountId: 'a1',
    provider: 'google',
    recurringEventId: null,
    title: `Secret title ${id}`,
    startTime: Date.now() + 3_600_000,
    endTime: Date.now() + 7_200_000,
    attendees: [],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: 1,
    calendarId
  }
}

describe('CalendarManager calendar names and colours for events', () => {
  let cm: CalendarManager
  let fetchUpcoming: ReturnType<typeof vi.fn>
  let listCalendars: ReturnType<typeof vi.fn<(accountId: string) => Promise<CalendarChoiceList>>>

  function useProvider(type: CalendarProviderType, withList = true): void {
    internals(cm).providers.set(type, {
      providerType: type,
      connect: vi.fn(),
      disconnect: vi.fn(),
      fetchAccountEmail: async () => 'e@example.test',
      fetchUpcomingEvents: fetchUpcoming,
      fetchRecentEvents: vi.fn(async () => []),
      ...(withList ? { listCalendars } : {})
    })
  }

  const ok = (): CalendarChoiceList => ({
    status: 'ok',
    calendars: [choice('primary', 'Main', '#112233'), choice('work', 'Work', '#445566')],
    selectedIds: []
  })

  beforeEach(() => {
    store.clear()
    logAutodocEvent.mockClear()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T09:00:00Z'))
    cm = new CalendarManager()
    fetchUpcoming = vi.fn(async () => [event('e1', null), event('e2', 'work')])
    listCalendars = vi.fn(async () => ok())
    useProvider('google')
    internals(cm).accounts = [account()]
  })

  afterEach(() => {
    cm.stopSync()
    vi.useRealTimers()
  })

  it('fills the cache after the first sync and labels events, with null as the Google primary', async () => {
    const events = await cm.fetchAllUpcomingEvents()

    expect(listCalendars).toHaveBeenCalledTimes(1)
    expect(cm.describeEventCalendar(events[0])).toMatchObject({ label: 'Main', color: '#112233' })
    expect(cm.describeEventCalendar(events[1])).toMatchObject({ label: 'Work', color: '#445566' })
  })

  it('is filled when listCalendars succeeds, and is saved with the account', async () => {
    await cm.listCalendars('a1')

    const saved = (store.get('accounts') as CalendarAccount[])[0]
    expect(saved.calendarMeta?.calendars.work).toEqual({ title: 'Work', color: '#445566' })
    expect(saved.calendarMeta?.fetchedAt).toBe(Date.now())

    // A new manager (restart) labels events straight away, with no provider call.
    const restarted = new CalendarManager()
    internals(restarted).accounts = [saved]
    expect(
      restarted.describeEventCalendar({ accountId: 'a1', provider: 'google', calendarId: 'work' })
        .label
    ).toBe('Work')
  })

  it('does not change the account revision, and keeps the cache out of getAccounts', async () => {
    const revision = cm.getAccountRevision()
    await cm.fetchAllUpcomingEvents()
    expect(cm.getAccountRevision()).toBe(revision)
    expect(cm.getAccounts()[0]).not.toHaveProperty('calendarMeta')
  })

  it('does not look again while the cache is fresh and knows every calendar', async () => {
    await cm.fetchAllUpcomingEvents()
    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).toHaveBeenCalledTimes(1)
  })

  it('refreshes once the cache is older than six hours', async () => {
    await cm.fetchAllUpcomingEvents()
    vi.setSystemTime(Date.now() + CALENDAR_META_MAX_AGE_MS + 1000)
    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).toHaveBeenCalledTimes(2)
  })

  it('refreshes when an event comes from a calendar that is not cached, then leaves it alone', async () => {
    await cm.fetchAllUpcomingEvents()
    fetchUpcoming.mockResolvedValue([event('e3', 'new-cal')])
    // Too soon after the last look: wait.
    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 11 * 60 * 1000)

    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).toHaveBeenCalledTimes(2)
    // Still unknown (not in the list): no new look on every sync.
    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).toHaveBeenCalledTimes(2)
    vi.setSystemTime(Date.now() + 11 * 60 * 1000)
    await cm.fetchAllUpcomingEvents()
    // Not in the list even after looking: left alone until the six-hour refresh.
    expect(listCalendars).toHaveBeenCalledTimes(2)
  })

  it('ignores a failed refresh, logging only metadata, and keeps the sync result', async () => {
    listCalendars.mockRejectedValue(new Error('Secret calendar Quarterly Review failed'))

    const events = await cm.fetchAllUpcomingEvents()

    expect(events).toHaveLength(2)
    expect(cm.describeEventCalendar(events[0]).label).toBe('me@example.test')
    expect(logAutodocEvent).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(logAutodocEvent.mock.calls)).not.toMatch(/Secret|Quarterly|example\.test/)
  })

  it('ignores a list that is not ok', async () => {
    listCalendars.mockResolvedValue({ status: 'needs-reconnect' })
    await cm.fetchAllUpcomingEvents()
    expect(internals(cm).accounts[0].calendarMeta).toBeUndefined()
  })

  it('never asks providers without a calendar list, and skips reads with no events', async () => {
    useProvider('google', false)
    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).not.toHaveBeenCalled()

    useProvider('google')
    fetchUpcoming.mockResolvedValue([])
    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).not.toHaveBeenCalled()
  })

  it('shares one refresh between overlapping reads of the same account', async () => {
    const gate = Promise.withResolvers<CalendarChoiceList>()
    listCalendars.mockReturnValueOnce(gate.promise)
    const first = cm.fetchAllUpcomingEvents()
    await vi.advanceTimersByTimeAsync(0)
    gate.resolve(ok())
    await first
    expect(listCalendars).toHaveBeenCalledTimes(1)
  })

  it('never returns the calendar-name cache to the renderer, including from setSelectedCalendars', async () => {
    await cm.fetchAllUpcomingEvents()
    expect(internals(cm).accounts[0].calendarMeta).toBeDefined()

    const chosen = await cm.setSelectedCalendars('a1', ['primary', 'work'])

    expect(chosen).not.toHaveProperty('calendarMeta')
    expect(chosen.selectedCalendarIds).toEqual(['primary', 'work'])
    expect(cm.getAccounts()[0]).not.toHaveProperty('calendarMeta')
  })

  it('writes the account store only when the calendar list changed', async () => {
    await cm.listCalendars('a1')
    const firstFetchedAt = internals(cm).accounts[0].calendarMeta!.fetchedAt
    store.delete('accounts')
    vi.setSystemTime(Date.now() + 60_000)

    await cm.listCalendars('a1')
    expect(store.get('accounts')).toBeUndefined()
    expect(internals(cm).accounts[0].calendarMeta!.fetchedAt).toBe(firstFetchedAt + 60_000)

    listCalendars.mockResolvedValueOnce({
      status: 'ok',
      calendars: [choice('primary', 'Renamed', '#112233')],
      selectedIds: []
    })
    await cm.listCalendars('a1')
    expect(store.get('accounts')).toBeDefined()
  })

  it('does not look again for a calendar the list does not have, until the next six-hour refresh', async () => {
    fetchUpcoming.mockResolvedValue([event('e1', 'hidden-cal')])
    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 11 * 60 * 1000)
    await cm.fetchAllUpcomingEvents()
    vi.setSystemTime(Date.now() + 11 * 60 * 1000)
    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + CALENDAR_META_MAX_AGE_MS)
    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).toHaveBeenCalledTimes(2)
  })

  it('reads a Google event under the account email as the primary calendar', async () => {
    await cm.listCalendars('a1')
    const label = cm.describeEventCalendar({
      accountId: 'a1',
      provider: 'google',
      calendarId: 'ME@example.test'
    })
    expect(label).toMatchObject({ label: 'Main', color: '#112233' })
    fetchUpcoming.mockResolvedValue([event('e9', 'me@example.test')])
    listCalendars.mockClear()
    await cm.fetchAllUpcomingEvents()
    expect(listCalendars).not.toHaveBeenCalled()
  })

  it('tells its listener when the names change, not when they stay the same', async () => {
    const listener = vi.fn()
    cm.onCalendarMetaChanged(listener)
    await cm.listCalendars('a1')
    expect(listener).toHaveBeenCalledTimes(1)
    await cm.listCalendars('a1')
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
