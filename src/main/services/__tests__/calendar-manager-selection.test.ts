import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarManager } from '../calendar-manager'
import { MAX_SELECTED_CALENDARS } from '../calendar-types'
import type {
  CalendarAccount,
  CalendarChoice,
  CalendarChoiceList,
  CalendarEvent,
  CalendarProviderType
} from '../../../shared/types'

const { store } = vi.hoisted(() => ({ store: new Map<string, unknown>() }))

vi.mock('electron-store', () => ({
  default: class {
    get(key: string, fallback?: unknown) {
      return store.get(key) ?? fallback
    }
    set(key: string, value: unknown) {
      // Round-trip through JSON like the real store, so `undefined` fields disappear.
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
vi.mock('../autodoc-log', () => ({ logAutodocFailure: vi.fn() }))

interface ManagerInternals {
  providers: Map<string, unknown>
  accounts: CalendarAccount[]
}

function internals(cm: CalendarManager): ManagerInternals {
  return cm as unknown as ManagerInternals
}

function account(id: string, extra: Partial<CalendarAccount> = {}): CalendarAccount {
  return {
    id,
    provider: 'google',
    email: `${id}@example.test`,
    connectedAt: 1,
    ...extra
  }
}

function choice(id: string, defaultSelected = false): CalendarChoice {
  return {
    id,
    title: `Calendar ${id}`,
    color: null,
    sourceTitle: null,
    kind: 'other',
    defaultSelected
  }
}

function event(id: string): CalendarEvent {
  return {
    id,
    externalId: id,
    accountId: 'a1',
    provider: 'google',
    recurringEventId: null,
    title: `Meeting ${id}`,
    startTime: Date.parse('2026-12-01T10:00:00Z'),
    endTime: Date.parse('2026-12-01T11:00:00Z'),
    attendees: [],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: 1
  }
}

function savedAccounts(): CalendarAccount[] {
  return store.get('accounts') as CalendarAccount[]
}

describe('CalendarManager calendar selection', () => {
  let cm: CalendarManager
  let fetchUpcoming: ReturnType<typeof vi.fn>
  let fetchRecent: ReturnType<typeof vi.fn>
  let listCalendars: ReturnType<typeof vi.fn<(accountId: string) => Promise<CalendarChoiceList>>>
  let connectResult: CalendarAccount

  function useProvider(type: CalendarProviderType, withList = true): void {
    internals(cm).providers.set(type, {
      providerType: type,
      connect: async () => connectResult,
      disconnect: vi.fn(),
      fetchAccountEmail: async () => 'e@example.test',
      fetchUpcomingEvents: fetchUpcoming,
      fetchRecentEvents: fetchRecent,
      ...(withList ? { listCalendars } : {})
    })
  }

  beforeEach(() => {
    store.clear()
    cm = new CalendarManager()
    fetchUpcoming = vi.fn(async () => [])
    fetchRecent = vi.fn(async () => [])
    listCalendars = vi.fn(async () => ({
      status: 'ok' as const,
      calendars: [choice('primary', true), choice('work'), choice('team', true)],
      selectedIds: []
    }))
    connectResult = account('a2')
    useProvider('google')
    internals(cm).accounts = [account('a1')]
  })

  afterEach(() => {
    cm.stopSync()
    vi.useRealTimers()
  })

  describe('fetching', () => {
    it('passes the saved calendar ids to upcoming and recent fetches', async () => {
      internals(cm).accounts = [account('a1', { selectedCalendarIds: ['primary', 'work'] })]

      await cm.fetchAllUpcomingEvents()
      await cm.fetchAllRecentEvents(7)

      expect(fetchUpcoming).toHaveBeenCalledWith('a1', { calendarIds: ['primary', 'work'] })
      expect(fetchRecent).toHaveBeenCalledWith('a1', 7, { calendarIds: ['primary', 'work'] })
    })

    it('passes undefined when no choice is saved, so the provider default applies', async () => {
      await cm.fetchAllUpcomingEvents()
      await cm.fetchAllRecentEvents(7)

      expect(fetchUpcoming).toHaveBeenCalledWith('a1', { calendarIds: undefined })
      expect(fetchRecent).toHaveBeenCalledWith('a1', 7, { calendarIds: undefined })
    })
  })

  describe('listCalendars', () => {
    it('returns the saved ids that still exist', async () => {
      internals(cm).accounts = [account('a1', { selectedCalendarIds: ['work', 'gone', 'team'] })]

      const result = await cm.listCalendars('a1')

      expect(result).toMatchObject({ status: 'ok', selectedIds: ['work', 'team'] })
      // Hidden stale ids are cleaned up on the next save, not here (only the names were saved).
      expect(savedAccounts()[0].selectedCalendarIds).toEqual(['work', 'gone', 'team'])
      expect(internals(cm).accounts[0].selectedCalendarIds).toEqual(['work', 'gone', 'team'])
    })

    it('falls back to the provider defaults when nothing is saved, without saving them', async () => {
      const revision = cm.getAccountRevision()

      const result = await cm.listCalendars('a1')

      expect(result).toMatchObject({ status: 'ok', selectedIds: ['primary', 'team'] })
      expect(internals(cm).accounts[0].selectedCalendarIds).toBeUndefined()
      expect(cm.getAccountRevision()).toBe(revision)
    })

    it('clears the Google choice when every saved calendar is gone, so the fetch matches the picker', async () => {
      internals(cm).accounts = [account('a1', { selectedCalendarIds: ['gone-1', 'gone-2'] })]
      const revision = cm.getAccountRevision()

      const result = await cm.listCalendars('a1')

      expect(result).toMatchObject({ status: 'ok', selectedIds: ['primary', 'team'] })
      expect(internals(cm).accounts[0]).not.toHaveProperty('selectedCalendarIds')
      expect(savedAccounts()[0]).not.toHaveProperty('selectedCalendarIds')
      expect(cm.getAccountRevision()).toBeGreaterThan(revision)

      await cm.fetchAllUpcomingEvents()
      expect(fetchUpcoming).toHaveBeenLastCalledWith('a1', { calendarIds: undefined })
    })

    it('saves the defaults for other providers when every saved calendar is gone', async () => {
      useProvider('microsoft')
      internals(cm).accounts = [
        account('m1', { provider: 'microsoft', selectedCalendarIds: ['gone'] })
      ]

      const result = await cm.listCalendars('m1')

      expect(result).toMatchObject({ status: 'ok', selectedIds: ['primary', 'team'] })
      expect(savedAccounts()[0].selectedCalendarIds).toEqual(['primary', 'team'])
    })

    it('passes through statuses other than ok and reports providers without a list', async () => {
      listCalendars.mockResolvedValueOnce({ status: 'needs-reconnect' })
      await expect(cm.listCalendars('a1')).resolves.toEqual({ status: 'needs-reconnect' })

      useProvider('google', false)
      await expect(cm.listCalendars('a1')).resolves.toEqual({ status: 'unsupported' })
    })

    it('caps the fallback it saves at the calendar limit', async () => {
      useProvider('microsoft')
      const many = Array.from({ length: MAX_SELECTED_CALENDARS + 5 }, (_, i) =>
        choice(`cal-${i}`, true)
      )
      listCalendars.mockResolvedValue({ status: 'ok', calendars: many, selectedIds: [] })
      internals(cm).accounts = [
        account('m1', { provider: 'microsoft', selectedCalendarIds: ['gone'] })
      ]

      const result = await cm.listCalendars('m1')

      expect(savedAccounts()[0].selectedCalendarIds).toHaveLength(MAX_SELECTED_CALENDARS)
      expect(result).toMatchObject({ status: 'ok' })
      expect((result as { selectedIds: string[] }).selectedIds).toHaveLength(MAX_SELECTED_CALENDARS)
    })

    it('judges the choice as it is when the provider answers, not when it was asked', async () => {
      const pending = Promise.withResolvers<CalendarChoiceList>()
      listCalendars.mockReturnValueOnce(pending.promise)
      internals(cm).accounts = [account('a1', { selectedCalendarIds: ['gone'] })]

      const listing = cm.listCalendars('a1')
      await cm.setSelectedCalendars('a1', ['work'])
      pending.resolve({
        status: 'ok',
        calendars: [choice('primary', true), choice('work')],
        selectedIds: []
      })

      // The newer choice is live, so it must be reported and kept, not "repaired" to the defaults.
      await expect(listing).resolves.toMatchObject({ status: 'ok', selectedIds: ['work'] })
      expect(internals(cm).accounts[0].selectedCalendarIds).toEqual(['work'])
    })

    it('rejects when the account is disconnected while the provider lists', async () => {
      const pending = Promise.withResolvers<CalendarChoiceList>()
      listCalendars.mockReturnValueOnce(pending.promise)

      const listing = cm.listCalendars('a1')
      await cm.disconnect('a1')
      pending.resolve({ status: 'ok', calendars: [choice('primary', true)], selectedIds: [] })

      await expect(listing).rejects.toThrow('Unknown calendar account')
    })

    it('rejects an unknown account without echoing its id', async () => {
      await expect(cm.listCalendars('missing')).rejects.toThrow('Unknown calendar account')
      const error = await cm.listCalendars('secret-id').catch((e: Error) => e)
      expect((error as Error).message).not.toContain('secret-id')
    })
  })

  describe('setSelectedCalendars', () => {
    it('saves the choice, removes duplicates and blanks, and bumps the revision', async () => {
      const revision = cm.getAccountRevision()

      const updated = await cm.setSelectedCalendars('a1', ['work', 'primary', 'work', '  ', ''])

      expect(updated.selectedCalendarIds).toEqual(['work', 'primary'])
      expect(internals(cm).accounts[0].selectedCalendarIds).toEqual(['work', 'primary'])
      expect(savedAccounts()[0].selectedCalendarIds).toEqual(['work', 'primary'])
      expect(cm.getAccountRevision()).toBe(revision + 1)

      await cm.fetchAllUpcomingEvents()
      expect(fetchUpcoming).toHaveBeenCalledWith('a1', { calendarIds: ['work', 'primary'] })
    })

    it('rejects an empty choice without changing anything', async () => {
      const revision = cm.getAccountRevision()

      await expect(cm.setSelectedCalendars('a1', [])).rejects.toThrow('at least one')
      await expect(cm.setSelectedCalendars('a1', ['', '  ', ''])).rejects.toThrow('at least one')

      expect(cm.getAccountRevision()).toBe(revision)
      expect(internals(cm).accounts[0].selectedCalendarIds).toBeUndefined()
    })

    it('accepts the limit and rejects one more', async () => {
      const ids = Array.from({ length: MAX_SELECTED_CALENDARS + 1 }, (_, i) => `cal-${i}`)

      await expect(cm.setSelectedCalendars('a1', ids)).rejects.toThrow('Too many')
      const updated = await cm.setSelectedCalendars('a1', ids.slice(0, MAX_SELECTED_CALENDARS))

      expect(updated.selectedCalendarIds).toHaveLength(MAX_SELECTED_CALENDARS)
    })

    it('counts the limit after removing duplicates', async () => {
      const ids = Array.from({ length: MAX_SELECTED_CALENDARS }, (_, i) => `cal-${i}`)

      const updated = await cm.setSelectedCalendars('a1', [...ids, ...ids])

      expect(updated.selectedCalendarIds).toHaveLength(MAX_SELECTED_CALENDARS)
    })

    it('rejects an unknown account without echoing its id', async () => {
      await expect(cm.setSelectedCalendars('missing', ['primary'])).rejects.toThrow(
        'Unknown calendar account'
      )
      const error = await cm.setSelectedCalendars('secret-id', ['primary']).catch((e: Error) => e)
      expect((error as Error).message).not.toContain('secret-id')
    })

    it('rejects an account whose provider cannot list calendars', async () => {
      useProvider('microsoft', false)
      internals(cm).accounts = [account('m1', { provider: 'microsoft' })]
      const revision = cm.getAccountRevision()

      await expect(cm.setSelectedCalendars('m1', ['primary'])).rejects.toThrow('does not support')

      expect(cm.getAccountRevision()).toBe(revision)
      expect(internals(cm).accounts[0].selectedCalendarIds).toBeUndefined()
    })

    it('does not share an in-flight fetch that started under the old choice', async () => {
      const first = Promise.withResolvers<CalendarEvent[]>()
      fetchUpcoming.mockReturnValueOnce(first.promise)

      const before = cm.fetchAllUpcomingEvents()
      await cm.setSelectedCalendars('a1', ['work'])
      const after = cm.fetchAllUpcomingEvents()

      expect(fetchUpcoming).toHaveBeenCalledTimes(2)
      expect(fetchUpcoming).toHaveBeenLastCalledWith('a1', { calendarIds: ['work'] })
      first.resolve([])
      await Promise.all([before, after])
    })
  })

  describe('reconnecting', () => {
    it('keeps the saved choice when the account is replaced by a reconnect', async () => {
      internals(cm).accounts = [account('a1', { selectedCalendarIds: ['primary', 'work'] })]
      connectResult = account('a2', { email: 'a1@example.test' })

      const connected = await cm.connect('google')

      expect(connected.id).toBe('a2')
      expect(connected.selectedCalendarIds).toEqual(['primary', 'work'])
      expect(cm.getAccounts()).toHaveLength(1)
      expect(cm.getAccounts()[0].selectedCalendarIds).toEqual(['primary', 'work'])
      expect(savedAccounts()[0].selectedCalendarIds).toEqual(['primary', 'work'])
    })

    it('carries a choice saved while the old account was disconnecting', async () => {
      internals(cm).accounts = [account('a1', { selectedCalendarIds: ['primary'] })]
      connectResult = account('a2', { email: 'a1@example.test' })
      const provider = internals(cm).providers.get('google') as { disconnect: unknown }
      provider.disconnect = vi.fn(async () => {
        await cm.setSelectedCalendars('a1', ['work'])
      })

      const connected = await cm.connect('google')

      expect(connected.selectedCalendarIds).toEqual(['work'])
      expect(savedAccounts()[0].selectedCalendarIds).toEqual(['work'])
    })

    it('leaves the choice unset when the replaced account had none', async () => {
      connectResult = account('a2', { email: 'a1@example.test' })

      const connected = await cm.connect('google')

      expect(connected).not.toHaveProperty('selectedCalendarIds')
      expect(cm.getAccounts()[0]).not.toHaveProperty('selectedCalendarIds')
    })

    it('does not carry a choice across to a different account', async () => {
      internals(cm).accounts = [account('a1', { selectedCalendarIds: ['work'] })]
      connectResult = account('a2', { email: 'someone-else@example.test' })

      const connected = await cm.connect('google')

      expect(connected).not.toHaveProperty('selectedCalendarIds')
      expect(cm.getAccounts()).toHaveLength(2)
    })
  })

  describe('sync after a selection change', () => {
    it('does not publish a scheduled sync that began before the change', async () => {
      vi.useFakeTimers()
      const slow = Promise.withResolvers<CalendarEvent[]>()
      fetchUpcoming.mockResolvedValueOnce([]) // the immediate fetch
      fetchUpcoming.mockReturnValueOnce(slow.promise) // the first scheduled tick
      const callback = vi.fn()

      cm.startSync(callback)
      await vi.advanceTimersByTimeAsync(0)
      expect(callback).toHaveBeenCalledTimes(1)
      callback.mockClear()

      await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
      expect(fetchUpcoming).toHaveBeenCalledTimes(2)
      await cm.setSelectedCalendars('a1', ['work'])
      slow.resolve([event('old-selection')])
      await vi.advanceTimersByTimeAsync(0)

      expect(callback).not.toHaveBeenCalled()

      // The next tick reads the new choice and publishes.
      fetchUpcoming.mockResolvedValueOnce([event('new-selection')])
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
      expect(fetchUpcoming).toHaveBeenLastCalledWith('a1', { calendarIds: ['work'] })
      expect(callback).toHaveBeenCalledTimes(1)
      expect(callback.mock.calls[0][0].map((e: CalendarEvent) => e.id)).toEqual(['new-selection'])
    })

    it('does not publish the immediate sync when the choice changes while it runs', async () => {
      vi.useFakeTimers()
      const slow = Promise.withResolvers<CalendarEvent[]>()
      fetchUpcoming.mockReturnValueOnce(slow.promise)
      const callback = vi.fn()

      cm.startSync(callback)
      await cm.setSelectedCalendars('a1', ['work'])
      slow.resolve([event('old-selection')])
      await vi.advanceTimersByTimeAsync(0)

      expect(callback).not.toHaveBeenCalled()
    })

    it('still publishes a sync when nothing changed meanwhile', async () => {
      vi.useFakeTimers()
      fetchUpcoming.mockResolvedValueOnce([event('current')])
      const callback = vi.fn()

      cm.startSync(callback)
      await vi.advanceTimersByTimeAsync(0)

      expect(callback).toHaveBeenCalledTimes(1)
    })
  })
})
