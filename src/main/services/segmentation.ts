import { BrowserWindow } from 'electron'
import { access, lstat, readFile, writeFile, unlink, stat } from 'fs/promises'
import { join } from 'path'
import { freemem, totalmem } from 'os'
import { LOW_SPEC_MAC_OLLAMA_MODEL } from '../../shared/constants'
import type {
  MeetingSegments,
  Transcript,
  SegmentationActivity,
  SegmentationActivityPayload,
  SegmentationStatus,
  SegmentationStatusPayload
} from '../../shared/types'
import type { LLMProvider } from './llm'
import {
  formatNotesWriterTranscript,
  getDevNotesModelOverride,
  isDevNotesSkipScanRewritesEnabled,
  shouldSkipWindowsTightScanRewrites
} from './llm'
import { encryptJSON, decryptJSON, isEncrypted } from './crypto'
import { logAutodocEvent, logAutodocFailure } from './autodoc-log'
import { isMeetingDirMissing } from './meeting-dir'
import { isShuttingDown } from './shutdown-state'
import { isOllamaStartCancelledError } from './ollama-start-cancelled'
import { readMetadata } from './calendar-matcher'
import {
  activeMeetingLanguage,
  appendMeetingLanguageDirective,
  runWithMeetingLanguage
} from './notes-language'
import { logQaGateStopToNotes } from './qa-gate-log'
import { captureMessage } from './sentry-reporter'
import { classifyError } from './error-classification'
import { memoryFailureFromError, type MemoryFailure } from '../../shared/memory-failure'
import { notesFailureKindFromCode, notesUserCopy } from '../../shared/notes-user-copy'
import {
  hasUsableTranscriptContent,
  shouldTreatEmptySegmentationAsFailure
} from './transcript-guardrails'
import type { LocalProcessingCoordinator } from './local-processing-coordinator'
import {
  detectMacHardwareSnapshot,
  isMemoryHealthyForConcurrentProcessing,
  type MacProcessingProfile
} from './mac-processing-profile'
import { enqueueMeetingNotesWrite } from './meeting-notes-write-queue'
import { NotesRepository } from './notes-repository'
import { removeExactDuplicateSegments } from './notes-exact-duplicates'
import { selectKeyTakeaways } from './notes-takeaway-selection'
import {
  isClaimVerificationSkipped,
  verifyOverviewClaims,
  type ClaimCompleteFn
} from './notes-claim-verification'
import {
  computeLegacyNotesRevision,
  computeNotesAttributionRevision,
  computeTranscriptRevision
} from './notes-revision'
import {
  runNotesScanPipeline,
  scanLayerProgress,
  type NotesRewritePolicy,
  type RunNotesScanOptions
} from './notes-scan-pipeline'
import type { OllamaAccelerator } from './ollama-accelerator'
import { getSystemMemorySnapshot } from './windows-transcription-runtime'
import { meetingSegmentsFromDisk, withoutNextStepCandidates } from './writer-catalog'
import {
  isMemoryHealthyForConcurrentDualSource,
  type WindowsProcessingProfile
} from './windows-processing-profile'
import { isWindowsTopicWriterEnabled } from './windows-notes-experiment'
import { useAskAiGenerationPriority } from './ask-ai-policy'
import {
  isMissingOllamaModelError,
  isOllamaConnectionError,
  notesModelSetupError
} from './notes-model-errors'

type EnqueueSource = 'direct' | 'recovery-scan'
type PersistedSegmentationStatus = Extract<SegmentationStatus, 'failed' | 'no-notes' | 'complete'>
interface OllamaReadiness {
  waitUntilReady(): Promise<void>
  isReadyForGeneration?(model?: string): Promise<boolean>
  isServerRunning?(): Promise<boolean>
  prepareModelForGeneration?(preferredModel?: string): Promise<string>
  beginNotesGeneration?(): void
  endNotesGeneration?(): Promise<void>
  recoverUnhealthyRuntime?(): Promise<void>
  reapLeftoverRunners?(reason?: string, meetingId?: string): void
  recycleBloatedRunners?(reason?: string, meetingId?: string): void | Promise<boolean>
  getNotesAccelerator?(): OllamaAccelerator
}

/**
 * At ~5 tok/s a rejected restyle/compress costs minutes of compute that gets
 * thrown away, and the retry doubles it. On slow inference we allow one
 * attempt and stop rewriting entirely after two consecutive rejections.
 */
const CPU_CONSTRAINED_REWRITE_POLICY: NotesRewritePolicy = {
  maxAttemptsPerSection: 1,
  bailAfterConsecutiveRejects: 2
}

const SKIP_SCAN_REWRITE_POLICY: NotesRewritePolicy = {
  maxAttemptsPerSection: 1,
  bailAfterConsecutiveRejects: 0,
  skipRewrites: true
}

const WINDOWS_TIGHT_SCAN_POLICY: NotesRewritePolicy = {
  maxAttemptsPerSection: 1,
  bailAfterConsecutiveRejects: 0,
  skipRewrites: true,
  skipStructureLlm: true
}

/**
 * The model-free, exact-coverage presenter is on by default on both desktop
 * platforms; each keeps its own kill switch so QA can roll one platform back
 * without touching the other.
 */
export function shouldUseLosslessPresentation(
  platform: NodeJS.Platform = process.platform,
  flags: {
    disableMac?: string
    disableWindows?: string
  } = {
    disableMac: process.env.AUTODOC_DISABLE_MAC_LOSSLESS_NOTES,
    disableWindows: process.env.AUTODOC_DISABLE_WINDOWS_LOSSLESS_NOTES
  }
): boolean {
  if (platform === 'darwin') return flags.disableMac !== '1'
  if (platform === 'win32') return flags.disableWindows !== '1'
  return false
}

/**
 * Below this decode speed the scan's optional rewrite passes cost more time
 * than they are worth. Measured writer speed is the ground truth (a configured
 * GPU can still end up CPU-bound when the model does not fit its VRAM).
 */
const CONSTRAINED_REWRITE_MAX_TOK_PER_SEC = 12

function parseDevNotesScanPolicy(raw: string | undefined): 'cpu-constrained' | 'default' | null {
  const value = raw?.trim()
  if (value === 'cpu-constrained' || value === 'default') return value
  return null
}

const NO_USABLE_TRANSCRIPT_ERROR = 'Transcript has no usable speech'
const NO_NOTES_DETECTED_CODE = 'no_notes_detected'
const LEGACY_EMPTY_SEGMENTATION_ERROR =
  'LLM returned empty segments for non-trivial transcript — likely context overflow or model issue'
const OLLAMA_UNAVAILABLE_ERROR =
  'Ollama unavailable for notes generation — model runtime never became ready'
const OLLAMA_GENERATION_DEFER_MAX = 5
const OLLAMA_GENERATION_DEFER_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000]

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  )
}

interface SegmentationDirSnapshot extends Record<string, unknown> {
  source: EnqueueSource | 'unknown'
  files: {
    transcriptExists: boolean
    transcriptEncrypted: boolean
    segmentsExists: boolean
    errorExists: boolean
  }
  retryCount: number
}

interface PersistedSegmentationError {
  error: string
  retries: number
  status?: PersistedSegmentationStatus
  errorCode?: string
  userReason?: string
  notesLayout?: 'v1' | 'v2'
  groupingFallback?: boolean
}

export class SegmentationService {
  private queue: string[] = []
  private activeJobId: string | null = null
  private activeJobSource: EnqueueSource | null = null
  private activeStatus: SegmentationStatus | null = null
  private activeProgress: number | undefined = undefined
  private activeActivity: SegmentationActivity | null = null
  private processing = false
  private enqueueSource = new Map<string, EnqueueSource>()
  private onCompleteCallback: ((meetingId: string) => void) | null = null
  private baselineLlmModel: string | null = null
  private lastAppliedMacModel: string | null = null
  private ollamaGenerationDeferCounts = new Map<string, number>()

  constructor(
    private llmProvider: LLMProvider,
    private ollamaManager: OllamaReadiness,
    private recordingsBaseDir: string,
    private localProcessingCoordinator: LocalProcessingCoordinator | null = null,
    private getMacProcessingProfile: (() => MacProcessingProfile | null) | null = null,
    private getEffectiveMacProcessingProfile:
      | (() => Promise<MacProcessingProfile | null>)
      | null = null,
    private getWindowsProcessingProfile: (() => WindowsProcessingProfile | null) | null = null,
    private getEffectiveWindowsProcessingProfile:
      | (() => Promise<WindowsProcessingProfile | null>)
      | null = null
  ) {}

  private interactiveHolds = 0
  private interactiveResumeJobs = new Set<string>()
  /** Meetings asked for again while their notes ran (e.g. a new transcript); they run once more. */
  private rerunJobs = new Set<string>()
  private processingSettled: Promise<void> | null = null
  private resolveProcessingSettled: (() => void) | null = null

  isHeldForInteractiveAnswer(): boolean {
    return this.interactiveHolds > 0
  }

  /** Suspend the current notes attempt using the existing safe preemption path.
   * The meeting stays queued and source files are unchanged. Only an in-flight
   * notes attempt is retried; recording/transcription never enters this lease. */
  async holdForInteractiveAnswer(signal?: AbortSignal): Promise<() => void> {
    this.interactiveHolds++
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      this.interactiveHolds = Math.max(0, this.interactiveHolds - 1)
      if (this.interactiveHolds === 0) {
        if (this.queue.length > 0)
          logAutodocEvent({
            area: 'segmentation',
            message: 'notes resuming after interactive conversation',
            meetingId: this.queue[0]
          })
        void this.processNext()
      }
    }
    try {
      signal?.throwIfAborted()
      const meetingId = this.activeJobId
      if (meetingId) {
        this.interactiveResumeJobs.add(meetingId)
        if (!this.queue.includes(meetingId)) this.queue.unshift(meetingId)
        this.enqueueSource.set(meetingId, this.activeJobSource ?? 'direct')
        logAutodocEvent({
          area: 'segmentation',
          message: 'notes yielding for interactive answer',
          meetingId
        })
        const settled = this.processingSettled
        while (this.processing && this.activeJobId === meetingId) {
          signal?.throwIfAborted()
          this.llmProvider.abortActiveRequests?.('SEGMENTATION_PREEMPTED')
          await Promise.race([
            settled ?? Promise.resolve(),
            new Promise<void>((resolve) => setTimeout(resolve, 50))
          ])
          if (!settled) break
        }
      }
      signal?.throwIfAborted()
      return release
    } catch (error) {
      release()
      throw error
    }
  }

  hasActiveOrQueuedWork(): boolean {
    return this.processing || this.activeJobId !== null || this.queue.length > 0
  }

  getPendingMeetingIds(): string[] {
    return [...new Set([...(this.activeJobId ? [this.activeJobId] : []), ...this.queue])]
  }

  enqueue(meetingId: string, source: EnqueueSource = 'direct'): void {
    if (this.activeJobId === meetingId) {
      // The running job read the transcript before this request.
      if (source === 'direct') this.rerunJobs.add(meetingId)
      return
    }
    if (this.queue.includes(meetingId)) return
    if (source === 'direct' && this.activeJobId && this.activeJobSource === 'recovery-scan') {
      if (!this.queue.includes(this.activeJobId)) {
        this.enqueueSource.set(this.activeJobId, 'recovery-scan')
        this.queue.push(this.activeJobId)
      }
      this.llmProvider.abortActiveRequests?.('SEGMENTATION_PREEMPTED')
    }
    this.enqueueSource.set(meetingId, source)
    if (source === 'direct') {
      this.queue.unshift(meetingId)
    } else {
      this.queue.push(meetingId)
    }
    this.broadcastStatus(meetingId, 'queued')
    this.processNext()
  }

  retry(meetingId: string, source: EnqueueSource = 'direct'): void {
    this.enqueue(meetingId, source)
  }

  onComplete(callback: (meetingId: string) => void): void {
    this.onCompleteCallback = callback
  }

  getProgress(meetingId: string): number | undefined {
    if (this.activeJobId === meetingId) return this.activeProgress
    return undefined
  }

  getActivity(meetingId: string): SegmentationActivity | null {
    if (this.activeJobId !== meetingId || this.activeStatus !== 'segmenting') {
      return null
    }
    return this.activeActivity
  }

  async getStatus(meetingId: string): Promise<SegmentationStatus> {
    if (this.activeJobId === meetingId) {
      // A newly dequeued job awaits its directory snapshot before publishing
      // an active status. Its old segments must not masquerade as completion.
      return this.activeStatus ?? 'queued'
    }
    if (this.queue.includes(meetingId)) {
      return 'queued'
    }
    return this.getStatusOnDisk(meetingId)
  }

  /** The status the meeting's files say, ignoring any job that is queued or running for it. */
  private async getStatusOnDisk(meetingId: string): Promise<SegmentationStatus> {
    const meetingDir = join(this.recordingsBaseDir, meetingId)
    const segmentsPath = join(meetingDir, 'segments.json')
    const errorPath = join(meetingDir, 'segments.error')
    const hasSegments = await this.fileExists(segmentsPath)
    const hasError = await this.fileExists(errorPath)
    const errorData = hasError ? await this.readErrorFile(errorPath) : null

    if (hasSegments && hasError) {
      const [segmentsStat, errorStat] = await Promise.all([
        stat(segmentsPath).catch(() => null),
        stat(errorPath).catch(() => null)
      ])
      // A no-notes outcome is written right after its empty segments, so the two
      // can share a timestamp.
      const outcomeIsCurrent =
        segmentsStat &&
        errorStat &&
        (errorStat.mtimeMs > segmentsStat.mtimeMs ||
          (errorData?.status === 'no-notes' && errorStat.mtimeMs === segmentsStat.mtimeMs))
      if (outcomeIsCurrent) {
        return this.getPersistedStatus(errorData)
      }
    }

    if (hasSegments) return 'complete'
    if (hasError) return this.getPersistedStatus(errorData)
    return 'pending'
  }

  async getErrorCode(meetingId: string): Promise<string | undefined> {
    const errorPath = join(this.recordingsBaseDir, meetingId, 'segments.error')
    const errorData = await this.readErrorFile(errorPath)
    return errorData?.errorCode
  }

  async getMemoryFailure(meetingId: string): Promise<MemoryFailure | undefined> {
    const error = await this.readErrorFile(
      join(this.recordingsBaseDir, meetingId, 'segments.error')
    )
    return error ? memoryFailureFromError(error.error) : undefined
  }

  async getUserReason(meetingId: string): Promise<string | undefined> {
    const errorPath = join(this.recordingsBaseDir, meetingId, 'segments.error')
    const errorData = await this.readErrorFile(errorPath)
    return errorData?.userReason
  }

  async getSegments(meetingId: string): Promise<MeetingSegments | null> {
    const segmentsPath = join(this.recordingsBaseDir, meetingId, 'segments.json')
    try {
      if (await isEncrypted(segmentsPath)) {
        return meetingSegmentsFromDisk(await decryptJSON<unknown>(segmentsPath))
      }
      const data = await readFile(segmentsPath, 'utf-8')
      return meetingSegmentsFromDisk(JSON.parse(data))
    } catch {
      return null
    }
  }

  async saveSegments(meetingId: string, segments: MeetingSegments): Promise<void> {
    await this.persistSegments(meetingId, segments)
  }

  async scanAndEnqueuePending(): Promise<void> {
    const { readdir, stat } = await import('fs/promises')
    let dirs: string[]
    try {
      dirs = await readdir(this.recordingsBaseDir)
    } catch {
      return
    }

    for (const meetingId of dirs) {
      try {
        if (this.ollamaGenerationDeferCounts.has(meetingId)) continue

        const meetingDir = join(this.recordingsBaseDir, meetingId)
        const dirStat = await stat(meetingDir).catch(() => null)
        if (!dirStat?.isDirectory()) continue

        const hasTranscript = await this.fileExists(join(meetingDir, 'transcript.json'))
        const hasSegments = await this.fileExists(join(meetingDir, 'segments.json'))
        const hasError = await this.fileExists(join(meetingDir, 'segments.error'))

        if (hasTranscript && !hasSegments && !hasError) {
          this.enqueue(meetingId, 'recovery-scan')
        } else if (hasTranscript && !hasSegments && hasError) {
          const errorData = await this.readErrorFile(join(meetingDir, 'segments.error'))
          const isPermanentFailure =
            errorData?.errorCode === 'llm-empty-output' ||
            errorData?.errorCode === 'ollama-insufficient-memory' ||
            (process.platform === 'win32' && errorData?.errorCode === 'ollama-model-setup')
          if (
            errorData &&
            this.getPersistedStatus(errorData) !== 'no-notes' &&
            errorData.retries < 3 &&
            !isPermanentFailure
          ) {
            console.log(
              `Auto-retrying segmentation for ${meetingId} (attempt ${errorData.retries + 1}/3)`
            )
            this.retry(meetingId, 'recovery-scan')
          }
        }
      } catch (err) {
        console.warn(`Failed to inspect segmentation state for ${meetingId}:`, err)
        logAutodocFailure({
          area: 'segmentation',
          message: 'Failed to inspect segmentation state during pending scan',
          error: err,
          meetingId
        })
      }
    }
  }

  private async processNext(): Promise<void> {
    if (this.processing || this.interactiveHolds > 0) return
    if (this.queue.length === 0) return

    this.processing = true
    this.processingSettled = new Promise<void>((resolve) => {
      this.resolveProcessingSettled = resolve
    })
    const meetingId = this.queue.shift()!
    this.activeJobId = meetingId
    this.activeJobSource = this.enqueueSource.get(meetingId) ?? 'direct'
    this.activeActivity = null
    const dirSnapshot = await this.captureDirSnapshot(meetingId).catch(() => undefined)

    try {
      if (this.interactiveHolds > 0) throw new Error('SEGMENTATION_PREEMPTED')
      await this.processJob(meetingId)
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      if (error.message === 'SEGMENTATION_PREEMPTED') {
        // Preempted by an interactive request; it is re-queued below.
      } else if (isShuttingDown() || isOllamaStartCancelledError(error)) {
        // Quit (or a stop) killed Ollama under this job. That is not a notes failure: write no
        // segments.error, so the transcript without notes is picked up again by a pending scan.
        const shuttingDown = isShuttingDown()
        logAutodocEvent({
          area: 'segmentation',
          message: shuttingDown
            ? 'notes job interrupted by shutdown; left pending'
            : 'notes job interrupted by ollama stop; left pending',
          meetingId
        })
        // Not re-queued: waiting for readiness rejects at once while Ollama is stopped, so a
        // retry here would spin. Show the status on disk (a regenerate keeps its existing
        // notes). The next pending scan resumes the job only if the files say it is pending; if
        // they say complete, or failed beyond its retries, the request is dropped and the user
        // must ask again.
        if (!shuttingDown) await this.broadcastInterruptedStatus(meetingId)
      } else {
        await this.markFailed(meetingId, error, dirSnapshot)
      }
    } finally {
      this.updateActivity(meetingId, null)
      this.activeJobId = null
      this.activeJobSource = null
      this.activeStatus = null
      this.activeProgress = undefined
      this.activeActivity = null
      this.processing = false
      if (!this.queue.includes(meetingId)) {
        this.enqueueSource.delete(meetingId)
        this.interactiveResumeJobs.delete(meetingId)
      }
      this.resolveProcessingSettled?.()
      this.resolveProcessingSettled = null
      this.processingSettled = null
      // A pending Ollama retry already runs these notes again.
      if (this.rerunJobs.delete(meetingId) && !this.ollamaGenerationDeferCounts.has(meetingId)) {
        this.enqueue(meetingId)
      }
      this.processNext()
    }
  }

  private async processJob(meetingId: string): Promise<void> {
    if (process.platform !== 'win32') return this.processPreparedJob(meetingId)
    this.ollamaManager.beginNotesGeneration?.()
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await this.processPreparedJob(meetingId)
        } catch (error) {
          if (!isMissingOllamaModelError(error)) throw error
          if (attempt > 0 || !this.ollamaManager.prepareModelForGeneration) {
            throw notesModelSetupError(error)
          }
          // Restart the whole job after a fresh preparation. Never mix models
          // across chunks, or use chunk retries to repair a missing download.
          logAutodocEvent({
            area: 'segmentation',
            message: 'notes generation retrying model preparation',
            meetingId,
            context: { model: this.llmProvider.getModel?.() }
          })
        }
      }
    } finally {
      // processJobExclusive has finished all requests and unloads by this point.
      await this.ollamaManager.endNotesGeneration?.()
    }
  }

  private async processPreparedJob(meetingId: string): Promise<void> {
    const localProcessingCoordinator = this.localProcessingCoordinator
    if (process.platform === 'win32' && localProcessingCoordinator) {
      return await localProcessingCoordinator.runWindows(() => this.processJobExclusive(meetingId))
    }
    if (localProcessingCoordinator && (await localProcessingCoordinator.isSerializing())) {
      return await localProcessingCoordinator.runExclusive('segmentation', meetingId, () =>
        this.processJobExclusive(meetingId)
      )
    }

    return await this.processJobExclusive(meetingId)
  }

  /** Scopes the whole notes job to the language stored on the recording (legacy: English). */
  private async processJobExclusive(meetingId: string): Promise<void> {
    const metadata = await readMetadata(join(this.recordingsBaseDir, meetingId))
    return runWithMeetingLanguage(metadata?.meetingLanguage, () =>
      this.processJobInMeetingLanguage(meetingId)
    )
  }

  private async processJobInMeetingLanguage(meetingId: string): Promise<void> {
    const jobStartedAt = Date.now()
    const meetingDir = join(this.recordingsBaseDir, meetingId)
    const transcriptPath = join(meetingDir, 'transcript.json')

    if (!(await this.fileExists(transcriptPath))) {
      return
    }

    const transcripts: Transcript[] = (await isEncrypted(transcriptPath))
      ? await decryptJSON<Transcript[]>(transcriptPath)
      : JSON.parse(await readFile(transcriptPath, 'utf-8'))

    if (!hasUsableTranscriptContent(transcripts)) {
      await this.persistSegments(
        meetingId,
        {
          decisions: [],
          actionItems: [],
          information: [],
          discussion: [],
          statusUpdates: []
        },
        { overwriteWhenV2Exists: true }
      )
      // Nothing was said, so nothing is ready: report "No notes generated", not
      // "Notes ready", and send no notes-ready notification.
      const copy = notesUserCopy('empty')
      const userReason = `${copy.title}. ${copy.body}`
      await this.writeOutcomeFile(meetingId, {
        error: NO_USABLE_TRANSCRIPT_ERROR,
        retries: 0,
        status: 'no-notes',
        errorCode: NO_NOTES_DETECTED_CODE,
        userReason
      })
      this.activeStatus = 'no-notes'
      this.broadcastStatus(meetingId, 'no-notes', undefined, NO_NOTES_DETECTED_CODE, {
        userReason
      })
      return
    }

    this.activeStatus = 'downloading-model'
    this.broadcastStatus(meetingId, 'downloading-model')
    const resumingInteractiveJob = this.interactiveResumeJobs.delete(meetingId)
    const healthyWindowsMemory =
      process.platform === 'win32' &&
      isMemoryHealthyForConcurrentDualSource(getSystemMemorySnapshot())
    const retainingResumeRunners =
      resumingInteractiveJob && (process.platform !== 'win32' || healthyWindowsMemory)
    const retainingInteractiveGpuRunners =
      process.platform === 'win32' &&
      useAskAiGenerationPriority() &&
      this.getWindowsProcessingProfile?.()?.id === 'win-gpu' &&
      !getDevNotesModelOverride() &&
      healthyWindowsMemory
    if (retainingResumeRunners || retainingInteractiveGpuRunners) {
      // This is the same interrupted job, not a new profile/session. Reaping
      // here would evict both healthy writer and embedding runners after every
      // answer and turn the next follow-up into another cold model load.
      logAutodocEvent({
        area: 'segmentation',
        message: retainingResumeRunners
          ? 'notes resuming with retained runners'
          : 'notes starting with retained interactive GPU runners',
        meetingId
      })
    } else {
      this.reapNotesRunners('before-notes-profile', meetingId)
    }
    const macProcessingProfile =
      (await this.getEffectiveMacProcessingProfile?.()) ?? this.getMacProcessingProfile?.()
    const windowsProcessingProfile =
      (await this.getEffectiveWindowsProcessingProfile?.()) ?? this.getWindowsProcessingProfile?.()
    const preferredModel =
      getDevNotesModelOverride() ??
      macProcessingProfile?.notesModel ??
      windowsProcessingProfile?.notesModel
    const preparesJobModel =
      process.platform === 'win32' && this.ollamaManager.prepareModelForGeneration != null
    if (macProcessingProfile) {
      const currentModel = this.llmProvider.getModel?.()
      if (currentModel && currentModel !== this.lastAppliedMacModel) {
        this.baselineLlmModel = currentModel
      }
      if (!preparesJobModel) {
        this.llmProvider.setModel?.(preferredModel!)
      }
      this.llmProvider.setLowMemoryMode?.(macProcessingProfile.id === 'mac-low-spec')
      this.lastAppliedMacModel = macProcessingProfile.notesModel
      logAutodocEvent({
        area: 'segmentation',
        message: 'notes effective processing profile selected',
        meetingId,
        context: this.getProcessingProfileLogContext(macProcessingProfile) ?? undefined
      })
    } else if (windowsProcessingProfile) {
      const currentModel = this.llmProvider.getModel?.()
      if (currentModel && currentModel !== this.lastAppliedMacModel) {
        this.baselineLlmModel = currentModel
      }
      if (!preparesJobModel) {
        this.llmProvider.setModel?.(preferredModel!)
      }
      this.llmProvider.setLowMemoryMode?.(
        windowsProcessingProfile.id === 'win-low-spec' ||
          windowsProcessingProfile.notesModel === LOW_SPEC_MAC_OLLAMA_MODEL
      )
      this.lastAppliedMacModel = windowsProcessingProfile.notesModel
      logAutodocEvent({
        area: 'segmentation',
        message: 'notes effective processing profile selected',
        meetingId,
        context: this.getWindowsProcessingProfileLogContext(windowsProcessingProfile) ?? undefined
      })
    } else {
      if (this.baselineLlmModel) {
        this.llmProvider.setModel?.(this.baselineLlmModel)
      }
      this.llmProvider.setLowMemoryMode?.(false)
      this.lastAppliedMacModel = null
    }
    const notesAccelerator = this.ollamaManager.getNotesAccelerator?.() ?? null
    if (notesAccelerator === 'vulkan') {
      this.llmProvider.setVramConstrainedContext?.(true, 'windows-vulkan')
    } else if (notesAccelerator === 'cpu') {
      this.llmProvider.setVramConstrainedContext?.(true, 'windows-cpu')
    } else {
      this.llmProvider.setVramConstrainedContext?.(false)
    }
    logAutodocEvent({
      area: 'segmentation',
      message: 'notes generation waiting for model',
      meetingId,
      context: {
        transcriptCount: transcripts.length,
        processingProfile:
          this.getProcessingProfileLogContext(macProcessingProfile ?? undefined) ??
          (windowsProcessingProfile
            ? this.getWindowsProcessingProfileLogContext(windowsProcessingProfile)
            : null)
      }
    })
    const readyForGeneration = await this.ensureOllamaReadyForGeneration(meetingId, preferredModel)
    if (!readyForGeneration) {
      return
    }

    this.activeStatus = 'segmenting'
    if (process.platform === 'win32') {
      this.broadcastStatus(meetingId, 'segmenting')
    } else {
      this.broadcastStatus(meetingId, 'segmenting', 0)
    }

    const t0 = Date.now()
    logAutodocEvent({
      area: 'segmentation',
      message: 'notes generation started',
      meetingId,
      context: {
        meetingLanguage: activeMeetingLanguage(),
        transcriptCount: transcripts.length,
        waitForModelMs: t0 - jobStartedAt,
        processingProfile: this.getProcessingProfileLogContext(macProcessingProfile ?? undefined)
      }
    })

    const fullText = formatNotesWriterTranscript(transcripts)

    console.log(`[perf] Segmentation input: ${fullText.length} chars (${meetingId})`)

    // Compute actual duration from transcript timestamps
    const lastEntry = transcripts[transcripts.length - 1]
    const durationMinutes = lastEntry
      ? Math.round((lastEntry.endMs || lastEntry.startMs) / 60000)
      : undefined

    let lastBroadcastedPercent = -1
    const reportPercent = (percent: number): void => {
      if (percent === lastBroadcastedPercent) return
      lastBroadcastedPercent = percent
      this.broadcastStatus(meetingId, 'segmenting', percent)
    }
    let segments: MeetingSegments
    try {
      segments = await this.llmProvider.summarize(
        meetingId,
        fullText,
        reportPercent,
        durationMinutes,
        (activity) => {
          this.updateActivity(meetingId, activity)
        }
      )

      segments = removeExactDuplicateSegments(segments)

      // Verify the LLM actually produced content — empty results mean it failed silently
      const totalItems =
        segments.decisions.length +
        segments.actionItems.length +
        segments.information.length +
        segments.discussion.length +
        segments.statusUpdates.length

      if (
        totalItems === 0 &&
        shouldTreatEmptySegmentationAsFailure(transcripts, durationMinutes, fullText.length)
      ) {
        this.activeStatus = 'failed'
        await this.markFailed(
          meetingId,
          'Notes generation produced no accepted items for a non-trivial transcript',
          undefined,
          'llm-empty-output'
        )
        return
      }

      await this.persistSegments(meetingId, segments, { overwriteWhenV2Exists: true })
      if (this.llmProvider.completePrompt) {
        if (process.platform === 'win32') {
          await this.ollamaManager.recycleBloatedRunners?.('before-scan', meetingId)
        } else {
          this.reapNotesRunners('before-scan', meetingId)
        }
        await this.logNotesResourceSnapshot('notes runners reaped before scan', meetingId)
      }
      const scanOutcome = await this.persistScanLayerNotes(
        meetingId,
        segments,
        transcripts,
        (fraction, stage) => {
          const percent = scanLayerProgress(fraction)
          if (percent !== lastBroadcastedPercent) {
            console.log(`[perf] Notes scan ${stage}: ${percent}% (${meetingId})`)
          }
          reportPercent(percent)
        }
      )
      if (scanOutcome.notesLayout === 'v2') {
        await unlink(join(meetingDir, 'segments.error')).catch(() => {})
      }
      if (isWindowsTopicWriterEnabled() && scanOutcome.errorCode) {
        // A failed regeneration may leave an older V2 revision available.
        // Keep it, but never announce that revision as a successful new run.
        this.activeStatus = 'failed'
        this.broadcastStatus(meetingId, 'failed', undefined, scanOutcome.errorCode, {
          userReason: scanOutcome.userReason,
          notesLayout: scanOutcome.notesLayout
        })
        return
      }

      console.log(
        `[perf] Segmentation total: ${((Date.now() - t0) / 1000).toFixed(1)}s (${meetingId})`
      )
      logAutodocEvent({
        area: 'segmentation',
        message: 'notes generation completed',
        meetingId,
        context: {
          elapsedMs: Date.now() - t0,
          totalProcessingElapsedMs: Date.now() - jobStartedAt,
          itemCount: totalItems,
          processingProfile: this.getProcessingProfileLogContext(),
          writerSkippedChunks: this.llmProvider.getLastWriterSkips?.() ?? []
        }
      })

      if (process.platform === 'win32') {
        const metadata = await readMetadata(meetingDir)
        if (metadata?.stoppedAt != null) {
          logQaGateStopToNotes(meetingId, {
            recordingDurationSec: metadata.durationSeconds,
            stopToNotesWallSec: (Date.now() - metadata.stoppedAt) / 1000,
            transcriptionToNotesWallSec: (Date.now() - jobStartedAt) / 1000,
            notesItemCount: totalItems
          })
        }
      }

      this.activeStatus = 'complete'
      this.broadcastStatus(meetingId, 'complete', undefined, scanOutcome.errorCode, {
        userReason: scanOutcome.userReason,
        notesLayout: scanOutcome.notesLayout,
        groupingFallback: scanOutcome.groupingFallback
      })
      this.safeInvokeOnComplete(meetingId)
    } finally {
      if (
        (process.platform === 'darwin' || process.platform === 'win32') &&
        this.interactiveHolds === 0
      ) {
        const unloadAccepted = await this.llmProvider
          .releaseResources?.(meetingId)
          .catch((error) => {
            logAutodocEvent({
              area: 'segmentation',
              message: 'llm resource release failed',
              meetingId,
              level: 'warn',
              context: {
                error: error instanceof Error ? error.message : String(error),
                processingProfile: this.getProcessingProfileLogContext()
              }
            })
          })
        // The runtime has accepted unloading this job's writer. Force-killing
        // every remaining child would also kill healthy Ask AI embeddings and
        // leave stale entries in Ollama's scheduler, adding a five-second
        // recovery wait to the next semantic lookup. Keep fallback reaping for
        // failed/unsupported unloads, never for an acknowledged clean unload.
        if (unloadAccepted !== true) this.reapNotesRunners('after-notes', meetingId)
        await this.logNotesResourceSnapshot('notes resources released', meetingId)
      }
    }
  }

  private safeInvokeOnComplete(meetingId: string): void {
    if (!this.onCompleteCallback) return

    try {
      this.onCompleteCallback(meetingId)
    } catch (err) {
      logAutodocFailure({
        area: 'segmentation',
        message: 'Segmentation completion callback failed',
        error: err,
        meetingId
      })
    }
  }

  /**
   * Reversible safety restriction: disable overview check and takeaway
   * selection only for the small notes model (llama3.2:3b) pending an
   * evaluation of that model. Missing `getModel` (or an undefined result)
   * keeps the pre-rule-4 behavior — the features run whenever the platform
   * allows.
   */
  private notesModelAllowsOverviewCheckAndTakeawaySelection(): boolean {
    return this.llmProvider.getModel?.() !== LOW_SPEC_MAC_OLLAMA_MODEL
  }

  private notesOverviewAndTakeawayPlatformEnabled(): boolean {
    return process.platform === 'darwin' || process.platform === 'win32'
  }

  private notesCompletionOptions<T extends { num_ctx: number }>(options: T): T {
    const selectedContext = this.llmProvider.getGenerationContextTokens?.()
    // All stages share the already selected writer window. Smaller helper
    // windows otherwise unload/reload the same model between 8K and 4K on
    // Windows, including a five-second GPU recovery wait. Never expand beyond
    // the existing hardware profile or reduce an explicitly larger request.
    return selectedContext &&
      Number.isSafeInteger(selectedContext) &&
      selectedContext >= options.num_ctx
      ? { ...options, num_ctx: selectedContext }
      : options
  }

  /**
   * The notes model checks each overview sentence against the notes.
   * The request bypasses the meeting-language directive; the answer is an enum.
   */
  private claimVerificationComplete(meetingId?: string): ClaimCompleteFn | null {
    const completePrompt = this.llmProvider.completePrompt?.bind(this.llmProvider)
    if (
      !this.notesOverviewAndTakeawayPlatformEnabled() ||
      !completePrompt ||
      isClaimVerificationSkipped()
    ) {
      return null
    }
    if (!this.notesModelAllowsOverviewCheckAndTakeawaySelection()) {
      logAutodocEvent({
        area: 'segmentation',
        message: 'notes overview claim verification completed',
        meetingId,
        context: {
          status: 'skipped',
          reason: 'unsupported-model',
          model: this.llmProvider.getModel?.() ?? null,
          checked: 0,
          removed: 0
        }
      })
      return null
    }
    return (prompt, options) => completePrompt(prompt, this.notesCompletionOptions(options))
  }

  /**
   * The notes model picks Key Takeaways among the presented notes.
   * The request bypasses the meeting-language directive; the answer is note
   * numbers, and anything invalid keeps the ranking's takeaways.
   */
  private takeawaySelector(meetingId: string): RunNotesScanOptions['selectTakeaways'] {
    const completePrompt = this.llmProvider.completePrompt?.bind(this.llmProvider)
    if (!this.notesOverviewAndTakeawayPlatformEnabled() || !completePrompt) return undefined
    if (!this.notesModelAllowsOverviewCheckAndTakeawaySelection()) {
      logAutodocEvent({
        area: 'segmentation',
        message: 'notes takeaway selection completed',
        meetingId,
        context: {
          status: 'skipped',
          reason: 'unsupported-model',
          model: this.llmProvider.getModel?.() ?? null,
          noteCount: null,
          takeawayCount: null,
          picks: null
        }
      })
      return undefined
    }
    return async (notes, k) => {
      const startedAt = Date.now()
      const outcome = await selectKeyTakeaways(notes, k, (prompt, options) =>
        completePrompt(prompt, this.notesCompletionOptions(options))
      )
      logAutodocEvent({
        area: 'segmentation',
        message: 'notes takeaway selection completed',
        meetingId,
        context: {
          elapsedMs: Date.now() - startedAt,
          status: outcome.status,
          reason: outcome.status === 'selected' ? null : outcome.reason,
          noteCount: notes.length,
          takeawayCount: k,
          // Positions in the presented order (1-based), never note text.
          picks:
            outcome.status === 'selected'
              ? outcome.ids.map((id) => notes.findIndex((note) => note.id === id) + 1)
              : null
        }
      })
      return outcome.status === 'selected' ? outcome.ids : null
    }
  }

  private async verifyOverviewClaimsForJob<T extends { text: string }>(
    meetingId: string,
    catalog: string,
    overview: T,
    complete: ClaimCompleteFn
  ): Promise<T | null> {
    const startedAt = Date.now()
    try {
      const result = await verifyOverviewClaims(overview, catalog, complete)
      logAutodocEvent({
        area: 'segmentation',
        message: 'notes overview claim verification completed',
        meetingId,
        context: {
          elapsedMs: Date.now() - startedAt,
          checked: result.checked,
          removed: result.removed,
          droppedSentences: result.dropped,
          errors: result.errors,
          keptModelOverview: result.overview !== null
        }
      })
      return result.overview
    } catch {
      return overview
    }
  }

  private async persistScanLayerNotes(
    meetingId: string,
    segments: MeetingSegments,
    transcripts: Transcript[],
    onProgress?: (fraction: number, stage: string) => void
  ): Promise<{
    notesLayout: 'v1' | 'v2'
    errorCode?: string
    userReason?: string
    groupingFallback?: boolean
  }> {
    const presentationMode = shouldUseLosslessPresentation() ? 'lossless' : undefined
    if (!this.llmProvider.completePrompt && !presentationMode) {
      return { notesLayout: 'v1' }
    }

    const startedAt = Date.now()
    try {
      const meetingDir = join(this.recordingsBaseDir, meetingId)
      const metadata = await readMetadata(meetingDir)
      const title =
        metadata?.customTitle || metadata?.calendarTitle || metadata?.sourceName || 'Notes'
      let loggedScanRequest = false
      const notesAccelerator = this.ollamaManager.getNotesAccelerator?.() ?? null
      const lastEvalTokPerSec = this.llmProvider.getLastEvalTokPerSec?.() ?? null
      const measuredTokPerSec =
        this.llmProvider.getWriterWeightedEvalTokPerSec?.() ?? lastEvalTokPerSec
      const forcedScanPolicy = parseDevNotesScanPolicy(process.env.AUTODOC_TEST_NOTES_SCAN_POLICY)
      const constrained =
        forcedScanPolicy === 'cpu-constrained'
          ? true
          : forcedScanPolicy === 'default'
            ? false
            : measuredTokPerSec != null
              ? measuredTokPerSec < CONSTRAINED_REWRITE_MAX_TOK_PER_SEC
              : notesAccelerator === 'cpu'
      const rewritePolicy = shouldSkipWindowsTightScanRewrites()
        ? WINDOWS_TIGHT_SCAN_POLICY
        : isDevNotesSkipScanRewritesEnabled()
          ? SKIP_SCAN_REWRITE_POLICY
          : constrained
            ? CPU_CONSTRAINED_REWRITE_POLICY
            : undefined
      let missingModelError: unknown
      const claimComplete = presentationMode ? this.claimVerificationComplete(meetingId) : null
      const result = await runNotesScanPipeline(segments, {
        embed: this.llmProvider.embedNotes
          ? (texts) => this.llmProvider.embedNotes!(texts)
          : undefined,
        title,
        meetingId,
        presentationMode,
        attributionTranscript: presentationMode ? transcripts : undefined,
        localOwnerLabel: presentationMode ? 'Me' : undefined,
        rewritePolicy,
        spanSources: transcripts.map((row) => ({ startMs: row.startMs, endMs: row.endMs })),
        transcript: transcripts.map((row) => ({
          speaker: row.speaker,
          text: row.text,
          startMs: row.startMs,
          endMs: row.endMs
        })),
        generate: (request) => {
          if (missingModelError) return Promise.reject(missingModelError)
          const requestOptions = this.notesCompletionOptions({
            num_ctx: request.num_ctx,
            num_predict: request.num_predict,
            temperature: request.temperature,
            seed: request.seed,
            stop: request.stop,
            format: request.format
          })
          if (!loggedScanRequest) {
            loggedScanRequest = true
            logAutodocEvent({
              area: 'segmentation',
              message: 'notes scan first ollama request',
              meetingId,
              context: {
                num_ctx: requestOptions.num_ctx,
                requestedNumCtx: request.num_ctx,
                num_predict: request.num_predict
              }
            })
          }
          const prompt = appendMeetingLanguageDirective(request.prompt, activeMeetingLanguage())
          const result = this.llmProvider.completePrompt!(prompt, requestOptions)
          if (process.platform !== 'win32') return result
          return result.catch((error) => {
            if (isMissingOllamaModelError(error)) missingModelError = error
            throw error
          })
        },
        selectTakeaways: presentationMode ? this.takeawaySelector(meetingId) : undefined,
        verifyOverview: claimComplete
          ? (catalog, overview) =>
              this.verifyOverviewClaimsForJob(meetingId, catalog, overview, claimComplete)
          : undefined,
        onProgress: (update) => onProgress?.(update.fraction, update.stage)
      })
      // Optional scan passes may catch generation errors. A missing model must
      // still return to the job's bounded preparation/retry path.
      if (missingModelError) throw missingModelError
      const meetingNotesPath = join(meetingDir, 'notes.json')
      await enqueueMeetingNotesWrite(this.recordingsBaseDir, meetingId, async () => {
        try {
          await unlink(meetingNotesPath)
        } catch (error) {
          if (!isNodeErrorWithCode(error, 'ENOENT')) throw error
        }
      })
      const repository = new NotesRepository(this.recordingsBaseDir)
      await repository.promoteLegacyToV2(meetingId, result.content, {
        expectedLegacyRevision: computeLegacyNotesRevision(
          meetingId,
          withoutNextStepCandidates(segments)
        ),
        sourceTranscriptRevision: computeTranscriptRevision(meetingId, transcripts),
        sourceAttributionRevision: computeNotesAttributionRevision(meetingId, transcripts)
      })
      const writerItemCount = [
        segments.decisions,
        segments.actionItems,
        segments.information,
        segments.discussion,
        segments.statusUpdates
      ].reduce((total, bucket) => total + bucket.length, 0)
      const presentedItemCount =
        result.content.keyTakeaways.length +
        result.content.decisions.length +
        result.content.nextSteps.length +
        result.content.sections.reduce(
          (total, section) => total + section.keyPoints.length + section.supportingDetails.length,
          0
        )
      logAutodocEvent({
        area: 'segmentation',
        message: 'notes scan layer completed',
        meetingId,
        context: {
          elapsedMs: Date.now() - startedAt,
          groupingFallback: result.groupingFallback,
          restyleFallbacks: result.restyleFallbacks,
          compressFallbacks: result.compressFallbacks,
          restyleSkips: result.restyleSkips,
          compressSkips: result.compressSkips,
          rewritePolicy: rewritePolicy?.skipStructureLlm
            ? 'skip-structure'
            : rewritePolicy?.skipRewrites
              ? 'skip-rewrites'
              : rewritePolicy
                ? 'cpu-constrained'
                : 'default',
          notesAccelerator,
          measuredTokPerSec,
          lastEvalTokPerSec,
          forcedScanPolicy,
          presentationMode: result.presentationMode ?? presentationMode ?? 'scan',
          exactWriterCoverage: result.exactWriterCoverage ?? false,
          organizationAttempted: result.organizationAttempted,
          organizationAccepted: result.organizationAccepted,
          organizationOverviewAccepted: result.organizationOverviewAccepted,
          attributionOwnersAdded: result.attributionOwnersAdded ?? 0,
          attributionOwnersStripped: result.attributionOwnersStripped ?? 0,
          attributionOwnersPreserved: result.attributionOwnersPreserved ?? 0,
          attributionOwnersChanged: result.attributionOwnersChanged ?? 0,
          recoveredActionCount: result.recoveredActionCount ?? 0,
          contextualizedNextStepCount: result.contextualizedNextStepCount ?? 0,
          promotedActionCount: result.promotedActionCount ?? 0,
          dedupedRecoveredActionCount: result.dedupedRecoveredActionCount ?? 0,
          recoveredDecisionCount: result.recoveredDecisionCount ?? 0,
          promotedDecisionCount: result.promotedDecisionCount ?? 0,
          dedupedRecoveredDecisionCount: result.dedupedRecoveredDecisionCount ?? 0,
          restyleRejectReasons: result.restyleRejectReasons,
          compressRejectReasons: result.compressRejectReasons,
          attachFailed: result.attachFailed,
          overviewFailed: result.overviewFailed,
          overviewSkipped: result.overviewSkipped ?? false,
          validationRan: result.validation.ran,
          validationError: result.validation.error,
          ledgerChunksFailed: result.validation.ledgerChunksFailed,
          claimsChecked: result.validation.claimsChecked,
          claimsDropped: result.validation.claimsDropped,
          ownersStripped: result.validation.ownersStripped,
          ledgerAppends: result.validation.ledgerAppends,
          unvalidatedClaims: result.validation.unvalidatedClaims,
          writerItemCount,
          presentedItemCount,
          topicCoveragePercent: result.topicCoveragePercent,
          genericHeadingPercent: result.genericHeadingPercent,
          needsReviewCount: result.needsReviewCount,
          contextDependentRejected: result.contextDependentRejected,
          sectionCount: result.content.sections.length,
          decisionCount: result.content.decisions.length,
          nextStepCount: result.content.nextSteps.length,
          notesLayout: 'v2'
        }
      })
      if (result.groupingFallback) {
        logAutodocEvent({
          area: 'segmentation',
          level: 'warn',
          message: 'notes grouping fallback',
          meetingId
        })
      }
      if (result.attachFailed) {
        logAutodocEvent({
          area: 'segmentation',
          level: 'warn',
          message: 'notes attach timestamps failed',
          meetingId
        })
      }
      if (result.overviewFailed) {
        logAutodocEvent({
          area: 'segmentation',
          level: 'warn',
          message: 'notes overview pass failed',
          meetingId,
          context: { reasons: result.overviewFailureReasons }
        })
      }
      return { notesLayout: 'v2', groupingFallback: result.groupingFallback }
    } catch (error) {
      if (process.platform === 'win32' && isMissingOllamaModelError(error)) throw error
      const copy = notesUserCopy('layout')
      logAutodocFailure({
        area: 'segmentation',
        message: 'notes scan layer failed; keeping legacy segments',
        error,
        meetingId,
        context: {
          elapsedMs: Date.now() - startedAt,
          notesLayout: 'v1',
          errorCode: 'scan_or_persist'
        }
      })
      captureMessage('notes_layout_degraded', {
        area: 'segmentation',
        meetingId,
        level: 'warning',
        tags: { errorCode: 'scan_or_persist', notes_layout: 'v1' },
        extra: { elapsedMs: Date.now() - startedAt }
      })
      await this.writeOutcomeFile(meetingId, {
        error: error instanceof Error ? error.message : String(error),
        retries: 0,
        status: isWindowsTopicWriterEnabled() ? 'failed' : 'complete',
        errorCode: 'scan_or_persist',
        userReason: `${copy.title}. ${copy.body}`,
        notesLayout: 'v1'
      })
      return {
        notesLayout: 'v1',
        errorCode: 'scan_or_persist',
        userReason: `${copy.title}. ${copy.body}`
      }
    }
  }

  private persistSegments(
    meetingId: string,
    segments: MeetingSegments,
    options?: { overwriteWhenV2Exists?: boolean }
  ): Promise<void> {
    return enqueueMeetingNotesWrite(this.recordingsBaseDir, meetingId, async () => {
      const meetingDir = join(this.recordingsBaseDir, meetingId)
      if (!options?.overwriteWhenV2Exists) {
        try {
          await lstat(join(meetingDir, 'notes.json'))
          return
        } catch (error) {
          if (!isNodeErrorWithCode(error, 'ENOENT')) {
            throw new Error('Could not inspect authoritative meeting notes')
          }
        }
      }
      await encryptJSON(withoutNextStepCandidates(segments), join(meetingDir, 'segments.json'))
    })
  }

  private async ensureOllamaReadyForGeneration(
    meetingId: string,
    preferredModel?: string
  ): Promise<boolean> {
    const checkInterrupted = (): void => {
      if (this.interactiveHolds > 0) throw new Error('SEGMENTATION_PREEMPTED')
    }
    checkInterrupted()
    // macOS/Linux keep shared startup readiness and the original error behavior.
    if (process.platform !== 'win32') {
      await this.ollamaManager.waitUntilReady()
      checkInterrupted()
    } else {
      try {
        await this.ollamaManager.waitUntilReady()
        checkInterrupted()
        if (this.ollamaManager.prepareModelForGeneration) {
          // waitUntilReady() returns a cached promise that survives an unexpected serve exit,
          // so a dead serve must be restarted here instead of failing model preparation.
          // Recovery runs at most once per call.
          let recovered = false
          const recoverRuntime = this.ollamaManager.recoverUnhealthyRuntime?.bind(
            this.ollamaManager
          )
          if (
            recoverRuntime &&
            this.ollamaManager.isServerRunning &&
            !(await this.ollamaManager.isServerRunning())
          ) {
            checkInterrupted()
            logAutodocEvent({
              area: 'segmentation',
              message: 'notes generation starting stopped Ollama before model preparation',
              meetingId
            })
            recovered = true
            await recoverRuntime()
          }
          checkInterrupted()
          let activeModel: string
          try {
            activeModel = await this.ollamaManager.prepareModelForGeneration(preferredModel)
          } catch (error) {
            checkInterrupted()
            if (recovered || !recoverRuntime || !isOllamaConnectionError(error)) throw error
            logAutodocEvent({
              area: 'segmentation',
              message: 'notes model preparation lost connection to Ollama; recovering and retrying',
              meetingId
            })
            await recoverRuntime()
            activeModel = await this.ollamaManager.prepareModelForGeneration(preferredModel)
          }
          this.llmProvider.setModel?.(activeModel)
          if (activeModel === LOW_SPEC_MAC_OLLAMA_MODEL) this.llmProvider.setLowMemoryMode?.(true)
          logAutodocEvent({
            area: 'segmentation',
            message: 'notes job model selected',
            meetingId,
            context: { preferredModel, activeModel }
          })
        }
      } catch (error) {
        checkInterrupted()
        if (error instanceof Error && 'code' in error && error.code === 'OLLAMA_START_CANCELLED') {
          throw error
        }
        throw notesModelSetupError(error)
      }
    }

    checkInterrupted()
    if (!this.ollamaManager.isReadyForGeneration) {
      return true
    }

    const isReady = (): Promise<boolean> =>
      process.platform === 'win32'
        ? this.ollamaManager.isReadyForGeneration!(this.llmProvider.getModel?.())
        : this.ollamaManager.isReadyForGeneration!()
    if (await isReady()) {
      this.ollamaGenerationDeferCounts.delete(meetingId)
      return true
    }

    checkInterrupted()
    const deferCount = this.ollamaGenerationDeferCounts.get(meetingId) ?? 0
    if (deferCount === 0 && this.ollamaManager.recoverUnhealthyRuntime) {
      logAutodocEvent({
        area: 'segmentation',
        message: 'notes generation recovering unhealthy Ollama runtime',
        meetingId
      })
      await this.ollamaManager.recoverUnhealthyRuntime()
      if (await isReady()) {
        this.ollamaGenerationDeferCounts.delete(meetingId)
        return true
      }
    }
    if (deferCount >= OLLAMA_GENERATION_DEFER_MAX) {
      this.ollamaGenerationDeferCounts.delete(meetingId)
      throw new Error(OLLAMA_UNAVAILABLE_ERROR)
    }

    this.ollamaGenerationDeferCounts.set(meetingId, deferCount + 1)
    const source = this.enqueueSource.get(meetingId) ?? 'direct'
    const delayMs = OLLAMA_GENERATION_DEFER_DELAYS_MS[deferCount] ?? 30_000

    logAutodocEvent({
      area: 'segmentation',
      message: 'notes generation deferred waiting for Ollama readiness',
      meetingId,
      context: {
        deferCount: deferCount + 1,
        deferDelayMs: delayMs,
        source
      }
    })

    setTimeout(() => {
      // Notes already running for this meeting make the retry unnecessary.
      if (this.activeJobId !== meetingId) this.enqueue(meetingId, source)
    }, delayMs)

    return false
  }

  private reapNotesRunners(reason: string, meetingId: string): void {
    this.ollamaManager.reapLeftoverRunners?.(reason, meetingId)
  }

  private async logNotesResourceSnapshot(message: string, meetingId: string): Promise<void> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return
    if (process.platform === 'darwin') {
      const hardware = await detectMacHardwareSnapshot()
      logAutodocEvent({
        area: 'segmentation',
        message,
        meetingId,
        context: {
          hardware,
          memoryHealthyForConcurrentProcessing: isMemoryHealthyForConcurrentProcessing(hardware),
          processingProfile: this.getProcessingProfileLogContext()
        }
      })
      return
    }

    if (process.platform !== 'win32') return

    const memory = getSystemMemorySnapshot()
    const gib = (bytes: number): number => Math.round((bytes / 1024 ** 3) * 100) / 100
    logAutodocEvent({
      area: 'segmentation',
      message,
      meetingId,
      context: {
        freeMemoryGiB: memory.freeMemoryGiB ?? gib(freemem()),
        totalMemoryGiB: memory.totalMemoryGiB ?? gib(totalmem()),
        processingProfile: this.getProcessingProfileLogContext()
      }
    })
  }

  private async markFailed(
    meetingId: string,
    error: Error | string,
    context?: SegmentationDirSnapshot,
    errorCodeOverride?: string
  ): Promise<void> {
    const errorMsg = error instanceof Error ? error.message : error
    const errorCode = errorCodeOverride ?? classifyError(errorMsg)
    const errorPath = join(this.recordingsBaseDir, meetingId, 'segments.error')
    const existing = await this.readErrorFile(errorPath)
    const retries = (existing?.retries ?? 0) + 1
    try {
      const copy = notesUserCopy(notesFailureKindFromCode(errorCode))
      await writeFile(
        errorPath,
        JSON.stringify({
          error: errorMsg,
          errorCode,
          retries,
          status: 'failed',
          userReason: `${copy.title}. ${copy.body}`,
          notesLayout: 'v1'
        })
      )
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: string }).code)
          : null
      if (code !== 'ENOENT') throw err
    }
    // Deleting a recording mid-job fails the job's final write. That is not a notes failure.
    if (!(await isMeetingDirMissing(join(this.recordingsBaseDir, meetingId))))
      logAutodocFailure({
        area: 'segmentation',
        message: 'Meeting notes generation failed',
        error,
        meetingId,
        context: {
          ...context,
          errorCode,
          retries,
          processingProfile: this.getProcessingProfileLogContext()
        }
      })
    this.broadcastStatus(meetingId, 'failed', undefined, errorCode, {
      memoryFailure: memoryFailureFromError(errorMsg)
    })
  }

  /** Restates the on-disk status without implying that any notes work ran. */
  private async broadcastInterruptedStatus(meetingId: string): Promise<void> {
    const status = await this.getStatusOnDisk(meetingId)
    const error =
      status === 'failed' || status === 'no-notes'
        ? await this.readErrorFile(join(this.recordingsBaseDir, meetingId, 'segments.error'))
        : null
    this.broadcastStatus(meetingId, status, undefined, error?.errorCode, {
      userReason: error?.userReason,
      memoryFailure: error ? memoryFailureFromError(error.error) : undefined,
      interrupted: true
    })
  }

  private async readErrorFile(errorPath: string): Promise<PersistedSegmentationError | null> {
    try {
      const raw = await readFile(errorPath, 'utf-8')
      try {
        const parsed = JSON.parse(raw) as Partial<PersistedSegmentationError>
        return {
          error: typeof parsed.error === 'string' ? parsed.error : raw,
          retries: typeof parsed.retries === 'number' ? parsed.retries : 0,
          status: parsed.status,
          errorCode:
            typeof parsed.errorCode === 'string'
              ? parsed.errorCode
              : classifyError(typeof parsed.error === 'string' ? parsed.error : raw),
          userReason: typeof parsed.userReason === 'string' ? parsed.userReason : undefined,
          notesLayout:
            parsed.notesLayout === 'v2' || parsed.notesLayout === 'v1'
              ? parsed.notesLayout
              : undefined,
          groupingFallback:
            typeof parsed.groupingFallback === 'boolean' ? parsed.groupingFallback : undefined
        }
      } catch {
        return { error: raw, retries: 0, errorCode: classifyError(raw) }
      }
    } catch {
      return null
    }
  }

  private getPersistedStatus(
    errorData: PersistedSegmentationError | null
  ): PersistedSegmentationStatus {
    if (
      errorData?.status === 'complete' ||
      errorData?.status === 'failed' ||
      errorData?.status === 'no-notes'
    ) {
      return errorData.status
    }
    if (errorData?.error === LEGACY_EMPTY_SEGMENTATION_ERROR) {
      return 'no-notes'
    }

    return 'failed'
  }

  private async writeOutcomeFile(
    meetingId: string,
    outcome: PersistedSegmentationError
  ): Promise<void> {
    const errorPath = join(this.recordingsBaseDir, meetingId, 'segments.error')
    try {
      await writeFile(errorPath, JSON.stringify(outcome))
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: string }).code)
          : null
      if (code !== 'ENOENT') throw err
    }
  }

  private getProcessingProfileLogContext(
    selectedProfile?: MacProcessingProfile
  ): Record<string, unknown> | null {
    const profile = selectedProfile ?? this.getMacProcessingProfile?.()
    if (!profile) {
      return this.getWindowsProcessingProfileLogContext()
    }

    return {
      profileId: profile.id,
      reason: profile.reason,
      hardware: profile.hardware,
      settings: {
        transcriptionBackend: profile.transcriptionBackend,
        transcriptionModel: profile.transcriptionModel,
        notesModel: profile.notesModel,
        dualSourceMode: profile.dualSourceMode,
        notesAfterTranscriptionOnly: profile.notesAfterTranscriptionOnly,
        serializeLocalProcessing: profile.serializeLocalProcessing
      }
    }
  }

  private getWindowsProcessingProfileLogContext(
    selectedProfile?: WindowsProcessingProfile
  ): Record<string, unknown> | null {
    const profile = selectedProfile ?? this.getWindowsProcessingProfile?.()
    if (!profile) {
      return null
    }

    return {
      profileId: profile.id,
      reason: profile.reason,
      hardware: profile.hardware,
      settings: {
        notesModel: profile.notesModel,
        dualSourceMode: profile.dualSourceMode,
        notesAfterTranscriptionOnly: profile.notesAfterTranscriptionOnly,
        serializeLocalProcessing: profile.serializeLocalProcessing,
        threadPolicy: profile.threadPolicy
      }
    }
  }

  private broadcastStatus(
    meetingId: string,
    status: SegmentationStatus,
    progress?: number,
    errorCode?: string,
    extras?: {
      userReason?: string
      memoryFailure?: MemoryFailure
      notesLayout?: 'v1' | 'v2'
      groupingFallback?: boolean
      interrupted?: true
    }
  ): void {
    if (status !== 'segmenting' && this.activeJobId === meetingId) {
      this.updateActivity(meetingId, null)
    }
    if (
      status === 'segmenting' &&
      typeof progress === 'number' &&
      typeof this.activeProgress === 'number'
    ) {
      progress = Math.max(progress, this.activeProgress)
    }
    this.activeProgress = progress
    const windows = BrowserWindow.getAllWindows()
    const payload: SegmentationStatusPayload = {
      meetingId,
      status,
      progress,
      errorCode,
      userReason: extras?.userReason,
      memoryFailure: status === 'failed' ? extras?.memoryFailure : undefined,
      notesLayout: extras?.notesLayout,
      groupingFallback: extras?.groupingFallback,
      interrupted: extras?.interrupted
    }
    for (const win of windows) {
      win.webContents.send('segmentation:status-changed', payload)
    }
  }

  private updateActivity(meetingId: string, activity: SegmentationActivity | null): void {
    if (this.activeJobId !== meetingId) return
    if (activity !== null && this.activeStatus !== 'segmenting') return
    if (this.activeActivity === activity) return

    this.activeActivity = activity
    const payload: SegmentationActivityPayload = { meetingId, activity }

    try {
      for (const win of BrowserWindow.getAllWindows()) {
        try {
          win.webContents.send('segmentation:activity-changed', payload)
        } catch (error) {
          console.warn('Failed to send segmentation activity update:', error)
        }
      }
    } catch (error) {
      console.warn('Failed to enumerate windows for segmentation activity update:', error)
    }
  }

  private async captureDirSnapshot(meetingId: string): Promise<SegmentationDirSnapshot> {
    const meetingDir = join(this.recordingsBaseDir, meetingId)
    const transcriptPath = join(meetingDir, 'transcript.json')
    const errorPath = join(meetingDir, 'segments.error')
    const [transcriptExists, segmentsExists, errorExists, existingError] = await Promise.all([
      this.fileExists(transcriptPath),
      this.fileExists(join(meetingDir, 'segments.json')),
      this.fileExists(errorPath),
      this.readErrorFile(errorPath)
    ])

    return {
      source: this.enqueueSource.get(meetingId) ?? 'unknown',
      files: {
        transcriptExists,
        transcriptEncrypted: transcriptExists && (await isEncrypted(transcriptPath)),
        segmentsExists,
        errorExists
      },
      retryCount: existingError?.retries ?? 0
    }
  }

  private async fileExists(path: string): Promise<boolean> {
    try {
      await access(path)
      return true
    } catch {
      return false
    }
  }
}
