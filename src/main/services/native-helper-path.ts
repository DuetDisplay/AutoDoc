import { app } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'

/**
 * Finds a bundled native helper binary, given its path relative to the app root
 * (for example `native/mac-meeting-detector/bin/mac-meeting-detector`).
 *
 * Checks the working directory and app path (development), then the unpacked
 * asar and resources directory (packaged builds). Returns null when not found.
 */
export function resolveNativeHelperPath(relativePath: string): string | null {
  const appPath = app.isReady() ? app.getAppPath() : process.cwd()
  const candidates = [
    join(process.cwd(), relativePath),
    join(appPath, relativePath),
    join(process.resourcesPath, 'app.asar.unpacked', relativePath),
    join(process.resourcesPath, relativePath)
  ]

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }

  return null
}
