import type { CalendarAccount, CalendarEvent, OAuthTokens } from '../../shared/types'

const UNKNOWN_ACCOUNT_EMAILS = new Set(['unknown@gmail.com', 'unknown@outlook.com'])

export function isPlaceholderCalendarEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase()
  return !normalized || UNKNOWN_ACCOUNT_EMAILS.has(normalized)
}

function normalizeAccountEmail(email: string): string | null {
  const normalized = email.trim().toLowerCase()
  if (isPlaceholderCalendarEmail(normalized)) {
    return null
  }
  return normalized
}

function normalizeTokenValue(token: string | undefined): string | null {
  const normalized = token?.trim()
  return normalized ? normalized : null
}

/** There is one macOS Calendar per Mac, so one account stands for all of it. */
const MACOS_CALENDAR_IDENTITY = 'macos-calendar:local'

export function getCalendarAccountIdentity(
  account: CalendarAccount,
  tokens: Partial<OAuthTokens> | null | undefined
): string | null {
  // No email and no tokens: without this a second connect would add another account, and the
  // calendar choice would not carry over.
  if (account.provider === 'macos-calendar') return MACOS_CALENDAR_IDENTITY

  const email = normalizeAccountEmail(account.email)
  if (email) {
    return `${account.provider}:email:${email}`
  }

  const refreshToken = normalizeTokenValue(tokens?.refresh_token)
  if (refreshToken) {
    return `${account.provider}:refresh:${refreshToken}`
  }

  const accessToken = normalizeTokenValue(tokens?.access_token)
  if (accessToken) {
    return `${account.provider}:access:${accessToken}`
  }

  return null
}

export function isSameCalendarAccount(
  a: CalendarAccount,
  b: CalendarAccount,
  aTokens?: Partial<OAuthTokens> | null,
  bTokens?: Partial<OAuthTokens> | null
): boolean {
  if (a.id === b.id) return true
  if (a.provider !== b.provider) return false

  const aIdentity = getCalendarAccountIdentity(a, aTokens)
  const bIdentity = getCalendarAccountIdentity(b, bTokens)
  return aIdentity !== null && aIdentity === bIdentity
}

function getEventKey(event: CalendarEvent): string {
  const normalizedTitle = event.title.trim().toLowerCase()
  const normalizedMeetingUrl = event.meetingUrl?.trim().toLowerCase() ?? ''
  const externalId = event.externalId.trim()
  if (externalId) {
    return `${event.provider}:${externalId}:${event.startTime}:${event.endTime}:${normalizedTitle}`
  }

  return `${event.provider}:${event.startTime}:${event.endTime}:${normalizedTitle}:${normalizedMeetingUrl}`
}

function getEventScore(event: CalendarEvent): number {
  let score = 0
  if (event.meetingUrl) score += 4
  if (event.attendees.length > 0) score += 2
  if (event.title && event.title !== 'Untitled') score += 1
  return score
}

/** How strongly the user attends: organizer > accepted > tentative > needs-action > unknown > not-invited > declined. */
function getAttendanceStrength(event: CalendarEvent): number {
  if (event.isOrganizer === true) return 6
  switch (event.selfResponse) {
    case 'accepted':
      return 5
    case 'tentative':
      return 4
    case 'needs-action':
      return 3
    case 'not-invited':
      return 1
    case 'declined':
      return 0
    default:
      return 2
  }
}

function chooseCopy(current: CalendarEvent, incoming: CalendarEvent): CalendarEvent {
  // The same event read through two accounts can say different things about the user (accepted
  // on one, declined on another): keep the copy that says the user attends, whatever the order.
  const currentStrength = getAttendanceStrength(current)
  const incomingStrength = getAttendanceStrength(incoming)
  if (incomingStrength !== currentStrength) {
    return incomingStrength > currentStrength ? incoming : current
  }

  const currentScore = getEventScore(current)
  const incomingScore = getEventScore(incoming)

  if (incomingScore > currentScore) return incoming
  if (incomingScore < currentScore) return current
  return incoming.syncedAt >= current.syncedAt ? incoming : current
}

/**
 * The preferred copy, with the auto-record choice and the meeting link of either copy: a copy
 * that says the user attends can win without having the link the other copy carries.
 */
function pickPreferredEvent(current: CalendarEvent, incoming: CalendarEvent): CalendarEvent {
  const preferred = chooseCopy(current, incoming)
  const other = preferred === current ? incoming : current
  const carriesAutoRecord = preferred.autoRecord === 'off' && other.autoRecord !== 'off'
  const carriesLink = !preferred.meetingUrl && Boolean(other.meetingUrl)
  if (!carriesAutoRecord && !carriesLink) return preferred
  return {
    ...preferred,
    ...(carriesAutoRecord ? { autoRecord: other.autoRecord } : {}),
    ...(carriesLink ? { meetingUrl: other.meetingUrl } : {})
  }
}

export function dedupeCalendarEvents(events: CalendarEvent[]): CalendarEvent[] {
  const deduped = new Map<string, CalendarEvent>()

  for (const event of events) {
    const key = getEventKey(event)
    const existing = deduped.get(key)
    deduped.set(key, existing ? pickPreferredEvent(existing, event) : event)
  }

  return [...deduped.values()].sort((a, b) => a.startTime - b.startTime)
}
