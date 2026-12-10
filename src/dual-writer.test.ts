// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeFsPromises from 'node:fs/promises'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeOs from 'node:os'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodePath from 'node:path'
import type { Disposable, JsonValue, PluginBridgeApi, StorageApi } from 'orca/host'
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  hostError,
  mockHost as rawMockHost,
  mountWorker,
  test,
  type MockHost,
  type MockHostOptions,
  type TestWorker
} from 'orca/testing'
import {
  AUTO_SAVE_DEBOUNCE_MS,
  UPLOAD_RATE_LIMIT_WINDOW_MS,
  bytesToBase64,
  createPanelController,
  type GenerateThumbFn,
  type PanelController
} from './panel/controller'
import {
  CLIP_READ_SCRIPT,
  COMMAND_COPY_LATEST,
  COMMAND_OPEN,
  COMMAND_PARK_CLIPBOARD,
  OSASCRIPT_PATH,
  PBCOPY_PATH,
  PBPASTE_PATH,
  createWorker as createRawWorker,
  type ExecFileChild,
  type ExecFileError,
  type ExecFileFn,
  type ExecFileOptions,
  type WorkerDeps
} from './worker'
import {
  IMAGE_WRITE_CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  MAX_THUMB_BYTES,
  STATUS_BAR_TEXT_MAX_LENGTH,
  STATUS_BAR_TOOLTIP_MAX_LENGTH,
  STATUS_BAR_VALID_ICON_SET,
  STATUS_BAR_VALID_TONE_SET,
  applyInbox,
  countParked,
  isInboxKey,
  type DraftsData
} from './model'
import { computeSha256 } from './image-store'
import {
  ORCA_PANEL_MESSAGE_MAX_BYTES,
  ORCA_PANEL_RESULT_MAX_BYTES,
  createStrictPanelBridge,
  type StrictPanelBridge
} from './strict-panel-bridge'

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

const fs = nodeFsPromises as unknown as {
  mkdtemp(prefix: string): Promise<string>
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
}
const os = nodeOs as unknown as { tmpdir(): string }
const path = nodePath as unknown as { join(...parts: string[]): string; basename(p: string): string }

let currentDualTestImagesDir = ''

beforeEach(async () => {
  currentDualTestImagesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ondeck-dual-test-'))
})

afterEach(async () => {
  const dir = currentDualTestImagesDir
  currentDualTestImagesDir = ''
  if (dir) {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

function createWorker(overrides?: Partial<WorkerDeps>) {
  return createRawWorker({
    imagesDir: overrides?.imagesDir ?? currentDualTestImagesDir,
    ...overrides
  })
}

const MIN = 60_000
const DEFAULT_EXEC_PATH = '/Applications/Orca.app/Contents/MacOS/Orca'

interface RecordedExecCall {
  file: string
  args: readonly string[]
  options: ExecFileOptions
  stdinText: string
}

interface StatusBarUpdate {
  id: string
  icon?: string
  text?: string
  tone?: string
  tooltip?: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function flushMicrotasks(rounds = 16): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

function makeDraft(
  id: string,
  text: string,
  parkedAt: number,
  copiedAt?: number
): Record<string, JsonValue> {
  const item: Record<string, JsonValue> = {
    id,
    text,
    parkedAt,
    updatedAt: parkedAt
  }
  if (copiedAt !== undefined) {
    item.copiedAt = copiedAt
  }
  return item
}

function makeDraftsStorage(
  items: Record<string, JsonValue>[],
  deleted: Record<string, JsonValue>[] = []
): JsonValue {
  return {
    v: 1,
    items,
    deleted
  }
}

function readStoredDrafts(host: MockHost): DraftsData {
  return host.data().storage.drafts as DraftsData
}

function listInboxKeys(host: MockHost): string[] {
  return Object.keys(host.data().storage).filter(isInboxKey)
}

function draftsSetCalls(host: MockHost): Array<{ key: string; value: JsonValue }> {
  return (host.callsOf('storage.set') as Array<{ key: string; value: JsonValue }>).filter(
    (c) => c.key === 'drafts'
  )
}

function nonLocaleSetCalls(host: MockHost): Array<{ key: string; value: JsonValue }> {
  return (host.callsOf('storage.set') as Array<{ key: string; value: JsonValue }>).filter(
    (c) => c.key !== 'uiLocale'
  )
}

function latestStatusBar(
  host: MockHost,
  id: 'park' | 'copy' | 'count'
): StatusBarUpdate | undefined {
  const updates = host.callsOf('statusBar.update') as StatusBarUpdate[]
  for (let i = updates.length - 1; i >= 0; i -= 1) {
    if (updates[i].id === id) {
      return updates[i]
    }
  }
  return undefined
}

function assertCleanWorker(worker: TestWorker, label: string): void {
  assert.deepEqual(worker.refusals, [], `expected no worker refusals (${label})`)
}

class ControllableClock {
  private current: number
  private nextId = 1
  private timers = new Map<number, { fireAt: number; fn: () => void }>()

  constructor(initialTime: number) {
    this.current = initialTime
  }

  now = (): number => this.current

  setNow(ts: number): void {
    this.current = ts
  }

  bump(ms = 10): number {
    this.current += ms
    return this.current
  }

  setTimeout = (fn: () => void, ms: number): number => {
    const id = this.nextId++
    this.timers.set(id, { fireAt: this.current + Math.max(0, ms), fn })
    return id
  }

  clearTimeout = (handle: unknown): void => {
    this.timers.delete(handle as number)
  }

  async advance(ms: number): Promise<void> {
    const target = this.current + ms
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
        this.current = target
        await flushMicrotasks()
        return
      }
      const entry = this.timers.get(earliestId)!
      this.timers.delete(earliestId)
      this.current = entry.fireAt
      entry.fn()
      await flushMicrotasks()
    }
  }
}

interface ExecDoubleController {
  execFile: ExecFileFn
  calls: RecordedExecCall[]
  setClipboard(text: string): void
  deferNextPbcopy(): Promise<{ release: (error?: ExecFileError | null) => void; stdinText: string }>
  deferNextPbpaste(text: string): Promise<{ release: (overrideText?: string) => void }>
}

function createControllableExecDouble(initialClipboard = ''): ExecDoubleController {
  let clipboardText = initialClipboard
  const calls: RecordedExecCall[] = []

  let pendingDeferPbcopy:
    | ((handle: { release: (error?: ExecFileError | null) => void; stdinText: string }) => void)
    | null = null

  let pendingDeferPbpaste: {
    text: string
    onEntered: (handle: { release: (overrideText?: string) => void }) => void
  } | null = null

  const encoder = new TextEncoder()
  const decoder = new TextDecoder('utf-8', { fatal: true })

  const execFile: ExecFileFn = (file, args, options, callback): ExecFileChild => {
    const chunks: Uint8Array[] = []
    const record: RecordedExecCall = {
      file,
      args: [...args],
      options: { ...options, env: options.env ? { ...options.env } : undefined },
      stdinText: ''
    }
    calls.push(record)

    if (file === OSASCRIPT_PATH) {
      const scriptArg = args[2] ?? ''
      const out = scriptArg.endsWith(CLIP_READ_SCRIPT) ? '{"kind":"none"}' : '{"ok":true}'
      queueMicrotask(() => {
        callback(null, out, '')
      })
      return { stdin: null }
    }

    if (file === PBPASTE_PATH) {
      if (pendingDeferPbpaste) {
        const deferred = pendingDeferPbpaste
        pendingDeferPbpaste = null
        deferred.onEntered({
          release(overrideText?: string) {
            callback(null, overrideText ?? deferred.text, '')
          }
        })
        return { stdin: null }
      }
      const snapshot = clipboardText
      queueMicrotask(() => {
        callback(null, snapshot, '')
      })
      return { stdin: null }
    }

    if (file === PBCOPY_PATH) {
      return {
        stdin: {
          on() {
            // No-op in happy path
          },
          write(chunk) {
            chunks.push(encoder.encode(chunk))
          },
          end(chunk) {
            if (typeof chunk === 'string') {
              chunks.push(encoder.encode(chunk))
            }
            let total = 0
            for (const c of chunks) total += c.length
            const merged = new Uint8Array(total)
            let offset = 0
            for (const c of chunks) {
              merged.set(c, offset)
              offset += c.length
            }
            record.stdinText = decoder.decode(merged)

            if (pendingDeferPbcopy) {
              const notify = pendingDeferPbcopy
              pendingDeferPbcopy = null
              notify({
                stdinText: record.stdinText,
                release(error = null) {
                  if (!error) {
                    clipboardText = record.stdinText
                  }
                  callback(error, '', '')
                }
              })
              return
            }

            clipboardText = record.stdinText
            queueMicrotask(() => {
              callback(null, '', '')
            })
          }
        }
      }
    }

    // CLI open
    queueMicrotask(() => {
      callback(null, '{"ok":true}', '')
    })
    return { stdin: null }
  }

  return {
    execFile,
    calls,
    setClipboard(text: string) {
      clipboardText = text
    },
    deferNextPbcopy() {
      return new Promise((resolve) => {
        pendingDeferPbcopy = resolve
      })
    },
    deferNextPbpaste(text: string) {
      return new Promise((resolve) => {
        pendingDeferPbpaste = {
          text,
          onEntered: resolve
        }
      })
    }
  }
}

interface MountedPanelHandle {
  controller: PanelController
  bridge: StrictPanelBridge
  dispose(): Promise<void>
}

async function mountPanelOnHost(options: {
  host: MockHost
  locale: string
  getWorker?: () => TestWorker | null
  panelClock?: ControllableClock
  generateThumb?: GenerateThumbFn
}): Promise<MountedPanelHandle> {
  let bridgedStorage!: StorageApi
  const storageBridge = await mountWorker(
    {
      default: (orca) => {
        bridgedStorage = orca.storage
      }
    },
    { host: options.host, commands: [] }
  )

  const eventHandlers = new Map<string, Set<(payload: JsonValue) => void>>()
  const plugin: PluginBridgeApi = {
    request: (async (name: string, input?: JsonValue) => {
      const worker = options.getWorker?.()
      if (worker) {
        return await worker.request(name as 'copy', input as { text: string })
      }
      if (name === 'shown' || name === 'copy') {
        return { ok: true }
      }
      throw hostError('unknown_method', `Unknown request: ${name}`)
    }) as PluginBridgeApi['request'],
    on: ((event: string, handler: (payload: JsonValue) => void): Disposable => {
      let set = eventHandlers.get(event)
      if (!set) {
        set = new Set()
        eventHandlers.set(event, set)
      }
      set.add(handler)
      return {
        dispose() {
          set?.delete(handler)
        }
      }
    }) as PluginBridgeApi['on']
  }

  const bridge = createStrictPanelBridge({
    storage: bridgedStorage,
    plugin,
    now: options.panelClock ? options.panelClock.now : () => Date.now()
  })

  const controller = createPanelController({
    storage: bridge.storage,
    plugin: bridge.plugin,
    locale: options.locale,
    generateThumb: options.generateThumb,
    ...(options.panelClock
      ? {
          now: options.panelClock.now,
          setTimeout: options.panelClock.setTimeout,
          clearTimeout: options.panelClock.clearTimeout
        }
      : {})
  })

  await controller.ready
  await controller.settled()

  return {
    controller,
    bridge,
    async dispose() {
      controller.dispose()
      await flushMicrotasks()
      await storageBridge.deactivate()
    }
  }
}

async function mountSharedPair(options?: {
  storage?: Record<string, JsonValue>
  results?: Record<string, unknown>
  clipboard?: string
  locale?: string
  initialTime?: number
  panelInitialTime?: number
  mountPanelFirst?: boolean
  sharedClock?: boolean
  generateThumb?: GenerateThumbFn
}): Promise<{
  host: MockHost
  worker: TestWorker
  panel: PanelController
  bridge: StrictPanelBridge
  exec: ExecDoubleController
  clock: ControllableClock
  panelClock: ControllableClock
  cleanup: () => Promise<void>
}> {
  const locale = options?.locale ?? 'zh-CN'
  const t0 = options?.initialTime ?? Date.now()
  const clock = new ControllableClock(t0)
  const panelClock = options?.sharedClock
    ? clock
    : new ControllableClock(options?.panelInitialTime ?? t0)
  const exec = createControllableExecDouble(options?.clipboard ?? '')

  let workerRef: TestWorker | null = null
  const host = mockHost({
    capabilities: ['storage:own'],
    storage: {
      uiLocale: { v: 2, locale },
      ...(options?.storage ?? {})
    },
    ...(options?.results ? { results: options.results } : {})
  })

  const workerMod = createWorker({
    execFile: exec.execFile,
    getExecPath: () => DEFAULT_EXEC_PATH,
    getSystemLocale: () => locale,
    getEnv: () => ({}),
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  })

  const mountW = async () =>
    mountWorker(workerMod, {
      host,
      commands: [COMMAND_OPEN, COMMAND_PARK_CLIPBOARD, COMMAND_COPY_LATEST]
    })

  let worker: TestWorker
  let panelHandle: MountedPanelHandle
  if (options?.mountPanelFirst) {
    panelHandle = await mountPanelOnHost({
      host,
      locale,
      getWorker: () => workerRef,
      panelClock,
      generateThumb: options?.generateThumb
    })
    worker = await mountW()
    workerRef = worker
  } else {
    worker = await mountW()
    workerRef = worker
    panelHandle = await mountPanelOnHost({
      host,
      locale,
      getWorker: () => workerRef,
      panelClock,
      generateThumb: options?.generateThumb
    })
  }

  await flushMicrotasks()
  await panelHandle.controller.settled()

  return {
    host,
    worker,
    panel: panelHandle.controller,
    bridge: panelHandle.bridge,
    exec,
    clock,
    panelClock,
    async cleanup() {
      await panelHandle.dispose()
      await worker.deactivate()
    }
  }
}

describe('On Deck v0.3 cross-mounted dual-writer suite (D-01 ~ D-10)', () => {
  test('D-01: panel idle + parkClipboard merges once and deletes inbox; write-failure retry keeps key and merges both; in-flight change serializes without concurrent drafts writes', async () => {
    // Part 1: Normal idle panel + status bar parkClipboard -> drafts written once, inbox deleted, N consistent.
    const t0 = Date.now()
    const pair = await mountSharedPair({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '原有草稿', t0 - 10 * MIN)])
      },
      clipboard: '状态栏停放的第一条  \n',
      initialTime: t0
    })

    assertCleanWorker(pair.worker, 'D-01 init')
    assert.deepEqual(pair.host.refusals, [])
    assert.equal(countParked(pair.panel.getState().drafts), 1)
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '1 on deck')

    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await pair.panel.settled()

    assertCleanWorker(pair.worker, 'D-01 after park')
    assert.equal(draftsSetCalls(pair.host).length, 1, 'panel merges into drafts exactly once')
    assert.deepEqual(listInboxKeys(pair.host), [], 'inbox key deleted after merge')
    const stored1 = readStoredDrafts(pair.host)
    assert.equal(stored1.items.length, 2)
    assert.equal(stored1.items[0].text, '状态栏停放的第一条')
    assert.equal(stored1.items[1].id, 'd-0')
    assert.equal(countParked(pair.panel.getState().drafts), 2)
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '2 on deck')
    assert.equal(latestStatusBar(pair.host, 'park')?.text, '已停放')
    assert.equal(latestStatusBar(pair.host, 'park')?.tone, 'success')

    await pair.cleanup()

    // Part 2 (a): Merge drafts write fails once -> inbox key NOT deleted; second parkClipboard arrives -> next merge applies BOTH together!
    const tFail = Date.now()
    const execFail = createControllableExecDouble('失败重试第一条')
    const clockFail = new ControllableClock(tFail)

    const hostFail = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '已有草稿', tFail - 10 * MIN)]),
        uiLocale: { v: 2, locale: 'zh-CN' }
      }
    })

    const workerFailMod = createWorker({
      execFile: execFail.execFile,
      getExecPath: () => DEFAULT_EXEC_PATH,
      getSystemLocale: () => 'zh-CN',
      getEnv: () => ({}),
      now: clockFail.now,
      setTimeout: clockFail.setTimeout,
      clearTimeout: clockFail.clearTimeout
    })
    const workerFail = await mountWorker(workerFailMod, {
      host: hostFail,
      commands: [COMMAND_OPEN, COMMAND_PARK_CLIPBOARD, COMMAND_COPY_LATEST]
    })
    const panelFail = await mountPanelOnHost({
      host: hostFail,
      locale: 'zh-CN',
      getWorker: () => workerFail
    })
    await flushMicrotasks()

    let armFailOnNextKeys = true
    hostFail.respond('storage.keys', () => {
      const keys = Object.keys(hostFail.data().storage)
      if (armFailOnNextKeys && keys.some(isInboxKey)) {
        armFailOnNextKeys = false
        hostFail.respond('storage.set', (params: { key: string }) => {
          if (params.key === 'drafts') {
            throw hostError('unavailable', 'Transient drafts write failure')
          }
          return { ok: true }
        })
      }
      return { keys }
    })

    await workerFail.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await panelFail.controller.settled()

    assertCleanWorker(workerFail, 'D-01a after failed drafts write')
    assert.equal(listInboxKeys(hostFail).length, 1, 'inbox key MUST NOT be deleted when merge drafts write fails')
    assert.equal(hostFail.callsOf('storage.delete').length, 0, 'ZERO deletes on failed drafts write')
    assert.equal(readStoredDrafts(hostFail).items.length, 1, 'stored drafts still has only d-0')
    assert.equal(countParked(panelFail.controller.getState().drafts), 1)
    assert.equal(latestStatusBar(hostFail, 'count')?.text, '2 on deck')

    const persistedAfterFail = hostFail.data().storage as Record<string, JsonValue>
    await panelFail.dispose()
    await workerFail.deactivate()

    // Storage recovers: a second parkClipboard arrives while first inbox key is pending -> next merge applies BOTH in ONE write!
    clockFail.bump(50)
    execFail.setClipboard('失败重试第二条')
    const hostRecover = mockHost({
      capabilities: ['storage:own'],
      storage: { ...persistedAfterFail }
    })
    const workerRecoverMod = createWorker({
      execFile: execFail.execFile,
      getExecPath: () => DEFAULT_EXEC_PATH,
      getSystemLocale: () => 'zh-CN',
      getEnv: () => ({}),
      now: clockFail.now,
      setTimeout: clockFail.setTimeout,
      clearTimeout: clockFail.clearTimeout
    })
    const workerRecover = await mountWorker(workerRecoverMod, {
      host: hostRecover,
      commands: [COMMAND_OPEN, COMMAND_PARK_CLIPBOARD, COMMAND_COPY_LATEST]
    })
    await workerRecover.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(16)
    assert.equal(listInboxKeys(hostRecover).length, 2)

    const panelRecover = await mountPanelOnHost({
      host: hostRecover,
      locale: 'zh-CN',
      getWorker: () => workerRecover
    })
    await flushMicrotasks(24)
    await panelRecover.controller.settled()

    assertCleanWorker(workerRecover, 'D-01a after recovered merge')
    assert.equal(draftsSetCalls(hostRecover).length, 1, 'recovered merge applies BOTH inbox entries in one drafts write')
    assert.deepEqual(listInboxKeys(hostRecover), [], 'BOTH inbox keys deleted after recovery')
    assert.deepEqual(
      readStoredDrafts(hostRecover).items.map((i) => i.text),
      ['失败重试第二条', '失败重试第一条', '已有草稿']
    )
    assert.equal(countParked(panelRecover.controller.getState().drafts), 3)
    assert.equal(latestStatusBar(hostRecover, 'count')?.text, '3 on deck')

    await panelRecover.dispose()
    await workerRecover.deactivate()

    // Part 2 (b): Single-flight serialization when second inbox entry arrives while Pass 1 is in flight!
    const tSerial = Date.now()
    let suspendFirstMergeKeys = false
    let releaseFirstMergeKeys: (() => void) | null = null
    let panelKeysSeen = 0
    let hostSerial!: MockHost
    const execSerial = createControllableExecDouble('串行第一条')
    const clockSerial = new ControllableClock(tSerial)

    hostSerial = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '基础草稿', tSerial - 10 * MIN)]),
        uiLocale: { v: 2, locale: 'zh-CN' }
      }
    })

    const workerSerialMod = createWorker({
      execFile: execSerial.execFile,
      getExecPath: () => DEFAULT_EXEC_PATH,
      getSystemLocale: () => 'zh-CN',
      getEnv: () => ({}),
      now: clockSerial.now,
      setTimeout: clockSerial.setTimeout,
      clearTimeout: clockSerial.clearTimeout
    })

    // Mount panel first, then worker.
    let workerSerialRef: TestWorker | null = null
    const panelSerial = await mountPanelOnHost({
      host: hostSerial,
      locale: 'zh-CN',
      getWorker: () => workerSerialRef
    })
    const workerSerial = await mountWorker(workerSerialMod, {
      host: hostSerial,
      commands: [COMMAND_OPEN, COMMAND_PARK_CLIPBOARD, COMMAND_COPY_LATEST]
    })
    workerSerialRef = workerSerial
    await flushMicrotasks()

    let notifySuspended!: () => void
    const suspendedPromise = new Promise<void>((resolve) => {
      notifySuspended = resolve
    })
    hostSerial.respond('storage.keys', async () => {
      const snapshotKeys = Object.keys(hostSerial.data().storage)
      if (suspendFirstMergeKeys && snapshotKeys.some(isInboxKey)) {
        panelKeysSeen += 1
        // Call #1 is worker's refreshStatusBar(); Call #2 is panel's Pass 1 merge inside withDraftsLock.
        if (panelKeysSeen === 2) {
          notifySuspended()
          await new Promise<void>((resolve) => {
            releaseFirstMergeKeys = resolve
          })
        }
      }
      return { keys: snapshotKeys }
    })

    suspendFirstMergeKeys = true
    const cmd1 = workerSerial.command(COMMAND_PARK_CLIPBOARD)
    await suspendedPromise
    await sleep(10)
    assert.ok(releaseFirstMergeKeys, 'Pass 1 should be suspended in flight')
    assert.equal(draftsSetCalls(hostSerial).length, 0)

    // While Pass 1 is suspended, worker parks a SECOND draft!
    suspendFirstMergeKeys = false
    clockSerial.bump(50)
    execSerial.setClipboard('串行第二条')
    const cmd2 = workerSerial.command(COMMAND_PARK_CLIPBOARD)
    await sleep(15)

    assert.equal(draftsSetCalls(hostSerial).length, 0, 'Pass 2 must NOT write while Pass 1 holds single-flight lock')
    assert.equal(listInboxKeys(hostSerial).length, 2)

    const release = releaseFirstMergeKeys as (() => void) | null
    assert.ok(release)
    release()
    await cmd1
    await cmd2
    await sleep(25)
    await flushMicrotasks(24)
    await panelSerial.controller.settled()

    assertCleanWorker(workerSerial, 'D-01b serialized')
    assert.deepEqual(listInboxKeys(hostSerial), [])
    const serialWrites = draftsSetCalls(hostSerial)
    assert.equal(serialWrites.length, 2, 'Pass 1 and Pass 2 write drafts sequentially')
    assert.deepEqual(
      (serialWrites[0].value as unknown as DraftsData).items.map((i) => i.text),
      ['串行第一条', '基础草稿']
    )
    assert.deepEqual(
      (serialWrites[1].value as unknown as DraftsData).items.map((i) => i.text),
      ['串行第二条', '串行第一条', '基础草稿']
    )
    assert.equal(countParked(panelSerial.controller.getState().drafts), 3)
    assert.equal(latestStatusBar(hostSerial, 'count')?.text, '3 on deck')

    await panelSerial.dispose()
    await workerSerial.deactivate()
  })

  test('D-02: panel editing item #2 (unsaved before debounce) + parkClipboard saves BOTH and keeps edit open with timer cleared; copyLatest on edited item skips stale copied op', async () => {
    const t0 = Date.now()
    const pair = await mountSharedPair({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条旧草稿', t0 - 5 * MIN),
          makeDraft('d-2', '第二条原文', t0 - 10 * MIN)
        ])
      },
      clipboard: '编辑期间状态栏停放的新草稿',
      initialTime: t0
    })

    // Start editing item #2 (d-2) and type unsaved text BEFORE 900ms debounce fires.
    await pair.panel.startEdit('d-2')
    pair.panel.onEditChange('d-2', '第二条原文·未保存的编辑')
    assert.equal(pair.panel.getState().editSaveState, 'saving')
    assert.equal(draftsSetCalls(pair.host).length, 0)

    // Status bar parks a new draft while d-2 is dirty in memory.
    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await pair.panel.settled()

    assertCleanWorker(pair.worker, 'D-02 park during edit')
    assert.equal(pair.panel.getState().editingId, 'd-2', 'edit box must remain open')
    assert.equal(pair.panel.getState().editSaveState, 'saved')
    assert.deepEqual(listInboxKeys(pair.host), [])
    assert.equal(draftsSetCalls(pair.host).length, 1, 'merge saves dirty edit + parked item in one write')

    const afterPark = readStoredDrafts(pair.host)
    assert.deepEqual(
      afterPark.items.map((i) => i.text),
      ['编辑期间状态栏停放的新草稿', '第一条旧草稿', '第二条原文·未保存的编辑']
    )

    // Advancing past debounce MUST NOT trigger a second redundant drafts write.
    await pair.panelClock.advance(AUTO_SAVE_DEBOUNCE_MS + 120)
    await pair.panel.settled()
    assert.equal(draftsSetCalls(pair.host).length, 1)

    // Subcase B: Edit latest item (items[0]) without waiting for debounce, then status bar runs copyLatest.
    const latestId = afterPark.items[0].id
    await pair.panel.startEdit(latestId)
    pair.panel.onEditChange(latestId, '编辑期间状态栏停放的新草稿·刚改的字')
    assert.equal(pair.panel.getState().editSaveState, 'saving')

    pair.clock.bump(100)
    await pair.worker.command(COMMAND_COPY_LATEST)
    await flushMicrotasks(24)
    await pair.panel.settled()

    assertCleanWorker(pair.worker, 'D-02 copyLatest while editing latest')
    assert.equal(
      pair.exec.calls.filter((c) => c.file === PBCOPY_PATH)[0]?.stdinText,
      '编辑期间状态栏停放的新草稿'
    )
    assert.equal(pair.panel.getState().editingId, latestId)
    assert.equal(pair.panel.getState().editSaveState, 'saved')
    assert.deepEqual(listInboxKeys(pair.host), [])

    const afterStaleCopy = readStoredDrafts(pair.host)
    const editedItem = afterStaleCopy.items.find((i) => i.id === latestId)!
    assert.equal(editedItem.text, '编辑期间状态栏停放的新草稿·刚改的字')
    assert.equal(editedItem.copiedAt, undefined, 'edited item MUST NOT receive copiedAt from stale copied op')

    await pair.cleanup()
  })

  test('D-03: panel park and status bar parkClipboard triggered concurrently -> BOTH drafts survive ordered by parkedAt', async () => {
    // Subcase A: T_worker > T_panel
    const t0 = Date.now()
    const pairA = await mountSharedPair({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '初始旧草稿', t0 - 10 * MIN)])
      },
      clipboard: '状态栏并发停放A',
      initialTime: t0 + 500,
      panelInitialTime: t0
    })

    pairA.panel.onComposerChange('面板并发停放A')
    const deferredPaste = pairA.exec.deferNextPbpaste('状态栏并发停放A')
    const workerCmd = pairA.worker.command(COMMAND_PARK_CLIPBOARD)
    const pasteHandle = await deferredPaste

    await pairA.panel.park()
    await pairA.panel.settled()
    assert.equal(readStoredDrafts(pairA.host).items.length, 2)

    pasteHandle.release()
    await workerCmd
    await flushMicrotasks(24)
    await pairA.panel.settled()

    assertCleanWorker(pairA.worker, 'D-03 subcase A')
    assert.deepEqual(listInboxKeys(pairA.host), [])
    const storedA = readStoredDrafts(pairA.host)
    assert.equal(storedA.items.length, 3)
    assert.deepEqual(
      storedA.items.map((i) => i.text),
      ['状态栏并发停放A', '面板并发停放A', '初始旧草稿']
    )
    assert.ok(storedA.items[0].parkedAt > storedA.items[1].parkedAt)
    assert.ok(storedA.items[1].parkedAt > storedA.items[2].parkedAt)
    assert.equal(countParked(pairA.panel.getState().drafts), 3)
    assert.equal(latestStatusBar(pairA.host, 'count')?.text, '3 on deck')
    await pairA.cleanup()

    // Subcase B: T_worker < T_panel
    const t1 = Date.now()
    const pairB = await mountSharedPair({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '初始旧草稿', t1 - 10 * MIN)])
      },
      clipboard: '状态栏较早时间戳B',
      initialTime: t1 - 2000,
      panelInitialTime: t1
    })

    pairB.panel.onComposerChange('面板较晚时间戳B')
    const deferredPasteB = pairB.exec.deferNextPbpaste('状态栏较早时间戳B')
    const workerCmdB = pairB.worker.command(COMMAND_PARK_CLIPBOARD)
    const pasteHandleB = await deferredPasteB

    await pairB.panel.park()
    await pairB.panel.settled()

    pasteHandleB.release()
    await workerCmdB
    await flushMicrotasks(24)
    await pairB.panel.settled()

    assertCleanWorker(pairB.worker, 'D-03 subcase B')
    assert.deepEqual(listInboxKeys(pairB.host), [])
    const storedB = readStoredDrafts(pairB.host)
    assert.deepEqual(
      storedB.items.map((i) => i.text),
      ['面板较晚时间戳B', '状态栏较早时间戳B', '初始旧草稿']
    )
    assert.ok(storedB.items[0].parkedAt > storedB.items[1].parkedAt)
    assert.ok(storedB.items[1].parkedAt > storedB.items[2].parkedAt)
    assert.equal(countParked(pairB.panel.getState().drafts), 3)
    assert.equal(latestStatusBar(pairB.host, 'count')?.text, '3 on deck')
    await pairB.cleanup()
  })

  test('D-04: panel delete item #1 and status bar copyLatest on item #1 in BOTH orderings never resurrect deleted item', async () => {
    // Ordering 1: Delete BEFORE merge
    const t0 = Date.now()
    const pair1 = await mountSharedPair({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '最新一条待删又被复制', t0 - 2 * MIN),
          makeDraft('d-2', '第二条保留草稿', t0 - 10 * MIN)
        ])
      },
      initialTime: t0
    })

    const deferredCopy = pair1.exec.deferNextPbcopy()
    const copyCmd = pair1.worker.command(COMMAND_COPY_LATEST)
    const copyHandle = await deferredCopy
    assert.equal(copyHandle.stdinText, '最新一条待删又被复制')

    await pair1.panel.deleteItem('d-1')
    assert.deepEqual(
      readStoredDrafts(pair1.host).items.map((i) => i.id),
      ['d-2']
    )
    const draftsWritesBeforeCopiedMerge = draftsSetCalls(pair1.host).length

    copyHandle.release(null)
    await copyCmd
    await flushMicrotasks(24)
    await pair1.panel.settled()

    assertCleanWorker(pair1.worker, 'D-04 delete before merge')
    assert.deepEqual(listInboxKeys(pair1.host), [])
    assert.equal(draftsSetCalls(pair1.host).length, draftsWritesBeforeCopiedMerge)
    const stored1 = readStoredDrafts(pair1.host)
    assert.deepEqual(
      stored1.items.map((i) => i.id),
      ['d-2']
    )
    assert.equal(stored1.deleted.length, 1)
    assert.equal(stored1.deleted[0].id, 'd-1')
    assert.equal('copiedAt' in stored1.deleted[0], false)
    assert.equal(countParked(pair1.panel.getState().drafts), 1)
    assert.equal(latestStatusBar(pair1.host, 'count')?.text, '1 on deck')
    await pair1.cleanup()

    // Ordering 2: Merge BEFORE delete
    const t1 = Date.now()
    const pair2 = await mountSharedPair({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '先合并复制标记再删除', t1 - 2 * MIN),
          makeDraft('d-2', '第二条保留草稿', t1 - 10 * MIN)
        ])
      },
      initialTime: t1
    })

    await pair2.worker.command(COMMAND_COPY_LATEST)
    await flushMicrotasks(24)
    await pair2.panel.settled()

    assert.deepEqual(listInboxKeys(pair2.host), [])
    const midStored = readStoredDrafts(pair2.host)
    assert.equal(midStored.items[0].id, 'd-1')
    assert.equal(midStored.items[0].copiedAt, t1)

    await pair2.panel.deleteItem('d-1')
    await flushMicrotasks(24)
    await pair2.panel.settled()

    assertCleanWorker(pair2.worker, 'D-04 after delete')
    const stored2 = readStoredDrafts(pair2.host)
    assert.deepEqual(
      stored2.items.map((i) => i.id),
      ['d-2']
    )
    assert.deepEqual(
      stored2.deleted.map((i) => i.id),
      ['d-1']
    )
    assert.equal(countParked(pair2.panel.getState().drafts), 1)
    assert.equal(latestStatusBar(pair2.host, 'count')?.text, '1 on deck')
    await pair2.cleanup()
  })

  test('D-05 (blocker): panel delete -> status bar parkClipboard (merged) -> panel Undo restores deleted item at original position AND keeps status-bar-parked item without regenerating inbox keys', async () => {
    const t0 = Date.now()
    const pair = await mountSharedPair({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条', t0 - 5 * MIN),
          makeDraft('d-2', '第二条被删后撤销', t0 - 10 * MIN),
          makeDraft('d-3', '第三条', t0 - 15 * MIN)
        ])
      },
      clipboard: '删除后状态栏停放的阻断级测试草稿',
      initialTime: t0
    })

    await pair.panel.deleteItem('d-2')
    await flushMicrotasks(16)
    assert.equal(pair.panel.getState().canUndo, true)
    assert.deepEqual(
      readStoredDrafts(pair.host).items.map((i) => i.id),
      ['d-1', 'd-3']
    )
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '2 on deck')

    const inboxSetsBefore = (pair.host.callsOf('storage.set') as Array<{ key: string }>).filter(
      (c) => isInboxKey(c.key)
    ).length
    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await pair.panel.settled()

    assertCleanWorker(pair.worker, 'D-05 after status bar park')
    assert.deepEqual(listInboxKeys(pair.host), [])
    const inboxSetsAfterPark = (pair.host.callsOf('storage.set') as Array<{ key: string }>).filter(
      (c) => isInboxKey(c.key)
    ).length
    assert.equal(inboxSetsAfterPark, inboxSetsBefore + 1)
    assert.equal(pair.panel.getState().canUndo, true)
    const parkedWorkerId = readStoredDrafts(pair.host).items[0].id
    assert.equal(readStoredDrafts(pair.host).items[0].text, '删除后状态栏停放的阻断级测试草稿')
    assert.equal(countParked(pair.panel.getState().drafts), 3)
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '3 on deck')

    await pair.panel.undo()
    await flushMicrotasks(24)
    await pair.panel.settled()

    assertCleanWorker(pair.worker, 'D-05 after undo')
    const finalDrafts = readStoredDrafts(pair.host)
    assert.deepEqual(
      finalDrafts.items.map((i) => i.id),
      [parkedWorkerId, 'd-1', 'd-2', 'd-3']
    )
    assert.equal(finalDrafts.items[0].text, '删除后状态栏停放的阻断级测试草稿')
    assert.deepEqual(finalDrafts.deleted, [])
    assert.deepEqual(listInboxKeys(pair.host), [])
    const inboxSetsAfterUndo = (pair.host.callsOf('storage.set') as Array<{ key: string }>).filter(
      (c) => isInboxKey(c.key)
    ).length
    assert.equal(inboxSetsAfterUndo, inboxSetsAfterPark)
    assert.equal(countParked(pair.panel.getState().drafts), 4)
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '4 on deck')

    await pair.cleanup()
  })

  test('D-06: panel Clear copied -> status bar parkClipboard + copyLatest -> panel Undo restores cleared items with original copiedAt AND keeps new item with copiedAt; external drafts write drops undo snapshot', async () => {
    const t0 = Date.now()
    const copiedAt1 = t0 - 2 * MIN
    const copiedAt3 = t0 - 4 * MIN
    const pair = await mountSharedPair({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '已复制一', t0 - 10 * MIN, copiedAt1),
          makeDraft('d-2', '未复制二', t0 - 20 * MIN),
          makeDraft('d-3', '已复制三', t0 - 30 * MIN, copiedAt3)
        ])
      },
      clipboard: '清除后状态栏停放并复制的草稿',
      initialTime: t0
    })

    await pair.panel.clearCopied()
    await flushMicrotasks(16)
    assert.equal(pair.panel.getState().canUndo, true)
    assert.deepEqual(
      readStoredDrafts(pair.host).items.map((i) => i.id),
      ['d-2']
    )

    const parkAt = pair.clock.bump(100)
    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await pair.panel.settled()

    const copyAt = pair.clock.bump(200)
    await pair.worker.command(COMMAND_COPY_LATEST)
    await flushMicrotasks(24)
    await pair.panel.settled()

    assertCleanWorker(pair.worker, 'D-06 after park + copyLatest')
    assert.deepEqual(listInboxKeys(pair.host), [])
    assert.equal(pair.panel.getState().canUndo, true)
    const newWorkerId = readStoredDrafts(pair.host).items[0].id
    assert.equal(readStoredDrafts(pair.host).items[0].parkedAt, parkAt)
    assert.equal(readStoredDrafts(pair.host).items[0].copiedAt, copyAt)

    await pair.panel.undo()
    await flushMicrotasks(24)
    await pair.panel.settled()

    assertCleanWorker(pair.worker, 'D-06 after undo')
    const afterUndo = readStoredDrafts(pair.host)
    assert.deepEqual(
      afterUndo.items.map((i) => i.id),
      [newWorkerId, 'd-1', 'd-2', 'd-3']
    )
    assert.equal(afterUndo.items[0].copiedAt, copyAt)
    assert.equal(afterUndo.items[1].copiedAt, copiedAt1)
    assert.equal(afterUndo.items[2].copiedAt, undefined)
    assert.equal(afterUndo.items[3].copiedAt, copiedAt3)
    assert.deepEqual(afterUndo.deleted, [])
    assert.equal(countParked(pair.panel.getState().drafts), 4)
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '4 on deck')

    // External window drafts write drops undo snapshot
    await pair.panel.deleteItem('d-2')
    assert.equal(pair.panel.getState().canUndo, true)

    let remoteStorage!: StorageApi
    const remoteWindow = await mountWorker(
      {
        default: (orca) => {
          remoteStorage = orca.storage
        }
      },
      { host: pair.host, commands: [] }
    )
    await remoteStorage.set(
      'drafts',
      makeDraftsStorage([makeDraft('d-remote', '另一窗口覆盖写入', t0 + 1000)])
    )
    await flushMicrotasks(24)
    await pair.panel.settled()

    assert.equal(pair.panel.getState().canUndo, false)
    assert.deepEqual(
      readStoredDrafts(pair.host).items.map((i) => i.id),
      ['d-remote']
    )

    await remoteWindow.deactivate()
    await pair.cleanup()
  })

  test('D-07: panel top composer has unparked text + status bar parkClipboard -> compose untouched and new item appears at top of items', async () => {
    const t0 = Date.now()
    const pair = await mountSharedPair({
      storage: {
        compose: { v: 1, text: '顶部输入框里还没停放的草稿', updatedAt: t0 - MIN },
        drafts: makeDraftsStorage([makeDraft('d-1', '已停放旧草稿', t0 - 5 * MIN)])
      },
      clipboard: '状态栏停放来的新条目',
      initialTime: t0
    })

    pair.panel.onComposerChange('顶部输入框里还没停放的草稿·继续输入中')
    assert.equal(pair.panel.getState().composerText, '顶部输入框里还没停放的草稿·继续输入中')

    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await pair.panel.settled()

    assertCleanWorker(pair.worker, 'D-07 after parkClipboard')
    assert.deepEqual(listInboxKeys(pair.host), [])
    assert.equal(pair.panel.getState().composerText, '顶部输入框里还没停放的草稿·继续输入中')
    assert.deepEqual(pair.host.data().storage.compose, {
      v: 1,
      text: '顶部输入框里还没停放的草稿',
      updatedAt: t0 - MIN
    })

    const stored = readStoredDrafts(pair.host)
    assert.deepEqual(
      stored.items.map((i) => i.text),
      ['状态栏停放来的新条目', '已停放旧草稿']
    )
    assert.equal(countParked(pair.panel.getState().drafts), 2)
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '2 on deck')

    await pair.cleanup()
  })

  test('D-08: drafts read errors -> panel stays in loadError without merging, worker writes ZERO keys (停放失败/复制失败), existing inbox key and stored value untouched', async () => {
    const t0 = Date.now()
    const existingInboxKey = `inbox.${t0 - 1000}-w-keep`
    const existingInboxValue: JsonValue = {
      v: 1,
      op: 'park',
      id: 'w-keep',
      text: '读取出错时保留不动的记录',
      at: t0 - 1000
    }
    const existingDraftsValue = makeDraftsStorage([
      makeDraft('d-1', '原有草稿不可覆盖', t0 - 5 * MIN)
    ])

    const pair = await mountSharedPair({
      storage: {
        drafts: existingDraftsValue,
        [existingInboxKey]: existingInboxValue
      },
      results: {
        'storage.get': (params: { key: string }) => {
          if (params.key === 'drafts') {
            throw hostError('unavailable', 'Storage read error on drafts')
          }
          if (params.key === 'uiLocale') {
            return { value: { v: 2, locale: 'zh-CN' } }
          }
          if (params.key === existingInboxKey) {
            return { value: existingInboxValue }
          }
          return { value: null }
        }
      },
      clipboard: '不应该被写入的剪贴板内容',
      initialTime: t0
    })

    assertCleanWorker(pair.worker, 'D-08 worker init')
    assert.equal(pair.panel.getState().loadState, 'loadError')

    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(16)
    assert.equal(latestStatusBar(pair.host, 'park')?.text, '停放失败')
    assert.equal(latestStatusBar(pair.host, 'park')?.tone, 'danger')

    await pair.worker.command(COMMAND_COPY_LATEST)
    await flushMicrotasks(16)
    await pair.panel.settled()
    assert.equal(latestStatusBar(pair.host, 'copy')?.text, '复制失败')
    assert.equal(latestStatusBar(pair.host, 'copy')?.tone, 'danger')

    assert.deepEqual(pair.host.callsOf('storage.set'), [])
    assert.deepEqual(pair.host.callsOf('storage.delete'), [])
    assert.deepEqual(pair.exec.calls, [])
    assert.deepEqual(pair.host.data().storage[existingInboxKey], existingInboxValue)
    assert.deepEqual(pair.host.data().storage.drafts, existingDraftsValue)

    await pair.cleanup()
  })

  test('D-09: corrupt drafts ({v:9}) + 1 valid inbox + 1 malformed inbox -> worker parkClipboard writes nothing; then panel mounts -> backs up {v:9} verbatim first, resets, merges valid inbox, leaves malformed inbox untouched', async () => {
    const t0 = Date.now()
    const validKey = `inbox.${t0 - 500}-w-valid`
    const badKey = `inbox.${t0 - 400}-w-bad`
    const validOp: JsonValue = {
      v: 1,
      op: 'park',
      id: 'w-valid',
      text: '损坏恢复后合并进来的合法条目',
      at: t0 - 500
    }
    const badOp: JsonValue = { v: 99, op: 'bogus', broken: true }

    const clock = new ControllableClock(t0)
    const exec = createControllableExecDouble('尝试在坏值上停放的文本')
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: { v: 9 } as unknown as JsonValue,
        uiLocale: { v: 2, locale: 'zh-CN' },
        [validKey]: validOp,
        [badKey]: badOp
      }
    })

    const workerMod = createWorker({
      execFile: exec.execFile,
      getExecPath: () => DEFAULT_EXEC_PATH,
      getSystemLocale: () => 'zh-CN',
      getEnv: () => ({}),
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout
    })

    // 1. Mount ONLY worker first
    const worker = await mountWorker(workerMod, {
      host,
      commands: [COMMAND_OPEN, COMMAND_PARK_CLIPBOARD, COMMAND_COPY_LATEST]
    })
    await flushMicrotasks(16)

    await worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(16)
    assertCleanWorker(worker, 'D-09 worker before panel')
    assert.equal(latestStatusBar(host, 'park')?.text, '停放失败')
    assert.equal(latestStatusBar(host, 'park')?.tone, 'danger')
    assert.deepEqual(host.callsOf('storage.set'), [])
    assert.deepEqual(host.callsOf('storage.delete'), [])
    assert.deepEqual(host.data().storage.drafts, { v: 9 })

    // 2. Mount panel controller on the SAME shared host
    const panelHandle = await mountPanelOnHost({
      host,
      locale: 'zh-CN',
      getWorker: () => worker
    })
    await flushMicrotasks(24)
    await panelHandle.controller.settled()

    assertCleanWorker(worker, 'D-09 worker after panel merge')
    assert.equal(panelHandle.controller.getState().loadState, 'ready')

    const sets = nonLocaleSetCalls(host)
    assert.equal(sets.length, 3, 'backup -> reset -> merge')
    assert.match(sets[0].key, /^drafts\.backup\.\d+/)
    assert.deepEqual(sets[0].value, { v: 9 })
    assert.equal(sets[1].key, 'drafts')
    assert.deepEqual(sets[1].value, { v: 1, items: [], deleted: [] })
    assert.equal(sets[2].key, 'drafts')

    assert.equal(host.data().storage[validKey], undefined)
    assert.deepEqual(host.data().storage[badKey], badOp)

    const finalDrafts = readStoredDrafts(host)
    assert.deepEqual(
      finalDrafts.items.map((i) => i.id),
      ['w-valid']
    )
    assert.equal(finalDrafts.items[0].text, '损坏恢复后合并进来的合法条目')
    assert.equal(countParked(panelHandle.controller.getState().drafts), 1)
    assert.equal(latestStatusBar(host, 'count')?.text, '1 on deck')

    await panelHandle.dispose()
    await worker.deactivate()
  })

  test('D-10: two panel controllers mounted on the same shared host + status bar parkClipboard -> idempotent merge leaves exactly ONE copy and subsequent panel actions preserve it', async () => {
    const t0 = Date.now()
    const clock = new ControllableClock(t0)
    const exec = createControllableExecDouble('双窗口并发合并的剪贴板草稿')
    let workerRef: TestWorker | null = null

    let suspendPanelAMerge = false
    let d10InboxKeysCalls = 0
    let releasePanelAMerge: (() => void) | null = null
    let notifyPanelASuspended!: () => void
    const panelASuspended = new Promise<void>((resolve) => {
      notifyPanelASuspended = resolve
    })
    let host!: MockHost

    host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '初始共享草稿', t0 - 10 * MIN)]),
        uiLocale: { v: 2, locale: 'zh-CN' }
      },
      results: {
        'storage.keys': async () => {
          const snapshotKeys = Object.keys(host.data().storage)
          if (suspendPanelAMerge && snapshotKeys.some(isInboxKey)) {
            d10InboxKeysCalls += 1
            // Call #1 is worker's refreshStatusBar(); Call #2 is Panel A's merge pass.
            if (d10InboxKeysCalls === 2) {
              suspendPanelAMerge = false
              notifyPanelASuspended()
              await new Promise<void>((resolve) => {
                releasePanelAMerge = resolve
              })
            }
          }
          return { keys: snapshotKeys }
        }
      }
    })

    const panelA = await mountPanelOnHost({
      host,
      locale: 'zh-CN',
      getWorker: () => workerRef
    })

    const workerMod = createWorker({
      execFile: exec.execFile,
      getExecPath: () => DEFAULT_EXEC_PATH,
      getSystemLocale: () => 'zh-CN',
      getEnv: () => ({}),
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout
    })
    const worker = await mountWorker(workerMod, {
      host,
      commands: [COMMAND_OPEN, COMMAND_PARK_CLIPBOARD, COMMAND_COPY_LATEST]
    })
    workerRef = worker

    let peerBStorage!: StorageApi
    const windowBPeer = await mountWorker(
      {
        default: (orca) => {
          peerBStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    await flushMicrotasks(16)
    await panelA.controller.settled()
    assert.equal(countParked(panelA.controller.getState().drafts), 1)

    // Part A: True concurrent merge race on one shared host
    suspendPanelAMerge = true
    const parkCmd = worker.command(COMMAND_PARK_CLIPBOARD)
    await panelASuspended
    await sleep(10)

    const pendingKeys = listInboxKeys(host)
    assert.equal(pendingKeys.length, 1)
    const inboxRaw = await peerBStorage.get(pendingKeys[0])
    assert.ok(inboxRaw)
    const windowBMerged = applyInbox(readStoredDrafts(host), [
      {
        key: pendingKeys[0],
        op: inboxRaw as unknown as { v: 1; op: 'park'; id: string; text: string; at: number }
      }
    ])
    await peerBStorage.set('drafts', windowBMerged as unknown as JsonValue)

    const releaseA = releasePanelAMerge as (() => void) | null
    assert.ok(releaseA)
    releaseA()
    await parkCmd
    await flushMicrotasks(32)
    await panelA.controller.settled()

    assertCleanWorker(worker, 'D-10 worker after concurrent merge')
    assert.deepEqual(listInboxKeys(host), [])
    const afterConcurrent = readStoredDrafts(host)
    assert.equal(afterConcurrent.items.length, 2, 'idempotent merge MUST leave exactly ONE copy')
    assert.deepEqual(
      afterConcurrent.items.map((i) => i.text),
      ['双窗口并发合并的剪贴板草稿', '初始共享草稿']
    )
    assert.equal(countParked(panelA.controller.getState().drafts), 2)
    assert.equal(latestStatusBar(host, 'count')?.text, '2 on deck')

    panelA.controller.onComposerChange('窗口A后续停放的草稿')
    await panelA.controller.park()
    await flushMicrotasks(24)
    await panelA.controller.settled()
    assert.deepEqual(
      readStoredDrafts(host).items.map((i) => i.text),
      ['窗口A后续停放的草稿', '双窗口并发合并的剪贴板草稿', '初始共享草稿']
    )
    assert.equal(countParked(panelA.controller.getState().drafts), 3)
    assert.equal(latestStatusBar(host, 'count')?.text, '3 on deck')

    await windowBPeer.deactivate()

    // Part B: Two real PanelController instances mounted concurrently on the same shared host
    const panelB = await mountPanelOnHost({
      host,
      locale: 'zh-CN',
      getWorker: () => workerRef
    })
    await flushMicrotasks(24)
    await panelB.controller.settled()
    assert.equal(countParked(panelB.controller.getState().drafts), 3)

    clock.bump(100)
    exec.setClipboard('双实例同时挂载时的状态栏停放')
    await worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(32)
    await panelA.controller.settled()
    await panelB.controller.settled()

    assertCleanWorker(worker, 'D-10 worker after dual-mount park')
    assert.deepEqual(listInboxKeys(host), [])
    const afterDualMount = readStoredDrafts(host)
    assert.equal(afterDualMount.items.length, 4)
    assert.deepEqual(
      afterDualMount.items.map((i) => i.text),
      [
        '双实例同时挂载时的状态栏停放',
        '窗口A后续停放的草稿',
        '双窗口并发合并的剪贴板草稿',
        '初始共享草稿'
      ]
    )
    assert.equal(countParked(panelB.controller.getState().drafts), 4)
    assert.equal(latestStatusBar(host, 'count')?.text, '4 on deck')

    await panelB.controller.deleteItem('d-0')
    await flushMicrotasks(24)
    await panelA.controller.settled()
    await panelB.controller.settled()
    assert.deepEqual(
      readStoredDrafts(host).items.map((i) => i.text),
      ['双实例同时挂载时的状态栏停放', '窗口A后续停放的草稿', '双窗口并发合并的剪贴板草稿']
    )
    assert.deepEqual(
      readStoredDrafts(host).deleted.map((i) => i.id),
      ['d-0']
    )
    assert.equal(countParked(panelB.controller.getState().drafts), 3)
    assert.equal(latestStatusBar(host, 'count')?.text, '3 on deck')

    await panelB.dispose()
    await panelA.dispose()
    await worker.deactivate()
  })

  test('X2-E2E: 200 KiB & 10 MiB upload + readback + 44 KiB thumb + concurrent autosave through strict bridge to real worker & disk store', async () => {
    function makePngBytes(size: number, seed: number): Uint8Array {
      const buf = new Uint8Array(Math.max(32, size))
      buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
      // Write IHDR width/height at offsets 16..23
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
      view.setUint32(16, 1920, false)
      view.setUint32(20, 1080, false)
      for (let i = 24; i < buf.byteLength; i += 1) {
        buf[i] = (seed + i) & 0xff
      }
      return buf
    }

    const thumb44k = new Uint8Array(MAX_THUMB_BYTES)
    thumb44k.set([0xff, 0xd8, 0xff, 0xe0], 0)
    thumb44k.fill(0x6b, 4)

    const pair = await mountSharedPair({
      locale: 'en',
      initialTime: 1_760_000_000_000,
      sharedClock: true,
      generateThumb: async () => bytesToBase64(thumb44k)
    })

    // 1) 200 KiB PNG upload -> real worker imageStore -> thumbWrite (44 KiB) -> park -> readback via second cold panel
    const png200k = makePngBytes(200 * 1024, 0x19)
    const sha200k = computeSha256(png200k)
    await pair.panel.addImagesToComposer([
      { bytes: png200k, mime: 'image/png', w: 1920, h: 1080 }
    ])
    await pair.panel.settled()

    assert.equal(pair.panel.getState().composerImages.length, 1)
    const img200k = pair.panel.getState().composerImages[0]
    assert.equal(img200k.sha256, sha200k)
    assert.equal(img200k.bytes, png200k.byteLength)

    await pair.panel.park()
    await pair.panel.settled()
    assert.equal(pair.panel.getState().drafts.items.length, 1)

    // Advance past first 10s window before 10 MiB upload
    await pair.clock.advance(UPLOAD_RATE_LIMIT_WINDOW_MS + 100)

    // 2) Full 10 MiB PNG (~228 chunks of 45 KiB) across sliding windows + concurrent autosave!
    const png10m = makePngBytes(MAX_IMAGE_BYTES, 0x42)
    const sha10m = computeSha256(png10m)
    assert.equal(Math.ceil(MAX_IMAGE_BYTES / IMAGE_WRITE_CHUNK_BYTES), 228)

    let upload10mDone = false
    const upload10mPromise = pair.panel
      .addImagesToComposer([{ bytes: png10m, mime: 'image/png', w: 3840, h: 2160 }])
      .finally(() => {
        upload10mDone = true
      })
    await flushMicrotasks(800)

    // Trigger autosave while 10 MiB upload is in-flight!
    assert.equal(pair.panel.getState().composerUploadingCount, 1)
    assert.equal(upload10mDone, false)
    pair.panel.onComposerChange('Autosaved during 10 MiB real-worker upload')
    await pair.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 50)
    assert.equal(pair.panel.getState().composerSaveState, 'saved')
    assert.equal(pair.bridge.stats.rateLimitHits, 0)

    // Advance shared virtual clock so both throttle windows & worker 60s expiry timer tick together
    for (let step = 0; step < 10 && !upload10mDone; step += 1) {
      await flushMicrotasks(800)
      if (upload10mDone) break
      await pair.clock.advance(UPLOAD_RATE_LIMIT_WINDOW_MS + 50)
      await flushMicrotasks(800)
      if (!upload10mDone) {
        // Allow real disk I/O on the final chunk to complete
        await sleep(5)
      }
    }
    await upload10mPromise
    await pair.panel.settled()

    assert.equal(pair.panel.getState().composerImages.length, 1)
    const img10m = pair.panel.getState().composerImages[0]
    assert.equal(img10m.sha256, sha10m)
    assert.equal(img10m.bytes, MAX_IMAGE_BYTES)

    // 3) Read back BOTH 200 KiB & 10 MiB images on a fresh panel (cold cache) through strict bridge
    const coldClock = new ControllableClock(pair.clock.now() + UPLOAD_RATE_LIMIT_WINDOW_MS + 100)
    const coldPanel = await mountPanelOnHost({
      host: pair.host,
      locale: 'en',
      getWorker: () => pair.worker,
      panelClock: coldClock
    })

    const read200k = await coldPanel.controller.loadFullImage(img200k.id)
    assert.ok(read200k)
    assert.equal(computeSha256(read200k.bytes), sha200k)

    const read10m = await coldPanel.controller.loadFullImage(img10m.id)
    assert.ok(read10m)
    assert.equal(read10m.bytes.byteLength, MAX_IMAGE_BYTES)
    assert.equal(computeSha256(read10m.bytes), sha10m)

    // Verify 44 KiB thumb reads back from real disk store cleanly
    await coldPanel.controller.loadThumb(img10m.id)
    await coldPanel.controller.settled()
    assert.equal(coldPanel.controller.getState().imageAssets[img10m.id]?.status, 'ready')

    // Assert strict Orca 1.4.301 caps across BOTH panels:
    assert.ok(pair.bridge.stats.maxMessageBytes <= ORCA_PANEL_MESSAGE_MAX_BYTES)
    assert.ok(pair.bridge.stats.maxResultBytes <= ORCA_PANEL_RESULT_MAX_BYTES)
    assert.equal(pair.bridge.stats.tooLargeHits, 0)
    assert.equal(pair.bridge.stats.tooLargeResultHits, 0)
    assert.equal(pair.bridge.stats.rateLimitHits, 0)

    assert.ok(coldPanel.bridge.stats.maxMessageBytes <= ORCA_PANEL_MESSAGE_MAX_BYTES)
    assert.ok(coldPanel.bridge.stats.maxResultBytes <= ORCA_PANEL_RESULT_MAX_BYTES)
    assert.equal(coldPanel.bridge.stats.tooLargeHits, 0)
    assert.equal(coldPanel.bridge.stats.tooLargeResultHits, 0)
    assert.equal(coldPanel.bridge.stats.rateLimitHits, 0)

    assertCleanWorker(pair.worker, 'X2-E2E real worker + strict bridge')

    await coldPanel.dispose()
    await pair.cleanup()
  })

  test('Y-01 & Y-04: worker ignores legacy v1 zh-CN immediately, then live-updates when panel mounts with hello zh-CN and switches to hello en', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        uiLocale: { v: 1, locale: 'zh-CN' }
      }
    })
    const clock = new ControllableClock(1_700_000_000_000)
    const execDouble = createControllableExecDouble()
    const worker = await mountWorker(
      createWorker({
        execFile: execDouble.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    // Before panel ever opens, legacy v1 zh-CN is ignored -> worker renders English, ZERO writes
    assert.equal(latestStatusBar(host, 'park')?.text, 'Park clipboard')
    assert.equal(latestStatusBar(host, 'copy')?.text, 'Copy latest')
    assert.deepEqual(host.callsOf('storage.set'), [])

    // 1) Panel mounts with hello locale 'zh-CN' -> writes { v: 2, locale: 'zh-CN' } -> worker updates live to Chinese
    const zhPanel = await mountPanelOnHost({
      host,
      locale: 'zh-CN',
      panelClock: clock
    })
    assert.deepEqual(host.data().storage.uiLocale, { v: 2, locale: 'zh-CN' })
    await flushMicrotasks()
    assert.equal(latestStatusBar(host, 'park')?.text, '停放剪贴板')
    assert.equal(latestStatusBar(host, 'copy')?.text, '复制最新')
    assert.equal(
      (host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      1
    )
    await zhPanel.dispose()

    // 2) Remount panel with unchanged hello locale 'zh-CN' -> skips redundant write
    const zhPanel2 = await mountPanelOnHost({
      host,
      locale: 'zh-CN',
      panelClock: clock
    })
    assert.equal(
      (host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      1
    )
    await zhPanel2.dispose()

    // 3) Orca UI language switches to 'en' -> panel writes { v: 2, locale: 'en' } -> worker updates live to English
    const enPanel = await mountPanelOnHost({
      host,
      locale: 'en',
      panelClock: clock
    })
    assert.deepEqual(host.data().storage.uiLocale, { v: 2, locale: 'en' })
    await flushMicrotasks()
    assert.equal(latestStatusBar(host, 'park')?.text, 'Park clipboard')
    assert.equal(latestStatusBar(host, 'copy')?.text, 'Copy latest')
    assert.equal(
      (host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      2
    )

    assertCleanWorker(worker, 'Y-01 & Y-04 dual-writer')
    await enPanel.dispose()
    await worker.deactivate()
  })
})
