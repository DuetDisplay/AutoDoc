import { describe, expect, it } from 'vitest'
import {
  OAUTH_PROVIDERS,
  TOKENLESS_PROVIDERS,
  isOAuthCalendarProvider,
  isTokenlessCalendarProvider
} from '../calendar-providers'
import {
  MACOS_CALENDAR_NOT_ANSWERED_MESSAGE,
  MACOS_CALENDAR_PERMISSION_MESSAGE,
  getCalendarConnectErrorKind
} from '../calendar-errors'
import type { CalendarProviderType } from '../types'

describe('calendar provider sets', () => {
  const all: CalendarProviderType[] = ['google', 'microsoft', 'local-outlook', 'macos-calendar']

  it('puts every provider in exactly one set', () => {
    for (const provider of all) {
      expect(TOKENLESS_PROVIDERS.has(provider) !== OAUTH_PROVIDERS.has(provider)).toBe(true)
    }
  })

  it('treats the sources that read another app on this computer as tokenless', () => {
    expect(isTokenlessCalendarProvider('local-outlook')).toBe(true)
    expect(isTokenlessCalendarProvider('macos-calendar')).toBe(true)
    expect(isTokenlessCalendarProvider('google')).toBe(false)
    expect(isTokenlessCalendarProvider('microsoft')).toBe(false)
  })

  it('treats Google and Microsoft as the sign-in sources', () => {
    expect(isOAuthCalendarProvider('google')).toBe(true)
    expect(isOAuthCalendarProvider('microsoft')).toBe(true)
    expect(isOAuthCalendarProvider('local-outlook')).toBe(false)
    expect(isOAuthCalendarProvider('macos-calendar')).toBe(false)
  })
})

describe('getCalendarConnectErrorKind', () => {
  it('recognises a refused permission, including through the IPC wrapper', () => {
    const wrapped = new Error(
      `Error invoking remote method 'calendar:connect': Error: ${MACOS_CALENDAR_PERMISSION_MESSAGE}`
    )

    expect(getCalendarConnectErrorKind(wrapped)).toBe('permission-denied')
    expect(getCalendarConnectErrorKind(new Error(MACOS_CALENDAR_PERMISSION_MESSAGE))).toBe(
      'permission-denied'
    )
  })

  it('recognises an unanswered prompt', () => {
    expect(getCalendarConnectErrorKind(new Error(MACOS_CALENDAR_NOT_ANSWERED_MESSAGE))).toBe(
      'not-answered'
    )
  })

  it('calls everything else generic', () => {
    expect(getCalendarConnectErrorKind(new Error('Calendar OAuth is not configured'))).toBe(
      'generic'
    )
    expect(getCalendarConnectErrorKind('something')).toBe('generic')
    expect(getCalendarConnectErrorKind(undefined)).toBe('generic')
  })
})
