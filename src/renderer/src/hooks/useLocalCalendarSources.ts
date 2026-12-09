import { useEffect, useState } from 'react'
import type { LocalCalendarSources } from '../../../shared/types'

const NO_SOURCES: LocalCalendarSources = { localOutlook: false, macosCalendar: false }

/**
 * Which calendar sources that read another app on this computer can be offered: Local Outlook
 * (Windows with classic Outlook installed) and macOS Calendar (local) (macOS only). The main
 * process decides, so a source is never offered on the wrong platform. Resolves once per mount;
 * on IPC error or a null payload everything stays unavailable (false), so callers simply never
 * show the connect buttons.
 */
export function useLocalCalendarSources(): LocalCalendarSources {
  const [sources, setSources] = useState<LocalCalendarSources>(NO_SOURCES)

  useEffect(() => {
    let cancelled = false
    window.electronAPI
      .invoke('calendar:get-local-sources')
      .then((available) => {
        if (cancelled || available == null) return
        setSources({
          localOutlook: available.localOutlook === true,
          macosCalendar: available.macosCalendar === true
        })
      })
      .catch(() => {
        // Availability stays unknown; the buttons simply never appear.
      })
    return () => {
      cancelled = true
    }
  }, [])

  return sources
}
