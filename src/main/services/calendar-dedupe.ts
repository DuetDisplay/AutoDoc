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
  return carryOver(preferred, preferred === current ? incoming : current)
}

function carryOver(preferred: CalendarEvent, other: CalendarEvent): CalendarEvent {
  const carriesAutoRecord = preferred.autoRecord === 'off' && other.autoRecord !== 'off'
  const carriesLink = !preferred.meetingUrl && Boolean(other.meetingUrl)
  if (!carriesAutoRecord && !carriesLink) return preferred
  return {
    ...preferred,
    ...(carriesAutoRecord ? { autoRecord: other.autoRecord } : {}),
    ...(carriesLink ? { meetingUrl: other.meetingUrl } : {})
  }
}

/**
 * The survivor of two copies of one meeting, which remembers the other copy in `mergedFrom`: an
 * auto-record choice saved under the removed copy's ID still applies to the survivor.
 */
function absorb(winner: CalendarEvent, loser: CalendarEvent): CalendarEvent {
  return {
    ...winner,
    mergedFrom: [
      ...(winner.mergedFrom ?? []),
      {
        id: loser.id,
        recurringEventId: loser.recurringEventId,
        ...(loser.iCalUid ? { iCalUid: loser.iCalUid } : {})
      },
      ...(loser.mergedFrom ?? [])
    ]
  }
}

const isMacEvent = (event: CalendarEvent): boolean => event.provider === 'macos-calendar'

/** The same meeting in two macOS calendars, or in macOS Calendar and another source. */
const uidKey = (event: CalendarEvent): string | null =>
  event.iCalUid?.trim() ? `${event.iCalUid.trim().toLowerCase()}:${event.startTime}` : null
const slotKey = (event: CalendarEvent): string =>
  `${event.startTime}:${event.endTime}:${event.title.trim().toLowerCase()}`

/**
 * Pass 2: the same meeting in two selected macOS calendars has a different `eventIdentifier` in
 * each (your own calendar and a delegate's, or iCloud and Exchange), so pass 1 keeps both. They
 * share the iCalendar UID. Only macOS copies are compared with each other here.
 */
function collapseMacCopies(events: CalendarEvent[]): CalendarEvent[] {
  const result: CalendarEvent[] = []
  const indexByUid = new Map<string, number>()
  for (const event of events) {
    const key = isMacEvent(event) ? uidKey(event) : null
    const index = key === null ? undefined : indexByUid.get(key)
    if (key === null) {
      result.push(event)
    } else if (index === undefined) {
      indexByUid.set(key, result.length)
      result.push(event)
    } else {
      const current = result[index]
      const winner = chooseCopy(current, event)
      const loser = winner === current ? event : current
      result[index] = absorb(carryOver(winner, loser), loser)
    }
  }
  return result
}

/**
 * Pass 3: drops a macOS copy when another source (Google, Microsoft, Local Outlook) has the same
 * meeting, matched by iCalendar UID and start, else by start, end and title (Microsoft gives each
 * occurrence of a series its own UID, and Exchange in macOS Calendar does not always give the
 * iCalendar UID). The other source's copy survives unless the macOS copy says the user attends
 * more strongly: the sign-in sources have the richer link and attendees, and are never removed
 * for a tie. The Google-vs-Microsoft case is left alone on purpose.
 */
function dropMacCopiesFoundElsewhere(events: CalendarEvent[]): CalendarEvent[] {
  const survivors = [...events]
  const byUid = new Map<string, number>()
  const bySlot = new Map<string, number>()
  events.forEach((event, index) => {
    if (isMacEvent(event)) return
    const uid = uidKey(event)
    if (uid) byUid.set(uid, index)
    bySlot.set(slotKey(event), index)
  })

  const dropped = new Set<number>()
  events.forEach((event, index) => {
    if (!isMacEvent(event)) return
    const uid = uidKey(event)
    const twin = (uid ? byUid.get(uid) : undefined) ?? bySlot.get(slotKey(event))
    if (twin === undefined) return
    dropped.add(index)
    const current = survivors[twin]
    const macWins = getAttendanceStrength(event) > getAttendanceStrength(current)
    const [winner, loser] = macWins ? [event, current] : [current, event]
    survivors[twin] = absorb(carryOver(winner, loser), loser)
  })
  return survivors.filter((_event, index) => !dropped.has(index))
}

export function dedupeCalendarEvents(events: CalendarEvent[]): CalendarEvent[] {
  // Pass 1: the same event read twice (the same provider and external ID).
  const deduped = new Map<string, CalendarEvent>()

  for (const event of events) {
    const key = getEventKey(event)
    const existing = deduped.get(key)
    deduped.set(key, existing ? pickPreferredEvent(existing, event) : event)
  }

  const withoutMacCopies = dropMacCopiesFoundElsewhere(collapseMacCopies([...deduped.values()]))
  return withoutMacCopies.sort((a, b) => a.startTime - b.startTime)
}
