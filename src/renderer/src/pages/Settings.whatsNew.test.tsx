import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  const PICKER = '#/settings?section=calendars&picker=google'
  const ready: CalendarChoiceList = {
    status: 'ok',
    calendars: [
      {
        id: 'work',
        title: 'Work',
        color: '#3366aa',
        sourceTitle: 'team@example.com',
        kind: 'primary',
        defaultSelected: true
      }
    ],
    selectedIds: ['work']
  }

  beforeEach(() => {
    resetRendererStores()
    Element.prototype.scrollIntoView = vi.fn()
    window.location.hash = PICKER
  })
  afterEach(() => {
    window.location.hash = '#/'
  })

  const sheet = () => screen.queryByRole('dialog', { name: 'Calendars AutoDoc uses' })
  const section = () => screen.getByRole('group', { name: 'Calendars' })

  it('opens the sheet of a Google account that can choose calendars, and returns focus to its row', async () => {
    const api = installMockElectronApi({
      ...base,
      'calendar:get-accounts': [createCalendarAccount()],
      'calendar:list-calendars': ready,
      'whats-new:get-labels': []
    })
    render(<Settings />)
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-google')
    // The request is used up, so returning to Settings later does not open it again.
    expect(window.location.hash).toBe('#/settings?section=calendars')
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Done' })))
    expect(sheet()).toBeNull()
    expect(screen.getByRole('button', { name: /calendars autodoc uses/i })).toHaveFocus()
  })

  it('opens the first Google account in the list, skipping other providers', async () => {
    installMockElectronApi({
      ...base,
      'calendar:get-accounts': [
        createCalendarAccount({ id: 'acct-ms', provider: 'microsoft', email: 'p@contoso.com' }),
        createCalendarAccount({ id: 'acct-a', email: 'a@gmail.com' }),
        createCalendarAccount({ id: 'acct-b', email: 'b@gmail.com' })
      ],
      'calendar:list-calendars': ready,
      'whats-new:get-labels': []
    })
    render(<Settings />)
    const dialog = await screen.findByRole('dialog', { name: 'Calendars AutoDoc uses' })
    expect(within(dialog).getByText('a@gmail.com')).toBeInTheDocument()
  })

  it('leaves the section focused, with no sheet, when the account still has to reconnect', async () => {
    const api = installMockElectronApi({
      ...base,
      'calendar:get-accounts': [createCalendarAccount()],
      'calendar:list-calendars': { status: 'needs-reconnect' },
      'whats-new:get-labels': []
    })
    render(<Settings />)
    await screen.findByText('team@example.com')
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-google')
    )
    // Nothing starts a reconnect or a sign-in.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sheet()).toBeNull()
    expect(section()).toHaveFocus()
    expect(api.invoke).not.toHaveBeenCalledWith('calendar:connect', expect.anything())
  })

  it('leaves the section focused when the calendar list is unavailable', async () => {
    installMockElectronApi({
      ...base,
      'calendar:get-accounts': [createCalendarAccount()],
      'calendar:list-calendars': { status: 'unavailable' },
      'whats-new:get-labels': []
    })
    render(<Settings />)
    await screen.findByText('team@example.com')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sheet()).toBeNull()
    expect(section()).toHaveFocus()
  })

  it('leaves the section focused when no Google account is connected', async () => {
    installMockElectronApi({
      ...base,
      'calendar:get-accounts': [
        createCalendarAccount({ id: 'acct-ms', provider: 'microsoft', email: 'p@contoso.com' })
      ],
      'calendar:list-calendars': ready,
      'whats-new:get-labels': []
    })
    render(<Settings />)
    await screen.findByText('p@contoso.com')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sheet()).toBeNull()
    expect(section()).toHaveFocus()
  })

  it('does nothing extra for the plain Calendars link (the add actions)', async () => {
    window.location.hash = '#/settings?section=calendars'
    installMockElectronApi({
      ...base,
      'calendar:get-accounts': [createCalendarAccount()],
      'calendar:list-calendars': ready,
      'whats-new:get-labels': []
    })
    render(<Settings />)
    await screen.findByText('team@example.com')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sheet()).toBeNull()
    expect(section()).toHaveFocus()
  })
})
