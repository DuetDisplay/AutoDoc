import { ipcMain, BrowserWindow } from 'electron'
import type { CalendarManager } from '../services/calendar-manager'
import { setAutoRecord, getAutoRecordMode } from '../services/auto-record-store'
import type {
  AutoRecordMode,
  CalendarAccountStatus,
  CalendarEvent,
  CalendarProviderType
} from '../../shared/types'
import {
  connectE2ECalendar,
  disconnectE2ECalendar,
  getE2ECalendarAccounts,
  getE2ECalendarChoices,
  getE2ECalendarEvents,
  getE2ECalendarStatuses,
  setE2ESelectedCalendars
} from '../services/e2e-fixtures'
import { logAutodocFailure } from '../services/autodoc-log'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  OutlookNotRunningError
} from '../services/calendar-error-classification'
import { getConfiguredAuthWorkerUrl, isOfficialAutoDocBuild } from '../services/distribution-config'
import {
  isLocalOutlookSupportedPlatform,
  isOutlookInstalled
} from '../services/local-outlook-calendar'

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

  const rememberEvents = (events: CalendarEvent[]): CalendarEvent[] => {
    latestEvents = events
    return applyAutoRecordState(events)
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
  async function fetchCurrentUpcoming(): Promise<CalendarEvent[]> {
    const revision = calendarManager.getAccountRevision()
    const events = await calendarManager.fetchAllUpcomingEvents()
    if (calendarManager.getAccountRevision() === revision) return events
    return calendarManager.fetchAllUpcomingEvents()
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

      return account
    } catch (err) {
      if (err instanceof Error && err.message === CALENDAR_CONNECTION_CANCELLED_MESSAGE) throw err
      if (err instanceof OutlookNotRunningError) throw err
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

  ipcMain.handle('calendar:get-local-outlook-availability', async () => {
    if (isE2E) {
      return { platform: 'win32' as const, outlookInstalled: true }
    }

    return {
      platform: process.platform,
      outlookInstalled: isLocalOutlookSupportedPlatform() ? await isOutlookInstalled() : false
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
      return account
    }
  )

  ipcMain.handle('calendar:get-events', async () => {
    if (isE2E) {
      return rememberEvents(getE2ECalendarEvents())
    }

    const events = await fetchCurrentUpcoming()
    return rememberEvents(events)
  })

  ipcMain.handle('calendar:sync', async () => {
    if (isE2E) {
      const enriched = publishEvents(getE2ECalendarEvents())
      return enriched
    }

    const events = await fetchCurrentUpcoming()
    const enriched = publishEvents(events)
    return enriched
  })

  ipcMain.handle(
    'calendar:set-auto-record',
    (_event, eventId: string, recurringEventId: string | null, mode: AutoRecordMode) => {
      setAutoRecord(eventId, recurringEventId, mode)
      // Recompute all occurrences locally, including independent once preferences.
      publishEvents(latestEvents)
    }
  )

  return publishEvents
}

function applyAutoRecordState(events: CalendarEvent[]): CalendarEvent[] {
  return events.map((e) => ({
    ...e,
    autoRecord: getAutoRecordMode(e.id, e.recurringEventId)
  }))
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

function pushConnectionStatus(connected: boolean): void {
  const windows = BrowserWindow.getAllWindows()
  for (const win of windows) {
    win.webContents.send('calendar:connection-changed', connected)
  }
}
