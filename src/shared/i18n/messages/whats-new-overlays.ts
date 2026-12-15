import type { UiLanguageCode } from '../../ui-language'

/** "What's new" sidebar entry, release card and 1.3.6 highlights. English is in en.ts. */
export const WHATS_NEW_KEYS = [
  'nav.whatsNew',
  'whatsNew.title',
  'whatsNew.cardTitle',
  'whatsNew.releaseHeading',
  'whatsNew.allReleaseNotes',
  'whatsNew.releaseNotes',
  'whatsNew.openUpcoming',
  'whatsNew.contributedBy',
  'whatsNew.v136CalendarChoiceTitle',
  'whatsNew.v136CalendarChoiceBody',
  'whatsNew.v136MacosCalendarTitle',
  'whatsNew.v136MacosCalendarBody',
  'whatsNew.v136OutlookClassicTitle',
  'whatsNew.v136OutlookClassicBody',
  'whatsNew.v136MeetingChooserTitle',
  'whatsNew.v136MeetingChooserBody',
  'whatsNew.v136UpcomingTitle',
  'whatsNew.v136UpcomingBody'
] as const

type WhatsNewOverlay = Record<(typeof WHATS_NEW_KEYS)[number], string>

// A missing language or key fails typecheck.
export const whatsNewOverlays: Record<Exclude<UiLanguageCode, 'en'>, WhatsNewOverlay> = {
  ko: {
    'nav.whatsNew': '새로운 기능',
    'whatsNew.title': 'AutoDoc의 새로운 기능',
    'whatsNew.cardTitle': 'AutoDoc {version}의 새로운 기능',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'GitHub의 전체 변경 내역',
    'whatsNew.releaseNotes': '릴리스 노트',
    'whatsNew.openUpcoming': '예정 열기',
    'whatsNew.contributedBy': '{name} 님이 기여했습니다',
    'whatsNew.v136CalendarChoiceTitle': '캘린더 선택',
    'whatsNew.v136CalendarChoiceBody': 'AutoDoc이 회의를 가져올 Google 캘린더를 선택하세요.',
    'whatsNew.v136MacosCalendarTitle': 'macOS 캘린더',
    'whatsNew.v136MacosCalendarBody':
      'iCloud, Exchange 등 캘린더 앱에 이미 있는 캘린더를 추가하세요.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook(클래식)',
    'whatsNew.v136OutlookClassicBody': '로그인 없이 이 PC의 Outlook에서 바로 회의를 가져옵니다.',
    'whatsNew.v136MeetingChooserTitle': '어느 회의인가요?',
    'whatsNew.v136MeetingChooserBody':
      '회의가 겹치면 AutoDoc이 참석 중인 회의를 묻습니다. 반복 회의는 자동으로 선택할 수 있습니다.',
    'whatsNew.v136UpcomingTitle': '더 보기 쉬워진 예정',
    'whatsNew.v136UpcomingBody':
      '각 회의에 캘린더 색상과 출처가 표시되며, 오프라인에서도 계속 표시됩니다.'
  },
  ja: {
    'nav.whatsNew': '新機能',
    'whatsNew.title': 'AutoDoc の新機能',
    'whatsNew.cardTitle': 'AutoDoc {version} の新機能',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'GitHub の完全な変更履歴',
    'whatsNew.releaseNotes': 'リリースノート',
    'whatsNew.openUpcoming': '予定を開く',
    'whatsNew.contributedBy': '{name} さんの貢献',
    'whatsNew.v136CalendarChoiceTitle': 'カレンダーを選択',
    'whatsNew.v136CalendarChoiceBody': 'AutoDoc が会議を読み取る Google カレンダーを選びます。',
    'whatsNew.v136MacosCalendarTitle': 'macOS のカレンダー',
    'whatsNew.v136MacosCalendarBody':
      'iCloud や Exchange など、カレンダーアプリにあるカレンダーを追加できます。',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (classic)',
    'whatsNew.v136OutlookClassicBody':
      'サインインなしで、この PC の Outlook から直接会議を読み取ります。',
    'whatsNew.v136MeetingChooserTitle': 'どの会議ですか？',
    'whatsNew.v136MeetingChooserBody':
      '会議が重なると、AutoDoc が参加中の会議を尋ねます。繰り返しの会議は自動で選べます。',
    'whatsNew.v136UpcomingTitle': '見やすくなった予定',
    'whatsNew.v136UpcomingBody':
      '各会議にカレンダーの色とソースが表示され、オフラインでも表示されたままです。'
  },
  'zh-Hans': {
    'nav.whatsNew': '新功能',
    'whatsNew.title': 'AutoDoc 新功能',
    'whatsNew.cardTitle': 'AutoDoc {version} 新功能',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'GitHub 上的完整更新日志',
    'whatsNew.releaseNotes': '发行说明',
    'whatsNew.openUpcoming': '打开“即将开始”',
    'whatsNew.contributedBy': '由 {name} 贡献',
    'whatsNew.v136CalendarChoiceTitle': '选择日历',
    'whatsNew.v136CalendarChoiceBody': '选择 AutoDoc 从哪些 Google 日历读取你的会议。',
    'whatsNew.v136MacosCalendarTitle': 'macOS 日历',
    'whatsNew.v136MacosCalendarBody': '添加日历 App 中已有的日历，包括 iCloud 和 Exchange。',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (classic)',
    'whatsNew.v136OutlookClassicBody': '无需登录，直接从这台电脑上的 Outlook 读取会议。',
    'whatsNew.v136MeetingChooserTitle': '这是哪场会议？',
    'whatsNew.v136MeetingChooserBody':
      '两场会议重叠时，AutoDoc 会询问你参加的是哪一场。重复会议可以自动选择。',
    'whatsNew.v136UpcomingTitle': '更清晰的“即将开始”',
    'whatsNew.v136UpcomingBody': '每场会议都会显示其日历的颜色和来源，离线时也会保持可见。'
  },
  es: {
    'nav.whatsNew': 'Novedades',
    'whatsNew.title': 'Novedades de AutoDoc',
    'whatsNew.cardTitle': 'Novedades de AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Registro de cambios completo en GitHub',
    'whatsNew.releaseNotes': 'Notas de la versión',
    'whatsNew.openUpcoming': 'Abrir Próximos',
    'whatsNew.contributedBy': 'Aportado por {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Elige tus calendarios',
    'whatsNew.v136CalendarChoiceBody':
      'Elige de qué calendarios de Google lee AutoDoc tus reuniones.',
    'whatsNew.v136MacosCalendarTitle': 'Calendario de macOS',
    'whatsNew.v136MacosCalendarBody':
      'Añade los calendarios que ya tienes en la app Calendario, incluidos iCloud y Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (clásico)',
    'whatsNew.v136OutlookClassicBody':
      'Lee las reuniones directamente desde Outlook en este PC, sin iniciar sesión.',
    'whatsNew.v136MeetingChooserTitle': '¿Qué reunión es?',
    'whatsNew.v136MeetingChooserBody':
      'Cuando dos reuniones se solapan, AutoDoc te pregunta en cuál estás. Una reunión periódica puede elegirse automáticamente.',
    'whatsNew.v136UpcomingTitle': 'Próximos, más claro',
    'whatsNew.v136UpcomingBody':
      'Cada reunión muestra el color y el origen de su calendario, y sigue visible sin conexión.'
  },
  fr: {
    'nav.whatsNew': 'Nouveautés',
    'whatsNew.title': 'Nouveautés d’AutoDoc',
    'whatsNew.cardTitle': 'Nouveautés d’AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Journal complet des modifications sur GitHub',
    'whatsNew.releaseNotes': 'Notes de version',
    'whatsNew.openUpcoming': 'Ouvrir À venir',
    'whatsNew.contributedBy': 'Contribution de {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Choisissez vos calendriers',
    'whatsNew.v136CalendarChoiceBody':
      'Choisissez les calendriers Google dans lesquels AutoDoc lit vos réunions.',
    'whatsNew.v136MacosCalendarTitle': 'Calendrier macOS',
    'whatsNew.v136MacosCalendarBody':
      'Ajoutez les calendriers déjà présents dans l’app Calendrier, y compris iCloud et Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (classic)',
    'whatsNew.v136OutlookClassicBody':
      'Lisez vos réunions directement depuis Outlook sur ce PC, sans vous connecter.',
    'whatsNew.v136MeetingChooserTitle': 'De quelle réunion s’agit-il ?',
    'whatsNew.v136MeetingChooserBody':
      'Quand deux réunions se chevauchent, AutoDoc vous demande laquelle vous suivez. Une réunion récurrente peut être choisie automatiquement.',
    'whatsNew.v136UpcomingTitle': 'Un « À venir » plus clair',
    'whatsNew.v136UpcomingBody':
      'Chaque réunion affiche la couleur et la source de son calendrier, et reste visible hors connexion.'
  },
  de: {
    'nav.whatsNew': 'Neuigkeiten',
    'whatsNew.title': 'Neuigkeiten in AutoDoc',
    'whatsNew.cardTitle': 'Neu in AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Vollständiges Änderungsprotokoll auf GitHub',
    'whatsNew.releaseNotes': 'Versionshinweise',
    'whatsNew.openUpcoming': 'Bevorstehend öffnen',
    'whatsNew.contributedBy': 'Beigetragen von {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Kalender auswählen',
    'whatsNew.v136CalendarChoiceBody':
      'Wähle, aus welchen Google-Kalendern AutoDoc deine Termine liest.',
    'whatsNew.v136MacosCalendarTitle': 'macOS-Kalender',
    'whatsNew.v136MacosCalendarBody':
      'Füge die Kalender hinzu, die schon in der Kalender-App sind, auch iCloud und Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (Classic)',
    'whatsNew.v136OutlookClassicBody':
      'Liest Termine direkt aus Outlook auf diesem PC, ohne Anmeldung.',
    'whatsNew.v136MeetingChooserTitle': 'Welcher Termin ist das?',
    'whatsNew.v136MeetingChooserBody':
      'Überschneiden sich zwei Termine, fragt AutoDoc, an welchem du teilnimmst. Ein wiederkehrender Termin kann automatisch gewählt werden.',
    'whatsNew.v136UpcomingTitle': 'Klareres „Bevorstehend“',
    'whatsNew.v136UpcomingBody':
      'Jeder Termin zeigt Farbe und Quelle seines Kalenders und bleibt auch offline sichtbar.'
  },
  it: {
    'nav.whatsNew': 'Novità',
    'whatsNew.title': 'Novità di AutoDoc',
    'whatsNew.cardTitle': 'Novità di AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Changelog completo su GitHub',
    'whatsNew.releaseNotes': 'Note di rilascio',
    'whatsNew.openUpcoming': 'Apri In arrivo',
    'whatsNew.contributedBy': 'Contributo di {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Scegli i tuoi calendari',
    'whatsNew.v136CalendarChoiceBody':
      'Scegli da quali calendari Google AutoDoc legge le tue riunioni.',
    'whatsNew.v136MacosCalendarTitle': 'Calendario macOS',
    'whatsNew.v136MacosCalendarBody':
      'Aggiungi i calendari già presenti nell’app Calendario, inclusi iCloud ed Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (classico)',
    'whatsNew.v136OutlookClassicBody':
      'Legge le riunioni direttamente da Outlook su questo PC, senza accedere.',
    'whatsNew.v136MeetingChooserTitle': 'Di quale riunione si tratta?',
    'whatsNew.v136MeetingChooserBody':
      'Se due riunioni si sovrappongono, AutoDoc chiede a quale partecipi. Una riunione ricorrente può essere scelta automaticamente.',
    'whatsNew.v136UpcomingTitle': 'Un In arrivo più chiaro',
    'whatsNew.v136UpcomingBody':
      'Ogni riunione mostra il colore e l’origine del suo calendario e resta visibile anche offline.'
  },
  pt: {
    'nav.whatsNew': 'Novidades',
    'whatsNew.title': 'Novidades do AutoDoc',
    'whatsNew.cardTitle': 'Novidades do AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Registo de alterações completo no GitHub',
    'whatsNew.releaseNotes': 'Notas de versão',
    'whatsNew.openUpcoming': 'Abrir Próximos',
    'whatsNew.contributedBy': 'Contribuição de {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Escolha os seus calendários',
    'whatsNew.v136CalendarChoiceBody':
      'Escolha de que calendários Google o AutoDoc lê as suas reuniões.',
    'whatsNew.v136MacosCalendarTitle': 'Calendário do macOS',
    'whatsNew.v136MacosCalendarBody':
      'Adicione os calendários que já estão na app Calendário, incluindo iCloud e Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (clássico)',
    'whatsNew.v136OutlookClassicBody':
      'Lê as reuniões diretamente do Outlook neste PC, sem iniciar sessão.',
    'whatsNew.v136MeetingChooserTitle': 'Que reunião é esta?',
    'whatsNew.v136MeetingChooserBody':
      'Quando duas reuniões se sobrepõem, o AutoDoc pergunta em qual está. Uma reunião repetida pode ser escolhida automaticamente.',
    'whatsNew.v136UpcomingTitle': 'Próximos mais claro',
    'whatsNew.v136UpcomingBody':
      'Cada reunião mostra a cor e a origem do seu calendário e continua visível offline.'
  },
  ru: {
    'nav.whatsNew': 'Что нового',
    'whatsNew.title': 'Что нового в AutoDoc',
    'whatsNew.cardTitle': 'Новое в AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Полный список изменений на GitHub',
    'whatsNew.releaseNotes': 'Примечания к выпуску',
    'whatsNew.openUpcoming': 'Открыть «Предстоящие»',
    'whatsNew.contributedBy': 'Автор вклада: {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Выберите календари',
    'whatsNew.v136CalendarChoiceBody':
      'Выберите, из каких календарей Google AutoDoc берёт ваши встречи.',
    'whatsNew.v136MacosCalendarTitle': 'Календарь macOS',
    'whatsNew.v136MacosCalendarBody':
      'Добавьте календари, которые уже есть в приложении «Календарь», включая iCloud и Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (классический)',
    'whatsNew.v136OutlookClassicBody':
      'Встречи читаются прямо из Outlook на этом компьютере, без входа в аккаунт.',
    'whatsNew.v136MeetingChooserTitle': 'Что это за встреча?',
    'whatsNew.v136MeetingChooserBody':
      'Если две встречи совпадают по времени, AutoDoc спросит, на какой вы. Повторяющуюся встречу можно выбирать автоматически.',
    'whatsNew.v136UpcomingTitle': 'Более понятные «Предстоящие»',
    'whatsNew.v136UpcomingBody':
      'У каждой встречи видны цвет и источник календаря, и она остаётся на экране без сети.'
  },
  pl: {
    'nav.whatsNew': 'Co nowego',
    'whatsNew.title': 'Co nowego w AutoDoc',
    'whatsNew.cardTitle': 'Nowość w AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Pełna lista zmian na GitHubie',
    'whatsNew.releaseNotes': 'Informacje o wersji',
    'whatsNew.openUpcoming': 'Otwórz Nadchodzące',
    'whatsNew.contributedBy': 'Wkład: {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Wybierz kalendarze',
    'whatsNew.v136CalendarChoiceBody':
      'Wybierz, z których kalendarzy Google AutoDoc odczytuje Twoje spotkania.',
    'whatsNew.v136MacosCalendarTitle': 'Kalendarz macOS',
    'whatsNew.v136MacosCalendarBody':
      'Dodaj kalendarze, które już masz w aplikacji Kalendarz, w tym iCloud i Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klasyczny)',
    'whatsNew.v136OutlookClassicBody':
      'Odczytuje spotkania bezpośrednio z Outlooka na tym komputerze, bez logowania.',
    'whatsNew.v136MeetingChooserTitle': 'Które to spotkanie?',
    'whatsNew.v136MeetingChooserBody':
      'Gdy dwa spotkania nakładają się, AutoDoc zapyta, w którym bierzesz udział. Spotkanie cykliczne można wybierać automatycznie.',
    'whatsNew.v136UpcomingTitle': 'Czytelniejsze Nadchodzące',
    'whatsNew.v136UpcomingBody':
      'Każde spotkanie pokazuje kolor i źródło swojego kalendarza i pozostaje widoczne offline.'
  },
  nl: {
    'nav.whatsNew': 'Nieuw',
    'whatsNew.title': 'Nieuw in AutoDoc',
    'whatsNew.cardTitle': 'Nieuw in AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Volledig wijzigingslogboek op GitHub',
    'whatsNew.releaseNotes': 'Release-opmerkingen',
    'whatsNew.openUpcoming': 'Aankomend openen',
    'whatsNew.contributedBy': 'Bijdrage van {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Kies je agenda’s',
    'whatsNew.v136CalendarChoiceBody': 'Kies uit welke Google-agenda’s AutoDoc je afspraken leest.',
    'whatsNew.v136MacosCalendarTitle': 'macOS-agenda',
    'whatsNew.v136MacosCalendarBody':
      'Voeg de agenda’s toe die al in de Agenda-app staan, ook iCloud en Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klassiek)',
    'whatsNew.v136OutlookClassicBody':
      'Leest afspraken rechtstreeks uit Outlook op deze pc, zonder inloggen.',
    'whatsNew.v136MeetingChooserTitle': 'Welke afspraak is dit?',
    'whatsNew.v136MeetingChooserBody':
      'Als twee afspraken overlappen, vraagt AutoDoc in welke je zit. Een terugkerende afspraak kan automatisch worden gekozen.',
    'whatsNew.v136UpcomingTitle': 'Een duidelijker Aankomend',
    'whatsNew.v136UpcomingBody':
      'Elke afspraak toont de kleur en bron van zijn agenda en blijft zichtbaar als je offline bent.'
  },
  sv: {
    'nav.whatsNew': 'Nyheter',
    'whatsNew.title': 'Nyheter i AutoDoc',
    'whatsNew.cardTitle': 'Nytt i AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Fullständig ändringslogg på GitHub',
    'whatsNew.releaseNotes': 'Versionsanteckningar',
    'whatsNew.openUpcoming': 'Öppna Kommande',
    'whatsNew.contributedBy': 'Bidrag från {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Välj dina kalendrar',
    'whatsNew.v136CalendarChoiceBody': 'Välj från vilka Google-kalendrar AutoDoc läser dina möten.',
    'whatsNew.v136MacosCalendarTitle': 'macOS-kalender',
    'whatsNew.v136MacosCalendarBody':
      'Lägg till kalendrarna som redan finns i Kalender-appen, även iCloud och Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klassisk)',
    'whatsNew.v136OutlookClassicBody':
      'Läser möten direkt från Outlook på den här datorn, utan inloggning.',
    'whatsNew.v136MeetingChooserTitle': 'Vilket möte är det här?',
    'whatsNew.v136MeetingChooserBody':
      'När två möten överlappar frågar AutoDoc vilket du är med i. Ett återkommande möte kan väljas automatiskt.',
    'whatsNew.v136UpcomingTitle': 'Tydligare Kommande',
    'whatsNew.v136UpcomingBody':
      'Varje möte visar sin kalenders färg och källa och finns kvar när du är offline.'
  },
  da: {
    'nav.whatsNew': 'Nyheder',
    'whatsNew.title': 'Nyheder i AutoDoc',
    'whatsNew.cardTitle': 'Nyt i AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Fuld ændringslog på GitHub',
    'whatsNew.releaseNotes': 'Udgivelsesnoter',
    'whatsNew.openUpcoming': 'Åbn Kommende',
    'whatsNew.contributedBy': 'Bidrag fra {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Vælg dine kalendere',
    'whatsNew.v136CalendarChoiceBody':
      'Vælg, hvilke Google-kalendere AutoDoc læser dine møder fra.',
    'whatsNew.v136MacosCalendarTitle': 'macOS-kalender',
    'whatsNew.v136MacosCalendarBody':
      'Tilføj de kalendere, der allerede er i Kalender-appen, også iCloud og Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klassisk)',
    'whatsNew.v136OutlookClassicBody': 'Læser møder direkte fra Outlook på denne pc, uden login.',
    'whatsNew.v136MeetingChooserTitle': 'Hvilket møde er det?',
    'whatsNew.v136MeetingChooserBody':
      'Når to møder overlapper, spørger AutoDoc, hvilket du er med i. Et tilbagevendende møde kan vælges automatisk.',
    'whatsNew.v136UpcomingTitle': 'Et tydeligere Kommende',
    'whatsNew.v136UpcomingBody':
      'Hvert møde viser sin kalenders farve og kilde og forbliver synligt, når du er offline.'
  },
  fi: {
    'nav.whatsNew': 'Uutta',
    'whatsNew.title': 'Uutta AutoDocissa',
    'whatsNew.cardTitle': 'Uutta AutoDocin versiossa {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Täydellinen muutoshistoria GitHubissa',
    'whatsNew.releaseNotes': 'Julkaisutiedot',
    'whatsNew.openUpcoming': 'Avaa Tulevat',
    'whatsNew.contributedBy': 'Kehittänyt {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Valitse kalenterisi',
    'whatsNew.v136CalendarChoiceBody':
      'Valitse, mistä Google-kalentereista AutoDoc lukee kokouksesi.',
    'whatsNew.v136MacosCalendarTitle': 'macOS-kalenteri',
    'whatsNew.v136MacosCalendarBody':
      'Lisää Kalenteri-apissa jo olevat kalenterit, myös iCloud ja Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (perinteinen)',
    'whatsNew.v136OutlookClassicBody':
      'Lukee kokoukset suoraan tämän tietokoneen Outlookista ilman kirjautumista.',
    'whatsNew.v136MeetingChooserTitle': 'Mikä kokous tämä on?',
    'whatsNew.v136MeetingChooserBody':
      'Kun kaksi kokousta menee päällekkäin, AutoDoc kysyy, kumpaan osallistut. Toistuva kokous voidaan valita automaattisesti.',
    'whatsNew.v136UpcomingTitle': 'Selkeämmät Tulevat',
    'whatsNew.v136UpcomingBody':
      'Jokainen kokous näyttää kalenterinsa värin ja lähteen ja pysyy näkyvissä offline-tilassa.'
  },
  cs: {
    'nav.whatsNew': 'Co je nového',
    'whatsNew.title': 'Co je nového v AutoDoc',
    'whatsNew.cardTitle': 'Novinka v AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Úplný seznam změn na GitHubu',
    'whatsNew.releaseNotes': 'Poznámky k vydání',
    'whatsNew.openUpcoming': 'Otevřít Nadcházející',
    'whatsNew.contributedBy': 'Přispěl(a) {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Vyberte své kalendáře',
    'whatsNew.v136CalendarChoiceBody':
      'Vyberte, z jakých kalendářů Google AutoDoc čte vaše schůzky.',
    'whatsNew.v136MacosCalendarTitle': 'Kalendář macOS',
    'whatsNew.v136MacosCalendarBody':
      'Přidejte kalendáře, které už máte v aplikaci Kalendář, včetně iCloudu a Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klasický)',
    'whatsNew.v136OutlookClassicBody':
      'Čte schůzky přímo z Outlooku v tomto počítači, bez přihlášení.',
    'whatsNew.v136MeetingChooserTitle': 'Která schůzka to je?',
    'whatsNew.v136MeetingChooserBody':
      'Když se dvě schůzky překrývají, AutoDoc se zeptá, na které jste. Opakující se schůzku lze vybrat automaticky.',
    'whatsNew.v136UpcomingTitle': 'Přehlednější Nadcházející',
    'whatsNew.v136UpcomingBody':
      'Každá schůzka ukazuje barvu a zdroj svého kalendáře a zůstává vidět i offline.'
  },
  sk: {
    'nav.whatsNew': 'Čo je nové',
    'whatsNew.title': 'Čo je nové v AutoDoc',
    'whatsNew.cardTitle': 'Novinka v AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Úplný zoznam zmien na GitHube',
    'whatsNew.releaseNotes': 'Poznámky k vydaniu',
    'whatsNew.openUpcoming': 'Otvoriť Nadchádzajúce',
    'whatsNew.contributedBy': 'Prispel(a) {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Vyberte svoje kalendáre',
    'whatsNew.v136CalendarChoiceBody':
      'Vyberte, z ktorých kalendárov Google AutoDoc číta vaše schôdze.',
    'whatsNew.v136MacosCalendarTitle': 'Kalendár macOS',
    'whatsNew.v136MacosCalendarBody':
      'Pridajte kalendáre, ktoré už máte v aplikácii Kalendár, vrátane iCloudu a Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klasický)',
    'whatsNew.v136OutlookClassicBody':
      'Číta schôdze priamo z Outlooku v tomto počítači, bez prihlásenia.',
    'whatsNew.v136MeetingChooserTitle': 'Ktorá schôdza je to?',
    'whatsNew.v136MeetingChooserBody':
      'Keď sa dve schôdze prekrývajú, AutoDoc sa opýta, na ktorej ste. Opakujúcu sa schôdzu možno vybrať automaticky.',
    'whatsNew.v136UpcomingTitle': 'Prehľadnejšie Nadchádzajúce',
    'whatsNew.v136UpcomingBody':
      'Každá schôdza ukazuje farbu a zdroj svojho kalendára a ostáva viditeľná aj offline.'
  },
  sl: {
    'nav.whatsNew': 'Novosti',
    'whatsNew.title': 'Novosti v AutoDoc',
    'whatsNew.cardTitle': 'Novo v AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Celoten dnevnik sprememb na GitHubu',
    'whatsNew.releaseNotes': 'Opombe ob izdaji',
    'whatsNew.openUpcoming': 'Odpri Prihajajoče',
    'whatsNew.contributedBy': 'Prispeval(a) {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Izberite koledarje',
    'whatsNew.v136CalendarChoiceBody':
      'Izberite, iz katerih koledarjev Google AutoDoc bere vaše sestanke.',
    'whatsNew.v136MacosCalendarTitle': 'Koledar macOS',
    'whatsNew.v136MacosCalendarBody':
      'Dodajte koledarje, ki jih že imate v aplikaciji Koledar, tudi iCloud in Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klasični)',
    'whatsNew.v136OutlookClassicBody':
      'Bere sestanke neposredno iz Outlooka v tem računalniku, brez prijave.',
    'whatsNew.v136MeetingChooserTitle': 'Kateri sestanek je to?',
    'whatsNew.v136MeetingChooserBody':
      'Ko se dva sestanka prekrivata, vas AutoDoc vpraša, na katerem ste. Ponavljajoči se sestanek lahko izberete samodejno.',
    'whatsNew.v136UpcomingTitle': 'Preglednejše Prihajajoče',
    'whatsNew.v136UpcomingBody':
      'Vsak sestanek prikaže barvo in vir svojega koledarja ter ostane viden tudi brez povezave.'
  },
  hr: {
    'nav.whatsNew': 'Novosti',
    'whatsNew.title': 'Novosti u AutoDocu',
    'whatsNew.cardTitle': 'Novo u AutoDocu {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Cijeli popis promjena na GitHubu',
    'whatsNew.releaseNotes': 'Bilješke o izdanju',
    'whatsNew.openUpcoming': 'Otvori Nadolazeće',
    'whatsNew.contributedBy': 'Doprinos: {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Odaberite kalendare',
    'whatsNew.v136CalendarChoiceBody':
      'Odaberite iz kojih Google kalendara AutoDoc čita vaše sastanke.',
    'whatsNew.v136MacosCalendarTitle': 'macOS kalendar',
    'whatsNew.v136MacosCalendarBody':
      'Dodajte kalendare koje već imate u aplikaciji Kalendar, uključujući iCloud i Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klasični)',
    'whatsNew.v136OutlookClassicBody':
      'Čita sastanke izravno iz Outlooka na ovom računalu, bez prijave.',
    'whatsNew.v136MeetingChooserTitle': 'Koji je ovo sastanak?',
    'whatsNew.v136MeetingChooserBody':
      'Kad se dva sastanka preklapaju, AutoDoc pita na kojem ste. Ponavljajući sastanak može se odabrati automatski.',
    'whatsNew.v136UpcomingTitle': 'Preglednije Nadolazeće',
    'whatsNew.v136UpcomingBody':
      'Svaki sastanak prikazuje boju i izvor svojeg kalendara te ostaje vidljiv i bez mreže.'
  },
  bg: {
    'nav.whatsNew': 'Какво ново',
    'whatsNew.title': 'Какво ново в AutoDoc',
    'whatsNew.cardTitle': 'Ново в AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Пълен списък с промени в GitHub',
    'whatsNew.releaseNotes': 'Бележки за версията',
    'whatsNew.openUpcoming': 'Отваряне на „Предстоящи“',
    'whatsNew.contributedBy': 'Принос от {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Избор на календари',
    'whatsNew.v136CalendarChoiceBody':
      'Изберете от кои Google календари AutoDoc чете вашите срещи.',
    'whatsNew.v136MacosCalendarTitle': 'Календар на macOS',
    'whatsNew.v136MacosCalendarBody':
      'Добавете календарите, които вече са в приложението Календар, включително iCloud и Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (класически)',
    'whatsNew.v136OutlookClassicBody':
      'Чете срещите директно от Outlook на този компютър, без вход.',
    'whatsNew.v136MeetingChooserTitle': 'Коя среща е това?',
    'whatsNew.v136MeetingChooserBody':
      'Когато две срещи се припокриват, AutoDoc пита в коя участвате. Повтаряща се среща може да се избира автоматично.',
    'whatsNew.v136UpcomingTitle': 'По-ясни „Предстоящи“',
    'whatsNew.v136UpcomingBody':
      'Всяка среща показва цвета и източника на календара си и остава видима и офлайн.'
  },
  ro: {
    'nav.whatsNew': 'Noutăți',
    'whatsNew.title': 'Noutăți în AutoDoc',
    'whatsNew.cardTitle': 'Nou în AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Jurnalul complet de modificări pe GitHub',
    'whatsNew.releaseNotes': 'Note de lansare',
    'whatsNew.openUpcoming': 'Deschide Următoare',
    'whatsNew.contributedBy': 'Contribuție de la {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Alege calendarele',
    'whatsNew.v136CalendarChoiceBody':
      'Alege din ce calendare Google citește AutoDoc ședințele tale.',
    'whatsNew.v136MacosCalendarTitle': 'Calendar macOS',
    'whatsNew.v136MacosCalendarBody':
      'Adaugă calendarele deja existente în aplicația Calendar, inclusiv iCloud și Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (clasic)',
    'whatsNew.v136OutlookClassicBody':
      'Citește ședințele direct din Outlook de pe acest PC, fără autentificare.',
    'whatsNew.v136MeetingChooserTitle': 'Ce ședință este aceasta?',
    'whatsNew.v136MeetingChooserBody':
      'Când două ședințe se suprapun, AutoDoc te întreabă la care participi. O ședință recurentă poate fi aleasă automat.',
    'whatsNew.v136UpcomingTitle': 'Un Următoare mai clar',
    'whatsNew.v136UpcomingBody':
      'Fiecare ședință arată culoarea și sursa calendarului său și rămâne vizibilă și offline.'
  },
  hu: {
    'nav.whatsNew': 'Újdonságok',
    'whatsNew.title': 'Az AutoDoc újdonságai',
    'whatsNew.cardTitle': 'Újdonságok az AutoDoc {version} verzióban',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Teljes változásnapló a GitHubon',
    'whatsNew.releaseNotes': 'Kiadási megjegyzések',
    'whatsNew.openUpcoming': 'Közelgő megnyitása',
    'whatsNew.contributedBy': 'Közreműködő: {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Válassza ki a naptárait',
    'whatsNew.v136CalendarChoiceBody':
      'Válassza ki, mely Google-naptárakból olvassa be az AutoDoc az eseményeit.',
    'whatsNew.v136MacosCalendarTitle': 'macOS-naptár',
    'whatsNew.v136MacosCalendarBody':
      'Adja hozzá a Naptár alkalmazásban már meglévő naptárakat, köztük az iCloudot és az Exchange-et.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klasszikus)',
    'whatsNew.v136OutlookClassicBody':
      'Az eseményeket közvetlenül az ezen a gépen lévő Outlookból olvassa be, bejelentkezés nélkül.',
    'whatsNew.v136MeetingChooserTitle': 'Melyik esemény ez?',
    'whatsNew.v136MeetingChooserBody':
      'Ha két esemény átfedi egymást, az AutoDoc megkérdezi, melyiken vesz részt. Az ismétlődő esemény automatikusan kiválasztható.',
    'whatsNew.v136UpcomingTitle': 'Átláthatóbb Közelgő',
    'whatsNew.v136UpcomingBody':
      'Minden esemény mutatja a naptára színét és forrását, és offline állapotban is látható marad.'
  },
  el: {
    'nav.whatsNew': 'Τι νέο υπάρχει',
    'whatsNew.title': 'Τι νέο υπάρχει στο AutoDoc',
    'whatsNew.cardTitle': 'Νέο στο AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Πλήρες ιστορικό αλλαγών στο GitHub',
    'whatsNew.releaseNotes': 'Σημειώσεις έκδοσης',
    'whatsNew.openUpcoming': 'Άνοιγμα Επερχόμενων',
    'whatsNew.contributedBy': 'Συνεισφορά από {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Επιλέξτε ημερολόγια',
    'whatsNew.v136CalendarChoiceBody':
      'Επιλέξτε από ποια ημερολόγια Google διαβάζει το AutoDoc τις συναντήσεις σας.',
    'whatsNew.v136MacosCalendarTitle': 'Ημερολόγιο macOS',
    'whatsNew.v136MacosCalendarBody':
      'Προσθέστε τα ημερολόγια που υπάρχουν ήδη στην εφαρμογή Ημερολόγιο, συμπεριλαμβανομένων των iCloud και Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (κλασικό)',
    'whatsNew.v136OutlookClassicBody':
      'Διαβάζει τις συναντήσεις απευθείας από το Outlook σε αυτόν τον υπολογιστή, χωρίς σύνδεση.',
    'whatsNew.v136MeetingChooserTitle': 'Ποια συνάντηση είναι αυτή;',
    'whatsNew.v136MeetingChooserBody':
      'Όταν δύο συναντήσεις επικαλύπτονται, το AutoDoc ρωτά σε ποια συμμετέχετε. Μια επαναλαμβανόμενη συνάντηση μπορεί να επιλέγεται αυτόματα.',
    'whatsNew.v136UpcomingTitle': 'Πιο καθαρά Επερχόμενα',
    'whatsNew.v136UpcomingBody':
      'Κάθε συνάντηση δείχνει το χρώμα και την πηγή του ημερολογίου της και παραμένει ορατή και εκτός σύνδεσης.'
  },
  uk: {
    'nav.whatsNew': 'Що нового',
    'whatsNew.title': 'Що нового в AutoDoc',
    'whatsNew.cardTitle': 'Нове в AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Повний список змін на GitHub',
    'whatsNew.releaseNotes': 'Нотатки до випуску',
    'whatsNew.openUpcoming': 'Відкрити «Майбутні»',
    'whatsNew.contributedBy': 'Внесок від {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Виберіть календарі',
    'whatsNew.v136CalendarChoiceBody':
      'Виберіть, з яких календарів Google AutoDoc бере ваші зустрічі.',
    'whatsNew.v136MacosCalendarTitle': 'Календар macOS',
    'whatsNew.v136MacosCalendarBody':
      'Додайте календарі, які вже є в застосунку «Календар», зокрема iCloud та Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (класичний)',
    'whatsNew.v136OutlookClassicBody':
      'Зустрічі читаються просто з Outlook на цьому комп’ютері, без входу.',
    'whatsNew.v136MeetingChooserTitle': 'Що це за зустріч?',
    'whatsNew.v136MeetingChooserBody':
      'Якщо дві зустрічі збігаються за часом, AutoDoc запитає, на якій ви. Повторювану зустріч можна вибирати автоматично.',
    'whatsNew.v136UpcomingTitle': 'Зрозуміліші «Майбутні»',
    'whatsNew.v136UpcomingBody':
      'Кожна зустріч показує колір і джерело свого календаря та залишається видимою без мережі.'
  },
  et: {
    'nav.whatsNew': 'Uuendused',
    'whatsNew.title': 'AutoDoci uuendused',
    'whatsNew.cardTitle': 'Uut AutoDoci versioonis {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Täielik muudatuste logi GitHubis',
    'whatsNew.releaseNotes': 'Väljalaskemärkmed',
    'whatsNew.openUpcoming': 'Ava Eelseisvad',
    'whatsNew.contributedBy': 'Panustas {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Vali oma kalendrid',
    'whatsNew.v136CalendarChoiceBody':
      "Vali, millistest Google'i kalendritest AutoDoc sinu kohtumisi loeb.",
    'whatsNew.v136MacosCalendarTitle': 'macOS-i kalender',
    'whatsNew.v136MacosCalendarBody':
      'Lisa kalendrid, mis on juba rakenduses Kalender, sh iCloud ja Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klassikaline)',
    'whatsNew.v136OutlookClassicBody':
      'Loeb kohtumised otse selle arvuti Outlookist, ilma sisse logimata.',
    'whatsNew.v136MeetingChooserTitle': 'Mis kohtumine see on?',
    'whatsNew.v136MeetingChooserBody':
      'Kui kaks kohtumist kattuvad, küsib AutoDoc, kumb sul käsil on. Korduva kohtumise saab valida automaatselt.',
    'whatsNew.v136UpcomingTitle': 'Selgemad Eelseisvad',
    'whatsNew.v136UpcomingBody':
      'Iga kohtumine näitab oma kalendri värvi ja allikat ning jääb nähtavale ka võrguühenduseta.'
  },
  lv: {
    'nav.whatsNew': 'Kas jauns',
    'whatsNew.title': 'Kas jauns AutoDoc',
    'whatsNew.cardTitle': 'Jaunums AutoDoc {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Pilns izmaiņu žurnāls vietnē GitHub',
    'whatsNew.releaseNotes': 'Laidiena piezīmes',
    'whatsNew.openUpcoming': 'Atvērt Gaidāmie',
    'whatsNew.contributedBy': 'Devums: {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Izvēlieties kalendārus',
    'whatsNew.v136CalendarChoiceBody':
      'Izvēlieties, no kuriem Google kalendāriem AutoDoc nolasa jūsu sapulces.',
    'whatsNew.v136MacosCalendarTitle': 'macOS kalendārs',
    'whatsNew.v136MacosCalendarBody':
      'Pievienojiet kalendārus, kas jau ir lietotnē Kalendārs, tostarp iCloud un Exchange.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klasiskais)',
    'whatsNew.v136OutlookClassicBody':
      'Nolasa sapulces tieši no Outlook šajā datorā, bez pierakstīšanās.',
    'whatsNew.v136MeetingChooserTitle': 'Kura tā ir sapulce?',
    'whatsNew.v136MeetingChooserBody':
      'Ja divas sapulces pārklājas, AutoDoc jautā, kurā jūs piedalāties. Atkārtotu sapulci var izvēlēties automātiski.',
    'whatsNew.v136UpcomingTitle': 'Skaidrāki Gaidāmie',
    'whatsNew.v136UpcomingBody':
      'Katra sapulce rāda sava kalendāra krāsu un avotu un paliek redzama arī bezsaistē.'
  },
  lt: {
    'nav.whatsNew': 'Kas naujo',
    'whatsNew.title': 'Kas naujo „AutoDoc“',
    'whatsNew.cardTitle': 'Nauja „AutoDoc“ {version}',
    'whatsNew.releaseHeading': 'AutoDoc {version}',
    'whatsNew.allReleaseNotes': 'Visas pakeitimų žurnalas „GitHub“',
    'whatsNew.releaseNotes': 'Laidos pastabos',
    'whatsNew.openUpcoming': 'Atidaryti Artėjančius',
    'whatsNew.contributedBy': 'Prisidėjo {name}',
    'whatsNew.v136CalendarChoiceTitle': 'Pasirinkite kalendorius',
    'whatsNew.v136CalendarChoiceBody':
      'Pasirinkite, iš kurių „Google“ kalendorių „AutoDoc“ skaito jūsų susitikimus.',
    'whatsNew.v136MacosCalendarTitle': '„macOS“ kalendorius',
    'whatsNew.v136MacosCalendarBody':
      'Pridėkite kalendorius, kurie jau yra programoje „Kalendorius“, įskaitant „iCloud“ ir „Exchange“.',
    'whatsNew.v136OutlookClassicTitle': 'Outlook (klasikinis)',
    'whatsNew.v136OutlookClassicBody':
      'Susitikimus skaito tiesiai iš „Outlook“ šiame kompiuteryje, neprisijungiant.',
    'whatsNew.v136MeetingChooserTitle': 'Koks tai susitikimas?',
    'whatsNew.v136MeetingChooserBody':
      'Kai du susitikimai persidengia, „AutoDoc“ paklausia, kuriame dalyvaujate. Pasikartojantį susitikimą galima pasirinkti automatiškai.',
    'whatsNew.v136UpcomingTitle': 'Aiškesni Artėjantys',
    'whatsNew.v136UpcomingBody':
      'Kiekvienas susitikimas rodo savo kalendoriaus spalvą ir šaltinį ir lieka matomas be ryšio.'
  }
}
