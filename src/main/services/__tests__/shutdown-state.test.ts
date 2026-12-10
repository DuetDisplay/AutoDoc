import { afterEach, describe, expect, it } from 'vitest'
import {
  beginShutdown,
  cancelShutdown,
  isShuttingDown,
  markQuitAllowed,
  windowAllClosedAction
} from '../shutdown-state'

describe('shutdown state', () => {
  afterEach(() => cancelShutdown())

  it('keeps the tray app alive when the last window closes during normal use', () => {
    expect(isShuttingDown()).toBe(false)
    expect(windowAllClosedAction({ trayKeepsAlive: true })).toBe('keep-alive')
    expect(windowAllClosedAction({ trayKeepsAlive: false })).toBe('quit')
  })

  it('does not exit while a quit is only being prepared', () => {
    beginShutdown()
    expect(isShuttingDown()).toBe(true)
    expect(windowAllClosedAction({ trayKeepsAlive: true })).toBe('keep-alive')
  })

  it('exits when the last window closes after a quit was allowed through', () => {
    markQuitAllowed()
    expect(isShuttingDown()).toBe(true)
    expect(windowAllClosedAction({ trayKeepsAlive: true })).toBe('exit')
  })

  it('returns to normal when an abandoned quit is cancelled', () => {
    markQuitAllowed()
    cancelShutdown()
    expect(isShuttingDown()).toBe(false)
    expect(windowAllClosedAction({ trayKeepsAlive: true })).toBe('keep-alive')
  })
})
