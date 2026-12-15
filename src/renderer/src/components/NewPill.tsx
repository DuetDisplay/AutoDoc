import { useT } from '../services/i18n'

/** The sage "New" sparkle pill. Text, not colour, carries the meaning. */
export function NewPill({
  size = 'small',
  className = ''
}: {
  size?: 'small' | 'large'
  className?: string
}) {
  const t = useT()
  const sizing =
    size === 'large'
      ? 'gap-1.5 py-1 pl-2.5 pr-[13px] text-[13px]'
      : 'gap-1 py-0.5 pl-1.5 pr-2 text-[11px]'
  return (
    <span
      data-new-pill
      className={`inline-flex shrink-0 items-center rounded-full border border-sage/35 font-sans font-semibold leading-tight text-sage-dark ${sizing} ${className}`}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="currentColor"
        className={size === 'large' ? 'size-3.5' : 'size-3'}
      >
        <path d="M12 2c.5 4.8 2.7 7.5 8 10-5.3 2.5-7.5 5.2-8 10-.5-4.8-2.7-7.5-8-10 5.3-2.5 7.5-5.2 8-10Z" />
      </svg>
      {t('ui.new')}
    </span>
  )
}
