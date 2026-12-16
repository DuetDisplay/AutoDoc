/**
 * Lets code outside the calendar IPC (a language change) ask for the latest events to be stamped
 * again and published, without importing the IPC module.
 */
let republish: (() => void) | null = null

export function setCalendarLabelRepublisher(fn: (() => void) | null): void {
  republish = fn
}

export function republishCalendarLabels(): void {
  republish?.()
}
