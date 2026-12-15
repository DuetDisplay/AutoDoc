import { act, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Settings } from './Settings'
import {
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
