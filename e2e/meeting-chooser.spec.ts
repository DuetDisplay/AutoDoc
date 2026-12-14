import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { translate } from '../src/shared/i18n'
import type { UiLanguageCode } from '../src/shared/ui-language'
import type { E2EScenario } from '../src/shared/e2e'
import type { CalendarAccount, CalendarEvent } from '../src/shared/types'
import {
  bringMainWindowForward,
  completeOnboarding,
  installFakeCaptureDevices,
  killProcessesForUserDataDir,
  launchIsolatedE2EApp,
  launchIsolatedE2EAppWithEnv,
  pollDetection,
  removeE2EUserDataDir,
  setDetectionState
} from './helpers/electron-app'
import { setUi } from './helpers/ui-layout'

// Two overlapping meetings in progress from two calendars, and a Zoom call that matches neither:
// the detector cannot tell them apart and asks. Screenshots land in test-results/ (not committed).
const SHOTS = path.join(process.cwd(), 'test-results', 'meeting-chooser')

function fixture(platform: 'darwin' | 'win32', repeating = false): E2EScenario {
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
    endMinutes: number,
    series: string | null = null
  ): CalendarEvent => ({
    id: `${provider}_${id}`,
    externalId: id,
    accountId,
    provider,
    recurringEventId: series,
    ...(series ? { iCalUid: `${series}@example.test` } : {}),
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
        event(
          'planning',
          'chooser-google',
          'google',
          'ZZ demo planning',
          -10,
          20,
          repeating ? 'zz-planning-series' : null
        ),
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
          // With no meeting picked, the recording bar names no meeting.
          await expect(page.getByTestId('recording-banner')).toBeVisible()
          await expect(page.getByTestId('recording-banner').locator('span[title]')).toHaveCount(1)
          await expect(page.getByTestId('recording-banner')).not.toContainText('ZZ demo')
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

      test('"Always pick it": offered after a pick, remembered per series, shown as a pin, and undone', async () => {
        test.setTimeout(360_000)
        // Five recordings: use the repo's ffmpeg and skip transcription, as the recording specs do.
        // Otherwise each one downloads ffmpeg into the fresh profile, and processing outlasts the
        // quit's wait on Windows.
        const ffmpegPath = path.join(
          process.cwd(),
          'node_modules',
          'ffmpeg-static',
          process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
        )
        expect(existsSync(ffmpegPath), `ffmpeg-static binary at ${ffmpegPath}`).toBe(true)
        const session = await launchIsolatedE2EAppWithEnv(
          { AUTODOC_E2E_FFMPEG_PATH: ffmpegPath, AUTODOC_E2E_SKIP_LOCAL_PROCESSING: '1' },
          fixture(platform, true)
        )
        const { electronApp } = session
        let failed = false
        try {
          const page = await electronApp.firstWindow()
          await page.setViewportSize({ width: 900, height: 800 })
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
          const requests = (): Promise<Array<{ eventId: string | null; eventChoice: string }>> =>
            page.evaluate(
              () =>
                (
                  window as unknown as {
                    __autoRecord: Array<{ eventId: string | null; eventChoice: string }>
                  }
                ).__autoRecord
            )
          const stopRecording = async (): Promise<void> => {
            // The call ends first, so stopping is not read as stopping this call by hand (which
            // would keep the next prompt for the same meetings away).
            await setDetectionState(page, { providerActiveIds: [], micActive: false })
            await pollDetection(page)
            await page
              .getByRole('button', { name: tr('recording.stopRecording'), exact: true })
              .click({ timeout: 20_000 })
            await expect(
              page.getByRole('button', { name: tr('recording.stopRecording'), exact: true })
            ).toBeHidden({ timeout: 30_000 })
            // The call ends with the recording; the next call is a new one.
            await setDetectionState(page, { providerActiveIds: [], micActive: false })
            await pollDetection(page)
            await pollDetection(page)
          }
          const pickPlanning = async (chooser: Page): Promise<void> => {
            await chooser
              .locator('.btn-choice')
              .filter({ hasText: 'ZZ demo planning' })
              .filter({ hasNotText: '(team)' })
              .click()
          }
          const planningTitle = tr('recording.alwaysPickTitle').replace(
            '{title}',
            'ZZ demo planning'
          )

          // After a pick the recording starts; the question is only asked once main sees that
          // recording running on a poll. A poll that comes before main's recording state, or
          // before the question's short delay ends, leaves it for a later poll, as the app's own
          // polling would give it. So keep polling until the question opens. Each poll has a time
          // limit, so a stuck poll fails here with a clear message instead of at the test timeout.
          const timedPoll = async (): Promise<void> => {
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
              await Promise.race([
                pollDetection(page),
                new Promise<never>((_, reject) => {
                  timer = setTimeout(
                    () => reject(new Error('detection poll did not return within 20 s')),
                    20_000
                  )
                })
              ])
            } finally {
              clearTimeout(timer)
            }
          }
          const askAfterStart = async (pending: Promise<Page>): Promise<Page> => {
            await expect(
              page.getByRole('button', { name: tr('recording.stopRecording'), exact: true })
            ).toBeVisible({ timeout: 30_000 })
            let opened: Page | null = null as Page | null
            let failure: unknown = null
            pending.then(
              (window) => {
                opened = window
              },
              (error: unknown) => {
                failure = error
              }
            )
            await expect
              .poll(
                async () => {
                  if (failure) throw failure
                  if (!opened) await timedPoll()
                  return opened !== null
                },
                { timeout: 45_000, intervals: [500] }
              )
              .toBe(true)
            return opened as unknown as Page
          }

          // 1. Pick a repeating meeting in the banner: the recording starts, then the question.
          const chooser = await startCall(electronApp, page)
          const followUpPromise = electronApp.waitForEvent('window', { timeout: 90_000 })
          await pickPlanning(chooser)
          const followUp = await askAfterStart(followUpPromise)
          await expect(followUp.locator('#notification-title')).toHaveText(planningTitle)
          await expect(followUp.locator('.subtitle')).toHaveText(tr('recording.alwaysPickBody'))
          const no = followUp.locator('#secondary-action')
          const yes = followUp.locator('#primary-action')
          await expect(no).toHaveText(tr('recording.alwaysPickNo'))
          await expect(yes).toHaveText(tr('recording.alwaysPickYes'))
          await expect(followUp.locator('.toast')).toHaveClass(
            theme === 'dark' ? /dark/ : /^((?!dark).)*$/
          )
          await followUp.evaluate(() =>
            Promise.all(
              document
                .querySelector('.toast')!
                .getAnimations()
                .map((a) => a.finished)
            )
          )
          // Nothing cut off or overflowing, and the buttons are on one answer row.
          expect(
            await followUp.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth + 1
            )
          ).toBe(true)
          await expect
            .poll(() =>
              followUp.evaluate(
                () =>
                  window.innerHeight -
                  (document.querySelector('.toast') as HTMLElement).offsetHeight
              )
            )
            .toBeGreaterThanOrEqual(12)
          expect(
            await followUp.evaluate(() =>
              Array.from(document.querySelectorAll<HTMLElement>('button')).some(
                (b) => b.scrollWidth > b.clientWidth + 1
              )
            )
          ).toBe(false)
          await followUp.screenshot({
            path: path.join(SHOTS, `always-pick-followup-${suffix}.png`)
          })
          // The recording was requested by the pick itself, before the question.
          expect(await requests()).toEqual([
            expect.objectContaining({ eventId: 'google_planning', eventChoice: 'user_picked' })
          ])
          const answered = followUp.waitForEvent('close')
          await yes.click()
          await answered
          // A banner that closes can leave the main window hidden; it must paint to be measured.
          await bringMainWindowForward(electronApp, page)
          await expect(
            page.getByRole('button', { name: tr('recording.stopRecording'), exact: true })
          ).toBeVisible({ timeout: 15_000 })
          // The recording bar names the picked meeting, not the meeting window.
          await expect(page.getByTestId('recording-banner')).toContainText('ZZ demo planning')
          await expect(page.getByTestId('recording-banner')).not.toContainText('(team)')

          // 2. The pin shows on the Upcoming card, with its tip on hover and on keyboard focus.
          await page
            .getByRole('link', { name: 'Upcoming', exact: false })
            .first()
            .click()
            .catch(() => {})
          const card = page
            .getByTestId('event-card')
            .filter({ hasText: 'ZZ demo planning' })
            .filter({ hasNotText: '(team)' })
          await expect(card).toBeVisible()
          const pin = card.getByTestId('event-preferred-pin')
          await expect(pin).toBeVisible()
          await expect(pin).toHaveAccessibleName(tr('upcoming.pickedAutoLabel'))
          await expect(
            page
              .getByTestId('event-card')
              .filter({ hasText: '(team)' })
              .getByTestId('event-preferred-pin')
          ).toHaveCount(0)
          await pin.hover()
          const tip = page.getByRole('tooltip')
          await expect(tip).toBeVisible()
          await expect(tip).toContainText(tr('upcoming.pickedAutoTipTitle'))
          await expect(tip).toContainText(tr('upcoming.pickedAutoTipBody'))
          await page.screenshot({ path: path.join(SHOTS, `always-pick-pin-tip-${suffix}.png`) })

          await page.mouse.move(5, 5)
          await expect(tip).toHaveCount(0)
          for (let i = 0; i < 40; i++) {
            await page.keyboard.press('Tab')
            if (await pin.evaluate((el) => el === document.activeElement)) break
          }
          await expect(pin).toBeFocused()
          await expect(page.getByRole('tooltip')).toBeVisible()
          await page.keyboard.press('Escape')
          await expect(page.getByRole('tooltip')).toHaveCount(0)

          // 3. The next tie with that series asks no chooser: the preferred meeting is treated as
          // the only one in progress, so with auto-record off the usual start prompt names it.
          await stopRecording()
          const promptPromise = electronApp.waitForEvent('window')
          await setDetectionState(page, { providerActiveIds: ['us.zoom.xos'], micActive: true })
          await pollDetection(page)
          const prompt = await promptPromise
          await expect(prompt.locator('#notification-title')).toHaveText('ZZ demo planning')
          await expect(prompt.locator('#primary-action')).toBeVisible()
          await expect(prompt.locator('.btn-choice')).toHaveCount(0)
          expect(await requests()).toHaveLength(1)
          const started = prompt.waitForEvent('close')
          await prompt.locator('#primary-action').click()
          await started
          await expect.poll(async () => (await requests()).length, { timeout: 20_000 }).toBe(2)
          expect((await requests())[1]).toMatchObject({
            eventId: 'google_planning',
            eventChoice: 'preferred_series'
          })
          await expect(
            page.getByRole('button', { name: tr('recording.stopRecording'), exact: true })
          ).toBeVisible({ timeout: 15_000 })

          // The in-app Record during the same kind of tie skips the chooser too.
          await stopRecording()
          await setDetectionState(page, { providerActiveIds: ['us.zoom.xos'], micActive: true })
          await page.getByRole('button', { name: tr('recording.record'), exact: true }).click()
          // It goes straight to choosing the window to record: no "Which meeting" step.
          const windowChoice = page.getByRole('button', { name: /Zoom Meeting/ })
          await expect(windowChoice).toBeVisible({ timeout: 20_000 })
          await expect(
            page.getByRole('dialog', { name: tr('recording.whichMeetingTitle') })
          ).toHaveCount(0)
          await windowChoice.click()
          await expect(
            page.getByRole('button', { name: tr('recording.stopRecording'), exact: true })
          ).toBeVisible({ timeout: 20_000 })

          // 4. Stop picking automatically (the pin's menu): the pin goes, the next tie asks again.
          await expect(pin).toBeVisible()
          await pin.click()
          await page
            .getByRole('menuitem', { name: tr('upcoming.stopPickingAutomatically') })
            .click()
          await expect(pin).toHaveCount(0)
          await stopRecording()
          const second = await startCall(electronApp, page)
          await expect(
            second.getByRole('group', { name: tr('recording.meetingChoicesLabel') })
          ).toBeVisible()
          expect((await requests()).length).toBe(2)

          // 5. "Ask each time": remembered as declined and never offered again.
          const secondFollowUp = electronApp.waitForEvent('window', { timeout: 90_000 })
          await pickPlanning(second)
          const declineWindow = await askAfterStart(secondFollowUp)
          await expect(declineWindow.locator('#notification-title')).toHaveText(planningTitle)
          const declined = declineWindow.waitForEvent('close')
          await declineWindow.locator('#secondary-action').click()
          await declined
          await bringMainWindowForward(electronApp, page)
          await expect(pin).toHaveCount(0)
          await stopRecording()
          const third = await startCall(electronApp, page)
          await expect(
            third.getByRole('group', { name: tr('recording.meetingChoicesLabel') })
          ).toBeVisible()
          const windowsAfterChooser = electronApp.windows().length
          await pickPlanning(third)
          await expect.poll(async () => (await requests()).length).toBe(4)
          await expect(
            page.getByRole('button', { name: tr('recording.stopRecording'), exact: true })
          ).toBeVisible({ timeout: 30_000 })
          // Polls as the app's own would: a declined series is never asked about.
          for (let i = 0; i < 4; i++) {
            await timedPoll()
            await page.waitForTimeout(500)
          }
          // Only the closing chooser: no follow-up window came up.
          for (const win of electronApp.windows()) {
            if (win === page.context().pages()[0]) continue
            expect(await win.locator('#secondary-action').count()).toBe(0)
          }
          expect(electronApp.windows().length).toBeLessThanOrEqual(windowsAfterChooser)

          // Quitting waits for every recording to be saved and processed (on Windows, a video job
          // each), so settle that here: a stuck recording fails this step, not the close.
          await stopRecording()
          // Twice in a row: a list read just after the stop can miss the not-yet-saved state.
          let settledReads = 0
          await expect
            .poll(
              async () => {
                const entries = await page.evaluate(() =>
                  window.electronAPI.invoke('recording:list')
                )
                const busy = entries.some(
                  (entry) => entry.isFinalizing || entry.videoStatus === 'processing'
                )
                settledReads = busy ? 0 : settledReads + 1
                return settledReads >= 2
              },
              { timeout: 60_000, intervals: [1_000] }
            )
            .toBe(true)
        } catch (error) {
          failed = true
          await attachAppLog(session.userDataDir).catch(() => {})
          throw error
        } finally {
          // 90 s: past the quit's own 80 s wait, so the log says why a quit failed. A close
          // failure must not hide the test's own failure.
          await closeWithin(session, 90_000).catch((error: unknown) => {
            if (!failed) throw error
          })
        }
      })
    })
  }
}

/** The app's own log, for a failure that the trace alone can't explain. */
async function attachAppLog(userDataDir: string): Promise<void> {
  const log = await readFile(path.join(userDataDir, 'logs', 'autodocLog.log')).catch(() => null)
  if (log) await test.info().attach('autodocLog.log', { body: log, contentType: 'text/plain' })
}

/** Closes the app, or attaches its log and kills it when the quit takes longer than `ms`. */
async function closeWithin(
  session: { userDataDir: string; cleanup: () => Promise<void> },
  ms: number
): Promise<void> {
  const closed = session.cleanup()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = await Promise.race([
    closed.then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), ms)
    })
  ]).finally(() => clearTimeout(timer))
  if (!timedOut) return
  await attachAppLog(session.userDataDir).catch(() => {})
  killProcessesForUserDataDir(session.userDataDir)
  // A child process that outlives the kill can keep Playwright's close pending: don't wait on it.
  let killTimer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    closed.catch(() => {}),
    new Promise<void>((resolve) => {
      killTimer = setTimeout(resolve, 15_000)
    })
  ]).finally(() => clearTimeout(killTimer))
  try {
    removeE2EUserDataDir(session.userDataDir)
  } catch {
    // Best effort: a file still held open stays behind in the temp folder.
  }
  throw new Error(`AutoDoc did not quit within ${ms / 1000} s; its log is attached`)
}
