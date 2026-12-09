import { create } from 'zustand'
import type { CalendarEvent, CalendarAccount, CalendarAccountStatus } from '../../../shared/types'
import { calendarAccountKey } from '../services/calendar-account-key'

interface CalendarState {
  accounts: CalendarAccount[]
  isConnecting: boolean
  events: CalendarEvent[]
  isSyncing: boolean
  syncTokens: object[]
  /** Per-account notices from the main process; absent entries mean the last read succeeded. */
  statuses: CalendarAccountStatus[]

  setAccounts: (accounts: CalendarAccount[]) => void
  addAccount: (account: CalendarAccount) => void
  /** Replaces the account with the same id (and drops same provider+email leftovers), else appends it. */
  upsertAccount: (account: CalendarAccount) => void
  removeAccount: (accountId: string) => void
  setConnecting: (connecting: boolean) => void
  setEvents: (events: CalendarEvent[]) => void
  setStatuses: (statuses: CalendarAccountStatus[]) => void
  /** Reads the current statuses; ignored if a push arrived while the read was in flight. */
  refreshStatuses: () => Promise<void>
  /** Loads the statuses and follows pushes; the last unsubscribe clears them. */
  subscribeStatuses: () => () => void
  /**
   * Follows the main process's pushes of the full account list. Accounts change without the user
   * acting: marked as needing attention, or resumed when macOS Calendar access comes back.
   */
  subscribeAccounts: () => () => void
  /** Registers an in-flight calendar fetch under a caller-owned token; idempotent per token. */
  beginSync: (token: object) => void
  /** Releases one fetch's ownership; a no-op for tokens already released or stale. */
  endSync: (token: object) => void
}

// Bumped on every push so an older getter response cannot overwrite newer pushed data.
let statusPushVersion = 0
let statusSubscribers = 0

export const useCalendarStore = create<CalendarState>((set, get) => ({
  accounts: [],
  isConnecting: false,
  events: [],
  isSyncing: false,
  syncTokens: [],
  statuses: [],

  setAccounts: (accounts) => set({ accounts }),
  addAccount: (account) => set((state) => ({ accounts: [...state.accounts, account] })),
  upsertAccount: (account) =>
    set((state) => {
      // A reconnect returns a new id for the same provider and email; the old entry is stale.
      const key = calendarAccountKey(account)
      const others = state.accounts.filter(
        (a) => a.id === account.id || calendarAccountKey(a) !== key
      )
      return others.some((a) => a.id === account.id)
        ? { accounts: others.map((a) => (a.id === account.id ? account : a)) }
        : { accounts: [...others, account] }
    }),
  removeAccount: (accountId) =>
    set((state) => ({
      accounts: state.accounts.filter((a) => a.id !== accountId)
    })),
  setConnecting: (connecting) => set({ isConnecting: connecting }),
  setEvents: (events) => set({ events }),
  setStatuses: (statuses) => set({ statuses }),
  refreshStatuses: async () => {
    const versionAtStart = statusPushVersion
    try {
      const statuses = await window.electronAPI.invoke('calendar:get-status')
      if (versionAtStart === statusPushVersion && Array.isArray(statuses)) {
        get().setStatuses(statuses)
      }
    } catch {
      // The notice is optional; keep whatever is shown.
    }
  },
  subscribeStatuses: () => {
    const unsubscribe = window.electronAPI.on('calendar:status-updated', (statuses) => {
      statusPushVersion += 1
      get().setStatuses(statuses)
    })
    statusSubscribers += 1
    void get().refreshStatuses()
    let active = true
    return () => {
      if (!active) return
      active = false
      unsubscribe()
      statusSubscribers -= 1
      if (statusSubscribers === 0) {
        // Nobody follows pushes any more, so what is held would be stale on return.
        statusPushVersion += 1
        get().setStatuses([])
      }
    }
  },
  subscribeAccounts: () =>
    window.electronAPI.on('calendar:accounts-updated', (accounts) => {
      if (Array.isArray(accounts)) get().setAccounts(accounts)
    }),
  beginSync: (token) =>
    set((state) => {
      if (state.syncTokens.includes(token)) return {}
      const syncTokens = [...state.syncTokens, token]
      return { syncTokens, isSyncing: true }
    }),
  endSync: (token) =>
    set((state) => {
      if (!state.syncTokens.includes(token)) return {}
      const syncTokens = state.syncTokens.filter((t) => t !== token)
      return { syncTokens, isSyncing: syncTokens.length > 0 }
    })
}))

// Derived selector — use in components: const isConnected = useCalendarStore(selectIsConnected)
export const selectIsConnected = (state: CalendarState) => state.accounts.length > 0
