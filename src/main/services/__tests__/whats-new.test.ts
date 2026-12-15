import { beforeEach, describe, expect, it, vi } from 'vitest'

const appState = vi.hoisted(() => ({ isPackaged: false }))
vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.3.0',
    get isPackaged() {
      return appState.isPackaged
    }
  }
}))

import { WhatsNewService, whatsNewAppVersion } from '../whats-new'
import { WHATS_NEW_LABEL_LIFETIME_MS, type WhatsNewRelease } from '../../../shared/whats-new'
import type { PrefsStore } from '../prefs-store'

class FakePrefs {
  onboardingComplete = true
  seen: string | null = null
  labelsSeen: string[] = []
  firstShown: Record<string, number> = {}
  isOnboardingComplete = () => this.onboardingComplete
  getWhatsNewSeenVersion = () => this.seen
  setWhatsNewSeenVersion = (version: string) => {
    this.seen = version
  }
  getWhatsNewLabelsSeen = () => this.labelsSeen
  markWhatsNewLabelSeen = (label: string) => {
    this.labelsSeen.push(label)
  }
  getWhatsNewLabelsFirstShown = () => this.firstShown
  recordWhatsNewLabelShown = (label: string, at: number) => {
    this.firstShown[label] ??= at
  }
}

const releases: WhatsNewRelease[] = [
  {
    version: '1.3.6',
    prompt: 'card',
    items: [
      {
        id: '1.3.6-a',
        icon: 'calendar',
        titleKey: 'nav.upcoming',
        bodyKey: 'nav.upcoming',
        newLabel: 'settings-calendars'
      },
      {
        id: '1.3.6-mac',
        icon: 'calendar',
        titleKey: 'nav.upcoming',
        bodyKey: 'nav.upcoming',
        platforms: ['darwin']
      }
    ]
  },
  {
    version: '1.4.0',
    prompt: 'dot',
    items: [{ id: '1.4.0-a', icon: 'clock', titleKey: 'nav.upcoming', bodyKey: 'nav.upcoming' }]
  }
].sort((a, b) => (a.version < b.version ? 1 : -1)) as WhatsNewRelease[]

describe('whatsNewAppVersion', () => {
  beforeEach(() => {
    appState.isPackaged = false
  })

  it('always uses the app version in a packaged build, whatever the environment says', () => {
    appState.isPackaged = true
    expect(whatsNewAppVersion({ AUTODOC_E2E: '1', AUTODOC_E2E_APP_VERSION: '1.3.6' })).toBe('1.3.0')
    expect(whatsNewAppVersion({ AUTODOC_E2E: '1' })).toBe('1.3.0')
  })

  it('uses the app version, and ignores the override outside E2E runs', () => {
    expect(whatsNewAppVersion({})).toBe('1.3.0')
    expect(whatsNewAppVersion({ AUTODOC_E2E_APP_VERSION: '1.3.6' })).toBe('1.3.0')
    expect(whatsNewAppVersion({ AUTODOC_TEST_MODE: '1', AUTODOC_E2E_APP_VERSION: '1.3.6' })).toBe(
      '1.3.0'
    )
  })

  it('lets an E2E run stand in for a release, but only with a real version', () => {
    expect(whatsNewAppVersion({ AUTODOC_E2E: '1', AUTODOC_E2E_APP_VERSION: '1.3.6' })).toBe('1.3.6')
  })

  it('announces nothing in an E2E run that names no release, whatever Electron reports', () => {
    expect(whatsNewAppVersion({ AUTODOC_E2E: '1', AUTODOC_E2E_APP_VERSION: 'soon' })).toBe('0.0.0')
    expect(whatsNewAppVersion({ AUTODOC_E2E: '1' })).toBe('0.0.0')
  })
})

describe('WhatsNewService', () => {
  let prefs: FakePrefs
  let now: number
  let version: string
  let platform: string
  const service = () =>
    new WhatsNewService(prefs as unknown as PrefsStore, {
      getAppVersion: () => version,
      getPlatform: () => platform,
      now: () => now,
      releases
    })

  beforeEach(() => {
    prefs = new FakePrefs()
    now = 1_000_000
    version = '1.3.6-internal.5'
    platform = 'darwin'
  })

  it('offers the newest release to an upgraded profile that never recorded one', () => {
    const pending = service().getPending()
    expect(pending.releases.map((r) => r.version)).toEqual(['1.3.6'])
    expect(pending.hasCard).toBe(true)
  })

  it('applies the platform filter to the items it returns', () => {
    platform = 'win32'
    expect(
      service()
        .getPending()
        .releases[0].items.map((i) => i.id)
    ).toEqual(['1.3.6-a'])
    platform = 'darwin'
    expect(
      service()
        .getPending()
        .releases[0].items.map((i) => i.id)
    ).toEqual(['1.3.6-a', '1.3.6-mac'])
  })

  it('offers nothing once seen, and nothing for a patch release', () => {
    const s = service()
    s.markSeen()
    expect(prefs.seen).toBe('1.3.6')
    expect(s.getPending()).toEqual({ releases: [], hasCard: false })
    version = '1.3.7'
    expect(service().getPending().releases).toEqual([])
  })

  it('reports a dot release as pending without asking for the card', () => {
    version = '1.4.0'
    prefs.seen = '1.3.6'
    expect(service().getPending()).toMatchObject({ hasCard: false })
    expect(
      service()
        .getPending()
        .releases.map((r) => r.version)
    ).toEqual(['1.4.0'])
  })

  it('lists every unseen release newest first, and records the app version when seen', () => {
    version = '1.4.0'
    prefs.seen = '1.3.5'
    const s = service()
    expect(s.getPending().releases.map((r) => r.version)).toEqual(['1.4.0', '1.3.6'])
    s.markSeen()
    expect(prefs.seen).toBe('1.4.0')
  })

  it('never moves the seen version backwards after a downgrade', () => {
    prefs.seen = '1.5.0'
    service().markSeen()
    expect(prefs.seen).toBe('1.5.0')
  })

  it('announces nothing during onboarding and records nothing', () => {
    prefs.onboardingComplete = false
    const s = service()
    expect(s.getPending()).toEqual({ releases: [], hasCard: false })
    s.markSeen()
    expect(prefs.seen).toBeNull()
    expect(prefs.firstShown).toEqual({})
  })

  it('leaves releases newer than the running app out of the sheet and the pills', () => {
    prefs.seen = '1.4.0'
    version = '1.3.6'
    const s = service()
    expect(s.getAll().map((r) => r.version)).toEqual(['1.3.6'])
    s.markSeen()
    version = '1.2.0'
    expect(service().getAll()).toEqual([])
    expect(service().getVisibleLabels()).toEqual([])
  })

  it('lists every release for the platform for the sheet, seen or not', () => {
    prefs.seen = '1.4.0'
    version = '1.4.0'
    expect(
      service()
        .getAll()
        .map((r) => r.version)
    ).toEqual(['1.4.0', '1.3.6'])
  })

  describe('"New" pills', () => {
    it('start only when the user is told about the feature', () => {
      const s = service()
      expect(s.getVisibleLabels()).toEqual([])
      s.markSeen()
      expect(prefs.firstShown).toEqual({ '1.3.6-a': now })
      expect(s.getVisibleLabels()).toEqual([{ itemId: '1.3.6-a', label: 'settings-calendars' }])
    })

    it('never appear for a profile that was already at the release (a new install)', () => {
      prefs.seen = '1.3.6'
      const s = service()
      s.markSeen()
      expect(s.getVisibleLabels()).toEqual([])
    })

    it('go once the user has reached the section', () => {
      const s = service()
      s.markSeen()
      s.markLabelSeen('1.3.6-a')
      expect(s.getVisibleLabels()).toEqual([])
    })

    it('expire 14 days after they were first shown', () => {
      const s = service()
      s.markSeen()
      now += WHATS_NEW_LABEL_LIFETIME_MS - 1
      expect(s.getVisibleLabels()).toEqual([{ itemId: '1.3.6-a', label: 'settings-calendars' }])
      now += 1
      expect(s.getVisibleLabels()).toEqual([])
    })

    it('keep the first time they were shown when the list is reopened', () => {
      const s = service()
      s.markSeen()
      const first = now
      now += 1000
      prefs.seen = null
      s.markSeen()
      expect(prefs.firstShown['1.3.6-a']).toBe(first)
    })

    it('ignore an item the app does not know, or one without a pill', () => {
      service().markLabelSeen('something-else')
      service().markLabelSeen('1.3.6-mac')
      service().markLabelSeen(42)
      expect(prefs.labelsSeen).toEqual([])
    })

    it('are tracked per item, so a later release can reuse the place for a new feature', () => {
      const reuse: WhatsNewRelease[] = [
        {
          version: '1.5.0',
          prompt: 'card',
          items: [
            {
              id: '1.5.0-b',
              icon: 'calendar',
              titleKey: 'nav.upcoming',
              bodyKey: 'nav.upcoming',
              newLabel: 'settings-calendars'
            }
          ]
        },
        ...releases
      ]
      prefs.labelsSeen = ['1.3.6-a']
      prefs.firstShown = { '1.3.6-a': now }
      version = '1.5.0'
      prefs.seen = '1.3.6'
      const s = new WhatsNewService(prefs as unknown as PrefsStore, {
        getAppVersion: () => version,
        getPlatform: () => platform,
        now: () => now,
        releases: reuse
      })
      expect(s.getVisibleLabels()).toEqual([])
      s.markSeen()
      expect(s.getVisibleLabels()).toEqual([{ itemId: '1.5.0-b', label: 'settings-calendars' }])
    })
  })
})
