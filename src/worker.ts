// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { execFile as nodeExecFile } from 'node:child_process'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { randomBytes as nodeRandomBytes } from 'node:crypto'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeFsPromises from 'node:fs/promises'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodePath from 'node:path'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { fileURLToPath as nodeFileURLToPath } from 'node:url'
import type { Disposable, JsonValue, OrcaWorkerApi } from 'orca/worker'
import type { ImageCopyErrorReason } from './protocol'
import { formatClockTime, formatRelativeTime, getMessages } from './i18n'
import {
  COPY_PREVIEW_CHARS,
  IMAGE_GC_DEBOUNCE_MS,
  MAX_CLIPBOARD_BYTES,
  MAX_DRAFT_LENGTH,
  OPEN_MISS_MS,
  PANEL_SHOWN_WAIT_MS,
  RESULT_MS_OK,
  RESULT_MS_WARN,
  SCHEMA_VERSION,
  STORAGE_KEY_COMPOSE,
  STORAGE_KEY_DRAFTS,
  STORAGE_KEY_UI_LOCALE,
  TOOLTIP_PREVIEW_CHARS,
  applyInbox,
  collectReferencedImageIds,
  countParked,
  decidePark,
  decideParkImages,
  fitDraftsBudget,
  fitStatusBarTitleOnlyUpdate,
  fitStatusBarUpdate,
  formatImageSize,
  formatNumber,
  getCopyText,
  getDraftPreviewLabel,
  isInboxKey,
  isValidImageId,
  makeInboxKey,
  parseCompose,
  parseDrafts,
  parseInboxOp,
  parseUiLocale,
  pickLatest,
  truncatePreview,
  type DraftItem,
  type DraftsData,
  type InboxCopiedOp,
  type InboxEntry,
  type InboxParkOp,
  type StatusBarTone,
  type StatusBarTooltipSegment
} from './model'
import {
  createImageStore,
  getDefaultImagesDir,
  type ImageStore,
  type ImageStoreFsOps
} from './image-store'

declare const process: {
  readonly execPath: string
  readonly env: Record<string, string | undefined>
}

interface WorkerNodeFs {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  readFile(path: string): Promise<Uint8Array>
  unlink(path: string): Promise<void>
}

interface WorkerNodePath {
  readonly sep: string
  dirname(p: string): string
  join(...paths: string[]): string
  resolve(...paths: string[]): string
}

const randomBytes = nodeRandomBytes as unknown as (size: number) => Uint8Array
const fsPromises = nodeFsPromises as unknown as WorkerNodeFs
const path = nodePath as unknown as WorkerNodePath
const fileURLToPath = nodeFileURLToPath as unknown as (url: string) => string

export const PBCOPY_PATH = '/usr/bin/pbcopy'
export const PBPASTE_PATH = '/usr/bin/pbpaste'
export const OSASCRIPT_PATH = '/usr/bin/osascript'
export const PBCOPY_TIMEOUT_MS = 3000
export const PBPASTE_TIMEOUT_MS = 3000
export const OSASCRIPT_TIMEOUT_MS = 5000
export const OSASCRIPT_MAX_BUFFER_BYTES = 65536
export const ORCA_OPEN_TIMEOUT_MS = 5000
export const CLIP_READ_SCRIPT = 'clip-read.js'
export const CLIP_WRITE_SCRIPT = 'clip-write.js'
export const DEFAULT_PLUGIN_KEY = 'local.on-deck'

export const COMMAND_OPEN = 'ondeck.open'
export const COMMAND_PARK_CLIPBOARD = 'ondeck.parkClipboard'
export const COMMAND_COPY_LATEST = 'ondeck.copyLatest'

type StatusBarItemId = 'park' | 'copy' | 'count'
type StatusBarIcon = 'download' | 'copy' | 'edit' | 'check' | 'info' | 'warning'

export type TimerHandle = unknown

export interface ExecFileError {
  code?: string | number | null
  signal?: string | null
  killed?: boolean
  message?: string
}

export interface ExecFileOptions {
  timeout?: number
  maxBuffer?: number
  encoding?: string
  env?: Record<string, string | undefined>
}

export interface ExecFileStdin {
  on(event: 'error', listener: (err: ExecFileError) => void): unknown
  write?(chunk: string, encoding?: string): unknown
  end(chunk?: string, encoding?: string): unknown
}

export interface ExecFileChild {
  stdin?: ExecFileStdin | null
}

export type ExecFileCallback = (
  error: ExecFileError | null,
  stdout?: string,
  stderr?: string
) => void

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
  callback: ExecFileCallback
) => ExecFileChild | void

export interface WorkerDeps {
  execFile: ExecFileFn
  getExecPath: () => string
  /** Deprecated in v0.3: fallback locale is fixed to `'en'` (31 §6). Retained as optional for caller compatibility. */
  getSystemLocale?: () => string
  getEnv: () => Record<string, string | undefined>
  now: () => number
  setTimeout: (fn: () => void, ms: number) => TimerHandle
  clearTimeout: (handle: TimerHandle) => void
  pluginKey?: string
  imagesDir?: string
  scriptsDir?: string
  imageStoreFsOps?: Partial<ImageStoreFsOps>
}

export type WorkerModuleInstance = {
  default: (orca: OrcaWorkerApi) => Promise<void>
  deactivate: () => void
}

type ReadWorkerViewResult =
  | { status: 'ok'; drafts: DraftsData; view: DraftsData; entries: InboxEntry[] }
  | { status: 'error' }

type ReadClipboardResult =
  | { status: 'ok'; text: string }
  | { status: 'too_large' }
  | { status: 'error' }

type ClipReadResult =
  | { status: 'image'; w: number; h: number; bytes: number }
  | { status: 'none' }
  | { status: 'error' }

type CopyImageResult =
  | { ok: true }
  | { ok: false; reason: ImageCopyErrorReason }

const defaultDeps: WorkerDeps = {
  execFile: nodeExecFile as ExecFileFn,
  getExecPath: () => process.execPath,
  getEnv: () => process.env,
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as number)
}

/**
 * Resolves `<Orca.app>/Contents/Resources/bin/orca` from the Electron/Node
 * `execPath` by locating the outermost `.app/` bundle segment.
 * Returns `null` when `execPath` is not inside a macOS `.app` bundle.
 */
export function resolveOrcaCliPath(execPath: string): string | null {
  if (typeof execPath !== 'string' || execPath.length === 0) {
    return null
  }
  const marker = '.app/'
  const idx = execPath.indexOf(marker)
  if (idx <= 0 || execPath[idx - 1] === '/') {
    return null
  }
  const appBundle = execPath.slice(0, idx + 4)
  return `${appBundle}/Contents/Resources/bin/orca`
}

export function resolveDefaultScriptsDir(): string {
  const currentFile = fileURLToPath(import.meta.url)
  return path.resolve(path.dirname(currentFile), '..', 'scripts')
}

function bytesToHexLower(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

function resolvePluginKey(orca: OrcaWorkerApi, override?: string): string {
  if (typeof override === 'string' && override.length > 0) {
    return override
  }
  const runtime = orca as unknown as Record<string, unknown>
  if (typeof runtime.pluginKey === 'string' && runtime.pluginKey.length > 0) {
    return runtime.pluginKey
  }
  return DEFAULT_PLUGIN_KEY
}

function formatExecError(error: ExecFileError | null | undefined): string {
  if (!error) return 'unknown_error'
  const parts: string[] = []
  if (error.killed) {
    parts.push('timeout')
  }
  if (error.code !== undefined && error.code !== null && String(error.code).length > 0) {
    parts.push(`code=${String(error.code)}`)
  }
  if (typeof error.signal === 'string' && error.signal.length > 0) {
    parts.push(`signal=${error.signal}`)
  }
  return parts.length > 0 ? parts.join(' ') : 'unknown_error'
}

function isMaxBufferError(error: ExecFileError | null | undefined): boolean {
  if (!error) return false
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return true
  if (typeof error.message === 'string' && /maxBuffer/i.test(error.message)) return true
  return false
}

const SAFE_ERROR_CODE_REGEX = /^[A-Za-z0-9_.-]{1,64}$/

function extractErrorCode(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (code !== undefined && code !== null) {
      const str = String(code)
      if (SAFE_ERROR_CODE_REGEX.test(str)) {
        return str
      }
    }
  }
  return fallback
}

function isInvalidParamsError(error: unknown): boolean {
  if (extractErrorCode(error, '') === 'invalid_params') {
    return true
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.includes('invalid_params')) {
      return true
    }
  }
  if (typeof error === 'string' && error.includes('invalid_params')) {
    return true
  }
  return false
}

export function createWorker(overrides?: Partial<WorkerDeps>): WorkerModuleInstance {
  const deps: WorkerDeps = {
    execFile: overrides?.execFile ?? defaultDeps.execFile,
    getExecPath: overrides?.getExecPath ?? defaultDeps.getExecPath,
    getEnv: overrides?.getEnv ?? defaultDeps.getEnv,
    now: overrides?.now ?? defaultDeps.now,
    setTimeout: overrides?.setTimeout ?? defaultDeps.setTimeout,
    clearTimeout: overrides?.clearTimeout ?? defaultDeps.clearTimeout,
    pluginKey: overrides?.pluginKey,
    imagesDir: overrides?.imagesDir,
    scriptsDir: overrides?.scriptsDir,
    imageStoreFsOps: overrides?.imageStoreFsOps
  }

  let disposables: Disposable[] = []
  let activeCleanup: (() => void) | null = null
  let disposed = false

  function deactivate(): void {
    disposed = true
    const cleanup = activeCleanup
    activeCleanup = null
    if (cleanup) {
      try {
        cleanup()
      } catch {
        // Ignore cleanup errors during deactivation.
      }
    }
    const toDispose = disposables
    disposables = []
    for (const item of toDispose) {
      try {
        item.dispose()
      } catch {
        // Ignore cleanup errors during deactivation.
      }
    }
  }

  async function activate(orca: OrcaWorkerApi): Promise<void> {
    deactivate()
    disposed = false

    let openFailed = false
    let cachedUiLocale: string | null = null
    let localeSeq = 0
    let parkIdSeq = 0
    let copiedKeySeq = 0
    let lastShownVisibleSeq = 0
    let openCheckTimer: TimerHandle | null = null
    let openCheckToken = 0
    let gcTimer: TimerHandle | null = null
    let gcToken = 0
    let gcTail: Promise<void> = Promise.resolve()
    let commandTail: Promise<void> = Promise.resolve()

    const imageStore: ImageStore = createImageStore({
      dir: deps.imagesDir ?? getDefaultImagesDir(),
      now: deps.now,
      setTimeout: deps.setTimeout,
      clearTimeout: deps.clearTimeout,
      fsOps: deps.imageStoreFsOps,
      onError: ({ op, code }) => {
        orca.log(`${op} fs failed: code=${code}`)
      }
    })

    const imageStoreDirPrefix = imageStore.dir.endsWith(path.sep)
      ? imageStore.dir
      : `${imageStore.dir}${path.sep}`
    const workerFs: WorkerNodeFs = {
      mkdir: deps.imageStoreFsOps?.mkdir ?? ((p, opts) => fsPromises.mkdir(p, opts)),
      readFile: deps.imageStoreFsOps?.readFile ?? ((p) => fsPromises.readFile(p)),
      unlink: deps.imageStoreFsOps?.unlink ?? ((p) => fsPromises.unlink(p))
    }

    const scriptsDir = path.resolve(deps.scriptsDir ?? resolveDefaultScriptsDir())
    const clipReadScriptPath = path.join(scriptsDir, CLIP_READ_SCRIPT)
    const clipWriteScriptPath = path.join(scriptsDir, CLIP_WRITE_SCRIPT)

    function makeStagingPath(): string {
      const candidate = path.resolve(imageStore.dir, `${bytesToHexLower(randomBytes(16))}.png.tmp`)
      if (!candidate.startsWith(imageStoreDirPrefix)) {
        throw new Error('staging_path_outside_images_dir')
      }
      return candidate
    }

    async function safeUnlink(filePath: string): Promise<void> {
      if (!filePath.startsWith(imageStoreDirPrefix)) return
      try {
        await workerFs.unlink(filePath)
      } catch {
        // Ignore missing/already-removed staging or image files.
      }
    }

    async function cleanupSavedImage(imageId: string): Promise<void> {
      const found = await imageStore.findImageFile(imageId)
      if (found) {
        await safeUnlink(found.filePath)
      }
    }

    const lastLines: Record<StatusBarItemId, string | undefined> = {
      park: undefined,
      copy: undefined,
      count: undefined
    }

    const itemTimers: Record<StatusBarItemId, TimerHandle | null> = {
      park: null,
      copy: null,
      count: null
    }

    const itemTimerTokens: Record<StatusBarItemId, number> = {
      park: 0,
      copy: 0,
      count: 0
    }

    const itemRefreshSeq: Record<StatusBarItemId, number> = {
      park: 0,
      copy: 0,
      count: 0
    }

    function clearItemTimer(id: StatusBarItemId): void {
      const existing = itemTimers[id]
      if (existing !== null) {
        deps.clearTimeout(existing)
        itemTimers[id] = null
      }
      itemTimerTokens[id] += 1
    }

    function clearOpenCheckTimer(): void {
      if (openCheckTimer !== null) {
        deps.clearTimeout(openCheckTimer)
        openCheckTimer = null
      }
      openCheckToken += 1
    }

    function clearGcTimer(): void {
      if (gcTimer !== null) {
        deps.clearTimeout(gcTimer)
        gcTimer = null
      }
      gcToken += 1
    }

    activeCleanup = () => {
      clearItemTimer('park')
      clearItemTimer('copy')
      clearItemTimer('count')
      clearOpenCheckTimer()
      clearGcTimer()
      imageStore.dispose()
    }

    function currentLocale(): string {
      return cachedUiLocale ?? 'en'
    }

    function currentMessages() {
      return getMessages(currentLocale())
    }

    async function loadUiLocale(): Promise<void> {
      const seq = ++localeSeq
      try {
        const raw = await orca.storage.get(STORAGE_KEY_UI_LOCALE)
        if (disposed || seq !== localeSeq) return
        if (raw === null || raw === undefined) {
          cachedUiLocale = null
          return
        }
        const parsed = parseUiLocale(raw)
        cachedUiLocale = parsed.status === 'ok' ? parsed.data.locale : null
      } catch (err) {
        if (disposed || seq !== localeSeq) return
        cachedUiLocale = null
        orca.log(`uiLocale storage read failed: code=${extractErrorCode(err, 'read_error')}`)
      }
    }

    async function readWorkerView(): Promise<ReadWorkerViewResult> {
      let keys: string[]
      let rawDrafts: JsonValue | null
      try {
        ;[keys, rawDrafts] = await Promise.all([
          orca.storage.keys(),
          orca.storage.get(STORAGE_KEY_DRAFTS)
        ])
      } catch (err) {
        orca.log(`statusBar storage read failed: code=${extractErrorCode(err, 'read_error')}`)
        return { status: 'error' }
      }

      const keySet = new Set(keys)
      const draftsInput =
        rawDrafts === null && !keySet.has(STORAGE_KEY_DRAFTS) ? undefined : rawDrafts
      const parsedDrafts = parseDrafts(draftsInput)
      if (parsedDrafts.status === 'corrupt') {
        return { status: 'error' }
      }

      const inboxKeys = keys.filter(isInboxKey)
      const settled = await Promise.all(
        inboxKeys.map(async (key): Promise<InboxEntry | null> => {
          try {
            const raw = await orca.storage.get(key)
            const op = parseInboxOp(raw)
            return op ? { key, op } : null
          } catch {
            // Silently ignore unreadable inbox entries without deleting or throwing.
            return null
          }
        })
      )
      const entries = settled.filter((entry): entry is InboxEntry => entry !== null)
      const view = applyInbox(parsedDrafts.data, entries)
      return { status: 'ok', drafts: parsedDrafts.data, view, entries }
    }

    function runWorkerGarbageCollection(): Promise<void> {
      const task = async (): Promise<void> => {
        if (disposed) return
        let keys: string[]
        let rawDrafts: JsonValue | null
        let rawCompose: JsonValue | null
        try {
          ;[keys, rawDrafts, rawCompose] = await Promise.all([
            orca.storage.keys(),
            orca.storage.get(STORAGE_KEY_DRAFTS),
            orca.storage.get(STORAGE_KEY_COMPOSE)
          ])
        } catch {
          // Never run GC with incomplete storage state.
          return
        }
        if (disposed) return

        const keySet = new Set(keys)
        const draftsInput =
          rawDrafts === null && !keySet.has(STORAGE_KEY_DRAFTS) ? undefined : rawDrafts
        const composeInput =
          rawCompose === null && !keySet.has(STORAGE_KEY_COMPOSE) ? undefined : rawCompose
        const parsedDrafts = parseDrafts(draftsInput)
        const parsedCompose = parseCompose(composeInput)
        if (parsedDrafts.status === 'corrupt' || parsedCompose.status === 'corrupt') {
          // Never delete images while drafts or compose is corrupt and awaiting recovery.
          return
        }

        const inboxKeys = keys.filter(isInboxKey)
        const inboxEntries: InboxEntry[] = []
        for (const key of inboxKeys) {
          if (disposed) return
          let raw: JsonValue | null
          try {
            raw = await orca.storage.get(key)
          } catch {
            // Abort GC if any inbox entry cannot be read safely.
            return
          }
          const op = parseInboxOp(raw)
          if (op) {
            inboxEntries.push({ key, op })
          }
        }
        if (disposed) return

        const referencedIds = collectReferencedImageIds({
          drafts: parsedDrafts.data,
          compose: parsedCompose.data,
          inboxOps: inboxEntries
        })
        await imageStore.runGarbageCollection(referencedIds)
      }

      const run = gcTail.then(task, task)
      gcTail = run.then(
        () => undefined,
        () => undefined
      )
      return run
    }

    function scheduleGarbageCollection(): void {
      if (disposed) return
      clearGcTimer()
      const token = gcToken
      gcTimer = deps.setTimeout(() => {
        if (disposed || gcToken !== token) return
        gcTimer = null
        void runWorkerGarbageCollection()
      }, IMAGE_GC_DEBOUNCE_MS)
    }

    async function updateStatusBar(params: {
      id: StatusBarItemId
      icon: StatusBarIcon
      text: string
      tone: StatusBarTone
      tooltipSegments: readonly StatusBarTooltipSegment[]
    }): Promise<void> {
      if (disposed) return
      const payload = fitStatusBarUpdate(params)
      try {
        await orca.host.call('statusBar.update', payload)
      } catch (err) {
        const code = extractErrorCode(err, isInvalidParamsError(err) ? 'invalid_params' : 'update_error')
        if (!isInvalidParamsError(err)) {
          orca.log(`statusBar update failed: id=${params.id} code=${code}`)
          return
        }

        // Clear lastLines for this item so a bad/stale Last segment can never freeze updates.
        lastLines[params.id] = undefined
        orca.log(`statusBar update failed: id=${params.id} code=${code} retrying_title_only`)
        if (disposed) return

        const fallbackPayload = fitStatusBarTitleOnlyUpdate(params)
        try {
          await orca.host.call('statusBar.update', fallbackPayload)
        } catch (retryErr) {
          const retryCode = extractErrorCode(
            retryErr,
            isInvalidParamsError(retryErr) ? 'invalid_params' : 'update_error'
          )
          orca.log(`statusBar update retry failed: id=${params.id} code=${retryCode}`)
        }
      }
    }

    function buildCopyTooltipSegments(
      view: DraftsData | null,
      now: number,
      locale: string
    ): StatusBarTooltipSegment[] {
      const msg = getMessages(locale)
      const latest = view ? pickLatest(view) : null
      const latestInfo = latest
        ? (() => {
            const textPreview = truncatePreview(latest.text, TOOLTIP_PREVIEW_CHARS)
            const imageCount = latest.images?.length ?? 0
            return {
              preview:
                textPreview.length > 0 || imageCount === 0
                  ? textPreview
                  : msg.imageOnlyPreview,
              copiedAgo:
                latest.copiedAt !== undefined
                  ? formatRelativeTime(latest.copiedAt, now, locale)
                  : undefined,
              imageCount
            }
          })()
        : null
      return msg.statusBar.copyTooltipSegments(latestInfo, lastLines.copy)
    }

    function buildCountTooltipSegments(
      view: DraftsData | null,
      locale: string
    ): StatusBarTooltipSegment[] {
      const msg = getMessages(locale)
      const count = view ? countParked(view) : 0
      const latest = view ? pickLatest(view) : null
      return count > 0 && latest
        ? msg.statusBar.countTooltipWithDraftsSegments(
            count,
            getDraftPreviewLabel(latest, locale, TOOLTIP_PREVIEW_CHARS),
            openFailed,
            lastLines.count
          )
        : msg.statusBar.countTooltipEmptySegments(openFailed, lastLines.count)
    }

    async function refreshStatusBar(options?: {
      preloadedView?: DraftsData | null
      items?: readonly StatusBarItemId[]
    }): Promise<void> {
      if (disposed) return
      const targetIds: readonly StatusBarItemId[] = options?.items ?? ['park', 'copy', 'count']
      const expectedSeq: Partial<Record<StatusBarItemId, number>> = {}
      for (const id of targetIds) {
        itemRefreshSeq[id] += 1
        expectedSeq[id] = itemRefreshSeq[id]
      }

      let view: DraftsData | null
      if (options && 'preloadedView' in options) {
        view = options.preloadedView ?? null
      } else {
        const res = await readWorkerView()
        if (disposed) return
        view = res.status === 'ok' ? res.view : null
      }
      if (disposed) return

      const now = deps.now()
      const locale = currentLocale()
      const msg = getMessages(locale)
      const count = view ? countParked(view) : 0

      for (const id of targetIds) {
        if (disposed) return
        if (itemRefreshSeq[id] !== expectedSeq[id]) continue
        if (itemTimers[id] !== null) continue

        if (id === 'park') {
          await updateStatusBar({
            id: 'park',
            icon: 'download',
            text: msg.statusBar.parkLabel,
            tone: 'neutral',
            tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park)
          })
        } else if (id === 'copy') {
          await updateStatusBar({
            id: 'copy',
            icon: 'copy',
            text: msg.statusBar.copyLabel,
            tone: 'neutral',
            tooltipSegments: buildCopyTooltipSegments(view, now, locale)
          })
        } else if (id === 'count') {
          await updateStatusBar({
            id: 'count',
            icon: 'edit',
            text: msg.statusBarText(count),
            tone: 'neutral',
            tooltipSegments: buildCountTooltipSegments(view, locale)
          })
        }
      }
    }

    async function showTemporaryResult(
      id: StatusBarItemId,
      params: {
        icon: StatusBarIcon
        text: string
        tone: StatusBarTone
        tooltipSegments: readonly StatusBarTooltipSegment[]
        durationMs: number
      }
    ): Promise<void> {
      if (disposed) return
      clearItemTimer(id)
      itemRefreshSeq[id] += 1
      const token = itemTimerTokens[id]

      itemTimers[id] = deps.setTimeout(() => {
        if (disposed || itemTimerTokens[id] !== token) return
        itemTimers[id] = null
        void refreshStatusBar({ items: [id] })
      }, params.durationMs)

      await updateStatusBar({
        id,
        icon: params.icon,
        text: params.text,
        tone: params.tone,
        tooltipSegments: params.tooltipSegments
      })
    }

    function enqueueCommand<T>(task: () => Promise<T>): Promise<T> {
      const run = commandTail.then(task, task)
      commandTail = run.then(
        () => undefined,
        () => undefined
      )
      return run
    }

    function copyText(text: string): Promise<{ ok: boolean }> {
      return new Promise<{ ok: boolean }>((resolve) => {
        let settled = false
        const fail = (reason: string): void => {
          if (settled) return
          settled = true
          orca.log(`copy failed: ${reason} (len=${text.length})`)
          resolve({ ok: false })
        }
        const succeed = (): void => {
          if (settled) return
          settled = true
          resolve({ ok: true })
        }

        const env: Record<string, string | undefined> = {
          ...deps.getEnv(),
          LANG: 'en_US.UTF-8',
          LC_CTYPE: 'UTF-8'
        }

        let child: ExecFileChild | void
        try {
          child = deps.execFile(
            PBCOPY_PATH,
            [],
            { timeout: PBCOPY_TIMEOUT_MS, env },
            (error) => {
              if (error) {
                fail(formatExecError(error))
              } else {
                succeed()
              }
            }
          )
        } catch (err) {
          fail(formatExecError(err as ExecFileError))
          return
        }

        const stdin = child?.stdin
        if (!stdin) {
          if (!settled) {
            fail('missing_stdin')
          }
          return
        }

        try {
          stdin.on('error', (stdinErr) => {
            fail(`stdin_${formatExecError(stdinErr)}`)
          })
          stdin.end(text, 'utf8')
        } catch (err) {
          fail(`stdin_${formatExecError(err as ExecFileError)}`)
        }
      })
    }

    function readClipboard(): Promise<ReadClipboardResult> {
      return new Promise<ReadClipboardResult>((resolve) => {
        let settled = false
        const finish = (result: ReadClipboardResult): void => {
          if (settled) return
          settled = true
          resolve(result)
        }

        const env: Record<string, string | undefined> = {
          ...deps.getEnv(),
          LANG: 'en_US.UTF-8',
          LC_CTYPE: 'UTF-8'
        }

        try {
          deps.execFile(
            PBPASTE_PATH,
            ['-Prefer', 'txt'],
            {
              timeout: PBPASTE_TIMEOUT_MS,
              maxBuffer: MAX_CLIPBOARD_BYTES,
              encoding: 'utf8',
              env
            },
            (error, stdout) => {
              if (error) {
                if (isMaxBufferError(error)) {
                  orca.log(`pbpaste failed: maxBuffer (${formatExecError(error)})`)
                  finish({ status: 'too_large' })
                } else {
                  orca.log(`pbpaste failed: ${formatExecError(error)}`)
                  finish({ status: 'error' })
                }
              } else {
                finish({ status: 'ok', text: typeof stdout === 'string' ? stdout : '' })
              }
            }
          )
        } catch (err) {
          const execErr = err as ExecFileError
          if (isMaxBufferError(execErr)) {
            orca.log(`pbpaste failed: maxBuffer (${formatExecError(execErr)})`)
            finish({ status: 'too_large' })
          } else {
            orca.log(`pbpaste failed: ${formatExecError(execErr)}`)
            finish({ status: 'error' })
          }
        }
      })
    }

    function readClipboardImage(stagingPath: string): Promise<ClipReadResult> {
      return new Promise<ClipReadResult>((resolve) => {
        let settled = false
        const finish = (result: ClipReadResult): void => {
          if (settled) return
          settled = true
          resolve(result)
        }

        try {
          deps.execFile(
            OSASCRIPT_PATH,
            ['-l', 'JavaScript', clipReadScriptPath, stagingPath],
            {
              timeout: OSASCRIPT_TIMEOUT_MS,
              maxBuffer: OSASCRIPT_MAX_BUFFER_BYTES,
              encoding: 'utf8'
            },
            (error, stdout) => {
              if (error) {
                orca.log(`clip-read failed: ${formatExecError(error)}`)
                finish({ status: 'error' })
                return
              }
              const raw = typeof stdout === 'string' ? stdout.trim() : ''
              let parsed: unknown
              try {
                parsed = JSON.parse(raw)
              } catch {
                orca.log('clip-read failed: invalid_json')
                finish({ status: 'error' })
                return
              }
              if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
                orca.log('clip-read failed: invalid_json')
                finish({ status: 'error' })
                return
              }
              const rec = parsed as Record<string, unknown>
              if (rec.kind === 'none') {
                finish({ status: 'none' })
                return
              }
              if (
                rec.kind === 'image' &&
                typeof rec.w === 'number' &&
                Number.isFinite(rec.w) &&
                rec.w > 0 &&
                typeof rec.h === 'number' &&
                Number.isFinite(rec.h) &&
                rec.h > 0 &&
                typeof rec.bytes === 'number' &&
                Number.isFinite(rec.bytes) &&
                rec.bytes > 0
              ) {
                finish({
                  status: 'image',
                  w: Math.round(rec.w),
                  h: Math.round(rec.h),
                  bytes: Math.trunc(rec.bytes)
                })
                return
              }
              orca.log('clip-read failed: invalid_json')
              finish({ status: 'error' })
            }
          )
        } catch (err) {
          orca.log(`clip-read failed: ${formatExecError(err as ExecFileError)}`)
          finish({ status: 'error' })
        }
      })
    }

    async function copyImageById(id: unknown): Promise<CopyImageResult> {
      if (!isValidImageId(id)) {
        return { ok: false, reason: 'invalid_id' }
      }
      const found = await imageStore.findImageFile(id)
      if (!found) {
        return { ok: false, reason: 'missing' }
      }

      return new Promise<CopyImageResult>((resolve) => {
        let settled = false
        const finish = (result: CopyImageResult): void => {
          if (settled) return
          settled = true
          resolve(result)
        }

        try {
          deps.execFile(
            OSASCRIPT_PATH,
            ['-l', 'JavaScript', clipWriteScriptPath, found.filePath],
            {
              timeout: OSASCRIPT_TIMEOUT_MS,
              maxBuffer: OSASCRIPT_MAX_BUFFER_BYTES,
              encoding: 'utf8'
            },
            (error, stdout) => {
              if (error) {
                orca.log(`imageCopy failed: ${formatExecError(error)}`)
                finish({ ok: false, reason: 'copy_failed' })
                return
              }
              const raw = typeof stdout === 'string' ? stdout.trim() : ''
              if (raw.length > 0) {
                try {
                  const parsed = JSON.parse(raw) as unknown
                  if (
                    typeof parsed === 'object' &&
                    parsed !== null &&
                    'ok' in parsed &&
                    (parsed as { ok?: unknown }).ok === false
                  ) {
                    orca.log('imageCopy failed: script_false')
                    finish({ ok: false, reason: 'copy_failed' })
                    return
                  }
                } catch {
                  // Exit 0 without JSON payload still counts as success.
                }
              }
              finish({ ok: true })
            }
          )
        } catch (err) {
          orca.log(`imageCopy failed: ${formatExecError(err as ExecFileError)}`)
          finish({ ok: false, reason: 'copy_failed' })
        }
      })
    }

    function openPanel(): Promise<boolean> {
      const cliPath = resolveOrcaCliPath(deps.getExecPath())
      if (!cliPath) {
        orca.log('ondeck.open failed: cli_path_unresolved')
        return Promise.resolve(false)
      }

      const pluginKey = resolvePluginKey(orca, deps.pluginKey)
      const args = ['plugin', 'open', pluginKey, '--panel', 'drafts', '--json']

      return new Promise<boolean>((resolve) => {
        let settled = false
        const done = (ok: boolean, reason?: string): void => {
          if (settled) return
          settled = true
          if (!ok && reason) {
            orca.log(`ondeck.open failed: ${reason}`)
          }
          resolve(ok)
        }

        try {
          deps.execFile(cliPath, args, { timeout: ORCA_OPEN_TIMEOUT_MS }, (error) => {
            if (error) {
              done(false, formatExecError(error))
            } else {
              done(true)
            }
          })
        } catch (err) {
          done(false, formatExecError(err as ExecFileError))
        }
      })
    }

    function generateWorkerDraftId(
      view: DraftsData,
      entries: readonly InboxEntry[],
      now: number
    ): string {
      const existingIds = new Set<string>()
      for (const item of view.items) existingIds.add(item.id)
      for (const item of view.deleted) existingIds.add(item.id)
      for (const entry of entries) existingIds.add(entry.op.id)
      const ts = Math.trunc(now)
      while (true) {
        parkIdSeq += 1
        const candidate = `w-${ts}-${parkIdSeq}`
        if (!existingIds.has(candidate)) {
          return candidate
        }
      }
    }

    async function handleParkClipboard(): Promise<void> {
      if (disposed) return
      const readRes = await readWorkerView()
      if (disposed) return

      if (readRes.status !== 'ok') {
        const now = deps.now()
        const msg = currentMessages()
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.saveFailed
        )
        await showTemporaryResult('park', {
          icon: 'warning',
          text: msg.statusBar.parkResultLabels.failed,
          tone: 'danger',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      let stagingPath: string
      try {
        await workerFs.mkdir(imageStore.dir, { recursive: true })
        stagingPath = makeStagingPath()
      } catch (err) {
        orca.log(`clip-read prepare failed: code=${extractErrorCode(err, 'prepare_error')}`)
        if (disposed) return
        const now = deps.now()
        const msg = currentMessages()
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.readFailed
        )
        await showTemporaryResult('park', {
          icon: 'warning',
          text: msg.statusBar.parkResultLabels.failed,
          tone: 'danger',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      const clipImg = await readClipboardImage(stagingPath)
      if (disposed) {
        await safeUnlink(stagingPath)
        return
      }

      if (clipImg.status === 'error') {
        await safeUnlink(stagingPath)
        const now = deps.now()
        const msg = currentMessages()
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.readFailed
        )
        await showTemporaryResult('park', {
          icon: 'warning',
          text: msg.statusBar.parkResultLabels.failed,
          tone: 'danger',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      if (clipImg.status === 'image') {
        let stagingBuf: Uint8Array
        try {
          stagingBuf = await workerFs.readFile(stagingPath)
        } catch (err) {
          orca.log(`clip-read staging failed: code=${extractErrorCode(err, 'read_error')}`)
          if (disposed) return
          const now = deps.now()
          const msg = currentMessages()
          lastLines.park = msg.statusBar.lastLine(
            formatClockTime(now),
            msg.statusBar.parkLast.readFailed
          )
          await showTemporaryResult('park', {
            icon: 'warning',
            text: msg.statusBar.parkResultLabels.failed,
            tone: 'danger',
            tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
            durationMs: RESULT_MS_WARN
          })
          return
        } finally {
          await safeUnlink(stagingPath)
        }

        if (disposed) return
        const saved = await imageStore.saveImageBuffer(stagingBuf, {
          w: clipImg.w,
          h: clipImg.h
        })
        if (disposed) {
          if (saved.ok) {
            await cleanupSavedImage(saved.image.id)
          }
          return
        }

        const now = deps.now()
        const locale = currentLocale()
        const msg = getMessages(locale)

        if (!saved.ok) {
          if (saved.reason === 'too_big') {
            const bytes = saved.bytes ?? stagingBuf.byteLength
            lastLines.park = msg.statusBar.lastLine(
              formatClockTime(now),
              msg.statusBar.parkLast.imageTooBig(formatImageSize(bytes))
            )
            await showTemporaryResult('park', {
              icon: 'warning',
              text: msg.statusBar.parkResultLabels.imageTooBig,
              tone: 'warning',
              tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
              durationMs: RESULT_MS_WARN
            })
            return
          }

          if (saved.reason === 'full') {
            lastLines.park = msg.statusBar.lastLine(
              formatClockTime(now),
              msg.statusBar.parkLast.imagesFull
            )
            await showTemporaryResult('park', {
              icon: 'warning',
              text: msg.statusBar.parkResultLabels.imageTooBig,
              tone: 'warning',
              tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
              durationMs: RESULT_MS_WARN
            })
            return
          }

          orca.log(`parkClipboard image save failed: reason=${saved.reason}`)
          lastLines.park = msg.statusBar.lastLine(
            formatClockTime(now),
            msg.statusBar.parkLast.saveFailed
          )
          await showTemporaryResult('park', {
            icon: 'warning',
            text: msg.statusBar.parkResultLabels.failed,
            tone: 'danger',
            tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
            durationMs: RESULT_MS_WARN
          })
          return
        }

        const imgDecision = decideParkImages(readRes.view, [saved.image])
        if (imgDecision.kind === 'duplicate') {
          await cleanupSavedImage(saved.image.id)
          const ago = formatRelativeTime(imgDecision.existing.parkedAt, now, locale)
          lastLines.park = msg.statusBar.lastLine(
            formatClockTime(now),
            msg.statusBar.parkLast.duplicate(ago)
          )
          await showTemporaryResult('park', {
            icon: 'check',
            text: msg.statusBar.parkResultLabels.duplicate,
            tone: 'neutral',
            tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
            durationMs: RESULT_MS_OK
          })
          return
        }

        const id = generateWorkerDraftId(readRes.view, readRes.entries, now)
        const inboxKey = makeInboxKey(now, id)
        const parkOp: InboxParkOp = {
          v: SCHEMA_VERSION,
          op: 'park',
          id,
          text: '',
          images: [saved.image],
          at: now
        }

        const simulated = applyInbox(readRes.drafts, [
          ...readRes.entries,
          { key: inboxKey, op: parkOp }
        ])
        const budget = fitDraftsBudget(simulated)
        if (!budget.ok) {
          await cleanupSavedImage(saved.image.id)
          lastLines.park = msg.statusBar.lastLine(
            formatClockTime(now),
            msg.statusBar.parkLast.budgetFull
          )
          await showTemporaryResult('park', {
            icon: 'warning',
            text: msg.statusBar.parkResultLabels.failed,
            tone: 'danger',
            tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
            durationMs: RESULT_MS_WARN
          })
          return
        }

        try {
          await orca.storage.set(inboxKey, parkOp as unknown as JsonValue)
        } catch (err) {
          orca.log(
            `parkClipboard image storage write failed: code=${extractErrorCode(err, 'write_error')} (bytes=${saved.image.bytes})`
          )
          await cleanupSavedImage(saved.image.id)
          if (disposed) return
          lastLines.park = msg.statusBar.lastLine(
            formatClockTime(now),
            msg.statusBar.parkLast.saveFailed
          )
          await showTemporaryResult('park', {
            icon: 'warning',
            text: msg.statusBar.parkResultLabels.failed,
            tone: 'danger',
            tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
            durationMs: RESULT_MS_WARN
          })
          return
        }

        if (disposed) return
        const updatedView = applyInbox(readRes.view, [{ key: inboxKey, op: parkOp }])
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.parkedImage(
            saved.image.w,
            saved.image.h,
            formatImageSize(saved.image.bytes)
          )
        )
        await showTemporaryResult('park', {
          icon: 'check',
          text: msg.statusBar.parkResultLabels.parked,
          tone: 'success',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_OK
        })
        await refreshStatusBar({ preloadedView: updatedView, items: ['copy', 'count'] })
        return
      }

      // clipImg.status === 'none' -> clean up staging path if present and fall through to pbpaste text flow.
      await safeUnlink(stagingPath)

      const clip = await readClipboard()
      if (disposed) return

      const now = deps.now()
      const locale = currentLocale()
      const msg = getMessages(locale)

      if (clip.status === 'too_large') {
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.tooLarge(formatNumber(MAX_DRAFT_LENGTH))
        )
        await showTemporaryResult('park', {
          icon: 'warning',
          text: msg.statusBar.parkResultLabels.tooLong,
          tone: 'warning',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      if (clip.status === 'error') {
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.readFailed
        )
        await showTemporaryResult('park', {
          icon: 'warning',
          text: msg.statusBar.parkResultLabels.failed,
          tone: 'danger',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      const decision = decidePark(readRes.view, clip.text)
      if (decision.kind === 'no_text') {
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.noText
        )
        await showTemporaryResult('park', {
          icon: 'warning',
          text: msg.statusBar.parkResultLabels.noText,
          tone: 'warning',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      if (decision.kind === 'too_long') {
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.tooLong(
            formatNumber(decision.length),
            formatNumber(decision.max)
          )
        )
        await showTemporaryResult('park', {
          icon: 'warning',
          text: msg.statusBar.parkResultLabels.tooLong,
          tone: 'warning',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      if (decision.kind === 'duplicate') {
        const ago = formatRelativeTime(decision.existing.parkedAt, now, locale)
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.duplicate(ago)
        )
        await showTemporaryResult('park', {
          icon: 'check',
          text: msg.statusBar.parkResultLabels.duplicate,
          tone: 'neutral',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_OK
        })
        return
      }

      const id = generateWorkerDraftId(readRes.view, readRes.entries, now)
      const inboxKey = makeInboxKey(now, id)
      const parkOp: InboxParkOp = {
        v: SCHEMA_VERSION,
        op: 'park',
        id,
        text: decision.text,
        at: now
      }

      const simulated = applyInbox(readRes.drafts, [
        ...readRes.entries,
        { key: inboxKey, op: parkOp }
      ])
      const budget = fitDraftsBudget(simulated)
      if (!budget.ok) {
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.budgetFull
        )
        await showTemporaryResult('park', {
          icon: 'warning',
          text: msg.statusBar.parkResultLabels.failed,
          tone: 'danger',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      try {
        await orca.storage.set(inboxKey, parkOp as unknown as JsonValue)
      } catch (err) {
        orca.log(
          `parkClipboard storage write failed: code=${extractErrorCode(err, 'write_error')} (len=${decision.text.length})`
        )
        if (disposed) return
        lastLines.park = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.parkLast.saveFailed
        )
        await showTemporaryResult('park', {
          icon: 'warning',
          text: msg.statusBar.parkResultLabels.failed,
          tone: 'danger',
          tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      if (disposed) return
      const updatedView = applyInbox(readRes.view, [{ key: inboxKey, op: parkOp }])
      lastLines.park = msg.statusBar.lastLine(
        formatClockTime(now),
        msg.statusBar.parkLast.parked(truncatePreview(decision.text, COPY_PREVIEW_CHARS))
      )
      await showTemporaryResult('park', {
        icon: 'check',
        text: msg.statusBar.parkResultLabels.parked,
        tone: 'success',
        tooltipSegments: msg.statusBar.parkTooltipSegments(lastLines.park),
        durationMs: RESULT_MS_OK
      })
      await refreshStatusBar({ preloadedView: updatedView, items: ['copy', 'count'] })
    }

    async function writeCopiedInboxOp(
      readRes: Extract<ReadWorkerViewResult, { status: 'ok' }>,
      latest: DraftItem,
      now: number
    ): Promise<DraftsData> {
      const existingKeys = new Set(readRes.entries.map((entry) => entry.key))
      copiedKeySeq += 1
      let copiedKey = makeInboxKey(now, `${latest.id}-c${copiedKeySeq}`)
      while (existingKeys.has(copiedKey)) {
        copiedKeySeq += 1
        copiedKey = makeInboxKey(now, `${latest.id}-c${copiedKeySeq}`)
      }

      const copiedOp: InboxCopiedOp = {
        v: SCHEMA_VERSION,
        op: 'copied',
        id: latest.id,
        text: latest.text,
        at: now
      }

      let updatedView = readRes.view
      try {
        await orca.storage.set(copiedKey, copiedOp as unknown as JsonValue)
        updatedView = applyInbox(readRes.view, [{ key: copiedKey, op: copiedOp }])

        const staleCopiedKeys = readRes.entries
          .filter(
            (entry) =>
              entry.op.op === 'copied' && entry.op.id === latest.id && entry.key !== copiedKey
          )
          .map((entry) => entry.key)

        for (const oldKey of staleCopiedKeys) {
          if (disposed) break
          try {
            await orca.storage.delete(oldKey)
          } catch {
            // Panel may have already merged and deleted this key.
          }
        }
      } catch (err) {
        orca.log(`copied_mark_failed: code=${extractErrorCode(err, 'write_error')}`)
      }

      return updatedView
    }

    async function handleCopyLatest(): Promise<void> {
      if (disposed) return
      const readRes = await readWorkerView()
      if (disposed) return

      if (readRes.status !== 'ok') {
        const now = deps.now()
        const locale = currentLocale()
        const msg = getMessages(locale)
        lastLines.copy = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.copyLast.failed
        )
        await showTemporaryResult('copy', {
          icon: 'warning',
          text: msg.statusBar.copyResultLabels.failed,
          tone: 'danger',
          tooltipSegments: buildCopyTooltipSegments(null, now, locale),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      const latest = pickLatest(readRes.view)
      if (!latest) {
        const now = deps.now()
        const locale = currentLocale()
        const msg = getMessages(locale)
        lastLines.copy = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.copyLast.noDrafts
        )
        await showTemporaryResult('copy', {
          icon: 'info',
          text: msg.statusBar.copyResultLabels.noDrafts,
          tone: 'neutral',
          tooltipSegments: buildCopyTooltipSegments(readRes.view, now, locale),
          durationMs: RESULT_MS_OK
        })
        return
      }

      const imageCount = latest.images?.length ?? 0
      if (latest.text.length === 0 && imageCount > 0) {
        const firstImage = latest.images![0]
        const imgCopyRes = await copyImageById(firstImage.id)
        if (disposed) return

        const now = deps.now()
        const locale = currentLocale()
        const msg = getMessages(locale)

        if (!imgCopyRes.ok) {
          lastLines.copy = msg.statusBar.lastLine(
            formatClockTime(now),
            msg.statusBar.copyLast.copyImageFailed
          )
          await showTemporaryResult('copy', {
            icon: 'warning',
            text: msg.statusBar.copyResultLabels.failed,
            tone: 'danger',
            tooltipSegments: buildCopyTooltipSegments(readRes.view, now, locale),
            durationMs: RESULT_MS_WARN
          })
          return
        }

        const updatedView = await writeCopiedInboxOp(readRes, latest, now)
        if (disposed) return
        lastLines.copy = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.copyLast.copiedImage
        )
        await showTemporaryResult('copy', {
          icon: 'check',
          text: msg.statusBar.copyResultLabels.copied,
          tone: 'success',
          tooltipSegments: buildCopyTooltipSegments(updatedView, now, locale),
          durationMs: RESULT_MS_OK
        })
        return
      }

      const copyRes = await copyText(getCopyText(latest))
      if (disposed) return

      const now = deps.now()
      const locale = currentLocale()
      const msg = getMessages(locale)

      if (!copyRes.ok) {
        lastLines.copy = msg.statusBar.lastLine(
          formatClockTime(now),
          msg.statusBar.copyLast.failed
        )
        await showTemporaryResult('copy', {
          icon: 'warning',
          text: msg.statusBar.copyResultLabels.failed,
          tone: 'danger',
          tooltipSegments: buildCopyTooltipSegments(readRes.view, now, locale),
          durationMs: RESULT_MS_WARN
        })
        return
      }

      const updatedView = await writeCopiedInboxOp(readRes, latest, now)

      if (disposed) return
      lastLines.copy = msg.statusBar.lastLine(
        formatClockTime(now),
        imageCount > 0
          ? msg.statusBar.copyLast.copiedTextWithImages(
              truncatePreview(latest.text, COPY_PREVIEW_CHARS),
              imageCount
            )
          : msg.statusBar.copyLast.copied(truncatePreview(latest.text, COPY_PREVIEW_CHARS))
      )
      await showTemporaryResult('copy', {
        icon: 'check',
        text: msg.statusBar.copyResultLabels.copied,
        tone: 'success',
        tooltipSegments: buildCopyTooltipSegments(updatedView, now, locale),
        durationMs: RESULT_MS_OK
      })
    }

    async function handleOpen(): Promise<void> {
      if (disposed) return
      const seqAtStart = lastShownVisibleSeq
      clearOpenCheckTimer()

      const ok = await openPanel()
      if (disposed) return

      if (!ok) {
        openFailed = true
        clearItemTimer('count')
        await refreshStatusBar({ items: ['count'] })
        return
      }

      openFailed = false
      try {
        orca.panels.post('ping', {})
      } catch (err) {
        orca.log(`ondeck.open ping failed: code=${extractErrorCode(err, 'post_error')}`)
      }

      if (lastShownVisibleSeq > seqAtStart) {
        lastLines.count = undefined
        clearItemTimer('count')
        await refreshStatusBar({ items: ['count'] })
        return
      }

      await refreshStatusBar({ items: ['count'] })

      const token = ++openCheckToken
      openCheckTimer = deps.setTimeout(() => {
        if (disposed || openCheckToken !== token) return
        openCheckTimer = null
        void (async () => {
          const readRes = await readWorkerView()
          if (disposed || openCheckToken !== token) return
          const view = readRes.status === 'ok' ? readRes.view : null
          const now = deps.now()
          const locale = currentLocale()
          const msg = getMessages(locale)
          lastLines.count = msg.statusBar.lastLine(
            formatClockTime(now),
            msg.statusBar.countOpenMissedLast
          )
          await showTemporaryResult('count', {
            icon: 'info',
            text: msg.statusBar.countOpenMissedLabel,
            tone: 'warning',
            tooltipSegments: buildCountTooltipSegments(view, locale),
            durationMs: OPEN_MISS_MS
          })
        })()
      }, PANEL_SHOWN_WAIT_MS)
    }

    disposables.push(
      orca.panels.handle('copy', async (input) => {
        if (!input || typeof input.text !== 'string') {
          orca.log('copy failed: invalid_payload')
          return { ok: false }
        }
        return copyText(input.text)
      })
    )

    disposables.push(
      orca.panels.handle('shown', async (input) => {
        if (input && input.visible === true) {
          lastShownVisibleSeq += 1
          if (openCheckTimer !== null) {
            clearOpenCheckTimer()
            lastLines.count = undefined
            clearItemTimer('count')
            void refreshStatusBar({ items: ['count'] })
          }
        }
        return { ok: true }
      })
    )

    disposables.push(
      orca.panels.handle('imageWrite', async (input) => {
        const seq = typeof input?.seq === 'number' && Number.isFinite(input.seq) ? input.seq : -1
        const rawBytes =
          typeof input?.dataB64 === 'string' ? Math.floor((input.dataB64.length * 3) / 4) : 0
        try {
          const res = await imageStore.handleImageWrite(input)
          if (!res.ok) {
            const reportedBytes =
              typeof res.bytes === 'number' && Number.isFinite(res.bytes) ? res.bytes : rawBytes
            orca.log(
              `imageWrite failed: reason=${res.reason} seq=${seq} rawBytes=${reportedBytes}`
            )
          }
          return res
        } catch (err) {
          orca.log(
            `imageWrite failed: code=${extractErrorCode(err, 'unexpected_error')} seq=${seq} rawBytes=${rawBytes}`
          )
          throw err
        }
      })
    )

    disposables.push(
      orca.panels.handle('imageRead', async (input) => {
        const kind = input?.kind === 'thumb' || input?.kind === 'full' ? input.kind : 'unknown'
        const offset =
          typeof input?.offset === 'number' && Number.isFinite(input.offset) ? input.offset : -1
        try {
          const res = await imageStore.handleImageRead(input)
          if (!res.ok) {
            orca.log(`imageRead failed: reason=${res.reason} kind=${kind} offset=${offset}`)
          }
          return res
        } catch (err) {
          orca.log(
            `imageRead failed: code=${extractErrorCode(err, 'unexpected_error')} kind=${kind} offset=${offset}`
          )
          throw err
        }
      })
    )

    disposables.push(
      orca.panels.handle('thumbWrite', async (input) => {
        const rawBytes =
          typeof input?.dataB64 === 'string' ? Math.floor((input.dataB64.length * 3) / 4) : 0
        try {
          const res = await imageStore.handleThumbWrite(input)
          if (!res.ok) {
            orca.log(
              `thumbWrite failed: reason=${res.reason ?? 'write_failed'} rawBytes=${rawBytes}`
            )
          }
          return res
        } catch (err) {
          orca.log(
            `thumbWrite failed: code=${extractErrorCode(err, 'unexpected_error')} rawBytes=${rawBytes}`
          )
          throw err
        }
      })
    )

    disposables.push(
      orca.panels.handle('imageCopy', async (input) => {
        try {
          if (!input || !isValidImageId(input.id)) {
            orca.log('imageCopy failed: reason=invalid_id')
            return { ok: false, reason: 'invalid_id' as const }
          }
          const res = await copyImageById(input.id)
          if (!res.ok && res.reason !== 'copy_failed') {
            orca.log(`imageCopy failed: reason=${res.reason}`)
          }
          return res
        } catch (err) {
          orca.log(`imageCopy failed: code=${extractErrorCode(err, 'unexpected_error')}`)
          throw err
        }
      })
    )

    disposables.push(
      orca.commands.register(COMMAND_OPEN, () =>
        enqueueCommand(async () => {
          await handleOpen()
          return undefined
        })
      )
    )

    disposables.push(
      orca.commands.register(COMMAND_PARK_CLIPBOARD, () =>
        enqueueCommand(async () => {
          await handleParkClipboard()
          return undefined
        })
      )
    )

    disposables.push(
      orca.commands.register(COMMAND_COPY_LATEST, () =>
        enqueueCommand(async () => {
          await handleCopyLatest()
          return undefined
        })
      )
    )

    disposables.push(
      orca.storage.onDidChange((change) => {
        if (disposed) return
        if (!change || change.key === STORAGE_KEY_UI_LOCALE) {
          void loadUiLocale().then(() => refreshStatusBar())
          if (!change) {
            scheduleGarbageCollection()
          }
          return
        }
        if (change.key === STORAGE_KEY_DRAFTS || isInboxKey(change.key)) {
          void refreshStatusBar()
          scheduleGarbageCollection()
          return
        }
        if (change.key === STORAGE_KEY_COMPOSE) {
          scheduleGarbageCollection()
        }
      })
    )

    await loadUiLocale()
    await refreshStatusBar()
    await runWorkerGarbageCollection()
  }

  return { default: activate, deactivate }
}

const activeDeactivators: Array<() => void> = []

export default function activate(orca: OrcaWorkerApi): Promise<void> {
  const instance = createWorker()
  activeDeactivators.push(instance.deactivate)
  return instance.default(orca)
}

export function deactivate(): void {
  const toRun = activeDeactivators.splice(0, activeDeactivators.length)
  for (const fn of toRun) {
    fn()
  }
}
