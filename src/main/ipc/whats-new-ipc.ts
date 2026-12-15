import { ipcMain, shell, type WebContents } from 'electron'
import type { WhatsNewService } from '../services/whats-new'
import {
  RELEASE_NOTES_URL,
  type WhatsNewVisibleLabel,
  type WhatsNewPending,
  type WhatsNewRelease
} from '../../shared/whats-new'

const NOTHING_PENDING: WhatsNewPending = { releases: [], hasCard: false }

export function registerWhatsNewIpc(
  service: WhatsNewService,
  isTrustedSender: (sender: WebContents) => boolean,
  openExternal: (url: string) => Promise<void> = (url) => shell.openExternal(url)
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
  // The renderer cannot choose the address: only the fixed release-notes page opens.
  ipcMain.handle('whats-new:open-release-notes', async (event): Promise<boolean> => {
    if (!isTrustedSender(event.sender)) return false
    try {
      await openExternal(RELEASE_NOTES_URL)
      return true
    } catch {
      return false
    }
  })
}
