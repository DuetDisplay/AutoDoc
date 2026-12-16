import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarChoice, CalendarChoiceList } from '../../../shared/types'
import { Settings } from './Settings'
import { useCalendarSheetRequest } from '../stores/calendar-sheet-request'
import { useCalendarStore } from '../stores/calendar'
import {
  createCalendarAccount,
  createRuntimeInfo,
  createStorageInfo,
  createUpdateStatus,
  installMockElectronApi,
  resetRendererStores
} from '../test/fixtures'

const base = {
  'app:get-version': '1.3.6',
  'updater:get-status': createUpdateStatus(),
  'app:get-runtime-info': createRuntimeInfo(),
  'app:get-storage-info': createStorageInfo(),
  'prefs:get-analytics-consent': false,
  'prefs:get-diagnostic-log-upload-consent': false,
  'calendar:get-events': [],
  'calendar:get-status': []
}

function choice(
  id: string,
  title: string,
  overrides: Partial<CalendarChoice> = {}
): CalendarChoice {
  return {
    id,
    title,
    color: '#3366aa',
    sourceTitle: 'team@example.com',
    kind: 'owned',
    defaultSelected: false,
    ...overrides
  }
}

const ok = (calendars: CalendarChoice[], selectedIds: string[]): CalendarChoiceList => ({
  status: 'ok',
  calendars,
  selectedIds
})

const calendars = [
  choice('work', 'Work', { kind: 'primary', color: '#4a8f5e' }),
  choice('holidays', 'Team holidays', { color: '#d98a6a' }),
  choice('family', 'Family', { color: '#7b78c8' })
]

const groupFor = (email: string): HTMLElement =>
  screen.getByText(email).closest('[data-testid="calendar-account"]') as HTMLElement

describe('Settings calendars', () => {
  beforeEach(() => {
    resetRendererStores()
    useCalendarSheetRequest.setState({ accountId: null })
  })

  describe('account groups', () => {
    it('shows one inset group per account with the provider icon, the address and Disconnect', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [
          createCalendarAccount(),
          createCalendarAccount({ id: 'acct-ms', provider: 'microsoft', email: 'p@contoso.com' })
        ],
        'calendar:list-calendars': ok(calendars, ['work'])
      })
      render(<Settings />)

      await screen.findByText('team@example.com')
      expect(screen.getAllByTestId('calendar-account')).toHaveLength(2)
      const google = groupFor('team@example.com')
      expect(within(google).getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
      expect(google.querySelector('svg')).not.toBeNull()
    })

    it('names an Outlook (classic) account without an address "on this PC"', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [
          createCalendarAccount({ id: 'acct-ol', provider: 'local-outlook', email: '' })
        ]
      })
      render(<Settings />)

      const group = (await screen.findByText('on this PC')).closest(
        '[data-testid="calendar-account"]'
      ) as HTMLElement
      expect(within(group).getByText('Outlook (classic)')).toBeInTheDocument()
      // Outlook (classic) cannot list calendars: no row.
      expect(within(group).queryByRole('button', { name: /calendars autodoc uses/i })).toBeNull()
    })

    it('shows no calendars row for a Microsoft account', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [
          createCalendarAccount({ id: 'acct-ms', provider: 'microsoft', email: 'p@contoso.com' })
        ]
      })
      render(<Settings />)
      await screen.findByText('p@contoso.com')
      expect(screen.queryByRole('button', { name: /calendars autodoc uses/i })).toBeNull()
    })
  })

  describe('the "Calendars AutoDoc uses" row', () => {
    it('shows colour dots, the first two names and "+n" for the rest', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [createCalendarAccount()],
        'calendar:list-calendars': ok(calendars, ['work', 'holidays', 'family'])
      })
      render(<Settings />)

      const row = await screen.findByRole('button', { name: /calendars autodoc uses/i })
      await waitFor(() => expect(row).toHaveTextContent('Work, Team holidays, +1'))
      expect(row).toHaveAttribute('aria-haspopup', 'dialog')
      // Three stacked dots in the calendars' own colours.
      const dots = row.querySelectorAll('span[aria-hidden="true"] > span')
      expect(dots).toHaveLength(3)
      expect(dots[0]).toHaveStyle({ backgroundColor: '#4a8f5e' })
    })

    it.each([
      [['family'], 'Family'],
      [[], 'None']
    ])('summarises the choice %j as "%s"', async (selected, text) => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [createCalendarAccount()],
        'calendar:list-calendars': ok(calendars, selected)
      })
      render(<Settings />)
      const row = await screen.findByRole('button', { name: /calendars autodoc uses/i })
      await waitFor(() => expect(row).toHaveTextContent(text))
    })

    it('shows an info alert instead of a row when the account has no calendar list', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [createCalendarAccount()],
        'calendar:list-calendars': { status: 'unavailable' }
      })
      render(<Settings />)

      const alert = await screen.findByText('Only your main calendar')
      expect(alert.closest('[role="status"]')).toHaveTextContent(
        'AutoDoc can’t see the calendar list for this account.'
      )
      expect(screen.queryByRole('button', { name: /calendars autodoc uses/i })).toBeNull()
    })

    it('shows the Google-needs-reconnect row, opening a sheet with the Reconnect alert', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [createCalendarAccount()],
        'calendar:list-calendars': { status: 'needs-reconnect' }
      })
      const user = userEvent.setup()
      render(<Settings />)
      await user.click(await screen.findByRole('button', { name: /calendars autodoc uses/i }))

      const dialog = screen.getByRole('dialog')
      expect(
        await within(dialog).findByText('Choose more of your Google calendars')
      ).toBeInTheDocument()
    })

    it('puts the sync issue and the macOS privacy button in an alert inside the group', async () => {
      const api = installMockElectronApi({
        ...base,
        'calendar:get-accounts': [
          createCalendarAccount({
            id: 'acct-mac',
            provider: 'macos-calendar',
            email: '',
            syncIssue: 'reconnect-required'
          })
        ],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:list-calendars': { status: 'permission-denied' }
      })
      const user = userEvent.setup()
      render(<Settings />)

      const group = (await screen.findByText('on this Mac')).closest(
        '[data-testid="calendar-account"]'
      ) as HTMLElement
      const alert = within(group).getByRole('alert')
      expect(alert).toHaveTextContent('Calendar access is off.')
      await user.click(within(alert).getByRole('button', { name: 'Open Privacy Settings' }))
      expect(api.invoke).toHaveBeenCalledWith('permissions:open-settings', 'calendars')
    })
  })

  describe('the sheet', () => {
    const setup = (extra: Record<string, unknown> = {}) => {
      const state = { selected: ['work'] }
      const api = installMockElectronApi({
        ...base,
        'calendar:get-accounts': [createCalendarAccount()],
        'calendar:list-calendars': () => ok(calendars, state.selected),
        'calendar:set-selected-calendars': (_id: string, ids: string[]) => {
          state.selected = ids
        },
        ...extra
      })
      return { api, state }
    }

    it('opens from the row with the title, the account, the hint and a Done button', async () => {
      setup()
      const user = userEvent.setup()
      render(<Settings />)
      await user.click(await screen.findByRole('button', { name: /calendars autodoc uses/i }))

      const dialog = screen.getByRole('dialog', { name: 'Calendars AutoDoc uses' })
      expect(dialog).toHaveAttribute('aria-modal', 'true')
      expect(within(dialog).getAllByText('team@example.com').length).toBeGreaterThan(0)
      expect(
        within(dialog).getByText(
          'AutoDoc shows meetings from these and uses them to name recordings.'
        )
      ).toBeInTheDocument()
      expect(within(dialog).getByRole('button', { name: 'Done' })).toBeInTheDocument()
      expect(await within(dialog).findByRole('checkbox', { name: /Work/ })).toBeChecked()
      // Three calendars: no search field.
      expect(within(dialog).queryByRole('searchbox')).toBeNull()
    })

    it('closes with Esc and returns focus to the row', async () => {
      setup()
      const user = userEvent.setup()
      render(<Settings />)
      const row = await screen.findByRole('button', { name: /calendars autodoc uses/i })
      row.focus()
      await user.keyboard('{Enter}')
      expect(await screen.findByRole('dialog')).toBeInTheDocument()

      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(row).toHaveFocus()
    })

    it('opens with Space too and closes on a backdrop click', async () => {
      setup()
      const user = userEvent.setup()
      render(<Settings />)
      const row = await screen.findByRole('button', { name: /calendars autodoc uses/i })
      row.focus()
      await user.keyboard(' ')
      expect(await screen.findByRole('dialog')).toBeInTheDocument()
      await user.click(screen.getByTestId('sheet-backdrop'))
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('Done saves a toggle at once (no waiting for the debounce) and the row shows the new choice', async () => {
      const { api } = setup()
      const user = userEvent.setup()
      render(<Settings />)
      const row = await screen.findByRole('button', { name: /calendars autodoc uses/i })
      await waitFor(() => expect(row).toHaveTextContent('Work'))
      await user.click(row)
      await user.click(await screen.findByRole('checkbox', { name: /Team holidays/ }))
      expect(api.invoke).not.toHaveBeenCalledWith(
        'calendar:set-selected-calendars',
        expect.anything(),
        expect.anything()
      )

      await user.click(screen.getByRole('button', { name: 'Done' }))

      expect(api.invoke).toHaveBeenCalledWith('calendar:set-selected-calendars', 'acct-google', [
        'work',
        'holidays'
      ])
      expect(screen.queryByRole('dialog')).toBeNull()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: /calendars autodoc uses/i })).toHaveTextContent(
          'Work, Team holidays'
        )
      )
    })

    it('saves after the 600 ms debounce while the sheet stays open', async () => {
      const { api } = setup()
      const user = userEvent.setup()
      render(<Settings />)
      await user.click(await screen.findByRole('button', { name: /calendars autodoc uses/i }))
      const family = await screen.findByRole('checkbox', { name: /Family/ })
      vi.useFakeTimers()
      try {
        fireEvent.click(family)
        await act(async () => {
          vi.advanceTimersByTime(599)
        })
        expect(api.invoke).not.toHaveBeenCalledWith(
          'calendar:set-selected-calendars',
          expect.anything(),
          expect.anything()
        )
        await act(async () => {
          vi.advanceTimersByTime(1)
        })
        expect(api.invoke).toHaveBeenCalledWith('calendar:set-selected-calendars', 'acct-google', [
          'work',
          'family'
        ])
        expect(screen.getByRole('dialog')).toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })

    it('shows the search field above eight calendars', async () => {
      const many = Array.from({ length: 9 }, (_, i) => choice(`c${i}`, `Cal ${i}`))
      setup({ 'calendar:list-calendars': () => ok(many, ['c0']) })
      const user = userEvent.setup()
      render(<Settings />)
      await user.click(await screen.findByRole('button', { name: /calendars autodoc uses/i }))
      expect(await screen.findByRole('searchbox', { name: 'Search calendars' })).toBeVisible()
    })

    it('tells you the last calendar has to stay on', async () => {
      setup()
      const user = userEvent.setup()
      render(<Settings />)
      await user.click(await screen.findByRole('button', { name: /calendars autodoc uses/i }))
      await user.click(await screen.findByRole('checkbox', { name: /Work/ }))
      expect(screen.getByText('One calendar has to stay on')).toBeInTheDocument()
      expect(screen.getByRole('checkbox', { name: /Work/ })).toBeChecked()
    })
  })

  describe('a request from another page', () => {
    it('opens that account’s sheet once the accounts are loaded, and uses the request up', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [
          createCalendarAccount({ id: 'acct-a', email: 'a@gmail.com' }),
          createCalendarAccount({ id: 'acct-b', email: 'b@gmail.com' })
        ],
        'calendar:list-calendars': ok(calendars, ['work'])
      })
      useCalendarSheetRequest.getState().request('acct-b')
      render(<Settings />)

      const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
      expect(within(dialog).getByText('b@gmail.com')).toBeInTheDocument()
      expect(useCalendarSheetRequest.getState().accountId).toBeNull()
    })

    it('drops a request for an account that is gone, without opening anything', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [createCalendarAccount()],
        'calendar:list-calendars': ok(calendars, ['work'])
      })
      useCalendarSheetRequest.getState().request('acct-missing')
      render(<Settings />)

      await screen.findByText('team@example.com')
      await waitFor(() => expect(useCalendarSheetRequest.getState().accountId).toBeNull())
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('returns focus to the account’s row when closed', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [createCalendarAccount()],
        'calendar:list-calendars': ok(calendars, ['work'])
      })
      useCalendarSheetRequest.getState().request('acct-google')
      const user = userEvent.setup()
      render(<Settings />)
      await screen.findByRole('dialog')
      await user.keyboard('{Escape}')
      await waitFor(() =>
        expect(screen.getByRole('button', { name: /calendars autodoc uses/i })).toHaveFocus()
      )
    })
  })

  describe('connecting', () => {
    const cases: [string, string, string, string][] = [
      ['google', 'Add Google Calendar', 'Finish signing in to Google in your browser…', 'Google'],
      [
        'microsoft',
        'Add Microsoft Outlook',
        'Finish signing in to Microsoft in your browser…',
        'Microsoft'
      ],
      [
        'local-outlook',
        'Add Outlook (classic)',
        'Connecting to Outlook (classic)…',
        'Outlook (classic)'
      ],
      ['macos-calendar', 'Add macOS Calendar', 'Waiting for calendar access…', 'macOS']
    ]

    it.each(cases)(
      'replaces the %s Add button by a row with a spinner, its text and Cancel; the others dim',
      async (provider, label, text) => {
        const api = installMockElectronApi({
          ...base,
          'calendar:get-accounts': [],
          'calendar:get-local-sources': { localOutlook: true, macosCalendar: true },
          'calendar:connect': () => new Promise(() => undefined),
          'calendar:cancel-connect': undefined
        })
        const user = userEvent.setup()
        render(<Settings />)
        await user.click(await screen.findByRole('button', { name: label }))

        const row = screen.getByRole('status')
        // Cancel takes over focus from the Add button that just disappeared.
        expect(within(row).getByRole('button', { name: 'Cancel' })).toHaveFocus()
        expect(row).toHaveTextContent(text)
        expect(within(row).getByTestId('spinner')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: label })).toBeNull()
        const addLabels = cases.map(([, l]) => l).filter((l) => l !== label)
        for (const other of addLabels) {
          expect(screen.getByRole('button', { name: other })).toBeDisabled()
        }

        await user.click(within(row).getByRole('button', { name: 'Cancel' }))
        expect(api.invoke).toHaveBeenCalledWith('calendar:cancel-connect')
        expect(screen.getByRole('button', { name: label })).toBeEnabled()
        // And returns to that provider's Add button when the connect ends.
        expect(screen.getByRole('button', { name: label })).toHaveFocus()
        expect(provider).toBeTruthy()
      }
    )

    it('uses the shorter Add labels', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: true, macosCalendar: true }
      })
      render(<Settings />)
      expect(await screen.findByRole('button', { name: 'Add Outlook (classic)' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Add macOS Calendar' })).toBeEnabled()
      expect(screen.queryByText(/local outlook/i)).toBeNull()
    })

    it('returns focus to the Add button when the connect fails', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: false },
        'calendar:connect': () => Promise.reject(new Error('nope'))
      })
      const user = userEvent.setup()
      render(<Settings />)
      await user.click(await screen.findByRole('button', { name: 'Add Google Calendar' }))
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Add Google Calendar' })).toHaveFocus()
      )
    })
  })

  describe('housekeeping', () => {
    const macAccount = () =>
      createCalendarAccount({
        id: 'acct-mac',
        provider: 'macos-calendar',
        email: ''
      })
    const changed = [
      {
        accountId: 'acct-mac',
        provider: 'macos-calendar',
        reason: 'calendars-changed',
        usingSavedCopy: false,
        syncedAt: null
      }
    ]
    const macApi = () =>
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [macAccount()],
        'calendar:get-local-sources': { localOutlook: false, macosCalendar: true },
        'calendar:get-status': changed,
        'calendar:list-calendars': ok(calendars, ['work'])
      })

    it('opens the "calendars changed" sheet once, not on every visit to Settings', async () => {
      macApi()
      const first = render(<Settings />)
      const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
      await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Done' }))
      first.unmount()
      // Leaving Settings clears the shared status list, as the real store does.
      useCalendarStore.setState({ statuses: [] })

      render(<Settings />)
      await screen.findByRole('button', { name: /calendars autodoc uses/i })
      await act(async () => undefined)
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('closes the sheet when its account is disconnected', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': [createCalendarAccount()],
        'calendar:list-calendars': ok(calendars, ['work']),
        'calendar:disconnect': undefined
      })
      render(<Settings />)
      await userEvent
        .setup()
        .click(await screen.findByRole('button', { name: /calendars autodoc uses/i }))
      await screen.findByRole('dialog')
      act(() => useCalendarStore.getState().setAccounts([]))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it('uses a sheet request up even when the account list cannot be read', async () => {
      installMockElectronApi({
        ...base,
        'calendar:get-accounts': () => Promise.reject(new Error('down'))
      })
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      useCalendarSheetRequest.getState().request('acct-google')
      render(<Settings />)
      await waitFor(() => expect(useCalendarSheetRequest.getState().accountId).toBeNull())
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('re-reads only the list of the account whose sheet closed', async () => {
      const api = installMockElectronApi({
        ...base,
        'calendar:get-accounts': [
          createCalendarAccount({ id: 'acct-a', email: 'a@gmail.com' }),
          createCalendarAccount({ id: 'acct-b', email: 'b@gmail.com' })
        ],
        'calendar:list-calendars': ok(calendars, ['work'])
      })
      render(<Settings />)
      const rows = await screen.findAllByRole('button', { name: /calendars autodoc uses/i })
      const reads = (id: string) =>
        api.invoke.mock.calls.filter((c) => c[0] === 'calendar:list-calendars' && c[1] === id)
          .length
      await waitFor(() => expect(reads('acct-b')).toBe(1))
      await userEvent.setup().click(rows[0])
      await userEvent
        .setup()
        .click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Done' }))
      await waitFor(() => expect(reads('acct-a')).toBe(3))
      expect(reads('acct-b')).toBe(1)
    })
  })
})
