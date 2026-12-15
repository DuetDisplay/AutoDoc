import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AnnouncementQueue } from './AnnouncementQueue'
import { I18nProvider } from '../services/i18n'
import { ThemeProvider } from '../services/theme'
import { WHATS_NEW, releasesFor, type WhatsNewRelease } from '../../../shared/whats-new'

const invoke = vi.fn()
const visibility = vi.fn()
let platform: 'darwin' | 'win32' = 'darwin'
let pending: WhatsNewRelease[] = []
let legacyPending = false
let seen = false

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  platform = 'darwin'
  legacyPending = false
  seen = false
  pending = releasesFor(platform)
  window.location.hash = '#/'
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'whats-new:get-pending') return { releases: pending }
    if (channel === 'whats-new:mark-seen') seen = true
    if (channel === 'whats-new:open-release-notes') return true
    if (channel === 'prefs:get-meeting-language-announcement-pending') return false
    if (channel === 'prefs:get-ui-appearance-announcement-pending') return legacyPending
    if (channel === 'prefs:dismiss-ui-appearance-announcement') legacyPending = false
    if (channel === 'prefs:get-ui-language') return 'en'
    if (channel === 'prefs:get-appearance') return 'light'
    if (channel === 'app:get-runtime-info') return { platform }
  })
  window.electronAPI = { invoke, on: vi.fn(() => () => {}), send: vi.fn() } as any
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})

afterEach(() => {
  window.location.hash = '#/'
})

function Queue({ suppressed = false }: { suppressed?: boolean }) {
  return (
    <MemoryRouter>
      <ThemeProvider>
        <I18nProvider>
          <AnnouncementQueue suppressed={suppressed} onVisibilityChange={visibility} />
        </I18nProvider>
      </ThemeProvider>
    </MemoryRouter>
  )
}

const cardOf = async () => await screen.findByRole('dialog', { name: 'New in AutoDoc 1.3.6' })

it('opens once for an unseen release, with the rows for this platform and no greeting', async () => {
  render(<Queue />)
  const card = await cardOf()
  expect(card).toHaveAttribute('data-announcement', 'whats-new')
  expect(within(card).getByText('New', { selector: '[data-new-pill]' })).toBeInTheDocument()
  const titles = within(card)
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent)
  expect(titles).toEqual([
    'Choose your calendars',
    'macOS Calendar',
    'Which meeting is this?',
    'A clearer Upcoming'
  ])
  expect(within(card).queryByText('Outlook (classic)')).not.toBeInTheDocument()
  expect(card).toHaveTextContent('Pick which of your Google calendars AutoDoc reads')
  // A single release needs no version heading above its rows.
  expect(within(card).queryByText('AutoDoc 1.3.6')).not.toBeInTheDocument()
  expect(within(card).queryByText('Hello')).not.toBeInTheDocument()
  expect(within(card).queryByRole('button', { name: 'Later' })).not.toBeInTheDocument()
  expect(within(card).getByRole('button', { name: 'Choose calendars' })).toBeInTheDocument()
  expect(within(card).getByRole('button', { name: 'Add macOS Calendar' })).toBeInTheDocument()
  expect(within(card).getByRole('button', { name: 'Open Upcoming' })).toBeInTheDocument()
  expect(within(card).getAllByRole('button')).toHaveLength(4)
  expect(card).toHaveAccessibleDescription(/Choose your calendars/)
  expect(document.activeElement).toBe(within(card).getByRole('button', { name: 'Got it' }))
  expect(visibility).toHaveBeenLastCalledWith(true)
})

it('credits a contributor only on the row that has one, and opens their page by item id', async () => {
  platform = 'win32'
  pending = releasesFor(platform)
  render(<Queue />)
  const card = await cardOf()
  expect(within(card).getAllByText(/Contributed by/)).toHaveLength(1)
  const link = within(card).getByRole('link', { name: '@Indigo744' })
  expect(link.closest('p')).toHaveTextContent('Contributed by @Indigo744')
  expect(fireEvent.click(link)).toBe(false)
  expect(invoke).toHaveBeenCalledWith('whats-new:open-credit', '1.3.6-outlook-classic')
})

it('shows no credit on macOS', async () => {
  render(<Queue />)
  const card = await cardOf()
  expect(within(card).queryByText(/Contributed by/)).not.toBeInTheDocument()
})

it('shows the Windows rows on Windows', async () => {
  platform = 'win32'
  pending = releasesFor(platform)
  render(<Queue />)
  const card = await cardOf()
  expect(within(card).getByText('Outlook (classic)')).toBeInTheDocument()
  expect(within(card).getByRole('button', { name: 'Add Outlook (classic)' })).toBeInTheDocument()
  expect(within(card).queryByText('macOS Calendar')).not.toBeInTheDocument()
})

it('Got it records the release as seen, then closes', async () => {
  render(<Queue />)
  const card = await cardOf()
  invoke.mockClear()
  await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Got it' })))
  expect(invoke).toHaveBeenCalledWith('whats-new:mark-seen')
  expect(seen).toBe(true)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(window.location.hash).toBe('#/')
  expect(visibility).toHaveBeenLastCalledWith(false)
})

it('does not close before the choice is saved', async () => {
  render(<Queue />)
  const card = await cardOf()
  let finish: () => void = () => {}
  invoke.mockImplementation(
    (channel: string) =>
      new Promise<void>((resolve) => {
        if (channel === 'whats-new:mark-seen') finish = resolve
        else resolve()
      })
  )
  fireEvent.click(within(card).getByRole('button', { name: 'Got it' }))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(within(card).getByRole('button', { name: 'Got it' })).toBeDisabled()
  await act(async () => finish())
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

it('Escape counts as seen', async () => {
  render(<Queue />)
  const card = await cardOf()
  await act(async () => fireEvent(card, new Event('cancel', { cancelable: true })))
  expect(seen).toBe(true)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

it('closes anyway, and logs, when the choice cannot be saved', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  render(<Queue />)
  const card = await cardOf()
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'whats-new:mark-seen') throw new Error('disk full')
  })
  await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Got it' })))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(log).toHaveBeenCalled()
  log.mockRestore()
})

it.each([
  ['Choose calendars', '#/settings?section=calendars&picker=google'],
  ['Add macOS Calendar', '#/settings?section=calendars'],
  ['Open Upcoming', '#/']
])('the "%s" button records it as seen, closes, then goes to %s', async (name, hash) => {
  window.location.hash = '#/recordings'
  render(<Queue />)
  const card = await cardOf()
  await act(async () => fireEvent.click(within(card).getByRole('button', { name })))
  expect(seen).toBe(true)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  // The move waits a tick, so the closing dialog does not take focus back from the destination.
  await waitFor(() => expect(window.location.hash).toBe(hash))
})

it('the changelog link opens the installed version through the app, not the window', async () => {
  render(<Queue />)
  const card = await cardOf()
  const link = within(card).getByRole('link', { name: 'Full changelog on GitHub' })
  expect(link).toHaveAttribute(
    'href',
    'https://github.com/DuetDisplay/AutoDoc/blob/main/CHANGELOG.md'
  )
  expect(link.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  const notPrevented = fireEvent.click(link)
  expect(notPrevented).toBe(false)
  expect(invoke).toHaveBeenCalledWith('whats-new:open-release-notes', 'installed')
  // Reading the notes is not the same as having seen the card.
  expect(seen).toBe(false)
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

it('puts several unseen releases in one card, newest first, each under its version', async () => {
  const older = { ...WHATS_NEW[0], version: '1.3.0', items: [WHATS_NEW[0].items[3]] }
  const newer = { ...WHATS_NEW[0], version: '1.4.0', items: [WHATS_NEW[0].items[4]] }
  pending = [newer, WHATS_NEW[0], older]
  render(<Queue />)
  const card = await screen.findByRole('dialog', { name: "What's new in AutoDoc" })
  const releases = card.querySelectorAll('[data-whats-new-release]')
  expect(
    Array.from(releases).map((release) => release.getAttribute('data-whats-new-release'))
  ).toEqual(['1.4.0', '1.3.6', '1.3.0'])
  expect(within(card).getByRole('heading', { name: 'AutoDoc 1.4.0' })).toBeInTheDocument()
  expect(within(card).getByRole('heading', { name: 'AutoDoc 1.3.0' })).toBeInTheDocument()
})

it('does not open when nothing is unseen', async () => {
  pending = []
  render(<Queue />)
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('whats-new:get-pending'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('waits while a recording or meeting suppresses announcements', async () => {
  const view = render(<Queue suppressed />)
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('whats-new:get-pending'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(visibility).not.toHaveBeenCalledWith(true)
  view.rerender(<Queue />)
  expect(await cardOf()).toBeInTheDocument()
})

it('waits while another dialog is open, then opens', async () => {
  const other = document.createElement('div')
  other.setAttribute('role', 'dialog')
  document.body.append(other)
  render(<Queue />)
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('whats-new:get-pending'))
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('prefs:get-ui-appearance-announcement-pending')
  )
  expect(screen.queryByRole('dialog', { name: /AutoDoc/ })).not.toBeInTheDocument()
  await act(async () => other.remove())
  expect(await cardOf()).toBeInTheDocument()
})

it('never shares the screen with the languages and appearance card, and follows it in the same launch', async () => {
  legacyPending = true
  render(<Queue />)
  const legacy = await screen.findByRole('dialog', { name: 'New' })
  expect(legacy).toHaveAttribute('data-announcement', 'ui-appearance')
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('whats-new:get-pending'))
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  expect(screen.queryByRole('dialog', { name: /New in AutoDoc/ })).not.toBeInTheDocument()
  // Answering the other card lets this one open without a restart.
  await act(async () => fireEvent.click(within(legacy).getByRole('button', { name: 'Done' })))
  expect(await cardOf()).toBeInTheDocument()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
})

it('also follows the other card when it is only postponed', async () => {
  legacyPending = true
  render(<Queue />)
  const legacy = await screen.findByRole('dialog', { name: 'New' })
  await act(async () => fireEvent.click(within(legacy).getByRole('button', { name: 'Later' })))
  expect(await cardOf()).toBeInTheDocument()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
})

it('titles the card in the app sans heading style, not the serif face', async () => {
  render(<Queue />)
  const title = within(await cardOf()).getByRole('heading', { name: 'New in AutoDoc 1.3.6' })
  expect(title).not.toHaveClass('font-serif')
  expect(title).toHaveClass('font-bold', 'tracking-[-0.03em]')
})

it('plays the pill shimmer and sparkle twinkle once when the card opens', async () => {
  render(<Queue />)
  const pill = within(await cardOf()).getByText('New', { selector: '[data-new-pill]' })
  expect(pill).toHaveClass('new-pill', 'new-pill--shimmer')
  expect(pill.querySelector('svg')).toHaveClass('new-sparkle--twinkle')
})

it('renders the pill without any animation class when the user prefers reduced motion', async () => {
  const original = window.matchMedia
  window.matchMedia = ((query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })) as unknown as typeof window.matchMedia
  try {
    render(<Queue />)
    const pill = within(await cardOf()).getByText('New', { selector: '[data-new-pill]' })
    expect(pill).toHaveClass('new-pill')
    expect(pill).not.toHaveClass('new-pill--shimmer')
    expect(pill.querySelector('.new-sparkle--twinkle')).toBeNull()
  } finally {
    window.matchMedia = original
  }
})

it('a double-click on either link opens one page, not two', async () => {
  platform = 'win32'
  pending = releasesFor(platform)
  render(<Queue />)
  const card = await cardOf()
  for (const [name, channel] of [
    ['Full changelog on GitHub', 'whats-new:open-release-notes'],
    ['@Indigo744', 'whats-new:open-credit']
  ]) {
    const link = within(card).getByRole('link', { name })
    fireEvent.click(link, { detail: 1 })
    // The browser's second click of the pair: it is still kept off the window.
    expect(fireEvent.click(link, { detail: 2 })).toBe(false)
    expect(invoke.mock.calls.filter(([c]) => c === channel)).toHaveLength(1)
  }
})
