// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { execFile as nodeExecFile } from 'node:child_process'
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import './protocol'
import { getMessages } from './i18n'
import {
  STORAGE_KEY_DRAFTS,
  TOOLTIP_PREVIEW_CHARS,
  countParked,
  getLatestDraft,
  parseDrafts,
  truncatePreview,
  type DraftsData
} from './model'

declare const process: {
  readonly execPath: string
  readonly env: Record<string, string | undefined>
}

export const PBCOPY_PATH = '/usr/bin/pbcopy'
export const PBCOPY_TIMEOUT_MS = 3000
export const ORCA_OPEN_TIMEOUT_MS = 5000
export const DEFAULT_PLUGIN_KEY = 'local.on-deck'

const STATUS_BAR_ITEM_ID = 'count'
const STATUS_BAR_ICON = 'edit' as const
const COMMAND_OPEN = 'ondeck.open'

export interface ExecFileError {
  code?: string | number | null
  signal?: string | null
  killed?: boolean
  message?: string
}

export interface ExecFileOptions {
  timeout?: number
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
  getSystemLocale: () => string
  getEnv: () => Record<string, string | undefined>
  pluginKey?: string
}

export type WorkerModuleInstance = {
  default: (orca: OrcaWorkerApi) => Promise<void>
  deactivate: () => void
}

const defaultDeps: WorkerDeps = {
  execFile: nodeExecFile as ExecFileFn,
  getExecPath: () => process.execPath,
  getSystemLocale: () => Intl.DateTimeFormat().resolvedOptions().locale,
  getEnv: () => process.env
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

function extractErrorCode(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (code !== undefined && code !== null && String(code).length > 0) {
      return String(code)
    }
  }
  return fallback
}

export function createWorker(overrides?: Partial<WorkerDeps>): WorkerModuleInstance {
  const deps: WorkerDeps = {
    execFile: overrides?.execFile ?? defaultDeps.execFile,
    getExecPath: overrides?.getExecPath ?? defaultDeps.getExecPath,
    getSystemLocale: overrides?.getSystemLocale ?? defaultDeps.getSystemLocale,
    getEnv: overrides?.getEnv ?? defaultDeps.getEnv,
    pluginKey: overrides?.pluginKey
  }

  let disposables: Disposable[] = []
  let disposed = false

  function deactivate(): void {
    disposed = true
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
    let refreshSeq = 0

    async function readDraftsSafe(): Promise<DraftsData | null> {
      try {
        const raw = await orca.storage.get(STORAGE_KEY_DRAFTS)
        if (raw === null || raw === undefined) {
          return null
        }
        const parsed = parseDrafts(raw)
        if (parsed.status === 'ok') {
          return parsed.data
        }
        return null
      } catch (err) {
        orca.log(`statusBar storage read failed: code=${extractErrorCode(err, 'read_error')}`)
        return null
      }
    }

    async function refreshStatusBar(): Promise<void> {
      if (disposed) return
      const seq = ++refreshSeq
      const drafts = await readDraftsSafe()
      if (disposed || seq !== refreshSeq) return

      const messages = getMessages(deps.getSystemLocale())
      const count = drafts ? countParked(drafts) : 0
      const latest = drafts ? getLatestDraft(drafts) : undefined

      const text = messages.statusBarText(count)
      const tooltip =
        count > 0 && latest
          ? messages.tooltipWithDrafts(
              count,
              truncatePreview(latest.text, TOOLTIP_PREVIEW_CHARS),
              openFailed
            )
          : messages.tooltipEmpty(openFailed)

      try {
        await orca.host.call('statusBar.update', {
          id: STATUS_BAR_ITEM_ID,
          icon: STATUS_BAR_ICON,
          text,
          tooltip
        })
      } catch (err) {
        orca.log(`statusBar update failed: code=${extractErrorCode(err, 'update_error')}`)
      }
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
      orca.commands.register(COMMAND_OPEN, async () => {
        const ok = await openPanel()
        openFailed = !ok
        await refreshStatusBar()
        return undefined
      })
    )

    disposables.push(
      orca.storage.onDidChange((change) => {
        if (!change || change.key === STORAGE_KEY_DRAFTS) {
          void refreshStatusBar()
        }
      })
    )

    await refreshStatusBar()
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
