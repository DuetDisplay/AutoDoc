import { translatePlural } from '../../../shared/i18n'
import { useEffect, useMemo, useState } from 'react'
import { PageHeader } from '../components/PageHeader'
import { EventCard } from '../components/EventCard'
import { ConnectCalendar } from '../components/ConnectCalendar'
import { useCalendarStore, selectIsConnected } from '../stores/calendar'
import { useCalendarConnect } from '../hooks/useCalendarConnect'
import { RecordingControls } from '../components/RecordingControls'
import { useRecordingActions } from '../hooks/useRecording'
import { useToastStore } from '../stores/toast'
import { trackEvent } from '../services/analytics'
import { recordDiagnosticAction } from '../services/diagnostic-trail'
import { getCalendarProviderName } from '../services/calendar-provider-labels'
import type {
  CalendarAccount,
  CalendarAccountStatus,
  CalendarEvent,
  CalendarProviderType
} from '../../../shared/types'
import { ROUTES } from '../../../shared/constants'
import { FeedbackPromptSlot } from '../components/FeedbackPromptSlot'
import { useI18n } from '../services/i18n'
import { dateLocaleForUiLanguage } from '../../../shared/ui-language'

let calendarToastShown = false

type Translate = ReturnType<typeof useI18n>['t']

/** Local time, with the date when the copy is from an earlier day. */
function formatSavedCopyTime(syncedAt: number, locale: string, now: Date): string {
  const at = new Date(syncedAt)
  return at.toDateString() === now.toDateString()
    ? at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
    : at.toLocaleString(locale, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
      })
}

/** One quiet line per affected account; accounts with nothing to say yield no line. */
function calendarStatusLines(
  statuses: CalendarAccountStatus[],
  accounts: CalendarAccount[],
  t: Translate,
  locale: string
): { key: string; text: string }[] {
  const now = new Date()
  const lines: { key: string; text: string }[] = []
  // macOS Calendar access turned off in System Settings: the account stays connected but cannot
  // be read. It resumes on its own once access is back, so the line says where to allow it.
  for (const account of accounts) {
    if (account.provider === 'macos-calendar' && account.syncIssue === 'reconnect-required') {
      lines.push({ key: account.id, text: t('settings.syncReconnectRequiredMacos') })
    }
  }
  for (const status of statuses) {
    const time = status.syncedAt === null ? null : formatSavedCopyTime(status.syncedAt, locale, now)
    let text: string | null = null
    if (status.provider === 'local-outlook') {
      if (status.reason === 'outlook-closed') {
        text =
          time === null
            ? t('upcoming.statusOutlookClosed')
            : t('upcoming.statusOutlookClosedSaved', { time })
      } else if (status.reason === 'outlook-not-ready') {
        text =
          time === null
            ? t('upcoming.statusOutlookNotReady')
            : t('upcoming.statusOutlookNotReadySaved', { time })
      } else if (status.reason === 'sync-failed') {
        text =
          time === null
            ? t('upcoming.statusOutlookFailed')
            : t('upcoming.statusOutlookFailedSaved', { time })
      }
    } else if (status.reason === 'calendars-changed') {
      text = t('upcoming.statusMacosCalendarsChanged')
    } else if (status.reason === 'sync-failed') {
      const provider = getCalendarProviderName(status.provider, t)
      text =
        time === null
          ? t('upcoming.statusProviderFailed', { provider })
          : t('upcoming.statusProviderFailedSaved', { provider, time })
    }
    if (text !== null) lines.push({ key: status.accountId, text })
  }
  return lines
}

export function Upcoming({
  feedbackPromptSuppressed = false
}: {
  feedbackPromptSuppressed?: boolean
}) {
  const { language, t } = useI18n()
  const dateLocale = dateLocaleForUiLanguage(language)
  const [calendarChecked, setCalendarChecked] = useState(false)
  const [calendarEventsChecked, setCalendarEventsChecked] = useState(false)
  const [feedbackCalendarReady, setFeedbackCalendarReady] = useState(false)
  const {
    accounts,
    events,
    isSyncing,
    statuses,
    setAccounts,
    addAccount,
    setConnecting,
    setEvents,
    beginSync,
    endSync,
    refreshStatuses,
    subscribeStatuses
  } = useCalendarStore()
  const isConnected = useCalendarStore(selectIsConnected)

  const {
    connectingProvider,
    error: calendarConnectError,
    errorKind: calendarConnectErrorKind,
    connect,
    cancel: cancelConnect
  } = useCalendarConnect({
    onConnected: async (account, provider) => {
      addAccount(account)
      trackEvent('calendar_connected', { provider })
      // The first event fetch can take several seconds (local Outlook reads
      // its calendar over COM). Show the header button in its syncing state
      // instead of flashing "No meetings" while the fetch is in flight.
      // The fetch owns one sync token; the shared flag only clears when the
      // last in-flight fetch releases.
      const syncToken = {}
      beginSync(syncToken)
      try {
        const fetchedEvents = await window.electronAPI.invoke('calendar:get-events')
        setEvents(fetchedEvents)
        void refreshStatuses()
      } finally {
        endSync(syncToken)
      }
    }
  })
  const isConnecting = connectingProvider !== null

  useEffect(() => {
    setConnecting(isConnecting)
  }, [isConnecting, setConnecting])

  useEffect(() => {
    let cancelled = false

    void (async () => {
      try {
        const accts = await window.electronAPI.invoke('calendar:get-accounts')
        if (cancelled) return
        setAccounts(accts)

        if (accts.length > 0) {
          // Startup restore also goes through the COM read for local Outlook
          // accounts; surface it through the header button like a manual sync.
          const syncToken = {}
          beginSync(syncToken)
          try {
            const fetchedEvents = await window.electronAPI.invoke('calendar:get-events')
            if (cancelled) return
            setEvents(fetchedEvents)
            void refreshStatuses()
          } finally {
            endSync(syncToken)
          }
        }
      } catch (err) {
        console.error('Failed to load calendar state:', err)
      } finally {
        if (!cancelled) {
          setCalendarChecked(true)
          setCalendarEventsChecked(true)
        }
      }
    })()

    const unsubscribe = window.electronAPI.on('calendar:events-updated', (updatedEvents) => {
      setEvents(updatedEvents)
    })
    const unsubscribeStatuses = subscribeStatuses()

    return () => {
      cancelled = true
      unsubscribe()
      unsubscribeStatuses()
    }
  }, [beginSync, endSync, refreshStatuses, setAccounts, setEvents, subscribeStatuses])

  useEffect(() => {
    // Only show calendar toast after we've confirmed the connection status.
    // Don't fire on the initial render where isConnected defaults to false.
    if (!calendarChecked) return
    if (!isConnected && !calendarToastShown) {
      calendarToastShown = true
      useToastStore.getState().showToast({
        type: 'calendar',
        message: t('upcoming.connectToast'),
        messageKey: 'upcoming.connectToast',
        action: {
          label: t('upcoming.openSettings'),
          labelKey: 'upcoming.openSettings',
          type: 'navigate',
          target: ROUTES.settings
        }
      })
    }
  }, [isConnected, calendarChecked, t])

  useEffect(() => {
    if (!calendarEventsChecked) return

    // Let the calendar-connect toast register with App's critical-UI gate before
    // the feedback slot is allowed to claim an impression.
    const timer = window.setTimeout(() => setFeedbackCalendarReady(true), 0)
    return () => window.clearTimeout(timer)
  }, [calendarEventsChecked])

  const handleConnect = (provider: CalendarProviderType) => {
    recordDiagnosticAction({
      category: 'calendar',
      action: 'calendar_connect_requested',
      details: { provider }
    })
    void connect(provider)
  }

  const handleSync = async () => {
    // The button is disabled while syncing, but an in-flight sync from another
    // surface (App startup restore, Settings, post-connect fetch) shares this
    // store's flag; never stack a second fetch on top of it.
    if (useCalendarStore.getState().isSyncing) return
    const syncToken = {}
    beginSync(syncToken)
    recordDiagnosticAction({
      category: 'calendar',
      action: 'calendar_sync_requested'
    })
    try {
      const syncedEvents = await window.electronAPI.invoke('calendar:sync')
      setEvents(syncedEvents)
      void refreshStatuses()
    } catch (err) {
      console.error('Calendar sync failed:', err)
      trackEvent('calendar_sync_failed', {
        provider: 'unknown',
        failure_code: 'sync_failed'
      })
      // Auth failure auto-disconnects via the connection-changed listener
    } finally {
      endSync(syncToken)
    }
  }

  const handleSetAutoRecord = (
    eventId: string,
    recurringEventId: string | null,
    mode: import('../../../shared/types').AutoRecordMode
  ) => {
    recordDiagnosticAction({
      category: 'calendar',
      action: 'auto_record_mode_changed',
      details: {
        mode,
        hasRecurringEventId: recurringEventId !== null
      }
    })
    void window.electronAPI
      .invoke('calendar:set-auto-record', eventId, recurringEventId, mode)
      .catch((err) => {
        console.error('Failed to save auto-record preference:', err)
        useToastStore.getState().showToast({
          type: 'warning',
          message: t('upcoming.autoRecordSaveFailed'),
          messageKey: 'upcoming.autoRecordSaveFailed'
        })
      })
  }

  const { isRecording, fetchSources, handleStart, handleStop } = useRecordingActions()

  const today = new Date().toLocaleDateString(dateLocale, {
    weekday: 'long',
    month: 'long',
    day: 'numeric'
  })
  const todayLabel = t('upcoming.today')
  const tomorrowLabel = t('upcoming.tomorrow')

  // "Today" moves on while the page stays open, so re-evaluate at local midnight and on focus.
  const [dayTick, setDayTick] = useState(0)
  useEffect(() => {
    const now = new Date()
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    const timer = window.setTimeout(
      () => setDayTick((n) => n + 1),
      nextMidnight.getTime() - now.getTime() + 1000
    )
    const onFocus = () => setDayTick((n) => n + 1)
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [dayTick])
  const statusLines = useMemo(
    () => calendarStatusLines(statuses, accounts, t, dateLocale),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dayTick re-reads the current day
    [statuses, accounts, t, dateLocale, dayTick]
  )

  const groupedEvents = useMemo(() => {
    const now = new Date()
    const todayStr = now.toDateString()
    const tomorrow = new Date(now)
    tomorrow.setDate(tomorrow.getDate() + 1)
    const tomorrowStr = tomorrow.toDateString()

    const groups: { label: string; events: CalendarEvent[] }[] = []
    const buckets = new Map<string, CalendarEvent[]>()

    for (const event of events) {
      const dateStr = new Date(event.startTime).toDateString()
      if (!buckets.has(dateStr)) buckets.set(dateStr, [])
      buckets.get(dateStr)!.push(event)
    }

    for (const [dateStr, dayEvents] of buckets) {
      let label: string
      if (dateStr === todayStr) {
        label = todayLabel
      } else if (dateStr === tomorrowStr) {
        label = tomorrowLabel
      } else {
        const d = new Date(dateStr)
        label = d.toLocaleDateString(dateLocale, { weekday: 'long', month: 'long', day: 'numeric' })
      }
      groups.push({ label, events: dayEvents })
    }

    return groups
  }, [dateLocale, events, todayLabel, tomorrowLabel])

  return (
    <div className="flex flex-col h-full min-w-0" data-testid="upcoming-page">
      <PageHeader
        title={t('upcoming.title')}
        subtitle={today}
        action={
          <div className="flex flex-wrap items-center justify-end gap-2 min-w-0 max-w-full">
            <RecordingControls
              isRecording={isRecording}
              onStartRecording={handleStart}
              onStopRecording={handleStop}
              onFetchSources={fetchSources}
            />
            {isConnected && (
              <button
                onClick={handleSync}
                disabled={isSyncing}
                className="i18n-btn text-[11px] font-medium text-ink-muted bg-bg-accent px-3 py-1.5 rounded-md border border-border-subtle hover:border-ink-muted transition-colors disabled:opacity-50"
              >
                {isSyncing ? t('upcoming.syncing') : t('upcoming.sync')}
              </button>
            )}
          </div>
        }
      />

      <FeedbackPromptSlot
        surface="upcoming"
        suppressed={feedbackPromptSuppressed || !feedbackCalendarReady || isConnecting || isSyncing}
      />

      {isConnected && (
        // Always mounted so assistive tech only announces text that changes.
        <div role="status" className="px-6 empty:hidden min-w-0" data-testid="calendar-status">
          {statusLines.map((line) => (
            <p
              key={line.key}
              className="text-[11px] text-ink-faint pt-3 text-pretty [overflow-wrap:anywhere]"
            >
              {line.text}
            </p>
          ))}
        </div>
      )}

      {!isConnected ? (
        <ConnectCalendar
          isConnecting={isConnecting}
          connectingProvider={connectingProvider}
          error={calendarConnectError}
          errorKind={calendarConnectErrorKind}
          onConnect={handleConnect}
          onCancel={cancelConnect}
        />
      ) : events.length === 0 ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <p className="text-ink-muted text-[13px] text-pretty [overflow-wrap:anywhere]">
            {isSyncing ? t('upcoming.syncing') : t('upcoming.noMeetings')}
          </p>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto overflow-x-hidden p-6 min-w-0">
          <div className="flex flex-col gap-5 min-w-0">
            {groupedEvents.map((group) => (
              <div key={group.label} className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 mb-2 min-w-0">
                  <h2
                    className={`text-[12px] font-bold tracking-[0.03em] uppercase text-pretty [overflow-wrap:anywhere] ${
                      group.label === todayLabel ? 'text-ink' : 'text-ink-faint'
                    }`}
                  >
                    {group.label}
                  </h2>
                  <span className="text-[11px] text-ink-faint text-pretty [overflow-wrap:anywhere]">
                    {translatePlural(language, 'meetings', group.events.length)}
                  </span>
                </div>
                <div className="flex flex-col gap-2 min-w-0">
                  {group.events.map((event) => (
                    <EventCard key={event.id} event={event} onSetAutoRecord={handleSetAutoRecord} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
