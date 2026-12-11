import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useToastStore } from '../stores/toast'
import { Upcoming } from './Upcoming'
import { hasCurrentOrImminentMeeting } from '../services/feedback-prompt-safety'
import {
  createCalendarAccount,
  createCalendarEvent,
  installMockElectronApi,
  resetRendererStores
} from '../test/fixtures'
import { I18nProvider } from '../services/i18n'
import { applyDocumentLanguage } from '../services/document-language'
import { translate } from '../../../shared/i18n'
import { UI_LANGUAGE_CODES } from '../../../shared/ui-language'
import {
  MACOS_CALENDAR_NOT_ANSWERED_MESSAGE,
  MACOS_CALENDAR_PERMISSION_MESSAGE,
  OUTLOOK_NOT_READY_MESSAGE,
  OUTLOOK_STARTING_MESSAGE
} from '../../../shared/calendar-errors'
import { en } from '../../../shared/i18n/messages/en'

describe('Upcoming', () => {
  beforeEach(() => {
    resetRendererStores()
    applyDocumentLanguage('en')
  })

  afterEach(() => {
    applyDocumentLanguage('en')
  })

  it('connects a calendar and renders synced upcoming meetings', async () => {
    const account = createCalendarAccount()
    const event = createCalendarEvent()
    const state = {
      accounts: [] as (typeof account)[],
      events: [event]
    }

    installMockElectronApi({
      'calendar:get-accounts': () => state.accounts,
      'calendar:get-events': () => state.events,
      'calendar:connect': () => {
        state.accounts = [account]
        return account
      },
      'calendar:sync': () => state.events
    })

    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /connect google calendar/i }))

    expect(await screen.findByText('Roadmap Sync')).toBeInTheDocument()
    expect(screen.getByText(/Google Meet/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /sync/i })).toBeInTheDocument()
  })

  it('uses theme tokens so calendar connect labels stay readable in dark mode', async () => {
    installMockElectronApi({
      'calendar:get-accounts': () => [],
      'calendar:get-events': () => []
    })

    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )

    const google = await screen.findByRole('button', { name: /connect google calendar/i })
    const outlook = screen.getByRole('button', { name: /connect microsoft outlook/i })
    expect(google).toHaveClass('bg-ink', 'text-on-ink', 'inline-flex')
    expect(outlook).toHaveClass('bg-ink', 'text-on-ink', 'inline-flex')
    expect(google.className).not.toMatch(/(?:^|\s)text-white(?:\s|$)/)
  })

  it('shows a recoverable error when calendar connection fails', async () => {
    installMockElectronApi({
      'calendar:get-accounts': () => [],
      'calendar:get-events': () => [],
      'calendar:connect': () => {
        throw new Error('OAuth denied')
      }
    })

    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /connect microsoft outlook/i }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Couldn’t connect Microsoft Outlook')
    expect(alert).toHaveTextContent('Check the permission prompt and try again.')
    expect(screen.getByRole('button', { name: /connect microsoft outlook/i })).toBeEnabled()
  })

  it('offers Cancel on the connect banner only while connecting', async () => {
    const api = installMockElectronApi({
      'calendar:get-accounts': () => [],
      'calendar:get-events': () => [],
      'calendar:connect': () => new Promise(() => undefined),
      'calendar:cancel-connect': undefined
    })

    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )

    const user = userEvent.setup()
    const connect = await screen.findByRole('button', { name: /connect google calendar/i })
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    await user.click(connect)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(api.invoke).toHaveBeenCalledWith('calendar:cancel-connect')
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /connect google calendar/i })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows an open-Outlook message when local Outlook fails to connect', async () => {
    installMockElectronApi({
      'calendar:get-accounts': () => [],
      'calendar:get-events': () => [],
      'calendar:get-local-sources': () => ({ localOutlook: true, macosCalendar: false }),
      'calendar:connect': () => {
        throw new Error('Outlook (classic) is not running')
      }
    })

    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /connect outlook \(classic\)/i }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Couldn’t connect Outlook (classic)')
    expect(alert).toHaveTextContent('Open Outlook (classic), then try again.')
    expect(alert).not.toHaveTextContent(/permission/i)
  })

  it('shows a still-starting message when classic Outlook is open but not attachable yet', async () => {
    installMockElectronApi({
      'calendar:get-accounts': () => [],
      'calendar:get-events': () => [],
      'calendar:get-local-sources': () => ({ localOutlook: true, macosCalendar: false }),
      'calendar:connect': () => {
        throw new Error(
          `Error invoking remote method 'calendar:connect': Error: ${OUTLOOK_STARTING_MESSAGE}`
        )
      }
    })

    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /connect outlook \(classic\)/i }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Outlook (classic) is still starting')
    expect(alert).toHaveTextContent('Wait a minute or two, then try again.')
    expect(alert).not.toHaveTextContent(/couldn’t connect/i)
  })

  it('tells the user to click into Outlook when it is open but not ready', async () => {
    installMockElectronApi({
      'calendar:get-accounts': () => [],
      'calendar:get-events': () => [],
      'calendar:get-local-sources': () => ({ localOutlook: true, macosCalendar: false }),
      'calendar:connect': () => {
        throw new Error(
          `Error invoking remote method 'calendar:connect': Error: ${OUTLOOK_NOT_READY_MESSAGE}`
        )
      }
    })

    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /connect outlook \(classic\)/i }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Outlook (classic) is open but not ready')
    expect(alert).toHaveTextContent('Click into the Outlook window once, then try again.')
    expect(alert).not.toHaveTextContent(/still starting/i)
  })

  describe('macOS Calendar (local)', () => {
    const renderConnectState = (handlers: Record<string, unknown> = {}) => {
      const api = installMockElectronApi({
        'calendar:get-accounts': () => [],
        'calendar:get-events': () => [],
        'calendar:get-local-sources': () => ({ localOutlook: false, macosCalendar: true }),
        ...handlers
      })
      render(
        <MemoryRouter>
          <Upcoming />
        </MemoryRouter>
      )
      return api
    }
    const wrapped = (message: string): Error =>
      new Error(`Error invoking remote method 'calendar:connect': Error: ${message}`)

    it('offers Connect macOS Calendar (local) on a Mac', async () => {
      renderConnectState()

      expect(
        await screen.findByRole('button', { name: 'Connect macOS Calendar (local)' })
      ).toBeEnabled()
      expect(screen.queryByRole('button', { name: /outlook \(classic\)/i })).not.toBeInTheDocument()
    })

    it('shows nothing about macOS on Windows', async () => {
      installMockElectronApi({
        'calendar:get-accounts': () => [],
        'calendar:get-events': () => [],
        'calendar:get-local-sources': () => ({ localOutlook: true, macosCalendar: false }),
        'calendar:connect': () => {
          throw new Error('Outlook (classic) is not running')
        }
      })
      const { container } = render(
        <MemoryRouter>
          <Upcoming />
        </MemoryRouter>
      )

      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: /connect outlook \(classic\)/i }))
      await screen.findByRole('alert')

      expect(container.textContent).not.toMatch(/macos|privacy settings|system settings/i)
    })

    it('shows the permission message with an Open Privacy Settings button that opens the Calendars pane', async () => {
      const api = renderConnectState({
        'calendar:connect': () => {
          throw wrapped(MACOS_CALENDAR_PERMISSION_MESSAGE)
        }
      })

      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: /connect macos calendar/i }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('AutoDoc needs calendar access')
      expect(alert).toHaveTextContent('Allow it in System Settings, then try again.')
      expect(alert).not.toHaveTextContent(/microsoft/i)
      await user.click(screen.getByRole('button', { name: 'Open Privacy Settings' }))
      expect(api.invoke).toHaveBeenCalledWith('permissions:open-settings', 'calendars')
    })

    it('says an unanswered prompt was not answered, with no Open Privacy Settings button', async () => {
      renderConnectState({
        'calendar:connect': () => {
          throw wrapped(MACOS_CALENDAR_NOT_ANSWERED_MESSAGE)
        }
      })

      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: /connect macos calendar/i }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Calendar access wasn’t answered')
      expect(alert).toHaveTextContent('Try connecting again.')
      expect(
        screen.queryByRole('button', { name: 'Open Privacy Settings' })
      ).not.toBeInTheDocument()
    })

    it('names macOS Calendar, not Microsoft Outlook, for any other failure', async () => {
      renderConnectState({
        'calendar:connect': () => {
          throw new Error('Could not read the calendar')
        }
      })

      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: /connect macos calendar/i }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Couldn’t connect macOS Calendar (local)')
      expect(alert).not.toHaveTextContent(/microsoft outlook/i)
      expect(
        screen.queryByRole('button', { name: 'Open Privacy Settings' })
      ).not.toBeInTheDocument()
    })
  })

  it('renders "All day" instead of a midnight time range for all-day events', async () => {
    const day = new Date()
    day.setHours(0, 0, 0, 0)
    installMockElectronApi({
      'calendar:get-accounts': () => [createCalendarAccount()],
      'calendar:get-events': () => [
        createCalendarEvent({
          title: 'Company Holiday',
          startTime: day.getTime(),
          endTime: day.getTime() + 24 * 60 * 60_000,
          isAllDay: true
        })
      ]
    })

    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )

    expect(await screen.findByText('Company Holiday')).toBeInTheDocument()
    expect(screen.getByText(/^All day/)).toBeInTheDocument()
    expect(screen.queryByText(/12:00/)).not.toBeInTheDocument()
  })

  it('refreshes the visible meetings when the user syncs again', async () => {
    const account = createCalendarAccount()
    const state = {
      accounts: [account],
      events: [] as ReturnType<typeof createCalendarEvent>[]
    }

    installMockElectronApi({
      'calendar:get-accounts': () => state.accounts,
      'calendar:get-events': () => state.events,
      'calendar:sync': () => {
        state.events = [createCalendarEvent({ title: 'Quarterly Review' })]
        return state.events
      }
    })

    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )

    expect(await screen.findByText(/no upcoming meetings/i)).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Sync' }))

    await waitFor(() => {
      expect(screen.getByText('Quarterly Review')).toBeInTheDocument()
    })
  })

  it('suppresses feedback only for current or next-ten-minute meetings', () => {
    const now = new Date('2026-07-31T14:00:00Z').getTime()

    expect(
      hasCurrentOrImminentMeeting(
        [createCalendarEvent({ startTime: now - 5_000, endTime: now + 5_000 })],
        now
      )
    ).toBe(true)
    expect(
      hasCurrentOrImminentMeeting(
        [createCalendarEvent({ startTime: now + 10 * 60_000, endTime: now + 20 * 60_000 })],
        now
      )
    ).toBe(true)
    expect(
      hasCurrentOrImminentMeeting(
        [
          createCalendarEvent({
            startTime: now,
            endTime: now + 24 * 60 * 60_000,
            isAllDay: true
          }),
          createCalendarEvent({ startTime: now + 10 * 60_000 + 1, endTime: now + 20 * 60_000 })
        ],
        now
      )
    ).toBe(false)
  })

  it('uses saved series updates and keeps the previous state when saving fails', async () => {
    const events = [0, 1].map((i) =>
      createCalendarEvent({ id: `event-${i}`, recurringEventId: 'series' })
    )
    let resolveSave!: () => void
    const api = installMockElectronApi({
      'calendar:get-accounts': () => [createCalendarAccount()],
      'calendar:get-events': () => events,
      'calendar:set-auto-record': () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve
        })
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    const user = userEvent.setup()
    await user.click((await screen.findAllByRole('button', { name: 'Auto-record: Off' }))[0])
    await user.click(screen.getByRole('menuitem', { name: /All in series/ }))
    expect(screen.getAllByRole('button', { name: 'Auto-record: Off' })).toHaveLength(2)
    await act(async () => {
      api.emit(
        'calendar:events-updated',
        events.map((event) => ({ ...event, autoRecord: 'series' }))
      )
      resolveSave()
    })
    expect(screen.getAllByRole('button', { name: 'Auto-record: Series' })).toHaveLength(2)
    api.setHandler('calendar:set-auto-record', () => Promise.reject(new Error('write failed')))
    await user.click(screen.getAllByRole('button', { name: 'Auto-record: Series' })[0])
    await waitFor(() =>
      expect(useToastStore.getState().activeToast?.message).toContain('Could not save')
    )
    expect(screen.getAllByRole('button', { name: 'Auto-record: Series' })).toHaveLength(2)
  })

  it('stops "Always pick it" from the pin menu and tells main', async () => {
    const calls: unknown[][] = []
    installMockElectronApi({
      'calendar:get-accounts': () => [createCalendarAccount()],
      'calendar:get-events': () => [
        createCalendarEvent({ id: 'event-p', recurringEventId: 'series', preferredSeries: true })
      ],
      'calendar:set-preferred-series': (...args: unknown[]) => {
        calls.push(args)
      }
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('event-preferred-pin'))
    await user.click(screen.getByRole('menuitem', { name: 'Stop picking automatically' }))
    expect(calls).toEqual([['event-p', false]])
  })

  it('shows a toast and keeps the pin when stopping the preference fails', async () => {
    installMockElectronApi({
      'calendar:get-accounts': () => [createCalendarAccount()],
      'calendar:get-events': () => [
        createCalendarEvent({ id: 'event-p', recurringEventId: 'series', preferredSeries: true })
      ],
      'calendar:set-preferred-series': () => Promise.reject(new Error('write failed'))
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('event-preferred-pin'))
    await user.click(screen.getByRole('menuitem', { name: 'Stop picking automatically' }))
    await waitFor(() =>
      expect(useToastStore.getState().activeToast?.message).toBe(
        'Couldn’t update this meeting. Try again.'
      )
    )
    // Not the auto-record text, and the pin stays.
    expect(useToastStore.getState().activeToast?.message).not.toContain('auto-record')
    expect(screen.getByTestId('event-preferred-pin')).toBeInTheDocument()
  })

  it.each(UI_LANGUAGE_CODES.filter((code) => code !== 'en'))(
    'wires Upcoming chrome through i18n for %s',
    async (language) => {
      applyDocumentLanguage(language)
      installMockElectronApi({
        'calendar:get-accounts': () => [],
        'calendar:get-events': () => [],
        'prefs:get-ui-language': () => language
      })

      render(
        <I18nProvider>
          <MemoryRouter>
            <Upcoming />
          </MemoryRouter>
        </I18nProvider>
      )

      expect(
        await screen.findByRole('heading', { name: translate(language, 'upcoming.title') })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: translate(language, 'upcoming.connectGoogle') })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: translate(language, 'upcoming.connectMicrosoft') })
      ).toBeInTheDocument()
      expect(screen.getByText(translate(language, 'upcoming.connectPrompt'))).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: en['upcoming.connectGoogle'] })
      ).not.toBeInTheDocument()
    }
  )
})
