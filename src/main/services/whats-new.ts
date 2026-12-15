import { app } from 'electron'
import type { PrefsStore } from './prefs-store'
import {
  WHATS_NEW,
  WHATS_NEW_LABEL_LIFETIME_MS,
  baseVersion,
  compareVersions,
  releasesFor,
  unseenReleases,
  type WhatsNewPending,
  type WhatsNewVisibleLabel,
  type WhatsNewRelease
} from '../../shared/whats-new'

/**
 * The version "What's new" compares against. package.json stays at the public base version and
 * the release workflow stamps the real one at build time.
 *
 * E2E runs launch the compiled app from out/, where Electron cannot find package.json and
 * app.getVersion() is Electron's own version (a number far above any release). So an E2E run
 * announces nothing unless the test names a version with AUTODOC_E2E_APP_VERSION, which stands in
 * for a release without building one. Both rules apply to unpackaged E2E runs only; a packaged
 * build always reports its own version and never reads the variable.
 */
export function whatsNewAppVersion(env: NodeJS.ProcessEnv = process.env): string {
  // A packaged build always reports its own version, whatever the environment says.
  if (env.AUTODOC_E2E === '1' && !app.isPackaged) {
    const override = env.AUTODOC_E2E_APP_VERSION?.trim()
    return override && baseVersion(override) ? override : '0.0.0'
  }
  return app.getVersion()
}

export interface WhatsNewServiceOptions {
  getAppVersion?: () => string
  getPlatform: () => string
  now?: () => number
  releases?: readonly WhatsNewRelease[]
}

/** Decides what the user has not been told about yet, and records that they have been told. */
export class WhatsNewService {
  private readonly getAppVersion: () => string
  private readonly getPlatform: () => string
  private readonly now: () => number
  private readonly releases: readonly WhatsNewRelease[]

  constructor(
    private readonly prefs: PrefsStore,
    options: WhatsNewServiceOptions
  ) {
    this.getAppVersion = options.getAppVersion ?? (() => whatsNewAppVersion())
    this.getPlatform = options.getPlatform
    this.now = options.now ?? Date.now
    this.releases = options.releases ?? WHATS_NEW
  }

  /** The version of the running build, as announcements see it. */
  getInstalledVersion(): string {
    return this.getAppVersion()
  }

  /**
   * Every release for this platform that this build has, newest first, for the sheet that
   * reopens them. A release newer than the running app (a downgrade, an older build) is left
   * out: it would list features the user does not have.
   */
  getAll(): WhatsNewRelease[] {
    const current = baseVersion(this.getAppVersion())
    if (!current) return []
    return releasesFor(this.getPlatform(), this.releases).filter(
      (release) => compareVersions(release.version, current) <= 0
    )
  }

  getPending(): WhatsNewPending {
    // Nothing is announced during onboarding; finishing it counts as having seen the current release.
    if (!this.prefs.isOnboardingComplete()) return { releases: [] }
    const releases = unseenReleases(
      this.getAppVersion(),
      this.prefs.getWhatsNewSeenVersion(),
      this.getPlatform(),
      this.releases
    )
    return { releases }
  }

  /** The user has been shown (or reopened) what is new: nothing is pending until the next release. */
  markSeen(): void {
    const version = baseVersion(this.getAppVersion())
    if (!version || !this.prefs.isOnboardingComplete()) return
    // The "New" pills start their clock when the user is told about the feature, not before.
    for (const release of this.getPending().releases) {
      for (const item of release.items) {
        if (item.newLabel) this.prefs.recordWhatsNewLabelShown(item.id, this.now())
      }
    }
    const seen = this.prefs.getWhatsNewSeenVersion()
    // Never move backwards after a downgrade: the newer release was already announced.
    if (seen === null || compareVersions(version, seen) > 0) {
      this.prefs.setWhatsNewSeenVersion(version)
    }
  }

  /**
   * Pills to show now: announced, not yet reached by the user, and younger than 14 days. State is
   * kept per item id, not per place, so a later release can reuse a place for a new feature.
   */
  getVisibleLabels(): WhatsNewVisibleLabel[] {
    const shown = this.prefs.getWhatsNewLabelsFirstShown()
    const seen = new Set(this.prefs.getWhatsNewLabelsSeen())
    const now = this.now()
    return this.getAll().flatMap((release) =>
      release.items.flatMap((item) =>
        item.newLabel &&
        item.id in shown &&
        !seen.has(item.id) &&
        now - shown[item.id] < WHATS_NEW_LABEL_LIFETIME_MS
          ? [{ itemId: item.id, label: item.newLabel }]
          : []
      )
    )
  }

  /** The user reached the place a pill was drawn. Only an item that has a pill can be marked. */
  markLabelSeen(itemId: unknown): void {
    if (typeof itemId !== 'string') return
    const known = this.releases.some((release) =>
      release.items.some((item) => item.id === itemId && item.newLabel)
    )
    if (known) this.prefs.markWhatsNewLabelSeen(itemId)
  }
}
