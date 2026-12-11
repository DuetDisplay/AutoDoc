import type { ReactElement } from 'react'

/** 14 px ring spinner in the surrounding text colour; static under reduced motion. */
export function Spinner({ className = '' }: { className?: string }): ReactElement {
  return (
    <span
      aria-hidden="true"
      data-testid="spinner"
      className={`inline-block size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none ${className}`}
    />
  )
}
