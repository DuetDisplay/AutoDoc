import { MAX_SELECTED_CALENDARS } from './calendar-types'
import {
  MACOS_CALENDAR_NOT_ANSWERED_MESSAGE,
  MACOS_CALENDAR_PERMISSION_MESSAGE,
  OUTLOOK_NOT_READY_MESSAGE,
  OUTLOOK_STARTING_MESSAGE
} from '../../shared/calendar-errors'
import type { E2EDetectionState, E2EPermissionRequestState, E2EScenario } from '../../shared/e2e'
import type {
  CalendarAccount,
  CalendarAccountStatus,
  CalendarChoiceList,
  CalendarEvent,
  CalendarProviderType,
  OllamaSetupStatus,
  RecordingSource,
  WhisperSetupStatus
} from '../../shared/types'

const DEFAULT_RECORDING_SOURCES: RecordingSource[] = [
  {
    id: 'screen:e2e-display',
    name: 'E2E Display',
    thumbnailDataUrl:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2p8i4AAAAASUVORK5CYII='
  }
]

const DEFAULT_WHISPER_STATUS: WhisperSetupStatus = {
  phase: 'ready',
  percent: 100
}

const DEFAULT_OLLAMA_STATUS: OllamaSetupStatus = {
  phase: 'ready',
  percent: 100
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function parseScenario(): E2EScenario {
  const raw = process.env.AUTODOC_E2E_SCENARIO
  if (!raw) {
    return {}
  }

  try {
    return JSON.parse(raw) as E2EScenario
  } catch (error) {
    console.warn('Failed to parse AUTODOC_E2E_SCENARIO:', error)
    return {}
  }
}

const scenario = parseScenario()
const platform = scenario.platform ?? process.platform
const permissions = {
  microphone: scenario.permissions?.microphone ?? platform === 'win32',
  screen: scenario.permissions?.screen ?? platform === 'win32'
}
const permissionRequestResults = {
  microphone: scenario.permissionRequests?.microphone
}
const whisperRetryStatuses = [...(scenario.whisper?.retryStatuses ?? [])]
const ollamaRetryStatuses = [...(scenario.ollama?.retryStatuses ?? [])]

let whisperStatus: WhisperSetupStatus = clone(scenario.whisper?.status ?? DEFAULT_WHISPER_STATUS)
let ollamaStatus: OllamaSetupStatus = clone(scenario.ollama?.status ?? DEFAULT_OLLAMA_STATUS)
let calendarAccounts: CalendarAccount[] = clone(scenario.calendar?.accounts ?? [])
const calendarEvents: CalendarEvent[] = clone(scenario.calendar?.events ?? [])
const recordingSources: RecordingSource[] = clone(
  scenario.recording?.sources ?? DEFAULT_RECORDING_SOURCES
)
let detectionState: E2EDetectionState = clone({
  providerActiveIds: scenario.detection?.providerActiveIds ?? [],
  micActive: scenario.detection?.micActive ?? null,
  windowSources:
    scenario.detection?.windowSources ??
    recordingSources
      .filter((source) => !source.id.startsWith('screen:'))
      .map((source) => ({ id: source.id, name: source.name }))
})
let permissionRequestState: E2EPermissionRequestState = {
  microphoneRequests: 0
}

export function getE2EPermissions(): { microphone: boolean; screen: boolean } {
  return { ...permissions }
}

export function requestE2EMicrophoneAccess(): boolean {
  permissionRequestState = {
    ...permissionRequestState,
    microphoneRequests: permissionRequestState.microphoneRequests + 1
  }

  const granted = permissionRequestResults.microphone ?? permissions.microphone
  if (granted) {
    permissions.microphone = true
  }

  return granted
}

export function getE2EPermissionRequestState(): E2EPermissionRequestState {
  return clone(permissionRequestState)
}

export function getE2EPlatform(): NodeJS.Platform {
  return platform
}

export function getE2EWhisperStatus(): WhisperSetupStatus {
  return clone(whisperStatus)
}

export function retryE2EWhisperSetup(): WhisperSetupStatus {
  const nextStatus = whisperRetryStatuses.shift() ?? scenario.whisper?.retryStatus ?? whisperStatus
  whisperStatus = clone(nextStatus)
  return getE2EWhisperStatus()
}

export function setE2EWhisperStatus(status: WhisperSetupStatus): WhisperSetupStatus {
  whisperStatus = clone(status)
  return getE2EWhisperStatus()
}

export function getE2EOllamaStatus(): OllamaSetupStatus {
  return clone(ollamaStatus)
}

export function retryE2EOllamaSetup(): OllamaSetupStatus {
  const nextStatus = ollamaRetryStatuses.shift() ?? scenario.ollama?.retryStatus ?? ollamaStatus
  ollamaStatus = clone(nextStatus)
  return getE2EOllamaStatus()
}

export function setE2EOllamaStatus(status: OllamaSetupStatus): OllamaSetupStatus {
  ollamaStatus = clone(status)
  return getE2EOllamaStatus()
}

export function getE2ECalendarAccounts(): CalendarAccount[] {
  return clone(calendarAccounts)
}

export function connectE2ECalendar(provider: CalendarProviderType): CalendarAccount {
  if (scenario.calendar?.connectSucceeds === false) {
    // redesign P5: the same texts the real providers reject with, so the renderer classifies them.
    switch (scenario.calendar.connectError) {
      case 'permission-denied':
        throw new Error(MACOS_CALENDAR_PERMISSION_MESSAGE)
      case 'not-answered':
        throw new Error(MACOS_CALENDAR_NOT_ANSWERED_MESSAGE)
      case 'outlook-starting':
        throw new Error(OUTLOOK_STARTING_MESSAGE)
      case 'outlook-not-ready':
        throw new Error(OUTLOOK_NOT_READY_MESSAGE)
    }
    throw new Error(`E2E calendar connect failed for ${provider}`)
  }

  const existing = calendarAccounts.find((account) => account.provider === provider)
  if (existing) {
    return clone(existing)
  }

  const account: CalendarAccount = {
    id: `e2e-${provider}-${calendarAccounts.length + 1}`,
    provider,
    email: `e2e-${provider}@example.com`,
    connectedAt: Date.now()
  }

  calendarAccounts = [...calendarAccounts, account]
  return clone(account)
}

export function disconnectE2ECalendar(accountId: string): void {
  calendarAccounts = calendarAccounts.filter((account) => account.id !== accountId)
}

export function getE2ECalendarChoices(accountId: string): CalendarChoiceList {
  const calendars = scenario.calendar?.calendarChoices?.[accountId]
  if (!calendars) return { status: 'unsupported' }

  const saved = calendarAccounts.find((account) => account.id === accountId)?.selectedCalendarIds
  const live = saved?.filter((id) => calendars.some((calendar) => calendar.id === id))
  const selectedIds =
    live && live.length > 0
      ? live
      : calendars.filter((calendar) => calendar.defaultSelected).map((calendar) => calendar.id)
  return { status: 'ok', calendars: clone(calendars), selectedIds }
}

export function setE2ESelectedCalendars(accountId: string, calendarIds: string[]): CalendarAccount {
  const ids = [...new Set(calendarIds.filter((id) => id.trim()))]
  if (ids.length === 0) throw new Error('Choose at least one calendar.')
  if (ids.length > MAX_SELECTED_CALENDARS) throw new Error('Too many calendars selected.')

  const existing = calendarAccounts.find((account) => account.id === accountId)
  if (!existing) throw new Error('Unknown calendar account')
  const updated: CalendarAccount = { ...existing, selectedCalendarIds: ids }
  calendarAccounts = calendarAccounts.map((account) =>
    account.id === accountId ? updated : account
  )
  return clone(updated)
}

// redesign P5
export function getE2EOpenOutlookResult(): { ok: boolean } {
  return { ok: scenario.calendar?.openOutlookOk ?? true }
}

export function getE2ECalendarStatuses(): CalendarAccountStatus[] {
  return clone(scenario.calendar?.statuses ?? [])
}

export function getE2ECalendarEvents(): CalendarEvent[] {
  return clone(calendarEvents)
}

export function getE2ERecordingSources(): RecordingSource[] {
  return clone(recordingSources)
}

export function getE2EDetectionState(): E2EDetectionState {
  return clone(detectionState)
}

export function setE2EDetectionState(nextState: Partial<E2EDetectionState>): E2EDetectionState {
  detectionState = clone({
    ...detectionState,
    ...nextState
  })
  return getE2EDetectionState()
}
