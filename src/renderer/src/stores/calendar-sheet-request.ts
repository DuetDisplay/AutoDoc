import { create } from 'zustand'

/**
 * A request from elsewhere in the app (an Upcoming alert's "Choose calendars") to open one
 * account's "Calendars AutoDoc uses" sheet in Settings. The caller requests and then navigates to
 * Settings; Settings opens the sheet and consumes the request once the account is listed.
 */
interface CalendarSheetRequestState {
  accountId: string | null
  request: (accountId: string) => void
  /** Returns the pending account ID, if any, and clears it. */
  consume: () => string | null
}

export const useCalendarSheetRequest = create<CalendarSheetRequestState>((set, get) => ({
  accountId: null,
  request: (accountId) => set({ accountId }),
  consume: () => {
    const { accountId } = get()
    if (accountId !== null) set({ accountId: null })
    return accountId
  }
}))
