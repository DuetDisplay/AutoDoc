// @vitest-environment node
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const repoRoot = resolve(__dirname, '../../../..')
const script = join(repoRoot, 'scripts/dev-patch-electron-calendar.sh')
const onDarwin = process.platform === 'darwin'

// The script is bash and leans on /usr/libexec/PlistBuddy and codesign for the real work.
describe.skipIf(process.platform === 'win32')('scripts/dev-patch-electron-calendar.sh', () => {
  let work: string

  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), 'dev-patch-calendar-'))
  })
  afterEach(() => rmSync(work, { recursive: true, force: true }))

  const run = (env: Record<string, string>) =>
    spawnSync('bash', [script], { encoding: 'utf8', env: { ...process.env, ...env } })

  // A throwaway bundle (a copy of a system binary), never the repository's Electron.app.
  const makeFakeApp = (extraPlistEntries: string): string => {
    const app = join(work, 'Fake.app')
    mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
    copyFileSync('/usr/bin/true', join(app, 'Contents', 'MacOS', 'Fake'))
    writeFileSync(
      join(app, 'Contents', 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Fake</string>
<key>CFBundleIdentifier</key><string>test.dev-patch-calendar</string>
<key>CFBundlePackageType</key><string>APPL</string>
${extraPlistEntries}
</dict></plist>`
    )
    return app
  }

  it('refuses to run off macOS, whatever the host is', () => {
    // A stand-in uname on the front of PATH makes the check independent of the host.
    const bin = join(work, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Linux\n')
    chmodSync(join(bin, 'uname'), 0o755)
    const app = join(work, 'Electron.app')
    mkdirSync(join(app, 'Contents'), { recursive: true })
    writeFileSync(join(app, 'Contents', 'Info.plist'), 'untouched')

    const result = run({ PATH: `${bin}:${process.env.PATH}`, AUTODOC_ELECTRON_APP: app })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/macOS only/)
    expect(readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8')).toBe('untouched')
  })

  it('is opt-in: nothing in package.json runs it by itself', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }
    expect(pkg.scripts['dev:patch-electron-calendar']).toContain('dev-patch-electron-calendar.sh')
    for (const [name, command] of Object.entries(pkg.scripts)) {
      if (name === 'dev:patch-electron-calendar') continue
      expect(command, name).not.toContain('dev-patch-electron-calendar')
      expect(command, name).not.toContain('dev:patch-electron-calendar')
    }
  })

  it('never launches the app or asks for calendar access', () => {
    const source = readFileSync(script, 'utf8')
    // Only comments and echo lines may mention them; no command starts the app or the helper.
    const commands = source
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#') && !line.includes('echo '))
      .join('\n')
    expect(commands).not.toMatch(/\bopen\b|mac-calendar-helper|request-access|node_modules\/\.bin/)
  })

  it.skipIf(!onDarwin)(
    'adds the calendar usage strings, re-signs, and says so; a second run changes nothing',
    () => {
      const app = makeFakeApp('')

      const first = run({ AUTODOC_ELECTRON_APP: app })
      expect(first.status, first.stderr).toBe(0)
      expect(first.stdout).toContain('added:        NSCalendarsFullAccessUsageDescription')
      expect(first.stdout).toContain('added:        NSCalendarsUsageDescription')
      expect(first.stdout).toContain('re-signed:')
      const plist = readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8')
      expect(plist).toContain('NSCalendarsFullAccessUsageDescription')
      expect(spawnSync('codesign', ['--verify', '--deep', '--strict', app]).status).toBe(0)

      const second = run({ AUTODOC_ELECTRON_APP: app })
      expect(second.status, second.stderr).toBe(0)
      expect(second.stdout).toContain('already set:  NSCalendarsFullAccessUsageDescription')
      expect(second.stdout).not.toContain('re-signed:')
    }
  )

  it.skipIf(!onDarwin)(
    'sets a key that exists with an empty value instead of failing to add it',
    () => {
      const app = makeFakeApp('<key>NSCalendarsUsageDescription</key><string></string>')

      const result = run({ AUTODOC_ELECTRON_APP: app })

      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('updated:      NSCalendarsUsageDescription')
      expect(result.stdout).toContain('added:        NSCalendarsFullAccessUsageDescription')
      const read = (key: string) =>
        spawnSync('/usr/libexec/PlistBuddy', [
          '-c',
          `Print :${key}`,
          join(app, 'Contents', 'Info.plist')
        ]).stdout.toString()
      expect(read('NSCalendarsUsageDescription')).toContain('AutoDoc reads your calendars')
      expect(spawnSync('codesign', ['--verify', '--deep', '--strict', app]).status).toBe(0)
    }
  )

  it('stops with a clear message when there is no Electron.app to patch', () => {
    const result = run({ AUTODOC_ELECTRON_APP: join(work, 'Missing.app') })

    expect(existsSync(join(work, 'Missing.app'))).toBe(false)
    expect(result.status).not.toBe(0)
    // Off macOS the refusal comes first; on macOS the missing bundle is reported.
    expect(result.stderr).toMatch(onDarwin ? /Info\.plist.*not found/ : /macOS only/)
  })
})
