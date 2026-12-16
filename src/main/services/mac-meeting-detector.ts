import { execFile } from 'child_process'
import { join } from 'path'
import { resolveNativeHelperPath } from './native-helper-path'

const HELPER_RELATIVE_PATH = join('native', 'mac-meeting-detector', 'bin', 'mac-meeting-detector')

let missingHelperLogged = false

export async function getActiveCaptureProcessIdsMac(): Promise<string[]> {
  if (process.platform !== 'darwin') return []

  const helperPath = resolveNativeHelperPath(HELPER_RELATIVE_PATH)
  if (!helperPath) {
    if (!missingHelperLogged) {
      missingHelperLogged = true
      console.error('macOS meeting detector helper not found.')
    }
    return []
  }

  return new Promise((resolve) => {
    execFile(helperPath, { timeout: 2_000 }, (error, stdout) => {
      if (error) {
        console.error('macOS meeting detector helper failed:', error)
        resolve([])
        return
      }

      try {
        const parsed = JSON.parse(stdout) as unknown
        if (Array.isArray(parsed)) {
          const ids = parsed.filter((value): value is string => typeof value === 'string')
          resolve(ids)
          return
        }
      } catch (parseError) {
        console.error('Failed to parse macOS meeting detector output:', parseError)
      }

      resolve([])
    })
  })
}
