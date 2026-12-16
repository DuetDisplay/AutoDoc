import Store from 'electron-store'
import { app } from 'electron'
import {
  DEFAULT_APPEARANCE,
  normalizeAppearance,
  type AppearanceMode
} from '../../shared/appearance'
import {
  DEFAULT_MEETING_LANGUAGE,
  normalizeMeetingLanguage,
  type MeetingLanguageCode
} from '../../shared/meeting-language'
import {
  defaultUiLanguageForLocale,
  normalizeUiLanguage,
  type UiLanguageCode
} from '../../shared/ui-language'
import { baseVersion } from '../../shared/whats-new'
import { whatsNewAppVersion } from './whats-new'

const isE2E = process.env.AUTODOC_E2E === '1'
const isRealSetupTest = process.env.AUTODOC_TEST_REAL_SETUP === '1'

interface PrefsSchema {
  uiAppearanceAnnouncementInitialized?: boolean
  uiAppearanceAnnouncementPending?: boolean
  askAiBetaNoticeDismissed?: boolean
  // The newest release (x.y.z) whose "What's new" the user has been shown. Absent on a profile
  // that was already onboarded before this existed, which counts as "has not seen the latest".
  whatsNewSeenVersion?: string
  whatsNewLabelsSeen?: string[]
  // "New" pills are tracked per item id (e.g. '1.3.6-calendar-choice'): the ids the user has
  // reached, and when each was first shown (ms since epoch) for the 14-day expiry.
  whatsNewLabelsFirstShown?: Record<string, number>
  onboardingComplete: boolean
  onboardingLanguageConfirmed: boolean
  meetingLanguageAnnouncementDismissed: boolean
  onboardingStep: number
  onboardingMicSettingsOpened: boolean
  onboardingScreenSettingsOpened: boolean
  launchAtLogin: boolean
  analyticsConsent: boolean | null // null = not yet asked
  diagnosticLogUploadConsent: boolean
  videoWatermarkVisible: boolean
  meetingLanguage: MeetingLanguageCode
  appearance: AppearanceMode
  uiLanguage?: UiLanguageCode
  experimentalSpeakerDiarization: boolean
  lowSpecMacProcessingBannerDismissed: boolean
  notesEngineUpgradeEligible: boolean
  notesEngineReadyDismissed: boolean
}

function createPrefsStore(): Store<PrefsSchema> {
  const store = new Store<PrefsSchema>({
    name: 'autodoc-prefs',
    defaults: {
      onboardingComplete: false,
      onboardingLanguageConfirmed: false,
      meetingLanguageAnnouncementDismissed: false,
      onboardingStep: 12,
      onboardingMicSettingsOpened: false,
      onboardingScreenSettingsOpened: false,
      launchAtLogin: true,
      analyticsConsent: null,
      diagnosticLogUploadConsent: false,
      videoWatermarkVisible: true,
      meetingLanguage: DEFAULT_MEETING_LANGUAGE,
      appearance: DEFAULT_APPEARANCE,
      experimentalSpeakerDiarization: false,
      lowSpecMacProcessingBannerDismissed: false,
      notesEngineUpgradeEligible: false,
      notesEngineReadyDismissed: false
    }
  })
  // Retire saved Auto values once, before any window reads the preference.
  const savedAppearance = store.get('appearance')
  const appearance = normalizeAppearance(savedAppearance)
  if (savedAppearance !== appearance) store.set('appearance', appearance)
  return store
}

export function readInitialAnalyticsConsent(): boolean | null {
  return createPrefsStore().get('analyticsConsent')
}

export function readInitialDiagnosticLogUploadConsent(): boolean {
  return createPrefsStore().get('diagnosticLogUploadConsent')
}

export function readInitialAppearance(): AppearanceMode {
  return normalizeAppearance(createPrefsStore().get('appearance'))
}

function initializeUiPreferences(store: Store<PrefsSchema>): void {
  // Do not supply a store default for uiLanguage: has() must distinguish a saved English choice.
  if (!store.has('uiLanguage') && !store.get('onboardingComplete')) {
    store.set('uiLanguage', defaultUiLanguageForLocale(app.getLocale()))
  }
  if (!store.has('uiAppearanceAnnouncementInitialized')) {
    store.set('uiAppearanceAnnouncementPending', store.get('onboardingComplete'))
    store.set('uiAppearanceAnnouncementInitialized', true)
  }
  // A profile that has not finished onboarding is new: it starts at the current release, so the
  // card never greets someone who has only just installed. An onboarded profile stays unset.
  if (!store.has('whatsNewSeenVersion') && !store.get('onboardingComplete')) {
    const version = baseVersion(whatsNewAppVersion())
    if (version) store.set('whatsNewSeenVersion', version)
  }
}

export function readInitialUiLanguage(): UiLanguageCode {
  const store = createPrefsStore()
  initializeUiPreferences(store)
  return normalizeUiLanguage(store.get('uiLanguage'))
}

export class PrefsStore {
  private store: Store<PrefsSchema>
  private previousMeetingLanguage: MeetingLanguageCode | null = null

  constructor() {
    this.store = createPrefsStore()
    initializeUiPreferences(this.store)

    // Sync the current preference to the OS on startup
    this.applyLaunchAtLogin()
  }

  isOnboardingComplete(): boolean {
    return this.store.get('onboardingComplete')
  }

  setOnboardingComplete(): void {
    this.store.set('onboardingComplete', true)
    this.dismissMeetingLanguageAnnouncement()
    this.dismissUiAppearanceAnnouncement()
    const version = baseVersion(whatsNewAppVersion())
    if (version) this.setWhatsNewSeenVersion(version)
    this.store.set('onboardingStep', 0)
    this.store.set('onboardingMicSettingsOpened', false)
    this.store.set('onboardingScreenSettingsOpened', false)
    // Enable launch at login when onboarding finishes
    this.setLaunchAtLogin(true)
  }

  getOnboardingLanguageConfirmed(): boolean {
    return this.store.get('onboardingLanguageConfirmed')
  }

  confirmOnboardingLanguage(): void {
    this.store.set('onboardingLanguageConfirmed', true)
  }

  isMeetingLanguageAnnouncementPending(): boolean {
    return (
      this.isOnboardingComplete() &&
      !this.getOnboardingLanguageConfirmed() &&
      !this.store.get('meetingLanguageAnnouncementDismissed')
    )
  }

  dismissMeetingLanguageAnnouncement(): void {
    this.store.set('meetingLanguageAnnouncementDismissed', true)
  }

  isUiAppearanceAnnouncementPending(): boolean {
    return this.isOnboardingComplete() && this.store.get('uiAppearanceAnnouncementPending') === true
  }

  dismissUiAppearanceAnnouncement(): void {
    this.store.set('uiAppearanceAnnouncementPending', false)
  }

  getWhatsNewSeenVersion(): string | null {
    return baseVersion(this.store.get('whatsNewSeenVersion'))
  }

  setWhatsNewSeenVersion(version: string): void {
    this.store.set('whatsNewSeenVersion', version)
  }

  getWhatsNewLabelsSeen(): string[] {
    const seen = this.store.get('whatsNewLabelsSeen')
    return Array.isArray(seen) ? seen.filter((label) => typeof label === 'string') : []
  }

  markWhatsNewLabelSeen(itemId: string): void {
    const seen = this.getWhatsNewLabelsSeen()
    if (!seen.includes(itemId)) this.store.set('whatsNewLabelsSeen', [...seen, itemId])
  }

  getWhatsNewLabelsFirstShown(): Record<string, number> {
    const shown = this.store.get('whatsNewLabelsFirstShown')
    if (!shown || typeof shown !== 'object') return {}
    return Object.fromEntries(
      Object.entries(shown).filter(([, at]) => typeof at === 'number' && Number.isFinite(at))
    )
  }

  /** Records when an item's pill first appeared; later calls keep the original time. */
  recordWhatsNewLabelShown(itemId: string, at: number): void {
    const shown = this.getWhatsNewLabelsFirstShown()
    if (itemId in shown) return
    this.store.set('whatsNewLabelsFirstShown', { ...shown, [itemId]: at })
  }

  // Shown on the first open of Ask AI, new installs included. Test runs skip it like the others.
  isAskAiBetaNoticePending(): boolean {
    if (isE2E || isRealSetupTest) return false
    return this.store.get('askAiBetaNoticeDismissed') !== true
  }

  dismissAskAiBetaNotice(): void {
    this.store.set('askAiBetaNoticeDismissed', true)
  }

  getOnboardingStep(): number {
    return this.store.get('onboardingStep')
  }

  setOnboardingStep(step: number): void {
    this.store.set('onboardingStep', step)
  }

  getOnboardingPermissionSettingsOpened(panel: 'microphone' | 'screen'): boolean {
    if (panel === 'microphone') {
      return this.store.get('onboardingMicSettingsOpened')
    }

    return this.store.get('onboardingScreenSettingsOpened')
  }

  setOnboardingPermissionSettingsOpened(panel: 'microphone' | 'screen', opened: boolean): void {
    if (panel === 'microphone') {
      this.store.set('onboardingMicSettingsOpened', opened)
      return
    }

    this.store.set('onboardingScreenSettingsOpened', opened)
  }

  getLaunchAtLogin(): boolean {
    return this.store.get('launchAtLogin')
  }

  setLaunchAtLogin(enabled: boolean): void {
    this.store.set('launchAtLogin', enabled)
    this.applyLaunchAtLogin()
  }

  getAnalyticsConsent(): boolean | null {
    return this.store.get('analyticsConsent')
  }

  setAnalyticsConsent(enabled: boolean): void {
    this.store.set('analyticsConsent', enabled)
  }

  getDiagnosticLogUploadConsent(): boolean {
    return this.store.get('diagnosticLogUploadConsent')
  }

  setDiagnosticLogUploadConsent(enabled: boolean): void {
    this.store.set('diagnosticLogUploadConsent', enabled)
  }

  getVideoWatermarkVisible(): boolean {
    return this.store.get('videoWatermarkVisible')
  }

  setVideoWatermarkVisible(visible: boolean): void {
    this.store.set('videoWatermarkVisible', visible)
  }

  getMeetingLanguage(): MeetingLanguageCode {
    return normalizeMeetingLanguage(this.store.get('meetingLanguage'))
  }

  getAppearance(): AppearanceMode {
    return normalizeAppearance(this.store.get('appearance'))
  }

  setAppearance(appearance: unknown): void {
    this.store.set('appearance', normalizeAppearance(appearance))
  }

  getUiLanguage(): UiLanguageCode {
    return normalizeUiLanguage(this.store.get('uiLanguage'))
  }

  setUiLanguage(language: unknown): void {
    this.store.set('uiLanguage', normalizeUiLanguage(language))
  }

  setMeetingLanguage(language: unknown): void {
    const next = normalizeMeetingLanguage(language)
    const current = this.getMeetingLanguage()
    if (next !== current) {
      this.previousMeetingLanguage = current
    }
    this.store.set('meetingLanguage', next)
  }

  /** Undo a tentative pick when first-use setup locks that language. */
  restorePreviousMeetingLanguageIfCurrent(lockedLanguage: unknown): MeetingLanguageCode {
    const locked = normalizeMeetingLanguage(lockedLanguage)
    if (this.getMeetingLanguage() !== locked) {
      return this.getMeetingLanguage()
    }
    const previous = this.previousMeetingLanguage ?? DEFAULT_MEETING_LANGUAGE
    this.store.set('meetingLanguage', previous)
    return previous
  }

  getExperimentalSpeakerDiarization(): boolean {
    return false
  }

  setExperimentalSpeakerDiarization(_enabled: boolean): void {
    this.store.set('experimentalSpeakerDiarization', false)
  }

  getLowSpecMacProcessingBannerDismissed(): boolean {
    return this.store.get('lowSpecMacProcessingBannerDismissed')
  }

  setLowSpecMacProcessingBannerDismissed(dismissed: boolean): void {
    this.store.set('lowSpecMacProcessingBannerDismissed', dismissed)
  }

  getNotesEngineUpgradeEligible(): boolean {
    return this.store.get('notesEngineUpgradeEligible')
  }

  setNotesEngineUpgradeEligible(eligible: boolean): void {
    this.store.set('notesEngineUpgradeEligible', eligible)
  }

  getNotesEngineReadyDismissed(): boolean {
    return this.store.get('notesEngineReadyDismissed')
  }

  setNotesEngineReadyDismissed(dismissed: boolean): void {
    this.store.set('notesEngineReadyDismissed', dismissed)
    if (dismissed) {
      this.store.set('notesEngineUpgradeEligible', false)
    }
  }

  private applyLaunchAtLogin(): void {
    if (isE2E || isRealSetupTest) return
    app.setLoginItemSettings({ openAtLogin: this.store.get('launchAtLogin') })
  }
}
