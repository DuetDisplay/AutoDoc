import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installMockElectronApi, resetRendererStores } from '../../test/fixtures'
import type { MockElectronAPI } from '../../test/fixtures'
import {
  resetReprocessLanguageStore,
  selectPreparingReprocessLanguage,
  subscribeToReprocessLanguageAdopted,
  useReprocessLanguageStore
} from '../reprocess-language'

const outcomeCalls = (api: MockElectronAPI) =>
  api.on.mock.calls.filter(([channel]) => channel === 'transcription:status-changed')

describe('reprocess language store', () => {
  let api: MockElectronAPI

  beforeEach(() => {
    resetRendererStores()
    api = installMockElectronApi()
  })

  it('listens for outcomes once however many languages are submitted', () => {
    const { markSubmitted } = useReprocessLanguageStore.getState()
    markSubmitted('m1', 'de')
    markSubmitted('m2', 'el')
    markSubmitted('m1', 'fr')
    expect(outcomeCalls(api)).toHaveLength(1)
  })

  it('removes its listener on reset and registers again for a replaced API', () => {
    useReprocessLanguageStore.getState().markSubmitted('m1', 'de')
    resetReprocessLanguageStore()
    const second = installMockElectronApi()
    useReprocessLanguageStore.getState().markSubmitted('m1', 'de')
    expect(outcomeCalls(second)).toHaveLength(1)
    // The first listener is gone: an outcome on the old API changes nothing.
    api.emit('transcription:status-changed', { meetingId: 'm1', status: 'failed' })
    expect(useReprocessLanguageStore.getState().byMeeting.m1).toBeUndefined()
  })

  it('clears the draft and reports the adopted language on completion', () => {
    const store = useReprocessLanguageStore.getState()
    const adopted = vi.fn()
    const unsubscribe = subscribeToReprocessLanguageAdopted(adopted)
    store.update('m1', { draft: { language: 'de', ready: true } })
    store.markSubmitted('m1', 'de')
    api.emit('transcription:status-changed', { meetingId: 'm1', status: 'complete' })
    const state = useReprocessLanguageStore.getState()
    expect(state.byMeeting.m1.draft).toBeNull()
    expect(state.submitted).toEqual({})
    expect(adopted).toHaveBeenCalledWith('m1', 'de')
    unsubscribe()
  })

  it('reverts on failure, also for a completion flagged reprocessFailed', () => {
    const store = useReprocessLanguageStore.getState()
    store.update('m1', { draft: { language: 'de', ready: true } })
    store.markSubmitted('m1', 'de')
    api.emit('transcription:status-changed', {
      meetingId: 'm1',
      status: 'complete',
      reprocessFailed: true
    })
    expect(useReprocessLanguageStore.getState().byMeeting.m1).toEqual({
      draft: null,
      failure: null,
      revertedFrom: 'de'
    })
  })

  it('ignores outcomes for meetings with nothing submitted', () => {
    const store = useReprocessLanguageStore.getState()
    store.markSubmitted('m1', 'de')
    api.emit('transcription:status-changed', { meetingId: 'other', status: 'failed' })
    expect(useReprocessLanguageStore.getState().byMeeting.other).toBeUndefined()
    expect(useReprocessLanguageStore.getState().submitted).toEqual({ m1: 'de' })
  })

  it('reports the language being prepared for any meeting', () => {
    const store = useReprocessLanguageStore.getState()
    expect(selectPreparingReprocessLanguage(useReprocessLanguageStore.getState())).toBeNull()
    store.update('m1', { draft: { language: 'el', ready: false } })
    expect(selectPreparingReprocessLanguage(useReprocessLanguageStore.getState())).toBeNull()
    store.setPending('m1', true)
    expect(selectPreparingReprocessLanguage(useReprocessLanguageStore.getState())).toBe('el')
    store.update('m1', { draft: { language: 'el', ready: true } })
    expect(selectPreparingReprocessLanguage(useReprocessLanguageStore.getState())).toBeNull()
  })
})
