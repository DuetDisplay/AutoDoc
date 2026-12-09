import { describe, expect, it } from 'vitest'
import {
  isEligibleMeeting,
  selectActiveCalendarEvent,
  selectCurrentMeeting,
  type CalendarSelection
} from '../calendar-selection'
import type { CalendarEvent } from '../types'

/** A time on the test day, "10:55" style. */
function at(clock: string): number {
  const [hours, minutes] = clock.split(':').map(Number)
  return Date.UTC(2026, 11, 8, hours, minutes)
}

function meeting(
  id: string,
  start: string,
  end: string,
  extra: Partial<CalendarEvent> = {}
): CalendarEvent {
  return {
    id,
    externalId: id,
    accountId: 'acct',
    provider: 'google',
    recurringEventId: null,
    title: `Meeting ${id}`,
    startTime: at(start),
    endTime: at(end),
    attendees: ['a@example.com', 'b@example.com'],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: 0,
    ...extra
  }
}

const ZOOM = 'https://zoom.us/j/1'
const TEAMS = 'https://teams.microsoft.com/l/meetup-join/x'

function prompt(
  events: CalendarEvent[],
  now: string,
  options: { appId?: string | null; autoRecord?: string[] } = {}
): CalendarSelection {
  return selectCurrentMeeting({
    events,
    now: at(now),
    appId: options.appId ?? null,
    isAutoRecordEnabled: (event) => (options.autoRecord ?? []).includes(event.id),
    namingAnchor: null
  })
}

function naming(
  events: CalendarEvent[],
  now: string,
  anchor: string,
  options: { appId?: string | null; autoRecord?: string[] } = {}
): CalendarSelection {
  return selectCurrentMeeting({
    events,
    now: at(now),
    appId: options.appId ?? null,
    isAutoRecordEnabled: (event) => (options.autoRecord ?? []).includes(event.id),
    namingAnchor: at(anchor)
  })
}

function chosenId(selection: CalendarSelection): string {
  expect(selection.kind).toBe('chosen')
  return selection.kind === 'chosen' ? selection.event.id : ''
}

function ambiguousIds(selection: CalendarSelection): string[] {
  expect(selection.kind).toBe('ambiguous')
  return selection.kind === 'ambiguous' ? selection.candidates.map((event) => event.id) : []
}

describe('isEligibleMeeting', () => {
  it('rejects all-day, cancelled and declined events only', () => {
    expect(isEligibleMeeting(meeting('a', '10:00', '11:00'))).toBe(true)
    expect(isEligibleMeeting(meeting('a', '10:00', '11:00', { isAllDay: true }))).toBe(false)
    expect(isEligibleMeeting(meeting('a', '10:00', '11:00', { isCancelled: true }))).toBe(false)
    expect(isEligibleMeeting(meeting('a', '10:00', '11:00', { selfResponse: 'declined' }))).toBe(
      false
    )
    for (const response of ['accepted', 'tentative', 'needs-action', 'not-invited', 'unknown']) {
      expect(
        isEligibleMeeting(
          meeting('a', '10:00', '11:00', {
            selfResponse: response as CalendarEvent['selfResponse']
          })
        )
      ).toBe(true)
    }
  })
})

describe('selectCurrentMeeting: nothing to choose', () => {
  it('reports no meeting in progress', () => {
    const selection = prompt(
      [meeting('a', '12:00', '13:00'), meeting('b', '08:00', '09:00')],
      '10:00'
    )
    expect(selection).toMatchObject({ kind: 'none', rule: 'no_in_progress_event' })
    expect(prompt([], '10:00')).toMatchObject({ kind: 'none', rule: 'no_in_progress_event' })
  })

  it('reports only all-day events', () => {
    const selection = prompt([meeting('a', '00:00', '23:59', { isAllDay: true })], '10:00')
    expect(selection).toMatchObject({ kind: 'none', rule: 'only_all_day_events' })
  })

  it('reports declined and cancelled meetings as such, not as nothing', () => {
    expect(
      prompt([meeting('a', '09:30', '10:30', { selfResponse: 'declined' })], '10:00')
    ).toMatchObject({ kind: 'none', rule: 'declined_or_cancelled_only' })
    expect(prompt([meeting('a', '09:30', '10:30', { isCancelled: true })], '10:00')).toMatchObject({
      kind: 'none',
      rule: 'declined_or_cancelled_only'
    })
    // An all-day event next to a declined meeting does not hide that the user declined it.
    expect(
      prompt(
        [
          meeting('a', '09:30', '10:30', { selfResponse: 'declined' }),
          meeting('b', '00:00', '23:59', { isAllDay: true })
        ],
        '10:00'
      )
    ).toMatchObject({ kind: 'none', rule: 'declined_or_cancelled_only' })
  })

  it('skips a declined or cancelled meeting when another one is running', () => {
    const selection = prompt(
      [
        meeting('declined', '09:00', '11:00', { selfResponse: 'declined' }),
        meeting('cancelled', '09:30', '10:30', { isCancelled: true }),
        meeting('real', '09:00', '10:30')
      ],
      '10:00'
    )
    expect(chosenId(selection)).toBe('real')
  })

  it('still counts a meeting in its last moment', () => {
    expect(chosenId(prompt([meeting('a', '10:00', '11:00')], '11:00'))).toBe('a')
    expect(chosenId(prompt([meeting('a', '11:00', '12:00')], '11:00'))).toBe('a')
  })

  it('does not count a meeting that has ended or not started', () => {
    expect(prompt([meeting('a', '10:01', '11:00')], '10:00').kind).toBe('none')
    expect(prompt([meeting('a', '09:00', '09:59')], '10:00').kind).toBe('none')
  })
})

describe('selectCurrentMeeting: copies of one meeting', () => {
  it('collapses copies that share an iCalendar UID and start', () => {
    const selection = prompt(
      [
        meeting('own', '10:00', '11:00', { iCalUid: 'uid-1', title: 'Planning' }),
        meeting('mac', '10:00', '11:00', {
          iCalUid: 'uid-1',
          title: 'Planning (copy)',
          provider: 'macos-calendar'
        })
      ],
      '10:30'
    )
    expect(selection.kind).toBe('chosen')
    expect(selection.diagnostics.candidates).toHaveLength(1)
    expect(selection.diagnostics.candidates[0].collapsedCopies).toBe(2)
  })

  it('collapses copies with the same start, end and link, or the same title when there is no link', () => {
    const sameLink = prompt(
      [
        meeting('a', '10:00', '11:00', { meetingUrl: `${ZOOM}/`, title: 'One' }),
        meeting('b', '10:00', '11:00', { meetingUrl: ZOOM.toUpperCase(), title: 'Two' })
      ],
      '10:30'
    )
    expect(sameLink.kind).toBe('chosen')
    const sameTitle = prompt(
      [
        meeting('a', '10:00', '11:00', { title: 'Standup' }),
        meeting('b', '10:00', '11:00', { title: ' standup ' })
      ],
      '10:30'
    )
    expect(sameTitle.kind).toBe('chosen')
    // Different links or titles are different meetings.
    expect(
      prompt(
        [
          meeting('a', '10:00', '11:00', { meetingUrl: ZOOM }),
          meeting('b', '10:00', '11:00', { meetingUrl: TEAMS })
        ],
        '10:30'
      ).kind
    ).toBe('ambiguous')
    expect(
      prompt(
        [
          meeting('a', '10:00', '11:00', { title: 'One' }),
          meeting('b', '10:00', '11:00', { title: 'Two' })
        ],
        '10:30'
      ).kind
    ).toBe('ambiguous')
  })

  it('keeps two occurrences of one series apart even though they share a UID', () => {
    const selection = prompt(
      [
        meeting('first', '10:00', '11:00', { iCalUid: 'series', title: 'A' }),
        meeting('second', '10:30', '11:30', { iCalUid: 'series', title: 'B' })
      ],
      '10:45'
    )
    expect(selection.kind).toBe('ambiguous')
  })

  it('ORs the auto-record flag over the copies and represents the group by the auto-record copy', () => {
    const copies = [
      meeting('teammate', '10:00', '11:00', { iCalUid: 'uid-1', selfResponse: 'accepted' }),
      meeting('mine', '10:00', '11:00', { iCalUid: 'uid-1', selfResponse: 'not-invited' })
    ]
    const other = meeting('other', '10:10', '10:50', { meetingUrl: TEAMS })
    // Auto-record is on for the copy that ranks worse: it still names the group and wins.
    const selection = prompt([...copies, other], '10:30', {
      appId: 'teams',
      autoRecord: ['mine']
    })
    expect(chosenId(selection)).toBe('mine')
    expect(selection).toMatchObject({ rule: 'auto_record' })
  })

  it('counts auto-record set on a declined copy when an accepted copy of the meeting survives', () => {
    const copies = [
      meeting('attended', '10:00', '11:00', { iCalUid: 'uid-1', selfResponse: 'accepted' }),
      meeting('declined', '10:00', '11:00', { iCalUid: 'uid-1', selfResponse: 'declined' })
    ]
    const later = meeting('later', '10:20', '11:00')
    // Auto-record is on only for the declined copy; the meeting is still the auto-record one.
    const selection = prompt([...copies, later], '10:30', { autoRecord: ['declined'] })
    expect(chosenId(selection)).toBe('attended')
    expect(selection).toMatchObject({ rule: 'auto_record' })
    // With no accepted copy the declined meeting is gone, auto-record or not.
    const gone = prompt([copies[1], later], '10:30', { autoRecord: ['declined'] })
    expect(chosenId(gone)).toBe('later')
  })

  it('ranks a group by its best copy and takes the best link agreement of its copies', () => {
    // The auto-record copy ranks worst, but the group still counts as a meeting the user attends.
    const grouped = prompt(
      [
        meeting('early', '10:00', '12:00', { title: 'Early' }),
        meeting('late-auto', '10:20', '12:00', { iCalUid: 'uid-1', selfResponse: 'not-invited' }),
        meeting('late-mine', '10:20', '12:00', { iCalUid: 'uid-1', selfResponse: 'accepted' })
      ],
      '10:30',
      { autoRecord: ['early', 'late-auto'] }
    )
    expect(chosenId(grouped)).toBe('late-auto')

    // One copy carries the link, the other does not: the group matches the app.
    const linked = prompt(
      [
        meeting('no-link', '10:00', '11:00', { iCalUid: 'uid-2', title: 'Planning' }),
        meeting('with-link', '10:00', '11:00', {
          iCalUid: 'uid-2',
          title: 'Planning',
          meetingUrl: ZOOM
        }),
        meeting('rival', '10:00', '11:00', { title: 'Rival' })
      ],
      '10:30',
      { appId: 'zoom' }
    )
    expect(linked).toMatchObject({ kind: 'chosen', rule: 'app_evidence' })
    expect(linked.kind === 'chosen' && linked.diagnostics.candidates[0].linkAgreement).toBe('match')
  })

  describe('declined and cancelled copies', () => {
    const copy = (id: string, extra: Partial<CalendarEvent>): CalendarEvent =>
      meeting(id, '10:00', '11:00', { iCalUid: 'uid-1', ...extra })

    it('keeps a meeting accepted on one account and declined on another', () => {
      for (const order of [
        ['work', 'home'],
        ['home', 'work']
      ]) {
        const copies = {
          work: copy('work', { selfResponse: 'accepted' }),
          home: copy('home', { selfResponse: 'declined' })
        }
        const selection = prompt(
          order.map((id) => copies[id as 'work' | 'home']),
          '10:30'
        )
        expect(chosenId(selection)).toBe('work')
        expect(selection.diagnostics.candidates[0].collapsedCopies).toBe(2)
      }
    })

    it.each([
      ['tentative', { selfResponse: 'tentative' as const }],
      ['organizer', { selfResponse: 'needs-action' as const, isOrganizer: true }]
    ])('keeps a meeting declined on one copy and %s on another', (_label, attended) => {
      const selection = prompt(
        [copy('declined', { selfResponse: 'declined' }), copy('kept', attended)],
        '10:30'
      )
      expect(chosenId(selection)).toBe('kept')
    })

    it('drops a meeting declined on one copy when the others are only needs-action, unknown or not invited', () => {
      for (const other of ['needs-action', 'unknown', 'not-invited'] as const) {
        const selection = prompt(
          [copy('declined', { selfResponse: 'declined' }), copy('other', { selfResponse: other })],
          '10:30'
        )
        expect(selection).toMatchObject({ kind: 'none', rule: 'declined_or_cancelled_only' })
      }
    })

    it('drops a meeting cancelled on any copy, even when another copy is accepted', () => {
      const selection = prompt(
        [
          copy('accepted', { selfResponse: 'accepted', isOrganizer: true }),
          copy('cancelled', { isCancelled: true })
        ],
        '10:30'
      )
      expect(selection).toMatchObject({ kind: 'none', rule: 'declined_or_cancelled_only' })
    })

    it('does not let a declined event hide a different event with the same title and time', () => {
      const selection = prompt(
        [
          meeting('declined', '10:00', '11:00', { title: 'Busy', selfResponse: 'declined' }),
          meeting('real', '10:00', '11:00', { title: 'Busy', selfResponse: 'accepted' })
        ],
        '10:30'
      )
      expect(chosenId(selection)).toBe('real')
      expect(selection.diagnostics.candidates[0].collapsedCopies).toBe(1)
      // The same holds for a cancelled one.
      expect(
        chosenId(
          prompt(
            [
              meeting('cancelled', '10:00', '11:00', { title: 'Busy', isCancelled: true }),
              meeting('real', '10:00', '11:00', { title: 'Busy' })
            ],
            '10:30'
          )
        )
      ).toBe('real')
    })

    it('still merges copies that share a link, whatever their answers', () => {
      const selection = prompt(
        [
          meeting('declined', '10:00', '11:00', { meetingUrl: ZOOM, selfResponse: 'declined' }),
          meeting('theirs', '10:00', '11:00', { meetingUrl: ZOOM, selfResponse: 'not-invited' })
        ],
        '10:30'
      )
      expect(selection).toMatchObject({ kind: 'none', rule: 'declined_or_cancelled_only' })
    })
  })

  it('lets a declined copy take the other copies of that meeting with it', () => {
    const selection = prompt(
      [
        meeting('mine', '10:00', '11:00', { iCalUid: 'uid-1', selfResponse: 'declined' }),
        meeting('colleague', '10:00', '11:00', { iCalUid: 'uid-1', selfResponse: 'not-invited' })
      ],
      '10:30'
    )
    expect(selection).toMatchObject({ kind: 'none', rule: 'declined_or_cancelled_only' })
  })

  it('represents a group by its best-attending copy when no copy is auto-record', () => {
    const selection = prompt(
      [
        meeting('colleague', '10:00', '11:00', { iCalUid: 'uid-1', selfResponse: 'not-invited' }),
        meeting('mine', '10:00', '11:00', { iCalUid: 'uid-1', selfResponse: 'accepted' })
      ],
      '10:30'
    )
    expect(chosenId(selection)).toBe('mine')
  })
})

describe('selectCurrentMeeting: auto-record first', () => {
  it('beats a better-matching link, because auto-record has first priority', () => {
    const selection = prompt(
      [
        meeting('auto', '10:00', '11:00', { meetingUrl: ZOOM }),
        meeting('teams', '10:15', '11:30', { meetingUrl: TEAMS })
      ],
      '10:30',
      { appId: 'teams', autoRecord: ['auto'] }
    )
    expect(selection).toMatchObject({ kind: 'chosen', rule: 'auto_record' })
    expect(chosenId(selection)).toBe('auto')
  })

  it('breaks a tie between auto-record meetings by link, then attendance, then latest start, never ambiguous', () => {
    const byLink = prompt(
      [
        meeting('zoom', '10:00', '11:00', { meetingUrl: ZOOM }),
        meeting('teams', '10:15', '11:00', { meetingUrl: TEAMS })
      ],
      '10:30',
      { appId: 'zoom', autoRecord: ['zoom', 'teams'] }
    )
    expect(chosenId(byLink)).toBe('zoom')

    const byAttendance = prompt(
      [
        meeting('not-invited', '10:15', '11:00', { selfResponse: 'not-invited' }),
        meeting('invited', '10:00', '11:00', { selfResponse: 'accepted' })
      ],
      '10:30',
      { autoRecord: ['not-invited', 'invited'] }
    )
    expect(chosenId(byAttendance)).toBe('invited')

    const byStart = prompt(
      [meeting('early', '10:00', '11:00'), meeting('late', '10:20', '11:00')],
      '10:30',
      { autoRecord: ['early', 'late'] }
    )
    expect(chosenId(byStart)).toBe('late')
  })

  it('names the auto-record meeting in the 10:30 case, though a Teams call joins at 10:52 and an 11:00 Teams meeting exists', () => {
    const selection = naming(
      [
        meeting('auto', '10:30', '11:30', { meetingUrl: ZOOM }),
        meeting('teams', '11:00', '12:00', { meetingUrl: TEAMS })
      ],
      '10:52',
      '10:52',
      { appId: 'teams', autoRecord: ['auto'] }
    )
    expect(selection).toMatchObject({ kind: 'chosen', rule: 'auto_record', startsSoon: false })
    expect(chosenId(selection)).toBe('auto')
  })

  it('never counts a meeting that has not started as an auto-record meeting', () => {
    // The in-progress meeting matches the call's app; the upcoming meeting is auto-record but
    // conflicts. If it counted as an auto-record meeting it would win and displace the match.
    const selection = naming(
      [
        meeting('running', '10:00', '12:00', { meetingUrl: ZOOM }),
        meeting('soon', '11:00', '12:00', { meetingUrl: TEAMS })
      ],
      '10:55',
      '10:55',
      { appId: 'zoom', autoRecord: ['soon'] }
    )
    expect(selection).toMatchObject({ kind: 'chosen', rule: 'app_evidence' })
    expect(chosenId(selection)).toBe('running')
  })
})

describe('selectCurrentMeeting: the next meeting names a call joined near its start', () => {
  const events = [
    meeting('auto', '10:00', '11:00', { meetingUrl: ZOOM }),
    meeting('next', '11:00', '12:00', { meetingUrl: TEAMS })
  ]

  it('names the next meeting when the auto-record meeting ends within 10 minutes and the call began within 10 minutes of the next start', () => {
    const selection = naming(events, '10:53', '10:53', { appId: 'teams', autoRecord: ['auto'] })
    expect(selection).toMatchObject({
      kind: 'chosen',
      rule: 'auto_record_boundary',
      startsSoon: true
    })
    expect(chosenId(selection)).toBe('next')
  })

  it('keeps the auto-record meeting when it ends more than 10 minutes away', () => {
    const longer = [meeting('auto', '10:00', '11:30'), meeting('next', '11:00', '12:00')]
    const selection = naming(longer, '10:53', '10:53', { autoRecord: ['auto'] })
    expect(selection).toMatchObject({ rule: 'auto_record' })
    expect(chosenId(selection)).toBe('auto')
  })

  it('keeps the auto-record meeting when the call began more than 10 minutes before the next start', () => {
    const selection = naming(events, '10:52', '10:49', { autoRecord: ['auto'] })
    expect(chosenId(selection)).toBe('auto')
  })

  it('keeps the auto-record meeting when two meetings start soon', () => {
    const selection = naming(
      [...events, meeting('also-next', '11:00', '11:30', { title: 'Another' })],
      '10:53',
      '10:53',
      { autoRecord: ['auto'] }
    )
    expect(chosenId(selection)).toBe('auto')
  })

  it('does not apply in prompt mode', () => {
    expect(chosenId(prompt(events, '10:53', { autoRecord: ['auto'] }))).toBe('auto')
  })

  describe('only a meeting the user attends can take the name', () => {
    const ending = meeting('auto', '10:00', '11:00')

    it('keeps the auto-record meeting when the only meeting starting soon is a block', () => {
      const selection = naming(
        [ending, meeting('block', '11:00', '12:00', { isBlock: true, title: 'Focus time' })],
        '10:55',
        '10:55',
        { autoRecord: ['auto'] }
      )
      expect(selection).toMatchObject({ kind: 'chosen', rule: 'auto_record' })
      expect(chosenId(selection)).toBe('auto')
    })

    it('keeps the auto-record meeting when the only meeting starting soon is a colleague\u2019s', () => {
      const selection = naming(
        [ending, meeting('theirs', '11:00', '12:00', { selfResponse: 'not-invited' })],
        '10:55',
        '10:55',
        { autoRecord: ['auto'] }
      )
      expect(selection).toMatchObject({ kind: 'chosen', rule: 'auto_record' })
      expect(chosenId(selection)).toBe('auto')
    })

    it('keeps the auto-record meeting when the only meeting starting soon is the user\u2019s own entry', () => {
      const selection = naming(
        [
          ending,
          meeting('lunch', '11:00', '12:00', {
            attendees: [],
            isOrganizer: true,
            selfResponse: 'accepted'
          })
        ],
        '10:55',
        '10:55',
        { autoRecord: ['auto'] }
      )
      expect(chosenId(selection)).toBe('auto')
    })

    it('still names the real next meeting when a block or a colleague\u2019s meeting starts then too', () => {
      const selection = naming(
        [
          ending,
          meeting('next', '11:00', '12:00', { selfResponse: 'accepted' }),
          meeting('block', '11:00', '12:00', { isBlock: true, title: 'Focus time' }),
          meeting('theirs', '11:00', '12:00', { selfResponse: 'not-invited', title: 'Theirs' })
        ],
        '10:55',
        '10:55',
        { autoRecord: ['auto'] }
      )
      expect(selection).toMatchObject({ kind: 'chosen', rule: 'auto_record_boundary' })
      expect(chosenId(selection)).toBe('next')
    })
  })
})

describe('selectCurrentMeeting: app evidence', () => {
  it('prefers match, then no link, then a conflicting link', () => {
    const matching = meeting('zoom', '10:00', '11:00', { meetingUrl: ZOOM })
    const unlinked = meeting('none', '10:00', '11:00', { title: 'Unlinked' })
    const conflicting = meeting('teams', '10:00', '11:00', { meetingUrl: TEAMS })

    expect(prompt([conflicting, unlinked, matching], '10:30', { appId: 'zoom' })).toMatchObject({
      kind: 'chosen',
      rule: 'app_evidence'
    })
    expect(chosenId(prompt([conflicting, unlinked, matching], '10:30', { appId: 'zoom' }))).toBe(
      'zoom'
    )
    expect(chosenId(prompt([conflicting, unlinked], '10:30', { appId: 'zoom' }))).toBe('none')
  })

  it('treats an unrecognised link like no link', () => {
    const selection = prompt(
      [
        meeting('vanity', '10:00', '11:00', { meetingUrl: 'https://go.example.com/call' }),
        meeting('plain', '10:00', '11:00', { title: 'Plain' })
      ],
      '10:30',
      { appId: 'zoom' }
    )
    expect(selection.kind).toBe('ambiguous')
  })

  it('does not weigh links when no app is known', () => {
    const selection = prompt(
      [
        meeting('zoom', '10:00', '11:00', { meetingUrl: ZOOM }),
        meeting('teams', '10:00', '11:00', { meetingUrl: TEAMS })
      ],
      '10:30'
    )
    expect(selection.kind).toBe('ambiguous')
  })

  it('names the window hint app too, such as Google Meet', () => {
    const selection = prompt(
      [
        meeting('meet', '10:00', '11:00', { meetingUrl: 'https://meet.google.com/abc-defg-hij' }),
        meeting('zoom', '10:00', '11:00', { meetingUrl: ZOOM })
      ],
      '10:30',
      { appId: 'google_meet' }
    )
    expect(chosenId(selection)).toBe('meet')
  })
})

describe('selectCurrentMeeting: attendance', () => {
  it('ranks a meeting the user is invited to over one on a colleague calendar', () => {
    const selection = prompt(
      [
        meeting('colleague', '10:00', '11:00', { selfResponse: 'not-invited', title: 'X' }),
        meeting('mine', '10:00', '11:00', { selfResponse: 'tentative', title: 'Y' })
      ],
      '10:30'
    )
    expect(selection).toMatchObject({ kind: 'chosen', rule: 'attendance' })
    expect(chosenId(selection)).toBe('mine')
  })

  it('treats a missing or unknown answer, and organizing, like being invited', () => {
    for (const extra of [
      {},
      { selfResponse: 'unknown' as const },
      { selfResponse: 'needs-action' as const },
      { isOrganizer: true, selfResponse: 'accepted' as const }
    ]) {
      const selection = prompt(
        [
          meeting('a', '10:00', '11:00', { ...extra, title: 'A' }),
          meeting('b', '10:00', '11:00', { selfResponse: 'accepted', title: 'B' })
        ],
        '10:30'
      )
      expect(selection.kind).toBe('ambiguous')
    }
  })

  it('de-ranks focus time, out of office and working location blocks', () => {
    for (const title of ['Focus time', 'Out of office', 'Home']) {
      const selection = prompt(
        [
          meeting('block', '09:00', '17:00', { isBlock: true, title, attendees: [] }),
          meeting('call', '10:00', '11:00')
        ],
        '10:30'
      )
      expect(chosenId(selection)).toBe('call')
    }
  })

  it('de-ranks the user’s own entry with nobody else invited and nothing to join', () => {
    const selection = prompt(
      [
        meeting('lunch', '10:00', '11:00', {
          attendees: [],
          isOrganizer: true,
          selfResponse: 'accepted'
        }),
        meeting('call', '10:00', '11:00', { title: 'Call' })
      ],
      '10:30'
    )
    expect(chosenId(selection)).toBe('call')
    // With a link it is a call of their own, not a placeholder.
    const withLink = prompt(
      [
        meeting('own-call', '10:00', '11:00', {
          attendees: [],
          isOrganizer: true,
          meetingUrl: ZOOM
        }),
        meeting('call', '10:00', '11:00', { title: 'Call' })
      ],
      '10:30'
    )
    expect(withLink.kind).toBe('ambiguous')
  })

  it('ranks a block over a meeting that is not the user’s', () => {
    const selection = prompt(
      [
        meeting('block', '09:00', '17:00', { isBlock: true }),
        meeting('colleague', '10:00', '11:00', { selfResponse: 'not-invited' })
      ],
      '10:30'
    )
    expect(chosenId(selection)).toBe('block')
  })

  it('weighs the link before attendance', () => {
    const selection = prompt(
      [
        meeting('match', '10:00', '11:00', { meetingUrl: ZOOM, selfResponse: 'not-invited' }),
        meeting('invited', '10:00', '11:00', { selfResponse: 'accepted', title: 'Other' })
      ],
      '10:30',
      { appId: 'zoom' }
    )
    expect(selection).toMatchObject({ rule: 'app_evidence' })
    expect(chosenId(selection)).toBe('match')
  })
})

describe('selectCurrentMeeting: the 10-minute boundary', () => {
  it('chooses the meeting that just started when the other is about to end', () => {
    // 10:00-11:00 ends in 2 minutes; 10:55-12:00 began 3 minutes ago.
    const selection = prompt(
      [meeting('ending', '10:00', '11:00'), meeting('new', '10:55', '12:00')],
      '10:58'
    )
    expect(selection).toMatchObject({ kind: 'chosen', rule: 'boundary' })
    expect(chosenId(selection)).toBe('new')
  })

  it('does not apply when the older meeting runs on for more than 10 minutes', () => {
    const selection = prompt(
      [meeting('long', '10:00', '11:30'), meeting('new', '10:55', '12:00')],
      '10:58'
    )
    expect(ambiguousIds(selection).sort()).toEqual(['long', 'new'])
  })

  it('does not apply when the newer meeting began more than 10 minutes ago', () => {
    const selection = prompt(
      [meeting('ending', '10:00', '10:58'), meeting('old', '10:35', '12:00')],
      '10:50'
    )
    expect(selection.kind).toBe('ambiguous')
  })

  it('does not apply when both meetings just started', () => {
    const selection = prompt(
      [meeting('a', '10:55', '12:00'), meeting('b', '10:56', '12:00')],
      '10:58'
    )
    expect(selection.kind).toBe('ambiguous')
  })

  it('chooses one meeting when it ends the minute the next begins', () => {
    const selection = prompt(
      [meeting('first', '10:00', '11:00'), meeting('second', '11:00', '12:00')],
      '11:00'
    )
    expect(chosenId(selection)).toBe('second')
  })
})

describe('selectCurrentMeeting: ties', () => {
  it('reports a true tie as ambiguous, with a key that ignores the input order', () => {
    const a = meeting('a', '10:00', '12:00', { title: 'A' })
    const b = meeting('b', '10:10', '12:00', { title: 'B' })
    const c = meeting('c', '10:20', '12:00', { title: 'C' })
    const forward = prompt([a, b, c], '10:30')
    const backward = prompt([c, b, a], '10:30')
    expect(forward).toMatchObject({ kind: 'ambiguous', key: 'ambiguous:a,b,c' })
    expect(backward).toMatchObject({ kind: 'ambiguous', key: 'ambiguous:a,b,c' })
    // Latest start first.
    expect(ambiguousIds(forward)).toEqual(['c', 'b', 'a'])
  })

  it('takes only the tied meetings into the tie', () => {
    const selection = prompt(
      [
        meeting('a', '10:00', '12:00', { title: 'A' }),
        meeting('b', '10:10', '12:00', { title: 'B' }),
        meeting('colleague', '10:20', '12:00', { selfResponse: 'not-invited', title: 'C' })
      ],
      '10:30'
    )
    expect(selection).toMatchObject({ kind: 'ambiguous', key: 'ambiguous:a,b' })
  })
})

describe('selectCurrentMeeting: naming mode', () => {
  it('names a call that began at 10:55 after the 11:00 meeting, though nothing is in progress', () => {
    const events = [meeting('eleven', '11:00', '12:00')]
    const selection = naming(events, '10:56', '10:55')
    expect(selection).toMatchObject({
      kind: 'chosen',
      rule: 'only_candidate',
      startsSoon: true
    })
    expect(chosenId(selection)).toBe('eleven')
    // Prompt mode never sees it: timing stays what it was.
    expect(prompt(events, '10:56')).toMatchObject({ kind: 'none', rule: 'no_in_progress_event' })
  })

  it('names the call after the meeting that starts soon when the running one is about to end', () => {
    const selection = naming(
      [meeting('ending', '10:00', '11:00'), meeting('eleven', '11:00', '12:00')],
      '10:55',
      '10:55'
    )
    expect(selection).toMatchObject({ kind: 'chosen', rule: 'boundary', startsSoon: true })
    expect(chosenId(selection)).toBe('eleven')
  })

  it('leaves a tie when the running meeting has long to go', () => {
    const selection = naming(
      [meeting('long', '10:00', '12:30'), meeting('eleven', '11:00', '12:00')],
      '10:55',
      '10:55'
    )
    expect(ambiguousIds(selection).sort()).toEqual(['eleven', 'long'])
  })

  it('does not pull in a meeting for a call already running 10:02 when the clock reaches 10:50', () => {
    const events = [meeting('running', '10:00', '12:00'), meeting('eleven', '11:00', '12:00')]
    const selection = naming(events, '10:50', '10:02')
    expect(chosenId(selection)).toBe('running')
    expect(selection.diagnostics.candidates.map((c) => c.startsSoon)).toEqual([false])
  })

  it('counts a meeting only when the call began inside its 10-minute window', () => {
    const events = [meeting('eleven', '11:00', '12:00')]
    expect(naming(events, '10:51', '10:50').kind).toBe('chosen')
    expect(naming(events, '10:51', '10:49').kind).toBe('none')
    // A call that began after the start is a call inside the meeting, handled as in progress.
    expect(naming(events, '11:05', '11:01')).toMatchObject({ kind: 'chosen', startsSoon: false })
  })

  it('does not count a meeting for a call that began after its start', () => {
    // The anchor is later than the clock (clock skew): it can never put the call inside the
    // 10 minutes before the meeting.
    expect(naming([meeting('eleven', '11:00', '12:00')], '10:59', '11:01').kind).toBe('none')
  })

  it('does not name a call after a declined, cancelled or all-day meeting that starts soon', () => {
    for (const extra of [
      { selfResponse: 'declined' as const },
      { isCancelled: true },
      { isAllDay: true }
    ]) {
      expect(naming([meeting('eleven', '11:00', '12:00', extra)], '10:56', '10:55').kind).toBe(
        'none'
      )
    }
  })

  it('weighs a starts-soon meeting against the running ones by link', () => {
    const selection = naming(
      [
        meeting('running', '10:00', '12:30', { meetingUrl: ZOOM }),
        meeting('eleven', '11:00', '12:00', { meetingUrl: TEAMS })
      ],
      '10:55',
      '10:55',
      { appId: 'teams' }
    )
    expect(selection).toMatchObject({ kind: 'chosen', rule: 'app_evidence', startsSoon: true })
    expect(chosenId(selection)).toBe('eleven')
  })
})

describe('selectCurrentMeeting: prompt mode', () => {
  it('ignores meetings that have not started', () => {
    const events = [meeting('eleven', '11:00', '12:00'), meeting('now', '10:00', '12:00')]
    const selection = prompt(events, '10:56')
    expect(chosenId(selection)).toBe('now')
    expect(selection.diagnostics.mode).toBe('prompt')
  })
})

describe('selectCurrentMeeting: diagnostics', () => {
  it('describes each candidate with enums, flags and counts only', () => {
    const selection = naming(
      [
        meeting('running', '10:00', '12:30', {
          meetingUrl: ZOOM,
          selfResponse: 'accepted',
          isOrganizer: true
        }),
        meeting('soon', '11:00', '12:00', { meetingUrl: TEAMS, isBlock: true })
      ],
      '10:55',
      '10:55',
      { appId: 'zoom' }
    )
    expect(selection.diagnostics).toEqual({
      mode: 'naming',
      candidates: [
        {
          selfResponse: 'accepted',
          isOrganizer: true,
          isBlock: false,
          linkAgreement: 'match',
          startsSoon: false,
          autoRecord: false,
          collapsedCopies: 1
        },
        {
          selfResponse: 'unknown',
          isOrganizer: null,
          isBlock: true,
          linkAgreement: 'conflict',
          startsSoon: true,
          autoRecord: false,
          collapsedCopies: 1
        }
      ]
    })
  })
})

describe('selectActiveCalendarEvent (prompt-mode wrapper)', () => {
  it('picks auto-record first and ignores all-day events', () => {
    const events = [
      meeting('early', '10:00', '11:00'),
      meeting('late', '10:20', '11:00'),
      meeting('auto', '10:10', '11:00', { autoRecord: 'once' }),
      meeting('allday', '00:00', '23:59', { isAllDay: true })
    ]
    expect(selectActiveCalendarEvent(events, at('10:30'))?.id).toBe('auto')
    expect(selectActiveCalendarEvent([events[3]], at('10:30'))).toBeNull()
  })

  it('returns null for an ambiguous choice instead of guessing the latest start', () => {
    const tie = [meeting('early', '10:00', '11:00'), meeting('late', '10:20', '11:00')]
    expect(prompt(tie, '10:30').kind).toBe('ambiguous')
    expect(selectActiveCalendarEvent(tie, at('10:30'))).toBeNull()
  })

  it('returns the meeting the evidence settles, skips declined ones and never a meeting that has not started', () => {
    const settled = [
      meeting('declined', '10:00', '11:00', { selfResponse: 'declined' }),
      meeting('attended', '10:00', '11:00', { selfResponse: 'accepted' }),
      meeting('soon', '10:35', '11:30')
    ]
    expect(selectActiveCalendarEvent(settled, at('10:30'))?.id).toBe('attended')
    expect(selectActiveCalendarEvent([settled[2]], at('10:30'))).toBeNull()
    // Its auto-record callback is honoured.
    expect(
      selectActiveCalendarEvent(
        [meeting('a', '10:00', '11:00'), meeting('b', '10:00', '11:00', { title: 'B' })],
        at('10:30'),
        (event) => event.id === 'b'
      )?.id
    ).toBe('b')
  })
})
