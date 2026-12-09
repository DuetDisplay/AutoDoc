import { beforeEach, describe, expect, it } from 'vitest'
import { useCalendarStore } from '../calendar'

const resetStore = () =>
  useCalendarStore.setState({
    accounts: [],
    isConnecting: false,
    events: [],
    isSyncing: false,
    syncTokens: []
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
