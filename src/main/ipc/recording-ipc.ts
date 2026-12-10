// src/main/ipc/recording-ipc.ts
import { ipcMain, desktopCapturer, BrowserWindow } from 'electron'
import type { Dirent } from 'fs'
import { appendFile, readFile, readdir, rm, stat, unlink, writeFile } from 'fs/promises'
import { basename, join } from 'path'
import { spawn } from 'child_process'
import { RecordingService, RecordingShutdownError } from '../services/recording'
import { TranscriptionService } from '../services/transcription'
import type { WhisperManager } from '../services/whisper-manager'
import type { CalendarManager } from '../services/calendar-manager'
import { decryptFileToTemp, encryptFileInPlace, encryptJSON, isEncrypted } from '../services/crypto'
import { matchCalendarEvent, readMetadata } from '../services/calendar-matcher'
import { buildRecordingTitle, getRecordingDisplayCalendarTitle } from '../services/recording-title'
import { getMainUiLanguage } from '../services/ui-locale'
import { logAutodocEvent, logAutodocFailure } from '../services/autodoc-log'
import { logQaGateFinalizingRecovery } from '../services/qa-gate-log'
import { getStorageDiagnostics } from '../services/storage-manager'
import { refreshTray } from '../services/tray'
import { getE2ECalendarEvents, getE2ERecordingSources } from '../services/e2e-fixtures'
import { renameWithRetry, replaceFileWithRetry } from '../services/file-operation-retry'
import { captureMessage } from '../services/sentry-reporter'
import { isDiskFullError } from '../services/disk-full'
import { isMeetingDirMissing } from '../services/meeting-dir'
import { createRecentEventsCache } from '../services/recent-events-cache'
import { createFfmpegExitError, withSentryFingerprint } from '../services/sentry-fingerprint'
import {
  DEFAULT_MEETING_LANGUAGE,
  normalizeMeetingLanguage,
  type MeetingLanguageCode
} from '../../shared/meeting-language'
import type {
  CalendarEvent,
  RecordingChunkResult,
  RecordingEntry,
  RecordingSource,
  RecordingState,
  MeetingMetadata,
  RecordingTrackingContext
} from '../../shared/types'

const SEGMENT_PAD_WIDTH = 4
const isE2E = process.env.AUTODOC_E2E === '1'
const isWindows = process.platform === 'win32'
const CALENDAR_MATCH_LOOKBACK_DAYS = 30
const WINDOWS_CALENDAR_CACHE_TTL_MS = 30_000
// recording:list polls every couple of seconds; the calendar behind it need not.
const MAC_CALENDAR_LOOKUP_CACHE_TTL_MS = 5 * 60 * 1000
// A read that skipped an account or calendar (offline, a failed token refresh) is reused only briefly.
const MAC_CALENDAR_LOOKUP_INCOMPLETE_TTL_MS = 30 * 1000
const RECORDING_DEBUG_PREFIX = '[recording-debug]'
const RAPID_ABORT_WITHOUT_MEDIA_MAX_DURATION_SECONDS = 5
// Recorders have no output for about the first second, so a shorter recording is expected to be empty.
const RAPID_ABORT_WITHOUT_MEDIA_MIN_REPORT_SECONDS = 3
// If the renderer never sends recording:finalize-stop after a stop (crash, early
// bail on a zero-length recording, IPC failure), run post-processing anyway so
// the meeting cannot wedge in the "wrapping up" state until the next app launch.
const WINDOWS_FINALIZE_WATCHDOG_MS = 60_000
const FFMPEG_STALL_TIMEOUT_MS = 10 * 60_000
// After a disk-full post-processing failure, automatic recovery leaves the meeting alone for
// this long (so it does not burn freed space on a loop) and then tries again.
const DISK_FULL_RETRY_BACKOFF_MS = 30 * 60_000
const segmentTimingWriteQueues = new Map<string, Promise<void>>()
const windowsVideoJobQueue: string[] = []
const windowsVideoJobInFlight = new Set<string>()
let windowsVideoJobProcessing = false

interface CapturerSourceForSerialization {
  id: string
  name: string
  thumbnail: Electron.NativeImage | null | undefined
  appIcon: Electron.NativeImage | null | undefined
}

export function getRecordingSourceCaptureOptions(
  platform: NodeJS.Platform = process.platform
): Electron.SourcesOptions {
  if (platform === 'win32') {
    return {
      types: ['window', 'screen'],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: true
    }
  }

  return {
    types: ['window', 'screen'],
    thumbnailSize: { width: 320, height: 180 }
  }
}

function getUsableNativeImageDataUrl(image: Electron.NativeImage | null | undefined): string {
  if (!image) return ''
  try {
    if (image.isEmpty()) return ''
    const dataUrl = image.toDataURL()
    const payloadStart = dataUrl.indexOf(',')
    if (!dataUrl.startsWith('data:image/') || payloadStart < 0) return ''
    return dataUrl.slice(payloadStart + 1).trim() ? dataUrl : ''
  } catch {
    return ''
  }
}

export function serializeRecordingSource(
  source: CapturerSourceForSerialization,
  platform: NodeJS.Platform = process.platform
): RecordingSource {
  const thumbnailDataUrl = platform === 'win32' ? '' : getUsableNativeImageDataUrl(source.thumbnail)
  const iconDataUrl = platform === 'win32' ? getUsableNativeImageDataUrl(source.appIcon) : ''

  return {
    id: source.id,
    name: source.name,
    thumbnailDataUrl,
    ...(iconDataUrl ? { iconDataUrl } : {})
  }
}

interface SegmentTimingEntry {
  type: 'video' | 'mic' | 'system'
  segmentIndex: number
  offsetMs?: number
  endOffsetMs?: number
}

function getSegmentBaseName(type: 'video' | 'mic' | 'system'): string {
  return type === 'video' ? 'screen' : type
}

function isSegmentFilename(name: string, baseName: string): boolean {
  // Only real numbered segments; leftovers like screen-muxed.webm must never match.
  return new RegExp(`^${baseName}-\\d+\\.webm$`).test(name)
}

function getFinalFilename(type: 'video' | 'mic' | 'system'): string {
  return `${getSegmentBaseName(type)}.webm`
}

function getSegmentFilename(type: 'video' | 'mic' | 'system', segmentIndex: number): string {
  return `${getSegmentBaseName(type)}-${String(segmentIndex).padStart(SEGMENT_PAD_WIDTH, '0')}.webm`
}

function concatFileLine(segmentPath: string): string {
  return `file '${segmentPath.replace(/'/g, "'\\''")}'`
}

function joinConcatList(lines: string[]): string {
  return `${lines.join('\n')}\n`
}

export function buildVideoConcatList(
  segmentPaths: string[],
  offsetsMs: Array<number | undefined>,
  endOffsetsMs?: Array<number | undefined>
): {
  listFile: string
  appliedTimelineGaps: boolean
  totalGapMs: number | null
  gapsMs: number[] | null
  timelineSpanMs: number | null
} {
  const fileOnlyList = joinConcatList(
    segmentPaths.map((segmentPath) => concatFileLine(segmentPath))
  )
  const noGaps = {
    listFile: fileOnlyList,
    appliedTimelineGaps: false,
    totalGapMs: null,
    gapsMs: null,
    timelineSpanMs: null
  }

  if (
    segmentPaths.length < 2 ||
    offsetsMs.length !== segmentPaths.length ||
    offsetsMs.some((offset) => typeof offset !== 'number')
  ) {
    return noGaps
  }

  const offsets = offsetsMs as number[]
  const durationsMs: number[] = []
  for (let i = 0; i < offsets.length - 1; i += 1) {
    const durationMs = offsets[i + 1] - offsets[i]
    if (!(durationMs > 0)) {
      return noGaps
    }
    durationsMs.push(durationMs)
  }

  const lines: string[] = []
  for (let i = 0; i < segmentPaths.length; i += 1) {
    lines.push(concatFileLine(segmentPaths[i]))
    if (i < durationsMs.length) {
      lines.push(`duration ${(durationsMs[i] / 1000).toFixed(3)}`)
    }
  }

  const nonLastEnds = endOffsetsMs?.slice(0, offsets.length - 1)
  const hasCompleteEnds =
    Boolean(nonLastEnds) &&
    nonLastEnds!.length === offsets.length - 1 &&
    nonLastEnds!.every((end) => typeof end === 'number')

  let gapsMs: number[] | null = null
  let totalGapMs: number | null = null
  if (hasCompleteEnds && nonLastEnds) {
    gapsMs = nonLastEnds.map((end, index) => Math.max(0, offsets[index + 1] - (end as number)))
    totalGapMs = gapsMs.reduce((sum, gap) => sum + gap, 0)
  }

  return {
    listFile: joinConcatList(lines),
    appliedTimelineGaps: true,
    totalGapMs,
    gapsMs,
    timelineSpanMs: offsets[offsets.length - 1] - offsets[0]
  }
}

function logRecordingDebug(
  message: string,
  meetingId?: string,
  context?: Record<string, unknown>
): void {
  logAutodocEvent({
    area: 'recording',
    message,
    meetingId,
    context
  })
  console.log(RECORDING_DEBUG_PREFIX, message, {
    meetingId: meetingId ?? null,
    ...(context ?? {})
  })
}

// Diagnostics for "attached to the wrong event": which calendar event the renderer's
// selection pointed at versus which one matchCalendarEvent picks. Ids and booleans only.
const recordingSelectionEventIds = new Map<string, string | null>()
const loggedAttachmentMatches = new Map<string, string | null>()

function logRecordingAttachment(
  meetingId: string,
  phase: 'recording_started' | 'calendar_title_resolved',
  matched: CalendarEvent | null,
  calendarConnected: boolean
): void {
  // Only recordings started in this session have a known selection context.
  if (!recordingSelectionEventIds.has(meetingId)) return
  const matchedEventId = matched?.id ?? null
  const key = `${meetingId}:${phase}`
  if (loggedAttachmentMatches.has(key) && loggedAttachmentMatches.get(key) === matchedEventId) {
    return
  }
  loggedAttachmentMatches.set(key, matchedEventId)
  const selectionEventId = recordingSelectionEventIds.get(meetingId) ?? null
  logAutodocEvent({
    area: 'recording',
    message: 'Recording calendar attachment',
    meetingId,
    context: {
      phase,
      hasSelectionEvent: selectionEventId !== null,
      hasMatchedEvent: matchedEventId !== null,
      matchedIsAllDay: matched ? matched.isAllDay === true : null,
      matchesSelection: selectionEventId !== null && selectionEventId === matchedEventId,
      calendarConnected
    }
  })
}

function getSourceTypeFromId(sourceId: string | null | undefined): 'window' | 'screen' | 'unknown' {
  if (!sourceId) return 'unknown'
  return sourceId.startsWith('screen:') ? 'screen' : 'window'
}

function isRecordingMediaFilename(name: string): boolean {
  return /^(screen|mic|system)(-\d+)?\.webm$/.test(name) || name === 'audio.webm'
}

export function spawnFfmpegWithStallDetection(
  label: string,
  ffmpegPath: string,
  args: string[],
  options?: { meetingId?: string; stallTimeoutMs?: number }
): Promise<void> {
  const e2eStallTimeoutMs =
    isE2E && process.env.AUTODOC_E2E_FFMPEG_STALL_TIMEOUT_MS
      ? Number(process.env.AUTODOC_E2E_FFMPEG_STALL_TIMEOUT_MS)
      : Number.NaN
  const stallTimeoutMs =
    options?.stallTimeoutMs ??
    (Number.isFinite(e2eStallTimeoutMs) && e2eStallTimeoutMs > 0
      ? e2eStallTimeoutMs
      : FFMPEG_STALL_TIMEOUT_MS)
  const meetingId = options?.meetingId
  const startedAt = Date.now()
  const forcedE2EStall = isE2E && process.env.AUTODOC_E2E_FFMPEG_STALL_LABEL === label

  if (forcedE2EStall) {
    logRecordingDebug(`ffmpeg ${label} started`, meetingId, {
      argCount: args.length,
      stallTimeoutMs,
      forcedE2EStall: true
    })
    return new Promise((_, reject) => {
      setTimeout(() => {
        logRecordingDebug(`ffmpeg ${label} finished`, meetingId, {
          exitCode: null,
          elapsedMs: Date.now() - startedAt,
          stallKilled: true,
          forcedE2EStall: true
        })
        reject(
          withSentryFingerprint(
            new Error(`ffmpeg ${label} stalled after ${stallTimeoutMs}ms with no progress: `),
            ['ffmpeg-exit', label, 'stalled']
          )
        )
      }, stallTimeoutMs)
    })
  }

  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, ['-progress', 'pipe:1', '-nostats', ...args])
    let stderr = ''
    let stallTimer: ReturnType<typeof setTimeout> | null = null
    let settled = false
    let stallKilled = false

    const clearStallTimer = (): void => {
      if (stallTimer) {
        clearTimeout(stallTimer)
        stallTimer = null
      }
    }

    const settle = (callback: () => void): void => {
      if (settled) return
      settled = true
      clearStallTimer()
      callback()
    }

    const rejectStall = (): void => {
      reject(
        withSentryFingerprint(
          new Error(
            `ffmpeg ${label} stalled after ${stallTimeoutMs}ms with no progress: ${stderr.slice(-500)}`
          ),
          ['ffmpeg-exit', label, 'stalled']
        )
      )
    }

    const resetStallTimer = (): void => {
      clearStallTimer()
      stallTimer = setTimeout(() => {
        stallKilled = true
        proc.kill()
        settle(rejectStall)
      }, stallTimeoutMs)
    }

    logRecordingDebug(`ffmpeg ${label} started`, meetingId, {
      argCount: args.length,
      stallTimeoutMs
    })

    resetStallTimer()

    proc.on('error', (err) => {
      settle(() => {
        reject(new Error(`ffmpeg ${label} spawn failed: ${err.message}`))
      })
    })
    proc.stderr.on('data', (data: Buffer) => {
      stderr += data.toString()
      if (stderr.length > 10_000) {
        stderr = stderr.slice(-5_000)
      }
    })
    proc.stdout.on('data', () => {
      resetStallTimer()
    })
    proc.on('close', (code) => {
      settle(() => {
        logRecordingDebug(`ffmpeg ${label} finished`, meetingId, {
          exitCode: code,
          elapsedMs: Date.now() - startedAt,
          stallKilled
        })
        if (stallKilled) {
          rejectStall()
          return
        }
        if (code === 0) resolve()
        else {
          reject(
            createFfmpegExitError(
              label,
              code,
              `ffmpeg ${label} exited with code ${code}: ${stderr.slice(-500)}`
            )
          )
        }
      })
    })
  })
}

async function encryptScreenWebmIfNeeded(
  meetingDir: string,
  meetingId?: string,
  onError?: (err: unknown) => void
): Promise<void> {
  const screenPath = join(meetingDir, 'screen.webm')
  try {
    const exists = await stat(screenPath).catch(() => null)
    if (exists && !(await isEncrypted(screenPath))) {
      await encryptFileInPlace(screenPath)
    }
  } catch (err) {
    logAutodocFailure({
      area: 'recording',
      message: 'Failed to encrypt screen.webm after video post-processing',
      error: err,
      meetingId
    })
    console.error(`Failed to encrypt ${screenPath}:`, err)
    onError?.(err)
  }
}

/** Merge two audio files into one using amix filter. */
function mergeAudioFiles(
  ffmpegPath: string,
  input1: string,
  input2: string,
  outputPath: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, [
      '-i',
      input1,
      '-i',
      input2,
      '-filter_complex',
      'amix=inputs=2:duration=longest:normalize=1',
      '-c:a',
      'libopus',
      '-b:a',
      '48k',
      '-compression_level',
      '0',
      '-application',
      'audio',
      '-y',
      outputPath
    ])
    let stderr = ''
    proc.on('error', (err) => reject(new Error(`ffmpeg merge spawn failed: ${err.message}`)))
    proc.stderr.on('data', (data: Buffer) => {
      stderr += data.toString()
    })
    proc.on('close', (code) => {
      if (code === 0) resolve()
      else {
        reject(
          createFfmpegExitError(
            'recording-merge',
            code,
            `ffmpeg merge exited with code ${code}: ${stderr.slice(-500)}`
          )
        )
      }
    })
  })
}

function concatAudioSegments(
  ffmpegPath: string,
  listPath: string,
  outputPath: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, [
      '-fflags',
      '+genpts',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-vn',
      '-af',
      'aresample=async=1:first_pts=0',
      '-c:a',
      'libopus',
      '-b:a',
      '48k',
      '-compression_level',
      '0',
      '-application',
      'audio',
      '-y',
      outputPath
    ])
    let stderr = ''
    proc.on('error', (err) => reject(new Error(`ffmpeg audio concat spawn failed: ${err.message}`)))
    proc.stderr.on('data', (data: Buffer) => {
      stderr += data.toString()
    })
    proc.on('close', (code) => {
      if (code === 0) resolve()
      else {
        reject(
          createFfmpegExitError(
            'audio-concat',
            code,
            `ffmpeg audio concat exited with code ${code}: ${stderr.slice(-500)}`
          )
        )
      }
    })
  })
}

function mixAudioSegmentsWithOffsets(
  ffmpegPath: string,
  segmentPaths: string[],
  offsetsMs: number[],
  outputPath: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const inputArgs = segmentPaths.flatMap((segmentPath) => ['-i', segmentPath])
    const preparedInputs = offsetsMs.map((offsetMs, index) => {
      const delayMs = Math.max(0, Math.round(offsetMs))
      return `[${index}:a]asetpts=PTS-STARTPTS,adelay=${delayMs}:all=1[a${index}]`
    })
    const mixedInputs = offsetsMs.map((_, index) => `[a${index}]`).join('')
    const filterComplex = `${preparedInputs.join(';')};${mixedInputs}amix=inputs=${offsetsMs.length}:duration=longest:normalize=0,aresample=async=1:first_pts=0[out]`
    const proc = spawn(ffmpegPath, [
      '-fflags',
      '+genpts',
      ...inputArgs,
      '-filter_complex',
      filterComplex,
      '-map',
      '[out]',
      '-c:a',
      'libopus',
      '-b:a',
      '48k',
      '-compression_level',
      '0',
      '-application',
      'audio',
      '-y',
      outputPath
    ])
    let stderr = ''
    proc.on('error', (err) =>
      reject(new Error(`ffmpeg audio timeline mix spawn failed: ${err.message}`))
    )
    proc.stderr.on('data', (data: Buffer) => {
      stderr += data.toString()
    })
    proc.on('close', (code) => {
      if (code === 0) resolve()
      else {
        reject(
          createFfmpegExitError(
            'audio-mix',
            code,
            `ffmpeg audio timeline mix exited with code ${code}: ${stderr.slice(-500)}`
          )
        )
      }
    })
  })
}

function concatVideoSegmentsCopy(
  ffmpegPath: string,
  listPath: string,
  outputPath: string,
  meetingId?: string
): Promise<void> {
  return spawnFfmpegWithStallDetection(
    'video concat copy',
    ffmpegPath,
    [
      '-fflags',
      '+genpts',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-map',
      '0:v:0',
      '-an',
      '-c',
      'copy',
      '-y',
      outputPath
    ],
    { meetingId }
  )
}

function concatVideoSegments(
  ffmpegPath: string,
  listPath: string,
  outputPath: string,
  meetingId?: string
): Promise<void> {
  return spawnFfmpegWithStallDetection(
    'video concat',
    ffmpegPath,
    [
      '-fflags',
      '+genpts',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-map',
      '0:v:0',
      '-an',
      '-c:v',
      'libvpx-vp9',
      '-deadline',
      'good',
      '-cpu-used',
      '6',
      '-row-mt',
      '1',
      '-crf',
      '34',
      '-b:v',
      '0',
      '-y',
      outputPath
    ],
    { meetingId }
  )
}

async function validateConcatenatedVideo(
  ffmpegPath: string,
  outputPath: string,
  segmentPaths: string[]
): Promise<boolean> {
  const outputStat = await stat(outputPath).catch(() => null)
  if (!outputStat || outputStat.size === 0) {
    return false
  }

  let totalSegmentSize = 0
  for (const segmentPath of segmentPaths) {
    const segmentStat = await stat(segmentPath).catch(() => null)
    if (!segmentStat) {
      return false
    }
    totalSegmentSize += segmentStat.size
  }

  if (outputStat.size < totalSegmentSize * 0.5) {
    return false
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegPath, [
        '-v',
        'error',
        '-ss',
        '0',
        '-t',
        '1',
        '-i',
        outputPath,
        '-f',
        'null',
        '-'
      ])
      let stderr = ''
      proc.on('error', (err) => reject(err))
      proc.stderr.on('data', (data: Buffer) => {
        stderr += data.toString()
      })
      proc.on('close', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`ffmpeg validation exited with code ${code}: ${stderr.slice(-500)}`))
      })
    })
    return true
  } catch {
    return false
  }
}

async function assembleSegmentedCaptureFile(
  meetingDir: string,
  type: 'video' | 'mic' | 'system',
  ffmpegPath: string | null,
  meetingId?: string
): Promise<void> {
  const finalFilename = getFinalFilename(type)
  const finalPath = join(meetingDir, finalFilename)
  const segmentPrefix = `${getSegmentBaseName(type)}-`
  const segmentNames = (await readdir(meetingDir))
    .filter((name) => isSegmentFilename(name, getSegmentBaseName(type)))
    .sort((a, b) => a.localeCompare(b))

  if (segmentNames.length === 0) {
    return
  }

  await unlink(finalPath).catch(() => {})

  if (segmentNames.length === 1) {
    await renameWithRetry(join(meetingDir, segmentNames[0]), finalPath)
    return
  }

  if (!ffmpegPath) {
    throw new Error(`Cannot assemble ${finalFilename} without ffmpeg`)
  }

  const listPath = join(meetingDir, `${segmentPrefix}concat.txt`)
  const segmentPaths = segmentNames.map((name) => join(meetingDir, name))
  let listFile = joinConcatList(segmentPaths.map((segmentPath) => concatFileLine(segmentPath)))
  let appliedTimelineGaps = false
  let totalGapMs: number | null = null
  let gapsMs: number[] | null = null
  let timelineSpanMs: number | null = null

  if (type === 'video') {
    const timingOffsets = await readSegmentTimings(meetingDir, 'video')
    const timingEnds = await readSegmentEnds(meetingDir, 'video')
    const segmentIndexes = segmentNames.map((name) => {
      const match = name.match(/-(\d+)\.webm$/)
      return match ? Number.parseInt(match[1], 10) : Number.NaN
    })
    const segmentOffsets = segmentIndexes.map(
      (segmentIndex) => timingOffsets.get(segmentIndex) ?? (segmentIndex === 0 ? 0 : undefined)
    )
    const segmentEnds = segmentIndexes.map((segmentIndex) => timingEnds.get(segmentIndex))
    for (let i = 0; i < segmentIndexes.length - 1; i += 1) {
      const endOffsetMs = segmentEnds[i]
      const nextStartMs = segmentOffsets[i + 1]
      if (
        typeof endOffsetMs === 'number' &&
        typeof nextStartMs === 'number' &&
        endOffsetMs > nextStartMs
      ) {
        logRecordingDebug('video segment end overlaps next start', meetingId, {
          segmentIndex: segmentIndexes[i],
          endOffsetMs,
          nextStartMs
        })
      }
    }
    const videoList = buildVideoConcatList(segmentPaths, segmentOffsets, segmentEnds)
    listFile = videoList.listFile
    appliedTimelineGaps = videoList.appliedTimelineGaps
    totalGapMs = videoList.totalGapMs
    gapsMs = videoList.gapsMs
    timelineSpanMs = videoList.timelineSpanMs
  }

  await writeFile(listPath, listFile, 'utf-8')

  try {
    if (type === 'video') {
      const copyStartedAt = Date.now()
      let usedCopyPath = false
      try {
        await concatVideoSegmentsCopy(ffmpegPath, listPath, finalPath, meetingId)
        const valid = await validateConcatenatedVideo(ffmpegPath, finalPath, segmentPaths)
        if (!valid) {
          await unlink(finalPath).catch(() => {})
          throw new Error('stream-copy concat validation failed')
        }
        usedCopyPath = true
        logRecordingDebug('assembled segmented video with stream-copy concat', meetingId, {
          segmentCount: segmentNames.length,
          finalFilename,
          elapsedMs: Date.now() - copyStartedAt,
          appliedTimelineGaps,
          totalGapMs,
          gapsMs,
          timelineSpanMs
        })
      } catch (copyErr) {
        logRecordingDebug(
          'stream-copy video concat failed or invalid; falling back to VP9 re-encode',
          meetingId,
          {
            error: copyErr instanceof Error ? copyErr.message : String(copyErr),
            segmentCount: segmentNames.length,
            appliedTimelineGaps,
            totalGapMs,
            gapsMs,
            timelineSpanMs
          }
        )
        const reencodeStartedAt = Date.now()
        await concatVideoSegments(ffmpegPath, listPath, finalPath, meetingId)
        logRecordingDebug('assembled segmented video with VP9 re-encode concat', meetingId, {
          segmentCount: segmentNames.length,
          finalFilename,
          elapsedMs: Date.now() - reencodeStartedAt,
          copyAttempted: !usedCopyPath,
          appliedTimelineGaps,
          totalGapMs,
          gapsMs,
          timelineSpanMs
        })
      }
    } else {
      const timingOffsets = await readSegmentTimings(meetingDir, type)
      const segmentOffsets = segmentNames.map((name) => {
        const match = name.match(/-(\d+)\.webm$/)
        const segmentIndex = match ? Number.parseInt(match[1], 10) : Number.NaN
        return timingOffsets.get(segmentIndex) ?? (segmentIndex === 0 ? 0 : undefined)
      })
      if (segmentOffsets.every((offset): offset is number => typeof offset === 'number')) {
        await mixAudioSegmentsWithOffsets(ffmpegPath, segmentPaths, segmentOffsets, finalPath)
        logRecordingDebug('assembled segmented audio with timeline offsets', undefined, {
          segmentCount: segmentNames.length,
          finalFilename
        })
      } else {
        await concatAudioSegments(ffmpegPath, listPath, finalPath)
      }
    }
    await Promise.all(segmentPaths.map((segmentPath) => unlink(segmentPath).catch(() => {})))
  } finally {
    await unlink(listPath).catch(() => {})
  }
}

function normalizeCaptureSourceError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err)
  const normalized = message.toLowerCase()

  if (
    normalized.includes('denied') ||
    normalized.includes('not permitted') ||
    normalized.includes('permission')
  ) {
    return new Error(
      'AutoDoc could not list capture sources. Screen recording permission may be missing.'
    )
  }

  return err instanceof Error ? err : new Error(message)
}

async function readSegmentTimingEntries(meetingDir: string): Promise<SegmentTimingEntry[]> {
  const timingPath = join(meetingDir, 'segment-timings.json')
  const raw = await readFile(timingPath, 'utf-8').catch(() => null)
  if (!raw) {
    return []
  }

  try {
    return JSON.parse(raw) as SegmentTimingEntry[]
  } catch {
    return []
  }
}

async function readSegmentTimings(
  meetingDir: string,
  type: 'video' | 'mic' | 'system'
): Promise<Map<number, number>> {
  const parsed = await readSegmentTimingEntries(meetingDir)
  return new Map(
    parsed
      .filter((entry) => entry.type === type && Number.isFinite(entry.offsetMs))
      .map((entry) => [entry.segmentIndex, Math.max(0, entry.offsetMs as number)])
  )
}

async function readSegmentEnds(
  meetingDir: string,
  type: 'video' | 'mic' | 'system'
): Promise<Map<number, number>> {
  const parsed = await readSegmentTimingEntries(meetingDir)
  return new Map(
    parsed
      .filter((entry) => entry.type === type && Number.isFinite(entry.endOffsetMs))
      .map((entry) => [entry.segmentIndex, Math.max(0, entry.endOffsetMs as number)])
  )
}

function enqueueSegmentTimingWrite(
  timingPath: string,
  mutate: (existing: SegmentTimingEntry[]) => SegmentTimingEntry[]
): Promise<void> {
  const previousWrite = segmentTimingWriteQueues.get(timingPath) ?? Promise.resolve()
  const nextWrite = previousWrite
    .catch(() => {})
    .then(async () => {
      const existing = await readFile(timingPath, 'utf-8')
        .then((raw) => JSON.parse(raw) as SegmentTimingEntry[])
        .catch(() => [] as SegmentTimingEntry[])
      await writeFile(timingPath, JSON.stringify(mutate(existing), null, 2))
    })
    .finally(() => {
      if (segmentTimingWriteQueues.get(timingPath) === nextWrite) {
        segmentTimingWriteQueues.delete(timingPath)
      }
    })

  segmentTimingWriteQueues.set(timingPath, nextWrite)
  return nextWrite
}

async function assembleRecordingAudioSegments(
  meetingDir: string,
  ffmpegPath: string | null
): Promise<void> {
  await assembleSegmentedCaptureFile(meetingDir, 'mic', ffmpegPath)
  await assembleSegmentedCaptureFile(meetingDir, 'system', ffmpegPath)
}

async function assembleRecordingVideoSegment(
  meetingDir: string,
  ffmpegPath: string | null,
  meetingId?: string
): Promise<void> {
  await assembleSegmentedCaptureFile(meetingDir, 'video', ffmpegPath, meetingId)
}

async function getSegmentedCapturePresence(meetingDir: string): Promise<{
  hasSegmentedAudio: boolean
  hasSegmentedVideo: boolean
  hasTranscript: boolean
  hasNotes: boolean
}> {
  const names = await readdir(meetingDir).catch(() => [] as string[])
  return {
    hasSegmentedAudio: names.some(
      (name) =>
        isSegmentFilename(name, 'mic') ||
        isSegmentFilename(name, 'system') ||
        isSegmentFilename(name, 'audio')
    ),
    hasSegmentedVideo: names.some((name) => isSegmentFilename(name, 'screen')),
    hasTranscript: names.includes('transcript.json'),
    hasNotes: names.includes('notes.json')
  }
}

async function isWindowsVideoWorkNeeded(meetingDir: string): Promise<boolean> {
  const segmentedPresence = await getSegmentedCapturePresence(meetingDir)
  if (segmentedPresence.hasSegmentedVideo) {
    return true
  }
  const videoStat = await stat(join(meetingDir, 'screen.webm')).catch(() => null)
  return videoStat !== null
}

async function decryptAudioForMux(filePath: string, tempFiles: string[]): Promise<string> {
  if (await isEncrypted(filePath)) {
    const temp = await decryptFileToTemp(filePath)
    tempFiles.push(temp)
    return temp
  }
  return filePath
}

async function maybeReportRapidAbortWithoutMedia(params: {
  meetingDir: string
  meetingId: string
  durationSeconds: number
  sourceId: string | null
  sourceName: string | null
  recordingIntent: RecordingState['recordingIntent']
}): Promise<void> {
  if (params.durationSeconds > RAPID_ABORT_WITHOUT_MEDIA_MAX_DURATION_SECONDS) {
    return
  }

  const names = await readdir(params.meetingDir).catch(() => [] as string[])
  const mediaFiles = names.filter(isRecordingMediaFilename).sort()
  if (mediaFiles.length > 0) {
    return
  }

  const sourceType = getSourceTypeFromId(params.sourceId)
  const context = {
    durationSeconds: params.durationSeconds,
    sourceId: params.sourceId,
    // Window titles stay out of the log and Sentry.
    hasSourceName: Boolean(params.sourceName),
    sourceType,
    recordingIntent: params.recordingIntent ?? null,
    meetingDir: params.meetingDir,
    mediaFiles
  }

  logAutodocEvent({
    area: 'recording',
    level: 'warn',
    message: 'Recording stopped shortly after start with no captured media',
    meetingId: params.meetingId,
    context
  })

  if (params.durationSeconds < RAPID_ABORT_WITHOUT_MEDIA_MIN_REPORT_SECONDS) return

  captureMessage('Recording stopped shortly after start with no captured media', {
    area: 'recording',
    meetingId: params.meetingId,
    level: 'warning',
    tags: {
      feature_area: 'recording',
      recording_phase: 'start',
      recording_intent: params.recordingIntent ?? 'unknown',
      source_type: sourceType
    },
    extra: context
  })
}

/** Mux audio track into video file so playback has both video and audio. */
function muxAudioIntoVideo(
  ffmpegPath: string,
  videoPath: string,
  audioPath: string,
  outputPath: string,
  meetingId?: string
): Promise<void> {
  return spawnFfmpegWithStallDetection(
    'mux',
    ffmpegPath,
    [
      '-fflags',
      '+genpts',
      '-i',
      videoPath,
      '-i',
      audioPath,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c',
      'copy',
      '-avoid_negative_ts',
      'make_zero',
      '-y',
      outputPath
    ],
    { meetingId }
  )
}

/** Remux a WebM file to add cue points (seek index) for proper seeking.
 *  MediaRecorder streams WebM without Cues; ffmpeg file output writes them. */
function remuxForSeeking(
  ffmpegPath: string,
  inputPath: string,
  outputPath: string,
  meetingId?: string
): Promise<void> {
  return spawnFfmpegWithStallDetection(
    'remux',
    ffmpegPath,
    [
      '-fflags',
      '+genpts',
      '-i',
      inputPath,
      '-map',
      '0',
      '-c',
      'copy',
      '-avoid_negative_ts',
      'make_zero',
      '-y',
      outputPath
    ],
    { meetingId }
  )
}

export function registerRecordingIpc(
  recordingService: RecordingService,
  transcriptionService: TranscriptionService,
  whisperManager: WhisperManager,
  calendarManager: CalendarManager,
  getMeetingLanguage: () => MeetingLanguageCode | Promise<MeetingLanguageCode> = () =>
    DEFAULT_MEETING_LANGUAGE,
  /** The events main already holds in memory; used to save the title of the chosen event. */
  getCachedCalendarEvents: () => CalendarEvent[] = () => []
): {
  stopActiveRecording: () => ReturnType<RecordingService['stopRecording']>
  recoverInterruptedRecordings: () => Promise<void>
  recoverWindowsFinalizingMeetings: () => Promise<void>
  hasPostProcessingWork: () => boolean
  /** Lets automatic recovery retry a meeting held back after a disk-full failure (manual retry). */
  clearDiskFullHold: (meetingId: string) => void
  /** True while the recording is captured, saved, or post-processed; its files must not change. */
  isRecordingBusy: (meetingId: string) => boolean
} {
  let cachedRecentEvents: {
    fetchedAt: number
    events: CalendarEvent[]
  } | null = null
  let recentEventsPromise: Promise<CalendarEvent[]> | null = null
  // Only recording:list and recording:get-detail use this. Title matching at recording start and
  // stop reads the calendar directly, so naming stays fresh.
  const fetchRecentEventsForListing = createRecentEventsCache({
    fetch: (daysBack) => calendarManager.fetchAllRecentEventsWithStatus(daysBack),
    getStamp: () => calendarManager.getRecentEventsStamp(),
    ttlMs: MAC_CALENDAR_LOOKUP_CACHE_TTL_MS,
    incompleteTtlMs: MAC_CALENDAR_LOOKUP_INCOMPLETE_TTL_MS
  })
  const windowsPendingFinalization = new Map<string, MeetingMetadata>()
  // The renderer saves its last chunks after a Windows stop, so this waits for finalize-stop.
  const windowsRapidAbortChecks = new Map<string, () => void>()
  const windowsCalendarRefreshInFlight = new Set<string>()
  const windowsPostProcessingInFlight = new Set<string>()
  const macPostProcessingInFlight = new Set<string>()
  const videoCaptureEndedEarlyMeetings = new Set<string>()
  // First chunk-write failure per recording. Each recording gets a new ID, so entries never need
  // clearing, and they keep later chunks from writing after a gap while capture shuts down.
  const chunkWriteFailures = new Map<string, string>()
  const isRecordingBusy = (meetingId: string): boolean => {
    const { isRecording, meetingId: activeMeetingId } = recordingService.getState()
    return (
      (isRecording && activeMeetingId === meetingId) ||
      windowsPendingFinalization.has(meetingId) ||
      windowsPostProcessingInFlight.has(meetingId) ||
      macPostProcessingInFlight.has(meetingId) ||
      windowsVideoJobInFlight.has(meetingId) ||
      windowsVideoJobQueue.includes(meetingId)
    )
  }
  // Meetings whose post-processing failed because the disk is full, mapped to when automatic
  // recovery may try them again. Recovery skips them until then so it stops re-running (and
  // failing) every pass; a manual retry or an app restart clears the hold immediately.
  const diskFullHoldUntil = new Map<string, number>()

  function isDiskFullHeld(meetingId: string): boolean {
    const holdUntil = diskFullHoldUntil.get(meetingId)
    if (holdUntil === undefined) return false
    if (Date.now() < holdUntil) return true
    diskFullHoldUntil.delete(meetingId)
    logRecordingDebug('disk-full recovery hold expired; retrying', meetingId)
    return false
  }

  function noteDiskFullFailure(meetingId: string, err: unknown): void {
    if (!isDiskFullError(err)) return
    if (!isDiskFullHeld(meetingId)) {
      logRecordingDebug('disk full during post-processing; holding automatic recovery', meetingId)
    }
    diskFullHoldUntil.set(meetingId, Date.now() + DISK_FULL_RETRY_BACKOFF_MS)
  }

  function clearDiskFullHold(meetingId: string): void {
    if (diskFullHoldUntil.delete(meetingId)) {
      logRecordingDebug('disk-full recovery hold cleared', meetingId)
    }
  }

  // Removes a leftover ffmpeg output (screen-muxed.webm / screen-seekable.webm) without ever
  // dropping the last copy of the video. replaceFileWithRetry unlinks screen.webm before it
  // renames the intermediate into place, so a failed rename can leave the intermediate as the
  // only copy: restore it, and keep it if that fails too.
  async function cleanupVideoIntermediate(
    intermediatePath: string,
    videoPath: string,
    meetingId: string
  ): Promise<void> {
    if (await stat(videoPath).catch(() => null)) {
      await unlink(intermediatePath).catch(() => {})
      return
    }
    if (!(await stat(intermediatePath).catch(() => null))) return
    try {
      await renameWithRetry(intermediatePath, videoPath)
      logRecordingDebug('restored screen.webm from interrupted replace', meetingId, {
        restoredFrom: basename(intermediatePath)
      })
    } catch (err) {
      noteDiskFullFailure(meetingId, err)
      logAutodocFailure({
        area: 'recording',
        message: 'Could not restore screen.webm after a failed replace; keeping the intermediate',
        error: err,
        meetingId,
        context: { intermediate: basename(intermediatePath) }
      })
    }
  }

  async function persistRecordingMetadata(
    meetingDir: string,
    metadata: MeetingMetadata
  ): Promise<void> {
    await encryptJSON(metadata, join(meetingDir, 'metadata.json'))
  }

  async function getDeletionDiagnostics(meetingId: string): Promise<Record<string, unknown>> {
    const baseDir = recordingService.getRecordingsBaseDir()
    const meetingDir = join(baseDir, meetingId)
    const diagnostics = await getStorageDiagnostics({
      meetingDir,
      whisperBinaryPath: whisperManager.getWhisperPath(),
      ffmpegPath: whisperManager.getFfmpegPath(),
      whisperModelPath: whisperManager.getModelPath()
    })

    return {
      recordingsBaseDir: baseDir,
      ...diagnostics
    }
  }

  async function clearWindowsFinalizingState(
    meetingId: string,
    metadata: MeetingMetadata,
    reason: 'post-processing-finished' | 'post-processing-failed'
  ): Promise<MeetingMetadata> {
    if (!isWindows || metadata.isFinalizing !== true) {
      return metadata
    }

    const baseDir = recordingService.getRecordingsBaseDir()
    const meetingDir = join(baseDir, meetingId)
    const finalizedMetadata: MeetingMetadata = {
      ...metadata,
      isFinalizing: false
    }

    windowsPendingFinalization.delete(meetingId)

    try {
      await persistRecordingMetadata(meetingDir, finalizedMetadata)
      logRecordingDebug('windows finalizing state cleared', meetingId, {
        reason,
        pendingAfterCount: windowsPendingFinalization.size
      })
    } catch (err) {
      noteDiskFullFailure(meetingId, err)
      logAutodocFailure({
        area: 'recording',
        message: 'Failed to clear Windows recording finalizing state',
        error: err,
        meetingId,
        context: { reason }
      })
    }

    return finalizedMetadata
  }

  const postProcessingLanguages = new Map<string, MeetingLanguageCode>()
  async function ensurePostProcessingTools(_meetingLanguage: unknown): Promise<void> {
    await whisperManager.ensureFfmpeg()
  }

  async function resolveFfmpegPath(
    meetingId: string,
    meetingLanguage: unknown = postProcessingLanguages.get(meetingId)
  ): Promise<string | null> {
    const e2eFfmpegPath = isE2E ? process.env.AUTODOC_E2E_FFMPEG_PATH : undefined
    if (e2eFfmpegPath) {
      return e2eFfmpegPath
    }

    try {
      await ensurePostProcessingTools(meetingLanguage)
      return whisperManager.getFfmpegPath()
    } catch (err) {
      const existingFfmpeg = await stat(whisperManager.getFfmpegPath())
        .then(() => whisperManager.getFfmpegPath())
        .catch(() => null)
      noteDiskFullFailure(meetingId, err)
      logAutodocFailure({
        area: 'recording',
        message: 'Failed to ensure whisper tools are ready during recording post-processing',
        error: err,
        meetingId,
        context: { ffmpegPathAvailable: Boolean(existingFfmpeg) }
      })
      console.error('whisperManager.ensureReady() failed — skipping video post-processing:', err)
      return existingFfmpeg
    }
  }

  async function runVideoMuxRemuxEncrypt(
    meetingDir: string,
    meetingId: string,
    ffmpegPath: string | null
  ): Promise<boolean> {
    const micPath = join(meetingDir, 'mic.webm')
    const systemPath = join(meetingDir, 'system.webm')
    const videoPath = join(meetingDir, 'screen.webm')
    if (await isEncrypted(videoPath).catch(() => false)) return true
    const tempFiles: string[] = []
    // Temp merge output; never the only copy of anything (mic/system originals remain).
    const partialOutputs: string[] = []
    let videoProcessingFailed = false
    // Cleaned up via cleanupVideoIntermediate: after a failed replace it may be the only copy.
    let muxedPath: string | null = null

    try {
      const micStat = await stat(micPath).catch(() => null)
      const systemStat = await stat(systemPath).catch(() => null)
      const videoStat = await stat(videoPath).catch(() => null)
      if (videoStat && (micStat || systemStat)) {
        muxedPath = join(meetingDir, 'screen-muxed.webm')
        const audioInputs: string[] = []
        if (micStat) audioInputs.push(micPath)
        if (systemStat) audioInputs.push(systemPath)
        if (!ffmpegPath) {
          throw new Error('ffmpeg path unavailable for audio mux')
        }
        if (audioInputs.length === 2) {
          const mergedAudioPath = join(meetingDir, 'merged-audio-tmp.webm')
          partialOutputs.push(mergedAudioPath)
          const micInput = await decryptAudioForMux(micPath, tempFiles)
          const systemInput = await decryptAudioForMux(systemPath, tempFiles)
          await mergeAudioFiles(ffmpegPath, micInput, systemInput, mergedAudioPath)
          await muxAudioIntoVideo(ffmpegPath, videoPath, mergedAudioPath, muxedPath, meetingId)
        } else {
          const audioInput = await decryptAudioForMux(audioInputs[0], tempFiles)
          await muxAudioIntoVideo(ffmpegPath, videoPath, audioInput, muxedPath, meetingId)
        }
        await replaceFileWithRetry(muxedPath, videoPath)
      }
    } catch (err) {
      videoProcessingFailed = true
      noteDiskFullFailure(meetingId, err)
      logAutodocFailure({
        area: 'recording',
        message: 'Failed to mux audio into recorded video',
        error: err,
        meetingId
      })
      console.error('Failed to mux audio into video:', err)
    } finally {
      await Promise.all(
        [...tempFiles, ...partialOutputs].map((tempPath) => unlink(tempPath).catch(() => {}))
      )
      if (muxedPath) await cleanupVideoIntermediate(muxedPath, videoPath, meetingId)
    }

    const seekablePath = join(meetingDir, 'screen-seekable.webm')
    try {
      const videoExists = await stat(videoPath).catch(() => null)
      if (videoExists) {
        if (!ffmpegPath) {
          throw new Error('ffmpeg path unavailable for remux')
        }
        await remuxForSeeking(ffmpegPath, videoPath, seekablePath, meetingId)
        await replaceFileWithRetry(seekablePath, videoPath)
        const finalStat = await stat(videoPath).catch(() => null)
        console.log('[recording post-process] remux for seeking OK', {
          meetingId,
          bytes: finalStat?.size,
          path: videoPath
        })
      }
    } catch (err) {
      videoProcessingFailed = true
      noteDiskFullFailure(meetingId, err)
      logAutodocFailure({
        area: 'recording',
        message: 'Failed to remux recorded video for seeking',
        error: err,
        meetingId
      })
      console.error('Failed to remux for seeking (video will still play but may not seek):', err)
    } finally {
      await cleanupVideoIntermediate(seekablePath, videoPath, meetingId)
    }

    if (!videoProcessingFailed) {
      await encryptScreenWebmIfNeeded(meetingDir, meetingId, (err) =>
        noteDiskFullFailure(meetingId, err)
      )
    }

    return !videoProcessingFailed
  }

  async function runWindowsVideoPostProcessingJob(meetingId: string): Promise<void> {
    const jobStartedAt = Date.now()
    const baseDir = recordingService.getRecordingsBaseDir()
    const meetingDir = join(baseDir, meetingId)
    logRecordingDebug('windows video job started', meetingId)

    let videoProcessingFailed = false
    const ffmpegPath = await resolveFfmpegPath(meetingId)

    try {
      try {
        await assembleRecordingVideoSegment(meetingDir, ffmpegPath, meetingId)
      } catch (err) {
        videoProcessingFailed = true
        noteDiskFullFailure(meetingId, err)
        logAutodocFailure({
          area: 'recording',
          message: 'Failed to assemble segmented recording video',
          error: err,
          meetingId
        })
        console.error('Failed to assemble segmented recording video:', err)
      }

      if (!videoProcessingFailed) {
        const muxRemuxOk = await runVideoMuxRemuxEncrypt(meetingDir, meetingId, ffmpegPath)
        videoProcessingFailed = !muxRemuxOk
      }

      const latestMetadata = (await readMetadata(meetingDir)) ?? {
        sourceName: null,
        startedAt: Date.now(),
        stoppedAt: Date.now(),
        durationSeconds: 0
      }

      if (videoProcessingFailed) {
        await persistRecordingMetadata(meetingDir, {
          ...latestMetadata,
          videoStatus: 'failed',
          videoProcessingFailed: true
        })
      } else {
        await persistRecordingMetadata(meetingDir, {
          ...latestMetadata,
          videoStatus: 'ready',
          videoProcessingFailed: undefined
        })
      }
    } catch (err) {
      noteDiskFullFailure(meetingId, err)
      logAutodocFailure({
        area: 'recording',
        message: 'Windows video post-processing job failed',
        error: err,
        meetingId
      })
      const latestMetadata = (await readMetadata(meetingDir)) ?? {
        sourceName: null,
        startedAt: Date.now(),
        stoppedAt: Date.now(),
        durationSeconds: 0
      }
      await persistRecordingMetadata(meetingDir, {
        ...latestMetadata,
        videoStatus: 'failed',
        videoProcessingFailed: true
      }).catch(() => {})
    } finally {
      scheduleWindowsCalendarTitleRefresh(meetingId, meetingDir)
      broadcastEntryUpdated(meetingId)
      logRecordingDebug('windows video job finished', meetingId, {
        elapsedMs: Date.now() - jobStartedAt,
        videoProcessingFailed
      })
    }
  }

  function enqueueWindowsVideoJob(meetingId: string): void {
    if (windowsVideoJobInFlight.has(meetingId)) {
      logRecordingDebug(
        'windows video job already in flight; skipping duplicate enqueue',
        meetingId
      )
      return
    }
    if (windowsVideoJobQueue.includes(meetingId)) {
      logRecordingDebug('windows video job already queued; skipping duplicate enqueue', meetingId)
      return
    }
    windowsVideoJobQueue.push(meetingId)
    logRecordingDebug('windows video job enqueued', meetingId, {
      queueLength: windowsVideoJobQueue.length
    })
    processNextWindowsVideoJob()
  }

  function processNextWindowsVideoJob(): void {
    if (windowsVideoJobProcessing) return
    if (windowsVideoJobQueue.length === 0) return

    windowsVideoJobProcessing = true
    const meetingId = windowsVideoJobQueue.shift()!
    windowsVideoJobInFlight.add(meetingId)

    void runWindowsVideoPostProcessingJob(meetingId)
      .catch((err) => {
        logAutodocFailure({
          area: 'recording',
          message: 'Windows video post-processing job crashed',
          error: err,
          meetingId
        })
      })
      .finally(() => {
        windowsVideoJobInFlight.delete(meetingId)
        broadcastEntryUpdated(meetingId)
        postProcessingLanguages.delete(meetingId)
        windowsVideoJobProcessing = false
        processNextWindowsVideoJob()
      })
  }

  function releaseMissingWindowsMeeting(meetingId: string): void {
    logRecordingDebug('meeting folder is gone; skipping finalization', meetingId)
    windowsPendingFinalization.delete(meetingId)
    recordingService.completeProcessingHandoff(meetingId)
    broadcastEntryUpdated(meetingId)
  }

  function runRecordingPostProcessing(meetingId: string, metadata: MeetingMetadata): void {
    if (windowsPostProcessingInFlight.has(meetingId)) {
      logRecordingDebug('post-processing already in flight; skipping duplicate run', meetingId)
      return
    }
    windowsPostProcessingInFlight.add(meetingId)
    if (metadata.meetingLanguage) postProcessingLanguages.set(meetingId, metadata.meetingLanguage)
    void (async () => {
      const postProcessStartedAt = Date.now()
      const baseDir = recordingService.getRecordingsBaseDir()
      const meetingDir = join(baseDir, meetingId)
      let workingMetadata = metadata
      logRecordingDebug('post-processing started', meetingId, {
        startedAt: metadata.startedAt,
        stoppedAt: metadata.stoppedAt,
        isFinalizing: metadata.isFinalizing ?? false
      })
      await new Promise((resolve) => setTimeout(resolve, 100))

      try {
        if (await isMeetingDirMissing(meetingDir)) {
          releaseMissingWindowsMeeting(meetingId)
          return
        }

        const ffmpegPath = await resolveFfmpegPath(meetingId)

        try {
          await assembleRecordingAudioSegments(meetingDir, ffmpegPath)
        } catch (err) {
          noteDiskFullFailure(meetingId, err)
          logAutodocFailure({
            area: 'recording',
            message: 'Failed to assemble segmented recording audio',
            error: err,
            meetingId
          })
          console.error('Failed to assemble segmented recording audio:', err)
        }

        if (!(isE2E && process.env.AUTODOC_E2E_SKIP_LOCAL_PROCESSING === '1')) {
          transcriptionService.enqueue(meetingId)
        }
        recordingService.completeProcessingHandoff(meetingId)
        logRecordingDebug('transcription enqueued after audio post-processing', meetingId, {
          elapsedMs: Date.now() - postProcessStartedAt,
          skippedForE2E: isE2E && process.env.AUTODOC_E2E_SKIP_LOCAL_PROCESSING === '1'
        })

        const videoWorkNeeded = await isWindowsVideoWorkNeeded(meetingDir)
        if (videoWorkNeeded) {
          workingMetadata = {
            ...workingMetadata,
            isFinalizing: false,
            videoStatus: 'processing'
          }
          windowsPendingFinalization.delete(meetingId)
          try {
            await persistRecordingMetadata(meetingDir, workingMetadata)
            logRecordingDebug(
              'windows finalizing state cleared for background video job',
              meetingId,
              {
                reason: 'post-processing-finished',
                pendingAfterCount: windowsPendingFinalization.size
              }
            )
          } catch (err) {
            noteDiskFullFailure(meetingId, err)
            logAutodocFailure({
              area: 'recording',
              message: 'Failed to persist video processing state during Phase 1 post-processing',
              error: err,
              meetingId
            })
          }
          scheduleWindowsCalendarTitleRefresh(meetingId, meetingDir, workingMetadata)
          broadcastEntryUpdated(meetingId)
          enqueueWindowsVideoJob(meetingId)
        } else {
          workingMetadata = await clearWindowsFinalizingState(
            meetingId,
            workingMetadata,
            'post-processing-finished'
          )
          scheduleWindowsCalendarTitleRefresh(meetingId, meetingDir, workingMetadata)
          broadcastEntryUpdated(meetingId)
        }
      } finally {
        logRecordingDebug('post-processing finished', meetingId, {
          elapsedMs: Date.now() - postProcessStartedAt,
          isFinalizing: workingMetadata.isFinalizing ?? false,
          videoStatus: workingMetadata.videoStatus ?? null
        })
        recordingService.completeProcessingHandoff(meetingId)
        windowsPostProcessingInFlight.delete(meetingId)
        broadcastEntryUpdated(meetingId)
      }
    })().catch((err) => {
      recordingService.completeProcessingHandoff(meetingId)
      windowsPostProcessingInFlight.delete(meetingId)
      void (async () => {
        noteDiskFullFailure(meetingId, err)
        logAutodocFailure({
          area: 'recording',
          message: 'Recording post-processing failed',
          error: err,
          meetingId
        })

        const finalizedMetadata = await clearWindowsFinalizingState(
          meetingId,
          { ...metadata, videoProcessingFailed: true, videoStatus: 'failed' },
          'post-processing-failed'
        )
        scheduleWindowsCalendarTitleRefresh(
          meetingId,
          join(recordingService.getRecordingsBaseDir(), meetingId),
          finalizedMetadata
        )
        broadcastEntryUpdated(meetingId)
        console.error('Recording post-processing failed:', err)
      })().catch((cleanupErr) => {
        console.error('Recording post-processing cleanup failed:', cleanupErr)
      })
    })
  }

  function broadcastEntryUpdated(meetingId: string): void {
    const windows = BrowserWindow.getAllWindows()
    for (const win of windows) {
      win.webContents.send('recording:entry-updated', { meetingId })
    }
  }

  async function getRecentEventsForMatching(): Promise<CalendarEvent[]> {
    if (!calendarManager.isConnected()) {
      return []
    }

    if (
      cachedRecentEvents &&
      Date.now() - cachedRecentEvents.fetchedAt < WINDOWS_CALENDAR_CACHE_TTL_MS
    ) {
      return cachedRecentEvents.events
    }

    if (recentEventsPromise) {
      return recentEventsPromise
    }

    recentEventsPromise = calendarManager
      .fetchAllRecentEvents(CALENDAR_MATCH_LOOKBACK_DAYS)
      .then((events) => {
        logRecordingDebug('calendar events fetched for title matching', undefined, {
          count: events.length,
          elapsedMs:
            cachedRecentEvents == null ? undefined : Date.now() - cachedRecentEvents.fetchedAt
        })
        cachedRecentEvents = {
          fetchedAt: Date.now(),
          events
        }
        return events
      })
      .finally(() => {
        recentEventsPromise = null
      })

    return recentEventsPromise
  }

  function scheduleWindowsCalendarTitleRefresh(
    meetingId: string,
    meetingDir: string,
    metadataHint: MeetingMetadata | null = null,
    options?: { logSchedule?: boolean }
  ): boolean {
    // Windows users were waiting on a live calendar fetch before a freshly stopped
    // recording appeared in AI Notes. We keep macOS behavior as-is and do the
    // calendar match lazily on Windows so the item shows up immediately and stays clickable.
    if (
      !isWindows ||
      !calendarManager.isConnected() ||
      windowsCalendarRefreshInFlight.has(meetingId)
    ) {
      return false
    }

    windowsCalendarRefreshInFlight.add(meetingId)
    if (options?.logSchedule !== false) {
      logRecordingDebug('scheduled background calendar title refresh', meetingId, {
        hasMetadataHint: metadataHint != null
      })
    }

    void (async () => {
      const refreshStartedAt = Date.now()
      try {
        const metadata = metadataHint ?? (await readMetadata(meetingDir))
        // Skip a recording saved with "no event", and one whose saved event already has its title.
        if (
          !metadata?.startedAt ||
          metadata.customTitle ||
          metadata.calendarTitle ||
          metadata.calendarEventId === null
        ) {
          return
        }

        const events = await getRecentEventsForMatching()
        // A saved event id is looked up by id only; a recording from before the choice was saved
        // is matched by start time as before.
        const matched = matchCalendarEvent(events, metadata.startedAt, metadata.calendarEventId)
        logRecordingAttachment(meetingId, 'calendar_title_resolved', matched, true)
        const calendarTitle = getRecordingDisplayCalendarTitle(metadata, matched)
        if (!calendarTitle) {
          return
        }

        const latestMetadata = (await readMetadata(meetingDir)) ?? metadata
        if (latestMetadata.customTitle || latestMetadata.calendarTitle === calendarTitle) {
          return
        }

        await encryptJSON(
          {
            ...latestMetadata,
            calendarTitle
          },
          join(meetingDir, 'metadata.json')
        )
        broadcastEntryUpdated(meetingId)
        logRecordingDebug('background calendar title refresh finished', meetingId, {
          hasCalendarTitle: true,
          elapsedMs: Date.now() - refreshStartedAt
        })
      } catch (err) {
        logAutodocFailure({
          area: 'recording',
          message: 'Failed to resolve recording calendar title in background',
          error: err,
          meetingId
        })
      } finally {
        windowsCalendarRefreshInFlight.delete(meetingId)
      }
    })()
    return true
  }

  ipcMain.handle('recording:list', async (): Promise<RecordingEntry[]> => {
    const language = getMainUiLanguage()
    const baseDir = recordingService.getRecordingsBaseDir()
    let dirs: string[]
    try {
      dirs = await readdir(baseDir)
    } catch {
      return []
    }

    let scheduledCalendarRefreshes = 0
    let scheduledWithMetadataHint = 0

    // Fetch recent calendar events for matching recordings to event names
    let recentEvents: CalendarEvent[] = []
    try {
      if (calendarManager.isConnected() && !isWindows) {
        recentEvents = await fetchRecentEventsForListing(CALENDAR_MATCH_LOOKBACK_DAYS)
      }
    } catch {
      // Calendar fetch failed — fall back to generic names
    }

    const entries: RecordingEntry[] = []
    for (const meetingId of dirs) {
      const meetingDir = join(baseDir, meetingId)
      const dirStat = await stat(meetingDir).catch(() => null)
      if (!dirStat?.isDirectory()) continue

      const micPath = join(meetingDir, 'mic.webm')
      const legacyAudioPath = join(meetingDir, 'audio.webm')
      const videoPath = join(meetingDir, 'screen.webm')
      const micStat = await stat(micPath).catch(() => null)
      const systemPath = join(meetingDir, 'system.webm')
      const legacyAudioStat = await stat(legacyAudioPath).catch(() => null)
      const systemStat = await stat(systemPath).catch(() => null)
      const videoStat = await stat(videoPath).catch(() => null)
      const segmentedPresence = await getSegmentedCapturePresence(meetingDir)

      const pendingMetadata = windowsPendingFinalization.get(meetingId) ?? null
      const hasAudio =
        micStat !== null ||
        systemStat !== null ||
        legacyAudioStat !== null ||
        segmentedPresence.hasSegmentedAudio
      const hasVideo = videoStat !== null || segmentedPresence.hasSegmentedVideo
      const metadata = (await readMetadata(meetingDir)) ?? pendingMetadata
      const captureState = recordingService.getState()
      const isFinalizing =
        metadata?.isFinalizing === true &&
        !(captureState.isRecording && captureState.meetingId === meetingId)
      const videoStatus = metadata?.videoStatus
      if (
        !hasAudio &&
        !hasVideo &&
        !segmentedPresence.hasTranscript &&
        !segmentedPresence.hasNotes &&
        !isFinalizing &&
        videoStatus !== 'processing' &&
        videoStatus !== 'failed'
      ) {
        continue
      }
      const startedAt = metadata?.startedAt ?? dirStat.birthtime.getTime()

      const matchedEvent = matchCalendarEvent(recentEvents, startedAt, metadata?.calendarEventId)
      logRecordingAttachment(meetingId, 'calendar_title_resolved', matchedEvent, true)
      const calendarTitle = getRecordingDisplayCalendarTitle(metadata, matchedEvent)
      const title = buildRecordingTitle(metadata, startedAt, calendarTitle, language)

      if (!metadata?.customTitle && !calendarTitle) {
        if (
          scheduleWindowsCalendarTitleRefresh(meetingId, meetingDir, metadata, {
            logSchedule: false
          })
        ) {
          scheduledCalendarRefreshes += 1
          if (metadata != null) {
            scheduledWithMetadataHint += 1
          }
        }
      }
      const transcriptionStatus = await transcriptionService.getStatus(meetingId)

      // Fallback duration: estimate from directory birthtime to last file mtime
      let duration = metadata?.durationSeconds ?? null
      if (duration == null) {
        const primaryAudioStat = micStat ?? systemStat ?? legacyAudioStat
        const lastMtime = Math.max(primaryAudioStat?.mtimeMs ?? 0, videoStat?.mtimeMs ?? 0)
        if (lastMtime > 0) {
          const estimated = Math.round((lastMtime - dirStat.birthtime.getTime()) / 1000)
          if (estimated > 0) duration = estimated
        }
      }

      const hasVideoResolved = videoStatus === 'processing' ? false : hasVideo

      entries.push({
        meetingId,
        title,
        date: startedAt,
        duration,
        hasVideo: hasVideoResolved,
        hasAudio,
        isFinalizing,
        videoStatus,
        transcriptionStatus
      })
    }

    if (isWindows) {
      if (scheduledCalendarRefreshes > 0) {
        logRecordingDebug('scheduled background calendar title refreshes', undefined, {
          meetingCount: scheduledCalendarRefreshes,
          withMetadataHint: scheduledWithMetadataHint
        })
      }
      logRecordingDebug('recording:list resolved', undefined, {
        entryCount: entries.length,
        finalizingMeetingIds: entries
          .filter((entry) => entry.isFinalizing)
          .map((entry) => entry.meetingId)
      })
    }

    return entries.sort((a, b) => b.date - a.date)
  })

  ipcMain.handle('recording:get-sources', async (): Promise<RecordingSource[]> => {
    if (isE2E) {
      return getE2ERecordingSources()
    }

    let sources
    try {
      sources = await desktopCapturer.getSources(getRecordingSourceCaptureOptions())
    } catch (err) {
      throw normalizeCaptureSourceError(err)
    }

    return sources.map((source) => serializeRecordingSource(source))
  })

  function runMacRecordingPostProcessing(
    meetingId: string,
    metadata: MeetingMetadata,
    recording?: ReturnType<RecordingService['stopRecording']>
  ): Promise<void> {
    let handedOff = false
    const completeHandoff = (): void => {
      if (handedOff) return
      handedOff = true
      recordingService.completeProcessingHandoff(meetingId)
    }
    macPostProcessingInFlight.add(meetingId)
    const pending = (async () => {
      const baseDir = recordingService.getRecordingsBaseDir()
      const meetingDir = join(baseDir, meetingId)
      let videoProcessingFailed = false
      if (await isMeetingDirMissing(meetingDir)) {
        logRecordingDebug('meeting folder is gone; skipping post-processing', meetingId)
        broadcastEntryUpdated(meetingId)
        return
      }
      await maybeReportRapidAbortWithoutMedia({
        meetingDir,
        meetingId: meetingId,
        durationSeconds: metadata.durationSeconds,
        sourceId: recording?.sourceId ?? null,
        sourceName: metadata.sourceName,
        recordingIntent: recording?.recordingIntent
      })
      try {
        await encryptJSON(metadata, join(meetingDir, 'metadata.json'))
        scheduleWindowsCalendarTitleRefresh(meetingId, meetingDir, metadata)
      } catch (err) {
        noteDiskFullFailure(meetingId, err)
        logAutodocFailure({
          area: 'recording',
          message: 'Failed to save recording metadata',
          error: err,
          meetingId: meetingId
        })
        console.error('Failed to save metadata (continuing with transcription):', err)
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
      let ffmpegPath: string | null = null

      // Ensure ffmpeg is available before attempting mux
      const e2eFfmpegPath = isE2E ? process.env.AUTODOC_E2E_FFMPEG_PATH : undefined
      if (e2eFfmpegPath) {
        ffmpegPath = e2eFfmpegPath
      } else {
        try {
          await ensurePostProcessingTools(metadata.meetingLanguage)
          ffmpegPath = whisperManager.getFfmpegPath()
        } catch (err) {
          const existingFfmpeg = await stat(whisperManager.getFfmpegPath())
            .then(() => whisperManager.getFfmpegPath())
            .catch(() => null)
          ffmpegPath = existingFfmpeg
          noteDiskFullFailure(meetingId, err)
          logAutodocFailure({
            area: 'recording',
            message: 'Failed to ensure whisper tools are ready during recording post-processing',
            error: err,
            meetingId: meetingId,
            context: { ffmpegPathAvailable: Boolean(existingFfmpeg) }
          })
          console.error('whisperManager.ensureReady() failed — skipping mux:', err)
        }
      }

      try {
        await assembleRecordingAudioSegments(meetingDir, ffmpegPath)
      } catch (err) {
        noteDiskFullFailure(meetingId, err)
        logAutodocFailure({
          area: 'recording',
          message: 'Failed to assemble segmented recording audio',
          error: err,
          meetingId: meetingId
        })
        console.error('Failed to assemble segmented recording audio:', err)
      }

      if (
        !(isE2E && process.env.AUTODOC_E2E_SKIP_LOCAL_PROCESSING === '1') &&
        !(await stat(join(meetingDir, 'transcript.json')).catch(() => null))
      ) {
        transcriptionService.enqueue(meetingId)
      }
      completeHandoff()
      logRecordingDebug('transcription enqueued after audio post-processing', meetingId, {
        skippedForE2E: isE2E && process.env.AUTODOC_E2E_SKIP_LOCAL_PROCESSING === '1'
      })

      try {
        await assembleRecordingVideoSegment(meetingDir, ffmpegPath, meetingId)
      } catch (err) {
        videoProcessingFailed = true
        noteDiskFullFailure(meetingId, err)
        logAutodocFailure({
          area: 'recording',
          message: 'Failed to assemble segmented recording video',
          error: err,
          meetingId: meetingId
        })
        console.error('Failed to assemble segmented recording video:', err)
      }

      if (!videoProcessingFailed) {
        videoProcessingFailed = !(await runVideoMuxRemuxEncrypt(meetingDir, meetingId, ffmpegPath))
      }

      await encryptScreenWebmIfNeeded(meetingDir, meetingId, (err) =>
        noteDiskFullFailure(meetingId, err)
      )

      {
        try {
          const latestMetadata = (await readMetadata(meetingDir)) ?? metadata
          await encryptJSON(
            {
              ...latestMetadata,
              isFinalizing: false,
              videoProcessingFailed: videoProcessingFailed || undefined
            },
            join(meetingDir, 'metadata.json')
          )
        } catch (err) {
          // On a full disk this write fails and isFinalizing stays true; the hold keeps
          // recovery from re-running the whole pipeline every pass.
          noteDiskFullFailure(meetingId, err)
          logAutodocFailure({
            area: 'recording',
            message: 'Failed to persist video processing failure breadcrumb',
            error: err,
            meetingId: meetingId
          })
        }
      }
    })()
      .catch((err) => {
        noteDiskFullFailure(meetingId, err)
        logAutodocFailure({
          area: 'recording',
          message: 'Recording post-processing failed',
          error: err,
          meetingId: meetingId
        })
        console.error('Recording post-processing failed:', err)
      })
      .finally(() => {
        completeHandoff()
        macPostProcessingInFlight.delete(meetingId)
        broadcastEntryUpdated(meetingId)
      })

    return pending
  }

  function stopActiveRecording(): ReturnType<RecordingService['stopRecording']> {
    const stopRequestedAt = Date.now()
    let result: ReturnType<RecordingService['stopRecording']>
    try {
      result = recordingService.stopRecording(true)
    } catch (err) {
      logAutodocFailure({
        area: 'recording',
        message: 'Failed to stop recording',
        error: err
      })
      throw err
    }
    broadcastState(recordingService.getState())
    refreshTray()

    const stoppedAt = Date.now()
    const metadata: MeetingMetadata = {
      sourceName: result.sourceName,
      startedAt: result.startedAt,
      stoppedAt,
      durationSeconds: Math.round((stoppedAt - result.startedAt) / 1000),
      meetingLanguage: result.meetingLanguage,
      isFinalizing: true,
      ...(result.calendarEventId !== undefined ? { calendarEventId: result.calendarEventId } : {}),
      ...(result.calendarTitle ? { calendarTitle: result.calendarTitle } : {}),
      videoCaptureEndedEarly: videoCaptureEndedEarlyMeetings.delete(result.meetingId) || undefined
    }
    logRecordingDebug('recording:stop completed in main process', result.meetingId, {
      elapsedMs: Date.now() - stopRequestedAt,
      isWindows,
      metadataDurationSeconds: metadata.durationSeconds
    })

    if (isWindows) {
      const baseDir = recordingService.getRecordingsBaseDir()
      const meetingDir = join(baseDir, result.meetingId)
      windowsPendingFinalization.set(result.meetingId, metadata)
      windowsRapidAbortChecks.set(result.meetingId, () => {
        void maybeReportRapidAbortWithoutMedia({
          meetingDir,
          meetingId: result.meetingId,
          durationSeconds: metadata.durationSeconds,
          sourceId: result.sourceId,
          sourceName: result.sourceName,
          recordingIntent: result.recordingIntent
        })
      })
      logRecordingDebug('windows finalizing entry created', result.meetingId, {
        pendingFinalizationCount: windowsPendingFinalization.size
      })
      const watchdog = setTimeout(() => {
        const pending = windowsPendingFinalization.get(result.meetingId)
        if (!pending || windowsPostProcessingInFlight.has(result.meetingId)) {
          return
        }
        logRecordingDebug(
          'windows finalize watchdog: finalize-stop never ran post-processing; running now',
          result.meetingId
        )
        const finalizingMetadata: MeetingMetadata = { ...pending, isFinalizing: true }
        windowsPendingFinalization.set(result.meetingId, finalizingMetadata)
        void persistRecordingMetadata(meetingDir, finalizingMetadata).catch(() => {})
        runRecordingPostProcessing(result.meetingId, finalizingMetadata)
      }, WINDOWS_FINALIZE_WATCHDOG_MS)
      watchdog.unref?.()
      void persistRecordingMetadata(meetingDir, metadata)
        .then(() => {
          logRecordingDebug('windows finalizing metadata persisted', result.meetingId, {
            elapsedMs: Date.now() - stopRequestedAt
          })
          scheduleWindowsCalendarTitleRefresh(result.meetingId, meetingDir, metadata)
          broadcastEntryUpdated(result.meetingId)
        })
        .catch(async (err) => {
          if (await isMeetingDirMissing(meetingDir)) return
          logAutodocFailure({
            area: 'recording',
            message: 'Failed to save recording metadata during Windows stop finalization',
            error: err,
            meetingId: result.meetingId
          })
        })
      broadcastEntryUpdated(result.meetingId)
      return result
    }

    void runMacRecordingPostProcessing(result.meetingId, metadata, result)

    return result
  }

  /**
   * The title saved with the chosen event comes from main's own calendar cache, never from the
   * renderer, so it is the event's title as the calendar gave it. An event link whose id is not
   * in that cache is not trusted: it is downgraded to "unknown", so no id is saved and the
   * recording is matched by start time as before.
   */
  function withChosenEventTitle(
    trackingContext: RecordingTrackingContext | null
  ): RecordingTrackingContext | null {
    if (!trackingContext) return null
    if (trackingContext.calendarLink !== 'event') {
      return { ...trackingContext, calendarTitle: null }
    }
    const eventId = trackingContext.selectionEventId
    const known = eventId
      ? getCachedCalendarEvents().find((event) => event.id === eventId)
      : undefined
    if (!known) return { ...trackingContext, calendarLink: 'unknown', calendarTitle: null }
    return { ...trackingContext, calendarTitle: known.title?.trim() || null }
  }

  ipcMain.handle(
    'recording:start',
    async (
      _event,
      sourceId: string,
      sourceName: string,
      trackingContext?: RecordingTrackingContext | null
    ) => {
      let meetingLanguage: MeetingLanguageCode = DEFAULT_MEETING_LANGUAGE
      try {
        meetingLanguage = await Promise.resolve(getMeetingLanguage())
        const paths = await recordingService.startRecording(
          sourceId,
          sourceName,
          withChosenEventTitle(trackingContext ?? null),
          meetingLanguage
        )
        const state = recordingService.getState()
        try {
          await persistRecordingMetadata(paths.dir, {
            sourceName,
            startedAt: state.startedAt!,
            stoppedAt: state.startedAt!,
            durationSeconds: 0,
            meetingLanguage,
            isFinalizing: true,
            // The chosen event (null for none) is saved at once, so a crash keeps it.
            ...(state.calendarEventId !== undefined
              ? { calendarEventId: state.calendarEventId }
              : {}),
            ...(state.calendarTitle ? { calendarTitle: state.calendarTitle } : {})
          })
        } catch (error) {
          recordingService.stopRecording()
          throw error
        }
        broadcastState(recordingService.getState())
        refreshTray()
        recordingSelectionEventIds.set(paths.meetingId, trackingContext?.selectionEventId ?? null)
        const startedAt = state.startedAt!
        void (async () => {
          try {
            // The e2e calendar fixture bypasses the calendar manager, so read it directly.
            const connected = isE2E || calendarManager.isConnected()
            const events = isE2E
              ? getE2ECalendarEvents()
              : connected
                ? await getRecentEventsForMatching()
                : []
            logRecordingAttachment(
              paths.meetingId,
              'recording_started',
              matchCalendarEvent(events, startedAt),
              connected
            )
          } catch {
            // Diagnostics must never affect recording start.
          }
        })()
        return paths
      } catch (err) {
        if (err instanceof RecordingShutdownError) {
          logAutodocEvent({
            area: 'recording',
            level: 'warn',
            message: 'Refused to start a recording while AutoDoc is quitting'
          })
          throw err
        }
        logAutodocFailure({
          area: 'recording',
          message: 'Failed to start recording',
          error: err,
          // Window titles stay out of the log; ids and the source type are enough to triage.
          context: {
            sourceId,
            sourceType: getSourceTypeFromId(sourceId),
            hasSourceName: Boolean(sourceName),
            trackingContext: trackingContext
              ? {
                  meetingSourceId: trackingContext.meetingSourceId,
                  providerId: trackingContext.providerId,
                  recordingIntent: trackingContext.recordingIntent,
                  hasSelectionEvent: trackingContext.selectionEventId != null
                }
              : null,
            meetingLanguage
          }
        })
        throw err
      }
    }
  )

  ipcMain.handle('recording:stop', () => stopActiveRecording())

  ipcMain.handle('recording:finalize-stop', async (_event, meetingId: string) => {
    if (!isWindows) {
      return
    }

    const finalizeStartedAt = Date.now()
    logRecordingDebug('recording:finalize-stop received', meetingId, {
      pendingBefore: windowsPendingFinalization.has(meetingId)
    })
    const baseDir = recordingService.getRecordingsBaseDir()
    const meetingDir = join(baseDir, meetingId)
    if (await isMeetingDirMissing(meetingDir)) {
      releaseMissingWindowsMeeting(meetingId)
      return
    }
    windowsRapidAbortChecks.get(meetingId)?.()
    windowsRapidAbortChecks.delete(meetingId)
    const pendingMetadataFromMap = windowsPendingFinalization.get(meetingId) ?? null
    const metadata = (await readMetadata(meetingDir)) ?? pendingMetadataFromMap
    if (!metadata) {
      windowsPendingFinalization.delete(meetingId)
      return
    }

    // Windows can take noticeably longer than macOS to assemble chunked WebM output
    // after the renderer has already flushed its final recorder data. Keep the entry in
    // a temporary finalizing state until post-processing finishes so it stays visible.
    const finalizingMetadata: MeetingMetadata = {
      ...metadata,
      isFinalizing: true
    }

    windowsPendingFinalization.set(meetingId, finalizingMetadata)
    try {
      await persistRecordingMetadata(meetingDir, finalizingMetadata)
    } catch (err) {
      // A concurrent metadata write (e.g. the stop handler's persist) must not
      // prevent post-processing from running, or the meeting wedges in
      // "wrapping up" forever.
      logAutodocFailure({
        area: 'recording',
        message: 'Failed to persist finalizing metadata during finalize-stop; continuing',
        error: err,
        meetingId
      })
    }
    broadcastEntryUpdated(meetingId)
    logRecordingDebug(
      'recording:finalize-stop keeping finalizing state until post-processing completes',
      meetingId,
      {
        elapsedMs: Date.now() - finalizeStartedAt,
        pendingAfterCount: windowsPendingFinalization.size
      }
    )
    runRecordingPostProcessing(meetingId, finalizingMetadata)
  })

  ipcMain.handle('recording:get-state', () => {
    return recordingService.getState()
  })

  ipcMain.handle('recording:video-capture-ended-early', async (_event, meetingId: string) => {
    const currentState = recordingService.getState()
    if (
      !currentState.isRecording ||
      currentState.meetingId !== meetingId ||
      currentState.startedAt == null
    ) {
      return
    }

    videoCaptureEndedEarlyMeetings.add(meetingId)
    const meetingDir = join(recordingService.getRecordingsBaseDir(), meetingId)
    const existingMetadata = await readMetadata(meetingDir)
    const observedAt = Date.now()
    const updatedMetadata: MeetingMetadata = {
      sourceName: currentState.sourceName,
      startedAt: currentState.startedAt,
      stoppedAt: observedAt,
      durationSeconds: Math.max(0, Math.round((observedAt - currentState.startedAt) / 1000)),
      ...existingMetadata,
      videoCaptureEndedEarly: true
    }
    await persistRecordingMetadata(meetingDir, updatedMetadata)
    broadcastEntryUpdated(meetingId)
  })

  ipcMain.handle('recording:get-detail', async (_event, meetingId: string) => {
    const baseDir = recordingService.getRecordingsBaseDir()
    const meetingDir = join(baseDir, meetingId)
    const pendingMetadata = windowsPendingFinalization.get(meetingId) ?? null
    const metadata = (await readMetadata(meetingDir)) ?? pendingMetadata
    const dirStat = await stat(meetingDir).catch(() => null)
    const startedAt = metadata?.startedAt ?? dirStat?.birthtime.getTime() ?? Date.now()
    const captureState = recordingService.getState()
    const isFinalizing =
      metadata?.isFinalizing === true &&
      !(captureState.isRecording && captureState.meetingId === meetingId)
    // Fallback duration from directory timestamps
    let durationSeconds = metadata?.durationSeconds ?? null
    if (durationSeconds == null && dirStat) {
      const estimated = Math.round((dirStat.mtimeMs - dirStat.birthtime.getTime()) / 1000)
      if (estimated > 0) durationSeconds = estimated
    }

    // Try to match a calendar event for a better title
    let calendarEvent: CalendarEvent | null = null
    try {
      if (calendarManager.isConnected() && !isWindows) {
        const events = await fetchRecentEventsForListing(CALENDAR_MATCH_LOOKBACK_DAYS)
        calendarEvent = matchCalendarEvent(events, startedAt, metadata?.calendarEventId)
      }
    } catch {
      // Calendar fetch failed
    }

    logRecordingAttachment(meetingId, 'calendar_title_resolved', calendarEvent, !isWindows)
    const calendarTitle = getRecordingDisplayCalendarTitle(metadata, calendarEvent)

    const title = buildRecordingTitle(metadata, startedAt, calendarTitle)
    if (!metadata?.customTitle && !calendarTitle) {
      scheduleWindowsCalendarTitleRefresh(meetingId, meetingDir, metadata)
    }
    if (isWindows && isFinalizing) {
      logRecordingDebug('recording:get-detail returned finalizing entry', meetingId, {
        hasMetadata: metadata != null,
        durationSeconds
      })
    }
    return {
      title,
      sourceName: calendarTitle ?? metadata?.sourceName ?? null,
      date: startedAt,
      durationSeconds,
      isFinalizing,
      meetingLanguage: normalizeMeetingLanguage(metadata?.meetingLanguage),
      deleteBlocked: isRecordingBusy(meetingId),
      videoProcessingFailed: metadata?.videoProcessingFailed,
      videoStatus: metadata?.videoStatus,
      videoCaptureEndedEarly: metadata?.videoCaptureEndedEarly
    }
  })

  ipcMain.handle('recording:retry-video', async (_event, meetingId: string) => {
    if (!isWindows) {
      return
    }

    const baseDir = recordingService.getRecordingsBaseDir()
    const meetingDir = join(baseDir, meetingId)
    const dirStat = await stat(meetingDir).catch(() => null)
    if (!dirStat?.isDirectory()) {
      throw new Error(`Recording not found: ${meetingId}`)
    }

    const metadata = await readMetadata(meetingDir)
    if (!metadata) {
      throw new Error(`Recording metadata not found: ${meetingId}`)
    }

    clearDiskFullHold(meetingId)
    const updatedMetadata: MeetingMetadata = {
      ...metadata,
      videoStatus: 'processing',
      videoProcessingFailed: undefined
    }
    await persistRecordingMetadata(meetingDir, updatedMetadata)
    broadcastEntryUpdated(meetingId)
    enqueueWindowsVideoJob(meetingId)
  })

  ipcMain.handle(
    'recording:save-chunk',
    async (
      _event,
      meetingId: string,
      type: 'video' | 'mic' | 'system',
      chunk: ArrayBuffer,
      segmentIndex = 0
    ): Promise<RecordingChunkResult> => {
      const currentState = recordingService.getState()
      const allowFinalizingWrite = isWindows && windowsPendingFinalization.has(meetingId)
      if (
        (!currentState.isRecording || currentState.meetingId !== meetingId) &&
        !allowFinalizingWrite
      ) {
        logRecordingDebug('ignored chunk for a recording that is not capturing', meetingId, {
          type,
          segmentIndex,
          bytes: chunk.byteLength
        })
        return { status: 'ignored' }
      }
      const firstFailure = chunkWriteFailures.get(meetingId)
      if (firstFailure) return { status: 'failed', code: firstFailure }
      const baseDir = recordingService.getRecordingsBaseDir()
      const filename = getSegmentFilename(type, segmentIndex)
      const filePath = join(baseDir, meetingId, filename)
      try {
        await appendFile(filePath, Buffer.from(chunk))
        if (allowFinalizingWrite) {
          logRecordingDebug('accepted chunk write during finalization', meetingId, {
            type,
            segmentIndex,
            bytes: chunk.byteLength
          })
        }
        return { status: 'written' }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? 'UNKNOWN'
        if (!chunkWriteFailures.has(meetingId)) {
          chunkWriteFailures.set(meetingId, code)
          logAutodocFailure({
            area: 'recording',
            message: 'Failed to write recording chunk',
            error: err,
            meetingId,
            context: { type, segmentIndex, filePath },
            fingerprint: ['recording-chunk-write', code]
          })
        }
        return { status: 'failed', code: chunkWriteFailures.get(meetingId) ?? code }
      }
    }
  )

  ipcMain.handle(
    'recording:save-segment-timing',
    async (
      _event,
      meetingId: string,
      type: 'video' | 'mic' | 'system',
      segmentIndex: number,
      offsetMs: number
    ) => {
      const currentState = recordingService.getState()
      const allowFinalizingWrite = isWindows && windowsPendingFinalization.has(meetingId)
      if (
        (!currentState.isRecording || currentState.meetingId !== meetingId) &&
        !allowFinalizingWrite
      ) {
        return
      }

      const baseDir = recordingService.getRecordingsBaseDir()
      const timingPath = join(baseDir, meetingId, 'segment-timings.json')
      await enqueueSegmentTimingWrite(timingPath, (existing) => {
        const previous = existing.find(
          (entry) => entry.type === type && entry.segmentIndex === segmentIndex
        )
        const nextEntry: SegmentTimingEntry = {
          type,
          segmentIndex,
          offsetMs: Math.max(0, Math.round(offsetMs)),
          ...(previous?.endOffsetMs !== undefined ? { endOffsetMs: previous.endOffsetMs } : {})
        }
        return [
          ...existing.filter(
            (entry) => !(entry.type === type && entry.segmentIndex === segmentIndex)
          ),
          nextEntry
        ]
      })
    }
  )

  ipcMain.handle(
    'recording:save-segment-end',
    async (
      _event,
      meetingId: string,
      type: 'video' | 'mic' | 'system',
      segmentIndex: number,
      endOffsetMs: number
    ) => {
      const currentState = recordingService.getState()
      const allowFinalizingWrite = isWindows && windowsPendingFinalization.has(meetingId)
      if (
        (!currentState.isRecording || currentState.meetingId !== meetingId) &&
        !allowFinalizingWrite
      ) {
        return
      }

      const baseDir = recordingService.getRecordingsBaseDir()
      const timingPath = join(baseDir, meetingId, 'segment-timings.json')
      await enqueueSegmentTimingWrite(timingPath, (existing) => {
        const previous = existing.find(
          (entry) => entry.type === type && entry.segmentIndex === segmentIndex
        )
        const nextEntry: SegmentTimingEntry = {
          type,
          segmentIndex,
          ...(previous?.offsetMs !== undefined ? { offsetMs: previous.offsetMs } : {}),
          endOffsetMs: Math.max(0, Math.round(endOffsetMs))
        }
        return [
          ...existing.filter(
            (entry) => !(entry.type === type && entry.segmentIndex === segmentIndex)
          ),
          nextEntry
        ]
      })
    }
  )

  ipcMain.handle(
    'recording:update-title',
    async (_event, meetingId: string, customTitle: string) => {
      const baseDir = recordingService.getRecordingsBaseDir()
      const meetingDir = join(baseDir, meetingId)
      const metadata = await readMetadata(meetingDir)
      const updated: MeetingMetadata = {
        sourceName: metadata?.sourceName ?? null,
        startedAt: metadata?.startedAt ?? Date.now(),
        stoppedAt: metadata?.stoppedAt ?? Date.now(),
        durationSeconds: metadata?.durationSeconds ?? 0,
        meetingLanguage: metadata?.meetingLanguage,
        isFinalizing: metadata?.isFinalizing,
        calendarEventId: metadata?.calendarEventId,
        calendarTitle: metadata?.calendarTitle,
        customTitle: customTitle.trim() || undefined,
        videoProcessingFailed: metadata?.videoProcessingFailed,
        videoStatus: metadata?.videoStatus,
        videoCaptureEndedEarly: metadata?.videoCaptureEndedEarly
      }
      await encryptJSON(updated, join(meetingDir, 'metadata.json'))
      if (windowsPendingFinalization.has(meetingId)) {
        windowsPendingFinalization.set(meetingId, updated)
      }
      broadcastEntryUpdated(meetingId)
    }
  )

  ipcMain.handle('recording:delete', async (_event, meetingId: string) => {
    const baseDir = recordingService.getRecordingsBaseDir()
    const meetingDir = join(baseDir, meetingId)
    const dirStat = await stat(meetingDir).catch(() => null)
    if (!dirStat?.isDirectory()) return { status: 'deleted' }
    logAutodocEvent({
      area: 'recording',
      message: 'recording:delete requested',
      meetingId,
      context: await getDeletionDiagnostics(meetingId)
    })
    // Checked after the awaits above, with nothing async before rm. Windows refuses to remove a
    // file transcription has open, after rm has already removed the files before it.
    if (isRecordingBusy(meetingId) || transcriptionService.isActiveJob(meetingId)) {
      logAutodocEvent({
        area: 'recording',
        level: 'warn',
        message: 'recording:delete refused because the recording is busy',
        meetingId
      })
      return { status: 'busy' }
    }
    await rm(meetingDir, { recursive: true, force: true })
    broadcastEntryUpdated(meetingId)
    logAutodocEvent({
      area: 'recording',
      message: 'recording:delete completed',
      meetingId,
      context: await getDeletionDiagnostics(meetingId)
    })
    return { status: 'deleted' }
  })

  async function recoverInterruptedRecordings(): Promise<void> {
    const baseDir = recordingService.getRecordingsBaseDir()
    const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const meetingId = entry.name
      const state = recordingService.getState()
      if (
        (state.isRecording && state.meetingId === meetingId) ||
        macPostProcessingInFlight.has(meetingId) ||
        windowsPendingFinalization.has(meetingId) ||
        windowsPostProcessingInFlight.has(meetingId) ||
        isDiskFullHeld(meetingId)
      )
        continue
      const meetingDir = join(baseDir, meetingId)
      try {
        const files = await readdir(meetingDir)
        const hasSegments = files.some((name) => /^(mic|system|screen)-\d+\.webm$/.test(name))
        const metadata = await readMetadata(meetingDir)
        if (files.includes('metadata.json') && !metadata) {
          throw new Error(
            'Recording metadata could not be read; preserving the interrupted capture unchanged'
          )
        }
        if (!metadata?.isFinalizing && !hasSegments) continue
        if (
          !metadata?.isFinalizing &&
          (files.includes('transcript.json') ||
            files.includes('mic.webm') ||
            files.includes('system.webm'))
        )
          continue
        const dirInfo = await stat(meetingDir)
        const mediaInfo = await Promise.all(
          files
            .filter((name) => /^(mic|system|screen)(-\d+)?\.webm$/.test(name))
            .map((name) => stat(join(meetingDir, name)))
        )
        if (mediaInfo.length === 0) continue
        const startedAt = metadata?.startedAt ?? dirInfo.birthtimeMs
        const stoppedAt =
          metadata && metadata.durationSeconds > 0
            ? metadata.stoppedAt
            : Math.max(startedAt, ...mediaInfo.map((info) => info.mtimeMs))
        const recovered: MeetingMetadata = {
          ...metadata,
          sourceName: metadata?.sourceName ?? null,
          startedAt,
          stoppedAt,
          durationSeconds: Math.max(0, Math.round((stoppedAt - startedAt) / 1000)),
          meetingLanguage: metadata?.meetingLanguage ?? DEFAULT_MEETING_LANGUAGE,
          isFinalizing: true
        }
        await persistRecordingMetadata(meetingDir, recovered)
        logRecordingDebug('recovering interrupted recording', meetingId, {
          hasSegments,
          meetingLanguage: recovered.meetingLanguage
        })
        if (isWindows) {
          windowsPendingFinalization.set(meetingId, recovered)
          runRecordingPostProcessing(meetingId, recovered)
        } else {
          await runMacRecordingPostProcessing(meetingId, recovered)
        }
      } catch (error) {
        noteDiskFullFailure(meetingId, error)
        logAutodocFailure({
          area: 'recording',
          message: 'Failed to recover interrupted recording',
          error,
          meetingId
        })
      }
    }
    await recoverWindowsFinalizingMeetings()
  }

  async function recoverWindowsFinalizingMeetings(): Promise<void> {
    if (!isWindows) return

    const baseDir = recordingService.getRecordingsBaseDir()
    let entries: Dirent[]
    try {
      entries = await readdir(baseDir, { withFileTypes: true })
    } catch {
      return
    }

    const currentState = recordingService.getState()
    const activeMeetingId =
      currentState.isRecording && currentState.meetingId ? currentState.meetingId : null

    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const meetingId = entry.name

      try {
        if (activeMeetingId && meetingId === activeMeetingId) continue

        const meetingDir = join(baseDir, meetingId)
        const metadata = await readMetadata(meetingDir)
        if (
          windowsPendingFinalization.has(meetingId) ||
          windowsPostProcessingInFlight.has(meetingId) ||
          windowsVideoJobInFlight.has(meetingId) ||
          windowsVideoJobQueue.includes(meetingId) ||
          isDiskFullHeld(meetingId)
        ) {
          continue
        }

        if (metadata?.isFinalizing === true) {
          logRecordingDebug('windows finalizing recovery: re-running post-processing', meetingId, {
            startedAt: metadata.startedAt,
            stoppedAt: metadata.stoppedAt
          })
          logQaGateFinalizingRecovery(meetingId, {
            startedAt: metadata.startedAt,
            stoppedAt: metadata.stoppedAt,
            recordingDurationSec: metadata.durationSeconds
          })

          windowsPendingFinalization.set(meetingId, metadata)
          runRecordingPostProcessing(meetingId, metadata)
          continue
        }

        if (metadata?.videoStatus === 'processing') {
          logRecordingDebug(
            'windows video recovery: re-enqueueing interrupted video job',
            meetingId,
            {
              startedAt: metadata.startedAt,
              stoppedAt: metadata.stoppedAt
            }
          )
          enqueueWindowsVideoJob(meetingId)
        }
      } catch (err) {
        logAutodocFailure({
          area: 'recording',
          message: 'Failed to recover Windows finalizing meeting',
          error: err,
          meetingId
        })
      }
    }
  }

  const hasPostProcessingWork = (): boolean =>
    macPostProcessingInFlight.size > 0 ||
    windowsPendingFinalization.size > 0 ||
    windowsPostProcessingInFlight.size > 0 ||
    windowsVideoJobInFlight.size > 0 ||
    windowsVideoJobQueue.length > 0

  return {
    stopActiveRecording,
    recoverInterruptedRecordings,
    recoverWindowsFinalizingMeetings,
    hasPostProcessingWork,
    clearDiskFullHold,
    isRecordingBusy
  }
}

function broadcastState(state: RecordingState): void {
  const windows = BrowserWindow.getAllWindows()
  for (const win of windows) {
    win.webContents.send('recording:status-changed', state)
  }
}
