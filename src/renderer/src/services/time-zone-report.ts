let lastReported: string | null = null
let lastPromise: Promise<void> = Promise.resolve()

/**
 * Tells the main process the renderer's IANA time zone, which can differ from the zone main
 * cached at startup. Dedupes on the last reported zone and returns the (possibly still pending)
 * report, so callers that need main to know before they re-read events can await it.
 * Errors are swallowed; a failed report is retried on the next call.
 */
export function reportTimeZone(): Promise<void> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (timeZone === lastReported) return lastPromise
  lastReported = timeZone
  const report = Promise.resolve()
    .then(() => window.electronAPI.invoke('app:time-zone-changed', { timeZone }))
    .then(
      () => undefined,
      () => {
        if (lastReported === timeZone) lastReported = null
      }
    )
  lastPromise = report
  return report
}

/** Reports now, then on every minute, focus and visibility change. Returns the cleanup. */
export function startTimeZoneReporting(): () => void {
  void reportTimeZone()
  const check = () => void reportTimeZone()
  const onVisibility = () => {
    if (document.visibilityState === 'visible') check()
  }
  const interval = window.setInterval(check, 60 * 1000)
  window.addEventListener('focus', check)
  document.addEventListener('visibilitychange', onVisibility)
  return () => {
    window.clearInterval(interval)
    window.removeEventListener('focus', check)
    document.removeEventListener('visibilitychange', onVisibility)
  }
}

/** Test hook: forget what was reported. */
export function resetTimeZoneReportForTests(): void {
  lastReported = null
  lastPromise = Promise.resolve()
}
