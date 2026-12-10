// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { execFile as nodeExecFile } from 'node:child_process'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodePath from 'node:path'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { fileURLToPath as nodeFileURLToPath } from 'node:url'
import type { Disposable, JsonValue, OrcaWorkerApi } from 'orca/worker'
import type { ImageCopyErrorReason } from './protocol'
import { formatClockTime, getMessages } from './i18n'
import {
  IMAGE_GC_DEBOUNCE_MS,
  OPEN_MISS_MS,
  PANEL_SHOWN_WAIT_MS,
  STORAGE_KEY_COMPOSE,
  STORAGE_KEY_DRAFTS,
  STORAGE_KEY_UI_LOCALE,
  TOOLTIP_PREVIEW_CHARS,
  applyInbox,
  collectReferencedImageIds,
  countParked,
  fitStatusBarTitleOnlyUpdate,
  fitStatusBarUpdate,
  getDraftPreviewLabel,
  isInboxKey,
  isValidImageId,
  parseCompose,
  parseDrafts,
  parseInboxOp,
  parseUiLocale,
  pickLatest,
  type DraftsData,
  type InboxEntry,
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

interface WorkerNodePath {
  dirname(p: string): string
  join(...paths: string[]): string
  resolve(...paths: string[]): string
}

const path = nodePath as unknown as WorkerNodePath
const fileURLToPath = nodeFileURLToPath as unknown as (url: string) => string

export const PBCOPY_PATH = '/usr/bin/pbcopy'
export const OSASCRIPT_PATH = '/usr/bin/osascript'
export const PBCOPY_TIMEOUT_MS = 3000
export const OSASCRIPT_TIMEOUT_MS = 5000
export const OSASCRIPT_MAX_BUFFER_BYTES = 65536
export const ORCA_OPEN_TIMEOUT_MS = 5000
export const PANEL_PING_WAIT_MS = 400
export const CLIP_WRITE_SCRIPT = 'clip-write.js'
export const DEFAULT_PLUGIN_KEY = 'local.on-deck'

export const COMMAND_OPEN = 'ondeck.open'

const TOGGLE_RIGHT_SIDEBAR = { method: 'commands.run', params: { action: 'sidebar.right.toggle' } } as const

type StatusBarItemId = 'count'
type StatusBarIcon = 'edit' | 'info'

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
  pingWaitMs?: number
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
  | { status: 'ok'; view: DraftsData }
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

const SAFE_ERROR_CODE_REGEX = /^[A-Za-z0-9_.-]{1,64}$/

export const CLIP_WRITE_REASON_ALLOWLIST = [
  'invalid_args',
  'invalid_image',
  'tiff_failed',
  'bitmap_failed',
  'png_failed',
  'pasteboard_item_failed',
  'pasteboard_data_failed',
  'pasteboard_unavailable',
  'pasteboard_write_failed',
  'jxa_type_error',
  'jxa_syntax_error',
  'jxa_ref_error',
  'jxa_error'
] as const

export type ClipWriteReason = (typeof CLIP_WRITE_REASON_ALLOWLIST)[number]

const CLIP_WRITE_REASON_SET = new Set<string>(CLIP_WRITE_REASON_ALLOWLIST)
const CLIP_WRITE_REASON_PATTERN = CLIP_WRITE_REASON_ALLOWLIST.join('|')
const CLIP_WRITE_ERROR_PREFIX_REGEX = new RegExp(`Error:\\s*(${CLIP_WRITE_REASON_PATTERN})\\b`)
const CLIP_WRITE_WORD_REGEX = new RegExp(`\\b(${CLIP_WRITE_REASON_PATTERN})\\b`)

export function extractClipWriteReason(stderr: string | undefined): string | null {
  if (typeof stderr !== 'string' || stderr.length === 0) {
    return null
  }
  const prefixed = CLIP_WRITE_ERROR_PREFIX_REGEX.exec(stderr)
  if (prefixed && CLIP_WRITE_REASON_SET.has(prefixed[1])) {
    return prefixed[1]
  }
  const direct = CLIP_WRITE_WORD_REGEX.exec(stderr)
  if (direct && CLIP_WRITE_REASON_SET.has(direct[1])) {
    return direct[1]
  }
  if (/\bTypeError\b/.test(stderr)) {
    return 'jxa_type_error'
  }
  if (/\bSyntaxError\b/.test(stderr)) {
    return 'jxa_syntax_error'
  }
  if (/\bReferenceError\b/.test(stderr)) {
    return 'jxa_ref_error'
  }
  if (/execution error/i.test(stderr)) {
    return 'jxa_error'
  }
  return null
}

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

function isCapabilityDeniedError(error: unknown): boolean {
  if (extractErrorCode(error, '') === 'capability_denied') {
    return true
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.includes('capability_denied')) {
      return true
    }
  }
  if (typeof error === 'string' && error.includes('capability_denied')) {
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
    pingWaitMs: overrides?.pingWaitMs,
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
    let hasLoggedToggleDenied = false
    let cachedUiLocale: string | null = null
    let localeSeq = 0
    let lastShownVisibleSeq = 0
    let countLastLine: string | undefined = undefined
    let countTimer: TimerHandle | null = null
    let countTimerToken = 0
    let countRefreshSeq = 0
    let openCheckTimer: TimerHandle | null = null
    let openCheckToken = 0
    let pingProbeTimer: TimerHandle | null = null
    let pingProbeToken = 0
    let pingProbeResolve: ((visible: boolean) => void) | null = null
    let gcTimer: TimerHandle | null = null
    let gcToken = 0
    let gcTail: Promise<void> = Promise.resolve()
    let commandTail: Promise<void> = Promise.resolve()
    const pingWaitMs = deps.pingWaitMs ?? PANEL_PING_WAIT_MS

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

    const scriptsDir = path.resolve(deps.scriptsDir ?? resolveDefaultScriptsDir())
    const clipWriteScriptPath = path.join(scriptsDir, CLIP_WRITE_SCRIPT)

    function clearCountTimer(): void {
      if (countTimer !== null) {
        deps.clearTimeout(countTimer)
        countTimer = null
      }
      countTimerToken += 1
    }

    function clearOpenCheckTimer(): void {
      if (openCheckTimer !== null) {
        deps.clearTimeout(openCheckTimer)
        openCheckTimer = null
      }
      openCheckToken += 1
    }

    function settlePingProbe(visible: boolean): void {
      if (pingProbeTimer !== null) {
        deps.clearTimeout(pingProbeTimer)
        pingProbeTimer = null
      }
      pingProbeToken += 1
      const resolve = pingProbeResolve
      pingProbeResolve = null
      if (resolve) {
        resolve(visible)
      }
    }

    function clearGcTimer(): void {
      if (gcTimer !== null) {
        deps.clearTimeout(gcTimer)
        gcTimer = null
      }
      gcToken += 1
    }

    activeCleanup = () => {
      clearCountTimer()
      clearOpenCheckTimer()
      settlePingProbe(false)
      clearGcTimer()
      imageStore.dispose()
    }

    function currentLocale(): string {
      return cachedUiLocale ?? 'en'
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
            // Silently ignore unreadable legacy inbox entries without deleting or throwing.
            return null
          }
        })
      )
      const entries = settled.filter((entry): entry is InboxEntry => entry !== null)
      const view = applyInbox(parsedDrafts.data, entries)
      return { status: 'ok', view }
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
            // Abort GC if any legacy inbox entry cannot be read safely.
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
        const code = extractErrorCode(
          err,
          isInvalidParamsError(err) ? 'invalid_params' : 'update_error'
        )
        if (!isInvalidParamsError(err)) {
          orca.log(`statusBar update failed: id=${params.id} code=${code}`)
          return
        }

        // Clear countLastLine so a bad/stale Last segment can never freeze updates.
        countLastLine = undefined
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
            countLastLine
          )
        : msg.statusBar.countTooltipEmptySegments(openFailed, countLastLine)
    }

    async function refreshStatusBar(options?: {
      preloadedView?: DraftsData | null
    }): Promise<void> {
      if (disposed) return
      countRefreshSeq += 1
      const expectedSeq = countRefreshSeq

      let view: DraftsData | null
      if (options && 'preloadedView' in options) {
        view = options.preloadedView ?? null
      } else {
        const res = await readWorkerView()
        if (disposed) return
        view = res.status === 'ok' ? res.view : null
      }
      if (disposed) return
      if (countRefreshSeq !== expectedSeq) return
      if (countTimer !== null) return

      const locale = currentLocale()
      const msg = getMessages(locale)
      const count = view ? countParked(view) : 0

      await updateStatusBar({
        id: 'count',
        icon: 'edit',
        text: msg.statusBarText(count),
        tone: 'neutral',
        tooltipSegments: buildCountTooltipSegments(view, locale)
      })
    }

    async function showTemporaryCountResult(params: {
      icon: StatusBarIcon
      text: string
      tone: StatusBarTone
      tooltipSegments: readonly StatusBarTooltipSegment[]
      durationMs: number
    }): Promise<void> {
      if (disposed) return
      clearCountTimer()
      countRefreshSeq += 1
      const token = countTimerToken

      countTimer = deps.setTimeout(() => {
        if (disposed || countTimerToken !== token) return
        countTimer = null
        void refreshStatusBar()
      }, params.durationMs)

      await updateStatusBar({
        id: 'count',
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

        const env: Record<string, string | undefined> = { ...deps.getEnv() }
        delete env.ON_DECK_TEST_PASTEBOARD

        try {
          deps.execFile(
            OSASCRIPT_PATH,
            ['-l', 'JavaScript', clipWriteScriptPath, found.filePath],
            {
              timeout: OSASCRIPT_TIMEOUT_MS,
              maxBuffer: OSASCRIPT_MAX_BUFFER_BYTES,
              encoding: 'utf8',
              env
            },
            (error, stdout, stderr) => {
              if (error) {
                const reason = extractClipWriteReason(stderr)
                orca.log(
                  `imageCopy failed: ${formatExecError(error)}${reason ? ` reason=${reason}` : ''}`
                )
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
                    const rawReason =
                      'reason' in parsed ? (parsed as { reason?: unknown }).reason : undefined
                    const safeReason =
                      typeof rawReason === 'string' && CLIP_WRITE_REASON_SET.has(rawReason)
                        ? rawReason
                        : 'script_false'
                    orca.log(`imageCopy failed: reason=${safeReason}`)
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

    function logToggleDeniedOnce(): void {
      if (hasLoggedToggleDenied) return
      hasLoggedToggleDenied = true
      orca.log('toggle_denied')
    }

    function probePanelVisible(): Promise<boolean> {
      if (disposed) return Promise.resolve(false)
      settlePingProbe(false)
      return new Promise<boolean>((resolve) => {
        const token = ++pingProbeToken
        pingProbeResolve = resolve
        pingProbeTimer = deps.setTimeout(() => {
          if (pingProbeToken !== token) return
          settlePingProbe(false)
        }, pingWaitMs)

        try {
          orca.panels.post('ping', {})
        } catch (err) {
          orca.log(`ondeck.open ping failed: code=${extractErrorCode(err, 'post_error')}`)
          settlePingProbe(false)
        }
      })
    }

    async function toggleRightSidebar(): Promise<void> {
      if (disposed) return
      if (typeof orca.host.has === 'function' && !orca.host.has(TOGGLE_RIGHT_SIDEBAR.method)) {
        logToggleDeniedOnce()
        return
      }
      try {
        await orca.host.call(TOGGLE_RIGHT_SIDEBAR.method, TOGGLE_RIGHT_SIDEBAR.params)
      } catch (err) {
        if (isCapabilityDeniedError(err)) {
          logToggleDeniedOnce()
          return
        }
        orca.log(`ondeck.toggle failed: code=${extractErrorCode(err, 'toggle_error')}`)
      }
    }

    async function handleOpen(): Promise<void> {
      if (disposed) return
      clearOpenCheckTimer()

      const isVisible = await probePanelVisible()
      if (disposed) return

      if (isVisible) {
        await toggleRightSidebar()
        return
      }

      const seqAtStart = lastShownVisibleSeq
      const ok = await openPanel()
      if (disposed) return

      if (!ok) {
        openFailed = true
        clearCountTimer()
        await refreshStatusBar()
        return
      }

      openFailed = false
      try {
        orca.panels.post('ping', {})
      } catch (err) {
        orca.log(`ondeck.open ping failed: code=${extractErrorCode(err, 'post_error')}`)
      }

      if (lastShownVisibleSeq > seqAtStart) {
        countLastLine = undefined
        clearCountTimer()
        await refreshStatusBar()
        return
      }

      await refreshStatusBar()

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
          countLastLine = msg.statusBar.lastLine(
            formatClockTime(now),
            msg.statusBar.countOpenMissedLast
          )
          await showTemporaryCountResult({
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
        if (input && typeof input.visible === 'boolean') {
          if (pingProbeResolve !== null) {
            settlePingProbe(input.visible)
          }
          if (input.visible === true) {
            lastShownVisibleSeq += 1
            if (openCheckTimer !== null) {
              clearOpenCheckTimer()
              countLastLine = undefined
              clearCountTimer()
              void refreshStatusBar()
            }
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
