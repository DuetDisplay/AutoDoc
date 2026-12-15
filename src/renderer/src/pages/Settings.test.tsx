import { translate } from '../../../shared/i18n'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  MeetingLanguageCode,
  WindowsMeetingLanguageAvailabilityInfo
} from '../../../shared/meeting-language'
import { Settings } from './Settings'
import { useCalendarStore } from '../stores/calendar'
import { MACOS_CALENDAR_PERMISSION_MESSAGE } from '../../../shared/calendar-errors'
import { I18nProvider } from '../services/i18n'
import { ThemeProvider } from '../services/theme'
import * as analytics from '../services/analytics'
import {
  createCalendarAccount,
  createRuntimeInfo,
  createStorageInfo,
  createUpdateStatus,
  installMockElectronApi,
  resetRendererStores
} from '../test/fixtures'

describe('Settings', () => {
  beforeEach(() => {
    resetRendererStores()
  })

  it('never reports completed downloads when Settings mounts or downloaded status is repeated', async () => {
    const track = vi.spyOn(analytics, 'trackEvent')
    const api = installMockElectronApi({
      'app:get-version': '1.3.1',
      'updater:get-status': createUpdateStatus({ state: 'downloaded', version: '1.3.2' }),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'calendar:get-accounts': []
    })
    try {
      for (let count = 0; count < 3; count += 1) {
        const view = render(<Settings />)
        await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('updater:get-status'))
        await act(async () => api.emit('updater:status', { state: 'downloaded', version: '1.3.2' }))
        view.unmount()
      }
      expect(
        track.mock.calls.filter(([event]) => event === 'update_download_completed')
      ).toHaveLength(0)
    } finally {
      track.mockRestore()
    }
  })

  it('disconnects a calendar and persists that disconnected state after reload', async () => {
    const state = {
      accounts: [createCalendarAccount()],
      events: [] as any[],
      analyticsConsent: false,
      diagnosticLogUploadConsent: false
    }

    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': () => state.analyticsConsent,
      'prefs:get-diagnostic-log-upload-consent': () => state.diagnosticLogUploadConsent,
      'calendar:get-accounts': () => state.accounts,
      'calendar:get-events': () => state.events,
      'calendar:disconnect': (accountId: string) => {
        state.accounts = state.accounts.filter((account) => account.id !== accountId)
      }
    })

    const user = userEvent.setup()
    const view = render(<Settings />)

    expect(await screen.findByText('team@example.com')).toBeInTheDocument()
    expect(screen.getByText('/tmp/autodoc-tests')).toBeInTheDocument()
    expect(screen.getByText('ggml-base.en.bin')).toBeInTheDocument()
    expect(screen.getByText('llama3.2:3b')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Disconnect' }))

    await waitFor(() => {
      expect(screen.queryByText('team@example.com')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /add google calendar/i })).toBeInTheDocument()
    })

    view.unmount()
    render(<Settings />)

    await waitFor(() => {
      expect(screen.queryByText('team@example.com')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /add google calendar/i })).toBeInTheDocument()
    })
  })

  it('reconnects a calendar and persists analytics consent after reload', async () => {
    const account = createCalendarAccount()
    const state = {
      accounts: [] as ReturnType<typeof createCalendarAccount>[],
      events: [] as any[],
      analyticsConsent: false,
      diagnosticLogUploadConsent: false
    }

    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': () => state.analyticsConsent,
      'prefs:get-diagnostic-log-upload-consent': () => state.diagnosticLogUploadConsent,
      'prefs:set-analytics-consent': (enabled: boolean) => {
        state.analyticsConsent = enabled
      },
      'prefs:set-diagnostic-log-upload-consent': (enabled: boolean) => {
        state.diagnosticLogUploadConsent = enabled
      },
      'calendar:get-accounts': () => state.accounts,
      'calendar:get-events': () => state.events,
      'calendar:connect': () => {
        state.accounts = [account]
        return account
      }
    })

    const user = userEvent.setup()
    const view = render(<Settings />)

    await user.click(screen.getByRole('button', { name: /add google calendar/i }))
    // The sheet opens after a connect and repeats the address under its title.
    expect((await screen.findAllByText('team@example.com')).length).toBeGreaterThan(0)

    const analyticsToggle = screen.getByRole('button', {
      name: /toggle analytics and crash reports/i
    })
    expect(analyticsToggle).toHaveAttribute('aria-pressed', 'false')

    await user.click(analyticsToggle)

    await waitFor(() => {
      expect(analyticsToggle).toHaveAttribute('aria-pressed', 'true')
    })

    const logUploadCheckbox = screen.getByRole('checkbox', {
      name: /attach technical app logs to error reports/i
    })
    expect(logUploadCheckbox).not.toBeChecked()

    await user.click(logUploadCheckbox)

    await waitFor(() => {
      expect(logUploadCheckbox).toBeChecked()
    })

    view.unmount()
    render(<Settings />)

    expect(await screen.findByText('team@example.com')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /toggle analytics and crash reports/i })
    ).toHaveAttribute('aria-pressed', 'true')
    expect(
      screen.getByRole('checkbox', { name: /attach technical app logs to error reports/i })
    ).toBeChecked()
  })

  it.each([
    [{ state: 'error' as const, errorKind: 'disk-full' as const }, 'Try again'],
    [{ state: 'error' as const }, 'Update Failed. Retry']
  ])('shows the right update failure text for %j', async (status, expected) => {
    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(status),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'calendar:get-accounts': [],
      'calendar:get-events': []
    })
    render(<Settings />)
    expect(await screen.findByRole('button', { name: expected })).toBeInTheDocument()
    if (status.errorKind) {
      expect(screen.queryByRole('button', { name: 'Update Failed. Retry' })).not.toBeInTheDocument()
      expect(screen.getByText('Not enough space to install the update')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(window.electronAPI.invoke).toHaveBeenCalledWith('updater:check')
    } else {
      expect(screen.queryByText('Not enough space to install the update')).not.toBeInTheDocument()
    }
  })

  it('shows the video watermark by default and persists the playback preference', async () => {
    const state = {
      videoWatermarkVisible: true
    }

    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'prefs:get-video-watermark-visible': () => state.videoWatermarkVisible,
      'prefs:set-video-watermark-visible': (visible: boolean) => {
        state.videoWatermarkVisible = visible
      },
      'calendar:get-accounts': [],
      'calendar:get-events': []
    })

    const user = userEvent.setup()
    const view = render(<Settings />)
    const toggle = await screen.findByRole('button', {
      name: /show autodoc watermark on recorded video/i
    })

    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await user.click(toggle)

    await waitFor(() => {
      expect(toggle).toHaveAttribute('aria-pressed', 'false')
    })

    view.unmount()
    render(<Settings />)

    expect(
      await screen.findByRole('button', {
        name: /show autodoc watermark on recorded video/i
      })
    ).toHaveAttribute('aria-pressed', 'false')
  })

  it('defaults the meeting language to English and persists a new default', async () => {
    const state = { meetingLanguage: 'en' }

    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'prefs:get-meeting-language': () => state.meetingLanguage,
      'prefs:set-meeting-language': (language: string) => {
        state.meetingLanguage = language
      },
      'calendar:get-accounts': [],
      'calendar:get-events': []
    })

    const user = userEvent.setup()
    const view = render(<Settings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    await user.click(screen.getByRole('option', { name: 'German' }))

    expect(
      await screen.findByRole('button', { name: 'Meeting language: German' })
    ).toBeInTheDocument()
    expect(state.meetingLanguage).toBe('de')

    view.unmount()
    render(<Settings />)

    expect(
      await screen.findByRole('button', { name: 'Meeting language: German' })
    ).toBeInTheDocument()
  })

  it('keeps connecting while in the browser, clears it on return, and still surfaces a late success', async () => {
    const existing = createCalendarAccount({
      id: 'acct-existing',
      email: 'existing@example.com',
      connectedAt: new Date('2026-04-16T09:00:00Z').getTime()
    })
    const connectedAccount = createCalendarAccount({ id: 'acct-new', email: 'new@example.com' })
    const state = {
      accounts: [existing] as ReturnType<typeof createCalendarAccount>[],
      events: [] as any[],
      analyticsConsent: false,
      diagnosticLogUploadConsent: false
    }
    let resolveConnect!: (account: typeof connectedAccount) => void
    const connectPromise = new Promise<typeof connectedAccount>((resolve) => {
      resolveConnect = resolve
    })

    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': () => state.analyticsConsent,
      'prefs:get-diagnostic-log-upload-consent': () => state.diagnosticLogUploadConsent,
      'calendar:get-accounts': () => state.accounts,
      'calendar:get-events': () => state.events,
      // The OAuth flow is still in the external browser — the IPC hasn't resolved yet.
      'calendar:connect': () => connectPromise
    })

    const user = userEvent.setup()
    render(<Settings />)

    expect(await screen.findByText('existing@example.com')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /add google calendar/i }))
    // The pressed button turns into a status row; the other Add buttons wait, disabled.
    expect(screen.getByRole('status')).toHaveTextContent(
      'Finish signing in to Google in your browser…'
    )
    expect(screen.getByRole('button', { name: /add microsoft outlook/i })).toBeDisabled()

    // Handing off to the OAuth browser (window `blur`) must NOT flip the row back —
    // doing so caused a click-time flash. It stays.
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(screen.getByRole('status')).toHaveTextContent(/finish signing in to google/i)

    // Returning to the app (window `focus`) clears the disabled state so an abandoned
    // attempt can be retried.
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /add google calendar/i })).toBeEnabled()
      expect(screen.getByRole('button', { name: /add microsoft outlook/i })).toBeEnabled()
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // The user actually finished in the browser, so the awaited connection still
    // resolves and surfaces the account even though we cleared the display on return.
    state.accounts = [existing, connectedAccount]
    await act(async () => {
      resolveConnect(connectedAccount)
      await connectPromise
    })

    expect((await screen.findAllByText('new@example.com')).length).toBeGreaterThan(0)
  })

  it('offers Cancel only while a calendar is connecting and returns to the add button', async () => {
    const api = installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'calendar:get-accounts': [],
      'calendar:connect': () => new Promise(() => undefined),
      'calendar:cancel-connect': undefined
    })
    const user = userEvent.setup()
    render(<Settings />)

    const add = await screen.findByRole('button', { name: /add google calendar/i })
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    await user.click(add)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(api.invoke).toHaveBeenCalledWith('calendar:cancel-connect')
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /add google calendar/i })).toBeEnabled()
  })

  it('does not render the speaker diarization toggle', async () => {
    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': [],
      'calendar:get-events': []
    })

    render(<Settings />)

    await screen.findByText('Analytics & Crash Reports')
    expect(
      screen.queryByRole('button', { name: /toggle experimental speaker diarization/i })
    ).not.toBeInTheDocument()
    expect(screen.queryByText('Speaker diarization')).not.toBeInTheDocument()
  })

  it('does not render QA simulator controls in the production renderer build', async () => {
    installMockElectronApi({
      'app:get-version': '1.1.1',
      'updater:get-status': createUpdateStatus(),
      // Even a forged runtime response cannot opt a production renderer into the
      // compile-time-only simulator module.
      'app:get-runtime-info': createRuntimeInfo({ qaBuild: true, buildChannel: 'qa' }),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': [],
      'calendar:get-events': []
    })

    render(<Settings />)

    await screen.findByText('Analytics & Crash Reports')
    expect(
      screen.queryByRole('region', { name: 'Feedback prompt simulator' })
    ).not.toBeInTheDocument()
  })

  it('shows an inline message for unsupported Microsoft mailboxes', async () => {
    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': [
        createCalendarAccount({
          id: 'acct-microsoft',
          provider: 'microsoft',
          email: 'person@contoso.com',
          syncIssue: 'unsupported-mailbox'
        })
      ],
      'calendar:get-events': []
    })

    render(<Settings />)

    expect(await screen.findByText('person@contoso.com')).toBeInTheDocument()
    expect(
      screen.getByText('Calendar sync is unavailable for this Microsoft mailbox type.')
    ).toBeInTheDocument()
  })

  it('shows an inline message when a Microsoft account needs to be reconnected', async () => {
    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': [
        createCalendarAccount({
          id: 'acct-microsoft',
          provider: 'microsoft',
          email: 'person@contoso.com',
          syncIssue: 'reconnect-required'
        })
      ],
      'calendar:get-events': []
    })

    render(<Settings />)

    expect(await screen.findByText('person@contoso.com')).toBeInTheDocument()
    expect(
      screen.getByText('Microsoft Outlook needs to be reconnected to resume calendar sync.')
    ).toBeInTheDocument()
  })

  it('shows Google-specific reconnect guidance when a Google account needs to be reconnected', async () => {
    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': [
        createCalendarAccount({
          id: 'acct-google',
          provider: 'google',
          email: 'person@gmail.com',
          syncIssue: 'reconnect-required'
        })
      ],
      'calendar:get-events': []
    })

    render(<Settings />)

    expect(await screen.findByText('person@gmail.com')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Google Calendar needs to be reconnected to resume calendar sync. Disconnect it, then connect again and allow calendar access.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/Microsoft Outlook needs to be reconnected/)).not.toBeInTheDocument()
  })

  it('shows the main-calendar notice only on the Google account that lost it, without a reconnect prompt', async () => {
    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': [
        createCalendarAccount({ id: 'acct-a', provider: 'google', email: 'a@gmail.com' }),
        createCalendarAccount({ id: 'acct-b', provider: 'google', email: 'b@gmail.com' })
      ],
      'calendar:get-events': [],
      'calendar:get-status': [
        {
          accountId: 'acct-b',
          provider: 'google',
          reason: 'primary-missing',
          usingSavedCopy: false,
          syncedAt: null
        }
      ]
    })

    render(<Settings />)

    expect(await screen.findByText('b@gmail.com')).toBeInTheDocument()
    const notices = await screen.findAllByTestId('calendar-primary-missing')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toHaveTextContent('Can’t find the main calendar')
    expect(notices[0]).toHaveTextContent('choose other calendars')
    expect(notices[0].closest('[data-testid="calendar-account"]')).toHaveTextContent('b@gmail.com')
    expect(screen.queryByText(/needs to be reconnected/)).not.toBeInTheDocument()
  })

  it('keeps the main-calendar alert in the group and the reconnect alert in the sheet', async () => {
    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': [
        createCalendarAccount({ id: 'acct-a', provider: 'google', email: 'a@gmail.com' })
      ],
      'calendar:get-events': [],
      'calendar:list-calendars': { status: 'needs-reconnect' },
      'calendar:get-status': [
        {
          accountId: 'acct-a',
          provider: 'google',
          reason: 'primary-missing',
          usingSavedCopy: false,
          syncedAt: null
        }
      ]
    })
    const user = userEvent.setup()
    render(<Settings />)

    expect(await screen.findByTestId('calendar-primary-missing')).toHaveTextContent(
      'Check it in Google Calendar, or choose other calendars.'
    )
    await user.click(await screen.findByRole('button', { name: /calendars autodoc uses/i }))
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(await within(dialog).findByRole('button', { name: 'Sign in to Google' })).toBeEnabled()
    expect(within(dialog).queryByTestId('calendar-primary-missing')).not.toBeInTheDocument()
  })

  it('reads the calendar status again after a disconnect', async () => {
    let disconnected = false
    const api = installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': () => [
        createCalendarAccount({ id: 'acct-a', provider: 'google', email: 'a@gmail.com' })
      ],
      'calendar:get-events': [],
      'calendar:disconnect': () => {
        disconnected = true
      },
      'calendar:get-status': () =>
        disconnected
          ? []
          : [
              {
                accountId: 'acct-a',
                provider: 'google',
                reason: 'primary-missing',
                usingSavedCopy: false,
                syncedAt: null
              }
            ]
    })
    const user = userEvent.setup()
    render(<Settings />)
    await screen.findByTestId('calendar-primary-missing')
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    await waitFor(() =>
      expect(api.invoke.mock.calls.filter(([c]) => c === 'calendar:get-status').length).toBe(2)
    )
  })

  it('removes downloaded AI components from settings', async () => {
    let storageInfo = createStorageInfo()

    installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': () => storageInfo,
      'app:clear-downloaded-components': () => {
        storageInfo = createStorageInfo({
          downloadedComponentsBytes: 0,
          totalBytes: storageInfo.totalBytes - storageInfo.downloadedComponentsBytes
        })
        return storageInfo
      },
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': [],
      'calendar:get-events': []
    })

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<Settings />)

    expect(await screen.findByText('Downloaded AI components')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /remove downloaded ai components/i }))

    expect(await screen.findByText(/downloaded ai components removed/i)).toBeInTheDocument()
    expect(screen.getByText('0 byte')).toBeInTheDocument()

    confirmSpy.mockRestore()
  })

  it('localizes a storage failure and updates it when the app language changes', async () => {
    const api = installMockElectronApi({
      'app:get-version': '1.3.0',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'prefs:get-ui-language': 'en',
      'calendar:get-accounts': [],
      'calendar:get-events': [],
      'app:clear-downloaded-components': () => {
        throw new Error('Synthetic backend permission failure')
      }
    })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    try {
      render(
        <I18nProvider>
          <Settings />
        </I18nProvider>
      )
      await user.click(
        await screen.findByRole('button', { name: /remove downloaded ai components/i })
      )
      expect(await screen.findByRole('alert')).toHaveTextContent(
        translate('en', 'settings.removeDownloadsFailed')
      )
      expect(screen.queryByText('Synthetic backend permission failure')).not.toBeInTheDocument()
      act(() => api.emit('prefs:ui-language-changed', 'fr'))
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(
          translate('fr', 'settings.removeDownloadsFailed')
        )
      )
    } finally {
      confirm.mockRestore()
      window.localStorage.removeItem('autodoc-ui-language')
    }
  })

  it('starts a full local reset from settings after confirmation', async () => {
    const api = installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'app:reset-local-data': undefined,
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': [],
      'calendar:get-events': []
    })

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<Settings />)

    await screen.findByText('Downloaded AI components')
    await user.click(screen.getByRole('button', { name: /delete all local autodoc data/i }))

    await waitFor(() => {
      expect(api.invoke).toHaveBeenCalledWith('app:reset-local-data')
    })
    expect(screen.getByText(/restarting autodoc and clearing local data/i)).toBeInTheDocument()

    confirmSpy.mockRestore()
  })

  it('shows Restarting immediately after starting an update install', async () => {
    const api = installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus({ state: 'downloaded', version: '0.1.47' }),
      'updater:install': undefined,
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-accounts': [],
      'calendar:get-events': []
    })

    const user = userEvent.setup()
    render(<Settings />)

    const restartButton = await screen.findByRole('button', {
      name: 'Restart to update to v0.1.47'
    })

    await user.click(restartButton)

    expect(restartButton).toHaveTextContent('Restarting...')
    expect(restartButton).toBeDisabled()
    await waitFor(() => {
      expect(api.invoke).toHaveBeenCalledWith('updater:install')
    })
  })

  it.each(['parakeet-gpu', 'parakeet-cpu'] as const)(
    'uses automatic transcription without manual controls on Windows %s',
    async (transcriptionBackend) => {
      const api = installMockElectronApi({
        'app:get-version': '1.1.0-internal.4',
        'updater:get-status': createUpdateStatus(),
        'app:get-runtime-info': createRuntimeInfo({ platform: 'win32', transcriptionBackend }),
        'app:get-storage-info': createStorageInfo(),
        'prefs:get-analytics-consent': false,
        'prefs:get-diagnostic-log-upload-consent': false,
        'calendar:get-accounts': [],
        'calendar:get-events': []
      })
      render(<Settings />)
      expect(await screen.findByText('ggml-base.en.bin')).toBeInTheDocument()
      expect(screen.queryByText('Transcription quality')).not.toBeInTheDocument()
      expect(screen.queryByText('System impact')).not.toBeInTheDocument()
      expect(
        api.invoke.mock.calls.some(([channel]) => channel.startsWith('prefs:get-transcription-'))
      ).toBe(false)
    }
  )
})

const FIRST_USE_DOWNLOAD_BYTES = 6_012_954_214

describe('Settings Mac meeting languages', () => {
  beforeEach(() => resetRendererStores())

  function macSettingsApi(
    saved: MeetingLanguageCode = 'en',
    ensure?: (language: MeetingLanguageCode) => Promise<void>
  ) {
    const state = { language: saved }
    const api = installMockElectronApi({
      'app:get-runtime-info': createRuntimeInfo({ platform: 'darwin' }),
      'updater:get-status': createUpdateStatus(),
      'calendar:get-accounts': [],
      'prefs:get-meeting-language': () => state.language,
      'prefs:set-meeting-language': (language: MeetingLanguageCode) => {
        state.language = language
      },
      'whisper:get-meeting-language-states': {
        de: { availability: 'available', reason: null, firstUseDownloadBytes: 1_139_437_167 }
      },
      'whisper:prepare-meeting-language': (language: MeetingLanguageCode) => ensure?.(language)
    })
    return { api, state }
  }

  it('shows the Mac model size and saves only after the download succeeds', async () => {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    const { api, state } = macSettingsApi('en', () => pending)
    render(<Settings />)
    await userEvent.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    await userEvent.click(await screen.findByRole('option', { name: /German.*1.1 GB/ }))
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('whisper:prepare-meeting-language', 'de')
    )
    expect(state.language).toBe('en')
    expect(api.invoke).not.toHaveBeenCalledWith('prefs:set-meeting-language', 'de')
    act(() => api.emit('whisper:setup-progress', { phase: 'downloading-model', percent: 42 }))
    expect(await screen.findByText(/42%/)).toBeInTheDocument()
    await act(async () => {
      finish()
      await pending
    })
    expect(
      await screen.findByRole('button', { name: 'Meeting language: German' })
    ).toBeInTheDocument()
    expect(state.language).toBe('de')
  })

  it('keeps the previous language on an offline download failure', async () => {
    const { api, state } = macSettingsApi('en', async () => {
      throw new Error('Download failed: offline. Try again when connected.')
    })
    render(<Settings />)
    await userEvent.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    await userEvent.click(await screen.findByRole('option', { name: /German/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('offline')
    expect(state.language).toBe('en')
    expect(api.invoke).not.toHaveBeenCalledWith('prefs:set-meeting-language', 'de')
    expect(screen.getByRole('button', { name: 'Meeting language: English' })).toBeEnabled()
  })

  it('prepares English before saving on a fresh non-English install', async () => {
    const { api, state } = macSettingsApi('de')
    render(<Settings />)
    await userEvent.click(await screen.findByRole('button', { name: 'Meeting language: German' }))
    await userEvent.click(await screen.findByRole('option', { name: /^English/ }))
    expect(
      await screen.findByRole('button', { name: 'Meeting language: English' })
    ).toBeInTheDocument()
    expect(state.language).toBe('en')
    expect(api.invoke).toHaveBeenCalledWith('whisper:prepare-meeting-language', 'en')
    expect(
      api.invoke.mock.calls.findIndex(([channel]) => channel === 'whisper:prepare-meeting-language')
    ).toBeLessThan(
      api.invoke.mock.calls.findIndex(([channel]) => channel === 'prefs:set-meeting-language')
    )
  })

  it('lets a saved language download again when its files are missing', async () => {
    const { api } = macSettingsApi('de')
    render(<Settings />)
    await userEvent.click(await screen.findByRole('button', { name: 'Meeting language: German' }))
    await userEvent.click(await screen.findByRole('option', { name: /German/ }))
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('whisper:prepare-meeting-language', 'de')
    )
  })
})

function windowsLanguageInfo(
  overrides: Partial<WindowsMeetingLanguageAvailabilityInfo> = {}
): WindowsMeetingLanguageAvailabilityInfo {
  return {
    availability: 'available',
    reason: null,
    engineId: 'canary-cpu',
    firstUseDownloadBytes: 0,
    needsSelfTest: false,
    ...overrides
  }
}

describe('Settings Windows meeting languages', () => {
  beforeEach(() => {
    resetRendererStores()
  })

  function installWindowsSettingsApi(options?: {
    meetingLanguage?: MeetingLanguageCode
    languages?: Partial<Record<MeetingLanguageCode, WindowsMeetingLanguageAvailabilityInfo>>
    ensure?: (language: MeetingLanguageCode) => Promise<unknown> | unknown
  }) {
    const state = { meetingLanguage: options?.meetingLanguage ?? ('en' as MeetingLanguageCode) }
    const languages = options?.languages ?? {}
    return {
      state,
      api: installMockElectronApi({
        'app:get-version': '1.3.0',
        'updater:get-status': createUpdateStatus(),
        'app:get-runtime-info': createRuntimeInfo({ platform: 'win32' }),
        'app:get-storage-info': createStorageInfo(),
        'prefs:get-analytics-consent': false,
        'prefs:get-diagnostic-log-upload-consent': false,
        'prefs:get-meeting-language': () => state.meetingLanguage,
        'prefs:set-meeting-language': (language: MeetingLanguageCode) => {
          state.meetingLanguage = language
        },
        'whisper:get-windows-meeting-language-availability': (language: MeetingLanguageCode) =>
          languages[language] ?? windowsLanguageInfo(),
        // Main runs the engine setup and throws the reason when it is locked.
        'whisper:prepare-meeting-language': async (language: MeetingLanguageCode) => {
          const ready = await (options?.ensure
            ? options.ensure(language)
            : { engineId: 'canary-cpu', availability: 'available', reason: null })
          if (ready.availability === 'locked' || !ready.engineId) {
            throw new Error(ready.reason ?? 'Failed to download the speech model.')
          }
          return undefined
        },
        'calendar:get-accounts': [],
        'calendar:get-events': []
      })
    }
  }

  it('shows a slower note and keeps the language selectable', async () => {
    const user = userEvent.setup()
    installWindowsSettingsApi({
      languages: { de: windowsLanguageInfo({ availability: 'slower' }) }
    })
    render(<Settings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    expect(screen.getByRole('option', { name: /German\s+Slower on this PC/ })).not.toHaveAttribute(
      'aria-disabled'
    )
  })

  it('disables a locked language and shows the returned reason', async () => {
    const user = userEvent.setup()
    const reason = 'Spanish needs a supported graphics card on this PC.'
    installWindowsSettingsApi({
      languages: { es: windowsLanguageInfo({ availability: 'locked', reason, engineId: null }) }
    })
    render(<Settings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    const spanish = await screen.findByRole('option', {
      name: new RegExp('Spanish\\s+This language isn.t available on this PC.')
    })
    expect(spanish).toHaveAttribute('aria-disabled', 'true')
    await user.click(spanish)
    expect(screen.getByRole('button', { name: 'Meeting language: English' })).toBeInTheDocument()
  })

  it('shows the first-use download size on picker rows before a language is selected', async () => {
    const user = userEvent.setup()
    installWindowsSettingsApi({
      languages: { de: windowsLanguageInfo({ firstUseDownloadBytes: FIRST_USE_DOWNLOAD_BYTES }) }
    })
    render(<Settings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    expect(
      await screen.findByRole('option', { name: /German\s+About 5\.6 GB download on first use/ })
    ).toBeInTheDocument()
  })

  it('shows the first-use download size and hides it when the size is 0', async () => {
    const user = userEvent.setup()
    const { api } = installWindowsSettingsApi({
      meetingLanguage: 'de',
      languages: { de: windowsLanguageInfo({ firstUseDownloadBytes: FIRST_USE_DOWNLOAD_BYTES }) }
    })
    const view = render(<Settings />)

    expect(await screen.findByText('About 5.6 GB download on first use')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Meeting language: German' }))
    expect(
      screen.getByRole('option', { name: /German\s+About 5\.6 GB download on first use/ })
    ).toBeInTheDocument()

    view.unmount()
    api.setHandler('whisper:get-windows-meeting-language-availability', () =>
      windowsLanguageInfo({ firstUseDownloadBytes: 0 })
    )
    render(<Settings />)

    expect(
      await screen.findByRole('button', { name: 'Meeting language: German' })
    ).toBeInTheDocument()
    expect(screen.queryByText(/download on first use/i)).not.toBeInTheDocument()
  })

  it('downloads on first use, shows progress, and saves the language', async () => {
    const user = userEvent.setup()
    let finishEnsure!: (value: unknown) => void
    const ensurePromise = new Promise((resolve) => {
      finishEnsure = resolve
    })
    const { state, api } = installWindowsSettingsApi({
      languages: { de: windowsLanguageInfo({ firstUseDownloadBytes: FIRST_USE_DOWNLOAD_BYTES }) },
      ensure: () => ensurePromise
    })
    render(<Settings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    expect(
      await screen.findByRole('option', { name: /German\s+About 5\.6 GB download on first use/ })
    ).toBeInTheDocument()
    await user.click(
      screen.getByRole('option', { name: /German\s+About 5\.6 GB download on first use/ })
    )

    await waitFor(() => {
      expect(api.invoke).toHaveBeenCalledWith('whisper:prepare-meeting-language', 'de')
    })
    await waitFor(() => {
      expect(api.on).toHaveBeenCalledWith('whisper:setup-progress', expect.any(Function))
    })
    expect(state.meetingLanguage).toBe('en')

    act(() => {
      api.emit('whisper:setup-progress', {
        phase: 'downloading-model',
        percent: 42
      })
    })
    expect(await screen.findByText('Downloading speech model... 42%')).toBeInTheDocument()

    await act(async () => {
      finishEnsure({ engineId: 'canary-cpu', availability: 'available', reason: null })
      await ensurePromise
    })

    expect(
      await screen.findByRole('button', { name: 'Meeting language: German' })
    ).toBeInTheDocument()
    expect(state.meetingLanguage).toBe('de')
    expect(api.invoke).toHaveBeenCalledWith('prefs:set-meeting-language', 'de')
  })

  it('explains an offline first-use download and keeps the previous language', async () => {
    const user = userEvent.setup()
    const { state, api } = installWindowsSettingsApi({
      languages: { de: windowsLanguageInfo({ firstUseDownloadBytes: FIRST_USE_DOWNLOAD_BYTES }) },
      ensure: () =>
        Promise.reject(
          new Error(
            "Error invoking remote method 'whisper:prepare-meeting-language': TypeError: fetch failed"
          )
        )
    })
    render(<Settings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    await user.click(
      await screen.findByRole('option', { name: /German\s+About 5\.6 GB download on first use/ })
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You’re offline. Connect to the internet to download the German speech model (about 5.6 GB). Your meeting language is still English.'
    )
    expect(state.meetingLanguage).toBe('en')
    expect(api.invoke).not.toHaveBeenCalledWith('prefs:set-meeting-language', 'de')
  })

  it.each([
    'Disk is full.',
    'There is not enough space on the disk.',
    'EDQUOT: disk quota exceeded'
  ])('keeps the previous language when the first-use download fails: %s', async (message) => {
    const user = userEvent.setup()
    const { state, api } = installWindowsSettingsApi({
      languages: { de: windowsLanguageInfo({ firstUseDownloadBytes: FIRST_USE_DOWNLOAD_BYTES }) },
      ensure: () => Promise.reject(new Error(message))
    })
    render(<Settings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    await user.click(
      await screen.findByRole('option', { name: /German\s+About 5\.6 GB download on first use/ })
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Not enough disk space. Free up space and try again.'
    )
    expect(screen.getByRole('button', { name: 'Meeting language: English' })).toBeInTheDocument()
    expect(state.meetingLanguage).toBe('en')
    expect(api.invoke).not.toHaveBeenCalledWith('prefs:set-meeting-language', 'de')
  })

  it('refreshes availability after a GPU fallback so the language can show as slower', async () => {
    const user = userEvent.setup()
    const { api } = installWindowsSettingsApi({
      languages: { de: windowsLanguageInfo({ firstUseDownloadBytes: FIRST_USE_DOWNLOAD_BYTES }) },
      ensure: () => ({
        engineId: 'canary-cpu',
        availability: 'slower',
        reason: null,
        fallbackFrom: 'canary-cuda'
      })
    })
    api.setHandler(
      'whisper:get-windows-meeting-language-availability',
      (language: MeetingLanguageCode) => {
        const ensureCalls = api.invoke.mock.calls.filter(
          ([channel]) => channel === 'whisper:prepare-meeting-language'
        )
        if (language === 'de' && ensureCalls.length > 0) {
          return windowsLanguageInfo({ availability: 'slower', firstUseDownloadBytes: 0 })
        }
        return windowsLanguageInfo({
          availability: 'available',
          firstUseDownloadBytes: language === 'de' ? FIRST_USE_DOWNLOAD_BYTES : 0
        })
      }
    )
    render(<Settings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    await user.click(
      await screen.findByRole('option', { name: /German\s+About 5\.6 GB download on first use/ })
    )

    expect(
      await screen.findByRole('button', { name: 'Meeting language: German' })
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Meeting language: German' }))
    expect(
      await screen.findByRole('option', { name: /German\s+Slower on this PC/ })
    ).toBeInTheDocument()
  })

  it('runs ensure for an untested GPU self-test and keeps the previous language when locked', async () => {
    const user = userEvent.setup()
    const reason = 'Spanish needs a supported graphics card on this PC.'
    const { state, api } = installWindowsSettingsApi({
      languages: {
        es: windowsLanguageInfo({
          availability: 'available',
          engineId: 'whisper-turbo-cuda',
          firstUseDownloadBytes: 0,
          needsSelfTest: true
        })
      },
      ensure: () => ({
        engineId: null,
        availability: 'locked',
        reason
      })
    })
    api.setHandler(
      'whisper:get-windows-meeting-language-availability',
      (language: MeetingLanguageCode) => {
        const ensureCalls = api.invoke.mock.calls.filter(
          ([channel]) => channel === 'whisper:prepare-meeting-language'
        )
        if (language === 'es' && ensureCalls.length > 0) {
          return windowsLanguageInfo({
            availability: 'locked',
            reason,
            engineId: null,
            needsSelfTest: false
          })
        }
        return windowsLanguageInfo({
          availability: 'available',
          engineId: 'whisper-turbo-cuda',
          firstUseDownloadBytes: 0,
          needsSelfTest: language === 'es'
        })
      }
    )
    render(<Settings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    await user.click(await screen.findByRole('option', { name: 'Spanish' }))

    await waitFor(() => {
      expect(api.invoke).toHaveBeenCalledWith('whisper:prepare-meeting-language', 'es')
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to save the meeting language.'
    )
    expect(screen.getByRole('button', { name: 'Meeting language: English' })).toBeInTheDocument()
    expect(state.meetingLanguage).toBe('en')
    expect(api.invoke).not.toHaveBeenCalledWith('prefs:set-meeting-language', 'es')

    await user.click(screen.getByRole('button', { name: 'Meeting language: English' }))
    const spanish = await screen.findByRole('option', {
      name: new RegExp('Spanish\\s+This language isn.t available on this PC.')
    })
    expect(spanish).toHaveAttribute('aria-disabled', 'true')
  })

  it('saves the language when an untested GPU self-test passes', async () => {
    const user = userEvent.setup()
    const { state, api } = installWindowsSettingsApi({
      languages: {
        es: windowsLanguageInfo({
          availability: 'available',
          engineId: 'whisper-turbo-cuda',
          firstUseDownloadBytes: 0,
          needsSelfTest: true
        })
      },
      ensure: () => ({
        engineId: 'whisper-turbo-cuda',
        availability: 'available',
        reason: null
      })
    })
    render(<Settings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    await user.click(await screen.findByRole('option', { name: 'Spanish' }))

    await waitFor(() => {
      expect(api.invoke).toHaveBeenCalledWith('whisper:prepare-meeting-language', 'es')
    })
    expect(
      await screen.findByRole('button', { name: 'Meeting language: Spanish' })
    ).toBeInTheDocument()
    expect(state.meetingLanguage).toBe('es')
    expect(api.invoke).toHaveBeenCalledWith('prefs:set-meeting-language', 'es')
  })

  it('persists appearance and offers to switch the app language after a meeting language change', async () => {
    const state = {
      meetingLanguage: 'en',
      appearance: 'auto',
      uiLanguage: 'en'
    }

    const api = installMockElectronApi({
      'app:get-version': '0.1.11',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'prefs:get-meeting-language': () => state.meetingLanguage,
      'prefs:set-meeting-language': (language: string) => {
        state.meetingLanguage = language
      },
      'prefs:get-appearance': () => state.appearance,
      'prefs:set-appearance': (appearance: string) => {
        state.appearance = appearance
      },
      'prefs:get-ui-language': () => state.uiLanguage,
      'prefs:set-ui-language': (language: string) => {
        state.uiLanguage = language
      },
      'calendar:get-accounts': [],
      'calendar:get-events': []
    })

    const user = userEvent.setup()
    render(
      <ThemeProvider>
        <I18nProvider>
          <Settings />
        </I18nProvider>
      </ThemeProvider>
    )

    expect(await screen.findByRole('button', { name: 'Light', pressed: true })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Auto', exact: true })).not.toBeInTheDocument()
    const dark = await screen.findByRole('button', { name: 'Dark' })
    await user.click(dark)
    await waitFor(() => {
      expect(api.invoke).toHaveBeenCalledWith('prefs:set-appearance', 'dark')
    })

    await user.click(await screen.findByRole('button', { name: 'Meeting language: English' }))
    await user.click(screen.getByRole('option', { name: 'Korean' }))

    expect(await screen.findByText('Also use 한국어 for the app?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Use 한국어' }))
    await waitFor(() => {
      expect(api.invoke).toHaveBeenCalledWith('prefs:set-ui-language', 'ko')
    })
  })

  it('keeps the calendar sheet open and refreshes the account list after a reconnect', async () => {
    const oldAccount = createCalendarAccount({ id: 'old-id' })
    const newAccount = createCalendarAccount({ id: 'new-id' })
    const state = { accounts: [oldAccount] }
    const choices = {
      status: 'ok' as const,
      calendars: [
        {
          id: 'primary',
          title: 'Team calendar',
          color: null,
          sourceTitle: 'team@example.com',
          kind: 'primary' as const,
          defaultSelected: true
        }
      ],
      selectedIds: ['primary']
    }
    const api = installMockElectronApi({
      'app:get-version': '1.3.6',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'calendar:get-accounts': () => state.accounts,
      'calendar:get-events': [],
      'calendar:list-calendars': (id: string) =>
        id === 'old-id' ? { status: 'needs-reconnect' } : choices,
      // A reconnect returns a new id; the main process already dropped the old one.
      'calendar:connect': () => {
        state.accounts = [newAccount]
        return newAccount
      }
    })

    const user = userEvent.setup()
    render(<Settings />)
    await user.click(await screen.findByRole('button', { name: /calendars autodoc uses/i }))
    expect(
      await screen.findByText(
        'Sign in to Google once more to pick which calendars AutoDoc reads, like shared or team calendars.'
      )
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Sign in to Google' }))

    const team = await screen.findByRole('checkbox', { name: /Team calendar/ })
    expect(screen.getByRole('dialog', { name: 'Calendars AutoDoc uses' })).toBeInTheDocument()
    expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'new-id')
    expect(api.invoke.mock.calls.filter(([c]) => c === 'calendar:connect')).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Disconnect' })).toHaveLength(1)
    await waitFor(() => expect(team).toHaveFocus())
  })

  it('never lists a reconnected account twice while the account list refreshes', async () => {
    const oldAccount = createCalendarAccount({ id: 'old-id' })
    const newAccount = createCalendarAccount({ id: 'new-id' })
    let release!: () => void
    const refreshed = new Promise<unknown>((resolve) => {
      release = () => resolve([newAccount])
    })
    let calls = 0
    installMockElectronApi({
      'app:get-version': '1.3.6',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'calendar:get-accounts': () => (++calls === 1 ? [oldAccount] : refreshed),
      'calendar:get-events': [],
      'calendar:list-calendars': { status: 'unsupported' },
      'calendar:connect': newAccount
    })

    const user = userEvent.setup()
    render(<Settings />)
    expect(await screen.findAllByRole('button', { name: 'Disconnect' })).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: /add google calendar/i }))
    await waitFor(() => expect(calls).toBe(2))
    expect(screen.getAllByRole('button', { name: 'Disconnect' })).toHaveLength(1)
    await act(async () => release())
    expect(screen.getAllByRole('button', { name: 'Disconnect' })).toHaveLength(1)
  })

  it('shows the unavailable text without a reconnect button when the scope is still missing after a reconnect', async () => {
    const account = createCalendarAccount()
    installMockElectronApi({
      'app:get-version': '1.3.6',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'calendar:get-accounts': [account],
      'calendar:get-events': [],
      'calendar:list-calendars': { status: 'needs-reconnect' },
      'calendar:connect': account
    })

    const user = userEvent.setup()
    render(<Settings />)
    await user.click(await screen.findByRole('button', { name: /calendars autodoc uses/i }))
    await user.click(await screen.findByRole('button', { name: 'Sign in to Google' }))

    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(
      await within(dialog).findByText('AutoDoc can’t see the calendar list for this account.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign in to Google' })).not.toBeInTheDocument()
  })

  it('keeps a failed Microsoft connect out of the Google Reconnect button', async () => {
    const account = createCalendarAccount()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    installMockElectronApi({
      'app:get-version': '1.3.6',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'calendar:get-accounts': [account],
      'calendar:get-events': [],
      'calendar:list-calendars': { status: 'needs-reconnect' },
      'calendar:connect': async () => {
        await gate
        throw new Error('denied')
      }
    })

    const user = userEvent.setup()
    render(<Settings />)
    await user.click(await screen.findByRole('button', { name: /calendars autodoc uses/i }))
    await screen.findByRole('button', { name: 'Sign in to Google' })

    await user.click(screen.getByRole('button', { name: /add microsoft/i }))
    // Only a Google connect relabels the Google button.
    expect(screen.getByRole('button', { name: 'Sign in to Google' })).toBeEnabled()
    await act(async () => release())
    await screen.findByRole('button', { name: /add microsoft/i })
    expect(screen.queryByText(/couldn.t connect/i)).not.toBeInTheDocument()
  })

  describe('macOS Calendar (local)', () => {
    const base = {
      'app:get-version': '1.3.6',
      'updater:get-status': createUpdateStatus(),
      'app:get-runtime-info': createRuntimeInfo(),
      'app:get-storage-info': createStorageInfo(),
      'prefs:get-analytics-consent': false,
      'prefs:get-diagnostic-log-upload-consent': false,
      'calendar:get-events': []
    }
    const macAccount = (overrides: Partial<ReturnType<typeof createCalendarAccount>> = {}) =>
      createCalendarAccount({
        id: 'acct-mac',
        provider: 'macos-calendar',
        email: '',
        ...overrides
      })
    const wrapped = (message: string): Error =>
      new Error(`Error invoking remote method 'calendar:connect': Error: ${message}`)

    it('offers Add macOS Calendar on a Mac and not on Windows', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true }
      })
      const mac = render(<Settings />)
      expect(await screen.findByRole('button', { name: 'Add macOS Calendar' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: /outlook \(classic\)/i })).not.toBeInTheDocument()
      mac.unmount()

      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: true, macosCalendar: false }
      })
      render(<Settings />)
      await screen.findByRole('button', { name: 'Add Outlook (classic)' })
      expect(screen.queryByRole('button', { name: /macos/i })).not.toBeInTheDocument()
      expect(screen.queryByTestId('macos-calendar-icon')).not.toBeInTheDocument()
      // The whole Calendars section (other Settings text may name macOS for unrelated reasons).
      const section = screen.getByRole('heading', { name: 'Calendars' }).parentElement!
      expect(section.textContent).not.toMatch(/macos/i)
    })

    it('labels an account without an email "macOS Calendar" on this Mac with the date tile, not "Microsoft account"', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [macAccount()],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:list-calendars': { status: 'ok', calendars: [], selectedIds: [] }
      })
      render(<Settings />)

      const group = (await screen.findByText('on this Mac')).closest(
        '[data-testid="calendar-account"]'
      ) as HTMLElement
      expect(within(group).getByText('macOS Calendar')).toBeInTheDocument()
      expect(within(group).getByTestId('macos-calendar-icon')).toBeInTheDocument()
      expect(screen.queryByText('Microsoft account')).not.toBeInTheDocument()
    })

    it('opens the sheet by itself when every chosen calendar is gone, and leaves it closed otherwise', async () => {
      const changed = {
        accountId: 'acct-mac',
        provider: 'macos-calendar',
        reason: 'calendars-changed',
        usingSavedCopy: false,
        syncedAt: null
      }
      const api = installMockElectronApi({
        ...base,
        'calendar:get-accounts': [macAccount()],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:get-status': [changed],
        'calendar:list-calendars': {
          status: 'ok',
          calendars: [],
          selectedIds: [],
          savedChoiceGone: true
        }
      })
      const user = userEvent.setup()
      render(<Settings />)

      const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
      expect(await within(dialog).findByText('Your calendars changed')).toBeInTheDocument()
      expect(within(dialog).getByText('Choose again below.')).toBeInTheDocument()

      // Closing it again is respected while the same notice stays.
      await user.click(within(dialog).getByRole('button', { name: 'Done' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      await act(async () => {
        api.emit('calendar:status-updated', [changed])
      })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('does not reopen a closed sheet when a failed sync interrupts the notice, but does for a new occurrence', async () => {
      const statusFor = (reason: string) => ({
        accountId: 'acct-mac',
        provider: 'macos-calendar',
        reason,
        usingSavedCopy: false,
        syncedAt: null
      })
      const api = installMockElectronApi({
        ...base,
        'calendar:get-accounts': [macAccount()],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:get-status': [statusFor('calendars-changed')],
        'calendar:list-calendars': {
          status: 'ok',
          calendars: [],
          selectedIds: [],
          savedChoiceGone: true
        }
      })
      const user = userEvent.setup()
      render(<Settings />)
      const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
      await user.click(within(dialog).getByRole('button', { name: 'Done' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

      // A temporary failure replaces the notice, then the notice comes back: same occurrence.
      await act(async () => {
        api.emit('calendar:status-updated', [statusFor('sync-failed')])
      })
      await act(async () => {
        api.emit('calendar:status-updated', [statusFor('calendars-changed')])
      })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

      // The notice really ended (a good read), and later happens again: a new occurrence.
      await act(async () => {
        api.emit('calendar:status-updated', [])
      })
      await act(async () => {
        api.emit('calendar:status-updated', [statusFor('calendars-changed')])
      })
      expect(await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })).toBeVisible()
    })

    it('keeps the sheet closed for a macOS account with no notice', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [macAccount()],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:get-status': []
      })
      render(<Settings />)

      expect(await screen.findByRole('button', { name: /calendars autodoc uses/i })).toBeVisible()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('shows access-off guidance with an Open Privacy Settings button, and clears it when the account resumes', async () => {
      const api = installMockElectronApi({
        ...base,
        'calendar:get-accounts': [macAccount({ syncIssue: 'reconnect-required' })],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true }
      })
      const user = userEvent.setup()
      render(<Settings />)

      const guidance =
        'Calendar access is off. Allow AutoDoc in System Settings › Privacy & Security › Calendars, and syncing resumes.'
      expect(await screen.findByText(guidance)).toBeInTheDocument()
      expect(
        screen.queryByText(/Microsoft Outlook needs to be reconnected/)
      ).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Open Privacy Settings' }))
      expect(api.invoke).toHaveBeenCalledWith('permissions:open-settings', 'calendars')

      // Main pushes the account list once access is back; App feeds it to the store.
      await act(async () => {
        useCalendarStore.getState().setAccounts([macAccount({ syncIssue: null })])
      })

      expect(screen.queryByText(guidance)).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Open Privacy Settings' })
      ).not.toBeInTheDocument()
    })

    it('opens the calendar sheet straight after the first connect', async () => {
      const connected = macAccount()
      const state = { accounts: [] as (typeof connected)[] }
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': () => state.accounts,
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:connect': () => {
          state.accounts = [connected]
          return connected
        },
        'calendar:list-calendars': {
          status: 'ok',
          calendars: [
            {
              id: 'cal-1',
              title: 'Work',
              color: null,
              sourceTitle: 'iCloud',
              kind: 'owned',
              defaultSelected: true
            }
          ],
          selectedIds: ['cal-1']
        }
      })
      const user = userEvent.setup()
      render(<Settings />)

      await user.click(await screen.findByRole('button', { name: /add macos calendar/i }))

      expect(await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })).toBeVisible()
      expect(await screen.findByRole('checkbox', { name: /Work/ })).toBeChecked()
    })

    it('explains a refused permission under the add buttons and opens the privacy pane from there', async () => {
      const api = installMockElectronApi({
        ...base,
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:connect': () => {
          throw wrapped(MACOS_CALENDAR_PERMISSION_MESSAGE)
        }
      })
      const user = userEvent.setup()
      render(<Settings />)

      await user.click(await screen.findByRole('button', { name: /add macos calendar/i }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('AutoDoc needs calendar access')
      expect(alert).toHaveTextContent('Allow it in System Settings, then try again.')
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Open Privacy Settings' }))
      expect(api.invoke).toHaveBeenCalledWith('permissions:open-settings', 'calendars')
    })

    it('shows a generic failure as an alert whose Try again connects again', async () => {
      const api = installMockElectronApi({
        ...base,
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:connect': () => {
          throw new Error('boom')
        }
      })
      const user = userEvent.setup()
      render(<Settings />)

      await user.click(await screen.findByRole('button', { name: /add macos calendar/i }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Couldn’t connect macOS Calendar')
      expect(alert).toHaveTextContent(/try again/i)
      const connectCalls = () =>
        api.invoke.mock.calls.filter(([channel]) => channel === 'calendar:connect').length
      expect(connectCalls()).toBe(1)
      await user.click(within(alert).getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(connectCalls()).toBe(2))
    })

    it('explains a failed Google connect from the Add buttons too', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: false },
        'calendar:connect': () => {
          throw new Error('boom')
        }
      })
      const user = userEvent.setup()
      render(<Settings />)

      await user.click(await screen.findByRole('button', { name: /add google calendar/i }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Couldn’t connect Google Calendar')
      expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    })
  })
})
