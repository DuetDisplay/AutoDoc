import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    })
  }
}))

import { registerDetectionMeetingIpc } from '../detection-ipc'

const mainSender = { id: 1 }
const otherSender = { id: 2 }

describe('registerDetectionMeetingIpc', () => {
  const service = {
    getCurrentMeetingSelection: vi.fn(),
    handleMeetingPicked: vi.fn()
  }
  let mainContents: unknown = mainSender

  const call = (channel: string, sender: unknown, ...args: unknown[]): unknown => {
    const handler = mocks.handlers.get(channel)
    if (!handler) throw new Error(`Missing handler ${channel}`)
    return handler({ sender }, ...args)
  }

  beforeEach(() => {
    mocks.handlers.clear()
    service.getCurrentMeetingSelection.mockReset()
    service.getCurrentMeetingSelection.mockResolvedValue({ kind: 'chosen' })
    service.handleMeetingPicked.mockReset()
    service.handleMeetingPicked.mockReturnValue({ accepted: true })
    mainContents = mainSender
    registerDetectionMeetingIpc(service, () => mainContents as never)
  })

  it('answers the main window with the service selection and passes a valid window hint', async () => {
    await expect(call('detection:current-meeting', mainSender, 'google_meet')).resolves.toEqual({
      kind: 'chosen'
    })
    expect(service.getCurrentMeetingSelection).toHaveBeenCalledWith('google_meet')
  })

  it.each([undefined, null, 5, '', 'Zoom Meeting', 'x'.repeat(40), 'a/b', {}])(
    'treats %j as no window hint',
    async (hint) => {
      await call('detection:current-meeting', mainSender, hint)
      expect(service.getCurrentMeetingSelection).toHaveBeenCalledWith(null)
    }
  )

  it('gives any other sender the unknown answer without asking the service', async () => {
    await expect(call('detection:current-meeting', otherSender)).resolves.toMatchObject({
      kind: 'none',
      calendarLink: 'unknown',
      eventId: null,
      candidates: []
    })
    expect(service.getCurrentMeetingSelection).not.toHaveBeenCalled()
  })

  it('refuses everyone while there is no main window', async () => {
    mainContents = undefined
    await expect(call('detection:current-meeting', undefined)).resolves.toMatchObject({
      kind: 'none'
    })
    expect(call('detection:meeting-picked', undefined, { key: 'k', eventId: null })).toEqual({
      accepted: false
    })
    expect(service.handleMeetingPicked).not.toHaveBeenCalled()
  })

  it('forwards a pick from the main window and refuses one from another sender', () => {
    const request = { key: 'event:a', eventId: 'a' }
    expect(call('detection:meeting-picked', mainSender, request)).toEqual({ accepted: true })
    expect(service.handleMeetingPicked).toHaveBeenCalledWith(request)

    service.handleMeetingPicked.mockClear()
    expect(call('detection:meeting-picked', otherSender, request)).toEqual({ accepted: false })
    expect(service.handleMeetingPicked).not.toHaveBeenCalled()
  })
})
