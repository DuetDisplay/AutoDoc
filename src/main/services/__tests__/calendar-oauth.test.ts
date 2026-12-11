import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GoogleCalendarProvider } from '../calendar'
import { MicrosoftCalendarProvider } from '../microsoft-calendar'

type RequestHandler = (
  req: { url?: string },
  res: {
    writeHead: (status: number, headers?: Record<string, string>) => void
    end: (body?: string) => void
  }
) => void

const { openExternal, tokenStore, httpState } = vi.hoisted(() => ({
  openExternal: vi.fn(),
  tokenStore: new Map<string, Record<string, unknown>>(),
  httpState: {
    handler: null as RequestHandler | null,
    listen: vi.fn(),
    close: vi.fn(),
    on: vi.fn()
  }
}))

vi.mock('electron', () => ({
  shell: {
    openExternal
  }
}))

vi.mock('http', () => ({
  default: {
    createServer: (handler: RequestHandler) => {
      httpState.handler = handler
      return {
        listen: httpState.listen,
        close: httpState.close,
        on: httpState.on
      }
    }
  }
}))

vi.mock('../token-store', () => ({
  saveTokensForAccount: (accountId: string, tokens: Record<string, unknown>) => {
    tokenStore.set(accountId, tokens)
  },
  loadTokensForAccount: (accountId: string) => tokenStore.get(accountId) ?? null,
  clearTokensForAccount: (accountId: string) => {
    tokenStore.delete(accountId)
  },
  hasTokensForAccount: (accountId: string) => tokenStore.has(accountId)
}))

const { logAutodocEvent } = vi.hoisted(() => ({ logAutodocEvent: vi.fn() }))

vi.mock('../autodoc-log', () => ({
  logAutodocFailure: vi.fn(),
  logAutodocEvent
}))

function encodeTokenData(tokens: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(tokens), 'utf8').toString('base64')
}

function requestLocalCallback(url: string): string {
  if (!httpState.handler) {
    throw new Error('OAuth callback server was not started')
  }

  let responseBody = ''
  httpState.handler(
    { url },
    {
      writeHead: vi.fn(),
      end: (body) => {
        responseBody = body ?? ''
      }
    }
  )
  return responseBody
}

async function waitForOpenExternal(): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const openedUrl = openExternal.mock.calls[0]?.[0]
    if (openedUrl) return openedUrl
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  throw new Error('Timed out waiting for OAuth browser launch')
}

describe('Calendar OAuth', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    tokenStore.clear()
    httpState.handler = null
    process.env.AUTODOC_OFFICIAL_BUILD = '1'
    delete process.env.AUTODOC_AUTH_WORKER_URL
    openExternal.mockResolvedValue(undefined)
    httpState.close.mockImplementation((callback?: () => void) => {
      callback?.()
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url) === 'https://graph.microsoft.com/v1.0/me') {
          return {
            ok: true,
            json: async () => ({ mail: 'qa@example.com' })
          }
        }

        throw new Error(`Unexpected fetch: ${String(url)}`)
      })
    )
  })

  afterEach(() => {
    delete process.env.AUTODOC_OFFICIAL_BUILD
    delete process.env.AUTODOC_AUTH_WORKER_URL
  })

  it('starts Microsoft OAuth through the auth worker and completes from returned tokens', async () => {
    const provider = new MicrosoftCalendarProvider()

    const connectPromise = provider.connect()
    const openedUrl = await waitForOpenExternal()
    const authUrl = new URL(openedUrl)
    const state = authUrl.searchParams.get('state')

    expect(authUrl.origin).toBe('https://autodoc-auth.duetdisplay.workers.dev')
    expect(authUrl.pathname).toBe('/auth/microsoft')
    expect(state).toBeTruthy()

    expect(httpState.listen).toHaveBeenCalledWith(42813, '127.0.0.1')

    const callbackBody = requestLocalCallback(
      `/callback?tokens=${encodeURIComponent(
        encodeTokenData({
          access_token: 'microsoft-access-token',
          refresh_token: 'microsoft-refresh-token',
          expires_in: 3600
        })
      )}&state=${encodeURIComponent(state!)}`
    )
    const account = await connectPromise

    expect(callbackBody).toContain('Connected to Microsoft Outlook')
    expect(account).toEqual(
      expect.objectContaining({
        provider: 'microsoft',
        email: 'qa@example.com'
      })
    )
    expect(tokenStore.get(account.id)).toEqual(
      expect.objectContaining({
        access_token: 'microsoft-access-token',
        refresh_token: 'microsoft-refresh-token',
        expiry_date: expect.any(Number)
      })
    )
  })

  it('cancels a pending Microsoft OAuth callback listener', async () => {
    const provider = new MicrosoftCalendarProvider()

    const connectPromise = provider.connect()
    await waitForOpenExternal()

    provider.cancelConnect()

    await expect(connectPromise).rejects.toThrow('Calendar connection cancelled')
    expect(httpState.close).toHaveBeenCalled()
  })

  it('waits for the Microsoft OAuth listener to close before rejecting cancellation', async () => {
    const provider = new MicrosoftCalendarProvider()
    let closeCallback: (() => void) | undefined
    httpState.close.mockImplementation((callback?: () => void) => {
      closeCallback = callback
    })

    const connectPromise = provider.connect()
    await waitForOpenExternal()

    provider.cancelConnect()

    let settled = false
    const observedPromise = connectPromise.catch((error: Error) => {
      settled = true
      return error
    })
    await Promise.resolve()

    expect(settled).toBe(false)
    expect(closeCallback).toBeDefined()

    closeCallback?.()

    await expect(observedPromise).resolves.toEqual(
      expect.objectContaining({ message: 'Calendar connection cancelled' })
    )
  })

  it('waits for the Google OAuth listener to close before rejecting cancellation', async () => {
    const provider = new GoogleCalendarProvider()
    let closeCallback: (() => void) | undefined
    httpState.close.mockImplementation((callback?: () => void) => {
      closeCallback = callback
    })

    const connectPromise = provider.connect()
    await waitForOpenExternal()

    provider.cancelConnect()

    let settled = false
    const observedPromise = connectPromise.catch((error: Error) => {
      settled = true
      return error
    })
    await Promise.resolve()

    expect(settled).toBe(false)
    expect(closeCallback).toBeDefined()

    closeCallback?.()

    await expect(observedPromise).resolves.toEqual(
      expect.objectContaining({ message: 'Calendar connection cancelled' })
    )
  })

  it.each([
    ['Google', () => new GoogleCalendarProvider()],
    ['Microsoft', () => new MicrosoftCalendarProvider()]
  ])('raises no unhandled rejection when %s OAuth is cancelled during openExternal', async (_n, make) => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      let openDone!: () => void
      openExternal.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            openDone = resolve
          })
      )
      const provider = make()
      const connectPromise = provider.connect()
      const observed = connectPromise.catch((error: Error) => error)
      await vi.waitFor(() => expect(openExternal).toHaveBeenCalled())

      provider.cancelConnect()
      await new Promise((resolve) => setTimeout(resolve, 20))
      openDone()

      await expect(observed).resolves.toEqual(
        expect.objectContaining({ message: 'Calendar connection cancelled' })
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  describe('Google connect scope verification', () => {
    const CALENDAR_EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events.readonly'

    async function startGoogleConnect(tokens: Record<string, unknown>) {
      const provider = new GoogleCalendarProvider()
      const connectPromise = provider.connect()
      const openedUrl = await waitForOpenExternal()
      const state = new URL(openedUrl).searchParams.get('state')
      const body = requestLocalCallback(
        `/callback?tokens=${encodeURIComponent(encodeTokenData(tokens))}&state=${encodeURIComponent(state!)}`
      )
      return { connectPromise, body }
    }

    it('rejects the connection and saves nothing when no calendar scope was granted', async () => {
      const { connectPromise, body } = await startGoogleConnect({
        access_token: 'google-access-token',
        refresh_token: 'google-refresh-token',
        expires_in: 3600,
        scope: 'openid https://www.googleapis.com/auth/userinfo.email'
      })

      await expect(connectPromise).rejects.toThrow(
        'AutoDoc needs permission to read your calendar. Connect again and leave the calendar access box ticked.'
      )
      expect(body).toContain('AutoDoc needs permission to read your calendar')
      expect(tokenStore.size).toBe(0)
    })

    it('does not accept a different calendar scope that merely shares a prefix', async () => {
      const { connectPromise } = await startGoogleConnect({
        access_token: 'google-access-token',
        expires_in: 3600,
        scope: 'openid https://www.googleapis.com/auth/calendar.settings.readonly'
      })

      await expect(connectPromise).rejects.toThrow('AutoDoc needs permission to read your calendar')
      expect(tokenStore.size).toBe(0)
    })

    it('saves the account when the calendar scope was granted', async () => {
      const { connectPromise } = await startGoogleConnect({
        access_token: 'google-access-token',
        refresh_token: 'google-refresh-token',
        expires_in: 3600,
        scope: `openid ${CALENDAR_EVENTS_SCOPE}`,
        id_token: `x.${Buffer.from(JSON.stringify({ email: 'g@example.com' })).toString('base64')}.y`
      })

      const account = await connectPromise
      expect(account.email).toBe('g@example.com')
      expect(tokenStore.get(account.id)).toEqual(
        expect.objectContaining({ access_token: 'google-access-token' })
      )
      expect(logAutodocEvent).not.toHaveBeenCalled()
    })

    it('saves the account and logs a warning once when the token has no scope field', async () => {
      const { connectPromise } = await startGoogleConnect({
        access_token: 'google-access-token',
        expires_in: 3600,
        id_token: `x.${Buffer.from(JSON.stringify({ email: 'g@example.com' })).toString('base64')}.y`
      })

      const account = await connectPromise
      expect(tokenStore.has(account.id)).toBe(true)
      expect(logAutodocEvent).toHaveBeenCalledTimes(1)
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({ area: 'calendar', level: 'warn' })
      )
    })
  })
})
