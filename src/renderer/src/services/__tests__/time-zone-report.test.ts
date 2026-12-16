import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reportTimeZone, resetTimeZoneReportForTests } from '../time-zone-report'
import { installMockElectronApi } from '../../test/fixtures'

describe('reportTimeZone', () => {
  let zone = 'Asia/Tokyo'

  beforeEach(() => {
    resetTimeZoneReportForTests()
    zone = 'Asia/Tokyo'
    const real = Intl.DateTimeFormat.prototype.resolvedOptions
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
      this: Intl.DateTimeFormat
    ) {
      return { ...real.call(this), timeZone: zone }
    })
  })
  afterEach(() => vi.restoreAllMocks())

  const sent = (api: ReturnType<typeof installMockElectronApi>) =>
    api.invoke.mock.calls
      .filter((c: unknown[]) => c[0] === 'app:time-zone-changed')
      .map((c: any[]) => c[1].timeZone)

  it('sends one invoke and returns the same promise for the same zone', async () => {
    const api = installMockElectronApi({ 'app:time-zone-changed': () => true })
    const first = reportTimeZone()
    const second = reportTimeZone()
    expect(second).toBe(first)
    await first
    expect(sent(api)).toEqual(['Asia/Tokyo'])
  })

  it('re-sends after a rejected invoke', async () => {
    let fail = true
    const api = installMockElectronApi({
      'app:time-zone-changed': () => {
        if (fail) throw new Error('ipc down')
        return true
      }
    })
    await expect(reportTimeZone()).resolves.toBeUndefined()
    fail = false
    await reportTimeZone()
    expect(sent(api)).toEqual(['Asia/Tokyo', 'Asia/Tokyo'])
  })

  it('reports A, B, A as three reports in order', async () => {
    const api = installMockElectronApi({ 'app:time-zone-changed': () => true })
    await reportTimeZone()
    zone = 'Pacific/Auckland'
    await reportTimeZone()
    zone = 'Asia/Tokyo'
    await reportTimeZone()
    expect(sent(api)).toEqual(['Asia/Tokyo', 'Pacific/Auckland', 'Asia/Tokyo'])
  })
})
