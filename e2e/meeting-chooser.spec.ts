import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import path from 'node:path'
import { translate } from '../src/shared/i18n'
import type { UiLanguageCode } from '../src/shared/ui-language'
import type { E2EScenario } from '../src/shared/e2e'
import type { CalendarAccount, CalendarEvent } from '../src/shared/types'
import {
  completeOnboarding,
  installFakeCaptureDevices,
  launchIsolatedE2EApp,
  pollDetection,
  setDetectionState
} from './helpers/electron-app'
import { setUi } from './helpers/ui-layout'

// Two overlapping meetings in progress from two calendars, and a Zoom call that matches neither:
// the detector cannot tell them apart and asks. Screenshots land in test-results/ (not committed).
const SHOTS = path.join(process.cwd(), 'test-results', 'meeting-chooser')

function fixture(platform: 'darwin' | 'win32'): E2EScenario {
  const now = Date.now()
  const accounts: CalendarAccount[] = [
    { id: 'chooser-google', provider: 'google', email: 'work@example.test', connectedAt: now },
    { id: 'chooser-outlook', provider: 'local-outlook', email: '', connectedAt: now }
  ]
  const event = (
    id: string,
    accountId: string,
    provider: CalendarEvent['provider'],
    title: string,
    startMinutes: number,
    endMinutes: number
  ): CalendarEvent => ({
    id: `${provider}_${id}`,
    externalId: id,
    accountId,
    provider,
    recurringEventId: null,
    title,
    startTime: now + startMinutes * 60_000,
    endTime: now + endMinutes * 60_000,
    attendees: [],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: now
  })
  return {
    platform,
    permissions: { microphone: true, screen: true },
    calendar: {
      accounts,
      events: [
        event('planning', 'chooser-google', 'google', 'ZZ demo planning', -10, 20),
        event(
          'planning-team',
          'chooser-outlook',
          'local-outlook',
          'ZZ demo planning (team)',
          -5,
          55
        )
      ]
    },
    recording: { sources: [{ id: 'window:chooser:0', name: 'Zoom Meeting', thumbnailDataUrl: '' }] }
  }
}

async function startCall(electronApp: ElectronApplication, page: Page): Promise<Page> {
  const bannerPromise = electronApp.waitForEvent('window')
  await setDetectionState(page, { providerActiveIds: ['us.zoom.xos'], micActive: true })
  await pollDetection(page)
  return await bannerPromise
}

const VARIANTS = [
  { name: 'light-en', language: 'en', theme: 'light' },
  { name: 'dark-de', language: 'de', theme: 'dark' }
] as const satisfies readonly { name: string; language: UiLanguageCode; theme: 'light' | 'dark' }[]

/** Text spans that must show in full: nothing cut by an ellipsis or clipped. */
const NOT_TRUNCATED = '.ctitle, .clabel, .ctime, span.truncate, .text-ink-muted'

async function truncated(scope: Locator): Promise<string[]> {
  return await scope.evaluate((root, selector) => {
    const nodes = root.matches(selector) ? [root] : []
    nodes.push(...Array.from(root.querySelectorAll<HTMLElement>(selector)))
    return nodes
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => (el.textContent ?? '').trim().slice(0, 40))
  }, NOT_TRUNCATED)
}

for (const platform of ['darwin', 'win32'] as const) {
  for (const variant of VARIANTS) {
    const { language, theme } = variant
    const tr = (key: Parameters<typeof translate>[1]): string => translate(language, key)
    const suffix = variant.name === 'light-en' ? platform : `${variant.name}-${platform}`

    test.describe(`meeting chooser (${platform}, ${variant.name})`, () => {
      test.setTimeout(90_000)

      test('banner shows the rows, and None starts a recording without a calendar meeting', async () => {
        const session = await launchIsolatedE2EApp(fixture(platform))
        try {
          const page = await session.electronApp.firstWindow()
          await completeOnboarding(page)
          await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible()
          await setUi(page, language, theme)
          await installFakeCaptureDevices(page)
          await page.evaluate(() => {
            ;(window as unknown as { __autoRecord: unknown[] }).__autoRecord = []
            window.electronAPI.on('detection:auto-record', (payload) =>
              (window as unknown as { __autoRecord: unknown[] }).__autoRecord.push(payload)
            )
          })

          const banner = await startCall(session.electronApp, page)
          const group = banner.getByRole('group', { name: tr('recording.meetingChoicesLabel') })
          await expect(group).toBeVisible()
          const rows = group.locator('.btn-choice')
          await expect(rows).toHaveCount(3)
          await expect(banner.locator('.toast')).toHaveClass(
            theme === 'dark' ? /dark/ : /^((?!dark).)*$/
          )

          const team = rows.filter({ hasText: 'ZZ demo planning (team)' })
          const first = rows
            .filter({ hasText: 'ZZ demo planning' })
            .filter({ hasNotText: '(team)' })
          // Each meeting row: a start-end range, its calendar, and a colour bar.
          await expect(first.locator('.ctime')).toContainText(/\d.*[–-].*\d/)
          await expect(team.locator('.ctime')).toContainText(/\d.*[–-].*\d/)
          await expect(group.locator('.csrc svg')).toHaveCount(2)
          await expect(group.locator('.clabel')).toHaveCount(2)
          const labels = await group.locator('.clabel').allTextContents()
          expect(labels.every((label) => label.trim().length > 0)).toBe(true)
          expect(new Set(labels).size).toBe(2)
          await expect(group.locator('.cbar[style]')).toHaveCount(2)
          // The None row: dashed, with the mic tile and its hint.
          const none = group.locator('#choice-none')
          await expect(none).toContainText(tr('recording.noneOfTheseMeetings'))
          await expect(none).toContainText(tr('recording.noneOfTheseMeetingsHint'))
          await expect(none.locator('.mic svg')).toBeVisible()
          await expect(none).toHaveCSS('border-top-style', 'dashed')

          // Let the slide-in finish, then measure: nothing is cut off, in width or height.
          await banner.evaluate(() =>
            Promise.all(
              document
                .querySelector('.toast')!
                .getAnimations()
                .map((a) => a.finished)
            )
          )
          await expect
            .poll(() =>
              banner.evaluate(
                () =>
                  window.innerHeight -
                  (document.querySelector('.toast') as HTMLElement).offsetHeight
              )
            )
            .toBeGreaterThanOrEqual(12)
          expect(
            await banner.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth + 1
            )
          ).toBe(true)
          // The title and calendar of the fixture meetings, and the None hint, are shown in full.
          expect(await truncated(group)).toEqual([])
          expect(await truncated(none.locator('#choice-none-hint'))).toEqual([])
          await banner.screenshot({ path: path.join(SHOTS, `banner-${suffix}.png`) })

          const closed = banner.waitForEvent('close')
          await none.click()
          await closed
          await expect
            .poll(async () =>
              page.evaluate(
                () => (window as unknown as { __autoRecord: unknown[] }).__autoRecord.length
              )
            )
            .toBe(1)
          const [payload] = await page.evaluate(
            () =>
              (window as unknown as { __autoRecord: Array<{ eventId: string | null }> })
                .__autoRecord
          )
          expect(payload.eventId).toBeNull()
          await expect(
            page.getByRole('button', { name: tr('recording.stopRecording'), exact: true })
          ).toBeVisible({ timeout: 15_000 })
        } finally {
          await session.cleanup()
        }
      })

      test('the in-app chooser shows the same rows, and Cancel closes it', async () => {
        const session = await launchIsolatedE2EApp(fixture(platform))
        try {
          const page = await session.electronApp.firstWindow()
          await page.setViewportSize({ width: 800, height: 700 })
          await completeOnboarding(page)
          await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible()
          await setUi(page, language, theme)
          await setDetectionState(page, { providerActiveIds: ['us.zoom.xos'], micActive: true })

          await page.getByRole('button', { name: tr('recording.record'), exact: true }).click()
          const dialog = page.getByRole('dialog', { name: tr('recording.whichMeetingTitle') })
          await expect(dialog).toBeVisible()
          const group = dialog.getByRole('group', { name: tr('recording.meetingChoicesLabel') })
          const buttons = group.getByRole('button')
          await expect(buttons).toHaveCount(3)
          // The order is the detector's; each meeting is found by its own title.
          const planning = buttons
            .filter({ hasText: 'ZZ demo planning' })
            .filter({ hasNotText: '(team)' })
          const team = buttons.filter({ hasText: 'ZZ demo planning (team)' })
          await expect(planning).toContainText(/\d.*[–-].*\d/)
          await expect(team).toContainText(/\d.*[–-].*\d/)
          await expect(group.getByTestId('meeting-row-bar')).toHaveCount(2)
          const none = buttons.filter({ hasText: tr('recording.noneOfTheseMeetings') })
          await expect(none).toContainText(tr('recording.noneOfTheseMeetingsHint'))
          await expect(buttons.last()).toContainText(tr('recording.noneOfTheseMeetings'))
          // Two different calendars: both named, and the labels differ.
          const sources = await group
            .locator('[title]')
            .evaluateAll((els) =>
              els.filter((el) => el.querySelector('svg')).map((el) => el.textContent?.trim() ?? '')
            )
          expect(sources).toHaveLength(2)
          expect(new Set(sources).size).toBe(2)
          // Nothing is cut off or overflowing at 800 px: titles, times, calendars and the hint.
          expect(await truncated(group)).toEqual([])
          const overflow = await dialog.evaluate((el) =>
            Array.from(el.querySelectorAll<HTMLElement>('button')).some(
              (b) => b.scrollWidth > b.clientWidth + 1
            )
          )
          expect(overflow).toBe(false)
          const cancel = dialog.getByRole('button', { name: tr('common.cancel') })
          const cancelBox = (await cancel.boundingBox())!
          const dialogBox = (await dialog.boundingBox())!
          expect(cancelBox.height).toBeLessThan(40)
          expect(cancelBox.x + cancelBox.width).toBeGreaterThan(dialogBox.x + dialogBox.width - 24)
          await page.screenshot({ path: path.join(SHOTS, `in-app-${suffix}.png`) })

          await cancel.click()
          await expect(dialog).toBeHidden()
        } finally {
          await session.cleanup()
        }
      })
    })
  }
}
