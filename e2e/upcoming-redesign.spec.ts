import { expect, test, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { completeOnboarding, launchIsolatedE2EApp } from './helpers/electron-app'
import { setContentSize, setUi, settleLayout } from './helpers/ui-layout'
import type { E2EScenario } from '../src/shared/e2e'
import type { CalendarAccount, CalendarEvent } from '../src/shared/types'

// Upcoming redesign (P5): status alerts, connect errors and event cards, on both platforms.
const SHOTS = path.join(process.cwd(), 'test-results', 'upcoming-redesign')
mkdirSync(SHOTS, { recursive: true })

const NOW = Date.now()
const HOUR = 60 * 60_000

function account(
  id: string,
  provider: CalendarAccount['provider'],
  extra: Partial<CalendarAccount> = {}
): CalendarAccount {
  return {
    id,
    provider,
    email:
      provider === 'macos-calendar' || provider === 'local-outlook' ? '' : `${id}@example.test`,
    connectedAt: NOW,
    ...extra
  }
}

function event(id: string, overrides: Partial<CalendarEvent>): CalendarEvent {
  return {
    id,
    externalId: id,
    accountId: 'g1',
    provider: 'google',
    recurringEventId: null,
    title: `Meeting ${id}`,
    startTime: NOW + 2 * HOUR,
    endTime: NOW + 3 * HOUR,
    attendees: [],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: NOW,
    ...overrides
  }
}

async function open(scenario: E2EScenario) {
  const session = await launchIsolatedE2EApp(scenario)
  const page = await session.electronApp.firstWindow()
  await completeOnboarding(page)
  await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible()
  return { ...session, page }
}

const statusRegion = (page: Page) => page.getByTestId('calendar-status')

for (const platform of ['darwin', 'win32'] as const) {
  test.describe(`Upcoming redesign on ${platform}`, () => {
    test.setTimeout(90_000)

    test('status alerts show their wording and every button does its job', async () => {
      const { page, cleanup } = await open({
        platform,
        permissions: { microphone: true, screen: true },
        calendar: {
          accounts: [
            account('g1', 'google'),
            account('o1', 'local-outlook'),
            account('m1', 'macos-calendar')
          ],
          events: [event('e1', {})],
          statuses: [
            {
              accountId: 'o1',
              provider: 'local-outlook',
              reason: 'outlook-closed',
              usingSavedCopy: true,
              syncedAt: NOW - 30 * 60_000
            },
            {
              accountId: 'g1',
              provider: 'google',
              reason: 'sync-failed',
              usingSavedCopy: false,
              syncedAt: null
            },
            {
              accountId: 'm1',
              provider: 'macos-calendar',
              reason: 'calendars-changed',
              usingSavedCopy: false,
              syncedAt: null
            }
          ]
        }
      })
      try {
        const region = statusRegion(page)
        await expect(region.locator(':scope > div')).toHaveCount(3)
        await expect(region).toContainText('Outlook (classic) is closed')
        await expect(region).toContainText('Showing events saved at')
        await expect(region).toContainText('Google Calendar couldn’t update')
        await expect(region).toContainText('Try again in a moment.')
        await expect(region).toContainText('Your macOS calendars changed')
        await expect(region).toContainText('Choose which ones AutoDoc should show.')
        await expect(page.getByRole('status')).toHaveCount(1)
        await settleLayout(page)
        await page.screenshot({ path: path.join(SHOTS, `${platform}-alerts-light.png`) })

        // Try again = the Sync button's refresh (main answers with an events push).
        await page.evaluate(() => {
          const w = window as unknown as { __pushes: number }
          w.__pushes = 0
          window.electronAPI.on('calendar:events-updated', () => {
            w.__pushes += 1
          })
        })
        const googleAlert = region.locator(':scope > div').filter({ hasText: 'Google Calendar' })
        await googleAlert.getByRole('button', { name: 'Try again' }).click()
        await expect
          .poll(() => page.evaluate(() => (window as unknown as { __pushes: number }).__pushes))
          .toBeGreaterThan(0)

        // Open Outlook: the scenario says it could start, so the button stays.
        const outlook = region
          .locator(':scope > div')
          .filter({ hasText: 'Outlook (classic) is closed' })
        await outlook.getByRole('button', { name: 'Open Outlook' }).click()
        await expect(outlook.getByRole('button', { name: 'Open Outlook' })).toBeVisible()

        // Choose calendars opens Settings (the account's sheet is P34's to open).
        await region.getByRole('button', { name: 'Choose calendars' }).click()
        await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
      } finally {
        await cleanup()
      }
    })

    test('Try again replaces Open Outlook when there is no Outlook to start', async () => {
      const { page, cleanup } = await open({
        platform,
        calendar: {
          accounts: [account('o1', 'local-outlook')],
          events: [event('e1', { accountId: 'o1', provider: 'local-outlook' })],
          openOutlookOk: false,
          statuses: [
            {
              accountId: 'o1',
              provider: 'local-outlook',
              reason: 'outlook-closed',
              usingSavedCopy: false,
              syncedAt: null
            }
          ]
        }
      })
      try {
        const region = statusRegion(page)
        await expect(region).toContainText('Open it to see your events.')
        // The availability check already knows: Try again from the start.
        await expect(region.getByRole('button', { name: 'Try again' })).toBeVisible()
        await expect(region.getByRole('button', { name: 'Open Outlook' })).toHaveCount(0)
      } finally {
        await cleanup()
      }
    })

    test('the other Outlook, access and waiting alerts', async () => {
      const mac = account('m1', 'macos-calendar', { syncIssue: 'reconnect-required' })
      const { page, cleanup } = await open({
        platform,
        calendar: {
          accounts: [account('o1', 'local-outlook'), mac],
          events: [event('e1', { accountId: 'o1', provider: 'local-outlook' })],
          statuses: [
            {
              accountId: 'o1',
              provider: 'local-outlook',
              reason: 'outlook-not-ready',
              usingSavedCopy: false,
              syncedAt: NOW - 5 * 60_000
            }
          ]
        }
      })
      try {
        const region = statusRegion(page)
        await expect(region).toContainText('Outlook (classic) is waiting for you')
        await expect(region).toContainText('Click into the Outlook window once, then try again.')
        await expect(region).toContainText('Showing events saved at')
        await expect(region).toContainText('AutoDoc can’t see your calendars')
        await expect(region).toContainText('Turn on calendar access in System Settings.')
        await region.getByRole('button', { name: 'Open Privacy Settings' }).click()
        // Under e2e nothing opens; the page just stays put.
        await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible()
        await setUi(page, 'en', 'dark')
        await page.waitForTimeout(500) // let colour transitions finish
        await page.screenshot({ path: path.join(SHOTS, `${platform}-alerts-dark.png`) })
      } finally {
        await cleanup()
      }
    })

    const connectCases: {
      name: string
      button: RegExp
      error?: 'permission-denied' | 'not-answered' | 'outlook-starting' | 'outlook-not-ready'
      only?: 'darwin' | 'win32'
      title: string
      body: string
      action: string
    }[] = [
      {
        name: 'generic',
        button: /connect google calendar/i,
        title: 'Couldn’t connect Google Calendar',
        body: 'Check the permission prompt and try again.',
        action: 'Try again'
      },
      {
        name: 'outlook failed',
        button: /connect (local )?outlook \(classic\)/i,
        only: 'win32',
        title: 'Couldn’t connect Outlook (classic)',
        body: 'Open Outlook (classic), then try again.',
        action: 'Try again'
      },
      {
        name: 'outlook starting',
        button: /connect (local )?outlook \(classic\)/i,
        only: 'win32',
        error: 'outlook-starting',
        title: 'Outlook (classic) is still starting',
        body: 'Wait a minute or two, then try again.',
        action: 'Try again'
      },
      {
        name: 'outlook not ready',
        button: /connect (local )?outlook \(classic\)/i,
        only: 'win32',
        error: 'outlook-not-ready',
        title: 'Outlook (classic) is open but not ready',
        body: 'Click into the Outlook window once, then try again.',
        action: 'Try again'
      },
      {
        name: 'macOS permission denied',
        button: /connect macos calendar/i,
        only: 'darwin',
        error: 'permission-denied',
        title: 'AutoDoc needs calendar access',
        body: 'Allow it in System Settings, then try again.',
        action: 'Open Privacy Settings'
      },
      {
        name: 'macOS not answered',
        button: /connect macos calendar/i,
        only: 'darwin',
        error: 'not-answered',
        title: 'Calendar access wasn’t answered',
        body: 'Try connecting again.',
        action: 'Try again'
      }
    ]

    for (const c of connectCases) {
      if (c.only && c.only !== platform) continue
      test(`connect error: ${c.name}`, async () => {
        const { page, cleanup } = await open({
          platform,
          calendar: { accounts: [], events: [], connectSucceeds: false, connectError: c.error }
        })
        try {
          await page.getByRole('button', { name: c.button }).click()
          const alert = page.getByRole('alert')
          await expect(alert).toBeVisible()
          await expect(alert).toContainText(c.title)
          await expect(alert).toContainText(c.body)
          const button = alert.getByRole('button', { name: c.action })
          await expect(button).toBeVisible()
          // Centred under the connect buttons and no wider than 520 px.
          const box = await alert.boundingBox()
          const viewport = page.viewportSize()
          expect(box).not.toBeNull()
          expect(box!.width).toBeLessThanOrEqual(521)
          if (viewport) {
            const alertMid = box!.x + box!.width / 2
            const buttonsBox = await page.getByRole('button', { name: c.button }).boundingBox()
            expect(Math.abs(alertMid - (buttonsBox!.x + buttonsBox!.width / 2))).toBeLessThan(400)
          }
          await page.screenshot({
            path: path.join(SHOTS, `${platform}-connect-${c.name.replace(/\W+/g, '-')}.png`)
          })
          if (c.action === 'Try again') {
            await button.click()
            // The scenario fails again: the same alert comes back.
            await expect(page.getByRole('alert')).toContainText(c.title)
          }
        } finally {
          await cleanup()
        }
      })
    }

    test('event cards: colour bar, source, repeat tip and the simplified pill', async () => {
      const { page, cleanup } = await open({
        platform,
        permissions: { microphone: true, screen: true },
        calendar: {
          accounts: [account('g1', 'google')],
          events: [
            event('one', {
              title: 'One-off planning',
              startTime: NOW + 2 * HOUR,
              endTime: NOW + 3 * HOUR
            }),
            event('rep', {
              title: 'Weekly sync',
              recurringEventId: 'series-a',
              meetingUrl: 'https://zoom.us/j/1',
              startTime: NOW + 4 * HOUR,
              endTime: NOW + 5 * HOUR
            }),
            event('on', {
              title: 'Auto on',
              startTime: NOW + 6 * HOUR,
              endTime: NOW + 7 * HOUR
            }),
            event('ser', {
              title: 'Series on',
              recurringEventId: 'series-b',
              startTime: NOW + 8 * HOUR,
              endTime: NOW + 9 * HOUR
            })
          ]
        }
      })
      try {
        const cards = page.getByTestId('event-card')
        await expect(cards).toHaveCount(4)

        // Colour bar and provider icon + calendar label on every card.
        for (let i = 0; i < 4; i++) {
          const card = cards.nth(i)
          await expect(card.getByTestId('event-card-bar')).toBeVisible()
          await expect(card.getByTestId('event-source')).toBeVisible()
          await expect(card.getByTestId('event-source').locator('svg')).toHaveCount(1)
        }

        // Main owns the saved state, so reach "on" and "series" the way a user does.
        await cards.nth(2).getByRole('button', { name: 'Auto-record: Off' }).click()
        await cards.nth(3).getByRole('button', { name: 'Auto-record: Off' }).click()
        await page.getByRole('menuitem', { name: /All in series/ }).click()
        await expect(cards.nth(2).getByRole('button', { name: 'Auto-record: On' })).toBeVisible()
        await expect(
          cards.nth(3).getByRole('button', { name: 'Auto-record: Series' })
        ).toBeVisible()

        // The inline texts are gone; the pill always reads "Auto-record".
        await expect(page.getByText('Auto-recording', { exact: false })).toHaveCount(0)
        await expect(page.getByText('Recurring', { exact: true })).toHaveCount(0)
        for (const name of ['Auto-record: Off', 'Auto-record: On', 'Auto-record: Series']) {
          const pill = page.getByRole('button', { name }).first()
          await expect(pill).toBeVisible()
          await expect(pill).toContainText('Auto-record')
        }
        await expect(page.getByRole('button', { name: 'Auto-record: Off' })).toHaveCount(2)

        // One-off meetings have no repeat icon; the two series have one.
        await expect(cards.nth(0).getByTestId('event-repeat')).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Repeats' })).toHaveCount(2)

        // Hover tip after a short pause.
        const repeat = page.getByRole('button', { name: 'Repeats' }).first()
        await repeat.hover()
        const tip = page.getByRole('tooltip')
        await expect(tip).toBeVisible()
        await expect(tip).toContainText('Repeats')
        await expect(tip).toContainText('This meeting is part of a series.')
        await page.screenshot({ path: path.join(SHOTS, `${platform}-cards-hover-tip.png`) })
        await page.mouse.move(5, 5)
        await expect(tip).toHaveCount(0)

        // Keyboard focus opens it at once; Esc closes it.
        for (let i = 0; i < 30; i++) {
          await page.keyboard.press('Tab')
          if (await repeat.evaluate((el) => el === document.activeElement)) break
        }
        await expect(repeat).toBeFocused()
        await expect(page.getByRole('tooltip')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('tooltip')).toHaveCount(0)

        // Menu behaviour is unchanged: recurring + off opens the menu.
        await page.getByRole('button', { name: 'Auto-record: Off' }).nth(1).click()
        await expect(page.getByRole('menu')).toBeVisible()
        await page.keyboard.press('Escape')

        await setUi(page, 'en', 'light')
        await page.screenshot({ path: path.join(SHOTS, `${platform}-cards-light.png`) })
        await setUi(page, 'en', 'dark')
        await page.waitForTimeout(500) // let colour transitions finish
        await page.screenshot({ path: path.join(SHOTS, `${platform}-cards-dark.png`) })
      } finally {
        await cleanup()
      }
    })

    test('nothing overflows at 800 px in German', async () => {
      const longTitle = 'Quartalsplanung der Produktentwicklung mit allen Beteiligten und Gästen'
      const { page, electronApp, cleanup } = await open({
        platform,
        permissions: { microphone: true, screen: true },
        calendar: {
          accounts: [account('g1', 'google'), account('o1', 'local-outlook')],
          events: [
            event('long', {
              title: longTitle,
              recurringEventId: 'series-a',
              meetingUrl: 'https://teams.microsoft.com/l/1',
              attendees: ['a@example.test', 'b@example.test']
            }),
            event('off', { title: 'Kurz', startTime: NOW + 5 * HOUR, endTime: NOW + 6 * HOUR })
          ],
          statuses: [
            {
              accountId: 'o1',
              provider: 'local-outlook',
              reason: 'outlook-not-ready',
              usingSavedCopy: true,
              syncedAt: NOW - HOUR
            },
            {
              accountId: 'g1',
              provider: 'google',
              reason: 'sync-failed',
              usingSavedCopy: true,
              syncedAt: NOW - HOUR
            }
          ]
        }
      })
      try {
        await setContentSize(electronApp, page, 800, 700, 1)
        await setUi(page, 'de', 'light')
        await expect(page.getByTestId('event-card')).toHaveCount(2)
        const overflow = await page.evaluate(() => {
          const bad: string[] = []
          const root = document.documentElement
          if (root.scrollWidth > root.clientWidth) bad.push('page')
          const scope = [
            ...document.querySelectorAll(
              '[data-testid="calendar-status"], [data-testid="calendar-status"] *'
            ),
            ...document.querySelectorAll('[data-testid="event-card"], [data-testid="event-card"] *')
          ]
          for (const el of scope) {
            const h = el as HTMLElement
            if (h.scrollWidth > h.clientWidth + 1 && getComputedStyle(h).overflow === 'visible') {
              bad.push(`${h.tagName}.${String(h.className).slice(0, 40)}`)
            }
            const card = h.closest('[data-testid="event-card"], [data-testid="calendar-status"]')
            if (card && h !== card) {
              const a = h.getBoundingClientRect()
              const b = card.getBoundingClientRect()
              if (a.width > 0 && (a.right > b.right + 1 || a.left < b.left - 1)) {
                bad.push(`out:${h.tagName}.${String(h.className).slice(0, 40)}`)
              }
            }
          }
          return bad
        })
        expect(overflow).toEqual([])
        await page.screenshot({ path: path.join(SHOTS, `${platform}-de-800.png`) })
      } finally {
        await cleanup()
      }
    })
  })
}
