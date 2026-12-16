import Store from 'electron-store'
import { migrateLegacyTokens, hasTokensForAccount, loadTokensForAccount } from './token-store'
import { GoogleCalendarProvider } from './calendar'
import { MicrosoftCalendarProvider } from './microsoft-calendar'
import { LocalOutlookCalendarProvider } from './local-outlook-calendar'
import { MacosCalendarProvider } from './macos-calendar'
import { MacCalendarHelperError } from './mac-calendar-helper'
import { MAX_SELECTED_CALENDARS, type CalendarProvider } from './calendar-types'
import {
  dedupeCalendarEvents,
  getCalendarAccountIdentity,
  isPlaceholderCalendarEmail,
  isSameCalendarAccount
} from './calendar-dedupe'
import type {
  CalendarAccount,
  CalendarAccountStatus,
  CalendarChoice,
  CalendarChoiceList,
  CalendarEvent,
  CalendarProviderType,
  OAuthTokens
} from '../../shared/types'
import { isTokenlessCalendarProvider } from '../../shared/calendar-providers'
import {
  PRIMARY_CALENDAR_META_KEY,
  calendarMetaKey,
  toPublicAccount,
  describeEventCalendar,
  type CalendarLabelKey,
  type CalendarMetaMap
} from '../../shared/calendar-labels'
import { logAutodocEvent, logAutodocFailure } from './autodoc-log'
import { isIncompleteRead, type RecentEventsRead } from './calendar-read-completeness'
import { SavedCalendarEventsStore } from './calendar-saved-events'
import { captureMessage } from './sentry-reporter'
import {
  CALENDAR_CONNECTION_CANCELLED_MESSAGE,
  isTransientCalendarError,
  isReconnectRequiredCalendarAuthError,
  isUnsupportedMicrosoftMailboxError,
  isCalendarTransientError,
  isGooglePrimaryCalendarMissingError,
  isOutlookNotRunningError,
  isOutlookStartingError,
  isOutlookNotReadyAge,
  OUTLOOK_NOT_READY_AFTER_SECONDS,
  isUnsupportedCalendarAccountError
} from './calendar-error-classification'

let _accountStore: Store<{ accounts: CalendarAccount[] }> | null = null
function getAccountStore(): Store<{ accounts: CalendarAccount[] }> {
  // Lazily construct so the store resolves `userData` on first use, after the
  // main process has had a chance to repath it (dev/e2e/test isolation).
  if (!_accountStore)
    _accountStore = new Store<{ accounts: CalendarAccount[] }>({
      name: 'autodoc-calendar-accounts'
    })
  return _accountStore
}

interface LastGood {
  events: CalendarEvent[]
  syncedAt: number
  /** The calendar choice the events were read under; a copy is never used under another one. */
  choiceKey: string
}

/** How often a Local Outlook account that is still starting is read again, and for how long. */
const QUICK_RETRY_INTERVAL_MS = 20_000
const QUICK_RETRY_MAX_MS = 15 * 60 * 1000

/**
 * How soon an account marked `reconnect-required` may ask its provider again whether access is
 * back. Upcoming, Ask AI and every sync call the fetch, so without it each call would start the
 * helper while access stays off.
 */
const RESUME_CHECK_INTERVAL_MS = 30_000
/** After an account resumes and is marked again at once, look again only after this long. */
const RESUME_FLIP_FLOP_BACKOFF_MS = 5 * 60 * 1000

/** A coarse age for logs; never the exact value. */
function ageBucket(seconds: number | undefined): string {
  if (seconds === undefined) return 'unknown'
  if (seconds <= OUTLOOK_NOT_READY_AFTER_SECONDS) return 'up-to-60s'
  return seconds <= 300 ? '61-300s' : 'over-300s'
}

/**
 * The error's class name, and the macOS helper's failure code (timeout, failed, not-found, ...)
 * when that is the cause. Enums only: messages and causes can carry calendar and request details.
 */
function errorName(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown'
  const cause = (error as Error & { cause?: unknown }).cause
  return cause instanceof MacCalendarHelperError
    ? `${error.name} (helper ${cause.code})`
    : error.name
}

/** Calendar titles and colours are read again after a sync once they are this old. */
export const CALENDAR_META_MAX_AGE_MS = 6 * 60 * 60 * 1000
/** After a refresh attempt (failed or not), a calendar missing from the cache does not trigger another this soon. */
const CALENDAR_META_RETRY_AFTER_MS = 10 * 60 * 1000
/** How long a sync waits for a calendar-name refresh before going on without it. */
const CALENDAR_META_WAIT_MS = 3000

function choiceKeyOf(account: CalendarAccount): string {
  const ids = account.selectedCalendarIds
  return ids && ids.length > 0 ? JSON.stringify([...ids].sort()) : 'default'
}

export class CalendarManager {
  private providers: Map<string, CalendarProvider>
  private accounts: CalendarAccount[] = []
  private syncInterval: ReturnType<typeof setInterval> | null = null
  private connecting = false
  private connectAttemptId = 0
  /** The attempt the user cancelled last; it must not save an account even if its provider finished. */
  private cancelledAttemptId = 0
  private syncing = false
  // Bumped whenever the set of connected accounts changes (initialize, connect,
  // disconnect) so in-flight fetches are shared only between callers observing
  // the same account set.
  private accountRevision = 0
  // Bumped when a sync publishes new events (the scheduled sync, the Sync button). Together with
  // the account revision it tells holders of a short-lived copy of the recent events that the
  // copy is out of date.
  private syncEpoch = 0
  private upcomingInFlight: { revision: number; promise: Promise<CalendarEvent[]> } | null = null
  private recentInFlight: {
    revision: number
    daysBack: number
    promise: Promise<RecentEventsRead>
  } | null = null

  // The last successful upcoming read of each account, for every provider. This is the only
  // cache: it is what a transient failure falls back to, and (for providers that persist) what a
  // restart restores from disk.
  private lastGood = new Map<string, LastGood>()
  // When a calendar-metadata refresh last ran for an account (in memory), and the ones running now.
  private calendarMetaAttemptAt = new Map<string, number>()
  private calendarMetaRefreshing = new Map<string, Promise<void>>()
  // Calendars an event came from that the last refresh did not list: no new look until the next one.
  private calendarMetaUnlisted = new Map<string, Set<string>>()
  private calendarMetaListener: (() => void) | null = null
  // Accounts whose notice is showing. In memory only and never `syncIssue`, so the account keeps
  // syncing.
  private statuses = new Map<string, CalendarAccountStatus>()
  /**
   * What one upcoming read found, held per read (not per account) so a stale read that finishes
   * late can never mark a newer choice as gone. `savedChoiceGone`: none of the saved calendars
   * exists any more (macOS Calendar).
   */
  private readOutcomes = new WeakMap<Promise<CalendarEvent[]>, { savedChoiceGone: boolean }>()
  private statusListener: ((statuses: CalendarAccountStatus[]) => void) | null = null
  private accountsListener: ((accounts: CalendarAccount[]) => void) | null = null
  // Accounts saved by this app on another platform (a copied store). They are neither shown nor
  // synced here, and stay in the store untouched.
  private hiddenAccounts: CalendarAccount[] = []
  // The one check for resumable accounts that is running, shared by every caller; and, per
  // account, the earliest time its provider may be asked again.
  private resumeInFlight: Promise<boolean> | null = null
  private resumeNotBefore = new Map<string, number>()
  // One deferred check per account that an automatic call found throttled.
  private resumeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private lastResumedAt = new Map<string, number>()
  // Accounts whose current sync issue was already reported, until they read events again.
  private reportedSyncIssues = new Map<string, string>()
  private lastEmittedStatuses = '[]'
  // Accounts being disconnected or replaced: a fetch that finishes meanwhile must not store
  // anything for them.
  private leavingAccountIds = new Set<string>()
  private savedEvents: SavedCalendarEventsStore
  // Local Outlook accounts whose last read was a "starting" error: when AutoDoc first saw it (used
  // when the script could not tell the Outlook window's age), and the quick re-read chain.
  private startingFirstSeen = new Map<string, number>()
  private quickRetries = new Map<string, { timer: ReturnType<typeof setTimeout> | null }>()
  // One provider read per account at a time, shared by full syncs and quick retries.
  private accountReads = new Map<
    string,
    { choiceKey: string; revision: number; promise: Promise<CalendarEvent[]> }
  >()
  private syncCallback: ((events: CalendarEvent[]) => void) | null = null

  constructor(options: { savedEvents?: SavedCalendarEventsStore } = {}) {
    this.savedEvents = options.savedEvents ?? new SavedCalendarEventsStore()
    this.providers = new Map<string, CalendarProvider>([
      ['google', new GoogleCalendarProvider()],
      ['microsoft', new MicrosoftCalendarProvider()],
      ['local-outlook', new LocalOutlookCalendarProvider()],
      // Registered on every platform so connect() finds it; connect() itself refuses it off macOS.
      ['macos-calendar', new MacosCalendarProvider()]
    ])
  }

  /** Per-account notices for Upcoming: events shown from an earlier read, or a missing calendar. */
  getAccountStatuses(): CalendarAccountStatus[] {
    return this.accounts.flatMap((account) => {
      const status = account.syncIssue == null ? this.statuses.get(account.id) : undefined
      return status ? [{ ...status }] : []
    })
  }

  /**
   * Called with the full list whenever it changes. Only changes made under the current account
   * set and calendar choice are reported, so a stale fetch never publishes a notice.
   */
  onStatusChanged(listener: (statuses: CalendarAccountStatus[]) => void): void {
    this.statusListener = listener
  }

  /**
   * Called with the full account list when a change not made by the user's own click happens: an
   * account marked as needing a reconnect, or resuming by itself. Settings only reads the
   * accounts when it opens, so it listens for this to keep the notice current.
   */
  onAccountsChanged(listener: (accounts: CalendarAccount[]) => void): void {
    this.accountsListener = listener
  }

  private emitStatusesIfChanged(): void {
    const statuses = this.getAccountStatuses()
    const serialized = JSON.stringify(statuses)
    if (serialized === this.lastEmittedStatuses) return
    this.lastEmittedStatuses = serialized
    this.statusListener?.(statuses)
  }

  private isLive(accountId: string): boolean {
    return !this.leavingAccountIds.has(accountId) && this.accounts.some((a) => a.id === accountId)
  }

  /** Forgets what an account last read: its copy, its notice, and (when saved) the file. */
  private async clearAccountData(
    accountId: string,
    provider: CalendarProvider | undefined,
    alwaysDeleteFile = false
  ): Promise<void> {
    const hadCopy = this.lastGood.delete(accountId)
    this.statuses.delete(accountId)
    // An account that left (disconnected, replaced, duplicate) keeps no starting streak or retry.
    if (alwaysDeleteFile) {
      this.clearStarting(accountId)
      this.resumeNotBefore.delete(accountId)
      this.clearDeferredCheck(accountId)
      this.lastResumedAt.delete(accountId)
      this.reportedSyncIssues.delete(accountId)
    }
    if (provider?.persistsLastGood && (hadCopy || alwaysDeleteFile)) {
      // Only an account that left stays removed; one that keeps syncing saves again.
      await this.savedEvents.remove(accountId, { permanent: alwaysDeleteFile })
    }
  }

  getAccounts(): CalendarAccount[] {
    // The calendar-metadata cache is for labelling events in main; the renderer never needs it.
    return this.accounts.map((account) => toPublicAccount(account))
  }

  /** Called when the cached calendar names or colours of an account changed. */
  onCalendarMetaChanged(listener: (() => void) | null): void {
    this.calendarMetaListener = listener
  }

  /**
   * Which calendar an event comes from, for a meeting row: title (cached), else account email,
   * else the provider's name; colour from the calendar, else one per account. Pure lookup.
   */
  describeEventCalendar(
    event: Pick<CalendarEvent, 'accountId' | 'provider' | 'calendarId'>,
    t?: (key: CalendarLabelKey) => string
  ): ReturnType<typeof describeEventCalendar> {
    const account = this.accounts.find((a) => a.id === event.accountId)
    const calendarId = calendarMetaKey(event, account?.email)
    return describeEventCalendar(
      { ...event, calendarId: calendarId === PRIMARY_CALENDAR_META_KEY ? null : calendarId },
      account?.calendarMeta?.calendars,
      this.accounts,
      t
    )
  }

  /**
   * Keeps the account's calendar titles and colours. Only a changed list is written to disk (and
   * announced); an unchanged one just moves its read time in memory. Not a choice change: no
   * revision bump.
   */
  private saveCalendarMeta(accountId: string, calendars: CalendarChoice[]): void {
    const map: CalendarMetaMap = {}
    for (const calendar of calendars) {
      map[calendar.id] = { title: calendar.title, color: calendar.color }
    }
    const existing = this.accounts.find((a) => a.id === accountId)
    if (!existing) return
    const changed = JSON.stringify(existing.calendarMeta?.calendars) !== JSON.stringify(map)
    this.accounts = this.accounts.map((a) =>
      a.id === accountId ? { ...a, calendarMeta: { fetchedAt: Date.now(), calendars: map } } : a
    )
    if (changed) {
      this.saveAccounts()
      this.calendarMetaListener?.()
    }
  }

  /**
   * After a successful read, for providers that can list calendars: reads the calendar list again
   * when the cache is missing, older than six hours, or lacks a calendar an event came from. At
   * most one per account per sync, never more than one at a time, and failures are ignored.
   */
  private async refreshCalendarMetaIfNeeded(
    account: CalendarAccount,
    events: CalendarEvent[]
  ): Promise<void> {
    const provider = this.providers.get(account.provider)
    // Nothing to label without events (and a read that found none because the choice is gone
    // must not look at calendars at all).
    if (!provider?.listCalendars || events.length === 0) return
    const running = this.calendarMetaRefreshing.get(account.id)
    if (running) return running
    const current = this.accounts.find((a) => a.id === account.id) ?? account
    const meta = current.calendarMeta
    const now = Date.now()
    const stale = !meta || now - meta.fetchedAt > CALENDAR_META_MAX_AGE_MS
    const missing =
      !stale &&
      events.some((event) => {
        const key = calendarMetaKey(event, current.email)
        return !(key in meta.calendars) && !this.calendarMetaUnlisted.get(account.id)?.has(key)
      })
    if (!stale && !missing) return
    const lastAttempt = this.calendarMetaAttemptAt.get(account.id)
    if (lastAttempt !== undefined && now - lastAttempt < CALENDAR_META_RETRY_AFTER_MS) return
    this.calendarMetaAttemptAt.set(account.id, now)
    const refresh = (async () => {
      try {
        const result = await provider.listCalendars!(account.id)
        if (result.status === 'ok' && this.isLive(account.id)) {
          this.saveCalendarMeta(account.id, result.calendars)
          // Calendars the list does not have (hidden ones): do not look again for them until the
          // next scheduled refresh.
          const listed = this.accounts.find((a) => a.id === account.id)?.calendarMeta?.calendars
          this.calendarMetaUnlisted.set(
            account.id,
            new Set(
              events
                .map((event) => calendarMetaKey(event, current.email))
                .filter((key) => !listed || !(key in listed))
            )
          )
        }
      } catch (error) {
        logAutodocEvent({
          area: 'calendar',
          level: 'warn',
          message: 'Calendar names could not be refreshed',
          context: { provider: account.provider, reason: errorName(error) }
        })
      }
    })().finally(() => this.calendarMetaRefreshing.delete(account.id))
    this.calendarMetaRefreshing.set(account.id, refresh)
    return refresh
  }

  isConnected(): boolean {
    return this.accounts.length > 0
  }

  async initialize(): Promise<CalendarAccount[]> {
    // Step 1: Load saved accounts
    const stored = getAccountStore().get('accounts', []) as CalendarAccount[]
    // macOS Calendar accounts only work on a Mac. Leave them in the store and out of everything else.
    this.hiddenAccounts = stored.filter(
      (account) => account.provider === 'macos-calendar' && process.platform !== 'darwin'
    )
    const saved = stored.filter((account) => !this.hiddenAccounts.includes(account))
    for (const account of saved) {
      if (account.provider === 'local-outlook') {
        ;(this.providers.get('local-outlook') as LocalOutlookCalendarProvider).restoreAccount(
          account.id,
          account.email
        )
      }
    }

    // Step 2: Migrate legacy gcal_tokens if present (and no saved accounts yet)
    const migratedAccountId = migrateLegacyTokens()
    if (migratedAccountId) {
      const googleProvider = this.providers.get('google') as GoogleCalendarProvider

      // Fetch email for the migrated account (best effort)
      let email = ''
      try {
        email = (await googleProvider.fetchAccountEmail(migratedAccountId)) ?? ''
      } catch {
        // Token might be expired — email will show as unknown, user can reconnect
      }

      const migratedAccount: CalendarAccount = {
        id: migratedAccountId,
        provider: 'google',
        email,
        connectedAt: Date.now()
      }

      saved.push(migratedAccount)
      console.log('Migrated a legacy Google Calendar account')
    }

    // Step 3: Validate each has tokens, remove orphans, and collapse duplicate accounts.
    // Local Outlook and macOS Calendar accounts have no OAuth tokens — their persisted record IS
    // the connection state, so requiring a token entry would drop them on every restart.
    const validAccounts = saved.filter(
      (account) => isTokenlessCalendarProvider(account.provider) || hasTokensForAccount(account.id)
    )
    const hydratedAccounts = await this.refreshUnknownAccountEmails(validAccounts)
    this.accounts = await this.removeDuplicateAccounts(hydratedAccounts)
    this.accountRevision++

    // Step 4: Restore the saved events of providers that can only be read while another app is
    // open. They are used only if the first live read fails, so nothing is published from here.
    await this.restoreSavedEvents()

    if (migratedAccountId || JSON.stringify(saved) !== JSON.stringify(this.accounts)) {
      this.saveAccounts()
    }

    return this.getAccounts()
  }

  private async restoreSavedEvents(): Promise<void> {
    const keep = new Set<string>()
    for (const account of this.accounts) {
      if (!this.providers.get(account.provider)?.persistsLastGood) continue
      // An account that no longer syncs (its issue is saved) has no use for a copy.
      if (account.syncIssue != null) continue
      keep.add(account.id)
      const saved = await this.savedEvents.load(account.id)
      if (!saved) continue
      const now = Date.now()
      this.lastGood.set(account.id, {
        events: saved.events.filter((event) => event.endTime > now),
        syncedAt: saved.syncedAt,
        // Only providers without a calendar choice save a copy, so the choice cannot have changed
        // while the app was closed: stamp the current one instead of storing it in the file.
        choiceKey: choiceKeyOf(account)
      })
    }
    await this.savedEvents.sweep(keep)
  }

  async connect(providerType: CalendarProviderType): Promise<CalendarAccount> {
    if (providerType === 'local-outlook' && process.platform !== 'win32') {
      throw new Error('The local Outlook calendar is only available on Windows.')
    }
    if (providerType === 'macos-calendar' && process.platform !== 'darwin') {
      throw new Error('macOS Calendar (local) is only available on a Mac.')
    }
    // Supersede any in-flight attempt instead of rejecting. A previous attempt can
    // be left dangling when the user abandons the OAuth tab, and rejecting here
    // would wedge every later connection until it times out or the app restarts.
    if (this.connecting) {
      await this.cancelConnect()
    }

    this.connecting = true
    const attemptId = ++this.connectAttemptId
    const replacing: string[] = []
    try {
      const provider = this.providers.get(providerType)
      if (!provider) throw new Error(`Unknown provider: ${providerType}`)

      const account = await provider.connect()
      const accountTokens = this.getAccountTokens(account.id)
      const isReplaced = (existing: CalendarAccount): boolean =>
        isSameCalendarAccount(existing, account, this.getAccountTokens(existing.id), accountTokens)
      // A cancel that landed after the provider finished (tokens already stored) must not save
      // the account. This is the last point where cancelling is safe: nothing below awaits before
      // the replace starts, and once an old account is disconnected the replace is committed
      // (a cancel then would leave neither the old account nor the new one).
      // A cancel covers every attempt up to the current one, including superseded ones.
      if (attemptId <= this.cancelledAttemptId) {
        // Drop what the provider stored for the new account, unless that id is a saved account.
        if (!this.accounts.some((existing) => existing.id === account.id)) {
          await provider.disconnect(account.id).catch((err) => {
            console.error('Failed to clean up a cancelled calendar connection:', err)
          })
        }
        throw new Error(CALENDAR_CONNECTION_CANCELLED_MESSAGE)
      }
      for (const existing of this.accounts.filter(isReplaced)) {
        const existingProvider = this.providers.get(existing.provider)
        this.leavingAccountIds.add(existing.id)
        replacing.push(existing.id)
        await existingProvider?.disconnect(existing.id)
        await this.clearAccountData(existing.id, existingProvider, true)
      }

      // Read the replaced accounts after the awaits above: a choice saved while the old
      // account was disconnecting must still be carried over.
      const replacedAccounts = this.accounts.filter(isReplaced)
      this.accounts = this.accounts.filter((existing) => !isReplaced(existing))
      // Reconnecting creates a new account ID. Keep the calendars the user chose, or
      // reconnecting (for example to grant a new scope) would quietly reset the choice.
      // Saved IDs that no longer exist are harmless: fetches skip them and listCalendars
      // repairs the case where none are left.
      const carried = replacedAccounts.find(
        (a) => a.selectedCalendarIds?.length
      )?.selectedCalendarIds
      const saved: CalendarAccount = carried
        ? { ...account, selectedCalendarIds: [...carried] }
        : account
      this.accounts.push(saved)
      this.saveAccounts()
      // New account set: post-connect callers must not share the pre-connect fetch.
      this.accountRevision++
      this.emitStatusesIfChanged()
      return toPublicAccount(saved)
    } finally {
      for (const id of replacing) this.leavingAccountIds.delete(id)
      if (this.connectAttemptId === attemptId) {
        this.connecting = false
      }
    }
  }

  /**
   * Lists the calendars an account can read, with the ones currently read ticked.
   * When every saved calendar has disappeared, the fallback is saved too, so the
   * picker and the fetch agree instead of the picker showing defaults while the
   * fetch reads nothing.
   */
  async listCalendars(accountId: string): Promise<CalendarChoiceList> {
    const account = this.accounts.find((a) => a.id === accountId)
    if (!account) throw new Error('Unknown calendar account')
    const provider = this.providers.get(account.provider)
    if (!provider?.listCalendars) return { status: 'unsupported' }

    const result = await provider.listCalendars(accountId)
    if (result.status !== 'ok') return result
    if (this.isLive(accountId)) this.saveCalendarMeta(accountId, result.calendars)

    const known = new Set(result.calendars.map((c) => c.id))
    const defaults = result.calendars.filter((c) => c.defaultSelected).map((c) => c.id)
    // Read the account again: the await above may have let the choice change.
    const current = this.accounts.find((a) => a.id === accountId)
    if (!current) throw new Error('Unknown calendar account')
    const saved = current.selectedCalendarIds
    const live = saved?.filter((id) => known.has(id))
    if (saved && saved.length > 0 && live && live.length === 0) {
      // Nothing is saved or read: swapping in the defaults could bring back calendars the user
      // left out on purpose. The picker is told, and the user chooses again.
      if (provider.keepsMissingChoice) {
        return { ...result, selectedIds: [], savedChoiceGone: true }
      }
      const fallback = defaults.slice(0, MAX_SELECTED_CALENDARS)
      this.updateAccount(accountId, {
        // Google's default is "unset" (primary only); never save an empty choice.
        selectedCalendarIds:
          current.provider === 'google' || fallback.length === 0 ? undefined : fallback
      })
      return { ...result, selectedIds: fallback }
    }
    return { ...result, selectedIds: live && live.length > 0 ? live : defaults }
  }

  /** Saves which calendars to read. Throws for an empty or oversized choice. */
  async setSelectedCalendars(accountId: string, calendarIds: string[]): Promise<CalendarAccount> {
    const ids = [...new Set(calendarIds.filter((id) => typeof id === 'string' && id.trim()))]
    if (ids.length === 0) throw new Error('Choose at least one calendar.')
    if (ids.length > MAX_SELECTED_CALENDARS) throw new Error('Too many calendars selected.')
    // Providers without a calendar list ignore the option, so a saved choice would only mislead.
    const account = this.accounts.find((a) => a.id === accountId)
    if (!account) throw new Error('Unknown calendar account')
    if (!this.providers.get(account.provider)?.listCalendars) {
      throw new Error('This account does not support choosing calendars.')
    }
    return toPublicAccount(this.updateAccount(accountId, { selectedCalendarIds: ids }))
  }

  /** Changes whenever the account set or a saved calendar choice changes. */
  getAccountRevision(): number {
    return this.accountRevision
  }

  /**
   * Changes when the account set or a saved calendar choice changes (the account revision), and
   * when a sync publishes events or the Sync button finishes a read. A cached read of the recent
   * events is valid only while this stays the same. An account being marked as needing a
   * reconnect does not change it; that read is simply out of date until the cache expires.
   */
  getRecentEventsStamp(): string {
    return `${this.accountRevision}:${this.syncEpoch}`
  }

  async cancelConnect(): Promise<void> {
    if (this.connecting) this.cancelledAttemptId = this.connectAttemptId
    await Promise.all(Array.from(this.providers.values(), (provider) => provider.cancelConnect?.()))
  }

  async disconnect(accountId: string): Promise<void> {
    const account = this.accounts.find((a) => a.id === accountId)
    if (!account) return

    // From here on a fetch that finishes first must not store anything for this account.
    this.leavingAccountIds.add(accountId)
    try {
      const provider = this.providers.get(account.provider)
      if (provider) {
        await provider.disconnect(accountId)
      }
      await this.clearAccountData(accountId, provider, true)

      this.accounts = this.accounts.filter((a) => a.id !== accountId)
      this.saveAccounts()
      this.accountRevision++
    } finally {
      this.leavingAccountIds.delete(accountId)
    }
    this.emitStatusesIfChanged()
  }

  /**
   * `userInitiated` is for a read the user asked for (the Sync button): it checks once whether
   * access is back even inside the throttle window or the back-off, so a user who just allowed
   * access is not made to wait.
   */
  async fetchAllUpcomingEvents(
    options: { userInitiated?: boolean } = {}
  ): Promise<CalendarEvent[]> {
    // An account whose permission was turned back on rejoins before anything is read, so no
    // caller leaves it out. Awaited only when there is such an account: the usual path must start
    // its provider reads in the same turn.
    const check = this.checkResumableAccounts(options.userInitiated === true)
    // Only the caller that started the check publishes; the others wait for it and read.
    if (check && (await check.promise) && check.started) this.publishAfterResume()
    const events = await this.fetchAllUpcomingEventsShared()
    // The Sync button asked for fresh data: copies of the recent events must not outlive it.
    if (options.userInitiated === true) this.syncEpoch++
    return events
  }

  private fetchAllUpcomingEventsShared(): Promise<CalendarEvent[]> {
    // Coalesce concurrent callers onto the in-flight fetch. Every navigation to
    // Upcoming fires calendar:get-events (twice under StrictMode), while manual
    // syncs, post-connect fetches, and the scheduled sync all add more calls.
    // Without sharing, each spawns its own provider fetch — a fresh PowerShell
    // COM read for local Outlook. Sharing is keyed by the account revision so a
    // connect/disconnect mid-flight never serves a caller the old account set's
    // result, and the finally check is by promise identity so a stale fetch can
    // never clear a replacement's slot. A caller arriving after a fetch
    // completed still triggers a fresh fetch, so manual syncs stay up to date.
    const revision = this.accountRevision
    if (this.upcomingInFlight?.revision === revision) return this.upcomingInFlight.promise
    const promise = this.fetchAllUpcomingEventsUncached().finally(() => {
      if (this.upcomingInFlight?.promise === promise) this.upcomingInFlight = null
    })
    this.upcomingInFlight = { revision, promise }
    return promise
  }

  private async fetchAllUpcomingEventsUncached(): Promise<CalendarEvent[]> {
    const revision = this.accountRevision
    // An account that no longer syncs must not keep showing an old copy or notice.
    this.clearUnsyncableAccountData()
    const syncableAccounts = this.accounts.filter((account) => account.syncIssue == null)
    if (syncableAccounts.length === 0) {
      this.emitStatusesIfChanged()
      return []
    }
    const startedChoices = syncableAccounts.map(choiceKeyOf)

    const reads = syncableAccounts.map((account) => this.readAccountUpcoming(account))
    const results = await Promise.allSettled(reads)

    // Stored copies and notices are only written while the accounts and calendar choices are
    // the ones this fetch started with; a stale fetch still returns its events to its callers.
    const mayStore = (index: number): boolean => {
      const account = syncableAccounts[index]
      const current = this.accounts.find((a) => a.id === account.id)
      return (
        this.accountRevision === revision &&
        this.isLive(account.id) &&
        current !== undefined &&
        choiceKeyOf(current) === startedChoices[index]
      )
    }

    const events: CalendarEvent[] = []
    for (let i = 0; i < results.length; i++) {
      const result = results[i]
      const account = syncableAccounts[i]
      const provider = this.providers.get(account.provider)
      const reason = result.status === 'fulfilled' ? undefined : result.reason
      // Anything but a starting error ends a "starting" streak (and its quick re-reads).
      if (!isOutlookStartingError(reason) && mayStore(i)) this.clearStarting(account.id)
      if (result.status === 'fulfilled') {
        events.push(...result.value)
        if (mayStore(i)) {
          this.storeGoodRead(account, provider, result.value)
          // Names are a nicety: a slow calendar list never holds the sync up for long.
          let capTimer: ReturnType<typeof setTimeout> | undefined
          await Promise.race([
            this.refreshCalendarMetaIfNeeded(account, result.value),
            new Promise<void>((resolve) => {
              capTimer = setTimeout(resolve, CALENDAR_META_WAIT_MS)
            })
          ]).finally(() => clearTimeout(capTimer))
          // Read nothing because every chosen calendar is gone: say so (no saved copy to show),
          // and never switch to other calendars. A later read that finds one clears it again.
          if (this.readOutcomes.get(reads[i])?.savedChoiceGone) {
            this.statuses.set(account.id, {
              accountId: account.id,
              provider: account.provider,
              reason: 'calendars-changed',
              usingSavedCopy: false,
              syncedAt: null
            })
          }
        }
        continue
      }

      // Checked first, before the transient and generic branches: it is expected, repeats every
      // sync, and must not be reported as a failure each time.
      if (isGooglePrimaryCalendarMissingError(reason)) {
        events.push(...reason.events)
        if (mayStore(i)) {
          const changed = this.statuses.get(account.id)?.reason !== 'primary-missing'
          this.storeGoodRead(account, provider, reason.events)
          this.statuses.set(account.id, {
            accountId: account.id,
            provider: account.provider,
            reason: 'primary-missing',
            usingSavedCopy: false,
            syncedAt: null
          })
          if (changed) {
            logAutodocEvent({
              area: 'calendar',
              level: 'warn',
              message: 'Google primary calendar is missing',
              context: { provider: account.provider, accountIndex: i }
            })
          }
        }
        continue
      }
      if (isUnsupportedCalendarAccountError(reason) || isUnsupportedMicrosoftMailboxError(reason)) {
        await this.markAccountSyncIssue(account.id, 'unsupported-mailbox', account.provider)
        await this.clearAccountData(account.id, provider)
        console.warn(`Disabled calendar sync for an unsupported ${account.provider} account`)
        continue
      }
      if (isReconnectRequiredCalendarAuthError(reason)) {
        await this.markAccountSyncIssue(account.id, 'reconnect-required', account.provider)
        await this.clearAccountData(account.id, provider)
        console.warn(`Calendar reconnect required for a ${account.provider} account`)
        continue
      }
      if (isCalendarTransientError(reason) || isTransientCalendarError(reason)) {
        // Name only: the message can carry request details.
        console.warn(
          `Transient calendar fetch failure (${account.provider}, account ${i}):`,
          errorName(reason)
        )
        const record = mayStore(i)
        const notReady =
          record && isOutlookStartingError(reason) && this.noteStarting(account, reason)
        events.push(...this.useLastGood(account, startedChoices[i], reason, record, notReady))
        if (record && isOutlookStartingError(reason)) this.scheduleQuickRetry(account.id)
        continue
      }
      // Anything else: events are dropped for this cycle as before, and an older copy must not
      // come back later.
      if (mayStore(i)) await this.clearAccountData(account.id, provider)
      console.error(`Failed to fetch events for a ${account.provider} account:`, errorName(reason))
      logAutodocFailure({
        area: 'calendar',
        message: 'Failed to fetch upcoming calendar events for account',
        error: reason,
        context: {
          provider: account.provider,
          accountIndex: i
        }
      })
    }

    if (this.accountRevision === revision) this.emitStatusesIfChanged()
    return dedupeCalendarEvents(events)
  }

  /** Remembers a successful read, and saves it when the provider's accounts need that. */
  private storeGoodRead(
    account: CalendarAccount,
    provider: CalendarProvider | undefined,
    events: CalendarEvent[]
  ): void {
    const syncedAt = Date.now()
    this.lastGood.set(account.id, { events, syncedAt, choiceKey: choiceKeyOf(account) })
    this.statuses.delete(account.id)
    this.reportedSyncIssues.delete(account.id)
    this.lastResumedAt.delete(account.id)
    // Healthy again: an old back-off must not delay the next real recovery.
    this.resumeNotBefore.delete(account.id)
    this.clearDeferredCheck(account.id)
    // Not awaited: a slow disk must not hold up the sync. Never rejects.
    if (provider?.persistsLastGood) void this.savedEvents.save(account.id, events, syncedAt)
  }

  /**
   * After a temporary failure: the account's last good events that have not ended, and a notice
   * that they are out of date. The notice is only recorded when `record` is set.
   */
  private useLastGood(
    account: CalendarAccount,
    choiceKey: string,
    reason: unknown,
    record: boolean,
    startingNotReady = false
  ): CalendarEvent[] {
    const entry = this.lastGood.get(account.id)
    const usable = entry && entry.choiceKey === choiceKey ? entry : null
    // An Outlook that is only just starting is neither "closed" nor "not ready": the notice stays
    // as it was (none, or an older one) and the last good events keep showing.
    if (record && (startingNotReady || !isOutlookStartingError(reason))) {
      this.statuses.set(account.id, {
        accountId: account.id,
        provider: account.provider,
        reason: startingNotReady
          ? 'outlook-not-ready'
          : isOutlookNotRunningError(reason)
            ? 'outlook-closed'
            : 'sync-failed',
        usingSavedCopy: usable !== null,
        syncedAt: usable?.syncedAt ?? null
      })
    }
    const now = Date.now()
    return usable ? usable.events.filter((event) => event.endTime > now) : []
  }

  /**
   * One provider read per account at a time: a quick retry and a full sync that overlap share it,
   * so PowerShell is never started twice for the same account. Shared only under the same account
   * revision and calendar choice, like the fetch-level sharing.
   */
  private readAccountUpcoming(account: CalendarAccount): Promise<CalendarEvent[]> {
    const choiceKey = choiceKeyOf(account)
    const existing = this.accountReads.get(account.id)
    const revision = this.accountRevision
    if (existing && existing.choiceKey === choiceKey && existing.revision === revision) {
      return existing.promise
    }
    const provider = this.providers.get(account.provider)
    if (!provider) return Promise.resolve([])
    const outcome = { savedChoiceGone: false }
    const promise: Promise<CalendarEvent[]> = provider
      .fetchUpcomingEvents(account.id, {
        calendarIds: account.selectedCalendarIds,
        // Only providers that keep a vanished choice (rather than falling back) report it.
        ...(provider.keepsMissingChoice
          ? { onSavedChoiceGone: () => (outcome.savedChoiceGone = true) }
          : {})
      })
      .finally(() => {
        if (this.accountReads.get(account.id)?.promise === promise) {
          this.accountReads.delete(account.id)
        }
      })
    this.readOutcomes.set(promise, outcome)
    this.accountReads.set(account.id, { choiceKey, revision, promise })
    return promise
  }

  /**
   * Notes a starting error for an account and says whether Outlook is "not ready": its window has
   * existed for over a minute (or, when that age is unknown, AutoDoc has seen the error that long).
   * Logs the reason and an age bucket only when the notice changes.
   */
  private noteStarting(
    account: CalendarAccount,
    error: { outlookRunningSeconds?: number }
  ): boolean {
    const now = Date.now()
    if (!this.startingFirstSeen.has(account.id)) this.startingFirstSeen.set(account.id, now)
    // Without an age (an elevated Outlook denies StartTime) this is a guess from first-seen;
    // clicking into an elevated Outlook will not help AutoDoc, which cannot attach to it at all.
    const seconds = error.outlookRunningSeconds
    const notReady =
      seconds !== undefined
        ? isOutlookNotReadyAge(seconds)
        : now - (this.startingFirstSeen.get(account.id) ?? now) >
          OUTLOOK_NOT_READY_AFTER_SECONDS * 1000
    if (notReady && this.statuses.get(account.id)?.reason !== 'outlook-not-ready') {
      logAutodocEvent({
        area: 'calendar',
        level: 'warn',
        message: 'Local Outlook is open but not ready',
        context: { reason: 'outlook-not-ready', ageBucket: ageBucket(seconds) }
      })
    }
    return notReady
  }

  /** Forgets the starting streak of an account and stops its quick re-reads. */
  private clearStarting(accountId: string): void {
    this.startingFirstSeen.delete(accountId)
    const retry = this.quickRetries.get(accountId)
    if (retry?.timer) clearTimeout(retry.timer)
    this.quickRetries.delete(accountId)
  }

  /**
   * While a Local Outlook account keeps answering "starting", reads just that account about every
   * 20 seconds, so it updates soon after the user clicks into Outlook. One chain per account; the
   * next wait begins only when a read has finished, so reads never overlap. Stops on any other
   * result, on disconnect, and after 15 minutes (the normal cycle goes on).
   */
  private scheduleQuickRetry(accountId: string): void {
    if (this.quickRetries.has(accountId)) return
    const firstSeen = this.startingFirstSeen.get(accountId)
    if (firstSeen === undefined || Date.now() - firstSeen >= QUICK_RETRY_MAX_MS) return
    const chain: { timer: ReturnType<typeof setTimeout> | null } = { timer: null }
    this.quickRetries.set(accountId, chain)
    const arm = (): void => {
      chain.timer = setTimeout(() => void tick(), QUICK_RETRY_INTERVAL_MS)
      // Never keeps the app from quitting.
      chain.timer.unref?.()
    }
    const stop = (): void => {
      if (this.quickRetries.get(accountId) === chain) this.quickRetries.delete(accountId)
    }
    const tick = async (): Promise<void> => {
      chain.timer = null
      const account = this.accounts.find((a) => a.id === accountId)
      const first = this.startingFirstSeen.get(accountId)
      if (
        this.quickRetries.get(accountId) !== chain ||
        !account ||
        account.syncIssue != null ||
        !this.isLive(accountId) ||
        first === undefined ||
        Date.now() - first >= QUICK_RETRY_MAX_MS
      ) {
        stop()
        return
      }
      const revision = this.accountRevision
      const choiceKey = choiceKeyOf(account)
      let failure: unknown
      let failed = false
      try {
        await this.readAccountUpcoming(account)
      } catch (err) {
        failed = true
        failure = err
      }
      const current = this.accounts.find((a) => a.id === accountId)
      if (
        this.quickRetries.get(accountId) !== chain ||
        this.accountRevision !== revision ||
        !this.isLive(accountId) ||
        !current ||
        choiceKeyOf(current) !== choiceKey
      ) {
        // The change that got in the way refreshes (and re-arms) by itself.
        stop()
        return
      }
      if (failed && isOutlookStartingError(failure)) {
        const notReady = this.noteStarting(current, failure)
        this.useLastGood(current, choiceKey, failure, true, notReady)
        this.emitStatusesIfChanged()
        arm()
        return
      }
      // Success or another outcome: a fresh sync stores it, updates the notice and publishes.
      // It goes through the callback `startSync` was given, the same path as the normal cycle;
      // the app starts sync whenever an account exists, so the callback is set by now.
      stop()
      const olderSync = this.upcomingInFlight?.promise
      void (async () => {
        // A sync that began before this read may have read Outlook while it was still failing:
        // wait it out so the update comes from a sync that started after the read.
        if (olderSync) await olderSync.catch(() => undefined)
        return this.fetchUpcomingForSync()
      })()
        .then((events) => {
          if (events) this.syncCallback?.(events)
        })
        .catch((err) => {
          console.error('Calendar quick retry failed:', errorName(err))
        })
    }
    arm()
  }

  /** Accounts marked `reconnect-required` whose provider can tell when access works again. */
  private resumableAccounts(): CalendarAccount[] {
    return this.accounts.filter(
      (account) =>
        account.syncIssue === 'reconnect-required' &&
        this.providers.get(account.provider)?.canResumeWithoutReconnect !== undefined
    )
  }

  /**
   * Starts a check of the resumable accounts that are due, or joins the one running, or returns
   * null when there is nothing to wait for (so the usual path starts its reads in the same turn).
   * Callers share one check, and an account is asked about at most once per interval, so many
   * callers never start many helper processes. A forced check (the user pressed Sync) ignores
   * the interval and the back-off but keeps them for the calls that follow. An automatic call
   * that finds an account throttled schedules one check for when the wait ends.
   */
  private checkResumableAccounts(
    force = false
  ): { promise: Promise<boolean>; started: boolean } | null {
    if (this.resumeInFlight) return { promise: this.resumeInFlight, started: false }
    const now = Date.now()
    const resumable = this.resumableAccounts()
    const due = force
      ? resumable
      : resumable.filter((account) => now >= (this.resumeNotBefore.get(account.id) ?? 0))
    if (!force) {
      for (const account of resumable) {
        if (!due.includes(account)) this.scheduleDeferredCheck(account.id)
      }
    }
    if (due.length === 0) return null
    for (const account of due) {
      // Never earlier than a back-off that is already running.
      const until = Math.max(
        this.resumeNotBefore.get(account.id) ?? 0,
        now + RESUME_CHECK_INTERVAL_MS
      )
      this.resumeNotBefore.set(account.id, until)
    }
    const promise: Promise<boolean> = this.resumeRecoveredAccounts(due).finally(() => {
      if (this.resumeInFlight === promise) this.resumeInFlight = null
    })
    this.resumeInFlight = promise
    return { promise, started: true }
  }

  /** One check, when a throttled account may be asked again. Never keeps the app from quitting. */
  private scheduleDeferredCheck(accountId: string): void {
    if (this.resumeTimers.has(accountId)) return
    const wait = Math.max(0, (this.resumeNotBefore.get(accountId) ?? 0) - Date.now())
    const timer = setTimeout(() => {
      this.resumeTimers.delete(accountId)
      const check = this.checkResumableAccounts()
      if (!check) return
      void check.promise
        .then((resumed) => {
          if (resumed && check.started) this.publishAfterResume()
        })
        .catch(() => undefined)
    }, wait)
    timer.unref?.()
    this.resumeTimers.set(accountId, timer)
  }

  private clearDeferredCheck(accountId: string): void {
    const timer = this.resumeTimers.get(accountId)
    if (timer) clearTimeout(timer)
    this.resumeTimers.delete(accountId)
  }

  /**
   * Lets accounts marked `reconnect-required` resume once their provider says access works again
   * (macOS Calendar: the permission is a switch in System Settings, not a token, so asking for a
   * reconnect would be needless). The issue is cleared through `updateAccount`, which bumps the
   * revision so fetches that began before are not shared with or published over later ones.
   * Returns whether any account resumed.
   */
  private async resumeRecoveredAccounts(candidates: CalendarAccount[]): Promise<boolean> {
    let resumed = false
    for (const candidate of candidates) {
      const provider = this.providers.get(candidate.provider)
      const canResume = (await provider?.canResumeWithoutReconnect?.(candidate.id)) === true
      // The account may have been disconnected, replaced or resumed by another caller meanwhile.
      const current = this.accounts.find((a) => a.id === candidate.id)
      if (!canResume || !current || current.syncIssue !== 'reconnect-required') continue
      if (!this.isLive(candidate.id)) continue
      this.updateAccount(candidate.id, { syncIssue: undefined })
      this.lastResumedAt.set(candidate.id, Date.now())
      this.clearDeferredCheck(candidate.id)
      this.accountsListener?.(this.getAccounts())
      logAutodocEvent({
        area: 'calendar',
        level: 'info',
        message: 'Calendar account resumed after access was restored',
        context: { provider: candidate.provider }
      })
      resumed = true
    }
    return resumed
  }

  /**
   * An account resumed during a read that began before it did, so that read's result cannot be
   * published. Reads again and publishes through the callback `startSync` was given.
   */
  private publishAfterResume(): void {
    void this.fetchUpcomingForSync()
      .then((events) => {
        if (events) this.syncCallback?.(events)
      })
      .catch((err) => {
        console.error('Calendar refresh after access was restored failed:', errorName(err))
      })
  }

  /** Synchronous, so the provider requests start in the same turn as before. */
  private clearUnsyncableAccountData(): void {
    for (const id of [...this.lastGood.keys(), ...this.statuses.keys()]) {
      const account = this.accounts.find((a) => a.id === id)
      // A disconnecting account cleans up after itself.
      if (!account && this.leavingAccountIds.has(id)) continue
      if (account && account.syncIssue == null) continue
      // The file removal never rejects and need not hold up the sync.
      void this.clearAccountData(id, account ? this.providers.get(account.provider) : undefined)
    }
  }

  async fetchAllRecentEvents(daysBack = 7): Promise<CalendarEvent[]> {
    return (await this.fetchAllRecentEventsWithStatus(daysBack)).events
  }

  /**
   * Like `fetchAllRecentEvents`, and says whether every account (and every chosen calendar that
   * could be read at all) was read. A read that skipped something returns what it got with
   * `complete: false`, so a caller that keeps the result can keep it for less time.
   */
  fetchAllRecentEventsWithStatus(daysBack = 7): Promise<RecentEventsRead> {
    // Same coalescing rationale as fetchAllUpcomingEvents: callers overlap in
    // practice (Ask AI context loading alongside an Upcoming refresh). Shared
    // only when both the account revision and the window (daysBack) match.
    const revision = this.accountRevision
    if (this.recentInFlight?.revision === revision && this.recentInFlight.daysBack === daysBack) {
      return this.recentInFlight.promise
    }
    const promise = this.fetchAllRecentEventsUncached(daysBack).finally(() => {
      if (this.recentInFlight?.promise === promise) this.recentInFlight = null
    })
    this.recentInFlight = { revision, daysBack, promise }
    return promise
  }

  private async fetchAllRecentEventsUncached(daysBack: number): Promise<RecentEventsRead> {
    const syncableAccounts = this.accounts.filter((account) => account.syncIssue == null)
    if (syncableAccounts.length === 0) return { events: [], complete: true }
    let complete = true

    const results = await Promise.allSettled(
      syncableAccounts.map(async (account) => {
        const provider = this.providers.get(account.provider)
        if (!provider) return []
        return provider.fetchRecentEvents(account.id, daysBack, {
          calendarIds: account.selectedCalendarIds
        })
      })
    )

    const events: CalendarEvent[] = []
    for (let i = 0; i < results.length; i++) {
      const result = results[i]
      if (result.status === 'fulfilled') {
        events.push(...result.value)
        if (isIncompleteRead(result.value)) complete = false
      } else {
        complete = false
        const account = syncableAccounts[i]
        if (
          isUnsupportedCalendarAccountError(result.reason) ||
          isUnsupportedMicrosoftMailboxError(result.reason)
        ) {
          await this.markAccountSyncIssue(account?.id, 'unsupported-mailbox', account?.provider)
          console.warn(
            `Disabled calendar sync for an unsupported ${account?.provider ?? 'unknown'} account`
          )
          continue
        }
        if (isReconnectRequiredCalendarAuthError(result.reason)) {
          await this.markAccountSyncIssue(account?.id, 'reconnect-required', account?.provider)
          console.warn(
            `Calendar reconnect required for a ${account?.provider ?? 'unknown'} account`
          )
          continue
        }
        if (isCalendarTransientError(result.reason) || isTransientCalendarError(result.reason)) {
          console.warn(
            `Transient recent-calendar fetch failure (${account?.provider ?? 'unknown'}):`,
            errorName(result.reason)
          )
          continue
        }
        console.error(
          `Failed to fetch recent events for a ${account?.provider ?? 'unknown'} account:`,
          errorName(result.reason)
        )
        logAutodocFailure({
          area: 'calendar',
          message: 'Failed to fetch recent calendar events for account',
          error: result.reason,
          context: {
            provider: account?.provider ?? 'unknown',
            accountIndex: i
          }
        })
      }
    }

    return { events: dedupeCalendarEvents(events), complete }
  }

  startSync(callback: (events: CalendarEvent[]) => void): void {
    // Every publish of a sync result, from the cycle, a quick retry or a resume, goes through
    // here, so copies of the recent events made before it are never reused after it.
    this.syncCallback = (events) => {
      this.syncEpoch++
      callback(events)
    }
    // Fetch immediately
    this.fetchUpcomingForSync()
      .then((events) => {
        if (events) this.syncCallback?.(events)
      })
      .catch((err) => {
        console.error('Initial calendar sync failed:', errorName(err))
        logAutodocFailure({
          area: 'calendar',
          message: 'Initial calendar sync failed',
          error: err,
          context: { accountCount: this.accounts.length }
        })
      })

    // Then every 5 minutes
    this.syncInterval = setInterval(
      async () => {
        if (this.syncing) return
        this.syncing = true
        try {
          const events = await this.fetchUpcomingForSync()
          if (events) this.syncCallback?.(events)
        } catch (err) {
          console.error('Calendar sync failed:', errorName(err))
          logAutodocFailure({
            area: 'calendar',
            message: 'Scheduled calendar sync failed',
            error: err,
            context: { accountCount: this.accounts.length }
          })
        } finally {
          this.syncing = false
        }
      },
      5 * 60 * 1000
    )
  }

  /**
   * Fetches for a scheduled sync, or returns null when the accounts or a calendar
   * choice changed meanwhile. The change's own refresh publishes the current result;
   * a sync that began earlier must not publish over it with the old choice.
   */
  private async fetchUpcomingForSync(): Promise<CalendarEvent[] | null> {
    // Before the revision is read: an account resuming changes it, and this sync must be the one
    // that includes the account and publishes.
    // Awaited only when there is a check: the usual path must take its revision in the same turn.
    const check = this.checkResumableAccounts()
    if (check) await check.promise
    const revision = this.accountRevision
    const events = await this.fetchAllUpcomingEventsShared()
    return this.accountRevision === revision ? events : null
  }

  stopSync(): void {
    for (const retry of this.quickRetries.values()) if (retry.timer) clearTimeout(retry.timer)
    this.quickRetries.clear()
    for (const timer of this.resumeTimers.values()) clearTimeout(timer)
    this.resumeTimers.clear()
    if (this.syncInterval) {
      clearInterval(this.syncInterval)
      this.syncInterval = null
    }
  }

  private saveAccounts(): void {
    getAccountStore().set('accounts', [...this.accounts, ...this.hiddenAccounts])
  }

  /**
   * Applies a change to one saved account and bumps the revision so fetches that began
   * before it are neither shared with later callers nor published. A patch value of
   * `undefined` removes the field.
   */
  private updateAccount(accountId: string, patch: Partial<CalendarAccount>): CalendarAccount {
    const existing = this.accounts.find((a) => a.id === accountId)
    if (!existing) throw new Error('Unknown calendar account')
    const updated: CalendarAccount = { ...existing, ...patch }
    for (const key of Object.keys(patch) as (keyof CalendarAccount)[]) {
      if (patch[key] === undefined) delete (updated as Partial<CalendarAccount>)[key]
    }
    this.accounts = this.accounts.map((a) => (a.id === accountId ? updated : a))
    this.saveAccounts()
    this.accountRevision++
    if ('selectedCalendarIds' in patch) {
      // Events and notices read under the old choice must not outlive it.
      this.lastGood.delete(accountId)
      this.statuses.delete(accountId)
      this.emitStatusesIfChanged()
    }
    return updated
  }

  private async markAccountSyncIssue(
    accountId: string | undefined,
    syncIssue: CalendarAccount['syncIssue'],
    provider: CalendarAccount['provider'] | undefined
  ): Promise<void> {
    if (!accountId) {
      return
    }

    let changed = false
    this.accounts = this.accounts.map((account) => {
      if (account.id !== accountId || account.syncIssue === syncIssue) {
        return account
      }

      changed = true
      return {
        ...account,
        syncIssue
      }
    })

    if (changed) {
      this.saveAccounts()
      this.accountsListener?.(this.getAccounts())
      // An account that resumed and is marked again at once is not a new problem: look again
      // only after a while, and do not report it a second time.
      const resumedAt = this.lastResumedAt.get(accountId)
      const flipFlop =
        resumedAt !== undefined && Date.now() - resumedAt < RESUME_FLIP_FLOP_BACKOFF_MS
      if (syncIssue === 'reconnect-required' && flipFlop) {
        this.resumeNotBefore.set(accountId, Date.now() + RESUME_FLIP_FLOP_BACKOFF_MS)
      }
      if (this.reportedSyncIssues.get(accountId) === syncIssue) return
      if (syncIssue) this.reportedSyncIssues.set(accountId, syncIssue)
      const message =
        syncIssue === 'reconnect-required'
          ? 'Calendar account requires reconnect'
          : 'Unsupported calendar account disabled for calendar sync'
      captureMessage(message, {
        area: 'calendar',
        level: 'info',
        tags: {
          provider: provider ?? 'unknown',
          calendar_sync_issue: syncIssue ?? 'none'
        },
        extra: {
          provider: provider ?? 'unknown',
          syncIssue
        }
      })
    }
  }

  private getAccountTokens(accountId: string): Partial<OAuthTokens> | null {
    return loadTokensForAccount(accountId) as Partial<OAuthTokens> | null
  }

  private async refreshUnknownAccountEmails(
    accounts: CalendarAccount[]
  ): Promise<CalendarAccount[]> {
    return await Promise.all(
      accounts.map(async (account) => {
        // Accounts with no sign-in have no email to fetch; macOS Calendar's is empty by design.
        if (isTokenlessCalendarProvider(account.provider)) return account
        if (!isPlaceholderCalendarEmail(account.email)) {
          return account
        }

        const provider = this.providers.get(account.provider)
        if (!provider) {
          return account
        }

        try {
          const email = (await provider.fetchAccountEmail(account.id)) ?? ''
          return email === account.email ? account : { ...account, email }
        } catch {
          return account.email ? { ...account, email: '' } : account
        }
      })
    )
  }

  private async removeDuplicateAccounts(accounts: CalendarAccount[]): Promise<CalendarAccount[]> {
    const identities = new Set<string>()
    const accountsByPriority = [...accounts].sort((a, b) => b.connectedAt - a.connectedAt)
    const uniqueAccounts: CalendarAccount[] = []
    const duplicateAccounts: CalendarAccount[] = []

    for (const account of accountsByPriority) {
      const identity = getCalendarAccountIdentity(account, this.getAccountTokens(account.id))
      if (identity && identities.has(identity)) {
        duplicateAccounts.push(account)
        continue
      }

      if (identity) identities.add(identity)
      uniqueAccounts.push(account)
    }

    for (const duplicate of duplicateAccounts) {
      const provider = this.providers.get(duplicate.provider)
      await provider?.disconnect(duplicate.id)
      await this.clearAccountData(duplicate.id, provider, true)
    }

    return uniqueAccounts.sort((a, b) => a.connectedAt - b.connectedAt)
  }
}
