import { ipcMain } from 'electron'
import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { OUTLOOK_PATHS } from '../services/local-outlook-calendar'
import { logAutodocEvent } from '../services/autodoc-log'

export interface OpenLocalOutlookDeps {
  platform: NodeJS.Platform
  exists: (path: string) => boolean
  spawn: typeof nodeSpawn
  /** Metadata only: a reason code, never a path. */
  log: (message: string, context?: Record<string, unknown>) => void
}

/** The first classic Outlook executable among the known install paths, or null. */
export function findOutlookExecutable(exists: (path: string) => boolean): string | null {
  return OUTLOOK_PATHS.find((candidate) => exists(candidate)) ?? null
}

/**
 * Starts classic Outlook (Windows only): detached, no shell, no arguments, so it opens like a
 * normal launch and outlives AutoDoc. Never throws; `ok` is false when there is nothing to start.
 */
export function openLocalOutlook(deps: OpenLocalOutlookDeps): { ok: boolean } {
  if (deps.platform !== 'win32') return { ok: false }
  const executable = findOutlookExecutable(deps.exists)
  if (!executable) {
    deps.log('local_outlook_open_skipped', { reason: 'executable-not-found' })
    return { ok: false }
  }
  try {
    const child = deps.spawn(executable, [], { detached: true, shell: false, stdio: 'ignore' })
    // A blocked or vanished executable reports through the event, not a throw.
    child.on('error', () => deps.log('local_outlook_open_failed', { reason: 'spawn-error' }))
    child.unref()
    deps.log('local_outlook_open_requested')
    return { ok: true }
  } catch {
    deps.log('local_outlook_open_failed', { reason: 'spawn-threw' })
    return { ok: false }
  }
}

/**
 * `calendar:open-local-outlook`: the renderer asks, main decides what to start (never a path from
 * the renderer). Under e2e nothing is ever launched; the scenario decides the answer.
 */
export function registerOpenLocalOutlookIpc(options: {
  isE2E: boolean
  e2eResult: () => { ok: boolean }
}): void {
  ipcMain.handle('calendar:open-local-outlook', (): { ok: boolean } => {
    if (options.isE2E) return options.e2eResult()
    return openLocalOutlook({
      platform: process.platform,
      exists: existsSync,
      spawn: nodeSpawn,
      log: (message, context) =>
        logAutodocEvent({ area: 'calendar', message, context: context ?? {} })
    })
  })
}
