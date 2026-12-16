import { useEffect, useId, useRef, type RefObject, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

export interface SheetProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  /** Rendered under the title (e.g. provider icon + account). */
  subtitle?: ReactNode
  /** Button row at the bottom right, under the scrolling content, usually a primary "Done". */
  action?: ReactNode
  children: ReactNode
  /** Focus target on close when the opener is no longer in the document. */
  returnFocusRef?: RefObject<HTMLElement | null>
  className?: string
}

/** Modal sheet: dimmed backdrop, focus trap, Esc and backdrop click close, focus returns to the opener. */
export function Sheet({
  open,
  onClose,
  title,
  subtitle,
  action,
  children,
  returnFocusRef,
  className = ''
}: SheetProps): ReactElement | null {
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  })

  const returnRef = useRef(returnFocusRef)
  useEffect(() => {
    returnRef.current = returnFocusRef
  })

  useEffect(() => {
    if (!open) return
    const opener = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    const focusables = (): HTMLElement[] =>
      Array.from(dialog?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
    ;(focusables()[0] ?? dialog)?.focus()

    const onFocusIn = (e: FocusEvent): void => {
      if (dialog && e.target instanceof Node && !dialog.contains(e.target)) {
        ;(focusables()[0] ?? dialog).focus()
      }
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!dialog || e.isComposing) return
      const target = e.target
      const inside = target instanceof Node && dialog.contains(target)
      const onBody = target === document.body || target === document.documentElement
      if (!inside && !onBody) return
      if (e.key === 'Escape') {
        e.stopPropagation()
        e.preventDefault()
        onCloseRef.current()
        return
      }
      if (e.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        e.preventDefault()
        dialog.focus()
        return
      }
      const firstItem = items[0]
      const lastItem = items[items.length - 1]
      const active = document.activeElement
      if (onBody || !inside) {
        e.preventDefault()
        ;(e.shiftKey ? lastItem : firstItem).focus()
      } else if (e.shiftKey && (active === firstItem || active === dialog)) {
        e.preventDefault()
        lastItem.focus()
      } else if (!e.shiftKey && active === lastItem) {
        e.preventDefault()
        firstItem.focus()
      }
    }
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('keydown', onKeyDown)
      if (opener && opener.isConnected) opener.focus()
      else returnRef.current?.current?.focus()
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <div
      data-testid="sheet-backdrop"
      className="fixed inset-0 z-[900] flex items-center justify-center bg-black/45 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCloseRef.current()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`flex max-h-full w-full max-w-[440px] flex-col rounded-2xl border border-border bg-bg-card p-[18px] text-ink shadow-2xl outline-none ${className}`}
      >
        <div className="mb-3 min-w-0">
          <h2 id={titleId} className="text-[16px] font-semibold leading-snug text-ink">
            {title}
          </h2>
          {subtitle ? <div className="mt-1 text-[12px] text-ink-muted">{subtitle}</div> : null}
        </div>
        <div className="-mr-1 min-h-0 flex-1 overflow-y-auto pr-1">{children}</div>
        {action ? (
          <div data-testid="sheet-actions" className="mt-4 flex shrink-0 justify-end gap-2">
            {action}
          </div>
        ) : null}
      </div>
    </div>,
    document.body
  )
}
