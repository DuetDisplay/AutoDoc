import { linkAgreement, type LinkAgreement } from './meeting-app'
import type { CalendarEvent } from './types'

const TEN_MINUTES_MS = 10 * 60_000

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
  /** The copies that count: a copy the user declined is left out when another copy is attended. */
  members: CalendarEvent[]
  /** How many copies of the meeting were merged, declined ones included. */
  copies: number
  /** Earliest start and latest end over the members. */
  start: number
  end: number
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
 * the start tells the occurrences apart), or the same start, end and link, or, with no link, the
 * same start, end and title. A declined or cancelled event never merges by title alone: two
 * different "Busy" events in one slot are not copies, and one's decline must not hide the other.
 */
function collapseKeys(event: CalendarEvent): string[] {
  const keys: string[] = []
  if (event.iCalUid) keys.push(`uid:${event.iCalUid}:${event.startTime}`)
  const link = normalizedLink(event.meetingUrl)
  if (link) keys.push(`same:${event.startTime}:${event.endTime}:link:${link}`)
  else if (isEligibleMeeting(event)) {
    keys.push(`same:${event.startTime}:${event.endTime}:title:${event.title.trim().toLowerCase()}`)
  }
  return keys
}

/** The user attends: accepted, tentative or organizing. A declined copy cannot override that. */
const isAttending = (event: CalendarEvent): boolean =>
  event.isOrganizer === true ||
  event.selfResponse === 'accepted' ||
  event.selfResponse === 'tentative'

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
    selfResponse: candidate.event.selfResponse ?? 'unknown',
    isOrganizer: candidate.event.isOrganizer ?? null,
    isBlock: candidate.event.isBlock === true,
    linkAgreement: candidate.agreement,
    startsSoon: candidate.startsSoon,
    autoRecord: candidate.autoRecord,
    collapsedCopies: candidate.copies
  }
}

/**
 * Picks the meeting the call or recording belongs to, from evidence rather than from the
 * latest start alone. Steps, in order:
 * 1. Candidates: eligible meetings in progress (naming mode also: meetings the call began
 *    within 10 minutes of).
 * 2. Copies of one meeting collapse; the auto-record flag is on if any copy has it. A cancelled
 *    copy removes the meeting; a declined one does too unless another copy is attended.
 * 3. Auto-record comes first, among meetings in progress. The only exception is naming
 *    mode: the auto-record meeting ends within 10 minutes and the call began within 10 minutes
 *    of the start of exactly one later meeting the user attends (not a block, not a colleague's
 *    meeting). Then that meeting names the call.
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

  // A cancelled copy removes its meeting. A declined copy does too, unless another copy of the
  // same meeting is attended (accepted on one account, declined on another): then only the
  // declined copy is left out. Either way a colleague's "not invited" copy cannot bring back a
  // meeting the user declined.
  const candidates: Candidate[] = []
  let sawDeclinedOrCancelled = false
  for (const copies of collapseCopies(inWindow)) {
    const members = copies.filter((copy) => copy.selfResponse !== 'declined')
    const dropped =
      copies.some((copy) => copy.isCancelled) ||
      (members.length < copies.length && !members.some(isAttending))
    if (dropped || members.length === 0) {
      if (copies.some(inProgress)) sawDeclinedOrCancelled = true
      continue
    }
    const ranked = members.map((member, order) => ({ member, order, rank: attendanceRank(member) }))
    const representative = [...ranked].sort((a, b) => {
      const byAuto = Number(isAutoRecordEnabled(b.member)) - Number(isAutoRecordEnabled(a.member))
      return byAuto || b.rank - a.rank || a.order - b.order
    })[0].member
    const start = Math.min(...members.map((member) => member.startTime))
    const end = Math.max(...members.map((member) => member.endTime))
    // The meeting is in progress when any copy is; a meeting that has not started yet never
    // counts as an auto-record meeting. The flag is on when any copy of the meeting has it, a
    // copy the user declined on another account included: the choice belongs to the meeting.
    const running = members.some(inProgress)
    candidates.push({
      event: representative,
      members,
      copies: copies.length,
      start,
      end,
      startsSoon: !running,
      autoRecord: running && copies.some((copy) => isAutoRecordEnabled(copy)),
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
    pool = keepBest(pool, (c) => c.start)
    const autoRecordMeeting = pool[0]
    // Only a meeting the user attends can take the name from the auto-record meeting: a focus
    // block or a colleague's meeting that starts at 11:00 never does, and neither makes the
    // count of next meetings ambiguous.
    const soon = candidates.filter((candidate) => candidate.startsSoon && candidate.rank === 3)
    if (soon.length === 1 && autoRecordMeeting.end - now <= TEN_MINUTES_MS) {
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
    (c) => c.startsSoon || (c.start <= now && now - c.start <= TEN_MINUTES_MS)
  )
  if (fresh.length === 1 && pool.every((c) => c === fresh[0] || c.end - now <= TEN_MINUTES_MS)) {
    return chosen(fresh[0], 'boundary')
  }

  const ordered = [...pool].sort(
    (a, b) => b.start - a.start || a.event.id.localeCompare(b.event.id)
  )
  const ids = ordered.map((c) => c.event.id).sort()
  return {
    kind: 'ambiguous',
    candidates: ordered.map((c) => c.event),
    key: `ambiguous:${ids.join(',')}`,
    diagnostics
  }
}

/**
 * The meeting in progress, for callers with no evidence about the call: prompt mode with no app.
 * Auto-record meetings come first, then the evidence the events themselves carry. Returns null
 * when nothing is in progress or the choice is ambiguous, so a caller never guesses; the manual
 * Record chooser asks the user instead. It never returns a meeting that has not started yet.
 */
export function selectActiveCalendarEvent(
  events: CalendarEvent[],
  now: number,
  isAutoRecordEnabled: (event: CalendarEvent) => boolean = (event) => event.autoRecord !== 'off',
  appId: string | null = null
): CalendarEvent | null {
  const selection = selectCurrentMeeting({
    events,
    now,
    appId,
    isAutoRecordEnabled,
    namingAnchor: null
  })
  return selection.kind === 'chosen' ? selection.event : null
}
