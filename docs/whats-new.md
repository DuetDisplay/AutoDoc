# What's new

A release that adds something users can use tells them once, in a card on the first launch after
updating, and keeps the list reachable from Settings › About (the quiet "What's new" link at the
bottom). The sidebar has no entry for it. It is driven by data: adding a release is
one entry and its strings, not a new card.

## When to add an entry

- **Feature releases only** (1.4.0, 1.3.6 as the first). A patch release adds no entry, so users
  on it see nothing: an entry's version is the release that introduced the features, and anyone on
  1.3.7 has already been told about 1.3.6.
- Add it in the release branch before the release build, together with the strings.
- Only things a user can see and use belong here. Fixes, performance work and internals do not.

## The data: `src/shared/whats-new.ts`

Add a `WhatsNewRelease` at the top of `WHATS_NEW` (newest first):

- `version`: `x.y.z` of the feature release.
- `items`: one per feature. Each has a stable `id` (`1.4.0-short-name`, never renamed or reused),
  an `icon` (see `AnnouncementRow`; add a drawing there only if none fits), `titleKey`,
  `bodyKey`, and optionally:
  - `platforms: ['darwin']` or `['win32']` when the feature exists on one platform only. Releases
    left with no items for a platform are skipped on it.
  - `action: { labelKey, target }`, one button that takes the user there. Targets are
    `settings-calendars` (the section, for the "add a calendar" actions),
    `calendar-picker-google` and `upcoming`; add a target in `goToWhatsNewTarget`
    (`src/renderer/src/stores/whats-new.ts`) for a new destination.
  - `newLabel`, the name of an in-context "New" pill (see below).
  - `credit: { name, url }`, for a community contributor: `name` is their GitHub handle as shown
    (`@handle`), `url` their GitHub profile. The row shows "Contributed by" and the link; the
    main process opens the URL by item id.

`calendar-picker-google` goes to `#/settings?section=calendars&picker=google`. Settings tries the
connected Google accounts in list order and opens the "Calendars AutoDoc uses" sheet of the first
whose calendar list can be shown right now. If none can, the first account that still needs the new
calendar-list permission opens instead, and its sheet offers "Sign in to Google". With neither (no
Google account, or only accounts whose list is unavailable) the user is left on the Calendars
section (focused), where the Add buttons are. It never starts a reconnect or sign-in itself.

The list is a network call, so a late answer is dropped unless it is still wanted: Settings is
still shown, no sheet is open, no connect is running, focus is still in the Calendars section, and
it came within five seconds. The `picker` parameter is removed from the address through the
router (a replace) once handled, so it does not reopen later; asking again while already in
Settings replaces the address instead of adding a Back step.

## Writing items

- Title: a few words naming the feature. Body: **one plain sentence** saying what the user can
  now do. No marketing words, no exclamation marks.
- **One action at most**, and only when there is somewhere useful to go. Reuse an existing button
  label (for example `settings.addMacosCalendarShort`) rather than writing a near copy.
- Keep layouts flexible: text must wrap, because German and Finnish run long. Do not set widths.

## Strings and translations

Put every new key in `src/shared/i18n/messages/en.ts` in a block marked `// What's new (x.y.z)`.
Then add all 26 other languages; `ui-copy-coverage.test.ts` fails until each catalogue has the key.
Keep `{version}` in the two titles that use it.

## How "seen" works

Stored in the prefs file (`autodoc-prefs.json`), written by the main process:

- `whatsNewSeenVersion`: the newest release (x.y.z) the user was shown. A suffix such as
  `-internal.5` is ignored, so every build of 1.3.6 counts as 1.3.6.
- A profile that has not finished onboarding gets the current version when the app first runs
  this code, and finishing onboarding sets it again. New installs therefore never get the card.
- A profile that was already onboarded has no value, so it sees the **newest** applicable release
  once, not every release it missed. If it is behind by several releases that were each recorded,
  it sees them all in one card, newest first, each under its version.
- The card, Esc and any button on a row all mark the release seen. Opening the Settings link
  marks everything seen too. Every unseen release is shown in the card; there is no quieter mode.
- If saving fails the card closes anyway and the failure is logged.
- The sheet and the pills only ever list releases up to the running app's version. After a
  downgrade, or on an older build, a newer release's features are not described, even though
  its version was already recorded as seen.

The card waits while the app is recording, a meeting is current or about to start, another dialog
is open, or the languages and appearance card is pending (it follows that card in the same launch).
It never opens during onboarding.

## "New" pills in context

`newLabel: 'settings-calendars'` puts a "New" pill beside the Calendars heading in Settings. The
clock starts when the user is told (card or Settings link), not at install. The pill goes once Settings
has been opened with that heading on screen, or 14 days after it was first shown, whichever is
first.

The state is kept **per item id**, not per place: `whatsNewLabelsSeen` holds the ids of items whose
section the user reached, and `whatsNewLabelsFirstShown` maps an item id to the time it was first
shown (for example `1.3.6-calendar-choice`). `newLabel` only says where the pill is drawn, so a
later release can reuse `'settings-calendars'` for its own item and its pill shows, even though
the 1.3.6 pill was long gone. A new place needs a name in `WhatsNewLabel`, an entry in
`WHATS_NEW_LABELS`, and a `useWhatsNewLabel` call where it is drawn.

## Changelog links

"Full changelog on GitHub" (card, Settings sheet) and "Release notes" (update-ready banner) open
the public `CHANGELOG.md` (`CHANGELOG_URL`) through the main process; the renderer cannot choose
the address. The banner link opens at the downloaded update's version, the card's at the version
just installed, and the Settings sheet's at the top. To anchor to a version, the main process
reads the raw file (3 s timeout), finds the `## [x.y.z]` heading and opens `#` plus GitHub's slug
for it, so **each CHANGELOG heading must be `## [x.y.z] — date`** for the anchor to work. If the
file cannot be read or has no such heading, the top of the changelog opens instead.

## Testing a release without building it

`package.json` stays at the public base version and the release workflow stamps the real one, so
`app.getVersion()` does not name the release in development. E2E runs only read
`AUTODOC_E2E_APP_VERSION` (for example `1.3.6`); without it an E2E run announces nothing, because
Electron reports its own version when launched from `out/`. A packaged build (`app.isPackaged`)
ignores the variable and always uses `app.getVersion()`, even if `AUTODOC_E2E=1` is set.
`e2e/whats-new.spec.ts` shows the pattern: seed `autodoc-prefs.json` with `onboardingComplete`
and no `whatsNewSeenVersion`, launch with the variable set, and dismiss the "Connect a calendar"
toast, which holds back announcements until it is closed. A test that expects nothing to be
announced must dismiss that toast too, and wait for `whats-new:get-pending` to answer, or it
passes whether or not the card would have shown.
