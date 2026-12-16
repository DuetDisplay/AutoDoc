import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useLocalCalendarSources } from '../useLocalCalendarSources'
import { installMockElectronApi } from '../../test/fixtures'

describe('useLocalCalendarSources', () => {
  it('offers Local Outlook only when the main process reports a Windows source', async () => {
    installMockElectronApi({
      'calendar:get-local-sources': { localOutlook: true, macosCalendar: false }
    })
    const { result } = renderHook(() => useLocalCalendarSources())

    await waitFor(() => expect(result.current.localOutlook).toBe(true))
    expect(result.current.macosCalendar).toBe(false)
  })

  it('offers macOS Calendar only when the main process reports a Mac source', async () => {
    installMockElectronApi({
      'calendar:get-local-sources': { localOutlook: false, macosCalendar: true }
    })
    const { result } = renderHook(() => useLocalCalendarSources())

    await waitFor(() => expect(result.current.macosCalendar).toBe(true))
    expect(result.current.localOutlook).toBe(false)
  })

  it('offers nothing before the answer, on a null answer, and on an error', async () => {
    installMockElectronApi({ 'calendar:get-local-sources': null })
    const nullAnswer = renderHook(() => useLocalCalendarSources())
    expect(nullAnswer.result.current).toEqual({ localOutlook: false, macosCalendar: false })

    const api = installMockElectronApi({})
    api.invoke.mockRejectedValue(new Error('ipc failed'))
    const failed = renderHook(() => useLocalCalendarSources())
    await waitFor(() => expect(api.invoke).toHaveBeenCalled())
    expect(failed.result.current).toEqual({ localOutlook: false, macosCalendar: false })
  })

  it('asks only the combined channel, never the removed availability channel', async () => {
    const api = installMockElectronApi({
      'calendar:get-local-sources': { localOutlook: false, macosCalendar: false }
    })
    renderHook(() => useLocalCalendarSources())

    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('calendar:get-local-sources'))
    expect(api.invoke).not.toHaveBeenCalledWith('calendar:get-local-outlook-availability')
  })
})
