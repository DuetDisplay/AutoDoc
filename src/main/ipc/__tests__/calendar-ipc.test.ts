import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { describeEventCalendar } from '../../../shared/calendar-labels'
import { republishCalendarLabels } from '../../services/calendar-label-refresh'
import { registerCalendarIpc } from '../calendar-ipc'
import { resetReportedTimeZoneForTests } from '../../services/time-zone'
import { getAutoRecordMode, setAutoRecord } from '../../services/auto-record-store'
import type { CalendarEvent, AutoRecordMode, CalendarProviderType } from '../../../shared/types'
// A static import loads the large manager graph at collection time, not inside a 5 s test.
import { CalendarManager } from '../../services/calendar-manager'
import {
  MacCalendarPermissionError,
  OutlookNotRunningError
} from '../../services/calendar-error-classification'

const { handle, send, logAutodocFailure, saved, pickReads } = vi.hoisted(() => ({
  saved: new Map<string, unknown>(),
  // How often the series-pick lists were read from the store.
  pickReads: { count: 0 },
  handle: vi.fn(),
  send: vi.fn(),
  logAutodocFailure: vi.fn()
}))

vi.mock('electron-store', () => ({
  default: class {
    get(key: string, fallback: unknown) {
      if (key.startsWith('series_pick')) pickReads.count += 1
      return saved.get(key) ?? fallback
    }
    set(key: string, value: unknown) {
      saved.set(key, value)
    }
  }
}))

vi.mock('electron', () => ({
  ipcMain: { handle },
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { send } }]
  }
}))

vi.mock('../../services/autodoc-log', () => ({
  logAutodocFailure,
  logAutodocEvent: vi.fn()
}))
vi.mock('../../services/token-store', () => ({
  migrateLegacyTokens: () => null,
  hasTokensForAccount: () => true,
  loadTokensForAccount: () => null
}))
vi.mock('../../services/sentry-reporter', () => ({ captureMessage: vi.fn() }))
// The helper wrapper is real, so macOS availability depends on the platform as it does in the
// app, but the helper binary is reported present and never started.
vi.mock('../../services/native-helper-path', () => ({
  resolveNativeHelperPath: () => '/not/a/real/helper'
}))
vi.mock('../../services/local-outlook-calendar', async () => {
  const actual = await vi.importActual<typeof import('../../services/local-outlook-calendar')>(
    '../../services/local-outlook-calendar'
  )
  return { ...actual, isOutlookInstalled: vi.fn(async () => process.platform === 'win32') }
})

// What registerCalendarIpc needs from the manager for the per-account notices.
function managerStatusStubs() {
  return {
    onStatusChanged: vi.fn(),
    onAccountsChanged: vi.fn(),
    getAccountStatuses: vi.fn(() => []),
    // Real labelling with no accounts or cached names: the provider's name and an account colour.
    describeEventCalendar: (
      event: Parameters<typeof describeEventCalendar>[0],
      t?: Parameters<typeof describeEventCalendar>[3]
    ) => describeEventCalendar(event, undefined, [], t)
  }
}

describe('calendar IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    saved.clear()
    delete process.env.AUTODOC_AUTH_WORKER_URL
    delete process.env.AUTODOC_OFFICIAL_BUILD
  })

  it('does not report a calendar connection the user cancelled', async () => {
    const manager = {
      connect: vi.fn().mockRejectedValue(new Error('Calendar connection cancelled')),
      fetchAllUpcomingEvents: vi.fn(),
      getAccounts: vi.fn(() => []),
      startSync: vi.fn(),
      ...managerStatusStubs()
    } as unknown as CalendarManager

    registerCalendarIpc(manager)

    const connectHandler = handle.mock.calls.find(
      ([channel]) => channel === 'calendar:connect'
    )?.[1] as ((_event: unknown, provider: CalendarProviderType) => Promise<unknown>) | undefined

    await expect(connectHandler?.({}, 'google')).rejects.toThrow('Calendar connection cancelled')

    expect(logAutodocFailure).not.toHaveBeenCalled()
  })

  it('does not report Outlook not running as a calendar connection failure', async () => {
    const manager = {
      connect: vi.fn().mockRejectedValue(new OutlookNotRunningError('Outlook is not running')),
      fetchAllUpcomingEvents: vi.fn(),
      getAccounts: vi.fn(() => []),
      startSync: vi.fn(),
      ...managerStatusStubs()
    } as unknown as CalendarManager

    registerCalendarIpc(manager)

    const connectHandler = handle.mock.calls.find(
      ([channel]) => channel === 'calendar:connect'
    )?.[1] as ((_event: unknown, provider: 'local-outlook') => Promise<unknown>) | undefined

    await expect(connectHandler?.({}, 'local-outlook')).rejects.toBeInstanceOf(
      OutlookNotRunningError
    )

    expect(logAutodocFailure).not.toHaveBeenCalled()
  })

  it('logs calendar connection failures with provider and build configuration', async () => {
    const manager = {
      connect: vi.fn().mockRejectedValue(new Error('Calendar OAuth is not configured')),
      fetchAllUpcomingEvents: vi.fn(),
      getAccounts: vi.fn(() => []),
      startSync: vi.fn(),
      ...managerStatusStubs()
    } as unknown as CalendarManager

    registerCalendarIpc(manager)

    const connectHandler = handle.mock.calls.find(
      ([channel]) => channel === 'calendar:connect'
    )?.[1] as ((_event: unknown, provider: CalendarProviderType) => Promise<unknown>) | undefined

    await expect(connectHandler?.({}, 'google')).rejects.toThrow('Calendar OAuth is not configured')

    expect(logAutodocFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        area: 'calendar',
        message: 'Calendar connection failed',
        error: expect.any(Error),
        context: expect.objectContaining({
          provider: 'google',
          authWorkerConfigured: false,
          officialBuild: false
        })
      })
    )
  })

  it('treats official builds as calendar auth configured through the built-in auth worker', async () => {
    process.env.AUTODOC_OFFICIAL_BUILD = '1'
    const manager = {
      connect: vi.fn().mockRejectedValue(new Error('Provider rejected OAuth request')),
      fetchAllUpcomingEvents: vi.fn(),
      getAccounts: vi.fn(() => []),
      startSync: vi.fn(),
      ...managerStatusStubs()
    } as unknown as CalendarManager

    registerCalendarIpc(manager)

    const connectHandler = handle.mock.calls.find(
      ([channel]) => channel === 'calendar:connect'
    )?.[1] as ((_event: unknown, provider: CalendarProviderType) => Promise<unknown>) | undefined

    await expect(connectHandler?.({}, 'microsoft')).rejects.toThrow(
      'Provider rejected OAuth request'
    )

    expect(logAutodocFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          provider: 'microsoft',
          authWorkerConfigured: true,
          officialBuild: true
        })
      })
    )
  })

  it('cancels an in-progress calendar connection', () => {
    const manager = {
      cancelConnect: vi.fn(),
      ...managerStatusStubs()
    } as unknown as CalendarManager

    registerCalendarIpc(manager)

    const cancelHandler = handle.mock.calls.find(
      ([channel]) => channel === 'calendar:cancel-connect'
    )?.[1] as (() => void) | undefined

    cancelHandler?.()

    expect(manager.cancelConnect).toHaveBeenCalledTimes(1)
  })

  it.each(['google', 'microsoft'] as const)(
    'keeps %s sync and series edits consistent with saved preferences',
    async (provider) => {
      const events: CalendarEvent[] = [0, 1, 2, 3].map((i) => ({
        id: `${provider}_${i}`,
        externalId: String(i),
        accountId: 'account',
        provider,
        recurringEventId: i < 3 ? 'series' : null,
        title: `Meeting ${i}`,
        startTime: 1,
        endTime: 2,
        attendees: [],
        meetingUrl: null,
        autoRecord: 'off',
        syncedAt: 1
      }))
      const fetch = vi.fn().mockResolvedValue(events)
      const onUpdate = vi.fn()
      const publish = registerCalendarIpc(
        {
          fetchAllUpcomingEvents: fetch,
          getAccountRevision: () => 0,
          ...managerStatusStubs()
        } as unknown as CalendarManager,
        onUpdate
      )
      const getEvents = handle.mock.calls.find(([channel]) => channel === 'calendar:get-events')![1]
      const edit = handle.mock.calls.find(([channel]) => channel === 'calendar:set-auto-record')![1]
      // A read must seed local publication too, even without an earlier sync callback.
      await getEvents()
      setAutoRecord(events[1].id, 'series', 'once')
      setAutoRecord(events[3].id, null, 'once')
      const expectModes = (modes: AutoRecordMode[]) => {
        expect(send).toHaveBeenLastCalledWith(
          'calendar:events-updated',
          events.map((event, i) => ({
            ...event,
            autoRecord: modes[i],
            // The calendar stamp: no cached names here, so the provider's name and account colour.
            calendarLabel: expect.any(String),
            calendarColor: expect.any(String)
          }))
        )
        expect(onUpdate).toHaveBeenLastCalledWith(
          events.map((event, i) => ({
            ...event,
            autoRecord: modes[i],
            // The calendar stamp: no cached names here, so the provider's name and account colour.
            calendarLabel: expect.any(String),
            calendarColor: expect.any(String)
          }))
        )
      }
      edit({}, events[0].id, 'series', 'series')
      expectModes(['series', 'once', 'series', 'once'])
      publish(events) // Raw provider defaults must never overwrite preferences.
      expectModes(['series', 'once', 'series', 'once'])
      edit({}, events[2].id, 'series', 'off')
      expectModes(['off', 'once', 'off', 'once'])
      edit({}, events[0].id, 'series', 'series')
      edit({}, events[0].id, 'series', 'once')
      expectModes(['once', 'once', 'off', 'once'])
      publish(events)
      expectModes(['once', 'once', 'off', 'once'])
      expect(fetch).toHaveBeenCalledTimes(1) // Preference edits need no provider request.
      expect(events.every((event) => event.autoRecord === 'off')).toBe(true)
    }
  )
  describe('calendar choice', () => {
    type Handler = (...args: unknown[]) => Promise<unknown>
    const handler = (channel: string): Handler =>
      handle.mock.calls.find(([name]) => name === channel)![1] as Handler
    const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

    function managerWith(overrides: Record<string, unknown> = {}) {
      let revision = 0
      const manager = {
        listCalendars: vi.fn(),
        setSelectedCalendars: vi.fn(async (accountId: string, ids: string[]) => {
          revision++
          return {
            id: accountId,
            provider: 'google',
            email: 'a@example.test',
            selectedCalendarIds: ids
          }
        }),
        fetchAllUpcomingEvents: vi.fn(async () => []),
        getAccountRevision: vi.fn(() => revision),
        getAccounts: vi.fn(() => []),
        startSync: vi.fn(),
        connect: vi.fn(async () => ({ id: 'a1', provider: 'google', email: 'a@example.test' })),
        ...managerStatusStubs(),
        ...overrides
      }
      return {
        manager,
        asManager: manager as unknown as CalendarManager,
        bumpRevision: () => {
          revision++
        }
      }
    }

    it('lists calendars through the manager', async () => {
      const list = { status: 'ok', calendars: [], selectedIds: [] }
      const { manager, asManager } = managerWith({ listCalendars: vi.fn(async () => list) })
      registerCalendarIpc(asManager)

      await expect(handler('calendar:list-calendars')({}, 'a1')).resolves.toBe(list)

      expect(manager.listCalendars).toHaveBeenCalledWith('a1')
    })

    it('refreshes the events when listing repaired a choice whose calendars were all gone', async () => {
      let revision = 0
      const { manager, asManager } = managerWith({
        getAccountRevision: vi.fn(() => revision),
        listCalendars: vi.fn(async () => {
          revision++ // the repair saved a new choice
          return { status: 'ok', calendars: [], selectedIds: [] }
        })
      })
      registerCalendarIpc(asManager)

      await handler('calendar:list-calendars')({}, 'a1')
      await flush()

      expect(manager.fetchAllUpcomingEvents).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [])
    })

    it('does not refresh the events when listing changed nothing', async () => {
      const { manager, asManager } = managerWith({
        listCalendars: vi.fn(async () => ({ status: 'ok', calendars: [], selectedIds: [] }))
      })
      registerCalendarIpc(asManager)

      await handler('calendar:list-calendars')({}, 'a1')
      await flush()

      expect(manager.fetchAllUpcomingEvents).not.toHaveBeenCalled()
    })

    it('does not publish a disconnect refresh that a newer change overtook', async () => {
      const fetch = Promise.withResolvers<CalendarEvent[]>()
      const { manager, asManager, bumpRevision } = managerWith({
        fetchAllUpcomingEvents: vi.fn(() => fetch.promise),
        disconnect: vi.fn(async () => {}),
        stopSync: vi.fn()
      })
      registerCalendarIpc(asManager)

      const disconnecting = handler('calendar:disconnect')({}, 'a1')
      await flush()
      expect(manager.fetchAllUpcomingEvents).toHaveBeenCalledTimes(1)
      bumpRevision() // the user changed a calendar choice meanwhile
      fetch.resolve([{ id: 'stale' } as CalendarEvent])
      await disconnecting

      expect(send).not.toHaveBeenCalledWith('calendar:events-updated', expect.anything())
      expect(send).toHaveBeenCalledWith('calendar:connection-changed', false)
    })

    it('fetches again for calendar:sync when a choice changed during the fetch', async () => {
      const first = Promise.withResolvers<CalendarEvent[]>()
      const { manager, asManager, bumpRevision } = managerWith({
        fetchAllUpcomingEvents: vi
          .fn()
          .mockReturnValueOnce(first.promise)
          .mockResolvedValueOnce([{ id: 'fresh' } as CalendarEvent])
      })
      registerCalendarIpc(asManager)

      const syncing = handler('calendar:sync')({})
      bumpRevision()
      first.resolve([{ id: 'stale' } as CalendarEvent])
      const result = await syncing

      expect(manager.fetchAllUpcomingEvents).toHaveBeenCalledTimes(2)
      expect(result).toEqual([expect.objectContaining({ id: 'fresh' })])
      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [
        expect.objectContaining({ id: 'fresh' })
      ])
    })

    it('never returns or remembers pre-change events from calendar:get-events', async () => {
      const first = Promise.withResolvers<CalendarEvent[]>()
      const { manager, asManager, bumpRevision } = managerWith({
        fetchAllUpcomingEvents: vi
          .fn()
          .mockReturnValueOnce(first.promise)
          .mockResolvedValueOnce([{ id: 'fresh' } as CalendarEvent])
      })
      registerCalendarIpc(asManager)

      const reading = handler('calendar:get-events')({})
      bumpRevision()
      first.resolve([{ id: 'stale' } as CalendarEvent])
      const result = await reading

      expect(manager.fetchAllUpcomingEvents).toHaveBeenCalledTimes(2)
      expect(result).toEqual([expect.objectContaining({ id: 'fresh' })])
      // set-auto-record republishes what was remembered.
      handler('calendar:set-auto-record')({}, 'fresh', null, 'once')
      expect(send).toHaveBeenLastCalledWith('calendar:events-updated', [
        expect.objectContaining({ id: 'fresh' })
      ])
    })

    it('stamps the calendar label and colour on events sent to the renderer and to detection', async () => {
      const onEventsUpdated = vi.fn()
      const describe = vi.fn(() => ({ label: 'Work', color: '#336699', provider: 'google' }))
      const raw = { id: 'e1', accountId: 'a1', provider: 'google' } as CalendarEvent
      const { asManager } = managerWith({
        describeEventCalendar: describe,
        fetchAllUpcomingEvents: vi.fn(async () => [raw])
      })
      const publish = registerCalendarIpc(asManager, onEventsUpdated)

      const result = (await handler('calendar:get-events')({})) as CalendarEvent[]
      publish([raw])

      expect(result[0]).toMatchObject({ calendarLabel: 'Work', calendarColor: '#336699' })
      expect(onEventsUpdated).toHaveBeenLastCalledWith([
        expect.objectContaining({ calendarLabel: 'Work', calendarColor: '#336699' })
      ])
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [
        expect.objectContaining({ calendarLabel: 'Work', calendarColor: '#336699' })
      ])
      // The stored copy is not touched: the stamp is made per send.
      expect(raw).not.toHaveProperty('calendarLabel')
    })

    it('publishes the latest events again when names change or the language changes', async () => {
      const onEventsUpdated = vi.fn()
      const onMeta = vi.fn()
      const raw = { id: 'e1', accountId: 'a1', provider: 'google' } as CalendarEvent
      const { asManager } = managerWith({
        onCalendarMetaChanged: onMeta,
        fetchAllUpcomingEvents: vi.fn(async () => [raw])
      })
      const publish = registerCalendarIpc(asManager, onEventsUpdated)
      // Nothing to publish before any events.
      onMeta.mock.calls[0][0]()
      expect(send).not.toHaveBeenCalledWith('calendar:events-updated', expect.anything())

      publish([raw])
      send.mockClear()
      onMeta.mock.calls[0][0]()
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [
        expect.objectContaining({ id: 'e1', calendarLabel: expect.any(String) })
      ])

      send.mockClear()
      republishCalendarLabels()
      expect(send).toHaveBeenCalledTimes(1)
    })

    it('returns accounts without the calendar-name cache', async () => {
      const account = { id: 'a1', provider: 'google', email: 'a@example.test', calendarMeta: {} }
      const { asManager } = managerWith({ connect: vi.fn(async () => account) })
      registerCalendarIpc(asManager)
      const result = await handler('calendar:connect')({}, 'google')
      expect(result).not.toHaveProperty('calendarMeta')
    })

    it('hands the events from calendar:get-events to main-process detection without pushing them back', async () => {
      const onEventsUpdated = vi.fn()
      const { asManager } = managerWith({
        fetchAllUpcomingEvents: vi.fn(async () => [{ id: 'now' } as CalendarEvent])
      })
      registerCalendarIpc(asManager, onEventsUpdated)

      const result = await handler('calendar:get-events')({})

      expect(onEventsUpdated).toHaveBeenCalledTimes(1)
      // The enriched list: the same one the renderer receives as the reply.
      expect(onEventsUpdated).toHaveBeenCalledWith(result)
      expect(result).toEqual([expect.objectContaining({ id: 'now', autoRecord: 'off' })])
      expect(send).not.toHaveBeenCalledWith('calendar:events-updated', expect.anything())
    })

    it('never hands pre-change events from calendar:get-events to detection', async () => {
      const onEventsUpdated = vi.fn()
      const first = Promise.withResolvers<CalendarEvent[]>()
      const { asManager, bumpRevision } = managerWith({
        fetchAllUpcomingEvents: vi
          .fn()
          .mockReturnValueOnce(first.promise)
          .mockResolvedValueOnce([{ id: 'fresh' } as CalendarEvent])
      })
      registerCalendarIpc(asManager, onEventsUpdated)

      const reading = handler('calendar:get-events')({})
      bumpRevision()
      first.resolve([{ id: 'stale' } as CalendarEvent])
      await reading

      expect(onEventsUpdated).toHaveBeenCalledTimes(1)
      expect(onEventsUpdated).toHaveBeenCalledWith([expect.objectContaining({ id: 'fresh' })])
    })

    it('does not hand calendar:get-events a result that a newer change overtook to detection', async () => {
      const onEventsUpdated = vi.fn()
      const { asManager, bumpRevision } = managerWith({
        // The choice changes while the final fetch is running.
        fetchAllUpcomingEvents: vi.fn(async () => {
          bumpRevision()
          return [{ id: 'late' } as CalendarEvent]
        })
      })
      registerCalendarIpc(asManager, onEventsUpdated)

      const result = await handler('calendar:get-events')({})

      expect(result).toEqual([expect.objectContaining({ id: 'late' })])
      expect(onEventsUpdated).not.toHaveBeenCalled()
      // Nor is it remembered: set-auto-record republishes only what main published.
      handler('calendar:set-auto-record')({}, 'late', null, 'once')
      expect(send).toHaveBeenLastCalledWith('calendar:events-updated', [])
    })

    it('does not fetch again when nothing changed during calendar:get-events', async () => {
      const { manager, asManager } = managerWith()
      registerCalendarIpc(asManager)

      await handler('calendar:get-events')({})

      expect(manager.fetchAllUpcomingEvents).toHaveBeenCalledTimes(1)
    })

    it('rejects a calendar list request without an account id', async () => {
      const { manager, asManager } = managerWith()
      registerCalendarIpc(asManager)

      await expect(handler('calendar:list-calendars')({}, 42)).rejects.toThrow('Invalid')

      expect(manager.listCalendars).not.toHaveBeenCalled()
    })

    it.each([
      ['not an array', 'work'],
      ['null', null],
      ['an array with a non-string', ['work', 3]],
      ['an array with an object', [{ id: 'work' }]]
    ])('rejects a calendar choice that is %s', async (_label, ids) => {
      const { manager, asManager } = managerWith()
      registerCalendarIpc(asManager)

      await expect(handler('calendar:set-selected-calendars')({}, 'a1', ids)).rejects.toThrow(
        'Invalid calendar selection'
      )

      expect(manager.setSelectedCalendars).not.toHaveBeenCalled()
    })

    it('returns as soon as the choice is saved, before the refresh finishes', async () => {
      const fetch = Promise.withResolvers<CalendarEvent[]>()
      const { manager, asManager } = managerWith({
        fetchAllUpcomingEvents: vi.fn(() => fetch.promise)
      })
      registerCalendarIpc(asManager)

      const account = await handler('calendar:set-selected-calendars')({}, 'a1', ['work'])

      expect(account).toMatchObject({ id: 'a1', selectedCalendarIds: ['work'] })
      expect(manager.setSelectedCalendars).toHaveBeenCalledWith('a1', ['work'])
      expect(manager.fetchAllUpcomingEvents).toHaveBeenCalledTimes(1)
      expect(send).not.toHaveBeenCalled()

      fetch.resolve([])
      await flush()
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [])
    })

    it('does not publish a refresh that a newer choice overtook', async () => {
      const first = Promise.withResolvers<CalendarEvent[]>()
      const second = Promise.withResolvers<CalendarEvent[]>()
      const stale = { id: 'stale' } as CalendarEvent
      const fresh = { id: 'fresh' } as CalendarEvent
      const { asManager } = managerWith({
        fetchAllUpcomingEvents: vi
          .fn()
          .mockReturnValueOnce(first.promise)
          .mockReturnValueOnce(second.promise)
      })
      registerCalendarIpc(asManager)
      const save = handler('calendar:set-selected-calendars')

      await save({}, 'a1', ['work'])
      await save({}, 'a1', ['work', 'team'])
      // The older refresh settles last; it must not replace the newer choice's events.
      second.resolve([fresh])
      await flush()
      first.resolve([stale])
      await flush()

      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [
        expect.objectContaining({ id: 'fresh' })
      ])
    })

    it('logs and does not throw when the refresh after a choice fails', async () => {
      const { asManager } = managerWith({
        fetchAllUpcomingEvents: vi.fn(async () => {
          throw new Error('network down')
        })
      })
      registerCalendarIpc(asManager)

      await expect(
        handler('calendar:set-selected-calendars')({}, 'a1', ['work'])
      ).resolves.toBeDefined()
      await flush()

      expect(logAutodocFailure).toHaveBeenCalledWith(
        expect.objectContaining({
          area: 'calendar',
          context: { reason: 'selection-changed' }
        })
      )
      expect(send).not.toHaveBeenCalled()
    })

    it('publishes events only when the reported time zone really changes', async () => {
      resetReportedTimeZoneForTests()
      const fetchAllUpcomingEvents = vi.fn(async () => [{ id: 'e1' } as CalendarEvent])
      const { asManager } = managerWith({ fetchAllUpcomingEvents })
      registerCalendarIpc(asManager)
      const report = handler('app:time-zone-changed')

      await report({}, { timeZone: 'Asia/Tokyo' })
      await flush()
      expect(fetchAllUpcomingEvents).not.toHaveBeenCalled()

      await report({}, { timeZone: 'Pacific/Auckland' })
      await flush()
      expect(fetchAllUpcomingEvents).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledTimes(1)

      await report({}, { timeZone: 'Pacific/Auckland' })
      await report({}, { timeZone: 'Not/AZone' })
      await flush()
      expect(fetchAllUpcomingEvents).toHaveBeenCalledTimes(1)
      resetReportedTimeZoneForTests()
    })

    it('does not publish the refresh after connecting when the choice changed meanwhile', async () => {
      const fetch = Promise.withResolvers<CalendarEvent[]>()
      const { manager, asManager, bumpRevision } = managerWith({
        fetchAllUpcomingEvents: vi.fn(() => fetch.promise),
        getAccounts: vi.fn(() => [{ id: 'a1' }])
      })
      registerCalendarIpc(asManager)

      await handler('calendar:connect')({}, 'google')
      bumpRevision()
      fetch.resolve([{ id: 'stale' } as CalendarEvent])
      await flush()

      expect(send).not.toHaveBeenCalledWith('calendar:events-updated', expect.anything())
      // Sync still starts for the first account.
      expect(manager.startSync).toHaveBeenCalledTimes(1)
    })

    it('publishes the refresh after connecting when nothing changed meanwhile', async () => {
      const { manager, asManager } = managerWith({
        getAccounts: vi.fn(() => [{ id: 'a1' }])
      })
      registerCalendarIpc(asManager)

      await handler('calendar:connect')({}, 'google')
      await flush()

      expect(send).toHaveBeenCalledWith('calendar:events-updated', [])
      expect(manager.startSync).toHaveBeenCalledTimes(1)
    })
  })

  describe('account status', () => {
    type Handler = (...args: unknown[]) => Promise<unknown>
    const handler = (channel: string): Handler =>
      handle.mock.calls.find(([name]) => name === channel)![1] as Handler
    const statuses = [
      {
        accountId: 'a1',
        provider: 'local-outlook',
        reason: 'outlook-closed',
        usingSavedCopy: true,
        syncedAt: 5
      }
    ]

    it('returns the manager statuses from calendar:get-status', async () => {
      const manager = { ...managerStatusStubs(), getAccountStatuses: vi.fn(() => statuses) }

      registerCalendarIpc(manager as unknown as CalendarManager)

      expect(handler('calendar:get-status')({})).toBe(statuses)
    })

    it('pushes the full list to every window when the manager reports a change', () => {
      const manager = managerStatusStubs()
      registerCalendarIpc(manager as unknown as CalendarManager)

      const listener = manager.onStatusChanged.mock.calls[0][0] as (s: unknown) => void
      listener(statuses)

      expect(send).toHaveBeenCalledWith('calendar:status-updated', statuses)
    })

    it('pushes a status change caused by calendar:get-events, which never publishes events', async () => {
      const real = new CalendarManager()
      const providers = (real as unknown as { providers: Map<string, unknown> }).providers
      providers.set('google', {
        providerType: 'google',
        disconnect: vi.fn(),
        fetchUpcomingEvents: vi.fn().mockRejectedValue(new Error('Request failed with 503')),
        fetchRecentEvents: vi.fn()
      })
      ;(real as unknown as { accounts: unknown[] }).accounts = [
        { id: 'g1', provider: 'google', email: 'g@example.test', connectedAt: 1 }
      ]
      registerCalendarIpc(real)

      await handler('calendar:get-events')({})

      expect(send).not.toHaveBeenCalledWith('calendar:events-updated', expect.anything())
      expect(send).toHaveBeenCalledWith('calendar:status-updated', [
        {
          accountId: 'g1',
          provider: 'google',
          reason: 'sync-failed',
          usingSavedCopy: false,
          syncedAt: null
        }
      ])
    })
  })

  it('does not report a refused macOS Calendar permission as a calendar connection failure', async () => {
    const manager = {
      connect: vi.fn().mockRejectedValue(new MacCalendarPermissionError('denied')),
      fetchAllUpcomingEvents: vi.fn(),
      getAccounts: vi.fn(() => []),
      startSync: vi.fn(),
      ...managerStatusStubs()
    } as unknown as CalendarManager

    registerCalendarIpc(manager)

    const connectHandler = handle.mock.calls.find(
      ([channel]) => channel === 'calendar:connect'
    )?.[1] as ((_event: unknown, provider: CalendarProviderType) => Promise<unknown>) | undefined

    await expect(connectHandler?.({}, 'macos-calendar')).rejects.toBeInstanceOf(
      MacCalendarPermissionError
    )

    expect(logAutodocFailure).not.toHaveBeenCalled()
  })

  it('still reports other macOS Calendar connection failures', async () => {
    const manager = {
      connect: vi.fn().mockRejectedValue(new Error('Could not read macOS Calendar.')),
      fetchAllUpcomingEvents: vi.fn(),
      getAccounts: vi.fn(() => []),
      startSync: vi.fn(),
      ...managerStatusStubs()
    } as unknown as CalendarManager

    registerCalendarIpc(manager)

    const connectHandler = handle.mock.calls.find(
      ([channel]) => channel === 'calendar:connect'
    )?.[1] as ((_event: unknown, provider: CalendarProviderType) => Promise<unknown>) | undefined

    await expect(connectHandler?.({}, 'macos-calendar')).rejects.toThrow('Could not read')

    expect(logAutodocFailure).toHaveBeenCalledWith(
      expect.objectContaining({ context: expect.objectContaining({ provider: 'macos-calendar' }) })
    )
  })

  describe('local calendar sources', () => {
    const realPlatform = process.platform
    const setPlatform = (platform: NodeJS.Platform): void => {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    }
    const sources = async (): Promise<unknown> => {
      registerCalendarIpc({ ...managerStatusStubs() } as unknown as CalendarManager)
      const handler = handle.mock.calls.find(
        ([channel]) => channel === 'calendar:get-local-sources'
      )![1] as () => Promise<unknown>
      return handler()
    }

    afterEach(() => setPlatform(realPlatform))

    it('offers only Local Outlook on Windows, never macOS Calendar', async () => {
      setPlatform('win32')

      await expect(sources()).resolves.toEqual({ localOutlook: true, macosCalendar: false })
    })

    it('offers only macOS Calendar on a Mac', async () => {
      setPlatform('darwin')

      await expect(sources()).resolves.toEqual({ localOutlook: false, macosCalendar: true })
    })

    it('offers nothing on other platforms', async () => {
      setPlatform('linux')

      await expect(sources()).resolves.toEqual({ localOutlook: false, macosCalendar: false })
    })

    it('no longer registers the old Local Outlook availability channel', () => {
      registerCalendarIpc({ ...managerStatusStubs() } as unknown as CalendarManager)

      const channels = handle.mock.calls.map(([channel]) => channel)
      expect(channels).toContain('calendar:get-local-sources')
      expect(channels).not.toContain('calendar:get-local-outlook-availability')
    })
  })

  describe('which reads count as the user asking', () => {
    const run = async (channel: string): Promise<ReturnType<typeof vi.fn>> => {
      const fetchAllUpcomingEvents = vi.fn(async () => [])
      registerCalendarIpc({
        ...managerStatusStubs(),
        fetchAllUpcomingEvents,
        getAccountRevision: () => 0
      } as unknown as CalendarManager)
      const handler = handle.mock.calls.find(
        ([name]) => name === channel
      )![1] as () => Promise<void>
      await handler()
      return fetchAllUpcomingEvents
    }

    it('treats calendar:sync, the Sync button, as the user asking', async () => {
      const fetch = await run('calendar:sync')

      expect(fetch).toHaveBeenCalledWith({ userInitiated: true })
    })

    it('does not treat opening Upcoming (calendar:get-events) as the user asking', async () => {
      const fetch = await run('calendar:get-events')

      expect(fetch).toHaveBeenCalledWith(undefined)
    })
  })

  describe('accounts that change on their own', () => {
    it('pushes the full account list to every window', () => {
      const manager = managerStatusStubs()
      registerCalendarIpc(manager as unknown as CalendarManager)
      const accounts = [
        { id: 'm1', provider: 'macos-calendar', email: '', connectedAt: 1, syncIssue: null }
      ]

      const listener = manager.onAccountsChanged.mock.calls[0][0] as (a: unknown) => void
      listener(accounts)

      expect(send).toHaveBeenCalledWith('calendar:accounts-updated', accounts)
    })
  })

  describe('auto-record on a meeting that replaced duplicates', () => {
    type Handler = (...args: unknown[]) => unknown
    const handler = (channel: string): Handler =>
      handle.mock.calls.find(([name]) => name === channel)![1] as Handler

    const survivor: CalendarEvent = {
      id: 'google_g1',
      externalId: 'g1',
      accountId: 'google-account',
      provider: 'google',
      recurringEventId: 'google-series',
      title: 'Weekly sync',
      startTime: 1,
      endTime: 2,
      attendees: [],
      meetingUrl: null,
      autoRecord: 'off',
      syncedAt: 1,
      mergedFrom: [{ id: 'macos-calendar_m1', recurringEventId: 'mac-series' }]
    }

    function register(): (events: CalendarEvent[]) => CalendarEvent[] {
      return registerCalendarIpc({
        ...managerStatusStubs(),
        fetchAllUpcomingEvents: vi.fn(async () => [survivor]),
        getAccountRevision: () => 0
      } as unknown as CalendarManager)
    }

    it('applies a series choice saved under the removed macOS copy', () => {
      setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
      const publish = register()

      const published = publish([survivor])

      expect(published[0].autoRecord).toBe('series')
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [
        expect.objectContaining({ id: 'google_g1', autoRecord: 'series' })
      ])
    })

    it('applies a once choice saved under the removed copy', () => {
      setAutoRecord('macos-calendar_m1', null, 'once')

      expect(register()([survivor])[0].autoRecord).toBe('once')
    })

    it('keeps its own choice when the removed copy has none', () => {
      setAutoRecord('google_g1', 'google-series', 'once')

      expect(register()([survivor])[0].autoRecord).toBe('once')
    })

    it('leaves an event with no merged copies as before', () => {
      setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
      const plain = { ...survivor, mergedFrom: undefined }

      expect(register()([plain])[0].autoRecord).toBe('off')
    })

    it('switches the choice off on the removed copy too when the user switches the survivor off', async () => {
      setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
      register()
      await (handler('calendar:get-events') as () => Promise<unknown>)()
      const edit = handler('calendar:set-auto-record')

      edit({}, 'google_g1', 'google-series', 'off')

      expect(send).toHaveBeenLastCalledWith('calendar:events-updated', [
        expect.objectContaining({ id: 'google_g1', autoRecord: 'off' })
      ])
      expect(getAutoRecordMode('macos-calendar_m1', 'mac-series')).toBe('off')
      expect(getAutoRecordMode('google_g1', 'google-series')).toBe('off')
    })

    it.each(['series', 'once'] as const)(
      'writes a %s choice to the survivor and to the removed copy',
      async (mode) => {
        register()
        await (handler('calendar:get-events') as () => Promise<unknown>)()
        const edit = handler('calendar:set-auto-record')

        edit({}, 'google_g1', 'google-series', mode)

        expect(send).toHaveBeenLastCalledWith('calendar:events-updated', [
          expect.objectContaining({ id: 'google_g1', autoRecord: mode })
        ])
        expect(getAutoRecordMode('google_g1', 'google-series')).toBe(mode)
        expect(getAutoRecordMode('macos-calendar_m1', 'mac-series')).toBe(mode)
      }
    )

    it('keeps the choice when the source of the surviving copy is disconnected', async () => {
      const register2 = register()
      await (handler('calendar:get-events') as () => Promise<unknown>)()
      handler('calendar:set-auto-record')({}, 'google_g1', 'google-series', 'series')

      // Google is gone: the macOS copy is no longer merged into anything.
      const macCopy: CalendarEvent = {
        ...survivor,
        id: 'macos-calendar_m1',
        provider: 'macos-calendar',
        recurringEventId: 'mac-series',
        mergedFrom: undefined
      }

      expect(register2([macCopy])[0].autoRecord).toBe('series')
    })

    it('does not change a choice made on another event', async () => {
      setAutoRecord('macos-calendar_other', 'other-series', 'series')
      register()
      await (handler('calendar:get-events') as () => Promise<unknown>)()

      handler('calendar:set-auto-record')({}, 'google_g1', 'google-series', 'once')

      expect(getAutoRecordMode('macos-calendar_other', 'other-series')).toBe('series')
    })
  })

  describe('auto-record on a series that two sources both list', () => {
    type Handler = (...args: unknown[]) => unknown
    const handler = (channel: string): Handler =>
      handle.mock.calls.find(([name]) => name === channel)![1] as Handler

    const UID = 'Series-U@example.test'
    const base: CalendarEvent = {
      id: '',
      externalId: '',
      accountId: 'acct',
      provider: 'google',
      recurringEventId: null,
      title: 'Weekly sync',
      startTime: 1,
      endTime: 2,
      attendees: [],
      meetingUrl: null,
      autoRecord: 'off',
      syncedAt: 1
    }
    // g1 absorbed its macOS twin; g2 to g4 have no twin because macOS reads only a week ahead.
    const g1: CalendarEvent = {
      ...base,
      id: 'google_g1',
      recurringEventId: 'google-series',
      iCalUid: UID,
      mergedFrom: [{ id: 'macos-calendar_m1', recurringEventId: 'mac-series', iCalUid: UID }]
    }
    const google = (n: number, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
      ...base,
      id: `google_g${n}`,
      recurringEventId: 'google-series',
      iCalUid: UID.toLowerCase(),
      ...extra
    })
    const g2 = google(2)
    const g3 = google(3)
    const g4 = google(4)
    const modes = (events: CalendarEvent[]): AutoRecordMode[] => events.map((e) => e.autoRecord)

    function register(): (events: CalendarEvent[]) => CalendarEvent[] {
      return registerCalendarIpc({
        ...managerStatusStubs(),
        fetchAllUpcomingEvents: vi.fn(async () => []),
        getAccountRevision: () => 0
      } as unknown as CalendarManager)
    }

    it('shows a rule set on the macOS copy on every occurrence, now and in a Google-only view', () => {
      setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
      const publish = register()

      expect(modes(publish([g1, g2, g3, g4]))).toEqual(['series', 'series', 'series', 'series'])
      // Only Google is connected now: nothing links the later occurrences to the macOS key.
      expect(modes(publish([g2, g3, g4]))).toEqual(['series', 'series', 'series'])
      expect(modes(publish([g3, g4]))).toEqual(['series', 'series'])
    })

    it('shows a rule set on a Google copy on a macOS-only occurrence, matching the UID loosely', () => {
      const publish = register()
      publish([g1, g2])
      handler('calendar:set-auto-record')({}, 'google_g2', 'google-series', 'series')

      const macOnly: CalendarEvent = {
        ...base,
        id: 'macos-calendar_m9',
        provider: 'macos-calendar',
        recurringEventId: 'mac-series-9',
        iCalUid: `  ${UID.toUpperCase()} `
      }

      expect(modes(publish([macOnly]))).toEqual(['series'])
    })

    it('does not spread to a one-off event that shares the UID', () => {
      setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
      const oneOff = google(5, { recurringEventId: null })
      const publish = register()

      expect(modes(publish([g1, g2, oneOff]))).toEqual(['series', 'series', 'off'])
    })

    it('does not spread to events with another or no UID', () => {
      setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
      const publish = register()

      expect(
        modes(
          publish([
            g1,
            google(2, { iCalUid: 'other@example.test' }),
            google(3, { iCalUid: null }),
            google(4, { iCalUid: '  ' })
          ])
        )
      ).toEqual(['series', 'off', 'off', 'off'])
    })

    it('takes the UID from the events main published, not from the renderer', () => {
      const publish = register()
      publish([g1, g2, g3])

      // The renderer cannot name a UID: any extra argument it sends is ignored.
      handler('calendar:set-auto-record')({}, 'google_g2', 'google-series', 'series', 'forged-uid')
      const other = google(6, { id: 'google_x', recurringEventId: 'x', iCalUid: 'forged-uid' })

      expect(modes(publish([g1, g2, g3, other]))).toEqual(['series', 'series', 'series', 'off'])
    })

    it('turns the whole series off from any occurrence, and it stays off', () => {
      setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
      const publish = register()
      publish([g1, g2, g3, g4])

      handler('calendar:set-auto-record')({}, 'google_g3', 'google-series', 'off')

      expect(send).toHaveBeenLastCalledWith(
        'calendar:events-updated',
        [g1, g2, g3, g4].map((e) => expect.objectContaining({ id: e.id, autoRecord: 'off' }))
      )
      expect(getAutoRecordMode('macos-calendar_m1', 'mac-series')).toBe('off')
      expect(modes(publish([g1, g2, g3, g4]))).toEqual(['off', 'off', 'off', 'off'])
      expect(modes(publish([g2, g3, g4]))).toEqual(['off', 'off', 'off'])
    })

    it('stays off when the macOS copy comes back, after turning off in a Google-only view', () => {
      setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
      const publish = register()
      publish([g1, g2, g3, g4])
      publish([g2, g3, g4])

      handler('calendar:set-auto-record')({}, 'google_g3', 'google-series', 'off')

      const macCopy: CalendarEvent = {
        ...base,
        id: 'macos-calendar_m1',
        provider: 'macos-calendar',
        recurringEventId: 'mac-series',
        iCalUid: UID
      }
      expect(modes(publish([macCopy]))).toEqual(['off'])
      expect(modes(publish([g1, g2, g3, g4]))).toEqual(['off', 'off', 'off', 'off'])
    })

    it('makes Once on one occurrence apply to it alone and end the series', () => {
      setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
      const publish = register()
      publish([g1, g2, g3, g4])

      handler('calendar:set-auto-record')({}, 'google_g2', 'google-series', 'once')

      expect(modes(publish([g1, g2, g3, g4]))).toEqual(['off', 'once', 'off', 'off'])
      expect(modes(publish([g2, g3, g4]))).toEqual(['once', 'off', 'off'])
    })

    it('leaves other series alone when one is turned off', () => {
      setAutoRecord('macos-calendar_other', 'other-series', 'series')
      const other = google(7, { id: 'google_o', recurringEventId: 'other-series', iCalUid: 'o@x' })
      const publish = register()
      publish([g1, g2, other])

      handler('calendar:set-auto-record')({}, 'google_g2', 'google-series', 'off')

      expect(modes(publish([g1, g2, other]))).toEqual(['off', 'off', 'series'])
    })
    it('ends the series everywhere when Off is chosen on an occurrence with no UID and no merged copy', () => {
      // Series was chosen through the Microsoft-like survivor that absorbed a macOS copy.
      const ms1: CalendarEvent = {
        ...base,
        id: 'microsoft_s1',
        provider: 'microsoft',
        recurringEventId: 'ms-series',
        iCalUid: null,
        mergedFrom: [{ id: 'macos-calendar_m1', recurringEventId: 'mac-series' }]
      }
      const ms2: CalendarEvent = { ...ms1, id: 'microsoft_s2', mergedFrom: undefined }
      const mac3: CalendarEvent = {
        ...base,
        id: 'macos-calendar_m3',
        provider: 'macos-calendar',
        recurringEventId: 'mac-series',
        iCalUid: UID
      }
      const publish = register()
      publish([ms1, ms2, mac3])
      handler('calendar:set-auto-record')({}, 'microsoft_s1', 'ms-series', 'series')
      expect(modes(publish([ms1, ms2, mac3]))).toEqual(['series', 'series', 'series'])

      handler('calendar:set-auto-record')({}, 'microsoft_s2', 'ms-series', 'off')

      expect(modes(publish([ms1, ms2, mac3]))).toEqual(['off', 'off', 'off'])
      expect(modes(publish([ms1, ms2, mac3]))).toEqual(['off', 'off', 'off'])
    })

    it('does not tie two series together when a time-slot merge joins their occurrences', () => {
      // Series B is on. An occurrence of series A absorbed an occurrence of B by time slot.
      const b1: CalendarEvent = {
        ...base,
        id: 'google_b1',
        recurringEventId: 'series-b',
        iCalUid: 'uid-b@example.test'
      }
      const a1: CalendarEvent = {
        ...base,
        id: 'google_a1',
        recurringEventId: 'series-a',
        iCalUid: 'uid-a@example.test',
        mergedFrom: [
          {
            id: 'macos-calendar_b9',
            recurringEventId: 'series-b',
            iCalUid: 'uid-b@example.test'
          }
        ]
      }
      const a2: CalendarEvent = { ...a1, id: 'google_a2', mergedFrom: undefined }
      const a3: CalendarEvent = { ...a2, id: 'google_a3' }
      setAutoRecord('macos-calendar_b9', 'series-b', 'series')
      const publish = register()

      // The merged row shows the B choice, as before; other A occurrences stay off.
      expect(modes(publish([a1, a2, a3, b1]))).toEqual(['series', 'off', 'off', 'series'])
      expect(modes(publish([a2, a3]))).toEqual(['off', 'off'])
    })

    describe('when the surviving event has no UID', () => {
      // A survivor from a source that exposes no UID, holding the macOS copy it replaced.
      const survivor: CalendarEvent = {
        ...base,
        id: 'microsoft_s1',
        provider: 'microsoft',
        recurringEventId: 'ms-series',
        iCalUid: null,
        mergedFrom: [{ id: 'macos-calendar_m1', recurringEventId: 'mac-series' }]
      }
      const macOnly = (n: number): CalendarEvent => ({
        ...base,
        id: `macos-calendar_m${n}`,
        provider: 'macos-calendar',
        recurringEventId: 'mac-series',
        iCalUid: UID
      })

      it.each(['off', 'once'] as const)(
        'ends the series on macOS-only occurrences when %s is chosen on it, and keeps it ended',
        (mode) => {
          setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
          const publish = register()
          // A macOS-only publish learns the series under its UID.
          expect(modes(publish([macOnly(1), macOnly(2)]))).toEqual(['series', 'series'])
          publish([survivor, macOnly(2)])

          handler('calendar:set-auto-record')({}, 'microsoft_s1', 'ms-series', mode)

          expect(modes(publish([macOnly(2), macOnly(3)]))).toEqual(['off', 'off'])
          expect(modes(publish([survivor, macOnly(2)]))).toEqual([mode, 'off'])
          // The macOS copy the survivor replaced holds the once choice itself.
          expect(modes(publish([macOnly(1), macOnly(2), macOnly(3)]))).toEqual([mode, 'off', 'off'])
        }
      )

      it('ends the series for an event main no longer lists, when its ID is in a UID entry', () => {
        setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
        const publish = register()
        publish([macOnly(1), macOnly(2)])
        publish([g2])

        handler('calendar:set-auto-record')({}, 'macos-calendar_m1', 'mac-series', 'off')

        expect(modes(publish([macOnly(2), g2]))).toEqual(['off', 'off'])
      })

      it("uses main's recurring ID for a listed event, not the renderer's", () => {
        setAutoRecord('macos-calendar_m1', 'mac-series', 'series')
        const publish = register()
        publish([macOnly(1), macOnly(2)])

        handler('calendar:set-auto-record')({}, 'macos-calendar_m2', 'forged-series', 'off')

        expect(modes(publish([macOnly(1), macOnly(2)]))).toEqual(['off', 'off'])
      })
    })
  })

  describe('"Always pick it" for a repeating meeting', () => {
    type Handler = (...args: unknown[]) => unknown
    const handler = (channel: string): Handler =>
      handle.mock.calls.find(([name]) => name === channel)![1] as Handler

    const weekly = (n: number, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
      id: `google_w${n}`,
      externalId: `w${n}`,
      accountId: 'google-account',
      provider: 'google',
      recurringEventId: 'weekly-series',
      title: 'Weekly sync',
      startTime: n,
      endTime: n + 1,
      attendees: [],
      meetingUrl: null,
      autoRecord: 'off',
      syncedAt: 1,
      iCalUid: 'weekly@example.test',
      ...extra
    })
    const oneOff = weekly(9, { id: 'google_once', recurringEventId: null, iCalUid: null })

    function register(): (events: CalendarEvent[]) => CalendarEvent[] {
      return registerCalendarIpc({
        ...managerStatusStubs(),
        fetchAllUpcomingEvents: vi.fn(async () => []),
        getAccountRevision: () => 0
      } as unknown as CalendarManager)
    }

    it('stamps preferredSeries only on occurrences of a preferred series', () => {
      const publish = register()
      const events = [weekly(1), weekly(2), oneOff]
      publish(events)
      handler('calendar:set-preferred-series')({}, 'google_w1', true)

      const stamped = send.mock.calls.filter(([channel]) => channel === 'calendar:events-updated')
      const last = stamped[stamped.length - 1][1] as CalendarEvent[]
      expect(last.find((event) => event.id === 'google_w1')?.preferredSeries).toBe(true)
      expect(last.find((event) => event.id === 'google_w2')?.preferredSeries).toBe(true)
      expect(last.find((event) => event.id === 'google_once')).not.toHaveProperty('preferredSeries')
    })

    it('stops the preference, and is told apart from auto-record', () => {
      const publish = register()
      publish([weekly(1), weekly(2)])
      handler('calendar:set-auto-record')({}, 'google_w1', 'weekly-series', 'series')
      handler('calendar:set-preferred-series')({}, 'google_w1', true)
      handler('calendar:set-preferred-series')({}, 'google_w2', false)

      const published = publish([weekly(1), weekly(2)])
      expect(published.map((event) => event.preferredSeries)).toEqual([undefined, undefined])
      // The auto-record choice is not touched.
      expect(published.map((event) => event.autoRecord)).toEqual(['series', 'series'])
    })

    it('republishes the events so Upcoming shows or drops the pin at once', () => {
      register()([weekly(1)])
      send.mockClear()
      handler('calendar:set-preferred-series')({}, 'google_w1', true)
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [
        expect.objectContaining({ id: 'google_w1', preferredSeries: true })
      ])
      send.mockClear()
      handler('calendar:set-preferred-series')({}, 'google_w1', false)
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [
        expect.not.objectContaining({ preferredSeries: true })
      ])
    })

    it('reads the pick lists a fixed number of times per publish, not once per event', () => {
      const publish = register()
      handler('calendar:set-preferred-series')
      const many = Array.from({ length: 60 }, (_, i) => weekly(i + 1))
      publish(many)
      pickReads.count = 0
      publish(many)
      const small = pickReads.count
      pickReads.count = 0
      publish(many.slice(0, 3))
      expect(pickReads.count).toBe(small)
      expect(small).toBeLessThanOrEqual(12)
    })

    it('treats a repeating meeting known only through a removed copy like any other', () => {
      // The recurring ID of this deduped event comes only from the copy merged into it.
      const merged = weekly(1, {
        recurringEventId: null,
        iCalUid: null,
        mergedFrom: [{ id: 'macos-calendar_m1', recurringEventId: 'mac-series' }]
      } as Partial<CalendarEvent>)
      const publish = register()
      publish([merged])
      send.mockClear()
      handler('calendar:set-preferred-series')({}, 'google_w1', true)
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [
        expect.objectContaining({ id: 'google_w1', preferredSeries: true })
      ])
      send.mockClear()
      handler('calendar:set-preferred-series')({}, 'google_w1', false)
      expect(send).toHaveBeenCalledWith('calendar:events-updated', [
        expect.not.objectContaining({ preferredSeries: true })
      ])
    })

    it('validates its arguments and the event, like the auto-record edit', () => {
      register()([weekly(1), oneOff])
      const set = handler('calendar:set-preferred-series')
      for (const bad of [undefined, null, 5, '', 'x'.repeat(2000), {}]) {
        expect(() => set({}, bad, true)).toThrow('Invalid calendar event')
      }
      for (const bad of ['yes', 1, null, undefined]) {
        expect(() => set({}, 'google_w1', bad)).toThrow('Invalid series preference')
      }
      // An event main never published, and one that does not repeat, cannot be preferred.
      expect(() => set({}, 'google_unknown', true)).toThrow('Unknown calendar event')
      expect(() => set({}, 'google_once', true)).toThrow('Not a repeating meeting')
      // A meeting that does not repeat can still be un-preferred harmlessly.
      expect(() => set({}, 'google_once', false)).not.toThrow()
    })
  })
})
