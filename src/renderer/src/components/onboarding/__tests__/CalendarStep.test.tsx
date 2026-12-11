import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarStep } from '../CalendarStep'
import { MACOS_CALENDAR_PERMISSION_MESSAGE } from '../../../../../shared/calendar-errors'
import {
  createCalendarAccount,
  installMockElectronApi,
  resetRendererStores
} from '../../../test/fixtures'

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

    expect(screen.queryByText('Choose your calendars')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /connect google/i }))

    expect(await screen.findByText('Choose your calendars')).toBeInTheDocument()
    expect(screen.getByText('You can change this later in Settings.')).toBeInTheDocument()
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
    expect(screen.queryByText('Choose your calendars')).not.toBeInTheDocument()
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

    expect(await screen.findByText('Choose your calendars')).toBeInTheDocument()
    expect(await screen.findByRole('checkbox', { name: /Team/ })).toBeChecked()
    expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-google')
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
    await user.click(await screen.findByRole('button', { name: 'Reconnect' }))

    expect(screen.getByRole('button', { name: 'Connecting...' })).toBeDisabled()
    await act(async () => release())
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t connect/i)
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeEnabled()
  })

  it('hides the heading and hint when a just-connected account cannot list calendars', async () => {
    installMockElectronApi({
      'calendar:get-accounts': [],
      'calendar:connect': createCalendarAccount(),
      'calendar:list-calendars': { status: 'needs-reconnect' }
    })
    const user = userEvent.setup()
    render(<CalendarStep onNext={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: /connect google/i }))

    expect(await screen.findByText(/can’t see your calendar list/)).toBeInTheDocument()
    // The parent hides these one render after the picker reports the list is unavailable.
    await waitFor(() => {
      expect(screen.queryByText('Choose your calendars')).not.toBeInTheDocument()
      expect(screen.queryByText('You can change this later in Settings.')).not.toBeInTheDocument()
    })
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

      await screen.findByRole('button', { name: 'Connect macOS Calendar (local)' })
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
      expect(names[0]).toBe('Connect macOS Calendar (local)')
      expect(names).toHaveLength(3)
    })

    it('shows nothing about macOS on Windows', async () => {
      installMockElectronApi({
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: true, macosCalendar: false }
      })
      const { container } = render(<CalendarStep onNext={vi.fn()} />)

      await screen.findByRole('button', { name: /connect local outlook/i })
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

      expect(await screen.findByText('Choose your calendars')).toBeInTheDocument()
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

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'AutoDoc needs access to your calendars. Allow it in System Settings, then try again.'
      )
      await user.click(screen.getByRole('button', { name: 'Open Privacy Settings' }))
      expect(api.invoke).toHaveBeenCalledWith('permissions:open-settings', 'calendars')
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
})
