import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { E2EScenario } from '../../../shared/e2e'

const choice = (id: string, defaultSelected = false) => ({
  id,
  title: `Calendar ${id}`,
  color: null,
  sourceTitle: null,
  kind: 'other' as const,
  defaultSelected
})

async function loadFixtures(scenario: E2EScenario) {
  vi.resetModules()
  process.env.AUTODOC_E2E_SCENARIO = JSON.stringify(scenario)
  return import('../e2e-fixtures')
}

describe('E2E calendar choice fixtures', () => {
  beforeEach(() => {
    delete process.env.AUTODOC_E2E_SCENARIO
  })
  afterEach(() => {
    delete process.env.AUTODOC_E2E_SCENARIO
  })

  const scenario: E2EScenario = {
    calendar: {
      accounts: [{ id: 'g1', provider: 'google', email: 'g1@example.test', connectedAt: 1 }],
      calendarChoices: { g1: [choice('primary', true), choice('work')] }
    }
  }

  it('lists the scenario calendars with the defaults ticked until a choice is saved', async () => {
    const fixtures = await loadFixtures(scenario)

    expect(fixtures.getE2ECalendarChoices('g1')).toMatchObject({
      status: 'ok',
      calendars: [{ id: 'primary' }, { id: 'work' }],
      selectedIds: ['primary']
    })
  })

  it('reports unsupported for an account without scenario calendars', async () => {
    const fixtures = await loadFixtures({ calendar: { accounts: scenario.calendar!.accounts } })

    expect(fixtures.getE2ECalendarChoices('g1')).toEqual({ status: 'unsupported' })
  })

  it('saves a choice on the in-memory account and lists it afterwards', async () => {
    const fixtures = await loadFixtures(scenario)

    const updated = fixtures.setE2ESelectedCalendars('g1', ['work', 'work'])

    expect(updated.selectedCalendarIds).toEqual(['work'])
    expect(fixtures.getE2ECalendarAccounts()[0].selectedCalendarIds).toEqual(['work'])
    expect(fixtures.getE2ECalendarChoices('g1')).toMatchObject({ selectedIds: ['work'] })
  })

  it('rejects an empty choice and an unknown account', async () => {
    const fixtures = await loadFixtures(scenario)

    expect(() => fixtures.setE2ESelectedCalendars('g1', [])).toThrow('at least one')
    expect(() => fixtures.setE2ESelectedCalendars('missing', ['work'])).toThrow('Unknown')
  })
})
