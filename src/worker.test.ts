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
import * as workerMain from './worker'
import {
  DEFAULT_PLUGIN_KEY,
  ORCA_OPEN_TIMEOUT_MS,
  PBCOPY_PATH,
  PBCOPY_TIMEOUT_MS,
  createWorker,
  resolveOrcaCliPath,
  type ExecFileChild,
  type ExecFileError,
  type ExecFileFn,
  type ExecFileOptions
} from './worker'
import type { DraftsData } from './model'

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
  tooltip?: string
}

type ExecBehavior =
  | { kind: 'ok' }
  | { kind: 'error'; error: ExecFileError }
  | { kind: 'stdin-error'; error: ExecFileError }

const DEFAULT_EXEC_PATH = '/Applications/Orca.app/Contents/MacOS/Orca'
const EXPECTED_CLI_PATH = '/Applications/Orca.app/Contents/Resources/bin/orca'
const DESKTOP_EXEC_PATH =
  '/Users/xuepengfei/Desktop/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper'
const DESKTOP_CLI_PATH = '/Users/xuepengfei/Desktop/Orca.app/Contents/Resources/bin/orca'

const ALLOWED_BINARIES = new Set<string>([PBCOPY_PATH, EXPECTED_CLI_PATH, DESKTOP_CLI_PATH])

// Collected across all tests for W-11 & W-12 global invariants.
const allRecordedCalls: RecordedCall[] = []
const allWorkerAudits: Array<{
  name: string
  host: MockHost
  expectedExternalWrites: number
  refusals: readonly MockHostRefusal[]
}> = []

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
} {
  const calls: RecordedCall[] = []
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
      queueMicrotask(() => {
        if (behavior.kind === 'ok') {
          callback(null, '', '')
        } else if (behavior.kind === 'error') {
          callback(behavior.error, '', '')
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

  return { execFile, calls }
}

function getStatusBarUpdates(host: MockHost): StatusBarUpdateParams[] {
  return host.callsOf('statusBar.update') as StatusBarUpdateParams[]
}

function getLatestStatusBar(host: MockHost): StatusBarUpdateParams {
  const updates = getStatusBarUpdates(host)
  assert.ok(updates.length > 0, 'expected at least one statusBar.update call')
  return updates[updates.length - 1]
}

async function waitForStatusBarCount(host: MockHost, expectedMin: number): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (getStatusBarUpdates(host).length >= expectedMin) {
      return
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(
    `Timed out waiting for ${expectedMin} statusBar.update calls (got ${getStatusBarUpdates(host).length})`
  )
}

function toJsonDrafts(drafts: DraftsData): JsonValue {
  return drafts as unknown as JsonValue
}

describe('On Deck worker (W-01 ~ W-13)', () => {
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
      expectedExternalWrites: 0,
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W-02: copy returns { ok: false } on exit 1, ENOENT, timeout, stdin error, and invalid payload with reason log and ZERO draft text', async () => {
    const secretDraft = 'TOP_SECRET_DRAFT_CONTENT_98765_中文秘密'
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
        expectedExternalWrites: 0,
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }

    // Invalid payload never throws and never invokes pbcopy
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
      expectedExternalWrites: 0,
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
      expectedExternalWrites: 0,
      refusals: [...worker.refusals]
    })
    await worker.deactivate()
  })

  test('W-04: copy explicitly sets LANG=en_US.UTF-8 and LC_CTYPE=UTF-8 even when missing or non-UTF-8 in env', async () => {
    // Case 1: process env completely lacks LANG and LC_CTYPE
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
      expectedExternalWrites: 0,
      refusals: [...worker1.refusals]
    })
    await worker1.deactivate()

    // Case 2: process env has non-UTF-8 locale values; worker must override them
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
      expectedExternalWrites: 0,
      refusals: [...worker2.refusals]
    })
    await worker2.deactivate()
  })

  test('W-05: status bar displays icon-only for empty/corrupt/read-error and "3 on deck" with latest-by-parkedAt 24-char preview', async () => {
    // 1) Empty storage (no drafts key)
    const hostEmpty = mockHost({ capabilities: ['storage:own'] })
    const workerEmpty = await mountWorker(
      createWorker({
        execFile: createExecDouble().execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN'
      }),
      { host: hostEmpty }
    )
    assert.deepEqual(getLatestStatusBar(hostEmpty), {
      id: 'count',
      icon: 'edit',
      text: '',
      tooltip: 'On Deck · 还没有停放的草稿\n点击打开 On Deck'
    })
    allWorkerAudits.push({
      name: 'W-05:empty',
      host: hostEmpty,
      expectedExternalWrites: 0,
      refusals: [...workerEmpty.refusals]
    })
    await workerEmpty.deactivate()

    // 2) 3 items (2 copied), plus 1 deleted item (excluded); latest by parkedAt != highest updatedAt
    const longLatestText =
      '检查 skills 目录的\n链接以后把 261209 文档里的待办全部整理成清单发给我😀'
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
          copiedAt: 3500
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
        getSystemLocale: () => 'zh-CN'
      }),
      { host: hostThree }
    )
    assert.deepEqual(getLatestStatusBar(hostThree), {
      id: 'count',
      icon: 'edit',
      text: '3 on deck',
      tooltip: '3 条草稿停放中\n最新：检查 skills 目录的 链接以后把 2612…\n点击打开 On Deck'
    })
    allWorkerAudits.push({
      name: 'W-05:three',
      host: hostThree,
      expectedExternalWrites: 0,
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
        getSystemLocale: () => 'zh-CN'
      }),
      { host: hostCorrupt }
    )
    assert.deepEqual(getLatestStatusBar(hostCorrupt), {
      id: 'count',
      icon: 'edit',
      text: '',
      tooltip: 'On Deck · 还没有停放的草稿\n点击打开 On Deck'
    })
    assert.deepEqual(hostCorrupt.data().storage, { drafts: { v: 99, bad: true } })
    allWorkerAudits.push({
      name: 'W-05:corrupt',
      host: hostCorrupt,
      expectedExternalWrites: 0,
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
        getSystemLocale: () => 'zh-CN'
      }),
      { host: hostErr }
    )
    assert.deepEqual(getLatestStatusBar(hostErr), {
      id: 'count',
      icon: 'edit',
      text: '',
      tooltip: 'On Deck · 还没有停放的草稿\n点击打开 On Deck'
    })
    allWorkerAudits.push({
      name: 'W-05:read-error',
      host: hostErr,
      expectedExternalWrites: 0,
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

    assert.equal(getLatestStatusBar(host).text, '')
    const initialUpdateCount = getStatusBarUpdates(host).length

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

    // Inline test panel sharing the same host simulates panel storage writes.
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
    await waitForStatusBarCount(host, initialUpdateCount + 1)
    assert.deepEqual(getLatestStatusBar(host), {
      id: 'count',
      icon: 'edit',
      text: '1 on deck',
      tooltip: '1 条草稿停放中\n最新：第一条停放草稿\n点击打开 On Deck'
    })

    const countAfter1 = getStatusBarUpdates(host).length
    await panel.press({ type: 'Button', text: 'write-2' })
    await waitForStatusBarCount(host, countAfter1 + 1)
    assert.deepEqual(getLatestStatusBar(host), {
      id: 'count',
      icon: 'edit',
      text: '2 on deck',
      tooltip: '2 条草稿停放中\n最新：第二条更新的草稿\n点击打开 On Deck'
    })

    const countAfter2 = getStatusBarUpdates(host).length
    await panel.press({ type: 'Button', text: 'write-0' })
    await waitForStatusBarCount(host, countAfter2 + 1)
    assert.deepEqual(getLatestStatusBar(host), {
      id: 'count',
      icon: 'edit',
      text: '',
      tooltip: 'On Deck · 还没有停放的草稿\n点击打开 On Deck'
    })

    // Exactly 3 panel-initiated storage.set calls, 0 worker writes
    allWorkerAudits.push({
      name: 'W-06',
      host,
      expectedExternalWrites: 3,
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
        getSystemLocale: () => 'zh-CN'
      }),
      { host }
    )

    const result = await worker.command('ondeck.open')
    assert.equal(result, undefined)
    assert.equal(double.calls.length, 1)

    const call = double.calls[0]
    assert.equal(call.file, EXPECTED_CLI_PATH)
    assert.deepEqual(call.args, ['plugin', 'open', DEFAULT_PLUGIN_KEY, '--panel', 'drafts', '--json'])
    assert.equal(call.options.timeout, ORCA_OPEN_TIMEOUT_MS)
    assert.equal('shell' in (call.options as Record<string, unknown>), false)

    const latest = getLatestStatusBar(host)
    assert.equal(latest.text, '1 on deck')
    assert.equal(latest.tooltip?.split('\n').at(-1), '点击打开 On Deck')

    allWorkerAudits.push({
      name: 'W-07:applications',
      host,
      expectedExternalWrites: 0,
      refusals: [...worker.refusals]
    })
    await worker.deactivate()

    // Also verify Electron Helper nested .app resolves outermost Orca.app CLI
    const doubleHelper = createExecDouble([{ kind: 'ok' }])
    const hostHelper = mockHost({ capabilities: ['storage:own'] })
    const workerHelper = await mountWorker(
      createWorker({
        execFile: doubleHelper.execFile,
        getExecPath: () => DESKTOP_EXEC_PATH,
        getSystemLocale: () => 'zh-CN'
      }),
      { host: hostHelper }
    )
    await workerHelper.command('ondeck.open')
    assert.equal(doubleHelper.calls.length, 1)
    assert.equal(doubleHelper.calls[0].file, DESKTOP_CLI_PATH)

    allWorkerAudits.push({
      name: 'W-07:helper',
      host: hostHelper,
      expectedExternalWrites: 0,
      refusals: [...workerHelper.refusals]
    })
    await workerHelper.deactivate()
  })

  test('W-08: command("ondeck.open") switches tooltip last line to fallback without throwing on missing .app, ENOENT, non-zero exit, or timeout', async () => {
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

      await worker.command('ondeck.open')
      assert.equal(double.calls.length, mode.expectExecCalled ? 1 : 0, `mode=${mode.label}`)
      assert.deepEqual(getLatestStatusBar(host), {
        id: 'count',
        icon: 'edit',
        text: '1 on deck',
        tooltip: '1 条草稿停放中\n最新：退路提示验证\n在右侧栏点 ✎ 标签打开 On Deck'
      })

      allWorkerAudits.push({
        name: `W-08:${mode.label}`,
        host,
        expectedExternalWrites: 0,
        refusals: [...worker.refusals]
      })
      await worker.deactivate()
    }
  })

  test('W-09: command("ondeck.open") retries on subsequent invocation and restores normal tooltip on success', async () => {
    const double = createExecDouble([
      { kind: 'error', error: { code: 1 } },
      { kind: 'ok' }
    ])
    const host = mockHost({ capabilities: ['storage:own'] })
    const worker = await mountWorker(
      createWorker({
        execFile: double.execFile,
        getExecPath: () => DEFAULT_EXEC_PATH,
        getSystemLocale: () => 'zh-CN'
      }),
      { host }
    )

    // 1st click fails -> fallback tooltip
    await worker.command('ondeck.open')
    assert.equal(double.calls.length, 1)
    assert.equal(
      getLatestStatusBar(host).tooltip,
      'On Deck · 还没有停放的草稿\n在右侧栏点 ✎ 标签打开 On Deck'
    )

    // 2nd click retries (not cached!) and succeeds -> normal tooltip restored
    await worker.command('ondeck.open')
    assert.equal(double.calls.length, 2)
    assert.equal(
      getLatestStatusBar(host).tooltip,
      'On Deck · 还没有停放的草稿\n点击打开 On Deck'
    )

    allWorkerAudits.push({
      name: 'W-09',
      host,
      expectedExternalWrites: 0,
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

    // Stub Intl.DateTimeFormat to verify default getSystemLocale() reads Intl locale.
    const OriginalDateTimeFormat = Intl.DateTimeFormat
    let fakeIntlLocale = 'zh-CN'
    ;(Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = function () {
      return {
        resolvedOptions: () => ({ locale: fakeIntlLocale })
      }
    }

    try {
      // zh-CN
      fakeIntlLocale = 'zh-CN'
      const doubleZh = createExecDouble([{ kind: 'error', error: { code: 1 } }])
      const hostZh = mockHost({ capabilities: ['storage:own'], storage: { drafts: twoDrafts } })
      const workerZh = await mountWorker(
        createWorker({ execFile: doubleZh.execFile, getExecPath: () => DEFAULT_EXEC_PATH }),
        { host: hostZh }
      )
      assert.deepEqual(getLatestStatusBar(hostZh), {
        id: 'count',
        icon: 'edit',
        text: '2 on deck',
        tooltip: '2 条草稿停放中\n最新：Check latest PR diff\n点击打开 On Deck'
      })
      await workerZh.command('ondeck.open')
      assert.equal(
        getLatestStatusBar(hostZh).tooltip,
        '2 条草稿停放中\n最新：Check latest PR diff\n在右侧栏点 ✎ 标签打开 On Deck'
      )
      allWorkerAudits.push({
        name: 'W-10:zh-CN',
        host: hostZh,
        expectedExternalWrites: 0,
        refusals: [...workerZh.refusals]
      })
      await workerZh.deactivate()

      // en-US
      fakeIntlLocale = 'en-US'
      const doubleEn = createExecDouble([{ kind: 'error', error: { code: 1 } }])
      const hostEn = mockHost({ capabilities: ['storage:own'], storage: { drafts: twoDrafts } })
      const workerEn = await mountWorker(
        createWorker({ execFile: doubleEn.execFile, getExecPath: () => DEFAULT_EXEC_PATH }),
        { host: hostEn }
      )
      assert.deepEqual(getLatestStatusBar(hostEn), {
        id: 'count',
        icon: 'edit',
        text: '2 on deck',
        tooltip: '2 drafts parked\nLatest: Check latest PR diff\nClick to open On Deck'
      })
      await workerEn.command('ondeck.open')
      assert.equal(
        getLatestStatusBar(hostEn).tooltip,
        '2 drafts parked\nLatest: Check latest PR diff\nClick the ✎ tab in the right sidebar to open On Deck'
      )
      allWorkerAudits.push({
        name: 'W-10:en-US',
        host: hostEn,
        expectedExternalWrites: 0,
        refusals: [...workerEn.refusals]
      })
      await workerEn.deactivate()

      // en-US empty state
      const hostEnEmpty = mockHost({ capabilities: ['storage:own'] })
      const workerEnEmpty = await mountWorker(
        createWorker({ execFile: createExecDouble().execFile, getExecPath: () => DEFAULT_EXEC_PATH }),
        { host: hostEnEmpty }
      )
      assert.deepEqual(getLatestStatusBar(hostEnEmpty), {
        id: 'count',
        icon: 'edit',
        text: '',
        tooltip: 'On Deck · No parked drafts yet\nClick to open On Deck'
      })
      allWorkerAudits.push({
        name: 'W-10:en-US-empty',
        host: hostEnEmpty,
        expectedExternalWrites: 0,
        refusals: [...workerEnEmpty.refusals]
      })
      await workerEnEmpty.deactivate()
    } finally {
      ;(Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = OriginalDateTimeFormat
    }
  })

  test('W-13: unknown command "ondeck.new" is rejected; only "ondeck.open" is registered', async () => {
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

    await assert.rejects(() => worker.command('ondeck.new'))
    assert.equal(double.calls.length, 0)

    // Registered command still works
    await worker.command('ondeck.open')
    assert.equal(double.calls.length, 1)

    allWorkerAudits.push({
      name: 'W-13',
      host,
      expectedExternalWrites: 0,
      refusals: [...worker.refusals]
    })
    await worker.deactivate()

    // Default module export activates and deactivates cleanly without spawning or writing storage
    const defaultHost = mockHost({ capabilities: ['storage:own'] })
    const defaultMounted = await mountWorker(workerMain, { host: defaultHost })
    assert.equal(getLatestStatusBar(defaultHost).id, 'count')
    assert.equal(getLatestStatusBar(defaultHost).text, '')
    await assert.rejects(() => defaultMounted.command('ondeck.new'))
    allWorkerAudits.push({
      name: 'W-13:default-export',
      host: defaultHost,
      expectedExternalWrites: 0,
      refusals: [...defaultMounted.refusals]
    })
    await defaultMounted.deactivate()
  })

  test('W-11: across all worker tests, ZERO storage writes by worker and ZERO refusals', () => {
    assert.ok(allWorkerAudits.length >= 10, 'expected audits from prior worker tests')

    const allowedWorkerMethods = new Set(['storage.get', 'statusBar.update'])
    for (const audit of allWorkerAudits) {
      assert.deepEqual(audit.refusals, [], `${audit.name} had worker refusals`)
      assert.deepEqual(audit.host.refusals, [], `${audit.name} had host refusals`)

      const storageSets = audit.host.callsOf('storage.set')
      const storageDeletes = audit.host.callsOf('storage.delete')
      assert.equal(
        storageSets.length,
        audit.expectedExternalWrites,
        `${audit.name} had unexpected storage.set calls`
      )
      assert.equal(storageDeletes.length, 0, `${audit.name} had unexpected storage.delete calls`)

      if (audit.expectedExternalWrites === 0) {
        for (const call of audit.host.calls) {
          assert.ok(
            allowedWorkerMethods.has(call.method),
            `${audit.name} called unexpected host method: ${call.method}`
          )
        }
      }
    }
  })

  test('W-12: across all worker tests, every executed binary is strictly in {/usr/bin/pbcopy, <Orca.app>/Contents/Resources/bin/orca} without shell', () => {
    assert.ok(allRecordedCalls.length >= 10, 'expected recorded execFile calls from prior tests')
    const seenBinaries = new Set<string>()
    for (const call of allRecordedCalls) {
      seenBinaries.add(call.file)
      assert.ok(ALLOWED_BINARIES.has(call.file), `unexpected binary executed: ${call.file}`)
      assert.notEqual((call.options as Record<string, unknown>).shell, true)
    }
    assert.ok(seenBinaries.has(PBCOPY_PATH), 'expected pbcopy to be exercised')
    assert.ok(seenBinaries.has(EXPECTED_CLI_PATH), 'expected Orca CLI to be exercised')
  })
})
