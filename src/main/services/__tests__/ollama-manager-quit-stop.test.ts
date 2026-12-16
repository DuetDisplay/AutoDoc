import { EventEmitter } from 'events'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { join } from 'path'
import { tmpdir } from 'os'

const originalPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

interface FakeChild extends EventEmitter {
  pid: number
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill: Mock
  unref: Mock
}

function fakeChild(pid: number): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.pid = pid
  child.exitCode = null
  child.signalCode = null
  child.kill = vi.fn(() => true)
  child.unref = vi.fn()
  return child
}

type ExecFileCallback = (error: Error | null, output: string) => void

async function load(
  platform: NodeJS.Platform,
  execFileImpl: (command: string, args: string[], cb: ExecFileCallback) => FakeChild | undefined
) {
  setPlatform(platform)
  vi.resetModules()
  const rootDir = join(tmpdir(), 'autodoc-quit-stop-test')
  const forbidden = (name: string) =>
    vi.fn(() => {
      throw new Error(`${name} must not run during quit`)
    })
  const execSync = forbidden('execSync')
  const execFileSync = forbidden('execFileSync')
  const spawnSync = forbidden('spawnSync')
  const spawn = vi.fn(() => {
    const child = fakeChild(9000)
    // taskkill finishes on the next tick.
    setImmediate(() => child.emit('exit', 0, null))
    return child
  })
  const execFile = vi.fn(
    (command: string, args: string[], _options: unknown, cb: ExecFileCallback) =>
      execFileImpl(command, args, cb)
  )
  const logAutodocEvent = vi.fn()
  vi.doMock('electron', () => ({
    app: {
      getPath: vi.fn((name: string) => (name === 'appData' ? join(rootDir, 'app-data') : rootDir)),
      isPackaged: false
    }
  }))
  vi.doMock('child_process', () => ({ spawn, execFile, execSync, execFileSync, spawnSync }))
  vi.doMock('../autodoc-log', () => ({ logAutodocEvent, logAutodocFailure: vi.fn() }))
  const mod = await import('../ollama-manager')
  const manager = new mod.OllamaManager()
  const internals = manager as unknown as {
    process: unknown
    getRuntimeDir(): string
  }
  return {
    mod,
    manager,
    internals,
    spawn,
    execFile,
    execSync,
    execFileSync,
    spawnSync,
    logAutodocEvent
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.doUnmock('electron')
  vi.doUnmock('child_process')
  vi.doUnmock('../autodoc-log')
  vi.resetModules()
  setPlatform(originalPlatform)
})

describe('OllamaManager.stopForQuit', () => {
  it('kills the serve and runners without any synchronous subprocess (darwin)', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    let runtimeDir = ''
    const ctx = await load('darwin', (command, _args, cb) => {
      if (command === 'ps') {
        cb(
          null,
          [
            `300 1000 ${runtimeDir}/llama-server --port 5000`,
            '301 1000 /usr/bin/something-else'
          ].join('\n')
        )
      } else if (command === 'lsof') {
        cb(null, `100\n4242\n${process.pid}\n`)
      }
      return fakeChild(1)
    })
    runtimeDir = ctx.internals.getRuntimeDir()
    const serve = fakeChild(100)
    ctx.internals.process = serve
    // The serve exits on SIGTERM, so it is never SIGKILLed.
    killSpy.mockImplementation((pid, signal) => {
      if (pid === 100 && signal === 'SIGTERM') setImmediate(() => serve.emit('exit', 0, null))
      return true
    })

    await ctx.manager.stopForQuit()

    const killed = killSpy.mock.calls.map((call) => [call[0], call[1]])
    expect(killed).toContainEqual([100, 'SIGTERM'])
    expect(killed).not.toContainEqual([100, 'SIGKILL'])
    expect(killed).toContainEqual([300, 'SIGKILL'])
    expect(killed).toContainEqual([4242, 'SIGKILL'])
    expect(killed.map(([pid]) => pid)).not.toContain(301)
    expect(killed.map(([pid]) => pid)).not.toContain(process.pid)
    expect(ctx.execSync).not.toHaveBeenCalled()
    expect(ctx.execFileSync).not.toHaveBeenCalled()
    expect(ctx.spawnSync).not.toHaveBeenCalled()
    expect(ctx.spawn).not.toHaveBeenCalled()
  })

  it('gives the macOS serve a SIGTERM grace before SIGKILL', async () => {
    vi.useFakeTimers()
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const ctx = await load('darwin', (_command, _args, cb) => {
      cb(null, '')
      return fakeChild(1)
    })
    ctx.internals.process = fakeChild(100)

    const done = ctx.manager.stopForQuit()
    await vi.advanceTimersByTimeAsync(ctx.mod.QUIT_SERVE_GRACE_MS - 1)
    expect(killSpy.mock.calls.map((c) => [c[0], c[1]])).toEqual([[100, 'SIGTERM']])
    await vi.advanceTimersByTimeAsync(2)
    expect(killSpy.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [100, 'SIGTERM'],
      [100, 'SIGKILL']
    ])
    await done
  })

  it('kills through async taskkill and never runs sync commands (win32)', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    let port = ''
    const ctx = await load('win32', (command, _args, cb) => {
      if (command === 'netstat') {
        cb(
          null,
          [
            `  TCP    127.0.0.1:${port}    0.0.0.0:0    LISTENING    5555`,
            `  TCP    127.0.0.1:${port}4    0.0.0.0:0    LISTENING    7777`,
            '  TCP    127.0.0.1:8080     0.0.0.0:0    LISTENING    6666'
          ].join('\n')
        )
      } else if (command === 'powershell.exe') {
        cb(null, 'null')
      }
      return fakeChild(1)
    })
    port = new URL(ctx.manager.getBaseUrl()).port
    ctx.internals.process = fakeChild(100)

    await ctx.manager.stopForQuit()

    const taskkills = ctx.spawn.mock.calls
      .filter((call) => (call as unknown[])[0] === 'taskkill')
      .map((call) => ((call as unknown[])[1] as string[]).join(' '))
    expect(taskkills).toContain('/pid 100 /f /t')
    expect(taskkills).toContain('/pid 5555 /f /t')
    expect(taskkills.join('\n')).not.toContain('6666')
    expect(taskkills.join('\n')).not.toContain('7777')
    // Detached so taskkill outlives the app.
    expect(
      ctx.spawn.mock.calls.every(
        (call) =>
          (call as unknown[])[2] && ((call as unknown[])[2] as { detached: boolean }).detached
      )
    ).toBe(true)
    expect(ctx.execSync).not.toHaveBeenCalled()
    expect(ctx.execFileSync).not.toHaveBeenCalled()
    expect(ctx.spawnSync).not.toHaveBeenCalled()
  })

  for (const platform of ['darwin', 'win32'] as const) {
    it(`resolves within the cap when the sweeps never exit (${platform})`, async () => {
      vi.spyOn(process, 'kill').mockImplementation(() => true)
      vi.useFakeTimers()
      const helpers: FakeChild[] = []
      const ctx = await load(platform, () => {
        const helper = fakeChild(1)
        helpers.push(helper)
        return helper // never calls back
      })
      ctx.internals.process = fakeChild(100)

      let resolved = false
      void ctx.manager.stopForQuit().then(() => {
        resolved = true
      })
      await vi.advanceTimersByTimeAsync(ctx.mod.QUIT_STOP_CAP_MS - 1)
      expect(resolved).toBe(false)
      await vi.advanceTimersByTimeAsync(2)
      expect(resolved).toBe(true)
      expect(helpers.length).toBeGreaterThan(0)
      for (const helper of helpers) {
        expect(helper.kill).toHaveBeenCalled()
        expect(helper.unref).toHaveBeenCalled()
      }
      expect(ctx.execSync).not.toHaveBeenCalled()
      expect(ctx.spawnSync).not.toHaveBeenCalled()
    })
  }

  it('returns the same promise for the same stop and runs the sweeps once', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    const ctx = await load('darwin', (_command, _args, cb) => {
      cb(null, '')
      return fakeChild(1)
    })
    const first = ctx.manager.stopForQuit()
    const callsAfterFirst = ctx.execFile.mock.calls.length
    const second = ctx.manager.stopForQuit()
    expect(second).toBe(first)
    await first
    expect(ctx.execFile.mock.calls.length).toBe(callsAfterFirst)
  })

  it('runs again after the epoch changes', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    const ctx = await load('darwin', (_command, _args, cb) => {
      cb(null, '')
      return fakeChild(1)
    })
    const first = ctx.manager.stopForQuit()
    await first
    expect(ctx.manager.hasStoppedForQuit()).toBe(true)
    const callsAfterFirst = ctx.execFile.mock.calls.length
    ctx.manager.beginSetupLifecycle()
    expect(ctx.manager.hasStoppedForQuit()).toBe(false)
    const second = ctx.manager.stopForQuit()
    expect(second).not.toBe(first)
    await second
    expect(ctx.execFile.mock.calls.length).toBeGreaterThan(callsAfterFirst)
  })
})
