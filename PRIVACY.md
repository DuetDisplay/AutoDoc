# Privacy Policy

**Last updated: 2026-12-16**

AutoDoc is built so your meetings stay yours. This document explains exactly
what happens to your data — and, just as importantly, what does *not* happen.

## The short version

- **Your audio, video, transcripts, and notes never leave your computer.** All
  recording, transcription, speaker labeling, and AI note generation run
  entirely on-device.
- **No AutoDoc account.** There is nothing to sign up for.
- **No paid AI keys.** AI features run on a local [Ollama](https://ollama.com)
  instance that AutoDoc manages for you.
- **Analytics and crash reporting are strictly opt-in** and contain no meeting
  content.

## On-device processing

Everything that touches your meeting content happens locally:

| Stage | Where it runs |
|-------|---------------|
| Screen / microphone / system-audio capture | Your computer |
| Transcription (Parakeet on Windows / MLX Whisper on macOS) | Your computer |
| Speaker labeling (mic vs system audio) | Your computer |
| AI note generation (Ollama / on-device notes model) | Your computer |
| Search | Your computer |

No meeting audio, video, transcript, or generated note is ever transmitted to
Duet or any third party.

## Data storage and encryption

All recordings and derived data are stored in AutoDoc's local application-data
directory:

- macOS: `~/Library/Application Support/AutoDoc/`
- Windows: `%APPDATA%\AutoDoc\`

Meeting data is **encrypted at rest** using AES-256-GCM. When Electron
`safeStorage` is available, it protects the encryption key with macOS Keychain
on macOS and DPAPI on Windows. If `safeStorage` is unavailable, AutoDoc stores
the key locally without operating-system protection; the meeting data itself
remains AES-256-GCM encrypted. Media files use chunked, per-block authenticated
encryption; JSON files (transcripts, notes, speakers, metadata) are individually
encrypted with per-file authentication. See [`PRODUCT.md`](PRODUCT.md#encryption)
for the technical detail.

## Calendar integration (optional)

If you connect Google or Microsoft Calendar:

- Sign-in uses an OAuth worker operated by Duet **only to exchange the
  authorization code for access/refresh tokens**. The worker performs the token
  exchange and returns the tokens to the app — **it does not store your tokens,
  calendar data, or any personal information.**
- Your OAuth tokens are stored locally and, when Electron `safeStorage` is
  available, protected by the operating system. If `safeStorage` is
  unavailable, AutoDoc stores the tokens locally without operating-system
  protection.
- AutoDoc reads upcoming events (title, times, attendees, meeting links) to
  match recordings and offer speaker suggestions. This calendar data stays on
  your computer.
- For Google, AutoDoc also asks to list your calendars (the
  `calendar.calendarlist.readonly` permission) so you can choose which ones it
  reads.

If you connect Outlook (classic) on Windows or macOS Calendar on a Mac, AutoDoc
reads your calendar from that app on your computer. It uses no network
connection of its own for this, and the events stay on your computer.

Self-hosters can run their own OAuth worker so no Duet-operated service is
involved at all — see [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md).

## Software updates and aggregate download counts

Official releases may fetch update manifests and packages from Duet's
Cloudflare-hosted update service. Direct installer downloads remain on GitHub.
As with ordinary downloads, these providers receive connection information
needed to serve the files, including your IP address. Their infrastructure and
security processing is subject to their own policies.

Duet's update service keeps daily totals by requested release asset, version,
platform, request category, and response status. It does not store individual
request records, IP addresses, user agents, cookies, or device/install identifiers
in those counters. Duet sends only these aggregate totals to its private
PostHog reporting dashboard. They describe download activity, including retries;
they do not establish unique users or successful installations.

This does not enable product analytics on your device. Reporting app usage,
installed versions, or successful updates remains subject to your analytics
choice below.

## Analytics (opt-in)

AutoDoc can collect lightweight, anonymous product-usage analytics via PostHog,
**only if you opt in** during onboarding or in Settings. If you decline or have
not made a choice yet, AutoDoc sends no analytics events.

Before opt-in, AutoDoc keeps a small local-only analytics state on your device:
for example whether onboarding was completed, whether local setup finished, and
whether the first recording or first notes were generated. If you later opt in,
AutoDoc sends one coarse `analytics_state_at_consent` summary with booleans and
count buckets instead of replaying prior events.

When analytics are enabled, AutoDoc sends anonymous product-health and usage
events such as app opens, daily active use, onboarding/setup progress,
recording/processing success or failure, search result count buckets, calendar
connection status, update health, and support/diagnostic workflow outcomes. The
events are tied to a random `install_id` generated by AutoDoc. This identifier
is not a hardware fingerprint and does not include account, device, calendar, or
meeting identifiers.

AutoDoc never collects meeting content, transcripts, notes, prompts, meeting
titles, filenames, file paths, raw logs, raw device names, participant details,
calendar event details, audio, video, or screen recordings through product
analytics.

You can change your choice at any time in Settings.

## Crash reporting (opt-in)

Crash reports are handled by Sentry and are **only enabled in production when you
have opted in**. Stack traces have the machine name (`server_name`) stripped
before sending. Reports don't include window or meeting titles. If no Sentry DSN is configured at build time, crash reporting is
fully disabled.

## Third-party components

AutoDoc downloads and runs open-source components locally, including Ollama and
its AI model plus the platform-specific transcription runtime and model
(Parakeet on Windows or MLX Whisper on macOS). These downloads are standard
asset fetches and do not transmit your meeting data.

If Hugging Face can't be reached, AutoDoc downloads the same speech model files
from [ModelScope](https://modelscope.cn) or [hf-mirror](https://hf-mirror.com)
and checks each one against a pinned SHA-256 hash. Those services see your IP
address and the file being requested, as Hugging Face would, and nothing else.

## Contact

Questions about privacy? Email **team@getautodoc.com**.
