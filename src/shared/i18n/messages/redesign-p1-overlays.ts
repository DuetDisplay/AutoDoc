import type { UiLanguageCode } from '../../ui-language'

/** The "None of these" hint in the meeting chooser (P1). English is in en.ts. */
export const REDESIGN_P1_KEYS = ['recording.noneOfTheseMeetingsHint'] as const

type RedesignP1Overlay = Record<(typeof REDESIGN_P1_KEYS)[number], string>

export const redesignP1Overlays: Record<Exclude<UiLanguageCode, 'en'>, RedesignP1Overlay> = {
  bg: { 'recording.noneOfTheseMeetingsHint': 'Продължи записа без среща от календара' },
  cs: { 'recording.noneOfTheseMeetingsHint': 'Nahrávat dál bez schůzky z kalendáře' },
  da: { 'recording.noneOfTheseMeetingsHint': 'Fortsæt optagelsen uden et kalendermøde' },
  de: { 'recording.noneOfTheseMeetingsHint': 'Aufnahme ohne Kalendertermin fortsetzen' },
  el: { 'recording.noneOfTheseMeetingsHint': 'Συνέχεια εγγραφής χωρίς συνάντηση ημερολογίου' },
  es: { 'recording.noneOfTheseMeetingsHint': 'Seguir grabando sin una reunión del calendario' },
  et: { 'recording.noneOfTheseMeetingsHint': 'Jätka salvestamist ilma kalendrikoosolekuta' },
  fi: { 'recording.noneOfTheseMeetingsHint': 'Jatka tallennusta ilman kalenterin kokousta' },
  fr: {
    'recording.noneOfTheseMeetingsHint': 'Continuer l’enregistrement sans réunion du calendrier'
  },
  hr: { 'recording.noneOfTheseMeetingsHint': 'Nastavi snimanje bez sastanka iz kalendara' },
  hu: { 'recording.noneOfTheseMeetingsHint': 'Felvétel folytatása naptári értekezlet nélkül' },
  it: {
    'recording.noneOfTheseMeetingsHint': 'Continua a registrare senza una riunione del calendario'
  },
  ja: { 'recording.noneOfTheseMeetingsHint': 'カレンダーの会議に関連付けずに録音を続ける' },
  ko: { 'recording.noneOfTheseMeetingsHint': '캘린더 회의 없이 계속 녹음' },
  lt: { 'recording.noneOfTheseMeetingsHint': 'Tęsti įrašymą be kalendoriaus susitikimo' },
  lv: { 'recording.noneOfTheseMeetingsHint': 'Turpināt ierakstīšanu bez kalendāra sapulces' },
  nl: { 'recording.noneOfTheseMeetingsHint': 'Doorgaan met opnemen zonder agenda-afspraak' },
  pl: { 'recording.noneOfTheseMeetingsHint': 'Nagrywaj dalej bez spotkania z kalendarza' },
  pt: { 'recording.noneOfTheseMeetingsHint': 'Continuar a gravar sem uma reunião do calendário' },
  ro: {
    'recording.noneOfTheseMeetingsHint': 'Continuă înregistrarea fără o întâlnire din calendar'
  },
  ru: { 'recording.noneOfTheseMeetingsHint': 'Продолжить запись без встречи из календаря' },
  sk: { 'recording.noneOfTheseMeetingsHint': 'Pokračovať v nahrávaní bez stretnutia z kalendára' },
  sl: { 'recording.noneOfTheseMeetingsHint': 'Nadaljuj snemanje brez sestanka iz koledarja' },
  sv: { 'recording.noneOfTheseMeetingsHint': 'Fortsätt spela in utan ett kalendermöte' },
  uk: { 'recording.noneOfTheseMeetingsHint': 'Продовжити запис без зустрічі з календаря' },
  'zh-Hans': { 'recording.noneOfTheseMeetingsHint': '继续录制，不关联日历会议' }
}
