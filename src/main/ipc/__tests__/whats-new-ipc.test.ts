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
import { RELEASE_NOTES_URL } from '../../../shared/whats-new'

const trusted = { sender: 'main' }
const untrusted = { sender: 'other' }

describe('What is new IPC', () => {
  const service = {
    getPending: vi.fn(() => ({ releases: [{ version: '1.3.6' }], hasCard: true })),
    getAll: vi.fn(() => [{ version: '1.3.6' }]),
    markSeen: vi.fn(),
    getVisibleLabels: vi.fn(() => [
      { itemId: '1.3.6-calendar-choice', label: 'settings-calendars' }
    ]),
    markLabelSeen: vi.fn()
  }
  const openExternal = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    registerWhatsNewIpc(service as any, (sender) => (sender as unknown) === 'main', openExternal)
  })

  it('answers the main window', () => {
    expect(handlers.get('whats-new:get-pending')!(trusted)).toEqual({
      releases: [{ version: '1.3.6' }],
      hasCard: true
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
      releases: [],
      hasCard: false
    })
    expect(handlers.get('whats-new:get-all')!(untrusted)).toEqual([])
    expect(handlers.get('whats-new:get-labels')!(untrusted)).toEqual([])
    handlers.get('whats-new:mark-seen')!(untrusted)
    handlers.get('whats-new:mark-label-seen')!(untrusted, '1.3.6-calendar-choice')
    expect(await handlers.get('whats-new:open-release-notes')!(untrusted)).toBe(false)
    expect(service.markSeen).not.toHaveBeenCalled()
    expect(service.markLabelSeen).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens only the fixed release-notes address, whatever the renderer sends', async () => {
    expect(
      await handlers.get('whats-new:open-release-notes')!(trusted, 'https://evil.example')
    ).toBe(true)
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(RELEASE_NOTES_URL)
  })

  it('reports a browser that would not open', async () => {
    openExternal.mockRejectedValueOnce(new Error('No browser'))
    expect(await handlers.get('whats-new:open-release-notes')!(trusted)).toBe(false)
  })

  it('opens the page through the system browser by default', async () => {
    handlers.clear()
    registerWhatsNewIpc(service as any, () => true)
    await handlers.get('whats-new:open-release-notes')!(trusted)
    expect(shellOpen).toHaveBeenCalledWith(RELEASE_NOTES_URL)
  })
})
