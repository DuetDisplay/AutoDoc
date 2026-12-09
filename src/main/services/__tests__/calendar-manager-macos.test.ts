import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarManager } from '../calendar-manager'
import type { SavedCalendarEventsStore } from '../calendar-saved-events'
import type { MacCalendarRaw, MacEventRaw } from '../mac-calendar-helper'
import type { CalendarAccount, CalendarEvent } from '../../../shared/types'

// Host-independent: the helper wrapper is mocked and the platform is set by each test, so these
// run the same on macOS and Windows. The helper binary is never started.
const { store, helper, logAutodocEvent, hasTokens } = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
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
  migrateLegacyTokens: () => null,
  hasTokensForAccount: hasTokens,
  loadTokensForAccount: () => null
}))
vi.mock('../sentry-reporter', () => ({ captureMessage: vi.fn() }))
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
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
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
      expect(store.get('accounts')).toBeUndefined()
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
        expect(store.get('accounts')).toEqual([
          macAccount(MAC_ID, { selectedCalendarIds: ['cal-a'] })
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
  })
})
