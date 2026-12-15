import type { MessageKey } from './i18n/messages/en'

/** Where a release item's button takes the user. */
export type WhatsNewActionTarget = 'settings-calendars' | 'calendar-picker-google' | 'upcoming'

export interface WhatsNewAction {
  labelKey: MessageKey
  target: WhatsNewActionTarget
}

/** Icons the announcement rows can draw (see AnnouncementRow). */
export type WhatsNewIcon = 'calendar' | 'calendar-check' | 'mail' | 'overlap' | 'clock'

export type WhatsNewPlatform = 'darwin' | 'win32'

/** An in-context "New" pill that a feature shows beside its own heading. */
export type WhatsNewLabel = 'settings-calendars'

export interface WhatsNewItem {
  /** Stable, e.g. '1.3.6-calendar-choice'. Never reuse or rename one. */
  id: string
  icon: WhatsNewIcon
  titleKey: MessageKey
  bodyKey: MessageKey
  /** Omitted = both platforms. */
  platforms?: WhatsNewPlatform[]
  action?: WhatsNewAction
  newLabel?: WhatsNewLabel
  /** A community contributor: `name` is their GitHub handle as shown, `url` their GitHub profile. */
  credit?: { name: string; url: string }
}

export interface WhatsNewRelease {
  /** x.y.z */
  version: string
  items: WhatsNewItem[]
}

/** The public changelog. Its headings are `## [x.y.z] — date`; see docs/whats-new.md. */
export const CHANGELOG_URL = 'https://github.com/DuetDisplay/AutoDoc/blob/main/CHANGELOG.md'

/** How long a "New" pill may show after it was first shown, if the user never reaches it. */
export const WHATS_NEW_LABEL_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000

/** Newest first. Feature releases only; a patch release adds no entry. */
export const WHATS_NEW: WhatsNewRelease[] = [
  {
    version: '1.3.6',
    items: [
      {
        id: '1.3.6-calendar-choice',
        icon: 'calendar-check',
        titleKey: 'whatsNew.v136CalendarChoiceTitle',
        bodyKey: 'whatsNew.v136CalendarChoiceBody',
        action: { labelKey: 'upcoming.alertChooseCalendars', target: 'calendar-picker-google' },
        newLabel: 'settings-calendars'
      },
      {
        id: '1.3.6-macos-calendar',
        icon: 'calendar',
        titleKey: 'whatsNew.v136MacosCalendarTitle',
        bodyKey: 'whatsNew.v136MacosCalendarBody',
        platforms: ['darwin'],
        action: { labelKey: 'settings.addMacosCalendarShort', target: 'settings-calendars' }
      },
      {
        id: '1.3.6-outlook-classic',
        icon: 'mail',
        titleKey: 'whatsNew.v136OutlookClassicTitle',
        bodyKey: 'whatsNew.v136OutlookClassicBody',
        platforms: ['win32'],
        action: { labelKey: 'settings.addLocalOutlookClassic', target: 'settings-calendars' },
        credit: { name: '@Indigo744', url: 'https://github.com/Indigo744' }
      },
      {
        id: '1.3.6-meeting-chooser',
        icon: 'overlap',
        titleKey: 'whatsNew.v136MeetingChooserTitle',
        bodyKey: 'whatsNew.v136MeetingChooserBody'
      },
      {
        id: '1.3.6-upcoming',
        icon: 'clock',
        titleKey: 'whatsNew.v136UpcomingTitle',
        bodyKey: 'whatsNew.v136UpcomingBody',
        action: { labelKey: 'whatsNew.openUpcoming', target: 'upcoming' }
      }
    ]
  }
]

const VERSION = /^(\d+)\.(\d+)\.(\d+)/

/**
 * The x.y.z part of an app version. A prerelease or build suffix ("1.3.6-internal.5") is
 * dropped, so every build of 1.3.6 counts as 1.3.6. Null when the value is not a version.
 */
export function baseVersion(version: unknown): string | null {
  if (typeof version !== 'string') return null
  const match = VERSION.exec(version.trim())
  return match ? `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}` : null
}

/** Negative when a < b, 0 when equal, positive when a > b. Suffixes are ignored; unparseable sorts lowest. */
export function compareVersions(a: string, b: string): number {
  const left = baseVersion(a)?.split('.').map(Number) ?? [-1, -1, -1]
  const right = baseVersion(b)?.split('.').map(Number) ?? [-1, -1, -1]
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return 0
}

/** Releases for one platform: items for other platforms are dropped, and so is any release left empty. */
export function releasesFor(
  platform: string,
  releases: readonly WhatsNewRelease[] = WHATS_NEW
): WhatsNewRelease[] {
  return releases.flatMap((release) => {
    const items = release.items.filter(
      (item) => !item.platforms || (item.platforms as string[]).includes(platform)
    )
    return items.length > 0 ? [{ ...release, items }] : []
  })
}

/**
 * Releases the user has not been told about: newer than the version they last saw, and not newer
 * than the running app. Newest first. A profile that has never recorded a seen version is an
 * existing user upgrading from before this system, so only the newest applicable release counts.
 */
export function unseenReleases(
  appVersion: string,
  seenVersion: string | null | undefined,
  platform: string,
  releases: readonly WhatsNewRelease[] = WHATS_NEW
): WhatsNewRelease[] {
  const current = baseVersion(appVersion)
  if (!current) return []
  const seen = baseVersion(seenVersion)
  const applicable = releasesFor(platform, releases)
    .filter((release) => compareVersions(release.version, current) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version))
  if (seen === null) return applicable.slice(0, 1)
  return applicable.filter((release) => compareVersions(release.version, seen) > 0)
}

/** What the main process tells the renderer about releases the user has not seen yet. */
export interface WhatsNewPending {
  /** Newest first. */
  releases: WhatsNewRelease[]
}

/**
 * A "New" pill that is currently due: the item that announced it and the place it is drawn.
 * State is kept per item, so a later release may reuse the same place for its own feature.
 */
export interface WhatsNewVisibleLabel {
  itemId: string
  label: WhatsNewLabel
}

export const WHATS_NEW_LABELS: readonly WhatsNewLabel[] = ['settings-calendars']

export function isWhatsNewLabel(value: unknown): value is WhatsNewLabel {
  return typeof value === 'string' && (WHATS_NEW_LABELS as readonly string[]).includes(value)
}
