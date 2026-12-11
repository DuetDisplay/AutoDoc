export const OLLAMA_START_CANCELLED_ERROR_CODE = 'OLLAMA_START_CANCELLED'

export function createOllamaStartCancelledError(): Error & { code: string } {
  return Object.assign(new Error('start cancelled by stop()'), {
    code: OLLAMA_START_CANCELLED_ERROR_CODE
  })
}

/** A start interrupted by stop() or quit. It is expected, not a failure. */
export function isOllamaStartCancelledError(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && error.code === OLLAMA_START_CANCELLED_ERROR_CODE
  )
}
