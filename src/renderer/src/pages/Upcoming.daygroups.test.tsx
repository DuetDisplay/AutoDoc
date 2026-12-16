import { act, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Upcoming } from './Upcoming'
import { resetTimeZoneReportForTests } from '../services/time-zone-report'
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
    resetTimeZoneReportForTests()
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

  it('tells main, then reloads events once after a time-zone change', async () => {
    let zoneChanged = false
    const api = installMockElectronApi({
      'calendar:get-accounts': () => [createCalendarAccount()],
      'calendar:get-events': () => [
        createCalendarEvent({
          id: zoneChanged ? 'n' : 'b',
          title: zoneChanged ? 'Moved Planning' : 'Tomorrow Standup',
          startTime: at(9, 10)
        })
      ],
      'app:time-zone-changed': () => {
        zoneChanged = true
        return true
      }
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const before = eventReads(api)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 1000)
    })
    expect(eventReads(api)).toBe(before)

    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-600)
    const realResolved = Intl.DateTimeFormat.prototype.resolvedOptions
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
      this: Intl.DateTimeFormat
    ) {
      return { ...realResolved.call(this), timeZone: 'Pacific/Auckland' }
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 1000)
    })
    expect(eventReads(api)).toBe(before + 1)
    expect(screen.getByText('Moved Planning')).toBeInTheDocument()
    const channels = api.invoke.mock.calls.map((c) => c[0])
    expect(channels.filter((c) => c === 'app:time-zone-changed')).toHaveLength(1)
    expect(channels.lastIndexOf('app:time-zone-changed')).toBeLessThan(
      channels.lastIndexOf('calendar:get-events')
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000)
    })
    expect(eventReads(api)).toBe(before + 1)
  })

  it('regroups without reading events when the day changes during sleep', async () => {
    const api = await setup()
    const before = eventReads(api)
    // Jump past midnight without letting the midnight timeout fire.
    vi.setSystemTime(new Date(2026, 11, 9, 8, 0))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 1000)
    })
    expect(heading('Today')).toBeInTheDocument()
    expect(eventReads(api)).toBe(before)
    expect(api.invoke.mock.calls.some((c) => c[0] === 'app:time-zone-changed')).toBe(false)
  })

  it('does not read events after a zone change when no calendar is connected', async () => {
    const api = installMockElectronApi({
      'calendar:get-accounts': () => [],
      'calendar:get-events': () => []
    })
    render(
      <MemoryRouter>
        <Upcoming />
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const before = eventReads(api)
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-600)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 1000)
    })
    expect(eventReads(api)).toBe(before)
    expect(api.invoke.mock.calls.some((c) => c[0] === 'app:time-zone-changed')).toBe(false)
  })
})
