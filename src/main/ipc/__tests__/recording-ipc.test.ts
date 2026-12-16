import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
import { existsSync, writeFileSync } from 'fs'
import * as fsp from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { spawn } from 'child_process'
import { BrowserWindow } from 'electron'
import {
  buildVideoConcatList,
  getRecordingSourceCaptureOptions,
  registerRecordingIpc,
  serializeRecordingSource,
  spawnFfmpegWithStallDetection
} from '../recording-ipc'
import { matchCalendarEvent, readMetadata } from '../../services/calendar-matcher'
import { renameWithRetry, replaceFileWithRetry } from '../../services/file-operation-retry'
import { decryptFileToTemp, encryptJSON, isEncrypted } from '../../services/crypto'
import type { CalendarEvent, MeetingMetadata } from '../../../shared/types'

const {
  handle,
  getSources,
  appGetPath,
  logAutodocEvent,
  logAutodocFailure,
  captureMessage,
  spawnBehavior
} = vi.hoisted(() => ({
  handle: vi.fn(),
  getSources: vi.fn(),
  appGetPath: vi.fn(),
  logAutodocEvent: vi.fn(),
  logAutodocFailure: vi.fn(),
  captureMessage: vi.fn(),
  spawnBehavior: {
    current: 'success' as 'success' | 'stall' | 'fail' | 'disk-full' | 'disk-full-mux'
  }
}))

class MockFfmpegProcess extends EventEmitter {
  pid = 1
  stderr = new EventEmitter()
  stdout = new EventEmitter()
  kill = vi.fn(() => {
    this.emit('close', null)
  })
}

function completeSuccessfulFfmpegProcess(proc: MockFfmpegProcess, args: readonly unknown[]): void {
  setTimeout(() => {
    const outputPath = args.at(-1)
    if (
      typeof outputPath === 'string' &&
      path.isAbsolute(outputPath) &&
      existsSync(path.dirname(outputPath))
    ) {
      try {
        writeFileSync(outputPath, Buffer.from('mock-ffmpeg-output'))
      } catch (error) {
        proc.emit('error', error)
        return
      }
    }

    proc.stdout.emit('data', Buffer.from('progress=continue\n'))
    proc.emit('close', 0)
  }, 0)
}

vi.mock('child_process', () => ({
  spawn: vi.fn((_command: unknown, args: readonly unknown[] = []) => {
    const proc = new MockFfmpegProcess()
    const lastArg = args.at(-1)
    const outputName = typeof lastArg === 'string' ? path.basename(lastArg) : ''
    const diskFullHere =
      spawnBehavior.current === 'disk-full' ||
      (spawnBehavior.current === 'disk-full-mux' && outputName !== 'merged-audio-tmp.webm')
    if (diskFullHere) {
      // A full disk leaves a partial output behind and ffmpeg exits 228.
      setTimeout(() => {
        if (
          typeof lastArg === 'string' &&
          path.isAbsolute(lastArg) &&
          existsSync(path.dirname(lastArg))
        ) {
          writeFileSync(lastArg, Buffer.from('partial'))
        }
        proc.stderr.emit(
          'data',
          Buffer.from('av_interleaved_write_frame(): No space left on device')
        )
        proc.emit('close', 228)
      }, 0)
    } else if (spawnBehavior.current === 'success' || spawnBehavior.current === 'disk-full-mux') {
      completeSuccessfulFfmpegProcess(proc, args)
    } else if (spawnBehavior.current === 'fail') {
      setTimeout(() => {
        proc.stderr.emit('data', Buffer.from('encode error'))
        proc.emit('close', 1)
      }, 0)
    }
    return proc
  })
}))

vi.mock('electron', () => ({
  app: { getPath: appGetPath },
  ipcMain: { handle },
  desktopCapturer: { getSources },
  BrowserWindow: { getAllWindows: vi.fn(() => []) }
}))

vi.mock('../../services/crypto', () => ({
  encryptJSON: vi.fn(),
  encryptFileInPlace: vi.fn().mockResolvedValue(undefined),
  isEncrypted: vi.fn().mockResolvedValue(false),
  decryptFileToTemp: vi.fn().mockImplementation(async (filePath: string) => filePath)
}))

vi.mock('../../services/calendar-matcher', () => ({
  matchCalendarEvent: vi.fn(() => null),
  readMetadata: vi.fn().mockResolvedValue(null)
}))

vi.mock('../../services/autodoc-log', () => ({
  logAutodocEvent,
  logAutodocFailure
}))

vi.mock('../../services/sentry-reporter', () => ({
  captureMessage
}))

vi.mock('../../services/file-operation-retry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/file-operation-retry')>()
  return {
    ...actual,
    renameWithRetry: vi.fn(actual.renameWithRetry),
    replaceFileWithRetry: vi.fn(actual.replaceFileWithRetry)
  }
})

vi.mock('../../services/tray', () => ({
  refreshTray: vi.fn()
}))

vi.mock('../../services/e2e-fixtures', () => ({
  getE2ERecordingSources: vi.fn(() => [])
}))

describe('recording IPC source handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    spawnBehavior.current = 'success'
    vi.mocked(readMetadata).mockResolvedValue(null)
    vi.mocked(matchCalendarEvent).mockReturnValue(null)
    delete process.env.AUTODOC_E2E
    appGetPath.mockImplementation((name: string) => {
      if (name === 'userData') return '/mock/user-data'
      throw new Error(`unexpected app.getPath(${name})`)
    })
  })

  it('recovers numbered audio segments and retains the recorded language', async () => {
    const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-interrupted-'))
    const meetingDir = path.join(baseDir, 'interrupted')
    await fsp.mkdir(meetingDir)
    await fsp.writeFile(path.join(meetingDir, 'mic-00000.webm'), 'saved audio')
    const metadata: MeetingMetadata = {
      sourceName: 'Meeting',
      startedAt: Date.now() - 10_000,
      stoppedAt: Date.now() - 10_000,
      durationSeconds: 0,
      meetingLanguage: 'fr',
      isFinalizing: true
    }
    vi.mocked(readMetadata).mockResolvedValue(metadata)
    const enqueue = vi.fn()
    const recording = registerRecordingIpc(
      {
        getState: () => ({ isRecording: false }),
        completeProcessingHandoff: vi.fn(),
        getRecordingsBaseDir: () => baseDir
      } as any,
      { enqueue } as any,
      {
        ensureFfmpeg: vi.fn().mockResolvedValue(undefined),
        getFfmpegPath: () => '/mock/ffmpeg'
      } as any,
      { isConnected: () => false } as any
    )
    await recording.recoverInterruptedRecordings()
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledWith('interrupted'))
    expect(await fsp.readFile(path.join(meetingDir, 'mic.webm'), 'utf8')).toBe('saved audio')
    expect(encryptJSON).toHaveBeenCalledWith(
      expect.objectContaining({ meetingLanguage: 'fr' }),
      path.join(meetingDir, 'metadata.json')
    )
    await fsp.rm(baseDir, { recursive: true, force: true })
  })

  it('does not label an active recording as wrapping up because of its recovery metadata', async () => {
    const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-active-metadata-'))
    const meetingDir = path.join(baseDir, 'active')
    await fsp.mkdir(meetingDir)
    await fsp.writeFile(path.join(meetingDir, 'mic-00000.webm'), 'audio')
    vi.mocked(readMetadata).mockResolvedValue({
      sourceName: 'Meeting',
      startedAt: Date.now(),
      stoppedAt: Date.now(),
      durationSeconds: 0,
      meetingLanguage: 'fr',
      isFinalizing: true
    })
    registerRecordingIpc(
      {
        getState: () => ({ isRecording: true, meetingId: 'active' }),
        completeProcessingHandoff: vi.fn(),
        getRecordingsBaseDir: () => baseDir
      } as any,
      { getStatus: async () => 'pending' } as any,
      {} as any,
      { isConnected: () => false } as any
    )
    const list = handle.mock.calls.findLast(([channel]) => channel === 'recording:list')?.[1]
    const entries = await list()
    expect(entries).toHaveLength(1)
    expect(entries[0].isFinalizing).toBe(false)
    await fsp.rm(baseDir, { recursive: true, force: true })
  })

  it('disables Windows picker thumbnails while requesting app icons', () => {
    expect(getRecordingSourceCaptureOptions('win32')).toEqual({
      types: ['window', 'screen'],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: true
    })
    expect(getRecordingSourceCaptureOptions('darwin')).toEqual({
      types: ['window', 'screen'],
      thumbnailSize: { width: 320, height: 180 }
    })
  })

  it('serializes a usable Windows app icon without reading the disabled thumbnail', () => {
    const thumbnail = {
      isEmpty: vi.fn(() => false),
      toDataURL: vi.fn(() => 'data:image/png;base64,thumbnail')
    }
    const appIcon = {
      isEmpty: vi.fn(() => false),
      toDataURL: vi.fn(() => 'data:image/png;base64,icon')
    }

    expect(
      serializeRecordingSource(
        {
          id: 'window:1',
          name: 'Slack',
          thumbnail: thumbnail as never,
          appIcon: appIcon as never
        },
        'win32'
      )
    ).toEqual({
      id: 'window:1',
      name: 'Slack',
      thumbnailDataUrl: '',
      iconDataUrl: 'data:image/png;base64,icon'
    })
    expect(thumbnail.toDataURL).not.toHaveBeenCalled()
  })

  it('omits null, empty, and malformed Windows app icons safely', () => {
    const source = {
      id: 'screen:0:0',
      name: 'Entire screen',
      thumbnail: null
    }

    expect(serializeRecordingSource({ ...source, appIcon: null }, 'win32')).toEqual({
      id: 'screen:0:0',
      name: 'Entire screen',
      thumbnailDataUrl: ''
    })
    expect(
      serializeRecordingSource(
        {
          ...source,
          appIcon: {
            isEmpty: () => true,
            toDataURL: () => {
              throw new Error('empty image should not be serialized')
            }
          } as never
        },
        'win32'
      )
    ).not.toHaveProperty('iconDataUrl')
    expect(
      serializeRecordingSource(
        {
          ...source,
          appIcon: {
            isEmpty: () => false,
            toDataURL: () => 'data:image/png;base64,'
          } as never
        },
        'win32'
      )
    ).not.toHaveProperty('iconDataUrl')
  })

  it('maps capture-source permission failures to a user-facing permission message', async () => {
    getSources.mockRejectedValue(new Error('Screen capture permission denied'))

    registerRecordingIpc(
      {
        completeProcessingHandoff: vi.fn(),
        stopRecording: vi.fn(),
        getState: vi.fn(() => ({ isRecording: false })),
        getRecordingsBaseDir: vi.fn(() => '/mock/recordings'),
        startRecording: vi.fn()
      } as any,
      {
        getStatus: vi.fn(),
        enqueue: vi.fn()
      } as any,
      {
        ensureReady: vi.fn(),
        getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
      } as any,
      {
        isConnected: vi.fn(() => false),
        getRecentEventsStamp: vi.fn(() => '0'),
        fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
        fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
      } as any
    )

    const getSourcesHandler = handle.mock.calls.find(
      ([channel]) => channel === 'recording:get-sources'
    )?.[1] as (() => Promise<unknown>) | undefined

    expect(getSourcesHandler).toBeTypeOf('function')
    await expect(getSourcesHandler?.()).rejects.toThrow(
      'AutoDoc could not list capture sources. Screen recording permission may be missing.'
    )
  })

  it('deletes only the selected recording directory and preserves managed models', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-ipc-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingDir = path.join(recordingsDir, 'meeting-1')
    const modelsDir = path.join(userDataDir, 'models')
    const modelPath = path.join(modelsDir, 'ggml-large-v3.bin')
    const whisperBinaryPath = path.join(modelsDir, 'whisper-cpp')
    const ffmpegPath = path.join(modelsDir, 'ffmpeg')

    try {
      appGetPath.mockImplementation((name: string) => {
        if (name === 'userData') return userDataDir
        throw new Error(`unexpected app.getPath(${name})`)
      })
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.mkdir(modelsDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'audio.webm'), Buffer.alloc(8))
      await fsp.writeFile(modelPath, Buffer.alloc(8))
      await fsp.writeFile(whisperBinaryPath, Buffer.alloc(8))
      await fsp.writeFile(ffmpegPath, Buffer.alloc(8))

      registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: false })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn(),
          enqueue: vi.fn(),
          isActiveJob: vi.fn(() => false)
        } as any,
        {
          ensureReady: vi.fn(),
          getFfmpegPath: vi.fn(() => ffmpegPath),
          getWhisperPath: vi.fn(() => whisperBinaryPath),
          getModelPath: vi.fn(() => modelPath)
        } as any,
        {
          isConnected: vi.fn(() => false),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
          fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
        } as any
      )

      const deleteHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:delete'
      )?.[1] as ((_event: unknown, meetingId: string) => Promise<void>) | undefined

      expect(deleteHandler).toBeTypeOf('function')
      const send = vi.fn()
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValueOnce([{ webContents: { send } }] as any)
      await deleteHandler?.(null, 'meeting-1')
      expect(send).toHaveBeenCalledWith('recording:entry-updated', { meetingId: 'meeting-1' })

      await expect(fsp.access(meetingDir)).rejects.toThrow()
      await expect(fsp.access(modelPath)).resolves.toBeUndefined()
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          area: 'recording',
          message: 'recording:delete requested',
          meetingId: 'meeting-1'
        })
      )
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          area: 'recording',
          message: 'recording:delete completed',
          meetingId: 'meeting-1'
        })
      )
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it.each([
    ['reports', 4_000, true],
    ['only logs', 1_000, false]
  ])(
    '%s a recording stopped after %i ms with no media files',
    async (_label, ranForMs, reports) => {
      const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-ipc-'))
      const recordingsDir = path.join(userDataDir, 'recordings')
      const meetingDir = path.join(recordingsDir, 'meeting-rapid-abort')

      try {
        appGetPath.mockImplementation((name: string) => {
          if (name === 'userData') return userDataDir
          throw new Error(`unexpected app.getPath(${name})`)
        })
        await fsp.mkdir(meetingDir, { recursive: true })

        const { stopActiveRecording } = registerRecordingIpc(
          {
            completeProcessingHandoff: vi.fn(),
            stopRecording: vi.fn(() => ({
              meetingId: 'meeting-rapid-abort',
              startedAt: Date.now() - ranForMs,
              sourceId: 'screen:0:0',
              sourceName: 'Entire screen',
              recordingIntent: 'general'
            })),
            getState: vi.fn(() => ({ isRecording: true })),
            getRecordingsBaseDir: vi.fn(() => recordingsDir),
            startRecording: vi.fn()
          } as any,
          {
            getStatus: vi.fn(),
            enqueue: vi.fn()
          } as any,
          {
            ensureReady: vi.fn(),
            getFfmpegPath: vi.fn(() => '/mock/ffmpeg'),
            getWhisperPath: vi.fn(() => '/mock/whisper'),
            getModelPath: vi.fn(() => '/mock/model')
          } as any,
          {
            isConnected: vi.fn(() => false),
            getRecentEventsStamp: vi.fn(() => '0'),
            fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
            fetchAllRecentEventsWithStatus: vi
              .fn()
              .mockResolvedValue({ events: [], complete: true })
          } as any
        )

        stopActiveRecording()
        if (process.platform === 'win32') {
          // Windows holds the no-media check back until the renderer finalizes the stop.
          const finalize = handle.mock.calls.findLast(
            ([channel]) => channel === 'recording:finalize-stop'
          )?.[1]
          expect(finalize).toBeTypeOf('function')
          await finalize(null, 'meeting-rapid-abort')
        }

        await vi.waitFor(() => {
          expect(logAutodocEvent).toHaveBeenCalledWith(
            expect.objectContaining({
              area: 'recording',
              level: 'warn',
              message: 'Recording stopped shortly after start with no captured media',
              meetingId: 'meeting-rapid-abort'
            })
          )
        })
        if (!reports) {
          expect(captureMessage).not.toHaveBeenCalled()
          return
        }
        expect(captureMessage).toHaveBeenCalledWith(
          'Recording stopped shortly after start with no captured media',
          expect.objectContaining({
            area: 'recording',
            meetingId: 'meeting-rapid-abort',
            level: 'warning'
          })
        )
        const reported = vi.mocked(captureMessage).mock.calls.at(-1)?.[1].extra
        expect(reported).toEqual(expect.objectContaining({ hasSourceName: true }))
        expect(JSON.stringify(reported)).not.toContain('Entire screen')
      } finally {
        await fsp.rm(userDataDir, { recursive: true, force: true })
      }
    }
  )

  // Windows waits for recording:finalize-stop instead, and has its own suite below.
  it.skipIf(process.platform === 'win32')(
    'releases the stop handoff once after enqueue, including an enqueue failure',
    async () => {
      for (const fail of [false, true]) {
        const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-handoff-ipc-'))
        const meetingId = 'synthetic-handoff'
        await fsp.mkdir(path.join(base, meetingId))
        const order: string[] = []
        const release = vi.fn(() => {
          order.push('release')
        })
        const enqueue = vi.fn(() => {
          order.push('enqueue')
          if (fail) throw Error('Synthetic enqueue failure')
        })
        const recording = {
          completeProcessingHandoff: release,
          stopRecording: vi.fn(() => ({
            meetingId,
            startedAt: Date.now() - 10000,
            sourceId: null,
            sourceName: 'Synthetic',
            meetingIntent: 'general'
          })),
          getState: () => ({ isRecording: false }),
          getRecordingsBaseDir: () => base
        }
        try {
          const ipc = registerRecordingIpc(
            recording as any,
            { enqueue } as any,
            { ensureFfmpeg: async () => {}, getFfmpegPath: () => '/mock/ffmpeg' } as any,
            { isConnected: () => false } as any
          )
          ipc.stopActiveRecording()
          expect(recording.stopRecording).toHaveBeenCalledWith(true)
          expect(release).not.toHaveBeenCalled()
          await vi.waitFor(() => expect(release).toHaveBeenCalled())
          await vi.waitFor(() => expect(ipc.hasPostProcessingWork()).toBe(false))
          expect(release).toHaveBeenCalledTimes(1)
          expect(order).toEqual(['enqueue', 'release'])
        } finally {
          await fsp.rm(base, { recursive: true, force: true })
        }
      }
    }
  )

  it('does not rename existing source-titled recordings from newly linked calendar matches', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-ipc-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-before-calendar-link'
    const meetingDir = path.join(recordingsDir, meetingId)
    const startedAt = new Date(2026, 5, 15, 7, 49).getTime()
    const metadata: MeetingMetadata = {
      sourceName: 'Entire screen',
      startedAt,
      stoppedAt: startedAt + 60_000,
      durationSeconds: 60
    }
    const homeEvent: CalendarEvent = {
      id: 'google_home-all-day',
      externalId: 'home-all-day',
      accountId: 'google-account-1',
      provider: 'google',
      recurringEventId: null,
      title: 'Home',
      startTime: startedAt - 12 * 60 * 60_000,
      endTime: startedAt + 12 * 60 * 60_000,
      isAllDay: true,
      attendees: [],
      meetingUrl: null,
      autoRecord: 'off',
      syncedAt: startedAt
    }

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'mic.webm'), Buffer.alloc(8))
      vi.mocked(readMetadata).mockResolvedValue(metadata)
      vi.mocked(matchCalendarEvent).mockReturnValue(homeEvent)

      registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: false })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn().mockResolvedValue('complete'),
          enqueue: vi.fn()
        } as any,
        {
          ensureReady: vi.fn(),
          getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
        } as any,
        {
          isConnected: vi.fn(() => true),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([homeEvent]),
          fetchAllRecentEventsWithStatus: vi
            .fn()
            .mockResolvedValue({ events: [homeEvent], complete: true })
        } as any
      )

      const listHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:list'
      )?.[1] as (() => Promise<Array<{ meetingId: string; title: string }>>) | undefined

      expect(listHandler).toBeTypeOf('function')
      const entries = await listHandler?.()

      expect(entries).toEqual([
        expect.objectContaining({
          meetingId,
          title: expect.stringMatching(/^Entire screen /)
        })
      ])
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('still uses timed calendar matches as recording titles', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-ipc-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-during-timed-event'
    const meetingDir = path.join(recordingsDir, meetingId)
    const startedAt = new Date(2026, 5, 15, 10, 0).getTime()
    const metadata: MeetingMetadata = {
      sourceName: 'Zoom Workplace',
      startedAt,
      stoppedAt: startedAt + 30 * 60_000,
      durationSeconds: 30 * 60
    }
    const designReviewEvent: CalendarEvent = {
      id: 'google_design-review',
      externalId: 'design-review',
      accountId: 'google-account-1',
      provider: 'google',
      recurringEventId: null,
      title: 'Design Review',
      startTime: startedAt - 5 * 60_000,
      endTime: startedAt + 55 * 60_000,
      isAllDay: false,
      attendees: [],
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      autoRecord: 'off',
      syncedAt: startedAt
    }

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'mic.webm'), Buffer.alloc(8))
      vi.mocked(readMetadata).mockResolvedValue(metadata)
      vi.mocked(matchCalendarEvent).mockReturnValue(designReviewEvent)

      registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: false })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn().mockResolvedValue('complete'),
          enqueue: vi.fn()
        } as any,
        {
          ensureReady: vi.fn(),
          getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
        } as any,
        {
          isConnected: vi.fn(() => true),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([designReviewEvent]),
          fetchAllRecentEventsWithStatus: vi
            .fn()
            .mockResolvedValue({ events: [designReviewEvent], complete: true })
        } as any
      )

      const listHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:list'
      )?.[1] as (() => Promise<Array<{ meetingId: string; title: string }>>) | undefined

      expect(listHandler).toBeTypeOf('function')
      const entries = await listHandler?.()

      expect(entries).toEqual([
        expect.objectContaining({
          meetingId,
          title: expect.stringMatching(/^Design Review /)
        })
      ])
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('preserves timed match precedence over persisted calendar titles', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-ipc-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-with-live-timed-match'
    const meetingDir = path.join(recordingsDir, meetingId)
    const startedAt = new Date(2026, 5, 15, 11, 0).getTime()
    const metadata: MeetingMetadata = {
      sourceName: 'Zoom Workplace',
      calendarTitle: 'Persisted Planning',
      startedAt,
      stoppedAt: startedAt + 30 * 60_000,
      durationSeconds: 30 * 60
    }
    const currentTimedEvent: CalendarEvent = {
      id: 'google_current-review',
      externalId: 'current-review',
      accountId: 'google-account-1',
      provider: 'google',
      recurringEventId: null,
      title: 'Current Review',
      startTime: startedAt - 5 * 60_000,
      endTime: startedAt + 55 * 60_000,
      isAllDay: false,
      attendees: [],
      meetingUrl: 'https://meet.google.com/current-review',
      autoRecord: 'off',
      syncedAt: startedAt
    }

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'mic.webm'), Buffer.alloc(8))
      vi.mocked(readMetadata).mockResolvedValue(metadata)
      vi.mocked(matchCalendarEvent).mockReturnValue(currentTimedEvent)

      registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: false })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn().mockResolvedValue('complete'),
          enqueue: vi.fn()
        } as any,
        {
          ensureReady: vi.fn(),
          getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
        } as any,
        {
          isConnected: vi.fn(() => true),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([currentTimedEvent]),
          fetchAllRecentEventsWithStatus: vi
            .fn()
            .mockResolvedValue({ events: [currentTimedEvent], complete: true })
        } as any
      )

      const listHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:list'
      )?.[1] as (() => Promise<Array<{ meetingId: string; title: string }>>) | undefined

      expect(listHandler).toBeTypeOf('function')
      const entries = await listHandler?.()

      expect(entries).toEqual([
        expect.objectContaining({
          meetingId,
          title: expect.stringMatching(/^Current Review /)
        })
      ])
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('preserves concurrent segment timing writes for recovered audio assembly', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-ipc-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingDir = path.join(recordingsDir, 'meeting-timing')

    try {
      await fsp.mkdir(meetingDir, { recursive: true })

      registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: true, meetingId: 'meeting-timing' })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn(),
          enqueue: vi.fn()
        } as any,
        {
          ensureReady: vi.fn(),
          getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
        } as any,
        {
          isConnected: vi.fn(() => false),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
          fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
        } as any
      )

      const saveSegmentTimingHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:save-segment-timing'
      )?.[1] as
        | ((
            event: unknown,
            meetingId: string,
            type: 'mic' | 'system',
            segmentIndex: number,
            offsetMs: number
          ) => Promise<void>)
        | undefined

      expect(saveSegmentTimingHandler).toBeTypeOf('function')
      await Promise.all([
        saveSegmentTimingHandler?.(null, 'meeting-timing', 'mic', 0, 0),
        saveSegmentTimingHandler?.(null, 'meeting-timing', 'system', 0, 0),
        saveSegmentTimingHandler?.(null, 'meeting-timing', 'mic', 1, 14_250)
      ])

      const raw = await fsp.readFile(path.join(meetingDir, 'segment-timings.json'), 'utf-8')
      const entries = JSON.parse(raw)

      expect(entries).toEqual(
        expect.arrayContaining([
          { type: 'mic', segmentIndex: 0, offsetMs: 0 },
          { type: 'system', segmentIndex: 0, offsetMs: 0 },
          { type: 'mic', segmentIndex: 1, offsetMs: 14250 }
        ])
      )
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('merges video segment ends without dropping start offsets', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-ipc-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingDir = path.join(recordingsDir, 'meeting-timing')

    try {
      await fsp.mkdir(meetingDir, { recursive: true })

      registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: true, meetingId: 'meeting-timing' })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        { getStatus: vi.fn(), enqueue: vi.fn() } as any,
        { ensureReady: vi.fn(), getFfmpegPath: vi.fn(() => '/mock/ffmpeg') } as any,
        {
          isConnected: vi.fn(() => false),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
          fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
        } as any
      )

      const saveStart = handle.mock.calls.find(
        ([channel]) => channel === 'recording:save-segment-timing'
      )?.[1] as
        | ((
            event: unknown,
            meetingId: string,
            type: 'video' | 'mic' | 'system',
            segmentIndex: number,
            offsetMs: number
          ) => Promise<void>)
        | undefined
      const saveEnd = handle.mock.calls.find(
        ([channel]) => channel === 'recording:save-segment-end'
      )?.[1] as
        | ((
            event: unknown,
            meetingId: string,
            type: 'video' | 'mic' | 'system',
            segmentIndex: number,
            endOffsetMs: number
          ) => Promise<void>)
        | undefined

      expect(saveStart).toBeTypeOf('function')
      expect(saveEnd).toBeTypeOf('function')

      await saveStart?.(null, 'meeting-timing', 'video', 0, 0)
      await saveEnd?.(null, 'meeting-timing', 'video', 0, 3000)

      expect(
        JSON.parse(await fsp.readFile(path.join(meetingDir, 'segment-timings.json'), 'utf-8'))
      ).toEqual([{ type: 'video', segmentIndex: 0, offsetMs: 0, endOffsetMs: 3000 }])

      await saveStart?.(null, 'meeting-timing', 'video', 0, 0)
      expect(
        JSON.parse(await fsp.readFile(path.join(meetingDir, 'segment-timings.json'), 'utf-8'))
      ).toEqual([{ type: 'video', segmentIndex: 0, offsetMs: 0, endOffsetMs: 3000 }])

      await Promise.all([
        saveStart?.(null, 'meeting-timing', 'video', 1, 8000),
        saveEnd?.(null, 'meeting-timing', 'video', 1, 12000)
      ])

      expect(
        JSON.parse(await fsp.readFile(path.join(meetingDir, 'segment-timings.json'), 'utf-8'))
      ).toEqual(
        expect.arrayContaining([
          { type: 'video', segmentIndex: 0, offsetMs: 0, endOffsetMs: 3000 },
          { type: 'video', segmentIndex: 1, offsetMs: 8000, endOffsetMs: 12000 }
        ])
      )
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('lists imported meetings that have a transcript but no audio or video', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-ipc-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const importedId = 'imported-transcript-only'
    const emptyId = 'empty-aborted'
    const startedAt = new Date(2026, 7, 17, 15, 29).getTime()

    try {
      await fsp.mkdir(path.join(recordingsDir, importedId), { recursive: true })
      await fsp.mkdir(path.join(recordingsDir, emptyId), { recursive: true })
      await fsp.writeFile(path.join(recordingsDir, importedId, 'transcript.json'), '[]')
      vi.mocked(readMetadata).mockImplementation(async (dir) => {
        if (path.basename(dir) === importedId) {
          return {
            sourceName: 'Imported transcript',
            customTitle: 'Stand Up',
            startedAt,
            stoppedAt: startedAt + 33 * 60 * 1000,
            durationSeconds: 33 * 60
          }
        }
        return null
      })

      registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: false })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn().mockResolvedValue('complete'),
          enqueue: vi.fn()
        } as any,
        {
          ensureReady: vi.fn(),
          getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
        } as any,
        {
          isConnected: vi.fn(() => false),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
          fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
        } as any
      )

      const listHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:list'
      )?.[1] as (() => Promise<Array<{ meetingId: string; title: string }>>) | undefined

      expect(listHandler).toBeTypeOf('function')
      const entries = await listHandler?.()

      expect(entries).toEqual([
        expect.objectContaining({
          meetingId: importedId,
          title: 'Stand Up'
        })
      ])
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })
})

describe.runIf(process.platform === 'win32')('recoverWindowsFinalizingMeetings', () => {
  const startedAt = Date.now() - 60_000
  const stoppedAt = Date.now() - 5_000

  function createFinalizingMetadata(): MeetingMetadata {
    return {
      sourceName: 'Entire screen',
      startedAt,
      stoppedAt,
      durationSeconds: 55,
      isFinalizing: true
    }
  }

  function createCompletedMetadata(): MeetingMetadata {
    return {
      sourceName: 'Entire screen',
      startedAt,
      stoppedAt,
      durationSeconds: 55,
      isFinalizing: false
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    spawnBehavior.current = 'success'
    vi.mocked(matchCalendarEvent).mockReturnValue(null)
    delete process.env.AUTODOC_E2E
  })

  it('re-runs post-processing for meetings stuck in finalizing state', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recovery-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-finalizing'
    const meetingDir = path.join(recordingsDir, meetingId)
    const finalizingMetadata = createFinalizingMetadata()
    const enqueue = vi.fn()

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'mic-0000.webm'), Buffer.alloc(8))
      vi.mocked(readMetadata).mockImplementation(async (dir) => {
        if (path.basename(dir) === meetingId) return finalizingMetadata
        return null
      })

      const { recoverWindowsFinalizingMeetings } = registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: false, meetingId: null })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn(),
          enqueue
        } as any,
        {
          ensureReady: vi.fn(),
          getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
        } as any,
        {
          isConnected: vi.fn(() => false),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
          fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
        } as any
      )

      await recoverWindowsFinalizingMeetings()

      await vi.waitFor(() => {
        expect(enqueue).toHaveBeenCalledWith(meetingId)
      })
      await vi.waitFor(() => {
        expect(encryptJSON).toHaveBeenCalledWith(
          expect.objectContaining({ isFinalizing: false }),
          expect.stringContaining('metadata.json')
        )
      })
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          area: 'recording',
          message: 'windows finalizing recovery: re-running post-processing',
          meetingId
        })
      )
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('does not recover meetings that are not finalizing', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recovery-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-complete'
    const meetingDir = path.join(recordingsDir, meetingId)
    const enqueue = vi.fn()

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'mic.webm'), Buffer.alloc(8))
      vi.mocked(readMetadata).mockImplementation(async (dir) => {
        if (path.basename(dir) === meetingId) return createCompletedMetadata()
        return null
      })

      const { recoverWindowsFinalizingMeetings } = registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: false, meetingId: null })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn(),
          enqueue
        } as any,
        {
          ensureReady: vi.fn(),
          getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
        } as any,
        {
          isConnected: vi.fn(() => false),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
          fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
        } as any
      )

      await recoverWindowsFinalizingMeetings()

      expect(enqueue).not.toHaveBeenCalled()
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('skips the actively recording meeting even if metadata says finalizing', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recovery-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-active'
    const meetingDir = path.join(recordingsDir, meetingId)
    const enqueue = vi.fn()

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'mic-0000.webm'), Buffer.alloc(8))
      vi.mocked(readMetadata).mockImplementation(async (dir) => {
        if (path.basename(dir) === meetingId) return createFinalizingMetadata()
        return null
      })

      const { recoverWindowsFinalizingMeetings } = registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: true, meetingId })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn(),
          enqueue
        } as any,
        {
          ensureReady: vi.fn(),
          getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
        } as any,
        {
          isConnected: vi.fn(() => false),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
          fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
        } as any
      )

      await recoverWindowsFinalizingMeetings()

      expect(enqueue).not.toHaveBeenCalled()
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('re-enqueues interrupted video jobs for videoStatus processing', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recovery-video-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-video-processing'
    const meetingDir = path.join(recordingsDir, meetingId)

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'screen.webm'), Buffer.alloc(64))
      vi.mocked(readMetadata).mockImplementation(async (dir) => {
        if (path.basename(dir) === meetingId) {
          return {
            sourceName: 'Entire screen',
            startedAt,
            stoppedAt,
            durationSeconds: 55,
            isFinalizing: false,
            videoStatus: 'processing'
          }
        }
        return null
      })
      vi.mocked(encryptJSON).mockResolvedValue(undefined as never)

      const { recoverWindowsFinalizingMeetings } = registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: false, meetingId: null })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn(),
          enqueue: vi.fn()
        } as any,
        {
          ensureReady: vi.fn(),
          ensureFfmpeg: vi.fn(),
          getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
        } as any,
        {
          isConnected: vi.fn(() => false),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
          fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
        } as any
      )

      await recoverWindowsFinalizingMeetings()

      await vi.waitFor(() => {
        expect(encryptJSON).toHaveBeenCalledWith(
          expect.objectContaining({ videoStatus: 'ready' }),
          expect.stringContaining('metadata.json')
        )
      })
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'windows video recovery: re-enqueueing interrupted video job',
          meetingId
        })
      )
    } finally {
      vi.mocked(encryptJSON).mockReset()
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('does not auto-retry meetings with videoStatus failed', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recovery-failed-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-video-failed'
    const meetingDir = path.join(recordingsDir, meetingId)

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'screen-0000.webm'), Buffer.alloc(8))
      await fsp.writeFile(path.join(meetingDir, 'screen-0001.webm'), Buffer.alloc(8))
      vi.mocked(readMetadata).mockImplementation(async (dir) => {
        if (path.basename(dir) === meetingId) {
          return {
            sourceName: 'Entire screen',
            startedAt,
            stoppedAt,
            durationSeconds: 55,
            isFinalizing: false,
            videoStatus: 'failed',
            videoProcessingFailed: true
          }
        }
        return null
      })

      const { recoverWindowsFinalizingMeetings } = registerRecordingIpc(
        {
          completeProcessingHandoff: vi.fn(),
          stopRecording: vi.fn(),
          getState: vi.fn(() => ({ isRecording: false, meetingId: null })),
          getRecordingsBaseDir: vi.fn(() => recordingsDir),
          startRecording: vi.fn()
        } as any,
        {
          getStatus: vi.fn(),
          enqueue: vi.fn()
        } as any,
        {
          ensureReady: vi.fn(),
          getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
        } as any,
        {
          isConnected: vi.fn(() => false),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
          fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
        } as any
      )

      await recoverWindowsFinalizingMeetings()

      expect(encryptJSON).not.toHaveBeenCalled()
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })
})

describe.runIf(process.platform === 'win32')('windows finalize-stop robustness', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    spawnBehavior.current = 'success'
    vi.mocked(matchCalendarEvent).mockReturnValue(null)
    delete process.env.AUTODOC_E2E
  })

  function register(options: {
    recordingsDir: string
    stopResult?: Record<string, unknown>
    state?: Record<string, unknown>
  }) {
    return registerRecordingIpc(
      {
        completeProcessingHandoff: vi.fn(),
        stopRecording: vi.fn(() => options.stopResult),
        getState: vi.fn(() => options.state ?? { isRecording: false, meetingId: null }),
        getRecordingsBaseDir: vi.fn(() => options.recordingsDir),
        startRecording: vi.fn()
      } as any,
      {
        getStatus: vi.fn(),
        enqueue: enqueueMock
      } as any,
      {
        ensureReady: vi.fn(),
        ensureFfmpeg: vi.fn(),
        getFfmpegPath: vi.fn(() => '/mock/ffmpeg')
      } as any,
      {
        isConnected: vi.fn(() => false),
        getRecentEventsStamp: vi.fn(() => '0'),
        fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
        fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
      } as any
    )
  }

  const enqueueMock = vi.fn()

  it('persists an active recording video fallback and preserves it through a title update', async () => {
    const meetingId = 'meeting-audio-only'
    let persistedMetadata: MeetingMetadata | null = null

    vi.mocked(readMetadata).mockImplementation(async () => persistedMetadata)
    vi.mocked(encryptJSON).mockImplementation(async (metadata) => {
      persistedMetadata = metadata as MeetingMetadata
    })

    register({
      recordingsDir: '/mock/recordings',
      state: {
        isRecording: true,
        meetingId,
        startedAt: Date.now() - 30_000,
        sourceName: 'Zoom Meeting'
      }
    })

    const videoEndedEarlyHandler = handle.mock.calls.find(
      ([channel]) => channel === 'recording:video-capture-ended-early'
    )?.[1] as ((event: unknown, meetingId: string) => Promise<void>) | undefined
    const updateTitleHandler = handle.mock.calls.find(
      ([channel]) => channel === 'recording:update-title'
    )?.[1] as
      | ((event: unknown, meetingId: string, customTitle: string) => Promise<void>)
      | undefined

    expect(videoEndedEarlyHandler).toBeTypeOf('function')
    expect(updateTitleHandler).toBeTypeOf('function')

    await videoEndedEarlyHandler?.(null, 'stale-meeting')
    expect(encryptJSON).not.toHaveBeenCalled()

    await videoEndedEarlyHandler?.(null, meetingId)
    expect(persistedMetadata).toEqual(
      expect.objectContaining({
        sourceName: 'Zoom Meeting',
        videoCaptureEndedEarly: true
      })
    )

    await updateTitleHandler?.(null, meetingId, 'Audio-only meeting')
    expect(persistedMetadata).toEqual(
      expect.objectContaining({
        customTitle: 'Audio-only meeting',
        videoCaptureEndedEarly: true
      })
    )

    vi.mocked(readMetadata).mockResolvedValue(null)
    vi.mocked(encryptJSON).mockResolvedValue(undefined as never)
  })

  it('runs post-processing even when persisting finalizing metadata fails', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-finalize-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-persist-fails'
    const meetingDir = path.join(recordingsDir, meetingId)

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      vi.mocked(readMetadata).mockImplementation(async (dir) => {
        if (path.basename(dir) === meetingId) {
          return {
            sourceName: 'Entire screen',
            startedAt: Date.now() - 30_000,
            stoppedAt: Date.now() - 1_000,
            durationSeconds: 29,
            isFinalizing: true
          }
        }
        return null
      })
      vi.mocked(encryptJSON).mockRejectedValue(new Error('EPERM: rename collision'))

      register({ recordingsDir })

      const finalizeHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:finalize-stop'
      )?.[1] as ((event: unknown, meetingId: string) => Promise<void>) | undefined
      expect(finalizeHandler).toBeTypeOf('function')

      await finalizeHandler?.(null, meetingId)

      await vi.waitFor(() => {
        expect(enqueueMock).toHaveBeenCalledWith(meetingId)
      })
      expect(logAutodocFailure).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Failed to persist finalizing metadata during finalize-stop; continuing',
          meetingId
        })
      )
    } finally {
      vi.mocked(encryptJSON).mockReset()
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('watchdog finalizes a stopped recording when finalize-stop never arrives', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-watchdog-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-no-finalize'
    const meetingDir = path.join(recordingsDir, meetingId)

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      vi.mocked(encryptJSON).mockResolvedValue(undefined as never)

      const { stopActiveRecording } = register({
        recordingsDir,
        stopResult: {
          meetingId,
          startedAt: Date.now() - 10_000,
          sourceId: 'window:1:0',
          sourceName: null,
          recordingIntent: 'general'
        }
      })

      vi.useFakeTimers()
      try {
        stopActiveRecording()
        expect(enqueueMock).not.toHaveBeenCalled()

        // Fire the watchdog (60s) and the post-processing startup delay (100ms).
        await vi.advanceTimersByTimeAsync(61_000)
      } finally {
        vi.useRealTimers()
      }

      // The rest of post-processing does real file I/O, so poll with real timers.
      await vi.waitFor(() => {
        expect(enqueueMock).toHaveBeenCalledWith(meetingId)
      })
    } finally {
      vi.mocked(encryptJSON).mockReset()
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('kills stalled ffmpeg processes when no progress is received', async () => {
    spawnBehavior.current = 'stall'

    vi.useFakeTimers()
    try {
      const promise = spawnFfmpegWithStallDetection(
        'video concat',
        '/mock/ffmpeg',
        ['-i', 'input.webm'],
        {
          meetingId: 'meeting-stall',
          stallTimeoutMs: 1_000
        }
      )
      const assertion = expect(promise).rejects.toThrow('ffmpeg video concat stalled after 1000ms')
      await vi.advanceTimersByTimeAsync(1_001)
      await assertion
    } finally {
      spawnBehavior.current = 'success'
      vi.useRealTimers()
    }
  })

  it('clears finalizing in Phase 1 and sets videoStatus failed when video concat fails', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-video-fail-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-video-fail'
    const meetingDir = path.join(recordingsDir, meetingId)

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'screen-0000.webm'), Buffer.alloc(8))
      await fsp.writeFile(path.join(meetingDir, 'screen-0001.webm'), Buffer.alloc(8))
      vi.mocked(readMetadata).mockImplementation(async (dir) => {
        if (path.basename(dir) === meetingId) {
          return {
            sourceName: 'Entire screen',
            startedAt: Date.now() - 30_000,
            stoppedAt: Date.now() - 1_000,
            durationSeconds: 29,
            isFinalizing: true
          }
        }
        return null
      })
      vi.mocked(encryptJSON).mockResolvedValue(undefined as never)
      spawnBehavior.current = 'fail'

      register({ recordingsDir })

      const finalizeHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:finalize-stop'
      )?.[1] as ((event: unknown, meetingId: string) => Promise<void>) | undefined
      expect(finalizeHandler).toBeTypeOf('function')

      await finalizeHandler?.(null, meetingId)

      await vi.waitFor(() => {
        expect(encryptJSON).toHaveBeenCalledWith(
          expect.objectContaining({
            isFinalizing: false,
            videoStatus: 'processing'
          }),
          expect.stringContaining('metadata.json')
        )
      })

      await vi.waitFor(() => {
        expect(encryptJSON).toHaveBeenCalledWith(
          expect.objectContaining({
            videoStatus: 'failed',
            videoProcessingFailed: true
          }),
          expect.stringContaining('metadata.json')
        )
      })
      expect(logAutodocFailure).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Failed to assemble segmented recording video',
          meetingId
        })
      )
      await expect(fsp.access(path.join(meetingDir, 'screen-0000.webm'))).resolves.toBeUndefined()
      await expect(fsp.access(path.join(meetingDir, 'screen-0001.webm'))).resolves.toBeUndefined()
    } finally {
      spawnBehavior.current = 'success'
      vi.mocked(encryptJSON).mockReset()
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('attempts stream-copy concat before VP9 re-encode for multi-segment video', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-video-copy-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-video-copy'
    const meetingDir = path.join(recordingsDir, meetingId)
    const spawnCalls: string[][] = []
    const spawnMock = vi.mocked(spawn)

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'screen-0000.webm'), Buffer.alloc(64))
      await fsp.writeFile(path.join(meetingDir, 'screen-0001.webm'), Buffer.alloc(64))
      vi.mocked(readMetadata).mockImplementation(async (dir) => {
        if (path.basename(dir) === meetingId) {
          return {
            sourceName: 'Entire screen',
            startedAt: Date.now() - 30_000,
            stoppedAt: Date.now() - 1_000,
            durationSeconds: 29,
            isFinalizing: true
          }
        }
        return null
      })
      vi.mocked(encryptJSON).mockResolvedValue(undefined as never)

      spawnMock.mockImplementation(((...spawnArgs: unknown[]) => {
        const args = (spawnArgs[1] as string[] | undefined) ?? []
        spawnCalls.push(args)
        const proc = new MockFfmpegProcess()
        completeSuccessfulFfmpegProcess(proc, args)
        return proc as never
      }) as typeof spawn)

      register({ recordingsDir })

      const finalizeHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:finalize-stop'
      )?.[1] as ((event: unknown, meetingId: string) => Promise<void>) | undefined
      await finalizeHandler?.(null, meetingId)

      await vi.waitFor(() => {
        expect(spawnCalls.some((args) => args.includes('copy') && args.includes('concat'))).toBe(
          true
        )
      })

      await vi.waitFor(() => {
        expect(encryptJSON).toHaveBeenCalledWith(
          expect.objectContaining({ videoStatus: 'ready' }),
          expect.stringContaining('metadata.json')
        )
      })
    } finally {
      spawnMock.mockReset()
      vi.mocked(encryptJSON).mockReset()
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('decrypts encrypted audio inputs before muxing', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-video-mux-decrypt-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-mux-decrypt'
    const meetingDir = path.join(recordingsDir, meetingId)

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'screen.webm'), Buffer.alloc(64))
      await fsp.writeFile(path.join(meetingDir, 'mic.webm'), Buffer.alloc(64))
      vi.mocked(readMetadata).mockImplementation(async (dir) => {
        if (path.basename(dir) === meetingId) {
          return {
            sourceName: 'Entire screen',
            startedAt: Date.now() - 30_000,
            stoppedAt: Date.now() - 1_000,
            durationSeconds: 29,
            isFinalizing: true
          }
        }
        return null
      })
      vi.mocked(encryptJSON).mockResolvedValue(undefined as never)
      vi.mocked(isEncrypted).mockImplementation(async (filePath) => filePath.endsWith('mic.webm'))
      vi.mocked(decryptFileToTemp).mockImplementation(async (filePath) => `${filePath}.decrypted`)

      register({ recordingsDir })

      const finalizeHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:finalize-stop'
      )?.[1] as ((event: unknown, meetingId: string) => Promise<void>) | undefined
      await finalizeHandler?.(null, meetingId)

      await vi.waitFor(() => {
        expect(decryptFileToTemp).toHaveBeenCalledWith(expect.stringContaining('mic.webm'))
      })
      await vi.waitFor(() => {
        expect(encryptJSON).toHaveBeenCalledWith(
          expect.objectContaining({ videoStatus: 'ready' }),
          expect.stringContaining('metadata.json')
        )
      })
    } finally {
      vi.mocked(isEncrypted).mockResolvedValue(false)
      vi.mocked(decryptFileToTemp).mockReset()
      vi.mocked(encryptJSON).mockReset()
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it('recording:retry-video resets status and enqueues video processing', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-retry-video-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    const meetingId = 'meeting-retry-video'
    const meetingDir = path.join(recordingsDir, meetingId)

    try {
      await fsp.mkdir(meetingDir, { recursive: true })
      await fsp.writeFile(path.join(meetingDir, 'screen.webm'), Buffer.alloc(64))
      vi.mocked(readMetadata).mockResolvedValue({
        sourceName: 'Entire screen',
        startedAt: Date.now() - 30_000,
        stoppedAt: Date.now() - 1_000,
        durationSeconds: 29,
        videoStatus: 'failed',
        videoProcessingFailed: true
      })
      vi.mocked(encryptJSON).mockResolvedValue(undefined as never)

      register({ recordingsDir })

      const retryHandler = handle.mock.calls.find(
        ([channel]) => channel === 'recording:retry-video'
      )?.[1] as ((event: unknown, meetingId: string) => Promise<void>) | undefined
      expect(retryHandler).toBeTypeOf('function')

      await retryHandler?.(null, meetingId)

      expect(encryptJSON).toHaveBeenCalledWith(
        expect.objectContaining({
          videoStatus: 'processing',
          videoProcessingFailed: undefined
        }),
        expect.stringContaining('metadata.json')
      )
      await vi.waitFor(() => {
        expect(encryptJSON).toHaveBeenCalledWith(
          expect.objectContaining({ videoStatus: 'ready' }),
          expect.stringContaining('metadata.json')
        )
      })
    } finally {
      vi.mocked(readMetadata).mockReset()
      vi.mocked(encryptJSON).mockReset()
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })
})

describe('recording IPC meeting language', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    spawnBehavior.current = 'success'
    vi.mocked(readMetadata).mockResolvedValue(null)
    vi.mocked(matchCalendarEvent).mockReturnValue(null)
  })

  function register(options: {
    recordingsDir: string
    stopResult?: Record<string, unknown>
    meetingLanguage?: () => 'en' | 'de'
    registerRecordingIpc?: typeof registerRecordingIpc
  }) {
    const recordingService = {
      completeProcessingHandoff: vi.fn(),
      stopRecording: vi.fn(() => options.stopResult),
      getState: vi.fn(() => ({ isRecording: options.stopResult != null })),
      getRecordingsBaseDir: vi.fn(() => options.recordingsDir),
      startRecording: vi.fn().mockResolvedValue({
        meetingId: 'meeting-new',
        dir: options.recordingsDir + '/meeting-new'
      })
    }
    const whisperManager = {
      ensureReady: vi.fn(),
      ensureFfmpeg: vi.fn(),
      getFfmpegPath: vi.fn(() => '/mock/ffmpeg'),
      getWhisperPath: vi.fn(() => '/mock/whisper'),
      getModelPath: vi.fn(() => '/mock/model')
    }
    const registerIpc = options.registerRecordingIpc ?? registerRecordingIpc
    const registered = registerIpc(
      recordingService as any,
      { getStatus: vi.fn(), enqueue: vi.fn() } as any,
      whisperManager as any,
      {
        isConnected: vi.fn(() => false),
        getRecentEventsStamp: vi.fn(() => '0'),
        fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
        fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
      } as any,
      options.meetingLanguage
    )
    const handler = (channel: string) =>
      handle.mock.calls.findLast(([registeredChannel]) => registeredChannel === channel)?.[1] as (
        ...args: unknown[]
      ) => Promise<unknown>
    return { ...registered, recordingService, handler, whisperManager }
  }

  async function loadRecordingIpcForPlatform(platform: NodeJS.Platform) {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: platform
    })
    vi.resetModules()
    const { registerRecordingIpc: registerForPlatform } = await import('../recording-ipc')
    return {
      registerRecordingIpc: registerForPlatform,
      restorePlatform() {
        Object.defineProperty(process, 'platform', {
          configurable: true,
          value: originalPlatform
        })
      }
    }
  }

  it('starts each recording in the current default meeting language', async () => {
    const { recordingService, handler } = register({
      recordingsDir: '/mock/recordings',
      meetingLanguage: () => 'de'
    })

    await handler('recording:start')(null, 'screen:0:0', 'Zoom', null)

    expect(recordingService.startRecording).toHaveBeenCalledWith('screen:0:0', 'Zoom', null, 'de')
  })

  it('writes the recording language into metadata when recording stops', async () => {
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-language-'))
    const recordingsDir = path.join(userDataDir, 'recordings')
    try {
      appGetPath.mockImplementation(() => userDataDir)
      await fsp.mkdir(path.join(recordingsDir, 'meeting-german'), { recursive: true })
      const { stopActiveRecording } = register({
        recordingsDir,
        stopResult: {
          meetingId: 'meeting-german',
          startedAt: Date.now() - 2_000,
          sourceId: 'screen:0:0',
          sourceName: 'Entire screen',
          meetingLanguage: 'de',
          recordingIntent: 'general'
        }
      })

      stopActiveRecording()

      await vi.waitFor(() => {
        expect(encryptJSON).toHaveBeenCalledWith(
          expect.objectContaining({ meetingLanguage: 'de' }),
          path.join(recordingsDir, 'meeting-german', 'metadata.json')
        )
      })
    } finally {
      await fsp.rm(userDataDir, { recursive: true, force: true })
    }
  })

  it.each([
    {
      platform: 'darwin' as const,
      afterStop: async (handler: (channel: string) => (...args: unknown[]) => Promise<unknown>) => {
        void handler
      }
    },
    {
      platform: 'win32' as const,
      afterStop: async (handler: (channel: string) => (...args: unknown[]) => Promise<unknown>) => {
        await handler('recording:finalize-stop')(null, 'meeting-german')
      }
    }
  ])(
    'prepares only ffmpeg after a non-English recording stops on $platform, never the English model',
    async ({ platform, afterStop }) => {
      const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-tools-'))
      const recordingsDir = path.join(userDataDir, 'recordings')
      const loaded = await loadRecordingIpcForPlatform(platform)
      try {
        appGetPath.mockImplementation(() => userDataDir)
        await fsp.mkdir(path.join(recordingsDir, 'meeting-german'), { recursive: true })
        const { stopActiveRecording, whisperManager, handler } = register({
          recordingsDir,
          registerRecordingIpc: loaded.registerRecordingIpc,
          stopResult: {
            meetingId: 'meeting-german',
            startedAt: Date.now() - 2_000,
            sourceId: 'screen:0:0',
            sourceName: 'Entire screen',
            meetingLanguage: 'de',
            recordingIntent: 'general'
          }
        })

        stopActiveRecording()
        await afterStop(handler)

        await vi.waitFor(() => expect(whisperManager.ensureFfmpeg).toHaveBeenCalled())
        expect(whisperManager.ensureReady).not.toHaveBeenCalled()
      } finally {
        loaded.restorePlatform()
        await fsp.rm(userDataDir, { recursive: true, force: true })
      }
    }
  )

  it('keeps the recorded meeting language when the title is updated', async () => {
    let persisted: MeetingMetadata | null = {
      sourceName: 'Zoom',
      startedAt: 1,
      stoppedAt: 2,
      durationSeconds: 1,
      meetingLanguage: 'bg',
      videoStatus: 'ready'
    }
    vi.mocked(readMetadata).mockImplementation(async () => persisted)
    vi.mocked(encryptJSON).mockImplementation(async (metadata) => {
      persisted = metadata as MeetingMetadata
    })
    const { handler } = register({ recordingsDir: '/mock/recordings' })

    await handler('recording:update-title')(null, 'meeting-1', 'Среща')
    expect(persisted).toEqual(
      expect.objectContaining({ meetingLanguage: 'bg', customTitle: 'Среща' })
    )

    vi.mocked(encryptJSON).mockResolvedValue(undefined as never)
  })

  it('reports the recorded meeting language in the detail', async () => {
    vi.mocked(readMetadata).mockResolvedValue({
      sourceName: 'Zoom',
      startedAt: 1,
      stoppedAt: 2,
      durationSeconds: 1,
      meetingLanguage: 'de',
      videoStatus: 'ready'
    })
    const { handler } = register({ recordingsDir: '/mock/recordings' })
    expect(await handler('recording:get-detail')(null, 'meeting-1')).toEqual(
      expect.objectContaining({ meetingLanguage: 'de' })
    )
    // Legacy recordings without a stored language are English.
    vi.mocked(readMetadata).mockResolvedValue({
      sourceName: 'Zoom',
      startedAt: 1,
      stoppedAt: 2,
      durationSeconds: 1
    })
    expect(await handler('recording:get-detail')(null, 'meeting-2')).toEqual(
      expect.objectContaining({ meetingLanguage: 'en' })
    )
    vi.mocked(readMetadata).mockResolvedValue(null)
  })
})

describe('buildVideoConcatList', () => {
  const segments = ['C:/meetings/screen-0000.webm', 'C:/meetings/screen-0001.webm']

  it('computes real gaps from start and end offsets', () => {
    const result = buildVideoConcatList(segments, [0, 8000], [3000])

    expect(result.appliedTimelineGaps).toBe(true)
    expect(result.gapsMs).toEqual([5000])
    expect(result.totalGapMs).toBe(5000)
    expect(result.timelineSpanMs).toBe(8000)
    expect(result.listFile).toBe(
      [
        "file 'C:/meetings/screen-0000.webm'",
        'duration 8.000',
        "file 'C:/meetings/screen-0001.webm'",
        ''
      ].join('\n')
    )
  })

  it('writes duration lines when starts are present but ends are missing', () => {
    const result = buildVideoConcatList(segments, [0, 8000])

    expect(result.appliedTimelineGaps).toBe(true)
    expect(result.gapsMs).toBeNull()
    expect(result.totalGapMs).toBeNull()
    expect(result.timelineSpanMs).toBe(8000)
    expect(result.listFile).toContain('duration 8.000')
  })

  it('still writes duration lines for small positive spacing', () => {
    const result = buildVideoConcatList(segments, [0, 100])

    expect(result.appliedTimelineGaps).toBe(true)
    expect(result.listFile).toContain('duration 0.100')
  })

  it('omits duration lines when any start offset is missing', () => {
    const result = buildVideoConcatList(segments, [0, undefined])

    expect(result.appliedTimelineGaps).toBe(false)
    expect(result.gapsMs).toBeNull()
    expect(result.totalGapMs).toBeNull()
    expect(result.listFile).toBe(
      ["file 'C:/meetings/screen-0000.webm'", "file 'C:/meetings/screen-0001.webm'", ''].join('\n')
    )
  })

  it('omits duration lines when a computed duration is not positive', () => {
    const result = buildVideoConcatList(segments, [8000, 8000])

    expect(result.appliedTimelineGaps).toBe(false)
    expect(result.gapsMs).toBeNull()
    expect(result.totalGapMs).toBeNull()
    expect(result.listFile).toBe(
      ["file 'C:/meetings/screen-0000.webm'", "file 'C:/meetings/screen-0001.webm'", ''].join('\n')
    )
  })
})

describe('recording calendar attachment diagnostics', () => {
  const startedAt = new Date(2026, 5, 15, 10, 0).getTime()
  const timedEvent = {
    id: 'timed',
    externalId: 'timed',
    accountId: 'a',
    provider: 'google',
    recurringEventId: null,
    title: 'Testing Autodoc',
    startTime: startedAt - 60_000,
    endTime: startedAt + 60_000,
    isAllDay: false,
    attendees: [],
    meetingUrl: null,
    autoRecord: 'off',
    syncedAt: startedAt
  } as CalendarEvent

  async function startRecordingWith(
    matched: CalendarEvent | null,
    selectionEventId: string | null
  ): Promise<void> {
    vi.clearAllMocks()
    vi.mocked(matchCalendarEvent).mockReturnValue(matched)
    registerRecordingIpc(
      {
        getState: vi.fn(() => ({ isRecording: true, startedAt })),
        startRecording: vi
          .fn()
          .mockResolvedValue({ meetingId: `m-${selectionEventId}`, dir: '/tmp' }),
        completeProcessingHandoff: vi.fn(),
        stopRecording: vi.fn()
      } as any,
      {} as any,
      {} as any,
      {
        isConnected: vi.fn(() => true),
        getRecentEventsStamp: vi.fn(() => '0'),
        fetchAllRecentEvents: vi.fn().mockResolvedValue([timedEvent]),
        fetchAllRecentEventsWithStatus: vi
          .fn()
          .mockResolvedValue({ events: [timedEvent], complete: true })
      } as any
    )
    const start = handle.mock.calls.findLast(([channel]) => channel === 'recording:start')?.[1]
    await start({}, 'window:1', 'Jamal - Slack', {
      meetingSourceId: 'window:1',
      meetingSourceName: 'Jamal - Slack',
      providerId: 'slack',
      recordingIntent: 'meeting',
      selectionEventId
    })
    await vi.waitFor(() =>
      expect(logAutodocEvent).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Recording calendar attachment' })
      )
    )
  }

  it('logs whether a selection and a match exist, and whether they agree, never the ids', async () => {
    await startRecordingWith(timedEvent, 'timed')
    expect(logAutodocEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        area: 'recording',
        message: 'Recording calendar attachment',
        context: {
          phase: 'recording_started',
          hasSelectionEvent: true,
          hasMatchedEvent: true,
          matchedIsAllDay: false,
          matchesSelection: true,
          calendarConnected: true
        }
      })
    )
  })

  it('flags a mismatch when the matcher picks a different event, including an all-day one', async () => {
    await startRecordingWith({ ...timedEvent, id: 'home', isAllDay: true }, 'timed')
    expect(logAutodocEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Recording calendar attachment',
        context: expect.objectContaining({
          hasSelectionEvent: true,
          hasMatchedEvent: true,
          matchedIsAllDay: true,
          matchesSelection: false
        })
      })
    )
    const everything = JSON.stringify(logAutodocEvent.mock.calls)
    expect(everything).not.toContain('Testing Autodoc')
    // No calendar event id may reach the app log.
    expect(everything).not.toContain('"timed"')
    expect(everything).not.toContain('"home"')
    expect(everything).not.toMatch(/EventId"/)
  })
})

describe.runIf(process.platform !== 'win32')(
  'disk-full handling during Mac post-processing',
  () => {
    const enospc = (): Error =>
      Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })

    beforeEach(() => {
      vi.clearAllMocks()
      spawnBehavior.current = 'success'
      vi.mocked(matchCalendarEvent).mockReturnValue(null)
      vi.mocked(encryptJSON).mockReset()
      delete process.env.AUTODOC_E2E
    })

    async function setupMeeting(
      files: Record<string, string>,
      metadataOverrides: Partial<MeetingMetadata> = {}
    ): Promise<{ baseDir: string; meetingId: string; meetingDir: string }> {
      const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-disk-full-'))
      const meetingId = 'meeting-disk-full'
      const meetingDir = path.join(baseDir, meetingId)
      await fsp.mkdir(meetingDir)
      for (const [name, contents] of Object.entries(files)) {
        await fsp.writeFile(path.join(meetingDir, name), contents)
      }
      vi.mocked(readMetadata).mockImplementation(async (dir) =>
        path.basename(dir) === meetingId
          ? {
              sourceName: 'Entire screen',
              startedAt: Date.now() - 30_000,
              stoppedAt: Date.now() - 1_000,
              durationSeconds: 29,
              isFinalizing: true,
              ...metadataOverrides
            }
          : null
      )
      return { baseDir, meetingId, meetingDir }
    }

    function registerForRecovery(baseDir: string) {
      const enqueue = vi.fn()
      const recording = registerRecordingIpc(
        {
          getState: () => ({ isRecording: false, meetingId: null }),
          completeProcessingHandoff: vi.fn(),
          getRecordingsBaseDir: () => baseDir
        } as any,
        { enqueue } as any,
        {
          ensureFfmpeg: vi.fn().mockResolvedValue(undefined),
          getFfmpegPath: () => '/mock/ffmpeg'
        } as any,
        { isConnected: () => false } as any
      )
      return { recording, enqueue }
    }

    it('removes merged-audio-tmp.webm and screen-muxed.webm when the merge hits a full disk', async () => {
      const { baseDir, meetingId, meetingDir } = await setupMeeting({
        'screen.webm': 'original-screen',
        'mic.webm': 'original-mic',
        'system.webm': 'original-system'
      })
      spawnBehavior.current = 'disk-full'
      try {
        const { recording } = registerForRecovery(baseDir)
        await recording.recoverInterruptedRecordings()

        const names = await fsp.readdir(meetingDir)
        expect(names).not.toContain('merged-audio-tmp.webm')
        expect(names).not.toContain('screen-muxed.webm')
        expect(names).not.toContain('screen-seekable.webm')
        expect(await fsp.readFile(path.join(meetingDir, 'screen.webm'), 'utf8')).toBe(
          'original-screen'
        )
        expect(await fsp.readFile(path.join(meetingDir, 'mic.webm'), 'utf8')).toBe('original-mic')
        expect(await fsp.readFile(path.join(meetingDir, 'system.webm'), 'utf8')).toBe(
          'original-system'
        )
        const muxFailure = logAutodocFailure.mock.calls
          .map(([entry]) => entry)
          .find((entry) => entry.message === 'Failed to mux audio into recorded video')
        expect(muxFailure?.meetingId).toBe(meetingId)
        expect(muxFailure?.error.message).toContain('No space left on device')
        expect(muxFailure?.error.sentryFingerprint).toEqual([
          'ffmpeg-exit',
          'recording-merge',
          '228'
        ])
      } finally {
        await fsp.rm(baseDir, { recursive: true, force: true })
      }
    })

    it('removes screen-muxed.webm and screen-seekable.webm when mux and remux hit a full disk', async () => {
      const { baseDir, meetingDir } = await setupMeeting({
        'screen.webm': 'original-screen',
        'mic.webm': 'original-mic'
      })
      spawnBehavior.current = 'disk-full-mux'
      try {
        const { recording } = registerForRecovery(baseDir)
        await recording.recoverInterruptedRecordings()

        const names = await fsp.readdir(meetingDir)
        expect(names).not.toContain('screen-muxed.webm')
        expect(names).not.toContain('screen-seekable.webm')
        expect(await fsp.readFile(path.join(meetingDir, 'screen.webm'), 'utf8')).toBe(
          'original-screen'
        )
        const remuxFailure = logAutodocFailure.mock.calls
          .map(([entry]) => entry)
          .find((entry) => entry.message === 'Failed to remux recorded video for seeking')
        expect(remuxFailure?.error.sentryFingerprint).toEqual(['ffmpeg-exit', 'remux', '228'])
      } finally {
        await fsp.rm(baseDir, { recursive: true, force: true })
      }
    })

    it('keeps a successful mux in place and leaves no intermediates behind', async () => {
      const { baseDir, meetingDir } = await setupMeeting({
        'screen.webm': 'original-screen',
        'mic.webm': 'original-mic',
        'system.webm': 'original-system'
      })
      try {
        const { recording } = registerForRecovery(baseDir)
        await recording.recoverInterruptedRecordings()

        const names = await fsp.readdir(meetingDir)
        expect(names).not.toContain('merged-audio-tmp.webm')
        expect(names).not.toContain('screen-muxed.webm')
        expect(names).not.toContain('screen-seekable.webm')
        expect(await fsp.readFile(path.join(meetingDir, 'screen.webm'), 'utf8')).toBe(
          'mock-ffmpeg-output'
        )
      } finally {
        await fsp.rm(baseDir, { recursive: true, force: true })
      }
    })

    it('does not treat leftover screen-muxed/seekable files as video segments', async () => {
      const { baseDir, meetingDir } = await setupMeeting({
        'screen.webm': 'original-screen',
        'screen-muxed.webm': 'leftover-muxed',
        'screen-seekable.webm': 'leftover-seekable'
      })
      try {
        const { recording } = registerForRecovery(baseDir)
        await recording.recoverInterruptedRecordings()

        const concatCalls = vi
          .mocked(spawn)
          .mock.calls.filter(([, args]) => (args as string[]).includes('concat'))
        expect(concatCalls).toHaveLength(0)
        expect(await fsp.readFile(path.join(meetingDir, 'screen-muxed.webm'), 'utf8')).toBe(
          'leftover-muxed'
        )
      } finally {
        await fsp.rm(baseDir, { recursive: true, force: true })
      }
    })

    it('still assembles real numbered screen segments and ignores leftovers beside them', async () => {
      const { baseDir, meetingDir } = await setupMeeting({
        'screen-0000.webm': 'segment-a',
        'screen-0001.webm': 'segment-b',
        'screen-muxed.webm': 'leftover-muxed'
      })
      try {
        const { recording } = registerForRecovery(baseDir)
        await recording.recoverInterruptedRecordings()

        const names = await fsp.readdir(meetingDir)
        expect(names).not.toContain('screen-0000.webm')
        expect(names).not.toContain('screen-0001.webm')
        expect(names).toContain('screen.webm')
        expect(await fsp.readFile(path.join(meetingDir, 'screen-muxed.webm'), 'utf8')).toBe(
          'leftover-muxed'
        )
        const concatCalls = vi
          .mocked(spawn)
          .mock.calls.filter(([, args]) => (args as string[]).includes('concat'))
        expect(concatCalls.length).toBeGreaterThan(0)
      } finally {
        await fsp.rm(baseDir, { recursive: true, force: true })
      }
    })

    it('skips a meeting for 30 minutes after a disk-full failure, then retries', async () => {
      const { baseDir } = await setupMeeting({ 'mic-0000.webm': 'audio' })
      // Persisting isFinalizing:false fails on a full disk, so the meeting stays "finalizing".
      vi.mocked(encryptJSON).mockImplementation(async (data) => {
        if ((data as MeetingMetadata).isFinalizing === false) throw enospc()
      })
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const { recording, enqueue } = registerForRecovery(baseDir)

        await recording.recoverInterruptedRecordings()
        expect(enqueue).toHaveBeenCalledTimes(1)

        vi.setSystemTime(Date.now() + 29 * 60_000)
        await recording.recoverInterruptedRecordings()
        await recording.recoverInterruptedRecordings()
        expect(enqueue).toHaveBeenCalledTimes(1)

        vi.setSystemTime(Date.now() + 2 * 60_000)
        await recording.recoverInterruptedRecordings()
        expect(enqueue).toHaveBeenCalledTimes(2)

        // The retry failed the same way, so the meeting is held for another 30 minutes.
        await recording.recoverInterruptedRecordings()
        expect(enqueue).toHaveBeenCalledTimes(2)
      } finally {
        vi.useRealTimers()
        await fsp.rm(baseDir, { recursive: true, force: true })
      }
    })

    it('lets a manual retry clear the disk-full hold immediately', async () => {
      const { baseDir, meetingId } = await setupMeeting({ 'mic-0000.webm': 'audio' })
      vi.mocked(encryptJSON).mockImplementation(async (data) => {
        if ((data as MeetingMetadata).isFinalizing === false) throw enospc()
      })
      try {
        const { recording, enqueue } = registerForRecovery(baseDir)

        await recording.recoverInterruptedRecordings()
        await recording.recoverInterruptedRecordings()
        expect(enqueue).toHaveBeenCalledTimes(1)

        recording.clearDiskFullHold(meetingId)
        await recording.recoverInterruptedRecordings()
        expect(enqueue).toHaveBeenCalledTimes(2)
      } finally {
        await fsp.rm(baseDir, { recursive: true, force: true })
      }
    })

    it('holds a meeting whose ffmpeg step fails with a full disk even when metadata still saves', async () => {
      const { baseDir, meetingId } = await setupMeeting({
        'screen.webm': 'original-screen',
        'mic.webm': 'original-mic'
      })
      vi.mocked(encryptJSON).mockResolvedValue(undefined as never)
      spawnBehavior.current = 'disk-full'
      try {
        const { recording, enqueue } = registerForRecovery(baseDir)
        await recording.recoverInterruptedRecordings()
        await recording.recoverInterruptedRecordings()
        expect(enqueue).toHaveBeenCalledTimes(1)

        recording.clearDiskFullHold(meetingId)
        await recording.recoverInterruptedRecordings()
        expect(enqueue).toHaveBeenCalledTimes(2)
      } finally {
        await fsp.rm(baseDir, { recursive: true, force: true })
      }
    })

    it('keeps retrying every pass for failures that are not disk-full', async () => {
      const { baseDir } = await setupMeeting({ 'mic-0000.webm': 'audio' })
      vi.mocked(encryptJSON).mockImplementation(async (data) => {
        if ((data as MeetingMetadata).isFinalizing === false) throw new Error('EPERM: busy')
      })
      try {
        const { recording, enqueue } = registerForRecovery(baseDir)
        await recording.recoverInterruptedRecordings()
        await recording.recoverInterruptedRecordings()
        await recording.recoverInterruptedRecordings()
        expect(enqueue).toHaveBeenCalledTimes(3)
      } finally {
        await fsp.rm(baseDir, { recursive: true, force: true })
      }
    })

    describe('when the video replace fails after screen.webm was unlinked', () => {
      // Mirrors replaceFileWithRetry failing at its rename step: the destination is already gone.
      function failReplaceAfterUnlink(): void {
        vi.mocked(replaceFileWithRetry).mockImplementationOnce(async (_from, to) => {
          await fsp.unlink(to)
          throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), {
            code: 'EBUSY'
          })
        })
      }

      beforeEach(() => {
        vi.mocked(renameWithRetry).mockClear()
        vi.mocked(replaceFileWithRetry).mockClear()
      })

      it('restores screen.webm from screen-muxed.webm', async () => {
        const { baseDir, meetingDir } = await setupMeeting({
          'screen.webm': 'original-screen',
          'mic.webm': 'original-mic'
        })
        failReplaceAfterUnlink()
        try {
          const { recording } = registerForRecovery(baseDir)
          await recording.recoverInterruptedRecordings()

          const names = await fsp.readdir(meetingDir)
          expect(names).toContain('screen.webm')
          expect(names).not.toContain('screen-muxed.webm')
          expect(renameWithRetry).toHaveBeenCalledWith(
            path.join(meetingDir, 'screen-muxed.webm'),
            path.join(meetingDir, 'screen.webm')
          )
          expect(logAutodocEvent).toHaveBeenCalledWith(
            expect.objectContaining({ message: 'restored screen.webm from interrupted replace' })
          )
        } finally {
          await fsp.rm(baseDir, { recursive: true, force: true })
        }
      })

      it('keeps screen-muxed.webm when it cannot be restored either', async () => {
        const { baseDir, meetingDir } = await setupMeeting({
          'screen.webm': 'original-screen',
          'mic.webm': 'original-mic'
        })
        failReplaceAfterUnlink()
        vi.mocked(renameWithRetry).mockRejectedValueOnce(
          Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' })
        )
        try {
          const { recording } = registerForRecovery(baseDir)
          await recording.recoverInterruptedRecordings()

          const names = await fsp.readdir(meetingDir)
          expect(names).toContain('screen-muxed.webm')
          expect(await fsp.readFile(path.join(meetingDir, 'screen-muxed.webm'), 'utf8')).toBe(
            'mock-ffmpeg-output'
          )
          expect(logAutodocFailure).toHaveBeenCalledWith(
            expect.objectContaining({
              message:
                'Could not restore screen.webm after a failed replace; keeping the intermediate'
            })
          )
        } finally {
          await fsp.rm(baseDir, { recursive: true, force: true })
        }
      })

      it('restores screen.webm from screen-seekable.webm after a failed remux replace', async () => {
        const { baseDir, meetingDir } = await setupMeeting({ 'screen.webm': 'original-screen' })
        failReplaceAfterUnlink()
        try {
          const { recording } = registerForRecovery(baseDir)
          await recording.recoverInterruptedRecordings()

          const names = await fsp.readdir(meetingDir)
          expect(names).toContain('screen.webm')
          expect(names).not.toContain('screen-seekable.webm')
          expect(renameWithRetry).toHaveBeenCalledWith(
            path.join(meetingDir, 'screen-seekable.webm'),
            path.join(meetingDir, 'screen.webm')
          )
        } finally {
          await fsp.rm(baseDir, { recursive: true, force: true })
        }
      })

      it('keeps screen-seekable.webm when it cannot be restored either', async () => {
        const { baseDir, meetingDir } = await setupMeeting({ 'screen.webm': 'original-screen' })
        failReplaceAfterUnlink()
        vi.mocked(renameWithRetry).mockRejectedValueOnce(
          Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' })
        )
        try {
          const { recording } = registerForRecovery(baseDir)
          await recording.recoverInterruptedRecordings()

          const names = await fsp.readdir(meetingDir)
          expect(names).not.toContain('screen.webm')
          expect(names).toContain('screen-seekable.webm')
        } finally {
          await fsp.rm(baseDir, { recursive: true, force: true })
        }
      })
    })
  }
)

describe('recording start failure diagnostics', () => {
  it('logs whether a selection event exists, never its id', async () => {
    vi.clearAllMocks()
    registerRecordingIpc(
      {
        getState: vi.fn(() => ({ isRecording: false })),
        startRecording: vi.fn().mockRejectedValue(new Error('capture exploded')),
        completeProcessingHandoff: vi.fn(),
        stopRecording: vi.fn()
      } as any,
      {} as any,
      {} as any,
      {
        isConnected: vi.fn(() => true),
        getRecentEventsStamp: vi.fn(() => '0'),
        fetchAllRecentEvents: vi.fn().mockResolvedValue([]),
        fetchAllRecentEventsWithStatus: vi.fn().mockResolvedValue({ events: [], complete: true })
      } as any
    )
    const start = handle.mock.calls.findLast(([channel]) => channel === 'recording:start')?.[1]
    await expect(
      start({}, 'window:1', 'Jamal - Slack', {
        meetingSourceId: 'window:1',
        meetingSourceName: 'Jamal - Slack',
        providerId: 'slack',
        recordingIntent: 'meeting',
        selectionEventId: 'secret-event-id'
      })
    ).rejects.toThrow('capture exploded')
    const call = logAutodocFailure.mock.calls.find(
      ([entry]) => entry.message === 'Failed to start recording'
    )
    expect(call).toBeDefined()
    expect(call![0].context.trackingContext).toMatchObject({ hasSelectionEvent: true })
    expect(call![0].context.trackingContext).not.toHaveProperty('selectionEventId')
    expect(JSON.stringify(call![0].context)).not.toContain('secret-event-id')
  })
})

describe('recording calendar event choice', () => {
  const startedAt = new Date(2026, 5, 15, 10, 55).getTime()
  const syntheticEvent = (id: string, title: string): CalendarEvent =>
    ({
      id,
      externalId: id,
      accountId: 'a',
      provider: 'google',
      recurringEventId: null,
      title,
      startTime: startedAt + 5 * 60_000,
      endTime: startedAt + 65 * 60_000,
      isAllDay: false,
      attendees: [],
      meetingUrl: null,
      autoRecord: 'off',
      syncedAt: startedAt
    }) as CalendarEvent

  const handler = (channel: string) =>
    handle.mock.calls.findLast(([registeredChannel]) => registeredChannel === channel)?.[1] as (
      ...args: unknown[]
    ) => Promise<unknown>

  const trackingContext = (extra: Record<string, unknown>) => ({
    meetingSourceId: 'window:1',
    meetingSourceName: 'Zoom Meeting',
    providerId: 'zoom',
    recordingIntent: 'meeting',
    ...extra
  })

  let userDataDir: string

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.mocked(readMetadata).mockResolvedValue(null)
    vi.mocked(matchCalendarEvent).mockReturnValue(null)
    userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-calendar-choice-'))
    appGetPath.mockImplementation(() => userDataDir)
  })

  afterEach(async () => {
    await fsp.rm(userDataDir, { recursive: true, force: true })
  })

  async function startWith(
    context: Record<string, unknown> | null,
    cachedEvents: CalendarEvent[] = []
  ) {
    const { RecordingService } = await import('../../services/recording')
    const recordingService = new RecordingService()
    const registered = registerRecordingIpc(
      recordingService,
      { getStatus: vi.fn(), enqueue: vi.fn() } as any,
      {
        ensureReady: vi.fn(),
        ensureFfmpeg: vi.fn(),
        getFfmpegPath: vi.fn(() => '/mock/ffmpeg'),
        getWhisperPath: vi.fn(() => '/mock/whisper'),
        getModelPath: vi.fn(() => '/mock/model')
      } as any,
      {
        isConnected: vi.fn(() => false),
        getRecentEventsStamp: vi.fn(() => '0'),
        fetchAllRecentEvents: vi.fn()
      } as any,
      undefined,
      () => cachedEvents
    )
    const paths = (await handler('recording:start')(null, 'window:1', 'Zoom Meeting', context)) as {
      meetingId: string
      dir: string
    }
    const startPersist = vi
      .mocked(encryptJSON)
      .mock.calls.find(([, file]) => file === path.join(paths.dir, 'metadata.json'))?.[0] as
      | MeetingMetadata
      | undefined
    return { ...registered, recordingService, paths, startPersist }
  }

  it('saves the chosen event and its title, resolved in main, when the recording starts', async () => {
    const { startPersist } = await startWith(
      trackingContext({
        selectionEventId: 'evt-11',
        calendarLink: 'event',
        // A renderer-supplied title is never trusted.
        calendarTitle: 'Renderer says this'
      }),
      [syntheticEvent('evt-10', 'Ten'), syntheticEvent('evt-11', 'Eleven')]
    )
    expect(startPersist).toMatchObject({ calendarEventId: 'evt-11', calendarTitle: 'Eleven' })
  })

  it('saves an explicit null when no meeting was chosen, and nothing when the link is unknown', async () => {
    const none = await startWith(
      trackingContext({ selectionEventId: 'evt-11', calendarLink: 'none' }),
      [syntheticEvent('evt-11', 'Eleven')]
    )
    expect(none.startPersist).toBeDefined()
    expect(none.startPersist).toHaveProperty('calendarEventId', null)
    expect(none.startPersist).not.toHaveProperty('calendarTitle')

    vi.mocked(encryptJSON).mockClear()
    const unknown = await startWith(trackingContext({ selectionEventId: null }))
    expect(unknown.startPersist).toBeDefined()
    expect(unknown.startPersist).not.toHaveProperty('calendarEventId')
  })

  it('does not trust an event id main does not know: no id is saved, so the start-time match applies', async () => {
    const { startPersist, recordingService, stopActiveRecording } = await startWith(
      trackingContext({
        selectionEventId: 'evt-forged',
        calendarLink: 'event',
        calendarTitle: 'Renderer says this'
      }),
      [syntheticEvent('evt-11', 'Eleven')]
    )
    expect(startPersist).toBeDefined()
    expect(startPersist).not.toHaveProperty('calendarEventId')
    expect(startPersist).not.toHaveProperty('calendarTitle')
    expect(recordingService.getState()).toMatchObject({ calendarLink: 'unknown' })
    expect(recordingService.getState().calendarEventId).toBeUndefined()

    vi.mocked(encryptJSON).mockClear()
    stopActiveRecording()
    await vi.waitFor(() => expect(encryptJSON).toHaveBeenCalled())
    for (const [metadata] of vi.mocked(encryptJSON).mock.calls) {
      expect(metadata).not.toHaveProperty('calendarEventId')
    }
  })

  it('does not pass the saved id to the start diagnostics match', async () => {
    await startWith(trackingContext({ selectionEventId: 'evt-11', calendarLink: 'event' }), [
      syntheticEvent('evt-11', 'Eleven')
    ])
    await vi.waitFor(() => expect(matchCalendarEvent).toHaveBeenCalled())
    for (const call of vi.mocked(matchCalendarEvent).mock.calls) expect(call).toHaveLength(2)
  })

  it('writes the chosen event into the stop metadata', async () => {
    const { stopActiveRecording, paths } = await startWith(
      trackingContext({ selectionEventId: 'evt-11', calendarLink: 'event' }),
      [syntheticEvent('evt-11', 'Eleven')]
    )
    vi.mocked(encryptJSON).mockClear()
    stopActiveRecording()
    await vi.waitFor(() =>
      expect(encryptJSON).toHaveBeenCalledWith(
        expect.objectContaining({ calendarEventId: 'evt-11', calendarTitle: 'Eleven' }),
        path.join(paths.dir, 'metadata.json')
      )
    )
  })

  it('writes an explicit null into the stop metadata', async () => {
    const { stopActiveRecording, paths } = await startWith(
      trackingContext({ calendarLink: 'none' })
    )
    vi.mocked(encryptJSON).mockClear()
    stopActiveRecording()
    await vi.waitFor(() =>
      expect(encryptJSON).toHaveBeenCalledWith(
        expect.objectContaining({ calendarEventId: null }),
        path.join(paths.dir, 'metadata.json')
      )
    )
  })

  it('keeps the saved event when the title is renamed, including an explicit none', async () => {
    for (const calendarEventId of ['evt-11', null, undefined]) {
      let persisted: MeetingMetadata | null = {
        sourceName: 'Zoom',
        startedAt: 1,
        stoppedAt: 2,
        durationSeconds: 1,
        ...(calendarEventId === undefined ? {} : { calendarEventId }),
        ...(calendarEventId ? { calendarTitle: 'Eleven' } : {})
      }
      vi.mocked(readMetadata).mockImplementation(async () => persisted)
      vi.mocked(encryptJSON).mockImplementation(async (metadata) => {
        persisted = metadata as MeetingMetadata
      })
      const { RecordingService } = await import('../../services/recording')
      registerRecordingIpc(
        new RecordingService(),
        { getStatus: vi.fn(), enqueue: vi.fn() } as any,
        {} as any,
        { isConnected: vi.fn(() => false) } as any
      )
      await handler('recording:update-title')(null, 'meeting-1', 'Renamed')
      expect(persisted).toMatchObject({ customTitle: 'Renamed' })
      expect((persisted as MeetingMetadata | null)?.calendarEventId).toBe(calendarEventId)
      if (calendarEventId) expect(persisted).toMatchObject({ calendarTitle: 'Eleven' })
    }
    vi.mocked(encryptJSON).mockResolvedValue(undefined as never)
  })

  it('keeps the saved event through crash recovery', async () => {
    const meetingDir = path.join(userDataDir, 'recordings', 'crashed')
    await fsp.mkdir(meetingDir, { recursive: true })
    await fsp.writeFile(path.join(meetingDir, 'mic-00000.webm'), 'saved audio')
    vi.mocked(readMetadata).mockResolvedValue({
      sourceName: 'Zoom',
      startedAt: Date.now() - 10_000,
      stoppedAt: Date.now() - 10_000,
      durationSeconds: 0,
      isFinalizing: true,
      calendarEventId: 'evt-11',
      calendarTitle: 'Eleven'
    })
    const enqueue = vi.fn()
    const recording = registerRecordingIpc(
      {
        getState: () => ({ isRecording: false }),
        completeProcessingHandoff: vi.fn(),
        getRecordingsBaseDir: () => path.join(userDataDir, 'recordings')
      } as any,
      { enqueue } as any,
      {
        ensureFfmpeg: vi.fn().mockResolvedValue(undefined),
        getFfmpegPath: () => '/mock/ffmpeg'
      } as any,
      { isConnected: () => false } as any
    )
    await recording.recoverInterruptedRecordings()
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledWith('crashed'))
    expect(encryptJSON).toHaveBeenCalledWith(
      expect.objectContaining({ calendarEventId: 'evt-11', calendarTitle: 'Eleven' }),
      path.join(meetingDir, 'metadata.json')
    )
  })

  describe('lookups', () => {
    // recording-ipc reads the platform once at import, so load it fresh for the platform under test.
    async function getDetailOn(platform: NodeJS.Platform, metadata: Record<string, unknown>) {
      const originalPlatform = process.platform
      Object.defineProperty(process, 'platform', { configurable: true, value: platform })
      try {
        vi.resetModules()
        const { registerRecordingIpc: registerFresh } = await import('../recording-ipc')
        const { readMetadata: freshRead, matchCalendarEvent: freshMatcher } =
          await import('../../services/calendar-matcher')
        vi.mocked(freshRead).mockResolvedValue({
          sourceName: 'Zoom',
          startedAt,
          stoppedAt: startedAt + 1000,
          durationSeconds: 1,
          ...metadata
        })
        vi.mocked(freshMatcher).mockReturnValue(null)
        const calendarManager = {
          isConnected: vi.fn(() => true),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue([syntheticEvent('evt-11', 'Eleven')]),
          fetchAllRecentEventsWithStatus: vi
            .fn()
            .mockResolvedValue({ events: [syntheticEvent('evt-11', 'Eleven')], complete: true })
        }
        const { RecordingService } = await import('../../services/recording')
        registerFresh(
          new RecordingService(),
          { getStatus: vi.fn(), enqueue: vi.fn() } as any,
          {} as any,
          calendarManager as any
        )
        const detail = (await handler('recording:get-detail')(null, 'meeting-1')) as {
          sourceName: string | null
        }
        return { detail, freshMatcher }
      } finally {
        Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
      }
    }

    it.each([
      ['a saved id', 'evt-11'],
      ['an explicit none', null],
      ['a recording from before the choice was saved', undefined]
    ])('passes %s to the matcher from the detail on macOS', async (_name, calendarEventId) => {
      const { freshMatcher } = await getDetailOn(
        'darwin',
        calendarEventId === undefined ? {} : { calendarEventId }
      )
      const call = vi.mocked(freshMatcher).mock.calls.at(-1)
      expect(call?.[1]).toBe(startedAt)
      expect(call?.[2]).toBe(calendarEventId)
    })

    // Windows never matches in the detail view; it shows the title saved with the recording.
    it.each([
      [
        'a saved choice shows its saved title',
        { calendarEventId: 'evt-11', calendarTitle: 'Eleven' },
        'Eleven'
      ],
      [
        'an explicit none shows no meeting',
        { calendarEventId: null, calendarTitle: 'Eleven' },
        'Zoom'
      ]
    ])('on Windows, %s without matching', async (_name, metadata, expected) => {
      const { detail, freshMatcher } = await getDetailOn('win32', metadata)
      expect(freshMatcher).not.toHaveBeenCalled()
      expect(detail.sourceName).toBe(expected)
    })
  })

  describe('Windows title refresh', () => {
    // Stopping on Windows saves the stop metadata and then schedules the title refresh.
    async function stopOnWindows(
      stopResult: Record<string, unknown>,
      matched: CalendarEvent | null
    ) {
      const originalPlatform = process.platform
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      try {
        vi.resetModules()
        const { registerRecordingIpc: registerWindows } = await import('../recording-ipc')
        const { readMetadata: freshRead, matchCalendarEvent: freshMatcher } =
          await import('../../services/calendar-matcher')
        const { encryptJSON: freshEncrypt } = await import('../../services/crypto')
        vi.mocked(freshRead).mockResolvedValue(null)
        vi.mocked(freshMatcher).mockReturnValue(matched)
        const calendarManager = {
          isConnected: vi.fn(() => true),
          getRecentEventsStamp: vi.fn(() => '0'),
          fetchAllRecentEvents: vi.fn().mockResolvedValue(matched ? [matched] : []),
          fetchAllRecentEventsWithStatus: vi
            .fn()
            .mockResolvedValue({ events: matched ? [matched] : [], complete: true })
        }
        const recordingsDir = path.join(userDataDir, 'recordings')
        await fsp.mkdir(path.join(recordingsDir, 'meeting-1'), { recursive: true })
        const { stopActiveRecording } = registerWindows(
          {
            getState: vi.fn(() => ({ isRecording: false })),
            getRecordingsBaseDir: vi.fn(() => recordingsDir),
            completeProcessingHandoff: vi.fn(),
            stopRecording: vi.fn(() => ({
              meetingId: 'meeting-1',
              startedAt,
              sourceId: 'window:1',
              sourceName: 'Zoom',
              meetingLanguage: 'en',
              recordingIntent: 'general',
              calendarLink: 'unknown',
              eventChoice: null,
              calendarTitle: null,
              ...stopResult
            }))
          } as any,
          { getStatus: vi.fn(), enqueue: vi.fn() } as any,
          {} as any,
          calendarManager as any
        )
        stopActiveRecording()
        // Let the saved metadata and the background refresh settle.
        await new Promise((resolve) => setTimeout(resolve, 50))
        return { calendarManager, freshMatcher, freshEncrypt }
      } finally {
        Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
      }
    }

    it('skips the refresh for a recording saved with no event', async () => {
      const { calendarManager, freshMatcher } = await stopOnWindows(
        { calendarEventId: null },
        syntheticEvent('evt-11', 'Eleven')
      )
      expect(calendarManager.fetchAllRecentEvents).not.toHaveBeenCalled()
      expect(freshMatcher).not.toHaveBeenCalled()
    })

    it('skips the refresh for a saved id that already has its title', async () => {
      const { calendarManager, freshMatcher } = await stopOnWindows(
        { calendarEventId: 'evt-11', calendarTitle: 'Eleven' },
        syntheticEvent('evt-11', 'Eleven')
      )
      expect(calendarManager.fetchAllRecentEvents).not.toHaveBeenCalled()
      expect(freshMatcher).not.toHaveBeenCalled()
    })

    it('looks a saved id without a title up by id only and saves its title', async () => {
      const { freshMatcher, freshEncrypt } = await stopOnWindows(
        { calendarEventId: 'evt-11' },
        syntheticEvent('evt-11', 'Eleven')
      )
      expect(freshMatcher).toHaveBeenCalledWith(expect.any(Array), startedAt, 'evt-11')
      expect(freshEncrypt).toHaveBeenCalledWith(
        expect.objectContaining({ calendarEventId: 'evt-11', calendarTitle: 'Eleven' }),
        expect.stringContaining('metadata.json')
      )
    })

    it('still matches by start time for a recording from before the choice was saved', async () => {
      const { freshMatcher } = await stopOnWindows({}, syntheticEvent('evt-11', 'Eleven'))
      expect(freshMatcher).toHaveBeenCalledWith(expect.any(Array), startedAt, undefined)
    })
  })
})

describe.runIf(process.platform !== 'win32')('recording calendar lookup cache', () => {
  const startedAt = new Date(2026, 5, 15, 10, 55).getTime()
  const handler = (channel: string) =>
    handle.mock.calls.findLast(([registeredChannel]) => registeredChannel === channel)?.[1] as (
      ...args: unknown[]
    ) => Promise<unknown>
  let recordingsDir: string
  let stamp: string

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    stamp = '0:0'
    recordingsDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'autodoc-recording-lookup-'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    await fsp.rm(recordingsDir, { recursive: true, force: true })
  })

  const complete = (events: CalendarEvent[]) => ({ events, complete: true })

  function register(fetchAllRecentEventsWithStatus: ReturnType<typeof vi.fn>) {
    registerRecordingIpc(
      {
        completeProcessingHandoff: vi.fn(),
        stopRecording: vi.fn(),
        getState: vi.fn(() => ({ isRecording: false })),
        getRecordingsBaseDir: vi.fn(() => recordingsDir),
        startRecording: vi.fn()
      } as any,
      { getStatus: vi.fn(), enqueue: vi.fn() } as any,
      {} as any,
      {
        isConnected: vi.fn(() => true),
        getRecentEventsStamp: vi.fn(() => stamp),
        fetchAllRecentEventsWithStatus
      } as any
    )
  }

  it('reads the calendar once for repeated recording:list calls', async () => {
    const fetch = vi.fn().mockResolvedValue(complete([]))
    register(fetch)

    for (let i = 0; i < 5; i++) await handler('recording:list')()
    vi.setSystemTime(Date.now() + 4 * 60_000)
    await handler('recording:list')()

    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reads again after five minutes', async () => {
    const fetch = vi.fn().mockResolvedValue(complete([]))
    register(fetch)

    await handler('recording:list')()
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1000)
    await handler('recording:list')()

    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a sync published new events', '0:1'],
    ['the calendar choice changed', '1:0'],
    ['an account was connected or disconnected', '2:0']
  ])('reads again after %s', async (_name, nextStamp) => {
    const fetch = vi.fn().mockResolvedValue(complete([]))
    register(fetch)

    await handler('recording:list')()
    await handler('recording:list')()
    expect(fetch).toHaveBeenCalledTimes(1)
    stamp = nextStamp
    await handler('recording:list')()
    await handler('recording:list')()

    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('does not keep a failed read', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([])
    register(fetch)

    await handler('recording:list')()
    await handler('recording:list')()
    await handler('recording:list')()

    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('shares one read between callers that overlap', async () => {
    const pending = Promise.withResolvers<{ events: CalendarEvent[]; complete: boolean }>()
    const fetch = vi.fn(() => pending.promise)
    register(fetch)

    const calls = [handler('recording:list')(), handler('recording:list')()]
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    pending.resolve(complete([]))
    await Promise.all(calls)

    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('serves recording:get-detail from the same copy', async () => {
    const fetch = vi.fn().mockResolvedValue(complete([]))
    vi.mocked(readMetadata).mockResolvedValue({
      sourceName: 'Zoom',
      startedAt,
      stoppedAt: startedAt + 1000,
      durationSeconds: 1
    })
    register(fetch)

    await handler('recording:list')()
    await handler('recording:get-detail')(null, 'meeting-1')
    await handler('recording:get-detail')(null, 'meeting-1')

    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reuses a read that skipped something for only 30 seconds', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ events: [], complete: false })
      .mockResolvedValue(complete([]))
    register(fetch)

    await handler('recording:list')()
    vi.setSystemTime(Date.now() + 29_000)
    await handler('recording:list')()
    expect(fetch).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 2_000)
    await handler('recording:list')()
    expect(fetch).toHaveBeenCalledTimes(2)

    // The complete read that replaced it is then kept for the full five minutes.
    vi.setSystemTime(Date.now() + 4 * 60_000)
    await handler('recording:list')()
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
