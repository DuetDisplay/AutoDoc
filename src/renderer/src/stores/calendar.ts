import { create } from 'zustand'
import type { CalendarEvent, CalendarAccount } from '../../../shared/types'
import { calendarAccountKey } from '../services/calendar-account-key'

interface CalendarState {
  accounts: CalendarAccount[]
  isConnecting: boolean
  events: CalendarEvent[]
  isSyncing: boolean
  syncTokens: object[]

  setAccounts: (accounts: CalendarAccount[]) => void
  addAccount: (account: CalendarAccount) => void
  /** Replaces the account with the same id (and drops same provider+email leftovers), else appends it. */
  upsertAccount: (account: CalendarAccount) => void
  removeAccount: (accountId: string) => void
  setConnecting: (connecting: boolean) => void
  setEvents: (events: CalendarEvent[]) => void
  /** Registers an in-flight calendar fetch under a caller-owned token; idempotent per token. */
  beginSync: (token: object) => void
  /** Releases one fetch's ownership; a no-op for tokens already released or stale. */
  endSync: (token: object) => void
}

export const useCalendarStore = create<CalendarState>((set) => ({
  accounts: [],
  isConnecting: false,
  events: [],
  isSyncing: false,
  syncTokens: [],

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
