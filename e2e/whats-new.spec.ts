import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  bringMainWindowForward,
  closeE2EAppKeepingUserData,
  completeOnboarding,
  launchIsolatedE2EAppWithEnv,
  relaunchIsolatedE2EApp,
  removeE2EUserDataDir
} from './helpers/electron-app'
import { setContentSize, setUi, settleLayout } from './helpers/ui-layout'
import type { UiLanguageCode } from '../src/shared/ui-language'

// "What's new": the card an upgrading user sees once, the sidebar entry that reopens it, and the
// "New" pill beside Calendars in Settings. package.json stays at the public base version, so the
// E2E-only override stands in for the 1.3.6 release.
const SHOTS = path.join(process.cwd(), 'test-results', 'whats-new')
mkdirSync(SHOTS, { recursive: true })

const RELEASE_ENV = { AUTODOC_E2E_APP_VERSION: '1.3.6', ELECTRON_RENDERER_URL: '' }

const ROWS = {
  darwin: [
    'Choose your calendars',
    'macOS Calendar',
    'Which meeting is this?',
    'A clearer Upcoming'
  ],
  win32: [
    'Choose your calendars',
    'Outlook (classic)',
    'Which meeting is this?',
    'A clearer Upcoming'
  ]
} as const

/** A profile that finished onboarding on an earlier version, so What's new has not been shown. */
function upgradedProfile(seenVersion?: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autodoc-e2e-whatsnew-'))
  writeFileSync(
    path.join(dir, 'autodoc-prefs.json'),
    JSON.stringify({
      onboardingComplete: true,
      uiAppearanceAnnouncementInitialized: true,
      uiAppearanceAnnouncementPending: false,
      onboardingLanguageConfirmed: true,
      meetingLanguageAnnouncementDismissed: true,
      uiLanguage: 'en',
      launchAtLogin: false,
      analyticsConsent: false,
      diagnosticLogUploadConsent: false,
      notesEngineReadyDismissed: true,
      lowSpecMacProcessingBannerDismissed: true,
      ...(seenVersion ? { whatsNewSeenVersion: seenVersion } : {})
    })
  )
  return dir
}

const scenarioFor = (platform: 'darwin' | 'win32') => ({
  platform,
  permissions: { microphone: true, screen: true }
})

async function launch(userDataDir: string, platform: 'darwin' | 'win32') {
  const session = await relaunchIsolatedE2EApp(userDataDir, scenarioFor(platform), RELEASE_ENV)
  const page = await session.electronApp.firstWindow()
  await expect(page.getByRole('heading', { name: 'Upcoming', exact: true })).toBeVisible()
  // With no calendar connected the app shows a "Connect a calendar" toast, and announcements
  // wait for it. Dismiss it, as a user would, so the cases below test the card and not the toast.
  await page
    .getByTitle('Dismiss', { exact: true })
    .click({ timeout: 3000 })
    .catch(() => {})
  return { ...session, page }
}

async function restart(
  session: { electronApp: ElectronApplication; userDataDir: string },
  platform: 'darwin' | 'win32'
) {
  await closeE2EAppKeepingUserData(session.electronApp, session.userDataDir)
  return await launch(session.userDataDir, platform)
}

const card = (page: Page) => page.getByRole('dialog', { name: 'New in AutoDoc 1.3.6' })
const entry = (page: Page) => page.getByRole('button', { name: /^What's new/ })

/** The item titles, without the "AutoDoc x.y.z" heading a release may have above its rows. */
async function rowTitles(scope: ReturnType<Page['locator']>): Promise<string[]> {
  const titles = await scope.getByRole('heading', { level: 3 }).allTextContents()
  return titles.filter((title) => !title.startsWith('AutoDoc '))
}

for (const platform of ['darwin', 'win32'] as const) {
  test.describe(`What's new on ${platform}`, () => {
    test.setTimeout(120_000)

    for (const seen of [undefined, '1.3.5']) {
      test(`an upgrading profile (seen: ${seen ?? 'never recorded'}) sees the card once`, async () => {
        const dir = upgradedProfile(seen)
        let session = await launch(dir, platform)
        try {
          let { page } = session
          await expect(card(page)).toBeVisible()
          await expect(page.locator('dialog[open]')).toHaveCount(1)
          expect(await rowTitles(card(page))).toEqual(ROWS[platform])
          await expect(card(page).getByText('Hello')).toHaveCount(0)
          await expect(card(page).getByRole('button', { name: 'Later' })).toHaveCount(0)
          await expect(card(page).getByRole('button', { name: 'Got it' })).toBeFocused()
          await expect(entry(page)).toHaveAccessibleName("What's new New")
          await bringMainWindowForward(session.electronApp, page)
          await card(page).screenshot({
            animations: 'disabled',
            path: path.join(SHOTS, `card-${platform}-${seen ?? 'unset'}.png`)
          })

          await card(page).getByRole('button', { name: 'Got it' }).click()
          await expect(page.locator('dialog[open]')).toHaveCount(0)
          await expect(entry(page)).toHaveAccessibleName("What's new")

          // Gone for good after a relaunch: no card and no dot.
          session = await restart(session, platform)
          page = session.page
          await expect(page.getByRole('heading', { name: 'Upcoming', exact: true })).toBeVisible()
          await expect(entry(page)).toBeVisible()
          await expect(entry(page)).toHaveAccessibleName("What's new")
          await expect(page.locator('dialog[open]')).toHaveCount(0)
          expect(
            await page.evaluate(() => window.electronAPI.invoke('whats-new:get-pending'))
          ).toEqual({ releases: [], hasCard: false })

          // The sidebar entry reopens everything.
          await entry(page).click()
          const sheet = page.getByRole('dialog', { name: "What's new in AutoDoc" })
          await expect(sheet.getByRole('heading', { name: 'AutoDoc 1.3.6' })).toBeVisible()
          expect(await rowTitles(sheet.locator('[data-whats-new-release]'))).toEqual(ROWS[platform])
          await expect(sheet.getByRole('link', { name: 'All release notes' })).toBeVisible()
          await bringMainWindowForward(session.electronApp, page)
          await sheet.screenshot({
            animations: 'disabled',
            path: path.join(SHOTS, `sheet-${platform}.png`)
          })
          await sheet.getByRole('button', { name: 'Done' }).click()
          await expect(sheet).toHaveCount(0)
        } finally {
          await closeE2EAppKeepingUserData(session.electronApp, dir).catch(() => {})
          removeE2EUserDataDir(dir)
        }
      })
    }

    test('Choose calendars lands on Settings > Calendars with the New pill, and the pill goes next time', async () => {
      const dir = upgradedProfile()
      let session = await launch(dir, platform)
      try {
        let { page } = session
        await expect(card(page)).toBeVisible()
        await card(page).getByRole('button', { name: 'Choose calendars' }).click()
        await expect(page.locator('dialog[open]')).toHaveCount(0)
        await expect(page).toHaveURL(/#\/settings\?section=calendars$/)
        const heading = page.getByRole('heading', { name: 'Calendars', exact: true })
        await expect(heading).toBeVisible()
        await expect(heading.locator('xpath=..').locator('[data-new-pill]')).toHaveText('New')
        // Scrolled into view, not left under the fold.
        const box = await heading.evaluate((element) => {
          const rect = element.getBoundingClientRect()
          return { top: rect.top, bottom: rect.bottom, height: innerHeight }
        })
        expect(box.top).toBeGreaterThanOrEqual(0)
        expect(box.bottom).toBeLessThanOrEqual(box.height)
        await bringMainWindowForward(session.electronApp, page)
        await page.screenshot({ path: path.join(SHOTS, `settings-calendars-${platform}.png`) })

        // The section has now been seen: the pill is gone on the next visit.
        await page.getByRole('link', { name: 'Upcoming', exact: true }).click()
        await page.getByRole('link', { name: 'Settings', exact: true }).click()
        await expect(heading).toBeVisible()
        await expect(heading.locator('xpath=..').locator('[data-new-pill]')).toHaveCount(0)
        const saved = JSON.parse(readFileSync(path.join(dir, 'autodoc-prefs.json'), 'utf8'))
        expect(saved.whatsNewSeenVersion).toBe('1.3.6')
        expect(saved.whatsNewLabelsSeen).toEqual(['settings-calendars'])
        expect(typeof saved.whatsNewLabelsFirstShown['settings-calendars']).toBe('number')

        session = await restart(session, platform)
        page = session.page
        await page.getByRole('link', { name: 'Settings', exact: true }).click()
        const again = page.getByRole('heading', { name: 'Calendars', exact: true })
        await expect(again).toBeVisible()
        await expect(again.locator('xpath=..').locator('[data-new-pill]')).toHaveCount(0)
      } finally {
        await closeE2EAppKeepingUserData(session.electronApp, dir).catch(() => {})
        removeE2EUserDataDir(dir)
      }
    })

    test('Open Upcoming from the card goes to Upcoming', async () => {
      const dir = upgradedProfile()
      const session = await launch(dir, platform)
      try {
        const { page } = session
        await expect(card(page)).toBeVisible()
        // Start somewhere else, so arriving on Upcoming proves the button moved the user.
        await page.evaluate(() => {
          window.location.hash = '#/recordings'
        })
        await card(page).getByRole('button', { name: 'Open Upcoming' }).click()
        await expect(page).toHaveURL(/#\/$/)
        await expect(page.getByRole('heading', { name: 'Upcoming', exact: true })).toBeVisible()
        await expect(page.locator('dialog[open]')).toHaveCount(0)
      } finally {
        await closeE2EAppKeepingUserData(session.electronApp, dir).catch(() => {})
        removeE2EUserDataDir(dir)
      }
    })

    test('a profile at the current release gets neither card nor dot, and a patch release adds nothing', async () => {
      const dir = upgradedProfile('1.3.6')
      const session = await launch(dir, platform)
      try {
        const { page } = session
        await expect(entry(page)).toHaveAccessibleName("What's new")
        await expect(page.locator('dialog[open]')).toHaveCount(0)
        await closeE2EAppKeepingUserData(session.electronApp, dir)
        // 1.3.7 has no entry of its own.
        const patch = await relaunchIsolatedE2EApp(dir, scenarioFor(platform), {
          ...RELEASE_ENV,
          AUTODOC_E2E_APP_VERSION: '1.3.7'
        })
        const patchPage = await patch.electronApp.firstWindow()
        await expect(
          patchPage.getByRole('heading', { name: 'Upcoming', exact: true })
        ).toBeVisible()
        await expect(entry(patchPage)).toHaveAccessibleName("What's new")
        await expect(patchPage.locator('dialog[open]')).toHaveCount(0)
        session.electronApp = patch.electronApp
      } finally {
        await closeE2EAppKeepingUserData(session.electronApp, dir).catch(() => {})
        removeE2EUserDataDir(dir)
      }
    })

    test('the card fits the smallest window, light and dark, in English and German', async () => {
      const dir = upgradedProfile()
      const session = await launch(dir, platform)
      try {
        const { page, electronApp } = session
        await expect(card(page)).toBeVisible()
        for (const [language, theme] of [
          ['en', 'light'],
          ['de', 'dark']
        ] as [UiLanguageCode, 'light' | 'dark'][]) {
          await setContentSize(electronApp, page, 800, 600, 1)
          await setUi(page, language, theme)
          await settleLayout(page)
          await bringMainWindowForward(electronApp, page)
          const dialog = page.locator('dialog[data-announcement="whats-new"]')
          await expect(dialog).toBeVisible()
          const overflow = await dialog.evaluate((element) => {
            const wide = Array.from(element.querySelectorAll<HTMLElement>('*')).filter(
              (child) => child.scrollWidth > child.clientWidth + 1 && child.clientWidth > 0
            )
            const box = element.getBoundingClientRect()
            return {
              sideways: element.scrollWidth - element.clientWidth,
              outside:
                box.left < 0 || box.right > innerWidth || box.top < 0 || box.bottom > innerHeight,
              wide: wide.map((child) => (child.textContent ?? '').trim().slice(0, 40))
            }
          })
          expect(overflow, `${language} ${theme}`).toEqual({
            sideways: 0,
            outside: false,
            wide: []
          })
          await dialog.screenshot({
            animations: 'disabled',
            path: path.join(SHOTS, `card-800-${language}-${theme}-${platform}.png`)
          })
        }
      } finally {
        await closeE2EAppKeepingUserData(session.electronApp, dir).catch(() => {})
        removeE2EUserDataDir(dir)
      }
    })
  })
}

test.describe("What's new for a new install", () => {
  test.setTimeout(120_000)

  test('a fresh profile that completes onboarding never sees the card or the dot', async () => {
    const session = await launchIsolatedE2EAppWithEnv(RELEASE_ENV, scenarioFor('darwin'))
    try {
      const page = await session.electronApp.firstWindow()
      // Still in onboarding: nothing is announced, and the profile starts at this release.
      await expect(page.locator('dialog[open]')).toHaveCount(0)
      expect(await page.evaluate(() => window.electronAPI.invoke('whats-new:get-pending'))).toEqual(
        {
          releases: [],
          hasCard: false
        }
      )
      expect(
        JSON.parse(readFileSync(path.join(session.userDataDir, 'autodoc-prefs.json'), 'utf8'))
          .whatsNewSeenVersion
      ).toBe('1.3.6')
      await completeOnboarding(page)
      await expect(page.getByRole('heading', { name: 'Upcoming', exact: true })).toBeVisible()
      await expect(entry(page)).toHaveAccessibleName("What's new")
      await expect(page.locator('dialog[open]')).toHaveCount(0)
      expect(await page.evaluate(() => window.electronAPI.invoke('whats-new:get-pending'))).toEqual(
        {
          releases: [],
          hasCard: false
        }
      )
      // Nothing to flag in Settings either.
      await page.getByRole('link', { name: 'Settings', exact: true }).click()
      const heading = page.getByRole('heading', { name: 'Calendars', exact: true })
      await expect(heading).toBeVisible()
      await expect(heading.locator('xpath=..').locator('[data-new-pill]')).toHaveCount(0)
    } finally {
      await session.cleanup()
    }
  })
})
