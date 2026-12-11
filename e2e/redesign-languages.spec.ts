import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { E2EScenario } from '../src/shared/e2e'
import { translate } from '../src/shared/i18n'
import type { UiLanguageCode } from '../src/shared/ui-language'
import type { CalendarAccount, CalendarChoice, CalendarEvent } from '../src/shared/types'
import {
  bringMainWindowForward,
  completeOnboarding,
  installFakeCaptureDevices,
  jumpToOnboardingStep,
  launchIsolatedE2EApp,
  pollDetection,
  setDetectionState
} from './helpers/electron-app'
import { setUi, settleLayout } from './helpers/ui-layout'

/**
 * The redesigned calendar screens (Upcoming alerts and cards, Settings calendars and sheet,
 * onboarding connect and choose steps, the in-app and floating meeting choosers and the "Always
 * pick it" follow-up) in eight languages at the 800 px minimum width, in both themes. Each screen
 * is checked for horizontal overflow, elements wider than their container, and translated text
 * that is cut off (single-line titles of meetings and calendars may use an ellipsis by design).
 * Screenshots go to test-results/redesign-languages/ (not committed).
 */
const SHOTS = path.join(process.cwd(), 'test-results', 'redesign-languages')

const LANGUAGES: UiLanguageCode[] = ['de', 'fi', 'hu', 'el', 'ja', 'ko', 'zh-Hans', 'en']
const COUNTER_LANGUAGES: UiLanguageCode[] = ['de', 'fi', 'ja']
type Theme = 'light' | 'dark'

const NOW = Date.now()
const MINUTE = 60_000

/** Text that comes from the user's calendars, not from AutoDoc: it may be ellipsized. */
const USER_TEXT = [
  'ZZ demo planning',
  'Quartalsplanung',
  'Kurz',
  'Work',
  'Team holidays',
  'Family',
  'Payroll deadlines',
  'example.test',
  'example.com'
]

const GOOGLE: CalendarAccount = {
  id: 'rl-google',
  provider: 'google',
  email: 'demo@example.com',
  connectedAt: NOW,
  selectedCalendarIds: ['work', 'holidays']
}
const OUTLOOK: CalendarAccount = {
  id: 'rl-outlook',
  provider: 'local-outlook',
  email: '',
  connectedAt: NOW
}
const MACOS: CalendarAccount = {
  id: 'rl-macos',
  provider: 'macos-calendar',
  email: '',
  connectedAt: NOW
}

function choice(
  id: string,
  title: string,
  color: string,
  overrides: Partial<CalendarChoice> = {}
): CalendarChoice {
  return {
    id,
    title,
    color,
    sourceTitle: 'demo@example.com',
    kind: 'owned',
    defaultSelected: false,
    ...overrides
  }
}

const CHOICES: CalendarChoice[] = [
  choice('work', 'Work', '#4a8f5e', { kind: 'primary', defaultSelected: true }),
  choice('holidays', 'Team holidays', '#d98a6a', { defaultSelected: true }),
  choice('family', 'Family', '#7b78c8'),
  choice('payroll', 'Payroll deadlines', '#6f86b8')
]

function event(
  id: string,
  account: CalendarAccount,
  title: string,
  startMinutes: number,
  endMinutes: number,
  series: string | null = null,
  extra: Partial<CalendarEvent> = {}
): CalendarEvent {
  return {
    id: `${account.provider}_${id}`,
    externalId: id,
    accountId: account.id,
    provider: account.provider,
    recurringEventId: series,
    ...(series ? { iCalUid: `${series}@example.test` } : {}),
    title,
    startTime: NOW + startMinutes * MINUTE,
    endTime: NOW + endMinutes * MINUTE,
    attendees: [],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: NOW,
    ...extra
  }
}

/** Two overlapping meetings in progress (the chooser) plus later ones for the Upcoming cards. */
function appScenario(platform: 'darwin' | 'win32'): E2EScenario {
  const accounts = platform === 'darwin' ? [GOOGLE, OUTLOOK, MACOS] : [GOOGLE, OUTLOOK]
  return {
    platform,
    permissions: { microphone: true, screen: true },
    calendar: {
      accounts,
      calendarChoices: { [GOOGLE.id]: CHOICES },
      events: [
        event('planning', GOOGLE, 'ZZ demo planning', -10, 20, 'zz-planning-series'),
        event('planning-team', OUTLOOK, 'ZZ demo planning (team)', -5, 55),
        event(
          'quarter',
          GOOGLE,
          'Quartalsplanung der Produktentwicklung mit allen Beteiligten und Gästen',
          180,
          240,
          'zz-quarter-series',
          { meetingUrl: 'https://teams.microsoft.com/l/1', attendees: ['a@example.test'] }
        ),
        event('short', OUTLOOK, 'Kurz', 300, 330)
      ],
      statuses: [
        {
          accountId: OUTLOOK.id,
          provider: 'local-outlook',
          reason: 'outlook-closed',
          usingSavedCopy: true,
          syncedAt: NOW - 30 * MINUTE
        },
        {
          accountId: GOOGLE.id,
          provider: 'google',
          reason: 'sync-failed',
          usingSavedCopy: false,
          syncedAt: null
        },
        ...(platform === 'darwin'
          ? [
              {
                accountId: MACOS.id,
                provider: 'macos-calendar' as const,
                reason: 'calendars-changed' as const,
                usingSavedCopy: false,
                syncedAt: null
              }
            ]
          : [])
      ]
    },
    recording: { sources: [{ id: 'window:rl:0', name: 'Zoom Meeting', thumbnailDataUrl: '' }] }
  }
}

function onboardingScenario(platform: 'darwin' | 'win32'): E2EScenario {
  return {
    platform,
    permissions: { microphone: true, screen: true },
    calendar: { accounts: [], calendarChoices: { 'e2e-google-1': CHOICES } }
  }
}

async function shoot(page: Page, lang: string, theme: Theme, screen: string, suffix: string) {
  mkdirSync(SHOTS, { recursive: true })
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined))
    )
  )
  await settleLayout(page)
  await page.screenshot({ path: path.join(SHOTS, `${lang}-${theme}-${screen}${suffix}.png`) })
}

/**
 * Geometry audit of the redesigned containers on one screen: no horizontal scrolling in the page
 * or a container, no element wider than (or sticking out of) its container, and no AutoDoc text
 * cut off by an ellipsis, a line clamp or an overflow clip. Titles from the user's calendars may
 * truncate by design.
 */
async function audit(page: Page, roots: string, label: string): Promise<void> {
  const problems = await page.evaluate(
    ({ roots, userText }) => {
      const out: string[] = []
      const tol = 1
      if (document.documentElement.scrollWidth > innerWidth + tol) out.push('page scrolls sideways')
      const isUser = (el: Element): boolean => {
        const text = el.textContent ?? ''
        return userText.some((u) => text.includes(u))
      }
      const containers = [...document.querySelectorAll<HTMLElement>(roots)].filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 1 && r.height > 1
      })
      if (containers.length === 0) out.push(`no container for ${roots}`)
      for (const root of containers) {
        const box = root.getBoundingClientRect()
        const name = `${root.tagName}${root.dataset.testid ? `[${root.dataset.testid}]` : ''}`
        if (root.scrollWidth > root.clientWidth + tol) out.push(`${name} scrolls sideways`)
        for (const el of root.querySelectorAll<HTMLElement>('*')) {
          if (el instanceof SVGElement || el.closest('svg')) continue
          const r = el.getBoundingClientRect()
          if (r.width <= 1 || r.height <= 1) continue
          if (el.closest('.sr-only,[aria-hidden="true"]')) continue
          const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
          if (r.width > box.width + tol)
            out.push(`${name}: ${el.tagName} wider than container: ${text}`)
          else if (r.right > box.right + tol || r.left < box.left - tol)
            out.push(`${name}: ${el.tagName} outside container: ${text}`)
          const css = getComputedStyle(el)
          const hasOwnText = (node: Element): boolean =>
            [...node.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())
          const clamp = css.webkitLineClamp && css.webkitLineClamp !== 'none'
          const clips =
            /hidden|clip/.test(`${css.overflowX} ${css.overflowY}`) ||
            css.textOverflow === 'ellipsis' ||
            Boolean(clamp)
          if (css.display !== 'inline' && clips && (el.textContent ?? '').trim()) {
            // A clipping element: it must not hide any of its text, however deep (an inline span
            // inside a clipping div counts). Titles from the user's calendars may be cut.
            if (
              !isUser(el) &&
              (el.scrollWidth > el.clientWidth + tol || el.scrollHeight > el.clientHeight + tol)
            )
              out.push(`${name}: ${el.tagName} clips its text: ${text}`)
            for (const leaf of [el, ...el.querySelectorAll<HTMLElement>('*')]) {
              if (
                !hasOwnText(leaf) ||
                isUser(leaf) ||
                leaf.closest('.sr-only,[aria-hidden="true"]')
              )
                continue
              const range = document.createRange()
              range.selectNodeContents(leaf)
              for (const lr of range.getClientRects()) {
                if (
                  lr.width &&
                  (lr.right > r.right + tol || lr.left < r.left - tol || lr.bottom > r.bottom + tol)
                )
                  out.push(
                    `${name}: text outside clipping ${el.tagName}: ${(leaf.textContent ?? '').trim().slice(0, 40)}`
                  )
              }
            }
            continue
          }
          if (css.display === 'inline') continue
          if (!hasOwnText(el) && el.tagName !== 'BUTTON') continue
          if (el.scrollWidth > el.clientWidth + tol)
            out.push(`${name}: ${el.tagName} text cut sideways: ${text}`)
        }
      }
      return out
    },
    { roots, userText: USER_TEXT }
  )
  expect.soft(problems, label).toEqual([])
}

/** The sheet's Done button stays inside the sheet and the window, in every language. */
async function expectDoneVisible(page: Page, done: string, label: string): Promise<void> {
  const dialog = page.getByRole('dialog')
  const button = dialog.getByRole('button', { name: done, exact: true })
  await expect(button, label).toBeVisible()
  const [b, d] = [await button.boundingBox(), await dialog.boundingBox()]
  const view = page.viewportSize()!
  expect
    .soft(b!.x + b!.width, `${label}: Done inside sheet`)
    .toBeLessThanOrEqual(d!.x + d!.width + 1)
  expect
    .soft(b!.y + b!.height, `${label}: Done inside sheet`)
    .toBeLessThanOrEqual(d!.y + d!.height + 1)
  expect.soft(b!.x, `${label}: Done on screen`).toBeGreaterThanOrEqual(0)
  expect.soft(b!.x + b!.width, `${label}: Done on screen`).toBeLessThanOrEqual(view.width)
  expect.soft(b!.y + b!.height, `${label}: Done on screen`).toBeLessThanOrEqual(view.height)
}

async function openSettings(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.location.hash = '#/settings'
  })
  await expect(page.getByTestId('calendar-account').first()).toBeVisible()
}

async function openUpcoming(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.location.hash = '#/'
  })
  await expect(page.getByTestId('upcoming-page')).toBeVisible()
}

async function fixWindow(electronApp: ElectronApplication, page: Page): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setMinimumSize(0, 0)
    win.setContentSize(800, 760)
  })
  await page.setViewportSize({ width: 800, height: 760 })
}

async function waitToast(banner: Page): Promise<void> {
  await banner.evaluate(() =>
    Promise.all(
      document
        .querySelector('.toast')!
        .getAnimations()
        .map((a) => a.finished)
    )
  )
}

async function startCall(electronApp: ElectronApplication, page: Page): Promise<Page> {
  const bannerPromise = electronApp.waitForEvent('window')
  await setDetectionState(page, { providerActiveIds: ['us.zoom.xos'], micActive: true })
  await pollDetection(page)
  return await bannerPromise
}

for (const platform of ['darwin', 'win32'] as const) {
  const languages = LANGUAGES
  const themes: Theme[] = ['light', 'dark']
  const suffix = platform === 'darwin' ? '' : '-win32'

  for (const lang of languages) {
    const tr = (key: Parameters<typeof translate>[1]): string => translate(lang, key)

    test.describe(`redesign layout ${lang} (${platform})`, () => {
      test.setTimeout(300_000)

      test('onboarding connect and choose steps', async () => {
        const app = await launchIsolatedE2EApp(onboardingScenario(platform))
        try {
          const page = await app.electronApp.firstWindow()
          await fixWindow(app.electronApp, page)
          await page.waitForLoadState('domcontentloaded')
          await jumpToOnboardingStep(page, 6)
          await expect(page.getByRole('heading', { name: 'Connect Calendar' })).toBeVisible()

          for (const theme of themes) {
            await setUi(page, lang, theme)
            await expect(
              page.getByRole('heading', { name: tr('ui.connectCalendar') })
            ).toBeVisible()
            await audit(page, '#root', `${lang} ${theme} onboarding connect`)
            await shoot(page, lang, theme, 'onboarding-connect', suffix)
          }

          await app.electronApp.evaluate(({ ipcMain }) => {
            ipcMain.removeHandler('calendar:connect')
            ipcMain.handle('calendar:connect', () => ({
              id: 'e2e-google-1',
              provider: 'google',
              email: 'demo@example.com',
              connectedAt: Date.now()
            }))
          })
          await page.getByRole('button', { name: tr('upcoming.connectGoogle') }).click()
          await expect(
            page.getByRole('heading', { name: tr('onboarding.calendarsQuestion') })
          ).toBeVisible({ timeout: 10_000 })
          for (const theme of themes) {
            await setUi(page, lang, theme)
            await expect(page.getByRole('checkbox', { name: /Work/ })).toBeVisible()
            await audit(page, '#root', `${lang} ${theme} onboarding choose`)
            await shoot(page, lang, theme, 'onboarding-choose', suffix)
          }
        } finally {
          await app.cleanup()
        }
      })

      if (COUNTER_LANGUAGES.includes(lang)) {
        test('sheet with the 20+ calendars counter and the limit message', async () => {
          const many = Array.from({ length: 26 }, (_, i) =>
            choice(`cal${i}`, i === 0 ? 'Work' : `Team calendar ${i}`, '#3d7ab3', {
              kind: i === 0 ? 'primary' : 'owned'
            })
          )
          for (const ticked of [20, 25]) {
            const app = await launchIsolatedE2EApp({
              platform,
              permissions: { microphone: true, screen: true },
              calendar: {
                accounts: [
                  { ...GOOGLE, selectedCalendarIds: many.slice(0, ticked).map((c) => c.id) }
                ],
                calendarChoices: { [GOOGLE.id]: many }
              }
            })
            try {
              const page = await app.electronApp.firstWindow()
              await fixWindow(app.electronApp, page)
              await completeOnboarding(page)
              await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible()
              for (const theme of themes) {
                await setUi(page, lang, theme)
                await openSettings(page)
                await page
                  .getByRole('button', {
                    name: new RegExp(
                      tr('settings.calendarsInUse').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                    )
                  })
                  .click()
                const dialog = page.getByRole('dialog')
                const counter = dialog.getByTestId('calendar-count')
                await expect(counter).toHaveText(
                  ticked === 25
                    ? tr('settings.calendarsLimit').replace('{count}', '25')
                    : tr('settings.calendarsChosenCount')
                        .replace('{selected}', String(ticked))
                        .replace('{max}', '25')
                )
                await audit(page, '[role="dialog"]', `${lang} ${theme} sheet ${ticked} ticked`)
                await expectDoneVisible(
                  page,
                  tr('settings.done'),
                  `${lang} ${theme} sheet ${ticked}`
                )
                await shoot(page, lang, theme, `sheet-counter-${ticked}`, suffix)
                await page.keyboard.press('Escape')
                await expect(dialog).toBeHidden()
              }
            } finally {
              await app.cleanup()
            }
          }
        })
      }

      test('Upcoming, Settings, sheet and the meeting choosers', async () => {
        const app = await launchIsolatedE2EApp(appScenario(platform))
        const { electronApp } = app
        try {
          const page = await electronApp.firstWindow()
          await fixWindow(electronApp, page)
          await completeOnboarding(page)
          await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible()
          await installFakeCaptureDevices(page)
          await page.evaluate(() => {
            ;(window as unknown as { __autoRecord: unknown[] }).__autoRecord = []
            window.electronAPI.on('detection:auto-record', (payload) =>
              (window as unknown as { __autoRecord: unknown[] }).__autoRecord.push(payload)
            )
          })
          const requests = (): Promise<number> =>
            page.evaluate(
              () => (window as unknown as { __autoRecord: unknown[] }).__autoRecord.length
            )
          const stopLabel = tr('recording.stopRecording')
          const stopRecording = async (): Promise<void> => {
            await setDetectionState(page, { providerActiveIds: [], micActive: false })
            await pollDetection(page)
            await page
              .getByRole('button', { name: stopLabel, exact: true })
              .click({ timeout: 20_000 })
            await expect(page.getByRole('button', { name: stopLabel, exact: true })).toBeHidden({
              timeout: 30_000
            })
            await setDetectionState(page, { providerActiveIds: [], micActive: false })
            await pollDetection(page)
            await pollDetection(page)
          }

          let macSheetSeen = false
          for (const theme of themes) {
            await setUi(page, lang, theme)
            const where = (screen: string): string => `${lang} ${theme} ${screen}`

            // Upcoming: alerts, event cards with calendar labels, the repeat tooltip.
            await openUpcoming(page)
            const alerts = page.getByTestId('calendar-status')
            await expect(alerts.locator(':scope > div').first()).toBeVisible()
            const cards = page.getByTestId('event-card')
            await expect(cards).toHaveCount(4)
            await expect(page.getByTestId('event-source').first()).toBeVisible()
            await audit(
              page,
              '[data-testid="calendar-status"], [data-testid="event-card"]',
              where('upcoming')
            )
            await shoot(page, lang, theme, 'upcoming', suffix)
            await page.getByTestId('event-repeat').first().hover()
            await expect(page.getByRole('tooltip')).toBeVisible()
            await audit(page, '[role="tooltip"]', where('repeat tooltip'))
            await shoot(page, lang, theme, 'upcoming-repeat-tip', suffix)
            await page.mouse.move(5, 5)
            await expect(page.getByRole('tooltip')).toHaveCount(0)

            // Settings calendars and the "Calendars AutoDoc uses" sheet with the keep-one bubble.
            await openSettings(page)
            if (platform === 'darwin' && !macSheetSeen) {
              // Settings opens macOS Calendar's sheet by itself once after "calendars changed".
              macSheetSeen = true
              const auto = page.getByRole('dialog')
              await expect(auto).toBeVisible()
              await audit(page, '[role="dialog"]', where('macOS sheet'))
              await shoot(page, lang, theme, 'sheet-macos-changed', suffix)
              await page.keyboard.press('Escape')
              await expect(auto).toBeHidden()
            }
            const row = page.getByRole('button', {
              name: new RegExp(tr('settings.calendarsInUse').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            })
            await row.scrollIntoViewIfNeeded()
            await audit(page, '[data-testid="calendar-account"]', where('settings calendars'))
            await shoot(page, lang, theme, 'settings-calendars', suffix)
            await row.click()
            const dialog = page.getByRole('dialog')
            await expect(dialog).toBeVisible()
            await expect(dialog.getByRole('checkbox', { name: /Work/ })).toBeChecked()
            await audit(page, '[role="dialog"]', where('calendars sheet'))
            await expectDoneVisible(page, tr('settings.done'), where('calendars sheet'))
            await shoot(page, lang, theme, 'sheet', suffix)
            await dialog.locator('label').filter({ hasText: 'Team holidays' }).click()
            await expect(dialog.getByRole('checkbox', { name: /Team holidays/ })).not.toBeChecked()
            await dialog.locator('label').filter({ hasText: 'Work' }).click()
            await expect(dialog.getByText(tr('settings.calendarsKeepOneHint'))).toBeVisible()
            await audit(page, '[role="dialog"]', where('sheet keep-one'))
            await expectDoneVisible(page, tr('settings.done'), where('sheet keep-one'))
            await shoot(page, lang, theme, 'sheet-keep-one', suffix)
            // Choices save as they are made: put the second calendar back for the next theme.
            await dialog.locator('label').filter({ hasText: 'Team holidays' }).click()
            await expect(dialog.getByRole('checkbox', { name: /Team holidays/ })).toBeChecked()
            await page.keyboard.press('Escape')
            await expect(dialog).toBeHidden()

            // The in-app meeting chooser.
            await openUpcoming(page)
            await setDetectionState(page, { providerActiveIds: ['us.zoom.xos'], micActive: true })
            await page.getByRole('button', { name: tr('recording.record'), exact: true }).click()
            const chooser = page.getByRole('dialog', { name: tr('recording.whichMeetingTitle') })
            await expect(chooser).toBeVisible()
            await expect(chooser.getByRole('group').getByRole('button')).toHaveCount(3)
            await audit(page, '[role="dialog"]', where('in-app chooser'))
            await shoot(page, lang, theme, 'chooser-in-app', suffix)
            await chooser.getByRole('button', { name: tr('common.cancel') }).click()
            await expect(chooser).toBeHidden()
            await setDetectionState(page, { providerActiveIds: [], micActive: false })
            await pollDetection(page)

            // The floating chooser, then the "Always pick it" question after a pick.
            const banner = await startCall(electronApp, page)
            const group = banner.getByRole('group', { name: tr('recording.meetingChoicesLabel') })
            await expect(group.locator('.btn-choice')).toHaveCount(3)
            await waitToast(banner)
            await audit(banner, '.toast', where('banner chooser'))
            await banner.screenshot({
              path: path.join(SHOTS, `${lang}-${theme}-banner-chooser${suffix}.png`)
            })
            const followUpPromise = electronApp.waitForEvent('window')
            await group
              .locator('.btn-choice')
              .filter({ hasText: 'ZZ demo planning' })
              .filter({ hasNotText: '(team)' })
              .click()
            await expect(page.getByRole('button', { name: stopLabel, exact: true })).toBeVisible({
              timeout: 30_000
            })
            await pollDetection(page)
            const followUp = await followUpPromise
            await expect(followUp.locator('#primary-action')).toBeVisible()
            await waitToast(followUp)
            await audit(followUp, '.toast', where('always-pick follow-up'))
            await followUp.screenshot({
              path: path.join(SHOTS, `${lang}-${theme}-banner-always-pick${suffix}.png`)
            })
            const answered = followUp.waitForEvent('close')
            await followUp.locator('#primary-action').click()
            await answered
            await bringMainWindowForward(electronApp, page)
            expect(await requests()).toBeGreaterThan(0)

            // The preferred-series pin and its tooltip on the card.
            await openUpcoming(page)
            const card = cards
              .filter({ hasText: 'ZZ demo planning' })
              .filter({ hasNotText: '(team)' })
            const pin = card.getByTestId('event-preferred-pin')
            await expect(pin).toBeVisible()
            await pin.hover()
            await expect(page.getByRole('tooltip')).toBeVisible()
            await audit(page, '[role="tooltip"]', where('pin tooltip'))
            await audit(page, '[data-testid="event-card"]', where('upcoming with pin'))
            await shoot(page, lang, theme, 'upcoming-pin-tip', suffix)
            await page.mouse.move(5, 5)

            // Forget the pick (so the next theme is offered it again) and end the recording.
            await page.evaluate(async () => {
              const events = (await window.electronAPI.invoke('calendar:get-events')) as Array<{
                id: string
                preferredSeries?: boolean
              }>
              for (const e of events.filter((e) => e.preferredSeries))
                await window.electronAPI.invoke('calendar:set-preferred-series', e.id, false)
            })
            await expect(pin).toHaveCount(0)
            await stopRecording()
          }
        } finally {
          await app.cleanup()
        }
      })
    })
  }
}
