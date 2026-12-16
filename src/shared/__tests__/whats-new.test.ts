import { describe, expect, it } from 'vitest'
import {
  WHATS_NEW,
  baseVersion,
  compareVersions,
  isWhatsNewLabel,
  releasesFor,
  unseenReleases,
  type WhatsNewRelease
} from '../whats-new'
import { en } from '../i18n/messages/en'

const item = (
  id: string,
  platforms?: ('darwin' | 'win32')[]
): WhatsNewRelease['items'][number] => ({
  id,
  icon: 'calendar',
  titleKey: 'nav.upcoming',
  bodyKey: 'nav.upcoming',
  platforms
})
const release = (version: string, items = [item(`${version}-a`)]): WhatsNewRelease => ({
  version,
  items
})

describe('version helpers', () => {
  it('reads the x.y.z part and ignores a prerelease or build suffix', () => {
    expect(baseVersion('1.3.6')).toBe('1.3.6')
    expect(baseVersion('1.3.6-internal.5')).toBe('1.3.6')
    expect(baseVersion(' 1.3.6+build.7 ')).toBe('1.3.6')
    expect(baseVersion('1.3')).toBeNull()
    expect(baseVersion('abc')).toBeNull()
    expect(baseVersion(undefined)).toBeNull()
  })

  it('compares numerically, not as text', () => {
    expect(compareVersions('1.3.10', '1.3.9')).toBeGreaterThan(0)
    expect(compareVersions('1.4.0', '1.3.99')).toBeGreaterThan(0)
    expect(compareVersions('1.3.6', '1.3.6-internal.5')).toBe(0)
    expect(compareVersions('1.3.5', '1.3.6')).toBeLessThan(0)
    expect(compareVersions('nope', '0.0.1')).toBeLessThan(0)
  })
})

describe('releasesFor', () => {
  const releases = [
    release('1.4.0', [item('mac-only', ['darwin'])]),
    release('1.3.6', [item('both'), item('win-only', ['win32'])])
  ]

  it('drops items for other platforms and releases left empty', () => {
    expect(
      releasesFor('win32', releases).map((r) => [r.version, r.items.map((i) => i.id)])
    ).toEqual([['1.3.6', ['both', 'win-only']]])
    expect(
      releasesFor('darwin', releases).map((r) => [r.version, r.items.map((i) => i.id)])
    ).toEqual([
      ['1.4.0', ['mac-only']],
      ['1.3.6', ['both']]
    ])
    expect(releasesFor('linux', releases).map((r) => r.items.map((i) => i.id))).toEqual([['both']])
  })

  it('does not change the releases it was given', () => {
    releasesFor('darwin', releases)
    expect(releases[1].items).toHaveLength(2)
  })
})

describe('unseenReleases', () => {
  const releases = [release('1.5.0'), release('1.4.0'), release('1.3.6')]
  const versions = (list: WhatsNewRelease[]) => list.map((r) => r.version)

  it('returns releases newer than the seen version and not newer than the app, newest first', () => {
    expect(versions(unseenReleases('1.4.0', '1.3.5', 'darwin', releases))).toEqual([
      '1.4.0',
      '1.3.6'
    ])
    expect(versions(unseenReleases('1.5.0', '1.4.0', 'darwin', releases))).toEqual(['1.5.0'])
  })

  it('shows nothing once the current release was seen, and nothing for a patch release', () => {
    expect(unseenReleases('1.3.6', '1.3.6', 'darwin', releases)).toEqual([])
    expect(unseenReleases('1.3.7', '1.3.6', 'darwin', releases)).toEqual([])
    expect(unseenReleases('1.3.7', '1.3.5', 'darwin', releases).map((r) => r.version)).toEqual([
      '1.3.6'
    ])
  })

  it('counts a prerelease build as its release', () => {
    expect(versions(unseenReleases('1.3.6-internal.5', '1.3.5', 'darwin', releases))).toEqual([
      '1.3.6'
    ])
    expect(unseenReleases('1.3.6-internal.5', '1.3.6', 'darwin', releases)).toEqual([])
  })

  it('shows only the newest applicable release when nothing was ever recorded', () => {
    expect(versions(unseenReleases('1.5.0', null, 'darwin', releases))).toEqual(['1.5.0'])
    expect(versions(unseenReleases('1.4.2', undefined, 'darwin', releases))).toEqual(['1.4.0'])
    expect(unseenReleases('1.3.0', null, 'darwin', releases)).toEqual([])
  })

  it('never shows a release newer than the running app', () => {
    expect(unseenReleases('1.3.0', '1.2.0', 'darwin', releases)).toEqual([])
  })

  it('applies the platform filter before deciding what is newest', () => {
    const mixed = [release('1.4.0', [item('mac', ['darwin'])]), release('1.3.6')]
    expect(versions(unseenReleases('1.4.0', null, 'win32', mixed))).toEqual(['1.3.6'])
    expect(versions(unseenReleases('1.4.0', null, 'darwin', mixed))).toEqual(['1.4.0'])
  })

  it('shows nothing when the app version is not a version', () => {
    expect(unseenReleases('dev', '1.0.0', 'darwin', releases)).toEqual([])
  })
})

describe('the release data', () => {
  it('gives every credit a GitHub profile address that matches its handle', () => {
    const credits = WHATS_NEW.flatMap((r) => r.items).flatMap((i) => (i.credit ? [i.credit] : []))
    expect(credits.length).toBeGreaterThan(0)
    for (const { name, url } of credits) {
      expect(name).toMatch(/^@[A-Za-z0-9-]+$/)
      expect(url).toBe(`https://github.com/${name.slice(1)}`)
    }
  })

  it('lists newest first, with unique stable item ids and real strings', () => {
    const versions = WHATS_NEW.map((r) => r.version)
    expect([...versions].sort((a, b) => compareVersions(b, a))).toEqual(versions)
    const ids = WHATS_NEW.flatMap((r) => r.items.map((i) => i.id))
    expect(new Set(ids).size).toBe(ids.length)
    for (const entry of WHATS_NEW) {
      expect(baseVersion(entry.version)).toBe(entry.version)
      for (const it of entry.items) {
        expect(it.id.startsWith(`${entry.version}-`)).toBe(true)
        expect(en[it.titleKey]).toBeTruthy()
        expect(en[it.bodyKey]).toBeTruthy()
        if (it.action) expect(en[it.action.labelKey]).toBeTruthy()
        if (it.newLabel) expect(isWhatsNewLabel(it.newLabel)).toBe(true)
      }
    }
  })

  it('gives 1.3.6 the platform-correct rows', () => {
    const ids = (platform: string) =>
      releasesFor(platform)[0].items.map((i) => i.id.replace('1.3.6-', ''))
    expect(ids('darwin')).toEqual([
      'calendar-choice',
      'macos-calendar',
      'meeting-chooser',
      'upcoming'
    ])
    expect(ids('win32')).toEqual([
      'calendar-choice',
      'outlook-classic',
      'meeting-chooser',
      'upcoming'
    ])
  })
})
