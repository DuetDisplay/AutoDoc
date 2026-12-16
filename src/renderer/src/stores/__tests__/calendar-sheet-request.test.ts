import { describe, expect, it } from 'vitest'
import { useCalendarSheetRequest } from '../calendar-sheet-request'

describe('calendar sheet request', () => {
  it('hands the requested account to one consumer, then clears', () => {
    useCalendarSheetRequest.getState().request('acc-1')
    expect(useCalendarSheetRequest.getState().accountId).toBe('acc-1')
    expect(useCalendarSheetRequest.getState().consume()).toBe('acc-1')
    expect(useCalendarSheetRequest.getState().consume()).toBeNull()
  })
})
