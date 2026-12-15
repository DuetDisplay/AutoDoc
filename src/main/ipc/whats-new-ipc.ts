import { ipcMain, shell, type WebContents } from 'electron'
import { changelogUrlFor, fetchText, type FetchText } from '../services/changelog-link'
import type { WhatsNewService } from '../services/whats-new'
import {
  type WhatsNewVisibleLabel,
  type WhatsNewPending,
  type WhatsNewRelease,
  WHATS_NEW
} from '../../shared/whats-new'

const NOTHING_PENDING: WhatsNewPending = { releases: [] }

export function registerWhatsNewIpc(
  service: WhatsNewService,
  isTrustedSender: (sender: WebContents) => boolean,
  openExternal: (url: string) => Promise<void> = (url) => shell.openExternal(url),
  readText: FetchText = fetchText
): void {
  ipcMain.handle(
    'whats-new:get-pending',
    (event): WhatsNewPending =>
      isTrustedSender(event.sender) ? service.getPending() : NOTHING_PENDING
  )
  ipcMain.handle('whats-new:get-all', (event): WhatsNewRelease[] =>
    isTrustedSender(event.sender) ? service.getAll() : []
  )
  ipcMain.handle('whats-new:mark-seen', (event): void => {
    if (isTrustedSender(event.sender)) service.markSeen()
  })
  ipcMain.handle('whats-new:get-labels', (event): WhatsNewVisibleLabel[] =>
    isTrustedSender(event.sender) ? service.getVisibleLabels() : []
  )
  ipcMain.handle('whats-new:mark-label-seen', (event, itemId: unknown): void => {
    if (isTrustedSender(event.sender)) service.markLabelSeen(itemId)
  })
  // The renderer cannot choose the address: only the fixed changelog opens, anchored to a version
  // heading when one is named ('installed' means this build's version).
  let opening = false
  ipcMain.handle(
    'whats-new:open-release-notes',
    async (event, version?: unknown): Promise<boolean> => {
      // Repeated clicks while the page is being looked up must not open several tabs.
      if (!isTrustedSender(event.sender) || opening) return false
      opening = true
      try {
        const wanted = version === 'installed' ? service.getInstalledVersion() : version
        await openExternal(await changelogUrlFor(wanted, readText))
        return true
      } catch {
        return false
      } finally {
        opening = false
      }
    }
  )
  // Only a known item's own credit address opens; the renderer sends the item id, never a URL.
  ipcMain.handle('whats-new:open-credit', async (event, itemId: unknown): Promise<boolean> => {
    if (!isTrustedSender(event.sender) || typeof itemId !== 'string') return false
    const url = WHATS_NEW.flatMap((release) => release.items).find((item) => item.id === itemId)
      ?.credit?.url
    if (!url) return false
    try {
      await openExternal(url)
      return true
    } catch {
      return false
    }
  })
}
