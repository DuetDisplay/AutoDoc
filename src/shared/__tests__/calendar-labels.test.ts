import { describe, expect, it } from 'vitest'
import {
  ACCOUNT_COLOR_TOKENS,
  accountFallbackColor,
  describeEventCalendar,
  type CalendarMetaMap
} from '../calendar-labels'
import type { CalendarProviderType } from '../types'

const accounts = [
  { id: 'g1', provider: 'google' as const, email: 'me@example.test' },
  { id: 'm1', provider: 'microsoft' as const, email: 'me@outlook.example.test' },
  { id: 'o1', provider: 'local-outlook' as const, email: 'ignored@example.test' },
  { id: 'x1', provider: 'macos-calendar' as const, email: '' },
  { id: 'g2', provider: 'google' as const, email: 'unknown@gmail.com' }
]

function ev(accountId: string, provider: CalendarProviderType, calendarId?: string | null) {
  return { accountId, provider, calendarId }
}

describe('describeEventCalendar', () => {
  const meta: CalendarMetaMap = {
    primary: { title: 'Main calendar', color: '#336699' },
    team: { title: 'Team', color: null },
    odd: { title: 'Odd', color: 'red' }
  }

  it('uses the calendar title and colour; a null Google calendar ID is the primary one', () => {
    expect(describeEventCalendar(ev('g1', 'google', null), meta, accounts)).toEqual({
      label: 'Main calendar',
      color: '#336699',
      provider: 'google'
    })
    expect(describeEventCalendar(ev('g1', 'google', undefined), meta, accounts).label).toBe(
      'Main calendar'
    )
  })

  it('keeps the calendar title but takes an account colour when the calendar has none or a bad one', () => {
    for (const id of ['team', 'odd']) {
      const result = describeEventCalendar(ev('g1', 'google', id), meta, accounts)
      expect(result.color).toBe(accountFallbackColor('g1'))
    }
    expect(describeEventCalendar(ev('g1', 'google', 'team'), meta, accounts).label).toBe('Team')
  })

  it('falls back to the account email for Google and Microsoft', () => {
    expect(describeEventCalendar(ev('g1', 'google', 'unknown-id'), meta, accounts).label).toBe(
      'me@example.test'
    )
    expect(describeEventCalendar(ev('m1', 'microsoft'), undefined, accounts).label).toBe(
      'me@outlook.example.test'
    )
  })

  it('falls back to the provider name through the translator, never to an email, for local sources', () => {
    const t = (key: string): string => `T:${key}`
    expect(describeEventCalendar(ev('o1', 'local-outlook'), undefined, accounts, t).label).toBe(
      'T:calendar.providerLocalOutlook'
    )
    expect(
      describeEventCalendar(ev('x1', 'macos-calendar', 'c'), undefined, accounts, t).label
    ).toBe('T:calendar.providerMacos')
    expect(describeEventCalendar(ev('o1', 'local-outlook'), undefined, accounts).label).toBe(
      'Outlook (classic)'
    )
  })

  it('names the provider when the email is a placeholder or the account is unknown', () => {
    expect(describeEventCalendar(ev('g2', 'google'), undefined, accounts).label).toBe(
      'Google Calendar'
    )
    expect(describeEventCalendar(ev('gone', 'microsoft'), undefined, accounts).label).toBe(
      'Microsoft Outlook'
    )
  })

  it('gives each account a stable colour from the six app tokens, and lower-cases hex colours', () => {
    const a = describeEventCalendar(ev('g1', 'google', 'zz'), meta, accounts).color
    expect(a).toBe(describeEventCalendar(ev('g1', 'google', 'zz'), meta, accounts).color)
    expect(ACCOUNT_COLOR_TOKENS).toContain(a)
    expect(ACCOUNT_COLOR_TOKENS).toHaveLength(6)
    const used = new Set(Array.from({ length: 40 }, (_, i) => accountFallbackColor(`account-${i}`)))
    expect(used.size).toBeGreaterThan(3)
    expect(
      describeEventCalendar(
        ev('g1', 'google'),
        { primary: { title: 'P', color: '#ABCDEF' } },
        accounts
      ).color
    ).toBe('#abcdef')
  })
})
