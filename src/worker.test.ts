import { Button, Stack, h, storage } from 'orca'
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
  type MockHostRefusal
} from 'orca/testing'
import manifest from '../orca-plugin.json' with { type: 'json' }
import * as workerMain from './worker'
import {
  COMMAND_COPY_LATEST,
  COMMAND_OPEN,
  COMMAND_PARK_CLIPBOARD,
  DEFAULT_PLUGIN_KEY,
  ORCA_OPEN_TIMEOUT_MS,
  PBCOPY_PATH,
  PBCOPY_TIMEOUT_MS,
  PBPASTE_PATH,
  PBPASTE_TIMEOUT_MS,
  createWorker,
  resolveOrcaCliPath,
  type ExecFileChild,
  type ExecFileError,
  type ExecFileFn,
  type ExecFileOptions
} from './worker'
import {
  MAX_CLIPBOARD_BYTES,
  OPEN_MISS_MS,
  PANEL_SHOWN_WAIT_MS,
  RESULT_MS_OK,
  RESULT_MS_WARN,
  isInboxKey,
  parseInboxOp,
  type DraftsData,
  type InboxOp
} from './model'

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
  | { kind: 'ok'; stdout?: string; delayMs?: number }
  | { kind: 'error'; error: ExecFileError; stdout?: string }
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

function createExecDouble(behaviors: ExecBehavior[] = [{ kind: 'ok' }]): {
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

  const execFile: ExecFileFn = (file, args, options, callback): ExecFileChild => {
    const behavior = behaviors[Math.min(index, behaviors.length - 1)] ?? { kind: 'ok' }
    index += 1

    const chunks: Uint8Array[] = []
    const errorListeners: Array<(err: ExecFileError) => void> = []

    const record: RecordedCall = {
      file,
      args: [...args],
      options: { ...options, env: options.env ? { ...options.env } : undefined },
      stdinBytes: new Uint8Array(0),
      stdinText: ''
    }
    calls.push(record)
    allRecordedCalls.push(record)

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
        if (behavior.kind === 'ok') {
          callback(null, behavior.stdout ?? '', '')
        } else if (behavior.kind === 'error') {
          callback(behavior.error, behavior.stdout ?? '', '')
        } else if (behavior.kind === 'stdin-error') {
          for (const listener of errorListeners) {
            listener(behavior.error)
          }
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

const ZH_GROUP_LINES =
  '群聊房间里打不开：请到工作区或一对一 bot 聊天里点；\n复制、停放用左边两个按钮'
const EN_GROUP_LINES =
  'Cannot open in group rooms: click in a workspace or 1:1 bot chat;\nuse the two buttons on the left to copy or park'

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

    // 1) Empty storage
    const hostEmpty = mockHost({ capabilities: ['storage:own'] })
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
      tooltip: `On Deck · 还没有停放的草稿\n点击打开 On Deck\n${ZH_GROUP_LINES}`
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
      storage: { drafts: toJsonDrafts(draftsData) }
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
      tooltip: `3 条草稿停放中\n最新：检查 skills 目录的 链接以后把 2612…\n点击打开 On Deck\n${ZH_GROUP_LINES}`
    })
    assert.deepEqual(getLatestStatusBarById(hostThree, 'copy'), {
      id: 'copy',
      icon: 'copy',
      text: '复制最新',
      tone: 'neutral',
      tooltip:
        '复制最新一条\n「检查 skills 目录的 链接以后把 2612…」 · 已复制过 9 分钟前\n复制后先点回输入框，再按 ⌘V'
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
      storage: { drafts: { v: 99, bad: true } }
    })
    const workerCorrupt = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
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
      tooltip: `On Deck · 还没有停放的草稿\n点击打开 On Deck\n${ZH_GROUP_LINES}`
    })
    assert.deepEqual(hostCorrupt.data().storage, { drafts: { v: 99, bad: true } })
    allWorkerAudits.push({
      name: 'W-05:corrupt',
      host: hostCorrupt,
      externalSetKeys: [],
      logs: [...workerCorrupt.logs],
      refusals: [...workerCorrupt.refusals]
    })
    await workerCorrupt.deactivate()

    // 4) Storage read failure -> treated as 0 drafts, no throw, no writes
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
        getSystemLocale: () => 'zh-CN',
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
      tooltip: `On Deck · 还没有停放的草稿\n点击打开 On Deck\n${ZH_GROUP_LINES}`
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
    const host = mockHost({ capabilities: ['storage:own'] })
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
      tooltip: `1 条草稿停放中\n最新：第一条停放草稿\n点击打开 On Deck\n${ZH_GROUP_LINES}`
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
      tooltip: `2 条草稿停放中\n最新：第二条更新的草稿\n点击打开 On Deck\n${ZH_GROUP_LINES}`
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
      tooltip: `On Deck · 还没有停放的草稿\n点击打开 On Deck\n${ZH_GROUP_LINES}`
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
    assert.equal(latest.tooltip?.includes('点击打开 On Deck'), true)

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
        tooltip: `1 条草稿停放中\n最新：退路提示验证\n在右侧栏点 ✎ 标签打开 On Deck\n${ZH_GROUP_LINES}`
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
    const host = mockHost({ capabilities: ['storage:own'] })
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
    assert.equal(double.calls.length, 1)
    assert.equal(
      getLatestStatusBarById(host, 'count').tooltip,
      `On Deck · 还没有停放的草稿\n在右侧栏点 ✎ 标签打开 On Deck\n${ZH_GROUP_LINES}`
    )

    await worker.command(COMMAND_OPEN)
    await worker.request('shown', { visible: true })
    await flushMicrotasks()
    assert.equal(double.calls.length, 2)
    assert.equal(
      getLatestStatusBarById(host, 'count').tooltip,
      `On Deck · 还没有停放的草稿\n点击打开 On Deck\n${ZH_GROUP_LINES}`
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

  test('W-10: system locale zh-CN vs en-US selects Chinese vs English tooltips while keeping "N on deck" unchanged', async () => {
    const twoDrafts = toJsonDrafts({
      v: 1,
      items: [
        { id: 'd2', text: 'Check latest PR diff', parkedAt: 200, updatedAt: 200 },
        { id: 'd1', text: 'Older draft', parkedAt: 100, updatedAt: 100 }
      ],
      deleted: []
    })

    const OriginalDateTimeFormat = Intl.DateTimeFormat
    let fakeIntlLocale = 'zh-CN'
    ;(Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = function () {
      return {
        resolvedOptions: () => ({ locale: fakeIntlLocale })
      }
    }

    try {
      fakeIntlLocale = 'zh-CN'
      const doubleZh = createExecDouble([{ kind: 'error', error: { code: 1 } }])
      const hostZh = mockHost({ capabilities: ['storage:own'], storage: { drafts: twoDrafts } })
      const workerZh = await mountWorker(
        createWorker({ execFile: doubleZh.execFile, getExecPath: () => DEFAULT_EXEC_PATH }),
        { host: hostZh }
      )
      assert.deepEqual(getLatestStatusBarById(hostZh, 'count'), {
        id: 'count',
        icon: 'edit',
        text: '2 on deck',
        tone: 'neutral',
        tooltip: `2 条草稿停放中\n最新：Check latest PR diff\n点击打开 On Deck\n${ZH_GROUP_LINES}`
      })
      await workerZh.command(COMMAND_OPEN)
      assert.equal(
        getLatestStatusBarById(hostZh, 'count').tooltip,
        `2 条草稿停放中\n最新：Check latest PR diff\n在右侧栏点 ✎ 标签打开 On Deck\n${ZH_GROUP_LINES}`
      )
      allWorkerAudits.push({
        name: 'W-10:zh-CN',
        host: hostZh,
        externalSetKeys: [],
        logs: [...workerZh.logs],
        refusals: [...workerZh.refusals]
      })
      await workerZh.deactivate()

      fakeIntlLocale = 'en-US'
      const doubleEn = createExecDouble([{ kind: 'error', error: { code: 1 } }])
      const hostEn = mockHost({ capabilities: ['storage:own'], storage: { drafts: twoDrafts } })
      const workerEn = await mountWorker(
        createWorker({ execFile: doubleEn.execFile, getExecPath: () => DEFAULT_EXEC_PATH }),
        { host: hostEn }
      )
      assert.deepEqual(getLatestStatusBarById(hostEn, 'count'), {
        id: 'count',
        icon: 'edit',
        text: '2 on deck',
        tone: 'neutral',
        tooltip: `2 drafts parked\nLatest: Check latest PR diff\nClick to open On Deck\n${EN_GROUP_LINES}`
      })
      await workerEn.command(COMMAND_OPEN)
      assert.equal(
        getLatestStatusBarById(hostEn, 'count').tooltip,
        `2 drafts parked\nLatest: Check latest PR diff\nClick the ✎ tab in the right sidebar to open On Deck\n${EN_GROUP_LINES}`
      )
      allWorkerAudits.push({
        name: 'W-10:en-US',
        host: hostEn,
        externalSetKeys: [],
        logs: [...workerEn.logs],
        refusals: [...workerEn.refusals]
      })
      await workerEn.deactivate()

      const hostEnEmpty = mockHost({ capabilities: ['storage:own'] })
      const workerEnEmpty = await mountWorker(
        createWorker({ execFile: createExecDouble().execFile, getExecPath: () => DEFAULT_EXEC_PATH }),
        { host: hostEnEmpty }
      )
      assert.deepEqual(getLatestStatusBarById(hostEnEmpty, 'count'), {
        id: 'count',
        icon: 'edit',
        text: '',
        tone: 'neutral',
        tooltip: `On Deck · No parked drafts yet\nClick to open On Deck\n${EN_GROUP_LINES}`
      })
      allWorkerAudits.push({
        name: 'W-10:en-US-empty',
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
    const host = mockHost({ capabilities: ['storage:own'] })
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
  })
})

describe('On Deck v0.2 worker (W2-01 ~ W2-19)', () => {
  test('W2-01: manifest declares park, copy, count statusBarItems in order & 3 commands; activate updates all 3 items', async () => {
    assert.equal(manifest.version, '0.2.0')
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
    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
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
      tooltip:
        '停放剪贴板里的文字\n先在输入框里剪切（⌘A 再 ⌘X），再点这里\n不会清空剪贴板；点完再点回输入框'
    })
    assert.deepEqual(initialUpdates[1], {
      id: 'copy',
      icon: 'copy',
      text: '复制最新',
      tone: 'neutral',
      tooltip: '复制最新一条\n还没有停放的草稿\n复制后先点回输入框，再按 ⌘V'
    })
    assert.deepEqual(initialUpdates[2], {
      id: 'count',
      icon: 'edit',
      text: '',
      tone: 'neutral',
      tooltip: `On Deck · 还没有停放的草稿\n点击打开 On Deck\n${ZH_GROUP_LINES}`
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
    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        getEnv: () => ({ PATH: '/usr/bin', LANG: 'C', LC_CTYPE: 'POSIX' }),
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    await worker.command(COMMAND_PARK_CLIPBOARD)

    assert.equal(double.calls.length, 1)
    const call = double.calls[0]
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
      parkItem.tooltip?.split('\n').at(-1),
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
      const host = mockHost({ capabilities: ['storage:own'] })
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

      await worker.command(COMMAND_PARK_CLIPBOARD)

      assert.deepEqual(host.data().storage, {}, `case ${tc.label} must not write storage`)
      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.icon, 'warning')
      assert.equal(parkItem.text, '没有文字')
      assert.equal(parkItem.tone, 'warning')
      assert.equal(
        parkItem.tooltip?.split('\n').at(-1),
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
    const host = mockHost({ capabilities: ['storage:own'] })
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

    await worker.command(COMMAND_PARK_CLIPBOARD)

    assert.deepEqual(host.data().storage, {})
    const parkItem = getLatestStatusBarById(host, 'park')
    assert.equal(parkItem.icon, 'warning')
    assert.equal(parkItem.text, '太长了')
    assert.equal(parkItem.tone, 'warning')
    const lastLine = parkItem.tooltip?.split('\n').at(-1) ?? ''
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
    const hostMax = mockHost({ capabilities: ['storage:own'] })
    const workerMax = await mountWorker(
      createWorker({
        execFile: doubleMax.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        now: clockMax.now,
        setTimeout: clockMax.setTimeout,
        clearTimeout: clockMax.clearTimeout
      }),
      { host: hostMax }
    )
    await workerMax.command(COMMAND_PARK_CLIPBOARD)
    assert.deepEqual(hostMax.data().storage, {})
    const parkMax = getLatestStatusBarById(hostMax, 'park')
    assert.equal(parkMax.icon, 'warning')
    assert.equal(parkMax.text, '太长了')
    assert.equal(parkMax.tone, 'warning')
    assert.equal(
      parkMax.tooltip?.split('\n').at(-1),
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
      const host = mockHost({ capabilities: ['storage:own'] })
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

      await worker.command(COMMAND_PARK_CLIPBOARD)
      assert.deepEqual(host.data().storage, {}, `case ${tc.label} must not write storage`)
      const parkItem = getLatestStatusBarById(host, 'park')
      assert.equal(parkItem.icon, 'warning')
      assert.equal(parkItem.text, '停放失败')
      assert.equal(parkItem.tone, 'danger')
      assert.equal(
        parkItem.tooltip?.split('\n').at(-1),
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
      storage: { drafts: toJsonDrafts(initialDrafts) }
    })
    const worker1 = await mountWorker(
      createWorker({
        execFile: double1.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN',
        now: clock1.now,
        setTimeout: clock1.setTimeout,
        clearTimeout: clock1.clearTimeout
      }),
      { host: host1 }
    )

    await worker1.command(COMMAND_PARK_CLIPBOARD)
    assert.deepEqual(host1.data().storage, { drafts: toJsonDrafts(initialDrafts) })
    const park1 = getLatestStatusBarById(host1, 'park')
    assert.equal(park1.icon, 'check')
    assert.equal(park1.text, '已停放过')
    assert.equal(park1.tone, 'neutral')
    assert.equal(
      park1.tooltip?.split('\n').at(-1),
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
      storage: { [`inbox.${unmergedPark.at}-${unmergedPark.id}`]: toJsonInbox(unmergedPark) }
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
      park2.tooltip?.split('\n').at(-1),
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
    const host3 = mockHost({ capabilities: ['storage:own'] })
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
    await flushMicrotasks()

    // Only 1st pbpaste has been invoked so far (2nd is queued behind 1st!)
    assert.equal(double3.calls.length, 1)
    double3.releaseDeferred(0)
    await Promise.all([p1, p2])

    assert.equal(double3.calls.length, 2)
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
    const backing = new Map<string, JsonValue>()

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
        getSystemLocale: () => 'zh-CN',
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      }),
      { host }
    )

    // 1st click -> storage.set fails
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(backing.size, 0)
    const failedPark = getLatestStatusBarById(host, 'park')
    assert.equal(failedPark.icon, 'warning')
    assert.equal(failedPark.text, '停放失败')
    assert.equal(failedPark.tone, 'danger')
    assert.equal(
      failedPark.tooltip?.split('\n').at(-1),
      '上次 14:18：没存上。剪贴板里的文字还在，可以再点一次'
    )
    assert.equal(worker.logs.join('\n').includes(secretText), false)

    // 2nd click -> succeeds, exactly 1 park key
    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(backing.size, 1)
    const [storedKey] = [...backing.keys()]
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
      copyItem1.tooltip?.split('\n').at(-1),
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
    const lines = copyItem.tooltip?.split('\n') ?? []
    assert.equal(lines[1], '还没有停放的草稿')
    assert.equal(lines.at(-1), '上次 14:22：还没有停放的草稿，没有复制')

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
        host: mockHost({ capabilities: ['storage:own'], storage: { drafts: validDrafts } }),
        double: createExecDouble([{ kind: 'error', error: { code: 1 } }]),
        expectPbcopyCalls: 1
      },
      {
        label: 'pbcopy-timeout',
        host: mockHost({ capabilities: ['storage:own'], storage: { drafts: validDrafts } }),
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
            'storage.get': () => {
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
          storage: { drafts: { v: 99, broken: true } }
        }),
        double: createExecDouble([{ kind: 'ok' }]),
        expectPbcopyCalls: 0
      },
      {
        label: 'drafts-stored-null',
        host: mockHost({
          capabilities: ['storage:own'],
          storage: { drafts: null }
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
      assert.equal(copyItem.tooltip?.split('\n').at(-1), expectedLast)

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
      { label: 'corrupt', host: mockHost({ capabilities: ['storage:own'], storage: { drafts: { v: 9 } } }) },
      { label: 'null', host: mockHost({ capabilities: ['storage:own'], storage: { drafts: null } }) },
      {
        label: 'read-error',
        host: mockHost({
          capabilities: ['storage:own'],
          results: {
            'storage.get': () => {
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
      storage: { drafts: toJsonDrafts(draftsData) },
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
    // No copied badge yet on the 2nd line because copied op failed to write
    const line2 = copyItem.tooltip?.split('\n')[1] ?? ''
    assert.equal(line2.includes('已复制过'), false)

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
    const host = mockHost({ capabilities: ['storage:own'] })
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
    const host = mockHost({ capabilities: ['storage:own'] })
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
      const host = mockHost({ capabilities: ['storage:own'] })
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
      assert.equal(countItem.tooltip?.includes('点击打开 On Deck'), true)
      assert.equal(countItem.tooltip?.includes(ZH_GROUP_LINES), true)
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
      const host = mockHost({ capabilities: ['storage:own'] })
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
      assert.equal(countMissed.tooltip?.includes(ZH_GROUP_LINES), true)
      assert.equal(
        countMissed.tooltip?.split('\n').at(-1),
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
      const host = mockHost({ capabilities: ['storage:own'] })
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
      assert.equal(countMissed.tooltip?.includes(ZH_GROUP_LINES), true)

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
      const host = mockHost({ capabilities: ['storage:own'] })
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
      assert.equal(countFail.tooltip?.includes(ZH_GROUP_LINES), true)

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

  test('W2-17: uiLocale={v:1,locale:"en"} overrides system locale zh-CN for all 3 items, results, and tooltips', async () => {
    const clock = new FakeClock(new Date(2026, 11, 10, 14, 50, 0).getTime())
    const double = createExecDouble([
      { kind: 'ok', stdout: 'English mode draft' },
      { kind: 'ok' }
    ])
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: { v: 1, locale: 'en' } }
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
    assert.equal(getLatestStatusBarById(host, 'count').tooltip?.includes(EN_GROUP_LINES), true)

    await worker.command(COMMAND_PARK_CLIPBOARD)
    assert.equal(getLatestStatusBarById(host, 'park').text, 'Parked')
    assert.equal(
      getLatestStatusBarById(host, 'park').tooltip?.split('\n').at(-1),
      'Last 14:50: Parked "English mode d…". Click back into your input box to keep typing'
    )
    assert.equal(getLatestStatusBarById(host, 'count').text, '1 on deck')

    await worker.command(COMMAND_COPY_LATEST)
    assert.equal(getLatestStatusBarById(host, 'copy').text, 'Copied')
    assert.equal(
      getLatestStatusBarById(host, 'copy').tooltip?.split('\n').at(-1),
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

  test('W2-18: missing or corrupt uiLocale ({v:9}, "x", null) falls back to system locale without throwing or writing', async () => {
    const cases: Array<{ label: string; storage?: Record<string, JsonValue> }> = [
      { label: 'missing', storage: undefined },
      { label: 'unknown-version', storage: { uiLocale: { v: 9, locale: 'en' } } },
      { label: 'string-corrupt', storage: { uiLocale: 'x' } },
      { label: 'null-corrupt', storage: { uiLocale: null } }
    ]

    const OriginalDateTimeFormat = Intl.DateTimeFormat
    ;(Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = function () {
      return {
        resolvedOptions: () => ({ locale: 'en-US' })
      }
    }

    try {
      for (const tc of cases) {
        const host = mockHost({ capabilities: ['storage:own'], storage: tc.storage })
        const worker = await mountWorker(
          createWorker({
            execFile: createExecDouble().execFile,
            getExecPath: () => DEFAULT_EXEC_PATH
          }),
          { host }
        )

        assert.equal(getLatestStatusBarById(host, 'park').text, 'Park clipboard', `case=${tc.label}`)
        assert.equal(getLatestStatusBarById(host, 'copy').text, 'Copy latest', `case=${tc.label}`)
        assert.equal(
          getLatestStatusBarById(host, 'count').tooltip?.includes('Click to open On Deck'),
          true,
          `case=${tc.label}`
        )
        assert.equal(host.callsOf('storage.set').length, 0, `case=${tc.label} must not write`)

        allWorkerAudits.push({
          name: `W2-18:${tc.label}`,
          host,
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
      storage: { uiLocale: { v: 1, locale: 'zh-CN' } }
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
          { onPress: () => storage.set('uiLocale', { v: 1, locale: 'en' }) },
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
      parkNext.tooltip?.split('\n').at(-1),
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

  test('W2-16: across all worker tests, every executed binary is strictly in {/usr/bin/pbcopy, /usr/bin/pbpaste, <Orca.app>/Contents/Resources/bin/orca} without shell and logs contain ZERO clipboard/draft content', () => {
    assert.ok(allRecordedCalls.length >= 20, 'expected recorded execFile calls from prior tests')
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
    }
    assert.ok(seenBinaries.has(PBCOPY_PATH), 'expected pbcopy to be exercised')
    assert.ok(seenBinaries.has(PBPASTE_PATH), 'expected pbpaste to be exercised')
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
    }
  })
})
