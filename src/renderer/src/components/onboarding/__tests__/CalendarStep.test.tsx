import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarStep } from '../CalendarStep'
import {
  MACOS_CALENDAR_PERMISSION_MESSAGE,
  OUTLOOK_NOT_READY_MESSAGE,
  OUTLOOK_STARTING_MESSAGE
} from '../../../../../shared/calendar-errors'
import {
  createCalendarAccount,
  installMockElectronApi,
  resetRendererStores
} from '../../../test/fixtures'

const QUESTION = 'Which calendars should AutoDoc use?'

const choices = {
  status: 'ok' as const,
  calendars: [
    {
      id: 'primary',
      title: 'Team',
      color: null,
      sourceTitle: 'team@example.com',
      kind: 'primary' as const,
      defaultSelected: true
    },
    {
      id: 'work',
      title: 'Work',
      color: null,
      sourceTitle: 'team@example.com',
      kind: 'owned' as const,
      defaultSelected: false
    }
  ],
  selectedIds: ['primary']
}

describe('CalendarStep', () => {
  beforeEach(() => resetRendererStores())

  it('shows the calendar picker after Google connects and saves nothing on continue', async () => {
    const google = createCalendarAccount()
    const onNext = vi.fn()
    const api = installMockElectronApi({
      'calendar:get-accounts': [],
      'calendar:connect': google,
      'calendar:list-calendars': choices
    })
    const user = userEvent.setup()
    render(<CalendarStep onNext={onNext} />)

    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /connect google/i }))

    expect(await screen.findByRole('heading', { name: QUESTION })).toBeInTheDocument()
    expect(screen.getByText('You can change this later in Settings.')).toBeInTheDocument()
    // One heading: the connect step's title, the old "Choose" headings and the disclosure are gone.
    expect(screen.queryByText('Connect Calendar')).not.toBeInTheDocument()
    expect(screen.queryByText(/choose calendars/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Choose your calendars')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'team@example.com' })).toBeInTheDocument()
    expect(await screen.findByRole('checkbox', { name: /Team/ })).toBeChecked()
    expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-google')

    await user.click(screen.getByRole('button', { name: /continue/i }))
    expect(onNext).toHaveBeenCalledTimes(1)
    expect(api.invoke).not.toHaveBeenCalledWith(
      'calendar:set-selected-calendars',
      expect.anything(),
      expect.anything()
    )
  })

  it('shows no picker after Microsoft connects', async () => {
    const microsoft = createCalendarAccount({ id: 'acct-ms', provider: 'microsoft' })
    const api = installMockElectronApi({
      'calendar:get-accounts': [],
      'calendar:connect': microsoft,
      'calendar:list-calendars': choices
    })
    render(<CalendarStep onNext={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /connect microsoft/i }))

    expect(await screen.findByRole('button', { name: /continue/i })).toBeInTheDocument()
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument()
    await waitFor(() =>
      expect(api.invoke).not.toHaveBeenCalledWith('calendar:list-calendars', expect.anything())
    )
  })

  it('shows the picker for a Google account that was already connected', async () => {
    const api = installMockElectronApi({
      'calendar:get-accounts': [createCalendarAccount()],
      'calendar:list-calendars': choices
    })
    render(<CalendarStep onNext={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: QUESTION })).toBeInTheDocument()
    expect(await screen.findByRole('checkbox', { name: /Team/ })).toBeChecked()
    expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-google')
  })

  it('shows every connected account that lists calendars, each under its own header', async () => {
    const google = createCalendarAccount()
    const mac = createCalendarAccount({ id: 'acct-mac', provider: 'macos-calendar', email: '' })
    installMockElectronApi({
      'calendar:get-accounts': [google, mac],
      'calendar:list-calendars': (id: string) =>
        id === 'acct-mac'
          ? {
              status: 'ok',
              calendars: [
                {
                  id: 'home',
                  title: 'Home',
                  color: '#d9a441',
                  sourceTitle: 'iCloud',
                  kind: 'owned',
                  defaultSelected: true
                }
              ],
              selectedIds: ['home']
            }
          : choices
    })
    render(<CalendarStep onNext={vi.fn()} />)

    expect(await screen.findByRole('checkbox', { name: /Team/ })).toBeChecked()
    expect(await screen.findByRole('checkbox', { name: /Home/ })).toBeChecked()
    expect(screen.getAllByRole('heading', { name: QUESTION })).toHaveLength(1)
    expect(screen.getByRole('heading', { name: 'team@example.com' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'macOS Calendar' })).toBeInTheDocument()
    // Rows sit inline in the centred column, not in a sheet, and Continue spans it.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /continue/i })).toHaveClass('w-full')
    expect(screen.getByRole('heading', { name: QUESTION }).parentElement).toHaveClass(
      'max-w-[440px]'
    )
  })

  it('shows an error and a busy state when reconnecting from the picker fails', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    installMockElectronApi({
      'calendar:get-accounts': [createCalendarAccount()],
      'calendar:connect': async () => {
        await gate
        throw new Error('denied')
      },
      'calendar:list-calendars': { status: 'needs-reconnect' }
    })
    const user = userEvent.setup()
    render(<CalendarStep onNext={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: 'Sign in to Google' }))

    expect(screen.getByRole('button', { name: 'Connecting...' })).toBeDisabled()
    await act(async () => release())
    expect(await screen.findByText(/couldn.t connect/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in to Google' })).toBeEnabled()
  })

  it('falls back to the connect heading when a just-connected account cannot list calendars', async () => {
    installMockElectronApi({
      'calendar:get-accounts': [],
      'calendar:connect': createCalendarAccount(),
      'calendar:list-calendars': { status: 'needs-reconnect' }
    })
    const user = userEvent.setup()
    render(<CalendarStep onNext={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: /connect google/i }))

    // The parent swaps the question for the connect heading once the picker reports the list is unavailable.
    await waitFor(() => {
      expect(screen.queryByText(QUESTION)).not.toBeInTheDocument()
      expect(screen.queryByText('You can change this later in Settings.')).not.toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Connect Calendar' })).toBeInTheDocument()
    })
    // The picker's notice still says why there is nothing to choose.
    expect(screen.getByText('Only your main calendar')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /continue/i })).toBeInTheDocument()
  })

  describe('macOS Calendar (local)', () => {
    const macAccount = createCalendarAccount({
      id: 'acct-mac',
      provider: 'macos-calendar',
      email: ''
    })
    const macChoices = {
      status: 'ok' as const,
      calendars: [
        {
          id: 'icloud-1',
          title: 'Home',
          color: null,
          sourceTitle: 'iCloud',
          kind: 'owned' as const,
          defaultSelected: true
        }
      ],
      selectedIds: ['icloud-1']
    }

    it('puts macOS Calendar (local) first on a Mac, ahead of the sign-in providers', async () => {
      installMockElectronApi({
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true }
      })
      render(<CalendarStep onNext={vi.fn()} />)

      await screen.findByRole('button', { name: 'Connect macOS Calendar' })
      const names = screen
        .getAllByRole('button')
        // Visible label only: the macOS date tile draws the day number, hidden from screen readers.
        .map((button) =>
          Array.from(button.childNodes)
            .filter((node) => !(node instanceof Element && node.getAttribute('aria-hidden')))
            .map((node) => node.textContent ?? '')
            .join('')
            .trim()
        )
        .filter((text) => text.startsWith('Connect'))
      expect(names[0]).toBe('Connect macOS Calendar')
      expect(names).toHaveLength(3)
    })

    it('shows nothing about macOS on Windows', async () => {
      installMockElectronApi({
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: true, macosCalendar: false }
      })
      const { container } = render(<CalendarStep onNext={vi.fn()} />)

      await screen.findByRole('button', { name: 'Connect Outlook (classic)' })
      expect(screen.queryByRole('button', { name: /macos/i })).not.toBeInTheDocument()
      expect(container.textContent).not.toMatch(/macos/i)
    })

    it('shows the calendar picker after macOS Calendar connects', async () => {
      const api = installMockElectronApi({
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:connect': macAccount,
        'calendar:list-calendars': macChoices
      })
      const user = userEvent.setup()
      render(<CalendarStep onNext={vi.fn()} />)
      await user.click(await screen.findByRole('button', { name: /connect macos calendar/i }))

      expect(await screen.findByRole('heading', { name: QUESTION })).toBeInTheDocument()
      expect(await screen.findByRole('checkbox', { name: /Home/ })).toBeChecked()
      expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-mac')
    })

    it('shows the refused-permission message with Open Privacy Settings', async () => {
      const api = installMockElectronApi({
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:connect': () => {
          throw new Error(
            `Error invoking remote method 'calendar:connect': Error: ${MACOS_CALENDAR_PERMISSION_MESSAGE}`
          )
        }
      })
      const user = userEvent.setup()
      render(<CalendarStep onNext={vi.fn()} />)
      await user.click(await screen.findByRole('button', { name: /connect macos calendar/i }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('AutoDoc needs calendar access')
      expect(alert).toHaveTextContent('Allow it in System Settings, then try again.')
      await user.click(screen.getByRole('button', { name: 'Open Privacy Settings' }))
      expect(api.invoke).toHaveBeenCalledWith('permissions:open-settings', 'calendars')
    })
  })

  describe('connect errors', () => {
    const failing = (message: string, localOutlook = false) =>
      installMockElectronApi({
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook, macosCalendar: false },
        'calendar:connect': () => {
          throw new Error(`Error invoking remote method 'calendar:connect': Error: ${message}`)
        }
      })
    const connectCalls = (api: ReturnType<typeof installMockElectronApi>) =>
      api.invoke.mock.calls.filter(([channel]) => channel === 'calendar:connect').length

    it('shows a generic failure as an alert and Try again connects that provider again', async () => {
      const api = failing('boom')
      const user = userEvent.setup()
      render(<CalendarStep onNext={vi.fn()} />)
      await user.click(await screen.findByRole('button', { name: /connect google/i }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Couldn’t connect Google Calendar')
      expect(connectCalls(api)).toBe(1)
      await user.click(within(alert).getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(connectCalls(api)).toBe(2))
    })

    it('says classic Outlook is still starting', async () => {
      failing(OUTLOOK_STARTING_MESSAGE, true)
      const user = userEvent.setup()
      render(<CalendarStep onNext={vi.fn()} />)
      await user.click(await screen.findByRole('button', { name: /connect outlook \(classic\)/i }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Outlook (classic) is still starting')
      expect(alert).toHaveTextContent('Wait a minute or two, then try again.')
    })

    it('tells the user to click into Outlook when it is open but not ready', async () => {
      failing(OUTLOOK_NOT_READY_MESSAGE, true)
      const user = userEvent.setup()
      render(<CalendarStep onNext={vi.fn()} />)
      await user.click(await screen.findByRole('button', { name: /connect outlook \(classic\)/i }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Outlook (classic) is open but not ready')
      expect(alert).toHaveTextContent('Click into the Outlook window once, then try again.')
    })
  })

  it('offers Cancel only while connecting and returns to the connect button', async () => {
    const never = new Promise(() => undefined)
    const api = installMockElectronApi({
      'calendar:get-accounts': [],
      'calendar:connect': () => never,
      'calendar:cancel-connect': undefined
    })
    const user = userEvent.setup()
    render(<CalendarStep onNext={vi.fn()} />)

    await user.click(await screen.findByRole('button', { name: /connect google/i }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(api.invoke).toHaveBeenCalledWith('calendar:cancel-connect')
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /connect google/i })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  describe('connecting', () => {
    const waiting: [string, string, string][] = [
      ['google', 'Connect Google Calendar', 'Waiting for Google…'],
      ['microsoft', 'Connect Microsoft Outlook', 'Waiting for Microsoft…'],
      ['local-outlook', 'Connect Outlook (classic)', 'Connecting to Outlook (classic)…'],
      ['macos-calendar', 'Connect macOS Calendar', 'Waiting for calendar access…']
    ]

    it.each(waiting)(
      'only the pressed %s button shows the spinner and waiting text; the others dim but keep their labels',
      async (provider, label, text) => {
        installMockElectronApi({
          'calendar:get-accounts': [],
          'calendar:get-local-sources': { localOutlook: true, macosCalendar: true },
          'calendar:connect': () => new Promise(() => undefined)
        })
        const user = userEvent.setup()
        render(<CalendarStep onNext={vi.fn()} />)
        await user.click(await screen.findByRole('button', { name: label }))

        const pressed = screen.getByRole('button', { name: text })
        expect(pressed).toHaveAttribute('aria-busy', 'true')
        expect(within(pressed).getByTestId('spinner')).toBeInTheDocument()
        expect(pressed).not.toHaveClass('disabled:opacity-40')
        const others = waiting.filter(([p]) => p !== provider)
        for (const [, otherLabel, otherText] of others) {
          const other = screen.getByRole('button', { name: otherLabel })
          expect(other).toBeDisabled()
          expect(other).toHaveClass('disabled:opacity-40')
          expect(screen.queryByText(otherText)).not.toBeInTheDocument()
        }
        expect(screen.getAllByTestId('spinner')).toHaveLength(1)
      }
    )

    it('offers Cancel as a bordered button and keeps Skip for now', async () => {
      installMockElectronApi({
        'calendar:get-accounts': [],
        'calendar:connect': () => new Promise(() => undefined)
      })
      const user = userEvent.setup()
      render(<CalendarStep onNext={vi.fn()} />)
      await user.click(await screen.findByRole('button', { name: /connect google/i }))

      expect(screen.getByRole('button', { name: 'Cancel' })).toHaveClass('border')
      expect(screen.getByRole('button', { name: 'Skip for now' })).toBeInTheDocument()
    })
  })
})
