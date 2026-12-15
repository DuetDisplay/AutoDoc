import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHANGELOG_URL } from '../../../shared/whats-new'
import { changelogHeadingSlug, changelogUrlFor } from '../changelog-link'

const CHANGELOG = [
  '# Changelog',
  '',
  '## [Unreleased]',
  '',
  '## [1.3.5] — 2026-12-08',
  '- something',
  '',
  '## [1.3.4] - 2026-11-17',
  '- older'
].join('\n')

describe('changelogHeadingSlug', () => {
  it("follows GitHub's anchors and keeps repeated hyphens", () => {
    expect(changelogHeadingSlug('[1.3.5] — 2026-12-08')).toBe('135--2026-12-08')
    expect(changelogHeadingSlug('[1.3.4] - 2026-11-17')).toBe('134---2026-11-17')
    expect(changelogHeadingSlug('  [1.10.0] — 2027-01-02  ')).toBe('1100--2027-01-02')
  })
})

describe('changelogUrlFor', () => {
  afterEach(() => vi.useRealTimers())
  const reads = (text: string) => vi.fn(async () => text)

  it('opens the top, without fetching, when no version is named', async () => {
    const read = reads(CHANGELOG)
    expect(await changelogUrlFor(undefined, read)).toBe(CHANGELOG_URL)
    expect(read).not.toHaveBeenCalled()
  })

  it("anchors to the version's heading, however it writes the dash", async () => {
    const read = reads(CHANGELOG)
    expect(await changelogUrlFor('1.3.5', read)).toBe(`${CHANGELOG_URL}#135--2026-12-08`)
    expect(await changelogUrlFor('1.3.4', read)).toBe(`${CHANGELOG_URL}#134---2026-11-17`)
    expect(read).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/DuetDisplay/AutoDoc/main/CHANGELOG.md',
      1500
    )
  })

  it('ignores a build suffix on the version', async () => {
    expect(await changelogUrlFor('1.3.5-internal.6', reads(CHANGELOG))).toBe(
      `${CHANGELOG_URL}#135--2026-12-08`
    )
  })

  it('does not take 1.3.50 for 1.3.5, and opens the top when the heading is missing', async () => {
    expect(await changelogUrlFor('1.3.50', reads(CHANGELOG))).toBe(CHANGELOG_URL)
    expect(await changelogUrlFor('1.9.0', reads(CHANGELOG))).toBe(CHANGELOG_URL)
  })

  it.each(['', 'soon', '1.3', 'evil.example', '1.3.5/../x', 42, null, {}])(
    'opens the top, without fetching, for the invalid version %j',
    async (version) => {
      const read = reads(CHANGELOG)
      expect(await changelogUrlFor(version, read)).toBe(CHANGELOG_URL)
      expect(read).not.toHaveBeenCalled()
    }
  )

  it('opens the top when the fetch fails', async () => {
    const read = vi.fn(async () => {
      throw new Error('offline')
    })
    expect(await changelogUrlFor('1.3.5', read)).toBe(CHANGELOG_URL)
  })

  it('opens the top when the page is too slow', async () => {
    vi.useFakeTimers()
    const read = vi.fn(
      (_url: string, timeoutMs: number) =>
        new Promise<string>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out')), timeoutMs)
        )
    )
    const result = changelogUrlFor('1.3.5', read)
    expect(read).toHaveBeenCalledWith(expect.any(String), 1500)
    await vi.advanceTimersByTimeAsync(1500)
    expect(await result).toBe(CHANGELOG_URL)
  })
})
