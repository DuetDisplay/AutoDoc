import { describe, it, expect } from 'vitest'
import {
  buildAutoRecordSelectionContext,
  buildCurrentMeetingContext,
  buildPickedMeetingContext,
  buildRecordingSelectionContext,
  buildRecordingTrackingContext,
  chooseAutoRecordSource,
  detectMeetingWindow,
  inferMeetingAppHintFromSources,
  GENERIC_APP_WINDOW_PENALTY,
  HIGH_CONFIDENCE_SCORE_GAP
} from '../window-detection'
import { findActiveCalendarEvent } from '../window-detection'
import { createCalendarEvent } from '../../test/fixtures'
import type { CurrentMeetingSelection, RecordingSource } from '../../../../shared/types'

function answer(overrides: Partial<CurrentMeetingSelection>): CurrentMeetingSelection {
  return {
    kind: 'none',
    key: 'none:test',
    eventId: null,
    candidates: [],
    calendarLink: 'unknown',
    needsWindowHint: false,
    ...overrides
  }
}

describe('detectMeetingWindow', () => {
  it('ignores all-day blocks, prefers auto-record, and names nothing when two meetings tie', () => {
    const now = Date.now()
    const timed = createCalendarEvent({
      id: 'auto',
      autoRecord: 'once',
      startTime: now - 120_000,
      endTime: now + 60_000
    })
    const later = createCalendarEvent({
      id: 'later',
      autoRecord: 'off',
      startTime: now - 60_000,
      endTime: now + 120_000
    })
    const allDay = { ...timed, id: 'home', isAllDay: true }
    expect(findActiveCalendarEvent([allDay, later, timed], now)?.id).toBe('auto')
    expect(findActiveCalendarEvent([allDay], now)).toBeNull()
    // Two meetings and nothing to tell them apart: ask, do not guess the later start.
    expect(
      findActiveCalendarEvent(
        [timed, later].map((event) => ({ ...event, autoRecord: 'off' })),
        now
      )
    ).toBeNull()
  })
  const sources: RecordingSource[] = [
    { id: 'w:1', name: 'Zoom Meeting - Sprint Planning', thumbnailDataUrl: '' },
    { id: 'w:2', name: 'Visual Studio Code', thumbnailDataUrl: '' },
    { id: 'w:3', name: 'Google Chrome - meet.google.com/abc-defg-hij', thumbnailDataUrl: '' },
    { id: 's:0', name: 'Entire Screen', thumbnailDataUrl: '' }
  ]

  it('prefers the strongest meeting window candidate', () => {
    // Without a hint the native call window (70) and the browser meet window (70: the browser
    // bonus no longer stacks on a meeting-pattern match) tie, so the picker decides.
    expect(detectMeetingWindow(sources)).toBeNull()
    const hinted = chooseAutoRecordSource(sources, {
      eventId: null,
      recurringEventId: null,
      providerHint: 'google_meet'
    })
    expect(hinted.source?.id).toBe('w:3')
  })

  it('detects Google Meet in browser', () => {
    const noZoom = sources.filter((s) => !s.name.includes('Zoom'))
    const result = detectMeetingWindow(noZoom)
    expect(result).not.toBeNull()
    expect(result!.id).toBe('w:3')
  })

  it('returns null when no meeting window found', () => {
    const noMeeting = [
      { id: 'w:2', name: 'Visual Studio Code', thumbnailDataUrl: '' },
      { id: 's:0', name: 'Entire Screen', thumbnailDataUrl: '' }
    ]
    const result = detectMeetingWindow(noMeeting)
    expect(result).toBeNull()
  })

  it('detects Teams window', () => {
    const teams: RecordingSource[] = [
      { id: 'w:5', name: 'Microsoft Teams - Meeting', thumbnailDataUrl: '' }
    ]
    const result = detectMeetingWindow(teams)
    expect(result).not.toBeNull()
    expect(result!.id).toBe('w:5')
  })

  it.each([
    [
      { id: 'w:overlay', name: 'Slack', thumbnailDataUrl: '' },
      {
        id: 'w:huddle',
        name: 'Huddle: #product - AutoDoc - Slack',
        thumbnailDataUrl: ''
      }
    ],
    [
      {
        id: 'w:huddle',
        name: 'Huddle: #product - AutoDoc - Slack',
        thumbnailDataUrl: ''
      },
      { id: 'w:overlay', name: 'Slack', thumbnailDataUrl: '' }
    ]
  ])('prefers a Slack Huddle over the generic Slack shell in either source order', (...ordered) => {
    const selection = chooseAutoRecordSource(ordered, {
      eventId: null,
      recurringEventId: null,
      providerHint: 'slack'
    })

    expect(selection.source?.id).toBe('w:huddle')
    expect(selection.confidence).toBe('high')
  })

  it('does not let a stale remembered generic Slack name override a Huddle', () => {
    const selection = chooseAutoRecordSource(
      [
        { id: 'w:overlay', name: 'Slack', thumbnailDataUrl: '' },
        {
          id: 'w:huddle',
          name: 'Huddle: #product - AutoDoc - Slack',
          thumbnailDataUrl: ''
        }
      ],
      {
        eventId: null,
        recurringEventId: null,
        providerHint: 'slack'
      },
      {
        sourceId: 'w:stale',
        sourceName: 'Slack',
        updatedAt: Date.now()
      }
    )

    expect(selection.source?.id).toBe('w:huddle')
    expect(selection.method).toBe('meeting_pattern')
  })

  it('keeps an exact remembered source ID stronger than title ranking', () => {
    const selection = chooseAutoRecordSource(
      [
        { id: 'w:overlay', name: 'Slack', thumbnailDataUrl: '' },
        {
          id: 'w:huddle',
          name: 'Huddle: #product - AutoDoc - Slack',
          thumbnailDataUrl: ''
        }
      ],
      {
        eventId: null,
        recurringEventId: null,
        providerHint: 'slack'
      },
      {
        sourceId: 'w:overlay',
        sourceName: 'Slack',
        updatedAt: Date.now()
      }
    )

    expect(selection.source?.id).toBe('w:overlay')
    expect(selection.method).toBe('remembered_source')
    expect(selection.confidence).toBe('high')
  })

  it('treats an unresolved top-score tie as ambiguous', () => {
    const selection = chooseAutoRecordSource([
      { id: 'w:slack', name: 'Slack', thumbnailDataUrl: '' },
      { id: 'w:zoom', name: 'Zoom', thumbnailDataUrl: '' }
    ])

    expect(selection.source).toBeNull()
    expect(selection.confidence).toBe('none')
    expect(selection.method).toBe('none')
  })

  it('ignores screen sources', () => {
    const screenOnly: RecordingSource[] = [
      { id: 'screen:0', name: 'Zoom Entire Screen', thumbnailDataUrl: '' }
    ]
    const result = detectMeetingWindow(screenOnly)
    expect(result).toBeNull()
  })

  it('detects Google Meet via "Meet - " title pattern', () => {
    const safari: RecordingSource[] = [
      { id: 'w:10', name: 'Meet - abc-defg-hij', thumbnailDataUrl: '' },
      { id: 'screen:0', name: 'Entire Screen', thumbnailDataUrl: '' }
    ]
    const result = detectMeetingWindow(safari)
    expect(result).not.toBeNull()
    expect(result!.id).toBe('w:10')
  })

  it('falls back to browser window when no meeting pattern matches', () => {
    const browserOnly: RecordingSource[] = [
      { id: 'w:20', name: 'Safari', thumbnailDataUrl: '' },
      { id: 'w:21', name: 'Visual Studio Code', thumbnailDataUrl: '' },
      { id: 'screen:0', name: 'Entire Screen', thumbnailDataUrl: '' }
    ]
    const result = detectMeetingWindow(browserOnly)
    expect(result).not.toBeNull()
    expect(result!.id).toBe('w:20')
  })

  it('marks manual screen recording without meeting context as general intent', () => {
    const context = buildRecordingTrackingContext(
      { id: 'screen:0', name: 'Entire Screen', thumbnailDataUrl: '' },
      null
    )

    expect(context.recordingIntent).toBe('general')
    expect(context.meetingSourceId).toBeNull()
    expect(context.providerId).toBeNull()
  })

  it('marks manual meeting window recording as meeting intent', () => {
    const context = buildRecordingTrackingContext(
      { id: 'w:5', name: 'Microsoft Teams - Meeting', thumbnailDataUrl: '' },
      null
    )

    expect(context.recordingIntent).toBe('meeting')
    expect(context.meetingSourceId).toBe('w:5')
    expect(context.providerId).toBe('teams')
  })

  describe('calendar link', () => {
    const source: RecordingSource = { id: 'w:5', name: 'Zoom Meeting', thumbnailDataUrl: '' }

    it('carries the main process choice from the auto-record payload into the tracking context', () => {
      const selection = buildAutoRecordSelectionContext({
        providerId: 'zoom',
        hasCalendarEvent: true,
        requestId: 1,
        eventId: 'evt-11',
        recurringEventId: null,
        calendarLink: 'event',
        eventChoice: 'user_picked'
      })
      expect(buildRecordingTrackingContext(source, null, selection, 'auto_record')).toMatchObject({
        selectionEventId: 'evt-11',
        calendarLink: 'event',
        eventChoice: 'user_picked'
      })
    })

    it('carries "none" so the recording is saved with no event', () => {
      const selection = buildAutoRecordSelectionContext({
        providerId: 'zoom',
        hasCalendarEvent: false,
        requestId: 2,
        eventId: null,
        recurringEventId: null,
        calendarLink: 'none',
        eventChoice: 'user_picked'
      })
      expect(buildRecordingTrackingContext(source, null, selection, 'auto_record')).toMatchObject({
        selectionEventId: null,
        calendarLink: 'none'
      })
    })

    it('fallback: with no answer from main, a manual recording stays unlinked and is matched by start time', () => {
      const event = createCalendarEvent({ id: 'evt-12' })
      expect(
        buildRecordingTrackingContext(source, null, buildRecordingSelectionContext(event))
      ).not.toHaveProperty('calendarLink')
      expect(
        buildRecordingTrackingContext(source, null, buildRecordingSelectionContext(null))
      ).not.toHaveProperty('calendarLink')
      expect(buildRecordingTrackingContext(source, null)).not.toHaveProperty('calendarLink')
    })

    it('a chosen meeting from main links the recording to that event', () => {
      const event = createCalendarEvent({
        id: 'evt-13',
        recurringEventId: 'series-13',
        meetingUrl: 'https://us02web.zoom.us/j/123'
      })
      const context = buildCurrentMeetingContext(answer({ kind: 'chosen', eventId: 'evt-13' }), [
        event
      ])
      expect(context).toEqual({
        eventId: 'evt-13',
        recurringEventId: 'series-13',
        providerHint: 'zoom',
        calendarLink: 'event',
        eventChoice: 'evidence'
      })
      expect(buildRecordingTrackingContext(source, null, context!)).toMatchObject({
        selectionEventId: 'evt-13',
        calendarLink: 'event'
      })
    })

    it('a meeting main picked for a preferred series is marked as such', () => {
      const event = createCalendarEvent({ id: 'evt-14', recurringEventId: 'series-14' })
      const context = buildCurrentMeetingContext(
        answer({ kind: 'chosen', eventId: 'evt-14', eventChoice: 'preferred_series' }),
        [event]
      )
      expect(context).toMatchObject({ eventId: 'evt-14', eventChoice: 'preferred_series' })
      expect(buildRecordingTrackingContext(source, null, context!)).toMatchObject({
        selectionEventId: 'evt-14',
        eventChoice: 'preferred_series'
      })
    })

    it('"none" from main records with no event, and "unknown" stays start-time named', () => {
      const none = buildCurrentMeetingContext(answer({ kind: 'none', calendarLink: 'none' }), [])
      expect(buildRecordingTrackingContext(source, null, none!)).toMatchObject({
        selectionEventId: null,
        calendarLink: 'none'
      })
      const unknown = buildCurrentMeetingContext(
        answer({ kind: 'none', calendarLink: 'unknown' }),
        []
      )
      expect(unknown).toEqual({ eventId: null, recurringEventId: null, providerHint: null })
      expect(buildRecordingTrackingContext(source, null, unknown!)).not.toHaveProperty(
        'calendarLink'
      )
    })

    it('an ambiguous answer needs the question, so it builds no context', () => {
      expect(
        buildCurrentMeetingContext(answer({ kind: 'ambiguous', calendarLink: 'ask' }), [])
      ).toBeNull()
    })

    it('a picked meeting is saved as the user\'s pick, "None of these" as no event', () => {
      const picked = buildPickedMeetingContext(
        { id: 'evt-14', title: 'Synthetic', startTime: 1, meetingUrl: 'https://meet.google.com/x' },
        []
      )
      expect(buildRecordingTrackingContext(source, null, picked)).toMatchObject({
        selectionEventId: 'evt-14',
        calendarLink: 'event',
        eventChoice: 'user_picked'
      })
      expect(picked.providerHint).toBe('google_meet')
      expect(
        buildRecordingTrackingContext(source, null, buildPickedMeetingContext(null, []))
      ).toMatchObject({ selectionEventId: null, calendarLink: 'none', eventChoice: 'user_picked' })
    })
  })

  describe('manual Record between back-to-back meetings (10:58)', () => {
    const source: RecordingSource = { id: 'w:1', name: 'Zoom Meeting', thumbnailDataUrl: '' }
    const now = Date.now()
    // A 10:00-11:00 ends in 2 minutes; B starts at 11:00, in 2 minutes.
    const ending = createCalendarEvent({
      id: 'ending',
      startTime: now - 58 * 60_000,
      endTime: now + 2 * 60_000
    })
    const next = createCalendarEvent({
      id: 'next',
      startTime: now + 2 * 60_000,
      endTime: now + 62 * 60_000
    })

    it("names the next meeting from main's answer, with a link, instead of the one that is ending", () => {
      const context = buildCurrentMeetingContext(answer({ kind: 'chosen', eventId: 'next' }), [
        ending,
        next
      ])
      expect(buildRecordingTrackingContext(source, null, context!)).toMatchObject({
        selectionEventId: 'next',
        calendarLink: 'event'
      })
    })

    it('fallback only: with no answer from main the renderer still sees the ending meeting, and saves no link', () => {
      const active = findActiveCalendarEvent([ending, next], now)
      expect(active?.id).toBe('ending')
      expect(
        buildRecordingTrackingContext(source, null, buildRecordingSelectionContext(active))
      ).not.toHaveProperty('calendarLink')
    })
  })

  describe('Slack huddle versus main window', () => {
    const slackContext = { eventId: 'e', recurringEventId: null, providerHint: 'slack' }
    const slack = (id: string, name: string): RecordingSource => ({
      id,
      name,
      thumbnailDataUrl: ''
    })

    it('picks the huddle window over the DM window with high confidence', () => {
      const result = chooseAutoRecordSource(
        [
          slack('w:1', 'Walterio - Duet Display - Slack'),
          slack('w:2', 'Walterio (DM) - Duet Display - Slack')
        ],
        slackContext
      )
      expect(result.source?.id).toBe('w:1')
      expect(result.confidence).toBe('high')
      expect(result.bestScore).toBeGreaterThan(result.secondBestScore ?? 0)
    })

    it('demotes any parenthesised view marker, case-insensitively', () => {
      for (const marker of ['(Channel)', '(Private Channel)', '(Group DM)', '(dm)']) {
        const result = chooseAutoRecordSource(
          [slack('w:1', `general ${marker} - Acme - Slack`), slack('w:2', 'Jamal - Acme - Slack')],
          slackContext
        )
        expect(result.source?.id).toBe('w:2')
        expect(result.confidence).toBe('high')
      }
    })

    it('stays ambiguous when both windows are main-window views', () => {
      const result = chooseAutoRecordSource(
        [
          slack('w:1', 'Jamal (DM) - Acme - Slack'),
          slack('w:2', 'general (Channel) - Acme - Slack')
        ],
        slackContext
      )
      expect(result.source).toBeNull()
    })

    it('stays ambiguous for two indistinguishable windows', () => {
      const result = chooseAutoRecordSource(
        [slack('w:1', 'Jamal - Duet Display - Slack'), slack('w:2', 'Jamal - Other - Slack')],
        slackContext
      )
      expect(result.source).toBeNull()
    })

    it('does not treat the Huddles view as a huddle window', () => {
      const result = chooseAutoRecordSource(
        [slack('w:1', 'Huddles - Acme - Slack'), slack('w:2', 'Huddle with Jamal - Acme - Slack')],
        slackContext
      )
      expect(result.source?.id).toBe('w:2')
      expect(result.confidence).toBe('high')
    })

    describe('real Slack titles', () => {
      const MAIN = 'autodoc-social-radar (Channel) - AutoDocTest - Slack'
      const MAIN_HOME = 'autodoc-social-radar (Channel) - AutoDocTest - Slack [Main] 🏠'
      const MAIN_HOME_AUDIO = 'autodoc-social-radar (Channel) - AutoDocTest - Slack [Main] 🏠🔊'
      const MAIN_MARKER_ONLY = 'AutoDocTest - Slack [Main] 🏠'
      const HUDDLE = 'autodoc-social-radar - AutoDocTest - 1 new item - Slack'
      const MAC_PREVIEW = '- AutoDocTest - 1 new item - Slack'
      const WINDOWS_PREVIEW = '- AutodocTest2 - Slack'
      const HUDDLES_VIEW = 'Huddles - AutodocTest2 - Slack'

      it.each([MAIN, MAIN_HOME, MAIN_HOME_AUDIO, MAIN_MARKER_ONLY])(
        'never picks the main window with high confidence when it is alone: %s',
        (title) => {
          const result = chooseAutoRecordSource([slack('w:main', title)], slackContext)
          expect(result.confidence).not.toBe('high')
          expect(result.candidates[0].slackMainWindowName).toBe(true)
          // It is still offered so the picker can suggest it.
          expect(result.source?.id).toBe('w:main')
        }
      )

      it.each([MAC_PREVIEW, WINDOWS_PREVIEW])(
        'never picks the pre-join preview with high confidence: %s',
        (title) => {
          const result = chooseAutoRecordSource([slack('w:preview', title)], slackContext)
          expect(result.confidence).not.toBe('high')
          expect(result.candidates[0].slackPreviewWindowName).toBe(true)
        }
      )

      it.each([
        'Activity - AutoDocTest - Slack',
        'Home - AutoDocTest - Slack',
        'DMs - AutoDocTest - Slack'
      ])('never picks the main window on a sidebar view when it is alone: %s', (title) => {
        const result = chooseAutoRecordSource([slack('w:view', title)], slackContext)
        expect(result.confidence).not.toBe('high')
        expect(result.candidates[0].slackMainWindowName).toBe(true)
      })

      it('picks the huddle over the main window on a sidebar view', () => {
        const result = chooseAutoRecordSource(
          [slack('w:view', 'Activity - AutoDocTest - Slack'), slack('w:huddle', HUDDLE)],
          slackContext
        )
        expect(result.source?.id).toBe('w:huddle')
        expect(result.confidence).toBe('high')
      })

      it('treats the Huddles view as a main window, not a huddle', () => {
        const result = chooseAutoRecordSource([slack('w:view', HUDDLES_VIEW)], slackContext)
        expect(result.confidence).not.toBe('high')
        expect(result.candidates[0]).toMatchObject({
          slackHuddleName: false,
          slackMainWindowName: true
        })
      })

      it.each([MAIN, MAIN_HOME, MAIN_HOME_AUDIO])(
        'picks the huddle window over the main window with high confidence: %s',
        (title) => {
          const result = chooseAutoRecordSource(
            [slack('w:main', title), slack('w:huddle', HUDDLE)],
            slackContext
          )
          expect(result.source?.id).toBe('w:huddle')
          expect(result.confidence).toBe('high')
        }
      )

      it.each([
        [MAC_PREVIEW, MAIN_HOME],
        [WINDOWS_PREVIEW, HUDDLES_VIEW]
      ])('lets neither the preview nor the main window win: %s + %s', (preview, main) => {
        const result = chooseAutoRecordSource(
          [slack('w:preview', preview), slack('w:main', main)],
          slackContext
        )
        expect(result.confidence).not.toBe('high')
      })

      it('picks the huddle window over the pre-join preview', () => {
        const result = chooseAutoRecordSource(
          [slack('w:preview', MAC_PREVIEW), slack('w:huddle', HUDDLE)],
          slackContext
        )
        expect(result.source?.id).toBe('w:huddle')
        expect(result.confidence).toBe('high')
      })

      it('ignores a remembered main or preview window so it cannot outrank the huddle', () => {
        const preference = {
          sourceId: 'w:main',
          sourceName: MAIN,
          updatedAt: 0
        } as never
        const result = chooseAutoRecordSource(
          [slack('w:main', MAIN_HOME), slack('w:huddle', HUDDLE)],
          slackContext,
          preference
        )
        expect(result.source?.id).toBe('w:huddle')
        expect(result.confidence).toBe('high')
        expect(result.candidates.some((c) => c.rememberedSource)).toBe(false)

        const alone = chooseAutoRecordSource([slack('w:main', MAIN)], slackContext, preference)
        expect(alone.confidence).not.toBe('high')
        expect(alone.method).not.toBe('remembered_source')
      })

      it('still honours a remembered huddle window', () => {
        const result = chooseAutoRecordSource(
          [slack('w:huddle', HUDDLE), slack('w:huddle2', 'other-channel - AutoDocTest - Slack')],
          slackContext,
          { sourceId: 'w:huddle2', sourceName: 'x', updatedAt: 0 } as never
        )
        expect(result.source?.id).toBe('w:huddle2')
        expect(result.candidates.find((c) => c.rememberedSource)).toBeDefined()
      })
    })

    it('does not penalise other providers', () => {
      const result = chooseAutoRecordSource(
        [
          { id: 'w:1', name: 'Zoom Meeting (Sprint)', thumbnailDataUrl: '' },
          { id: 'w:2', name: 'Visual Studio Code', thumbnailDataUrl: '' }
        ],
        { eventId: null, recurringEventId: null, providerHint: 'zoom' }
      )
      expect(result.source?.id).toBe('w:1')
      expect(result.bestScore).toBe(185)
    })
  })
})

describe('chooseAutoRecordSource diagnostics', () => {
  const slackSources: RecordingSource[] = [
    { id: 'window:huddle', name: 'Huddle: Product – Slack', thumbnailDataUrl: '' },
    { id: 'window:dm', name: 'Jamal (DM) - Duet Display - Slack', thumbnailDataUrl: '' },
    { id: 'window:chrome', name: 'Testing Autodoc - Google Chrome', thumbnailDataUrl: '' },
    { id: 'window:code', name: 'Visual Studio Code', thumbnailDataUrl: '' },
    { id: 'screen:0', name: 'Entire Screen', thumbnailDataUrl: '' }
  ]
  const context = { eventId: 'evt', recurringEventId: null, providerHint: 'slack' }

  it('exposes per-window features that add up to the score, without window names', () => {
    const selection = chooseAutoRecordSource(slackSources, context)
    expect(selection.chosenIndex).toBe(0)
    expect(selection.candidateSourceIds[0]).toBe('window:huddle')
    expect(selection.candidates).toHaveLength(4)
    for (const candidate of selection.candidates) {
      const expected =
        (candidate.slackHuddleName ? 110 : 0) +
        (candidate.providerHintMatch ? 90 : 0) +
        (candidate.meetingPattern ? 70 : 0) -
        (candidate.slackMainWindowName ? 60 : 0) -
        (candidate.slackPreviewWindowName ? 60 : 0) +
        (candidate.browser ? 20 : 0) +
        (candidate.nativeCallWindow ? 25 : 0) -
        (candidate.genericAppWindow ? GENERIC_APP_WINDOW_PENALTY : 0) +
        (candidate.rememberedSource ? 150 : 0)
      expect(candidate.score).toBe(expected)
      expect(candidate.sourceType).toBe('window')
    }
    expect(selection.candidates[0]).toMatchObject({
      slackHuddleName: true,
      slackMainWindowName: false,
      providerHintMatch: true
    })
    expect(
      selection.candidates.find((c, i) => selection.candidateSourceIds[i] === 'window:dm')
    ).toMatchObject({ slackMainWindowName: true, providerHintMatch: true })
    expect(selection.candidates[0].score).toBe(selection.bestScore)
    const logged = JSON.stringify(selection.candidates)
    expect(logged).not.toContain('Jamal')
    expect(logged).not.toContain('Testing Autodoc')
  })

  it('flags a remembered source and leaves chosenIndex null for a tie', () => {
    const remembered = chooseAutoRecordSource(slackSources, context, {
      sourceId: 'window:code',
      sourceName: 'Visual Studio Code',
      updatedAt: 0
    } as never)
    expect(remembered.candidates.filter((c) => c.rememberedSource)).toHaveLength(1)
    expect(remembered.candidates.find((c) => c.rememberedSource)?.method).toBe('remembered_source')

    const tie = chooseAutoRecordSource(
      [
        { id: 'window:1', name: 'Jamal - Duet Display - Slack', thumbnailDataUrl: '' },
        { id: 'window:2', name: 'Jamal - Other Workspace - Slack', thumbnailDataUrl: '' }
      ],
      context
    )
    expect(tie.source).toBeNull()
    expect(tie.chosenIndex).toBeNull()
    expect(tie.candidates.map((c) => c.score)).toEqual([160, 160])
  })

  it('limits diagnostics to the top six windows', () => {
    const many = Array.from({ length: 9 }, (_, index) => ({
      id: `window:${index}`,
      name: `Zoom Meeting ${index}`,
      thumbnailDataUrl: ''
    }))
    const selection = chooseAutoRecordSource(many, { ...context, providerHint: 'zoom' })
    expect(selection.candidates).toHaveLength(6)
    expect(selection.candidateSourceIds).toHaveLength(6)
    expect(selection.windowCount).toBe(9)
  })
})

describe('Zoom native call window vs browser tab', () => {
  const windows: RecordingSource[] = [
    { id: 'w:native', name: 'Zoom Meeting', thumbnailDataUrl: '' },
    { id: 'w:edge', name: 'Post Attendee - Zoom - Microsoft\u200b Edge', thumbnailDataUrl: '' },
    { id: 'w:home', name: 'Zoom Workplace', thumbnailDataUrl: '' }
  ]
  const zoom = { eventId: null, recurringEventId: null, providerHint: 'zoom' }

  it('prefers the native call window with high confidence (185 vs 160)', () => {
    const selection = chooseAutoRecordSource(windows, zoom)
    expect(selection.source?.id).toBe('w:native')
    expect(selection.confidence).toBe('high')
    expect(selection.bestScore).toBe(185)
    expect(selection.secondBestScore).toBe(160)
    expect(selection.candidates[0]).toMatchObject({ nativeCallWindow: true, browser: false })
  })

  it('does not pick the browser tab without a hint', () => {
    const selection = chooseAutoRecordSource(windows)
    expect(selection.source?.id).not.toBe('w:edge')
  })

  it('ties a native call window and an Edge tab without a hint', () => {
    const selection = chooseAutoRecordSource(windows.slice(0, 2))
    expect(selection.source).toBeNull()
    expect(selection.bestScore).toBe(70)
    expect(selection.secondBestScore).toBe(70)
  })

  it('still picks a Meet browser window with the google_meet hint', () => {
    const meet: RecordingSource[] = [
      { id: 'w:meet', name: 'Meet - abc-defg-hij', thumbnailDataUrl: '' },
      { id: 'w:home', name: 'Zoom Workplace', thumbnailDataUrl: '' }
    ]
    const selection = chooseAutoRecordSource(meet, {
      eventId: null,
      recurringEventId: null,
      providerHint: 'google_meet'
    })
    expect(selection.source?.id).toBe('w:meet')
    expect(selection.confidence).toBe('high')
  })
})

describe('inferMeetingAppHintFromSources', () => {
  const src = (...names: string[]): RecordingSource[] =>
    names.map((name, i) => ({ id: `w:${i}`, name, thumbnailDataUrl: '' }))

  it('ignores the idle Zoom home window', () => {
    expect(inferMeetingAppHintFromSources(src('Meet - abc-defg-hij', 'Zoom Workplace')).appId).toBe(
      'google_meet'
    )
  })
  it('returns null for two real apps', () => {
    const result = inferMeetingAppHintFromSources(src('Meet - abc', 'Zoom Meeting'))
    expect(result).toEqual({ appId: null, distinctApps: 2, windowsConsidered: 2 })
  })
  it('returns null for only an idle window or nothing', () => {
    expect(inferMeetingAppHintFromSources(src('Zoom Workplace')).appId).toBeNull()
    expect(inferMeetingAppHintFromSources([]).appId).toBeNull()
  })
})

describe('generic idle app windows and hint inference', () => {
  const src = (...names: string[]): RecordingSource[] =>
    names.map((name, i) => ({ id: `w:${i}`, name, thumbnailDataUrl: '' }))
  const ctx = (providerHint: string | null) => ({
    eventId: null,
    recurringEventId: null,
    providerHint
  })

  it('no hint: Meet browser tab (70) beats Zoom Workplace (60) stays low confidence', () => {
    const selection = chooseAutoRecordSource(
      src('Meet - abc - Google Chrome', 'Zoom Workplace'),
      ctx(null)
    )
    expect(selection.source?.id).toBe('w:0')
    expect(selection.bestScore).toBe(70)
    expect(selection.secondBestScore).toBe(60)
    expect(selection.candidates[1]).toMatchObject({ genericAppWindow: true })
    // 70 is below the 90 confidence threshold, so this stays a low-confidence suggestion.
    expect(selection.confidence).toBe('low')
  })

  it('zoom hint: web client tab (160) beats Zoom Workplace (150), not high confidence', () => {
    const selection = chooseAutoRecordSource(
      src('Launch Meeting - Zoom - Google Chrome', 'Zoom Workplace'),
      ctx('zoom')
    )
    expect(selection.source?.id).toBe('w:0')
    expect(selection.bestScore).toBe(160)
    expect(selection.secondBestScore).toBe(150)
    expect(selection.confidence).toBe('low')
  })

  it('zoom hint: Bug B windows keep the native winner (185, 160, 150)', () => {
    const selection = chooseAutoRecordSource(
      src('Zoom Meeting', 'Post Attendee - Zoom - Microsoft\u200b Edge', 'Zoom Workplace'),
      ctx('zoom')
    )
    expect(selection.source?.id).toBe('w:0')
    expect(selection.confidence).toBe('high')
    expect(selection.candidates.map((c) => c.score)).toEqual([185, 160, 150])
  })

  it('keeps the idle-window penalty below the high-confidence gap', () => {
    expect(GENERIC_APP_WINDOW_PENALTY).toBeLessThan(HIGH_CONFIDENCE_SCORE_GAP)
  })

  it('zoom hint: native call window (185) beats Zoom Workplace (150) with high confidence', () => {
    const selection = chooseAutoRecordSource(src('Zoom Meeting', 'Zoom Workplace'), ctx('zoom'))
    expect(selection.source?.id).toBe('w:0')
    expect(selection.candidates.map((c) => c.score)).toEqual([185, 150])
    expect(selection.confidence).toBe('high')
  })

  it('google_meet hint: Meet tab (160) beats Zoom Workplace (60) with high confidence', () => {
    const selection = chooseAutoRecordSource(
      src('Meet - abc - Google Chrome', 'Zoom Workplace'),
      ctx('google_meet')
    )
    expect(selection.source?.id).toBe('w:0')
    expect(selection.candidates.map((c) => c.score)).toEqual([160, 60])
    expect(selection.confidence).toBe('high')
  })

  it('teams hint: a chat window next to the idle Teams window is not high confidence', () => {
    const selection = chooseAutoRecordSource(
      src('Microsoft Teams', 'Chat | Microsoft Teams'),
      ctx('teams')
    )
    expect(selection.confidence).not.toBe('high')
  })

  it('zoom hint: a search tab next to Zoom Workplace is not high confidence', () => {
    const selection = chooseAutoRecordSource(
      src('Zoom Workplace', 'How to use Zoom - Google Search'),
      ctx('zoom')
    )
    expect(selection.confidence).not.toBe('high')
  })

  it('a lone generic app window stays selectable', () => {
    const noHint = chooseAutoRecordSource(src('Microsoft Teams'), ctx(null))
    expect(noHint.source?.id).toBe('w:0')
    expect(noHint.bestScore).toBe(60)
    expect(noHint.confidence).toBe('low')
    const hinted = chooseAutoRecordSource(src('Microsoft Teams'), ctx('teams'))
    expect(hinted.source?.id).toBe('w:0')
    expect(hinted.bestScore).toBe(150)
    expect(hinted.confidence).toBe('high')
  })

  it('infers the one real meeting app past unrelated windows', () => {
    const app = (...names: string[]) => inferMeetingAppHintFromSources(src(...names)).appId
    expect(app('Meet - abc-defg-hij', 'general (Channel) - Acme - Slack')).toBe('google_meet')
    expect(app('Meet - abc-defg-hij', 'Teams roadmap - Notion')).toBe('google_meet')
    expect(app('Meet - abc-defg-hij', 'Zoom Workplace')).toBe('google_meet')
    expect(app('Team meet notes - Docs')).toBeNull()
    const withScreen = inferMeetingAppHintFromSources([
      { id: 'screen:0', name: 'Meet - abc-defg-hij', thumbnailDataUrl: '' }
    ])
    expect(withScreen).toEqual({ appId: null, distinctApps: 0, windowsConsidered: 0 })
  })
})
