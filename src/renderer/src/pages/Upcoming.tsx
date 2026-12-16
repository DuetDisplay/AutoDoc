import { translatePlural } from '../../../shared/i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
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
import { reportTimeZone } from '../services/time-zone-report'
import { groupUpcomingEvents } from '../services/upcoming-groups'
import type { CalendarProviderType } from '../../../shared/types'
import { ROUTES } from '../../../shared/constants'
import { FeedbackPromptSlot } from '../components/FeedbackPromptSlot'
import { useI18n } from '../services/i18n'
import { dateLocaleForUiLanguage } from '../../../shared/ui-language'
import { calendarStatusAlerts, type UpcomingAlert } from '../lib/upcoming-status-alerts'
import { toConnectErrorKind } from '../lib/calendar-connect-errors'
import { useCalendarSheetRequest } from '../stores/calendar-sheet-request'
import { Alert, InfoIcon, LockIcon, SyncIcon, WarnIcon } from '../components/ui/Alert'
import { SECONDARY_BUTTON } from '../components/ui/buttons'
import { OpenCalendarPrivacySettingsButton } from '../components/OpenCalendarPrivacySettingsButton'

let calendarToastShown = false

/** Classic Outlook needs a moment after it opens before its calendar can be read again. */
const OUTLOOK_REFRESH_DELAYS_MS = [5000, 15000]

const ARIA_DISABLED = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-40'

export function Upcoming({
  feedbackPromptSuppressed = false
}: {
  feedbackPromptSuppressed?: boolean
}) {
  const { language, t } = useI18n()
  const navigate = useNavigate()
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
    errorProvider: calendarConnectErrorProvider,
    errorKind: calendarConnectErrorKind,
    outlookState: calendarConnectOutlookState,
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

  const handleSync = useCallback(async () => {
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
  }, [beginSync, endSync, refreshStatuses, setEvents])

  // True once there is no Outlook to start (checked up front, or after a click found none), so the
  // alert offers Try again instead.
  const [outlookCannotOpen, setOutlookCannotOpen] = useState(false)
  // From the click until the last delayed refresh has finished; the button stays focusable.
  const [outlookBusy, setOutlookBusy] = useState(false)
  const outlookBusyRef = useRef(false)
  const outlookTimers = useRef<number[]>([])
  const clearOutlookTimers = useCallback(() => {
    for (const timer of outlookTimers.current) window.clearTimeout(timer)
    outlookTimers.current = []
  }, [])
  useEffect(() => clearOutlookTimers, [clearOutlookTimers])

  const hasOutlookClosedAlert = statuses.some(
    (status) => status.provider === 'local-outlook' && status.reason === 'outlook-closed'
  )
  useEffect(() => {
    if (!hasOutlookClosedAlert) return
    let cancelled = false
    void Promise.resolve(window.electronAPI.invoke('calendar:local-outlook-available'))
      .then((result) => {
        if (!cancelled && result?.available === false) setOutlookCannotOpen(true)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [hasOutlookClosedAlert])

  const handleOpenOutlook = useCallback(async () => {
    if (outlookBusyRef.current) return
    outlookBusyRef.current = true
    setOutlookBusy(true)
    recordDiagnosticAction({ category: 'calendar', action: 'calendar_open_outlook_requested' })
    let ok = false
    try {
      ok = (await window.electronAPI.invoke('calendar:open-local-outlook')).ok
    } catch (err) {
      console.error('Failed to open Outlook (classic):', err)
    }
    if (!ok) {
      outlookBusyRef.current = false
      setOutlookBusy(false)
      setOutlookCannotOpen(true)
      void handleSync()
      return
    }
    clearOutlookTimers()
    const last = OUTLOOK_REFRESH_DELAYS_MS.length - 1
    OUTLOOK_REFRESH_DELAYS_MS.forEach((delay, index) => {
      outlookTimers.current.push(
        window.setTimeout(() => {
          void handleSync().finally(() => {
            if (index !== last) return
            outlookBusyRef.current = false
            setOutlookBusy(false)
          })
        }, delay)
      )
    })
  }, [handleSync, clearOutlookTimers])

  const handleChooseCalendars = (accountId: string) => {
    useCalendarSheetRequest.getState().request(accountId)
    navigate(ROUTES.settings)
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

  const handleStopPreferredSeries = async (eventId: string): Promise<boolean> => {
    recordDiagnosticAction({ category: 'calendar', action: 'preferred_series_stopped' })
    try {
      await window.electronAPI.invoke('calendar:set-preferred-series', eventId, false)
      return true
    } catch (err) {
      console.error('Failed to save series preference:', err)
      useToastStore.getState().showToast({
        type: 'warning',
        message: t('upcoming.stopPickingFailed'),
        messageKey: 'upcoming.stopPickingFailed'
      })
      return false
    }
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
  // A time-zone change moves "today" and the local-midnight start of all-day events, which are
  // stored at fetch time. Regroup and re-read the events through the same IPC the page loads with.
  const hasAccountsRef = useRef(false)
  hasAccountsRef.current = accounts.length > 0
  useEffect(() => {
    const read = () => ({
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      offset: new Date().getTimezoneOffset(),
      day: new Date().toDateString()
    })
    let seen = read()
    let unmounted = false
    const check = () => {
      const current = read()
      const zoneMoved = current.zone !== seen.zone || current.offset !== seen.offset
      const dayMoved = current.day !== seen.day
      if (!zoneMoved && !dayMoved) return
      seen = current
      setDayTick((n) => n + 1)
      // Only a zone change needs fresh events; a new day (e.g. after sleep) just regroups.
      if (!zoneMoved || !hasAccountsRef.current) return
      void (async () => {
        // Main may hold an old zone; make sure it knows the new one before it rebuilds events.
        await reportTimeZone()
        try {
          const fetched = await window.electronAPI.invoke('calendar:get-events')
          if (!unmounted) setEvents(fetched)
        } catch (err) {
          console.error('Failed to reload events after time-zone change:', err)
        }
      })()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') check()
    }
    const interval = window.setInterval(check, 60 * 1000)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      unmounted = true
      window.clearInterval(interval)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [setEvents])
  const statusAlerts = useMemo(
    () => calendarStatusAlerts(statuses, accounts, t, dateLocale),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dayTick re-reads the current day
    [statuses, accounts, t, dateLocale, dayTick]
  )

  const groupedEvents = useMemo(
    () =>
      groupUpcomingEvents(
        events,
        new Date(),
        { today: todayLabel, tomorrow: tomorrowLabel },
        dateLocale
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dayTick re-reads the current day
    [dateLocale, events, todayLabel, tomorrowLabel, dayTick]
  )

  const renderAlertAction = (alert: UpcomingAlert) => {
    // Nothing to start (no Outlook executable found): Try again takes the place of Open Outlook.
    const action = alert.action === 'open-outlook' && outlookCannotOpen ? 'try-again' : alert.action
    switch (action) {
      case 'open-privacy-settings':
        return <OpenCalendarPrivacySettingsButton className={SECONDARY_BUTTON} />
      case 'choose-calendars':
        return (
          <button
            type="button"
            className={SECONDARY_BUTTON}
            onClick={() => handleChooseCalendars(alert.accountId)}
          >
            {t('upcoming.alertChooseCalendars')}
          </button>
        )
      case 'open-outlook':
        return (
          <button
            type="button"
            className={`${SECONDARY_BUTTON} ${ARIA_DISABLED}`}
            aria-disabled={outlookBusy}
            onClick={() => void handleOpenOutlook()}
          >
            {t('upcoming.openOutlook')}
          </button>
        )
      case 'try-again':
        return (
          <button
            type="button"
            className={`${SECONDARY_BUTTON} ${ARIA_DISABLED}`}
            aria-disabled={isSyncing}
            onClick={() => void handleSync()}
          >
            {t('common.tryAgain')}
          </button>
        )
    }
  }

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
        <div
          role="status"
          className="flex flex-col gap-2 px-6 pt-3 empty:hidden min-w-0"
          data-testid="calendar-status"
        >
          {statusAlerts.map((alert) => (
            <Alert
              key={alert.key}
              role={null}
              tone={alert.tone}
              icon={
                alert.icon === 'lock' ? (
                  <LockIcon />
                ) : alert.icon === 'sync' ? (
                  <SyncIcon />
                ) : alert.tone === 'warn' ? (
                  <WarnIcon />
                ) : (
                  <InfoIcon />
                )
              }
              title={alert.title}
              body={alert.body.map((line, index) => (
                <span key={index} className="block">
                  {line}
                </span>
              ))}
              action={renderAlertAction(alert)}
            />
          ))}
        </div>
      )}

      {!isConnected ? (
        <ConnectCalendar
          isConnecting={isConnecting}
          connectingProvider={connectingProvider}
          errorProvider={calendarConnectErrorProvider}
          errorKind={
            calendarConnectErrorProvider
              ? toConnectErrorKind(
                  calendarConnectErrorProvider,
                  calendarConnectErrorKind,
                  calendarConnectOutlookState
                )
              : null
          }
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
                    <EventCard
                      key={event.id}
                      event={event}
                      onSetAutoRecord={handleSetAutoRecord}
                      onStopPreferredSeries={handleStopPreferredSeries}
                    />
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
