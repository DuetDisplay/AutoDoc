import { describe, expect, it, vi } from 'vitest'

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }))

vi.mock('electron', () => ({ ipcMain: { handle } }))
vi.mock('../../services/autodoc-log', () => ({ logAutodocEvent: vi.fn() }))
vi.mock('../../services/local-outlook-calendar', () => ({
  OUTLOOK_PATHS: ['C:\\one\\OUTLOOK.EXE', 'C:\\two\\OUTLOOK.EXE']
}))

import {
  findOutlookExecutable,
  openLocalOutlook,
  registerOpenLocalOutlookIpc,
  type OpenLocalOutlookDeps
} from '../open-local-outlook-ipc'

function fakeChild() {
  return { on: vi.fn(), unref: vi.fn() }
}

function deps(overrides: Partial<OpenLocalOutlookDeps> = {}) {
  const child = fakeChild()
  const spawn = vi.fn(() => child)
  const log = vi.fn()
  return {
    child,
    spawn,
    log,
    deps: {
      platform: 'win32',
      exists: () => true,
      spawn: spawn as unknown as OpenLocalOutlookDeps['spawn'],
      log,
      ...overrides
    } satisfies OpenLocalOutlookDeps
  }
}

describe('findOutlookExecutable', () => {
  it('returns the first path that exists', () => {
    expect(findOutlookExecutable((p) => p.includes('two'))).toBe('C:\\two\\OUTLOOK.EXE')
    expect(findOutlookExecutable(() => true)).toBe('C:\\one\\OUTLOOK.EXE')
  })

  it('returns null when none exists', () => {
    expect(findOutlookExecutable(() => false)).toBeNull()
  })
})

describe('openLocalOutlook', () => {
  it('starts the first existing executable detached, without a shell or arguments', () => {
    const { deps: d, spawn, child } = deps({ exists: (p) => p.includes('two') })
    expect(openLocalOutlook(d)).toEqual({ ok: true })
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledWith('C:\\two\\OUTLOOK.EXE', [], {
      detached: true,
      shell: false,
      stdio: 'ignore'
    })
    expect(child.unref).toHaveBeenCalled()
  })

  it('does nothing when no executable is found', () => {
    const { deps: d, spawn, log } = deps({ exists: () => false })
    expect(openLocalOutlook(d)).toEqual({ ok: false })
    expect(spawn).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('local_outlook_open_skipped', {
      reason: 'executable-not-found'
    })
  })

  it.each(['darwin', 'linux'] as const)('never starts anything on %s', (platform) => {
    const exists = vi.fn(() => true)
    const { deps: d, spawn } = deps({ platform, exists })
    expect(openLocalOutlook(d)).toEqual({ ok: false })
    expect(exists).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reports a spawn that throws as not ok', () => {
    const { deps: d, log } = deps({
      spawn: (() => {
        throw new Error('EACCES C:\\secret\\path')
      }) as unknown as OpenLocalOutlookDeps['spawn']
    })
    expect(openLocalOutlook(d)).toEqual({ ok: false })
    expect(log).toHaveBeenCalledWith('local_outlook_open_failed', { reason: 'spawn-threw' })
  })

  it('logs metadata only, never the path', () => {
    const { deps: d, log } = deps()
    openLocalOutlook(d)
    expect(JSON.stringify(log.mock.calls)).not.toContain('OUTLOOK.EXE')
  })
})

describe('calendar:open-local-outlook', () => {
  it('answers from the scenario under e2e and starts nothing', () => {
    handle.mockClear()
    registerOpenLocalOutlookIpc({ isE2E: true, e2eResult: () => ({ ok: false }) })
    expect(handle).toHaveBeenCalledWith('calendar:open-local-outlook', expect.any(Function))
    expect(handle.mock.calls[0][1]()).toEqual({ ok: false })
  })
})
