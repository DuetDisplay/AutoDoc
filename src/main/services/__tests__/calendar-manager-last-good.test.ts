import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarManager } from '../calendar-manager'
import type { SavedCalendarEventsStore } from '../calendar-saved-events'
import {
  CalendarTransientError,
  GooglePrimaryCalendarMissingError,
  OutlookNotRunningError,
  OutlookStartingError,
  ReconnectRequiredCalendarAuthError,
  UnsupportedCalendarAccountError
} from '../calendar-error-classification'
import type {
  CalendarAccount,
  CalendarAccountStatus,
  CalendarEvent,
  CalendarProviderType
} from '../../../shared/types'

const { store, logAutodocFailure, logAutodocEvent } = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  logAutodocFailure: vi.fn(),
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
vi.mock('../autodoc-log', () => ({ logAutodocFailure, logAutodocEvent }))

const NOW = Date.parse('2026-12-08T12:00:00Z')
const HOUR = 60 * 60 * 1000
const LOCAL_ID = '11111111-2222-4333-8444-555555555555'

interface ManagerInternals {
  providers: Map<string, unknown>
  accounts: CalendarAccount[]
  lastGood: Map<string, unknown>
  syncCallback: ((events: CalendarEvent[]) => void) | null
  accountRevision: number
  startingFirstSeen: Map<string, number>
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

function event(id: string, startH: number, endH: number, accountId = 'g1'): CalendarEvent {
  return {
    id: `x_${id}`,
    externalId: id,
    accountId,
    provider: 'google',
    recurringEventId: null,
    title: `Meeting ${id}`,
    startTime: NOW + startH * HOUR,
    endTime: NOW + endH * HOUR,
    attendees: [],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: NOW
  }
}

class FakeSavedEvents {
  saved = new Map<string, { events: CalendarEvent[]; syncedAt: number }>()
  save = vi.fn(async (id: string, events: CalendarEvent[], syncedAt: number) => {
    this.saved.set(id, { events, syncedAt })
  })
  load = vi.fn(async (id: string) => this.saved.get(id) ?? null)
  remove = vi.fn(async (id: string) => {
    this.saved.delete(id)
  })
  sweep = vi.fn(async (_keep: ReadonlySet<string>) => undefined)
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('CalendarManager last good events and account status', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  let cm: CalendarManager
  let saved: FakeSavedEvents
  let fetchUpcoming: ReturnType<typeof vi.fn>
  let fetchRecent: ReturnType<typeof vi.fn>
  let changes: CalendarAccountStatus[][]

  function useProvider(type: CalendarProviderType, extra: Record<string, unknown> = {}): void {
    internals(cm).providers.set(type, {
      providerType: type,
      connect: vi.fn(),
      disconnect: vi.fn(async () => undefined),
      fetchAccountEmail: async () => 'e@example.test',
      fetchUpcomingEvents: fetchUpcoming,
      fetchRecentEvents: fetchRecent,
      restoreAccount: vi.fn(),
      ...extra
    })
  }

  beforeEach(() => {
    store.clear()
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    saved = new FakeSavedEvents()
    cm = new CalendarManager({ savedEvents: saved as unknown as SavedCalendarEventsStore })
    fetchUpcoming = vi.fn(async () => [])
    fetchRecent = vi.fn(async () => [])
    changes = []
    cm.onStatusChanged((statuses) => changes.push(statuses))
    useProvider('google')
    useProvider('microsoft')
    useProvider('local-outlook', { persistsLastGood: true })
    internals(cm).accounts = [account('g1')]
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    if (realPlatform) Object.defineProperty(process, 'platform', realPlatform)
  })

  describe('a temporary failure', () => {
    it.each([
      ['google', 'g1', new Error('Request failed with status code 503')],
      ['microsoft', 'm1', new Error('Microsoft Graph API error 429: slow down')],
      ['local-outlook', 'o1', new CalendarTransientError('Could not read events')]
    ] as const)(
      'keeps the last good events of a %s account and says they are out of date',
      async (provider, id, failure) => {
        internals(cm).accounts = [account(id, { provider })]
        const good = [event('keep', 1, 2, id), event('over', -2, -1, id)]
        fetchUpcoming.mockResolvedValueOnce(good)
        await cm.fetchAllUpcomingEvents()
        expect(cm.getAccountStatuses()).toEqual([])

        vi.setSystemTime(NOW + 30 * 60 * 1000)
        fetchUpcoming.mockRejectedValueOnce(failure)
        const events = await cm.fetchAllUpcomingEvents()

        // The event that ended is not served; the other is.
        expect(events.map((e) => e.externalId)).toEqual(['keep'])
        expect(cm.getAccountStatuses()).toEqual([
          {
            accountId: id,
            provider,
            reason: 'sync-failed',
            usingSavedCopy: true,
            syncedAt: NOW
          }
        ])
      }
    )

    it('drops events that ended while the copy was kept', async () => {
      fetchUpcoming.mockResolvedValueOnce([event('soon', 1, 2)])
      await cm.fetchAllUpcomingEvents()

      vi.setSystemTime(NOW + 3 * HOUR)
      fetchUpcoming.mockRejectedValueOnce(new Error('503'))

      await expect(cm.fetchAllUpcomingEvents()).resolves.toEqual([])
      expect(cm.getAccountStatuses()[0]).toMatchObject({ usingSavedCopy: true, syncedAt: NOW })
    })

    it('reports a failure with nothing to show as no copy, and keeps the account syncing', async () => {
      fetchUpcoming.mockRejectedValue(new Error('Request failed with status code 503'))

      await expect(cm.fetchAllUpcomingEvents()).resolves.toEqual([])
      expect(cm.getAccountStatuses()).toEqual([
        {
          accountId: 'g1',
          provider: 'google',
          reason: 'sync-failed',
          usingSavedCopy: false,
          syncedAt: null
        }
      ])
      expect(internals(cm).accounts[0].syncIssue).toBeUndefined()

      await cm.fetchAllUpcomingEvents()
      expect(fetchUpcoming).toHaveBeenCalledTimes(2)
    })

    it('reports Outlook being closed as outlook-closed, any other failure as sync-failed', async () => {
      internals(cm).accounts = [account('o1', { provider: 'local-outlook' })]
      const reasonFor = async (failure: Error): Promise<string | undefined> => {
        fetchUpcoming.mockRejectedValueOnce(failure)
        await cm.fetchAllUpcomingEvents()
        return cm.getAccountStatuses()[0]?.reason
      }

      expect(await reasonFor(new OutlookNotRunningError('closed'))).toBe('outlook-closed')
      expect(await reasonFor(new CalendarTransientError('COM timed out'))).toBe('sync-failed')
    })

    it('logs the error name only, without the account address or the message', async () => {
      fetchUpcoming.mockRejectedValue(new Error('503 for g1@example.test: secret detail'))

      await cm.fetchAllUpcomingEvents()

      const logged = JSON.stringify((console.warn as ReturnType<typeof vi.fn>).mock.calls)
      expect(logged).not.toContain('example.test')
      expect(logged).not.toContain('secret detail')
      expect(logAutodocFailure).not.toHaveBeenCalled()
    })

    it('clears the notice at the next successful sync and tells the listener once per change', async () => {
      fetchUpcoming.mockResolvedValueOnce([event('a', 1, 2)])
      await cm.fetchAllUpcomingEvents()
      fetchUpcoming.mockRejectedValue(new Error('503'))
      await cm.fetchAllUpcomingEvents()
      await cm.fetchAllUpcomingEvents()
      expect(changes).toHaveLength(1)
      expect(changes[0]).toHaveLength(1)

      fetchUpcoming.mockReset()
      fetchUpcoming.mockResolvedValue([event('b', 1, 2)])
      await cm.fetchAllUpcomingEvents()

      expect(cm.getAccountStatuses()).toEqual([])
      expect(changes).toHaveLength(2)
      expect(changes[1]).toEqual([])
    })
  })

  describe('Outlook window open but not attachable', () => {
    const o1 = (): CalendarAccount => account('o1', { provider: 'local-outlook' })
    const starting = (seconds?: number): OutlookStartingError =>
      new OutlookStartingError(undefined, { outlookRunningSeconds: seconds })

    beforeEach(() => {
      vi.useRealTimers()
      vi.useFakeTimers()
      vi.setSystemTime(NOW)
      internals(cm).accounts = [o1()]
    })

    async function seedGoodRead(): Promise<void> {
      fetchUpcoming.mockResolvedValueOnce([event('keep', 1, 2, 'o1')])
      await cm.fetchAllUpcomingEvents()
    }

    it('under a minute: keeps the events, shows no notice, and never says outlook-closed', async () => {
      await seedGoodRead()
      fetchUpcoming.mockRejectedValueOnce(starting(30))

      const events = await cm.fetchAllUpcomingEvents()

      expect(events.map((e) => e.externalId)).toEqual(['keep'])
      expect(cm.getAccountStatuses()).toEqual([])
      expect(changes).toEqual([])
    })

    it('under a minute: leaves an existing notice as it was', async () => {
      await seedGoodRead()
      fetchUpcoming.mockRejectedValueOnce(new CalendarTransientError('COM timed out'))
      await cm.fetchAllUpcomingEvents()
      fetchUpcoming.mockRejectedValueOnce(starting(10))

      await cm.fetchAllUpcomingEvents()

      expect(cm.getAccountStatuses()).toEqual([
        expect.objectContaining({ reason: 'sync-failed', usingSavedCopy: true })
      ])
    })

    it('over a minute: reports outlook-not-ready with the saved copy time, and tells the listener', async () => {
      await seedGoodRead()
      vi.setSystemTime(NOW + 10 * 60 * 1000)
      fetchUpcoming.mockRejectedValueOnce(starting(61))

      const events = await cm.fetchAllUpcomingEvents()

      expect(events.map((e) => e.externalId)).toEqual(['keep'])
      expect(cm.getAccountStatuses()).toEqual([
        {
          accountId: 'o1',
          provider: 'local-outlook',
          reason: 'outlook-not-ready',
          usingSavedCopy: true,
          syncedAt: NOW
        }
      ])
      expect(changes).toHaveLength(1)
      expect(internals(cm).accounts[0].syncIssue).toBeUndefined()
      // Reason and age bucket only.
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          context: { reason: 'outlook-not-ready', ageBucket: '61-300s' }
        })
      )
    })

    it('over a minute with no copy: reports no copy', async () => {
      fetchUpcoming.mockRejectedValueOnce(starting(500))

      await cm.fetchAllUpcomingEvents()

      expect(cm.getAccountStatuses()).toEqual([
        expect.objectContaining({
          reason: 'outlook-not-ready',
          usingSavedCopy: false,
          syncedAt: null
        })
      ])
    })

    it('unknown age: falls back to when AutoDoc first saw the starting error', async () => {
      fetchUpcoming.mockRejectedValue(starting())
      await cm.fetchAllUpcomingEvents()
      expect(cm.getAccountStatuses()).toEqual([])

      vi.setSystemTime(NOW + 59 * 1000)
      await cm.fetchAllUpcomingEvents()
      expect(cm.getAccountStatuses()).toEqual([])

      vi.setSystemTime(NOW + 61 * 1000)
      await cm.fetchAllUpcomingEvents()
      expect(cm.getAccountStatuses()).toEqual([
        expect.objectContaining({ reason: 'outlook-not-ready' })
      ])
    })

    it('unknown age: a success in between restarts the first-seen clock', async () => {
      fetchUpcoming.mockRejectedValueOnce(starting())
      await cm.fetchAllUpcomingEvents()
      vi.setSystemTime(NOW + 50 * 1000)
      fetchUpcoming.mockResolvedValueOnce([])
      await cm.fetchAllUpcomingEvents()
      vi.setSystemTime(NOW + 100 * 1000)
      fetchUpcoming.mockRejectedValueOnce(starting())

      await cm.fetchAllUpcomingEvents()

      expect(cm.getAccountStatuses()).toEqual([])
    })

    it('clears the notice at the next successful read', async () => {
      fetchUpcoming.mockRejectedValueOnce(starting(90))
      await cm.fetchAllUpcomingEvents()
      expect(cm.getAccountStatuses()).toHaveLength(1)

      fetchUpcoming.mockResolvedValueOnce([event('a', 1, 2, 'o1')])
      await cm.fetchAllUpcomingEvents()

      expect(cm.getAccountStatuses()).toEqual([])
      expect(changes.at(-1)).toEqual([])
    })

    it('forgets the notice when the account is disconnected', async () => {
      fetchUpcoming.mockRejectedValueOnce(starting(90))
      await cm.fetchAllUpcomingEvents()

      await cm.disconnect('o1')

      expect(cm.getAccountStatuses()).toEqual([])
    })

    describe('quick retry', () => {
      const SECOND = 1000

      it('reads only that account about every 20 seconds while it keeps starting', async () => {
        internals(cm).accounts = [account('g1'), o1()]
        fetchUpcoming.mockImplementation(async (id: string) => {
          if (id === 'o1') throw starting(10)
          return []
        })
        await cm.fetchAllUpcomingEvents()
        const calls = (id: string): number =>
          fetchUpcoming.mock.calls.filter((c) => c[0] === id).length
        expect(calls('o1')).toBe(1)

        await vi.advanceTimersByTimeAsync(19 * SECOND)
        expect(calls('o1')).toBe(1)
        await vi.advanceTimersByTimeAsync(1 * SECOND)
        expect(calls('o1')).toBe(2)
        await vi.advanceTimersByTimeAsync(20 * SECOND)
        expect(calls('o1')).toBe(3)
        expect(calls('g1')).toBe(1)
      })

      it('stops on success, after exactly one normal sync that updates the account', async () => {
        fetchUpcoming.mockRejectedValueOnce(starting(90))
        await cm.fetchAllUpcomingEvents()
        expect(cm.getAccountStatuses()).toHaveLength(1)
        fetchUpcoming.mockResolvedValue([event('a', 1, 2, 'o1')])

        await vi.advanceTimersByTimeAsync(20 * SECOND)

        // First read, the retry read, and the one sync that follows it.
        expect(fetchUpcoming).toHaveBeenCalledTimes(3)
        expect(cm.getAccountStatuses()).toEqual([])
        expect(vi.getTimerCount()).toBe(0)

        await vi.advanceTimersByTimeAsync(5 * 60 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(3)
      })

      it('publishes the events after a success when sync is running', async () => {
        const published: CalendarEvent[][] = []
        fetchUpcoming.mockRejectedValueOnce(starting(90))
        cm.startSync((events) => published.push(events))
        await vi.advanceTimersByTimeAsync(0)
        fetchUpcoming.mockResolvedValue([event('a', 1, 2, 'o1')])

        await vi.advanceTimersByTimeAsync(20 * SECOND)

        expect(published.at(-1)?.map((e) => e.externalId)).toEqual(['a'])
        cm.stopSync()
      })

      it('stops on disconnect', async () => {
        fetchUpcoming.mockRejectedValue(starting(10))
        await cm.fetchAllUpcomingEvents()
        await vi.advanceTimersByTimeAsync(20 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(1)

        await cm.disconnect('o1')

        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(5 * 60 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(2)
      })

      it('writes nothing and does not re-arm when disconnected during a retry read', async () => {
        await seedGoodRead()
        fetchUpcoming.mockRejectedValueOnce(starting(90))
        await cm.fetchAllUpcomingEvents()
        const slow = deferred<CalendarEvent[]>()
        fetchUpcoming.mockReturnValueOnce(slow.promise)
        await vi.advanceTimersByTimeAsync(20 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(3)

        await cm.disconnect('o1')
        changes.length = 0
        slow.reject(starting(90))
        await vi.advanceTimersByTimeAsync(0)

        expect(cm.getAccountStatuses()).toEqual([])
        expect(internals(cm).lastGood.has('o1')).toBe(false)
        expect(changes).toEqual([])
        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(5 * 60 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(3)
      })

      it('publishes nothing from a retry read that an account change overtook', async () => {
        const published: CalendarEvent[][] = []
        internals(cm).syncCallback = (events: CalendarEvent[]) => published.push(events)
        fetchUpcoming.mockRejectedValueOnce(starting(90))
        await cm.fetchAllUpcomingEvents()
        const slow = deferred<CalendarEvent[]>()
        fetchUpcoming.mockReturnValueOnce(slow.promise)
        await vi.advanceTimersByTimeAsync(20 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(2)

        internals(cm).accountRevision++
        slow.resolve([event('a', 1, 2, 'o1')])
        await vi.advanceTimersByTimeAsync(0)

        expect(published).toEqual([])
        expect(fetchUpcoming).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
      })

      it('stopSync cancels the retry chain', async () => {
        fetchUpcoming.mockRejectedValue(starting(10))
        await cm.fetchAllUpcomingEvents()
        expect(vi.getTimerCount()).toBe(1)

        cm.stopSync()

        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(5 * 60 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(1)
      })

      it('forgets the streak and the chain of an account that reconnecting replaces', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
        internals(cm).accounts = [account(LOCAL_ID, { provider: 'local-outlook' })]
        fetchUpcoming.mockRejectedValue(starting(10))
        await cm.fetchAllUpcomingEvents()
        expect(vi.getTimerCount()).toBe(1)
        const replacement = account('22222222-2222-4333-8444-555555555555', {
          provider: 'local-outlook',
          email: `${LOCAL_ID}@example.test`
        })
        useProvider('local-outlook', {
          persistsLastGood: true,
          connect: vi.fn(async () => replacement)
        })

        await cm.connect('local-outlook')

        expect(vi.getTimerCount()).toBe(0)
        expect(internals(cm).startingFirstSeen.has(LOCAL_ID)).toBe(false)
      })

      it('a successful retry gets a sync that started after the read, not an older one', async () => {
        const published: CalendarEvent[][] = []
        internals(cm).syncCallback = (events: CalendarEvent[]) => published.push(events)
        internals(cm).accounts = [account('g1'), o1()]
        let googleCalls = 0
        let outlookCalls = 0
        const slowGoogle = deferred<CalendarEvent[]>()
        fetchUpcoming.mockImplementation(async (id: string) => {
          if (id === 'g1') return ++googleCalls === 2 ? slowGoogle.promise : []
          // The first two reads fail; later ones succeed.
          if (++outlookCalls <= 2) throw starting(90)
          return [event('a', 1, 2, 'o1')]
        })
        await cm.fetchAllUpcomingEvents() // arms the retry
        const older = cm.fetchAllUpcomingEvents() // Outlook fails again; Google still pending

        await vi.advanceTimersByTimeAsync(20 * SECOND) // retry read succeeds
        slowGoogle.resolve([])
        await older
        await vi.advanceTimersByTimeAsync(0)

        expect(published.at(-1)?.map((e) => e.externalId)).toEqual(['a'])
        expect(cm.getAccountStatuses()).toEqual([])
      })

      it('stops when the result is no longer a starting error', async () => {
        fetchUpcoming.mockRejectedValueOnce(starting(10))
        await cm.fetchAllUpcomingEvents()
        fetchUpcoming.mockRejectedValue(new OutlookNotRunningError('closed'))

        await vi.advanceTimersByTimeAsync(20 * SECOND)
        const calls = fetchUpcoming.mock.calls.length
        expect(cm.getAccountStatuses()[0]).toMatchObject({ reason: 'outlook-closed' })

        await vi.advanceTimersByTimeAsync(5 * 60 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(calls)
      })

      it('gives up after 15 minutes and leaves the normal cycle', async () => {
        fetchUpcoming.mockRejectedValue(starting(10))
        await cm.fetchAllUpcomingEvents()

        await vi.advanceTimersByTimeAsync(15 * 60 * SECOND + 20 * SECOND)
        const calls = fetchUpcoming.mock.calls.length
        expect(calls).toBeGreaterThan(40)
        expect(calls).toBeLessThanOrEqual(47)

        await vi.advanceTimersByTimeAsync(10 * 60 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(calls)

        // A normal sync still reads, and does not restart the quick retry.
        await cm.fetchAllUpcomingEvents()
        await vi.advanceTimersByTimeAsync(5 * 60 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(calls + 1)
      })

      it('never starts a second read while one is in flight', async () => {
        fetchUpcoming.mockRejectedValueOnce(starting(10))
        await cm.fetchAllUpcomingEvents()
        const slow = deferred<CalendarEvent[]>()
        fetchUpcoming.mockReturnValueOnce(slow.promise)

        await vi.advanceTimersByTimeAsync(20 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(2)

        // Neither more ticks nor a full sync start another read.
        await vi.advanceTimersByTimeAsync(60 * SECOND)
        const shared = cm.fetchAllUpcomingEvents()
        expect(fetchUpcoming).toHaveBeenCalledTimes(2)

        fetchUpcoming.mockRejectedValue(starting(10))
        slow.reject(starting(10))
        await shared
        expect(fetchUpcoming).toHaveBeenCalledTimes(2)

        await vi.advanceTimersByTimeAsync(20 * SECOND)
        expect(fetchUpcoming).toHaveBeenCalledTimes(3)
      })

      it('does not keep the app from quitting', async () => {
        const unref = vi.fn()
        const realSetTimeout = globalThis.setTimeout
        const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
          fn: () => void,
          ms?: number
        ) => {
          const handle = realSetTimeout(fn, ms) as unknown as { unref?: () => void }
          const original = handle.unref?.bind(handle)
          handle.unref = () => {
            unref()
            return original?.() as never
          }
          return handle
        }) as unknown as typeof setTimeout)
        fetchUpcoming.mockRejectedValue(starting(10))

        await cm.fetchAllUpcomingEvents()

        expect(unref).toHaveBeenCalled()
        spy.mockRestore()
        cm.stopSync()
      })
    })
  })

  describe('a failure that is not temporary', () => {
    it('drops the events and forgets the copy, as before', async () => {
      fetchUpcoming.mockResolvedValueOnce([event('a', 1, 2)])
      await cm.fetchAllUpcomingEvents()
      fetchUpcoming.mockRejectedValueOnce(new Error('Quota exceeded'))
      await expect(cm.fetchAllUpcomingEvents()).resolves.toEqual([])
      expect(logAutodocFailure).toHaveBeenCalledTimes(1)

      // A later temporary failure must not bring the old copy back.
      fetchUpcoming.mockRejectedValueOnce(new Error('503'))
      await expect(cm.fetchAllUpcomingEvents()).resolves.toEqual([])
      expect(cm.getAccountStatuses()[0]).toMatchObject({ usingSavedCopy: false, syncedAt: null })
    })

    it.each([
      ['reconnect-required', new ReconnectRequiredCalendarAuthError('reconnect')],
      ['unsupported-mailbox', new UnsupportedCalendarAccountError('unsupported')]
    ] as const)(
      'clears the copy and the notice for %s, so none sticks while the account is excluded',
      async (issue, failure) => {
        fetchUpcoming.mockResolvedValueOnce([event('a', 1, 2)])
        await cm.fetchAllUpcomingEvents()
        fetchUpcoming.mockRejectedValueOnce(new Error('503'))
        await cm.fetchAllUpcomingEvents()
        expect(cm.getAccountStatuses()).toHaveLength(1)

        fetchUpcoming.mockRejectedValueOnce(failure)
        await cm.fetchAllUpcomingEvents()

        expect(internals(cm).accounts[0].syncIssue).toBe(issue)
        expect(cm.getAccountStatuses()).toEqual([])
        expect(internals(cm).lastGood.has('g1')).toBe(false)
        expect(changes.at(-1)).toEqual([])
      }
    )

    it('clears the copy and the notice of an account that no longer syncs', async () => {
      fetchUpcoming.mockResolvedValueOnce([event('a', 1, 2)])
      await cm.fetchAllUpcomingEvents()
      fetchUpcoming.mockRejectedValueOnce(new Error('503'))
      await cm.fetchAllUpcomingEvents()

      internals(cm).accounts = [{ ...internals(cm).accounts[0], syncIssue: 'reconnect-required' }]
      await cm.fetchAllUpcomingEvents()

      expect(internals(cm).lastGood.has('g1')).toBe(false)
      expect(cm.getAccountStatuses()).toEqual([])
      expect(changes.at(-1)).toEqual([])
    })

    it('deletes a Local Outlook saved copy when the account needs reconnecting', async () => {
      internals(cm).accounts = [account(LOCAL_ID, { provider: 'local-outlook' })]
      fetchUpcoming.mockResolvedValueOnce([event('a', 1, 2, LOCAL_ID)])
      await cm.fetchAllUpcomingEvents()
      fetchUpcoming.mockRejectedValueOnce(new ReconnectRequiredCalendarAuthError('mismatch'))

      await cm.fetchAllUpcomingEvents()

      expect(saved.remove).toHaveBeenCalledWith(LOCAL_ID, { permanent: false })
    })
  })

  describe('a missing Google primary calendar', () => {
    it('keeps the other calendars, reports the status, and keeps syncing without failure reports', async () => {
      fetchUpcoming.mockRejectedValue(
        new GooglePrimaryCalendarMissingError('missing', [event('other', 1, 2)])
      )

      const first = await cm.fetchAllUpcomingEvents()
      const second = await cm.fetchAllUpcomingEvents()

      expect(first.map((e) => e.externalId)).toEqual(['other'])
      expect(second).toHaveLength(1)
      expect(cm.getAccountStatuses()).toEqual([
        {
          accountId: 'g1',
          provider: 'google',
          reason: 'primary-missing',
          usingSavedCopy: false,
          syncedAt: null
        }
      ])
      expect(internals(cm).accounts[0].syncIssue).toBeUndefined()
      expect(fetchUpcoming).toHaveBeenCalledTimes(2)
      // Expected and repeating: not a failure, and logged once per change.
      expect(logAutodocFailure).not.toHaveBeenCalled()
      expect(console.error).not.toHaveBeenCalled()
      expect(logAutodocEvent).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(logAutodocEvent.mock.calls)).not.toContain('example.test')
    })

    it('clears when the primary calendar is readable again', async () => {
      fetchUpcoming.mockRejectedValueOnce(new GooglePrimaryCalendarMissingError('missing', []))
      await cm.fetchAllUpcomingEvents()
      fetchUpcoming.mockResolvedValueOnce([event('a', 1, 2)])
      await cm.fetchAllUpcomingEvents()

      expect(cm.getAccountStatuses()).toEqual([])
    })
  })

  describe('recent events', () => {
    it('never sets or changes a status', async () => {
      fetchRecent.mockRejectedValueOnce(new Error('503'))
      await cm.fetchAllRecentEvents(7)
      fetchRecent.mockRejectedValueOnce(new GooglePrimaryCalendarMissingError('missing', []))
      await cm.fetchAllRecentEvents(7)

      expect(cm.getAccountStatuses()).toEqual([])
      expect(changes).toEqual([])
    })
  })

  describe('calendar choice and account changes', () => {
    function useChoosableProvider(): void {
      useProvider('google', {
        listCalendars: vi.fn(async () => ({ status: 'ok', calendars: [], selectedIds: [] }))
      })
    }

    it('never serves a copy read under an earlier calendar choice', async () => {
      useChoosableProvider()
      fetchUpcoming.mockResolvedValueOnce([event('old', 1, 2)])
      await cm.fetchAllUpcomingEvents()

      await cm.setSelectedCalendars('g1', ['work'])
      fetchUpcoming.mockRejectedValueOnce(new Error('503'))

      await expect(cm.fetchAllUpcomingEvents()).resolves.toEqual([])
      expect(cm.getAccountStatuses()[0]).toMatchObject({ usingSavedCopy: false, syncedAt: null })
    })

    it('does not store a read that finishes after the choice changed', async () => {
      useChoosableProvider()
      const slow = deferred<CalendarEvent[]>()
      fetchUpcoming.mockReturnValueOnce(slow.promise)
      const stale = cm.fetchAllUpcomingEvents()

      await cm.setSelectedCalendars('g1', ['work'])
      slow.resolve([event('old-choice', 1, 2)])
      await stale

      expect(internals(cm).lastGood.has('g1')).toBe(false)
      fetchUpcoming.mockRejectedValueOnce(new Error('503'))
      await expect(cm.fetchAllUpcomingEvents()).resolves.toEqual([])
    })

    it('keeps other accounts copies when an unrelated account is disconnected', async () => {
      internals(cm).accounts = [account('g1'), account('m2', { provider: 'microsoft' })]
      fetchUpcoming.mockImplementation(async (id: string) => [event(`e-${id}`, 1, 2, id)])
      await cm.fetchAllUpcomingEvents()

      await cm.disconnect('m2')
      fetchUpcoming.mockRejectedValue(new Error('503'))
      const events = await cm.fetchAllUpcomingEvents()

      expect(events.map((e) => e.externalId)).toEqual(['e-g1'])
    })

    it('writes no notice and no copy from a fetch that a later change overtook', async () => {
      internals(cm).accounts = [account('g1'), account('m2', { provider: 'microsoft' })]
      const slow = deferred<CalendarEvent[]>()
      fetchUpcoming.mockImplementation(async (id: string) => {
        if (id === 'g1') return slow.promise
        return []
      })
      const stale = cm.fetchAllUpcomingEvents()

      await cm.disconnect('m2') // bumps the account revision mid-fetch
      slow.reject(new Error('503'))
      await stale

      expect(cm.getAccountStatuses()).toEqual([])
      expect(changes).toEqual([])
    })

    it('forgets the notice when the account is disconnected', async () => {
      fetchUpcoming.mockRejectedValueOnce(new Error('503'))
      await cm.fetchAllUpcomingEvents()
      expect(changes).toHaveLength(1)

      await cm.disconnect('g1')

      expect(cm.getAccountStatuses()).toEqual([])
      expect(changes.at(-1)).toEqual([])
    })
  })

  describe('saved copy of a provider that persists', () => {
    beforeEach(() => {
      internals(cm).accounts = [account(LOCAL_ID, { provider: 'local-outlook' })]
    })

    it('saves every successful read, and no read of a provider that does not persist', async () => {
      const events = [event('a', 1, 2, LOCAL_ID)]
      fetchUpcoming.mockResolvedValueOnce(events)
      await cm.fetchAllUpcomingEvents()
      expect(saved.save).toHaveBeenCalledWith(LOCAL_ID, events, NOW)

      saved.save.mockClear()
      internals(cm).accounts = [account('g1')]
      fetchUpcoming.mockResolvedValueOnce([event('g', 1, 2)])
      await cm.fetchAllUpcomingEvents()
      expect(saved.save).not.toHaveBeenCalled()
    })

    it('does not save a failed read', async () => {
      fetchUpcoming.mockRejectedValueOnce(new OutlookNotRunningError('closed'))
      await cm.fetchAllUpcomingEvents()
      expect(saved.save).not.toHaveBeenCalled()
    })

    it.each(['win32', 'darwin'] as const)(
      'restores the saved copy at startup and serves it while Outlook is closed (%s)',
      async (platform) => {
        Object.defineProperty(process, 'platform', { value: platform, configurable: true })
        store.set('accounts', [account(LOCAL_ID, { provider: 'local-outlook' })])
        saved.saved.set(LOCAL_ID, {
          syncedAt: NOW - 2 * HOUR,
          events: [event('later', 1, 2, LOCAL_ID), event('over', -3, -1, LOCAL_ID)]
        })
        const fresh = new CalendarManager({
          savedEvents: saved as unknown as SavedCalendarEventsStore
        })
        internals(fresh).providers = internals(cm).providers
        const published: CalendarAccountStatus[][] = []
        fresh.onStatusChanged((s) => published.push(s))

        await fresh.initialize()
        // Nothing is shown or reported before the first sync.
        expect(published).toEqual([])
        expect(fresh.getAccountStatuses()).toEqual([])

        fetchUpcoming.mockRejectedValueOnce(new OutlookNotRunningError('closed'))
        const events = await fresh.fetchAllUpcomingEvents()

        expect(events.map((e) => e.externalId)).toEqual(['later'])
        expect(fresh.getAccountStatuses()).toEqual([
          {
            accountId: LOCAL_ID,
            provider: 'local-outlook',
            reason: 'outlook-closed',
            usingSavedCopy: true,
            syncedAt: NOW - 2 * HOUR
          }
        ])
        expect(saved.sweep).toHaveBeenCalledWith(new Set([LOCAL_ID]))
      }
    )

    it('replaces the restored copy at the first successful read', async () => {
      store.set('accounts', [account(LOCAL_ID, { provider: 'local-outlook' })])
      saved.saved.set(LOCAL_ID, { syncedAt: NOW - HOUR, events: [event('old', 1, 2, LOCAL_ID)] })
      const fresh = new CalendarManager({
        savedEvents: saved as unknown as SavedCalendarEventsStore
      })
      internals(fresh).providers = internals(cm).providers
      await fresh.initialize()

      fetchUpcoming.mockResolvedValueOnce([event('new', 1, 2, LOCAL_ID)])
      const events = await fresh.fetchAllUpcomingEvents()

      expect(events.map((e) => e.externalId)).toEqual(['new'])
      expect(fresh.getAccountStatuses()).toEqual([])
      expect(saved.save).toHaveBeenCalledWith(LOCAL_ID, expect.any(Array), NOW)
    })

    it('does not restore a copy for an account that no longer syncs, and sweeps it', async () => {
      store.set('accounts', [
        account(LOCAL_ID, { provider: 'local-outlook', syncIssue: 'reconnect-required' })
      ])
      saved.saved.set(LOCAL_ID, { syncedAt: NOW, events: [event('a', 1, 2, LOCAL_ID)] })
      const fresh = new CalendarManager({
        savedEvents: saved as unknown as SavedCalendarEventsStore
      })
      internals(fresh).providers = internals(cm).providers

      await fresh.initialize()

      expect(saved.load).not.toHaveBeenCalled()
      expect(saved.sweep).toHaveBeenCalledWith(new Set())
    })

    it('deletes the saved copy when the account is disconnected', async () => {
      await cm.disconnect(LOCAL_ID)
      expect(saved.remove).toHaveBeenCalledWith(LOCAL_ID, { permanent: true })
    })

    it('does not bring the copy back when a read finishes while the account is disconnecting', async () => {
      const slowRead = deferred<CalendarEvent[]>()
      fetchUpcoming.mockReturnValueOnce(slowRead.promise)
      const readInFlight = cm.fetchAllUpcomingEvents()
      const slowDisconnect = deferred<void>()
      useProvider('local-outlook', {
        persistsLastGood: true,
        disconnect: vi.fn(() => slowDisconnect.promise)
      })

      const disconnecting = cm.disconnect(LOCAL_ID)
      slowRead.resolve([event('late', 1, 2, LOCAL_ID)])
      await readInFlight
      slowDisconnect.resolve()
      await disconnecting

      expect(saved.save).not.toHaveBeenCalled()
      expect(internals(cm).lastGood.has(LOCAL_ID)).toBe(false)
    })

    it('deletes the old account copy when reconnecting replaces the account', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      const replacement = account('22222222-2222-4333-8444-555555555555', {
        provider: 'local-outlook'
      })
      useProvider('local-outlook', {
        persistsLastGood: true,
        connect: vi.fn(async () => replacement)
      })
      internals(cm).accounts = [
        account(LOCAL_ID, { provider: 'local-outlook', email: replacement.email })
      ]

      await cm.connect('local-outlook')

      expect(saved.remove).toHaveBeenCalledWith(LOCAL_ID, { permanent: true })
    })
  })
})
