import type { CalendarEvent } from './types'

/** The meeting apps AutoDoc can tell apart from a link or a native-app signal. */
export type MeetingAppId = 'zoom' | 'teams' | 'google_meet' | 'webex' | 'slack'

/** Whether an event's meeting link points at the app the call is running in. */
export type LinkAgreement = 'match' | 'conflict' | 'none'

// Host suffixes, matched on whole labels: `zoom.us` and `us02web.zoom.us`, never `notzoom.us`.
const APP_HOSTS: readonly { app: MeetingAppId; hosts: readonly string[] }[] = [
  { app: 'zoom', hosts: ['zoom.us', 'zoomgov.com'] },
  { app: 'teams', hosts: ['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft'] },
  { app: 'google_meet', hosts: ['meet.google.com'] },
  { app: 'webex', hosts: ['webex.com'] },
  { app: 'slack', hosts: ['slack.com'] }
]

function hostOf(url: string): string | null {
  const trimmed = url.trim()
  if (!trimmed) return null
  for (const candidate of [trimmed, `https://${trimmed}`]) {
    try {
      const host = new URL(candidate).hostname.toLowerCase().replace(/\.$/, '')
      if (host) return host
    } catch {
      // Try the next form.
    }
  }
  return null
}

/**
 * The meeting app a link opens, or null when there is no link or it is not one we know.
 * Stricter than the substring checks it replaces: only the link's host counts, so a link
 * that merely mentions another app in its path or query names nothing.
 */
export function meetingAppFromUrl(url: string | null | undefined): MeetingAppId | null {
  if (!url) return null
  const host = hostOf(url)
  if (!host) return null
  for (const { app, hosts } of APP_HOSTS) {
    if (hosts.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) return app
  }
  return null
}

/**
 * How an event's link relates to the app the call is running in (`appId`: a native provider id
 * or the renderer's window hint).
 * - `match`: the link opens that app.
 * - `conflict`: the link opens a different known app.
 * - `none`: no link, a link we do not recognise (a native app's call can still belong to an
 *   event with a vanity or redirect link), or no app to compare with. Neutral either way.
 */
export function linkAgreement(
  event: Pick<CalendarEvent, 'meetingUrl'>,
  appId: string | null | undefined
): LinkAgreement {
  if (!appId) return 'none'
  const linkApp = meetingAppFromUrl(event.meetingUrl)
  if (!linkApp) return 'none'
  return linkApp === appId ? 'match' : 'conflict'
}
