import { CHANGELOG_URL, baseVersion } from '../../shared/whats-new'

const CHANGELOG_RAW_URL = 'https://raw.githubusercontent.com/DuetDisplay/AutoDoc/main/CHANGELOG.md'
const FETCH_TIMEOUT_MS = 3000

/** Reads a text page. Injectable so tests never reach the network. */
export type FetchText = (url: string, timeoutMs: number) => Promise<string>

export const fetchText: FetchText = async (url, timeoutMs) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.text()
}

/** GitHub's anchor for a heading: lowercase, only letters, digits, spaces, hyphens and underscores, spaces to hyphens (repeats kept). */
export function changelogHeadingSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-')
}

/**
 * The public changelog, anchored to a version's `## [x.y.z] — date` heading (the date is not known
 * from the version, so the heading is looked up). Any problem — no or invalid version, offline,
 * slow, not 200, heading missing — gives the top of the changelog.
 */
export async function changelogUrlFor(
  version: unknown,
  read: FetchText = fetchText
): Promise<string> {
  const valid =
    typeof version === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/.test(version.trim())
  const base = valid ? baseVersion(version) : null
  if (!base) return CHANGELOG_URL
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const text = await Promise.race([
      read(CHANGELOG_RAW_URL, FETCH_TIMEOUT_MS),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out')), FETCH_TIMEOUT_MS)
      })
    ])
    const heading = text.split(/\r?\n/).find((line) => line.startsWith(`## [${base}]`))
    return heading ? `${CHANGELOG_URL}#${changelogHeadingSlug(heading.slice(3))}` : CHANGELOG_URL
  } catch {
    return CHANGELOG_URL
  } finally {
    clearTimeout(timer)
  }
}
