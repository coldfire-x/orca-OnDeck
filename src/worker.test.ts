// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { Buffer as NodeBufferCtor } from 'node:buffer'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeFsPromises from 'node:fs/promises'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeOs from 'node:os'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodePath from 'node:path'
import { Button, Stack, h, storage } from 'orca'
import type { JsonValue } from 'orca'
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
  CLIP_READ_SCRIPT,
  CLIP_WRITE_SCRIPT,
  COMMAND_COPY_LATEST,
  COMMAND_OPEN,
  COMMAND_PARK_CLIPBOARD,
  DEFAULT_PLUGIN_KEY,
  ORCA_OPEN_TIMEOUT_MS,
  OSASCRIPT_MAX_BUFFER_BYTES,
  OSASCRIPT_PATH,
  OSASCRIPT_TIMEOUT_MS,
  PBCOPY_PATH,
  PBCOPY_TIMEOUT_MS,
  PBPASTE_PATH,
  PBPASTE_TIMEOUT_MS,
  createWorker as createRawWorker,
  resolveDefaultScriptsDir,
  resolveOrcaCliPath,
  type ExecFileChild,
  type ExecFileError,
  type ExecFileFn,
  type ExecFileOptions,
  type WorkerDeps
} from './worker'
import {
  DRAFTS_BUDGET_BYTES,
  IMAGE_GC_DEBOUNCE_MS,
  IMAGE_GC_GRACE_MS,
  IMAGE_READ_CHUNK_BYTES,
  IMAGE_UPLOAD_TIMEOUT_MS,
  IMAGE_WRITE_CHUNK_BYTES,
  MAX_CLIPBOARD_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_TOTAL_BYTES,
  MAX_THUMB_BYTES,
  OPEN_MISS_MS,
  PANEL_SHOWN_WAIT_MS,
  RESULT_MS_OK,
  RESULT_MS_WARN,
  STATUS_BAR_TEXT_MAX_LENGTH,
  STATUS_BAR_TOOLTIP_MAX_LENGTH,
  STATUS_BAR_VALID_ICON_SET,
  STATUS_BAR_VALID_TONE_SET,
  isInboxKey,
  isValidDraftImage,
  parseInboxOp,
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
  readFile(path: string): Promise<NodeBufferLike>
  writeFile(path: string, data: Uint8Array): Promise<void>
  unlink(path: string): Promise<void>
  utimes(path: string, atime: Date | number, mtime: Date | number): Promise<void>
  truncate(path: string, len: number): Promise<void>
}

const Buf = NodeBufferCtor as unknown as NodeBufferStatic
const fs = nodeFsPromises as unknown as NodeFsPromises
const os = nodeOs as unknown as { tmpdir(): string }
const path = nodePath as unknown as { join(...parts: string[]): string; basename(p: string): string }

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
  | { kind: 'ok'; stdout?: string; delayMs?: number; onExec?: (args: readonly string[]) => Promise<void> | void }
  | { kind: 'error'; error: ExecFileError; stdout?: string; onExec?: (args: readonly string[]) => Promise<void> | void }
  | { kind: 'stdin-error'; error: ExecFileError }
  | { kind: 'deferred'; resolveWith?: { stdout?: string; error?: ExecFileError | null } }

const DEFAULT_EXEC_PATH = '/Applications/Orca.app/Contents/MacOS/Orca'
const EXPECTED_CLI_PATH = '/Applications/Orca.app/Contents/Resources/bin/orca'
const DESKTOP_EXEC_PATH =
  '/Users/xuepengfei/Desktop/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper'
const DESKTOP_CLI_PATH = '/Users/xuepengfei/Desktop/Orca.app/Contents/Resources/bin/orca'

const ALLOWED_BINARIES = new Set<string>([
  PBCOPY_PATH,
  PBPASTE_PATH,
  OSASCRIPT_PATH,
  EXPECTED_CLI_PATH,
  DESKTOP_CLI_PATH
])

// Collected across all tests for W2-15 & W2-16 global invariants.
const allRecordedCalls: RecordedCall[] = []
const allSensitiveStrings: string[] = []
const allWorkerAudits: Array<{
  name: string
  host: MockHost
  externalSetKeys: readonly string[]
  allowWorkerParkWrites?: boolean
  allowWorkerCopyWrites?: boolean
  logs: readonly string[]
  refusals: readonly MockHostRefusal[]
}> = []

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
  behaviors: ExecBehavior[] = [{ kind: 'ok' }],
  options?: { handleOsascriptInQueue?: boolean }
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

    // By default, clip-read.js returns {"kind":"none"} so text parkClipboard tests fall through to pbpaste cleanly.
    if (
      !options?.handleOsascriptInQueue &&
      file === OSASCRIPT_PATH &&
      (args[2] ?? '').endsWith(CLIP_READ_SCRIPT)
    ) {
      queueMicrotask(() => {
        callback(null, '{"kind":"none"}', '')
      })
      return { stdin: null }
    }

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
            callback(null, behavior.stdout ?? '', '')
          } else if (behavior.kind === 'error') {
            callback(behavior.error, behavior.stdout ?? '', '')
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

function getStatusBarUpdatesById(host: MockHost, id: 'park' | 'copy' | 'count'): StatusBarUpdateParams[] {
  return getStatusBarUpdates(host).filter((u) => u.id === id)
}

function getLatestStatusBarById(host: MockHost, id: 'park' | 'copy' | 'count'): StatusBarUpdateParams {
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

function getInboxEntriesFromStorage(host: MockHost): Array<{ key: string; op: InboxOp }> {
  const store = host.data().storage
  const result: Array<{ key: string; op: InboxOp }> = []
  for (const [key, value] of Object.entries(store)) {
    if (isInboxKey(key)) {
      const parsed = parseInboxOp(value)
      if (parsed) {
        result.push({ key, op: parsed })
      }
    }
  }
  return result
}

const ZH_GROUP_HINT = '群聊房间里打不开，用左边两个按钮'
const EN_GROUP_HINT = 'Group rooms: use Park or Copy'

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
    assert.deepEqual(getLatestStatusBarById(hostThree, 'copy'), {
      id: 'copy',
      icon: 'copy',
      text: '复制最新',
      tone: 'neutral',
      tooltip:
        '复制最新一条 · 「检查 skills 目录的 链接以后把 2612…」 · 已复制过 9 分钟前 · 复制后点回输入框，再按 ⌘V'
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
      tooltip: `On Deck · No parked drafts yet · ${EN_GROUP_HINT}`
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

    const result = await worker.command(COMMAND_OPEN)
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
    await workerHelper.command(COMMAND_OPEN)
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
          getSystemLocale: () => 'zh-CN'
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

    await worker.command(COMMAND_OPEN)
    assert.equal(double.calls.length, 1)
    assert.equal(
      getLatestStatusBarById(host, 'count').tooltip,
      'On Deck · 还没有停放的草稿 · 在右侧栏点 ✎ 标签打开 On Deck'
    )

    await worker.command(COMMAND_OPEN)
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
          getEnv: () => ({ LANG: 'en_US.UTF-8' })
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
          getEnv: () => ({ LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' })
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
        tooltip: `On Deck · No parked drafts yet · ${EN_GROUP_HINT}`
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

  test('W-13: unknown command "ondeck.new" is rejected; default export activates cleanly with 3 v0.2 commands', async () => {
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
    assert.equal(double.calls.length, 0)

    await worker.command(COMMAND_OPEN)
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
      assert.equal(getLatestStatusBarById(defaultHost, 'park').id, 'park')
      assert.equal(getLatestStatusBarById(defaultHost, 'copy').id, 'copy')
      assert.equal(getLatestStatusBarById(defaultHost, 'count').id, 'count')
      assert.equal(getLatestStatusBarById(defaultHost, 'count').text, '')
      await assert.rejects(() => defaultMounted.command('ondeck.new'))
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

describe('On Deck v0.2 worker (W2-01 ~ W2-19)', () => {
  test('W2-01: manifest declares park, copy, count statusBarItems in order & 3 commands; activate updates all 3 items', async () => {
    assert.equal(manifest.version, '0.3.1')
    assert.deepEqual(manifest.capabilities, [{ kind: 'storage:own' }])
    assert.equal(manifest.contributes.statusBarItems.length, 3)
    assert.ok(manifest.contributes.statusBarItems.length <= 8)
    assert.deepEqual(
      manifest.contributes.statusBarItems.map((i) => ({
        id: i.id,
        icon: i.icon,
        command: i.command
      })),
      [
        { id: 'park', icon: 'download', command: COMMAND_PARK_CLIPBOARD },
        { id: 'copy', icon: 'copy', command: COMMAND_COPY_LATEST },
        { id: 'count', icon: 'edit', command: COMMAND_OPEN }
      ]
    )
    assert.deepEqual(
      manifest.contributes.commands.map((c) => c.id),
      [COMMAND_OPEN, COMMAND_PARK_CLIPBOARD, COMMAND_COPY_LATEST]
    )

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
      ['park', 'copy', 'count']
    )
    assert.deepEqual(initialUpdates[0], {
      id: 'park',
      icon: 'download',
      text: '停放剪贴板',
      tone: 'neutral',
      tooltip: '停放剪贴板里的文字 · 先 ⌘A ⌘X 剪切，再点这里'
    })
    assert.deepEqual(initialUpdates[1], {
      id: 'copy',
      icon: 'copy',
      text: '复制最新',
      tone: 'neutral',
      tooltip: '复制最新一条 · 还没有停放的草稿'
    })
    assert.deepEqual(initialUpdates[2], {
      id: 'count',
      icon: 'edit',
      text: '',
      tone: 'neutral',
      tooltip: `On Deck · 还没有停放的草稿 · ${ZH_GROUP_HINT}`
    })

    allWorkerAudits.push({
      name: 'W2-01',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W2-02: parkClipboard runs pbpaste with exact args/env/limits, writes 1 inbox park op, never touches drafts or pbcopy, updates park & count', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 2, 0).getTime())
    const double = createExecDouble([{ kind: 'ok', stdout: '中文 😀\n第二行  ' }])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE }
    })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getEnv: () => ({ PATH: '/usr/bin', LANG: 'C', LC_CTYPE: 'POSIX' }),
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    await worker.command(COMMAND_PARK_CLIPBOARD)

    assert.equal(double.calls.length, 2)
    assert.equal(double.calls[0].file, OSASCRIPT_PATH)
    assert.equal(double.calls[0].args[0], '-l')
    assert.equal(double.calls[0].args[1], 'JavaScript')
    assert.equal(double.calls[0].args[2].endsWith(`/scripts/${CLIP_READ_SCRIPT}`), true)
    assert.equal(double.calls[0].args[3].startsWith(`${currentTestImagesDir}/`), true)

    const call = double.calls[1]
    assert.equal(call.file, PBPASTE_PATH)
    assert.deepEqual(call.args, ['-Prefer', 'txt'])
    assert.equal(call.options.timeout, PBPASTE_TIMEOUT_MS)
    assert.equal(call.options.maxBuffer, MAX_CLIPBOARD_BYTES)
    assert.equal(call.options.encoding, 'utf8')
    assert.equal(call.options.env?.LANG, 'en_US.UTF-8')
    assert.equal(call.options.env?.LC_CTYPE, 'UTF-8')
    assert.equal('shell' in (call.options as Record<string, unknown>), false)

    // Never called pbcopy, never wrote drafts
    assert.equal(
      double.calls.some((c) => c.file === PBCOPY_PATH),
      false
    )
    assert.equal('drafts' in host.data().storage, false)

    const inboxEntries = getInboxEntriesFromStorage(host)
    assert.equal(inboxEntries.length, 1)
    const [{ key, op }] = inboxEntries
    assert.equal(key.startsWith(`inbox.${clock.now()}-`), true)
    assert.equal(op.v, 1)
    assert.equal(op.op, 'park')
    assert.equal(op.text, '中文 😀\n第二行')
    assert.equal(op.at, clock.now())
    assert.ok(op.id.length > 0)

    const parkItem = getLatestStatusBarById(host, 'park')
    assert.equal(parkItem.icon, 'check')
    assert.equal(parkItem.text, '已停放')
    assert.equal(parkItem.tone, 'success')
    assert.equal(
      lastTooltipSegment(parkItem.tooltip),
      '上次 14:02：已停放「中文 😀 第二行」。点回输入框继续打字'
    )

    const countItem = getLatestStatusBarById(host, 'count')
    assert.equal(countItem.text, '1 on deck')
    assert.equal(countItem.tooltip?.includes('最新：中文 😀 第二行'), true)

    const copyItem = getLatestStatusBarById(host, 'copy')
    assert.equal(copyItem.tooltip?.includes('「中文 😀 第二行」'), true)

    allWorkerAudits.push({
      name: 'W2-02',
      host,
      externalSetKeys: [],
      allowWorkerParkWrites: true,
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W2-03: parkClipboard shows warning "没有文字" and writes nothing for empty, whitespace-only, or image (empty stdout exit 0)', async () => {
    const inputs = [
      { label: 'empty', stdout: '' },
      { label: 'whitespace', stdout: '  \n\t  ' },
      { label: 'image-empty-exit-0', stdout: '' }
    ]

    for (const tc of inputs) {
      const clock = new FakeClock(new Date(2026, 11, 10, 14, 5, 0).getTime())
      const double = createExecDouble([{ kind: 'ok', stdout: tc.stdout }])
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

      await worker.command(COMMAND_PARK_CLIPBOARD)

      assert.deepEqual(
        host.data().storage,
        { uiLocale: ZH_UI_LOCALE },
        `case ${tc.label} must not write storage`
      )
      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.icon, 'warning')
      assert.equal(parkItem.text, '没有文字')
      assert.equal(parkItem.tone, 'warning')
      assert.equal(
        lastTooltipSegment(parkItem.tooltip),
        '上次 14:05：剪贴板里没有文字（空的，或是图片、文件），没有停放'
      )

      allWorkerAudits.push({
        name: `W2-03:${tc.label}`,
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W2-04: parkClipboard rejects 12,000-char clipboard without truncating or writing, shows formatted count and max', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 8, 0).getTime())
    const hugeText = '字'.repeat(12000)
    const double = createExecDouble([{ kind: 'ok', stdout: hugeText }])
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

    await worker.command(COMMAND_PARK_CLIPBOARD)

    assert.deepEqual(host.data().storage, { uiLocale: ZH_UI_LOCALE })
    const parkItem = getLatestStatusBarById(host, 'park')
    assert.equal(parkItem.icon, 'warning')
    assert.equal(parkItem.text, '太长了')
    assert.equal(parkItem.tone, 'warning')
    const lastLine = lastTooltipSegment(parkItem.tooltip)
    assert.equal(lastLine.includes('12,000'), true)
    assert.equal(lastLine.includes('5,000'), true)
    assert.equal(lastLine.includes('剪贴板没动'), true)
    assert.equal(
      lastLine,
      '上次 14:08：剪贴板有 12,000 字，草稿最多 5,000 字；没有停放，剪贴板没动'
    )

    allWorkerAudits.push({
      name: 'W2-04',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W2-05: parkClipboard handles maxBuffer (>1 MB) as warning "太长了", and timeout/non-zero/ENOENT as danger "停放失败" with code-only logs', async () => {
    const secretClip = 'SECRET_CLIPBOARD_LEAK_GUARD_XYZ'
    allSensitiveStrings.push(secretClip)

    // 1) maxBuffer exceeded
    const clockMax = new FakeClock(new Date(2026, 11, 10, 14, 9, 0).getTime())
    const doubleMax = createExecDouble([
      {
        kind: 'error',
        error: {
          code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
          message: `stdout maxBuffer exceeded: ${secretClip}`
        },
        stdout: secretClip
      }
    ])
    const hostMax = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE }
    })
    const workerMax = await mountWorker(
      createWorker({
        execFile: doubleMax.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clockMax.now,
        setTimeout: clockMax.setTimeout,
        clearTimeout: clockMax.clearTimeout
      }),
      { host: hostMax }
    )
    await workerMax.command(COMMAND_PARK_CLIPBOARD)
    assert.deepEqual(hostMax.data().storage, { uiLocale: ZH_UI_LOCALE })
    const parkMax = getLatestStatusBarById(hostMax, 'park')
    assert.equal(parkMax.icon, 'warning')
    assert.equal(parkMax.text, '太长了')
    assert.equal(parkMax.tone, 'warning')
    assert.equal(
      lastTooltipSegment(parkMax.tooltip),
      '上次 14:09：剪贴板超过 1 MB，草稿最多 5,000 字；没有停放，剪贴板没动'
    )
    assert.equal(workerMax.logs.length, 1)
    assert.match(workerMax.logs[0], /ERR_CHILD_PROCESS_STDIO_MAXBUFFER/)
    assert.equal(workerMax.logs[0].includes(secretClip), false)

    allWorkerAudits.push({
      name: 'W2-05:maxBuffer',
      host: hostMax,
      externalSetKeys: [],
      logs: [...workerMax.logs],
      refusals: [...workerMax.refusals]
    })
    await workerMax.deactivate()

    // 2) timeout, non-zero, ENOENT -> danger 停放失败
    const errCases: Array<{ label: string; error: ExecFileError; pattern: RegExp }> = [
      {
        label: 'timeout',
        error: { killed: true, signal: 'SIGTERM', code: null, message: secretClip },
        pattern: /timeout/
      },
      { label: 'exit-1', error: { code: 1, message: secretClip }, pattern: /code=1/ },
      { label: 'ENOENT', error: { code: 'ENOENT', message: secretClip }, pattern: /code=ENOENT/ }
    ]

    for (const tc of errCases) {
      const clock = new FakeClock(new Date(2026, 11, 10, 14, 10, 0).getTime())
      const double = createExecDouble([{ kind: 'error', error: tc.error, stdout: secretClip }])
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.deepEqual(
        host.data().storage,
        { uiLocale: ZH_UI_LOCALE },
        `case ${tc.label} must not write storage`
      )
      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.icon, 'warning')
      assert.equal(parkItem.text, '停放失败')
      assert.equal(parkItem.tone, 'danger')
      assert.equal(
        lastTooltipSegment(parkItem.tooltip),
        '上次 14:10：没读到剪贴板。剪贴板里的文字还在，可以再点一次'
      )
      assert.equal(worker.logs.length, 1)
      assert.match(worker.logs[0], tc.pattern)
      assert.equal(worker.logs[0].includes(secretClip), false)

      allWorkerAudits.push({
        name: `W2-05:${tc.label}`,
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W2-06: parkClipboard detects duplicates against items[1], unmerged inbox park op, and rapid double-click via command queue', async () => {
    const baseNow = new Date(2026, 11, 10, 14, 15, 0).getTime()

    // 1) Duplicate against items[1] (which has copiedAt); position & copiedAt untouched
    const clock1 = new FakeClock(baseNow)
    const initialDrafts: DraftsData = {
      v: 1,
      items: [
        { id: 'd1', text: '最新一条草稿', parkedAt: baseNow - 60_000, updatedAt: baseNow - 60_000 },
        {
          id: 'd2',
          text: '已经在列表里的草稿',
          parkedAt: baseNow - 9 * 60_000,
          updatedAt: baseNow - 9 * 60_000,
          copiedAt: baseNow - 3 * 60_000
        }
      ],
      deleted: []
    }
    const double1 = createExecDouble([{ kind: 'ok', stdout: '已经在列表里的草稿   \n' }])
    const host1 = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE, drafts: toJsonDrafts(initialDrafts) }
    })
    const worker1 = await mountWorker(
      createWorker({
        execFile: double1.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock1.now,
        setTimeout: clock1.setTimeout,
        clearTimeout: clock1.clearTimeout
      }),
      { host: host1 }
    )

    await worker1.command(COMMAND_PARK_CLIPBOARD)
    assert.deepEqual(host1.data().storage, {
      uiLocale: ZH_UI_LOCALE,
      drafts: toJsonDrafts(initialDrafts)
    })
    const park1 = getLatestStatusBarById(host1, 'park')
    assert.equal(park1.icon, 'check')
    assert.equal(park1.text, '已停放过')
    assert.equal(park1.tone, 'neutral')
    assert.equal(
      lastTooltipSegment(park1.tooltip),
      '上次 14:15：这段已经在 On Deck 里了（9 分钟前停放），没有重复添加'
    )

    allWorkerAudits.push({
      name: 'W2-06:items-dup',
      host: host1,
      externalSetKeys: [],
      logs: [...worker1.logs],
      refusals: [...worker1.refusals]
    })
    await worker1.deactivate()

    // 2) Duplicate against an unmerged inbox park record
    const clock2 = new FakeClock(baseNow)
    const unmergedPark: InboxOp = {
      v: 1,
      op: 'park',
      id: 'w-unmerged-1',
      text: '还没合并的草稿',
      at: baseNow - 2 * 60_000
    }
    const double2 = createExecDouble([{ kind: 'ok', stdout: '还没合并的草稿' }])
    const host2 = mockHost({
      capabilities: ['storage:own'],
      storage: {
        uiLocale: ZH_UI_LOCALE,
        [`inbox.${unmergedPark.at}-${unmergedPark.id}`]: toJsonInbox(unmergedPark)
      }
    })
    const worker2 = await mountWorker(
      createWorker({
        execFile: double2.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        now: clock2.now,
        setTimeout: clock2.setTimeout,
        clearTimeout: clock2.clearTimeout
      }),
      { host: host2 }
    )

    await worker2.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getInboxEntriesFromStorage(host2).length, 1)
    const park2 = getLatestStatusBarById(host2, 'park')
    assert.equal(park2.text, '已停放过')
    assert.equal(park2.tone, 'neutral')
    assert.equal(
      lastTooltipSegment(park2.tooltip),
      '上次 14:15：这段已经在 On Deck 里了（2 分钟前停放），没有重复添加'
    )

    allWorkerAudits.push({
      name: 'W2-06:inbox-dup',
      host: host2,
      externalSetKeys: [],
      logs: [...worker2.logs],
      refusals: [...worker2.refusals]
    })
    await worker2.deactivate()

    // 3) Rapid double-click serialized by command queue -> 2nd sees 1st's inbox key, only 1 park key written
    const clock3 = new FakeClock(baseNow)
    const double3 = createExecDouble([
      { kind: 'deferred', resolveWith: { stdout: '快速连点同一段文字' } },
      { kind: 'ok', stdout: '快速连点同一段文字' }
    ])
    const host3 = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE }
    })
    const worker3 = await mountWorker(
      createWorker({
        execFile: double3.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        now: clock3.now,
        setTimeout: clock3.setTimeout,
        clearTimeout: clock3.clearTimeout
      }),
      { host: host3 }
    )

    const p1 = worker3.command(COMMAND_PARK_CLIPBOARD)
    const p2 = worker3.command(COMMAND_PARK_CLIPBOARD)
    for (let i = 0; i < 40; i += 1) {
      if (double3.calls.some((c) => c.file === PBPASTE_PATH)) break
      await new Promise<void>((resolve) => setTimeout(resolve, 2))
    }

    // Only 1st pbpaste has been invoked so far (2nd is queued behind 1st!)
    assert.equal(
      double3.calls.filter((c) => c.file === PBPASTE_PATH).length,
      1
    )
    double3.releaseDeferred(0)
    await Promise.all([p1, p2])

    assert.equal(
      double3.calls.filter((c) => c.file === PBPASTE_PATH).length,
      2
    )
    const entries3 = getInboxEntriesFromStorage(host3)
    assert.equal(entries3.length, 1)
    assert.equal(entries3[0].op.op, 'park')
    assert.equal(entries3[0].op.text, '快速连点同一段文字')
    assert.equal(getLatestStatusBarById(host3, 'park').text, '已停放过')
    assert.equal(getLatestStatusBarById(host3, 'park').tone, 'neutral')
    assert.equal(getLatestStatusBarById(host3, 'count').text, '1 on deck')

    allWorkerAudits.push({
      name: 'W2-06:rapid-double-click',
      host: host3,
      externalSetKeys: [],
      allowWorkerParkWrites: true,
      logs: [...worker3.logs],
      refusals: [...worker3.refusals]
    })
    await worker3.deactivate()
  })

  test('W2-07: parkClipboard shows danger "停放失败" when storage.set fails, and succeeds cleanly on retry with 1 park key', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 18, 0).getTime())
    const secretText = '重试停放草稿_SECRET_RETRY'
    allSensitiveStrings.push(secretText)
    let failFirstSet = true
    const backing = new Map<string, JsonValue>([['uiLocale', ZH_UI_LOCALE]])

    const double = createExecDouble([
      { kind: 'ok', stdout: secretText },
      { kind: 'ok', stdout: secretText }
    ])
    const host = mockHost({
      capabilities: ['storage:own'],
      results: {
        'storage.keys': () => ({ keys: [...backing.keys()] }),
        'storage.get': (params: unknown) => {
          const key = (params as { key: string }).key
          return { value: backing.has(key) ? backing.get(key)! : null }
        },
        'storage.set': (params: unknown) => {
          if (failFirstSet) {
            failFirstSet = false
            throw hostError('unavailable', 'storage temporarily offline')
          }
          const { key, value } = params as { key: string; value: JsonValue }
          backing.set(key, value)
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

    // 1st click -> storage.set fails
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.deepEqual([...backing.keys()], ['uiLocale'])
    const failedPark = getLatestStatusBarById(host, 'park')
    assert.equal(failedPark.icon, 'warning')
    assert.equal(failedPark.text, '停放失败')
    assert.equal(failedPark.tone, 'danger')
    assert.equal(
      lastTooltipSegment(failedPark.tooltip),
      '上次 14:18：没存上。剪贴板里的文字还在，可以再点一次'
    )
    assert.equal(worker.logs.join('\n').includes(secretText), false)

    // 2nd click -> succeeds, exactly 1 park key
    await worker.command(COMMAND_PARK_CLIPBOARD)
    const inboxKeysAfter = [...backing.keys()].filter(isInboxKey)
    assert.equal(inboxKeysAfter.length, 1)
    const [storedKey] = inboxKeysAfter
    assert.equal(isInboxKey(storedKey), true)
    const parsed = parseInboxOp(backing.get(storedKey))
    assert.ok(parsed && parsed.op === 'park' && parsed.text === secretText)
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')
    assert.equal(getLatestStatusBarById(host, 'park').tone, 'success')
    assert.equal(getLatestStatusBarById(host, 'count').text, '1 on deck')

    allWorkerAudits.push({
      name: 'W2-07',
      host,
      externalSetKeys: [],
      allowWorkerParkWrites: true,
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W2-08: copyLatest copies latest draft (including unmerged inbox park), writes copied op, and deletes older copied key for same id on repeat click', async () => {
    const baseNow = new Date(2026, 11, 10, 14, 20, 0).getTime()
    const clock = new FakeClock(baseNow)
    const existingDrafts: DraftsData = {
      v: 1,
      items: [
        { id: 'd1', text: '较早草稿 1', parkedAt: baseNow - 300_000, updatedAt: baseNow - 300_000 },
        { id: 'd2', text: '较早草稿 2', parkedAt: baseNow - 200_000, updatedAt: baseNow - 10_000 }
      ],
      deleted: []
    }
    const latestUnmerged: InboxOp = {
      v: 1,
      op: 'park',
      id: 'w-newest',
      text: '最新未合并草稿\n第二行 🚀',
      at: baseNow - 60_000
    }
    const unmergedParkKey = `inbox.${latestUnmerged.at}-${latestUnmerged.id}`

    const double = createExecDouble([{ kind: 'ok' }, { kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        uiLocale: ZH_UI_LOCALE,
        drafts: toJsonDrafts(existingDrafts),
        [unmergedParkKey]: toJsonInbox(latestUnmerged),
        'inbox.corrupt-entry': { v: 99, op: 'bad' }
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

    // 1st click
    await worker.command(COMMAND_COPY_LATEST)
    assert.equal(double.calls.length, 1)
    assert.equal(double.calls[0].file, PBCOPY_PATH)
    assert.equal(double.calls[0].stdinText, '最新未合并草稿\n第二行 🚀')

    const entriesAfter1 = getInboxEntriesFromStorage(host)
    const copiedAfter1 = entriesAfter1.filter((e) => e.op.op === 'copied')
    assert.equal(copiedAfter1.length, 1)
    assert.equal(copiedAfter1[0].op.id, 'w-newest')
    assert.equal(copiedAfter1[0].op.text, '最新未合并草稿\n第二行 🚀')
    assert.equal(copiedAfter1[0].op.at, baseNow)
    const firstCopiedKey = copiedAfter1[0].key

    const copyItem1 = getLatestStatusBarById(host, 'copy')
    assert.equal(copyItem1.icon, 'check')
    assert.equal(copyItem1.text, '已复制')
    assert.equal(copyItem1.tone, 'success')
    assert.equal(
      lastTooltipSegment(copyItem1.tooltip),
      '上次 14:20：已复制「最新未合并草稿 第二行 🚀」。先点回输入框，再按 ⌘V'
    )

    // 2nd click (1s later) -> copies same draft, writes new copied key, deletes old copied key
    await clock.advance(1000)
    await worker.command(COMMAND_COPY_LATEST)
    assert.equal(double.calls.length, 2)
    assert.equal(double.calls[1].stdinText, '最新未合并草稿\n第二行 🚀')

    const entriesAfter2 = getInboxEntriesFromStorage(host)
    // Original unmerged park key MUST STILL exist; only 1 copied key for w-newest remains!
    assert.equal(
      entriesAfter2.some((e) => e.key === unmergedParkKey),
      true
    )
    const copiedAfter2 = entriesAfter2.filter((e) => e.op.op === 'copied' && e.op.id === 'w-newest')
    assert.equal(copiedAfter2.length, 1)
    assert.notEqual(copiedAfter2[0].key, firstCopiedKey)
    assert.equal(copiedAfter2[0].op.at, baseNow + 1000)
    // Malformed inbox.* entry is silently ignored and never deleted
    assert.deepEqual(host.data().storage['inbox.corrupt-entry'], { v: 99, op: 'bad' })

    allWorkerAudits.push({
      name: 'W2-08',
      host,
      externalSetKeys: [],
      allowWorkerCopyWrites: true,
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W2-09: copyLatest with no parked drafts (even if deleted has items) does not call pbcopy and shows neutral "没有草稿"', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 22, 0).getTime())
    const double = createExecDouble([{ kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        uiLocale: ZH_UI_LOCALE,
        drafts: toJsonDrafts({
          v: 1,
          items: [],
          deleted: [{ id: 'del-1', text: '已删除不该被复制', parkedAt: 100, deletedAt: 200 }]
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

    await worker.command(COMMAND_COPY_LATEST)
    assert.equal(double.calls.length, 0)
    assert.equal(getInboxEntriesFromStorage(host).length, 0)

    const copyItem = getLatestStatusBarById(host, 'copy')
    assert.equal(copyItem.icon, 'info')
    assert.equal(copyItem.text, '没有草稿')
    assert.equal(copyItem.tone, 'neutral')
    const segments = copyItem.tooltip?.split(' · ') ?? []
    assert.equal(segments[1], '还没有停放的草稿')
    assert.equal(lastTooltipSegment(copyItem.tooltip), '上次 14:22：还没有停放的草稿，没有复制')

    allWorkerAudits.push({
      name: 'W2-09',
      host,
      externalSetKeys: [],
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W2-10: copyLatest shows danger "复制失败" and writes nothing on pbcopy exit 1, timeout, drafts read error, and corrupt/null drafts', async () => {
    const validDrafts = toJsonDrafts({
      v: 1,
      items: [{ id: 'd1', text: '测试复制失败', parkedAt: 100, updatedAt: 100 }],
      deleted: []
    })

    const expectedLast =
      '上次 14:25：没能写进剪贴板。到工作区或一对一 bot 聊天打开 On Deck，在面板里手动复制'

    const scenarios: Array<{
      label: string
      host: MockHost
      double: ReturnType<typeof createExecDouble>
      expectPbcopyCalls: number
    }> = [
      {
        label: 'pbcopy-exit-1',
        host: mockHost({
          capabilities: ['storage:own'],
          storage: { uiLocale: ZH_UI_LOCALE, drafts: validDrafts }
        }),
        double: createExecDouble([{ kind: 'error', error: { code: 1 } }]),
        expectPbcopyCalls: 1
      },
      {
        label: 'pbcopy-timeout',
        host: mockHost({
          capabilities: ['storage:own'],
          storage: { uiLocale: ZH_UI_LOCALE, drafts: validDrafts }
        }),
        double: createExecDouble([
          { kind: 'error', error: { killed: true, signal: 'SIGTERM', code: null } }
        ]),
        expectPbcopyCalls: 1
      },
      {
        label: 'drafts-read-error',
        host: mockHost({
          capabilities: ['storage:own'],
          results: {
            'storage.get': (params: unknown) => {
              if ((params as { key?: string })?.key === 'uiLocale') {
                return { value: ZH_UI_LOCALE }
              }
              throw hostError('unavailable', 'read fail')
            }
          }
        }),
        double: createExecDouble([{ kind: 'ok' }]),
        expectPbcopyCalls: 0
      },
      {
        label: 'drafts-corrupt',
        host: mockHost({
          capabilities: ['storage:own'],
          storage: { uiLocale: ZH_UI_LOCALE, drafts: { v: 99, broken: true } }
        }),
        double: createExecDouble([{ kind: 'ok' }]),
        expectPbcopyCalls: 0
      },
      {
        label: 'drafts-stored-null',
        host: mockHost({
          capabilities: ['storage:own'],
          storage: { uiLocale: ZH_UI_LOCALE, drafts: null }
        }),
        double: createExecDouble([{ kind: 'ok' }]),
        expectPbcopyCalls: 0
      }
    ]

    for (const sc of scenarios) {
      const clock = new FakeClock(new Date(2026, 11, 10, 14, 25, 0).getTime())
      const worker = await mountWorker(
        createWorker({
          execFile: sc.double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getSystemLocale: () => 'zh-CN',
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host: sc.host }
      )

      await worker.command(COMMAND_COPY_LATEST)
      assert.equal(sc.double.calls.length, sc.expectPbcopyCalls, `scenario=${sc.label}`)
      assert.equal(sc.host.callsOf('storage.set').length, 0, `scenario=${sc.label} must not write`)
      assert.equal(sc.host.callsOf('storage.delete').length, 0, `scenario=${sc.label} must not delete`)

      const copyItem = getLatestStatusBarById(sc.host, 'copy')
      assert.equal(copyItem.icon, 'warning')
      assert.equal(copyItem.text, '复制失败')
      assert.equal(copyItem.tone, 'danger')
      assert.equal(lastTooltipSegment(copyItem.tooltip), expectedLast)

      allWorkerAudits.push({
        name: `W2-10:${sc.label}`,
        host: sc.host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // Also verify parkClipboard writes nothing on corrupt / stored-null / read-error drafts
    for (const bad of [
      {
        label: 'corrupt',
        host: mockHost({
          capabilities: ['storage:own'],
          storage: { uiLocale: ZH_UI_LOCALE, drafts: { v: 9 } }
        })
      },
      {
        label: 'null',
        host: mockHost({
          capabilities: ['storage:own'],
          storage: { uiLocale: ZH_UI_LOCALE, drafts: null }
        })
      },
      {
        label: 'read-error',
        host: mockHost({
          capabilities: ['storage:own'],
          results: {
            'storage.get': (params: unknown) => {
              if ((params as { key?: string })?.key === 'uiLocale') {
                return { value: ZH_UI_LOCALE }
              }
              throw hostError('unavailable', 'read fail')
            }
          }
        })
      }
    ]) {
      const clock = new FakeClock(new Date(2026, 11, 10, 14, 26, 0).getTime())
      const double = createExecDouble([{ kind: 'ok', stdout: 'should not park' }])
      const worker = await mountWorker(
        createWorker({
          execFile: double.execFile,
          getExecPath: () => DEFAULT_EXEC_PATH,
          getSystemLocale: () => 'zh-CN',
          now: clock.now,
          setTimeout: clock.setTimeout,
          clearTimeout: clock.clearTimeout
        }),
        { host: bad.host }
      )
      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(double.calls.length, 0, `park on ${bad.label} must abort before pbpaste`)
      assert.equal(bad.host.callsOf('storage.set').length, 0)
      assert.equal(getLatestStatusBarById(bad.host, 'park').text, '停放失败')
      assert.equal(getLatestStatusBarById(bad.host, 'park').tone, 'danger')
      allWorkerAudits.push({
        name: `W2-10:park-${bad.label}`,
        host: bad.host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W2-11: when pbcopy succeeds but writing copied inbox op fails, shows green "已复制", logs exactly 1 copied_mark_failed, does not retry pbcopy', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 30, 0).getTime())
    const secretDraft = 'PRIV_DRAFT_COPY_MARK_FAIL_42'
    allSensitiveStrings.push(secretDraft)

    const draftsData: DraftsData = {
      v: 1,
      items: [{ id: 'd1', text: secretDraft, parkedAt: 100, updatedAt: 100 }],
      deleted: []
    }
    const double = createExecDouble([{ kind: 'ok' }])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: ZH_UI_LOCALE, drafts: toJsonDrafts(draftsData) },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'write failed')
        }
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

    await worker.command(COMMAND_COPY_LATEST)

    assert.equal(double.calls.length, 1)
    assert.equal(double.calls[0].file, PBCOPY_PATH)
    assert.equal(double.calls[0].stdinText, secretDraft)

    const copyItem = getLatestStatusBarById(host, 'copy')
    assert.equal(copyItem.icon, 'check')
    assert.equal(copyItem.text, '已复制')
    assert.equal(copyItem.tone, 'success')
    // No copied badge yet on the preview segment because copied op failed to write
    const previewSeg = copyItem.tooltip?.split(' · ')[1] ?? ''
    assert.equal(previewSeg.includes('已复制过'), false)

    const markFailLogs = worker.logs.filter((l) => l.includes('copied_mark_failed'))
    assert.equal(markFailLogs.length, 1)
    assert.equal(worker.logs.join('\n').includes(secretDraft), false)

    allWorkerAudits.push({
      name: 'W2-11',
      host,
      externalSetKeys: [],
      allowWorkerCopyWrites: true,
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W2-12: fake clock restores ok result at 3.0s, warn/danger at 6.0s, and open-missed at 5.0s using latest storage', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 35, 0).getTime())
    const double = createExecDouble([
      { kind: 'ok', stdout: '定时恢复测试草稿' }, // park ok (3s)
      { kind: 'ok', stdout: '' }, // park warn no_text (6s)
      { kind: 'error', error: { code: 1 } }, // park danger failed (6s)
      { kind: 'ok' } // ondeck.open CLI ok -> no shown -> 1.5s -> 5s yellow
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

    // 1) Green ok result: 2.9s still green, 3.0s restored to normal
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')
    await clock.advance(RESULT_MS_OK - 100)
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')
    assert.equal(getLatestStatusBarById(host, 'park').tone, 'success')
    await clock.advance(100)
    assert.equal(getLatestStatusBarById(host, 'park').text, '停放剪贴板')
    assert.equal(getLatestStatusBarById(host, 'park').icon, 'download')
    assert.equal(getLatestStatusBarById(host, 'park').tone, 'neutral')

    // 2) Yellow warning result: 5.9s still yellow, 6.0s restored
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getLatestStatusBarById(host, 'park').text, '没有文字')
    await clock.advance(RESULT_MS_WARN - 100)
    assert.equal(getLatestStatusBarById(host, 'park').text, '没有文字')
    assert.equal(getLatestStatusBarById(host, 'park').tone, 'warning')
    await clock.advance(100)
    assert.equal(getLatestStatusBarById(host, 'park').text, '停放剪贴板')
    assert.equal(getLatestStatusBarById(host, 'park').tone, 'neutral')

    // 3) Red danger result: 5.9s still red, 6.0s restored
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getLatestStatusBarById(host, 'park').text, '停放失败')
    await clock.advance(RESULT_MS_WARN - 100)
    assert.equal(getLatestStatusBarById(host, 'park').text, '停放失败')
    assert.equal(getLatestStatusBarById(host, 'park').tone, 'danger')
    await clock.advance(100)
    assert.equal(getLatestStatusBarById(host, 'park').text, '停放剪贴板')
    assert.equal(getLatestStatusBarById(host, 'park').tone, 'neutral')

    // 4) count "打不开": wait 1.5s -> turns yellow; 4.9s still yellow; 5.0s restores with latest count "1 on deck"
    await worker.command(COMMAND_OPEN)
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

    allWorkerAudits.push({
      name: 'W2-12',
      host,
      externalSetKeys: [],
      allowWorkerParkWrites: true,
      logs: [...worker.logs],
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
    assert.equal(clock.pendingCount(), 0)
  })

  test('W2-13: clicking again resets that item timer cleanly; different items timers never interfere', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 40, 0).getTime())
    const double = createExecDouble([
      { kind: 'ok', stdout: '第一段剪贴板文字' }, // t=0 park 1
      { kind: 'ok', stdout: '第二段剪贴板文字' }, // t=1000 park 2
      { kind: 'ok' }, // t=2000 copyLatest
      { kind: 'ok', stdout: '第三段剪贴板文字' } // t=2500 park 3 while copy is green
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

    // t=0: park 1 -> green until t=3000
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')

    // t=1000: park 2 -> cancels old timer, green until t=4000
    await clock.advance(1000)
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')
    assert.equal(getLatestStatusBarById(host, 'count').text, '2 on deck')

    // t=2000: copyLatest -> copy green until t=5000 (park stays green!)
    await clock.advance(1000)
    await worker.command(COMMAND_COPY_LATEST)
    assert.equal(getLatestStatusBarById(host, 'copy').text, '已复制')
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')

    // t=3000: old park 1 timer would have fired here, MUST NOT revert park!
    await clock.advance(1000)
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')
    assert.equal(getLatestStatusBarById(host, 'copy').text, '已复制')

    // t=3900: park still green
    await clock.advance(900)
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')

    // t=4000: park 2 restores, while copy is STILL green until t=5000!
    await clock.advance(100)
    assert.equal(getLatestStatusBarById(host, 'park').text, '停放剪贴板')
    assert.equal(getLatestStatusBarById(host, 'copy').text, '已复制')

    // t=4500: park 3 while copy is still green -> copy remains green until t=5000
    await clock.advance(500)
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')
    assert.equal(getLatestStatusBarById(host, 'copy').text, '已复制')

    // t=5000: copy restores, park stays green until t=7500
    await clock.advance(500)
    assert.equal(getLatestStatusBarById(host, 'copy').text, '复制最新')
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')

    // t=7500: park 3 restores
    await clock.advance(2500)
    assert.equal(getLatestStatusBarById(host, 'park').text, '停放剪贴板')

    allWorkerAudits.push({
      name: 'W2-13',
      host,
      externalSetKeys: [],
      allowWorkerParkWrites: true,
      allowWorkerCopyWrites: true,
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

      await worker.command(COMMAND_OPEN)
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 1)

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

      await worker.command(COMMAND_OPEN)
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 1)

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

      await worker.command(COMMAND_OPEN)
      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 1)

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

    // Case 4: CLI fails -> does NOT post ping, uses V3 fallback tooltip, NOT yellow, has group lines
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

      await worker.command(COMMAND_OPEN)
      await clock.advance(PANEL_SHOWN_WAIT_MS + 1000)

      assert.equal(worker.posts.filter((p) => p.event === 'ping').length, 0)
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

  test('W2-17: uiLocale={v:2,locale:"en"} overrides system locale zh-CN for all 3 items, results, and tooltips', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 50, 0).getTime())
    const double = createExecDouble([
      { kind: 'ok', stdout: 'English mode draft' },
      { kind: 'ok' }
    ])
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

    assert.equal(getLatestStatusBarById(host, 'park').text, 'Park clipboard')
    assert.equal(getLatestStatusBarById(host, 'copy').text, 'Copy latest')
    assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes('On Deck · No parked drafts yet'), true)
    assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes(EN_GROUP_HINT), true)

    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getLatestStatusBarById(host, 'park').text, 'Parked')
    assert.equal(
      lastTooltipSegment(getLatestStatusBarById(host, 'park').tooltip),
      'Last 14:50: Parked "English mode d…". Click back into your input box to keep typing'
    )
    assert.equal(getLatestStatusBarById(host, 'count').text, '1 on deck')

    await worker.command(COMMAND_COPY_LATEST)
    assert.equal(getLatestStatusBarById(host, 'copy').text, 'Copied')
    assert.equal(
      lastTooltipSegment(getLatestStatusBarById(host, 'copy').tooltip),
      'Last 14:50: Copied "English mode d…". Click back into your input box, then press ⌘V'
    )

    allWorkerAudits.push({
      name: 'W2-17',
      host,
      externalSetKeys: [],
      allowWorkerParkWrites: true,
      allowWorkerCopyWrites: true,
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

        assert.equal(getLatestStatusBarById(tc.host, 'park').text, 'Park clipboard', `case=${tc.label}`)
        assert.equal(getLatestStatusBarById(tc.host, 'copy').text, 'Copy latest', `case=${tc.label}`)
        assert.equal(
          getLatestStatusBarById(tc.host, 'count').tooltip?.includes(EN_GROUP_HINT),
          true,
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

  test('W2-19: live uiLocale change zh-CN -> en updates normal items immediately, restores active green park to English at expiry, and uses English for next Last line', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 55, 0).getTime())
    const double = createExecDouble([
      { kind: 'ok', stdout: '第一条中文停放' },
      { kind: 'ok', stdout: 'Second English park' }
    ])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: { v: 2, locale: 'zh-CN' } }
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

    assert.equal(getLatestStatusBarById(host, 'park').text, '停放剪贴板')
    assert.equal(getLatestStatusBarById(host, 'copy').text, '复制最新')

    // Trigger green result on park
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')
    assert.equal(getLatestStatusBarById(host, 'park').tone, 'success')

    // Simulate panel writing uiLocale -> 'en' while park is showing green result (at t=1s)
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

    await waitForStatusBarPredicate(
      host,
      (updates) => updates.some((u) => u.id === 'copy' && u.text === 'Copy latest'),
      'copy switches to English'
    )

    // copy & count immediately switched to English; park stays green until its timer expires
    assert.equal(getLatestStatusBarById(host, 'copy').text, 'Copy latest')
    assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes('1 draft parked'), true)
    assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')
    assert.equal(getLatestStatusBarById(host, 'park').tone, 'success')

    // When park's 3s timer expires (+2000ms), park restores to English normal label & tooltip
    await clock.advance(2000)
    const parkRestored = getLatestStatusBarById(host, 'park')
    assert.equal(parkRestored.icon, 'download')
    assert.equal(parkRestored.text, 'Park clipboard')
    assert.equal(parkRestored.tone, 'neutral')
    assert.equal(parkRestored.tooltip?.startsWith('Park text from clipboard'), true)

    // Subsequent action uses English result label & English Last line
    await worker.command(COMMAND_PARK_CLIPBOARD)
    const parkNext = getLatestStatusBarById(host, 'park')
    assert.equal(parkNext.text, 'Parked')
    assert.equal(parkNext.tone, 'success')
    assert.equal(
      lastTooltipSegment(parkNext.tooltip),
      'Last 14:55: Parked "Second English…". Click back into your input box to keep typing'
    )

    allWorkerAudits.push({
      name: 'W2-19',
      host,
      externalSetKeys: ['uiLocale'],
      allowWorkerParkWrites: true,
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

  test('W3-09 & W3-10: count & copy tooltips show localized image suffixes for text+images & image-only drafts (incl. unmerged inbox), copyLatest reports remaining images, and imageCopy stub rejects safely', async () => {
    const baseNow = new Date(2026, 11, 10, 15, 30, 0).getTime()
    const img1 = makeFakeDraftImage('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    const img2 = makeFakeDraftImage('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')

    // 1) zh-CN: latest draft has text + 2 images in unmerged inbox park op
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

      const copyItem = getLatestStatusBarById(host, 'copy')
      assert.equal(copyItem.tooltip?.includes('「检查部署日志」 · 图片 2 张'), true)

      // copyLatest copies text and notes remaining 2 images in Last line
      await worker.command(COMMAND_COPY_LATEST)
      assert.equal(double.calls.length, 1)
      assert.equal(double.calls[0].stdinText, '检查部署日志')
      assert.equal(
        lastTooltipSegment(getLatestStatusBarById(host, 'copy').tooltip),
        '上次 15:30：已复制「检查部署日志」。这条还有 2 张图片，到面板里复制'
      )

      // W3 imageCopy validates id & returns missing for valid non-existent id without invoking osascript
      assert.deepEqual(await worker.request('imageCopy', { id: '../x' }), {
        ok: false,
        reason: 'invalid_id'
      })
      assert.deepEqual(await worker.request('imageCopy', { id: img1.id }), {
        ok: false,
        reason: 'missing'
      })
      assert.equal(double.calls.length, 1)

      allWorkerAudits.push({
        name: 'W3-09-10:zh-text-and-images',
        host,
        externalSetKeys: [],
        allowWorkerCopyWrites: true,
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 2) zh-CN: image-only draft (1 image) -> count tooltip "最新：［图片］", copyLatest shows copyImageFailed without calling pbcopy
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
      assert.equal(getLatestStatusBarById(host, 'copy').tooltip?.includes('· 图片 1 张'), true)

      await worker.command(COMMAND_COPY_LATEST)
      assert.equal(double.calls.length, 0)
      assert.equal(getLatestStatusBarById(host, 'copy').text, '复制失败')
      assert.equal(getLatestStatusBarById(host, 'copy').tone, 'danger')
      assert.equal(
        getLatestStatusBarById(host, 'copy').tooltip?.includes('另存为文件'),
        true
      )

      allWorkerAudits.push({
        name: 'W3-10:zh-image-only',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 3) en: text+2 images & 1-image-only tooltips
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
      assert.equal(
        getLatestStatusBarById(host, 'copy').tooltip?.includes('"Check logs" · 2 images'),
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
        expectedPark: 'Park clipboard'
      },
      {
        label: 'missing-uiLocale-zh-env',
        storage: undefined,
        env: { LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' },
        expectedPark: 'Park clipboard'
      },
      {
        label: 'uiLocale-zh-en-env',
        storage: { uiLocale: ZH_UI_LOCALE },
        env: { LANG: 'en_US.UTF-8' },
        expectedPark: '停放剪贴板'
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
      assert.equal(getLatestStatusBarById(host, 'park').text, sc.expectedPark, `case=${sc.label}`)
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

  test('W3-15: parkClipboard text budget pre-check blocks writes with danger "停放失败" + budgetFull when >60,000 B, and succeeds when evicting deleted fits budget', async () => {
    const baseNow = new Date(2026, 11, 10, 15, 40, 0).getTime()
    // 5,000 Chinese chars = 15,000 UTF-8 bytes per item; 4 items = ~60,300 bytes (> 60,000 B)!
    const makeBigItem = (i: number) => ({
      id: `big-${i}`,
      text: `${String(i).padStart(2, '0')}${'汉'.repeat(4998)}`,
      parkedAt: baseNow - (i + 1) * 1000,
      updatedAt: baseNow - (i + 1) * 1000
    })

    // 1) Over 60,000 bytes in items alone (4 x 5,000 Chinese chars) -> rejects parkClipboard with ZERO writes!
    {
      const clock = new FakeClock(baseNow)
      const fullItems = Array.from({ length: 4 }, (_, i) => makeBigItem(i))
      const draftsFull: DraftsData = { v: 1, items: fullItems, deleted: [] }
      assert.ok(
        new TextEncoder().encode(JSON.stringify(draftsFull)).byteLength > DRAFTS_BUDGET_BYTES
      )

      const double = createExecDouble([{ kind: 'ok', stdout: '汉'.repeat(2000) }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: { uiLocale: ZH_UI_LOCALE, drafts: toJsonDrafts(draftsFull) }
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(host.callsOf('storage.set').length, 0)
      assert.equal(getInboxEntriesFromStorage(host).length, 0)

      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.icon, 'warning')
      assert.equal(parkItem.text, '停放失败')
      assert.equal(parkItem.tone, 'danger')
      assert.equal(
        lastTooltipSegment(parkItem.tooltip),
        '上次 15:40：On Deck 存不下更多草稿了；删掉几条长草稿再停放'
      )

      // Timer should be RESULT_MS_WARN (6s)
      await clock.advance(RESULT_MS_WARN - 100)
      assert.equal(getLatestStatusBarById(host, 'park').text, '停放失败')
      await clock.advance(100)
      assert.equal(getLatestStatusBarById(host, 'park').text, '停放剪贴板')

      allWorkerAudits.push({
        name: 'W3-15:budget-full-zh',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 2) Same budget-full check in English
    {
      const clock = new FakeClock(baseNow)
      const fullItems = Array.from({ length: 4 }, (_, i) => makeBigItem(i))
      const double = createExecDouble([{ kind: 'ok', stdout: '汉'.repeat(2000) }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: { drafts: toJsonDrafts({ v: 1, items: fullItems, deleted: [] }) }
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(host.callsOf('storage.set').length, 0)
      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.text, 'Park failed')
      assert.equal(parkItem.tone, 'danger')
      assert.equal(
        lastTooltipSegment(parkItem.tooltip),
        'Last 15:40: On Deck is full; delete a few long drafts, then park again'
      )

      allWorkerAudits.push({
        name: 'W3-15:budget-full-en',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 3) 3 items + 4 deleted (>60,000 B combined, but evicting deleted fits within 60,000 B) -> parks normally!
    {
      const clock = new FakeClock(baseNow)
      const threeItems = Array.from({ length: 3 }, (_, i) => makeBigItem(i))
      const fourDeleted = Array.from({ length: 4 }, (_, i) => ({
        id: `del-${i}`,
        text: `${String(i).padStart(2, '0')}${'字'.repeat(4998)}`,
        parkedAt: baseNow - (i + 20) * 1000,
        deletedAt: baseNow - (i + 1) * 1000
      }))
      const double = createExecDouble([{ kind: 'ok', stdout: '放得下的新草稿' }])
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          uiLocale: ZH_UI_LOCALE,
          drafts: toJsonDrafts({ v: 1, items: threeItems, deleted: fourDeleted })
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(getInboxEntriesFromStorage(host).length, 1)
      assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')
      assert.equal(getLatestStatusBarById(host, 'park').tone, 'success')

      allWorkerAudits.push({
        name: 'W3-15:budget-fits-after-evict',
        host,
        externalSetKeys: [],
        allowWorkerParkWrites: true,
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 4) Image park budget-full: drafts items already fill >60,000 B -> image file cleaned up, ZERO inbox writes, danger 停放失败 + budgetFull
    {
      const clock = new FakeClock(baseNow)
      const fullItems = Array.from({ length: 4 }, (_, i) => makeBigItem(i))
      const imgBuf = makeTestPng(8192, 640, 480, 0x41)
      const double = createExecDouble(
        [
          {
            kind: 'ok',
            stdout: JSON.stringify({ kind: 'image', w: 640, h: 480, bytes: imgBuf.byteLength }),
            onExec: async (args) => {
              await fs.writeFile(args[3], imgBuf)
            }
          }
        ],
        { handleOsascriptInQueue: true }
      )
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          uiLocale: ZH_UI_LOCALE,
          drafts: toJsonDrafts({ v: 1, items: fullItems, deleted: [] })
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(host.callsOf('storage.set').length, 0)
      assert.equal(getInboxEntriesFromStorage(host).length, 0)
      // Newly saved image file AND staging file must BOTH be cleaned up!
      assert.deepEqual(await fs.readdir(currentTestImagesDir), [])
      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.icon, 'warning')
      assert.equal(parkItem.text, '停放失败')
      assert.equal(parkItem.tone, 'danger')
      assert.equal(
        lastTooltipSegment(parkItem.tooltip),
        '上次 15:40：On Deck 存不下更多草稿了；删掉几条长草稿再停放'
      )

      allWorkerAudits.push({
        name: 'W3-15:image-budget-full',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W3-01: parkClipboard osascript clip-read handles screenshot image, text priority, Finder image, Finder PDF filename, and empty clipboard', async () => {
    const baseNow = new Date(2026, 11, 10, 16, 0, 0).getTime()

    // 1) Screenshot image: clip-read writes PNG to stagingPath -> saves permanent image BEFORE inbox write, green 已停放, no pbpaste call
    {
      const clock = new FakeClock(baseNow)
      const pngBytes = makeTestPng(819_200, 1280, 720, 0x3c)
      const expectedSha = computeSha256(pngBytes)
      let fileExistedBeforeInboxSet = false
      const backing = new Map<string, JsonValue>([['uiLocale', ZH_UI_LOCALE]])

      const double = createExecDouble(
        [
          {
            kind: 'ok',
            stdout: JSON.stringify({
              kind: 'image',
              w: 1280,
              h: 720,
              bytes: pngBytes.byteLength
            }),
            onExec: async (args) => {
              await fs.writeFile(args[3], pngBytes)
            }
          }
        ],
        { handleOsascriptInQueue: true }
      )
      const host = mockHost({
        capabilities: ['storage:own'],
        results: {
          'storage.keys': () => ({ keys: [...backing.keys()] }),
          'storage.get': (params: unknown) => {
            const key = (params as { key: string }).key
            return { value: backing.has(key) ? backing.get(key)! : null }
          },
          'storage.set': async (params: unknown) => {
            const { key, value } = params as { key: string; value: JsonValue }
            const parsed = parseInboxOp(value)
            if (parsed && parsed.op === 'park' && parsed.images && parsed.images.length === 1) {
              const entries = await fs.readdir(currentTestImagesDir)
              fileExistedBeforeInboxSet = entries.includes(`${parsed.images[0].id}.png`)
            }
            backing.set(key, value)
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

      await worker.command(COMMAND_PARK_CLIPBOARD)

      // Only osascript was called — pbpaste was NOT called!
      assert.equal(double.calls.length, 1)
      assert.equal(double.calls[0].file, OSASCRIPT_PATH)
      assert.equal(fileExistedBeforeInboxSet, true, 'image file MUST be persisted before inbox write')

      const inboxKeys = [...backing.keys()].filter(isInboxKey)
      assert.equal(inboxKeys.length, 1)
      const parsedOp = parseInboxOp(backing.get(inboxKeys[0]))
      assert.ok(parsedOp && parsedOp.op === 'park')
      assert.equal(parsedOp.text, '')
      assert.equal(parsedOp.images?.length, 1)
      const imgMeta = parsedOp.images![0]
      assert.equal(isValidDraftImage(imgMeta), true)
      assert.equal(imgMeta.mime, 'image/png')
      assert.equal(imgMeta.w, 1280)
      assert.equal(imgMeta.h, 720)
      assert.equal(imgMeta.bytes, pngBytes.byteLength)
      assert.equal(imgMeta.sha256, expectedSha)

      // Staging .tmp file must be gone, only permanent <id>.png remains
      assert.deepEqual(await fs.readdir(currentTestImagesDir), [`${imgMeta.id}.png`])

      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.icon, 'check')
      assert.equal(parkItem.text, '已停放')
      assert.equal(parkItem.tone, 'success')
      assert.equal(
        lastTooltipSegment(parkItem.tooltip),
        '上次 16:00：已停放一张图片（1280×720，800 KB）。点回输入框继续打字'
      )

      const countItem = getLatestStatusBarById(host, 'count')
      assert.equal(countItem.text, '1 on deck')
      assert.equal(countItem.tooltip?.includes('最新：［图片］'), true)

      // Timer restores after 3s (RESULT_MS_OK)
      await clock.advance(RESULT_MS_OK)
      assert.equal(getLatestStatusBarById(host, 'park').text, '停放剪贴板')

      allWorkerAudits.push({
        name: 'W3-01:screenshot',
        host,
        externalSetKeys: [],
        allowWorkerParkWrites: true,
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 2) Text priority: clip-read returns none -> falls through to pbpaste text
    {
      const clock = new FakeClock(baseNow)
      const double = createExecDouble(
        [
          { kind: 'ok', stdout: '{"kind":"none"}' },
          { kind: 'ok', stdout: '纯文本优先停放' }
        ],
        { handleOsascriptInQueue: true }
      )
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(double.calls.length, 2)
      assert.equal(double.calls[0].file, OSASCRIPT_PATH)
      assert.equal(double.calls[1].file, PBPASTE_PATH)
      const entries = getInboxEntriesFromStorage(host)
      assert.equal(entries.length, 1)
      assert.equal(entries[0].op.op, 'park')
      assert.equal(entries[0].op.text, '纯文本优先停放')
      assert.equal('images' in entries[0].op, false)
      assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')

      allWorkerAudits.push({
        name: 'W3-01:text-priority',
        host,
        externalSetKeys: [],
        allowWorkerParkWrites: true,
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 3) Finder image file (clip-read converts and returns image) -> parks as image
    {
      const clock = new FakeClock(baseNow)
      const finderPng = makeTestPng(2 * 1024 * 1024, 1920, 1080, 0x55)
      const double = createExecDouble(
        [
          {
            kind: 'ok',
            stdout: JSON.stringify({
              kind: 'image',
              w: 1920,
              h: 1080,
              bytes: finderPng.byteLength
            }),
            onExec: async (args) => {
              await fs.writeFile(args[3], finderPng)
            }
          }
        ],
        { handleOsascriptInQueue: true }
      )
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(double.calls.length, 1)
      assert.equal(double.calls[0].file, OSASCRIPT_PATH)
      const entries = getInboxEntriesFromStorage(host)
      assert.equal(entries.length, 1)
      assert.equal(entries[0].op.op, 'park')
      assert.equal(entries[0].op.text, '')
      assert.equal(entries[0].op.images?.length, 1)
      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.text, 'Parked')
      assert.equal(parkItem.tone, 'success')
      assert.equal(
        lastTooltipSegment(parkItem.tooltip),
        'Last 16:00: Parked an image (1920×1080, 2.0 MB). Click back into your input box to keep typing'
      )

      allWorkerAudits.push({
        name: 'W3-01:finder-image-en',
        host,
        externalSetKeys: [],
        allowWorkerParkWrites: true,
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 4) Finder .pdf file: clip-read returns none -> pbpaste returns filename -> parks filename
    {
      const clock = new FakeClock(baseNow)
      const double = createExecDouble(
        [
          { kind: 'ok', stdout: '{"kind":"none"}' },
          { kind: 'ok', stdout: 'architecture-spec.pdf' }
        ],
        { handleOsascriptInQueue: true }
      )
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      const entries = getInboxEntriesFromStorage(host)
      assert.equal(entries.length, 1)
      assert.equal(entries[0].op.text, 'architecture-spec.pdf')
      assert.equal(getLatestStatusBarById(host, 'park').text, '已停放')

      allWorkerAudits.push({
        name: 'W3-01:finder-pdf',
        host,
        externalSetKeys: [],
        allowWorkerParkWrites: true,
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 5) Empty clipboard: clip-read returns none & pbpaste returns '' -> yellow 没有文字
    {
      const clock = new FakeClock(baseNow)
      const double = createExecDouble(
        [
          { kind: 'ok', stdout: '{"kind":"none"}' },
          { kind: 'ok', stdout: '' }
        ],
        { handleOsascriptInQueue: true }
      )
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(getInboxEntriesFromStorage(host).length, 0)
      assert.equal(getLatestStatusBarById(host, 'park').text, '没有文字')
      assert.equal(getLatestStatusBarById(host, 'park').tone, 'warning')

      allWorkerAudits.push({
        name: 'W3-01:empty',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W3-02: parkClipboard rejects >10 MB image and 300 MB full folder with warning "图片太大" (6s), no inbox key, and no leftover files; bad_image & storage.set fail clean up and show danger "停放失败"', async () => {
    const baseNow = new Date(2026, 11, 10, 16, 2, 0).getTime()

    // 1) >10 MB clipboard image (12.1 MB)
    {
      const clock = new FakeClock(baseNow)
      const bigBytes = Math.round(12.1 * 1024 * 1024)
      const bigPng = makeTestPng(bigBytes, 3840, 2160, 0x11)
      const double = createExecDouble(
        [
          {
            kind: 'ok',
            stdout: JSON.stringify({ kind: 'image', w: 3840, h: 2160, bytes: bigBytes }),
            onExec: async (args) => {
              await fs.writeFile(args[3], bigPng)
            }
          }
        ],
        { handleOsascriptInQueue: true }
      )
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(getInboxEntriesFromStorage(host).length, 0)
      assert.deepEqual(await fs.readdir(currentTestImagesDir), [])

      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.icon, 'warning')
      assert.equal(parkItem.text, '图片太大')
      assert.equal(parkItem.tone, 'warning')
      assert.equal(
        lastTooltipSegment(parkItem.tooltip),
        '上次 16:02：剪贴板里的图片 12.1 MB，每张最多 10 MB；没有停放'
      )

      await clock.advance(RESULT_MS_WARN - 100)
      assert.equal(getLatestStatusBarById(host, 'park').text, '图片太大')
      await clock.advance(100)
      assert.equal(getLatestStatusBarById(host, 'park').text, '停放剪贴板')

      allWorkerAudits.push({
        name: 'W3-02:too-big',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 2) Folder already at 299 MB -> 2 MB clipboard image hits 300 MB full limit
    {
      const clock = new FakeClock(baseNow)
      const existingId = '11111111111111111111111111111111'
      const fillerPath = path.join(currentTestImagesDir, `${existingId}.png`)
      await fs.writeFile(fillerPath, makeTestPng(64))
      await fs.truncate(fillerPath, MAX_IMAGES_TOTAL_BYTES - 1024 * 1024)

      const twoMbPng = makeTestPng(2 * 1024 * 1024, 1024, 768, 0x22)
      const double = createExecDouble(
        [
          {
            kind: 'ok',
            stdout: JSON.stringify({
              kind: 'image',
              w: 1024,
              h: 768,
              bytes: twoMbPng.byteLength
            }),
            onExec: async (args) => {
              await fs.writeFile(args[3], twoMbPng)
            }
          }
        ],
        { handleOsascriptInQueue: true }
      )
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          uiLocale: ZH_UI_LOCALE,
          drafts: toJsonDrafts({
            v: 1,
            items: [
              {
                id: 'd-keep',
                text: 'keep',
                parkedAt: baseNow - 60_000,
                updatedAt: baseNow - 60_000,
                images: [makeFakeDraftImage(existingId)]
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(getInboxEntriesFromStorage(host).length, 0)
      assert.deepEqual(await fs.readdir(currentTestImagesDir), [`${existingId}.png`])

      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.icon, 'warning')
      assert.equal(parkItem.text, '图片太大')
      assert.equal(parkItem.tone, 'warning')
      assert.equal(
        lastTooltipSegment(parkItem.tooltip),
        '上次 16:02：On Deck 的图片已经占满 300 MB；没有停放'
      )

      await fs.unlink(fillerPath)
      allWorkerAudits.push({
        name: 'W3-02:full-300mb',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 3) Invalid magic bytes (PDF disguised in staging) -> danger 停放失败, staging cleaned up
    {
      const clock = new FakeClock(baseNow)
      const pdfBytes = Buf.from('%PDF-1.7 not an image', 'utf8')
      const double = createExecDouble(
        [
          {
            kind: 'ok',
            stdout: JSON.stringify({ kind: 'image', w: 100, h: 100, bytes: pdfBytes.byteLength }),
            onExec: async (args) => {
              await fs.writeFile(args[3], pdfBytes)
            }
          }
        ],
        { handleOsascriptInQueue: true }
      )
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.equal(getInboxEntriesFromStorage(host).length, 0)
      assert.deepEqual(await fs.readdir(currentTestImagesDir), [])
      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.text, '停放失败')
      assert.equal(parkItem.tone, 'danger')

      allWorkerAudits.push({
        name: 'W3-02:bad-image',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 4) storage.set fails after image saved -> newly saved image file cleaned up, danger 停放失败
    {
      const clock = new FakeClock(baseNow)
      const pngBytes = makeTestPng(4096, 320, 240, 0x77)
      const double = createExecDouble(
        [
          {
            kind: 'ok',
            stdout: JSON.stringify({ kind: 'image', w: 320, h: 240, bytes: pngBytes.byteLength }),
            onExec: async (args) => {
              await fs.writeFile(args[3], pngBytes)
            }
          }
        ],
        { handleOsascriptInQueue: true }
      )
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: { uiLocale: ZH_UI_LOCALE },
        results: {
          'storage.set': () => {
            throw hostError('unavailable', 'disk full')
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.deepEqual(await fs.readdir(currentTestImagesDir), [])
      assert.equal(getLatestStatusBarById(host, 'park').text, '停放失败')
      assert.equal(getLatestStatusBarById(host, 'park').tone, 'danger')

      allWorkerAudits.push({
        name: 'W3-02:storage-set-fail',
        host,
        externalSetKeys: [],
        allowWorkerParkWrites: true,
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W3-03: osascript clip-read enforces exact args/timeout/maxBuffer/no-shell; timeout, non-zero, maxBuffer (>64KB), and invalid JSON abort with danger "停放失败", zero writes, zero path leaks, and staging cleanup', async () => {
    const baseNow = new Date(2026, 11, 10, 16, 5, 0).getTime()
    const expectedScriptsDir = resolveDefaultScriptsDir()
    const expectedReadScript = path.join(expectedScriptsDir, CLIP_READ_SCRIPT)

    const failureCases: Array<{
      label: string
      behavior: ExecBehavior
      expectedLogPattern: RegExp
    }> = [
      {
        label: 'timeout',
        behavior: {
          kind: 'error',
          error: {
            killed: true,
            signal: 'SIGTERM',
            code: null,
            message: `Command timed out: /usr/bin/osascript ${expectedReadScript} ${currentTestImagesDir}/secret.png.tmp`
          },
          onExec: async (args) => {
            // Simulate partial staging file left before timeout
            await fs.writeFile(args[3], Buf.from([1, 2, 3]))
          }
        },
        expectedLogPattern: /timeout/
      },
      {
        label: 'non-zero',
        behavior: {
          kind: 'error',
          error: {
            code: 1,
            message: `execution error at ${currentTestImagesDir}/secret.png.tmp`
          }
        },
        expectedLogPattern: /code=1/
      },
      {
        label: 'maxBuffer',
        behavior: {
          kind: 'error',
          error: {
            code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
            message: `stdout maxBuffer length exceeded for ${expectedReadScript}`
          }
        },
        expectedLogPattern: /ERR_CHILD_PROCESS_STDIO_MAXBUFFER/
      },
      {
        label: 'invalid-json',
        behavior: {
          kind: 'ok',
          stdout: 'NOT_JSON_OUTPUT_SECRET_999'
        },
        expectedLogPattern: /invalid_json/
      }
    ]

    allSensitiveStrings.push('NOT_JSON_OUTPUT_SECRET_999')

    for (const tc of failureCases) {
      const clock = new FakeClock(baseNow)
      const double = createExecDouble([tc.behavior], { handleOsascriptInQueue: true })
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

      await worker.command(COMMAND_PARK_CLIPBOARD)

      // Exactly 1 call (osascript clip-read); NEVER fell through to pbpaste!
      assert.equal(double.calls.length, 1, `case=${tc.label}`)
      const call = double.calls[0]
      assert.equal(call.file, OSASCRIPT_PATH)
      assert.equal(call.args.length, 4)
      assert.equal(call.args[0], '-l')
      assert.equal(call.args[1], 'JavaScript')
      assert.equal(call.args[2], expectedReadScript)
      assert.equal(call.args[3].startsWith(`${currentTestImagesDir}/`), true)
      assert.match(path.basename(call.args[3]), /^[0-9a-f]{32}\.png\.tmp$/)
      assert.equal(call.options.timeout, OSASCRIPT_TIMEOUT_MS)
      assert.equal(call.options.maxBuffer, OSASCRIPT_MAX_BUFFER_BYTES)
      assert.equal('shell' in (call.options as Record<string, unknown>), false)

      // Zero storage writes, staging file cleaned up
      assert.deepEqual(host.data().storage, { uiLocale: ZH_UI_LOCALE })
      assert.deepEqual(await fs.readdir(currentTestImagesDir), [])

      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.icon, 'warning')
      assert.equal(parkItem.text, '停放失败')
      assert.equal(parkItem.tone, 'danger')
      assert.equal(
        lastTooltipSegment(parkItem.tooltip),
        '上次 16:05：没读到剪贴板。剪贴板里的文字还在，可以再点一次'
      )

      // Log contains error code ONLY — zero file paths or stdout!
      assert.equal(worker.logs.length, 1)
      assert.match(worker.logs[0], tc.expectedLogPattern)
      assert.equal(worker.logs[0].includes(currentTestImagesDir), false)
      assert.equal(worker.logs[0].includes(expectedReadScript), false)
      assert.equal(worker.logs[0].includes('NOT_JSON_OUTPUT_SECRET_999'), false)

      allWorkerAudits.push({
        name: `W3-03:${tc.label}`,
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W3-04 & W3-05: imageCopy runs clip-write.js for existing valid ID, rejects invalid/missing IDs before fs/osascript, and returns copy_failed with code-only log on osascript failure', async () => {
    const expectedWriteScript = path.join(resolveDefaultScriptsDir(), CLIP_WRITE_SCRIPT)
    const pngBytes = makeTestPng(4096, 640, 480, 0x61)

    let statCallsForInvalid = 0
    const double = createExecDouble(
      [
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
      ],
      { handleOsascriptInQueue: true }
    )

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

  test('W3-06: copyLatest copies text (with remaining image count) for text+images, copies first image via clip-write.js for image-only (with copied op + stale cleanup), and shows danger copyImageFailed without writing on failure', async () => {
    const baseNow = new Date(2026, 11, 10, 16, 10, 0).getTime()
    const img1Id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const img2Id = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const img1 = makeFakeDraftImage(img1Id)
    const img2 = makeFakeDraftImage(img2Id)

    // Write img1.png and img2.png in temp imagesDir
    const img1Path = path.join(currentTestImagesDir, `${img1Id}.png`)
    const img2Path = path.join(currentTestImagesDir, `${img2Id}.png`)
    await fs.writeFile(img1Path, makeTestPng(2048))
    await fs.writeFile(img2Path, makeTestPng(2048))

    // 1) Image-only draft (2 images): copies img1 via clip-write.js, writes copied op (text: ''), deletes stale copied op on repeat click
    {
      const clock = new FakeClock(baseNow)
      const double = createExecDouble(
        [
          { kind: 'ok', stdout: '{"ok":true}' },
          { kind: 'ok', stdout: '{"ok":true}' }
        ],
        { handleOsascriptInQueue: true }
      )
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          uiLocale: ZH_UI_LOCALE,
          drafts: toJsonDrafts({
            v: 1,
            items: [
              {
                id: 'd-two-imgs',
                text: '',
                parkedAt: baseNow - 30_000,
                updatedAt: baseNow - 30_000,
                images: [img1, img2]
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

      // First click
      await worker.command(COMMAND_COPY_LATEST)
      assert.equal(double.calls.length, 1)
      assert.equal(double.calls[0].file, OSASCRIPT_PATH)
      assert.equal(double.calls[0].args[2].endsWith(`/scripts/${CLIP_WRITE_SCRIPT}`), true)
      assert.equal(double.calls[0].args[3], img1Path)
      assert.equal(
        double.calls.some((c) => c.file === PBCOPY_PATH),
        false
      )

      const firstInbox = getInboxEntriesFromStorage(host)
      assert.equal(firstInbox.length, 1)
      assert.deepEqual(firstInbox[0].op, {
        v: 1,
        op: 'copied',
        id: 'd-two-imgs',
        text: '',
        at: baseNow
      })

      const copyItem = getLatestStatusBarById(host, 'copy')
      assert.equal(copyItem.icon, 'check')
      assert.equal(copyItem.text, '已复制')
      assert.equal(copyItem.tone, 'success')
      assert.equal(
        lastTooltipSegment(copyItem.tooltip),
        '上次 16:10：已复制一张图片。先点回输入框，再按 ⌘V'
      )

      // Repeat click 5s later -> deletes first copied key, leaves only 1 copied key for d-two-imgs
      await clock.advance(5_000)
      await worker.command(COMMAND_COPY_LATEST)
      assert.equal(double.calls.length, 2)
      assert.equal(double.calls[1].args[3], img1Path)
      const secondInbox = getInboxEntriesFromStorage(host)
      assert.equal(secondInbox.length, 1)
      assert.equal(secondInbox[0].op.op, 'copied')
      assert.equal(secondInbox[0].op.at, baseNow + 5_000)

      allWorkerAudits.push({
        name: 'W3-06:image-only-ok',
        host,
        externalSetKeys: [],
        allowWorkerCopyWrites: true,
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // 2) Image-only draft where clip-write.js fails -> danger 复制失败 + copyImageFailed, NO copied op written
    {
      const clock = new FakeClock(baseNow)
      const double = createExecDouble(
        [{ kind: 'error', error: { code: 1 } }],
        { handleOsascriptInQueue: true }
      )
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          uiLocale: ZH_UI_LOCALE,
          drafts: toJsonDrafts({
            v: 1,
            items: [
              {
                id: 'd-img-fail',
                text: '',
                parkedAt: baseNow - 20_000,
                updatedAt: baseNow - 20_000,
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

      await worker.command(COMMAND_COPY_LATEST)
      assert.equal(double.calls.length, 1)
      assert.equal(getInboxEntriesFromStorage(host).length, 0)
      const copyItem = getLatestStatusBarById(host, 'copy')
      assert.equal(copyItem.icon, 'warning')
      assert.equal(copyItem.text, '复制失败')
      assert.equal(copyItem.tone, 'danger')
      assert.equal(
        lastTooltipSegment(copyItem.tooltip),
        '上次 16:10：没能把图片放进剪贴板。到工作区或一对一 bot 聊天打开 On Deck，另存为文件'
      )

      allWorkerAudits.push({
        name: 'W3-06:image-only-fail',
        host,
        externalSetKeys: [],
        logs: [...worker.logs],
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W3-09b: parking the same screenshot twice via status bar returns neutral "已停放过", cleans up duplicate file, and writes nothing', async () => {
    const baseNow = new Date(2026, 11, 10, 16, 15, 0).getTime()
    const clock = new FakeClock(baseNow)
    const pngBytes = makeTestPng(8192, 800, 600, 0x99)

    const double = createExecDouble(
      [
        {
          kind: 'ok',
          stdout: JSON.stringify({ kind: 'image', w: 800, h: 600, bytes: pngBytes.byteLength }),
          onExec: async (args) => {
            await fs.writeFile(args[3], pngBytes)
          }
        },
        {
          kind: 'ok',
          stdout: JSON.stringify({ kind: 'image', w: 800, h: 600, bytes: pngBytes.byteLength }),
          onExec: async (args) => {
            await fs.writeFile(args[3], pngBytes)
          }
        }
      ],
      { handleOsascriptInQueue: true }
    )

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

    // 1st park -> succeeds
    await worker.command(COMMAND_PARK_CLIPBOARD)
    const firstInbox = getInboxEntriesFromStorage(host)
    assert.equal(firstInbox.length, 1)
    const filesAfterFirst = await fs.readdir(currentTestImagesDir)
    assert.equal(filesAfterFirst.length, 1)

    // 2nd park of exact same screenshot 2 minutes later -> duplicate!
    await clock.advance(2 * 60_000)
    await worker.command(COMMAND_PARK_CLIPBOARD)

    assert.equal(getInboxEntriesFromStorage(host).length, 1)
    // Duplicate file MUST be cleaned up, leaving ONLY the original image file!
    assert.deepEqual(await fs.readdir(currentTestImagesDir), filesAfterFirst)

    const parkItem = getLatestStatusBarById(host, 'park')
    assert.equal(parkItem.icon, 'check')
    assert.equal(parkItem.text, '已停放过')
    assert.equal(parkItem.tone, 'neutral')
    assert.equal(
      lastTooltipSegment(parkItem.tooltip),
      '上次 16:17：这段已经在 On Deck 里了（2 分钟前停放），没有重复添加'
    )

    allWorkerAudits.push({
      name: 'W3-09b:image-duplicate',
      host,
      externalSetKeys: [],
      allowWorkerParkWrites: true,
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

  test('X1-02: en pencil open-miss regression on strict host never triggers invalid_params and never freezes count on restore, parkClipboard, or storage delete', async () => {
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
      { kind: 'ok' }, // ondeck.open CLI succeeds (group room -> no panel check-in)
      { kind: 'ok', stdout: 'Fourth parked from clipboard' } // parkClipboard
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
    await worker.command(COMMAND_OPEN)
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
      'Last 16:20: Panel did not open. Cannot open in group rooms; click in a workspace or 1:1 bot chat'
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
      'Last 16:20: Panel did not open. Cannot open in group rooms; click in a workspace or 1:1 bot chat'
    )

    // 3) Subsequent parkClipboard updates count to "4 on deck" cleanly!
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getLatestStatusBarById(host, 'count').text, '4 on deck')
    assert.equal(getLatestStatusBarById(host, 'park').text, 'Parked')

    // 4) Subsequent storage delete updates count cleanly (not frozen!)
    const afterDeleteDrafts: DraftsData = {
      v: 1,
      items: initialDrafts.items.slice(1), // 2 items left in drafts (+ 1 unmerged inbox = 3 on deck)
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
        h(Button, { onPress: () => storage.set('drafts', toJsonDrafts(afterDeleteDrafts)) }, 'del-draft')
      )
    const panel = await mount(writerPanel, { host })
    await panel.press({ type: 'Button', text: 'del-draft' })
    await waitForStatusBarPredicate(
      host,
      (updates) => getLatestStatusBarById(host, 'count').text === '3 on deck',
      'count drops to 3 on deck after storage delete'
    )
    assert.equal(getLatestStatusBarById(host, 'count').text, '3 on deck')
    assert.deepEqual(host.refusals, [], 'zero invalid_params refusals across entire open-miss lifecycle')
    assert.equal(worker.logs.some((l) => l.includes('invalid_params')), false)

    allWorkerAudits.push({
      name: 'X1-02:en-open-miss-non-freeze',
      host,
      externalSetKeys: ['drafts'],
      allowWorkerParkWrites: true,
      logs: [...worker.logs],
      refusals: [...worker.refusals, ...panel.refusals]
    })
    await panel.unmount()
    await worker.deactivate()
  })

  test('X1-03: 1x self-healing retry on invalid_params retries once with title-only tooltip, logs 1 safe line, clears stale lastLines, and never loops when retry also fails', async () => {
    const baseNow = new Date(2026, 11, 10, 16, 25, 0).getTime()
    const secretDraft = 'TOP_SECRET_DRAFT_RETRY_GUARD_777'
    const secretClipboard = 'TOP_SECRET_CLIP_RETRY_GUARD_888'
    allSensitiveStrings.push(secretDraft, secretClipboard)

    // Part 1: First park update after parkClipboard rejects with code='invalid_params' -> retries ONCE immediately with same id/text/icon/tone and title-only tooltip -> succeeds!
    {
      const clock = new FakeClock(baseNow)
      let armedRejectParkOnce = false
      const observedParkCalls: StatusBarUpdateParams[] = []

      const double = createExecDouble([
        { kind: 'ok', stdout: secretClipboard },
        { kind: 'ok', stdout: 'Second clean draft' }
      ])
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
            if (p.id === 'park' && armedRejectParkOnce) {
              observedParkCalls.push(p)
              if (observedParkCalls.length === 1) {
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

      armedRejectParkOnce = true
      await worker.command(COMMAND_PARK_CLIPBOARD)
      armedRejectParkOnce = false

      assert.equal(observedParkCalls.length, 2, 'worker must retry exactly once on invalid_params')
      // First call had full fitted tooltip including Last segment
      assert.equal(observedParkCalls[0].id, 'park')
      assert.equal(observedParkCalls[0].text, 'Parked')
      assert.equal(observedParkCalls[0].icon, 'check')
      assert.equal(observedParkCalls[0].tone, 'success')
      assert.equal(observedParkCalls[0].tooltip?.includes('Last 16:25:'), true)

      // Retry call kept exact same id, text, icon, tone and reduced tooltip to title-only!
      assert.deepEqual(observedParkCalls[1], {
        id: 'park',
        icon: 'check',
        text: 'Parked',
        tone: 'success',
        tooltip: 'Park text from clipboard'
      })

      // Exactly 1 concise diagnostic log line with item id and code ONLY — ZERO draft text, clipboard text, or paths!
      const statusBarLogs = worker.logs.filter((l) => l.includes('statusBar update'))
      assert.equal(statusBarLogs.length, 1)
      assert.match(statusBarLogs[0], /id=park/)
      assert.match(statusBarLogs[0], /code=invalid_params/)
      assert.equal(statusBarLogs[0].includes(secretDraft), false)
      assert.equal(statusBarLogs[0].includes(secretClipboard), false)
      assert.equal(statusBarLogs[0].includes(currentTestImagesDir), false)
      assert.equal(statusBarLogs[0].includes('Application Support'), false)

      // After 3s timer expires, park restores cleanly without the stale Last segment (never frozen!)
      await clock.advance(RESULT_MS_OK)
      const parkRestored = getLatestStatusBarById(host, 'park')
      assert.equal(parkRestored.text, 'Park clipboard')
      assert.equal(parkRestored.tooltip, 'Park text from clipboard · Cut with ⌘A ⌘X, then click')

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
      await worker.command(COMMAND_OPEN)
      armedRejectAllCount = false

      assert.equal(observedCountCalls.length, 2, 'must NOT retry more than once when retry also fails')
      assert.equal(observedCountCalls[1].tooltip, 'On Deck · No parked drafts yet')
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

    assert.equal(getLatestStatusBarById(host, 'park').text, 'Park clipboard')
    assert.equal(getLatestStatusBarById(host, 'copy').text, 'Copy latest')
    assert.equal(getLatestStatusBarById(host, 'count').text, '1 on deck')
    assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes('1 draft parked'), true)
    assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes(EN_GROUP_HINT), true)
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

      assert.equal(getLatestStatusBarById(host, 'park').text, 'Park clipboard', tc.label)
      assert.equal(getLatestStatusBarById(host, 'copy').text, 'Copy latest', tc.label)
      assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes(EN_GROUP_HINT), true, tc.label)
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

  test('W2-15: across all worker tests, worker ONLY sets new inbox.* keys and ONLY deletes own older copied inbox.* keys, never writes drafts/compose/uiLocale/backups, ZERO refusals', () => {
    assert.ok(allWorkerAudits.length >= 25, 'expected audits from all worker tests')

    const allowedMethods = new Set([
      'storage.get',
      'storage.keys',
      'storage.set',
      'storage.delete',
      'statusBar.update'
    ])

    for (const audit of allWorkerAudits) {
      assert.deepEqual(audit.refusals, [], `${audit.name} had worker refusals`)
      assert.deepEqual(audit.host.refusals, [], `${audit.name} had host refusals`)

      for (const call of audit.host.calls) {
        assert.ok(
          allowedMethods.has(call.method),
          `${audit.name} called unexpected host method: ${call.method}`
        )
        if (call.method === 'statusBar.update') {
          const p = call.params as StatusBarUpdateParams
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

      const externalRemaining = [...audit.externalSetKeys]
      const setCalls = audit.host.callsOf('storage.set') as Array<{ key: string; value: JsonValue }>
      const seenWorkerSetKeys = new Set<string>()
      const workerCopiedKeys = new Set<string>()

      for (const call of setCalls) {
        const extIdx = externalRemaining.indexOf(call.key)
        if (extIdx !== -1) {
          externalRemaining.splice(extIdx, 1)
          continue
        }

        // Must be a worker write -> strictly new inbox.* key
        assert.equal(
          isInboxKey(call.key),
          true,
          `${audit.name} wrote non-inbox key from worker: ${call.key}`
        )
        assert.equal(
          seenWorkerSetKeys.has(call.key),
          false,
          `${audit.name} overwrote existing inbox key: ${call.key}`
        )
        seenWorkerSetKeys.add(call.key)

        const parsed = parseInboxOp(call.value)
        assert.ok(parsed, `${audit.name} wrote invalid inbox op under ${call.key}`)
        if (parsed.op === 'park') {
          assert.equal(
            Boolean(audit.allowWorkerParkWrites),
            true,
            `${audit.name} wrote park inbox op unexpectedly`
          )
        } else if (parsed.op === 'copied') {
          assert.equal(
            Boolean(audit.allowWorkerCopyWrites),
            true,
            `${audit.name} wrote copied inbox op unexpectedly`
          )
          workerCopiedKeys.add(call.key)
        }
      }

      const deleteCalls = audit.host.callsOf('storage.delete') as Array<{ key: string }>
      for (const call of deleteCalls) {
        assert.equal(
          Boolean(audit.allowWorkerCopyWrites),
          true,
          `${audit.name} deleted key outside copyLatest: ${call.key}`
        )
        assert.equal(
          isInboxKey(call.key),
          true,
          `${audit.name} deleted non-inbox key: ${call.key}`
        )
        assert.equal(
          workerCopiedKeys.has(call.key),
          true,
          `${audit.name} deleted a key that was not a worker copied inbox key: ${call.key}`
        )
      }
    }
  })

  test('W2-16 & W3-11: across all worker tests, every executed binary is strictly in {/usr/bin/pbcopy, /usr/bin/pbpaste, /usr/bin/osascript, <Orca.app>/Contents/Resources/bin/orca} without shell, every osascript path is strictly inside temp imagesDir, and logs contain ZERO clipboard/draft/image/path content', () => {
    assert.ok(allRecordedCalls.length >= 25, 'expected recorded execFile calls from prior tests')
    const expectedScriptsDir = resolveDefaultScriptsDir()
    const allowedScripts = new Set<string>([
      path.join(expectedScriptsDir, CLIP_READ_SCRIPT),
      path.join(expectedScriptsDir, CLIP_WRITE_SCRIPT)
    ])
    const seenBinaries = new Set<string>()
    for (const call of allRecordedCalls) {
      seenBinaries.add(call.file)
      assert.ok(ALLOWED_BINARIES.has(call.file), `unexpected binary executed: ${call.file}`)
      assert.notEqual((call.options as Record<string, unknown>).shell, true)
      assert.equal('shell' in (call.options as Record<string, unknown>), false)
      if (call.file === PBPASTE_PATH) {
        assert.deepEqual(call.args, ['-Prefer', 'txt'])
        assert.equal(call.options.timeout, PBPASTE_TIMEOUT_MS)
        assert.equal(call.options.maxBuffer, MAX_CLIPBOARD_BYTES)
        assert.equal(call.options.encoding, 'utf8')
        assert.equal(call.options.env?.LANG, 'en_US.UTF-8')
        assert.equal(call.options.env?.LC_CTYPE, 'UTF-8')
      }
      if (call.file === OSASCRIPT_PATH) {
        assert.equal(call.args.length, 4)
        assert.equal(call.args[0], '-l')
        assert.equal(call.args[1], 'JavaScript')
        assert.ok(
          allowedScripts.has(call.args[2]),
          `unexpected osascript script path: ${call.args[2]}`
        )
        assert.equal(
          allTestImagesDirs.some((dir) => call.args[3].startsWith(`${dir}/`)),
          true,
          `osascript target path outside temp imagesDir: ${call.args[3]}`
        )
        assert.equal(call.args[3].includes('Application Support/On Deck'), false)
        assert.equal(call.options.timeout, OSASCRIPT_TIMEOUT_MS)
        assert.equal(call.options.maxBuffer, OSASCRIPT_MAX_BUFFER_BYTES)
      }
    }
    assert.ok(seenBinaries.has(PBCOPY_PATH), 'expected pbcopy to be exercised')
    assert.ok(seenBinaries.has(PBPASTE_PATH), 'expected pbpaste to be exercised')
    assert.ok(seenBinaries.has(OSASCRIPT_PATH), 'expected osascript to be exercised')
    assert.ok(seenBinaries.has(EXPECTED_CLI_PATH), 'expected Orca CLI to be exercised')

    assert.ok(allSensitiveStrings.length >= 4, 'expected sensitive guard strings to be audited')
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
