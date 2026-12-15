import { useT } from '../services/i18n'

/** The four-point sparkle the "New" markers share. Decorative, so hidden from assistive tech. */
function Sparkle({
  className = '',
  twinkle = false
}: {
  className?: string
  /** Twinkle once when it appears. Ignored when the user prefers reduced motion. */
  twinkle?: boolean
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={`${twinkle && !prefersReducedMotion() ? 'new-sparkle--twinkle ' : ''}${className}`}
    >
      <path d="M12 2c.5 4.8 2.7 7.5 8 10-5.3 2.5-7.5 5.2-8 10-.5-4.8-2.7-7.5-8-10 5.3-2.5 7.5-5.2 8-10Z" />
    </svg>
  )
}

/** Whether the user asked the system for less motion. Animation classes are left off then. */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

const SIZES = {
  large: { box: 'gap-1.5 py-1 pl-2.5 pr-[13px] text-[13px]', glyph: 'size-3.5' },
  small: { box: 'gap-1 py-0.5 pl-1.5 pr-2 text-[11px]', glyph: 'size-3' }
} as const

/**
 * The "New" pill: a soft sage-to-gold gradient with a sparkle. Text, not colour, carries the
 * meaning. It never loops. `animate` plays one shimmer sweep across it and one twinkle of the
 * sparkle when it appears; leave it off where the pill should stay quiet (Settings). With reduced
 * motion the animation classes are not rendered at all, and the stylesheet also stops them.
 */
export function NewPill({
  size = 'small',
  animate = false,
  className = ''
}: {
  size?: 'small' | 'large'
  animate?: boolean
  className?: string
}) {
  const t = useT()
  const moves = animate && !prefersReducedMotion()
  return (
    <span
      data-new-pill
      className={`new-pill inline-flex shrink-0 items-center rounded-full font-sans font-semibold leading-tight ${SIZES[size].box} ${moves ? 'new-pill--shimmer' : ''} ${className}`}
    >
      <Sparkle className={SIZES[size].glyph} twinkle={moves} />
      {t('ui.new')}
    </span>
  )
}
