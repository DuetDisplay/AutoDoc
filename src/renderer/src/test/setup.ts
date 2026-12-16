import '@testing-library/jest-dom'
import { resetAskAiAvailabilityForTests } from '../stores/ask-ai-availability'
import { resetWhatsNewForTests } from '../stores/whats-new'

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false
  })
})

vi.stubGlobal('electronAPI', {
  send: vi.fn(),
  invoke: vi.fn().mockResolvedValue({}),
  on: vi.fn(() => vi.fn())
})

// Ask AI is offered unless a test says otherwise; its own tests reset this to null or false.
beforeEach(() => resetAskAiAvailabilityForTests(true))
// Each test asks again what is new instead of inheriting the last test's answer.
beforeEach(() => resetWhatsNewForTests())
