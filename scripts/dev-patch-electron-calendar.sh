#!/usr/bin/env bash
#
# Dev only, macOS only, opt-in: lets macOS Calendar (local) ask for calendar access under
# `npm run dev`. It adds the calendar usage strings to the dev Electron.app that lives in
# node_modules, then ad-hoc re-signs that bundle (editing the plist invalidates its signature,
# and Apple Silicon kills an app whose signature does not match).
#
# Run it by hand:   npm run dev:patch-electron-calendar
#
# It is never run automatically (no postinstall hook), never launches the app, and never asks
# for calendar access. It only edits node_modules/electron/dist/Electron.app.
#
# When you need it
#   Under `npm run dev`, Electron is started by node from a terminal or IDE. macOS then usually
#   names that terminal or IDE (Terminal, iTerm, VS Code) in the calendar prompt and in System
#   Settings > Privacy & Security > Calendars, not Electron.app. In that case calendar access
#   works as long as that app is allowed, and you do not need this script.
#   Run it only if the prompt names Electron.app, or if the request is refused without any
#   prompt because the dev Electron.app has no calendar usage string.
#
# Notes
#   - Safe to run again: it only changes what is missing, and says what it did.
#   - `npm install` (or anything that reinstalls the electron package) replaces Electron.app
#     and undoes this. Run the script again afterwards.
#   - Packaged, signed builds do not need it: electron-builder.yml adds the same strings.
#   - Override the bundle with AUTODOC_ELECTRON_APP=/path/to/Electron.app (used by tests).

set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "dev-patch-electron-calendar: macOS only (this is $(uname -s)); nothing to do." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP="${AUTODOC_ELECTRON_APP:-${REPO_ROOT}/node_modules/electron/dist/Electron.app}"
PLIST="${APP}/Contents/Info.plist"
PLISTBUDDY=/usr/libexec/PlistBuddy

# Same copy as electron-builder.yml (mac.extendInfo).
DESCRIPTION='AutoDoc reads your calendars to show upcoming meetings and name your recordings. It never changes your calendars.'
KEYS=(NSCalendarsFullAccessUsageDescription NSCalendarsUsageDescription)

if [[ ! -f "${PLIST}" ]]; then
  echo "dev-patch-electron-calendar: ${PLIST} not found. Run npm install first." >&2
  exit 1
fi

changed=0
for key in "${KEYS[@]}"; do
  # Whether the key exists is decided by Print's exit status, not by its text: an existing key
  # with an empty value prints nothing, and Add on it would fail.
  if current="$("${PLISTBUDDY}" -c "Print :${key}" "${PLIST}" 2>/dev/null)"; then
    if [[ "${current}" == "${DESCRIPTION}" ]]; then
      echo "already set:  ${key}"
    else
      "${PLISTBUDDY}" -c "Set :${key} ${DESCRIPTION}" "${PLIST}"
      echo "updated:      ${key}"
      changed=1
    fi
  else
    "${PLISTBUDDY}" -c "Add :${key} string ${DESCRIPTION}" "${PLIST}"
    echo "added:        ${key}"
    changed=1
  fi
done

# Re-sign when the plist changed, or when the signature does not verify (for example after an
# interrupted earlier run).
if [[ "${changed}" -eq 1 ]] || ! codesign --verify --deep --strict "${APP}" >/dev/null 2>&1; then
  codesign --force --deep --sign - "${APP}"
  echo "re-signed:    ${APP} (ad-hoc)"
else
  echo "signature ok: ${APP}"
fi

codesign --verify --deep --strict "${APP}"
echo "verified:     ${APP}"
