import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fsp from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
// Static import: the manager's module graph loads at collection time, not inside a 5 s test.
import { CalendarManager } from '../calendar-manager'
import { SavedCalendarEventsStore } from '../calendar-saved-events'
import { encryptJSON } from '../crypto'
import type { CalendarEvent } from '../../../shared/types'

const state = vi.hoisted(() => ({
  userData: '',
  keyUnavailable: false,
  readError: null as Error | null,
  writeKeyUnavailable: false
}))
const { logAutodocEvent } = vi.hoisted(() => ({ logAutodocEvent: vi.fn() }))

vi.mock('../windows-key-protection', () => ({
  protectWindowsRecordingKey: (key: Buffer) => Buffer.concat([Buffer.from('test-dpapi:'), key]),
  unprotectWindowsRecordingKey: (value: Buffer) => value.subarray(11)
}))

vi.mock('electron-store', () => ({
  default: class {
    get(_key: string, fallback?: unknown) {
      return fallback
    }
    set(): void {
      // Accounts are never saved in these tests.
    }
  }
}))
vi.mock('../token-store', () => ({
  migrateLegacyTokens: () => null,
  hasTokensForAccount: () => true,
  loadTokensForAccount: () => null
}))
vi.mock('../sentry-reporter', () => ({ captureMessage: vi.fn() }))

vi.mock('electron', () => ({
  shell: {},
  app: {
    isPackaged: true,
    getPath: vi.fn((name: string) => {
      if (name === 'appData' || name === 'userData') return state.userData
      throw new Error(`unexpected app.getPath(${name})`)
    })
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((s: string) => Buffer.from(`enc:${s}`)),
    decryptString: vi.fn((b: Buffer) => b.toString().replace('enc:', ''))
  }
}))

vi.mock('../autodoc-log', () => ({ logAutodocEvent, logAutodocFailure: vi.fn() }))

// Real encryption, except that the key can be made unavailable for one test.
vi.mock('../crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../crypto')>()
  return {
    ...actual,
    decryptJSON: (file: string) =>
      state.keyUnavailable
        ? Promise.reject(new actual.EncryptionKeyUnavailableError())
        : state.readError
          ? Promise.reject(state.readError)
          : actual.decryptJSON(file),
    encryptJSON: (...args: Parameters<typeof actual.encryptJSON>) =>
      state.writeKeyUnavailable
        ? Promise.reject(new actual.EncryptionKeyUnavailableError())
        : actual.encryptJSON(...args)
  }
})

const NOW = Date.parse('2026-12-08T12:00:00Z')
const ACCOUNT = '11111111-2222-4333-8444-555555555555'
const OTHER = '99999999-2222-4333-8444-555555555555'
const SECRETS = ['Quarterly layoffs plan', 'ceo@secret-corp.example', 'Dana Whitfield']

function event(id: string, accountId = ACCOUNT): CalendarEvent {
  return {
    id: `local-outlook_${id}`,
    externalId: id,
    accountId,
    provider: 'local-outlook',
    recurringEventId: null,
    title: SECRETS[0],
    startTime: NOW + 3_600_000,
    endTime: NOW + 7_200_000,
    attendees: [SECRETS[1], SECRETS[2]],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: NOW
  }
}

describe('SavedCalendarEventsStore', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  let root: string
  let dir: string
  let store: SavedCalendarEventsStore

  beforeAll(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-saved-events-'))
    state.userData = root
  })

  afterAll(async () => {
    // Retry: on Windows a just-written file can still be locked when the folder is removed.
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    state.keyUnavailable = false
    state.readError = null
    state.writeKeyUnavailable = false
    dir = await fsp.mkdtemp(path.join(root, 'cache-'))
    store = new SavedCalendarEventsStore(() => dir)
  })

  afterEach(() => {
    if (realPlatform) Object.defineProperty(process, 'platform', realPlatform)
  })

  const fileFor = (id: string): string => path.join(dir, `local-outlook-${id}.enc`)
  const exists = (file: string): Promise<boolean> =>
    fsp.access(file).then(
      () => true,
      () => false
    )

  describe.each(['win32', 'darwin'] as const)('on %s', (platform) => {
    it('saves encrypted and loads the same events and read time', async () => {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })

      await store.save(ACCOUNT, [event('a'), event('b')], NOW)
      const loaded = await store.load(ACCOUNT)

      expect(loaded?.syncedAt).toBe(NOW)
      expect(loaded?.events.map((e) => e.externalId)).toEqual(['a', 'b'])
      expect(loaded?.events[0].title).toBe(SECRETS[0])
    })
  })

  it('holds no plaintext titles, attendees or addresses, and logs none', async () => {
    await store.save(ACCOUNT, [event('a')], NOW)
    const bytes = await fsp.readFile(fileFor(ACCOUNT))

    expect(bytes.subarray(0, 4).toString('ascii')).toBe('ADOC')
    for (const secret of SECRETS) expect(bytes.includes(Buffer.from(secret))).toBe(false)

    await fsp.writeFile(fileFor(ACCOUNT), 'garbage that is not encrypted')
    await store.load(ACCOUNT)
    const logged = JSON.stringify(logAutodocEvent.mock.calls)
    for (const secret of SECRETS) expect(logged).not.toContain(secret)
    expect(logged).not.toContain(ACCOUNT)
  })

  it('keeps only the newest of queued saves and finishes them one at a time', async () => {
    const first = store.save(ACCOUNT, [event('first')], NOW)
    const second = store.save(ACCOUNT, [event('second')], NOW + 1)
    store.save(ACCOUNT, [event('third')], NOW + 2)
    await Promise.all([first, second, store.idle()])

    const loaded = await store.load(ACCOUNT)
    expect(loaded?.events.map((e) => e.externalId)).toEqual(['third'])
    expect(loaded?.syncedAt).toBe(NOW + 2)
    // No temp file left behind.
    expect(await fsp.readdir(dir)).toEqual([`local-outlook-${ACCOUNT}.enc`])
  })

  it('refuses an account ID that is not a UUID, so it can never shape a path', async () => {
    await store.save('../escape', [event('a')], NOW)
    await store.save('not-a-uuid', [event('a')], NOW)

    expect(await fsp.readdir(dir)).toEqual([])
    expect(await store.load('../escape')).toBeNull()
  })

  it('loads nothing, without logging a problem, when there is no saved copy', async () => {
    expect(await store.load(ACCOUNT)).toBeNull()
    expect(logAutodocEvent).not.toHaveBeenCalled()
  })

  describe('remove', () => {
    it('deletes the file', async () => {
      await store.save(ACCOUNT, [event('a')], NOW)
      await store.remove(ACCOUNT)
      expect(await exists(fileFor(ACCOUNT))).toBe(false)
      expect(await store.load(ACCOUNT)).toBeNull()
    })

    it('keeps refusing saves after a permanent removal, but not after a plain one', async () => {
      await store.remove(OTHER)
      await store.save(OTHER, [event('b', OTHER)], NOW)
      expect(await exists(fileFor(OTHER))).toBe(true)

      await store.remove(OTHER, { permanent: true })
      await store.save(OTHER, [event('c', OTHER)], NOW + 1)
      expect(await exists(fileFor(OTHER))).toBe(false)
    })

    it('is not undone by a save queued before it or made after it', async () => {
      const queued = store.save(ACCOUNT, [event('a')], NOW)
      await store.remove(ACCOUNT, { permanent: true })
      await queued
      await store.save(ACCOUNT, [event('b')], NOW + 1)
      await store.idle()

      expect(await exists(fileFor(ACCOUNT))).toBe(false)
      expect(await fsp.readdir(dir)).toEqual([])
    })

    it('waits for a write in flight, then deletes what it wrote', async () => {
      await store.save(ACCOUNT, [event('old')], NOW)
      const writing = store.save(ACCOUNT, [event('new')], NOW + 1)
      await new Promise((resolve) => setImmediate(resolve)) // let the write start
      await store.remove(ACCOUNT, { permanent: true })
      await writing

      expect(await fsp.readdir(dir)).toEqual([])
    })
  })

  describe('a copy that cannot be used', () => {
    it.each([
      ['plain bytes', async () => fsp.writeFile(fileFor(ACCOUNT), 'not encrypted at all')],
      ['an empty file', async () => fsp.writeFile(fileFor(ACCOUNT), '')],
      [
        'a truncated file',
        async () => {
          const bytes = await fsp.readFile(fileFor(ACCOUNT))
          await fsp.writeFile(fileFor(ACCOUNT), bytes.subarray(0, 40))
        }
      ],
      [
        'a tampered file',
        async () => {
          const bytes = await fsp.readFile(fileFor(ACCOUNT))
          bytes[bytes.length - 1] ^= 0xff
          await fsp.writeFile(fileFor(ACCOUNT), bytes)
        }
      ],
      [
        'another account’s file under this name',
        async () => {
          await store.save(OTHER, [event('x', OTHER)], NOW)
          await fsp.copyFile(fileFor(OTHER), fileFor(ACCOUNT))
        }
      ]
    ])('treats %s as no copy, deletes it, and logs a reason only', async (_name, corrupt) => {
      await store.save(ACCOUNT, [event('a')], NOW)
      await corrupt()

      await expect(store.load(ACCOUNT)).resolves.toBeNull()

      expect(await exists(fileFor(ACCOUNT))).toBe(false)
      expect(logAutodocEvent).toHaveBeenCalledTimes(1)
      expect(logAutodocEvent.mock.calls[0][0].context).toEqual({
        provider: 'local-outlook',
        reason: 'unreadable'
      })
    })

    it.each([
      ['a newer format version', { version: 2, accountId: ACCOUNT, syncedAt: NOW, events: [] }],
      ['another account ID inside', { version: 1, accountId: OTHER, syncedAt: NOW, events: [] }],
      ['no read time', { version: 1, accountId: ACCOUNT, events: [] }],
      ['events that are not a list', { version: 1, accountId: ACCOUNT, syncedAt: NOW, events: {} }],
      [
        'an event with the wrong shape',
        { version: 1, accountId: ACCOUNT, syncedAt: NOW, events: [{ title: 'x' }] }
      ],
      [
        'an event of another provider',
        {
          version: 1,
          accountId: ACCOUNT,
          syncedAt: NOW,
          events: [{ ...event('a'), provider: 'google' }]
        }
      ]
    ])(
      'treats a valid encrypted file with %s as no copy and deletes it',
      async (_name, payload) => {
        await encryptJSON(payload, fileFor(ACCOUNT))

        await expect(store.load(ACCOUNT)).resolves.toBeNull()

        expect(await exists(fileFor(ACCOUNT))).toBe(false)
      }
    )

    it('keeps the file when the encryption key is unavailable', async () => {
      await store.save(ACCOUNT, [event('a')], NOW)
      state.keyUnavailable = true

      await expect(store.load(ACCOUNT)).resolves.toBeNull()

      expect(await exists(fileFor(ACCOUNT))).toBe(true)
      expect(logAutodocEvent.mock.calls[0][0].context.reason).toBe('key-unavailable')
      state.keyUnavailable = false
      expect((await store.load(ACCOUNT))?.events).toHaveLength(1)
    })
  })

  describe('a read that fails for a reason that says nothing about the copy', () => {
    it.each([
      ['a locked file (EBUSY)', Object.assign(new Error('busy'), { code: 'EBUSY' })],
      ['a permission error (EPERM)', Object.assign(new Error('denied'), { code: 'EPERM' })],
      ['an access error (EACCES)', Object.assign(new Error('denied'), { code: 'EACCES' })],
      ['a key store problem', new Error('Could not write the encryption key store')]
    ])('keeps the file after %s, and logs a reason only', async (_name, failure) => {
      await store.save(ACCOUNT, [event('a')], NOW)
      state.readError = failure

      await expect(store.load(ACCOUNT)).resolves.toBeNull()

      expect(await exists(fileFor(ACCOUNT))).toBe(true)
      expect(logAutodocEvent.mock.calls).toHaveLength(1)
      expect(logAutodocEvent.mock.calls[0][0].context).toEqual({
        provider: 'local-outlook',
        reason: 'read-failed'
      })
      state.readError = null
      expect((await store.load(ACCOUNT))?.events).toHaveLength(1)
    })

    it('still deletes a copy whose JSON is broken', async () => {
      await store.save(ACCOUNT, [event('a')], NOW)
      state.readError = new SyntaxError('Unexpected token')

      await expect(store.load(ACCOUNT)).resolves.toBeNull()

      expect(await exists(fileFor(ACCOUNT))).toBe(false)
    })
  })

  describe('a write while the key is unavailable', () => {
    it('logs once per run, not on every sync, and never throws', async () => {
      state.writeKeyUnavailable = true

      await store.save(ACCOUNT, [event('a')], NOW)
      await store.save(ACCOUNT, [event('b')], NOW + 1)
      await store.save(ACCOUNT, [event('c')], NOW + 2)

      expect(logAutodocEvent).toHaveBeenCalledTimes(1)
      expect(logAutodocEvent.mock.calls[0][0].context.reason).toBe('key-unavailable')
      state.writeKeyUnavailable = false
      await store.save(ACCOUNT, [event('d')], NOW + 3)
      expect((await store.load(ACCOUNT))?.events[0].externalId).toBe('d')
    })
  })

  describe('with the manager', () => {
    it('writes the copy again after a non-transient failure removed it', async () => {
      const manager = new CalendarManager({ savedEvents: store })
      const fetchUpcoming = vi.fn()
      const internals = manager as unknown as {
        providers: Map<string, unknown>
        accounts: unknown[]
      }
      internals.providers.set('local-outlook', {
        providerType: 'local-outlook',
        persistsLastGood: true,
        disconnect: vi.fn(),
        fetchUpcomingEvents: fetchUpcoming,
        fetchRecentEvents: vi.fn()
      })
      internals.accounts = [
        { id: ACCOUNT, provider: 'local-outlook', email: 'u@example.test', connectedAt: 1 }
      ]
      vi.spyOn(console, 'error').mockImplementation(() => undefined)

      fetchUpcoming.mockResolvedValueOnce([event('first')])
      await manager.fetchAllUpcomingEvents()
      await store.idle()
      expect(await exists(fileFor(ACCOUNT))).toBe(true)

      // A failure that is not temporary forgets the copy, and the file with it...
      fetchUpcoming.mockRejectedValueOnce(new TypeError('Cannot read properties of null'))
      await manager.fetchAllUpcomingEvents()
      expect(await exists(fileFor(ACCOUNT))).toBe(false)

      // ...but the account keeps syncing, so the next good read saves again.
      fetchUpcoming.mockResolvedValueOnce([event('second')])
      await manager.fetchAllUpcomingEvents()
      await store.idle()

      expect((await store.load(ACCOUNT))?.events.map((e) => e.externalId)).toEqual(['second'])
    })
  })

  describe('a write that fails', () => {
    it('does not throw, and logs a reason only', async () => {
      // A file where the directory should be makes the write impossible on every platform.
      const blocker = path.join(root, 'blocked')
      await fsp.writeFile(blocker, 'x')
      const blocked = new SavedCalendarEventsStore(() => path.join(blocker, 'cache'))

      await expect(blocked.save(ACCOUNT, [event('a')], NOW)).resolves.toBeUndefined()

      expect(logAutodocEvent.mock.calls[0][0].context).toEqual({
        provider: 'local-outlook',
        reason: 'write-failed'
      })
    })
  })

  describe('sweep', () => {
    it('deletes saved copies of unknown accounts and stray temp files, and nothing else', async () => {
      await store.save(ACCOUNT, [event('keep')], NOW)
      await store.save(OTHER, [event('gone', OTHER)], NOW)
      const strayTemp = `local-outlook-${ACCOUNT}.enc.0123456789ab.enc`
      const strayOtherTemp = `local-outlook-${OTHER}.enc.abcdef012345.enc`
      const unrelated = [
        'notes.txt',
        `other-${ACCOUNT}.enc`,
        `local-outlook-${OTHER}.enc.bak`,
        `local-outlook-${OTHER}.enc.xyz.enc`,
        'local-outlook-not-a-uuid.enc',
        `xlocal-outlook-${OTHER}.enc`,
        `local-outlook-${OTHER}.enc.0123456789ab.enc.old`
      ]
      for (const name of [strayTemp, strayOtherTemp, ...unrelated]) {
        await fsp.writeFile(path.join(dir, name), 'x')
      }
      await fsp.mkdir(path.join(dir, `local-outlook-${OTHER}-dir.enc`))

      await store.sweep(new Set([ACCOUNT]))

      const left = (await fsp.readdir(dir)).sort()
      expect(left).toEqual(
        [`local-outlook-${ACCOUNT}.enc`, `local-outlook-${OTHER}-dir.enc`, ...unrelated].sort()
      )
    })

    it('recognises the temp file name that encryptJSON really uses', async () => {
      let tempName = ''
      await encryptJSON({}, fileFor(ACCOUNT), async () => {
        tempName =
          (await fsp.readdir(dir)).find((name) => name !== `local-outlook-${ACCOUNT}.enc`) ?? ''
        throw new Error('stop before the rename')
      }).catch(() => undefined)
      expect(tempName).not.toBe('')
      await fsp.writeFile(path.join(dir, tempName), 'x')

      await store.sweep(new Set([ACCOUNT]))

      expect(await fsp.readdir(dir)).toEqual([])
    })

    it('matches account IDs without regard to case', async () => {
      await store.save(ACCOUNT, [event('a')], NOW)
      await store.sweep(new Set([ACCOUNT.toUpperCase()]))
      expect(await exists(fileFor(ACCOUNT))).toBe(true)
    })

    it('does nothing when the folder does not exist yet', async () => {
      const missing = new SavedCalendarEventsStore(() => path.join(root, 'never-created'))
      await expect(missing.sweep(new Set())).resolves.toBeUndefined()
    })
  })
})
