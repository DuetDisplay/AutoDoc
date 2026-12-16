import { logAutodocFailure } from './autodoc-log'

const PREPARE_TIMEOUT_MS = 120_000
const QUIT_STALL_TIMEOUT_MS = 20_000

/** Holds Electron's quit until the renderer and recording finalization have settled. */
export class SafeQuitCoordinator {
  private ready = false
  private pending = false
  private stallTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly options: {
      prepare: () => Promise<void>
      /**
       * Runs after prepare succeeds, just before the quit goes ahead. It is the point of no
       * return, so destructive cleanup belongs here and not in prepare, which can time out and
       * leave the app running. A failure is logged and the quit still proceeds.
       */
      beforeQuitAllowed?: () => Promise<void>
      quit: () => void
      onQuitAllowed?: () => void
      onError: (error: unknown) => void
      /** The process is still alive long after a quit was allowed through. */
      onQuitStalled?: () => void
    }
  ) {}

  allowQuit(): void {
    this.ready = true
  }

  cancelPreparedQuit(): void {
    this.ready = false
    if (this.stallTimer) clearTimeout(this.stallTimer)
    this.stallTimer = null
  }

  /**
   * Arm the stall timer once the quit is allowed through. Call it after the handler's own
   * synchronous cleanup, which can take several seconds and must not count toward the timeout.
   */
  startStallTimer(): void {
    this.stallTimer ??= setTimeout(() => this.options.onQuitStalled?.(), QUIT_STALL_TIMEOUT_MS)
  }

  beforeQuit(event: { preventDefault: () => void }): boolean {
    if (this.ready) {
      try {
        this.options.onQuitAllowed?.()
      } catch (error) {
        logAutodocFailure({ area: 'app', message: 'quit-allowed hook failed', error })
      }
      return true
    }
    event.preventDefault()
    if (this.pending) return false
    this.pending = true
    void this.prepareWithinLimit()
      .then(async () => {
        try {
          await this.options.beforeQuitAllowed?.()
        } catch (error) {
          logAutodocFailure({ area: 'app', message: 'pre-quit cleanup failed', error })
        }
        this.ready = true
        this.options.quit()
      })
      .catch((error: unknown) => {
        this.options.onError(error)
      })
      .finally(() => {
        this.pending = false
      })
    return false
  }

  private async prepareWithinLimit(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.options.prepare(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Preparing to quit did not finish')),
            PREPARE_TIMEOUT_MS
          )
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}
