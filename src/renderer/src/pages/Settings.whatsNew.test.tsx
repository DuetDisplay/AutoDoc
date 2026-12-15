import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HashRouter } from 'react-router-dom'
import { releasesFor } from '../../../shared/whats-new'
import { Settings } from './Settings'
import type { CalendarChoiceList } from '../../../shared/types'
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
  'calendar:get-accounts': [],
  'calendar:get-events': [],
  'calendar:get-status': []
}

const heading = () => screen.getByRole('heading', { name: 'Calendars' })
const pill = () => heading().parentElement!.querySelector('[data-new-pill]')

describe('Settings "New" pill beside Calendars', () => {
  const observers: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = []

  beforeEach(() => {
    resetRendererStores()
    observers.length = 0
    window.location.hash = '#/settings'
    Element.prototype.scrollIntoView = vi.fn()
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
          observers.push(callback)
        }
        observe = vi.fn()
        disconnect = vi.fn()
      }
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    window.location.hash = '#/'
  })

  it('shows no pill when nothing is announced', async () => {
    const api = installMockElectronApi({ ...base, 'whats-new:get-labels': [] })
    render(<Settings />)
    await screen.findByRole('heading', { name: 'Calendars' })
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('whats-new:get-labels'))
    expect(pill()).toBeNull()
    expect(api.invoke).not.toHaveBeenCalledWith('whats-new:mark-label-seen', expect.anything())
  })

  it('shows a text pill, and counts the section as reached once it is on screen', async () => {
    const api = installMockElectronApi({
      ...base,
      'whats-new:get-labels': [{ itemId: '1.3.6-calendar-choice', label: 'settings-calendars' }]
    })
    render(<Settings />)
    await screen.findByRole('heading', { name: 'Calendars' })
    await waitFor(() => expect(pill()).not.toBeNull())
    expect(within(pill() as HTMLElement).getByText('New')).toBeInTheDocument()
    // Quiet in Settings: the same pill, with no shimmer and no twinkle.
    expect(pill()).toHaveClass('new-pill')
    expect(pill()).not.toHaveClass('new-pill--shimmer')
    expect(pill()?.querySelector('.new-sparkle--twinkle')).toBeNull()
    // Not reached yet: the section is below the fold.
    expect(api.invoke).not.toHaveBeenCalledWith('whats-new:mark-label-seen', expect.anything())
    await act(async () => observers.forEach((notify) => notify([{ isIntersecting: false }])))
    expect(api.invoke).not.toHaveBeenCalledWith('whats-new:mark-label-seen', expect.anything())
    await act(async () => observers.forEach((notify) => notify([{ isIntersecting: true }])))
    expect(api.invoke).toHaveBeenCalledWith('whats-new:mark-label-seen', '1.3.6-calendar-choice')
    // It stays for this visit.
    expect(pill()).not.toBeNull()
  })

  it('scrolls to the section when asked for it', async () => {
    window.location.hash = '#/settings?section=calendars'
    installMockElectronApi({
      ...base,
      'whats-new:get-labels': [{ itemId: '1.3.6-calendar-choice', label: 'settings-calendars' }]
    })
    render(<Settings />)
    await screen.findByRole('heading', { name: 'Calendars' })
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    const section = screen.getByRole('group', { name: 'Calendars' })
    expect(section).toHaveFocus()
  })

  it('survives a main process that cannot answer', async () => {
    installMockElectronApi({
      ...base,
      'whats-new:get-labels': () => Promise.reject(new Error('no'))
    })
    render(<Settings />)
    await screen.findByRole('heading', { name: 'Calendars' })
    expect(pill()).toBeNull()
  })
})

describe('the Google calendar picker deep link', () => {
  const PLAIN = '#/settings?section=calendars'
  const PICKER = `${PLAIN}&picker=google`
  const choice = {
    id: 'work',
    title: 'Work',
    color: '#3366aa',
    sourceTitle: 'team@example.com',
    kind: 'primary',
    defaultSelected: true
  } as const
  const ready: CalendarChoiceList = { status: 'ok', calendars: [choice], selectedIds: ['work'] }
  const google = (id: string, email: string) => createCalendarAccount({ id, email })

  /** A reply the test releases by hand, to land at the moment it chooses. */
  function deferred<T>() {
    let resolve: (value: T) => void = () => {}
    const promise = new Promise<T>((done) => (resolve = done))
    return { promise, resolve }
  }

  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))))
  const sheet = () => screen.queryByRole('dialog', { name: 'Calendars AutoDoc uses' })
  const section = () => screen.getByRole('group', { name: 'Calendars' })
  const mock = (extra: Record<string, unknown> = {}) =>
    installMockElectronApi({
      ...base,
      'calendar:get-accounts': [createCalendarAccount()],
      'calendar:list-calendars': ready,
      'whats-new:get-labels': [],
      ...extra
    })
  /** Settings as the app mounts it: inside the router that owns the address bar. */
  const page = () => (
    <HashRouter>
      <Settings />
    </HashRouter>
  )

  beforeEach(async () => {
    resetRendererStores()
    Element.prototype.scrollIntoView = vi.fn()
    window.location.hash = PICKER
    // jsdom delivers hashchange later: let the ones from this and the last test pass before mounting.
    await new Promise((done) => setTimeout(done, 20))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.querySelectorAll('[data-test-outside]').forEach((node) => node.remove())
    window.location.hash = '#/'
  })

  it('opens the sheet of a Google account that can choose, and Done returns focus to its row', async () => {
    const api = mock()
    render(<Settings />)
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-google')
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Done' })))
    expect(sheet()).toBeNull()
    // Not the section the link focused: the row, which the sheet handed focus back to.
    expect(screen.getByRole('button', { name: /calendars autodoc uses/i })).toHaveFocus()
  })

  it('opens a picker asked for while Settings is already showing', async () => {
    window.location.hash = PLAIN
    mock()
    render(page())
    await screen.findByText('team@example.com')
    await settle()
    expect(sheet()).toBeNull()
    await act(async () => void (window.location.hash = PICKER))
    expect(await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })).toBeVisible()
    await waitFor(() => expect(window.location.hash).toBe(PLAIN))
    // Asked for again after closing it: it opens again.
    await act(async () => fireEvent.click(within(sheet()!).getByRole('button', { name: 'Done' })))
    expect(sheet()).toBeNull()
    await act(async () => void (window.location.hash = PICKER))
    expect(await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })).toBeVisible()
    await waitFor(() => expect(window.location.hash).toBe(PLAIN))
  })

  it('takes the request out of the address, and does not reopen on a remount or a plain hashchange', async () => {
    mock()
    const first = render(page())
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    await waitFor(() => expect(window.location.hash).toBe(PLAIN))
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Done' })))
    // Another look at the same address (the section link) is not a request.
    await act(async () => void window.dispatchEvent(new HashChangeEvent('hashchange')))
    await settle()
    expect(sheet()).toBeNull()
    first.unmount()
    render(page())
    await screen.findByText('team@example.com')
    await settle()
    expect(sheet()).toBeNull()
  })

  it('opens the first Google account whose list is ready, trying them in order', async () => {
    mock({
      'calendar:get-accounts': [
        createCalendarAccount({ id: 'acct-ms', provider: 'microsoft', email: 'p@contoso.com' }),
        google('acct-a', 'a@gmail.com'),
        google('acct-b', 'b@gmail.com'),
        google('acct-c', 'c@gmail.com')
      ],
      'calendar:list-calendars': (accountId: string): CalendarChoiceList =>
        accountId === 'acct-a'
          ? { status: 'needs-reconnect' }
          : accountId === 'acct-ms'
            ? ready
            : accountId === 'acct-b'
              ? ready
              : { status: 'ok', calendars: [choice], selectedIds: ['work'] }
    })
    render(<Settings />)
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(within(dialog).getByText('b@gmail.com')).toBeInTheDocument()
  })

  it('opens the first Google account in the list when it is ready', async () => {
    mock({
      'calendar:get-accounts': [google('acct-a', 'a@gmail.com'), google('acct-b', 'b@gmail.com')]
    })
    render(<Settings />)
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(within(dialog).getByText('a@gmail.com')).toBeInTheDocument()
  })

  it.each([
    ['has no calendar list', { status: 'unavailable' }],
    ['does not support choosing', { status: 'unsupported' }],
    ['cannot be asked', () => Promise.reject(new Error('offline'))]
  ])(
    'leaves the section focused, with no sheet and no sign-in, when the account %s',
    async (_n, reply) => {
      const api = mock({ 'calendar:list-calendars': reply })
      render(<Settings />)
      await screen.findByText('team@example.com')
      await waitFor(() =>
        expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-google')
      )
      await settle()
      expect(sheet()).toBeNull()
      expect(section()).toHaveFocus()
      expect(api.invoke).not.toHaveBeenCalledWith('calendar:connect', expect.anything())
    }
  )

  it('opens the picker of an account that only needs to sign in again, offering the sign-in', async () => {
    const api = mock({ 'calendar:list-calendars': { status: 'needs-reconnect' } })
    render(<Settings />)
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(
      await within(dialog).findByText('Choose more of your Google calendars')
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Sign in to Google' })).toBeEnabled()
    expect(api.invoke).not.toHaveBeenCalledWith('calendar:connect', expect.anything())
  })

  it('prefers an account that is ready over an earlier one that needs to sign in again', async () => {
    mock({
      'calendar:get-accounts': [google('acct-a', 'a@gmail.com'), google('acct-b', 'b@gmail.com')],
      'calendar:list-calendars': (accountId: string): CalendarChoiceList =>
        accountId === 'acct-a' ? { status: 'needs-reconnect' } : ready
    })
    render(<Settings />)
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(within(dialog).getByText('b@gmail.com')).toBeInTheDocument()
    expect(within(dialog).queryByText('Choose more of your Google calendars')).toBeNull()
  })

  it('opens the first account that needs to sign in again when none is ready', async () => {
    mock({
      'calendar:get-accounts': [
        google('acct-a', 'a@gmail.com'),
        google('acct-b', 'b@gmail.com'),
        google('acct-c', 'c@gmail.com')
      ],
      'calendar:list-calendars': (accountId: string): CalendarChoiceList =>
        accountId === 'acct-a' ? { status: 'unavailable' } : { status: 'needs-reconnect' }
    })
    render(<Settings />)
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(within(dialog).getByText('b@gmail.com')).toBeInTheDocument()
  })

  it('opens the account that needs to sign in again when an earlier one cannot be asked', async () => {
    mock({
      'calendar:get-accounts': [google('acct-a', 'a@gmail.com'), google('acct-b', 'b@gmail.com')],
      'calendar:list-calendars': (accountId: string) =>
        accountId === 'acct-a'
          ? Promise.reject(new Error('offline'))
          : { status: 'needs-reconnect' }
    })
    render(<Settings />)
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(within(dialog).getByText('b@gmail.com')).toBeInTheDocument()
  })

  it('leaves the section focused when no Google account is connected', async () => {
    mock({
      'calendar:get-accounts': [
        createCalendarAccount({ id: 'acct-ms', provider: 'microsoft', email: 'p@contoso.com' })
      ]
    })
    render(<Settings />)
    await screen.findByText('p@contoso.com')
    await settle()
    expect(sheet()).toBeNull()
    expect(section()).toHaveFocus()
  })

  it('does nothing extra for the plain Calendars link (the add actions)', async () => {
    window.location.hash = PLAIN
    mock()
    render(<Settings />)
    await screen.findByText('team@example.com')
    await settle()
    expect(sheet()).toBeNull()
    expect(section()).toHaveFocus()
  })

  describe('when the calendar list arrives late', () => {
    it('does not replace a sheet that was opened in the meantime', async () => {
      const slow = deferred<CalendarChoiceList>()
      mock({
        'calendar:get-accounts': [google('acct-a', 'a@gmail.com'), google('acct-b', 'b@gmail.com')],
        'calendar:list-calendars': (accountId: string) =>
          accountId === 'acct-a' ? slow.promise : ready
      })
      render(<Settings />)
      await screen.findByText('b@gmail.com')
      // The user (or an Upcoming alert) opens the other account's sheet first.
      const rows = await screen.findAllByRole('button', { name: /calendars autodoc uses/i })
      await act(async () => fireEvent.click(rows[1]))
      const other = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
      expect(within(other).getByText('b@gmail.com')).toBeInTheDocument()
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')
      await act(async () => slow.resolve(ready))
      await settle()
      expect(within(sheet()!).getByText('b@gmail.com')).toBeInTheDocument()
      // Nor did the late reply pull focus to the first account's row behind the open sheet.
      expect(
        focus.mock.contexts.some(
          (element) => (element as HTMLElement).getAttribute('data-calendar-row') === 'acct-a'
        )
      ).toBe(false)
      expect(screen.getAllByRole('dialog')).toHaveLength(1)
    })

    it('does nothing once the page was left', async () => {
      const slow = deferred<CalendarChoiceList>()
      mock({ 'calendar:list-calendars': () => slow.promise })
      const first = render(<Settings />)
      await screen.findByText('team@example.com')
      first.unmount()
      // Back in Settings, with nothing asked for this time.
      window.location.hash = '#/settings'
      render(<Settings />)
      await screen.findByText('team@example.com')
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')
      await act(async () => slow.resolve(ready))
      await settle()
      expect(sheet()).toBeNull()
      expect(focus).not.toHaveBeenCalled()
    })

    it('does nothing once focus has left the Calendars section', async () => {
      const slow = deferred<CalendarChoiceList>()
      mock({ 'calendar:list-calendars': () => slow.promise })
      render(<Settings />)
      await screen.findByText('team@example.com')
      const elsewhere = document.createElement('button')
      elsewhere.setAttribute('data-test-outside', '')
      document.body.appendChild(elsewhere)
      elsewhere.focus()
      await act(async () => slow.resolve(ready))
      await settle()
      expect(sheet()).toBeNull()
      expect(elsewhere).toHaveFocus()
    })

    it('does not open a sign-in offer that arrives after a sheet was opened', async () => {
      const slow = deferred<CalendarChoiceList>()
      mock({
        'calendar:get-accounts': [google('acct-a', 'a@gmail.com'), google('acct-b', 'b@gmail.com')],
        'calendar:list-calendars': (accountId: string) =>
          accountId === 'acct-a' ? slow.promise : ready
      })
      render(<Settings />)
      await screen.findByText('b@gmail.com')
      const rows = await screen.findAllByRole('button', { name: /calendars autodoc uses/i })
      await act(async () => fireEvent.click(rows[1]))
      await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
      await act(async () => slow.resolve({ status: 'needs-reconnect' }))
      await settle()
      expect(within(sheet()!).getByText('b@gmail.com')).toBeInTheDocument()
      expect(screen.getByRole('dialog')).not.toHaveTextContent('Choose more of your Google')
    })

    it('does not open a sign-in offer that arrives after focus left the section', async () => {
      const slow = deferred<CalendarChoiceList>()
      mock({ 'calendar:list-calendars': () => slow.promise })
      render(<Settings />)
      await screen.findByText('team@example.com')
      const elsewhere = document.createElement('button')
      elsewhere.setAttribute('data-test-outside', '')
      document.body.appendChild(elsewhere)
      elsewhere.focus()
      await act(async () => slow.resolve({ status: 'needs-reconnect' }))
      await settle()
      expect(sheet()).toBeNull()
      expect(elsewhere).toHaveFocus()
    })

    it('does nothing while a connect is running', async () => {
      const slow = deferred<CalendarChoiceList>()
      const connect = deferred<unknown>()
      mock({
        'calendar:list-calendars': () => slow.promise,
        'calendar:connect': () => connect.promise
      })
      render(<Settings />)
      await screen.findByText('team@example.com')
      // Starting a connect puts Cancel in the Calendars section, which keeps focus there: only
      // the "a connect is running" check can hold the sheet back.
      await act(async () =>
        fireEvent.click(document.querySelector<HTMLElement>('[data-calendar-add="google"]')!)
      )
      const cancel = await screen.findByRole('button', { name: 'Cancel' })
      expect(section()).toContainElement(cancel)
      expect(cancel).toHaveFocus()
      await act(async () => slow.resolve(ready))
      await settle()
      expect(sheet()).toBeNull()
      expect(cancel).toHaveFocus()
    })

    it('gives up after five seconds', async () => {
      const slow = deferred<CalendarChoiceList>()
      const api = mock({ 'calendar:list-calendars': () => slow.promise })
      render(<Settings />)
      await screen.findByText('team@example.com')
      // The picker has asked (the row's own summary asks too, so two calls) before the clock moves.
      await waitFor(() =>
        expect(
          api.invoke.mock.calls.filter(([channel]) => channel === 'calendar:list-calendars')
        ).toHaveLength(2)
      )
      const start = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(start + 5001)
      await act(async () => slow.resolve(ready))
      await settle()
      expect(sheet()).toBeNull()
      expect(section()).toHaveFocus()
    })

    it('still opens when the reply lands within five seconds', async () => {
      const slow = deferred<CalendarChoiceList>()
      const api = mock({ 'calendar:list-calendars': () => slow.promise })
      render(<Settings />)
      await screen.findByText('team@example.com')
      // The picker has asked (the row's own summary asks too, so two calls) before the clock moves.
      await waitFor(() =>
        expect(
          api.invoke.mock.calls.filter(([channel]) => channel === 'calendar:list-calendars')
        ).toHaveLength(2)
      )
      const start = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(start + 4000)
      await act(async () => slow.resolve(ready))
      expect(await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })).toBeVisible()
    })
  })
})

describe("the What's new link in Settings > About", () => {
  const all = releasesFor('darwin')
  const link = () => screen.getByRole('button', { name: "What's new" })
  const mockAbout = (extra: Record<string, unknown> = {}) =>
    installMockElectronApi({
      ...base,
      'calendar:get-accounts': [],
      'whats-new:get-labels': [],
      'whats-new:get-all': all,
      'whats-new:mark-seen': undefined,
      'whats-new:open-release-notes': true,
      ...extra
    })

  beforeEach(() => {
    resetRendererStores()
    Element.prototype.scrollIntoView = vi.fn()
    window.location.hash = '#/settings'
  })
  afterEach(() => {
    window.location.hash = '#/'
  })

  it('opens every release for the platform, with the changelog link, and counts as reading it', async () => {
    const api = mockAbout()
    render(<Settings />)
    await act(async () => fireEvent.click(link()))
    const sheet = await screen.findByRole('dialog', { name: "What's new in AutoDoc" })
    expect(api.invoke).toHaveBeenCalledWith('whats-new:mark-seen')
    expect(await within(sheet).findByRole('heading', { name: 'AutoDoc 1.3.6' })).toBeVisible()
    expect(within(sheet).getByText('macOS Calendar')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('link', { name: 'Full changelog on GitHub' }))
    // The sheet's link opens the top of the changelog: no version is passed.
    expect(api.invoke).toHaveBeenCalledWith('whats-new:open-release-notes')
    expect(api.invoke).not.toHaveBeenCalledWith('whats-new:open-release-notes', expect.anything())
  })

  it('opens only once the rows are loaded, so focus starts in the content, not the footer', async () => {
    mockAbout()
    render(<Settings />)
    await act(async () => fireEvent.click(link()))
    const sheet = await screen.findByRole('dialog', { name: "What's new in AutoDoc" })
    expect(within(sheet).getByRole('button', { name: 'Choose calendars' })).toBeInTheDocument()
    expect(sheet).toContainElement(document.activeElement as HTMLElement)
    expect(document.activeElement).not.toBe(
      within(sheet).getByRole('link', { name: 'Full changelog on GitHub' })
    )
    expect(document.activeElement).not.toBe(within(sheet).getByRole('button', { name: 'Done' }))
  })

  it('returns focus to the link when closed', async () => {
    mockAbout()
    render(<Settings />)
    link().focus() // a real click focuses the button first
    await act(async () => fireEvent.click(link()))
    const sheet = await screen.findByRole('dialog', { name: "What's new in AutoDoc" })
    await act(async () => fireEvent.click(within(sheet).getByRole('button', { name: 'Done' })))
    expect(screen.queryByRole('dialog', { name: "What's new in AutoDoc" })).toBeNull()
    expect(link()).toHaveFocus()
  })

  it('goes where a row points, closing the sheet first', async () => {
    mockAbout()
    render(<Settings />)
    await act(async () => fireEvent.click(link()))
    const sheet = await screen.findByRole('dialog', { name: "What's new in AutoDoc" })
    await act(async () =>
      fireEvent.click(within(sheet).getByRole('button', { name: 'Open Upcoming' }))
    )
    expect(screen.queryByRole('dialog', { name: "What's new in AutoDoc" })).toBeNull()
    await waitFor(() => expect(window.location.hash).toBe('#/'))
  })

  it('shows the credit in the sheet only where a row has one, and opens it by item id', async () => {
    const api = mockAbout({
      'whats-new:get-all': releasesFor('win32'),
      'whats-new:open-credit': true
    })
    render(<Settings />)
    await act(async () => fireEvent.click(link()))
    const sheet = await screen.findByRole('dialog', { name: "What's new in AutoDoc" })
    expect(within(sheet).getAllByText(/Contributed by/)).toHaveLength(1)
    await act(async () => fireEvent.click(within(sheet).getByRole('link', { name: '@Indigo744' })))
    expect(api.invoke).toHaveBeenCalledWith('whats-new:open-credit', '1.3.6-outlook-classic')
  })

  it('shows no credit in the sheet on macOS', async () => {
    mockAbout()
    render(<Settings />)
    await act(async () => fireEvent.click(link()))
    const sheet = await screen.findByRole('dialog', { name: "What's new in AutoDoc" })
    expect(within(sheet).queryByText(/Contributed by/)).toBeNull()
  })

  it('hides the link when this platform has no releases', async () => {
    const api = mockAbout({ 'whats-new:get-all': [] })
    render(<Settings />)
    await screen.findByRole('heading', { name: 'Calendars' })
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('whats-new:get-all'))
    await waitFor(() => expect(screen.queryByRole('button', { name: "What's new" })).toBeNull())
  })

  it('still opens, with no rows, when the list cannot be read', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockAbout({ 'whats-new:get-all': () => Promise.reject(new Error('nope')) })
    render(<Settings />)
    await act(async () => fireEvent.click(link()))
    expect(await screen.findByRole('dialog', { name: "What's new in AutoDoc" })).toBeInTheDocument()
    log.mockRestore()
  })
})
