import { describe, expect, it } from 'vitest'
import { translate } from '../../../shared/i18n'
import type { CalendarAccount, CalendarAccountStatus } from '../../../shared/types'
import { calendarStatusAlerts, formatSavedCopyTime } from './upcoming-status-alerts'

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params)

const now = new Date(2026, 11, 8, 15, 0)
const today = new Date(2026, 11, 8, 9, 5).getTime()

function status(overrides: Partial<CalendarAccountStatus> = {}): CalendarAccountStatus {
  return {
    accountId: 'acct-1',
    provider: 'local-outlook',
    reason: 'outlook-closed',
    usingSavedCopy: false,
    syncedAt: null,
    ...overrides
  }
}

const alertsFor = (statuses: CalendarAccountStatus[], accounts: CalendarAccount[] = []) =>
  calendarStatusAlerts(statuses, accounts, t, 'en-US', now)

describe('calendarStatusAlerts', () => {
  it('maps each reason to a tone, a button and the saved-at or fallback body', () => {
    const cases: [Partial<CalendarAccountStatus>, string, string, string, string[]][] = [
      [
        { reason: 'outlook-closed' },
        'warn',
        'open-outlook',
        'Outlook (classic) is closed',
        ['Open it to see your events.']
      ],
      [
        { reason: 'outlook-closed', syncedAt: today },
        'warn',
        'open-outlook',
        'Outlook (classic) is closed',
        ['Showing events saved at 9:05 AM.']
      ],
      [
        { reason: 'outlook-not-ready', syncedAt: today },
        'info',
        'try-again',
        'Outlook (classic) is waiting for you',
        ['Click into the Outlook window once, then try again.', 'Showing events saved at 9:05 AM.']
      ],
      [
        { reason: 'sync-failed' },
        'info',
        'try-again',
        'Outlook (classic) couldn’t update',
        ['Try again in a moment.']
      ],
      [
        { provider: 'google', reason: 'sync-failed', syncedAt: today },
        'info',
        'try-again',
        'Google Calendar couldn’t update',
        ['Showing events saved at 9:05 AM.']
      ],
      [
        { provider: 'macos-calendar', reason: 'calendars-changed' },
        'warn',
        'choose-calendars',
        'Your macOS calendars changed',
        ['Choose which ones AutoDoc should show.']
      ]
    ]
    for (const [input, tone, action, title, body] of cases) {
      const [alert] = alertsFor([status(input)])
      expect(alert).toMatchObject({ tone, action, title, body })
    }
  })

  it('carries the account so Choose calendars opens the right sheet', () => {
    const [alert] = alertsFor([
      status({ accountId: 'mac-7', provider: 'macos-calendar', reason: 'calendars-changed' })
    ])
    expect(alert.accountId).toBe('mac-7')
  })

  it('says nothing for a primary-missing status or a healthy account', () => {
    expect(alertsFor([status({ provider: 'google', reason: 'primary-missing' })])).toEqual([])
    expect(alertsFor([])).toEqual([])
  })

  it('adds a lock alert for macOS Calendar access turned off, with Open Privacy Settings', () => {
    const mac = {
      id: 'mac-1',
      provider: 'macos-calendar',
      email: '',
      connectedAt: 0,
      syncIssue: 'reconnect-required'
    } as CalendarAccount
    const [alert] = alertsFor([], [mac])
    expect(alert).toMatchObject({
      icon: 'lock',
      action: 'open-privacy-settings',
      title: 'AutoDoc can’t see your calendars',
      body: ['Turn on calendar access in System Settings.']
    })
    expect(alertsFor([], [{ ...mac, syncIssue: null }])).toEqual([])
  })

  it('gives one alert per affected account with distinct keys', () => {
    const alerts = alertsFor([
      status({ accountId: 'a' }),
      status({ accountId: 'b', provider: 'google', reason: 'sync-failed' })
    ])
    expect(new Set(alerts.map((a) => a.key)).size).toBe(2)
  })
})

describe('formatSavedCopyTime', () => {
  it('shows the date once the copy is from an earlier day', () => {
    const earlier = new Date(2026, 11, 5, 9, 5).getTime()
    expect(formatSavedCopyTime(today, 'en-US', now).replace(/\s/g, ' ')).toBe('9:05 AM')
    expect(formatSavedCopyTime(earlier, 'en-US', now).replace(/\s/g, ' ')).toBe('Dec 5, 9:05 AM')
  })
})
