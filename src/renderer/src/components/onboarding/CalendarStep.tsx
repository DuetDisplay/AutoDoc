import { useState, useEffect } from 'react'
import { useLocalCalendarSources } from '../../hooks/useLocalCalendarSources'
import { useCalendarConnect } from '../../hooks/useCalendarConnect'
import { useT } from '../../services/i18n'
import { supportsCalendarChoice } from '../../services/calendar-provider-labels'
import { CalendarProviderIcon } from '../CalendarProviderIcon'
import { ConnectErrorAlert } from '../ConnectErrorAlert'
import { toConnectErrorKind } from '../../lib/calendar-connect-errors'
import { CalendarPicker } from '../CalendarPicker'
import { describeCalendarAccount } from '../../services/calendar-account-display'
import { SECONDARY_BUTTON } from '../ui/buttons'
import { Spinner } from '../ui/Spinner'
import type { CalendarAccount, CalendarProviderType } from '../../../../shared/types'

const CONNECT_BUTTON =
  'i18n-btn flex h-11 w-full items-center justify-center gap-2.5 rounded-[10px] bg-ink px-4 text-[14px] font-semibold text-on-ink transition-colors hover:bg-ink-secondary'

/** Replaces an account that was connected again (same provider and address), else adds it. */
function withAccount(accounts: CalendarAccount[], account: CalendarAccount): CalendarAccount[] {
  const rest = accounts.filter(
    (candidate) =>
      candidate.id !== account.id &&
      !(candidate.provider === account.provider && candidate.email === account.email)
  )
  return [...rest, account]
}

export function CalendarStep({ onNext }: { onNext: () => void }) {
  const t = useT()
  // Every connected account that lists calendars gets its rows on the choose step.
  const [accounts, setAccounts] = useState<CalendarAccount[]>([])
  const [connected, setConnected] = useState(false)
  // Accounts connected again in this step: a still-missing scope then can't be fixed by reconnecting.
  const [reconnectedIds, setReconnectedIds] = useState<Record<string, boolean>>({})
  const [unavailableIds, setUnavailableIds] = useState<Record<string, boolean>>({})
  const { localOutlook: localOutlookAvailable, macosCalendar: macosCalendarAvailable } =
    useLocalCalendarSources()

  const {
    connectingProvider,
    error: connectError,
    errorProvider: connectErrorProvider,
    errorKind: connectErrorKind,
    outlookState: connectOutlookState,
    connect: handleConnect,
    cancel: cancelConnect
  } = useCalendarConnect({
    onConnected: (account) => {
      setConnected(true)
      if (supportsCalendarChoice(account.provider)) {
        setAccounts((current) => withAccount(current, account))
        setReconnectedIds((current) => ({ ...current, [account.id]: true }))
      }
    }
  })
  const connecting = connectingProvider !== null

  useEffect(() => {
    window.electronAPI.invoke('calendar:get-accounts').then((list) => {
      if (list.length > 0) setConnected(true)
      const choosable = list.filter((account) => supportsCalendarChoice(account.provider))
      setAccounts((current) =>
        choosable.reduce((merged, account) => {
          const already = merged.some(
            (candidate) =>
              candidate.id === account.id ||
              (candidate.provider === account.provider && candidate.email === account.email)
          )
          return already ? merged : [...merged, account]
        }, current)
      )
    })
  }, [])

  const choosableAccounts = accounts.filter((account) => supportsCalendarChoice(account.provider))
  // The question only makes sense while at least one account still offers choices.
  const askQuestion =
    choosableAccounts.length > 0 && choosableAccounts.some((account) => !unavailableIds[account.id])

  const connectButtons: {
    provider: CalendarProviderType
    label: string
    waiting: string
    show: boolean
  }[] = [
    {
      provider: 'macos-calendar',
      label: t('upcoming.connectMacosCalendarShort'),
      waiting: t('settings.connectingMacos'),
      // First on a Mac: it needs no sign-in.
      show: macosCalendarAvailable
    },
    {
      provider: 'google',
      label: t('upcoming.connectGoogle'),
      waiting: t('onboarding.waitingGoogle'),
      show: true
    },
    {
      provider: 'microsoft',
      label: t('upcoming.connectMicrosoft'),
      waiting: t('onboarding.waitingMicrosoft'),
      show: true
    },
    {
      provider: 'local-outlook',
      label: t('upcoming.connectLocalOutlookClassic'),
      waiting: t('settings.connectingLocalOutlook'),
      show: localOutlookAvailable
    }
  ]

  // Pickers stay mounted even when none offers choices, so their notice explains why.
  if (connected && choosableAccounts.length > 0) {
    return (
      <div className="mx-auto w-full max-w-[440px] text-center">
        <h2 className="mb-1.5 text-[20px] font-bold tracking-[-0.02em] text-ink text-balance">
          {askQuestion ? t('onboarding.calendarsQuestion') : t('ui.connectCalendar')}
        </h2>
        {askQuestion ? (
          <p className="mb-5 text-[13px] text-ink-muted text-pretty">
            {t('onboarding.chooseCalendarsHint')}
          </p>
        ) : (
          <div className="mb-3" />
        )}
        <div className="mb-5 flex flex-col gap-4 text-left">
          {choosableAccounts.map((account) => {
            const { title } = describeCalendarAccount(account, t)
            return (
              <section key={account.id} className="flex flex-col gap-2">
                <h3 className="flex min-w-0 items-center gap-2 px-1 text-[12px] font-medium text-ink-muted">
                  <CalendarProviderIcon provider={account.provider} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
                </h3>
                <CalendarPicker
                  account={account}
                  onReconnect={() => handleConnect(account.provider)}
                  onCancelReconnect={cancelConnect}
                  reconnected={reconnectedIds[account.id] === true}
                  reconnecting={connecting}
                  reconnectErrorKind={
                    connectError && connectErrorProvider === account.provider
                      ? toConnectErrorKind(account.provider, connectErrorKind, connectOutlookState)
                      : null
                  }
                  showCount={false}
                  onUnavailableChange={(unavailable) =>
                    setUnavailableIds((current) =>
                      (current[account.id] === true) === unavailable
                        ? current
                        : { ...current, [account.id]: unavailable }
                    )
                  }
                />
              </section>
            )
          })}
        </div>
        <button
          onClick={onNext}
          className="i18n-btn h-11 w-full rounded-[10px] bg-sage px-8 text-[14px] font-semibold text-on-brand transition-opacity hover:opacity-90"
        >
          {t('onboarding.continue')}
        </button>
      </div>
    )
  }

  return (
    <div className="text-center">
      <span className="inline-block px-2.5 py-1 bg-mist-light text-ink-muted rounded-md text-[11px] font-semibold uppercase tracking-wider mb-4">
        {t('ui.oPTIONAL')}
      </span>
      <div className="w-16 h-16 rounded-2xl bg-sage-light flex items-center justify-center text-[28px] mx-auto mb-5">
        📅
      </div>
      <h2 className="text-[20px] font-bold text-ink tracking-[-0.02em] mb-2">
        {t('ui.connectCalendar')}
      </h2>
      <p className="text-[14px] text-ink-muted leading-relaxed mb-7">
        {t('ui.connectYourCalendarToAutomaticallyNameRecordingsAfterMeetingsAndSuggestSpea')}
      </p>

      {connected ? (
        <button
          onClick={onNext}
          className="i18n-btn px-8 py-3 bg-sage text-on-brand rounded-[10px] text-[14px] font-semibold hover:opacity-90 transition-opacity"
        >
          {t('onboarding.continue')}
        </button>
      ) : (
        <>
          <div className="mx-auto flex w-full max-w-[440px] flex-col items-center gap-2">
            {connectButtons
              .filter((button) => button.show)
              .map((button) => {
                const pressed = connectingProvider === button.provider
                return (
                  <button
                    key={button.provider}
                    onClick={() => handleConnect(button.provider)}
                    disabled={connecting}
                    aria-busy={pressed}
                    className={`${CONNECT_BUTTON} ${pressed ? '' : 'disabled:opacity-40'}`}
                  >
                    {pressed ? (
                      <>
                        <Spinner />
                        {button.waiting}
                      </>
                    ) : (
                      <>
                        <CalendarProviderIcon provider={button.provider} size={18} />
                        {button.label}
                      </>
                    )}
                  </button>
                )
              })}
            {connecting && (
              <button onClick={cancelConnect} className={`${SECONDARY_BUTTON} mt-1`}>
                {t('common.cancel')}
              </button>
            )}
          </div>
          {connectError && connectErrorProvider && (
            <ConnectErrorAlert
              provider={connectErrorProvider}
              kind={toConnectErrorKind(connectErrorProvider, connectErrorKind, connectOutlookState)}
              isConnecting={connecting}
              onTryAgain={handleConnect}
              className="mx-auto mt-4 max-w-[440px]"
            />
          )}
          <button
            onClick={onNext}
            className="block mx-auto mt-3 text-[13px] text-ink-faint hover:text-ink-muted transition-colors"
          >
            {t('onboarding.skipForNow')}
          </button>
        </>
      )}
    </div>
  )
}
