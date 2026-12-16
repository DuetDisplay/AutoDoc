import { beforeEach, describe, expect, it, vi } from 'vitest'

const { handlers, shellOpen } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
  shellOpen: vi.fn().mockResolvedValue(undefined)
}))
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, fn: (...args: any[]) => unknown) => handlers.set(name, fn) },
  shell: { openExternal: shellOpen }
}))

import { registerWhatsNewIpc } from '../whats-new-ipc'
import { CHANGELOG_URL } from '../../../shared/whats-new'

const trusted = { sender: 'main' }
const untrusted = { sender: 'other' }

describe('What is new IPC', () => {
  const service = {
    getPending: vi.fn(() => ({ releases: [{ version: '1.3.6' }] })),
    getAll: vi.fn(() => [{ version: '1.3.6' }]),
    markSeen: vi.fn(),
    getVisibleLabels: vi.fn(() => [
      { itemId: '1.3.6-calendar-choice', label: 'settings-calendars' }
    ]),
    markLabelSeen: vi.fn(),
    getInstalledVersion: vi.fn(() => '1.3.6-internal.6')
  }
  const openExternal = vi.fn().mockResolvedValue(undefined)
  const readText = vi.fn(
    async () => '## [Unreleased]\n\n## [1.3.6] — 2026-12-20\n\n## [1.3.5] — 2026-12-08\n'
  )

  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    registerWhatsNewIpc(
      service as any,
      (sender) => (sender as unknown) === 'main',
      openExternal,
      readText
    )
  })

  it('answers the main window', () => {
    expect(handlers.get('whats-new:get-pending')!(trusted)).toEqual({
      releases: [{ version: '1.3.6' }]
    })
    expect(handlers.get('whats-new:get-all')!(trusted)).toEqual([{ version: '1.3.6' }])
    expect(handlers.get('whats-new:get-labels')!(trusted)).toEqual([
      { itemId: '1.3.6-calendar-choice', label: 'settings-calendars' }
    ])
    handlers.get('whats-new:mark-seen')!(trusted)
    expect(service.markSeen).toHaveBeenCalledTimes(1)
    handlers.get('whats-new:mark-label-seen')!(trusted, '1.3.6-calendar-choice')
    expect(service.markLabelSeen).toHaveBeenCalledWith('1.3.6-calendar-choice')
  })

  it('tells any other sender that nothing is new, and changes nothing', async () => {
    expect(handlers.get('whats-new:get-pending')!(untrusted)).toEqual({
      releases: []
    })
    expect(handlers.get('whats-new:get-all')!(untrusted)).toEqual([])
    expect(handlers.get('whats-new:get-labels')!(untrusted)).toEqual([])
    handlers.get('whats-new:mark-seen')!(untrusted)
    handlers.get('whats-new:mark-label-seen')!(untrusted, '1.3.6-calendar-choice')
    expect(await handlers.get('whats-new:open-release-notes')!(untrusted)).toBe(false)
    expect(service.markSeen).not.toHaveBeenCalled()
    expect(service.markLabelSeen).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
    expect(readText).not.toHaveBeenCalled()
  })

  const open = (version?: unknown) =>
    handlers.get('whats-new:open-release-notes')!(trusted, version)

  it('opens only the fixed changelog, whatever the renderer sends', async () => {
    expect(await open('https://evil.example')).toBe(true)
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(CHANGELOG_URL)
    expect(readText).not.toHaveBeenCalled()
  })

  it('opens the top of the changelog, without fetching, when no version is given', async () => {
    expect(await open()).toBe(true)
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(CHANGELOG_URL)
    expect(readText).not.toHaveBeenCalled()
  })

  it("anchors to a named version's heading", async () => {
    await open('1.3.5')
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(`${CHANGELOG_URL}#135--2026-12-08`)
  })

  it("anchors to the installed build's version for 'installed', ignoring its build suffix", async () => {
    await open('installed')
    expect(service.getInstalledVersion).toHaveBeenCalled()
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(`${CHANGELOG_URL}#136--2026-12-20`)
  })

  it('opens the top when the changelog cannot be read', async () => {
    readText.mockRejectedValueOnce(new Error('offline'))
    await open('1.3.5')
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(CHANGELOG_URL)
  })

  it('ignores further requests while one is still opening', async () => {
    let release: (text: string) => void = () => {}
    readText.mockImplementationOnce(() => new Promise<string>((done) => (release = done)))
    const first = open('1.3.5')
    expect(await open('1.3.5')).toBe(false)
    release('## [1.3.5] — 2026-12-08\n')
    expect(await first).toBe(true)
    expect(openExternal).toHaveBeenCalledTimes(1)
    // Free again afterwards.
    expect(await open('1.3.5')).toBe(true)
  })

  describe('contributor links', () => {
    const credit = (id?: unknown, from: unknown = trusted) =>
      handlers.get('whats-new:open-credit')!(from, id)

    it("opens only the named item's own credit address", async () => {
      expect(await credit('1.3.6-outlook-classic')).toBe(true)
      expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://github.com/Indigo744')
    })

    it('opens nothing for an unknown id, an item without a credit, or garbage', async () => {
      for (const id of ['nope', '1.3.6-upcoming', 'https://evil.example', '', 7, null, undefined]) {
        expect(await credit(id)).toBe(false)
      }
      expect(openExternal).not.toHaveBeenCalled()
    })

    it('ignores an untrusted sender', async () => {
      expect(await credit('1.3.6-outlook-classic', untrusted)).toBe(false)
      expect(openExternal).not.toHaveBeenCalled()
    })

    it('reports a browser that would not open', async () => {
      openExternal.mockRejectedValueOnce(new Error('No browser'))
      expect(await credit('1.3.6-outlook-classic')).toBe(false)
    })
  })

  it('reports a browser that would not open', async () => {
    openExternal.mockRejectedValueOnce(new Error('No browser'))
    expect(await open('1.3.5')).toBe(false)
  })

  it('opens the page through the system browser by default', async () => {
    handlers.clear()
    registerWhatsNewIpc(service as any, () => true)
    await handlers.get('whats-new:open-release-notes')!(trusted)
    expect(shellOpen).toHaveBeenCalledWith(CHANGELOG_URL)
  })
})
