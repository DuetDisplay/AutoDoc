import type { CalendarEvent, MeetingMetadata } from '../../shared/types'
import { translate } from '../../shared/i18n'
import { dateLocaleForUiLanguage, type UiLanguageCode } from '../../shared/ui-language'
import { getMainUiLanguage } from './ui-locale'

export function formatRecordingDateSuffix(
  startedAt: number,
  language: UiLanguageCode = getMainUiLanguage()
): string {
  if (!Number.isFinite(startedAt)) return ''
  const createdAt = new Date(startedAt)
  if (!Number.isFinite(createdAt.getTime())) return ''
  return new Intl.DateTimeFormat(dateLocaleForUiLanguage(language), {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(createdAt)
}

/**
 * Resolves the calendar title to use for a recording's display name.
 *
 * All-day events (e.g. "Home", birthdays, OOO blocks) are deliberately excluded:
 * matching one would rename a recording that already has a meaningful source title.
 * A timed event match wins; otherwise we fall back to a previously persisted
 * calendar title. This is the single source of truth shared by the recording list,
 * recording detail, and AI/search inventory so every surface names recordings the
 * same way.
 *
 * A recording saved with "no event" (`calendarEventId === null`) is never named after one. One
 * saved with an event whose copy is no longer in the calendar keeps the title saved with it.
 */
export function getRecordingDisplayCalendarTitle(
  metadata: MeetingMetadata | null,
  matchedEvent: CalendarEvent | null
): string | null {
  if (metadata?.calendarEventId === null) return null

  if (matchedEvent && !matchedEvent.isAllDay) {
    return matchedEvent.title?.trim() || metadata?.calendarTitle?.trim() || null
  }

  const persistedCalendarTitle = metadata?.calendarTitle?.trim()
  if (persistedCalendarTitle) {
    return persistedCalendarTitle
  }

  return null
}

export function buildRecordingTitle(
  metadata: MeetingMetadata | null,
  startedAt: number,
  calendarTitle: string | null,
  language: UiLanguageCode = getMainUiLanguage()
): string {
  const dateSuffix = formatRecordingDateSuffix(startedAt, language)

  const customTitle = metadata?.customTitle?.trim()
  if (customTitle) {
    return customTitle
  }

  if (calendarTitle) {
    return dateSuffix ? `${calendarTitle} — ${dateSuffix}` : calendarTitle
  }

  if (metadata?.sourceName) {
    return dateSuffix ? `${metadata.sourceName} — ${dateSuffix}` : metadata.sourceName
  }

  return dateSuffix
    ? translate(language, 'recording.unnamed', { date: dateSuffix })
    : translate(language, 'ui.recording')
}

export function normalizeRecordingSearchText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function buildRecordingTitleAliases(params: {
  title: string
  metadata: MeetingMetadata | null
  calendarTitle: string | null
  startedAt: number
}): string[] {
  const aliases = new Set<string>()
  const dateSuffix = formatRecordingDateSuffix(params.startedAt)

  aliases.add(params.title)
  aliases.add(params.title.replace(` — ${dateSuffix}`, ''))
  aliases.add(params.title.replace(` - ${dateSuffix}`, ''))

  const customTitle = params.metadata?.customTitle?.trim()
  const calendarTitle = params.calendarTitle?.trim() || params.metadata?.calendarTitle?.trim()
  const sourceName = params.metadata?.sourceName?.trim()

  if (customTitle) aliases.add(customTitle)
  if (calendarTitle) aliases.add(calendarTitle)
  if (sourceName) aliases.add(sourceName)

  aliases.add(dateSuffix)
  // Keep historical English date wording searchable without displaying it in the UI.
  const createdAt = new Date(params.startedAt)
  aliases.add(
    `${createdAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} at ${createdAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
  )

  return [...aliases].map((alias) => alias.trim()).filter(Boolean)
}
