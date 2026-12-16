import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarManager } from '../calendar-manager'
import type { SavedCalendarEventsStore } from '../calendar-saved-events'
import type { MacCalendarRaw, MacEventRaw } from '../mac-calendar-helper'
import { ReconnectRequiredCalendarAuthError } from '../calendar-error-classification'
import type { CalendarAccount, CalendarEvent } from '../../../shared/types'

// Host-independent: the helper wrapper is mocked and the platform is set by each test, so these
// run the same on macOS and Windows. The helper binary is never started.
const { store, helper, logAutodocEvent, hasTokens, captureMessage, migrateLegacyTokens } =
  vi.hoisted(() => ({
    store: new Map<string, unknown>(),
    captureMessage: vi.fn(),
    migrateLegacyTokens: vi.fn((): string | null => null),
    logAutodocEvent: vi.fn(),
    hasTokens: vi.fn(() => false),
    helper: {
      isAvailable: vi.fn(() => true),
      status: vi.fn(),
      requestAccess: vi.fn(),
      cancelAccessRequest: vi.fn(),
      listCalendars: vi.fn(),
      events: vi.fn()
    }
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
  migrateLegacyTokens,
  hasTokensForAccount: hasTokens,
  loadTokensForAccount: () => null
}))
vi.mock('../sentry-reporter', () => ({ captureMessage }))
vi.mock('../autodoc-log', () => ({ logAutodocFailure: vi.fn(), logAutodocEvent }))
vi.mock('../mac-calendar-helper', async () => {
  const actual =
    await vi.importActual<typeof import('../mac-calendar-helper')>('../mac-calendar-helper')
  return { ...actual, macCalendarHelper: helper }
})

import { MacosCalendarProvider } from '../macos-calendar'
import { MacCalendarHelperError } from '../mac-calendar-helper'

const NOW = Date.parse('2026-12-08T12:00:00Z')
const HOUR = 60 * 60 * 1000
const MAC_ID = '11111111-2222-4333-8444-555555555555'

interface ManagerInternals {
  providers: Map<string, unknown>
  accounts: CalendarAccount[]
  accountRevision: number
}

function internals(cm: CalendarManager): ManagerInternals {
  return cm as unknown as ManagerInternals
}

function macAccount(id: string, extra: Partial<CalendarAccount> = {}): CalendarAccount {
  return { id, provider: 'macos-calendar', email: '', connectedAt: 1, ...extra }
}

function calendar(id: string, overrides: Partial<MacCalendarRaw> = {}): MacCalendarRaw {
  return {
    id,
    title: `Calendar ${id}`,
    color: null,
    type: 2,
    sourceId: 'src-1',
    sourceTitle: 'Source',
    sourceType: 1,
    allowsContentModifications: true,
    isSubscribed: false,
    ...overrides
  }
}

function macEvent(id: string, overrides: Partial<MacEventRaw> = {}): MacEventRaw {
  return {
    eventIdentifier: id,
    externalIdentifier: `${id}@example.test`,
    calendarId: 'cal-a',
    title: `Meeting ${id}`,
    startMs: NOW + HOUR,
    endMs: NOW + 2 * HOUR,
    occurrenceMs: null,
    isAllDay: false,
    isRecurring: false,
    status: 'confirmed',
    url: null,
    location: null,
    notes: null,
    attendees: [],
    ...overrides
  }
}

class FakeSavedEvents {
  load = vi.fn(async () => null)
  save = vi.fn(async () => undefined)
  remove = vi.fn(async () => undefined)
  sweep = vi.fn(async () => undefined)
}

const realPlatform = process.platform
function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

function newManager(): CalendarManager {
  return new CalendarManager({
    savedEvents: new FakeSavedEvents() as unknown as SavedCalendarEventsStore
  })
}

describe('CalendarManager with macOS Calendar (local)', () => {
  let cm: CalendarManager

  beforeEach(() => {
    store.clear()
    vi.clearAllMocks()
    hasTokens.mockReturnValue(false)
    migrateLegacyTokens.mockReturnValue(null)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    setPlatform('darwin')
    helper.status.mockResolvedValue({ authorization: 'full' })
    helper.listCalendars.mockResolvedValue({
      authorization: 'full',
      calendars: [calendar('cal-a'), calendar('cal-b')]
    })
    helper.events.mockResolvedValue({ authorization: 'full', events: [] })
    cm = newManager()
  })

  afterEach(() => {
    cm.stopSync()
    vi.useRealTimers()
    vi.restoreAllMocks()
    setPlatform(realPlatform)
  })

  describe('registration and identity', () => {
    it('registers the provider, so connect finds it and other providers are not asked first', async () => {
      expect(internals(cm).providers.get('macos-calendar')).toBeInstanceOf(MacosCalendarProvider)

      const account = await cm.connect('macos-calendar')

      expect(account).toMatchObject({ provider: 'macos-calendar', email: '' })
      expect(cm.getAccounts()).toHaveLength(1)
    })

    it('replaces the account on reconnect and carries the calendar choice over', async () => {
      internals(cm).accounts = [macAccount('old-id', { selectedCalendarIds: ['cal-b'] })]

      const account = await cm.connect('macos-calendar')

      expect(cm.getAccounts()).toHaveLength(1)
      expect(cm.getAccounts()[0].id).toBe(account.id)
      expect(account.id).not.toBe('old-id')
      // The connect defaults would have been both owned calendars.
      expect(account.selectedCalendarIds).toEqual(['cal-b'])
    })

    it('clears a reconnect-required issue by reconnecting', async () => {
      internals(cm).accounts = [macAccount('old-id', { syncIssue: 'reconnect-required' })]

      await cm.connect('macos-calendar')

      expect(cm.getAccounts()).toHaveLength(1)
      expect(cm.getAccounts()[0].syncIssue).toBeUndefined()
    })

    it.each(['win32', 'linux'] as const)(
      'refuses to connect on %s before touching the provider or the helper',
      async (platform) => {
        setPlatform(platform)
        const provider = internals(cm).providers.get('macos-calendar') as MacosCalendarProvider
        const connect = vi.spyOn(provider, 'connect')

        await expect(cm.connect('macos-calendar')).rejects.toThrow(
          'macOS Calendar (local) is only available on a Mac.'
        )

        expect(connect).not.toHaveBeenCalled()
        expect(helper.status).not.toHaveBeenCalled()
        expect(cm.getAccounts()).toEqual([])
      }
    )
  })

  describe('restart', () => {
    it('keeps a saved macOS account that has no OAuth tokens, and does not look up its email', async () => {
      store.set('accounts', [macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })])
      const fresh = newManager()
      const provider = internals(fresh).providers.get('macos-calendar') as MacosCalendarProvider
      const fetchEmail = vi.spyOn(provider, 'fetchAccountEmail')

      const accounts = await fresh.initialize()

      expect(accounts).toEqual([macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })])
      expect(fetchEmail).not.toHaveBeenCalled()
      // Nothing about the account changed, so the saved record is left alone.
      expect(store.get('accounts')).toEqual([
        macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })
      ])
    })

    it('still drops a Google account whose tokens are gone', async () => {
      store.set('accounts', [
        { id: 'g1', provider: 'google', email: 'g@example.test', connectedAt: 1 },
        macAccount(MAC_ID)
      ])
      const fresh = newManager()

      const accounts = await fresh.initialize()

      expect(accounts.map((a) => a.provider)).toEqual(['macos-calendar'])
    })

    it.each(['win32', 'linux'] as const)(
      'neither shows nor syncs a saved macOS account on %s, and keeps it in the store',
      async (platform) => {
        setPlatform(platform)
        // The Google account has no tokens and is dropped, which makes the manager save.
        store.set('accounts', [
          { id: 'g1', provider: 'google', email: 'g@example.test', connectedAt: 1 },
          macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })
        ])
        const fresh = newManager()

        const accounts = await fresh.initialize()
        const events = await fresh.fetchAllUpcomingEvents()

        expect(accounts).toEqual([])
        expect(fresh.getAccounts()).toEqual([])
        expect(events).toEqual([])
        expect(helper.events).not.toHaveBeenCalled()
        expect(helper.status).not.toHaveBeenCalled()
        expect(store.get('accounts')).toEqual([
          macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })
        ])
      }
    )

    it('keeps the hidden account in the store when another account is added', async () => {
      setPlatform('win32')
      store.set('accounts', [macAccount(MAC_ID)])
      const fresh = newManager()
      await fresh.initialize()
      const provider = {
        providerType: 'google',
        connect: async () => ({
          id: 'g2',
          provider: 'google',
          email: 'g@example.test',
          connectedAt: 2
        }),
        disconnect: vi.fn(),
        fetchUpcomingEvents: vi.fn(async () => []),
        fetchRecentEvents: vi.fn(async () => [])
      }
      internals(fresh).providers.set('google', provider)

      await fresh.connect('google')

      expect((store.get('accounts') as CalendarAccount[]).map((a) => a.id)).toEqual(['g2', MAC_ID])
    })

    it('collapses two saved macOS accounts into one', async () => {
      store.set('accounts', [macAccount('first'), macAccount('second', { connectedAt: 2 })])
      const fresh = newManager()

      const accounts = await fresh.initialize()

      expect(accounts.map((a) => a.id)).toEqual(['second'])
    })
  })

  describe('reading events', () => {
    it('maps macOS events with the attendance fields, ready for meeting selection', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })]
      helper.events.mockResolvedValue({
        authorization: 'full',
        events: [
          macEvent('one', {
            organizerIsCurrentUser: true,
            currentUserStatus: 'accepted',
            attendeeCount: 2,
            calendarType: 2,
            calendarSourceType: 1,
            calendarIsSubscribed: false,
            calendarAllowsContentModifications: true,
            attendees: [
              { email: 'me@example.test', name: null, isCurrentUser: true, status: 'accepted' },
              { email: 'you@example.test', name: null, isCurrentUser: false, status: 'pending' }
            ]
          })
        ]
      })

      const events = await cm.fetchAllUpcomingEvents()

      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        provider: 'macos-calendar',
        accountId: MAC_ID,
        selfResponse: 'accepted',
        isOrganizer: true
      })
    })

    it('reads nothing when none of the chosen calendars exists any more, and never falls back to defaults', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['gone-1', 'gone-2'] })]
      helper.events.mockResolvedValue({ authorization: 'full', events: [], missingCalendars: 2 })

      const events = await cm.fetchAllUpcomingEvents()

      expect(events).toEqual([])
      expect(helper.events).toHaveBeenCalledTimes(1)
      expect(helper.events.mock.calls[0][2]).toEqual(['gone-1', 'gone-2'])
      // The defaults were never looked up.
      expect(helper.listCalendars).not.toHaveBeenCalled()
    })

    it('reports calendars-changed while none of the choice exists, and clears it when one comes back', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['gone-1', 'gone-2'] })]
      const pushed: unknown[][] = []
      cm.onStatusChanged((statuses) => pushed.push(statuses))
      helper.events.mockResolvedValue({ authorization: 'full', events: [], missingCalendars: 2 })

      await cm.fetchAllUpcomingEvents()

      expect(cm.getAccountStatuses()).toEqual([
        {
          accountId: MAC_ID,
          provider: 'macos-calendar',
          reason: 'calendars-changed',
          usingSavedCopy: false,
          syncedAt: null
        }
      ])
      expect(pushed).toHaveLength(1)

      // One of the chosen calendars exists again: the notice goes away.
      helper.events.mockResolvedValue({ authorization: 'full', events: [], missingCalendars: 1 })
      await cm.fetchAllUpcomingEvents()
      expect(cm.getAccountStatuses()).toEqual([])
      expect(pushed).toHaveLength(2)
    })

    it('ignores a stale read that finds the old choice gone after the user chose again', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['gone'] })]
      type Events = Awaited<ReturnType<typeof helper.events>>
      let finishStale!: (value: Events) => void
      let finishNew!: (value: Events) => void
      helper.events
        .mockImplementationOnce(() => new Promise<Events>((resolve) => (finishStale = resolve)))
        .mockImplementationOnce(() => new Promise<Events>((resolve) => (finishNew = resolve)))

      const stale = cm.fetchAllUpcomingEvents()
      await vi.waitFor(() => expect(helper.events).toHaveBeenCalledTimes(1))
      await cm.setSelectedCalendars(MAC_ID, ['cal-a'])
      const fresh = cm.fetchAllUpcomingEvents()
      await vi.waitFor(() => expect(helper.events).toHaveBeenCalledTimes(2))

      // The stale read ends first, finding nothing of the old choice; the new read still works.
      finishStale({ authorization: 'full', events: [], missingCalendars: 1 })
      await stale
      finishNew({ authorization: 'full', events: [macEvent('one')], missingCalendars: 0 })
      const events = await fresh

      expect(events.map((e) => e.externalId)).toEqual(['one'])
      expect(cm.getAccountStatuses()).toEqual([])
    })

    it('does not report calendars-changed when only part of the choice is gone', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['gone', 'cal-a'] })]
      helper.events.mockResolvedValue({
        authorization: 'full',
        events: [macEvent('one')],
        missingCalendars: 1
      })

      await cm.fetchAllUpcomingEvents()

      expect(cm.getAccountStatuses()).toEqual([])
    })

    it('clears calendars-changed as soon as the user chooses again', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['gone'] })]
      helper.events.mockResolvedValue({ authorization: 'full', events: [], missingCalendars: 1 })
      await cm.fetchAllUpcomingEvents()
      expect(cm.getAccountStatuses()).toHaveLength(1)
      const pushed: unknown[][] = []
      cm.onStatusChanged((statuses) => pushed.push(statuses))

      await cm.setSelectedCalendars(MAC_ID, ['cal-a'])

      expect(cm.getAccountStatuses()).toEqual([])
      expect(pushed).toEqual([[]])
    })
  })

  describe('listing calendars when the saved choice is gone', () => {
    it('says so, ticks nothing, and leaves the saved choice and the revision alone', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['gone-1', 'gone-2'] })]
      const revision = cm.getAccountRevision()

      const result = await cm.listCalendars(MAC_ID)

      expect(result).toMatchObject({ status: 'ok', selectedIds: [], savedChoiceGone: true })
      expect(result.status === 'ok' && result.calendars.map((c) => c.id)).toEqual([
        'cal-a',
        'cal-b'
      ])
      expect(cm.getAccounts()[0].selectedCalendarIds).toEqual(['gone-1', 'gone-2'])
      expect(cm.getAccountRevision()).toBe(revision)
      // Only the calendar names were saved; the choice is untouched.
      expect(store.get('accounts')).toEqual([
        expect.objectContaining({ selectedCalendarIds: ['gone-1', 'gone-2'] })
      ])
    })

    it('returns only what still exists, without the flag, when part of the choice is left', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['gone', 'cal-b'] })]

      const result = await cm.listCalendars(MAC_ID)

      expect(result).toMatchObject({ status: 'ok', selectedIds: ['cal-b'] })
      expect(result).not.toHaveProperty('savedChoiceGone')
    })

    it('does not flag an account that has not chosen yet', async () => {
      internals(cm).accounts = [macAccount(MAC_ID)]

      const result = await cm.listCalendars(MAC_ID)

      expect(result).toMatchObject({ status: 'ok', selectedIds: ['cal-a', 'cal-b'] })
      expect(result).not.toHaveProperty('savedChoiceGone')
    })

    it('clears the flag once the user chooses again', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['gone'] })]

      await cm.setSelectedCalendars(MAC_ID, ['cal-a'])
      const result = await cm.listCalendars(MAC_ID)

      expect(result).toMatchObject({ status: 'ok', selectedIds: ['cal-a'] })
      expect(result).not.toHaveProperty('savedChoiceGone')
    })
  })

  describe('access turned off and back on', () => {
    it('marks the account reconnect-required when access is turned off, and tells the renderer', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })]
      const pushed: CalendarAccount[][] = []
      cm.onAccountsChanged((accounts) => pushed.push(accounts))
      helper.events.mockResolvedValue({ authorization: 'denied' })

      const events = await cm.fetchAllUpcomingEvents()

      expect(events).toEqual([])
      expect(cm.getAccounts()[0].syncIssue).toBe('reconnect-required')
      expect(pushed).toHaveLength(1)
      expect(pushed[0][0].syncIssue).toBe('reconnect-required')
    })

    it('keeps the last good events and shows a notice when the helper fails briefly', async () => {
      internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })]
      helper.events.mockResolvedValueOnce({ authorization: 'full', events: [macEvent('one')] })
      await cm.fetchAllUpcomingEvents()

      helper.events.mockRejectedValueOnce(new MacCalendarHelperError('events', 'timeout'))
      const events = await cm.fetchAllUpcomingEvents()

      expect(events.map((e) => e.externalId)).toEqual(['one'])
      expect(cm.getAccounts()[0].syncIssue).toBeUndefined()
      expect(cm.getAccountStatuses()).toEqual([
        {
          accountId: MAC_ID,
          provider: 'macos-calendar',
          reason: 'sync-failed',
          usingSavedCopy: true,
          syncedAt: NOW
        }
      ])
    })

    it('saves no copy to disk for macOS events', async () => {
      const saved = new FakeSavedEvents()
      const manager = new CalendarManager({
        savedEvents: saved as unknown as SavedCalendarEventsStore
      })
      internals(manager).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })]
      helper.events.mockResolvedValue({ authorization: 'full', events: [macEvent('one')] })

      await manager.fetchAllUpcomingEvents()

      expect(saved.save).not.toHaveBeenCalled()
    })

    describe('recovery', () => {
      beforeEach(() => {
        internals(cm).accounts = [
          macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'], syncIssue: 'reconnect-required' })
        ]
        helper.events.mockResolvedValue({ authorization: 'full', events: [macEvent('one')] })
      })

      it('resumes by itself when access works again: clears the issue, bumps the revision, tells the renderer, and includes the account', async () => {
        const pushed: CalendarAccount[][] = []
        cm.onAccountsChanged((accounts) => pushed.push(accounts))
        const revision = cm.getAccountRevision()

        const events = await cm.fetchAllUpcomingEvents()

        expect(helper.status).toHaveBeenCalledTimes(1)
        expect(cm.getAccounts()[0].syncIssue).toBeUndefined()
        expect(cm.getAccounts()[0].selectedCalendarIds).toEqual(['cal-a'])
        // The read also saved the calendar names next to the account.
        expect(store.get('accounts')).toEqual([
          {
            ...macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] }),
            calendarMeta: expect.any(Object)
          }
        ])
        expect(cm.getAccountRevision()).toBeGreaterThan(revision)
        expect(pushed).toHaveLength(1)
        expect(pushed[0][0].syncIssue).toBeUndefined()
        expect(events.map((e) => e.externalId)).toEqual(['one'])
      })

      it('publishes the events from a scheduled sync that finds access restored', async () => {
        const published: CalendarEvent[][] = []

        cm.startSync((events) => published.push(events))
        await vi.waitFor(() => expect(published).toHaveLength(1))

        expect(published[0].map((e) => e.externalId)).toEqual(['one'])
        expect(cm.getAccounts()[0].syncIssue).toBeUndefined()
      })

      it('publishes when another caller (a manual fetch) is the one that finds access restored', async () => {
        // A sync is running, with the account still in trouble.
        helper.status.mockResolvedValueOnce({ authorization: 'denied' })
        const published: CalendarEvent[][] = []
        cm.startSync((events) => published.push(events))
        await vi.waitFor(() => expect(published).toHaveLength(1))
        expect(published[0]).toEqual([])

        vi.setSystemTime(NOW + 31_000)
        await cm.fetchAllUpcomingEvents()
        await vi.waitFor(() => expect(published).toHaveLength(2))

        expect(published[1].map((e) => e.externalId)).toEqual(['one'])
      })

      it.each(['denied', 'restricted', 'write-only', 'not-determined'] as const)(
        'stays marked while access is %s',
        async (authorization) => {
          helper.status.mockResolvedValue({ authorization })
          const revision = cm.getAccountRevision()

          const events = await cm.fetchAllUpcomingEvents()

          expect(events).toEqual([])
          expect(cm.getAccounts()[0].syncIssue).toBe('reconnect-required')
          expect(cm.getAccountRevision()).toBe(revision)
          expect(helper.events).not.toHaveBeenCalled()
        }
      )

      it('stays marked when the helper cannot say, and asks again at the next sync', async () => {
        helper.status.mockRejectedValueOnce(new MacCalendarHelperError('status', 'timeout'))

        await cm.fetchAllUpcomingEvents()
        expect(cm.getAccounts()[0].syncIssue).toBe('reconnect-required')

        vi.setSystemTime(NOW + 31_000)
        const events = await cm.fetchAllUpcomingEvents()
        expect(cm.getAccounts()[0].syncIssue).toBeUndefined()
        expect(events).toHaveLength(1)
      })

      it('does not ask the helper for an account that is not waiting for access', async () => {
        internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })]

        await cm.fetchAllUpcomingEvents()

        expect(helper.status).not.toHaveBeenCalled()
      })

      it('logs the resume as an event with no calendar details', async () => {
        await cm.fetchAllUpcomingEvents()

        const logged = logAutodocEvent.mock.calls.map(([entry]) => entry)
        expect(logged).toContainEqual(
          expect.objectContaining({
            area: 'calendar',
            context: { provider: 'macos-calendar' }
          })
        )
        expect(JSON.stringify(logged)).not.toContain('cal-a')
        expect(JSON.stringify(logged)).not.toContain('Meeting')
      })
    })

    describe('one check at a time', () => {
      beforeEach(() => {
        internals(cm).accounts = [
          macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'], syncIssue: 'reconnect-required' })
        ]
        helper.events.mockResolvedValue({ authorization: 'full', events: [macEvent('one')] })
      })

      it('starts one status check, one resume, one push and one read for overlapping callers', async () => {
        let answer: (value: { authorization: string }) => void = () => {}
        helper.status.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
        const pushed: CalendarAccount[][] = []
        cm.onAccountsChanged((accounts) => pushed.push(accounts))
        const updateAccount = vi.spyOn(
          cm as unknown as { updateAccount: (...args: unknown[]) => unknown },
          'updateAccount'
        )

        const first = cm.fetchAllUpcomingEvents()
        const second = cm.fetchAllUpcomingEvents()
        const published: CalendarEvent[][] = []
        cm.startSync((events) => published.push(events))
        answer({ authorization: 'full' })
        const [a, b] = await Promise.all([first, second])
        await vi.waitFor(() => expect(published.length).toBeGreaterThan(0))

        expect(helper.status).toHaveBeenCalledTimes(1)
        expect(updateAccount).toHaveBeenCalledTimes(1)
        expect(pushed).toHaveLength(1)
        expect(helper.events).toHaveBeenCalledTimes(1)
        expect(a.map((e) => e.externalId)).toEqual(['one'])
        expect(b.map((e) => e.externalId)).toEqual(['one'])
        expect(published.every((events) => events.length === 1)).toBe(true)
      })

      it('publishes once when several callers wait for the same check', async () => {
        let answer: (value: { authorization: string }) => void = () => {}
        helper.status.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
        const publish = vi.fn()
        ;(cm as unknown as { syncCallback: unknown }).syncCallback = publish

        const calls = [
          cm.fetchAllUpcomingEvents(),
          cm.fetchAllUpcomingEvents(),
          cm.fetchAllUpcomingEvents()
        ]
        answer({ authorization: 'full' })
        await Promise.all(calls)
        await vi.waitFor(() => expect(publish).toHaveBeenCalled())
        await new Promise((resolve) => setTimeout(resolve, 20))

        expect(publish).toHaveBeenCalledTimes(1)
      })

      it('asks about an account that stays denied once per interval, not once per call', async () => {
        helper.status.mockResolvedValue({ authorization: 'denied' })

        await Promise.all([cm.fetchAllUpcomingEvents(), cm.fetchAllUpcomingEvents()])
        await cm.fetchAllUpcomingEvents()
        await cm.fetchAllRecentEvents(7)
        expect(helper.status).toHaveBeenCalledTimes(1)

        vi.setSystemTime(NOW + 29_000)
        await cm.fetchAllUpcomingEvents()
        expect(helper.status).toHaveBeenCalledTimes(1)

        vi.setSystemTime(NOW + 31_000)
        await Promise.all([cm.fetchAllUpcomingEvents(), cm.fetchAllUpcomingEvents()])
        await cm.fetchAllUpcomingEvents()
        expect(helper.status).toHaveBeenCalledTimes(2)
        expect(cm.getAccounts()[0].syncIssue).toBe('reconnect-required')
      })

      it('resumes at the next due check once access is back', async () => {
        helper.status.mockResolvedValueOnce({ authorization: 'denied' })
        await cm.fetchAllUpcomingEvents()
        expect(cm.getAccounts()[0].syncIssue).toBe('reconnect-required')

        vi.setSystemTime(NOW + 31_000)
        const events = await cm.fetchAllUpcomingEvents()

        expect(events).toHaveLength(1)
        expect(cm.getAccounts()[0].syncIssue).toBeUndefined()
      })
    })

    describe('when the user asks for a sync', () => {
      const MARKED = (): CalendarAccount =>
        macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'], syncIssue: 'reconnect-required' })

      beforeEach(() => {
        internals(cm).accounts = [MARKED()]
        helper.events.mockResolvedValue({ authorization: 'full', events: [macEvent('one')] })
      })

      it('checks once inside the throttle window, so access that was just granted counts', async () => {
        helper.status.mockResolvedValueOnce({ authorization: 'denied' })
        await cm.fetchAllUpcomingEvents()
        expect(helper.status).toHaveBeenCalledTimes(1)

        vi.setSystemTime(NOW + 5_000)
        // An automatic call is still throttled; the Sync button is not.
        await cm.fetchAllUpcomingEvents()
        expect(helper.status).toHaveBeenCalledTimes(1)
        const events = await cm.fetchAllUpcomingEvents({ userInitiated: true })

        expect(helper.status).toHaveBeenCalledTimes(2)
        expect(cm.getAccounts()[0].syncIssue).toBeUndefined()
        expect(events.map((e) => e.externalId)).toEqual(['one'])
      })

      it('joins a check that is already running instead of starting another', async () => {
        let answer: (value: { authorization: string }) => void = () => {}
        helper.status.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))

        const automatic = cm.fetchAllUpcomingEvents()
        const forced = cm.fetchAllUpcomingEvents({ userInitiated: true })
        answer({ authorization: 'full' })
        await Promise.all([automatic, forced])

        expect(helper.status).toHaveBeenCalledTimes(1)
        expect(helper.events).toHaveBeenCalledTimes(1)
      })

      it('checks once even during the back-off, without making it longer or shorter', async () => {
        helper.status.mockResolvedValue({ authorization: 'full' })
        helper.events.mockResolvedValue({ authorization: 'denied' })
        await cm.fetchAllUpcomingEvents() // resumes, fails, marked again: back-off until +5 min
        expect(helper.status).toHaveBeenCalledTimes(1)

        vi.setSystemTime(NOW + 60_000)
        helper.status.mockResolvedValue({ authorization: 'denied' })
        await cm.fetchAllUpcomingEvents() // automatic: no check
        expect(helper.status).toHaveBeenCalledTimes(1)
        await cm.fetchAllUpcomingEvents({ userInitiated: true })
        expect(helper.status).toHaveBeenCalledTimes(2)

        // The user's check did not restart the back-off from its own time.
        vi.setSystemTime(NOW + 4 * 60_000)
        await cm.fetchAllUpcomingEvents()
        expect(helper.status).toHaveBeenCalledTimes(2)
        vi.setSystemTime(NOW + 5 * 60_000 + 1_000)
        await cm.fetchAllUpcomingEvents()
        expect(helper.status).toHaveBeenCalledTimes(3)
      })

      it('does not check for the user when no account is waiting', async () => {
        internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })]

        await cm.fetchAllUpcomingEvents({ userInitiated: true })

        expect(helper.status).not.toHaveBeenCalled()
      })
    })

    describe('the deferred check', () => {
      const timers = (): Map<string, unknown> =>
        (cm as unknown as { resumeTimers: Map<string, unknown> }).resumeTimers

      beforeEach(() => {
        // Every timer this time, not only Date.
        vi.useRealTimers()
        vi.useFakeTimers()
        vi.setSystemTime(NOW)
        internals(cm).accounts = [
          macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'], syncIssue: 'reconnect-required' })
        ]
        helper.events.mockResolvedValue({ authorization: 'full', events: [macEvent('one')] })
        helper.status.mockResolvedValueOnce({ authorization: 'denied' })
      })

      async function throttle(): Promise<void> {
        await cm.fetchAllUpcomingEvents() // checks: denied
        await vi.advanceTimersByTimeAsync(1_000)
        await cm.fetchAllUpcomingEvents() // throttled: schedules the deferred check
        await cm.fetchAllUpcomingEvents() // throttled again: no second timer
        await cm.fetchAllUpcomingEvents()
      }

      it('checks once when the wait ends, resumes the account and publishes', async () => {
        const published: CalendarEvent[][] = []
        ;(cm as unknown as { syncCallback: unknown }).syncCallback = (events: CalendarEvent[]) =>
          published.push(events)
        await throttle()
        expect(helper.status).toHaveBeenCalledTimes(1)
        expect(timers().size).toBe(1)
        helper.status.mockResolvedValue({ authorization: 'full' })

        await vi.advanceTimersByTimeAsync(30_000)

        expect(helper.status).toHaveBeenCalledTimes(2)
        expect(cm.getAccounts()[0].syncIssue).toBeUndefined()
        expect(published).toHaveLength(1)
        expect(published[0].map((e) => e.externalId)).toEqual(['one'])
        expect(timers().size).toBe(0)

        await vi.advanceTimersByTimeAsync(10 * 60_000)
        expect(helper.status).toHaveBeenCalledTimes(2)
      })

      it('does not start a loop when access is still off', async () => {
        helper.status.mockResolvedValue({ authorization: 'denied' })
        await throttle()

        await vi.advanceTimersByTimeAsync(10 * 60_000)

        expect(helper.status).toHaveBeenCalledTimes(2)
        expect(timers().size).toBe(0)
      })

      it('is cleared when the account is disconnected', async () => {
        await throttle()
        expect(timers().size).toBe(1)

        await cm.disconnect(MAC_ID)
        expect(timers().size).toBe(0)
        await vi.advanceTimersByTimeAsync(10 * 60_000)

        expect(helper.status).toHaveBeenCalledTimes(1)
      })

      it('is cleared when sync stops', async () => {
        await throttle()

        cm.stopSync()
        expect(timers().size).toBe(0)
        await vi.advanceTimersByTimeAsync(10 * 60_000)

        expect(helper.status).toHaveBeenCalledTimes(1)
      })

      it('is cleared when the user resumes the account first', async () => {
        await throttle()
        helper.status.mockResolvedValue({ authorization: 'full' })

        await cm.fetchAllUpcomingEvents({ userInitiated: true })
        expect(timers().size).toBe(0)
        await vi.advanceTimersByTimeAsync(10 * 60_000)

        expect(helper.status).toHaveBeenCalledTimes(2)
      })

      it('never keeps the app from quitting', async () => {
        const created: ReturnType<typeof setTimeout>[] = []
        const real = globalThis.setTimeout
        vi.useRealTimers()
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(NOW)
        const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
          ...args: Parameters<typeof setTimeout>
        ) => {
          const timer = real(...args)
          created.push(timer)
          return timer
        }) as typeof setTimeout)
        helper.status.mockReset()
        helper.status.mockResolvedValue({ authorization: 'denied' })

        await cm.fetchAllUpcomingEvents()
        vi.setSystemTime(NOW + 1_000)
        await cm.fetchAllUpcomingEvents()

        expect(created).toHaveLength(1)
        expect((created[0] as unknown as { hasRef: () => boolean }).hasRef()).toBe(false)
        cm.stopSync()
        spy.mockRestore()
      })
    })

    describe('access that says full but then fails', () => {
      beforeEach(() => {
        internals(cm).accounts = [
          macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'], syncIssue: 'reconnect-required' })
        ]
        helper.status.mockResolvedValue({ authorization: 'full' })
        helper.events.mockResolvedValue({ authorization: 'denied' })
      })

      it('does not flip between resumed and marked on every call, and backs off', async () => {
        await cm.fetchAllUpcomingEvents()
        expect(helper.status).toHaveBeenCalledTimes(1)
        expect(helper.events).toHaveBeenCalledTimes(1)
        expect(cm.getAccounts()[0].syncIssue).toBe('reconnect-required')

        // Inside the normal interval and well past it: not asked again before the back-off ends.
        vi.setSystemTime(NOW + 31_000)
        await cm.fetchAllUpcomingEvents()
        vi.setSystemTime(NOW + 4 * 60_000)
        await cm.fetchAllUpcomingEvents()
        expect(helper.status).toHaveBeenCalledTimes(1)
        expect(helper.events).toHaveBeenCalledTimes(1)

        vi.setSystemTime(NOW + 5 * 60_000 + 1_000)
        await cm.fetchAllUpcomingEvents()
        expect(helper.status).toHaveBeenCalledTimes(2)
        expect(helper.events).toHaveBeenCalledTimes(2)
      })

      it('reports the sync issue to Sentry once while it flips, with no account id', async () => {
        await cm.fetchAllUpcomingEvents()
        vi.setSystemTime(NOW + 5 * 60_000 + 1_000)
        await cm.fetchAllUpcomingEvents()
        vi.setSystemTime(NOW + 10 * 60_000 + 2_000)
        await cm.fetchAllUpcomingEvents()

        expect(helper.status).toHaveBeenCalledTimes(3)
        expect(captureMessage).toHaveBeenCalledTimes(1)
        const [, details] = captureMessage.mock.calls[0]
        expect(details.extra).toEqual({
          provider: 'macos-calendar',
          syncIssue: 'reconnect-required'
        })
        expect(JSON.stringify(details)).not.toContain(MAC_ID)
      })

      it('reports again after the account read events successfully in between', async () => {
        await cm.fetchAllUpcomingEvents()
        expect(captureMessage).toHaveBeenCalledTimes(1)

        helper.events.mockResolvedValueOnce({ authorization: 'full', events: [macEvent('one')] })
        vi.setSystemTime(NOW + 5 * 60_000 + 1_000)
        await cm.fetchAllUpcomingEvents()
        expect(cm.getAccounts()[0].syncIssue).toBeUndefined()

        helper.events.mockResolvedValue({ authorization: 'denied' })
        vi.setSystemTime(NOW + 10 * 60_000)
        await cm.fetchAllUpcomingEvents()

        expect(captureMessage).toHaveBeenCalledTimes(2)
      })
    })
  })

  describe('what reaches the console and Sentry', () => {
    const EMAIL = 'person@example.test'

    function useGoogle(overrides: Record<string, unknown>): void {
      internals(cm).providers.set('google', {
        providerType: 'google',
        disconnect: vi.fn(),
        fetchUpcomingEvents: vi.fn(async () => []),
        fetchRecentEvents: vi.fn(async () => []),
        ...overrides
      })
      internals(cm).accounts = [
        { id: 'google-account-id', provider: 'google', email: EMAIL, connectedAt: 1 }
      ]
    }

    // Errors serialize to {} as JSON: write out their messages and stacks, as a log would.
    const consoleText = (): string =>
      [
        ...vi.mocked(console.warn).mock.calls,
        ...vi.mocked(console.error).mock.calls,
        ...vi.mocked(console.log).mock.calls
      ]
        .flat()
        .map((arg) =>
          arg instanceof Error ? `${arg.name} ${arg.message} ${arg.stack}` : String(arg)
        )
        .join('\n')

    it.each([
      ['a reconnect', () => new ReconnectRequiredCalendarAuthError(`bad token for ${EMAIL}`)],
      ['a temporary failure', () => new Error(`fetch failed for ${EMAIL}: ENOTFOUND`)],
      ['another failure', () => new Error(`${EMAIL} calendar abc123 not found`)]
    ])('logs no email or account id for recent events after %s', async (_label, failure) => {
      useGoogle({ fetchRecentEvents: vi.fn().mockRejectedValue(failure()) })

      await cm.fetchAllRecentEvents(7)

      expect(
        vi.mocked(console.warn).mock.calls.length + vi.mocked(console.error).mock.calls.length
      ).toBeGreaterThan(0)
      expect(consoleText()).not.toContain(EMAIL)
      expect(consoleText()).not.toContain('google-account-id')
      expect(consoleText()).not.toContain('abc123')
    })

    it('logs no email or calendar detail for upcoming events after another failure', async () => {
      useGoogle({
        fetchUpcomingEvents: vi.fn().mockRejectedValue(new Error(`${EMAIL} calendar abc123 gone`))
      })

      await cm.fetchAllUpcomingEvents()

      expect(vi.mocked(console.error).mock.calls.length).toBeGreaterThan(0)
      expect(consoleText()).not.toContain(EMAIL)
      expect(consoleText()).not.toContain('abc123')
    })

    it.each([
      ['timeout', 'upcoming'],
      ['failed', 'recent'],
      ['not-found', 'upcoming']
    ] as const)(
      'names the helper failure code %s, and nothing else, in the %s warning',
      async (code, kind) => {
        internals(cm).accounts = [macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })]
        helper.events.mockRejectedValue(new MacCalendarHelperError('events', code))

        if (kind === 'upcoming') await cm.fetchAllUpcomingEvents()
        else await cm.fetchAllRecentEvents(7)

        const text = consoleText()
        expect(text).toContain(`CalendarTransientError (helper ${code})`)
        expect(text).not.toContain('cal-a')
        expect(text).not.toContain('macOS calendar helper events')
      }
    )

    it('logs no email or account id when a legacy Google account is migrated', async () => {
      migrateLegacyTokens.mockReturnValue('legacy-account-id')
      internals(cm).providers.set('google', {
        providerType: 'google',
        disconnect: vi.fn(),
        fetchAccountEmail: vi.fn(async () => EMAIL)
      })
      hasTokens.mockReturnValue(true)

      await cm.initialize()

      expect(vi.mocked(console.log)).toHaveBeenCalled()
      expect(consoleText()).not.toContain(EMAIL)
      expect(consoleText()).not.toContain('legacy-account-id')
    })

    it('sends no account id to Sentry when an account needs a reconnect', async () => {
      useGoogle({
        fetchUpcomingEvents: vi.fn().mockRejectedValue(new ReconnectRequiredCalendarAuthError('x'))
      })

      await cm.fetchAllUpcomingEvents()

      expect(captureMessage).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(captureMessage.mock.calls)).not.toContain('google-account-id')
      expect(captureMessage.mock.calls[0][1].extra).toEqual({
        provider: 'google',
        syncIssue: 'reconnect-required'
      })
    })
  })
})
