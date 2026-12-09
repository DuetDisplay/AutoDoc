import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarStep } from '../CalendarStep'
import {
  createCalendarAccount,
  installMockElectronApi,
  resetRendererStores
} from '../../../test/fixtures'

const choices = {
  status: 'ok' as const,
  calendars: [
    {
      id: 'primary',
      title: 'Team',
      color: null,
      sourceTitle: 'team@example.com',
      kind: 'primary' as const,
      defaultSelected: true
    },
    {
      id: 'work',
      title: 'Work',
      color: null,
      sourceTitle: 'team@example.com',
      kind: 'owned' as const,
      defaultSelected: false
    }
  ],
  selectedIds: ['primary']
}

describe('CalendarStep', () => {
  beforeEach(() => resetRendererStores())

  it('shows the calendar picker after Google connects and saves nothing on continue', async () => {
    const google = createCalendarAccount()
    const onNext = vi.fn()
    const api = installMockElectronApi({
      'calendar:get-accounts': [],
      'calendar:connect': google,
      'calendar:list-calendars': choices
    })
    const user = userEvent.setup()
    render(<CalendarStep onNext={onNext} />)

    expect(screen.queryByText('Choose your calendars')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /connect google/i }))

    expect(await screen.findByText('Choose your calendars')).toBeInTheDocument()
    expect(screen.getByText('You can change this later in Settings.')).toBeInTheDocument()
    expect(await screen.findByRole('checkbox', { name: /Team/ })).toBeChecked()
    expect(api.invoke).toHaveBeenCalledWith('calendar:list-calendars', 'acct-google')

    await user.click(screen.getByRole('button', { name: /continue/i }))
    expect(onNext).toHaveBeenCalledTimes(1)
    expect(api.invoke).not.toHaveBeenCalledWith(
      'calendar:set-selected-calendars',
      expect.anything(),
      expect.anything()
    )
  })

  it('shows no picker after Microsoft connects', async () => {
    const microsoft = createCalendarAccount({ id: 'acct-ms', provider: 'microsoft' })
    const api = installMockElectronApi({
      'calendar:get-accounts': [],
      'calendar:connect': microsoft,
      'calendar:list-calendars': choices
    })
    render(<CalendarStep onNext={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /connect microsoft/i }))

    expect(await screen.findByRole('button', { name: /continue/i })).toBeInTheDocument()
    expect(screen.queryByText('Choose your calendars')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(api.invoke).not.toHaveBeenCalledWith('calendar:list-calendars', expect.anything())
    )
  })
})
