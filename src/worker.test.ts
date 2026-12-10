// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { Buffer as NodeBufferCtor } from 'node:buffer'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeFsPromises from 'node:fs/promises'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeOs from 'node:os'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodePath from 'node:path'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { fileURLToPath as nodeFileURLToPath } from 'node:url'
import { Button, Stack, h, storage } from 'orca'
import type { JsonValue } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  hostError,
  mockHost as rawMockHost,
  mount,
  mountWorker,
  test,
  type MockHost,
  type MockHostOptions,
  type MockHostRefusal
} from 'orca/testing'
import manifest from '../orca-plugin.json' with { type: 'json' }
import * as workerMain from './worker'
import {
  CLIP_WRITE_REASON_ALLOWLIST,
  CLIP_WRITE_SCRIPT,
  COMMAND_OPEN,
  DEFAULT_PLUGIN_KEY,
  ORCA_OPEN_TIMEOUT_MS,
  OSASCRIPT_MAX_BUFFER_BYTES,
  OSASCRIPT_PATH,
  OSASCRIPT_TIMEOUT_MS,
  PANEL_PING_WAIT_MS,
  PBCOPY_PATH,
  PBCOPY_TIMEOUT_MS,
  createWorker as createRawWorker,
  extractClipWriteReason,
  resolveDefaultScriptsDir,
  resolveOrcaCliPath,
  type ExecFileChild,
  type ExecFileError,
  type ExecFileFn,
  type ExecFileOptions,
  type WorkerDeps
} from './worker'
import {
  IMAGE_GC_DEBOUNCE_MS,
  IMAGE_GC_GRACE_MS,
  IMAGE_READ_CHUNK_BYTES,
  IMAGE_UPLOAD_TIMEOUT_MS,
  IMAGE_WRITE_CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_TOTAL_BYTES,
  MAX_THUMB_BYTES,
  OPEN_MISS_MS,
  PANEL_SHOWN_WAIT_MS,
  STATUS_BAR_TEXT_MAX_LENGTH,
  STATUS_BAR_TOOLTIP_MAX_LENGTH,
  STATUS_BAR_VALID_ICON_SET,
  STATUS_BAR_VALID_TONE_SET,
  isValidDraftImage,
  type ComposeData,
  type DraftImage,
  type DraftsData,
  type InboxOp
} from './model'
import { computeSha256 } from './image-store'

declare const process: {
  readonly env: Record<string, string | undefined>
}

interface NodeBufferLike extends Uint8Array {
  toString(encoding?: 'base64' | 'utf8' | 'hex'): string
  subarray(start?: number, end?: number): NodeBufferLike
}

interface NodeBufferStatic {
  from(data: string, encoding: 'base64' | 'utf8' | 'hex'): NodeBufferLike
  from(data: readonly number[]): NodeBufferLike
  concat(list: readonly Uint8Array[]): NodeBufferLike
  alloc(size: number, fill?: number): NodeBufferLike
}

interface NodeFsPromises {
  mkdtemp(prefix: string): Promise<string>
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  readdir(path: string): Promise<string[]>
  readdir(
    path: string,
    options: { withFileTypes: true }
  ): Promise<Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>>
  readFile(path: string): Promise<NodeBufferLike>
  readFile(path: string, encoding: 'utf8'): Promise<string>
  writeFile(path: string, data: Uint8Array): Promise<void>
  unlink(path: string): Promise<void>
  utimes(path: string, atime: Date | number, mtime: Date | number): Promise<void>
  truncate(path: string, len: number): Promise<void>
}

const Buf = NodeBufferCtor as unknown as NodeBufferStatic
const fs = nodeFsPromises as unknown as NodeFsPromises
const os = nodeOs as unknown as { tmpdir(): string }
const path = nodePath as unknown as {
  join(...parts: string[]): string
  dirname(p: string): string
  basename(p: string): string
  relative(from: string, to: string): string
}
const fileURLToPath = nodeFileURLToPath as unknown as (url: string) => string

let currentTestImagesDir = ''
const allTestImagesDirs: string[] = []

beforeEach(async () => {
  currentTestImagesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ondeck-worker-test-'))
  allTestImagesDirs.push(currentTestImagesDir)
})

afterEach(async () => {
  const dir = currentTestImagesDir
  currentTestImagesDir = ''
  if (dir) {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

function createWorker(overrides?: Partial<WorkerDeps>) {
  return createRawWorker({
    imagesDir: overrides?.imagesDir ?? currentTestImagesDir,
    ...overrides
  })
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return true
      }
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function validateStatusBarUpdateParams(params: unknown): void {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw hostError('invalid_params', 'statusBar.update params must be an object')
  }
  const rec = params as Record<string, unknown>
  if (typeof rec.id !== 'string' || rec.id.length === 0) {
    throw hostError('invalid_params', 'statusBar.update id must be a non-empty string')
  }
  if (rec.text !== undefined) {
    if (typeof rec.text !== 'string' || rec.text.length > STATUS_BAR_TEXT_MAX_LENGTH) {
      throw hostError(
        'invalid_params',
        `statusBar.update text exceeds ${STATUS_BAR_TEXT_MAX_LENGTH} chars`
      )
    }
  }
  if (rec.tooltip !== undefined) {
    if (typeof rec.tooltip !== 'string' || rec.tooltip.length > STATUS_BAR_TOOLTIP_MAX_LENGTH) {
      throw hostError(
        'invalid_params',
        `statusBar.update tooltip exceeds ${STATUS_BAR_TOOLTIP_MAX_LENGTH} chars`
      )
    }
  }
  if (rec.icon !== undefined) {
    if (typeof rec.icon !== 'string' || !STATUS_BAR_VALID_ICON_SET.has(rec.icon)) {
      throw hostError('invalid_params', `statusBar.update invalid icon: ${String(rec.icon)}`)
    }
  }
  if (rec.tone !== undefined) {
    if (typeof rec.tone !== 'string' || !STATUS_BAR_VALID_TONE_SET.has(rec.tone)) {
      throw hostError('invalid_params', `statusBar.update invalid tone: ${String(rec.tone)}`)
    }
  }
}

function mockHost(options?: MockHostOptions): MockHost {
  const customStatusBarResult = options?.results?.['statusBar.update']
  const statusBarHandler = (params: unknown) => {
    validateStatusBarUpdateParams(params)
    if (typeof customStatusBarResult === 'function') {
      return (customStatusBarResult as (p: unknown) => unknown)(params)
    }
    if (customStatusBarResult !== undefined) {
      return customStatusBarResult
    }
    return { ok: true }
  }
  return rawMockHost({
    ...options,
    results: {
      ...(options?.results ?? {}),
      'statusBar.update': statusBarHandler
    }
  })
}

function lastTooltipSegment(tooltip?: string): string {
  assert.equal(typeof tooltip, 'string', 'expected status bar tooltip string')
  assert.equal(/[\r\n]/.test(tooltip!), false, `tooltip must be single-line: ${JSON.stringify(tooltip)}`)
  return tooltip!.split(' · ').at(-1) ?? ''
}

const ZH_UI_LOCALE: JsonValue = { v: 2, locale: 'zh-CN' }

function makeTestPng(size: number, width = 800, height = 600, fill = 0x2a): NodeBufferLike {
  const out = Buf.alloc(Math.max(24, size), fill)
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  for (let i = 0; i < sig.length; i += 1) {
    out[i] = sig[i]
  }
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  return out
}

function makeFakeDraftImage(id: string, bytes = 2048): DraftImage {
  return {
    id,
    mime: 'image/png',
    bytes,
    w: 640,
    h: 480,
    sha256: id.repeat(2)
  }
}

interface RecordedCall {
  file: string
  args: readonly string[]
  options: ExecFileOptions
  stdinBytes: Uint8Array
  stdinText: string
}

interface StatusBarUpdateParams {
  id: string
  icon?: string
  text?: string
  tone?: string
  tooltip?: string
}

type ExecBehavior =
  | {
      kind: 'ok'
      stdout?: string
      stderr?: string
      delayMs?: number
      onExec?: (args: readonly string[]) => Promise<void> | void
    }
  | {
      kind: 'error'
      error: ExecFileError
      stdout?: string
      stderr?: string
      onExec?: (args: readonly string[]) => Promise<void> | void
    }
  | { kind: 'stdin-error'; error: ExecFileError }
  | {
      kind: 'deferred'
      resolveWith?: { stdout?: string; stderr?: string; error?: ExecFileError | null }
    }

const DEFAULT_EXEC_PATH = '/Applications/Orca.app/Contents/MacOS/Orca'
const EXPECTED_CLI_PATH = '/Applications/Orca.app/Contents/Resources/bin/orca'
const DESKTOP_EXEC_PATH =
  '/Users/xuepengfei/Desktop/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper'
const DESKTOP_CLI_PATH = '/Users/xuepengfei/Desktop/Orca.app/Contents/Resources/bin/orca'

const ALLOWED_BINARIES = new Set<string>([
  PBCOPY_PATH,
  OSASCRIPT_PATH,
  EXPECTED_CLI_PATH,
  DESKTOP_CLI_PATH
])

// Collected across all tests for Y-07 global invariants (ZERO storage writes & strict 3-binary subset).
const allRecordedCalls: RecordedCall[] = []
const allSensitiveStrings: string[] = []
const allWorkerAudits: Array<{
  name: string
  host: MockHost
  externalSetKeys: readonly string[]
  logs: readonly string[]
  refusals: readonly MockHostRefusal[]
  allowToggleDeniedRefusals?: boolean
}> = []

async function triggerOpenAndExpireProbe(
  worker: { command(commandId: string): Promise<unknown> },
  clock: FakeClock
): Promise<unknown> {
  const pending = worker.command(COMMAND_OPEN)
  await flushMicrotasks()
  await clock.advance(PANEL_PING_WAIT_MS)
  return await pending
}

async function flushMicrotasks(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

class FakeClock {
  private currentTime: number
  private nextId = 1
  private timers = new Map<number, { fireAt: number; fn: () => void }>()

  constructor(initialTime = new Date(2026, 11, 10, 14, 2, 0).getTime()) {
    this.currentTime = initialTime
  }

  now = (): number => this.currentTime

  setTimeout = (fn: () => void, ms: number): number => {
    const id = this.nextId++
    this.timers.set(id, { fireAt: this.currentTime + Math.max(0, ms), fn })
    return id
  }

  clearTimeout = (handle: unknown): void => {
    this.timers.delete(handle as number)
  }

  pendingCount(): number {
    return this.timers.size
  }

  setNow(timestamp: number): void {
    this.currentTime = timestamp
  }

  async advance(ms: number): Promise<void> {
    const target = this.currentTime + ms
    while (true) {
      let earliestId: number | null = null
      let earliestFireAt = Infinity
      for (const [id, entry] of this.timers.entries()) {
        if (entry.fireAt <= target && entry.fireAt < earliestFireAt) {
          earliestFireAt = entry.fireAt
          earliestId = id
        }
      }
      if (earliestId === null) {
        this.currentTime = target
        await flushMicrotasks()
        return
      }
      const entry = this.timers.get(earliestId)!
      this.timers.delete(earliestId)
      this.currentTime = entry.fireAt
      entry.fn()
      await flushMicrotasks()
    }
  }
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0
  for (const chunk of chunks) {
    total += chunk.length
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function createExecDouble(
  behaviors: ExecBehavior[] = [{ kind: 'ok' }]
): {
  execFile: ExecFileFn
  calls: RecordedCall[]
  releaseDeferred: (index?: number, override?: { stdout?: string; error?: ExecFileError | null }) => void
} {
  const calls: RecordedCall[] = []
  const deferredCallbacks: Array<
    (override?: { stdout?: string; error?: ExecFileError | null }) => void
  > = []
  let index = 0
  const encoder = new TextEncoder()
  const decoder = new TextDecoder('utf-8', { fatal: true })

  const execFile: ExecFileFn = (file, args, execOptions, callback): ExecFileChild => {
    const chunks: Uint8Array[] = []
    const errorListeners: Array<(err: ExecFileError) => void> = []

    const record: RecordedCall = {
      file,
      args: [...args],
      options: { ...execOptions, env: execOptions.env ? { ...execOptions.env } : undefined },
      stdinBytes: new Uint8Array(0),
      stdinText: ''
    }
    calls.push(record)
    allRecordedCalls.push(record)

    const behavior = behaviors[Math.min(index, behaviors.length - 1)] ?? { kind: 'ok' }
    index += 1

    const finalizeStdin = (): void => {
      record.stdinBytes = concatBytes(chunks)
      record.stdinText = decoder.decode(record.stdinBytes)
    }

    const triggerCompletion = (): void => {
      if (behavior.kind === 'deferred') {
        deferredCallbacks.push((override) => {
          const err = override?.error ?? behavior.resolveWith?.error ?? null
          const out = override?.stdout ?? behavior.resolveWith?.stdout ?? ''
          callback(err, out, '')
        })
        return
      }
      queueMicrotask(() => {
        const finish = (): void => {
          if (behavior.kind === 'ok') {
            callback(null, behavior.stdout ?? '', behavior.stderr ?? '')
          } else if (behavior.kind === 'error') {
            callback(behavior.error, behavior.stdout ?? '', behavior.stderr ?? '')
          } else if (behavior.kind === 'stdin-error') {
            for (const listener of errorListeners) {
              listener(behavior.error)
            }
          }
        }
        if ((behavior.kind === 'ok' || behavior.kind === 'error') && behavior.onExec) {
          Promise.resolve(behavior.onExec(record.args)).then(finish, (err) => {
            callback(err as ExecFileError, '', '')
          })
        } else {
          finish()
        }
      })
    }

    if (file !== PBCOPY_PATH) {
      triggerCompletion()
      return { stdin: null }
    }

    return {
      stdin: {
        on(event, listener) {
          if (event === 'error') {
            errorListeners.push(listener)
          }
        },
        write(chunk, encoding) {
          assert.equal(encoding, 'utf8')
          chunks.push(encoder.encode(chunk))
        },
        end(chunk, encoding) {
          if (typeof chunk === 'string') {
            assert.equal(encoding, 'utf8')
            chunks.push(encoder.encode(chunk))
          }
          finalizeStdin()
          triggerCompletion()
        }
      }
    }
  }

  return {
    execFile,
    calls,
    releaseDeferred(deferredIndex = 0, override) {
      const fn = deferredCallbacks[deferredIndex]
      assert.ok(fn, `expected deferred execFile callback at index ${deferredIndex}`)
      fn(override)
    }
  }
}

function getStatusBarUpdates(host: MockHost): StatusBarUpdateParams[] {
  return host.callsOf('statusBar.update') as StatusBarUpdateParams[]
}

function getStatusBarUpdatesById(host: MockHost, id: 'count'): StatusBarUpdateParams[] {
  return getStatusBarUpdates(host).filter((u) => u.id === id)
}

function getLatestStatusBarById(host: MockHost, id: 'count'): StatusBarUpdateParams {
  const updates = getStatusBarUpdatesById(host, id)
  assert.ok(updates.length > 0, `expected at least one statusBar.update call for "${id}"`)
  return updates[updates.length - 1]
}

async function waitForStatusBarPredicate(
  host: MockHost,
  predicate: (updates: StatusBarUpdateParams[]) => boolean,
  label: string
): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    if (predicate(getStatusBarUpdates(host))) {
      return
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`Timed out waiting for statusBar condition: ${label}`)
}

function toJsonDrafts(drafts: DraftsData): JsonValue {
  return drafts as unknown as JsonValue
}

function toJsonInbox(op: InboxOp): JsonValue {
  return op as unknown as JsonValue
}

const ZH_GROUP_HINT = '群聊房间里打不开，到工作区或一对一聊天里点'
const EN_GROUP_HINT = 'Opens in workspaces, 1:1 chats'

describe('On Deck worker v0.1.0 compatibility (W-01 ~ W-10, W-13)', () => {
  test('W-01: copy invokes /usr/bin/pbcopy with empty args, no shell, 3s timeout, exact UTF-8 stdin, returns { ok: true }', async () => {
    const double = createExecDouble([{ kind: 'ok' }])
    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        getEnv: () => ({ PATH: '/usr/bin' })
      }),
      { host }
    )

    const payload = '中文\n😀\tx'
    const res = await worker.request('copy', { text: payload })

    assert.deepEqual(res, { ok: true })
    assert.equal(double.calls.length, 1)
    const call = double.calls[0]
    assert.equal(call.file, PBCOPY_PATH)
    assert.deepEqual(call.args, [])
    assert.equal(call.options.timeout, PBCOPY_TIMEOUT_MS)
    assert.notEqual((call.options as Record<string, unknown>).shell, true)
    assert.equal('shell' in (call.options as Record<string, unknown>), false)
    assert.deepEqual(call.stdinBytes, new TextEncoder().encode(payload))
    assert.equal(call.stdinText, payload)

    allWorkerAudits.push({
      name: 'W-01',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W-02: copy returns { ok: false } on exit 1, ENOENT, timeout, stdin error, and invalid payload with reason log and ZERO draft text', async () => {
    const secretDraft = 'TOP_SECRET_DRAFT_CONTENT_98765_中文秘密'
    allSensitiveStrings.push(secretDraft, 'TOP_SECRET_DRAFT_CONTENT_98765', '中文秘密')
    const cases: Array<{ label: string; behavior: ExecBehavior; expectedPattern: RegExp }> = [
      { label: 'exit 1', behavior: { kind: 'error', error: { code: 1 } }, expectedPattern: /code=1/ },
      {
        label: 'ENOENT',
        behavior: { kind: 'error', error: { code: 'ENOENT' } },
        expectedPattern: /code=ENOENT/
      },
      {
        label: 'timeout',
        behavior: { kind: 'error', error: { killed: true, signal: 'SIGTERM', code: null } },
        expectedPattern: /timeout/
      },
      {
        label: 'stdin EPIPE',
        behavior: { kind: 'stdin-error', error: { code: 'EPIPE' } },
        expectedPattern: /EPIPE/
      }
    ]

    for (const tc of cases) {
      const double = createExecDouble([tc.behavior])
      const host = mockHost({ capabilities: ['storage:own'] })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getSystemLocale: () => 'zh-CN',
          getEnv: () => ({})
        }),
        { host }
      )

      const res = await worker.request('copy', { text: secretDraft })
      assert.deepEqual(res, { ok: false }, `case ${tc.label} should return { ok: false }`)
      assert.ok(worker.logs.length >= 1, `case ${tc.label} should log a reason`)
      const combinedLogs = worker.logs.join('\n')
      assert.match(combinedLogs, tc.expectedPattern)
      assert.equal(combinedLogs.includes(secretDraft), false)
      assert.equal(combinedLogs.includes('TOP_SECRET'), false)
      assert.equal(combinedLogs.includes('中文秘密'), false)

      allWorkerAudits.push({
        name: `W-02:${tc.label}`,
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    const double = createExecDouble([{ kind: 'ok' }])
    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN'
      }),
      { host }
    )
    const badRes = await worker.request('copy', { text: 123 as unknown as string })
    assert.deepEqual(badRes, { ok: false })
    assert.equal(double.calls.length, 0)
    assert.ok(worker.logs.some((line) => line.includes('invalid_payload')))
    allWorkerAudits.push({
      name: 'W-02:invalid_payload',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W-03: copy passes shell metacharacters verbatim via stdin with args []', async () => {
    const payloads = ['$(touch /tmp/x)', '`id`', "'; rm -rf ~'", '--help']
    const double = createExecDouble(payloads.map(() => ({ kind: 'ok' as const })))
    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        getEnv: () => ({})
      }),
      { host }
    )

    for (let i = 0; i < payloads.length; i += 1) {
      const payload = payloads[i]
      const res = await worker.request('copy', { text: payload })
      assert.deepEqual(res, { ok: true })
      const call = double.calls[i]
      assert.equal(call.file, PBCOPY_PATH)
      assert.deepEqual(call.args, [])
      assert.equal(call.stdinText, payload)
      assert.deepEqual(call.stdinBytes, new TextEncoder().encode(payload))
    }

    allWorkerAudits.push({
      name: 'W-03',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W-04: copy explicitly sets LANG=en_US.UTF-8 and LC_CTYPE=UTF-8 even when missing or non-UTF-8 in env', async () => {
    const double1 = createExecDouble([{ kind: 'ok' }])
    const host1 = mockHost({ capabilities: ['storage:own'] })
    const worker1 = await mountWorker(
      createWorker({
        execFile: double1.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        getEnv: () => ({ PATH: '/usr/bin:/bin' })
      }),
      { host: host1 }
    )

    await worker1.request('copy', { text: '你好 🚀' })
    assert.equal(double1.calls.length, 1)
    assert.equal(double1.calls[0].options.env?.LANG, 'en_US.UTF-8')
    assert.equal(double1.calls[0].options.env?.LC_CTYPE, 'UTF-8')
    assert.equal(double1.calls[0].options.env?.PATH, '/usr/bin:/bin')

    allWorkerAudits.push({
      name: 'W-04:missing',
      host: host1,
      externalSetKeys: [],
      logs: [...worker1.logs],
      refusals: [...worker1.refusals]
    })
    await worker1.deactivate()

    const double2 = createExecDouble([{ kind: 'ok' }])
    const host2 = mockHost({ capabilities: ['storage:own'] })
    const worker2 = await mountWorker(
      createWorker({
        execFile: double2.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        getEnv: () => ({ LANG: 'C', LC_CTYPE: 'POSIX' })
      }),
      { host: host2 }
    )

    await worker2.request('copy', { text: '你好 🚀' })
    assert.equal(double2.calls[0].options.env?.LANG, 'en_US.UTF-8')
    assert.equal(double2.calls[0].options.env?.LC_CTYPE, 'UTF-8')

    allWorkerAudits.push({
      name: 'W-04:override',
      host: host2,
      externalSetKeys: [],
      logs: [...worker2.logs],
      refusals: [...worker2.refusals]
    })
    await worker2.deactivate()
  })

  test('W-05: status bar displays icon-only for empty/corrupt/read-error and "3 on deck" with latest-by-parkedAt 24-char preview', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 10, 0).getTime())

    // 1) Empty storage (with zh-CN uiLocale)
    const hostEmpty = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE }
    })
    const workerEmpty = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host: hostEmpty }
    )
    assert.deepEqual(getLatestStatusBarById(hostEmpty, 'count'), {
      id: 'count',
      icon: 'edit',
      text: '',
      tone: 'neutral',
      tooltip: `On Deck · 还没有停放的草稿 · ${ZH_GROUP_HINT}`
    })
    allWorkerAudits.push({
      name: 'W-05:empty',
      host: hostEmpty,
      externalSetKeys: [],
      logs: [...workerEmpty.logs],
      refusals: [...workerEmpty.refusals]
    })
    await workerEmpty.deactivate()

    // 2) 3 items (2 copied), plus 1 deleted item (excluded); latest by parkedAt != highest updatedAt
    const longLatestText =
      '检查 skills 目录的\n链接以后把 261209 文档里的待办全部整理成清单发给我😀'
    const copiedAtMs = clock.now() - 9 * 60_000
    const draftsData: DraftsData = {
      v: 1,
      items: [
        {
          id: 'd-old-but-edited',
          text: '旧草稿但是刚刚编辑过',
          parkedAt: 1000,
          updatedAt: 9999,
          copiedAt: 5000
        },
        {
          id: 'd-latest-parked',
          text: longLatestText,
          parkedAt: 3000,
          updatedAt: 3000,
          copiedAt: copiedAtMs
        },
        {
          id: 'd-middle',
          text: '中间停放的一条草稿',
          parkedAt: 2000,
          updatedAt: 2000
        }
      ],
      deleted: [
        {
          id: 'd-deleted',
          text: '已删除的不计入总数',
          parkedAt: 9000,
          deletedAt: 9500
        }
      ]
    }
    const hostThree = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE, drafts: toJsonDrafts(draftsData) }
    })
    const workerThree = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host: hostThree }
    )
    assert.deepEqual(getLatestStatusBarById(hostThree, 'count'), {
      id: 'count',
      icon: 'edit',
      text: '3 on deck',
      tone: 'neutral',
      tooltip: `3 条草稿停放中 · 最新：检查 skills 目录的 链接以后把 2612… · ${ZH_GROUP_HINT}`
    })
    allWorkerAudits.push({
      name: 'W-05:three',
      host: hostThree,
      externalSetKeys: [],
      logs: [...workerThree.logs],
      refusals: [...workerThree.refusals]
    })
    await workerThree.deactivate()

    // 3) Corrupt drafts value -> treated as 0 drafts, NO backup / write from worker
    const hostCorrupt = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE, drafts: { v: 99, bad: true } }
    })
    const workerCorrupt = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host: hostCorrupt }
    )
    assert.deepEqual(getLatestStatusBarById(hostCorrupt, 'count'), {
      id: 'count',
      icon: 'edit',
      text: '',
      tone: 'neutral',
      tooltip: `On Deck · 还没有停放的草稿 · ${ZH_GROUP_HINT}`
    })
    assert.deepEqual(hostCorrupt.data().storage, {
      uiLocale: ZH_UI_LOCALE,
      drafts: { v: 99, bad: true }
    })
    allWorkerAudits.push({
      name: 'W-05:corrupt',
      host: hostCorrupt,
      externalSetKeys: [],
      logs: [...workerCorrupt.logs],
      refusals: [...workerCorrupt.refusals]
    })
    await workerCorrupt.deactivate()

    // 4) Storage read failure -> treated as 0 drafts, fixed 'en' fallback when uiLocale unreadable, no throw, no writes
    const hostErr = mockHost({
      capabilities: ['storage:own'],
      results: {
        'storage.get': () => {
          throw hostError('unavailable', 'store offline')
        }
      }
    })
    const workerErr = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getEnv: () => ({ LANG: 'zh_CN.UTF-8' }),
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host: hostErr }
    )
    assert.deepEqual(getLatestStatusBarById(hostErr, 'count'), {
      id: 'count',
      icon: 'edit',
      text: '',
      tone: 'neutral',
      tooltip: `On Deck · No drafts parked · ${EN_GROUP_HINT}`
    })
    allWorkerAudits.push({
      name: 'W-05:read-error',
      host: hostErr,
      externalSetKeys: [],
      logs: [...workerErr.logs],
      refusals: [...workerErr.refusals]
    })
    await workerErr.deactivate()
  })

  test('W-06: storage.onDidChange updates status bar live when panel writes drafts without restarting worker', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN'
      }),
      { host }
    )

    assert.equal(getLatestStatusBarById(host, 'count').text, '')

    const firstDrafts: DraftsData = {
      v: 1,
      items: [{ id: 'd1', text: '第一条停放草稿', parkedAt: 100, updatedAt: 100 }],
      deleted: []
    }
    const secondDrafts: DraftsData = {
      v: 1,
      items: [
        { id: 'd2', text: '第二条更新的草稿', parkedAt: 200, updatedAt: 200 },
        { id: 'd1', text: '第一条停放草稿', parkedAt: 100, updatedAt: 100, copiedAt: 150 }
      ],
      deleted: []
    }
    const clearedDrafts: DraftsData = { v: 1, items: [], deleted: [] }

    const writerPanel = () =>
      h(
        Stack,
        null,
        h(Button, { onPress: () => storage.set('drafts', toJsonDrafts(firstDrafts)) }, 'write-1'),
        h(Button, { onPress: () => storage.set('drafts', toJsonDrafts(secondDrafts)) }, 'write-2'),
        h(Button, { onPress: () => storage.set('drafts', toJsonDrafts(clearedDrafts)) }, 'write-0')
      )

    const panel = await mount(writerPanel, { host })

    await panel.press({ type: 'Button', text: 'write-1' })
    await waitForStatusBarPredicate(
      host,
      (updates) => updates.some((u) => u.id === 'count' && u.text === '1 on deck'),
      'count=1 on deck'
    )
    assert.deepEqual(getLatestStatusBarById(host, 'count'), {
      id: 'count',
      icon: 'edit',
      text: '1 on deck',
      tone: 'neutral',
      tooltip: `1 条草稿停放中 · 最新：第一条停放草稿 · ${ZH_GROUP_HINT}`
    })

    await panel.press({ type: 'Button', text: 'write-2' })
    await waitForStatusBarPredicate(
      host,
      (updates) => updates.some((u) => u.id === 'count' && u.text === '2 on deck'),
      'count=2 on deck'
    )
    assert.deepEqual(getLatestStatusBarById(host, 'count'), {
      id: 'count',
      icon: 'edit',
      text: '2 on deck',
      tone: 'neutral',
      tooltip: `2 条草稿停放中 · 最新：第二条更新的草稿 · ${ZH_GROUP_HINT}`
    })

    const countBeforeClear = getStatusBarUpdatesById(host, 'count').length
    await panel.press({ type: 'Button', text: 'write-0' })
    await waitForStatusBarPredicate(
      host,
      (updates) =>
        updates.filter((u) => u.id === 'count').length > countBeforeClear &&
        getLatestStatusBarById(host, 'count').text === '',
      'count cleared'
    )
    assert.deepEqual(getLatestStatusBarById(host, 'count'), {
      id: 'count',
      icon: 'edit',
      text: '',
      tone: 'neutral',
      tooltip: `On Deck · 还没有停放的草稿 · ${ZH_GROUP_HINT}`
    })

    allWorkerAudits.push({
      name: 'W-06',
      host,
      externalSetKeys: ['drafts', 'drafts', 'drafts'],
      logs: [...worker.logs],
      refusals: [...worker.refusals, ...panel.refusals]
    })
    await panel.unmount()
    await worker.deactivate()
  })

  test('W-07: command("ondeck.open") runs resolved Orca CLI with exact args, no shell, 5s timeout, keeps normal tooltip', async () => {
    assert.equal(resolveOrcaCliPath(DEFAULT_EXEC_PATH), EXPECTED_CLI_PATH)
    assert.equal(resolveOrcaCliPath(DESKTOP_EXEC_PATH), DESKTOP_CLI_PATH)
    assert.equal(resolveOrcaCliPath('/usr/local/bin/node'), null)
    assert.equal(resolveOrcaCliPath(''), null)
    assert.equal(resolveOrcaCliPath('/.app/Contents/MacOS/Orca'), null)

    const clock = new FakeClock()
    const double = createExecDouble([{ kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        uiLocale: ZH_UI_LOCALE,
        drafts: toJsonDrafts({
          v: 1,
          items: [{ id: 'd1', text: '准备测试打开面板', parkedAt: 500, updatedAt: 500 }],
          deleted: []
        })
      }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    const result = await triggerOpenAndExpireProbe(worker, clock)
    assert.equal(result, undefined)
    assert.equal(double.calls.length, 1)

    const call = double.calls[0]
    assert.equal(call.file, EXPECTED_CLI_PATH)
    assert.deepEqual(call.args, ['plugin', 'open', DEFAULT_PLUGIN_KEY, '--panel', 'drafts', '--json'])
    assert.equal(call.options.timeout, ORCA_OPEN_TIMEOUT_MS)
    assert.equal('shell' in (call.options as Record<string, unknown>), false)

    await worker.request('shown', { visible: true })
    await flushMicrotasks()

    const latest = getLatestStatusBarById(host, 'count')
    assert.equal(latest.text, '1 on deck')
    assert.equal(latest.tone, 'neutral')
    assert.equal(latest.tooltip?.includes(ZH_GROUP_HINT), true)
    assert.equal(latest.tooltip?.includes('在右侧栏点 ✎ 标签打开 On Deck'), false)

    allWorkerAudits.push({
      name: 'W-07:applications',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()

    // Electron Helper nested .app resolves outermost Orca.app CLI
    const doubleHelper = createExecDouble([{ kind: 'ok' }])
    const hostHelper = mockHost({ capabilities: ['storage:own'] })
    const workerHelper = await mountWorker(
      createWorker({
        execFile: doubleHelper.execFile,
        getExecPath: () => DESKTOP_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host: hostHelper }
    )
    await triggerOpenAndExpireProbe(workerHelper, clock)
    assert.equal(doubleHelper.calls.length, 1)
    assert.equal(doubleHelper.calls[0].file, DESKTOP_CLI_PATH)

    allWorkerAudits.push({
      name: 'W-07:helper',
      host: hostHelper,
      externalSetKeys: [],
      logs: [...workerHelper.logs],
      refusals: [...workerHelper.refusals]
    })
    await workerHelper.deactivate()
  })

  test('W-08: command("ondeck.open") switches tooltip to fallback without throwing on missing .app, ENOENT, non-zero exit, or timeout', async () => {
    const failureModes: Array<{
      label: string
      execPath: string
      behavior?: ExecBehavior
      expectExecCalled: boolean
    }> = [
      { label: 'no-.app', execPath: '/usr/local/bin/node', expectExecCalled: false },
      {
        label: 'ENOENT',
        execPath: DEFAULT_EXEC_PATH,
        behavior: { kind: 'error', error: { code: 'ENOENT' } },
        expectExecCalled: true
      },
      {
        label: 'exit-1',
        execPath: DEFAULT_EXEC_PATH,
        behavior: { kind: 'error', error: { code: 1 } },
        expectExecCalled: true
      },
      {
        label: 'timeout',
        execPath: DEFAULT_EXEC_PATH,
        behavior: { kind: 'error', error: { killed: true, signal: 'SIGTERM', code: null } },
        expectExecCalled: true
      }
    ]

    for (const mode of failureModes) {
      const double = createExecDouble(mode.behavior ? [mode.behavior] : [])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          uiLocale: ZH_UI_LOCALE,
          drafts: toJsonDrafts({
            v: 1,
            items: [{ id: 'd1', text: '退路提示验证', parkedAt: 100, updatedAt: 100 }],
            deleted: []
          })
        }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => mode.execPath,
          getSystemLocale: () => 'zh-CN',
          pingWaitMs: 0
        }),
        { host }
      )

      await worker.command(COMMAND_OPEN)
      assert.equal(double.calls.length, mode.expectExecCalled ? 1 : 0, `mode=${mode.label}`)
      assert.deepEqual(getLatestStatusBarById(host, 'count'), {
        id: 'count',
        icon: 'edit',
        text: '1 on deck',
        tone: 'neutral',
        tooltip: '1 条草稿停放中 · 最新：退路提示验证 · 在右侧栏点 ✎ 标签打开 On Deck'
      })

      allWorkerAudits.push({
        name: `W-08:${mode.label}`,
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W-09: command("ondeck.open") retries on subsequent invocation and restores normal tooltip on success', async () => {
    const clock = new FakeClock()
    const double = createExecDouble([
      { kind: 'error', error: { code: 1 } },
      { kind: 'ok' }
    ])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    await triggerOpenAndExpireProbe(worker, clock)
    assert.equal(double.calls.length, 1)
    assert.equal(
      getLatestStatusBarById(host, 'count').tooltip,
      'On Deck · 还没有停放的草稿 · 在右侧栏点 ✎ 标签打开 On Deck'
    )

    await triggerOpenAndExpireProbe(worker, clock)
    await worker.request('shown', { visible: true })
    await flushMicrotasks()
    assert.equal(double.calls.length, 2)
    assert.equal(
      getLatestStatusBarById(host, 'count').tooltip,
      `On Deck · 还没有停放的草稿 · ${ZH_GROUP_HINT}`
    )

    allWorkerAudits.push({
      name: 'W-09',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W-10: uiLocale zh-CN vs en-US selects Chinese vs English tooltips while missing uiLocale always falls back to fixed en (31 §6)', async () => {
    const twoDrafts = toJsonDrafts({
      v: 1,
      items: [
        { id: 'd2', text: 'Check latest PR diff', parkedAt: 200, updatedAt: 200 },
        { id: 'd1', text: 'Older draft', parkedAt: 100, updatedAt: 100 }
      ],
      deleted: []
    })

    const OriginalDateTimeFormat = Intl.DateTimeFormat
    ;(Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = function () {
      return {
        resolvedOptions: () => ({ locale: 'zh-CN' })
      }
    }

    try {
      // 1) uiLocale zh-CN selects Chinese tooltips while keeping "2 on deck"
      const doubleZh = createExecDouble([{ kind: 'error', error: { code: 1 } }])
      const hostZh = mockHost({
        capabilities: ['storage:own'],
        storage: { uiLocale: ZH_UI_LOCALE, drafts: twoDrafts }
      })
      const workerZh = await mountWorker(
        createWorker({
          execFile: doubleZh.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getEnv: () => ({ LANG: 'en_US.UTF-8' }),
          pingWaitMs: 0
        }),
        { host: hostZh }
      )
      assert.deepEqual(getLatestStatusBarById(hostZh, 'count'), {
        id: 'count',
        icon: 'edit',
        text: '2 on deck',
        tone: 'neutral',
        tooltip: `2 条草稿停放中 · 最新：Check latest PR diff · ${ZH_GROUP_HINT}`
      })
      await workerZh.command(COMMAND_OPEN)
      assert.equal(
        getLatestStatusBarById(hostZh, 'count').tooltip,
        '2 条草稿停放中 · 最新：Check latest PR diff · 在右侧栏点 ✎ 标签打开 On Deck'
      )
      allWorkerAudits.push({
        name: 'W-10:zh-CN',
        host: hostZh,
        externalSetKeys: [],
        logs: [...workerZh.logs],
        refusals: [...workerZh.refusals]
      })
      await workerZh.deactivate()

      // 2) Missing uiLocale ALWAYS falls back to fixed 'en' even when Intl & LANG are zh-CN
      const doubleEn = createExecDouble([{ kind: 'error', error: { code: 1 } }])
      const hostEn = mockHost({ capabilities: ['storage:own'], storage: { drafts: twoDrafts } })
      const workerEn = await mountWorker(
        createWorker({
          execFile: doubleEn.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getEnv: () => ({ LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' }),
          pingWaitMs: 0
        }),
        { host: hostEn }
      )
      assert.deepEqual(getLatestStatusBarById(hostEn, 'count'), {
        id: 'count',
        icon: 'edit',
        text: '2 on deck',
        tone: 'neutral',
        tooltip: `2 drafts parked · Latest: Check latest PR diff · ${EN_GROUP_HINT}`
      })
      await workerEn.command(COMMAND_OPEN)
      assert.equal(
        getLatestStatusBarById(hostEn, 'count').tooltip,
        '2 drafts parked · Latest: Check latest PR diff · Click the ✎ tab in the right sidebar to open On Deck'
      )
      allWorkerAudits.push({
        name: 'W-10:en-fallback',
        host: hostEn,
        externalSetKeys: [],
        logs: [...workerEn.logs],
        refusals: [...workerEn.refusals]
      })
      await workerEn.deactivate()

      const hostEnEmpty = mockHost({ capabilities: ['storage:own'] })
      const workerEnEmpty = await mountWorker(
        createWorker({
          execFile: createExecDouble().execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getEnv: () => ({ LANG: 'zh_CN.UTF-8' })
        }),
        { host: hostEnEmpty }
      )
      assert.deepEqual(getLatestStatusBarById(hostEnEmpty, 'count'), {
        id: 'count',
        icon: 'edit',
        text: '',
        tone: 'neutral',
        tooltip: `On Deck · No drafts parked · ${EN_GROUP_HINT}`
      })
      allWorkerAudits.push({
        name: 'W-10:en-empty',
        host: hostEnEmpty,
        externalSetKeys: [],
        logs: [...workerEnEmpty.logs],
        refusals: [...workerEnEmpty.refusals]
      })
      await workerEnEmpty.deactivate()
    } finally {
      ;(Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = OriginalDateTimeFormat
    }
  })

  test('W-13: unknown and removed commands are rejected; default export activates cleanly with only count status bar item', async () => {
    const clock = new FakeClock()
    const double = createExecDouble([{ kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    await assert.rejects(() => worker.command('ondeck.new'))
    await assert.rejects(() => worker.command('ondeck.parkClipboard'))
    await assert.rejects(() => worker.command('ondeck.copyLatest'))
    assert.equal(double.calls.length, 0)

    await triggerOpenAndExpireProbe(worker, clock)
    assert.equal(double.calls.length, 1)

    allWorkerAudits.push({
      name: 'W-13',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()

    const prevHome = process.env.HOME
    ;(process.env as Record<string, string | undefined>).HOME = currentTestImagesDir
    try {
      const defaultHost = mockHost({ capabilities: ['storage:own'] })
      const defaultMounted = await mountWorker(workerMain, { host: defaultHost })
      const updates = getStatusBarUpdates(defaultHost)
      assert.deepEqual(
        updates.map((u) => u.id),
        ['count']
      )
      assert.equal(getLatestStatusBarById(defaultHost, 'count').text, '')
      await assert.rejects(() => defaultMounted.command('ondeck.new'))
      await assert.rejects(() => defaultMounted.command('ondeck.parkClipboard'))
      await assert.rejects(() => defaultMounted.command('ondeck.copyLatest'))
      allWorkerAudits.push({
        name: 'W-13:default-export',
        host: defaultHost,
        externalSetKeys: [],
        logs: [...defaultMounted.logs],
        refusals: [...defaultMounted.refusals]
      })
      await defaultMounted.deactivate()
    } finally {
      if (prevHome === undefined) {
        delete (process.env as Record<string, string | undefined>).HOME
      } else {
        ;(process.env as Record<string, string | undefined>).HOME = prevHome
      }
    }
  })
})

describe('On Deck v0.3.4 worker (Y-06, Y-07, Z-02, T4-01~T4-06, S5-01, count/open, images, GC, strict host)', () => {
  test('Y-06: manifest declares ONLY count statusBarItem, ONLY ondeck.open ("On Deck: Open/Close") command, and ONLY storage:own + workspace:write capabilities; activate updates ONLY count', async () => {
    assert.equal(manifest.version, '0.3.4')
    assert.deepEqual(manifest.capabilities, [
      { kind: 'storage:own' },
      { kind: 'workspace:write' }
    ])
    assert.equal(manifest.contributes.statusBarItems.length, 1)
    assert.deepEqual(
      manifest.contributes.statusBarItems.map((i) => ({
        id: i.id,
        icon: i.icon,
        command: i.command
      })),
      [{ id: 'count', icon: 'edit', command: COMMAND_OPEN }]
    )
    assert.deepEqual(manifest.contributes.commands, [
      { id: COMMAND_OPEN, title: 'On Deck: Open/Close' }
    ])

    const clock = new FakeClock()
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    const initialUpdates = getStatusBarUpdates(host)
    assert.deepEqual(
      initialUpdates.map((u) => u.id),
      ['count']
    )
    assert.deepEqual(initialUpdates[0], {
      id: 'count',
      icon: 'edit',
      text: '',
      tone: 'neutral',
      tooltip: `On Deck · 还没有停放的草稿 · ${ZH_GROUP_HINT}`
    })

    await assert.rejects(() => worker.command('ondeck.parkClipboard'))
    await assert.rejects(() => worker.command('ondeck.copyLatest'))

    allWorkerAudits.push({
      name: 'Y-06',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W2-12: fake clock restores count open-missed warning at 5.0s using latest storage and resets cleanly on repeat open', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 35, 0).getTime())
    const double = createExecDouble([{ kind: 'ok' }, { kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        uiLocale: ZH_UI_LOCALE,
        drafts: toJsonDrafts({
          v: 1,
          items: [{ id: 'd-1', text: '定时恢复测试草稿', parkedAt: 1000, updatedAt: 1000 }],
          deleted: []
        })
      }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    // 1) count "打不开": wait 1.5s -> turns yellow; 4.9s still yellow; 5.0s restores with "1 on deck"
    await triggerOpenAndExpireProbe(worker, clock)
    await clock.advance(PANEL_SHOWN_WAIT_MS)
    assert.equal(getLatestStatusBarById(host, 'count').text, '打不开')
    assert.equal(getLatestStatusBarById(host, 'count').tone, 'warning')
    assert.equal(getLatestStatusBarById(host, 'count').icon, 'info')

    await clock.advance(OPEN_MISS_MS - 100)
    assert.equal(getLatestStatusBarById(host, 'count').text, '打不开')
    assert.equal(getLatestStatusBarById(host, 'count').tone, 'warning')

    await clock.advance(100)
    const restoredCount = getLatestStatusBarById(host, 'count')
    assert.equal(restoredCount.icon, 'edit')
    assert.equal(restoredCount.text, '1 on deck')
    assert.equal(restoredCount.tone, 'neutral')

    // 2) Repeat open during active yellow warning cancels old timer cleanly and re-arms wait
    await triggerOpenAndExpireProbe(worker, clock)
    await clock.advance(PANEL_SHOWN_WAIT_MS)
    assert.equal(getLatestStatusBarById(host, 'count').text, '打不开')
    await clock.advance(OPEN_MISS_MS)
    assert.equal(getLatestStatusBarById(host, 'count').text, '1 on deck')

    allWorkerAudits.push({
      name: 'W2-12',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
    assert.equal(clock.pendingCount(), 0)
  })

  test('W2-14: ondeck.open posts ping on CLI ok, waits 1.5s for shown{visible:true}, handles visible:false / timeout / CLI fail', async () => {
    // Case 1: CLI succeeds, shown{visible:true} arrives at 1.4s -> stays normal, 1 ping posted
    {
      const clock = new FakeClock(new Date(2026, 11, 10, 14, 45, 0).getTime())
      const double = createExecDouble([{ kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: { uiLocale: ZH_UI_LOCALE }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getSystemLocale: () => 'zh-CN',
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      await triggerOpenAndExpireProbe(worker, clock)
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 2)

      await clock.advance(1400)
      const ack = await worker.request('shown', { visible: true })
      assert.deepEqual(ack, { ok: true })
      await clock.advance(500)

      const countItem = getLatestStatusBarById(host, 'count')
      assert.equal(countItem.tone, 'neutral')
      assert.equal(countItem.icon, 'edit')
      assert.equal(countItem.text, '')
      assert.equal(countItem.tooltip?.includes(ZH_GROUP_HINT), true)
      assert.equal(countItem.tooltip?.includes('没打开面板'), false)

      allWorkerAudits.push({
        name: 'W2-14:shown-true',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // Case 2: CLI succeeds, only shown{visible:false} arrives -> turns yellow at 1.5s for 5s
    {
      const clock = new FakeClock(new Date(2026, 11, 10, 14, 46, 0).getTime())
      const double = createExecDouble([{ kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: { uiLocale: ZH_UI_LOCALE }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getSystemLocale: () => 'zh-CN',
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      await triggerOpenAndExpireProbe(worker, clock)
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 2)

      await clock.advance(500)
      const ack = await worker.request('shown', { visible: false })
      assert.deepEqual(ack, { ok: true })

      await clock.advance(999)
      assert.equal(getLatestStatusBarById(host, 'count').tone, 'neutral')

      await clock.advance(1)
      const countMissed = getLatestStatusBarById(host, 'count')
      assert.equal(countMissed.icon, 'info')
      assert.equal(countMissed.text, '打不开')
      assert.equal(countMissed.tone, 'warning')
      assert.equal(countMissed.tooltip?.includes(ZH_GROUP_HINT), false)
      assert.equal(
        lastTooltipSegment(countMissed.tooltip),
        '上次 14:46：没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点'
      )

      await clock.advance(OPEN_MISS_MS)
      assert.equal(getLatestStatusBarById(host, 'count').tone, 'neutral')
      assert.equal(getLatestStatusBarById(host, 'count').icon, 'edit')

      allWorkerAudits.push({
        name: 'W2-14:shown-false',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // Case 3: CLI succeeds, nothing received -> turns yellow at 1.5s for 5s
    {
      const clock = new FakeClock(new Date(2026, 11, 10, 14, 47, 0).getTime())
      const double = createExecDouble([{ kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: { uiLocale: ZH_UI_LOCALE }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getSystemLocale: () => 'zh-CN',
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      await triggerOpenAndExpireProbe(worker, clock)
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 2)

      await clock.advance(PANEL_SHOWN_WAIT_MS)
      const countMissed = getLatestStatusBarById(host, 'count')
      assert.equal(countMissed.icon, 'info')
      assert.equal(countMissed.text, '打不开')
      assert.equal(countMissed.tone, 'warning')
      assert.equal(countMissed.tooltip?.includes(ZH_GROUP_HINT), false)
      assert.equal(
        lastTooltipSegment(countMissed.tooltip),
        '上次 14:47：没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点'
      )

      allWorkerAudits.push({
        name: 'W2-14:no-shown',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // Case 4: CLI fails -> does NOT post post-CLI ping (only the initial pre-CLI probe ping), uses V3 fallback tooltip, NOT yellow
    {
      const clock = new FakeClock(new Date(2026, 11, 10, 14, 48, 0).getTime())
      const double = createExecDouble([{ kind: 'error', error: { code: 1 } }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: { uiLocale: ZH_UI_LOCALE }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getSystemLocale: () => 'zh-CN',
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      await triggerOpenAndExpireProbe(worker, clock)
      await clock.advance(PANEL_SHOWN_WAIT_MS + 1000)

      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 1)
      const countFail = getLatestStatusBarById(host, 'count')
      assert.equal(countFail.tone, 'neutral')
      assert.equal(countFail.icon, 'edit')
      assert.equal(countFail.tooltip?.includes('在右侧栏点 ✎ 标签打开 On Deck'), true)
      assert.equal(countFail.tooltip?.includes(ZH_GROUP_HINT), false)

      allWorkerAudits.push({
        name: 'W2-14:cli-fail',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W2-17: uiLocale={v:2,locale:"en"} overrides system locale zh-CN for count tooltip, open-miss warning, and Last segment', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 50, 0).getTime())
    const double = createExecDouble([{ kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: { v: 2, locale: 'en' } }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    assert.equal(getLatestStatusBarById(host, 'count').tooltip, `On Deck · No drafts parked · ${EN_GROUP_HINT}`)

    await triggerOpenAndExpireProbe(worker, clock)
    await clock.advance(PANEL_SHOWN_WAIT_MS)
    const missed = getLatestStatusBarById(host, 'count')
    assert.equal(missed.text, "Can't open")
    assert.equal(missed.tone, 'warning')
    assert.equal(
      lastTooltipSegment(missed.tooltip),
      "Last 14:50: Panel didn't open. It can't open in group rooms; click here in a workspace or 1:1 bot chat"
    )

    allWorkerAudits.push({
      name: 'W2-17',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W2-18: missing, corrupt, or unreadable uiLocale ALWAYS falls back to fixed en regardless of LANG/Intl without throwing or writing', async () => {
    const cases: Array<{ label: string; host: MockHost }> = [
      { label: 'missing', host: mockHost({ capabilities: ['storage:own'] }) },
      {
        label: 'unknown-version',
        host: mockHost({ capabilities: ['storage:own'], storage: { uiLocale: { v: 9, locale: 'zh-CN' } } })
      },
      {
        label: 'string-corrupt',
        host: mockHost({ capabilities: ['storage:own'], storage: { uiLocale: 'x' } })
      },
      {
        label: 'null-corrupt',
        host: mockHost({ capabilities: ['storage:own'], storage: { uiLocale: null } })
      },
      {
        label: 'read-error',
        host: mockHost({
          capabilities: ['storage:own'],
          results: {
            'storage.get': (params: unknown) => {
              if ((params as { key?: string })?.key === 'uiLocale') {
                throw hostError('unavailable', 'uiLocale read error')
              }
              return { value: null }
            }
          }
        })
      }
    ]

    const OriginalDateTimeFormat = Intl.DateTimeFormat
    ;(Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = function () {
      return {
        resolvedOptions: () => ({ locale: 'zh-CN' })
      }
    }

    try {
      for (const tc of cases) {
        const worker = await mountWorker(
          createWorker({
            execFile: createExecDouble().execFile,
            getExecPath: () => DEFAULT_EXEC_PATH,
            getEnv: () => ({ LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' })
          }),
          { host: tc.host }
        )

        assert.equal(
          getLatestStatusBarById(tc.host, 'count').tooltip,
          `On Deck · No drafts parked · ${EN_GROUP_HINT}`,
          `case=${tc.label}`
        )
        assert.equal(tc.host.callsOf('storage.set').length, 0, `case=${tc.label} must not write`)

        allWorkerAudits.push({
          name: `W2-18:${tc.label}`,
          host: tc.host,
          externalSetKeys: [],
          logs: [...worker.logs],
          refusals: [...worker.refusals]
        })
        await worker.deactivate()
      }
    } finally {
      ;(Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = OriginalDateTimeFormat
    }
  })

  test('W2-19: live uiLocale change zh-CN -> en updates count tooltip immediately, restores active yellow open-miss to English at expiry, and uses English for next open-miss', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 55, 0).getTime())
    const double = createExecDouble([{ kind: 'ok' }, { kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        uiLocale: { v: 2, locale: 'zh-CN' },
        drafts: toJsonDrafts({
          v: 1,
          items: [{ id: 'd-1', text: '第一条中文草稿', parkedAt: 1000, updatedAt: 1000 }],
          deleted: []
        })
      }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    assert.equal(
      getLatestStatusBarById(host, 'count').tooltip,
      `1 条草稿停放中 · 最新：第一条中文草稿 · ${ZH_GROUP_HINT}`
    )

    // Trigger yellow open-miss on count
    await triggerOpenAndExpireProbe(worker, clock)
    await clock.advance(PANEL_SHOWN_WAIT_MS)
    assert.equal(getLatestStatusBarById(host, 'count').text, '打不开')
    assert.equal(getLatestStatusBarById(host, 'count').tone, 'warning')

    // Simulate panel writing uiLocale -> 'en' while count is showing yellow open-miss (at t=1s of 5s)
    await clock.advance(1000)
    const localeWriterPanel = () =>
      h(
        Stack,
        null,
        h(
          Button,
          { onPress: () => storage.set('uiLocale', { v: 2, locale: 'en' }) },
          'switch-en'
        )
      )
    const panel = await mount(localeWriterPanel, { host })
    await panel.press({ type: 'Button', text: 'switch-en' })
    await flushMicrotasks()

    // While yellow warning timer is still running, count stays yellow
    assert.equal(getLatestStatusBarById(host, 'count').text, '打不开')
    assert.equal(getLatestStatusBarById(host, 'count').tone, 'warning')

    // When 5s timer expires (+4000ms), count restores to English neutral tooltip
    await clock.advance(OPEN_MISS_MS - 1000)
    const countRestored = getLatestStatusBarById(host, 'count')
    assert.equal(countRestored.icon, 'edit')
    assert.equal(countRestored.text, '1 on deck')
    assert.equal(countRestored.tone, 'neutral')
    assert.equal(countRestored.tooltip?.startsWith('1 draft parked · Latest: 第一条中文草稿'), true)

    // Subsequent open-miss uses English label & English Last segment
    await triggerOpenAndExpireProbe(worker, clock)
    await clock.advance(PANEL_SHOWN_WAIT_MS)
    const countNext = getLatestStatusBarById(host, 'count')
    assert.equal(countNext.text, "Can't open")
    assert.equal(countNext.tone, 'warning')
    assert.equal(
      lastTooltipSegment(countNext.tooltip),
      "Last 14:55: Panel didn't open. It can't open in group rooms; click here in a workspace or 1:1 bot chat"
    )

    allWorkerAudits.push({
      name: 'W2-19',
      host,
      externalSetKeys: ['uiLocale'],
      logs: [...worker.logs],
      refusals: [...worker.refusals, ...panel.refusals]
    })
    await panel.unmount()
    await worker.deactivate()
  })

  test('W3-07: worker imageWrite handles 3-chunk 2.5 MB PNG, rejects PDF/10MB+1/300MB full, expires at 60s, and never logs paths or bytes', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 15, 0, 0).getTime())
    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    allSensitiveStrings.push(currentTestImagesDir)

    // 1) 3-chunk PNG upload (using IMAGE_WRITE_CHUNK_BYTES)
    const totalBytes = Math.floor(2.5 * IMAGE_WRITE_CHUNK_BYTES)
    const png = makeTestPng(totalBytes, 1280, 720, 0x41)
    png[IMAGE_WRITE_CHUNK_BYTES] = 0x99
    png[IMAGE_WRITE_CHUNK_BYTES * 2] = 0x77
    const expectedSha = computeSha256(png)

    assert.deepEqual(
      await worker.request('imageWrite', {
        uploadId: 'w3-07-png',
        seq: 0,
        dataB64: png.subarray(0, IMAGE_WRITE_CHUNK_BYTES).toString('base64'),
        last: false,
        mime: 'image/png',
        w: 1280,
        h: 720
      }),
      { ok: true }
    )
    assert.deepEqual(
      await worker.request('imageWrite', {
        uploadId: 'w3-07-png',
        seq: 1,
        dataB64: png
          .subarray(IMAGE_WRITE_CHUNK_BYTES, IMAGE_WRITE_CHUNK_BYTES * 2)
          .toString('base64'),
        last: false
      }),
      { ok: true }
    )
    const finalRes = await worker.request('imageWrite', {
      uploadId: 'w3-07-png',
      seq: 2,
      dataB64: png.subarray(IMAGE_WRITE_CHUNK_BYTES * 2).toString('base64'),
      last: true
    })
    assert.equal(finalRes.ok, true)
    if (!finalRes.ok || !finalRes.image) assert.fail('expected image metadata')
    assert.equal(isValidDraftImage(finalRes.image), true)
    assert.equal(finalRes.image.mime, 'image/png')
    assert.equal(finalRes.image.bytes, totalBytes)
    assert.equal(finalRes.image.w, 1280)
    assert.equal(finalRes.image.h, 720)
    assert.equal(finalRes.image.sha256, expectedSha)
    const storedBytes = await fs.readFile(path.join(currentTestImagesDir, `${finalRes.image.id}.png`))
    assert.equal(computeSha256(storedBytes), expectedSha)

    // 2) Bad magic (PDF) -> bad_image
    const pdfRes = await worker.request('imageWrite', {
      uploadId: 'w3-07-pdf',
      seq: 0,
      dataB64: Buf.from('%PDF-1.7\n1 0 obj', 'utf8').toString('base64'),
      last: true,
      mime: 'image/png',
      w: 100,
      h: 100
    })
    assert.deepEqual(pdfRes, { ok: false, reason: 'bad_image' })

    // 3) 10 MB + 1 -> too_big
    const overRes = await worker.request('imageWrite', {
      uploadId: 'w3-07-big',
      seq: 0,
      dataB64: makeTestPng(MAX_IMAGE_BYTES + 1).toString('base64'),
      last: true,
      w: 100,
      h: 100
    })
    assert.deepEqual(overRes, { ok: false, reason: 'too_big', bytes: MAX_IMAGE_BYTES + 1 })

    // 4) 60s timeout discards partial upload with zero leftover files
    assert.deepEqual(
      await worker.request('imageWrite', {
        uploadId: 'w3-07-timeout',
        seq: 0,
        dataB64: makeTestPng(1024).toString('base64'),
        last: false,
        w: 64,
        h: 64
      }),
      { ok: true }
    )
    await clock.advance(IMAGE_UPLOAD_TIMEOUT_MS)
    assert.deepEqual(
      await worker.request('imageWrite', {
        uploadId: 'w3-07-timeout',
        seq: 1,
        dataB64: Buf.alloc(16, 1).toString('base64'),
        last: true
      }),
      { ok: false, reason: 'invalid_upload' }
    )

    // 5) Folder 299 MB + 2 MB -> full
    const fillerPath = path.join(currentTestImagesDir, 'ffffffffffffffffffffffffffffffff.png')
    await fs.writeFile(fillerPath, Buf.alloc(0))
    await fs.truncate(fillerPath, MAX_IMAGES_TOTAL_BYTES - 1024 * 1024)
    const fullRes = await worker.request('imageWrite', {
      uploadId: 'w3-07-full',
      seq: 0,
      dataB64: makeTestPng(2 * 1024 * 1024).toString('base64'),
      last: true,
      w: 800,
      h: 600
    })
    assert.deepEqual(fullRes, { ok: false, reason: 'full', bytes: 2 * 1024 * 1024 })

    allWorkerAudits.push({
      name: 'W3-07',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
    assert.equal(clock.pendingCount(), 0)
  })

  test('W3-08: GC runs once on activate, debounces 3 rapid drafts/compose/inbox changes to 1 run at 5s, respects 10-min grace & all 4 ref sources, and survives unlink errors', async () => {
    const baseNow = new Date(2026, 11, 10, 15, 10, 0).getTime()
    const clock = new FakeClock(baseNow)

    const idDraft = '11111111111111111111111111111111'
    const idDeleted = '22222222222222222222222222222222'
    const idCompose = '33333333333333333333333333333333'
    const idInbox = '44444444444444444444444444444444'
    const idStaleUnref = '55555555555555555555555555555555'
    const idFreshUnref = '66666666666666666666666666666666'
    const idFailOnce = '77777777777777777777777777777777'

    const elevenMinAgo = new Date(baseNow - 11 * 60 * 1000)
    const fiveMinAgo = new Date(baseNow - 5 * 60 * 1000)

    const writeAged = async (name: string, mtime: Date) => {
      const p = path.join(currentTestImagesDir, name)
      await fs.writeFile(p, makeTestPng(64))
      await fs.utimes(p, mtime, mtime)
    }

    await writeAged(`${idDraft}.png`, elevenMinAgo)
    await writeAged(`${idDeleted}.png`, elevenMinAgo)
    await writeAged(`${idCompose}.png`, elevenMinAgo)
    await writeAged(`${idInbox}.png`, elevenMinAgo)
    await writeAged(`${idStaleUnref}.png`, elevenMinAgo)
    await writeAged(`${idStaleUnref}.thumb.jpg`, elevenMinAgo)
    await writeAged(`${idStaleUnref}.png.tmp`, elevenMinAgo)
    await writeAged(`${idFreshUnref}.png`, fiveMinAgo)
    await writeAged(`${idFailOnce}.png`, elevenMinAgo)

    const draftsData: DraftsData = {
      v: 1,
      items: [
        {
          id: 'd1',
          text: 'has draft image',
          parkedAt: baseNow - 20_000,
          updatedAt: baseNow - 20_000,
          images: [makeFakeDraftImage(idDraft)]
        }
      ],
      deleted: [
        {
          id: 'd-del',
          text: 'has deleted image',
          parkedAt: baseNow - 30_000,
          deletedAt: baseNow - 10_000,
          images: [makeFakeDraftImage(idDeleted)]
        }
      ]
    }
    const composeData: ComposeData = {
      v: 1,
      text: 'composing',
      updatedAt: baseNow - 5_000,
      images: [makeFakeDraftImage(idCompose)]
    }
    const inboxParkOp: InboxOp = {
      v: 1,
      op: 'park',
      id: 'w-img-1',
      text: '',
      at: baseNow - 2_000,
      images: [makeFakeDraftImage(idInbox)]
    }

    let gcReaddirCount = 0
    let failFirstUnlink = true
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: toJsonDrafts(draftsData),
        compose: composeData as unknown as JsonValue,
        [`inbox.${inboxParkOp.at}-${inboxParkOp.id}`]: toJsonInbox(inboxParkOp)
      }
    })

    const worker = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        imageStoreFsOps: {
          readdir: async (dir) => {
            gcReaddirCount += 1
            return fs.readdir(dir)
          },
          unlink: async (filePath) => {
            if (failFirstUnlink && path.basename(filePath) === `${idFailOnce}.png`) {
              failFirstUnlink = false
              const err = new Error('EACCES') as Error & { code: string }
              err.code = 'EACCES'
              throw err
            }
            await fs.unlink(filePath)
          }
        }
      }),
      { host }
    )

    // 1) Startup GC ran exactly once: deleted idStaleUnref.* (3 files), kept all 4 ref sources + fresh + failed-unlink
    assert.equal(gcReaddirCount, 1)
    assert.deepEqual(
      (await fs.readdir(currentTestImagesDir)).sort(),
      [
        `${idDraft}.png`,
        `${idDeleted}.png`,
        `${idCompose}.png`,
        `${idInbox}.png`,
        `${idFreshUnref}.png`,
        `${idFailOnce}.png`
      ].sort()
    )

    // 2) Rapidly change drafts 3 times (dropping idDraft and idDeleted) -> debounced into ONE GC pass at 5,000ms
    const emptyDrafts: DraftsData = { v: 1, items: [], deleted: [] }
    const writerPanel = () =>
      h(
        Stack,
        null,
        h(
          Button,
          {
            onPress: async () => {
              await storage.set('drafts', toJsonDrafts(draftsData))
              await storage.set('drafts', toJsonDrafts({ ...draftsData, deleted: [] }))
              await storage.set('drafts', toJsonDrafts(emptyDrafts))
            }
          },
          'burst-3'
        ),
        h(
          Button,
          {
            onPress: () => storage.set('compose', { v: 1, text: '', updatedAt: baseNow })
          },
          'clear-compose'
        )
      )
    const panel = await mount(writerPanel, { host })
    await panel.press({ type: 'Button', text: 'burst-3' })

    // At 4.999s -> debounced GC has NOT run yet!
    await clock.advance(IMAGE_GC_DEBOUNCE_MS - 1)
    assert.equal(gcReaddirCount, 1)

    // At 5.000s -> runs ONCE (gcReaddirCount goes 1 -> 2), deletes idDraft, idDeleted, AND retries idFailOnce!
    await clock.advance(1)
    for (let i = 0; i < 40; i += 1) {
      const entries = (await fs.readdir(currentTestImagesDir)).sort()
      if (entries.length === 3) break
      await new Promise<void>((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(gcReaddirCount, 2)
    assert.deepEqual(
      (await fs.readdir(currentTestImagesDir)).sort(),
      [`${idCompose}.png`, `${idInbox}.png`, `${idFreshUnref}.png`].sort()
    )

    // 3) Advance past 10-min grace for idFreshUnref and clear compose -> triggers debounced GC
    await clock.advance(IMAGE_GC_GRACE_MS)
    await panel.press({ type: 'Button', text: 'clear-compose' })
    await clock.advance(IMAGE_GC_DEBOUNCE_MS)
    for (let i = 0; i < 40; i += 1) {
      const entries = (await fs.readdir(currentTestImagesDir)).sort()
      if (entries.length === 1) break
      await new Promise<void>((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(gcReaddirCount, 3)
    assert.deepEqual((await fs.readdir(currentTestImagesDir)).sort(), [`${idInbox}.png`])

    allWorkerAudits.push({
      name: 'W3-08',
      host,
      externalSetKeys: ['drafts', 'drafts', 'drafts', 'compose'],
      logs: [...worker.logs],
      refusals: [...worker.refusals, ...panel.refusals]
    })
    await panel.unmount()
    await worker.deactivate()
    assert.equal(clock.pendingCount(), 0)
  })

  test('W3-08b: corrupt drafts aborts startup GC safely without deleting existing images', async () => {
    const baseNow = new Date(2026, 11, 10, 15, 20, 0).getTime()
    const clock = new FakeClock(baseNow)
    const oldId = '88888888888888888888888888888888'
    const oldPath = path.join(currentTestImagesDir, `${oldId}.png`)
    await fs.writeFile(oldPath, makeTestPng(64))
    const oldTime = new Date(baseNow - 20 * 60 * 1000)
    await fs.utimes(oldPath, oldTime, oldTime)

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { drafts: { v: 99, corrupted: true } }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    // File must remain untouched because drafts is corrupt!
    assert.deepEqual(await fs.readdir(currentTestImagesDir), [`${oldId}.png`])
    allWorkerAudits.push({
      name: 'W3-08:corrupt-abort',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W3-10: count tooltip shows localized image suffixes for text+images & image-only drafts (incl. unmerged legacy inbox) and imageCopy rejects invalid/missing IDs safely', async () => {
    const baseNow = new Date(2026, 11, 10, 15, 30, 0).getTime()
    const img1 = makeFakeDraftImage('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    const img2 = makeFakeDraftImage('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')

    // 1) zh-CN: latest draft has text + 2 images in unmerged legacy inbox park op
    {
      const clock = new FakeClock(baseNow)
      const unmergedWithImages: InboxOp = {
        v: 1,
        op: 'park',
        id: 'w-img-zh',
        text: '检查部署日志',
        at: baseNow - 60_000,
        images: [img1, img2]
      }
      const double = createExecDouble([{ kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          uiLocale: ZH_UI_LOCALE,
          [`inbox.${unmergedWithImages.at}-${unmergedWithImages.id}`]: toJsonInbox(unmergedWithImages)
        }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      const countItem = getLatestStatusBarById(host, 'count')
      assert.equal(countItem.text, '1 on deck')
      assert.equal(countItem.tooltip?.includes('最新：检查部署日志 ［图片 2 张］'), true)

      // imageCopy validates id & returns missing for valid non-existent id without invoking osascript
      assert.deepEqual(await worker.request('imageCopy', { id: '../x' }), {
        ok: false,
        reason: 'invalid_id'
      })
      assert.deepEqual(await worker.request('imageCopy', { id: img1.id }), {
        ok: false,
        reason: 'missing'
      })
      assert.equal(double.calls.length, 0)

      allWorkerAudits.push({
        name: 'W3-10:zh-text-and-images',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 2) zh-CN: image-only draft (1 image) -> count tooltip "最新：［图片］"
    {
      const clock = new FakeClock(baseNow)
      const double = createExecDouble([{ kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          uiLocale: ZH_UI_LOCALE,
          drafts: toJsonDrafts({
            v: 1,
            items: [
              {
                id: 'd-img-only',
                text: '',
                parkedAt: baseNow - 30_000,
                updatedAt: baseNow - 30_000,
                images: [img1]
              }
            ],
            deleted: []
          })
        }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes('最新：［图片］'), true)
      assert.equal(double.calls.length, 0)

      allWorkerAudits.push({
        name: 'W3-10:zh-image-only',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 3) en: text+2 images tooltip
    {
      const clock = new FakeClock(baseNow)
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          uiLocale: { v: 2, locale: 'en' },
          drafts: toJsonDrafts({
            v: 1,
            items: [
              {
                id: 'd-en-img',
                text: 'Check logs',
                parkedAt: baseNow - 10_000,
                updatedAt: baseNow - 10_000,
                images: [img1, img2]
              }
            ],
            deleted: []
          })
        }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: createExecDouble().execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      assert.equal(
        getLatestStatusBarById(host, 'count').tooltip?.includes('Latest: Check logs [2 images]'),
        true
      )

      allWorkerAudits.push({
        name: 'W3-10:en-text-and-images',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W3-12: uiLocale=en and missing uiLocale with LANG=zh_CN.UTF-8 both render English; uiLocale=zh-CN with LANG=en_US renders Chinese', async () => {
    const scenarios = [
      {
        label: 'uiLocale-en',
        storage: { uiLocale: { v: 2, locale: 'en' } as JsonValue },
        env: { LANG: 'zh_CN.UTF-8' },
        expectedTooltip: `On Deck · No drafts parked · ${EN_GROUP_HINT}`
      },
      {
        label: 'missing-uiLocale-zh-env',
        storage: undefined,
        env: { LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' },
        expectedTooltip: `On Deck · No drafts parked · ${EN_GROUP_HINT}`
      },
      {
        label: 'uiLocale-zh-en-env',
        storage: { uiLocale: ZH_UI_LOCALE },
        env: { LANG: 'en_US.UTF-8' },
        expectedTooltip: `On Deck · 还没有停放的草稿 · ${ZH_GROUP_HINT}`
      }
    ]

    for (const sc of scenarios) {
      const host = mockHost({ capabilities: ['storage:own'], storage: sc.storage })
      const worker = await mountWorker(
        createWorker({
          execFile: createExecDouble().execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getEnv: () => sc.env
        }),
        { host }
      )
      assert.equal(
        getLatestStatusBarById(host, 'count').tooltip,
        sc.expectedTooltip,
        `case=${sc.label}`
      )
      allWorkerAudits.push({
        name: `W3-12:${sc.label}`,
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W3-13: worker imageRead (thumb & 512 KiB chunked full, missing, invalid IDs) and thumbWrite (44 KiB ok / >44 KiB rejected)', async () => {
    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH
      }),
      { host }
    )

    // Upload a 1.5 MiB PNG
    const totalBytes = Math.floor(1.5 * 1024 * 1024)
    const png = makeTestPng(totalBytes, 640, 480, 0x3b)
    png[IMAGE_READ_CHUNK_BYTES] = 0xef
    png[IMAGE_READ_CHUNK_BYTES * 2] = 0xcd
    const expectedSha = computeSha256(png)

    await worker.request('imageWrite', {
      uploadId: 'w3-13-up',
      seq: 0,
      dataB64: png.subarray(0, IMAGE_READ_CHUNK_BYTES).toString('base64'),
      last: false,
      w: 640,
      h: 480
    })
    const uploaded = await worker.request('imageWrite', {
      uploadId: 'w3-13-up',
      seq: 1,
      dataB64: png.subarray(IMAGE_READ_CHUNK_BYTES).toString('base64'),
      last: true
    })
    assert.equal(uploaded.ok, true)
    if (!uploaded.ok || !uploaded.image) assert.fail('expected upload ok')
    const id = uploaded.image.id

    // Read full image in 512 KiB chunks (3 chunks for 1.5 MiB) to done
    const r0 = await worker.request('imageRead', { id, kind: 'full', offset: 0 })
    assert.equal(r0.ok, true)
    if (!r0.ok) assert.fail('expected r0 ok')
    assert.equal(r0.done, false)
    assert.equal(r0.mime, 'image/png')
    const b0 = Buf.from(r0.dataB64, 'base64')
    assert.equal(b0.byteLength, IMAGE_READ_CHUNK_BYTES)

    const r1 = await worker.request('imageRead', { id, kind: 'full', offset: b0.byteLength })
    assert.equal(r1.ok, true)
    if (!r1.ok) assert.fail('expected r1 ok')
    assert.equal(r1.done, false)
    assert.equal(r1.mime, 'image/png')
    const b1 = Buf.from(r1.dataB64, 'base64')
    assert.equal(b1.byteLength, IMAGE_READ_CHUNK_BYTES)

    const r2 = await worker.request('imageRead', {
      id,
      kind: 'full',
      offset: b0.byteLength + b1.byteLength
    })
    assert.equal(r2.ok, true)
    if (!r2.ok) assert.fail('expected r2 ok')
    assert.equal(r2.done, true)
    assert.equal(r2.mime, 'image/png')
    const b2 = Buf.from(r2.dataB64, 'base64')
    assert.equal(computeSha256(Buf.concat([b0, b1, b2])), expectedSha)

    // Missing & invalid IDs
    assert.deepEqual(
      await worker.request('imageRead', {
        id: '00000000000000000000000000000000',
        kind: 'full',
        offset: 0
      }),
      { ok: false, reason: 'missing' }
    )
    for (const badId of ['../x', '0123456789ABCDEF0123456789abcdef', '0123456789abcdef0123456789abcde']) {
      assert.deepEqual(
        await worker.request('imageRead', { id: badId, kind: 'full', offset: 0 }),
        { ok: false, reason: 'invalid_id' }
      )
      assert.deepEqual(
        await worker.request('thumbWrite', { id: badId, dataB64: Buf.alloc(8).toString('base64') }),
        { ok: false, reason: 'invalid_id' }
      )
    }

    // thumbWrite 44 KiB + 1 -> rejected (too_big); 44 KiB (MAX_THUMB_BYTES) -> ok & readable via imageRead thumb
    assert.deepEqual(
      await worker.request('thumbWrite', {
        id,
        dataB64: Buf.alloc(MAX_THUMB_BYTES + 1, 0xaa).toString('base64')
      }),
      { ok: false, reason: 'too_big' }
    )
    const okThumb = Buf.alloc(MAX_THUMB_BYTES, 0x55)
    assert.deepEqual(
      await worker.request('thumbWrite', { id, dataB64: okThumb.toString('base64') }),
      { ok: true }
    )
    const thumbRes = await worker.request('imageRead', { id, kind: 'thumb', offset: 0 })
    assert.equal(thumbRes.ok, true)
    if (!thumbRes.ok) assert.fail('expected thumb read ok')
    assert.equal(thumbRes.done, true)
    assert.equal(thumbRes.mime, 'image/jpeg')
    assert.equal(computeSha256(Buf.from(thumbRes.dataB64, 'base64')), computeSha256(okThumb))

    allWorkerAudits.push({
      name: 'W3-13',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W3-04 & W3-05: imageCopy runs clip-write.js for existing valid ID, rejects invalid/missing IDs before fs/osascript, and returns copy_failed with code-only log on osascript failure', async () => {
    const expectedWriteScript = path.join(resolveDefaultScriptsDir(), CLIP_WRITE_SCRIPT)
    const pngBytes = makeTestPng(4096, 640, 480, 0x61)

    let statCallsForInvalid = 0
    const double = createExecDouble([
      { kind: 'ok', stdout: '{"ok":true}' },
      {
        kind: 'error',
        error: {
          code: 1,
          message: `clip-write failed for ${currentTestImagesDir}/should-not-leak.png`
        }
      },
      {
        kind: 'error',
        error: {
          killed: true,
          signal: 'SIGTERM',
          code: null,
          message: `timeout on ${expectedWriteScript}`
        }
      },
      { kind: 'error', error: { code: 'ENOENT' } }
    ])

    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        imageStoreFsOps: {
          stat: async (p) => {
            if (p.includes('..') || p.includes('ABCDEF')) {
              statCallsForInvalid += 1
            }
            const st = await nodeFsPromises.stat(p)
            return st
          }
        }
      }),
      { host }
    )

    // 1) Upload a real image via imageWrite so it lives in temp imagesDir
    const upRes = await worker.request('imageWrite', {
      uploadId: 'w3-04-up',
      seq: 0,
      dataB64: pngBytes.toString('base64'),
      last: true,
      w: 640,
      h: 480
    })
    assert.equal(upRes.ok, true)
    if (!upRes.ok || !upRes.image) assert.fail('expected upload ok')
    const validId = upRes.image.id
    const expectedFilePath = path.join(currentTestImagesDir, `${validId}.png`)

    // 2) W3-04 invalid IDs: rejected BEFORE fs or osascript!
    for (const badId of [
      '../x',
      '0123456789ABCDEF0123456789abcdef',
      '0123456789abcdef0123456789abcde',
      '0123456789abcdef0123456789abcdef0',
      '',
      null as unknown as string
    ]) {
      const res = await worker.request('imageCopy', { id: badId })
      assert.deepEqual(res, { ok: false, reason: 'invalid_id' }, `badId=${String(badId)}`)
    }
    assert.equal(statCallsForInvalid, 0)
    assert.equal(double.calls.length, 0)

    // 3) W3-04 non-existent valid ID -> missing, ZERO osascript calls!
    const missingRes = await worker.request('imageCopy', {
      id: '00000000000000000000000000000000'
    })
    assert.deepEqual(missingRes, { ok: false, reason: 'missing' })
    assert.equal(double.calls.length, 0)

    // 4) W3-04 valid existing ID -> calls osascript clip-write.js with exact filePath -> { ok: true }
    const okRes = await worker.request('imageCopy', { id: validId })
    assert.deepEqual(okRes, { ok: true })
    assert.equal(double.calls.length, 1)
    assert.equal(double.calls[0].file, OSASCRIPT_PATH)
    assert.deepEqual(double.calls[0].args, ['-l', 'JavaScript', expectedWriteScript, expectedFilePath])
    assert.equal(double.calls[0].options.timeout, OSASCRIPT_TIMEOUT_MS)
    assert.equal(double.calls[0].options.maxBuffer, OSASCRIPT_MAX_BUFFER_BYTES)
    assert.equal('shell' in (double.calls[0].options as Record<string, unknown>), false)

    // 5) W3-05 osascript failures: non-zero, timeout, ENOENT -> { ok: false, reason: 'copy_failed' }, code-only logs!
    assert.deepEqual(await worker.request('imageCopy', { id: validId }), {
      ok: false,
      reason: 'copy_failed'
    })
    assert.deepEqual(await worker.request('imageCopy', { id: validId }), {
      ok: false,
      reason: 'copy_failed'
    })
    assert.deepEqual(await worker.request('imageCopy', { id: validId }), {
      ok: false,
      reason: 'copy_failed'
    })
    assert.equal(double.calls.length, 4)

    const joinedLogs = worker.logs.join('\n')
    assert.match(joinedLogs, /code=1/)
    assert.match(joinedLogs, /timeout/)
    assert.match(joinedLogs, /code=ENOENT/)
    assert.equal(joinedLogs.includes(currentTestImagesDir), false)
    assert.equal(joinedLogs.includes(expectedFilePath), false)
    assert.equal(joinedLogs.includes(expectedWriteScript), false)
    assert.equal(joinedLogs.includes(validId), false)

    // 6) W3-05 file deleted on disk -> { ok: false, reason: 'missing' }, no osascript call
    await fs.unlink(expectedFilePath)
    assert.deepEqual(await worker.request('imageCopy', { id: validId }), {
      ok: false,
      reason: 'missing'
    })
    assert.equal(double.calls.length, 4)

    allWorkerAudits.push({
      name: 'W3-04-05',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('X1-01: strict mockHost rejects tooltip > 256, text > 64, invalid icon, and invalid tone with code=invalid_params', async () => {
    const host = mockHost({ capabilities: ['storage:own'] })
    let capturedApi: Parameters<NonNullable<Parameters<typeof mountWorker>[0]['default']>>[0] | null = null
    const probe = await mountWorker(
      {
        default: (orca) => {
          capturedApi = orca
        }
      },
      { host, commands: [] }
    )
    assert.ok(capturedApi)
    const callUpdate = (params: Record<string, unknown>) =>
      (capturedApi!.host.call as (m: string, p: unknown) => Promise<unknown>)('statusBar.update', params)

    const cases: Array<{ label: string; params: Record<string, unknown> }> = [
      {
        label: 'tooltip-257',
        params: { id: 'count', icon: 'edit', text: '1 on deck', tone: 'neutral', tooltip: 'a'.repeat(257) }
      },
      {
        label: 'text-65',
        params: { id: 'count', icon: 'edit', text: 'x'.repeat(65), tone: 'neutral', tooltip: 'ok' }
      },
      {
        label: 'invalid-icon',
        params: { id: 'count', icon: 'not-a-valid-icon', text: 'ok', tone: 'neutral', tooltip: 'ok' }
      },
      {
        label: 'invalid-tone',
        params: { id: 'count', icon: 'edit', text: 'ok', tone: 'magenta', tooltip: 'ok' }
      }
    ]

    for (const tc of cases) {
      await assert.rejects(
        () => callUpdate(tc.params),
        (err: unknown) =>
          typeof err === 'object' &&
          err !== null &&
          (err as { code?: unknown }).code === 'invalid_params'
      )
    }

    // Valid exact boundary (tooltip 256, text 64) succeeds!
    const okRes = await callUpdate({
      id: 'count',
      icon: 'edit',
      text: 'x'.repeat(64),
      tone: 'neutral',
      tooltip: 'y'.repeat(256)
    })
    assert.deepEqual(okRes, { ok: true })
    await probe.deactivate()
  })

  test('X1-02: en pencil open-miss regression on strict host never triggers invalid_params and never freezes count on restore, storage add, or storage delete', async () => {
    const baseNow = new Date(2026, 11, 10, 16, 20, 0).getTime()
    const clock = new FakeClock(baseNow)
    const img1 = makeFakeDraftImage('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    const img2 = makeFakeDraftImage('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    const img3 = makeFakeDraftImage('cccccccccccccccccccccccccccccccc')
    const img4 = makeFakeDraftImage('dddddddddddddddddddddddddddddddd')
    const emojiDraftText = `${'😀'.repeat(30)} extra text after worst-case emoji preview`

    const initialDrafts: DraftsData = {
      v: 1,
      items: [
        {
          id: 'd-1',
          text: emojiDraftText,
          parkedAt: baseNow - 30_000,
          updatedAt: baseNow - 30_000,
          images: [img1, img2, img3, img4]
        },
        { id: 'd-2', text: 'Second draft', parkedAt: baseNow - 60_000, updatedAt: baseNow - 60_000 },
        { id: 'd-3', text: 'Third draft', parkedAt: baseNow - 90_000, updatedAt: baseNow - 90_000 }
      ],
      deleted: []
    }

    const double = createExecDouble([
      { kind: 'ok' } // ondeck.open CLI succeeds (group room -> no panel check-in)
    ])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        uiLocale: { v: 2, locale: 'en' },
        drafts: toJsonDrafts(initialDrafts)
      }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    assert.equal(getLatestStatusBarById(host, 'count').text, '3 on deck')
    assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes(EN_GROUP_HINT), true)

    // 1) Trigger ondeck.open with NO panel check-in (group room open-miss)
    await triggerOpenAndExpireProbe(worker, clock)
    await clock.advance(PANEL_SHOWN_WAIT_MS)

    const countMissed = getLatestStatusBarById(host, 'count')
    assert.equal(countMissed.icon, 'info')
    assert.equal(countMissed.text, "Can't open")
    assert.equal(countMissed.tone, 'warning')
    assert.ok((countMissed.tooltip?.length ?? 0) <= STATUS_BAR_TOOLTIP_MAX_LENGTH)
    assert.equal(/[\r\n]/.test(countMissed.tooltip ?? ''), false)
    assert.equal(countMissed.tooltip?.includes(EN_GROUP_HINT), false)
    assert.equal(
      lastTooltipSegment(countMissed.tooltip),
      "Last 16:20: Panel didn't open. It can't open in group rooms; click here in a workspace or 1:1 bot chat"
    )
    assert.deepEqual(host.refusals, [], 'zero invalid_params refusals on open-miss')
    assert.equal(
      worker.logs.some((l) => l.includes('invalid_params')),
      false,
      'zero invalid_params logs on open-miss'
    )

    // 2) After 5s, restores cleanly to neutral "3 on deck" (not frozen!)
    await clock.advance(OPEN_MISS_MS)
    const countRestored = getLatestStatusBarById(host, 'count')
    assert.equal(countRestored.icon, 'edit')
    assert.equal(countRestored.text, '3 on deck')
    assert.equal(countRestored.tone, 'neutral')
    assert.equal(countRestored.tooltip?.includes(EN_GROUP_HINT), false)
    assert.equal(
      lastTooltipSegment(countRestored.tooltip),
      "Last 16:20: Panel didn't open. It can't open in group rooms; click here in a workspace or 1:1 bot chat"
    )

    // 3) Subsequent panel storage add & delete update count cleanly (not frozen!)
    const afterAddDrafts: DraftsData = {
      v: 1,
      items: [
        { id: 'd-4', text: 'Fourth parked from panel', parkedAt: baseNow, updatedAt: baseNow },
        ...initialDrafts.items
      ],
      deleted: []
    }
    const afterDeleteDrafts: DraftsData = {
      v: 1,
      items: initialDrafts.items.slice(1),
      deleted: [
        {
          id: initialDrafts.items[0].id,
          text: initialDrafts.items[0].text,
          parkedAt: initialDrafts.items[0].parkedAt,
          deletedAt: clock.now(),
          images: initialDrafts.items[0].images
        }
      ]
    }
    const writerPanel = () =>
      h(
        Stack,
        null,
        h(Button, { onPress: () => storage.set('drafts', toJsonDrafts(afterAddDrafts)) }, 'add-draft'),
        h(Button, { onPress: () => storage.set('drafts', toJsonDrafts(afterDeleteDrafts)) }, 'del-draft')
      )
    const panel = await mount(writerPanel, { host })
    await panel.press({ type: 'Button', text: 'add-draft' })
    await waitForStatusBarPredicate(
      host,
      () => getLatestStatusBarById(host, 'count').text === '4 on deck',
      'count rises to 4 on deck after panel add'
    )
    assert.equal(getLatestStatusBarById(host, 'count').text, '4 on deck')

    await panel.press({ type: 'Button', text: 'del-draft' })
    await waitForStatusBarPredicate(
      host,
      () => getLatestStatusBarById(host, 'count').text === '2 on deck',
      'count drops to 2 on deck after panel delete'
    )
    assert.equal(getLatestStatusBarById(host, 'count').text, '2 on deck')
    assert.deepEqual(host.refusals, [], 'zero invalid_params refusals across entire open-miss lifecycle')
    assert.equal(worker.logs.some((l) => l.includes('invalid_params')), false)

    allWorkerAudits.push({
      name: 'X1-02:en-open-miss-non-freeze',
      host,
      externalSetKeys: ['drafts', 'drafts'],
      logs: [...worker.logs],
      refusals: [...worker.refusals, ...panel.refusals]
    })
    await panel.unmount()
    await worker.deactivate()
  })

  test('X1-03: 1x self-healing retry on invalid_params retries once with title-only tooltip, logs 1 safe line, clears stale countLastLine, and never loops when retry also fails', async () => {
    const baseNow = new Date(2026, 11, 10, 16, 25, 0).getTime()
    const secretDraft = 'TOP_SECRET_DRAFT_RETRY_GUARD_777'
    allSensitiveStrings.push(secretDraft)

    // Part 1: Count open-miss update rejects once with code='invalid_params' -> retries ONCE immediately with same id/text/icon/tone and title-only tooltip -> succeeds!
    {
      const clock = new FakeClock(baseNow)
      let armedRejectCountOnce = false
      const observedCountCalls: StatusBarUpdateParams[] = []

      const double = createExecDouble([{ kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          uiLocale: { v: 2, locale: 'en' },
          drafts: toJsonDrafts({
            v: 1,
            items: [{ id: 'd1', text: secretDraft, parkedAt: baseNow - 60_000, updatedAt: baseNow - 60_000 }],
            deleted: []
          })
        },
        results: {
          'statusBar.update': (params: unknown) => {
            const p = params as StatusBarUpdateParams
            if (p.id === 'count' && armedRejectCountOnce) {
              observedCountCalls.push(p)
              if (observedCountCalls.length === 1) {
                throw hostError('invalid_params', 'simulated host rejection')
              }
            }
            return { ok: true }
          }
        }
      })

      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      await triggerOpenAndExpireProbe(worker, clock)
      armedRejectCountOnce = true
      await clock.advance(PANEL_SHOWN_WAIT_MS)
      armedRejectCountOnce = false

      assert.equal(observedCountCalls.length, 2, 'worker must retry exactly once on invalid_params')
      // First call had full fitted tooltip including Last segment
      assert.equal(observedCountCalls[0].id, 'count')
      assert.equal(observedCountCalls[0].text, "Can't open")
      assert.equal(observedCountCalls[0].icon, 'info')
      assert.equal(observedCountCalls[0].tone, 'warning')
      assert.equal(observedCountCalls[0].tooltip?.includes('Last 16:25:'), true)

      // Retry call kept exact same id, text, icon, tone and reduced tooltip to title-only!
      assert.deepEqual(observedCountCalls[1], {
        id: 'count',
        icon: 'info',
        text: "Can't open",
        tone: 'warning',
        tooltip: '1 draft parked'
      })

      // Exactly 1 concise diagnostic log line with item id and code ONLY — ZERO draft text or paths!
      const statusBarLogs = worker.logs.filter((l) => l.includes('statusBar update'))
      assert.equal(statusBarLogs.length, 1)
      assert.match(statusBarLogs[0], /id=count/)
      assert.match(statusBarLogs[0], /code=invalid_params/)
      assert.equal(statusBarLogs[0].includes(secretDraft), false)
      assert.equal(statusBarLogs[0].includes(currentTestImagesDir), false)
      assert.equal(statusBarLogs[0].includes('Application Support'), false)

      // After 5s timer expires, count restores cleanly without the stale Last segment (never frozen!)
      await clock.advance(OPEN_MISS_MS)
      const countRestored = getLatestStatusBarById(host, 'count')
      assert.equal(countRestored.text, '1 on deck')
      assert.equal(countRestored.tooltip?.includes(EN_GROUP_HINT), true)
      assert.equal(countRestored.tooltip?.includes('Last 16:25:'), false)

      await worker.deactivate()
    }

    // Part 2: Both initial call AND title-only retry reject with invalid_params (including message-only error without .code) -> retries AT MOST ONCE (total 2 calls), never loops!
    {
      const clock = new FakeClock(baseNow)
      let armedRejectAllCount = false
      const observedCountCalls: StatusBarUpdateParams[] = []

      const host = mockHost({
        capabilities: ['storage:own'],
        storage: { uiLocale: { v: 2, locale: 'en' } },
        results: {
          'statusBar.update': (params: unknown) => {
            const p = params as StatusBarUpdateParams
            if (p.id === 'count' && armedRejectAllCount) {
              observedCountCalls.push(p)
              if (observedCountCalls.length === 1) {
                throw new Error('host rejected with invalid_params')
              }
              throw hostError('invalid_params', 'retry also rejected')
            }
            return { ok: true }
          }
        }
      })

      const double = createExecDouble([{ kind: 'error', error: { code: 1 } }])
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      armedRejectAllCount = true
      await triggerOpenAndExpireProbe(worker, clock)
      armedRejectAllCount = false

      assert.equal(observedCountCalls.length, 2, 'must NOT retry more than once when retry also fails')
      assert.equal(observedCountCalls[1].tooltip, 'On Deck · No drafts parked')
      const retryLogs = worker.logs.filter((l) => l.includes('statusBar update'))
      assert.equal(retryLogs.length, 2)
      assert.match(retryLogs[0], /id=count.*code=invalid_params/)
      assert.match(retryLogs[1], /id=count.*code=invalid_params/)

      await worker.deactivate()
    }
  })

  test('X2-01: worker logs code-only diagnostics on imageWrite/imageRead/thumbWrite/imageCopy failures (incl. EACCES/ENOSPC) with ZERO paths/bytes/ids', async () => {
    const secretMarker = 'SECRET_IMAGE_BYTES_MARKER_X2'
    allSensitiveStrings.push(secretMarker)
    let failWriteMode: 'none' | 'eacces' | 'enospc' = 'eacces'

    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        imageStoreFsOps: {
          mkdir: async (p, opts) => {
            if (failWriteMode === 'eacces') {
              const err = new Error(`EACCES: cannot mkdir ${p} ${secretMarker}`) as Error & {
                code: string
              }
              err.code = 'EACCES'
              throw err
            }
            return await (
              nodeFsPromises as unknown as {
                mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
              }
            ).mkdir(p, opts)
          },
          writeFile: async (p, data) => {
            if (failWriteMode === 'enospc' && p.includes('.thumb.jpg')) {
              const err = new Error(`ENOSPC: disk full at ${p} ${secretMarker}`) as Error & {
                code: string
              }
              err.code = 'ENOSPC'
              throw err
            }
            await fs.writeFile(p, data)
          }
        }
      }),
      { host }
    )

    const validPng = makeTestPng(256, 32, 32, 0x22)
    const validPngB64 = validPng.toString('base64')
    const badMagicB64 = Buf.from(`%PDF-1.7 ${secretMarker}`, 'utf8').toString('base64')

    // 1) imageWrite mkdir EACCES -> logs fs code=EACCES and reason=write_failed
    assert.deepEqual(
      await worker.request('imageWrite', {
        uploadId: 'x2-eacces',
        seq: 0,
        dataB64: validPngB64,
        last: true,
        w: 32,
        h: 32
      }),
      { ok: false, reason: 'write_failed' }
    )

    // 2) imageWrite bad_image -> logs reason=bad_image
    assert.deepEqual(
      await worker.request('imageWrite', {
        uploadId: 'x2-bad',
        seq: 0,
        dataB64: badMagicB64,
        last: true
      }),
      { ok: false, reason: 'bad_image' }
    )

    // 3) Upload valid PNG, then thumbWrite too_big & thumbWrite ENOSPC
    failWriteMode = 'enospc'
    const saved = await worker.request('imageWrite', {
      uploadId: 'x2-ok',
      seq: 0,
      dataB64: validPngB64,
      last: true,
      w: 32,
      h: 32
    })
    assert.equal(saved.ok, true)
    if (!saved.ok || !saved.image) assert.fail('expected saved image')
    const savedId = saved.image.id

    assert.deepEqual(
      await worker.request('thumbWrite', {
        id: savedId,
        dataB64: Buf.alloc(MAX_THUMB_BYTES + 1, 0xaa).toString('base64')
      }),
      { ok: false, reason: 'too_big' }
    )
    assert.deepEqual(
      await worker.request('thumbWrite', {
        id: savedId,
        dataB64: Buf.alloc(256, 0xbb).toString('base64')
      }),
      { ok: false, reason: 'write_failed' }
    )

    // 4) imageRead missing & imageCopy missing / invalid_id
    assert.deepEqual(
      await worker.request('imageRead', {
        id: '00000000000000000000000000000000',
        kind: 'full',
        offset: 0
      }),
      { ok: false, reason: 'missing' }
    )
    assert.deepEqual(
      await worker.request('imageCopy', { id: '00000000000000000000000000000000' }),
      { ok: false, reason: 'missing' }
    )
    assert.deepEqual(
      await worker.request('imageCopy', { id: '../escape' }),
      { ok: false, reason: 'invalid_id' }
    )

    const joined = worker.logs.join('\n')
    assert.match(joined, /imageWrite fs failed: code=EACCES/)
    assert.match(joined, /imageWrite failed: reason=write_failed seq=0/)
    assert.match(joined, /imageWrite failed: reason=bad_image seq=0/)
    assert.match(joined, /thumbWrite failed: reason=too_big/)
    assert.match(joined, /thumbWrite fs failed: code=ENOSPC/)
    assert.match(joined, /thumbWrite failed: reason=write_failed/)
    assert.match(joined, /imageRead failed: reason=missing kind=full offset=0/)
    assert.match(joined, /imageCopy failed: reason=missing/)
    assert.match(joined, /imageCopy failed: reason=invalid_id/)

    assert.equal(joined.includes(secretMarker), false)
    assert.equal(joined.includes(currentTestImagesDir), false)
    assert.equal(joined.includes(savedId), false)
    assert.equal(joined.includes(validPngB64), false)
    assert.equal(joined.includes('../escape'), false)

    allWorkerAudits.push({
      name: 'X2-01',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('Y-01: worker ignores legacy { v: 1, locale: "zh-CN" } immediately, renders English without opening panel, logs no errors, and writes nothing', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        uiLocale: { v: 1, locale: 'zh-CN' },
        drafts: toJsonDrafts({
          v: 1,
          items: [
            {
              id: 'd-legacy',
              text: 'Owner draft',
              parkedAt: 1_700_000_000_000,
              updatedAt: 1_700_000_000_000
            }
          ],
          deleted: []
        })
      }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getEnv: () => ({ LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' })
      }),
      { host }
    )

    assert.equal(getLatestStatusBarById(host, 'count').text, '1 on deck')
    assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes('1 draft parked'), true)
    assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes(EN_GROUP_HINT), true)
    assert.deepEqual(
      getStatusBarUpdates(host).map((u) => u.id),
      ['count']
    )
    assert.deepEqual(host.callsOf('storage.set'), [])
    assert.deepEqual(host.callsOf('storage.delete'), [])
    assert.deepEqual(worker.logs, [])

    allWorkerAudits.push({
      name: 'Y-01',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('Y-05: bad uiLocale values ({ v: 2 }, { v: 3, locale: "en" }, { v: 2, locale: "" }) fall back to English without errors or writes', async () => {
    const badValues: Array<{ label: string; value: JsonValue }> = [
      { label: 'v2-missing-locale', value: { v: 2 } },
      { label: 'v3-en', value: { v: 3, locale: 'en' } },
      { label: 'v2-empty-locale', value: { v: 2, locale: '' } }
    ]

    for (const tc of badValues) {
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: { uiLocale: tc.value }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: createExecDouble().execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getEnv: () => ({ LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' })
        }),
        { host }
      )

      assert.equal(
        getLatestStatusBarById(host, 'count').tooltip,
        `On Deck · No drafts parked · ${EN_GROUP_HINT}`,
        tc.label
      )
      assert.deepEqual(
        getStatusBarUpdates(host).map((u) => u.id),
        ['count'],
        tc.label
      )
      assert.deepEqual(host.callsOf('storage.set'), [], `${tc.label} must not write`)
      assert.deepEqual(worker.logs, [], `${tc.label} must not log errors`)

      allWorkerAudits.push({
        name: `Y-05:${tc.label}`,
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('Z-02: extractClipWriteReason & worker imageCopy log allowlisted structured failure reasons and NEVER leak raw stderr, paths, IDs, or secrets', async () => {
    // 1) Pure helper checks across all allowlisted tokens & fallback classifiers
    for (const token of CLIP_WRITE_REASON_ALLOWLIST) {
      assert.equal(extractClipWriteReason(token), token)
      assert.equal(
        extractClipWriteReason(
          `/Users/alice/secret/scripts/clip-write.js: execution error: Error: Error: ${token} (-2700)\n`
        ),
        token
      )
    }
    assert.equal(
      extractClipWriteReason(
        'scripts/clip-write.js: execution error: Error: TypeError: pb.clearContents is not a function. (-2700)'
      ),
      'jxa_type_error'
    )
    assert.equal(
      extractClipWriteReason('scripts/clip-write.js:1:2: script error: SyntaxError: Unexpected EOF'),
      'jxa_syntax_error'
    )
    assert.equal(
      extractClipWriteReason('scripts/clip-write.js: execution error: ReferenceError: missingVar'),
      'jxa_ref_error'
    )
    assert.equal(
      extractClipWriteReason('scripts/clip-write.js: execution error: Something unexpected (-2700)'),
      'jxa_error'
    )
    assert.equal(
      extractClipWriteReason(
        '/Users/alice/invalid_image/scripts/clip-write.js: execution error: Error: png_failed (-2700)'
      ),
      'png_failed'
    )
    assert.equal(extractClipWriteReason('/Users/alice/secret-draft-token.png failed'), null)
    assert.equal(extractClipWriteReason(''), null)
    assert.equal(extractClipWriteReason(undefined), null)

    // 2) End-to-end worker imageCopy logs allowlisted reasons only, with ZERO leaks
    const secretStderrToken = 'TOP_SECRET_STDERR_LEAK_GUARD_Z02'
    allSensitiveStrings.push(secretStderrToken)
    const expectedWriteScript = path.join(resolveDefaultScriptsDir(), CLIP_WRITE_SCRIPT)
    const pngBytes = makeTestPng(2048, 320, 240, 0x77)

    const double = createExecDouble([
      {
        kind: 'error',
        error: { code: 1, message: `${secretStderrToken} ${expectedWriteScript}` },
        stderr: `${expectedWriteScript}: execution error: Error: Error: png_failed (-2700) ${secretStderrToken}`
      },
      {
        kind: 'error',
        error: { code: 1, message: secretStderrToken },
        stderr: `${expectedWriteScript}: execution error: Error: TypeError: pb.clearContents is not a function ${secretStderrToken}`
      },
      {
        kind: 'error',
        error: { code: 1 },
        stderr: `${expectedWriteScript}: execution error: Error: invalid_image (-2700)`
      },
      {
        kind: 'error',
        error: { code: 1 },
        stderr: `${expectedWriteScript}: execution error: Error: pasteboard_write_failed (-2700)`
      },
      {
        kind: 'error',
        error: { code: 1 },
        stderr: `unclassified failure at ${currentTestImagesDir}/secret.png ${secretStderrToken}`
      },
      {
        kind: 'ok',
        stdout: JSON.stringify({ ok: false, reason: 'bitmap_failed' })
      },
      {
        kind: 'ok',
        stdout: JSON.stringify({ ok: false, reason: `/Users/secret/${secretStderrToken}.png` })
      }
    ])

    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH
      }),
      { host }
    )

    const upRes = await worker.request('imageWrite', {
      uploadId: 'z02-up',
      seq: 0,
      dataB64: pngBytes.toString('base64'),
      last: true,
      w: 320,
      h: 240
    })
    assert.equal(upRes.ok, true)
    if (!upRes.ok || !upRes.image) assert.fail('expected upload ok')
    const imgId = upRes.image.id
    const imgPath = path.join(currentTestImagesDir, `${imgId}.png`)

    for (let i = 0; i < 7; i += 1) {
      const res = await worker.request('imageCopy', { id: imgId })
      assert.deepEqual(res, { ok: false, reason: 'copy_failed' })
    }

    // Verify exact log lines for each failure mode
    assert.deepEqual(worker.logs, [
      'imageCopy failed: code=1 reason=png_failed',
      'imageCopy failed: code=1 reason=jxa_type_error',
      'imageCopy failed: code=1 reason=invalid_image',
      'imageCopy failed: code=1 reason=pasteboard_write_failed',
      'imageCopy failed: code=1',
      'imageCopy failed: reason=bitmap_failed',
      'imageCopy failed: reason=script_false'
    ])

    const joined = worker.logs.join('\n')
    assert.equal(joined.includes(secretStderrToken), false)
    assert.equal(joined.includes(expectedWriteScript), false)
    assert.equal(joined.includes(currentTestImagesDir), false)
    assert.equal(joined.includes(imgPath), false)
    assert.equal(joined.includes(imgId), false)

    // Production worker NEVER passes ON_DECK_TEST_PASTEBOARD or alters the 4-arg osascript contract
    assert.equal(double.calls.length, 7)
    for (const call of double.calls) {
      assert.equal(call.file, OSASCRIPT_PATH)
      assert.deepEqual(call.args, ['-l', 'JavaScript', expectedWriteScript, imgPath])
      assert.equal(typeof call.options.env, 'object')
      assert.notEqual(call.options.env, null)
      assert.equal('ON_DECK_TEST_PASTEBOARD' in call.options.env!, false)
    }

    allWorkerAudits.push({
      name: 'Z-02',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('Z-02b: worker imageCopy strips ON_DECK_TEST_PASTEBOARD from osascript env while preserving PATH/HOME/LANG', async () => {
    const expectedWriteScript = path.join(resolveDefaultScriptsDir(), CLIP_WRITE_SCRIPT)
    const pngBytes = makeTestPng(2048, 320, 240, 0x5c)
    const sourceEnv: Record<string, string | undefined> = {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/tester',
      LANG: 'en_US.UTF-8',
      ON_DECK_TEST_PASTEBOARD: 'com.ondeck.test.should-not-pass'
    }

    const double = createExecDouble([{ kind: 'ok', stdout: JSON.stringify({ ok: true }) }])
    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getEnv: () => sourceEnv
      }),
      { host }
    )

    const upRes = await worker.request('imageWrite', {
      uploadId: 'z02b-up',
      seq: 0,
      dataB64: pngBytes.toString('base64'),
      last: true,
      w: 320,
      h: 240
    })
    assert.equal(upRes.ok, true)
    if (!upRes.ok || !upRes.image) assert.fail('expected upload ok')
    const imgId = upRes.image.id
    const imgPath = path.join(currentTestImagesDir, `${imgId}.png`)

    const copyRes = await worker.request('imageCopy', { id: imgId })
    assert.deepEqual(copyRes, { ok: true })
    assert.equal(double.calls.length, 1)

    const call = double.calls[0]
    assert.equal(call.file, OSASCRIPT_PATH)
    assert.deepEqual(call.args, ['-l', 'JavaScript', expectedWriteScript, imgPath])
    assert.equal(call.options.timeout, OSASCRIPT_TIMEOUT_MS)
    assert.equal(call.options.maxBuffer, OSASCRIPT_MAX_BUFFER_BYTES)
    assert.equal(call.options.encoding, 'utf8')
    assert.equal(typeof call.options.env, 'object')
    assert.notEqual(call.options.env, null)
    assert.equal('ON_DECK_TEST_PASTEBOARD' in call.options.env!, false)
    assert.equal(call.options.env?.ON_DECK_TEST_PASTEBOARD, undefined)
    assert.equal(call.options.env?.PATH, '/usr/bin:/bin')
    assert.equal(call.options.env?.HOME, '/Users/tester')
    assert.equal(call.options.env?.LANG, 'en_US.UTF-8')
    // Must not mutate the source env object returned by deps.getEnv()
    assert.equal(sourceEnv.ON_DECK_TEST_PASTEBOARD, 'com.ondeck.test.should-not-pass')

    allWorkerAudits.push({
      name: 'Z-02b',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('T4-01: fake clock — shown{visible:true} within 400ms calls commands.run({ action: "sidebar.right.toggle" }) once, skips CLI, keeps pencil normal', async () => {
    assert.equal(PANEL_PING_WAIT_MS, 400)
    const clock = new FakeClock(new Date(2026, 11, 10, 17, 0, 0).getTime())
    const double = createExecDouble([{ kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own', 'workspace:write'],
      storage: {
        uiLocale: { v: 2, locale: 'en' },
        drafts: toJsonDrafts({
          v: 1,
          items: [{ id: 'd-t401', text: 'Visible toggle test', parkedAt: 1000, updatedAt: 1000 }],
          deleted: []
        })
      }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    const statusBarCountBefore = getStatusBarUpdatesById(host, 'count').length
    const openPromise = worker.command(COMMAND_OPEN)
    await flushMicrotasks()

    assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 1)
    assert.equal(double.calls.length, 0)
    assert.deepEqual(host.callsOf('commands.run'), [])

    // At 300ms (< 400ms), panel replies shown{visible:true}
    await clock.advance(300)
    assert.equal(double.calls.length, 0)
    assert.deepEqual(host.callsOf('commands.run'), [])

    const ack = await worker.request('shown', { visible: true })
    assert.deepEqual(ack, { ok: true })
    await openPromise

    assert.deepEqual(host.callsOf('commands.run'), [{ action: 'sidebar.right.toggle' }])
    assert.equal(double.calls.length, 0, 'CLI must NOT run when panel is visible')
    assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 1, 'no post-CLI ping')

    // Even after advancing past 400ms + 1500ms, pencil stays normal (not yellow, no Last line)
    await clock.advance(PANEL_PING_WAIT_MS + PANEL_SHOWN_WAIT_MS + 500)
    assert.equal(getStatusBarUpdatesById(host, 'count').length, statusBarCountBefore)
    const countItem = getLatestStatusBarById(host, 'count')
    assert.equal(countItem.tone, 'neutral')
    assert.equal(countItem.icon, 'edit')
    assert.equal(countItem.text, '1 on deck')
    assert.equal(countItem.tooltip?.includes('Last '), false)
    assert.equal(clock.pendingCount(), 0)

    allWorkerAudits.push({
      name: 'T4-01',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('T4-02: fake clock — no shown within 400ms runs CLI plugin open, waits 1.5s, and calls commands.run 0 times', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 17, 5, 0).getTime())
    const double = createExecDouble([{ kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own', 'workspace:write'],
      storage: { uiLocale: { v: 2, locale: 'en' } }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    const openPromise = worker.command(COMMAND_OPEN)
    await flushMicrotasks()
    assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 1)

    // Still waiting at 399ms: neither CLI nor commands.run has fired yet
    await clock.advance(PANEL_PING_WAIT_MS - 1)
    assert.equal(double.calls.length, 0)
    assert.deepEqual(host.callsOf('commands.run'), [])

    // At 400ms: probe expires -> CLI plugin open runs and posts check-in ping
    await clock.advance(1)
    await openPromise

    assert.equal(double.calls.length, 1)
    assert.equal(double.calls[0].file, EXPECTED_CLI_PATH)
    assert.deepEqual(double.calls[0].args, [
      'plugin',
      'open',
      DEFAULT_PLUGIN_KEY,
      '--panel',
      'drafts',
      '--json'
    ])
    assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 2)
    assert.deepEqual(host.callsOf('commands.run'), [])

    // Still waits 1.5s before turning yellow
    await clock.advance(PANEL_SHOWN_WAIT_MS - 1)
    assert.equal(getLatestStatusBarById(host, 'count').tone, 'neutral')
    await clock.advance(1)
    assert.equal(getLatestStatusBarById(host, 'count').tone, 'warning')
    assert.equal(getLatestStatusBarById(host, 'count').text, "Can't open")
    assert.deepEqual(host.callsOf('commands.run'), [])

    allWorkerAudits.push({
      name: 'T4-02',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
    assert.equal(clock.pendingCount(), 0)
  })

  test('T4-03: fake clock — shown{visible:false} within 400ms resolves probe immediately as not visible, runs CLI, 0 commands.run', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 17, 10, 0).getTime())
    const double = createExecDouble([{ kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own', 'workspace:write'],
      storage: { uiLocale: { v: 2, locale: 'en' } }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    const openPromise = worker.command(COMMAND_OPEN)
    await flushMicrotasks()
    await clock.advance(150)
    assert.equal(double.calls.length, 0)

    // shown{visible:false} at 150ms immediately resolves probe -> CLI runs BEFORE 400ms!
    const ack = await worker.request('shown', { visible: false })
    assert.deepEqual(ack, { ok: true })
    await openPromise

    assert.equal(double.calls.length, 1, 'CLI should run immediately without waiting full 400ms')
    assert.deepEqual(host.callsOf('commands.run'), [])
    assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 2)

    await clock.advance(PANEL_SHOWN_WAIT_MS)
    assert.equal(getLatestStatusBarById(host, 'count').tone, 'warning')
    assert.equal(getLatestStatusBarById(host, 'count').text, "Can't open")
    assert.deepEqual(host.callsOf('commands.run'), [])

    allWorkerAudits.push({
      name: 'T4-03',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
    assert.equal(clock.pendingCount(), 0)
  })

  test('T4-04: fake clock — late shown{visible:true} at 450ms (after 400ms probe expiry) does NOT trigger commands.run', async () => {
    // Subcase A: CLI is still in flight at 450ms when late shown{visible:true} arrives
    {
      const clock = new FakeClock(new Date(2026, 11, 10, 17, 15, 0).getTime())
      const double = createExecDouble([{ kind: 'deferred' }])
      const host = mockHost({
        capabilities: ['storage:own', 'workspace:write'],
        storage: { uiLocale: { v: 2, locale: 'en' } }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      const openPromise = worker.command(COMMAND_OPEN)
      await flushMicrotasks()

      // At 400ms: probe expires, CLI starts running (still deferred)
      await clock.advance(PANEL_PING_WAIT_MS)
      assert.equal(double.calls.length, 1)
      assert.deepEqual(host.callsOf('commands.run'), [])

      // At 450ms: late shown{visible:true} arrives while CLI is running -> must NOT call commands.run!
      await clock.advance(50)
      await worker.request('shown', { visible: true })
      assert.deepEqual(host.callsOf('commands.run'), [])

      // Release CLI -> finishes cleanly without false warning or toggle
      double.releaseDeferred(0)
      await openPromise
      await clock.advance(PANEL_SHOWN_WAIT_MS + 500)

      assert.deepEqual(host.callsOf('commands.run'), [])
      assert.equal(double.calls.length, 1)
      assert.equal(getLatestStatusBarById(host, 'count').tone, 'neutral')

      allWorkerAudits.push({
        name: 'T4-04:in-flight-cli',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
      assert.equal(clock.pendingCount(), 0)
    }

    // Subcase B: CLI already resolved at 400ms, late shown{visible:true} arrives at 450ms during 1.5s wait
    {
      const clock = new FakeClock(new Date(2026, 11, 10, 17, 16, 0).getTime())
      const double = createExecDouble([{ kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own', 'workspace:write'],
        storage: { uiLocale: { v: 2, locale: 'en' } }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      await triggerOpenAndExpireProbe(worker, clock)
      assert.equal(double.calls.length, 1)
      assert.deepEqual(host.callsOf('commands.run'), [])

      // At 450ms: late shown{visible:true} arrives -> clears 1.5s check-in, NEVER calls commands.run
      await clock.advance(50)
      await worker.request('shown', { visible: true })
      await clock.advance(PANEL_SHOWN_WAIT_MS + 500)

      assert.deepEqual(host.callsOf('commands.run'), [])
      assert.equal(double.calls.length, 1)
      assert.equal(getLatestStatusBarById(host, 'count').tone, 'neutral')

      allWorkerAudits.push({
        name: 'T4-04:post-cli-wait',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
      assert.equal(clock.pendingCount(), 0)
    }
  })

  test('T4-05: capability_denied and host.has("commands.run") === false do not collapse, skip CLI, do not throw, keep pencil normal, and log toggle_denied AT MOST ONCE per worker run', async () => {
    // Part (a): Host denies workspace:write -> commands.run rejects with capability_denied
    {
      const clock = new FakeClock(new Date(2026, 11, 10, 17, 20, 0).getTime())
      const double = createExecDouble([{ kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: { uiLocale: { v: 2, locale: 'en' } }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      // Click 3 times while panel is visible -> every click hits capability_denied, NEVER throws, NEVER runs CLI, logs toggle_denied ONCE
      for (let i = 0; i < 3; i += 1) {
        const openPromise = worker.command(COMMAND_OPEN)
        await flushMicrotasks()
        await clock.advance(100)
        await worker.request('shown', { visible: true })
        await openPromise
      }

      assert.equal(double.calls.length, 0, 'CLI must NOT run on capability_denied')
      assert.equal(host.callsOf('commands.run').length, 3)
      for (const params of host.callsOf('commands.run')) {
        assert.deepEqual(params, { action: 'sidebar.right.toggle' })
      }
      assert.equal(
        worker.logs.filter((line) => line === 'toggle_denied').length,
        1,
        'toggle_denied must be logged at most once per worker activation'
      )
      assert.equal(getLatestStatusBarById(host, 'count').tone, 'neutral')
      assert.equal(getLatestStatusBarById(host, 'count').icon, 'edit')
      assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes('Last '), false)

      allWorkerAudits.push({
        name: 'T4-05:capability-denied',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals],
        allowToggleDeniedRefusals: true
      })
      await worker.deactivate()
      assert.equal(clock.pendingCount(), 0)
    }

    // Part (b): host.has('commands.run') === false -> NEVER calls commands.run, NEVER runs CLI, logs toggle_denied ONCE
    {
      const clock = new FakeClock(new Date(2026, 11, 10, 17, 25, 0).getTime())
      const double = createExecDouble([{ kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own', 'workspace:write'],
        storage: { uiLocale: { v: 2, locale: 'en' } }
      })
      const baseWorker = createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      })
      const wrappedModule = {
        default: (orca: OrcaWorkerApi) =>
          baseWorker.default({
            ...orca,
            host: {
              call: orca.host.call.bind(orca.host),
              has: (method: string) =>
                method === 'commands.run' ? false : orca.host.has(method)
            }
          }),
        deactivate: () => baseWorker.deactivate()
      }
      const worker = await mountWorker(wrappedModule, { host })

      for (let i = 0; i < 3; i += 1) {
        const openPromise = worker.command(COMMAND_OPEN)
        await flushMicrotasks()
        await clock.advance(100)
        await worker.request('shown', { visible: true })
        await openPromise
      }

      assert.deepEqual(host.callsOf('commands.run'), [], 'must not call commands.run when host.has returns false')
      assert.equal(double.calls.length, 0, 'CLI must NOT run when host.has returns false')
      assert.equal(
        worker.logs.filter((line) => line === 'toggle_denied').length,
        1,
        'toggle_denied must be logged at most once per worker activation'
      )
      assert.equal(getLatestStatusBarById(host, 'count').tone, 'neutral')
      assert.equal(getLatestStatusBarById(host, 'count').icon, 'edit')

      allWorkerAudits.push({
        name: 'T4-05:host-has-false',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
      assert.equal(clock.pendingCount(), 0)
    }

    // Part (c): Non-capability_denied error (e.g. action_failed) caught cleanly, code-only log, no CLI, no yellow
    {
      const secretMsg = 'SECRET_TOGGLE_ERR_PATH_T405'
      allSensitiveStrings.push(secretMsg)
      const clock = new FakeClock(new Date(2026, 11, 10, 17, 26, 0).getTime())
      const double = createExecDouble([{ kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own', 'workspace:write'],
        storage: { uiLocale: { v: 2, locale: 'en' } },
        results: {
          'commands.run': () => {
            throw hostError('action_failed', `failed at ${secretMsg}`)
          }
        }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      const openPromise = worker.command(COMMAND_OPEN)
      await flushMicrotasks()
      await clock.advance(50)
      await worker.request('shown', { visible: true })
      await openPromise

      assert.equal(double.calls.length, 0)
      assert.deepEqual(host.callsOf('commands.run'), [{ action: 'sidebar.right.toggle' }])
      assert.equal(worker.logs.includes('toggle_denied'), false)
      assert.ok(worker.logs.some((line) => line === 'ondeck.toggle failed: code=action_failed'))
      assert.equal(worker.logs.join('\n').includes(secretMsg), false)
      assert.equal(getLatestStatusBarById(host, 'count').tone, 'neutral')

      allWorkerAudits.push({
        name: 'T4-05:action-failed',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
      assert.equal(clock.pendingCount(), 0)
    }
  })

  test('T4-06: double-click during first 400ms wait serializes one-at-a-time and re-evaluates on second click (open->open stays open; open->visible toggles closed)', async () => {
    // Subcase A: Click 1 & Click 2 arrive 100ms apart; panel doesn't reply in either 400ms probe -> both run CLI sequentially, 0 commands.run
    {
      const clock = new FakeClock(new Date(2026, 11, 10, 17, 30, 0).getTime())
      const double = createExecDouble([{ kind: 'ok' }, { kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own', 'workspace:write'],
        storage: { uiLocale: { v: 2, locale: 'en' } }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      const firstClick = worker.command(COMMAND_OPEN)
      await flushMicrotasks()
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 1)

      // Second click arrives while first click is inside its 400ms probe -> queued, does NOT post a second probe yet
      await clock.advance(100)
      const secondClick = worker.command(COMMAND_OPEN)
      await flushMicrotasks()
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 1)
      assert.equal(double.calls.length, 0)

      // First click's 400ms probe finishes at +300ms -> CLI #1 runs, post-CLI ping #2 fires, then click 2 starts probe ping #3!
      await clock.advance(PANEL_PING_WAIT_MS - 100)
      await firstClick
      assert.equal(double.calls.length, 1)
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 3)
      assert.deepEqual(host.callsOf('commands.run'), [])

      // Second click's 400ms probe expires without reply -> CLI #2 runs (panel stays open), 0 commands.run
      await clock.advance(PANEL_PING_WAIT_MS)
      await secondClick
      assert.equal(double.calls.length, 2)
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 4)
      assert.deepEqual(host.callsOf('commands.run'), [])

      allWorkerAudits.push({
        name: 'T4-06:open-then-no-reply',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
      assert.equal(clock.pendingCount(), 0)
    }

    // Subcase B: Click 1 opens via CLI; queued Click 2 probes and gets shown{visible:true} -> toggles closed once!
    {
      const clock = new FakeClock(new Date(2026, 11, 10, 17, 35, 0).getTime())
      const double = createExecDouble([{ kind: 'ok' }, { kind: 'ok' }])
      const host = mockHost({
        capabilities: ['storage:own', 'workspace:write'],
        storage: { uiLocale: { v: 2, locale: 'en' } }
      })
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host }
      )

      const firstClick = worker.command(COMMAND_OPEN)
      await flushMicrotasks()
      await clock.advance(100)
      const secondClick = worker.command(COMMAND_OPEN)
      await flushMicrotasks()
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 1)

      // First click probe times out -> runs CLI #1 -> finishes -> second click starts its 400ms probe
      await clock.advance(PANEL_PING_WAIT_MS - 100)
      await firstClick
      assert.equal(double.calls.length, 1)
      assert.deepEqual(host.callsOf('commands.run'), [])

      // Panel is now open and replies shown{visible:true} at +120ms during second click's probe -> toggles closed!
      await clock.advance(120)
      await worker.request('shown', { visible: true })
      await secondClick

      assert.equal(double.calls.length, 1, 'second click must toggle closed, NOT re-run CLI')
      assert.deepEqual(host.callsOf('commands.run'), [{ action: 'sidebar.right.toggle' }])

      // Advance past 1.5s: click 1's open-check timer was cleared, so pencil stays normal
      await clock.advance(PANEL_SHOWN_WAIT_MS + 500)
      assert.equal(getLatestStatusBarById(host, 'count').tone, 'neutral')

      allWorkerAudits.push({
        name: 'T4-06:open-then-visible',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
      assert.equal(clock.pendingCount(), 0)
    }
  })

  test('S5-01: static guard — manifest declares exact v0.3.4 caps/command, commands.run appears EXACTLY ONCE in production src/ with hard-coded literal sidebar.right.toggle, and ZERO workspace/editor/project/terminal calls', async () => {
    assert.equal(manifest.version, '0.3.4')
    assert.deepEqual(manifest.capabilities, [
      { kind: 'storage:own' },
      { kind: 'workspace:write' }
    ])
    assert.deepEqual(manifest.contributes.commands, [
      { id: COMMAND_OPEN, title: 'On Deck: Open/Close' }
    ])
    assert.deepEqual(manifest.contributes.statusBarItems, [
      { id: 'count', icon: 'edit', command: COMMAND_OPEN }
    ])

    const srcRoot = path.dirname(fileURLToPath(import.meta.url))
    const productionFiles: string[] = []
    async function walkProdTs(dir: string): Promise<void> {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name)
        const relPath = path.relative(srcRoot, fullPath)
        if (entry.isDirectory()) {
          if (relPath === 'test-support' || relPath.startsWith('test-support/')) {
            continue
          }
          await walkProdTs(fullPath)
        } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
          productionFiles.push(fullPath)
        }
      }
    }
    await walkProdTs(srcRoot)
    assert.ok(productionFiles.length >= 5, `expected production .ts files under src/, got ${productionFiles.length}`)

    const commandsRunMatches: Array<{ file: string; line: number; text: string }> = []
    const forbiddenPatterns: Array<{ name: string; regex: RegExp }> = [
      { name: 'workspace.*', regex: /\bworkspace\./g },
      { name: 'editor.open', regex: /\beditor\.open\b/g },
      { name: 'project.setHidden', regex: /\bproject\.setHidden\b/g },
      { name: 'terminal.focus', regex: /\bterminal\.focus\b/g },
      { name: 'terminal.create', regex: /\bterminal\.create\b/g },
      { name: 'terminal.close', regex: /\bterminal\.close\b/g },
      { name: 'terminal.sendText', regex: /\bterminal\.sendText\b/g }
    ]

    for (const file of productionFiles) {
      const content = await fs.readFile(file, 'utf8')
      const rel = path.relative(srcRoot, file)
      const lines = content.split('\n')
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        const matches = line.match(/commands\.run/g)
        if (matches) {
          for (let m = 0; m < matches.length; m += 1) {
            commandsRunMatches.push({ file: rel, line: i + 1, text: line })
          }
        }
      }
      for (const fp of forbiddenPatterns) {
        assert.equal(
          fp.regex.test(content),
          false,
          `forbidden host API reference ${fp.name} found in production file src/${rel}`
        )
      }
    }

    assert.equal(
      commandsRunMatches.length,
      1,
      `commands.run must appear EXACTLY ONCE in production src/, found ${commandsRunMatches.length}: ${JSON.stringify(commandsRunMatches)}`
    )
    assert.equal(commandsRunMatches[0].file, 'worker.ts')
    assert.match(
      commandsRunMatches[0].text,
      /['"]commands\.run['"].*action:\s*['"]sidebar\.right\.toggle['"]/,
      `commands.run must bind hard-coded literal action 'sidebar.right.toggle': ${commandsRunMatches[0].text}`
    )

    // Verify no variable or dynamic action reaches orca.host.call for commands.run in src/worker.ts
    const workerSrc = await fs.readFile(path.join(srcRoot, 'worker.ts'), 'utf8')
    const hostCallMatches = workerSrc.match(/orca\.host\.call\([^)]*\)/g) ?? []
    assert.ok(hostCallMatches.length >= 2, 'expected statusBar.update and TOGGLE_RIGHT_SIDEBAR host calls')
    for (const callExpr of hostCallMatches) {
      const isStatusBar = callExpr.includes("'statusBar.update'")
      const isHardCodedToggle = callExpr.includes(
        'TOGGLE_RIGHT_SIDEBAR.method, TOGGLE_RIGHT_SIDEBAR.params'
      )
      assert.ok(
        isStatusBar || isHardCodedToggle,
        `unexpected orca.host.call in src/worker.ts: ${callExpr}`
      )
    }
  })

  test('Y-07: across all worker tests, worker performs ZERO storage writes/deletes (not even inbox.*), ONLY updates count, ONLY calls commands.run with literal sidebar.right.toggle, runs strictly 3 fixed binaries without shell (ZERO pbpaste / clip-read.js), and leaks ZERO sensitive content', () => {
    assert.ok(allWorkerAudits.length >= 20, `expected audits from all worker tests, got ${allWorkerAudits.length}`)

    const allowedMethods = new Set([
      'storage.get',
      'storage.keys',
      'storage.set',
      'statusBar.update',
      'commands.run'
    ])

    for (const audit of allWorkerAudits) {
      if (audit.allowToggleDeniedRefusals) {
        assert.ok(audit.refusals.length > 0, `${audit.name} expected intentional capability_denied refusal`)
        for (const refusal of [...audit.refusals, ...audit.host.refusals]) {
          assert.equal(refusal.method, 'commands.run', `${audit.name} unexpected refused method: ${refusal.method}`)
          assert.equal(refusal.code, 'capability_denied', `${audit.name} unexpected refusal code: ${refusal.code}`)
        }
      } else {
        assert.deepEqual(audit.refusals, [], `${audit.name} had worker refusals`)
        assert.deepEqual(audit.host.refusals, [], `${audit.name} had host refusals`)
      }

      for (const call of audit.host.calls) {
        assert.ok(
          allowedMethods.has(call.method),
          `${audit.name} called unexpected host method: ${call.method}`
        )
        if (call.method === 'commands.run') {
          assert.deepEqual(
            call.params,
            { action: 'sidebar.right.toggle' },
            `${audit.name} called commands.run with unexpected action`
          )
        }
        if (call.method === 'statusBar.update') {
          const p = call.params as StatusBarUpdateParams
          assert.equal(p.id, 'count', `${audit.name} updated non-count status bar item: ${p.id}`)
          assert.ok(
            typeof p.text === 'string' && p.text.length <= STATUS_BAR_TEXT_MAX_LENGTH,
            `${audit.name} statusBar.update text > 64: ${JSON.stringify(p.text)}`
          )
          assert.ok(
            typeof p.tooltip === 'string' && p.tooltip.length <= STATUS_BAR_TOOLTIP_MAX_LENGTH,
            `${audit.name} statusBar.update tooltip > 256: len=${p.tooltip?.length}`
          )
          assert.equal(
            /[\r\n]/.test(p.tooltip!),
            false,
            `${audit.name} statusBar.update tooltip contains newline: ${JSON.stringify(p.tooltip)}`
          )
          assert.equal(
            /[\r\n]/.test(p.text!),
            false,
            `${audit.name} statusBar.update text contains newline: ${JSON.stringify(p.text)}`
          )
          assert.equal(hasLoneSurrogate(p.tooltip!), false, `${audit.name} tooltip has lone surrogate`)
          assert.equal(hasLoneSurrogate(p.text!), false, `${audit.name} text has lone surrogate`)
          assert.equal(STATUS_BAR_VALID_ICON_SET.has(p.icon ?? ''), true, `${audit.name} invalid icon: ${p.icon}`)
          assert.equal(STATUS_BAR_VALID_TONE_SET.has(p.tone ?? ''), true, `${audit.name} invalid tone: ${p.tone}`)
        }
      }

      // Worker MUST perform ZERO storage.set calls (only external panel test writes are allowed)
      const externalRemaining = [...audit.externalSetKeys]
      const setCalls = audit.host.callsOf('storage.set') as Array<{ key: string; value: JsonValue }>
      for (const call of setCalls) {
        const extIdx = externalRemaining.indexOf(call.key)
        assert.notEqual(
          extIdx,
          -1,
          `${audit.name} performed unexpected worker storage.set on key: ${call.key}`
        )
        externalRemaining.splice(extIdx, 1)
      }

      // Worker MUST perform ZERO storage.delete calls
      const deleteCalls = audit.host.callsOf('storage.delete') as Array<{ key: string }>
      assert.deepEqual(
        deleteCalls,
        [],
        `${audit.name} performed unexpected worker storage.delete`
      )
    }

    assert.ok(allRecordedCalls.length >= 15, `expected recorded execFile calls, got ${allRecordedCalls.length}`)
    const expectedScriptsDir = resolveDefaultScriptsDir()
    const expectedClipWriteScript = path.join(expectedScriptsDir, CLIP_WRITE_SCRIPT)
    const seenBinaries = new Set<string>()
    for (const call of allRecordedCalls) {
      seenBinaries.add(call.file)
      assert.ok(ALLOWED_BINARIES.has(call.file), `unexpected binary executed: ${call.file}`)
      assert.equal(call.file.includes('pbpaste'), false, 'pbpaste must never be executed')
      assert.notEqual((call.options as Record<string, unknown>).shell, true)
      assert.equal('shell' in (call.options as Record<string, unknown>), false)
      if (call.file === OSASCRIPT_PATH) {
        assert.equal(call.args.length, 4)
        assert.equal(call.args[0], '-l')
        assert.equal(call.args[1], 'JavaScript')
        assert.equal(
          call.args[2],
          expectedClipWriteScript,
          `unexpected osascript script path (only clip-write.js allowed): ${call.args[2]}`
        )
        assert.equal(
          allTestImagesDirs.some((dir) => call.args[3].startsWith(`${dir}/`)),
          true,
          `osascript target path outside temp imagesDir: ${call.args[3]}`
        )
        assert.equal(call.args[3].includes('Application Support/On Deck'), false)
        assert.equal(call.options.timeout, OSASCRIPT_TIMEOUT_MS)
        assert.equal(call.options.maxBuffer, OSASCRIPT_MAX_BUFFER_BYTES)
        assert.equal(typeof call.options.env, 'object')
        assert.notEqual(call.options.env, null)
        assert.equal('ON_DECK_TEST_PASTEBOARD' in call.options.env!, false)
      }
    }
    assert.ok(seenBinaries.has(PBCOPY_PATH), 'expected pbcopy to be exercised')
    assert.ok(seenBinaries.has(OSASCRIPT_PATH), 'expected osascript clip-write.js to be exercised')
    assert.ok(seenBinaries.has(EXPECTED_CLI_PATH), 'expected Orca CLI to be exercised')

    assert.ok(allSensitiveStrings.length >= 3, 'expected sensitive guard strings to be audited')
    for (const audit of allWorkerAudits) {
      const joined = audit.logs.join('\n')
      for (const secret of allSensitiveStrings) {
        assert.equal(
          joined.includes(secret),
          false,
          `${audit.name} leaked sensitive content in worker logs`
        )
      }
      assert.equal(
        joined.includes('Application Support/On Deck'),
        false,
        `${audit.name} leaked real imagesDir path in worker logs`
      )
      assert.equal(
        joined.includes(expectedScriptsDir),
        false,
        `${audit.name} leaked scriptsDir path in worker logs`
      )
      for (const dir of allTestImagesDirs) {
        assert.equal(
          joined.includes(dir),
          false,
          `${audit.name} leaked temp imagesDir path in worker logs`
        )
      }
    }
  })
})
