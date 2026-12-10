import type { JsonValue } from 'orca'
import {
  assert,
  describe,
  hostError,
  mockHost,
  mount,
  mountWorker,
  test,
  type MockHost,
  type TestPanel,
  type TestWorker
} from 'orca/testing'
import * as panel from './panel'
import { AUTO_SAVE_DEBOUNCE_MS } from './panel'
import {
  COMMAND_COPY_LATEST,
  COMMAND_OPEN,
  COMMAND_PARK_CLIPBOARD,
  PBCOPY_PATH,
  PBPASTE_PATH,
  createWorker,
  type ExecFileChild,
  type ExecFileError,
  type ExecFileFn,
  type ExecFileOptions
} from './worker'
import { getMessages } from './i18n'
import { applyInbox, isInboxKey, type DraftsData } from './model'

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

function latestStatusBar(host: MockHost, id: 'park' | 'copy' | 'count'): StatusBarUpdate | undefined {
  const updates = host.callsOf('statusBar.update') as StatusBarUpdate[]
  for (let i = updates.length - 1; i >= 0; i -= 1) {
    if (updates[i].id === id) {
      return updates[i]
    }
  }
  return undefined
}

function assertCleanPanel(view: TestPanel, label: string): void {
  assert.deepEqual(view.errors, [], `expected no panel errors (${label})`)
  assert.deepEqual(view.warnings, [], `expected no panel warnings (${label})`)
  assert.deepEqual(view.refusals, [], `expected no panel refusals (${label})`)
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

  let pendingDeferPbcopy: ((handle: {
    release: (error?: ExecFileError | null) => void
    stdinText: string
  }) => void) | null = null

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

async function mountSharedPair(options?: {
  storage?: Record<string, JsonValue>
  results?: Record<string, unknown>
  clipboard?: string
  locale?: string
  initialTime?: number
  mountPanelFirst?: boolean
}): Promise<{
  host: MockHost
  worker: TestWorker
  view: TestPanel
  exec: ExecDoubleController
  clock: ControllableClock
  cleanup: () => Promise<void>
}> {
  const locale = options?.locale ?? 'zh-CN'
  const clock = new ControllableClock(options?.initialTime ?? Date.now())
  const exec = createControllableExecDouble(options?.clipboard ?? '')

  let workerRef: TestWorker | null = null
  const host = mockHost({
    capabilities: ['storage:own'],
    storage: {
      uiLocale: { v: 1, locale },
      ...(options?.storage ?? {})
    },
    ...(options?.results ? { results: options.results } : {}),
    requests: {
      shown: { ok: true },
      copy: async (input: { text: string }) => {
        if (workerRef) {
          return workerRef.request('copy', input)
        }
        return { ok: true }
      }
    }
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
  let view: TestPanel
  if (options?.mountPanelFirst) {
    view = await mount(panel, { host, locale })
    worker = await mountW()
    workerRef = worker
  } else {
    worker = await mountW()
    workerRef = worker
    view = await mount(panel, { host, locale })
  }

  await flushMicrotasks()
  await view.settled()

  return {
    host,
    worker,
    view,
    exec,
    clock,
    async cleanup() {
      await view.unmount()
      await worker.deactivate()
    }
  }
}

describe('On Deck v0.2 cross-mounted dual-writer suite (D-01 ~ D-10)', () => {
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

    assertCleanPanel(pair.view, 'D-01 init')
    assertCleanWorker(pair.worker, 'D-01 init')
    assert.equal(pair.view.find({ testId: 'parked-count' })?.text, '1')
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '1 on deck')

    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await pair.view.settled()

    assertCleanPanel(pair.view, 'D-01 after park')
    assertCleanWorker(pair.worker, 'D-01 after park')
    assert.equal(draftsSetCalls(pair.host).length, 1, 'panel merges into drafts exactly once')
    assert.deepEqual(listInboxKeys(pair.host), [], 'inbox key deleted after merge')
    const stored1 = readStoredDrafts(pair.host)
    assert.equal(stored1.items.length, 2)
    assert.equal(stored1.items[0].text, '状态栏停放的第一条')
    assert.equal(stored1.items[1].id, 'd-0')
    assert.equal(pair.view.find({ testId: 'parked-count' })?.text, '2')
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
        uiLocale: { v: 1, locale: 'zh-CN' }
      },
      requests: { shown: { ok: true } }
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
    const viewFail = await mount(panel, { host: hostFail, locale: 'zh-CN' })
    await flushMicrotasks()
    await viewFail.settled()

    // Let worker's inbox.* write succeed via built-in storage.set, then fail panel's merge drafts write!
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
    await viewFail.settled()

    assertCleanPanel(viewFail, 'D-01a after failed drafts write')
    assertCleanWorker(workerFail, 'D-01a after failed drafts write')
    const inboxAfterFail = listInboxKeys(hostFail)
    assert.equal(inboxAfterFail.length, 1, 'inbox key MUST NOT be deleted when merge drafts write fails')
    assert.equal(hostFail.callsOf('storage.delete').length, 0, 'ZERO deletes on failed drafts write')
    assert.equal(readStoredDrafts(hostFail).items.length, 1, 'stored drafts still has only d-0')
    assert.equal(viewFail.find({ testId: 'parked-count' })?.text, '1')
    // Worker still sees 2 on deck via applyInbox(drafts, inbox)!
    assert.equal(latestStatusBar(hostFail, 'count')?.text, '2 on deck')

    const persistedAfterFail = hostFail.data().storage as Record<string, JsonValue>
    await viewFail.unmount()
    await workerFail.deactivate()

    // Storage recovers: a second parkClipboard arrives while the first inbox key is still pending,
    // and the next panel merge applies BOTH inbox entries together in ONE drafts write!
    clockFail.bump(50)
    execFail.setClipboard('失败重试第二条')
    const hostRecover = mockHost({
      capabilities: ['storage:own'],
      storage: { ...persistedAfterFail },
      requests: { shown: { ok: true } }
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
    assert.equal(listInboxKeys(hostRecover).length, 2, 'both failed + new inbox keys pending before next merge')

    const viewRecover = await mount(panel, { host: hostRecover, locale: 'zh-CN' })
    await flushMicrotasks(24)
    await viewRecover.settled()

    assertCleanPanel(viewRecover, 'D-01a after recovered merge')
    assertCleanWorker(workerRecover, 'D-01a after recovered merge')
    assert.equal(
      draftsSetCalls(hostRecover).length,
      1,
      'recovered merge applies BOTH inbox entries in one drafts write'
    )
    assert.deepEqual(listInboxKeys(hostRecover), [], 'BOTH inbox keys deleted after recovery')
    const storedAfterRecover = readStoredDrafts(hostRecover)
    assert.deepEqual(
      storedAfterRecover.items.map((i) => i.text),
      ['失败重试第二条', '失败重试第一条', '已有草稿']
    )
    assert.equal(viewRecover.find({ testId: 'parked-count' })?.text, '3')
    assert.equal(latestStatusBar(hostRecover, 'count')?.text, '3 on deck')

    await viewRecover.unmount()
    await workerRecover.deactivate()

    // Part 2 (b): New inbox entry arrives from worker while Pass 1 merge is in-flight -> single-flight serialization runs Pass 2 without concurrent drafts writes!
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
        uiLocale: { v: 1, locale: 'zh-CN' }
      },
      requests: { shown: { ok: true } },
      results: {
        'storage.keys': async () => {
          const snapshotKeys = Object.keys(hostSerial.data().storage)
          if (suspendFirstMergeKeys && snapshotKeys.some(isInboxKey)) {
            panelKeysSeen += 1
            if (panelKeysSeen === 1) {
              // Suspend Pass 1 after worker wrote entry 1 (while panel is reading keys).
              await new Promise<void>((resolve) => {
                releaseFirstMergeKeys = resolve
              })
            }
          }
          return { keys: snapshotKeys }
        }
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
    // Mount PANEL first so panel's storage.onDidChange listener runs before worker's refreshStatusBar;
    // that way the first inbox-bearing storage.keys() call is guaranteed to be panel's Pass 1 merge.
    const viewSerial = await mount(panel, { host: hostSerial, locale: 'zh-CN' })
    const workerSerial = await mountWorker(workerSerialMod, {
      host: hostSerial,
      commands: [COMMAND_OPEN, COMMAND_PARK_CLIPBOARD, COMMAND_COPY_LATEST]
    })
    await flushMicrotasks()
    await viewSerial.settled()

    // Arm suspension on panel's Pass 1 merge:
    // Worker's onDidChange calls storage.keys() synchronously (call #1), while panel queues on
    // withDraftsLock (1 microtask later, call #2). Suspending call #2 suspends panel's Pass 1!
    let notifySuspended!: () => void
    const suspendedPromise = new Promise<void>((resolve) => {
      notifySuspended = resolve
    })
    hostSerial.respond('storage.keys', async () => {
      const snapshotKeys = Object.keys(hostSerial.data().storage)
      if (suspendFirstMergeKeys && snapshotKeys.some(isInboxKey)) {
        panelKeysSeen += 1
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
    assert.equal(
      draftsSetCalls(hostSerial).length,
      0,
      'no drafts write should have occurred while Pass 1 is suspended'
    )

    // While Pass 1 is suspended, worker parks a SECOND draft!
    suspendFirstMergeKeys = false
    clockSerial.bump(50)
    execSerial.setClipboard('串行第二条')
    const cmd2 = workerSerial.command(COMMAND_PARK_CLIPBOARD)
    await sleep(15)

    // Still ZERO drafts writes because Pass 1 holds the single-flight lock (mergeInboxPending = true)!
    assert.equal(
      draftsSetCalls(hostSerial).length,
      0,
      'Pass 2 must NOT run concurrently or write drafts while Pass 1 is in flight'
    )
    assert.equal(listInboxKeys(hostSerial).length, 2, 'both inbox keys present before Pass 1 resumes')

    // Release Pass 1 -> Pass 1 merges entry 1, then queued Pass 2 merges entry 2 sequentially!
    const release = releaseFirstMergeKeys as (() => void) | null
    assert.ok(release)
    release()
    await cmd1
    await cmd2
    await sleep(25)
    await flushMicrotasks(24)
    await viewSerial.settled()

    assertCleanPanel(viewSerial, 'D-01b serialized')
    assertCleanWorker(workerSerial, 'D-01b serialized')
    assert.deepEqual(listInboxKeys(hostSerial), [], 'both inbox keys merged and deleted')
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
    assert.equal(viewSerial.find({ testId: 'parked-count' })?.text, '3')
    assert.equal(latestStatusBar(hostSerial, 'count')?.text, '3 on deck')

    await viewSerial.unmount()
    await workerSerial.deactivate()
  })

  test('D-02: panel editing item #2 (unsaved before debounce) + parkClipboard saves BOTH and keeps edit box open with timer cleared; copyLatest on edited item skips stale copied op', async () => {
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
    const msg = getMessages('zh-CN')

    // Start editing item #2 (d-2) and type unsaved text BEFORE 900ms debounce fires.
    await pair.view.press({ testId: 'draft-body-d-2' })
    await pair.view.type({ testId: 'edit-textarea-d-2' }, '·未保存的编辑')
    assert.equal(pair.view.find({ testId: 'edit-status-d-2' })?.text, msg.saving)
    assert.equal(draftsSetCalls(pair.host).length, 0, 'debounce has not fired yet')

    // Status bar parks a new draft while d-2 is dirty in memory.
    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await pair.view.settled()

    assertCleanPanel(pair.view, 'D-02 park during edit')
    assertCleanWorker(pair.worker, 'D-02 park during edit')

    // Edit box MUST stay open, contain edited text, be marked saved, and BOTH edit + parked item are persisted in ONE write!
    assert.ok(pair.view.find({ testId: 'edit-textarea-d-2' }), 'edit box must remain open')
    assert.equal(pair.view.valueOf({ testId: 'edit-textarea-d-2' }), '第二条原文·未保存的编辑')
    assert.equal(pair.view.find({ testId: 'edit-status-d-2' })?.text, msg.saved)
    assert.deepEqual(listInboxKeys(pair.host), [])
    assert.equal(draftsSetCalls(pair.host).length, 1, 'merge saves dirty edit + parked item in one write')

    const afterPark = readStoredDrafts(pair.host)
    assert.deepEqual(
      afterPark.items.map((i) => i.text),
      ['编辑期间状态栏停放的新草稿', '第一条旧草稿', '第二条原文·未保存的编辑']
    )

    // Waiting past debounce MUST NOT trigger a second redundant drafts write because timer was cleared.
    await sleep(AUTO_SAVE_DEBOUNCE_MS + 120)
    await pair.view.settled()
    assert.equal(draftsSetCalls(pair.host).length, 1, 'cleared debounce timer must not fire extra write')

    // Subcase B: Edit the LATEST item (now items[0]) without waiting for debounce, then status bar runs copyLatest!
    // Worker reads OLD stored text of items[0] and writes a copied op with that OLD text.
    // On merge, panel MUST skip the stale copied op so edited item does NOT get copiedAt!
    const latestId = afterPark.items[0].id
    await pair.view.press({ testId: `draft-body-${latestId}` })
    await pair.view.type({ testId: `edit-textarea-${latestId}` }, '·刚改的字')
    assert.equal(pair.view.find({ testId: `edit-status-${latestId}` })?.text, msg.saving)

    pair.clock.bump(100)
    await pair.worker.command(COMMAND_COPY_LATEST)
    await flushMicrotasks(24)
    await pair.view.settled()

    assertCleanPanel(pair.view, 'D-02 copyLatest while editing latest')
    assertCleanWorker(pair.worker, 'D-02 copyLatest while editing latest')
    assert.equal(
      pair.exec.calls.filter((c) => c.file === PBCOPY_PATH)[0]?.stdinText,
      '编辑期间状态栏停放的新草稿',
      'worker copied the stored (pre-edit) text'
    )
    assert.ok(pair.view.find({ testId: `edit-textarea-${latestId}` }), 'edit box stays open')
    assert.equal(pair.view.find({ testId: `edit-status-${latestId}` })?.text, msg.saved)
    assert.deepEqual(listInboxKeys(pair.host), [], 'stale copied inbox key deleted after merge')

    const afterStaleCopy = readStoredDrafts(pair.host)
    const editedItem = afterStaleCopy.items.find((i) => i.id === latestId)!
    assert.equal(editedItem.text, '编辑期间状态栏停放的新草稿·刚改的字')
    assert.equal(editedItem.copiedAt, undefined, 'edited item MUST NOT receive copiedAt from stale copied op')
    assert.equal(pair.view.find({ testId: `copied-badge-${latestId}` }), null)

    await pair.cleanup()
  })

  test('D-03: panel park and status bar parkClipboard triggered concurrently -> BOTH drafts survive ordered by parkedAt', async () => {
    // Subcase A: Panel park's drafts write is suspended in flight while worker reads OLD drafts and writes inbox park (T_worker > T_panel).
    const t0 = Date.now()
    const pairA = await mountSharedPair({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '初始旧草稿', t0 - 10 * MIN)])
      },
      clipboard: '状态栏并发停放A',
      initialTime: t0 + 500
    })

    await pairA.view.type({ testId: 'composer' }, '面板并发停放A')
    // Defer worker's pbpaste so BOTH read old state [d-0] concurrently before either finishes!
    const deferredPaste = pairA.exec.deferNextPbpaste('状态栏并发停放A')
    const workerCmd = pairA.worker.command(COMMAND_PARK_CLIPBOARD)
    const pasteHandle = await deferredPaste

    // Worker has already read OLD drafts=[d-0]. Now panel parks while pbpaste is in flight!
    await pairA.view.press({ testId: 'park-button' })
    await pairA.view.settled()
    assert.equal(readStoredDrafts(pairA.host).items.length, 2)

    // Now worker's pbpaste completes and writes inbox.* (with at = t0 + 500 > panel's Date.now() ~ t0).
    pairA.clock.setNow(Date.now() + 500)
    pasteHandle.release()
    await workerCmd
    await flushMicrotasks(24)
    await pairA.view.settled()

    assertCleanPanel(pairA.view, 'D-03 subcase A')
    assertCleanWorker(pairA.worker, 'D-03 subcase A')
    assert.deepEqual(listInboxKeys(pairA.host), [])
    const storedA = readStoredDrafts(pairA.host)
    assert.equal(storedA.items.length, 3, 'all 3 drafts must survive concurrent parking')
    assert.deepEqual(
      storedA.items.map((i) => i.text),
      ['状态栏并发停放A', '面板并发停放A', '初始旧草稿']
    )
    assert.ok(storedA.items[0].parkedAt >= storedA.items[1].parkedAt)
    assert.ok(storedA.items[1].parkedAt >= storedA.items[2].parkedAt)
    assert.equal(pairA.view.find({ testId: 'parked-count' })?.text, '3')
    assert.equal(latestStatusBar(pairA.host, 'count')?.text, '3 on deck')

    await pairA.cleanup()

    // Subcase B: Worker parkedAt < Panel parkedAt while both started concurrently.
    const t1 = Date.now()
    const pairB = await mountSharedPair({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '初始旧草稿', t1 - 10 * MIN)])
      },
      clipboard: '状态栏较早时间戳B',
      initialTime: t1 - 2000
    })

    await pairB.view.type({ testId: 'composer' }, '面板较晚时间戳B')
    const deferredPasteB = pairB.exec.deferNextPbpaste('状态栏较早时间戳B')
    const workerCmdB = pairB.worker.command(COMMAND_PARK_CLIPBOARD)
    const pasteHandleB = await deferredPasteB

    // Panel parks with Date.now() (~t1), worker writes inbox with at = t1 - 2000.
    await pairB.view.press({ testId: 'park-button' })
    await pairB.view.settled()

    pasteHandleB.release()
    await workerCmdB
    await flushMicrotasks(24)
    await pairB.view.settled()

    assertCleanPanel(pairB.view, 'D-03 subcase B')
    assertCleanWorker(pairB.worker, 'D-03 subcase B')
    assert.deepEqual(listInboxKeys(pairB.host), [])
    const storedB = readStoredDrafts(pairB.host)
    assert.deepEqual(
      storedB.items.map((i) => i.text),
      ['面板较晚时间戳B', '状态栏较早时间戳B', '初始旧草稿']
    )
    assert.ok(storedB.items[0].parkedAt > storedB.items[1].parkedAt)
    assert.ok(storedB.items[1].parkedAt > storedB.items[2].parkedAt)
    assert.equal(pairB.view.find({ testId: 'parked-count' })?.text, '3')
    assert.equal(latestStatusBar(pairB.host, 'count')?.text, '3 on deck')

    await pairB.cleanup()
  })

  test('D-04: panel delete item #1 and status bar copyLatest on item #1 in BOTH orderings never resurrect deleted item', async () => {
    // Ordering 1: Delete BEFORE merge -> copied op skipped, item stays in deleted without copiedAt, NOT resurrected!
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

    // Start copyLatest and pause inside pbcopy AFTER worker selected d-1.
    const deferredCopy = pair1.exec.deferNextPbcopy()
    const copyCmd = pair1.worker.command(COMMAND_COPY_LATEST)
    const copyHandle = await deferredCopy
    assert.equal(copyHandle.stdinText, '最新一条待删又被复制')

    // Panel deletes d-1 BEFORE worker writes its copied inbox op!
    await pair1.view.press({ testId: 'delete-button-d-1' })
    await pair1.view.settled()
    assert.deepEqual(
      readStoredDrafts(pair1.host).items.map((i) => i.id),
      ['d-2']
    )
    const draftsWritesBeforeCopiedMerge = draftsSetCalls(pair1.host).length

    // Now pbcopy succeeds and worker writes inbox copied op for d-1.
    copyHandle.release(null)
    await copyCmd
    await flushMicrotasks(24)
    await pair1.view.settled()

    assertCleanPanel(pair1.view, 'D-04 delete before merge')
    assertCleanWorker(pair1.worker, 'D-04 delete before merge')
    assert.deepEqual(listInboxKeys(pair1.host), [], 'skipped copied inbox key is cleaned up')
    assert.equal(
      draftsSetCalls(pair1.host).length,
      draftsWritesBeforeCopiedMerge,
      'no drafts rewrite needed when copied op is skipped'
    )
    const stored1 = readStoredDrafts(pair1.host)
    assert.deepEqual(
      stored1.items.map((i) => i.id),
      ['d-2'],
      'deleted d-1 must NEVER be resurrected into items'
    )
    assert.equal(stored1.deleted.length, 1)
    assert.equal(stored1.deleted[0].id, 'd-1')
    assert.equal('copiedAt' in stored1.deleted[0], false, 'deleted entry has no copiedAt')
    assert.equal(pair1.view.find({ testId: 'parked-count' })?.text, '1')
    assert.equal(latestStatusBar(pair1.host, 'count')?.text, '1 on deck')

    await pair1.cleanup()

    // Ordering 2: Merge BEFORE delete -> d-1 gets copiedAt first, then moves cleanly to deleted without resurrection!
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
    await pair2.view.settled()

    assertCleanPanel(pair2.view, 'D-04 after copy merge')
    assert.deepEqual(listInboxKeys(pair2.host), [])
    const midStored = readStoredDrafts(pair2.host)
    assert.equal(midStored.items[0].id, 'd-1')
    assert.equal(midStored.items[0].copiedAt, t1, 'd-1 marked copied before delete')
    assert.ok(pair2.view.find({ testId: 'copied-badge-d-1' }))

    // Now panel deletes d-1 -> moves cleanly to deleted, NOT resurrected.
    await pair2.view.press({ testId: 'delete-button-d-1' })
    await flushMicrotasks(24)
    await pair2.view.settled()

    assertCleanPanel(pair2.view, 'D-04 after delete')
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
    assert.equal(pair2.view.find({ testId: 'parked-count' })?.text, '1')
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

    // 1. Panel deletes d-2 -> undo snapshot stored in panel memory.
    await pair.view.press({ testId: 'delete-button-d-2' })
    await flushMicrotasks(16)
    await pair.view.settled()
    assert.ok(pair.view.find({ testId: 'undo-button' }))
    assert.deepEqual(
      readStoredDrafts(pair.host).items.map((i) => i.id),
      ['d-1', 'd-3']
    )
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '2 on deck')

    // 2. Status bar parks a new item -> merged into drafts by panel, inbox key deleted, Undo stays available!
    const inboxSetsBefore = (pair.host.callsOf('storage.set') as Array<{ key: string }>).filter((c) =>
      isInboxKey(c.key)
    ).length
    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await pair.view.settled()

    assertCleanPanel(pair.view, 'D-05 after status bar park')
    assertCleanWorker(pair.worker, 'D-05 after status bar park')
    assert.deepEqual(listInboxKeys(pair.host), [], 'inbox key merged and deleted')
    const inboxSetsAfterPark = (pair.host.callsOf('storage.set') as Array<{ key: string }>).filter(
      (c) => isInboxKey(c.key)
    ).length
    assert.equal(inboxSetsAfterPark, inboxSetsBefore + 1)
    assert.ok(pair.view.find({ testId: 'undo-button' }), 'inbox merge must preserve undo button')
    const parkedWorkerId = readStoredDrafts(pair.host).items[0].id
    assert.equal(readStoredDrafts(pair.host).items[0].text, '删除后状态栏停放的阻断级测试草稿')
    assert.equal(pair.view.find({ testId: 'parked-count' })?.text, '3')
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '3 on deck')

    // 3. Panel clicks Undo -> restores d-2 to original position (between d-1 and d-3) AND keeps parkedWorkerId!
    await pair.view.press({ testId: 'undo-button' })
    await flushMicrotasks(24)
    await pair.view.settled()

    assertCleanPanel(pair.view, 'D-05 after undo')
    assertCleanWorker(pair.worker, 'D-05 after undo')

    const finalDrafts = readStoredDrafts(pair.host)
    assert.deepEqual(
      finalDrafts.items.map((i) => i.id),
      [parkedWorkerId, 'd-1', 'd-2', 'd-3'],
      'd-2 restored to original position AND status-bar-parked item kept!'
    )
    assert.equal(finalDrafts.items[0].text, '删除后状态栏停放的阻断级测试草稿')
    assert.deepEqual(finalDrafts.deleted, [], 'deleted list restored to empty')
    assert.deepEqual(listInboxKeys(pair.host), [], 'NO inbox keys left or regenerated')
    const inboxSetsAfterUndo = (pair.host.callsOf('storage.set') as Array<{ key: string }>).filter(
      (c) => isInboxKey(c.key)
    ).length
    assert.equal(inboxSetsAfterUndo, inboxSetsAfterPark, 'Undo must NOT write any inbox.* key')
    assert.equal(pair.view.find({ testId: 'parked-count' })?.text, '4')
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

    // 1. Panel clicks Clear copied (2) -> d-1 and d-3 move to deleted.
    await pair.view.press({ testId: 'clear-copied-button' })
    await flushMicrotasks(16)
    await pair.view.settled()
    assert.ok(pair.view.find({ testId: 'undo-button' }))
    assert.deepEqual(
      readStoredDrafts(pair.host).items.map((i) => i.id),
      ['d-2']
    )

    // 2. Status bar parks a new item, then copies latest (that new item).
    const parkAt = pair.clock.bump(100)
    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await pair.view.settled()

    const copyAt = pair.clock.bump(200)
    await pair.worker.command(COMMAND_COPY_LATEST)
    await flushMicrotasks(24)
    await pair.view.settled()

    assertCleanPanel(pair.view, 'D-06 after park + copyLatest')
    assertCleanWorker(pair.worker, 'D-06 after park + copyLatest')
    assert.deepEqual(listInboxKeys(pair.host), [])
    assert.ok(pair.view.find({ testId: 'undo-button' }))
    const newWorkerId = readStoredDrafts(pair.host).items[0].id
    assert.equal(readStoredDrafts(pair.host).items[0].parkedAt, parkAt)
    assert.equal(readStoredDrafts(pair.host).items[0].copiedAt, copyAt)

    // 3. Panel clicks Undo -> d-1 and d-3 return in original positions with original copiedAt, AND newWorkerId stays with copyAt!
    await pair.view.press({ testId: 'undo-button' })
    await flushMicrotasks(24)
    await pair.view.settled()

    assertCleanPanel(pair.view, 'D-06 after undo')
    assertCleanWorker(pair.worker, 'D-06 after undo')
    const afterUndo = readStoredDrafts(pair.host)
    assert.deepEqual(
      afterUndo.items.map((i) => i.id),
      [newWorkerId, 'd-1', 'd-2', 'd-3']
    )
    assert.equal(afterUndo.items[0].copiedAt, copyAt, 'newly parked item retains copiedAt')
    assert.equal(afterUndo.items[1].copiedAt, copiedAt1, 'd-1 retains original copiedAt')
    assert.equal(afterUndo.items[2].copiedAt, undefined, 'd-2 stays uncopied')
    assert.equal(afterUndo.items[3].copiedAt, copiedAt3, 'd-3 retains original copiedAt')
    assert.deepEqual(afterUndo.deleted, [])
    assert.equal(pair.view.find({ testId: 'parked-count' })?.text, '4')
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '4 on deck')

    // 4. Another window writing drafts directly drops undo snapshot (v0.1.0 last-write-wins behavior).
    await pair.view.press({ testId: 'delete-button-d-2' })
    await flushMicrotasks(16)
    await pair.view.settled()
    assert.ok(pair.view.find({ testId: 'undo-button' }))

    let remoteStorage!: { set(key: string, value: JsonValue): Promise<void> }
    const remoteWindow = await mountWorker(
      {
        default: (orca) => {
          remoteStorage = orca.storage
        }
      },
      { host: pair.host, commands: [] }
    )
    await remoteStorage.set('drafts', makeDraftsStorage([makeDraft('d-remote', '另一窗口覆盖写入', t0 + 1000)]))
    await flushMicrotasks(24)
    await pair.view.settled()

    assert.equal(
      pair.view.find({ testId: 'undo-button' }),
      null,
      'external window drafts write must drop undo snapshot'
    )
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

    // Also type more unparked text into composer (before debounce fires).
    await pair.view.type({ testId: 'composer' }, '·继续输入中')
    assert.equal(pair.view.valueOf({ testId: 'composer' }), '顶部输入框里还没停放的草稿·继续输入中')

    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(24)
    await pair.view.settled()

    assertCleanPanel(pair.view, 'D-07 after parkClipboard')
    assertCleanWorker(pair.worker, 'D-07 after parkClipboard')
    assert.deepEqual(listInboxKeys(pair.host), [])
    assert.equal(
      pair.view.valueOf({ testId: 'composer' }),
      '顶部输入框里还没停放的草稿·继续输入中',
      'panel composer text must be completely untouched'
    )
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
    assert.equal(pair.view.find({ testId: 'parked-count' })?.text, '2')
    assert.equal(latestStatusBar(pair.host, 'count')?.text, '2 on deck')

    await pair.cleanup()
  })

  test('D-08: drafts read errors -> panel stays in Load Failed without merging, worker writes ZERO keys (停放失败/复制失败), existing inbox key and stored value untouched', async () => {
    const t0 = Date.now()
    const existingInboxKey = `inbox.${t0 - 1000}-w-keep`
    const existingInboxValue: JsonValue = {
      v: 1,
      op: 'park',
      id: 'w-keep',
      text: '读取出错时保留不动的记录',
      at: t0 - 1000
    }
    const existingDraftsValue = makeDraftsStorage([makeDraft('d-1', '原有草稿不可覆盖', t0 - 5 * MIN)])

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
            return { value: { v: 1, locale: 'zh-CN' } }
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

    // Panel must be in loadError state and performed ZERO writes/deletes.
    assertCleanPanel(pair.view, 'D-08 panel loadError')
    assertCleanWorker(pair.worker, 'D-08 worker init')
    assert.ok(pair.view.find({ testId: 'load-error' }), 'panel must show Load Failed state')

    // Worker parkClipboard -> 停放失败, ZERO writes, pbpaste not even called.
    await pair.worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(16)
    assert.equal(latestStatusBar(pair.host, 'park')?.text, '停放失败')
    assert.equal(latestStatusBar(pair.host, 'park')?.tone, 'danger')

    // Worker copyLatest -> 复制失败, ZERO writes, pbcopy not called.
    await pair.worker.command(COMMAND_COPY_LATEST)
    await flushMicrotasks(16)
    await pair.view.settled()
    assert.equal(latestStatusBar(pair.host, 'copy')?.text, '复制失败')
    assert.equal(latestStatusBar(pair.host, 'copy')?.tone, 'danger')

    // ZERO storage writes and ZERO deletes across BOTH panel and worker!
    assert.deepEqual(pair.host.callsOf('storage.set'), [], 'ZERO storage.set calls on read error')
    assert.deepEqual(pair.host.callsOf('storage.delete'), [], 'ZERO storage.delete calls on read error')
    assert.deepEqual(pair.exec.calls, [], 'neither pbpaste nor pbcopy called when drafts read fails')
    assert.deepEqual(pair.host.data().storage[existingInboxKey], existingInboxValue)
    assert.deepEqual(pair.host.data().storage.drafts, existingDraftsValue)

    await pair.cleanup()
  })

  test('D-09: corrupt drafts ({v:9}) + 1 valid inbox + 1 malformed inbox -> worker parkClipboard writes nothing (停放失败); then panel mounts -> backs up {v:9} verbatim first, resets, merges valid inbox and deletes its key, leaves malformed inbox untouched with no error', async () => {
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
    let workerRef: TestWorker | null = null
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: { v: 9 } as unknown as JsonValue,
        uiLocale: { v: 1, locale: 'zh-CN' },
        [validKey]: validOp,
        [badKey]: badOp
      },
      requests: {
        shown: { ok: true },
        copy: async (input: { text: string }) =>
          workerRef ? workerRef.request('copy', input) : { ok: true }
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

    // 1. Mount ONLY worker first (panel closed).
    const worker = await mountWorker(workerMod, {
      host,
      commands: [COMMAND_OPEN, COMMAND_PARK_CLIPBOARD, COMMAND_COPY_LATEST]
    })
    workerRef = worker
    await flushMicrotasks(16)

    // Worker parkClipboard on corrupt drafts -> writes NOTHING, shows 停放失败!
    await worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(16)
    assertCleanWorker(worker, 'D-09 worker before panel')
    assert.equal(latestStatusBar(host, 'park')?.text, '停放失败')
    assert.equal(latestStatusBar(host, 'park')?.tone, 'danger')
    assert.deepEqual(host.callsOf('storage.set'), [], 'worker must NOT write any key on corrupt drafts')
    assert.deepEqual(host.callsOf('storage.delete'), [], 'worker must NOT delete any key on corrupt drafts')
    assert.deepEqual(host.data().storage.drafts, { v: 9 })

    // 2. Now mount panel on the SAME shared host!
    const view = await mount(panel, { host, locale: 'zh-CN' })
    await flushMicrotasks(24)
    await view.settled()

    assertCleanPanel(view, 'D-09 panel after backup & merge')
    assertCleanWorker(worker, 'D-09 worker after panel merge')
    assert.equal(view.find({ testId: 'load-error' }), null)

    // Exact write order: backup verbatim {v:9} FIRST -> reset empty drafts SECOND -> merge valid inbox THIRD.
    const sets = nonLocaleSetCalls(host)
    assert.equal(sets.length, 3, 'backup -> reset -> merge')
    assert.match(sets[0].key, /^drafts\.backup\.\d+/)
    assert.deepEqual(sets[0].value, { v: 9 }, 'backup preserves corrupt payload verbatim')
    assert.equal(sets[1].key, 'drafts')
    assert.deepEqual(sets[1].value, { v: 1, items: [], deleted: [] })
    assert.equal(sets[2].key, 'drafts')

    // Valid inbox merged and deleted; malformed inbox ignored, NOT deleted, no error!
    assert.equal(host.data().storage[validKey], undefined, 'valid inbox key deleted')
    assert.deepEqual(host.data().storage[badKey], badOp, 'malformed inbox key NOT deleted')

    const finalDrafts = readStoredDrafts(host)
    assert.deepEqual(
      finalDrafts.items.map((i) => i.id),
      ['w-valid']
    )
    assert.equal(finalDrafts.items[0].text, '损坏恢复后合并进来的合法条目')
    assert.equal(view.find({ testId: 'parked-count' })?.text, '1')
    assert.equal(latestStatusBar(host, 'count')?.text, '1 on deck')

    await view.unmount()
    await worker.deactivate()
  })

  test('D-10: two panel instances mounted on the same shared host + status bar parkClipboard -> idempotent merge leaves exactly ONE copy and subsequent panel actions preserve it', async () => {
    // Part A: True concurrent dual-window merge race on one shared host:
    // Real panel A + real worker + simulated concurrent Window B merge listener both read the SAME
    // inbox.* record before either deletes it, both apply applyInbox idempotently, and both write drafts!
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
        uiLocale: { v: 1, locale: 'zh-CN' }
      },
      requests: {
        shown: { ok: true },
        copy: async (input: { text: string }) =>
          workerRef ? workerRef.request('copy', input) : { ok: true }
      },
      results: {
        'storage.keys': async () => {
          const snapshotKeys = Object.keys(host.data().storage)
          if (suspendPanelAMerge && snapshotKeys.some(isInboxKey)) {
            d10InboxKeysCalls += 1
            // Call #1 is worker's refreshStatusBar(); Call #2 is Panel A's runSingleInboxMergePass().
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

    // Mount real Panel A FIRST so its storage.onDidChange runs first and snapshots inbox before Window B deletes it.
    const panelA = await mount(panel, { host, locale: 'zh-CN', panelId: 'drafts-a' })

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

    // Mount a peer representing Window B's independent panel sandbox running the exact same inbox merge.
    let peerBStorage!: {
      get(key: string): Promise<JsonValue | null>
      set(key: string, value: JsonValue): Promise<void>
      delete(key: string): Promise<void>
    }
    const windowBPeer = await mountWorker(
      {
        default: (orca) => {
          peerBStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    await flushMicrotasks(16)
    await panelA.settled()
    assertCleanPanel(panelA, 'D-10 panelA init')
    assert.equal(panelA.find({ testId: 'parked-count' })?.text, '1')

    // Trigger status bar parkClipboard while Panel A's merge suspends right after snapshotting the inbox key!
    suspendPanelAMerge = true
    const parkCmd = worker.command(COMMAND_PARK_CLIPBOARD)
    await panelASuspended
    await sleep(10)

    // Meanwhile Window B reads the SAME inbox key and merges it into drafts BEFORE Panel A resumes!
    const pendingKeys = listInboxKeys(host)
    assert.equal(pendingKeys.length, 1)
    const inboxRaw = await peerBStorage.get(pendingKeys[0])
    assert.ok(inboxRaw)
    const windowBMerged = applyInbox(readStoredDrafts(host), [
      { key: pendingKeys[0], op: inboxRaw as unknown as { v: 1; op: 'park'; id: string; text: string; at: number } }
    ])
    await peerBStorage.set('drafts', windowBMerged as unknown as JsonValue)
    // Leave inbox key momentarily so Panel A ALSO reads & merges it idempotently (worst-case concurrent merge!).
    const releaseA = releasePanelAMerge as (() => void) | null
    assert.ok(releaseA)
    releaseA()
    await parkCmd
    await flushMicrotasks(32)
    await panelA.settled()

    assertCleanPanel(panelA, 'D-10 panelA after concurrent merge')
    assertCleanWorker(worker, 'D-10 worker after concurrent merge')
    assert.deepEqual(listInboxKeys(host), [], 'inbox key deleted after concurrent merge')
    const afterConcurrent = readStoredDrafts(host)
    assert.equal(afterConcurrent.items.length, 2, 'idempotent merge MUST leave exactly ONE copy of parked item')
    assert.deepEqual(
      afterConcurrent.items.map((i) => i.text),
      ['双窗口并发合并的剪贴板草稿', '初始共享草稿']
    )
    assert.equal(panelA.find({ testId: 'parked-count' })?.text, '2')
    assert.equal(latestStatusBar(host, 'count')?.text, '2 on deck')

    // Subsequent action on Panel A (parking a new draft) MUST NOT overwrite the worker-parked item!
    await panelA.type({ testId: 'composer' }, '窗口A后续停放的草稿')
    await panelA.press({ testId: 'park-button' })
    await flushMicrotasks(24)
    await panelA.settled()
    assert.deepEqual(
      readStoredDrafts(host).items.map((i) => i.text),
      ['窗口A后续停放的草稿', '双窗口并发合并的剪贴板草稿', '初始共享草稿']
    )
    assert.equal(panelA.find({ testId: 'parked-count' })?.text, '3')
    assert.equal(latestStatusBar(host, 'count')?.text, '3 on deck')

    await windowBPeer.deactivate()

    // Part B: Mount a second real panel instance (Panel B) concurrently on the SAME shared host while Panel A is still mounted
    // (both setup() storage.onDidChange listeners fire when worker parks another item!) -> still exactly ONE copy,
    // and subsequent Panel B action preserves both status-bar-parked items!
    const panelB = await mount(panel, { host, locale: 'zh-CN', panelId: 'drafts-b' })
    await flushMicrotasks(24)
    await panelB.settled()
    assertCleanPanel(panelB, 'D-10 panelB mount')
    assert.equal(panelB.find({ testId: 'parked-count' })?.text, '3')

    clock.bump(100)
    exec.setClipboard('双实例同时挂载时的状态栏停放')
    await worker.command(COMMAND_PARK_CLIPBOARD)
    await flushMicrotasks(32)
    await panelB.settled()

    assertCleanPanel(panelB, 'D-10 panelB after dual-mount park')
    assertCleanWorker(worker, 'D-10 worker after dual-mount park')
    assert.deepEqual(listInboxKeys(host), [], 'inbox key deleted cleanly')
    const afterDualMount = readStoredDrafts(host)
    assert.equal(afterDualMount.items.length, 4, 'exactly ONE copy of second status-bar-parked item')
    assert.deepEqual(
      afterDualMount.items.map((i) => i.text),
      [
        '双实例同时挂载时的状态栏停放',
        '窗口A后续停放的草稿',
        '双窗口并发合并的剪贴板草稿',
        '初始共享草稿'
      ]
    )
    assert.equal(panelB.find({ testId: 'parked-count' })?.text, '4')
    assert.equal(latestStatusBar(host, 'count')?.text, '4 on deck')

    // Subsequent Panel B action (deleting d-0) preserves all worker-parked and Panel A items!
    await panelB.press({ testId: 'delete-button-d-0' })
    await flushMicrotasks(24)
    await panelB.settled()
    assertCleanPanel(panelB, 'D-10 panelB after delete')
    assert.deepEqual(
      readStoredDrafts(host).items.map((i) => i.text),
      ['双实例同时挂载时的状态栏停放', '窗口A后续停放的草稿', '双窗口并发合并的剪贴板草稿']
    )
    assert.deepEqual(
      readStoredDrafts(host).deleted.map((i) => i.id),
      ['d-0']
    )
    assert.equal(panelB.find({ testId: 'parked-count' })?.text, '3')
    assert.equal(latestStatusBar(host, 'count')?.text, '3 on deck')

    await panelB.unmount()
    await panelA.unmount()
    await worker.deactivate()
  })
})
