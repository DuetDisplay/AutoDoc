import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sidebar } from './Sidebar'
import { WHATS_NEW, releasesFor, type WhatsNewRelease } from '../../../shared/whats-new'

vi.mock('../services/analytics', () => ({ trackEvent: vi.fn() }))

const ready = { phase: 'ready', percent: 100 }
let pending: WhatsNewRelease[] = []
let all: WhatsNewRelease[] = []
const invoke = vi.fn()

beforeEach(() => {
  pending = []
  all = releasesFor('darwin')
  window.location.hash = '#/'
  invoke.mockReset()
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'ollama:check-status') return true
    if (channel === 'ollama:get-setup-status') return ready
    if (channel === 'whisper:get-setup-status') return ready
    if (channel === 'support:get-availability') return true
    if (channel === 'whats-new:get-pending')
      return { releases: pending, hasCard: pending.some((release) => release.prompt === 'card') }
    if (channel === 'whats-new:get-all') return all
    if (channel === 'whats-new:open-release-notes') return true
  })
  window.electronAPI = { send: vi.fn(), invoke, on: vi.fn(() => () => {}) } as any
})

afterEach(() => {
  window.location.hash = '#/'
})

async function renderSidebar() {
  await act(async () => {
    render(
      <MemoryRouter>
        <Sidebar />
      </MemoryRouter>
    )
  })
}

const entry = () => screen.getByRole('button', { name: /^What's new/ })

describe("Sidebar What's new entry", () => {
  it('is always there, without a dot when nothing is unseen', async () => {
    await renderSidebar()
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('whats-new:get-pending'))
    expect(entry()).toHaveAccessibleName("What's new")
    expect(entry().querySelector('.bg-sage')).toBeNull()
  })

  it.each([
    ['a release with a card', WHATS_NEW[0]],
    ['a release that only lights the dot', { ...WHATS_NEW[0], prompt: 'dot' as const }]
  ])('shows a dot with a text alternative for %s', async (_name, release) => {
    pending = [release]
    await renderSidebar()
    await waitFor(() => expect(entry()).toHaveAccessibleName("What's new New"))
    const dot = entry().querySelector('.bg-sage')
    expect(dot).toHaveAttribute('aria-hidden', 'true')
    expect(within(entry()).getByText('New')).toHaveClass('sr-only')
  })

  it('opens every release for the platform, and opening it clears the dot', async () => {
    pending = [WHATS_NEW[0]]
    await renderSidebar()
    await waitFor(() => expect(entry()).toHaveAccessibleName("What's new New"))
    await act(async () => fireEvent.click(entry()))
    const sheet = await screen.findByRole('dialog', { name: "What's new in AutoDoc" })
    expect(invoke).toHaveBeenCalledWith('whats-new:mark-seen')
    expect(await within(sheet).findByRole('heading', { name: 'AutoDoc 1.3.6' })).toBeInTheDocument()
    expect(within(sheet).getByText('macOS Calendar')).toBeInTheDocument()
    expect(within(sheet).getByRole('link', { name: 'All release notes' })).toBeInTheDocument()
    await waitFor(() => expect(entry()).toHaveAccessibleName("What's new"))
  })

  it('reopens the same rows later, with no dot', async () => {
    await renderSidebar()
    await act(async () => fireEvent.click(entry()))
    const sheet = await screen.findByRole('dialog')
    expect(await within(sheet).findByText('Choose your calendars')).toBeInTheDocument()
    await act(async () => fireEvent.click(within(sheet).getByRole('button', { name: 'Done' })))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(entry().querySelector('.bg-sage')).toBeNull()
  })

  it('goes where a row points, closing the sheet first', async () => {
    window.location.hash = '#/recordings'
    await renderSidebar()
    await act(async () => fireEvent.click(entry()))
    const sheet = await screen.findByRole('dialog')
    await act(async () =>
      fireEvent.click(await within(sheet).findByRole('button', { name: 'Choose calendars' }))
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(window.location.hash).toBe('#/settings?section=calendars&picker=google')
    )
  })

  it('opens only once the rows are loaded, so focus starts in the content, not the footer', async () => {
    await renderSidebar()
    await act(async () => fireEvent.click(entry()))
    const sheet = await screen.findByRole('dialog')
    // The rows are already there on the first open, and focus is on the first of them.
    const first = within(sheet).getByRole('button', { name: 'Choose calendars' })
    expect(first).toBeInTheDocument()
    expect(sheet).toContainElement(document.activeElement as HTMLElement)
    expect(document.activeElement).not.toBe(
      within(sheet).getByRole('link', { name: 'All release notes' })
    )
    expect(document.activeElement).not.toBe(within(sheet).getByRole('button', { name: 'Done' }))
  })

  it('opens the release notes through the app', async () => {
    await renderSidebar()
    await act(async () => fireEvent.click(entry()))
    const sheet = await screen.findByRole('dialog')
    fireEvent.click(within(sheet).getByRole('link', { name: 'All release notes' }))
    expect(invoke).toHaveBeenCalledWith('whats-new:open-release-notes')
  })

  it('still opens, with no rows, when the list cannot be read', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'whats-new:get-all') throw new Error('nope')
      return base(channel)
    })
    await renderSidebar()
    await act(async () => fireEvent.click(entry()))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    log.mockRestore()
  })
})
