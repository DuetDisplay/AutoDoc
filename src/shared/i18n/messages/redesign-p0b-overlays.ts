import type { UiLanguageCode } from '../../ui-language'

/** Calendar source labels for the redesigned meeting rows (P0b). English is in en.ts. */
export const REDESIGN_P0B_KEYS = [
  'calendar.providerLocalOutlook',
  'calendar.providerMacos',
  'calendar.onThisPc',
  'calendar.onThisMac'
] as const

type RedesignP0bOverlay = Record<(typeof REDESIGN_P0B_KEYS)[number], string>

export const redesignP0bOverlays: Record<Exclude<UiLanguageCode, 'en'>, RedesignP0bOverlay> = {
  bg: {
    'calendar.providerLocalOutlook': 'Outlook (класически)',
    'calendar.providerMacos': 'Календар на macOS',
    'calendar.onThisPc': 'на този компютър',
    'calendar.onThisMac': 'на този Mac'
  },
  cs: {
    'calendar.providerLocalOutlook': 'Outlook (klasický)',
    'calendar.providerMacos': 'Kalendář macOS',
    'calendar.onThisPc': 'v tomto počítači',
    'calendar.onThisMac': 'v tomto Macu'
  },
  da: {
    'calendar.providerLocalOutlook': 'Outlook (klassisk)',
    'calendar.providerMacos': 'macOS Kalender',
    'calendar.onThisPc': 'på denne pc',
    'calendar.onThisMac': 'på denne Mac'
  },
  de: {
    'calendar.providerLocalOutlook': 'Outlook (Classic)',
    'calendar.providerMacos': 'macOS-Kalender',
    'calendar.onThisPc': 'auf diesem PC',
    'calendar.onThisMac': 'auf diesem Mac'
  },
  el: {
    'calendar.providerLocalOutlook': 'Outlook (κλασικό)',
    'calendar.providerMacos': 'Ημερολόγιο macOS',
    'calendar.onThisPc': 'σε αυτόν τον υπολογιστή',
    'calendar.onThisMac': 'σε αυτό το Mac'
  },
  es: {
    'calendar.providerLocalOutlook': 'Outlook (clásico)',
    'calendar.providerMacos': 'Calendario de macOS',
    'calendar.onThisPc': 'en este PC',
    'calendar.onThisMac': 'en este Mac'
  },
  et: {
    'calendar.providerLocalOutlook': 'Outlook (klassikaline)',
    'calendar.providerMacos': 'macOS-i kalender',
    'calendar.onThisPc': 'selles arvutis',
    'calendar.onThisMac': 'selles Macis'
  },
  fi: {
    'calendar.providerLocalOutlook': 'Outlook (perinteinen)',
    'calendar.providerMacos': 'macOS-kalenteri',
    'calendar.onThisPc': 'tällä tietokoneella',
    'calendar.onThisMac': 'tällä Macilla'
  },
  fr: {
    'calendar.providerLocalOutlook': 'Outlook (classic)',
    'calendar.providerMacos': 'Calendrier macOS',
    'calendar.onThisPc': 'sur ce PC',
    'calendar.onThisMac': 'sur ce Mac'
  },
  hr: {
    'calendar.providerLocalOutlook': 'Outlook (klasični)',
    'calendar.providerMacos': 'Kalendar macOS',
    'calendar.onThisPc': 'na ovom računalu',
    'calendar.onThisMac': 'na ovom Macu'
  },
  hu: {
    'calendar.providerLocalOutlook': 'Outlook (klasszikus)',
    'calendar.providerMacos': 'macOS Naptár',
    'calendar.onThisPc': 'ezen a gépen',
    'calendar.onThisMac': 'ezen a Macen'
  },
  it: {
    'calendar.providerLocalOutlook': 'Outlook (classico)',
    'calendar.providerMacos': 'Calendario macOS',
    'calendar.onThisPc': 'su questo PC',
    'calendar.onThisMac': 'su questo Mac'
  },
  ja: {
    'calendar.providerLocalOutlook': 'Outlook (classic)',
    'calendar.providerMacos': 'macOS カレンダー',
    'calendar.onThisPc': 'このPC上',
    'calendar.onThisMac': 'このMac上'
  },
  ko: {
    'calendar.providerLocalOutlook': 'Outlook(클래식)',
    'calendar.providerMacos': 'macOS 캘린더',
    'calendar.onThisPc': '이 PC에서',
    'calendar.onThisMac': '이 Mac에서'
  },
  lt: {
    'calendar.providerLocalOutlook': 'Outlook (klasikinis)',
    'calendar.providerMacos': '„macOS“ kalendorius',
    'calendar.onThisPc': 'šiame kompiuteryje',
    'calendar.onThisMac': 'šiame „Mac“ kompiuteryje'
  },
  lv: {
    'calendar.providerLocalOutlook': 'Outlook (klasiskais)',
    'calendar.providerMacos': 'macOS kalendārs',
    'calendar.onThisPc': 'šajā datorā',
    'calendar.onThisMac': 'šajā Mac datorā'
  },
  nl: {
    'calendar.providerLocalOutlook': 'Outlook (klassiek)',
    'calendar.providerMacos': 'macOS Agenda',
    'calendar.onThisPc': 'op deze pc',
    'calendar.onThisMac': 'op deze Mac'
  },
  pl: {
    'calendar.providerLocalOutlook': 'Outlook (klasyczny)',
    'calendar.providerMacos': 'Kalendarz macOS',
    'calendar.onThisPc': 'na tym komputerze',
    'calendar.onThisMac': 'na tym Macu'
  },
  pt: {
    'calendar.providerLocalOutlook': 'Outlook (clássico)',
    'calendar.providerMacos': 'Calendário do macOS',
    'calendar.onThisPc': 'neste PC',
    'calendar.onThisMac': 'neste Mac'
  },
  ro: {
    'calendar.providerLocalOutlook': 'Outlook (clasic)',
    'calendar.providerMacos': 'Calendar macOS',
    'calendar.onThisPc': 'pe acest PC',
    'calendar.onThisMac': 'pe acest Mac'
  },
  ru: {
    'calendar.providerLocalOutlook': 'Outlook (классический)',
    'calendar.providerMacos': 'Календарь macOS',
    'calendar.onThisPc': 'на этом ПК',
    'calendar.onThisMac': 'на этом Mac'
  },
  sk: {
    'calendar.providerLocalOutlook': 'Outlook (klasický)',
    'calendar.providerMacos': 'Kalendár macOS',
    'calendar.onThisPc': 'v tomto počítači',
    'calendar.onThisMac': 'v tomto Macu'
  },
  sl: {
    'calendar.providerLocalOutlook': 'Outlook (klasični)',
    'calendar.providerMacos': 'Koledar macOS',
    'calendar.onThisPc': 'v tem računalniku',
    'calendar.onThisMac': 'v tem Macu'
  },
  sv: {
    'calendar.providerLocalOutlook': 'Outlook (klassisk)',
    'calendar.providerMacos': 'macOS Kalender',
    'calendar.onThisPc': 'på den här datorn',
    'calendar.onThisMac': 'på den här Macen'
  },
  uk: {
    'calendar.providerLocalOutlook': 'Outlook (класичний)',
    'calendar.providerMacos': 'Календар macOS',
    'calendar.onThisPc': 'на цьому ПК',
    'calendar.onThisMac': 'на цьому Mac'
  },
  'zh-Hans': {
    'calendar.providerLocalOutlook': 'Outlook (classic)',
    'calendar.providerMacos': 'macOS 日历',
    'calendar.onThisPc': '在此电脑上',
    'calendar.onThisMac': '在此 Mac 上'
  }
}
