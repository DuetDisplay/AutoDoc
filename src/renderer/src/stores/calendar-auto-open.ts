/**
 * Accounts whose "Calendars AutoDoc uses" sheet was already opened automatically for the current
 * "calendars changed" occurrence. Kept outside the Settings page so leaving and coming back to
 * Settings does not open the sheet again for the same occurrence.
 */
export const autoOpenedCalendarPickers = new Set<string>()
