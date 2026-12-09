import { linkAgreement, type LinkAgreement } from './meeting-app'
import type { CalendarEvent } from './types'

const TEN_MINUTES_MS = 10 * 60_000

/**
 * Legacy pick used by the callers that have not moved to `selectCurrentMeeting` yet: auto-record
 * meetings first, then the latest start. It looks at no evidence about the call.
 */
export function selectActiveCalendarEvent(
  events: CalendarEvent[],
  now: number,
  isAutoRecordEnabled: (event: CalendarEvent) => boolean = (event) => event.autoRecord !== 'off'
): CalendarEvent | null {
  return events.reduce<CalendarEvent | null>((best, event) => {
    if (event.isAllDay || event.startTime > now || event.endTime < now) return best
    if (!best) return event
    const autoRecord = isAutoRecordEnabled(event)
    const bestAutoRecord = isAutoRecordEnabled(best)
    if (autoRecord !== bestAutoRecord) return autoRecord ? event : best
    return event.startTime >= best.startTime ? event : best
  }, null)
}

/** An event the user can be in a call for: not all-day, not cancelled, not declined. */
export const isEligibleMeeting = (event: CalendarEvent): boolean =>
  !event.isAllDay && !event.isCancelled && event.selfResponse !== 'declined'

/** The step that settled a `chosen` result. */
export type SelectionRule =
  | 'only_candidate'
  | 'auto_record'
  /** The auto-record meeting is about to end and the call began just before the next one. */
  | 'auto_record_boundary'
  | 'app_evidence'
  | 'attendance'
  | 'boundary'

export type NoSelectionRule =
  | 'no_in_progress_event'
  | 'only_all_day_events'
  | 'declined_or_cancelled_only'

/** What was weighed for one candidate; enums and counts only, never titles or addresses. */
export interface SelectionCandidateDiagnostics {
  id: string
  selfResponse: NonNullable<CalendarEvent['selfResponse']>
  isOrganizer: boolean | null
  isBlock: boolean
  linkAgreement: LinkAgreement
  startsSoon: boolean
  autoRecord: boolean
  /** How many calendar copies of the event were merged into this candidate. */
  collapsedCopies: number
}

export interface SelectionDiagnostics {
  mode: 'prompt' | 'naming'
  candidates: SelectionCandidateDiagnostics[]
}

export type CalendarSelection =
  | { kind: 'none'; rule: NoSelectionRule; diagnostics: SelectionDiagnostics }
  | {
      kind: 'chosen'
      event: CalendarEvent
      rule: SelectionRule
      startsSoon: boolean
      diagnostics: SelectionDiagnostics
    }
  | {
      kind: 'ambiguous'
      candidates: CalendarEvent[]
      /** 'ambiguous:' plus the candidates' ids, sorted. */
      key: string
      diagnostics: SelectionDiagnostics
    }

export interface SelectCurrentMeetingInput {
  events: CalendarEvent[]
  now: number
  /** The app the call is running in: a native provider id or the window hint. */
  appId: string | null
  isAutoRecordEnabled: (event: CalendarEvent) => boolean
  /**
   * null is prompt mode: meetings in progress only. A time is naming mode: when the call or
   * recording began. Naming mode also counts a meeting that had not started yet when the call
   * began within 10 minutes of its start, so it can name a call that is already running. It
   * never decides whether to prompt or record.
   */
  namingAnchor: number | null
}

interface Candidate {
  event: CalendarEvent
  members: CalendarEvent[]
  startsSoon: boolean
  autoRecord: boolean
  agreement: LinkAgreement
  rank: 1 | 2 | 3
}

const AGREEMENT_SCORE: Record<LinkAgreement, number> = { match: 2, none: 1, conflict: 0 }

function attendanceRank(event: CalendarEvent): 1 | 2 | 3 {
  if (event.selfResponse === 'not-invited') return 1
  if (event.isBlock) return 2
  // The user's own entry: nobody else invited and nothing to join.
  if (event.isOrganizer === true && event.attendees.length === 0 && !event.meetingUrl) return 2
  return 3
}

function normalizedLink(url: string | null): string | null {
  const normalized = url?.trim().toLowerCase().replace(/\/+$/, '')
  return normalized ? normalized : null
}

/**
 * Copies of one meeting: the same iCalendar UID and start (a recurring series shares its UID, so
 * the start tells the occurrences apart), or the same start, end and link (else title).
 */
function collapseKeys(event: CalendarEvent): string[] {
  const keys: string[] = []
  if (event.iCalUid) keys.push(`uid:${event.iCalUid}:${event.startTime}`)
  const link = normalizedLink(event.meetingUrl)
  const what = link ? `link:${link}` : `title:${event.title.trim().toLowerCase()}`
  keys.push(`same:${event.startTime}:${event.endTime}:${what}`)
  return keys
}

function collapseCopies(events: CalendarEvent[]): CalendarEvent[][] {
  const parent = events.map((_, index) => index)
  const find = (index: number): number => {
    let root = index
    while (parent[root] !== root) root = parent[root]
    let current = index
    while (parent[current] !== root) {
      const next = parent[current]
      parent[current] = root
      current = next
    }
    return root
  }
  const firstWithKey = new Map<string, number>()
  events.forEach((event, index) => {
    for (const key of collapseKeys(event)) {
      const seen = firstWithKey.get(key)
      if (seen === undefined) firstWithKey.set(key, index)
      else parent[find(index)] = find(seen)
    }
  })
  const groups = new Map<number, CalendarEvent[]>()
  events.forEach((event, index) => {
    const root = find(index)
    const group = groups.get(root)
    if (group) group.push(event)
    else groups.set(root, [event])
  })
  return [...groups.values()]
}

/** Keeps the candidates with the highest score; the others lose. */
function keepBest(pool: Candidate[], score: (candidate: Candidate) => number): Candidate[] {
  const best = Math.max(...pool.map(score))
  return pool.filter((candidate) => score(candidate) === best)
}

function describeCandidate(candidate: Candidate): SelectionCandidateDiagnostics {
  return {
    id: candidate.event.id,
    selfResponse: candidate.event.selfResponse ?? 'unknown',
    isOrganizer: candidate.event.isOrganizer ?? null,
    isBlock: candidate.event.isBlock === true,
    linkAgreement: candidate.agreement,
    startsSoon: candidate.startsSoon,
    autoRecord: candidate.autoRecord,
    collapsedCopies: candidate.members.length
  }
}

/**
 * Picks the meeting the call or recording belongs to, from evidence rather than from the
 * latest start alone. Steps, in order:
 * 1. Candidates: eligible meetings in progress (naming mode also: meetings the call began
 *    within 10 minutes of).
 * 2. Copies of one meeting collapse; the auto-record flag is on if any copy has it.
 * 3. Auto-record comes first, among meetings in progress. The only exception is naming
 *    mode: the auto-record meeting ends within 10 minutes and the call began within 10 minutes
 *    of exactly one later meeting's start. Then that meeting names the call.
 * 4. The link agrees with the app (match, then none, then conflict).
 * 5. The user's attendance (invited or organizer, then blocks and own entries, then not invited).
 * 6. Boundary: exactly one candidate is fresh (started in the last 10 minutes, or starts soon)
 *    and every other one ends within 10 minutes.
 * 7. One left is `chosen`; more is `ambiguous`.
 */
export function selectCurrentMeeting(input: SelectCurrentMeetingInput): CalendarSelection {
  const { events, now, appId, isAutoRecordEnabled, namingAnchor } = input
  const mode = namingAnchor === null ? 'prompt' : 'naming'

  const inProgress = (event: CalendarEvent): boolean =>
    event.startTime <= now && event.endTime >= now
  const startsSoon = (event: CalendarEvent): boolean =>
    namingAnchor !== null &&
    event.startTime > now &&
    event.startTime - TEN_MINUTES_MS <= namingAnchor &&
    namingAnchor < event.startTime

  const inWindow = events.filter(
    (event) => !event.isAllDay && (inProgress(event) || startsSoon(event))
  )

  // A copy the user declined (or the organizer cancelled) takes its other copies with it: a
  // colleague's calendar shows the same meeting as "not invited", and must not bring it back.
  const candidates: Candidate[] = []
  let sawDeclinedOrCancelled = false
  for (const members of collapseCopies(inWindow)) {
    const eligible = members.every(isEligibleMeeting)
    if (!eligible) {
      if (members.some(inProgress)) sawDeclinedOrCancelled = true
      continue
    }
    const autoRecord = members.some((member) => isAutoRecordEnabled(member))
    const ranked = members.map((member, order) => ({ member, order, rank: attendanceRank(member) }))
    const representative = [...ranked].sort((a, b) => {
      const byAuto = Number(isAutoRecordEnabled(b.member)) - Number(isAutoRecordEnabled(a.member))
      return byAuto || b.rank - a.rank || a.order - b.order
    })[0].member
    const first = members[0]
    candidates.push({
      event: representative,
      members,
      startsSoon: !inProgress(first),
      // A meeting that has not started yet never counts as an auto-record meeting.
      autoRecord: autoRecord && inProgress(first),
      agreement: members
        .map((member) => linkAgreement(member, appId))
        .reduce((best, current) =>
          AGREEMENT_SCORE[current] > AGREEMENT_SCORE[best] ? current : best
        ),
      rank: Math.max(...ranked.map((entry) => entry.rank)) as 1 | 2 | 3
    })
  }

  const diagnostics: SelectionDiagnostics = { mode, candidates: candidates.map(describeCandidate) }

  if (candidates.length === 0) {
    if (sawDeclinedOrCancelled) {
      return { kind: 'none', rule: 'declined_or_cancelled_only', diagnostics }
    }
    const onlyAllDay = events.some((event) => event.isAllDay && inProgress(event))
    return {
      kind: 'none',
      rule: onlyAllDay ? 'only_all_day_events' : 'no_in_progress_event',
      diagnostics
    }
  }

  const chosen = (candidate: Candidate, rule: SelectionRule): CalendarSelection => ({
    kind: 'chosen',
    event: candidate.event,
    rule,
    startsSoon: candidate.startsSoon,
    diagnostics
  })

  // Step 3: auto-record first, among meetings in progress only.
  const autoRecordPool = candidates.filter((candidate) => candidate.autoRecord)
  if (autoRecordPool.length > 0) {
    let pool = keepBest(autoRecordPool, (c) => AGREEMENT_SCORE[c.agreement])
    pool = keepBest(pool, (c) => c.rank)
    pool = keepBest(pool, (c) => c.event.startTime)
    const autoRecordMeeting = pool[0]
    const soon = candidates.filter((candidate) => candidate.startsSoon)
    if (soon.length === 1 && autoRecordMeeting.event.endTime - now <= TEN_MINUTES_MS) {
      return chosen(soon[0], 'auto_record_boundary')
    }
    return chosen(autoRecordMeeting, 'auto_record')
  }

  let pool = candidates
  if (pool.length === 1) return chosen(pool[0], 'only_candidate')

  pool = keepBest(pool, (c) => AGREEMENT_SCORE[c.agreement])
  if (pool.length === 1) return chosen(pool[0], 'app_evidence')

  pool = keepBest(pool, (c) => c.rank)
  if (pool.length === 1) return chosen(pool[0], 'attendance')

  const fresh = pool.filter(
    (c) => c.startsSoon || (c.event.startTime <= now && now - c.event.startTime <= TEN_MINUTES_MS)
  )
  if (
    fresh.length === 1 &&
    pool.every((c) => c === fresh[0] || c.event.endTime - now <= TEN_MINUTES_MS)
  ) {
    return chosen(fresh[0], 'boundary')
  }

  const ordered = [...pool].sort(
    (a, b) => b.event.startTime - a.event.startTime || a.event.id.localeCompare(b.event.id)
  )
  const ids = ordered.map((c) => c.event.id).sort()
  return {
    kind: 'ambiguous',
    candidates: ordered.map((c) => c.event),
    key: `ambiguous:${ids.join(',')}`,
    diagnostics
  }
}
