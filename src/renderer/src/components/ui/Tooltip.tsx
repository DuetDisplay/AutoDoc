import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'

const OPEN_DELAY_MS = 350
const GAP = 8
const EDGE = 8

export interface TooltipProps {
  /** Bold first line. */
  title: ReactNode
  /** Muted second line. */
  body?: ReactNode
  /** Preferred side; flips when there is no room. Default `top`. */
  placement?: 'top' | 'bottom'
  /** Optional 13 px icon before the title. */
  icon?: ReactNode
  /** A single focusable element; its `aria-describedby` is kept and extended with the tip id while open. Hover/focus are
   * observed on a wrapping inline span, so the child needs no special props. */
  children: ReactElement<{ 'aria-describedby'?: string }>
}

function isFocusVisible(el: EventTarget): boolean {
  try {
    return (el as Element).matches(':focus-visible')
  } catch {
    return true
  }
}

interface Placement {
  top: number
  left: number
  below: boolean
  arrowLeft: number
}

/** Hover tip: opens after ~350 ms of hover or at once on keyboard focus; closes on leave, blur or Esc. */
export function Tooltip({
  title,
  body,
  icon,
  placement: preferred = 'top',
  children
}: TooltipProps): ReactElement {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const triggerRef = useRef<HTMLSpanElement | null>(null)
  const tipRef = useRef<HTMLDivElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }, [])
  const close = useCallback(() => {
    clearTimer()
    setOpen(false)
    setPlacement(null)
  }, [clearTimer])

  useEffect(() => clearTimer, [clearTimer])

  useEffect(() => {
    if (!open) return
    // Capture phase: the first Esc only closes the tip, so a surrounding sheet stays open.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.stopPropagation()
      close()
    }
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open, close])

  useLayoutEffect(() => {
    const trigger = triggerRef.current
    const tip = tipRef.current
    if (!open || !trigger || !tip) return
    const r = trigger.getBoundingClientRect()
    const w = tip.offsetWidth
    const h = tip.offsetHeight
    const vw = window.innerWidth
    const vh = window.innerHeight
    const roomAbove = r.top - GAP - h >= EDGE
    const roomBelow = vh - r.bottom - GAP - h >= EDGE
    const below = preferred === 'bottom' ? roomBelow || !roomAbove : !roomAbove && roomBelow
    const top = below ? r.bottom + GAP : r.top - GAP - h
    const centre = r.left + r.width / 2
    const left = Math.max(EDGE, Math.min(centre - w / 2, vw - w - EDGE))
    const arrowLeft = Math.max(12, Math.min(centre - left, w - 12))
    setPlacement({ top: Math.max(EDGE, top), left, below, arrowLeft })
  }, [open, preferred])

  const own = (children.props as { 'aria-describedby'?: string })['aria-describedby']
  const trigger = open
    ? cloneElement(children, { 'aria-describedby': own ? `${own} ${id}` : id })
    : children

  return (
    <>
      <span
        ref={triggerRef}
        className="inline-flex"
        onMouseEnter={() => {
          clearTimer()
          timer.current = setTimeout(() => setOpen(true), OPEN_DELAY_MS)
        }}
        onMouseLeave={close}
        onFocus={(e) => {
          // Keyboard focus only: not mouse clicks or a programmatic focus restore.
          if (!isFocusVisible(e.target)) return
          clearTimer()
          setOpen(true)
        }}
        onBlur={close}
        onClick={close}
      >
        {trigger}
      </span>
      {open
        ? createPortal(
            <div
              ref={tipRef}
              id={id}
              role="tooltip"
              style={{
                position: 'fixed',
                top: placement?.top ?? 0,
                left: placement?.left ?? 0,
                visibility: placement ? 'visible' : 'hidden'
              }}
              className="pointer-events-none z-[1000] w-max max-w-[250px] rounded-[10px] border border-border bg-bg-card px-[11px] py-[9px] text-[12px] leading-[1.4] text-ink shadow-lg"
            >
              <span className="flex items-center gap-1.5 font-semibold">
                {icon ? (
                  <span className="flex size-[13px] shrink-0 items-center justify-center">
                    {icon}
                  </span>
                ) : null}
                <span>{title}</span>
              </span>
              {body ? <span className="mt-0.5 block text-ink-muted">{body}</span> : null}
              <span
                aria-hidden="true"
                data-testid="tooltip-arrow"
                style={{ left: (placement?.arrowLeft ?? 22) - 5 }}
                className={`absolute size-2.5 rotate-45 border-border bg-bg-card ${
                  placement?.below
                    ? '-top-[6px] border-l border-t'
                    : '-bottom-[6px] border-b border-r'
                }`}
              />
            </div>,
            document.body
          )
        : null}
    </>
  )
}
