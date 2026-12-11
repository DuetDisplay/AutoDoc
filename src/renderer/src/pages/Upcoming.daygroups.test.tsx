import { act, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Upcoming } from './Upcoming'
import {
  createCalendarAccount,
  createCalendarEvent,
  installMockElectronApi,
  resetRendererStores
} from '../test/fixtures'

const at = (d: number, h: number) => new Date(2026, 11, d, h, 0).getTime()

describe('Upcoming day groups over time', () => {
  beforeEach(() => {
    resetRendererStores()
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    })
    vi.setSystemTime(new Date(2026, 11, 8, 23, 50))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  async function setup() {
    const api = installMockElectronApi({
      'calendar:get-accounts': () => [createCalendarAccount()],
      'calendar:get-events': () => [
        createCalendarEvent({ id: 'b', title: 'Tomorrow Standup', startTime: at(9, 10) })
      ]
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    return api
  }
  const heading = (label: string) => screen.queryByRole('heading', { name: label })
  const eventReads = (api: Awaited<ReturnType<typeof setup>>) =>
    api.invoke.mock.calls.filter((c) => c[0] === 'calendar:get-events').length

  it('moves an event from Tomorrow to Today after midnight', async () => {
    await setup()
    expect(heading('Tomorrow')).toBeInTheDocument()
    expect(heading('Today')).not.toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20 * 60 * 1000)
    })
    expect(heading('Today')).toBeInTheDocument()
    expect(heading('Tomorrow')).not.toBeInTheDocument()
  })

  it('regroups on focus', async () => {
    await setup()
    vi.setSystemTime(new Date(2026, 11, 9, 8, 0))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(heading('Today')).toBeInTheDocument()
  })

  it('regroups and reloads events once after a time-zone change', async () => {
    const api = await setup()
    const before = eventReads(api)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 1000)
    })
    expect(eventReads(api)).toBe(before)

    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-600)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 1000)
    })
    expect(eventReads(api)).toBe(before + 1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000)
    })
    expect(eventReads(api)).toBe(before + 1)
  })
})
