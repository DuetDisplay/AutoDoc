import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarManager } from '../calendar-manager'
import { markIncompleteRead } from '../calendar-read-completeness'
import type { CalendarAccount, CalendarEvent, CalendarProviderType } from '../../../shared/types'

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

describe('CalendarManager recent events stamp and completeness', () => {
  let cm: CalendarManager
  let fetchUpcoming: ReturnType<typeof vi.fn>
  let fetchRecent: ReturnType<typeof vi.fn>
  let connectResult: CalendarAccount

  beforeEach(() => {
    store.clear()
    vi.useFakeTimers()
    cm = new CalendarManager()
    fetchUpcoming = vi.fn(async () => [])
    fetchRecent = vi.fn(async () => [])
    connectResult = account('a2')
    const provider = {
      providerType: 'google' as CalendarProviderType,
      connect: async () => connectResult,
      disconnect: vi.fn(),
      fetchAccountEmail: async () => 'e@example.test',
      fetchUpcomingEvents: fetchUpcoming,
      fetchRecentEvents: fetchRecent,
      listCalendars: vi.fn()
    }
    internals(cm).providers.set('google', provider)
    internals(cm).accounts = [account('a1')]
  })

  afterEach(() => {
    cm.stopSync()
    vi.useRealTimers()
  })

  describe('getRecentEventsStamp', () => {
    it('is stable while nothing changes', async () => {
      const before = cm.getRecentEventsStamp()
      await cm.fetchAllUpcomingEvents()
      await cm.fetchAllRecentEvents(30)
      expect(cm.getRecentEventsStamp()).toBe(before)
    })

    it('changes when the scheduled sync publishes, and again on the next cycle', async () => {
      const published = vi.fn()
      cm.startSync(published)
      await vi.advanceTimersByTimeAsync(0)
      expect(published).toHaveBeenCalledTimes(1)
      const afterFirst = cm.getRecentEventsStamp()
      expect(afterFirst).not.toBe('0:0')

      await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
      expect(published).toHaveBeenCalledTimes(2)
      expect(cm.getRecentEventsStamp()).not.toBe(afterFirst)
    })

    it('changes before the publish callback runs, so it never sees an old stamp', async () => {
      const stamps: string[] = []
      const before = cm.getRecentEventsStamp()
      cm.startSync(() => stamps.push(cm.getRecentEventsStamp()))
      await vi.advanceTimersByTimeAsync(0)
      expect(stamps).toHaveLength(1)
      expect(stamps[0]).not.toBe(before)
    })

    it('changes when a publish comes from outside the cycle (resume or quick retry)', async () => {
      const published = vi.fn()
      cm.startSync(published)
      await vi.advanceTimersByTimeAsync(0)
      const before = cm.getRecentEventsStamp()

      ;(cm as unknown as { publishAfterResume(): void }).publishAfterResume()
      await vi.advanceTimersByTimeAsync(0)

      expect(published).toHaveBeenCalledTimes(2)
      expect(cm.getRecentEventsStamp()).not.toBe(before)
    })

    it('changes after a user-initiated read, not after an ordinary one', async () => {
      const before = cm.getRecentEventsStamp()
      await cm.fetchAllUpcomingEvents()
      expect(cm.getRecentEventsStamp()).toBe(before)

      await cm.fetchAllUpcomingEvents({ userInitiated: true })
      expect(cm.getRecentEventsStamp()).not.toBe(before)
    })

    it('changes when the calendar choice changes', async () => {
      const before = cm.getRecentEventsStamp()
      await cm.setSelectedCalendars('a1', ['work'])
      expect(cm.getRecentEventsStamp()).not.toBe(before)
    })

    it('changes when an account connects', async () => {
      const before = cm.getRecentEventsStamp()
      await cm.connect('google')
      expect(cm.getRecentEventsStamp()).not.toBe(before)
    })

    it('changes when an account disconnects', async () => {
      const before = cm.getRecentEventsStamp()
      await cm.disconnect('a1')
      expect(cm.getRecentEventsStamp()).not.toBe(before)
    })
  })

  describe('fetchAllRecentEventsWithStatus', () => {
    it('is complete when every account was read', async () => {
      fetchRecent.mockResolvedValue([event('e1')])
      const read = await cm.fetchAllRecentEventsWithStatus(30)
      expect(read.complete).toBe(true)
      expect(read.events.map((e) => e.id)).toEqual(['e1'])
    })

    it('is complete with no account to read', async () => {
      internals(cm).accounts = []
      await expect(cm.fetchAllRecentEventsWithStatus(30)).resolves.toEqual({
        events: [],
        complete: true
      })
    })

    it('resolves incomplete, with what it got, when an account read failed', async () => {
      const error = vi.spyOn(console, 'warn').mockImplementation(() => {})
      internals(cm).accounts = [account('a1'), account('a2')]
      fetchRecent.mockImplementation(async (accountId: string) => {
        if (accountId === 'a2') throw Object.assign(new Error('offline'), { code: 'ENOTFOUND' })
        return [event('e1')]
      })

      const read = await cm.fetchAllRecentEventsWithStatus(30)

      expect(read.complete).toBe(false)
      expect(read.events.map((e) => e.id)).toEqual(['e1'])
      // fetchAllRecentEvents still resolves to the events alone.
      await expect(cm.fetchAllRecentEvents(30)).resolves.toHaveLength(1)
      error.mockRestore()
    })

    it('resolves incomplete when a provider skipped a calendar it could not read', async () => {
      fetchRecent.mockResolvedValue(markIncompleteRead([event('e1')]))
      const read = await cm.fetchAllRecentEventsWithStatus(30)
      expect(read.complete).toBe(false)
      expect(read.events).toHaveLength(1)
    })
  })
})
