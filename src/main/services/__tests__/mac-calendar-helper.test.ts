import { beforeEach, describe, expect, it, vi } from 'vitest'

type ExecCallback = (error: (Error & { killed?: boolean }) | null, stdout: string) => void

const { execFile, children } = vi.hoisted(() => ({
  execFile: vi.fn(),
  children: [] as { kill: ReturnType<typeof vi.fn>; callback: ExecCallback; args: string[] }[]
}))

vi.mock('child_process', () => ({ execFile }))
vi.mock('../native-helper-path', () => ({
  resolveNativeHelperPath: vi.fn(() => '/app/native/mac-calendar-helper/bin/mac-calendar-helper')
}))

import { MacCalendarHelperError, macCalendarHelper } from '../mac-calendar-helper'
import { resolveNativeHelperPath } from '../native-helper-path'

function lastChild() {
  return children[children.length - 1]
}

describe('macCalendarHelper', () => {
  beforeEach(() => {
    children.length = 0
    execFile.mockReset()
    execFile.mockImplementation(
      (_path: string, args: string[], _options: unknown, callback: ExecCallback) => {
        const child = { kill: vi.fn(), callback, args }
        children.push(child)
        return child
      }
    )
  })

  it('parses the JSON the helper prints', async () => {
    const pending = macCalendarHelper.status()
    lastChild().callback(null, '{"authorization":"full"}\n')
    await expect(pending).resolves.toEqual({ authorization: 'full' })
  })

  it('passes the window, limit and every calendar as separate arguments', async () => {
    const pending = macCalendarHelper.events(1000.4, 2000.6, ['a b', '--start'], 50)
    expect(lastChild().args).toEqual([
      'events',
      '--start',
      '1000',
      '--end',
      '2001',
      '--max',
      '50',
      '--calendar',
      'a b',
      '--calendar',
      '--start'
    ])
    lastChild().callback(null, '{"authorization":"full","events":[]}')
    await pending
  })

  it('tells a cancelled permission prompt apart from a timeout', async () => {
    const cancelled = macCalendarHelper.requestAccess()
    macCalendarHelper.cancelAccessRequest()
    expect(lastChild().kill).toHaveBeenCalled()
    lastChild().callback(Object.assign(new Error('killed'), { killed: true }), '')
    await expect(cancelled).rejects.toMatchObject({ code: 'cancelled' })

    const timedOut = macCalendarHelper.requestAccess()
    lastChild().callback(Object.assign(new Error('killed'), { killed: true }), '')
    await expect(timedOut).rejects.toMatchObject({ code: 'timeout' })
  })

  it('never puts arguments or output in the error message', async () => {
    const pending = macCalendarHelper.events(0, 1, ['colleague@example.com'], 5)
    lastChild().callback(
      new Error('Command failed: helper events --calendar colleague@example.com\nPlanning'),
      ''
    )
    const error = await pending.catch((err: unknown) => err)

    expect(error).toBeInstanceOf(MacCalendarHelperError)
    expect((error as Error).message).toBe('macOS calendar helper events failed')
    expect(JSON.stringify(error)).not.toContain('colleague')
  })

  it('treats a cancel that lands after the helper exited as a cancel', async () => {
    const pending = macCalendarHelper.requestAccess()
    macCalendarHelper.cancelAccessRequest()
    lastChild().callback(null, '{"authorization":"full"}')
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
  })

  it('keeps the exit code of a failed run, without the arguments', async () => {
    const pending = macCalendarHelper.events(0, 1, ['colleague@example.com'], 5)
    lastChild().callback(
      Object.assign(new Error('Command failed: … colleague@example.com'), { code: 2 }),
      ''
    )
    const error = await pending.catch((err: unknown) => err)
    expect(error).toMatchObject({ code: 'failed', exitCode: 2 })
    expect((error as Error).message).not.toContain('colleague')
  })

  it('reports a synchronous spawn failure without the arguments', async () => {
    execFile.mockImplementationOnce(() => {
      throw new TypeError('The argument contains null bytes. Received colleague\u0000@example.com')
    })
    const error = await macCalendarHelper
      .events(0, 1, ['colleague\u0000@example.com'], 5)
      .catch((err: unknown) => err)
    expect(error).toBeInstanceOf(MacCalendarHelperError)
    expect(JSON.stringify(error)).not.toContain('colleague')
    expect((error as Error).message).not.toContain('colleague')
  })

  it('rejects output that is not JSON', async () => {
    const pending = macCalendarHelper.listCalendars()
    lastChild().callback(null, 'not json')
    await expect(pending).rejects.toMatchObject({ code: 'bad-output' })
  })

  it('reports a missing helper without running anything', async () => {
    vi.mocked(resolveNativeHelperPath).mockReturnValueOnce(null)
    await expect(macCalendarHelper.status()).rejects.toMatchObject({ code: 'not-found' })
    expect(execFile).not.toHaveBeenCalled()
  })
})
