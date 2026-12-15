import { updateInstallBlockMessage } from '../services/update-install-status'
import { AUTODOC_GITHUB_URL } from '../../../shared/constants'
import type { MessageKey } from '../../../shared/i18n'
import { meetingLanguageName } from '../services/meeting-language-name'
import { lazy, Suspense, useState, useEffect, useCallback, useRef, useId } from 'react'
import { useInRouterContext, useLocation, useNavigate } from 'react-router-dom'
import { CALENDAR_CONNECT_BUTTON_CLASS } from '../components/ConnectCalendar'
import { PageHeader } from '../components/PageHeader'
import { SpeechLicenses } from '../components/SpeechLicenses'
import { MeetingLanguagePicker } from '../components/MeetingLanguagePicker'
import { UiLanguagePicker } from '../components/UiLanguagePicker'
import { useCalendarStore } from '../stores/calendar'
import { CalendarPicker } from '../components/CalendarPicker'
import { CalendarAccountGroup } from '../components/CalendarAccountGroup'
import { describeCalendarAccount } from '../services/calendar-account-display'
import { Sheet } from '../components/ui/Sheet'
import { Spinner } from '../components/ui/Spinner'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../components/ui/buttons'
import { useCalendarSheetRequest } from '../stores/calendar-sheet-request'
import { autoOpenedCalendarPickers } from '../stores/calendar-auto-open'
import { calendarAccountKey } from '../services/calendar-account-key'
import { useRecordingStore } from '../stores/recording'
import { useCalendarConnect } from '../hooks/useCalendarConnect'
import { useLocalCalendarSources } from '../hooks/useLocalCalendarSources'
import type { UpdateStatus } from '../../../preload/ipc.d'
import type {
  AppRuntimeInfo,
  AppStorageInfo,
  CalendarAccount,
  CalendarProviderType
} from '../../../shared/types'
import {
  DEFAULT_MEETING_LANGUAGE,
  isMeetingLanguageAvailable,
  normalizeMeetingLanguage,
  UNRESTRICTED_MEETING_LANGUAGE_AVAILABILITY,
  type MeetingLanguageAvailability,
  type MeetingLanguageCode
} from '../../../shared/meeting-language'
import { formatBytes, formatMeetingLanguageFirstUseDownload } from '../services/format-bytes'
import { getWhisperSetupLabel } from '../services/setup-status-labels'
import {
  classifyMeetingLanguageFailure,
  meetingLanguageFailureMessage,
  useMeetingLanguagePreparation,
  type MeetingLanguageFailure
} from '../hooks/useMeetingLanguagePreparation'

import {
  identifyConsentedInstall,
  setAnalyticsConsent,
  startAnalyticsSession,
  trackConsentSnapshot,
  trackDailyActiveIfNeeded,
  trackEvent
} from '../services/analytics'
import { recordDiagnosticAction } from '../services/diagnostic-trail'
import { UpdateDiskFullAlert } from '../components/UpdateDiskFullAlert'
import { notifyManualUpdateCheckStarted } from '../services/update-check-events'
import { useOnlineStatus } from '../hooks/useOnlineStatus'
import { APPEARANCE_MODES } from '../../../shared/appearance'
import { UI_LANGUAGE_NATIVE_LABELS } from '../../../shared/ui-language'
import { useI18n } from '../services/i18n'
import { useAppearance } from '../services/theme'
import { CalendarProviderIcon } from '../components/CalendarProviderIcon'
import { ConnectErrorAlert } from '../components/ConnectErrorAlert'
import { toConnectErrorKind } from '../lib/calendar-connect-errors'
import { supportsCalendarChoice } from '../services/calendar-provider-labels'
import { NewPill } from '../components/NewPill'
import { useWhatsNewLabel } from '../hooks/useWhatsNewLabel'
import { markWhatsNewSeen } from '../stores/whats-new'
import { WhatsNewSheet } from '../components/WhatsNewSheet'

const FeedbackPromptQASimulator = __AUTODOC_QA_BUILD__
  ? lazy(() =>
      import('../components/FeedbackPromptQASimulator').then((module) => ({
        default: module.FeedbackPromptQASimulator
      }))
    )
  : null

function getCalendarSyncIssueMessage(
  account: CalendarAccount,
  t: (
    key:
      | 'settings.syncUnsupportedMailbox'
      | 'settings.syncReconnectRequired'
      | 'settings.syncReconnectRequiredGoogle'
      | 'settings.syncReconnectRequiredMacos'
  ) => string
): string | null {
  if (account.syncIssue === 'unsupported-mailbox') {
    return t('settings.syncUnsupportedMailbox')
  }
  if (account.syncIssue === 'reconnect-required') {
    // Each provider recovers differently: Google and Microsoft sign in again, macOS Calendar
    // needs access allowed in System Settings (and then resumes by itself).
    switch (account.provider) {
      case 'google':
        return t('settings.syncReconnectRequiredGoogle')
      case 'macos-calendar':
        return t('settings.syncReconnectRequiredMacos')
      default:
        return t('settings.syncReconnectRequired')
    }
  }

  return null
}

const CONNECTING_TEXT = {
  google: 'settings.connectingGoogle',
  microsoft: 'settings.connectingMicrosoft',
  'local-outlook': 'settings.connectingLocalOutlook',
  'macos-calendar': 'settings.connectingMacos'
} as const satisfies Record<CalendarProviderType, MessageKey>

/** How long a late calendar list may take before a deep link's request to open the picker lapses. */
const GOOGLE_PICKER_PATIENCE_MS = 5000

/**
 * Removes `picker` from the address once Settings has acted on it, through the router so its
 * state matches the address bar (and with a replace, so Back does not step through it). Coming
 * back to Settings later therefore does not open the picker again.
 *
 * Only a request Settings has read is removed: `handled` counts the requests read, `stripped` the
 * ones already removed. A newer address that still carries `picker` is left alone until Settings
 * has seen it, so removing it can never beat the read that would open the picker.
 */
function ConsumePickerParam({ handled }: { handled: number }) {
  const location = useLocation()
  const navigate = useNavigate()
  const stripped = useRef(0)
  useEffect(() => {
    if (handled === stripped.current) return
    const params = new URLSearchParams(location.search)
    if (!params.has('picker')) return
    params.delete('picker')
    const search = params.toString()
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '' }, { replace: true })
    stripped.current = handled
  }, [handled, location, navigate])
  return null
}

export function Settings() {
  const [githubOpenFailed, setGithubOpenFailed] = useState(false)
  const openGithub = () => {
    setGithubOpenFailed(false)
    void window.electronAPI
      .invoke('github-star:open')
      .then((opened) => setGithubOpenFailed(!opened))
      .catch(() => setGithubOpenFailed(true))
  }
  const { t, language: uiLanguage, setLanguage: setUiLanguage } = useI18n()
  const { appearance, setAppearance } = useAppearance()
  const [uiLanguageOffer, setUiLanguageOffer] = useState<MeetingLanguageCode | null>(null)
  const meetingLanguageSection = useRef<HTMLDivElement>(null)
  const calendarsSection = useRef<HTMLDivElement>(null)
  const pendingGooglePicker = useRef(false)
  const inRouter = useInRouterContext()
  const [googlePickerRequests, setGooglePickerRequests] = useState(0)
  const calendarsHeadingId = useId()
  const calendarsNew = useWhatsNewLabel<HTMLDivElement>('settings-calendars')
  useEffect(() => {
    const focusLanguage = () => {
      const query = new URLSearchParams(window.location.hash.split('?')[1])
      if (query.get('section') === 'meeting-language') {
        meetingLanguageSection.current?.scrollIntoView({ block: 'center' })
        meetingLanguageSection.current?.focus({ preventScroll: true })
      }
      if (query.get('section') === 'calendars') {
        calendarsSection.current?.scrollIntoView({ block: 'start' })
        calendarsSection.current?.focus({ preventScroll: true })
        if (query.get('picker') === 'google') {
          // Asked to open the Google account's calendar picker (What's new). It opens only if the
          // account can show it, once the accounts are known; otherwise the section stays as is.
          pendingGooglePicker.current = true
          setGooglePickerRequests((count) => count + 1)
        }
      }
    }
    focusLanguage()
    window.addEventListener('hashchange', focusLanguage)
    return () => window.removeEventListener('hashchange', focusLanguage)
  }, [])
  const online = useOnlineStatus()
  const {
    accounts,
    statuses: calendarStatuses,
    subscribeStatuses,
    refreshStatuses,
    setAccounts,
    upsertAccount,
    removeAccount,
    setConnecting,
    setEvents,
    beginSync,
    endSync
  } = useCalendarStore()
  useEffect(() => subscribeStatuses(), [subscribeStatuses])
  // The account whose "Calendars AutoDoc uses" sheet is open. Keyed by provider + email, not account id:
  // a reconnect returns a new id and must not close the sheet.
  const [sheetKey, setSheetKey] = useState<string | null>(null)
  // Bumped for the account whose sheet closed, so only its summary row re-reads the saved choice.
  const [summaryRefresh, setSummaryRefresh] = useState<Record<string, number>>({})
  const [accountsLoaded, setAccountsLoaded] = useState(false)
  const [statusesLoaded, setStatusesLoaded] = useState(false)
  // The subscription reads the statuses once on mount; the first new list means they are known.
  const firstStatuses = useRef(calendarStatuses)
  useEffect(() => {
    if (calendarStatuses !== firstStatuses.current) setStatusesLoaded(true)
  }, [calendarStatuses])
  // macOS Calendar can lose every calendar the user chose (the account was removed and added
  // again). Open that account's sheet once per occurrence, so the notice and the list are seen.
  useEffect(() => {
    if (!accountsLoaded || !statusesLoaded) return
    const changed = new Set<string>()
    // Accounts still in the same occurrence: a temporary failed sync replaces the notice for a
    // while, and the notice coming back is not a new occurrence.
    const ongoing = new Set<string>()
    for (const status of calendarStatuses) {
      if (status.reason !== 'calendars-changed' && status.reason !== 'sync-failed') continue
      const account = accounts.find((a) => a.id === status.accountId)
      if (!account) continue
      ongoing.add(calendarAccountKey(account))
      if (status.reason === 'calendars-changed') changed.add(calendarAccountKey(account))
    }
    for (const key of autoOpenedCalendarPickers) {
      if (!ongoing.has(key)) autoOpenedCalendarPickers.delete(key)
    }
    const fresh = [...changed].filter((key) => !autoOpenedCalendarPickers.has(key))
    if (fresh.length === 0) return
    for (const key of fresh) autoOpenedCalendarPickers.add(key)
    setSheetKey((current) => current ?? fresh[0])
  }, [calendarStatuses, accounts, accountsLoaded, statusesLoaded])
  const [reconnectedCalendars, setReconnectedCalendars] = useState<Record<string, boolean>>({})
  const [showSpeechLicenses, setShowSpeechLicenses] = useState(false)
  const [appVersion, setAppVersion] = useState('')
  const [whatsNewOpen, setWhatsNewOpen] = useState(false)
  // The About link hides when this platform has no releases to show (unknown or unreadable keeps it).
  const [noReleases, setNoReleases] = useState(false)
  useEffect(() => {
    let active = true
    void Promise.resolve(window.electronAPI.invoke('whats-new:get-all')).then(
      (value) => {
        if (active) setNoReleases(Array.isArray(value) && value.length === 0)
      },
      () => {}
    )
    return () => {
      active = false
    }
  }, [])
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ state: 'idle' })
  const isRecording = useRecordingStore((state) => state.isRecording)
  const installBlockedReason = isRecording
    ? t('settings.finishRecordingBeforeRestart')
    : updateInstallBlockMessage(updateStatus.installBlockedReason, t)
  const [runtimeInfo, setRuntimeInfo] = useState<AppRuntimeInfo | null>(null)
  const [storageInfo, setStorageInfo] = useState<AppStorageInfo | null>(null)
  const [analyticsConsent, setAnalyticsConsentState] = useState<boolean | null>(null)
  const [diagnosticLogUploadConsent, setDiagnosticLogUploadConsentState] = useState(false)
  const [videoWatermarkVisible, setVideoWatermarkVisibleState] = useState(true)
  const [meetingLanguage, setMeetingLanguageState] =
    useState<MeetingLanguageCode>(DEFAULT_MEETING_LANGUAGE)
  const [isSavingMeetingLanguage, setIsSavingMeetingLanguage] = useState(false)
  const [meetingLanguageFailure, setMeetingLanguageFailure] =
    useState<MeetingLanguageFailure | null>(null)
  const [meetingLanguageAvailability, setMeetingLanguageAvailability] =
    useState<MeetingLanguageAvailability>(UNRESTRICTED_MEETING_LANGUAGE_AVAILABILITY)
  const [storageNotice, setStorageNotice] = useState<MessageKey | null>(null)
  const [storageError, setStorageError] = useState<MessageKey | null>(null)
  const [isRemovingDownloads, setIsRemovingDownloads] = useState(false)
  const [isResettingLocalData, setIsResettingLocalData] = useState(false)
  const [isInstallingUpdate, setIsInstallingUpdate] = useState(false)
  const previousUpdateState = useRef<UpdateStatus['state']>('idle')

  const refreshStorageInfo = useCallback(() => {
    return window.electronAPI.invoke('app:get-storage-info').then(setStorageInfo)
  }, [])

  useEffect(() => {
    window.electronAPI.invoke('app:get-version').then(setAppVersion)
    window.electronAPI.invoke('updater:get-status').then(setUpdateStatus)
    window.electronAPI.invoke('app:get-runtime-info').then(setRuntimeInfo)
    void refreshStorageInfo()
    window.electronAPI.invoke('prefs:get-analytics-consent').then(setAnalyticsConsentState)
    window.electronAPI
      .invoke('prefs:get-diagnostic-log-upload-consent')
      .then(setDiagnosticLogUploadConsentState)
    void window.electronAPI.invoke('prefs:get-video-watermark-visible').then(
      (visible) => {
        if (typeof visible === 'boolean') {
          setVideoWatermarkVisibleState(visible)
        }
      },
      () => undefined
    )
    void window.electronAPI.invoke('prefs:get-meeting-language').then(
      (language) => setMeetingLanguageState(normalizeMeetingLanguage(language)),
      () => undefined
    )
    void window.electronAPI.invoke('prefs:get-meeting-language-availability').then(
      (availability) => {
        if (availability) setMeetingLanguageAvailability(availability)
      },
      () => undefined
    )
    const unsub = window.electronAPI.on('updater:status', setUpdateStatus)
    const unsubConsent = window.electronAPI.on(
      'prefs:analytics-consent-changed',
      setAnalyticsConsentState
    )
    const unsubDiagnosticLogConsent = window.electronAPI.on(
      'prefs:diagnostic-log-upload-consent-changed',
      setDiagnosticLogUploadConsentState
    )
    const unsubVideoWatermarkVisible = window.electronAPI.on(
      'prefs:video-watermark-visible-changed',
      setVideoWatermarkVisibleState
    )
    return () => {
      unsub()
      unsubConsent()
      unsubDiagnosticLogConsent()
      unsubVideoWatermarkVisible()
    }
  }, [refreshStorageInfo])

  const isWindows = runtimeInfo?.platform === 'win32'
  const {
    languageStates,
    preparingLanguage: preparingMeetingLanguage,
    setupStatus: meetingLanguageSetupStatus,
    prepareMeetingLanguage
  } = useMeetingLanguagePreparation(runtimeInfo?.platform)

  useEffect(() => {
    const previousState = previousUpdateState.current
    previousUpdateState.current = updateStatus.state

    if (updateStatus.state !== 'installing') {
      setIsInstallingUpdate(false)
    }

    if (updateStatus.state === 'checking' && previousState !== 'checking') {
      trackEvent('update_check_started')
      return
    }

    if (updateStatus.state === 'idle' && previousState === 'checking') {
      trackEvent('update_not_available', { current_version: appVersion })
      return
    }

    if (updateStatus.state === 'available' && updateStatus.version) {
      trackEvent('update_available', {
        current_version: appVersion,
        available_version: updateStatus.version
      })
      return
    }

    if (updateStatus.state === 'downloading' && previousState !== 'downloading') {
      trackEvent('update_download_started', {
        available_version: updateStatus.version ?? 'unknown'
      })
      return
    }

    if (updateStatus.state === 'error') {
      trackEvent('update_download_failed', {
        available_version: updateStatus.version ?? 'unknown',
        failure_code: 'update_error'
      })
    }
  }, [appVersion, updateStatus])

  useEffect(() => {
    window.electronAPI
      .invoke('calendar:get-accounts')
      .then(setAccounts)
      .catch((err) => console.error('Failed to load calendar accounts:', err))
      // A failed read still ends the wait, so a pending sheet request is used up.
      .finally(() => setAccountsLoaded(true))
  }, [setAccounts])

  // Another page (an Upcoming alert) asked to open one account's sheet: do it once the accounts are listed.
  const requestedSheetAccountId = useCalendarSheetRequest((state) => state.accountId)
  useEffect(() => {
    if (requestedSheetAccountId === null || !accountsLoaded) return
    const account = accounts.find((candidate) => candidate.id === requestedSheetAccountId)
    // Whatever the outcome, the request is used up.
    useCalendarSheetRequest.getState().consume()
    if (account && supportsCalendarChoice(account.provider)) {
      setSheetKey(calendarAccountKey(account))
    }
  }, [requestedSheetAccountId, accountsLoaded, accounts])

  const { localOutlook: localOutlookAvailable, macosCalendar: macosCalendarAvailable } =
    useLocalCalendarSources()

  const {
    connectingProvider,
    connect,
    cancel: cancelConnect,
    error: connectError,
    errorProvider: connectErrorProvider,
    errorKind: connectErrorKind,
    outlookState: connectOutlookState
  } = useCalendarConnect({
    onConnected: async (account) => {
      upsertAccount(account)
      if (supportsCalendarChoice(account.provider)) {
        // Show what was ticked by default straight away.
        const key = calendarAccountKey(account)
        setReconnectedCalendars((current) => ({ ...current, [key]: true }))
        setSheetKey(key)
      }
      // A reconnect replaces the old account (new id), so take the list from the main process.
      try {
        setAccounts(await window.electronAPI.invoke('calendar:get-accounts'))
      } catch (err) {
        console.error('Failed to refresh calendar accounts:', err)
      }
      trackEvent('calendar_connected', { provider: account.provider })
      // Mirror Upcoming: the first fetch (local Outlook over COM) can take
      // seconds; keep the calendar surfaced as syncing, not as "no events".
      // The fetch owns one sync token; the shared flag only clears when the
      // last in-flight fetch releases.
      const syncToken = {}
      beginSync(syncToken)
      try {
        const events = await window.electronAPI.invoke('calendar:get-events')
        setEvents(events)
        void refreshStatuses()
      } finally {
        endSync(syncToken)
      }
    }
  })

  useEffect(() => {
    setConnecting(connectingProvider !== null)
  }, [connectingProvider, setConnecting])

  const handleConnect = (provider: CalendarProviderType) => {
    recordDiagnosticAction({
      category: 'settings',
      action: 'calendar_connect_requested',
      details: { provider }
    })
    void connect(provider)
  }

  const sheetAccount = accounts.find((account) => calendarAccountKey(account) === sheetKey) ?? null
  const closeCalendarSheet = useCallback((): void => {
    if (sheetKey !== null) {
      setSummaryRefresh((counts) => ({ ...counts, [sheetKey]: (counts[sheetKey] ?? 0) + 1 }))
    }
    setSheetKey(null)
  }, [sheetKey])
  // The open sheet's account was disconnected: close it.
  useEffect(() => {
    if (sheetKey !== null && accountsLoaded && sheetAccount === null) closeCalendarSheet()
  }, [sheetKey, accountsLoaded, sheetAccount, closeCalendarSheet])
  // A deep link asked for a Google account's picker. Open the first Google account (in list order)
  // whose calendar list can be shown right now. If none can, open the first account that still
  // needs the new calendar-list permission: its sheet offers "Sign in to Google". Any other
  // account (list unavailable, errors) is skipped; with none left the Calendars section stays as
  // it is. Nothing here reconnects or starts a sign-in itself.
  //
  // The list is a network call and can arrive late, so the answer is only used if it is still
  // wanted: this page is still shown, no sheet is open (an Upcoming alert, a macOS notice or the
  // user may have opened one), no connect is running, focus is still in the Calendars section
  // (the user has not moved on), and it did not take longer than GOOGLE_PICKER_PATIENCE_MS.
  const pickerGuards = useRef({ sheetOpen: false, connecting: false })
  useEffect(() => {
    pickerGuards.current = { sheetOpen: sheetKey !== null, connecting: connectingProvider !== null }
  })
  const settingsMounted = useRef(true)
  useEffect(() => {
    settingsMounted.current = true
    return () => {
      settingsMounted.current = false
    }
  }, [])
  useEffect(() => {
    if (googlePickerRequests === 0 || !accountsLoaded || !pendingGooglePicker.current) return
    pendingGooglePicker.current = false
    const candidates = accounts.filter((candidate) => candidate.provider === 'google')
    const startedAt = Date.now()
    const stillWanted = (): boolean =>
      settingsMounted.current &&
      !pickerGuards.current.sheetOpen &&
      !pickerGuards.current.connecting &&
      Date.now() - startedAt <= GOOGLE_PICKER_PATIENCE_MS &&
      calendarsSection.current?.contains(document.activeElement) === true
    const openPicker = (account: (typeof candidates)[number]): void => {
      // The sheet hands focus back to what was focused when it opened: make that the row.
      calendarsSection.current
        ?.querySelector<HTMLElement>(`[data-calendar-row="${account.id}"]`)
        ?.focus()
      setSheetKey((current) => current ?? calendarAccountKey(account))
    }
    void (async () => {
      // An account that still needs Google's calendar-list permission is the fallback: its picker
      // offers the sign-in, but an account that is ready wins even when it comes later.
      let needsReconnect: (typeof candidates)[number] | undefined
      for (const account of candidates) {
        let list
        try {
          list = await window.electronAPI.invoke('calendar:list-calendars', account.id)
        } catch {
          list = null
        }
        if (!stillWanted()) return
        if (list?.status === 'needs-reconnect') needsReconnect ??= account
        if (list?.status !== 'ok') continue
        openPicker(account)
        return
      }
      if (needsReconnect) openPicker(needsReconnect)
    })()
  }, [googlePickerRequests, accountsLoaded, accounts])
  // While a connect runs, Cancel takes focus (the pressed Add button disappears). When it ends
  // without a sheet opening, focus goes back to that provider's Add button.
  const cancelConnectButton = useRef<HTMLButtonElement>(null)
  const previousConnecting = useRef<CalendarProviderType | null>(null)
  useEffect(() => {
    const previous = previousConnecting.current
    previousConnecting.current = connectingProvider
    if (sheetKey !== null) return
    if (connectingProvider !== null) {
      cancelConnectButton.current?.focus()
    } else if (previous !== null) {
      document.querySelector<HTMLElement>(`[data-calendar-add="${previous}"]`)?.focus()
    }
  }, [connectingProvider, sheetKey])
  // The sheet gives focus back to the element that opened it. When it was opened from elsewhere
  // (an Upcoming alert, or automatically) nothing was focused, so hand focus to the account's row.
  const openSheetAccountId = useRef<string | null>(null)
  useEffect(() => {
    if (sheetAccount) {
      openSheetAccountId.current = sheetAccount.id
      return
    }
    const accountId = openSheetAccountId.current
    openSheetAccountId.current = null
    if (accountId === null || document.activeElement !== document.body) return
    document.querySelector<HTMLElement>(`[data-calendar-row="${accountId}"]`)?.focus()
  }, [sheetAccount])

  const handleDisconnect = async (accountId: string) => {
    recordDiagnosticAction({
      category: 'settings',
      action: 'calendar_disconnect_requested'
    })
    await window.electronAPI.invoke('calendar:disconnect', accountId)
    removeAccount(accountId)
    const events = await window.electronAPI.invoke('calendar:get-events')
    setEvents(events)
    void refreshStatuses()
  }

  const handleCheckForUpdates = () => {
    notifyManualUpdateCheckStarted()
    void window.electronAPI.invoke('updater:check')
  }

  const handleToggleAnalytics = async () => {
    const nextValue = !(analyticsConsent === true)
    recordDiagnosticAction({
      category: 'settings',
      action: 'analytics_consent_toggled',
      details: { enabled: nextValue }
    })
    if (!nextValue) {
      trackEvent('analytics_disabled')
    } else {
      await identifyConsentedInstall()
    }
    await window.electronAPI.invoke('prefs:set-analytics-consent', nextValue)
    await setAnalyticsConsent(nextValue)
    if (nextValue) {
      await trackConsentSnapshot()
      await startAnalyticsSession()
      await trackDailyActiveIfNeeded()
    }
    setAnalyticsConsentState(nextValue)
  }

  const handleToggleDiagnosticLogUpload = async () => {
    const nextValue = !diagnosticLogUploadConsent
    recordDiagnosticAction({
      category: 'settings',
      action: 'diagnostic_log_upload_consent_toggled',
      details: { enabled: nextValue }
    })
    await window.electronAPI.invoke('prefs:set-diagnostic-log-upload-consent', nextValue)
    setDiagnosticLogUploadConsentState(nextValue)
  }

  const handleToggleVideoWatermark = async (): Promise<void> => {
    const nextValue = !videoWatermarkVisible
    recordDiagnosticAction({
      category: 'settings',
      action: 'video_watermark_visibility_toggled',
      details: { visible: nextValue }
    })
    await window.electronAPI.invoke('prefs:set-video-watermark-visible', nextValue)
    setVideoWatermarkVisibleState(nextValue)
  }

  const handleSetMeetingLanguage = async (language: MeetingLanguageCode): Promise<void> => {
    setMeetingLanguageFailure(null)
    setIsSavingMeetingLanguage(true)
    try {
      // Same downloads and lock checks as changing one recording's language.
      await prepareMeetingLanguage(language)
      await window.electronAPI.invoke('prefs:set-meeting-language', language)
      setMeetingLanguageState(language)
      setUiLanguageOffer(language !== uiLanguage ? language : null)
      recordDiagnosticAction({
        category: 'settings',
        action: 'meeting_language_changed',
        details: { language }
      })
    } catch (err) {
      let savedLanguage: MeetingLanguageCode | null = null
      try {
        savedLanguage = normalizeMeetingLanguage(
          await window.electronAPI.invoke('prefs:get-meeting-language')
        )
        setMeetingLanguageState(savedLanguage)
      } catch {
        // Keep the last picker value if the saved preference cannot be read.
      }
      setMeetingLanguageFailure(
        classifyMeetingLanguageFailure(
          err,
          language,
          languageStates[language]?.firstUseDownloadBytes,
          savedLanguage
        )
      )
    } finally {
      setIsSavingMeetingLanguage(false)
    }
  }

  const handleRemoveDownloadedComponents = async () => {
    const confirmed = window.confirm(t('settings.removeDownloadsConfirm'))
    if (!confirmed) return

    setStorageNotice(null)
    setStorageError(null)
    setIsRemovingDownloads(true)
    try {
      const nextStorageInfo = await window.electronAPI.invoke('app:clear-downloaded-components')
      setStorageInfo(nextStorageInfo)
      setStorageNotice('settings.removeDownloadsDone')
    } catch {
      setStorageError('settings.removeDownloadsFailed')
    } finally {
      setIsRemovingDownloads(false)
    }
  }

  const handleResetLocalData = async () => {
    const confirmed = window.confirm(t('settings.deleteAllDataConfirm'))
    if (!confirmed) return

    setStorageNotice(null)
    setStorageError(null)
    setIsResettingLocalData(true)
    try {
      await window.electronAPI.invoke('app:reset-local-data')
      setStorageNotice('settings.deleteAllDataRestarting')
    } catch {
      setIsResettingLocalData(false)
      setStorageError('settings.deleteAllDataFailed')
    }
  }

  const meetingLanguageError = meetingLanguageFailure
    ? meetingLanguageFailureMessage(meetingLanguageFailure, t, uiLanguage)
    : null

  const uninstallGuidance =
    runtimeInfo?.platform === 'win32'
      ? t('settings.uninstallGuidanceWindows')
      : t('settings.uninstallGuidanceMac')

  const machineNoun = isWindows ? t('machine.pc') : t('machine.mac')
  const offeredLanguageLabel = uiLanguageOffer ? UI_LANGUAGE_NATIVE_LABELS[uiLanguageOffer] : ''
  const pickerAvailability: MeetingLanguageAvailability = {
    ...meetingLanguageAvailability,
    languageStates
  }
  const sizeLanguage = preparingMeetingLanguage ?? meetingLanguage
  const firstUseDownloadLabel = formatMeetingLanguageFirstUseDownload(
    languageStates[sizeLanguage]?.firstUseDownloadBytes ?? 0
  )
  const meetingLanguageSetupLabel = getWhisperSetupLabel(meetingLanguageSetupStatus, t)

  return (
    <div className="flex flex-col h-full">
      {inRouter && <ConsumePickerParam handled={googlePickerRequests} />}
      <PageHeader title={t('settings.title')} />
      <div className="flex-1 overflow-y-auto p-6">
        <div className="flex flex-col gap-6 min-h-full">
          <div>
            <h3 className="text-[13px] font-semibold text-ink mb-2">{t('appearance.title')}</h3>
            <div className="i18n-setting-row rounded-xl border border-border-subtle bg-bg-accent px-4 py-3">
              <p className="i18n-setting-copy text-[12px] text-ink-muted leading-relaxed text-pretty">
                {t('appearance.description')}
              </p>
              <div
                className="i18n-setting-control inline-flex flex-wrap rounded-lg border border-border-subtle bg-bg-card p-0.5"
                role="group"
                aria-label={t('appearance.title')}
              >
                {APPEARANCE_MODES.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={appearance === mode}
                    onClick={() => void setAppearance(mode)}
                    className={`i18n-btn px-3 py-1.5 rounded-md text-[12px] font-medium leading-snug transition-colors ${
                      appearance === mode
                        ? 'bg-sage text-on-brand'
                        : 'text-ink-muted hover:text-ink hover:bg-bg-accent'
                    }`}
                  >
                    {t(`appearance.${mode}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div>
            <h3 className="text-[13px] font-semibold text-ink mb-2">{t('uiLanguage.title')}</h3>
            <div className="i18n-setting-row rounded-xl border border-border-subtle bg-bg-accent px-4 py-3">
              <p className="i18n-setting-copy text-[12px] text-ink-muted leading-relaxed text-pretty">
                {t('uiLanguage.description')}
              </p>
              <UiLanguagePicker
                value={uiLanguage}
                label={t('uiLanguage.title')}
                onChange={(next) => {
                  setUiLanguageOffer(null)
                  void setUiLanguage(next)
                }}
              />
            </div>
          </div>
          <div
            ref={calendarsSection}
            tabIndex={-1}
            role="group"
            aria-labelledby={calendarsHeadingId}
            className="scroll-mt-4 outline-none"
          >
            <div ref={calendarsNew.targetRef} className="mb-2 flex flex-wrap items-center gap-2">
              <h3 id={calendarsHeadingId} className="text-[13px] font-semibold text-ink">
                {t('settings.calendars')}
              </h3>
              {calendarsNew.visible && <NewPill />}
            </div>

            {accounts.length > 0 && (
              <div className="flex flex-col gap-2.5 mb-3">
                {accounts.map((account) => (
                  <CalendarAccountGroup
                    key={calendarAccountKey(account)}
                    account={account}
                    syncIssueMessage={getCalendarSyncIssueMessage(account, t)}
                    primaryMissing={
                      account.provider === 'google' &&
                      calendarStatuses.some(
                        (status) =>
                          status.accountId === account.id && status.reason === 'primary-missing'
                      )
                    }
                    reconnected={reconnectedCalendars[calendarAccountKey(account)] === true}
                    refreshKey={summaryRefresh[calendarAccountKey(account)] ?? 0}
                    onDisconnect={() => handleDisconnect(account.id)}
                    onOpenSheet={() => setSheetKey(calendarAccountKey(account))}
                  />
                ))}
              </div>
            )}

            {connectingProvider !== null && (
              <div
                role="status"
                className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border-subtle bg-bg-accent px-3.5 py-2.5"
              >
                <Spinner className="text-ink-muted" />
                <span className="min-w-[170px] flex-1 text-[13px] text-ink [overflow-wrap:anywhere]">
                  {t(CONNECTING_TEXT[connectingProvider])}
                </span>
                <button
                  ref={cancelConnectButton}
                  type="button"
                  onClick={cancelConnect}
                  className={SECONDARY_BUTTON}
                >
                  {t('common.cancel')}
                </button>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {connectingProvider !== 'google' && (
                <button
                  onClick={() => handleConnect('google')}
                  data-calendar-add="google"
                  disabled={connectingProvider !== null}
                  className={CALENDAR_CONNECT_BUTTON_CLASS}
                >
                  <CalendarProviderIcon provider="google" />
                  {t('settings.addGoogle')}
                </button>
              )}
              {connectingProvider !== 'microsoft' && (
                <button
                  onClick={() => handleConnect('microsoft')}
                  data-calendar-add="microsoft"
                  disabled={connectingProvider !== null}
                  className={CALENDAR_CONNECT_BUTTON_CLASS}
                >
                  <CalendarProviderIcon provider="microsoft" />
                  {t('settings.addMicrosoft')}
                </button>
              )}
              {localOutlookAvailable && connectingProvider !== 'local-outlook' && (
                <button
                  onClick={() => handleConnect('local-outlook')}
                  data-calendar-add="local-outlook"
                  disabled={connectingProvider !== null}
                  className={CALENDAR_CONNECT_BUTTON_CLASS}
                >
                  <CalendarProviderIcon provider="local-outlook" />
                  {t('settings.addLocalOutlookClassic')}
                </button>
              )}
              {macosCalendarAvailable && connectingProvider !== 'macos-calendar' && (
                <button
                  onClick={() => handleConnect('macos-calendar')}
                  data-calendar-add="macos-calendar"
                  disabled={connectingProvider !== null}
                  className={CALENDAR_CONNECT_BUTTON_CLASS}
                >
                  <CalendarProviderIcon provider="macos-calendar" />
                  {t('settings.addMacosCalendarShort')}
                </button>
              )}
            </div>
            {/* A failed connect from the Add buttons; a reconnect from the sheet shows in the sheet. */}
            {connectErrorProvider && connectError && !sheetAccount && (
              <ConnectErrorAlert
                provider={connectErrorProvider}
                kind={toConnectErrorKind(
                  connectErrorProvider,
                  connectErrorKind,
                  connectOutlookState
                )}
                isConnecting={connectingProvider !== null}
                onTryAgain={handleConnect}
                className="mt-3 max-w-[520px]"
              />
            )}
            {sheetAccount && (
              <Sheet
                open
                onClose={closeCalendarSheet}
                title={t('settings.calendarsInUse')}
                subtitle={
                  <span className="flex items-center gap-2 min-w-0">
                    <CalendarProviderIcon provider={sheetAccount.provider} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {describeCalendarAccount(sheetAccount, t).title}
                    </span>
                  </span>
                }
                action={
                  <button type="button" onClick={closeCalendarSheet} className={PRIMARY_BUTTON}>
                    {t('settings.done')}
                  </button>
                }
              >
                <p className="mb-3 text-[12px] leading-snug text-ink-muted text-pretty">
                  {t('settings.calendarsInUseHint')}
                </p>
                <CalendarPicker
                  key={calendarAccountKey(sheetAccount)}
                  account={sheetAccount}
                  onReconnect={() => handleConnect(sheetAccount.provider)}
                  reconnecting={connectingProvider === sheetAccount.provider}
                  onCancelReconnect={cancelConnect}
                  reconnectErrorKind={
                    connectErrorProvider === sheetAccount.provider && connectError
                      ? toConnectErrorKind(
                          sheetAccount.provider,
                          connectErrorKind,
                          connectOutlookState
                        )
                      : null
                  }
                  reconnected={reconnectedCalendars[calendarAccountKey(sheetAccount)] === true}
                />
              </Sheet>
            )}
          </div>
          <div
            ref={meetingLanguageSection}
            tabIndex={-1}
            aria-label={t('settings.meetingLanguageAria')}
          >
            <h3 className="text-[13px] font-semibold text-ink mb-2">
              {t('settings.meetingLanguage')}
            </h3>
            <div className="i18n-setting-row rounded-xl border border-border-subtle bg-bg-accent px-4 py-3">
              <div className="i18n-setting-copy">
                <p className="text-[12px] text-ink-muted leading-relaxed text-pretty">
                  {t('settings.meetingLanguageDescription')}
                </p>
                {meetingLanguageAvailability.restricted && (
                  <p className="mt-2 text-[11px] text-ink-muted leading-relaxed text-pretty">
                    {isWindows
                      ? t('settings.meetingLanguageRestrictedWindows')
                      : t('settings.meetingLanguageRestrictedMac')}
                  </p>
                )}
                {!isMeetingLanguageAvailable(meetingLanguage, pickerAvailability) && (
                  <p role="status" className="mt-1 text-[11px] text-clay-dark text-pretty">
                    {t('settings.meetingLanguageUnavailable', {
                      language: meetingLanguageName(meetingLanguage),
                      machine: machineNoun
                    })}
                  </p>
                )}
                {firstUseDownloadLabel && (
                  <p className="mt-1 text-[11px] text-ink-muted leading-relaxed">
                    {firstUseDownloadLabel}
                  </p>
                )}
                {meetingLanguageSetupLabel && (
                  <p role="status" className="mt-1 text-[11px] text-ink-muted leading-relaxed">
                    {meetingLanguageSetupLabel}
                  </p>
                )}
                {meetingLanguageError && (
                  <p role="alert" className="mt-1 text-[11px] text-clay-dark text-pretty">
                    {meetingLanguageError}
                  </p>
                )}
                {uiLanguageOffer && (
                  <div className="mt-3 rounded-lg border border-sage/30 bg-sage-light px-3 py-2.5">
                    <p className="text-[12px] font-semibold text-ink text-pretty">
                      {t('uiLanguage.offerTitle', { language: offeredLanguageLabel })}
                    </p>
                    <p className="mt-1 text-[12px] text-ink-muted leading-relaxed text-pretty">
                      {t('uiLanguage.offerBody', { language: offeredLanguageLabel })}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          void setUiLanguage(uiLanguageOffer)
                          setUiLanguageOffer(null)
                        }}
                        className="i18n-btn rounded-lg bg-sage px-3 py-1.5 text-[12px] font-medium leading-snug text-on-brand"
                      >
                        {t('uiLanguage.offerConfirm', { language: offeredLanguageLabel })}
                      </button>
                      <button
                        type="button"
                        onClick={() => setUiLanguageOffer(null)}
                        className="rounded-lg border border-border-subtle bg-bg-card px-3 py-1.5 text-[12px] font-medium leading-snug text-ink-muted"
                      >
                        {t('uiLanguage.offerKeep')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <div className="i18n-setting-control">
                <MeetingLanguagePicker
                  value={meetingLanguage}
                  disabled={isSavingMeetingLanguage || !runtimeInfo}
                  availability={pickerAvailability}
                  offline={!online}
                  onChange={(language) => void handleSetMeetingLanguage(language)}
                />
              </div>
            </div>
          </div>
          <div>
            <h3 className="text-[13px] font-semibold text-ink mb-2">
              {t('settings.videoPlayback')}
            </h3>
            <div className="i18n-setting-row rounded-xl border border-border-subtle bg-bg-accent px-4 py-3">
              <div className="i18n-setting-copy">
                <p className="text-[12px] font-semibold text-ink text-pretty">
                  {t('settings.watermarkTitle')}
                </p>
                <p className="mt-0.5 text-[12px] text-ink-muted text-pretty">
                  {t('settings.watermarkDescription')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleToggleVideoWatermark()}
                className={`i18n-setting-control relative inline-flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-colors ${videoWatermarkVisible ? 'bg-sage' : 'bg-control-track-off'}`}
                aria-pressed={videoWatermarkVisible}
                aria-label={t('settings.watermarkAria')}
              >
                <span
                  className={`block h-5 w-5 rounded-full transition-transform ${videoWatermarkVisible ? 'translate-x-5 bg-control-thumb-on' : 'translate-x-0 bg-control-thumb'}`}
                />
              </button>
            </div>
          </div>
          <div>
            <h3 className="text-[13px] font-semibold text-ink mb-2">{t('settings.analytics')}</h3>
            <div className="i18n-setting-row rounded-xl border border-border-subtle bg-bg-accent px-4 py-3">
              <div className="i18n-setting-copy">
                <p className="text-[12px] text-ink-muted text-pretty">
                  {t('settings.analyticsDescription')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleToggleAnalytics()}
                className={`i18n-setting-control relative inline-flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-colors ${analyticsConsent ? 'bg-sage' : 'bg-control-track-off'}`}
                aria-pressed={analyticsConsent === true}
                aria-label={t('settings.analyticsAria')}
              >
                <span
                  className={`block h-5 w-5 rounded-full transition-transform ${analyticsConsent ? 'translate-x-5 bg-control-thumb-on' : 'translate-x-0 bg-control-thumb'}`}
                />
              </button>
            </div>
            <div className="mt-3 rounded-xl border border-border-subtle bg-bg-accent px-4 py-3">
              <label className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={diagnosticLogUploadConsent}
                  onChange={() => void handleToggleDiagnosticLogUpload()}
                  disabled={analyticsConsent !== true}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-border-subtle text-sage focus:ring-sage disabled:opacity-50"
                  aria-label={t('settings.diagnosticLogsAria')}
                />
                <span className="min-w-0 text-[12px] text-ink-muted leading-relaxed text-pretty">
                  <strong className="text-ink font-semibold">
                    {t('settings.diagnosticLogsTitle')}
                  </strong>
                  <span className="mt-1 block">{t('ui.optionalDiagnosticLogUpload')}</span>
                </span>
              </label>
            </div>
          </div>
          <div>
            <h3 className="text-[13px] font-semibold text-ink mb-2">
              {t('settings.whisperModel')}
            </h3>
            <p className="text-[12px] text-ink-muted [overflow-wrap:anywhere]">
              {runtimeInfo?.whisperModel ?? t('settings.loading')}
            </p>
          </div>
          <div>
            <h3 className="text-[13px] font-semibold text-ink mb-2">{t('settings.ollamaModel')}</h3>
            <p className="text-[12px] text-ink-muted [overflow-wrap:anywhere]">
              {runtimeInfo?.ollamaModel ?? t('settings.loading')}
            </p>
          </div>
          <div>
            <h3 className="text-[13px] font-semibold text-ink mb-2">{t('settings.storagePath')}</h3>
            <p className="text-[12px] text-ink-muted font-mono [overflow-wrap:anywhere]">
              {runtimeInfo?.storagePath ?? t('settings.loading')}
            </p>
          </div>
          <div>
            <h3 className="text-[13px] font-semibold text-ink mb-2">{t('settings.storage')}</h3>
            <div className="rounded-xl border border-border-subtle bg-bg-accent px-4 py-4">
              <div className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="min-w-0 text-[12px] text-ink text-pretty">
                    {t('settings.downloadedComponents')}
                  </span>
                  <span className="text-[12px] font-medium text-ink">
                    {formatBytes(storageInfo?.downloadedComponentsBytes)}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="min-w-0 text-[12px] text-ink text-pretty">
                    {t('settings.recordingsAndTranscripts')}
                  </span>
                  <span className="text-[12px] font-medium text-ink">
                    {formatBytes(storageInfo?.recordingsBytes)}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="min-w-0 text-[12px] text-ink text-pretty">
                    {t('settings.logs')}
                  </span>
                  <span className="text-[12px] font-medium text-ink">
                    {formatBytes(storageInfo?.logsBytes)}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="min-w-0 text-[12px] text-ink text-pretty">
                    {t('settings.otherLocalData')}
                  </span>
                  <span className="text-[12px] font-medium text-ink">
                    {formatBytes(storageInfo?.otherLocalDataBytes)}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-border-subtle pt-2">
                  <span className="min-w-0 text-[12px] font-semibold text-ink text-pretty">
                    {t('settings.total')}
                  </span>
                  <span className="text-[12px] font-semibold text-ink">
                    {formatBytes(storageInfo?.totalBytes)}
                  </span>
                </div>
              </div>

              <p className="text-[12px] text-ink-muted mt-4 text-pretty">{uninstallGuidance}</p>

              <div className="flex flex-wrap gap-2 mt-4">
                <button
                  type="button"
                  onClick={() => void handleRemoveDownloadedComponents()}
                  disabled={isRemovingDownloads || isResettingLocalData}
                  className="i18n-btn text-[12px] font-medium leading-snug text-on-ink bg-ink px-4 py-2 rounded-lg hover:bg-ink-secondary transition-colors disabled:opacity-50"
                >
                  {isRemovingDownloads
                    ? t('settings.removingDownloads')
                    : t('settings.removeDownloads')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleResetLocalData()}
                  disabled={isResettingLocalData || isRemovingDownloads}
                  className="text-[12px] font-medium leading-snug text-clay-dark bg-clay-light px-4 py-2 rounded-lg hover:bg-clay-light/80 transition-colors disabled:opacity-50"
                >
                  {isResettingLocalData
                    ? t('settings.deletingAllData')
                    : t('settings.deleteAllData')}
                </button>
              </div>

              {storageNotice && (
                <p role="status" className="text-[12px] text-sage-dark mt-3 text-pretty">
                  {t(storageNotice)}
                </p>
              )}
              {storageError && (
                <p role="alert" className="text-[12px] text-clay-dark mt-3 text-pretty">
                  {t(storageError)}
                </p>
              )}
            </div>
          </div>
          {FeedbackPromptQASimulator && runtimeInfo?.qaBuild && (
            <Suspense
              fallback={<p className="text-[12px] text-ink-muted">{t('settings.loadingQa')}</p>}
            >
              <FeedbackPromptQASimulator />
            </Suspense>
          )}
          <div>
            <h3 className="text-[13px] font-semibold text-ink mb-2">{t('settings.about')}</h3>
            <button
              type="button"
              aria-expanded={showSpeechLicenses}
              aria-controls="speech-licenses"
              onClick={() => setShowSpeechLicenses((open) => !open)}
              className="mb-3 text-[12px] font-medium text-sage-dark underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
            >
              {t('settings.licenses')}
            </button>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-subtle bg-bg-accent px-4 py-3">
              <a
                href={AUTODOC_GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                  event.preventDefault()
                  openGithub()
                }}
                className="text-[12px] text-sage-dark underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage"
              >
                {t('githubStar.sourceCode')}
              </a>
              <a
                href={AUTODOC_GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                  event.preventDefault()
                  openGithub()
                }}
                className="text-[12px] font-medium text-sage-dark underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage"
              >
                {t('githubStar.starAutoDoc')}
              </a>
            </div>
            {githubOpenFailed && (
              <p role="alert" className="mb-3 text-[12px] text-clay-dark">
                {t('githubStar.openFailed')}
              </p>
            )}
            {showSpeechLicenses && runtimeInfo && (
              <div id="speech-licenses">
                <SpeechLicenses platform={runtimeInfo.platform} />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[12px] text-ink-muted">
                {t('settings.version', { version: appVersion })}
              </span>
              {updateStatus.state === 'idle' && !__AUTODOC_QA_BUILD__ && (
                <button
                  onClick={handleCheckForUpdates}
                  className="text-[11px] font-medium text-sage hover:text-sage-dark transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                >
                  {t('settings.checkForUpdates')}
                </button>
              )}
              {updateStatus.state === 'idle' && __AUTODOC_QA_BUILD__ && (
                <span className="text-[11px] text-ink-faint">
                  {t('settings.updatesDisabledQa')}
                </span>
              )}
              {updateStatus.state === 'checking' && (
                <span className="text-[11px] text-ink-faint">{t('settings.checking')}</span>
              )}
              {updateStatus.state === 'available' && (
                <span className="text-[11px] text-sage font-medium">
                  {t('settings.versionDownloading', { version: updateStatus.version ?? '' })}
                </span>
              )}
              {updateStatus.state === 'downloading' && (
                <span className="text-[11px] text-sage font-medium">
                  {t('settings.downloadingUpdate', { percent: updateStatus.percent ?? 0 })}
                </span>
              )}
              {updateStatus.state === 'downloaded' && (
                <button
                  onClick={() => {
                    if (installBlockedReason) return
                    setIsInstallingUpdate(true)
                    trackEvent('update_install_requested', {
                      available_version: updateStatus.version ?? 'unknown'
                    })
                    void window.electronAPI.invoke('updater:install').then((result) => {
                      if (result?.blockedReason) {
                        setIsInstallingUpdate(false)
                        setUpdateStatus({
                          ...updateStatus,
                          installBlockedReason: result.blockedReason
                        })
                      }
                    })
                  }}
                  disabled={isInstallingUpdate || Boolean(installBlockedReason)}
                  className="i18n-btn text-[11px] font-semibold text-on-brand bg-sage px-3 py-1 rounded-lg hover:bg-sage-dark transition-colors disabled:opacity-60"
                >
                  {isInstallingUpdate
                    ? t('settings.restarting')
                    : t('settings.restartToUpdate', { version: updateStatus.version ?? '' })}
                </button>
              )}
              {updateStatus.state === 'downloaded' && installBlockedReason && (
                <span role="status" className="text-[11px] text-ink-muted">
                  {installBlockedReason}
                </span>
              )}
              {updateStatus.state === 'installing' && (
                <span className="text-[11px] text-sage font-medium">
                  {t('settings.restarting')}
                </span>
              )}
              {updateStatus.state === 'error' && updateStatus.errorKind !== 'disk-full' && (
                <button
                  onClick={handleCheckForUpdates}
                  className="text-[11px] font-medium text-clay hover:text-clay-dark transition-colors"
                >
                  {t('settings.updateFailed')}
                </button>
              )}
            </div>
            {updateStatus.state === 'error' && updateStatus.errorKind === 'disk-full' && (
              <div className="mt-3">
                <UpdateDiskFullAlert variant="card" onTryAgain={handleCheckForUpdates} />
              </div>
            )}
            {!noReleases && (
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={() => {
                  setWhatsNewOpen(true)
                  // Reopening the list counts as having read it.
                  void markWhatsNewSeen()
                }}
                className="mt-3 block text-[12px] font-medium text-sage-dark underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
              >
                {t('nav.whatsNew')}
              </button>
            )}
            <WhatsNewSheet open={whatsNewOpen} onClose={() => setWhatsNewOpen(false)} />
          </div>
        </div>
      </div>
    </div>
  )
}
