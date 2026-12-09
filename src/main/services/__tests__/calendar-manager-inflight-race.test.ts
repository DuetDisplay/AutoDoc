import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { CalendarManager } from '../../services/calendar-manager'
import type { CalendarAccount, CalendarEvent } from '../../../shared/types'

vi.mock('electron-store', () => ({
  default: class {
    private data: Record<string, unknown> = {}
    get(k: string, d?: unknown) {
      return (this.data[k] as never) ?? d
    }
    set(k: string, v: unknown) {
      this.data[k] = v
    }
    delete(k: string) {
      delete this.data[k]
    }
  }
}))
vi.mock('../../services/token-store', () => ({
  migrateLegacyTokens: () => null,
  hasTokensForAccount: () => true,
  loadTokensForAccount: () => null
}))
vi.mock('../../services/sentry-reporter', () => ({ captureMessage: vi.fn() }))
vi.mock('../../services/autodoc-log', () => ({ logAutodocFailure: vi.fn() }))

function acct(id: string): CalendarAccount {
  return {
    id,
    provider: 'google',
    email: `${id}@x.test`,
    connectedAt: Date.now()
  } as CalendarAccount
}

interface Deferred {
  resolve: (events: CalendarEvent[]) => void
}

// Test-accessible view of the private in-flight slots.
interface ManagerInternals {
  providers: Map<string, unknown>
  accounts: CalendarAccount[]
  accountRevision: number
  upcomingInFlight: { promise: Promise<CalendarEvent[]> } | null
  recentInFlight: { promise: Promise<CalendarEvent[]> } | null
}

function internals(cm: CalendarManager): ManagerInternals {
  return cm as unknown as ManagerInternals
}

describe('CalendarManager in-flight sharing keys by account revision + window', () => {
  let cm: CalendarManager
  let upcomingDeferreds: Deferred[]
  let recentDeferreds: Deferred[]
  let fetchUpcoming: ReturnType<typeof vi.fn>
  let fetchRecent: ReturnType<typeof vi.fn>

  beforeEach(() => {
    cm = new CalendarManager()
    upcomingDeferreds = []
    recentDeferreds = []
    // Deferred provider calls let the test control settle order (stale first vs fresh first).
    fetchUpcoming = vi.fn(() => {
      const { promise, resolve } = Promise.withResolvers<CalendarEvent[]>()
      upcomingDeferreds.push({ resolve })
      return promise
    })
    fetchRecent = vi.fn(() => {
      const { promise, resolve } = Promise.withResolvers<CalendarEvent[]>()
      recentDeferreds.push({ resolve })
      return promise
    })
    const provider = {
      connect: async () => acct('a2'),
      disconnect: vi.fn(),
      fetchAccountEmail: async () => 'e@x.test',
      fetchUpcomingEvents: fetchUpcoming,
      fetchRecentEvents: fetchRecent
    }
    internals(cm).providers.set('google', provider)
    internals(cm).accounts = [acct('a1')]
  })

  // Minimal event accepted by dedupeCalendarEvents (title/externalId non-empty).
  function makeEvent(id: string): CalendarEvent {
    return {
      id,
      externalId: id,
      accountId: 'a1',
      provider: 'google',
      recurringEventId: null,
      title: 'Event',
      startTime: Date.parse('2026-12-01T10:00:00Z'),
      endTime: Date.parse('2026-12-01T11:00:00Z'),
      attendees: [],
      meetingUrl: null,
      autoRecord: 'off',
      syncedAt: Date.now()
    }
  }
  afterEach(() => {
    cm.stopSync()
    upcomingDeferreds.forEach((d) => d.resolve([]))
    recentDeferreds.forEach((d) => d.resolve([]))
  })
  it('shares an in-flight recent fetch only when window matches', async () => {
    const a = cm.fetchAllRecentEvents(7)
    const b = cm.fetchAllRecentEvents(7)
    // Same revision + window: one shared provider fetch, not two.
    expect(fetchRecent).toHaveBeenCalledTimes(1)
    const c = cm.fetchAllRecentEvents(30)
    // Different window: distinct fetch even though the revision matches.
    expect(fetchRecent).toHaveBeenCalledTimes(2)
    expect(fetchRecent).toHaveBeenLastCalledWith('a1', 30, { calendarIds: undefined })
    recentDeferreds[0].resolve([makeEvent('e1')])
    expect(await a).toEqual(await b)
    recentDeferreds[1].resolve([])
    await c
  })

  it('does not share an upcoming fetch across an account change (connect bumps revision)', async () => {
    const before = cm.fetchAllUpcomingEvents()
    expect(fetchUpcoming).toHaveBeenCalledTimes(1) // a1 only
    await cm.connect('google')
    const after = cm.fetchAllUpcomingEvents()
    // Post-connect fetch covers BOTH accounts (a1 + a2 -> 2 provider calls).
    // Sharing the pre-connect fetch would have left the count at 1.
    expect(fetchUpcoming).toHaveBeenCalledTimes(3)
    expect(fetchUpcoming).toHaveBeenCalledWith('a2', { calendarIds: undefined })
    // Settle the stale pre-connect fetch first, while the replacement is pending.
    upcomingDeferreds[0].resolve([])
    await before
    // Its cleanup must not evict the replacement's slot: a matching caller
    // shares it instead of spawning a 4th provider call.
    expect(internals(cm).upcomingInFlight).not.toBeNull()
    const shared = cm.fetchAllUpcomingEvents()
    expect(fetchUpcoming).toHaveBeenCalledTimes(3)
    // Resolve the replacement fetch afterward (its allSettled spans both
    // accounts, so both per-account deferreds must settle).
    upcomingDeferreds[1].resolve([])
    upcomingDeferreds[2].resolve([])
    await Promise.all([before, after, shared])
  })

  it('stale upcoming fetch cannot clear the replacement slot (promise-identity cleanup)', async () => {
    const old = cm.fetchAllUpcomingEvents() // fetch #1 (revision 0)
    internals(cm).accounts = [acct('a1'), acct('a2')]
    await cm.disconnect('a1') // revision bump -> #1 stale
    const fresh = cm.fetchAllUpcomingEvents() // fetch #2 replaces the slot
    expect(fetchUpcoming).toHaveBeenCalledTimes(2)
    // Settle the stale fetch first, while the replacement stays pending.
    upcomingDeferreds[0].resolve([])
    await old
    // Its cleanup must not clear the replacement's slot, so a matching
    // caller shares it instead of spawning fetch #3.
    expect(internals(cm).upcomingInFlight).not.toBeNull()
    const shared = cm.fetchAllUpcomingEvents()
    expect(fetchUpcoming).toHaveBeenCalledTimes(2)
    // Resolve the replacement fetch afterward.
    upcomingDeferreds[1].resolve([])
    await Promise.all([fresh, shared])
    // Replacement's own cleanup still clears the slot once it settles.
    expect(internals(cm).upcomingInFlight).toBeNull()
  })

  it('stale recent fetch cannot clear the replacement slot either', async () => {
    internals(cm).accounts = [acct('a1'), acct('a2')]
    const old = cm.fetchAllRecentEvents(7) // revision 0, window 7 (a1 + a2 -> 2 calls)
    await cm.disconnect('a2') // revision bump, a1 remains -> #1 stale
    const fresh = cm.fetchAllRecentEvents(7) // same window, new revision
    // 2 calls for the stale fetch (a1, a2) + 1 for the fresh fetch (a1 only).
    // Sharing the stale fetch would have left the count at 2.
    expect(fetchRecent).toHaveBeenCalledTimes(3)
    // Settle the stale fetch first, while the replacement stays pending.
    recentDeferreds[0].resolve([])
    recentDeferreds[1].resolve([])
    await old
    // Its cleanup must not clear the replacement's slot, so a matching
    // caller shares it instead of spawning fetch #4.
    expect(internals(cm).recentInFlight).not.toBeNull()
    const shared = cm.fetchAllRecentEvents(7)
    expect(fetchRecent).toHaveBeenCalledTimes(3)
    // Resolve the replacement fetch afterward.
    recentDeferreds[2].resolve([])
    await Promise.all([fresh, shared])
    // Replacement's own cleanup still clears the slot once it settles.
    expect(internals(cm).recentInFlight).toBeNull()
  })
})
