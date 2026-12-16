/** Most calendars one account may read; bounds API fan-out on every sync. Shared by the picker and the main process. */
export const MAX_SELECTED_CALENDARS = 25

/** The picker shows "n of 25 calendars chosen" only from this many ticked calendars (a hint the limit is near). */
export const CALENDAR_COUNT_FROM = 20
