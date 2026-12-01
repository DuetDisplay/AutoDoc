import { useEffect, useState } from 'react'

/**
 * Whether the local (COM-based) Outlook integration is usable on this
 * machine: Windows + Outlook installed. Resolves once per mount; on IPC
 * error or null payload the availability stays unknown (false), so callers
 * simply never show the connect button.
 */
export function useLocalOutlookAvailability(): boolean {
  const [available, setAvailable] = useState(false)

  useEffect(() => {
    let cancelled = false
    window.electronAPI
      .invoke('calendar:get-local-outlook-availability')
      .then((availability) => {
        if (cancelled || availability == null) return
        setAvailable(availability.platform === 'win32' && availability.outlookInstalled)
      })
      .catch(() => {
        // Availability stays unknown; the button simply never appears.
      })
    return () => {
      cancelled = true
    }
  }, [])

  return available
}
