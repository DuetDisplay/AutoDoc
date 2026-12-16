import { ipcMain } from 'electron'
import type { WebContents } from 'electron'
import type { CurrentMeetingSelection, MeetingPickedResult } from '../../shared/types'

/** What the detection service offers the renderer's meeting chooser. */
export interface MeetingChoiceService {
  getCurrentMeetingSelection(windowHint?: string | null): Promise<CurrentMeetingSelection>
  handleMeetingPicked(request: unknown): MeetingPickedResult
}

// A meeting app id such as "zoom" or "google_meet": the renderer's reading of a window title.
const WINDOW_HINT_PATTERN = /^[a-z][a-z_]{0,31}$/

/**
 * `detection:current-meeting` and `detection:meeting-picked`. Only the main window may use
 * them; any other sender gets the answer that leaves a recording matched by start time.
 */
export function registerDetectionMeetingIpc(
  service: MeetingChoiceService,
  getMainWebContents: () => WebContents | null | undefined
): void {
  const fromMainWindow = (sender: unknown): boolean => {
    const main = getMainWebContents()
    return main != null && main === sender
  }

  ipcMain.handle(
    'detection:current-meeting',
    async (event, windowHint?: unknown): Promise<CurrentMeetingSelection> => {
      if (!fromMainWindow(event.sender)) {
        return {
          kind: 'none',
          key: 'none:unavailable',
          eventId: null,
          candidates: [],
          calendarLink: 'unknown',
          needsWindowHint: false
        }
      }
      const hint =
        typeof windowHint === 'string' && WINDOW_HINT_PATTERN.test(windowHint) ? windowHint : null
      return service.getCurrentMeetingSelection(hint)
    }
  )

  ipcMain.handle(
    'detection:meeting-picked',
    (event, request: unknown): MeetingPickedResult =>
      fromMainWindow(event.sender) ? service.handleMeetingPicked(request) : { accepted: false }
  )
}
