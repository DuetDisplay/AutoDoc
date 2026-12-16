import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  beginAppShutdown,
  beginShutdown,
  resumeAfterAbandonedShutdown,
  cancelShutdown,
  isShuttingDown,
  markQuitAllowed,
  windowAllClosedAction
} from '../shutdown-state'

describe('shutdown state', () => {
  afterEach(() => resumeAfterAbandonedShutdown())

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

  describe('pausing detection', () => {
    function makeDetection(running: boolean) {
      const detection = {
        running,
        isRunning: () => detection.running,
        start: vi.fn(() => {
          detection.running = true
        }),
        stop: vi.fn(() => {
          detection.running = false
        })
      }
      return detection
    }

    it('stops a running detection and banners, then restarts it when the quit is abandoned', () => {
      const detection = makeDetection(true)
      const hideBanner = vi.fn()

      beginAppShutdown({ detection, hideBanner })
      expect(isShuttingDown()).toBe(true)
      expect(detection.stop).toHaveBeenCalledOnce()
      expect(hideBanner).toHaveBeenCalledOnce()

      resumeAfterAbandonedShutdown()
      expect(isShuttingDown()).toBe(false)
      expect(detection.start).toHaveBeenCalledOnce()
    })

    it('leaves detection stopped when it was already stopped before the quit', () => {
      const detection = makeDetection(false)

      beginAppShutdown({ detection, hideBanner: vi.fn() })
      resumeAfterAbandonedShutdown()

      expect(detection.start).not.toHaveBeenCalled()
      expect(isShuttingDown()).toBe(false)
    })

    it('restarts detection only once', () => {
      const detection = makeDetection(true)
      beginAppShutdown({ detection, hideBanner: vi.fn() })
      resumeAfterAbandonedShutdown()
      resumeAfterAbandonedShutdown()
      expect(detection.start).toHaveBeenCalledOnce()
    })
  })
})
