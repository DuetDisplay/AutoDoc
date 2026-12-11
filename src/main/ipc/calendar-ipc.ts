import { ipcMain, BrowserWindow } from 'electron'
import type { CalendarManager } from '../services/calendar-manager'
import {
  getEventAutoRecordMode,
  getEventSeriesPickFrom,
  isSeriesEvent,
  readSeriesPicks,
  learnAutoRecordSeries,
  learnSeriesPicks,
  setEventAutoRecord,
  setEventSeriesPick
} from '../services/auto-record-store'
import type {
  AutoRecordMode,
  CalendarAccount,
  CalendarAccountStatus,
  CalendarEvent,
  CalendarProviderType,
  LocalCalendarSources
} from '../../shared/types'
import {
  connectE2ECalendar,
  disconnectE2ECalendar,
  getE2ECalendarAccounts,
  getE2ECalendarChoices,
  getE2ECalendarEvents,
  getE2ECalendarStatuses,
  getE2EPlatform,
  getE2EOpenOutlookResult,
  setE2ESelectedCalendars
} from '../services/e2e-fixtures'
import { logAutodocFailure } from '../services/autodoc-log'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  MacCalendarPermissionError,
  OutlookNotRunningError
} from '../services/calendar-error-classification'
import { getConfiguredAuthWorkerUrl, isOfficialAutoDocBuild } from '../services/distribution-config'
import {
  isLocalOutlookSupportedPlatform,
  isOutlookInstalled
} from '../services/local-outlook-calendar'
import { applyRendererTimeZone } from '../services/time-zone'
import { macCalendarHelper } from '../services/mac-calendar-helper'
import { tMain } from '../services/ui-locale'
import { setCalendarLabelRepublisher } from '../services/calendar-label-refresh'
import { toPublicAccount } from '../../shared/calendar-labels'
import { registerOpenLocalOutlookIpc } from './open-local-outlook-ipc'

const isE2E = process.env.AUTODOC_E2E === '1'

export function registerCalendarIpc(
  calendarManager: CalendarManager,
  onEventsUpdated?: (events: CalendarEvent[]) => void,
  onConnectionChanged?: (connected: boolean) => void
): (events: CalendarEvent[]) => CalendarEvent[] {
  let latestEvents: CalendarEvent[] = []

  // The manager reports a change from the fetch that caused it, under the same account set and
  // calendar choice guards as the events. That covers fetches that never publish events
  // (`calendar:get-events`), so the notice is not tied to `publishEvents`. As a result the events
  // and the notice can reach the renderer in either order.
  if (!isE2E) calendarManager.onStatusChanged(pushStatusesToRenderer)
  // Accounts change on their own too: marked as needing a reconnect, or resumed when macOS
  // Calendar access comes back. Settings only reads them when it opens.
  if (!isE2E) calendarManager.onAccountsChanged(pushAccountsToRenderer)

  // Names or colours that arrive outside a sync (a slow refresh, the picker) and a language change
  // re-stamp what main last published, so labels never wait for the next sync.
  const republishLabels = (): void => {
    if (latestEvents.length > 0) publishEvents(latestEvents)
  }
  calendarManager.onCalendarMetaChanged?.(republishLabels)
  setCalendarLabelRepublisher(republishLabels)

  const rememberEvents = (events: CalendarEvent[]): CalendarEvent[] => {
    latestEvents = events
    // Before resolving, so a series choice shows on every occurrence of the series.
    learnAutoRecordSeries(events)
    learnSeriesPicks(events)
    return applyEventState(events, calendarManager)
  }

  // Use the same saved preferences for startup sync, connection sync, and edits.
  const publishEvents = (events: CalendarEvent[]): CalendarEvent[] => {
    const enriched = rememberEvents(events)
    pushEventsToRenderer(enriched)
    onEventsUpdated?.(enriched)
    return enriched
  }

  // Fetches upcoming events and publishes them, unless the accounts or a calendar choice
  // changed meanwhile: a fetch that finishes late must not overwrite a newer choice.
  // Returns false when the fetch failed (already logged), so callers can tell.
  async function publishLatestUpcoming(reason: string): Promise<boolean> {
    const revision = calendarManager.getAccountRevision()
    try {
      const events = await calendarManager.fetchAllUpcomingEvents()
      if (calendarManager.getAccountRevision() === revision) publishEvents(events)
      return true
    } catch (err) {
      logAutodocFailure({
        area: 'calendar',
        message: 'Failed to refresh events after calendar change',
        error: err,
        context: { reason }
      })
      return false
    }
  }

  // Fetches upcoming events for a caller that needs the result. If the accounts or a
  // calendar choice changed while it ran, fetches once more, so the caller never gets
  // (or remembers) events read under the old choice.
  async function fetchCurrentUpcoming(userInitiated = false): Promise<CalendarEvent[]> {
    return (await fetchCurrentUpcomingAt(userInitiated)).events
  }

  // Also returns the revision the result was read under: the one taken before the final fetch.
  async function fetchCurrentUpcomingAt(
    userInitiated = false
  ): Promise<{ events: CalendarEvent[]; revision: number }> {
    const revision = calendarManager.getAccountRevision()
    const events = await calendarManager.fetchAllUpcomingEvents(
      userInitiated ? { userInitiated } : undefined
    )
    if (calendarManager.getAccountRevision() === revision) return { events, revision }
    const retryRevision = calendarManager.getAccountRevision()
    return { events: await calendarManager.fetchAllUpcomingEvents(), revision: retryRevision }
  }

  ipcMain.handle('calendar:connect', async (_event, providerType: CalendarProviderType) => {
    if (isE2E) {
      const account = connectE2ECalendar(providerType)
      publishEvents(getE2ECalendarEvents())
      pushConnectionStatus(true)
      onConnectionChanged?.(true)
      return account
    }

    try {
      const account = await calendarManager.connect(providerType)

      // Announce the connection and return as soon as the account is saved.
      // Fetching upcoming events is a second network round-trip; if we block the
      // IPC return (and the connection-changed broadcast) on it, the renderer's
      // focus-abandon timer can fire first and discard the success, leaving
      // onboarding stuck on the connect screen until relaunch. Events are pushed
      // best-effort below and the renderer also listens for calendar:events-updated.
      pushConnectionStatus(true)
      onConnectionChanged?.(true)

      void (async () => {
        const refreshed = await publishLatestUpcoming('connected')
        // Start sync if this is the first account
        if (refreshed && calendarManager.getAccounts().length === 1) {
          calendarManager.startSync(publishEvents)
        }
      })()

      return toPublicAccount(account)
    } catch (err) {
      if (err instanceof Error && err.message === CALENDAR_CONNECTION_CANCELLED_MESSAGE) throw err
      if (err instanceof OutlookNotRunningError) throw err
      // Saying "Don't Allow" at the macOS prompt is an answer, not a failure of the app.
      if (err instanceof MacCalendarPermissionError) throw err
      logAutodocFailure({
        area: 'calendar',
        message: 'Calendar connection failed',
        error: err,
        context: {
          provider: providerType,
          authWorkerConfigured: Boolean(getConfiguredAuthWorkerUrl()),
          officialBuild: isOfficialAutoDocBuild()
        }
      })
      throw err
    }
  })

  registerOpenLocalOutlookIpc({ isE2E, e2eResult: getE2EOpenOutlookResult })

  ipcMain.handle('calendar:cancel-connect', async () => {
    if (isE2E) return
    await calendarManager.cancelConnect()
  })

  ipcMain.handle('calendar:disconnect', async (_event, accountId: string) => {
    if (isE2E) {
      disconnectE2ECalendar(accountId)
      publishEvents(getE2ECalendarEvents())
      const connected = getE2ECalendarAccounts().length > 0
      pushConnectionStatus(connected)
      onConnectionChanged?.(connected)
      return
    }

    await calendarManager.disconnect(accountId)

    if (calendarManager.getAccounts().length === 0) {
      calendarManager.stopSync()
    }

    // Push updated events to renderer
    await publishLatestUpcoming('disconnected')
    const connected = calendarManager.getAccounts().length > 0
    pushConnectionStatus(connected)
    onConnectionChanged?.(connected)
  })

  ipcMain.handle('calendar:get-accounts', () => {
    if (isE2E) {
      return getE2ECalendarAccounts()
    }

    return calendarManager.getAccounts()
  })

  ipcMain.handle('calendar:get-status', () => {
    if (isE2E) return getE2ECalendarStatuses()
    return calendarManager.getAccountStatuses()
  })

  // Which sources that read another app on this computer can be offered. Only the answer for
  // this platform is true: macOS Calendar (local) is never offered off macOS.
  ipcMain.handle('calendar:get-local-sources', async (): Promise<LocalCalendarSources> => {
    if (isE2E) {
      return {
        localOutlook: getE2EPlatform() === 'win32',
        macosCalendar: getE2EPlatform() === 'darwin'
      }
    }

    return {
      localOutlook: isLocalOutlookSupportedPlatform() ? await isOutlookInstalled() : false,
      macosCalendar: macCalendarHelper.isAvailable()
    }
  })

  ipcMain.handle('calendar:list-calendars', async (_event, accountId: unknown) => {
    if (typeof accountId !== 'string') throw new Error('Invalid calendar account')
    if (isE2E) return getE2ECalendarChoices(accountId)
    const revision = calendarManager.getAccountRevision()
    const result = await calendarManager.listCalendars(accountId)
    // Listing repairs a choice whose calendars have all disappeared. Events read under
    // the dead choice are on screen, so refresh them.
    if (calendarManager.getAccountRevision() !== revision) {
      void publishLatestUpcoming('selection-repaired')
    }
    return result
  })

  ipcMain.handle(
    'calendar:set-selected-calendars',
    async (_event, accountId: unknown, calendarIds: unknown) => {
      if (typeof accountId !== 'string') throw new Error('Invalid calendar account')
      if (!Array.isArray(calendarIds) || calendarIds.some((id) => typeof id !== 'string')) {
        throw new Error('Invalid calendar selection')
      }
      if (isE2E) {
        const account = setE2ESelectedCalendars(accountId, calendarIds as string[])
        publishEvents(getE2ECalendarEvents())
        return account
      }

      const account = await calendarManager.setSelectedCalendars(accountId, calendarIds as string[])
      // Return as soon as the choice is saved; a checkbox must never wait on the network.
      void publishLatestUpcoming('selection-changed')
      return toPublicAccount(account)
    }
  )

  ipcMain.handle('app:time-zone-changed', (_event, payload: { timeZone?: unknown } | undefined) => {
    const result = applyRendererTimeZone(payload?.timeZone)
    // A real change (not the startup report) can move all-day events: refresh main's copy and
    // push it to the renderer even when Upcoming is not mounted.
    if (result.changed && !result.firstReport) void publishLatestUpcoming('time-zone-changed')
    return result.changed
  })

  ipcMain.handle('calendar:get-events', async () => {
    if (isE2E) {
      const enriched = rememberEvents(getE2ECalendarEvents())
      onEventsUpdated?.(enriched)
      return enriched
    }

    const { events, revision } = await fetchCurrentUpcomingAt()
    // A change that landed after the final fetch has its own refresh, which publishes the
    // current list: this late result must not be remembered or handed to detection over it.
    if (calendarManager.getAccountRevision() !== revision)
      return applyEventState(events, calendarManager)
    const enriched = rememberEvents(events)
    // The renderer asked, so it already gets these as the reply and needs no push (that would
    // echo). Main-process detection holds its own copy: without this it keeps the last
    // scheduled sync's list while the screen shows newer events.
    onEventsUpdated?.(enriched)
    return enriched
  })

  ipcMain.handle('calendar:sync', async () => {
    if (isE2E) {
      const enriched = publishEvents(getE2ECalendarEvents())
      return enriched
    }

    // The Sync button: the user asked for fresh events, so access that was just granted counts.
    const events = await fetchCurrentUpcoming(true)
    const enriched = publishEvents(events)
    return enriched
  })

  ipcMain.handle(
    'calendar:set-auto-record',
    (_event, eventId: string, recurringEventId: string | null, mode: AutoRecordMode) => {
      // The event may stand in for duplicates that were removed, and the series may have other
      // occurrences from other sources. The store writes the choice to each copy, and an "off"
      // or "once" also ends the series choice for every occurrence that shares its UID, so
      // nothing is left switched on. Read from the events main published, not from the
      // renderer, which supplies neither the removed copies nor the UID.
      const known = latestEvents.find((event) => event.id === eventId)
      setEventAutoRecord(
        {
          id: eventId,
          // Main's own copy when it has the event; the renderer's value only as a fallback.
          recurringEventId: known ? known.recurringEventId : recurringEventId,
          iCalUid: known?.iCalUid,
          mergedFrom: known?.mergedFrom
        },
        mode,
        latestEvents
      )
      // Recompute all occurrences locally, including independent once preferences.
      publishEvents(latestEvents)
    }
  )

  // "Always pick it" for a repeating meeting, and its undo from the Upcoming card. Read from the
  // events main published, like the auto-record choice: the renderer supplies only the ID.
  ipcMain.handle(
    'calendar:set-preferred-series',
    (_event, eventId: unknown, preferred: unknown): void => {
      if (typeof eventId !== 'string' || eventId.length === 0 || eventId.length > 1024) {
        throw new Error('Invalid calendar event')
      }
      if (typeof preferred !== 'boolean') throw new Error('Invalid series preference')
      const known = latestEvents.find((event) => event.id === eventId)
      if (!known) throw new Error('Unknown calendar event')
      // Only a meeting that repeats has a series to pick (a recurring ID carried by a removed
      // copy counts, as everywhere). Stopping is always accepted: it only forgets.
      if (preferred && !isSeriesEvent(known)) throw new Error('Not a repeating meeting')
      // Stopping forgets the choice, so the series can be offered again later.
      setEventSeriesPick(known, preferred ? 'preferred' : 'none', latestEvents)
      publishEvents(latestEvents)
    }
  )

  return publishEvents
}

function applyEventState(
  events: CalendarEvent[],
  calendarManager: CalendarManager
): CalendarEvent[] {
  // Both pick lists read once for the whole publish, not once per event.
  const picks = readSeriesPicks()
  return events.map((e) => {
    // Which calendar the event is on; looked up per send, never saved with the event.
    const calendar = calendarManager.describeEventCalendar(e, tMain)
    return {
      ...e,
      // The same decision detection makes, so Upcoming and auto-record always agree.
      autoRecord: getEventAutoRecordMode(e),
      // Only stamped when true: a meeting that does not repeat never has one.
      ...(getEventSeriesPickFrom(picks, e) === 'preferred' ? { preferredSeries: true } : {}),
      calendarLabel: calendar.label,
      calendarColor: calendar.color
    }
  })
}

function pushEventsToRenderer(events: CalendarEvent[]): void {
  const windows = BrowserWindow.getAllWindows()
  for (const win of windows) {
    win.webContents.send('calendar:events-updated', events)
  }
}

function pushStatusesToRenderer(statuses: CalendarAccountStatus[]): void {
  const windows = BrowserWindow.getAllWindows()
  for (const win of windows) {
    win.webContents.send('calendar:status-updated', statuses)
  }
}

function pushAccountsToRenderer(accounts: CalendarAccount[]): void {
  const windows = BrowserWindow.getAllWindows()
  for (const win of windows) {
    win.webContents.send('calendar:accounts-updated', accounts)
  }
}

function pushConnectionStatus(connected: boolean): void {
  const windows = BrowserWindow.getAllWindows()
  for (const win of windows) {
    win.webContents.send('calendar:connection-changed', connected)
  }
}
