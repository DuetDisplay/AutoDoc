# AutoDoc Native

Experimental Rust and GPUI desktop client for Windows and macOS. The released Electron app remains the supported client. Use synthetic meetings while testing. The native app has no installer, updater, analytics, or dependency downloader.

## Run

Use Rust 1.93 with the MSVC toolchain and Windows SDK on Windows, or Xcode on Apple Silicon. From this directory, run

```sh
cargo run --locked --release
```

The app creates an independent `AutoDoc Native` profile under the user's application data directory. Its key is protected with Windows DPAPI or macOS Keychain. Only one writer can open the native profile. Losing the key or its OS account can make the recordings unreadable.

To browse a **copy** of a Windows profile with a DPAPI backup under the same Windows account, use

```sh
cargo run --locked --release -- --read-only "PATH_TO_PROFILE_COPY"
```

Pass the directory containing `recordings` and `autodoc-encryption.json`. This mode disables recording, editing, deletion, and reprocessing. Copy, export, playback and local questions remain available. Legacy plaintext files without a key record also work. Electron safeStorage-only keys, including existing Mac keys, are unsupported. No profile is migrated.

## Try a meeting

1. Install FFmpeg and FFplay on PATH with WebM, libopus and libvpx-vp9 support. Choose **New recording**. The default microphone is always included. Screen capture and Windows system audio are opt-in. Obtain consent before starting.
2. Optionally read the next 24 hours from a running classic Outlook instance or macOS Calendar and choose a title. On macOS, build the repository helper with `npm run build:mac-meeting-detector` from the repository root. Set `AUTODOC_MAC_CALENDAR_HELPER` to override its location.
3. Install whisper.cpp's `whisper-cli` on PATH and set `AUTODOC_WHISPER_MODEL` to a local model file. Choose a multilingual model for languages other than English. Without this variable, recording still works and processing must be started manually after configuration.
4. For notes and questions, start local Ollama with `qwen3:4b-instruct` installed. Set `AUTODOC_NOTES_MODEL=llama3.2:3b` for the smaller model. The app sends prompts only to the local service at `127.0.0.1:11434`, with proxies and redirects disabled. Use a trusted local runtime. Check generated claims against the transcript.
5. Stop recording. Open a timestamp to play the media in FFplay. Close the player to resume editing. The bottom toolbar copies or exports the selected tab. For missing PDF characters, set `AUTODOC_PDF_FONT` to a TrueType font that covers the text.

The recording writer encrypts each 64 KiB media block as it arrives. Playback and transcription decrypt tracks to a temporary directory removed on normal return. Forced termination can leave plaintext there. Exports and clipboard contents are plaintext. Screen capture covers the full desktop, which can include the AutoDoc window.

## Feature checklist

| Area | Native preview | Work before switching clients |
| --- | --- | --- |
| Library | Virtualized meeting and detail lists, title and speaker edits, trash, cancellable text search, timestamp links, light and dark themes | Search history, persistent preferences, localized UI, full migration and recovery |
| Media | Microphone, optional screen, Windows loopback, elapsed time, manual stop and separate player | Window picker, macOS system audio, track synchronization and crash recovery, embedded playback, tray and safe quit across OS lifecycle events |
| Speech | Sequential whisper.cpp transcription, Me and Them labels, language selection and retry | Managed Parakeet, MLX and Canary engines, hardware selection, automatic retries, progress and language changes during reprocessing |
| Notes | V2 reading and editing, legacy display, local generation, regeneration and copy, Markdown, DOCX and PDF exports | Full schema and evidence validation, legacy editing, generation quality, feedback and export layout parity |
| Ask AI | Selected meeting or library, bounded text retrieval, local generation | Semantic retrieval, conversation history, citation navigation and hardware gating |
| Calendar | Manual title selection from local Outlook or Calendar | OAuth, calendar selection, sync, meeting detection, reminders and auto-record |
| Distribution | Local Cargo build and CI checks | Permission onboarding, signed bundles, updater, diagnostics and opt-in reporting |

## Verify

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
# Also exercise synthetic screen, microphone and system tracks with FFmpeg and FFplay installed.
cargo test --locked -- --include-ignored
```

The synthetic media test uses generated tones and a test pattern. Set `SDL_VIDEODRIVER=dummy` and `SDL_AUDIODRIVER=dummy` to run without physical output. It does not exercise capture devices or OS permission dialogs.

## Measure

From the repository root on Windows with PowerShell 7.4+ and Node 24, run

```powershell
npm ci
npx --no-install install-electron
npx --no-install electron-vite build
cargo build --locked --release --manifest-path native/autodoc/Cargo.toml
./native/autodoc/measure.ps1
```

The script creates a fresh, synthetic profile with 200 meetings, 600 rows per transcript and V2 notes revisioned by the TypeScript implementation. Windows uses the existing DPAPI helper and Node AES-GCM. On macOS, `node native/autodoc/fixture.mjs` creates a plaintext fixture for interoperability checks. The printed profile directory contains synthetic data and logs only.

The Rust benchmark opens a new process per query. It times metadata enumeration separately from search, skips transcript reads after a notes match and retains one excerpt per matched meeting. The script then requests hidden launches and samples Windows private bytes for each app and its direct children after 18 seconds. GPUI opens read-only. Electron runs in E2E mode with local processing and Ask AI prewarming disabled. This is a development comparison of two different feature sets. It excludes live capture, model memory, GPU allocations and end-to-end transcription or generation speed.
