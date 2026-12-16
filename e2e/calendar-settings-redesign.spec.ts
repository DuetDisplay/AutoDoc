import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { E2EScenario } from '../src/shared/e2e'
import { translate } from '../src/shared/i18n'
import type { CalendarAccount, CalendarChoice } from '../src/shared/types'
import {
  completeOnboarding,
  jumpToOnboardingStep,
  launchIsolatedE2EApp
} from './helpers/electron-app'

/**
 * Redesigned Settings calendars (account groups, the "Calendars AutoDoc uses" row and sheet, the
 * connecting row) and the onboarding connect and choose steps, in fixture mode on both platforms.
 * Screenshots go to test-results/p34/ (not committed).
 */

const SHOTS = path.join(process.cwd(), 'test-results', 'p34')
mkdirSync(SHOTS, { recursive: true })

const now = Date.now()
const GOOGLE: CalendarAccount = {
  id: 'e2e-google',
  provider: 'google',
  email: 'demo@example.com',
  connectedAt: now
}

function choice(id: string, title: string, color: string, overrides: Partial<CalendarChoice> = {}) {
  return {
    id,
    title,
    color,
    sourceTitle: 'demo@example.com',
    kind: 'owned',
    defaultSelected: false,
    ...overrides
  } satisfies CalendarChoice
}

const SMALL: CalendarChoice[] = [
  choice('work', 'Work', '#4a8f5e', { kind: 'primary', defaultSelected: true }),
  choice('holidays', 'Team holidays', '#d98a6a', { defaultSelected: true }),
  choice('family', 'Family', '#7b78c8'),
  choice('payroll', 'Payroll deadlines', '#6f86b8')
]

const MANY: CalendarChoice[] = Array.from({ length: 26 }, (_, i) =>
  choice(`cal${i}`, i === 0 ? 'Café Rota' : `Team calendar ${i}`, '#3d7ab3', {
    kind: i === 0 ? 'primary' : 'owned'
  })
)

function scenarioFor(
  platform: 'darwin' | 'win32',
  calendar: NonNullable<E2EScenario['calendar']>
): E2EScenario {
  return { platform, permissions: { microphone: true, screen: true }, calendar }
}

async function openSettings(page: Page): Promise<void> {
  await completeOnboarding(page)
  await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible()
  await page.evaluate(() => {
    window.location.hash = '#/settings'
  })
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
}

/** The clickable row of a calendar (the checkbox itself is visually hidden behind it). */
function calendarRow(scope: Locator, title: RegExp | string): Locator {
  return scope.locator('label').filter({ hasText: title })
}

async function shoot(page: Page, name: string): Promise<void> {
  // Let fade-ins and other animations finish so the picture is not caught half-drawn.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        // A spinner never finishes; wait only for animations that have an end.
        .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined))
    )
  )
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

async function setWindowSize(
  electronApp: ElectronApplication,
  width: number,
  height: number
): Promise<void> {
  await electronApp.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setMinimumSize(0, 0)
      win.setSize(size.width, size.height)
    },
    { width, height }
  )
}

async function expectNoHorizontalOverflow(page: Page, selector = 'html'): Promise<void> {
  const overflow = await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    return el ? el.scrollWidth - el.clientWidth : -1
  }, selector)
  expect(overflow).toBeLessThanOrEqual(0)
}

for (const platform of ['darwin', 'win32'] as const) {
  test.describe(`calendar settings redesign (${platform})`, () => {
    test('Settings: row summary, sheet open/close/Esc, toggle and save, keep-one hint', async () => {
      test.setTimeout(90_000)
      const app = await launchIsolatedE2EApp(
        scenarioFor(platform, {
          accounts: [{ ...GOOGLE, selectedCalendarIds: ['work', 'holidays'] }],
          calendarChoices: { [GOOGLE.id]: SMALL }
        })
      )
      try {
        const page = await app.electronApp.firstWindow()
        await openSettings(page)

        const group = page.getByTestId('calendar-account')
        await expect(group.getByText('demo@example.com')).toBeVisible()
        await expect(group.getByRole('button', { name: 'Disconnect' })).toBeVisible()
        const row = group.getByRole('button', { name: /calendars autodoc uses/i })
        await expect(row).toContainText('Work, Team holidays')
        await row.scrollIntoViewIfNeeded()
        await shoot(page, `${platform}-settings-row`)

        // Open with the keyboard, then Esc closes it and the row keeps focus.
        await row.focus()
        await page.keyboard.press('Enter')
        const dialog = page.getByRole('dialog', { name: 'Calendars AutoDoc uses' })
        await expect(dialog).toBeVisible()
        await expect(
          dialog.getByText('AutoDoc shows meetings from these and uses them to name recordings.')
        ).toBeVisible()
        await expect(dialog.getByRole('checkbox', { name: /Work/ })).toBeChecked()
        await expect(dialog.getByText('Main', { exact: true })).toBeVisible()
        // Fewer than 20 ticked: no counter at all.
        await expect(dialog.getByTestId('calendar-count')).toHaveCount(0)
        // Four calendars: no search field.
        await expect(dialog.getByRole('searchbox')).toHaveCount(0)
        await shoot(page, `${platform}-sheet`)
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await expect(row).toBeFocused()

        // Toggle, then Done saves at once and the summary follows.
        await row.click()
        await calendarRow(dialog, 'Family').click()
        await expect(dialog.getByRole('checkbox', { name: /Family/ })).toBeChecked()
        // Done sits at the bottom right, below the list.
        const done = dialog.getByRole('button', { name: 'Done' })
        const doneBox = await done.boundingBox()
        const listBox = await dialog.getByTestId('calendar-list').boundingBox()
        const dialogBox = await dialog.boundingBox()
        expect(doneBox && listBox && dialogBox).toBeTruthy()
        expect(doneBox!.y).toBeGreaterThan(listBox!.y + listBox!.height - 1)
        expect(dialogBox!.x + dialogBox!.width - (doneBox!.x + doneBox!.width)).toBeLessThan(30)
        expect(dialogBox!.y + dialogBox!.height - (doneBox!.y + doneBox!.height)).toBeLessThan(30)
        await done.click()
        await expect(dialog).toBeHidden()
        await expect(row).toContainText('Work, Team holidays, +1')

        // The choice really was saved: reopen reads it back.
        await row.click()
        await expect(dialog.getByRole('checkbox', { name: /Family/ })).toBeChecked()

        // Narrow it to one calendar: the last one cannot be unticked and says why.
        await calendarRow(dialog, 'Family').click()
        await expect(dialog.getByRole('checkbox', { name: /Family/ })).not.toBeChecked()
        await calendarRow(dialog, 'Team holidays').click()
        await expect(dialog.getByRole('checkbox', { name: /Team holidays/ })).not.toBeChecked()
        await expect(dialog.getByText('One calendar has to stay on')).toHaveCount(0)
        await calendarRow(dialog, 'Work').click()
        await expect(dialog.getByText('One calendar has to stay on')).toBeVisible()
        await expect(dialog.getByRole('checkbox', { name: /Work/ })).toBeChecked()
        await shoot(page, `${platform}-sheet-keep-one`)
        // The bubble fades after about two seconds.
        await expect(dialog.getByText('One calendar has to stay on')).toHaveCount(0, {
          timeout: 5000
        })
        await expect(dialog.getByText('Keep at least one calendar selected.')).toHaveCount(0)
      } finally {
        await app.cleanup()
      }
    })

    test('Settings sheet: search appears above eight calendars, and the limit counter turns into a message at 25', async () => {
      const app = await launchIsolatedE2EApp(
        scenarioFor(platform, {
          accounts: [
            {
              ...GOOGLE,
              selectedCalendarIds: MANY.slice(0, 25).map((calendar) => calendar.id)
            }
          ],
          calendarChoices: { [GOOGLE.id]: MANY }
        })
      )
      try {
        const page = await app.electronApp.firstWindow()
        await openSettings(page)
        await page.getByRole('button', { name: /calendars autodoc uses/i }).click()
        const dialog = page.getByRole('dialog', { name: 'Calendars AutoDoc uses' })

        const search = dialog.getByRole('searchbox', { name: 'Search calendars' })
        await expect(search).toBeVisible()
        await expect(dialog.getByText('You can choose up to 25 calendars.')).toBeVisible()
        await expect(dialog.getByTestId('calendar-count')).toHaveClass(/clay/)
        // The 26th row is dimmed and cannot be ticked.
        await expect(dialog.getByRole('checkbox', { name: 'Team calendar 25' })).toBeDisabled()
        await shoot(page, `${platform}-sheet-limit`)

        // Case- and accent-insensitive.
        await search.fill('CAFE')
        await expect(dialog.getByRole('checkbox')).toHaveCount(1)
        await expect(dialog.getByRole('checkbox', { name: /Café Rota/ })).toBeVisible()
        await search.fill('zzz')
        await expect(dialog.getByText('No calendars match “zzz”.')).toBeVisible()
        await shoot(page, `${platform}-sheet-search-empty`)
      } finally {
        await app.cleanup()
      }
    })

    for (const [ticked, expected] of [
      [19, null],
      [20, '20 of 25 calendars chosen']
    ] as const) {
      test(`Settings sheet: ${ticked} ticked calendars ${expected ? 'show the counter' : 'show no counter'}`, async () => {
        const app = await launchIsolatedE2EApp(
          scenarioFor(platform, {
            accounts: [
              {
                ...GOOGLE,
                selectedCalendarIds: MANY.slice(0, ticked).map((calendar) => calendar.id)
              }
            ],
            calendarChoices: { [GOOGLE.id]: MANY }
          })
        )
        try {
          const page = await app.electronApp.firstWindow()
          await openSettings(page)
          await page.getByRole('button', { name: /calendars autodoc uses/i }).click()
          const dialog = page.getByRole('dialog', { name: 'Calendars AutoDoc uses' })
          await expect(dialog.getByRole('checkbox', { name: /Café Rota/ })).toBeVisible()
          const counter = dialog.getByTestId('calendar-count')
          if (expected) {
            await expect(counter).toHaveText(expected)
            await expect(counter).not.toHaveClass(/clay/)
          } else {
            await expect(counter).toHaveCount(0)
          }
          await expect(dialog.getByText('You can choose up to 25 calendars.')).toHaveCount(0)
        } finally {
          await app.cleanup()
        }
      })
    }

    test('Settings: the pressed Add button becomes a connecting row with Cancel; the others dim', async () => {
      const app = await launchIsolatedE2EApp(
        scenarioFor(platform, { accounts: [], calendarChoices: {} })
      )
      try {
        const page = await app.electronApp.firstWindow()
        // Keep the connect pending, like a sign-in that is still open in the browser.
        await app.electronApp.evaluate(({ ipcMain }) => {
          ipcMain.removeHandler('calendar:connect')
          ipcMain.handle('calendar:connect', () => new Promise(() => undefined))
        })
        await openSettings(page)

        const local = platform === 'darwin' ? 'Add macOS Calendar' : 'Add Outlook (classic)'
        await expect(page.getByRole('button', { name: local })).toBeVisible()
        await page.getByRole('button', { name: 'Add Google Calendar' }).click()

        const row = page.getByRole('status').filter({ hasText: 'Finish signing in to Google' })
        await expect(row).toBeVisible()
        await expect(row.getByTestId('spinner')).toBeVisible()
        await expect(page.getByRole('button', { name: 'Add Google Calendar' })).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Add Microsoft Outlook' })).toBeDisabled()
        await expect(page.getByRole('button', { name: local })).toBeDisabled()
        await row.scrollIntoViewIfNeeded()
        await shoot(page, `${platform}-settings-connecting`)

        await row.getByRole('button', { name: 'Cancel' }).click()
        await expect(row).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Add Google Calendar' })).toBeEnabled()
        await expect(page.getByRole('button', { name: 'Add Microsoft Outlook' })).toBeEnabled()
      } finally {
        await app.cleanup()
      }
    })

    test('Settings: a failed macOS Calendar connect shows the alert under the Add buttons', async () => {
      // Settings explains only the local macOS Calendar's failure there (Windows has no such button).
      test.skip(platform !== 'darwin', 'macOS Calendar exists on macOS only')
      const app = await launchIsolatedE2EApp(
        scenarioFor(platform, { accounts: [], calendarChoices: {}, connectSucceeds: false })
      )
      try {
        const page = await app.electronApp.firstWindow()
        await openSettings(page)

        await page.getByRole('button', { name: 'Add macOS Calendar' }).click()
        const alert = page.getByRole('alert').filter({ hasText: 'Couldn’t connect macOS Calendar' })
        await expect(alert).toBeVisible()
        await expect(alert.getByRole('button', { name: 'Try again' })).toBeEnabled()
        await expectNoHorizontalOverflow(page)
      } finally {
        await app.cleanup()
      }
    })

    test('onboarding: only the pressed button waits, then a centred choose step with one heading', async () => {
      const app = await launchIsolatedE2EApp(
        scenarioFor(platform, {
          accounts: [],
          calendarChoices: { 'e2e-google-1': SMALL }
        })
      )
      try {
        const page = await app.electronApp.firstWindow()
        // Keep the first connect pending, like a sign-in that is still open in the browser.
        await app.electronApp.evaluate(({ ipcMain }) => {
          ipcMain.removeHandler('calendar:connect')
          ipcMain.handle('calendar:connect', () => new Promise(() => undefined))
        })
        await page.waitForLoadState('domcontentloaded')
        await jumpToOnboardingStep(page, 6)

        await expect(page.getByRole('heading', { name: 'Connect Calendar' })).toBeVisible()
        const google = page.getByRole('button', { name: 'Connect Google Calendar' })
        await google.click()

        const waiting = page.getByRole('button', { name: 'Waiting for Google…' })
        await expect(waiting).toBeVisible()
        await expect(waiting.getByTestId('spinner')).toBeVisible()
        await expect(page.getByRole('button', { name: 'Connect Microsoft Outlook' })).toBeDisabled()
        const local = platform === 'darwin' ? 'Connect macOS Calendar' : 'Connect Outlook (classic)'
        await expect(page.getByRole('button', { name: local })).toBeDisabled()
        await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible()
        await shoot(page, `${platform}-onboarding-connecting`)

        // Cancel returns every button to its label; a later attempt then goes through.
        await page.getByRole('button', { name: 'Cancel' }).click()
        await expect(waiting).toHaveCount(0)
        await expect(google).toBeEnabled()
        await app.electronApp.evaluate(({ ipcMain }) => {
          ipcMain.removeHandler('calendar:connect')
          ipcMain.handle('calendar:connect', () => ({
            id: 'e2e-google-1',
            provider: 'google',
            email: 'demo@example.com',
            connectedAt: Date.now()
          }))
        })
        await google.click()

        // Once it connects, the choose step replaces it: one heading, rows inline, no "Choose calendars".
        const question = page.getByRole('heading', { name: 'Which calendars should AutoDoc use?' })
        await expect(question).toBeVisible({ timeout: 10_000 })
        await expect(page.getByText('You can change this later in Settings.')).toBeVisible()
        await expect(page.getByText(/choose calendars/i)).toHaveCount(0)
        await expect(page.getByText('Connect Calendar')).toHaveCount(0)
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await expect(page.getByRole('checkbox', { name: /Work/ })).toBeChecked()

        // Centred column about 440 px wide, with Continue spanning it.
        const column = question.locator('xpath=..')
        const box = await column.boundingBox()
        const viewport = { width: await page.evaluate(() => window.innerWidth) }
        expect(box).not.toBeNull()
        expect(box!.width).toBeLessThanOrEqual(441)
        expect(box!.width).toBeGreaterThan(300)
        const centre = box!.x + box!.width / 2
        expect(Math.abs(centre - viewport.width / 2)).toBeLessThan(40)
        const cont = page.getByRole('button', { name: /continue/i })
        const contBox = await cont.boundingBox()
        expect(Math.abs(contBox!.width - box!.width)).toBeLessThan(2)
        await shoot(page, `${platform}-onboarding-choose`)
      } finally {
        await app.cleanup()
      }
    })
  })
}

test('layouts survive German at the 800 px minimum width (Settings and sheet)', async () => {
  const app = await launchIsolatedE2EApp(
    scenarioFor('win32', {
      accounts: [
        { ...GOOGLE, selectedCalendarIds: ['work', 'holidays'] },
        { id: 'e2e-ol', provider: 'local-outlook', email: '', connectedAt: now }
      ],
      calendarChoices: { [GOOGLE.id]: SMALL }
    })
  )
  try {
    const page = await app.electronApp.firstWindow()
    await setWindowSize(app.electronApp, 800, 700)
    await openSettings(page)
    await page.evaluate(async () => {
      await window.electronAPI.invoke('prefs:set-ui-language', 'de')
    })
    const row = page.getByRole('button', { name: /von autodoc verwendete kalender/i })
    await expect(row).toBeVisible()
    await row.scrollIntoViewIfNeeded()
    await expectNoHorizontalOverflow(page)
    for (const el of await page.getByTestId('calendar-account').all()) {
      const overflow = await el.evaluate((node) => node.scrollWidth - node.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)
    }
    await shoot(page, 'de-800-settings')

    await row.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const dialogOverflow = await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)
    expect(dialogOverflow).toBeLessThanOrEqual(0)
    await shoot(page, 'de-800-sheet')
    // The last ticked calendar stays on and says so in a bubble beside its row.
    await calendarRow(dialog, 'Team holidays').click()
    await expect(dialog.getByRole('checkbox', { name: /Team holidays/ })).not.toBeChecked()
    await calendarRow(dialog, 'Work').click()
    await expect(dialog.getByText(translate('de', 'settings.calendarsKeepOneHint'))).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await shoot(page, 'de-800-sheet-keep-one')
    await page.keyboard.press('Escape')
  } finally {
    await app.cleanup()
  }
})

test('the onboarding connect and choose steps survive German at the 800 px minimum width', async () => {
  for (const connected of [false, true]) {
    const app = await launchIsolatedE2EApp(
      scenarioFor('win32', {
        accounts: connected ? [GOOGLE] : [],
        calendarChoices: { [GOOGLE.id]: SMALL }
      })
    )
    try {
      const page = await app.electronApp.firstWindow()
      await setWindowSize(app.electronApp, 800, 700)
      await page.waitForLoadState('domcontentloaded')
      await page.evaluate(async () => {
        await window.electronAPI.invoke('prefs:set-ui-language', 'de')
      })
      await jumpToOnboardingStep(page, 6)
      await expect(
        page.getByRole('heading', {
          name: connected ? 'Welche Kalender soll AutoDoc verwenden?' : 'Kalender verbinden'
        })
      ).toBeVisible()
      if (connected) await expect(page.getByRole('checkbox', { name: /Work/ })).toBeVisible()
      await expectNoHorizontalOverflow(page)
      await shoot(page, connected ? 'de-800-onboarding-choose' : 'de-800-onboarding-connect')
    } finally {
      await app.cleanup()
    }
  }
})

for (const platform of ['darwin', 'win32'] as const) {
  test(`dark mode: settings row, sheet with dark calendar colours, and the onboarding choose step (${platform})`, async () => {
    const dark = [
      choice('work', 'Work', '#1b3a2a', { kind: 'primary', defaultSelected: true }),
      choice('holidays', 'Team holidays', '#1a237e', { defaultSelected: true }),
      choice('family', 'Family', '#2a1a3a'),
      choice('payroll', 'Payroll deadlines', '#101010')
    ]
    const app = await launchIsolatedE2EApp(
      scenarioFor(platform, {
        accounts: [{ ...GOOGLE, selectedCalendarIds: ['work', 'holidays'] }],
        calendarChoices: { [GOOGLE.id]: dark }
      })
    )
    try {
      const page = await app.electronApp.firstWindow()
      await openSettings(page)
      await page.evaluate(async () => {
        await window.electronAPI.invoke('prefs:set-appearance', 'dark')
      })
      await page.reload()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      const row = page.getByRole('button', { name: /calendars autodoc uses/i })
      await row.scrollIntoViewIfNeeded()
      await shoot(page, `${platform}-dark-settings-row`)
      await row.click()
      const dialog = page.getByRole('dialog', { name: 'Calendars AutoDoc uses' })
      await expect(dialog.getByRole('checkbox', { name: /Work/ })).toBeChecked()
      await shoot(page, `${platform}-dark-sheet`)
      await page.keyboard.press('Escape')
    } finally {
      await app.cleanup()
    }

    // Onboarding is a separate launch: jumping to a step needs onboarding not yet completed.
    const onboarding = await launchIsolatedE2EApp(
      scenarioFor(platform, {
        accounts: [{ ...GOOGLE, selectedCalendarIds: ['work', 'holidays'] }],
        calendarChoices: { [GOOGLE.id]: dark }
      })
    )
    try {
      const page = await onboarding.electronApp.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.evaluate(async () => {
        await window.electronAPI.invoke('prefs:set-appearance', 'dark')
      })
      await jumpToOnboardingStep(page, 6)
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await expect(
        page.getByRole('heading', { name: 'Which calendars should AutoDoc use?' })
      ).toBeVisible()
      await expect(page.getByRole('checkbox', { name: /Work/ })).toBeChecked()
      await shoot(page, `${platform}-dark-onboarding-choose`)
    } finally {
      await onboarding.cleanup()
    }
  })
}
