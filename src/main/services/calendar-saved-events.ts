import { app } from 'electron'
import * as fsp from 'fs/promises'
import { join } from 'path'
import type { CalendarEvent } from '../../shared/types'
import { logAutodocEvent } from './autodoc-log'
import { EncryptionKeyUnavailableError, decryptJSON, encryptJSON } from './crypto'

/**
 * The last successful read of a calendar that can only be read while another app is open
 * (Local Outlook), kept on disk so events survive a restart. Encrypted like meeting notes:
 * titles and attendees are sensitive. Nothing here ever throws or logs event content; logs hold
 * a fixed reason only.
 */
export interface SavedCalendarEvents {
  events: CalendarEvent[]
  /** When the events were read (epoch ms). */
  syncedAt: number
}

const FORMAT_VERSION = 1
const DIRECTORY_NAME = 'calendar-cache'
const FILE_PREFIX = 'local-outlook-'
const FILE_SUFFIX = '.enc'
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const ACCOUNT_ID_PATTERN = new RegExp(`^${UUID}$`, 'i')
// `local-outlook-<uuid>.enc`, and the temp name encryptJSON gives a write in progress:
// `local-outlook-<uuid>.enc.<12 hex>.enc`.
const FILE_PATTERN = new RegExp(`^${FILE_PREFIX}(${UUID})\\.enc$`, 'i')
const TEMP_FILE_PATTERN = new RegExp(`^${FILE_PREFIX}(${UUID})\\.enc\\.[0-9a-f]{12}\\.enc$`, 'i')

type LogReason = 'key-unavailable' | 'unreadable' | 'read-failed' | 'write-failed' | 'delete-failed'

function logReason(reason: LogReason): void {
  logAutodocEvent({
    area: 'calendar',
    level: 'warn',
    message: 'Saved calendar events problem',
    context: { provider: 'local-outlook', reason }
  })
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code
}

/**
 * A copy that can never be read: not our file format, failed authentication (changed or damaged
 * bytes), or bad JSON. Anything else (a file locked by antivirus, a key store that could not be
 * read, permissions) says nothing about the copy, so the file is kept.
 */
function isUnusableCopyError(error: unknown): boolean {
  if (error instanceof SyntaxError) return true
  const message = error instanceof Error ? error.message : ''
  return (
    message === 'Invalid encrypted JSON payload' || /unable to authenticate data/i.test(message)
  )
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isSavedEvent(value: unknown, accountId: string): value is CalendarEvent {
  if (typeof value !== 'object' || value === null) return false
  const event = value as Partial<CalendarEvent>
  return (
    typeof event.id === 'string' &&
    typeof event.externalId === 'string' &&
    event.accountId === accountId &&
    event.provider === 'local-outlook' &&
    typeof event.title === 'string' &&
    isFiniteNumber(event.startTime) &&
    isFiniteNumber(event.endTime) &&
    Array.isArray(event.attendees)
  )
}

interface Writer {
  running: Promise<void> | null
  pending: SavedCalendarEvents | null
}

export class SavedCalendarEventsStore {
  private writers = new Map<string, Writer>()
  // Accounts whose copy is being removed, or was removed for good (disconnected or replaced:
  // their IDs are never reused). Saves for them are refused so a write cannot bring the file back.
  private removed = new Set<string>()
  private activeWrites = 0
  private keyUnavailableLogged = false

  /**
   * @param getDirectory resolved on every call, never at import time, so the path follows
   *   `userData` after the main process has repathed it.
   */
  constructor(
    private readonly getDirectory: () => string = () =>
      join(app.getPath('userData'), DIRECTORY_NAME)
  ) {}

  private filePath(accountId: string): string {
    return join(this.getDirectory(), `${FILE_PREFIX}${accountId}${FILE_SUFFIX}`)
  }

  /**
   * Saves the events, replacing an earlier copy. Writes for one account never overlap, and only
   * the newest queued copy is written. Never rejects.
   */
  save(accountId: string, events: CalendarEvent[], syncedAt: number): Promise<void> {
    if (!ACCOUNT_ID_PATTERN.test(accountId) || this.removed.has(accountId)) {
      return Promise.resolve()
    }
    let writer = this.writers.get(accountId)
    if (!writer) {
      writer = { running: null, pending: null }
      this.writers.set(accountId, writer)
    }
    writer.pending = { events, syncedAt }
    if (!writer.running) writer.running = this.drain(accountId, writer)
    return writer.running ?? Promise.resolve()
  }

  private async drain(accountId: string, writer: Writer): Promise<void> {
    // Let save() store this promise before any early exit clears it.
    await Promise.resolve()
    try {
      while (writer.pending) {
        const next = writer.pending
        writer.pending = null
        this.activeWrites++
        try {
          await fsp.mkdir(this.getDirectory(), { recursive: true })
          await encryptJSON(
            { version: FORMAT_VERSION, accountId, syncedAt: next.syncedAt, events: next.events },
            this.filePath(accountId)
          )
        } catch (error) {
          if (error instanceof EncryptionKeyUnavailableError) {
            // Every sync would hit this until the key is restored: say so once per run.
            if (!this.keyUnavailableLogged) logReason('key-unavailable')
            this.keyUnavailableLogged = true
          } else {
            logReason('write-failed')
          }
        } finally {
          this.activeWrites--
        }
      }
    } finally {
      // Same turn as the loop's last check, so a save() can never queue behind a finished drain.
      writer.running = null
    }
  }

  /** Reads the saved copy. Resolves null when there is none or it cannot be used. Never rejects. */
  async load(accountId: string): Promise<SavedCalendarEvents | null> {
    if (!ACCOUNT_ID_PATTERN.test(accountId)) return null
    const file = this.filePath(accountId)
    let raw: unknown
    try {
      raw = await decryptJSON<unknown>(file)
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return null
      if (error instanceof EncryptionKeyUnavailableError) {
        // The key may come back (a restored key store), so keep the file.
        logReason('key-unavailable')
        return null
      }
      if (!isUnusableCopyError(error)) {
        // Say nothing about the copy itself (locked file, key store problem): keep it.
        logReason('read-failed')
        return null
      }
      // Bad header, failed authentication, bad JSON: it can never be read, and the next
      // successful read writes a new copy.
      logReason('unreadable')
      await this.deleteFile(file)
      return null
    }

    const saved = raw as Partial<SavedCalendarEvents> & { version?: unknown; accountId?: unknown }
    if (
      typeof raw !== 'object' ||
      raw === null ||
      saved.version !== FORMAT_VERSION ||
      saved.accountId !== accountId ||
      !isFiniteNumber(saved.syncedAt) ||
      !Array.isArray(saved.events) ||
      !saved.events.every((event) => isSavedEvent(event, accountId))
    ) {
      logReason('unreadable')
      await this.deleteFile(file)
      return null
    }
    return { events: saved.events, syncedAt: saved.syncedAt }
  }

  /**
   * Deletes the saved copy. Waits for a write in flight, and refuses saves while it runs.
   * With `permanent` (the account was disconnected or replaced) saves stay refused; without it
   * (the account keeps syncing) the next successful read writes a copy again. Never rejects.
   */
  async remove(accountId: string, options: { permanent?: boolean } = {}): Promise<void> {
    if (!ACCOUNT_ID_PATTERN.test(accountId)) return
    const wasRemoved = this.removed.has(accountId)
    this.removed.add(accountId)
    try {
      const writer = this.writers.get(accountId)
      if (writer) {
        writer.pending = null
        await writer.running
      }
      await this.deleteFile(this.filePath(accountId))
    } finally {
      if (!options.permanent && !wasRemoved) this.removed.delete(accountId)
    }
  }

  /**
   * Deletes saved copies of accounts that are not in `keepAccountIds`, and leftover temp files.
   * Touches only names that match this store's own two file forms. Skipped while a write is in
   * flight, so a write's temp file is never taken away. Never rejects.
   */
  async sweep(keepAccountIds: ReadonlySet<string>): Promise<void> {
    if (this.activeWrites > 0) return
    let names: string[]
    try {
      names = await fsp.readdir(this.getDirectory())
    } catch {
      return
    }
    const keep = new Set([...keepAccountIds].map((id) => id.toLowerCase()))
    for (const name of names) {
      const main = FILE_PATTERN.exec(name)
      const stray = main ? !keep.has(main[1].toLowerCase()) : TEMP_FILE_PATTERN.test(name)
      if (stray) await this.deleteFile(join(this.getDirectory(), name))
    }
  }

  /** Resolves once every queued write has finished. */
  async idle(): Promise<void> {
    await Promise.all([...this.writers.values()].map((writer) => writer.running))
  }

  private async deleteFile(file: string): Promise<void> {
    try {
      await fsp.unlink(file)
    } catch (error) {
      if (!isNodeErrorWithCode(error, 'ENOENT')) logReason('delete-failed')
    }
  }
}
