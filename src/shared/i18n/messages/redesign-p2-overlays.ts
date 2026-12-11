import type { UiLanguageCode } from '../../ui-language'

/** "Always pick it" for repeating meetings: the follow-up banner and the pin on Upcoming cards (P2). English is in en.ts. */
export const REDESIGN_P2_KEYS = [
  'recording.alwaysPickTitle',
  'recording.alwaysPickBody',
  'recording.alwaysPickYes',
  'recording.alwaysPickNo',
  'upcoming.pickedAutoTipTitle',
  'upcoming.pickedAutoTipBody',
  'upcoming.pickedAutoLabel',
  'upcoming.stopPickingAutomatically',
  'upcoming.stopPickingFailed'
] as const

type RedesignP2Overlay = Record<(typeof REDESIGN_P2_KEYS)[number], string>

export const redesignP2Overlays: Record<Exclude<UiLanguageCode, 'en'>, RedesignP2Overlay> = {
  bg: {
    'recording.alwaysPickTitle': 'Записване на „{title}“',
    'recording.alwaysPickBody':
      'Тя се повтаря. Да се избира ли автоматично, когато се припокрива с друга среща?',
    'recording.alwaysPickYes': 'Избирай винаги',
    'recording.alwaysPickNo': 'Питай всеки път',
    'upcoming.pickedAutoTipTitle': 'Избрана автоматично',
    'upcoming.pickedAutoTipBody':
      'Когато тази среща се припокрива с друга, AutoDoc я избира, без да пита.',
    'upcoming.pickedAutoLabel': 'Избира се автоматично при припокриващи се срещи',
    'upcoming.stopPickingAutomatically': 'Спри автоматичния избор',
    'upcoming.stopPickingFailed': 'Срещата не можа да се обнови. Опитайте отново.'
  },
  cs: {
    'recording.alwaysPickTitle': 'Nahrávání „{title}“',
    'recording.alwaysPickBody':
      'Schůzka se opakuje. Vybírat ji automaticky, když se překrývá s jinou schůzkou?',
    'recording.alwaysPickYes': 'Vždy ji vybrat',
    'recording.alwaysPickNo': 'Ptát se pokaždé',
    'upcoming.pickedAutoTipTitle': 'Vybráno automaticky',
    'upcoming.pickedAutoTipBody':
      'Když se tato schůzka překrývá s jinou, AutoDoc ji vybere bez ptaní.',
    'upcoming.pickedAutoLabel': 'Při překrytí schůzek se vybírá automaticky',
    'upcoming.stopPickingAutomatically': 'Přestat vybírat automaticky',
    'upcoming.stopPickingFailed': 'Tuto schůzku se nepodařilo upravit. Zkuste to znovu.'
  },
  da: {
    'recording.alwaysPickTitle': 'Optager „{title}“',
    'recording.alwaysPickBody':
      'Mødet gentages. Skal det vælges automatisk, når det overlapper et andet møde?',
    'recording.alwaysPickYes': 'Vælg det altid',
    'recording.alwaysPickNo': 'Spørg hver gang',
    'upcoming.pickedAutoTipTitle': 'Valgt automatisk',
    'upcoming.pickedAutoTipBody':
      'Når dette møde overlapper et andet, vælger AutoDoc det uden at spørge.',
    'upcoming.pickedAutoLabel': 'Vælges automatisk, når møder overlapper',
    'upcoming.stopPickingAutomatically': 'Stop automatisk valg',
    'upcoming.stopPickingFailed': 'Mødet kunne ikke opdateres. Prøv igen.'
  },
  de: {
    'recording.alwaysPickTitle': '„{title}“ wird aufgenommen',
    'recording.alwaysPickBody':
      'Der Termin wiederholt sich. Automatisch auswählen, wenn er sich mit einem anderen Termin überschneidet?',
    'recording.alwaysPickYes': 'Immer auswählen',
    'recording.alwaysPickNo': 'Jedes Mal fragen',
    'upcoming.pickedAutoTipTitle': 'Automatisch ausgewählt',
    'upcoming.pickedAutoTipBody':
      'Wenn sich dieser Termin mit einem anderen überschneidet, wählt AutoDoc ihn ohne Nachfrage aus.',
    'upcoming.pickedAutoLabel': 'Wird bei überschneidenden Terminen automatisch ausgewählt',
    'upcoming.stopPickingAutomatically': 'Automatische Auswahl beenden',
    'upcoming.stopPickingFailed':
      'Dieser Termin konnte nicht aktualisiert werden. Bitte versuche es erneut.'
  },
  el: {
    'recording.alwaysPickTitle': 'Εγγραφή «{title}»',
    'recording.alwaysPickBody':
      'Η συνάντηση επαναλαμβάνεται. Να επιλέγεται αυτόματα όταν επικαλύπτεται με άλλη συνάντηση;',
    'recording.alwaysPickYes': 'Πάντα αυτή',
    'recording.alwaysPickNo': 'Ρώτα κάθε φορά',
    'upcoming.pickedAutoTipTitle': 'Επιλέχθηκε αυτόματα',
    'upcoming.pickedAutoTipBody':
      'Όταν αυτή η συνάντηση επικαλύπτεται με άλλη, το AutoDoc την επιλέγει χωρίς να ρωτήσει.',
    'upcoming.pickedAutoLabel': 'Επιλέγεται αυτόματα όταν οι συναντήσεις επικαλύπτονται',
    'upcoming.stopPickingAutomatically': 'Διακοπή αυτόματης επιλογής',
    'upcoming.stopPickingFailed': 'Δεν ήταν δυνατή η ενημέρωση αυτής της σύσκεψης. Δοκιμάστε ξανά.'
  },
  es: {
    'recording.alwaysPickTitle': 'Grabando “{title}”',
    'recording.alwaysPickBody':
      'Se repite. ¿Elegirla automáticamente cuando coincida con otra reunión?',
    'recording.alwaysPickYes': 'Elegirla siempre',
    'recording.alwaysPickNo': 'Preguntar cada vez',
    'upcoming.pickedAutoTipTitle': 'Elegida automáticamente',
    'upcoming.pickedAutoTipBody':
      'Cuando esta reunión coincide con otra, AutoDoc la elige sin preguntar.',
    'upcoming.pickedAutoLabel': 'Se elige automáticamente cuando las reuniones coinciden',
    'upcoming.stopPickingAutomatically': 'Dejar de elegir automáticamente',
    'upcoming.stopPickingFailed': 'No se pudo actualizar esta reunión. Inténtalo de nuevo.'
  },
  et: {
    'recording.alwaysPickTitle': 'Salvestan „{title}“',
    'recording.alwaysPickBody':
      'See kordub. Kas valida see automaatselt, kui see kattub mõne teise kohtumisega?',
    'recording.alwaysPickYes': 'Vali alati',
    'recording.alwaysPickNo': 'Küsi iga kord',
    'upcoming.pickedAutoTipTitle': 'Valitud automaatselt',
    'upcoming.pickedAutoTipBody':
      'Kui see kohtumine kattub mõnega teisega, valib AutoDoc selle küsimata.',
    'upcoming.pickedAutoLabel': 'Valitakse automaatselt, kui kohtumised kattuvad',
    'upcoming.stopPickingAutomatically': 'Lõpeta automaatne valimine',
    'upcoming.stopPickingFailed': 'Selle koosoleku värskendamine ebaõnnestus. Proovige uuesti.'
  },
  fi: {
    'recording.alwaysPickTitle': 'Nauhoitetaan ”{title}”',
    'recording.alwaysPickBody':
      'Kokous toistuu. Valitaanko se automaattisesti, kun se menee päällekkäin toisen kokouksen kanssa?',
    'recording.alwaysPickYes': 'Valitse aina',
    'recording.alwaysPickNo': 'Kysy joka kerta',
    'upcoming.pickedAutoTipTitle': 'Valittu automaattisesti',
    'upcoming.pickedAutoTipBody':
      'Kun tämä kokous menee päällekkäin toisen kanssa, AutoDoc valitsee sen kysymättä.',
    'upcoming.pickedAutoLabel': 'Valitaan automaattisesti, kun kokoukset menevät päällekkäin',
    'upcoming.stopPickingAutomatically': 'Lopeta automaattinen valinta',
    'upcoming.stopPickingFailed': 'Tämän kokouksen päivittäminen epäonnistui. Yritä uudelleen.'
  },
  fr: {
    'recording.alwaysPickTitle': 'Enregistrement de « {title} »',
    'recording.alwaysPickBody':
      'Elle se répète. La choisir automatiquement quand elle chevauche une autre réunion ?',
    'recording.alwaysPickYes': 'Toujours la choisir',
    'recording.alwaysPickNo': 'Demander à chaque fois',
    'upcoming.pickedAutoTipTitle': 'Choisie automatiquement',
    'upcoming.pickedAutoTipBody':
      'Quand cette réunion chevauche une autre, AutoDoc la choisit sans demander.',
    'upcoming.pickedAutoLabel': 'Choisie automatiquement quand des réunions se chevauchent',
    'upcoming.stopPickingAutomatically': 'Arrêter le choix automatique',
    'upcoming.stopPickingFailed': 'Impossible de mettre à jour cette réunion. Réessayez.'
  },
  hr: {
    'recording.alwaysPickTitle': 'Snimanje „{title}”',
    'recording.alwaysPickBody':
      'Sastanak se ponavlja. Odabrati ga automatski kad se preklapa s drugim sastankom?',
    'recording.alwaysPickYes': 'Uvijek ga odaberi',
    'recording.alwaysPickNo': 'Pitaj svaki put',
    'upcoming.pickedAutoTipTitle': 'Odabrano automatski',
    'upcoming.pickedAutoTipBody':
      'Kad se ovaj sastanak preklapa s drugim, AutoDoc ga odabire bez pitanja.',
    'upcoming.pickedAutoLabel': 'Automatski se odabire kad se sastanci preklapaju',
    'upcoming.stopPickingAutomatically': 'Prestani automatski birati',
    'upcoming.stopPickingFailed': 'Ovaj sastanak nije moguće ažurirati. Pokušajte ponovno.'
  },
  hu: {
    'recording.alwaysPickTitle': '„{title}” felvétele',
    'recording.alwaysPickBody':
      'Ismétlődik. Automatikusan kiválasszuk, ha ütközik egy másik értekezlettel?',
    'recording.alwaysPickYes': 'Mindig ezt',
    'recording.alwaysPickNo': 'Mindig kérdezzen',
    'upcoming.pickedAutoTipTitle': 'Automatikusan kiválasztva',
    'upcoming.pickedAutoTipBody':
      'Ha ez az értekezlet ütközik egy másikkal, az AutoDoc kérdés nélkül ezt választja.',
    'upcoming.pickedAutoLabel': 'Ütköző értekezleteknél automatikusan kiválasztva',
    'upcoming.stopPickingAutomatically': 'Automatikus választás leállítása',
    'upcoming.stopPickingFailed': 'Nem sikerült frissíteni ezt az értekezletet. Próbálja újra.'
  },
  it: {
    'recording.alwaysPickTitle': 'Registrazione di “{title}”',
    'recording.alwaysPickBody':
      'Si ripete. Sceglierla automaticamente quando si sovrappone a un’altra riunione?',
    'recording.alwaysPickYes': 'Scegli sempre',
    'recording.alwaysPickNo': 'Chiedi ogni volta',
    'upcoming.pickedAutoTipTitle': 'Scelta automaticamente',
    'upcoming.pickedAutoTipBody':
      'Quando questa riunione si sovrappone a un’altra, AutoDoc la sceglie senza chiedere.',
    'upcoming.pickedAutoLabel': 'Scelta automaticamente quando le riunioni si sovrappongono',
    'upcoming.stopPickingAutomatically': 'Smetti di scegliere automaticamente',
    'upcoming.stopPickingFailed': 'Impossibile aggiornare questa riunione. Riprova.'
  },
  ja: {
    'recording.alwaysPickTitle': '「{title}」を録音中',
    'recording.alwaysPickBody':
      'この会議は繰り返されます。ほかの会議と重なったとき、自動で選びますか？',
    'recording.alwaysPickYes': '常に選ぶ',
    'recording.alwaysPickNo': '毎回確認',
    'upcoming.pickedAutoTipTitle': '自動で選択',
    'upcoming.pickedAutoTipBody':
      'この会議がほかの会議と重なると、AutoDoc は確認なしでこちらを選びます。',
    'upcoming.pickedAutoLabel': '会議が重なったとき自動で選択',
    'upcoming.stopPickingAutomatically': '自動選択を停止',
    'upcoming.stopPickingFailed': 'この会議を更新できませんでした。もう一度お試しください。'
  },
  ko: {
    'recording.alwaysPickTitle': '“{title}” 녹음 중',
    'recording.alwaysPickBody': '반복되는 회의입니다. 다른 회의와 겹칠 때 자동으로 선택할까요?',
    'recording.alwaysPickYes': '항상 선택',
    'recording.alwaysPickNo': '매번 묻기',
    'upcoming.pickedAutoTipTitle': '자동 선택됨',
    'upcoming.pickedAutoTipBody': '이 회의가 다른 회의와 겹치면 AutoDoc이 묻지 않고 선택합니다.',
    'upcoming.pickedAutoLabel': '회의가 겹칠 때 자동 선택됨',
    'upcoming.stopPickingAutomatically': '자동 선택 중지',
    'upcoming.stopPickingFailed': '이 회의를 업데이트하지 못했습니다. 다시 시도하세요.'
  },
  lt: {
    'recording.alwaysPickTitle': 'Įrašomas „{title}“',
    'recording.alwaysPickBody':
      'Susitikimas kartojasi. Ar rinktis jį automatiškai, kai sutampa su kitu susitikimu?',
    'recording.alwaysPickYes': 'Visada rinktis',
    'recording.alwaysPickNo': 'Klausti kaskart',
    'upcoming.pickedAutoTipTitle': 'Pasirinkta automatiškai',
    'upcoming.pickedAutoTipBody':
      'Kai šis susitikimas sutampa su kitu, AutoDoc jį pasirenka be klausimų.',
    'upcoming.pickedAutoLabel': 'Pasirenkama automatiškai, kai susitikimai sutampa',
    'upcoming.stopPickingAutomatically': 'Nebesirinkti automatiškai',
    'upcoming.stopPickingFailed': 'Nepavyko atnaujinti šio susitikimo. Bandykite dar kartą.'
  },
  lv: {
    'recording.alwaysPickTitle': 'Tiek ierakstīta “{title}”',
    'recording.alwaysPickBody':
      'Sapulce atkārtojas. Vai izvēlēties to automātiski, kad tā pārklājas ar citu sapulci?',
    'recording.alwaysPickYes': 'Vienmēr izvēlēties',
    'recording.alwaysPickNo': 'Jautāt katru reizi',
    'upcoming.pickedAutoTipTitle': 'Izvēlēta automātiski',
    'upcoming.pickedAutoTipBody':
      'Kad šī sapulce pārklājas ar citu, AutoDoc to izvēlas bez jautāšanas.',
    'upcoming.pickedAutoLabel': 'Tiek izvēlēta automātiski, kad sapulces pārklājas',
    'upcoming.stopPickingAutomatically': 'Pārtraukt automātisko izvēli',
    'upcoming.stopPickingFailed': 'Neizdevās atjaunināt šo sanāksmi. Mēģiniet vēlreiz.'
  },
  nl: {
    'recording.alwaysPickTitle': '“{title}” wordt opgenomen',
    'recording.alwaysPickBody':
      'De afspraak herhaalt zich. Automatisch kiezen als die overlapt met een andere afspraak?',
    'recording.alwaysPickYes': 'Altijd kiezen',
    'recording.alwaysPickNo': 'Elke keer vragen',
    'upcoming.pickedAutoTipTitle': 'Automatisch gekozen',
    'upcoming.pickedAutoTipBody':
      'Als deze afspraak overlapt met een andere, kiest AutoDoc die zonder te vragen.',
    'upcoming.pickedAutoLabel': 'Automatisch gekozen bij overlappende afspraken',
    'upcoming.stopPickingAutomatically': 'Niet meer automatisch kiezen',
    'upcoming.stopPickingFailed':
      'Deze vergadering kon niet worden bijgewerkt. Probeer het opnieuw.'
  },
  pl: {
    'recording.alwaysPickTitle': 'Nagrywanie „{title}”',
    'recording.alwaysPickBody':
      'Spotkanie się powtarza. Wybierać je automatycznie, gdy nakłada się na inne spotkanie?',
    'recording.alwaysPickYes': 'Zawsze wybieraj',
    'recording.alwaysPickNo': 'Pytaj za każdym razem',
    'upcoming.pickedAutoTipTitle': 'Wybrano automatycznie',
    'upcoming.pickedAutoTipBody':
      'Gdy to spotkanie nakłada się na inne, AutoDoc wybiera je bez pytania.',
    'upcoming.pickedAutoLabel': 'Wybierane automatycznie, gdy spotkania się nakładają',
    'upcoming.stopPickingAutomatically': 'Przestań wybierać automatycznie',
    'upcoming.stopPickingFailed': 'Nie udało się zaktualizować tego spotkania. Spróbuj ponownie.'
  },
  pt: {
    'recording.alwaysPickTitle': 'A gravar “{title}”',
    'recording.alwaysPickBody':
      'Repete-se. Escolhê-la automaticamente quando se sobrepõe a outra reunião?',
    'recording.alwaysPickYes': 'Escolher sempre',
    'recording.alwaysPickNo': 'Perguntar sempre',
    'upcoming.pickedAutoTipTitle': 'Escolhida automaticamente',
    'upcoming.pickedAutoTipBody':
      'Quando esta reunião se sobrepõe a outra, o AutoDoc escolhe-a sem perguntar.',
    'upcoming.pickedAutoLabel': 'Escolhida automaticamente quando as reuniões se sobrepõem',
    'upcoming.stopPickingAutomatically': 'Parar de escolher automaticamente',
    'upcoming.stopPickingFailed': 'Não foi possível atualizar esta reunião. Tente novamente.'
  },
  ro: {
    'recording.alwaysPickTitle': 'Se înregistrează „{title}”',
    'recording.alwaysPickBody':
      'Se repetă. Să fie aleasă automat când se suprapune cu o altă întâlnire?',
    'recording.alwaysPickYes': 'Alege-o mereu',
    'recording.alwaysPickNo': 'Întreabă de fiecare dată',
    'upcoming.pickedAutoTipTitle': 'Aleasă automat',
    'upcoming.pickedAutoTipBody':
      'Când această întâlnire se suprapune cu alta, AutoDoc o alege fără să întrebe.',
    'upcoming.pickedAutoLabel': 'Aleasă automat când întâlnirile se suprapun',
    'upcoming.stopPickingAutomatically': 'Oprește alegerea automată',
    'upcoming.stopPickingFailed': 'Nu am putut actualiza această întâlnire. Încearcă din nou.'
  },
  ru: {
    'recording.alwaysPickTitle': 'Идёт запись «{title}»',
    'recording.alwaysPickBody':
      'Встреча повторяется. Выбирать её автоматически, когда она пересекается с другой встречей?',
    'recording.alwaysPickYes': 'Всегда выбирать',
    'recording.alwaysPickNo': 'Спрашивать каждый раз',
    'upcoming.pickedAutoTipTitle': 'Выбрано автоматически',
    'upcoming.pickedAutoTipBody':
      'Когда эта встреча пересекается с другой, AutoDoc выбирает её без вопросов.',
    'upcoming.pickedAutoLabel': 'Выбирается автоматически при пересечении встреч',
    'upcoming.stopPickingAutomatically': 'Больше не выбирать автоматически',
    'upcoming.stopPickingFailed': 'Не удалось обновить эту встречу. Повторите попытку.'
  },
  sk: {
    'recording.alwaysPickTitle': 'Nahrávanie „{title}“',
    'recording.alwaysPickBody':
      'Stretnutie sa opakuje. Vyberať ho automaticky, keď sa prekrýva s iným stretnutím?',
    'recording.alwaysPickYes': 'Vždy ho vybrať',
    'recording.alwaysPickNo': 'Pýtať sa vždy',
    'upcoming.pickedAutoTipTitle': 'Vybrané automaticky',
    'upcoming.pickedAutoTipBody':
      'Keď sa toto stretnutie prekrýva s iným, AutoDoc ho vyberie bez pýtania.',
    'upcoming.pickedAutoLabel': 'Pri prekrývaní stretnutí sa vyberá automaticky',
    'upcoming.stopPickingAutomatically': 'Prestať vyberať automaticky',
    'upcoming.stopPickingFailed': 'Túto schôdzu sa nepodarilo aktualizovať. Skúste to znova.'
  },
  sl: {
    'recording.alwaysPickTitle': 'Snemanje „{title}“',
    'recording.alwaysPickBody':
      'Sestanek se ponavlja. Ga izberem samodejno, ko se prekriva z drugim sestankom?',
    'recording.alwaysPickYes': 'Vedno ga izberi',
    'recording.alwaysPickNo': 'Vprašaj vsakič',
    'upcoming.pickedAutoTipTitle': 'Izbrano samodejno',
    'upcoming.pickedAutoTipBody':
      'Ko se ta sestanek prekriva z drugim, ga AutoDoc izbere brez spraševanja.',
    'upcoming.pickedAutoLabel': 'Samodejno izbrano, ko se sestanki prekrivajo',
    'upcoming.stopPickingAutomatically': 'Ustavi samodejno izbiranje',
    'upcoming.stopPickingFailed': 'Tega sestanka ni bilo mogoče posodobiti. Poskusite znova.'
  },
  sv: {
    'recording.alwaysPickTitle': 'Spelar in ”{title}”',
    'recording.alwaysPickBody':
      'Mötet upprepas. Ska det väljas automatiskt när det överlappar ett annat möte?',
    'recording.alwaysPickYes': 'Välj alltid',
    'recording.alwaysPickNo': 'Fråga varje gång',
    'upcoming.pickedAutoTipTitle': 'Valt automatiskt',
    'upcoming.pickedAutoTipBody':
      'När det här mötet överlappar ett annat väljer AutoDoc det utan att fråga.',
    'upcoming.pickedAutoLabel': 'Väljs automatiskt när möten överlappar',
    'upcoming.stopPickingAutomatically': 'Sluta välja automatiskt',
    'upcoming.stopPickingFailed': 'Det gick inte att uppdatera mötet. Försök igen.'
  },
  uk: {
    'recording.alwaysPickTitle': 'Триває запис «{title}»',
    'recording.alwaysPickBody':
      'Зустріч повторюється. Вибирати її автоматично, коли вона перетинається з іншою зустріччю?',
    'recording.alwaysPickYes': 'Завжди вибирати',
    'recording.alwaysPickNo': 'Питати щоразу',
    'upcoming.pickedAutoTipTitle': 'Вибрано автоматично',
    'upcoming.pickedAutoTipBody':
      'Коли ця зустріч перетинається з іншою, AutoDoc вибирає її без запитань.',
    'upcoming.pickedAutoLabel': 'Вибирається автоматично, коли зустрічі перетинаються',
    'upcoming.stopPickingAutomatically': 'Більше не вибирати автоматично',
    'upcoming.stopPickingFailed': 'Не вдалося оновити цю зустріч. Спробуйте ще раз.'
  },
  'zh-Hans': {
    'recording.alwaysPickTitle': '正在录制“{title}”',
    'recording.alwaysPickBody': '此会议会重复。与其他会议重叠时自动选择它吗？',
    'recording.alwaysPickYes': '始终选择',
    'recording.alwaysPickNo': '每次询问',
    'upcoming.pickedAutoTipTitle': '已自动选择',
    'upcoming.pickedAutoTipBody': '当此会议与其他会议重叠时，AutoDoc 会直接选择它，不再询问。',
    'upcoming.pickedAutoLabel': '会议重叠时自动选择',
    'upcoming.stopPickingAutomatically': '停止自动选择',
    'upcoming.stopPickingFailed': '无法更新此会议。请重试。'
  }
}
