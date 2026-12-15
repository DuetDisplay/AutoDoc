import { useEffect } from 'react'
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  goToWhatsNewTarget,
  markWhatsNewSeen,
  resetWhatsNewForTests,
  useWhatsNewPending
} from '../whats-new'
import { WHATS_NEW } from '../../../../shared/whats-new'

const invoke = vi.fn()
let latest: ReturnType<typeof useWhatsNewPending> | null = null

function Probe() {
  const state = useWhatsNewPending()
  useEffect(() => {
    latest = state
  })
  return null
}

beforeEach(() => {
  invoke.mockReset()
  latest = null
  resetWhatsNewForTests()
  window.electronAPI = { invoke, on: vi.fn(() => () => {}), send: vi.fn() } as any
  window.location.hash = '#/'
})

describe("What's new store", () => {
  it('asks the main process once, however many components use it', async () => {
    invoke.mockResolvedValue({ releases: [WHATS_NEW[0]], hasCard: true })
    await act(async () => {
      render(
        <>
          <Probe />
          <Probe />
        </>
      )
    })
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(latest?.pending).toEqual([WHATS_NEW[0]])
    expect(latest?.hasCard).toBe(true)
  })

  it('treats an unreadable answer as nothing new', async () => {
    invoke.mockResolvedValue({})
    await act(async () => void render(<Probe />))
    expect(latest).toEqual({ pending: [], hasCard: false })
  })

  it('treats a failed request as nothing new', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    invoke.mockRejectedValue(new Error('gone'))
    await act(async () => void render(<Probe />))
    expect(latest).toEqual({ pending: [], hasCard: false })
    log.mockRestore()
  })

  it('is not undone by an answer that arrives after the user marked everything seen', async () => {
    let answer: (value: unknown) => void = () => {}
    invoke.mockImplementation((channel: string) =>
      channel === 'whats-new:get-pending'
        ? new Promise((resolve) => (answer = resolve))
        : Promise.resolve()
    )
    await act(async () => void render(<Probe />))
    await act(async () => markWhatsNewSeen())
    await act(async () => answer({ releases: [WHATS_NEW[0]], hasCard: true }))
    expect(latest).toEqual({ pending: [], hasCard: false })
  })

  it('goes to Calendars in Settings, or to Upcoming, after the card or sheet has closed', () => {
    vi.useFakeTimers()
    try {
      goToWhatsNewTarget('settings-calendars')
      expect(window.location.hash).toBe('#/')
      vi.runAllTimers()
      expect(window.location.hash).toBe('#/settings?section=calendars')
      goToWhatsNewTarget('calendar-picker-google')
      vi.runAllTimers()
      expect(window.location.hash).toBe('#/settings?section=calendars&picker=google')
      goToWhatsNewTarget('upcoming')
      vi.runAllTimers()
      expect(window.location.hash).toBe('#/')
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-reads a hash it is already on, only after the sheet has closed', async () => {
    window.location.hash = '#/settings?section=calendars'
    // Let jsdom deliver the hashchange for the assignment above before counting.
    await new Promise((resolve) => setTimeout(resolve, 10))
    vi.useFakeTimers()
    try {
      const changed = vi.fn()
      window.addEventListener('hashchange', changed)
      goToWhatsNewTarget('settings-calendars')
      expect(changed).not.toHaveBeenCalled()
      vi.runAllTimers()
      expect(changed).toHaveBeenCalledTimes(1)
      window.removeEventListener('hashchange', changed)
    } finally {
      vi.useRealTimers()
    }
  })
})
