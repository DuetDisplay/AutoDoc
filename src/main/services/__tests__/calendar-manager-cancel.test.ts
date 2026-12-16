import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarManager } from '../calendar-manager'
import type { SavedCalendarEventsStore } from '../calendar-saved-events'
import { CALENDAR_CONNECTION_CANCELLED_MESSAGE } from '../../../shared/calendar-errors'
import type { CalendarAccount } from '../../../shared/types'

const { store } = vi.hoisted(() => ({ store: new Map<string, unknown>() }))

vi.mock('electron-store', () => ({
  default: class {
    get(key: string, fallback?: unknown) {
      return store.get(key) ?? fallback
    }
    set(key: string, value: unknown) {
      store.set(key, JSON.parse(JSON.stringify(value)))
    }
  }
}))
vi.mock('../token-store', () => ({
  migrateLegacyTokens: vi.fn(() => null),
  hasTokensForAccount: vi.fn(() => true),
  loadTokensForAccount: () => null
}))
vi.mock('../sentry-reporter', () => ({ captureMessage: vi.fn() }))
vi.mock('../autodoc-log', () => ({ logAutodocFailure: vi.fn(), logAutodocEvent: vi.fn() }))

class FakeSavedEvents {
  load = vi.fn(async () => null)
  save = vi.fn(async () => undefined)
  remove = vi.fn(async () => undefined)
  sweep = vi.fn(async () => undefined)
}

function google(id: string, email: string): CalendarAccount {
  return { id, provider: 'google', email, connectedAt: 1 }
}

function setup(newAccount: CalendarAccount, existing: CalendarAccount[] = []) {
  store.set('accounts', existing)
  const cm = new CalendarManager({
    savedEvents: new FakeSavedEvents() as unknown as SavedCalendarEventsStore
  })
  let finish!: () => void
  const gate = new Promise<void>((resolve) => {
    finish = resolve
  })
  const provider = {
    providerType: 'google',
    connect: vi.fn(async () => {
      await gate
      return newAccount
    }),
    disconnect: vi.fn(async () => undefined),
    cancelConnect: vi.fn(),
    fetchUpcomingEvents: vi.fn(async () => []),
    fetchRecentEvents: vi.fn(async () => [])
  }
  ;(cm as unknown as { providers: Map<string, unknown> }).providers.set('google', provider)
  return { cm, provider, finish }
}

describe('CalendarManager cancelling a connection', () => {
  beforeEach(() => store.clear())

  it('saves nothing, cleans the new tokens and throws when cancel lands after the provider resolved', async () => {
    const { cm, provider, finish } = setup(google('new', 'a@example.test'))
    await cm.initialize()

    const connecting = cm.connect('google')
    const outcome = expect(connecting).rejects.toThrow(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
    await cm.cancelConnect()
    finish()
    await outcome

    expect(provider.disconnect).toHaveBeenCalledWith('new')
    expect(store.get('accounts')).toEqual([])
  })

  it('keeps the old account when a cancelled reconnect would have replaced it', async () => {
    const old = google('old', 'a@example.test')
    const { cm, provider, finish } = setup(google('new', 'a@example.test'), [old])
    await cm.initialize()

    const connecting = cm.connect('google')
    const outcome = expect(connecting).rejects.toThrow(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
    await cm.cancelConnect()
    finish()
    await outcome

    expect(provider.disconnect).toHaveBeenCalledTimes(1)
    expect(provider.disconnect).toHaveBeenCalledWith('new')
    expect((store.get('accounts') as CalendarAccount[]).map((a) => a.id)).toEqual(['old'])
  })

  it('still connects when nothing was cancelled', async () => {
    const { cm, finish } = setup(google('new', 'a@example.test'))
    await cm.initialize()
    const connecting = cm.connect('google')
    finish()
    await expect(connecting).resolves.toMatchObject({ id: 'new' })
  })

  it('saves nothing from a superseded attempt when its replacement is then cancelled', async () => {
    store.set('accounts', [])
    const cm = new CalendarManager({
      savedEvents: new FakeSavedEvents() as unknown as SavedCalendarEventsStore
    })
    const finishers: Array<() => void> = []
    const accounts = [google('first', 'a@example.test'), google('second', 'b@example.test')]
    let call = 0
    const provider = {
      providerType: 'google',
      connect: vi.fn(async () => {
        const account = accounts[call++]
        await new Promise<void>((resolve) => finishers.push(resolve))
        return account
      }),
      disconnect: vi.fn(async () => undefined),
      cancelConnect: vi.fn(),
      fetchUpcomingEvents: vi.fn(async () => []),
      fetchRecentEvents: vi.fn(async () => [])
    }
    ;(cm as unknown as { providers: Map<string, unknown> }).providers.set('google', provider)
    await cm.initialize()

    const first = cm.connect('google')
    const firstOutcome = expect(first).rejects.toThrow(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
    await vi.waitFor(() => expect(finishers).toHaveLength(1))
    const second = cm.connect('google')
    const secondOutcome = expect(second).rejects.toThrow(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
    await vi.waitFor(() => expect(finishers).toHaveLength(2))
    await cm.cancelConnect()
    finishers[0]()
    finishers[1]()
    await firstOutcome
    await secondOutcome

    expect(store.get('accounts')).toEqual([])
    expect(provider.disconnect).toHaveBeenCalledWith('first')
  })
})
