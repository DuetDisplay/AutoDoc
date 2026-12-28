import { execFileSync } from 'node:child_process'
import { createCipheriv, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  computeNotesAttributionRevision,
  computeNotesRevision,
  computeTranscriptRevision
} from '../../src/main/services/notes-revision.ts'

// Node 22.18+ strips the type-only imports in the production revision code.
// Use a fresh profile every time. Never read the user's settings or meetings.
const root = mkdtempSync(join(tmpdir(), 'autodoc-bench-'))
const key = randomBytes(32)
const encrypted = process.platform === 'win32'
if (encrypted) {
  const helper = fileURLToPath(
    new URL('../win-meeting-detector/bin/win-meeting-detector.exe', import.meta.url)
  )
  const protectedKey = execFileSync(helper, ['--protect-key'], { input: key, windowsHide: true })
  writeFileSync(
    join(root, 'autodoc-encryption.json'),
    JSON.stringify({
      encryption_key_version: 1,
      encryption_key_dpapi: protectedKey.toString('base64')
    })
  )
}

function save(dir, name, value) {
  const bytes = Buffer.from(JSON.stringify(value))
  if (!encrypted) return writeFileSync(join(dir, name), bytes)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(name))
  const body = Buffer.concat([cipher.update(bytes), cipher.final()])
  writeFileSync(
    join(dir, name),
    Buffer.concat([Buffer.from('ADOC'), iv, cipher.getAuthTag(), body])
  )
}

for (let i = 0; i < 200; ++i) {
  const meetingId = 'example-' + i
  const dir = join(root, 'recordings', meetingId)
  mkdirSync(dir, { recursive: true })
  const startedAt = 1700000000000 + i * 3600000
  save(dir, 'metadata.json', {
    startedAt,
    stoppedAt: startedAt + 3600000,
    durationSeconds: 3600,
    sourceName: 'Planning ' + i
  })
  const lines = Array.from({ length: 600 }, (_, n) => ({
    id: String(n),
    meetingId,
    startMs: n * 6000,
    endMs: n * 6000 + 5000,
    text:
      n === 598
        ? 'The lighthouse needs a new lens.'
        : 'Review progress and discuss the next milestone for the team.',
    speaker: n % 2 ? 'Me' : 'Them',
    confidence: -1
  }))
  save(dir, 'transcript.json', lines)
  const content = {
    overview: {
      text: 'Review the project schedule.',
      sources: [{ startMs: 0, endMs: 5000 }],
      provenance: 'generated'
    },
    keyTakeaways: [],
    sections: [],
    decisions: [],
    nextSteps: []
  }
  const sourceTranscriptRevision = computeTranscriptRevision(meetingId, lines)
  const sourceAttributionRevision = computeNotesAttributionRevision(meetingId, lines)
  save(dir, 'notes.json', {
    schemaVersion: 2,
    meetingId,
    sourceTranscriptRevision,
    sourceAttributionRevision,
    revision: computeNotesRevision(
      meetingId,
      sourceTranscriptRevision,
      sourceAttributionRevision,
      content
    ),
    ...content
  })
}
console.log(root)
