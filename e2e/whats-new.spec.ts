import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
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
import type { E2EScenario } from '../src/shared/e2e'
import type { CalendarAccount, CalendarChoice } from '../src/shared/types'
import type { UiLanguageCode } from '../src/shared/ui-language'
import { translate } from '../src/shared/i18n'

// "What's new": the card an upgrading user sees once, the Settings link that reopens it, and the
// "New" pill beside Calendars in Settings. package.json stays at the public base version, so the
// E2E-only override stands in for the 1.3.6 release.
const SHOTS = path.join(process.cwd(), 'test-results', 'whats-new')
mkdirSync(SHOTS, { recursive: true })

const CHANGELOG = 'https://github.com/DuetDisplay/AutoDoc/blob/main/CHANGELOG.md'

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

type CalendarScenario = NonNullable<E2EScenario['calendar']>

const scenarioFor = (platform: 'darwin' | 'win32', calendar?: CalendarScenario): E2EScenario => ({
  platform,
  permissions: { microphone: true, screen: true },
  ...(calendar ? { calendar } : {})
})

const GOOGLE: CalendarAccount = {
  id: 'e2e-google',
  provider: 'google',
  email: 'demo@example.com',
  connectedAt: Date.now()
}
const CHOICES: CalendarChoice[] = [
  {
    id: 'work',
    title: 'Work',
    color: '#4a8f5e',
    sourceTitle: 'demo@example.com',
    kind: 'primary',
    defaultSelected: true
  },
  {
    id: 'family',
    title: 'Family',
    color: '#7b78c8',
    sourceTitle: 'demo@example.com',
    kind: 'owned',
    defaultSelected: false
  }
]

/**
 * With no calendar connected the app shows a "Connect a calendar" toast, and announcements wait
 * for it. Dismiss it, as a user would, so the cases below test the card and not the toast. The
 * toast arrives after the calendar status is read, so wait for it rather than look once.
 */
async function dismissConnectToast(page: Page) {
  await page
    .getByTitle('Dismiss', { exact: true })
    .click({ timeout: 8000 })
    .catch(() => {})
}

async function launch(
  userDataDir: string,
  platform: 'darwin' | 'win32',
  env: Record<string, string> = RELEASE_ENV,
  calendar?: CalendarScenario
) {
  const session = await relaunchIsolatedE2EApp(userDataDir, scenarioFor(platform, calendar), env)
  const page = await session.electronApp.firstWindow()
  await expect(page.getByRole('heading', { name: 'Upcoming', exact: true })).toBeVisible()
  // A connected calendar means no "Connect a calendar" toast to dismiss.
  if (!calendar) await dismissConnectToast(page)
  return { ...session, page }
}

/**
 * Nothing is announced: the main process says so (so the answer is in, not still pending), and
 * only then is the screen checked for a card and any dialog. The toast is out of
 * the way first, so a card that was going to show has had every chance to.
 */
async function expectNothingAnnounced(page: Page) {
  await dismissConnectToast(page)
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.invoke('whats-new:get-pending')))
    .toEqual({ releases: [] })
  await expect(page.getByRole('heading', { name: 'Upcoming', exact: true })).toBeVisible()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expectNoSidebarEntry(page)
}

async function restart(
  session: { electronApp: ElectronApplication; userDataDir: string },
  platform: 'darwin' | 'win32'
) {
  await closeE2EAppKeepingUserData(session.electronApp, session.userDataDir)
  return await launch(session.userDataDir, platform)
}

const card = (page: Page) => page.getByRole('dialog', { name: 'New in AutoDoc 1.3.6' })
/**
 * Replaces the main process's open handler with one that only records what it was asked for, so
 * no browser opens and nothing is fetched. Returns what was requested so far ('installed', a
 * version, or null for the top of the changelog).
 */
async function stubOpenChangelog(electronApp: ElectronApplication) {
  await electronApp.evaluate(({ ipcMain }) => {
    const asked: Array<string | null> = []
    ;(globalThis as { __changelogAsked?: typeof asked }).__changelogAsked = asked
    ipcMain.removeHandler('whats-new:open-release-notes')
    ipcMain.handle('whats-new:open-release-notes', (_event, version?: string) => {
      asked.push(version ?? null)
      return true
    })
  })
  return () =>
    electronApp.evaluate(
      () => (globalThis as { __changelogAsked?: Array<string | null> }).__changelogAsked ?? []
    )
}

/** The quiet link at the bottom of Settings > About (only on the Settings page). */
const whatsNewLink = (page: Page) => page.getByRole('button', { name: "What's new", exact: true })

/** What's new lives in Settings now; the sidebar has no entry for it. */
async function expectNoSidebarEntry(page: Page) {
  await expect(page.locator('[data-whats-new-entry]')).toHaveCount(0)
  await expect(page.locator('aside, nav').getByText(/what.?s new/i)).toHaveCount(0)
}

async function openSettings(page: Page) {
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
}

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
          await expect(card(page).locator('[data-new-pill]')).toHaveText('New')
          // The card's changelog link asks for the installed version's heading.
          const askedFirst = await stubOpenChangelog(session.electronApp)
          const cardLink = card(page).getByRole('link', { name: 'Full changelog on GitHub' })
          await expect(cardLink).toHaveAttribute('href', CHANGELOG)
          await cardLink.click()
          await expect.poll(askedFirst).toEqual(['installed'])
          await expect(card(page)).toBeVisible()
          await expectNoSidebarEntry(page)
          await bringMainWindowForward(session.electronApp, page)
          await card(page).screenshot({
            animations: 'disabled',
            path: path.join(SHOTS, `card-${platform}-${seen ?? 'unset'}.png`)
          })

          await card(page).getByRole('button', { name: 'Got it' }).click()
          await expect(page.locator('dialog[open]')).toHaveCount(0)

          // Gone for good after a relaunch: no card.
          session = await restart(session, platform)
          page = session.page
          await expect(page.getByRole('heading', { name: 'Upcoming', exact: true })).toBeVisible()
          await expect(page.locator('dialog[open]')).toHaveCount(0)
          await expectNoSidebarEntry(page)
          expect(
            await page.evaluate(() => window.electronAPI.invoke('whats-new:get-pending'))
          ).toEqual({ releases: [] })

          // The link at the bottom of Settings > About reopens everything.
          await openSettings(page)
          await whatsNewLink(page).click()
          const sheet = page.getByRole('dialog', { name: "What's new in AutoDoc" })
          await expect(sheet.getByRole('heading', { name: 'AutoDoc 1.3.6' })).toBeVisible()
          expect(await rowTitles(sheet.locator('[data-whats-new-release]'))).toEqual(ROWS[platform])
          const changelog = sheet.getByRole('link', { name: 'Full changelog on GitHub' })
          await expect(changelog).toBeVisible()
          await expect(changelog).toHaveAttribute('href', CHANGELOG)
          // Focus starts in the rows on every open, not on the footer link.
          await expect(sheet.getByRole('button', { name: 'Choose calendars' })).toBeFocused()
          // The Settings sheet's link opens the top of the changelog: no version.
          const askedSecond = await stubOpenChangelog(session.electronApp)
          await changelog.click()
          await expect.poll(askedSecond).toEqual([null])
          await bringMainWindowForward(session.electronApp, page)
          await sheet.screenshot({
            animations: 'disabled',
            path: path.join(SHOTS, `sheet-${platform}.png`)
          })
          await sheet.getByRole('button', { name: 'Done' }).click()
          await expect(sheet).toHaveCount(0)
          await expect(whatsNewLink(page)).toBeFocused()
          await expectNoSidebarEntry(page)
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
        await expect(page.getByRole('group', { name: 'Calendars', exact: true })).toBeFocused()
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
        expect(saved.whatsNewLabelsSeen).toEqual(['1.3.6-calendar-choice'])
        expect(typeof saved.whatsNewLabelsFirstShown['1.3.6-calendar-choice']).toBe('number')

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

    test('Choose calendars opens the picker for a Google account that can choose, and Done returns focus to its row', async () => {
      const dir = upgradedProfile()
      const session = await launch(dir, platform, RELEASE_ENV, {
        accounts: [GOOGLE],
        calendarChoices: { [GOOGLE.id]: CHOICES }
      })
      try {
        const { page } = session
        await expect(card(page)).toBeVisible()
        await card(page).getByRole('button', { name: 'Choose calendars' }).click()
        await expect(page.locator('dialog[open]')).toHaveCount(0)
        const picker = page.getByRole('dialog', { name: 'Calendars AutoDoc uses' })
        await expect(picker).toBeVisible()
        await expect(page).toHaveURL(/#\/settings\?section=calendars$/)
        await expect(picker.getByRole('checkbox', { name: /Work/ })).toBeChecked()
        // Focus is where the sheet normally puts it: inside the sheet, on its first control.
        await expect(picker.locator(':focus')).toHaveCount(1)
        await bringMainWindowForward(session.electronApp, page)
        await page.screenshot({ path: path.join(SHOTS, `calendar-picker-${platform}.png`) })
        await picker.getByRole('button', { name: 'Done' }).click()
        await expect(picker).toHaveCount(0)
        await expect(page.getByRole('button', { name: /calendars autodoc uses/i })).toBeFocused()

        // Asked for again while already in Settings (from the What's new sheet): it opens again,
        // without adding a step to Back.
        const steps = await page.evaluate(() => history.length)
        await whatsNewLink(page).click()
        await page
          .getByRole('dialog', { name: "What's new in AutoDoc" })
          .getByRole('button', { name: 'Choose calendars' })
          .click()
        await expect(picker).toBeVisible()
        await expect(page).toHaveURL(/#\/settings\?section=calendars$/)
        expect(await page.evaluate(() => history.length)).toBe(steps)
        await picker.getByRole('button', { name: 'Done' }).click()
        await expect(picker).toHaveCount(0)
      } finally {
        await closeE2EAppKeepingUserData(session.electronApp, dir).catch(() => {})
        removeE2EUserDataDir(dir)
      }
    })

    test('Choose calendars stays on the Calendars section when the account has no calendar list (list not available)', async () => {
      const dir = upgradedProfile()
      // The scenario gives the account no calendar choices, so listing them is "unsupported": the
      // same fallback as a list that cannot be read. (The fixtures cannot make an account that
      // needs to reconnect; that case is covered in Settings.whatsNew.test.tsx.)
      const session = await launch(dir, platform, RELEASE_ENV, { accounts: [GOOGLE] })
      try {
        const { page } = session
        await expect(card(page)).toBeVisible()
        await card(page).getByRole('button', { name: 'Choose calendars' }).click()
        await expect(page).toHaveURL(/#\/settings\?section=calendars$/)
        // The account's own row has answered "no list" (an info notice instead of the picker row)...
        await expect(page.getByText('Only your main calendar')).toBeVisible()
        // ...and after that answer was handled, nothing opened and the section kept focus.
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
        )
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await expect(page.getByRole('group', { name: 'Calendars', exact: true })).toBeFocused()
        await expect(page.getByText('demo@example.com')).toBeVisible()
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
      let session = await launch(dir, platform)
      try {
        await expectNothingAnnounced(session.page)
        await closeE2EAppKeepingUserData(session.electronApp, dir)
        // 1.3.7 has no entry of its own.
        session = await launch(dir, platform, { ...RELEASE_ENV, AUTODOC_E2E_APP_VERSION: '1.3.7' })
        await expectNothingAnnounced(session.page)
      } finally {
        await closeE2EAppKeepingUserData(session.electronApp, dir).catch(() => {})
        removeE2EUserDataDir(dir)
      }
    })

    test('credits the Outlook contributor on Windows only, and opens nothing itself', async () => {
      const dir = upgradedProfile()
      const session = await launch(dir, platform)
      try {
        const { page, electronApp } = session
        await expect(card(page)).toBeVisible()
        const credit = card(page).getByText(/Contributed by/)
        if (platform === 'darwin') {
          await expect(credit).toHaveCount(0)
        } else {
          await expect(credit).toHaveText('Contributed by @Indigo744')
          // Record the request instead of opening a browser.
          await electronApp.evaluate(({ ipcMain }) => {
            const asked: unknown[] = []
            ;(globalThis as { __creditAsked?: unknown[] }).__creditAsked = asked
            ipcMain.removeHandler('whats-new:open-credit')
            ipcMain.handle('whats-new:open-credit', (_event, id: unknown) => {
              asked.push(id)
              return true
            })
          })
          await card(page).getByRole('link', { name: '@Indigo744' }).click()
          await expect
            .poll(() =>
              electronApp.evaluate(
                () => (globalThis as { __creditAsked?: unknown[] }).__creditAsked ?? []
              )
            )
            .toEqual(['1.3.6-outlook-classic'])
        }
      } finally {
        await closeE2EAppKeepingUserData(session.electronApp, dir).catch(() => {})
        removeE2EUserDataDir(dir)
      }
    })

    test('the card, sheet, Settings link and update banner fit the smallest window, in English and German', async () => {
      const dir = upgradedProfile()
      const session = await launch(dir, platform)
      try {
        const { page, electronApp } = session
        await expect(card(page)).toBeVisible()
        const cases: [UiLanguageCode, 'light' | 'dark'][] = [
          ['en', 'light'],
          ['de', 'dark']
        ]
        const fit = async (scope: Locator, label: string) => {
          const overflow = await scope.evaluate((element) => {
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
          expect(overflow, label).toEqual({ sideways: 0, outside: false, wide: [] })
        }
        const prepare = async (language: UiLanguageCode, theme: 'light' | 'dark') => {
          await setContentSize(electronApp, page, 800, 600, 1)
          await setUi(page, language, theme)
          await settleLayout(page)
          await bringMainWindowForward(electronApp, page)
        }

        for (const [language, theme] of cases) {
          await prepare(language, theme)
          const dialog = page.locator('dialog[data-announcement="whats-new"]')
          await expect(dialog).toBeVisible()
          await fit(dialog, `card ${language} ${theme}`)
          await dialog.screenshot({
            animations: 'disabled',
            path: path.join(SHOTS, `card-800-${language}-${theme}-${platform}.png`)
          })
        }

        // Once the card is dismissed the Settings link, the sheet it opens and the update banner remain.
        await setUi(page, 'en', 'light')
        await page.evaluate(() => window.electronAPI.invoke('whats-new:mark-seen'))
        await page.reload()
        await expect(page.getByRole('heading', { name: 'Upcoming', exact: true })).toBeVisible()
        await dismissConnectToast(page)
        await expect(page.locator('dialog[open]')).toHaveCount(0)
        await page.evaluate(() => {
          window.location.hash = '#/settings'
        })
        await electronApp.evaluate(({ BrowserWindow }) => {
          for (const window of BrowserWindow.getAllWindows())
            window.webContents.send('updater:status', { state: 'downloaded', version: '1.3.7' })
        })
        for (const [language, theme] of cases) {
          await prepare(language, theme)
          const localLink = page.getByRole('button', {
            name: translate(language, 'nav.whatsNew'),
            exact: true
          })
          await localLink.scrollIntoViewIfNeeded()
          await fit(localLink, `link ${language} ${theme}`)
          const banner = page.locator('.app-banner')
          await expect(banner).toBeVisible()
          await fit(banner, `banner ${language} ${theme}`)
          await localLink.click()
          const sheet = page
            .getByRole('dialog')
            .filter({ has: page.locator('[data-whats-new-release]') })
          await expect(sheet).toBeVisible()
          await fit(sheet, `sheet ${language} ${theme}`)
          await sheet.screenshot({
            animations: 'disabled',
            path: path.join(SHOTS, `sheet-800-${language}-${theme}-${platform}.png`)
          })
          await page.keyboard.press('Escape')
          await expect(sheet).toHaveCount(0)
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

  test('a fresh profile that completes onboarding never sees the card', async () => {
    const session = await launchIsolatedE2EAppWithEnv(RELEASE_ENV, scenarioFor('darwin'))
    try {
      const page = await session.electronApp.firstWindow()
      // Still in onboarding: nothing is announced, and the profile starts at this release.
      await expect(page.locator('dialog[open]')).toHaveCount(0)
      expect(await page.evaluate(() => window.electronAPI.invoke('whats-new:get-pending'))).toEqual(
        {
          releases: []
        }
      )
      expect(
        JSON.parse(readFileSync(path.join(session.userDataDir, 'autodoc-prefs.json'), 'utf8'))
          .whatsNewSeenVersion
      ).toBe('1.3.6')
      await completeOnboarding(page)
      await expectNothingAnnounced(page)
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
