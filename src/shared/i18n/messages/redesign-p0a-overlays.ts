import type { UiLanguageCode } from '../../ui-language'

type RedesignP0aOverlay = {
  'common.tryAgain': string
}

// A missing language or key fails typecheck.
export const redesignP0aOverlays = {
  bg: { 'common.tryAgain': 'Опитай отново' },
  cs: { 'common.tryAgain': 'Zkusit znovu' },
  da: { 'common.tryAgain': 'Prøv igen' },
  de: { 'common.tryAgain': 'Erneut versuchen' },
  el: { 'common.tryAgain': 'Δοκιμάστε ξανά' },
  es: { 'common.tryAgain': 'Intentar de nuevo' },
  et: { 'common.tryAgain': 'Proovi uuesti' },
  fi: { 'common.tryAgain': 'Yritä uudelleen' },
  fr: { 'common.tryAgain': 'Réessayer' },
  hr: { 'common.tryAgain': 'Pokušaj opet' },
  hu: { 'common.tryAgain': 'Próbálkozzon újra' },
  it: { 'common.tryAgain': 'Riprova' },
  ja: { 'common.tryAgain': '再試行' },
  ko: { 'common.tryAgain': '다시 시도' },
  lt: { 'common.tryAgain': 'Bandyti dar kartą' },
  lv: { 'common.tryAgain': 'Mēģināt vēlreiz' },
  nl: { 'common.tryAgain': 'Opnieuw proberen' },
  pl: { 'common.tryAgain': 'Spróbuj ponownie' },
  pt: { 'common.tryAgain': 'Tentar novamente' },
  ro: { 'common.tryAgain': 'Încearcă din nou' },
  ru: { 'common.tryAgain': 'Повторить' },
  sk: { 'common.tryAgain': 'Skúsiť znovu' },
  sl: { 'common.tryAgain': 'Poskusi znova' },
  sv: { 'common.tryAgain': 'Försök igen' },
  uk: { 'common.tryAgain': 'Повторити' },
  'zh-Hans': { 'common.tryAgain': '重试' }
} satisfies Record<Exclude<UiLanguageCode, 'en'>, RedesignP0aOverlay>
