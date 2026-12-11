import { describe, expect, it } from 'vitest'
import { translate } from '../../../shared/i18n'
import { describeConnectError, toConnectErrorKind } from './calendar-connect-errors'

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params)

describe('describeConnectError', () => {
  it.each([
    [
      'generic',
      'google',
      'Couldn’t connect Google Calendar',
      'Check the permission prompt and try again.',
      'try-again',
      'warn'
    ],
    [
      'generic',
      'microsoft',
      'Couldn’t connect Microsoft Outlook',
      'Check the permission prompt and try again.',
      'try-again',
      'warn'
    ],
    [
      'generic',
      'local-outlook',
      'Couldn’t connect Outlook (classic)',
      'Open Outlook (classic), then try again.',
      'try-again',
      'warn'
    ],
    [
      'outlook-starting',
      'local-outlook',
      'Outlook (classic) is still starting',
      'Wait a minute or two, then try again.',
      'try-again',
      'info'
    ],
    [
      'outlook-not-ready',
      'local-outlook',
      'Outlook (classic) is open but not ready',
      'Click into the Outlook window once, then try again.',
      'try-again',
      'info'
    ],
    [
      'permission-denied',
      'macos-calendar',
      'AutoDoc needs calendar access',
      'Allow it in System Settings, then try again.',
      'open-privacy-settings',
      'warn'
    ],
    [
      'not-answered',
      'macos-calendar',
      'Calendar access wasn’t answered',
      'Try connecting again.',
      'try-again',
      'warn'
    ],
    [
      'generic',
      'macos-calendar',
      'Couldn’t connect macOS Calendar (local)',
      'Check the permission prompt and try again.',
      'try-again',
      'warn'
    ]
  ] as const)('%s on %s', (kind, provider, title, body, action, tone) => {
    expect(describeConnectError(kind, provider, t)).toMatchObject({ title, body, action, tone })
  })

  it('never offers a macOS-only outcome for another provider', () => {
    expect(describeConnectError('permission-denied', 'google', t).action).toBe('try-again')
    expect(describeConnectError('outlook-starting', 'google', t).title).toBe(
      'Couldn’t connect Google Calendar'
    )
  })

  it('puts the lock icon on the permission alert only', () => {
    expect(describeConnectError('permission-denied', 'macos-calendar', t).icon).toBe('lock')
    expect(describeConnectError('generic', 'google', t).icon).toBeUndefined()
  })
})

describe('toConnectErrorKind', () => {
  it('folds the classic Outlook state in, only for classic Outlook', () => {
    expect(toConnectErrorKind('local-outlook', 'generic', 'starting')).toBe('outlook-starting')
    expect(toConnectErrorKind('local-outlook', 'generic', 'not-ready')).toBe('outlook-not-ready')
    expect(toConnectErrorKind('local-outlook', 'generic', null)).toBe('generic')
    expect(toConnectErrorKind('google', 'generic', 'starting')).toBe('generic')
    expect(toConnectErrorKind('macos-calendar', 'permission-denied', null)).toBe(
      'permission-denied'
    )
    expect(toConnectErrorKind('macos-calendar', null, null)).toBe('generic')
  })
})
