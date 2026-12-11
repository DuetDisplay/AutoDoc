import ElectronStoreModule from 'electron-store'
import type { AutoRecordMode, CalendarEvent } from '../../shared/types'

const Store =
  (ElectronStoreModule as unknown as { default?: typeof ElectronStoreModule }).default ??
  ElectronStoreModule

let _store: InstanceType<typeof Store> | null = null
function getStore(): InstanceType<typeof Store> {
  if (!_store) _store = new Store({ name: 'autodoc-auto-record' })
  return _store
}

// Keys: event IDs for 'once', recurring event IDs for 'series'
const ONCE_KEY = 'auto_record_once'
const SERIES_KEY = 'auto_record_series'
// The same series seen through different sources has a different recurring event ID in each,
// but one iCalendar UID. This remembers, per UID, the recurring event IDs known for the series,
// so a series choice made through one source still holds for occurrences that only another
// source lists. Missing in data saved before this existed, which then reads as empty.
const SERIES_UID_KEY = 'auto_record_series_uid'

/** What the resolver needs of an event; a `CalendarEvent` fits. */
export type AutoRecordEvent = Pick<CalendarEvent, 'id' | 'recurringEventId'> &
  Partial<Pick<CalendarEvent, 'iCalUid' | 'mergedFrom'>>

interface SeriesUidEntry {
  uid: string
  recurringEventIds: string[]
}

function getSet(key: string): Set<string> {
  const arr = getStore().get(key, []) as string[]
  return new Set(arr)
}

function saveSet(key: string, s: Set<string>): void {
  getStore().set(key, [...s])
}

function getUidMap(): Map<string, Set<string>> {
  const entries = getStore().get(SERIES_UID_KEY, []) as SeriesUidEntry[]
  return new Map(entries.map((entry) => [entry.uid, new Set(entry.recurringEventIds)]))
}

function saveUidMap(map: Map<string, Set<string>>): void {
  getStore().set(
    SERIES_UID_KEY,
    [...map].map(([uid, ids]) => ({ uid, recurringEventIds: [...ids] }))
  )
}

/** An iCalendar UID as compared across sources: trimmed and lowercased; empty means none. */
export function normalizeICalUid(uid: string | null | undefined): string | null {
  const normalized = uid?.trim().toLowerCase()
  return normalized ? normalized : null
}

/**
 * The UID that ties an event to a series in other sources. Only a recurring event has one:
 * a one-off event that shares a UID is not part of any series.
 */
function seriesUid(event: AutoRecordEvent): string | null {
  return event.recurringEventId != null ? normalizeICalUid(event.iCalUid) : null
}

/** The event and the duplicates removed in its favour: every copy a choice may be saved under. */
function copiesOf(event: AutoRecordEvent): Array<{ id: string; recurringEventId: string | null }> {
  return [event, ...(event.mergedFrom ?? [])].map((copy) => ({
    id: copy.id,
    recurringEventId: copy.recurringEventId
  }))
}

function recurringIdsOf(event: AutoRecordEvent): string[] {
  return copiesOf(event).flatMap((copy) => (copy.recurringEventId ? [copy.recurringEventId] : []))
}

/**
 * The recurring event IDs that belong to the event's own series, for filing under its UID: its
 * own, and those of removed copies that carried the same UID. A copy removed because it fell in
 * the same time slot may belong to another series (another UID, or none known): it still counts
 * for that one occurrence, but must not tie the two series together.
 */
function seriesIdsOf(event: AutoRecordEvent): string[] {
  const uid = seriesUid(event)
  if (!uid) return []
  const ids = event.recurringEventId ? [event.recurringEventId] : []
  for (const copy of event.mergedFrom ?? []) {
    if (copy.recurringEventId && normalizeICalUid(copy.iCalUid) === uid) {
      ids.push(copy.recurringEventId)
    }
  }
  return ids
}

export function setAutoRecord(
  eventId: string,
  recurringEventId: string | null,
  mode: AutoRecordMode
): void {
  const onceSet = getSet(ONCE_KEY)
  const seriesSet = getSet(SERIES_KEY)

  // Clear previous settings for this event
  onceSet.delete(eventId)
  if (recurringEventId) seriesSet.delete(recurringEventId)

  if (mode === 'once') {
    onceSet.add(eventId)
  } else if (mode === 'series' && recurringEventId) {
    seriesSet.add(recurringEventId)
  }

  saveSet(ONCE_KEY, onceSet)
  saveSet(SERIES_KEY, seriesSet)
}

export function getAutoRecordMode(
  eventId: string,
  recurringEventId: string | null
): AutoRecordMode {
  const onceSet = getSet(ONCE_KEY)
  if (onceSet.has(eventId)) return 'once'

  if (recurringEventId) {
    const seriesSet = getSet(SERIES_KEY)
    if (seriesSet.has(recurringEventId)) return 'series'
  }

  return 'off'
}

export function isAutoRecordEnabled(eventId: string, recurringEventId: string | null): boolean {
  return getAutoRecordMode(eventId, recurringEventId) !== 'off'
}

/**
 * Decides the mode for an event from its own keys, those of the copies removed in its favour,
 * and the UID of its series. A once choice counts for that occurrence only.
 */
export function getEventAutoRecordMode(event: AutoRecordEvent): AutoRecordMode {
  const copies = copiesOf(event)
  const onceSet = getSet(ONCE_KEY)
  if (copies.some((copy) => onceSet.has(copy.id))) return 'once'

  const seriesSet = getSet(SERIES_KEY)
  if (copies.some((copy) => copy.recurringEventId && seriesSet.has(copy.recurringEventId))) {
    return 'series'
  }
  const uid = seriesUid(event)
  return uid && getUidMap().has(uid) ? 'series' : 'off'
}

export function isEventAutoRecordEnabled(event: AutoRecordEvent): boolean {
  return getEventAutoRecordMode(event) !== 'off'
}

/**
 * Saves the series that `events` show under their UID: any recurring event whose own or
 * same-UID removed-copy key holds a series choice, or whose UID is already known, brings its recurring
 * event IDs into that UID's entry. Call this before resolving a list, so occurrences that
 * only one source lists, and views without the source the choice was made through, still
 * resolve to the series.
 */
export function learnAutoRecordSeries(events: readonly AutoRecordEvent[]): void {
  const seriesSet = getSet(SERIES_KEY)
  const uidMap = getUidMap()
  let changed = false
  for (const event of events) {
    const uid = seriesUid(event)
    if (!uid) continue
    const ids = seriesIdsOf(event)
    if (!uidMap.has(uid) && !ids.some((id) => seriesSet.has(id))) continue
    const known = uidMap.get(uid) ?? new Set<string>()
    for (const id of ids) {
      if (!known.has(id)) {
        known.add(id)
        changed = true
      }
    }
    if (!uidMap.has(uid)) {
      uidMap.set(uid, known)
      changed = true
    }
  }
  if (changed) saveUidMap(uidMap)
}

/**
 * Saves the user's choice for an event, for it and for the copies removed in its favour.
 * 'series' also records the series under its UID. 'off' and 'once' end the series choice
 * wherever it is stored: under the UID, under each recurring event ID known for that UID, and
 * under those of `knownEvents` (the events currently listed) that share the UID, and in any
 * UID entry that holds one of the IDs cleared, even when the event has no UID itself. Sources
 * that expose no UID (Microsoft, Local Outlook) gain no spreading from this: a series chosen on
 * a copy from another source does not reach occurrences only they list. Nothing is left that
 * could bring the series back on the next list.
 */
export function setEventAutoRecord(
  event: AutoRecordEvent,
  mode: AutoRecordMode,
  knownEvents: readonly AutoRecordEvent[] = []
): void {
  const onceSet = getSet(ONCE_KEY)
  const seriesSet = getSet(SERIES_KEY)
  const uidMap = getUidMap()
  const uid = seriesUid(event)
  const copies = copiesOf(event)

  for (const copy of copies) onceSet.delete(copy.id)

  if (mode === 'series') {
    for (const id of recurringIdsOf(event)) seriesSet.add(id)
    if (uid) uidMap.set(uid, new Set([...(uidMap.get(uid) ?? []), ...seriesIdsOf(event)]))
  } else {
    const cleared = new Set(recurringIdsOf(event))
    if (uid) {
      for (const other of knownEvents) {
        if (seriesUid(other) === uid) for (const id of recurringIdsOf(other)) cleared.add(id)
      }
      for (const id of uidMap.get(uid) ?? []) cleared.add(id)
      uidMap.delete(uid)
    }
    // The event may carry no UID of its own (an event with a removed copy from a source that
    // has one), or a copy merged by time slot may have a different UID. Either way, a UID entry
    // that holds any recurring ID being cleared belongs to the same series: drop it too and
    // clear what it holds, until nothing more is found. This deliberately also ends a different
    // series whose copy was merged with this one by time slot (identical start, end and title
    // across sources): that errs towards not recording, and it is the intended result when the
    // two are really the same meeting under mismatched UIDs.
    for (let grew = true; grew; ) {
      grew = false
      // A listed event that holds a cleared ID belongs to the series: so do all its IDs, which
      // may include a removed copy's even when the event has no UID of its own.
      for (const other of knownEvents) {
        const ids = recurringIdsOf(other)
        if (!ids.some((id) => cleared.has(id))) continue
        for (const id of ids) {
          if (cleared.has(id)) continue
          cleared.add(id)
          grew = true
        }
      }
      for (const [entryUid, ids] of uidMap) {
        if (![...ids].some((id) => cleared.has(id))) continue
        for (const id of ids) cleared.add(id)
        uidMap.delete(entryUid)
        grew = true
      }
    }
    for (const id of cleared) seriesSet.delete(id)
    if (mode === 'once') for (const copy of copies) onceSet.add(copy.id)
  }

  saveSet(ONCE_KEY, onceSet)
  saveSet(SERIES_KEY, seriesSet)
  saveUidMap(uidMap)
}
