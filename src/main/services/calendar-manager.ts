import Store from 'electron-store'
import { migrateLegacyTokens, hasTokensForAccount, loadTokensForAccount } from './token-store'
import { GoogleCalendarProvider } from './calendar'
import { MicrosoftCalendarProvider } from './microsoft-calendar'
import { LocalOutlookCalendarProvider } from './local-outlook-calendar'
import type { CalendarProvider } from './calendar-types'
import {
  dedupeCalendarEvents,
  getCalendarAccountIdentity,
  isPlaceholderCalendarEmail,
  isSameCalendarAccount
} from './calendar-dedupe'
import type { CalendarAccount, CalendarEvent, OAuthTokens } from '../../shared/types'
import { logAutodocFailure } from './autodoc-log'
import { captureMessage } from './sentry-reporter'
import {
  isTransientCalendarError,
  isReconnectRequiredCalendarAuthError,
  isUnsupportedMicrosoftMailboxError,
  isCalendarTransientError,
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

export class CalendarManager {
  private providers: Map<string, CalendarProvider>
  private accounts: CalendarAccount[] = []
  private syncInterval: ReturnType<typeof setInterval> | null = null
  private connecting = false
  private connectAttemptId = 0
  private syncing = false
  // Bumped whenever the set of connected accounts changes (initialize, connect,
  // disconnect) so in-flight fetches are shared only between callers observing
  // the same account set.
  private accountRevision = 0
  private upcomingInFlight: { revision: number; promise: Promise<CalendarEvent[]> } | null = null
  private recentInFlight: {
    revision: number
    daysBack: number
    promise: Promise<CalendarEvent[]>
  } | null = null

  constructor() {
    this.providers = new Map<string, CalendarProvider>([
      ['google', new GoogleCalendarProvider()],
      ['microsoft', new MicrosoftCalendarProvider()],
      ['local-outlook', new LocalOutlookCalendarProvider()]
    ])
  }

  getAccounts(): CalendarAccount[] {
    return [...this.accounts]
  }

  isConnected(): boolean {
    return this.accounts.length > 0
  }

  async initialize(): Promise<CalendarAccount[]> {
    // Step 1: Load saved accounts
    const saved = getAccountStore().get('accounts', []) as CalendarAccount[]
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
      console.log('Migrated legacy Google Calendar account:', migratedAccountId, email)
    }

    // Step 3: Validate each has tokens, remove orphans, and collapse duplicate accounts.
    // Local Outlook accounts have no OAuth tokens — their persisted record IS the
    // connection state, so requiring a token entry would drop them on every restart.
    const validAccounts = saved.filter(
      (account) =>
        account.provider === 'local-outlook' || hasTokensForAccount(account.id)
    )
    const hydratedAccounts = await this.refreshUnknownAccountEmails(validAccounts)
    this.accounts = await this.removeDuplicateAccounts(hydratedAccounts)
    this.accountRevision++

    if (migratedAccountId || JSON.stringify(saved) !== JSON.stringify(this.accounts)) {
      this.saveAccounts()
    }

    return this.getAccounts()
  }

  async connect(providerType: 'google' | 'microsoft' | 'local-outlook'): Promise<CalendarAccount> {
    if (providerType === 'local-outlook' && process.platform !== 'win32') {
      throw new Error('The local Outlook calendar is only available on Windows.')
    }
    // Supersede any in-flight attempt instead of rejecting. A previous attempt can
    // be left dangling when the user abandons the OAuth tab, and rejecting here
    // would wedge every later connection until it times out or the app restarts.
    if (this.connecting) {
      await this.cancelConnect()
    }

    this.connecting = true
    const attemptId = ++this.connectAttemptId
    try {
      const provider = this.providers.get(providerType)
      if (!provider) throw new Error(`Unknown provider: ${providerType}`)

      const account = await provider.connect()
      const accountTokens = this.getAccountTokens(account.id)
      const replacedAccounts = this.accounts.filter((existing) =>
        isSameCalendarAccount(existing, account, this.getAccountTokens(existing.id), accountTokens)
      )
      for (const existing of replacedAccounts) {
        const existingProvider = this.providers.get(existing.provider)
        await existingProvider?.disconnect(existing.id)
      }

      this.accounts = this.accounts.filter(
        (existing) =>
          !isSameCalendarAccount(
            existing,
            account,
            this.getAccountTokens(existing.id),
            accountTokens
          )
      )
      this.accounts.push(account)
      this.saveAccounts()
      // New account set: post-connect callers must not share the pre-connect fetch.
      this.accountRevision++
      return account
    } finally {
      if (this.connectAttemptId === attemptId) {
        this.connecting = false
      }
    }
  }

  async cancelConnect(): Promise<void> {
    await Promise.all(Array.from(this.providers.values(), (provider) => provider.cancelConnect?.()))
  }

  async disconnect(accountId: string): Promise<void> {
    const account = this.accounts.find((a) => a.id === accountId)
    if (!account) return

    const provider = this.providers.get(account.provider)
    if (provider) {
      await provider.disconnect(accountId)
    }

    this.accounts = this.accounts.filter((a) => a.id !== accountId)
    this.saveAccounts()
    this.accountRevision++
  }

  async fetchAllUpcomingEvents(): Promise<CalendarEvent[]> {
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
    const syncableAccounts = this.accounts.filter((account) => account.syncIssue == null)
    if (syncableAccounts.length === 0) return []

    const results = await Promise.allSettled(
      syncableAccounts.map(async (account) => {
        const provider = this.providers.get(account.provider)
        if (!provider) return []
        return provider.fetchUpcomingEvents(account.id)
      })
    )

    const events: CalendarEvent[] = []
    for (let i = 0; i < results.length; i++) {
      const result = results[i]
      if (result.status === 'fulfilled') {
        events.push(...result.value)
      } else {
        const account = syncableAccounts[i]
        if (
          isUnsupportedCalendarAccountError(result.reason) ||
          isUnsupportedMicrosoftMailboxError(result.reason)
        ) {
          await this.markAccountSyncIssue(account?.id, 'unsupported-mailbox', account?.provider)
          console.warn(
            `Disabled calendar sync for unsupported account ${account?.email ?? account?.provider ?? 'unknown'}`
          )
          continue
        }
        if (isReconnectRequiredCalendarAuthError(result.reason)) {
          await this.markAccountSyncIssue(account?.id, 'reconnect-required', account?.provider)
          console.warn(
            `Calendar reconnect required for ${account?.email ?? account?.provider ?? 'unknown'}`
          )
          continue
        }
        if (isCalendarTransientError(result.reason) || isTransientCalendarError(result.reason)) {
          console.warn(
            `Transient calendar fetch failure for ${account?.email ?? account?.provider ?? 'unknown'}:`,
            result.reason
          )
          continue
        }
        console.error(
          `Failed to fetch events for account ${account?.email ?? account?.provider ?? 'unknown'}:`,
          result.reason
        )
        logAutodocFailure({
          area: 'calendar',
          message: 'Failed to fetch upcoming calendar events for account',
          error: result.reason,
          context: {
            provider: account?.provider ?? 'unknown',
            accountIndex: i
          }
        })
      }
    }

    return dedupeCalendarEvents(events)
  }

  async fetchAllRecentEvents(daysBack = 7): Promise<CalendarEvent[]> {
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

  private async fetchAllRecentEventsUncached(daysBack: number): Promise<CalendarEvent[]> {
    const syncableAccounts = this.accounts.filter((account) => account.syncIssue == null)
    if (syncableAccounts.length === 0) return []

    const results = await Promise.allSettled(
      syncableAccounts.map(async (account) => {
        const provider = this.providers.get(account.provider)
        if (!provider) return []
        return provider.fetchRecentEvents(account.id, daysBack)
      })
    )

    const events: CalendarEvent[] = []
    for (let i = 0; i < results.length; i++) {
      const result = results[i]
      if (result.status === 'fulfilled') {
        events.push(...result.value)
      } else {
        const account = syncableAccounts[i]
        if (
          isUnsupportedCalendarAccountError(result.reason) ||
          isUnsupportedMicrosoftMailboxError(result.reason)
        ) {
          await this.markAccountSyncIssue(account?.id, 'unsupported-mailbox', account?.provider)
          console.warn(
            `Disabled calendar sync for unsupported account ${account?.email ?? account?.provider ?? 'unknown'}`
          )
          continue
        }
        if (isReconnectRequiredCalendarAuthError(result.reason)) {
          await this.markAccountSyncIssue(account?.id, 'reconnect-required', account?.provider)
          console.warn(
            `Calendar reconnect required for ${account?.email ?? account?.provider ?? 'unknown'}`
          )
          continue
        }
        if (isCalendarTransientError(result.reason) || isTransientCalendarError(result.reason)) {
          console.warn(
            `Transient recent-calendar fetch failure for ${account?.email ?? account?.provider ?? 'unknown'}:`,
            result.reason
          )
          continue
        }
        console.error(
          `Failed to fetch recent events for account ${account?.email ?? account?.provider ?? 'unknown'}:`,
          result.reason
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

    return dedupeCalendarEvents(events)
  }

  startSync(callback: (events: CalendarEvent[]) => void): void {
    // Fetch immediately
    this.fetchAllUpcomingEvents()
      .then(callback)
      .catch((err) => {
        console.error('Initial calendar sync failed:', err)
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
          const events = await this.fetchAllUpcomingEvents()
          callback(events)
        } catch (err) {
          console.error('Calendar sync failed:', err)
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

  stopSync(): void {
    if (this.syncInterval) {
      clearInterval(this.syncInterval)
      this.syncInterval = null
    }
  }

  private saveAccounts(): void {
    getAccountStore().set('accounts', this.accounts)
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
          accountId,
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
    }

    return uniqueAccounts.sort((a, b) => a.connectedAt - b.connectedAt)
  }
}
