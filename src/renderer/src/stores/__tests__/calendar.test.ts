import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCalendarStore } from '../calendar'
import { createElectronApiMock } from '../../test/fixtures'
import type { CalendarAccount, CalendarAccountStatus } from '../../../../shared/types'

const resetStore = () =>
  useCalendarStore.setState({
    accounts: [],
    isConnecting: false,
    events: [],
    isSyncing: false,
    syncTokens: [],
    statuses: []
  })

describe('useCalendarStore syncing ownership', () => {
  beforeEach(resetStore)

  it('keeps isSyncing up until every in-flight fetch releases its token', () => {
    const { beginSync, endSync } = useCalendarStore.getState()
    const first = {}
    const second = {}

    beginSync(first)
    expect(useCalendarStore.getState().isSyncing).toBe(true)

    beginSync(second)
    expect(useCalendarStore.getState().isSyncing).toBe(true)

    endSync(first)
    expect(useCalendarStore.getState().isSyncing).toBe(true)

    endSync(second)
    expect(useCalendarStore.getState().isSyncing).toBe(false)
    expect(useCalendarStore.getState().syncTokens).toEqual([])
  })

  it("does not let a stale release clear a foreign fetch's flag", () => {
    const { beginSync, endSync } = useCalendarStore.getState()
    const owned = {}
    const foreign = {}

    beginSync(owned)

    endSync(foreign) // never registered, must be a no-op
    expect(useCalendarStore.getState().isSyncing).toBe(true)
    expect(useCalendarStore.getState().syncTokens).toEqual([owned])

    endSync(foreign) // repeated stale releases stay no-ops
    expect(useCalendarStore.getState().isSyncing).toBe(true)
  })

  it('treats repeated begin/end with the same token as one owner', () => {
    const { beginSync, endSync } = useCalendarStore.getState()
    const token = {}

    beginSync(token)
    beginSync(token)
    expect(useCalendarStore.getState().syncTokens).toEqual([token])

    endSync(token)
    expect(useCalendarStore.getState().isSyncing).toBe(false)
    expect(useCalendarStore.getState().syncTokens).toEqual([])
  })
})

describe('useCalendarStore upsertAccount', () => {
  beforeEach(resetStore)

  const account = (id: string, extra: object = {}) => ({
    id,
    provider: 'google' as const,
    email: `${id}@example.com`,
    connectedAt: 1,
    ...extra
  })

  it('appends an unknown account and replaces one with the same id', () => {
    const { upsertAccount } = useCalendarStore.getState()
    upsertAccount(account('a'))
    upsertAccount(account('b'))
    upsertAccount(account('a', { selectedCalendarIds: ['primary'] }))

    expect(useCalendarStore.getState().accounts).toEqual([
      account('a', { selectedCalendarIds: ['primary'] }),
      account('b')
    ])
  })

  it('drops an older entry for the same provider and email when a reconnect returns a new id', () => {
    const { upsertAccount } = useCalendarStore.getState()
    upsertAccount({ ...account('old'), email: 'me@example.com' })
    upsertAccount(account('other'))
    upsertAccount({ ...account('new'), email: 'ME@example.com' })

    expect(useCalendarStore.getState().accounts.map((a) => a.id)).toEqual(['other', 'new'])
  })

  it('keeps accounts without an email apart', () => {
    const { upsertAccount } = useCalendarStore.getState()
    upsertAccount({ ...account('a'), email: '' })
    upsertAccount({ ...account('b'), email: '' })

    expect(useCalendarStore.getState().accounts.map((a) => a.id)).toEqual(['a', 'b'])
  })

  it('treats placeholder emails as no identity', () => {
    const { upsertAccount } = useCalendarStore.getState()
    upsertAccount({ ...account('a'), email: 'unknown@gmail.com' })
    upsertAccount({ ...account('b'), email: 'Unknown@Gmail.com' })

    expect(useCalendarStore.getState().accounts.map((a) => a.id)).toEqual(['a', 'b'])
  })
})

describe('useCalendarStore statuses', () => {
  const sample = (accountId: string): CalendarAccountStatus => ({
    accountId,
    provider: 'google',
    reason: 'sync-failed',
    usingSavedCopy: true,
    syncedAt: 1
  })

  beforeEach(() => {
    resetStore()
    useCalendarStore.setState({ statuses: [] })
  })

  it('loads statuses with the getter on subscribe', async () => {
    const api = createElectronApiMock({ 'calendar:get-status': () => [sample('a')] })
    window.electronAPI = api as never
    const unsubscribe = useCalendarStore.getState().subscribeStatuses()
    await vi.waitFor(() => expect(useCalendarStore.getState().statuses).toEqual([sample('a')]))
    expect(api.invoke).toHaveBeenCalledWith('calendar:get-status')
    unsubscribe()
  })

  it('applies pushed statuses and stops after unsubscribe', async () => {
    const api = createElectronApiMock({ 'calendar:get-status': () => [] })
    window.electronAPI = api as never
    const unsubscribe = useCalendarStore.getState().subscribeStatuses()
    await vi.waitFor(() => expect(api.invoke).toHaveBeenCalled())

    api.emit('calendar:status-updated', [sample('b')])
    expect(useCalendarStore.getState().statuses).toEqual([sample('b')])

    unsubscribe()
    // The last subscriber leaving drops what it held, so a return never shows stale lines.
    expect(useCalendarStore.getState().statuses).toEqual([])
    api.emit('calendar:status-updated', [sample('c')])
    expect(useCalendarStore.getState().statuses).toEqual([])
  })

  it('refreshes on demand, and a push beats an older in-flight read', async () => {
    let resolveRead: (value: CalendarAccountStatus[]) => void = () => {}
    const api = createElectronApiMock({
      'calendar:get-status': () => new Promise((resolve) => (resolveRead = resolve))
    })
    window.electronAPI = api as never
    const unsubscribe = useCalendarStore.getState().subscribeStatuses()
    api.emit('calendar:status-updated', [sample('new')])
    resolveRead([sample('old')])
    await Promise.resolve()
    await Promise.resolve()
    expect(useCalendarStore.getState().statuses).toEqual([sample('new')])

    api.setHandler('calendar:get-status', () => [sample('fresh')])
    await useCalendarStore.getState().refreshStatuses()
    expect(useCalendarStore.getState().statuses).toEqual([sample('fresh')])
    unsubscribe()
  })
})

describe('useCalendarStore accounts push', () => {
  const mac = (syncIssue: 'reconnect-required' | null): CalendarAccount => ({
    id: 'acct-mac',
    provider: 'macos-calendar',
    email: '',
    connectedAt: 1,
    syncIssue
  })

  beforeEach(() => {
    resetStore()
  })

  it('replaces the accounts with each push, so a cleared reconnect-required clears here too', () => {
    const api = createElectronApiMock({})
    window.electronAPI = api as never
    const unsubscribe = useCalendarStore.getState().subscribeAccounts()
    useCalendarStore.getState().setAccounts([mac('reconnect-required')])

    api.emit('calendar:accounts-updated', [mac(null)])

    expect(useCalendarStore.getState().accounts).toEqual([mac(null)])
    unsubscribe()
  })

  it('stops following pushes after unsubscribe and ignores a malformed payload', () => {
    const api = createElectronApiMock({})
    window.electronAPI = api as never
    const unsubscribe = useCalendarStore.getState().subscribeAccounts()
    api.emit('calendar:accounts-updated', undefined)
    expect(useCalendarStore.getState().accounts).toEqual([])

    unsubscribe()
    api.emit('calendar:accounts-updated', [mac(null)])

    expect(useCalendarStore.getState().accounts).toEqual([])
  })
})
