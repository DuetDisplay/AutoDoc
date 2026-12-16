# macOS Calendar (local)

On a Mac, AutoDoc can read the calendars you already have in the Calendar app. There is nothing to sign in to: every account set up in your Mac's Calendar app shows up, whether it is iCloud, Google, Exchange or something else. AutoDoc shows these meetings in Upcoming, uses them to name your recordings, and offers them to Auto-record, exactly like a connected Google or Microsoft calendar.

macOS Calendar (local) is offered only on macOS. It does not appear in AutoDoc on Windows.

## What it reads, and where it stays

- AutoDoc reads the events of the calendars you choose from the Calendar app on this Mac, through macOS's own calendar access. It never changes your calendars.
- It uses no network connection of its own. Your Mac's Calendar app keeps your accounts up to date, and AutoDoc reads what is already there.
- Nothing leaves your Mac: the meetings AutoDoc reads are used on this computer only.

## Connecting

1. Open **Settings**, then under **Calendars** choose **Add macOS Calendar**. You can also connect it from the Upcoming page, or from the calendar step when you first set up AutoDoc.
2. macOS asks once whether AutoDoc may access your calendars. Choose **Allow Full Access**. "Add Events Only" is not enough, because AutoDoc needs to read events.
3. When you connect from Settings or from the calendar step when you first set up AutoDoc, AutoDoc opens the list of your calendars so you can see what is ticked. If you connected from the Upcoming page, open **Calendars AutoDoc uses** under the account in Settings to see it.

If you choose **Don't Allow**, or the prompt is closed without an answer, AutoDoc says so. If access was refused, press **Open Privacy Settings** (or open System Settings › Privacy & Security › Calendars yourself), allow AutoDoc, then connect again.

## Choosing calendars

Under the account in Settings, open **Calendars AutoDoc uses**. Tick the calendars AutoDoc should read, up to 25. At least one stays ticked.

By default:

- Your own calendars are ticked (up to 25).
- Birthdays and holiday calendars are not ticked, and neither are calendars you only subscribe to or that are shared with you read-only. Tick them if you want their events in AutoDoc.
- If none of your calendars counts as your own, everything except birthdays and holiday calendars is ticked instead.
- AutoDoc labels a calendar as a holiday calendar by its English name only, so a holiday calendar with a title in another language is shown as a subscribed calendar. That only changes its label; it is unticked either way.

You can change the choice at any time.

## If you turn access off, and turn it back on

If you switch AutoDoc off in System Settings › Privacy & Security › Calendars, AutoDoc stops reading your calendars and Settings tells you that calendar access is off. Upcoming shows the same note.

When you allow AutoDoc again, it recovers on its own: you do not need to disconnect or connect again. AutoDoc notices the next time it checks, which can take a short while. To check straight away, press **Sync** on the Upcoming page.

## When your calendars change

If you remove an account from the Calendar app and add it again, its calendars get new identities on your Mac, so AutoDoc cannot match them with the ones you chose. AutoDoc then reads nothing from this source until you choose again, rather than guess and read calendars you left out on purpose. Upcoming says that your macOS calendars changed and offers **Choose calendars**, which opens the list in Settings. In Settings the list also opens by itself and shows **Your calendars changed**. Tick the calendars you want, and the notice goes away. If only some of the calendars you chose are gone, AutoDoc keeps reading the others.

## Meetings that are in more than one place

If the same meeting arrives through a Google or Microsoft account you have also connected to AutoDoc, AutoDoc shows it once. It usually keeps the copy from that account, which has the fuller details, and keeps the Mac copy only when it shows more clearly that you are attending. The same meeting in two of your Mac calendars (for example iCloud and Exchange) is normally also shown once, when both copies carry the same invitation ID. Your Auto-record choice for a meeting applies to every copy.

## Removing it

Open **Settings**, find macOS Calendar (local) under **Calendars**, and press **Disconnect**. AutoDoc forgets the connection and its chosen calendars. macOS keeps your permission until you change it: to take it away, switch AutoDoc off in System Settings › Privacy & Security › Calendars.

## For developers

In a packaged, signed AutoDoc the permission prompt names AutoDoc. Under `npm run dev`, Electron is started from your terminal or editor, so macOS usually names **that app** (Terminal, iTerm, VS Code) in the prompt and in Privacy & Security › Calendars. In that case calendar access works as long as that app is allowed, and you need to do nothing else.

Only if the prompt names Electron.app, or a request is refused without any prompt, the development copy of Electron in `node_modules` lacks the calendar usage description. Then run, once:

```sh
npm run dev:patch-electron-calendar
```

The script (`scripts/dev-patch-electron-calendar.sh`) adds `NSCalendarsFullAccessUsageDescription` and `NSCalendarsUsageDescription` to `node_modules/electron/dist/Electron.app` and re-signs that bundle ad hoc. It runs only on macOS, only when you start it, is safe to run again, and prints what it changed. It never launches the app or asks for calendar access. `npm install` replaces Electron.app and undoes the change; run the script again afterwards.
