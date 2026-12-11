import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RecordingControls } from '../RecordingControls'
import { useRecordingPickerStore } from '../../stores/recording-picker'
import { useToastStore } from '../../stores/toast'
import { useCalendarStore } from '../../stores/calendar'
import { createCalendarEvent } from '../../test/fixtures'
import type { CurrentMeetingSelection } from '../../../../shared/types'

const mockInvoke = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  useRecordingPickerStore.getState().closePicker()
  useToastStore.setState({ activeToast: null })
  useCalendarStore.getState().setEvents([])
  window.electronAPI = {
    send: vi.fn(),
    invoke: mockInvoke,
    on: vi.fn(() => () => {})
  } as any
})

describe('RecordingControls', () => {
  it('keeps the detector context and meeting intent when the user chooses an ambiguous window', async () => {
    const onStartRecording = vi.fn(async () => {})
    const selectionContext = {
      eventId: 'timed',
      recurringEventId: 'timed-series',
      providerHint: 'slack'
    }
    useRecordingPickerStore.getState().openPicker({
      titleKey: 'ui.selectTheMeetingWindow',
      sources: [{ id: 'window:1', name: 'Jamal - Duet Display – Slack', thumbnailDataUrl: '' }],
      selectionContext,
      trigger: 'auto_record'
    })
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={onStartRecording}
        onStopRecording={() => {}}
        onFetchSources={async () => []}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Jamal - Duet Display – Slack' }))
    expect(onStartRecording).toHaveBeenCalledWith(
      'window:1',
      'Jamal - Duet Display – Slack',
      selectionContext,
      expect.objectContaining({ recordingIntent: 'meeting', providerId: 'slack' }),
      { rememberSource: true }
    )
    expect(useRecordingPickerStore.getState().isOpen).toBe(false)
  })
  it('logs which scored source the user picked and whether it was the suggestion', async () => {
    useRecordingPickerStore.getState().openPicker({
      titleKey: 'ui.selectTheMeetingWindow',
      sources: [
        { id: 'window:1', name: 'Jamal - Duet Display – Slack', thumbnailDataUrl: '' },
        { id: 'screen:0', name: 'Entire Screen', thumbnailDataUrl: '' }
      ],
      detectedId: 'window:1',
      selectionContext: { eventId: 'timed', recurringEventId: null, providerHint: 'slack' },
      trigger: 'auto_record',
      scoredSourceIds: ['window:1'],
      requestId: 7,
      diagnosticTrigger: 'select_window'
    })
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={async () => {}}
        onStopRecording={() => {}}
        onFetchSources={async () => []}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Entire Screen' }))
    const logged = mockInvoke.mock.calls.filter(
      ([channel]) => channel === 'diagnostics:record-action'
    )
    expect(logged).toEqual([
      [
        'diagnostics:record-action',
        {
          category: 'recording',
          action: 'recording_picker_result',
          details: {
            trigger: 'select_window',
            requestId: 7,
            hasEventId: true,
            result: 'picked',
            pickedIndex: null,
            pickedWasSuggested: false,
            sourceType: 'screen'
          }
        }
      ]
    ])
    expect(JSON.stringify(logged)).not.toContain('Jamal')
  })

  it('logs when the user cancels the picker', async () => {
    useRecordingPickerStore.getState().openPicker({
      titleKey: 'ui.selectTheMeetingWindow',
      sources: [{ id: 'window:1', name: 'Jamal - Slack', thumbnailDataUrl: '' }],
      selectionContext: { eventId: 'timed', recurringEventId: null, providerHint: 'slack' },
      trigger: 'auto_record',
      requestId: 9,
      diagnosticTrigger: 'select_window'
    })
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={async () => {}}
        onStopRecording={() => {}}
        onFetchSources={async () => []}
      />
    )
    await userEvent.click(document.querySelector('.fixed.inset-0') as HTMLElement)
    expect(mockInvoke).toHaveBeenCalledWith(
      'diagnostics:record-action',
      expect.objectContaining({
        action: 'recording_picker_result',
        details: expect.objectContaining({ requestId: 9, result: 'cancelled', hasEventId: true })
      })
    )
    const cancelled = mockInvoke.mock.calls.find(([c]) => c === 'diagnostics:record-action')![1]
    expect(cancelled.details).not.toHaveProperty('eventId')
    expect(JSON.stringify(cancelled)).not.toContain('timed')
    expect(useRecordingPickerStore.getState().isOpen).toBe(false)
  })

  it('logs a manual picker opening with the suggestion state', async () => {
    mockInvoke.mockResolvedValue(undefined)
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={() => {}}
        onStopRecording={() => {}}
        onFetchSources={async () => [
          { id: 'window:1', name: 'Zoom Meeting', thumbnailDataUrl: '' },
          { id: 'window:2', name: 'Visual Studio Code', thumbnailDataUrl: '' }
        ]}
      />
    )
    await userEvent.click(screen.getByText('Record'))
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('diagnostics:record-action', {
        category: 'recording',
        action: 'recording_picker_opened',
        details: {
          trigger: 'manual',
          requestId: null,
          hasEventId: false,
          sourceCount: 2,
          suggestionHighlighted: true
        }
      })
    )
  })

  it('keeps keyboard focus in the picker and restores the trigger on Escape', async () => {
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={async () => {}}
        onStopRecording={() => {}}
        onFetchSources={async () => [{ id: 'window:1', name: 'Notes', thumbnailDataUrl: '' }]}
      />
    )
    const trigger = screen.getByRole('button', { name: 'Record', exact: true })
    await userEvent.click(trigger)
    const source = await screen.findByRole('button', { name: 'Notes', exact: true })
    await waitFor(() => expect(source).toHaveFocus())
    await userEvent.tab()
    expect(source).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('renders start recording button when not recording', () => {
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={() => {}}
        onStopRecording={() => {}}
        onFetchSources={async () => []}
      />
    )
    expect(screen.getByText('Record')).toBeInTheDocument()
  })

  it('renders stop button when recording', () => {
    render(
      <RecordingControls
        isRecording
        onStartRecording={() => {}}
        onStopRecording={() => {}}
        onFetchSources={async () => []}
      />
    )
    expect(screen.getByText('Stop Recording')).toBeInTheDocument()
  })

  it('shows source picker with auto-detected source highlighted when Record is clicked', async () => {
    const sources = [
      { id: 'window:1', name: 'Zoom Meeting', thumbnailDataUrl: 'data:image/png;base64,abc' },
      { id: 'window:2', name: 'Visual Studio Code', thumbnailDataUrl: 'data:image/png;base64,def' }
    ]
    const fetchSources = vi.fn(async () => sources)

    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={() => {}}
        onStopRecording={() => {}}
        onFetchSources={fetchSources}
      />
    )
    await userEvent.click(screen.getByText('Record'))

    expect(fetchSources).toHaveBeenCalled()
    expect(await screen.findByText('Zoom Meeting')).toBeInTheDocument()
    expect(await screen.findByText('Visual Studio Code')).toBeInTheDocument()
    expect(await screen.findByText('Suggested window')).toBeInTheDocument()
  })

  it('prefers a window app icon and keeps the complete source name accessible', async () => {
    const sourceName = 'Huddle: #product - AutoDoc - Slack'
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={() => {}}
        onStopRecording={() => {}}
        onFetchSources={async () => [
          {
            id: 'window:slack-huddle',
            name: sourceName,
            thumbnailDataUrl: 'data:image/png;base64,thumbnail',
            iconDataUrl: 'data:image/png;base64,icon'
          }
        ]}
      />
    )

    await userEvent.click(screen.getByText('Record'))

    const sourceButton = await screen.findByRole('button', { name: new RegExp(sourceName) })
    const preview = screen.getByTestId('recording-source-preview')
    expect(sourceButton).toBeInTheDocument()
    expect(preview).toHaveAttribute('src', 'data:image/png;base64,icon')
    expect(preview).toHaveAttribute('alt', '')
  })

  it('shows deliberate window and screen placeholders when images are unavailable', async () => {
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={() => {}}
        onStopRecording={() => {}}
        onFetchSources={async () => [
          { id: 'window:1', name: 'Notes', thumbnailDataUrl: '' },
          { id: 'screen:0:0', name: 'Entire screen', thumbnailDataUrl: '' }
        ]}
      />
    )

    await userEvent.click(screen.getByText('Record'))

    expect(await screen.findByTestId('window-source-placeholder')).toBeInTheDocument()
    expect(screen.getByTestId('screen-source-placeholder')).toBeInTheDocument()
  })

  it('replaces an image that fails to load with the matching source placeholder', async () => {
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={() => {}}
        onStopRecording={() => {}}
        onFetchSources={async () => [
          {
            id: 'window:1',
            name: 'Slack',
            thumbnailDataUrl: '',
            iconDataUrl: 'data:image/png;base64,broken'
          }
        ]}
      />
    )

    await userEvent.click(screen.getByText('Record'))
    fireEvent.error(await screen.findByTestId('recording-source-preview'))

    expect(await screen.findByTestId('window-source-placeholder')).toBeInTheDocument()
    expect(screen.queryByTestId('recording-source-preview')).not.toBeInTheDocument()
  })

  it('shows a screen permission toast when capture sources cannot be listed', async () => {
    const fetchSources = vi.fn(async () => {
      throw new Error(
        'AutoDoc could not list capture sources. Screen recording permission may be missing.'
      )
    })

    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={() => {}}
        onStopRecording={() => {}}
        onFetchSources={fetchSources}
      />
    )

    await userEvent.click(screen.getByText('Record'))

    await waitFor(() => {
      expect(useToastStore.getState().activeToast).toMatchObject({
        type: 'screen',
        action: {
          label: 'Open Settings',
          type: 'open-settings',
          target: 'screen'
        }
      })
    })
    expect(useRecordingPickerStore.getState().isOpen).toBe(false)
    expect(screen.getByText('Record')).toBeInTheDocument()
  })

  it('shows a screen permission toast instead of an empty picker when no sources are available', async () => {
    const fetchSources = vi.fn(async () => [])

    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={() => {}}
        onStopRecording={() => {}}
        onFetchSources={fetchSources}
      />
    )

    await userEvent.click(screen.getByText('Record'))

    await waitFor(() => {
      expect(useToastStore.getState().activeToast?.message).toContain(
        'fully quit and reopen AutoDoc'
      )
    })
    expect(screen.queryByText('Select a window to record')).not.toBeInTheDocument()
  })

  it('pins the suggested source to the top of the picker list', async () => {
    const sources = [
      { id: 'window:1', name: 'Visual Studio Code', thumbnailDataUrl: 'data:image/png;base64,abc' },
      { id: 'window:2', name: 'Zoom Meeting', thumbnailDataUrl: 'data:image/png;base64,def' }
    ]
    const fetchSources = vi.fn(async () => sources)

    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={() => {}}
        onStopRecording={() => {}}
        onFetchSources={fetchSources}
      />
    )
    await userEvent.click(screen.getByText('Record'))

    const options = await screen.findAllByRole('button')
    expect(options[1]).toHaveTextContent('Zoom Meeting')
  })

  it('calls onStartRecording when a source is selected', async () => {
    const onStart = vi.fn()
    const sources = [
      { id: 'window:1', name: 'Zoom Meeting', thumbnailDataUrl: 'data:image/png;base64,abc' }
    ]
    const fetchSources = vi.fn(async () => sources)

    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={onStart}
        onStopRecording={() => {}}
        onFetchSources={fetchSources}
      />
    )
    await userEvent.click(screen.getByText('Record'))
    await userEvent.click(await screen.findByText('Zoom Meeting'))

    expect(onStart).toHaveBeenCalledWith(
      'window:1',
      'Zoom Meeting',
      {
        eventId: null,
        providerHint: null,
        recurringEventId: null
      },
      {
        meetingSourceId: 'window:1',
        meetingSourceName: 'Zoom Meeting',
        providerId: 'zoom',
        selectionEventId: null,
        recordingIntent: 'meeting'
      },
      { rememberSource: true }
    )
  })

  it('passes the detected meeting window as tracking context when the user chooses full-screen capture', async () => {
    const onStart = vi.fn()
    const sources = [
      { id: 'screen:0:0', name: 'Entire screen', thumbnailDataUrl: 'data:image/png;base64,screen' },
      { id: 'window:1', name: 'Zoom Meeting', thumbnailDataUrl: 'data:image/png;base64,zoom' }
    ]
    const fetchSources = vi.fn(async () => sources)

    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={onStart}
        onStopRecording={() => {}}
        onFetchSources={fetchSources}
      />
    )
    await userEvent.click(screen.getByText('Record'))
    await userEvent.click(await screen.findByText('Entire screen'))

    expect(onStart).toHaveBeenCalledWith(
      'screen:0:0',
      'Entire screen',
      {
        eventId: null,
        providerHint: null,
        recurringEventId: null
      },
      {
        meetingSourceId: 'window:1',
        meetingSourceName: 'Zoom Meeting',
        providerId: 'zoom',
        selectionEventId: null,
        recordingIntent: 'meeting'
      },
      { rememberSource: true }
    )
  })
})

// The manual Record meeting step. Fixtures are synthetic.
describe('RecordingControls: which meeting is this?', () => {
  const sources = [
    { id: 'window:1', name: 'Zoom Meeting', thumbnailDataUrl: '' },
    { id: 'window:2', name: 'Notes', thumbnailDataUrl: '' }
  ]
  const candidates = [
    {
      id: 'a',
      title: 'Synthetic alpha',
      startTime: Date.UTC(2026, 2, 26, 15, 0),
      endTime: Date.UTC(2026, 2, 26, 15, 30),
      provider: 'google' as const,
      calendarLabel: 'Synthetic work',
      calendarColor: '#336699',
      meetingUrl: null
    },
    {
      id: 'b',
      title: 'Synthetic beta',
      startTime: Date.UTC(2026, 2, 26, 15, 30),
      endTime: Date.UTC(2026, 2, 26, 16, 0),
      provider: 'macos-calendar' as const,
      meetingUrl: 'https://us02web.zoom.us/j/1'
    }
  ]
  const answer = (overrides: Partial<CurrentMeetingSelection> = {}): CurrentMeetingSelection => ({
    kind: 'ambiguous',
    key: 'ambiguous:a|b',
    eventId: null,
    candidates,
    calendarLink: 'ask',
    needsWindowHint: false,
    ...overrides
  })
  const main = (handlers: {
    current?: (hint: unknown) => unknown
    picked?: (request: { key: string; eventId: string | null }) => unknown
  }): void => {
    mockInvoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'detection:current-meeting') return handlers.current?.(args[0])
      if (channel === 'detection:meeting-picked')
        return handlers.picked?.(args[0] as { key: string; eventId: string | null })
      return undefined
    })
  }
  const renderControls = (onStart = vi.fn(async () => {})) => {
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={onStart}
        onStopRecording={() => {}}
        onFetchSources={async () => sources}
      />
    )
    return onStart
  }
  const record = () => userEvent.click(screen.getByRole('button', { name: 'Record', exact: true }))
  const chooser = () => screen.findByRole('group', { name: 'Meetings in progress' })
  const calls = (channel: string) => mockInvoke.mock.calls.filter(([name]) => name === channel)

  it('asks which meeting in a labelled dialog, with the meetings and "None of these", focused on the first', async () => {
    main({ current: () => answer() })
    const onStart = renderControls()
    await record()
    await chooser()
    const dialog = screen.getByRole('dialog', { name: 'Which meeting is this?' })
    expect(dialog).toHaveAccessibleDescription('Choose one to start AI notes.')
    const buttons = screen.getAllByRole('button').filter((button) => dialog.contains(button))
    expect(buttons.map((button) => button.textContent)).toEqual([
      expect.stringContaining('Synthetic alpha'),
      expect.stringContaining('Synthetic beta'),
      'None of theseKeep recording without a calendar meeting',
      'Cancel'
    ])
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(buttons[0]).toHaveFocus()
    // The window list comes after the answer.
    expect(screen.queryByText('Zoom Meeting')).not.toBeInTheDocument()
    expect(onStart).not.toHaveBeenCalled()
  })

  it('draws rows with the time range, calendar label and colour bar, and the None hint', async () => {
    main({ current: () => answer() })
    renderControls()
    await record()
    await chooser()
    const dialog = screen.getByRole('dialog', { name: 'Which meeting is this?' })
    const [alpha, beta, none] = within(dialog)
      .getAllByRole('button')
      .filter((button) => button.textContent !== 'Cancel')
    // One range ("3:00 – 3:30 PM" in some form), not a lone start time, and never a date.
    expect(alpha.textContent).toMatch(/\d{1,2}:\d{2}.*–.*\d{1,2}:\d{2}/)
    expect(alpha).toHaveTextContent('Synthetic work')
    expect(within(alpha).getByTestId('meeting-row-bar')).toHaveStyle({
      backgroundColor: '#336699'
    })
    // No stamped label: no source, and the neutral bar.
    expect(beta.textContent).toMatch(/\d{1,2}:\d{2}.*–.*\d{1,2}:\d{2}/)
    expect(within(beta).getByTestId('meeting-row-bar')).toHaveClass('bg-ink-faint')
    expect(none).toHaveTextContent('Keep recording without a calendar meeting')
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it('shows an untitled meeting by its time, with no second time line', async () => {
    main({
      current: () => answer({ candidates: [{ ...candidates[0], title: '  ' }, candidates[1]] })
    })
    renderControls()
    await record()
    await chooser()
    const dialog = screen.getByRole('dialog', { name: 'Which meeting is this?' })
    const rows = within(dialog).getAllByRole('button')
    const range = /\d{1,2}:\d{2}.*–.*\d{1,2}:\d{2}/
    // The time appears once (as the title) in the untitled row, and as a line in the other.
    expect(rows[0].textContent?.match(new RegExp(range.source, 'g'))).toHaveLength(1)
    expect(within(rows[0]).getByTitle(range)).toBeInTheDocument()
    expect(rows[1].textContent?.match(new RegExp(range.source, 'g'))).toHaveLength(1)
    expect(within(rows[1]).queryByTitle(range)).not.toBeInTheDocument()
  })

  it('asks main and lists windows in parallel, never one after the other', async () => {
    let resolveSources: (value: typeof sources) => void = () => {}
    const pendingSources = new Promise<typeof sources>((resolve) => (resolveSources = resolve))
    main({ current: () => answer() })
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={async () => {}}
        onStopRecording={() => {}}
        onFetchSources={() => pendingSources}
      />
    )
    await record()
    expect(calls('detection:current-meeting')).toEqual([['detection:current-meeting', null]])
    resolveSources(sources)
    await chooser()
  })

  it('asks again with the app of the window it would record when main had no native app', async () => {
    main({
      current: (hint) =>
        hint === 'zoom' ? answer({ needsWindowHint: false }) : answer({ needsWindowHint: true })
    })
    renderControls()
    await record()
    await chooser()
    expect(calls('detection:current-meeting').map(([, hint]) => hint)).toEqual([null, 'zoom'])
  })

  it('asks again with the browser app when the other window is only an idle Zoom home window', async () => {
    main({
      current: (hint) =>
        hint === 'google_meet'
          ? answer({ needsWindowHint: false })
          : answer({ needsWindowHint: true })
    })
    render(
      <RecordingControls
        isRecording={false}
        onStartRecording={async () => {}}
        onStopRecording={() => {}}
        onFetchSources={async () => [
          {
            id: 'window:1',
            name: 'Meet - abc-defg-hij',
            thumbnailDataUrl: 'data:image/png;base64,a'
          },
          { id: 'window:2', name: 'Zoom Workplace', thumbnailDataUrl: 'data:image/png;base64,b' }
        ]}
      />
    )
    await record()
    await chooser()
    expect(calls('detection:current-meeting').map(([, hint]) => hint)).toEqual([
      null,
      'google_meet'
    ])
  })

  it('moves between the meetings with the arrow keys, wraps, and keeps one tab stop', async () => {
    main({ current: () => answer() })
    renderControls()
    await record()
    await chooser()
    const [alpha, beta, none] = ['Synthetic alpha', 'Synthetic beta', 'None of these'].map((name) =>
      screen.getByRole('button', { name: new RegExp(name) })
    )
    expect(alpha).toHaveFocus()
    expect([alpha, beta, none].map((button) => button.tabIndex)).toEqual([0, -1, -1])
    await userEvent.keyboard('{ArrowDown}')
    expect(beta).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(none).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(alpha).toHaveFocus()
    await userEvent.keyboard('{ArrowUp}')
    expect(none).toHaveFocus()
    expect([alpha, beta, none].map((button) => button.tabIndex)).toEqual([-1, -1, 0])
    // Tab order: the group is one tab stop, then Cancel, then back to the group.
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    await userEvent.tab()
    expect(cancel).toHaveFocus()
    await userEvent.tab()
    expect(none).toHaveFocus()
    await userEvent.tab({ shift: true })
    expect(cancel).toHaveFocus()
    await userEvent.tab({ shift: true })
    expect(none).toHaveFocus()
  })

  it('picks the focused meeting with Enter, reports it to main and starts with that event', async () => {
    main({ current: () => answer(), picked: () => ({ accepted: true }) })
    const onStart = renderControls()
    await record()
    await chooser()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
    expect(calls('detection:meeting-picked')).toEqual([
      ['detection:meeting-picked', { key: 'ambiguous:a|b', eventId: 'b' }]
    ])
    expect(onStart).toHaveBeenCalledWith(
      'window:1',
      'Zoom Meeting',
      expect.objectContaining({
        eventId: 'b',
        calendarLink: 'event',
        eventChoice: 'user_picked',
        providerHint: 'zoom'
      }),
      expect.objectContaining({ selectionEventId: 'b', calendarLink: 'event' }),
      { rememberSource: true }
    )
  })

  it('moves focus to the window step heading after a pick, so the first window is one Tab away', async () => {
    main({ current: () => answer(), picked: () => ({ accepted: true }) })
    renderControls()
    await record()
    await chooser()
    await userEvent.keyboard('{Enter}')
    const heading = await screen.findByText('Select a window to record')
    await waitFor(() => expect(heading).toHaveFocus())
    expect(screen.getByRole('dialog', { name: 'Select a window to record' })).toBeInTheDocument()
    await userEvent.tab()
    expect(screen.getByRole('button', { name: /Zoom Meeting/ })).toHaveFocus()
  })

  it('"None of these" saves no event', async () => {
    main({ current: () => answer(), picked: () => ({ accepted: true }) })
    const onStart = renderControls()
    await record()
    await userEvent.click(await screen.findByRole('button', { name: /^None of these/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Notes' }))
    expect(calls('detection:meeting-picked')).toEqual([
      ['detection:meeting-picked', { key: 'ambiguous:a|b', eventId: null }]
    ])
    expect(onStart).toHaveBeenCalledWith(
      'window:2',
      'Notes',
      expect.objectContaining({ eventId: null, calendarLink: 'none', eventChoice: 'user_picked' }),
      expect.objectContaining({ selectionEventId: null, calendarLink: 'none' }),
      { rememberSource: true }
    )
  })

  it('cancels with Escape: nothing starts, nothing is reported to main, and Record asks again', async () => {
    main({ current: () => answer() })
    const onStart = renderControls()
    const trigger = screen.getByRole('button', { name: 'Record', exact: true })
    await userEvent.click(trigger)
    await chooser()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(onStart).not.toHaveBeenCalled()
    expect(calls('detection:meeting-picked')).toHaveLength(0)
    expect(mockInvoke).toHaveBeenCalledWith(
      'diagnostics:record-action',
      expect.objectContaining({
        action: 'recording_picker_result',
        details: expect.objectContaining({
          result: 'cancelled',
          step: 'meeting',
          choiceCount: 2,
          hasEventId: false
        })
      })
    )
    await userEvent.click(trigger)
    await chooser()
    expect(calls('detection:current-meeting')).toHaveLength(2)
  })

  it('never logs a meeting title', async () => {
    main({ current: () => answer(), picked: () => ({ accepted: true }) })
    renderControls()
    await record()
    await chooser()
    await userEvent.keyboard('{Escape}')
    const logged = JSON.stringify(calls('diagnostics:record-action'))
    expect(logged).not.toContain('Synthetic')
  })

  it('has a visible Cancel button that closes without starting and returns focus to Record', async () => {
    main({ current: () => answer() })
    const onStart = renderControls()
    const trigger = screen.getByRole('button', { name: 'Record', exact: true })
    await userEvent.click(trigger)
    await chooser()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(onStart).not.toHaveBeenCalled()
    expect(calls('detection:meeting-picked')).toHaveLength(0)
    expect(mockInvoke).toHaveBeenCalledWith(
      'diagnostics:record-action',
      expect.objectContaining({
        details: expect.objectContaining({ result: 'cancelled', step: 'meeting' })
      })
    )
  })

  it('cancels from the keyboard by tabbing to Cancel and pressing Enter', async () => {
    main({ current: () => answer() })
    const onStart = renderControls()
    const trigger = screen.getByRole('button', { name: 'Record', exact: true })
    await userEvent.click(trigger)
    await chooser()
    await userEvent.tab()
    await userEvent.keyboard('{Enter}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(onStart).not.toHaveBeenCalled()
  })

  it('keeps Shift+Tab from the window step heading inside the dialog', async () => {
    main({ current: () => answer(), picked: () => ({ accepted: true }) })
    renderControls()
    await record()
    await chooser()
    await userEvent.keyboard('{Enter}')
    const heading = await screen.findByText('Select a window to record')
    await waitFor(() => expect(heading).toHaveFocus())
    await userEvent.tab({ shift: true })
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)
    expect(heading).not.toHaveFocus()
    expect(screen.getByRole('button', { name: /Notes/ })).toHaveFocus()
  })

  it('keeps focus inside the dialog while a pick is waiting for main', async () => {
    let resolvePick: (value: unknown) => void = () => {}
    main({
      current: () => answer(),
      picked: () => new Promise((resolve) => (resolvePick = resolve))
    })
    renderControls()
    await record()
    await chooser()
    await userEvent.keyboard('{Enter}')
    const dialog = screen.getByRole('dialog')
    expect(screen.getByRole('button', { name: /Synthetic alpha/ })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await userEvent.tab()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    await userEvent.tab({ shift: true })
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    // A second Enter does not report a second pick.
    await userEvent.keyboard('{Enter}')
    expect(calls('detection:meeting-picked')).toHaveLength(1)
    resolvePick({ accepted: true })
    await screen.findByRole('button', { name: /Zoom Meeting/ })
  })

  it('does not apply a pick that was cancelled while main was answering', async () => {
    let resolvePick: (value: unknown) => void = () => {}
    main({
      current: () => answer(),
      picked: () => new Promise((resolve) => (resolvePick = resolve))
    })
    const onStart = renderControls()
    await record()
    await chooser()
    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // Record again on the same tie, within the answer time limit.
    await record()
    await chooser()
    resolvePick({ accepted: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByRole('group', { name: 'Meetings in progress' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Zoom Meeting/ })).not.toBeInTheDocument()
    expect(onStart).not.toHaveBeenCalled()
  })

  describe('an answer that arrives after the recording started or the controls went away', () => {
    const deferredSources = () => {
      let resolve: (value: typeof sources) => void = () => {}
      const promise = new Promise<typeof sources>((r) => (resolve = r))
      return { promise, resolve: (value = sources) => resolve(value) }
    }
    const controls = (isRecording: boolean, onFetchSources: () => Promise<typeof sources>) => (
      <RecordingControls
        isRecording={isRecording}
        onStartRecording={async () => {}}
        onStopRecording={() => {}}
        onFetchSources={onFetchSources}
      />
    )

    it.each([
      ['window step', { kind: 'none' as const, calendarLink: 'unknown' as const, candidates: [] }],
      ['meeting step', {}]
    ])(
      'does not open the %s once an auto-record has started, nor after it stops',
      async (_name, override) => {
        const fetching = deferredSources()
        main({ current: () => answer(override) })
        const view = render(controls(false, () => fetching.promise))
        await record()
        view.rerender(controls(true, () => fetching.promise))
        fetching.resolve()
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(useRecordingPickerStore.getState().isOpen).toBe(false)
        view.rerender(controls(false, () => fetching.promise))
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(useRecordingPickerStore.getState().isOpen).toBe(false)
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      }
    )

    it('does not open anything after the controls were unmounted', async () => {
      const fetching = deferredSources()
      main({ current: () => answer() })
      const view = render(controls(false, () => fetching.promise))
      await record()
      view.unmount()
      fetching.resolve()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(useRecordingPickerStore.getState().isOpen).toBe(false)
    })
  })

  describe('a pick main does not accept', () => {
    it('asks main once more and shows the new tie', async () => {
      const second = answer({
        key: 'ambiguous:b|c',
        candidates: [
          candidates[1],
          {
            id: 'c',
            title: 'Synthetic gamma',
            startTime: Date.UTC(2026, 2, 26, 16),
            meetingUrl: null
          }
        ]
      })
      let asked = 0
      main({
        current: () => (asked++ === 0 ? answer() : second),
        picked: ({ key }) => ({ accepted: key !== 'ambiguous:a|b' })
      })
      const onStart = renderControls()
      await record()
      await chooser()
      await userEvent.keyboard('{Enter}')
      await screen.findByRole('button', { name: /Synthetic gamma/ })
      expect(screen.queryByRole('button', { name: /Synthetic alpha/ })).not.toBeInTheDocument()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: /Synthetic beta/ })).toHaveFocus()
      )
      expect(onStart).not.toHaveBeenCalled()
      await userEvent.keyboard('{ArrowDown}{Enter}')
      await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
      expect(onStart).toHaveBeenCalledWith(
        'window:1',
        'Zoom Meeting',
        expect.objectContaining({ eventId: 'c', calendarLink: 'event' }),
        expect.objectContaining({ selectionEventId: 'c' }),
        { rememberSource: true }
      )
    })

    it('follows main when the second answer settles it, naming that meeting instead', async () => {
      let asked = 0
      main({
        current: () =>
          asked++ === 0
            ? answer()
            : answer({
                kind: 'chosen',
                key: 'event:b',
                eventId: 'b',
                candidates: [],
                calendarLink: 'event'
              }),
        picked: () => ({ accepted: false })
      })
      const onStart = renderControls()
      await record()
      await chooser()
      await userEvent.keyboard('{Enter}')
      await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
      expect(onStart).toHaveBeenCalledWith(
        'window:1',
        'Zoom Meeting',
        expect.objectContaining({ eventId: 'b', calendarLink: 'event', eventChoice: 'evidence' }),
        expect.objectContaining({ selectionEventId: 'b' }),
        { rememberSource: true }
      )
    })

    it('keeps "None of these" as an explicit none when main rejects it and then has no evidence either', async () => {
      for (const calendarLink of ['unknown', 'none'] as const) {
        useRecordingPickerStore.getState().closePicker()
        mockInvoke.mockReset()
        let asked = 0
        main({
          current: () =>
            asked++ === 0
              ? answer()
              : answer({ kind: 'none', key: 'none:x', candidates: [], calendarLink }),
          picked: () => ({ accepted: false })
        })
        const onStart = vi.fn(async () => {})
        const view = render(
          <RecordingControls
            isRecording={false}
            onStartRecording={onStart}
            onStopRecording={() => {}}
            onFetchSources={async () => sources}
          />
        )
        await record()
        await userEvent.click(await screen.findByRole('button', { name: /^None of these/ }))
        await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
        expect(onStart).toHaveBeenCalledWith(
          'window:1',
          'Zoom Meeting',
          expect.objectContaining({ eventId: null, calendarLink: 'none' }),
          expect.objectContaining({ calendarLink: 'none' }),
          { rememberSource: true }
        )
        view.unmount()
      }
    })

    it("keeps the user's pick when main rejects it twice, and never asks a third time", async () => {
      main({ current: () => answer(), picked: () => ({ accepted: false }) })
      const onStart = renderControls()
      await record()
      await chooser()
      await userEvent.keyboard('{Enter}')
      await screen.findByRole('button', { name: /Synthetic alpha/ })
      await waitFor(() => expect(calls('detection:meeting-picked')).toHaveLength(1))
      await userEvent.keyboard('{Enter}')
      await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
      expect(calls('detection:current-meeting')).toHaveLength(2)
      expect(onStart).toHaveBeenCalledWith(
        'window:1',
        'Zoom Meeting',
        expect.objectContaining({ eventId: 'a', calendarLink: 'event' }),
        expect.anything(),
        { rememberSource: true }
      )
    })

    it("keeps the user's pick when main does not answer the pick at all", async () => {
      main({ current: () => answer(), picked: () => Promise.reject(new Error('gone')) })
      const onStart = renderControls()
      await record()
      await chooser()
      await userEvent.keyboard('{Enter}')
      await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
      expect(onStart).toHaveBeenCalledWith(
        'window:1',
        'Zoom Meeting',
        expect.objectContaining({ eventId: 'a', calendarLink: 'event' }),
        expect.anything(),
        { rememberSource: true }
      )
    })
  })

  describe('answers that need no question', () => {
    it('a chosen meeting skips the meeting step and links its event', async () => {
      useCalendarStore.getState().setEvents([
        createCalendarEvent({
          id: 'b',
          recurringEventId: 'series-b',
          meetingUrl: 'https://teams.microsoft.com/l/x'
        })
      ])
      main({
        current: () =>
          answer({
            kind: 'chosen',
            key: 'event:b',
            eventId: 'b',
            candidates: [],
            calendarLink: 'event'
          })
      })
      const onStart = renderControls()
      await record()
      await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
      expect(screen.queryByRole('group', { name: 'Meetings in progress' })).not.toBeInTheDocument()
      expect(calls('detection:meeting-picked')).toHaveLength(0)
      expect(onStart).toHaveBeenCalledWith(
        'window:1',
        'Zoom Meeting',
        {
          eventId: 'b',
          recurringEventId: 'series-b',
          providerHint: 'teams',
          calendarLink: 'event',
          eventChoice: 'evidence'
        },
        expect.objectContaining({ selectionEventId: 'b', calendarLink: 'event' }),
        { rememberSource: true }
      )
    })

    it('"none" skips the meeting step and saves no event', async () => {
      main({
        current: () =>
          answer({
            kind: 'none',
            key: 'none:declined_or_cancelled_only',
            candidates: [],
            calendarLink: 'none'
          })
      })
      const onStart = renderControls()
      await record()
      await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
      expect(onStart).toHaveBeenCalledWith(
        'window:1',
        'Zoom Meeting',
        expect.objectContaining({ eventId: null, calendarLink: 'none' }),
        expect.objectContaining({ selectionEventId: null, calendarLink: 'none' }),
        { rememberSource: true }
      )
    })

    it('"unknown" records as before, with no link', async () => {
      main({
        current: () =>
          answer({
            kind: 'none',
            key: 'none:no_in_progress_event',
            candidates: [],
            calendarLink: 'unknown'
          })
      })
      const onStart = renderControls()
      await record()
      await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
      const [, , context, tracking] = onStart.mock.calls[0] as unknown as unknown[]
      expect(context).toEqual({ eventId: null, recurringEventId: null, providerHint: null })
      expect(tracking).not.toHaveProperty('calendarLink')
    })

    it('10:58: main names the next meeting, so the recording is not pinned to the one that is ending', async () => {
      const now = Date.now()
      useCalendarStore.getState().setEvents([
        createCalendarEvent({
          id: 'ending',
          startTime: now - 58 * 60_000,
          endTime: now + 2 * 60_000
        }),
        createCalendarEvent({
          id: 'next',
          startTime: now + 2 * 60_000,
          endTime: now + 62 * 60_000
        })
      ])
      main({
        current: () =>
          answer({
            kind: 'chosen',
            key: 'event:next',
            eventId: 'next',
            candidates: [],
            calendarLink: 'event'
          })
      })
      const onStart = renderControls()
      await record()
      await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
      expect(onStart).toHaveBeenCalledWith(
        'window:1',
        'Zoom Meeting',
        expect.objectContaining({ eventId: 'next', calendarLink: 'event' }),
        expect.objectContaining({ selectionEventId: 'next', calendarLink: 'event' }),
        { rememberSource: true }
      )
    })
  })

  describe('recording is never blocked by the calendar answer', () => {
    it('opens the window list when the answer fails, naming by start time', async () => {
      main({ current: () => Promise.reject(new Error('detection offline')) })
      const onStart = renderControls()
      await record()
      await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
      const [, , context, tracking] = onStart.mock.calls[0] as unknown as unknown[]
      expect(context).toEqual({ eventId: null, recurringEventId: null, providerHint: null })
      expect(tracking).not.toHaveProperty('calendarLink')
    })

    it("falls back to the renderer's own meeting, without a link, when the answer fails", async () => {
      const now = Date.now()
      useCalendarStore
        .getState()
        .setEvents([
          createCalendarEvent({ id: 'live', startTime: now - 60_000, endTime: now + 600_000 })
        ])
      main({ current: () => Promise.reject(new Error('detection offline')) })
      const onStart = renderControls()
      await record()
      await userEvent.click(await screen.findByRole('button', { name: /Zoom Meeting/ }))
      const [, , context] = onStart.mock.calls[0] as unknown as unknown[]
      expect(context).toMatchObject({ eventId: 'live' })
      expect(context).not.toHaveProperty('calendarLink')
    })

    it('ignores a malformed answer', async () => {
      main({ current: () => ({ nonsense: true }) })
      renderControls()
      await record()
      expect(await screen.findByRole('button', { name: /Zoom Meeting/ })).toBeInTheDocument()
    })

    it('stops waiting for an answer that never comes after the time limit', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: false })
      try {
        main({ current: () => new Promise(() => {}) })
        const onStart = renderControls()
        fireEvent.click(screen.getByRole('button', { name: 'Record', exact: true }))
        await vi.advanceTimersByTimeAsync(1900)
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        await vi.advanceTimersByTimeAsync(200)
        fireEvent.click(screen.getByRole('button', { name: /Zoom Meeting/ }))
        expect(onStart).toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it("starts with the user's pick when main does not answer the pick in time", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: false })
      try {
        main({ current: () => answer(), picked: () => new Promise(() => {}) })
        const onStart = renderControls()
        fireEvent.click(screen.getByRole('button', { name: 'Record', exact: true }))
        await vi.advanceTimersByTimeAsync(10)
        fireEvent.click(screen.getByRole('button', { name: /Synthetic alpha/ }))
        await vi.advanceTimersByTimeAsync(2100)
        fireEvent.click(screen.getByRole('button', { name: /Zoom Meeting/ }))
        expect(onStart).toHaveBeenCalledWith(
          'window:1',
          'Zoom Meeting',
          expect.objectContaining({ eventId: 'a', calendarLink: 'event' }),
          expect.anything(),
          { rememberSource: true }
        )
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
