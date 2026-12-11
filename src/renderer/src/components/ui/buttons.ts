/** Shared button class strings for the calendar redesign (themed through the app's Tailwind tokens). */
const BUTTON_BASE =
  'inline-flex h-8 items-center justify-center gap-[7px] whitespace-nowrap rounded-[9px] px-3.5 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sage disabled:cursor-not-allowed disabled:opacity-40'

export const SECONDARY_BUTTON = `${BUTTON_BASE} border border-border bg-bg-accent text-ink hover:border-border-strong`

export const PRIMARY_BUTTON = `${BUTTON_BASE} border border-transparent bg-sage text-on-brand hover:opacity-90`
