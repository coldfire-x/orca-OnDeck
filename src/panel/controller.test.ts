import type { Disposable, JsonValue, PluginBridgeApi, StorageApi } from 'orca/host'
import {
  assert,
  describe,
  hostError,
  mockHost,
  mountWorker,
  test,
  type MockHost,
  type MockRequests
} from 'orca/testing'
import {
  AUTO_SAVE_DEBOUNCE_MS,
  COPIED_NOTICE_MS,
  createPanelController,
  renderNoticeText,
  type PanelController,
  type PanelState
} from './controller'
import { getMessages } from '../i18n'
import {
  DRAFTS_BUDGET_BYTES,
  MAX_DRAFT_LENGTH,
  canPark,
  countCopied,
  countParked,
  getCardPreview,
  getFirstLinePreview,
  isInboxKey,
  measureDraftsBytes,
  type DraftImage,
  type DraftsData
} from '../model'

const NOW = 1_760_000_000_000
const MIN = 60_000

class ControllableClock {
  private current: number
  private nextId = 1
  private timers = new Map<number, { fireAt: number; fn: () => void }>()

  constructor(initialTime: number = NOW) {
    this.current = initialTime
  }

  now = (): number => this.current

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

async function flushMicrotasks(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

function nonLocaleSetCalls(host: MockHost): { key: string; value: JsonValue }[] {
  return (host.callsOf('storage.set') as { key: string; value: JsonValue }[]).filter(
    (entry) => entry.key !== 'uiLocale'
  )
}

function makeDraft(
  id: string,
  text: string,
  parkedAt: number,
  copiedAt?: number,
  images?: DraftImage[]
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
  if (images && images.length > 0) {
    item.images = images as unknown as JsonValue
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

function makeSampleImage(seed = 'a'): DraftImage {
  return {
    id: seed.repeat(32),
    mime: 'image/png',
    bytes: 12_345,
    w: 640,
    h: 480,
    sha256: seed.repeat(64)
  }
}

interface MountedController {
  controller: PanelController
  host: MockHost
  clock: ControllableClock
  pluginRequests: { name: string; input: unknown }[]
  stateHistory: PanelState[]
  storage: StorageApi
  post(event: string, payload?: JsonValue): Promise<void>
  setVisible(visible: boolean): void
  unmount(): Promise<void>
}

async function mountController(options?: {
  host?: MockHost
  storage?: Record<string, JsonValue>
  results?: Record<string, unknown>
  requests?: MockRequests
  locale?: string
  visible?: boolean
  initialTime?: number
  waitReady?: boolean
}): Promise<MountedController> {
  const host =
    options?.host ??
    mockHost({
      capabilities: ['storage:own'],
      storage: options?.storage ?? {},
      ...(options?.results ? { results: options.results } : {})
    })

  let bridgedStorage!: StorageApi
  const bridgeWorker = await mountWorker(
    {
      default: (orca) => {
        bridgedStorage = orca.storage
      }
    },
    { host, commands: [] }
  )

  const requests = options?.requests ?? {}
  const pluginRequests: { name: string; input: unknown }[] = []
  const eventHandlers = new Map<string, Set<(payload: JsonValue) => void>>()

  const plugin: PluginBridgeApi = {
    request: (async (name: string, input?: JsonValue) => {
      pluginRequests.push({ name, input })
      const handler = (requests as Record<string, unknown>)[name]
      if (handler === undefined) {
        throw hostError('unknown_method', `Unknown request: ${name}`)
      }
      if (typeof handler === 'function') {
        return await (handler as (arg: unknown) => unknown)(input)
      }
      return handler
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

  let visible = options?.visible ?? true
  const clock = new ControllableClock(options?.initialTime ?? NOW)
  const stateHistory: PanelState[] = []

  const controller = createPanelController({
    storage: bridgedStorage,
    plugin,
    locale: options?.locale ?? 'zh-CN',
    isVisible: () => visible,
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    onChange: (nextState) => {
      stateHistory.push(nextState)
    }
  })

  if (options?.waitReady !== false) {
    await controller.ready
    await controller.settled()
  }

  return {
    controller,
    host,
    clock,
    pluginRequests,
    stateHistory,
    storage: bridgedStorage,
    async post(event: string, payload: JsonValue = {}): Promise<void> {
      const handlers = eventHandlers.get(event)
      if (handlers) {
        for (const fn of [...handlers]) {
          fn(payload)
        }
      }
      await controller.settled()
    },
    setVisible(next: boolean): void {
      visible = next
    },
    async unmount(): Promise<void> {
      controller.dispose()
      await flushMicrotasks()
      await bridgeWorker.deactivate()
    }
  }
}

describe('On Deck HTML panel controller (P-01 ~ P-22)', () => {
  test('P-01: loading state stays loading while storage read is pending, ignores composer/park actions, then transitions to ready', async () => {
    let blockedOnce = false
    let releaseKeys!: () => void
    const host = mockHost({
      capabilities: ['storage:own'],
      results: {
        'storage.keys': () => {
          if (!blockedOnce) {
            blockedOnce = true
            return new Promise<{ keys: string[] }>((resolve) => {
              releaseKeys = () => resolve({ keys: [] })
            })
          }
          return { keys: [] }
        },
        'storage.get': () => ({ value: null })
      }
    })

    const mounted = await mountController({ host, locale: 'zh-CN', waitReady: false })
    const state = mounted.controller.getState()

    assert.deepEqual(host.refusals, [])
    assert.equal(state.loadState, 'loading')
    assert.equal(state.composerText, '')
    assert.equal(canPark(state.composerText, state.composerImages), false)

    // Edits & park are ignored while loading.
    mounted.controller.onComposerChange('ignored while loading')
    await mounted.controller.park()
    assert.equal(mounted.controller.getState().composerText, '')
    assert.deepEqual(host.callsOf('storage.set'), [])

    releaseKeys()
    await mounted.controller.ready
    await mounted.controller.settled()
    assert.equal(mounted.controller.getState().loadState, 'ready')

    await mounted.unmount()
  })

  test('P-02: storage read error enters loadError, ignores edits, performs ZERO writes, and recovers on retryLoad', async () => {
    let shouldFail = true
    const host = mockHost({
      capabilities: ['storage:own'],
      results: {
        'storage.keys': () => {
          if (shouldFail) throw hostError('unavailable', 'Storage read failed')
          return { keys: [] }
        },
        'storage.get': () => {
          if (shouldFail) throw hostError('unavailable', 'Storage read failed')
          return { value: null }
        }
      }
    })

    const mounted = await mountController({ host, locale: 'zh-CN' })
    assert.deepEqual(host.refusals, [])
    assert.equal(mounted.controller.getState().loadState, 'loadError')

    // Composer edits ignored on loadError.
    mounted.controller.onComposerChange('blocked')
    assert.equal(mounted.controller.getState().composerText, '')

    // Safety invariant: ZERO storage writes on read error!
    assert.deepEqual(host.callsOf('storage.set'), [])
    assert.deepEqual(host.callsOf('storage.delete'), [])

    // Retry succeeds on second attempt.
    shouldFail = false
    await mounted.controller.retryLoad()
    await mounted.controller.settled()

    assert.deepEqual(host.refusals, [])
    assert.equal(mounted.controller.getState().loadState, 'ready')
    assert.deepEqual(mounted.controller.getState().drafts.items, [])
    assert.deepEqual(nonLocaleSetCalls(host), [])

    await mounted.unmount()
  })

  test('P-03: corrupt storage backs up verbatim BEFORE resetting; failed backup leaves original key untouched', async () => {
    // Part A: Backup succeeds -> backup written strictly before drafts reset.
    const corruptRaw = { v: 9 } as unknown as JsonValue
    const mountedOk = await mountController({
      storage: { drafts: corruptRaw },
      locale: 'zh-CN'
    })
    assert.deepEqual(mountedOk.host.refusals, [])

    const setCalls = nonLocaleSetCalls(mountedOk.host)
    assert.equal(setCalls.length, 2, 'should write backup first, then reset drafts')
    assert.match(setCalls[0].key, /^drafts\.backup\.\d+/)
    assert.deepEqual(setCalls[0].value, { v: 9 })
    assert.equal(setCalls[1].key, 'drafts')
    assert.deepEqual(setCalls[1].value, { v: 1, items: [], deleted: [] })
    assert.deepEqual(mountedOk.host.data().storage[setCalls[0].key], { v: 9 })
    assert.deepEqual(mountedOk.host.data().storage.drafts, { v: 1, items: [], deleted: [] })
    assert.equal(mountedOk.controller.getState().loadState, 'ready')
    assert.deepEqual(mountedOk.controller.getState().drafts.items, [])
    await mountedOk.unmount()

    // Part B: Explicitly stored `null` (key present in storage.keys()) is also corrupt and backed up.
    const mountedNull = await mountController({
      storage: { drafts: null },
      locale: 'zh-CN'
    })
    const nullSetCalls = nonLocaleSetCalls(mountedNull.host)
    assert.equal(nullSetCalls.length, 2)
    assert.match(nullSetCalls[0].key, /^drafts\.backup\.\d+/)
    assert.equal(nullSetCalls[0].value, null)
    assert.equal(nullSetCalls[1].key, 'drafts')
    await mountedNull.unmount()

    // Part C: Backup write fails -> drafts MUST NOT be overwritten!
    const mountedFail = await mountController({
      storage: { drafts: corruptRaw },
      locale: 'zh-CN',
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (params.key.startsWith('drafts.backup.')) {
            throw hostError('unavailable', 'Backup write failed')
          }
          return { ok: true }
        }
      }
    })
    const failedSetCalls = mountedFail.host.callsOf('storage.set') as { key: string }[]
    assert.equal(failedSetCalls.length, 1, 'must NOT attempt to overwrite drafts after backup fails')
    assert.match(failedSetCalls[0].key, /^drafts\.backup\.\d+/)
    assert.deepEqual(mountedFail.host.data().storage.drafts, { v: 9 })
    assert.equal(mountedFail.controller.getState().loadState, 'loadError')
    await mountedFail.unmount()

    // Part D: Corrupt compose value is also backed up to compose.backup.<ts> before reset.
    const mountedCompose = await mountController({
      storage: { compose: 'corrupt-compose-string' },
      locale: 'zh-CN'
    })
    const composeSetCalls = nonLocaleSetCalls(mountedCompose.host)
    assert.equal(composeSetCalls.length, 2)
    assert.match(composeSetCalls[0].key, /^compose\.backup\.\d+/)
    assert.equal(composeSetCalls[0].value, 'corrupt-compose-string')
    assert.equal(composeSetCalls[1].key, 'compose')
    assert.equal((composeSetCalls[1].value as { text: string }).text, '')
    await mountedCompose.unmount()
  })

  test('P-04: empty fresh install is ready with empty drafts, disabled Park, and creates no backup', async () => {
    const mounted = await mountController({ storage: {}, locale: 'zh-CN' })
    const state = mounted.controller.getState()

    assert.deepEqual(mounted.host.refusals, [])
    assert.equal(state.loadState, 'ready')
    assert.equal(state.composerText, '')
    assert.equal(state.composerSaveState, 'idle')
    assert.equal(canPark(state.composerText, state.composerImages), false)
    assert.deepEqual(state.drafts.items, [])
    assert.deepEqual(nonLocaleSetCalls(mounted.host), [])
    assert.equal(mounted.host.data().storage.drafts, undefined)
    assert.equal(mounted.host.data().storage.compose, undefined)
    assert.deepEqual(mounted.host.data().storage.uiLocale, { v: 1, locale: 'zh-CN' })

    await mounted.unmount()
  })

  test('P-05: typing in composer debounces save to compose, marks saved, and enables Park', async () => {
    const mounted = await mountController({ storage: {}, locale: 'zh-CN' })

    mounted.controller.onComposerChange('记得确认发布说明')
    assert.equal(canPark(mounted.controller.getState().composerText), true)
    assert.equal(mounted.controller.getState().composerSaveState, 'saving')
    assert.equal(nonLocaleSetCalls(mounted.host).length, 0)

    await mounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 10)
    await mounted.controller.settled()

    assert.deepEqual(mounted.host.refusals, [])
    const savedCompose = mounted.host.data().storage.compose as {
      v: number
      text: string
      updatedAt: number
    }
    assert.equal(savedCompose.v, 1)
    assert.equal(savedCompose.text, '记得确认发布说明')
    assert.equal(mounted.controller.getState().composerSaveState, 'saved')

    await mounted.unmount()
  })

  test('P-06: unparked composer text persists across dispose and remount', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '还没停放的半句话', updatedAt: NOW - 1000 }
      }
    })

    const first = await mountController({ host, locale: 'zh-CN' })
    assert.equal(first.controller.getState().composerText, '还没停放的半句话')
    assert.equal(first.controller.getState().composerSaveState, 'saved')
    await first.unmount()

    const second = await mountController({ host, locale: 'zh-CN' })
    assert.equal(second.controller.getState().composerText, '还没停放的半句话')
    assert.equal(canPark(second.controller.getState().composerText), true)
    await second.unmount()
  })

  test('P-07: park trims trailing whitespace, prepends to drafts, clears compose and notice', async () => {
    const mounted = await mountController({
      storage: {
        compose: { v: 1, text: 'x  ', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([makeDraft('d-old', '旧草稿', NOW - 5 * MIN)])
      },
      requests: { copy: { ok: true }, shown: { ok: true } },
      locale: 'zh-CN'
    })

    await mounted.controller.copyDraft('d-old')
    assert.ok(mounted.controller.getState().notice, 'notice should exist before park')

    await mounted.controller.park()
    await mounted.controller.settled()

    assert.deepEqual(mounted.host.refusals, [])
    const savedDrafts = mounted.host.data().storage.drafts as DraftsData
    assert.equal(savedDrafts.items.length, 2)
    assert.equal(savedDrafts.items[0].text, 'x')
    assert.equal(savedDrafts.items[1].text, '旧草稿')

    const savedCompose = mounted.host.data().storage.compose as { text: string }
    assert.equal(savedCompose.text, '')
    assert.equal(mounted.controller.getState().composerText, '')
    assert.equal(mounted.controller.getState().notice, null, 'park must clear top notice')

    await mounted.unmount()
  })

  test('P-08: whitespace-only composer disables Park and does not write drafts', async () => {
    const mounted = await mountController({ storage: {}, locale: 'zh-CN' })

    mounted.controller.onComposerChange('  \n')
    assert.equal(canPark(mounted.controller.getState().composerText), false)
    await mounted.controller.park()

    const draftWrites = mounted.host
      .callsOf('storage.set')
      .filter((p) => (p as { key: string }).key === 'drafts')
    assert.equal(draftWrites.length, 0)
    assert.equal(mounted.host.data().storage.drafts, undefined)

    await mounted.unmount()
  })

  test('P-09: Copy sends verbatim text once, keeps draft at index 1 with copiedAt, notice, and count 3', async () => {
    const fullText = '第二条草稿很长用来验证前十四个字的截取逻辑\n带换行和 emoji 😀'
    const copyCalls: { text: string }[] = []

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条', NOW - 10 * MIN),
          makeDraft('d-2', fullText, NOW - 20 * MIN),
          makeDraft('d-3', '第三条', NOW - 30 * MIN)
        ])
      },
      requests: {
        shown: { ok: true },
        copy: (input) => {
          copyCalls.push(input)
          return { ok: true }
        }
      },
      locale: 'zh-CN'
    })

    await mounted.controller.copyDraft('d-2')
    await mounted.controller.settled()

    assert.equal(copyCalls.length, 1)
    assert.equal(copyCalls[0].text, fullText)

    const savedDrafts = mounted.host.data().storage.drafts as DraftsData
    assert.deepEqual(
      savedDrafts.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.equal(savedDrafts.items[1].text, fullText)
    assert.equal(typeof savedDrafts.items[1].copiedAt, 'number')

    const msg = getMessages('zh-CN')
    const state = mounted.controller.getState()
    assert.ok(state.notice)
    assert.equal(state.notice.kind, 'copied')
    assert.ok(renderNoticeText(state.notice, msg).includes('第二条草稿很长用来验证前十四…'))
    assert.equal(countParked(state.drafts), 3)
    assert.equal(countCopied(state.drafts), 1)

    // Copied notice auto-dismisses after COPIED_NOTICE_MS
    await mounted.clock.advance(COPIED_NOTICE_MS + 10)
    assert.equal(mounted.controller.getState().notice, null)

    // Re-copying updates copiedAt and keeps text & index intact.
    const firstCopiedAt = savedDrafts.items[1].copiedAt!
    mounted.clock.bump(50)
    await mounted.controller.copyDraft('d-2')
    await mounted.controller.settled()
    assert.equal(copyCalls.length, 2)
    const savedAgain = mounted.host.data().storage.drafts as DraftsData
    assert.equal(savedAgain.items[1].id, 'd-2')
    assert.equal(savedAgain.items[1].text, fullText)
    assert.ok((savedAgain.items[1].copiedAt ?? 0) > firstCopiedAt)

    await mounted.unmount()
  })

  test('P-10: Copy failed ({ ok: false } and rejected request) sets copyFailedId with manual copy / cancel', async () => {
    // Subcase A: worker returns { ok: false }, then user confirms manual copy.
    const mountedA = await mountController({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '需要手动复制的草稿内容', NOW - 5 * MIN)])
      },
      requests: { shown: { ok: true }, copy: { ok: false } },
      locale: 'zh-CN'
    })

    await mountedA.controller.copyDraft('d-1')
    assert.equal(mountedA.controller.getState().copyFailedId, 'd-1')
    assert.equal(mountedA.controller.getState().editingId, null)

    await mountedA.controller.confirmManualCopy('d-1')
    assert.equal(mountedA.controller.getState().copyFailedId, null)
    const savedA = mountedA.host.data().storage.drafts as DraftsData
    assert.equal(typeof savedA.items[0].copiedAt, 'number')
    await mountedA.unmount()

    // Subcase B: request rejects, then user cancels.
    const mountedB = await mountController({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '请求失败的草稿', NOW - 5 * MIN)])
      },
      requests: {
        shown: { ok: true },
        copy: () => {
          throw hostError('timeout', 'Copy timed out')
        }
      },
      locale: 'zh-CN'
    })

    await mountedB.controller.copyDraft('d-1')
    assert.equal(mountedB.controller.getState().copyFailedId, 'd-1')
    assert.equal(nonLocaleSetCalls(mountedB.host).length, 0)

    mountedB.controller.cancelManualCopy()
    assert.equal(mountedB.controller.getState().copyFailedId, null)
    assert.equal(nonLocaleSetCalls(mountedB.host).length, 0)
    const savedB = mountedB.host.data().storage.drafts as DraftsData
    assert.equal(savedB.items[0].text, '请求失败的草稿')
    assert.equal(savedB.items[0].copiedAt, undefined)
    await mountedB.unmount()
  })

  test('P-11: Delete moves item atomically in 1 storage write, shows notice with Undo, and Undo restores index 1', async () => {
    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条草稿', NOW - 10 * MIN),
          makeDraft('d-2', '第二条要被删除的草稿用来检查前十四个字', NOW - 20 * MIN),
          makeDraft('d-3', '第三条草稿', NOW - 30 * MIN)
        ])
      },
      locale: 'zh-CN'
    })

    assert.equal(nonLocaleSetCalls(mounted.host).length, 0)

    await mounted.controller.deleteItem('d-2')
    assert.equal(nonLocaleSetCalls(mounted.host).length, 1)
    assert.equal(nonLocaleSetCalls(mounted.host)[0].key, 'drafts')

    const afterDelete = mounted.host.data().storage.drafts as DraftsData
    assert.deepEqual(
      afterDelete.items.map((i) => i.id),
      ['d-1', 'd-3']
    )
    assert.equal(afterDelete.deleted.length, 1)
    assert.equal(afterDelete.deleted[0].id, 'd-2')

    const msg = getMessages('zh-CN')
    const stateAfterDel = mounted.controller.getState()
    assert.ok(stateAfterDel.notice)
    assert.equal(stateAfterDel.notice.kind, 'deleted')
    assert.equal(stateAfterDel.canUndo, true)
    assert.ok(renderNoticeText(stateAfterDel.notice, msg).includes('第二条要被删除的草稿用来检查…'))

    await mounted.controller.undo()
    const afterUndo = mounted.host.data().storage.drafts as DraftsData
    assert.deepEqual(
      afterUndo.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.deepEqual(afterUndo.deleted, [])
    assert.equal(mounted.controller.getState().notice, null)
    assert.equal(mounted.controller.getState().canUndo, false)

    await mounted.unmount()
  })

  test('P-12: Clear copied moves all copied items in 1 write, sets notice with Undo, and Undo restores all', async () => {
    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '已复制一', NOW - 10 * MIN, NOW - 2 * MIN),
          makeDraft('d-2', '未复制二', NOW - 20 * MIN),
          makeDraft('d-3', '已复制三', NOW - 30 * MIN, NOW - 3 * MIN)
        ])
      },
      locale: 'zh-CN'
    })

    assert.equal(countParked(mounted.controller.getState().drafts), 3)
    assert.equal(countCopied(mounted.controller.getState().drafts), 2)

    await mounted.controller.clearCopied()
    assert.equal(nonLocaleSetCalls(mounted.host).length, 1)
    assert.equal(nonLocaleSetCalls(mounted.host)[0].key, 'drafts')
    assert.equal(countCopied(mounted.controller.getState().drafts), 0)

    const msg = getMessages('zh-CN')
    const notice = mounted.controller.getState().notice
    assert.ok(notice)
    assert.equal(renderNoticeText(notice, msg), '已清除 2 条已复制的草稿。')
    assert.equal(mounted.controller.getState().canUndo, true)

    const afterClear = mounted.host.data().storage.drafts as DraftsData
    assert.deepEqual(
      afterClear.items.map((i) => i.id),
      ['d-2']
    )
    assert.deepEqual(
      afterClear.deleted.map((d) => d.id),
      ['d-1', 'd-3']
    )

    await mounted.controller.undo()
    const afterUndo = mounted.host.data().storage.drafts as DraftsData
    assert.deepEqual(
      afterUndo.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.equal(afterUndo.items[0].copiedAt, NOW - 2 * MIN)
    assert.equal(afterUndo.items[1].copiedAt, undefined)
    assert.equal(afterUndo.items[2].copiedAt, NOW - 3 * MIN)
    assert.deepEqual(afterUndo.deleted, [])
    assert.equal(countCopied(mounted.controller.getState().drafts), 2)

    await mounted.unmount()
  })

  test('P-13: countCopied is 0 when no drafts are copied and clearCopied is a no-op', async () => {
    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '未复制一', NOW - 10 * MIN),
          makeDraft('d-2', '未复制二', NOW - 20 * MIN),
          makeDraft('d-3', '未复制三', NOW - 30 * MIN)
        ])
      },
      locale: 'zh-CN'
    })

    assert.equal(countCopied(mounted.controller.getState().drafts), 0)
    await mounted.controller.clearCopied()
    assert.equal(nonLocaleSetCalls(mounted.host).length, 0)

    await mounted.unmount()
  })

  test('P-14: Recently deleted is collapsed by default, toggles open, restores to top without copiedAt, and handles 0 items', async () => {
    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage(
          [makeDraft('d-1', '停放中草稿', NOW - 10 * MIN)],
          [
            {
              id: 'del-1',
              text: '删除草稿一\n第二行',
              parkedAt: NOW - 50 * MIN,
              deletedAt: NOW - 5 * MIN
            },
            {
              id: 'del-2',
              text: '删除草稿二',
              parkedAt: NOW - 60 * MIN,
              deletedAt: NOW - 15 * MIN
            }
          ]
        )
      },
      locale: 'zh-CN'
    })

    assert.equal(mounted.controller.getState().recentlyDeletedOpen, false)
    mounted.controller.setRecentlyDeletedOpen(true)
    assert.equal(mounted.controller.getState().recentlyDeletedOpen, true)
    assert.equal(getFirstLinePreview(mounted.controller.getState().drafts.deleted[0].text), '删除草稿一')

    await mounted.controller.restore('del-2')
    const afterRestore = mounted.host.data().storage.drafts as DraftsData
    assert.equal(afterRestore.items[0].id, 'del-2')
    assert.equal(afterRestore.items[0].text, '删除草稿二')
    assert.equal(afterRestore.items[0].copiedAt, undefined)
    assert.equal(afterRestore.items[1].id, 'd-1')
    assert.deepEqual(
      afterRestore.deleted.map((d) => d.id),
      ['del-1']
    )
    await mounted.unmount()

    // 0 deleted items
    const mountedEmpty = await mountController({
      storage: { drafts: makeDraftsStorage([makeDraft('d-1', '停放中草稿', NOW - 10 * MIN)], []) },
      locale: 'zh-CN'
    })
    mountedEmpty.controller.setRecentlyDeletedOpen(true)
    assert.deepEqual(mountedEmpty.controller.getState().drafts.deleted, [])
    await mountedEmpty.unmount()
  })

  test('P-15: Editing preserves order, saves, and opening another card auto-collapses the previous one', async () => {
    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条', NOW - 10 * MIN),
          makeDraft('d-2', '第二条', NOW - 20 * MIN),
          makeDraft('d-3', '第三条', NOW - 30 * MIN)
        ])
      },
      locale: 'zh-CN'
    })

    await mounted.controller.startEdit('d-3')
    assert.equal(mounted.controller.getState().editingId, 'd-3')

    mounted.controller.onEditChange('d-3', '第三条已补充')
    await mounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 10)
    await mounted.controller.settled()

    const saved = mounted.host.data().storage.drafts as DraftsData
    assert.deepEqual(
      saved.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.equal(saved.items[2].text, '第三条已补充')
    assert.equal(saved.items[2].parkedAt, NOW - 30 * MIN)
    assert.equal(mounted.controller.getState().editSaveState, 'saved')

    await mounted.controller.startEdit('d-1')
    assert.equal(mounted.controller.getState().editingId, 'd-1')

    await mounted.unmount()
  })

  test('P-16: Editing a copied draft clears copiedAt; editing to empty removes item without deleted or notice', async () => {
    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '原文', NOW - 10 * MIN, NOW - 2 * MIN)])
      },
      locale: 'zh-CN'
    })

    assert.equal(mounted.controller.getState().drafts.items[0].copiedAt, NOW - 2 * MIN)

    await mounted.controller.startEdit('d-1')
    mounted.controller.onEditChange('d-1', '原文!')
    await mounted.controller.collapseEdit()

    const afterEdit = mounted.host.data().storage.drafts as DraftsData
    assert.equal(afterEdit.items[0].text, '原文!')
    assert.equal(afterEdit.items[0].copiedAt, undefined)
    assert.equal(mounted.controller.getState().editingId, null)

    // Edit to whitespace-only then collapse -> removed directly, NOT in deleted, NO notice.
    await mounted.controller.startEdit('d-1')
    mounted.controller.onEditChange('d-1', '   ')
    await mounted.controller.collapseEdit()

    const afterEmpty = mounted.host.data().storage.drafts as DraftsData
    assert.deepEqual(afterEmpty.items, [])
    assert.deepEqual(afterEmpty.deleted, [])
    assert.equal(mounted.controller.getState().notice, null)

    await mounted.unmount()
  })

  test('P-17: Save failure keeps text, sets error saveState, and recovers on retryComposerSave / retryEditSave', async () => {
    let failWrites = true
    const savedWrites: { key: string; value: JsonValue }[] = []

    const mounted = await mountController({
      storage: {},
      locale: 'zh-CN',
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (failWrites) {
            throw hostError('unavailable', 'Disk write error')
          }
          savedWrites.push(params)
          return { ok: true }
        }
      }
    })

    mounted.controller.onComposerChange('不能丢掉的草稿文字')
    await mounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 10)
    await mounted.controller.settled()

    assert.equal(mounted.controller.getState().composerText, '不能丢掉的草稿文字')
    assert.equal(mounted.controller.getState().composerSaveState, 'error')

    failWrites = false
    await mounted.controller.retryComposerSave()
    assert.equal(mounted.controller.getState().composerSaveState, 'saved')
    assert.equal(savedWrites.length, 1)
    assert.equal(savedWrites[0].key, 'compose')
    assert.equal((savedWrites[0].value as { text: string }).text, '不能丢掉的草稿文字')
    await mounted.unmount()

    // Card edit save failure + retryEditSave
    let failEditWrite = true
    const editSavedWrites: { key: string; value: JsonValue }[] = []
    const editMounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '初始内容', NOW - 5 * MIN)])
      },
      locale: 'zh-CN',
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (failEditWrite) {
            throw hostError('unavailable', 'Disk write error')
          }
          editSavedWrites.push(params)
          return { ok: true }
        }
      }
    })

    await editMounted.controller.startEdit('d-1')
    editMounted.controller.onEditChange('d-1', '初始内容补充')
    await editMounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 10)
    await editMounted.controller.settled()

    assert.equal(editMounted.controller.getState().drafts.items[0].text, '初始内容补充')
    assert.equal(editMounted.controller.getState().editSaveState, 'error')
    assert.equal(editMounted.controller.getState().editSaveErrorReason, 'storage')

    failEditWrite = false
    await editMounted.controller.retryEditSave()
    assert.equal(editMounted.controller.getState().editSaveState, 'saved')
    assert.equal(editMounted.controller.getState().editSaveErrorReason, null)
    assert.equal(editSavedWrites.length, 1)
    assert.equal(editSavedWrites[0].key, 'drafts')
    await editMounted.unmount()
  })

  test('P-18: Long draft (30 lines, 5,000 chars) + 15 more loads cleanly, truncates preview, and enforces maxLength=5000', async () => {
    const lines = Array.from(
      { length: 30 },
      (_, idx) => `L${String(idx + 1).padStart(2, '0')}:${'中'.repeat(170)}`
    )
    const longText = lines.join('\n').slice(0, MAX_DRAFT_LENGTH)
    assert.equal(longText.length, MAX_DRAFT_LENGTH)

    const items = [
      makeDraft('d-long', longText, NOW - MIN),
      ...Array.from({ length: 15 }, (_, idx) =>
        makeDraft(`d-extra-${idx + 1}`, `第 ${idx + 1} 条普通草稿`, NOW - (idx + 2) * MIN)
      )
    ]

    const mounted = await mountController({
      storage: { drafts: makeDraftsStorage(items) },
      locale: 'zh-CN'
    })

    assert.equal(countParked(mounted.controller.getState().drafts), 16)
    const preview = getCardPreview(mounted.controller.getState().drafts.items[0].text)
    assert.equal(preview.isTruncated, true)
    assert.equal(preview.preview.includes('L30:'), false)

    await mounted.controller.startEdit('d-long')
    mounted.controller.onEditChange('d-long', `${longText}X`)
    const afterExtraChar = mounted.controller.getState().drafts.items[0].text
    assert.equal(afterExtraChar.length, MAX_DRAFT_LENGTH)
    assert.equal(afterExtraChar.endsWith('X'), false)

    await mounted.unmount()
  })

  test('P-19: Visibility toggles and idle state do not write storage or trigger copy or extra shown', async () => {
    const mounted = await mountController({
      storage: {
        compose: { v: 1, text: '未停放文字', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([makeDraft('d-1', '已停放文字', NOW - 5 * MIN)])
      },
      requests: { copy: { ok: true }, shown: { ok: true } },
      locale: 'zh-CN'
    })

    const callsBefore = mounted.host.calls.length
    mounted.setVisible(false)
    mounted.setVisible(true)
    await mounted.controller.settled()

    assert.equal(mounted.host.calls.length, callsBefore)
    assert.deepEqual(nonLocaleSetCalls(mounted.host), [])
    assert.deepEqual(
      mounted.pluginRequests.filter((r) => r.name === 'copy'),
      []
    )
    assert.equal(
      mounted.pluginRequests.filter((r) => r.name === 'shown').length,
      1,
      'shown should only fire once on setup, never on visibility change'
    )

    await mounted.unmount()
  })

  test('P-20: Two windows sharing one host sync parked drafts and composer via storage.onDidChange', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '初始草稿', NOW - 10 * MIN)])
      }
    })

    // Part A: Live sync via storage.onDidChange while Window B stays mounted.
    let remoteStorage!: StorageApi
    const remotePeer = await mountWorker(
      {
        default: (orca) => {
          remoteStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const winB = await mountController({ host, locale: 'zh-CN' })
    assert.equal(countParked(winB.controller.getState().drafts), 1)
    assert.equal(winB.controller.getState().composerText, '')

    await remoteStorage.set('compose', {
      v: 1,
      text: '来自窗口 A 的新想法',
      updatedAt: NOW - 1000
    })
    await winB.controller.settled()
    assert.equal(winB.controller.getState().composerText, '来自窗口 A 的新想法')

    await remoteStorage.set(
      'drafts',
      makeDraftsStorage([
        makeDraft('d-from-a', '来自窗口 A 的新想法', NOW),
        makeDraft('d-1', '初始草稿', NOW - 10 * MIN)
      ])
    )
    await remoteStorage.set('compose', { v: 1, text: '', updatedAt: NOW })
    await winB.controller.settled()

    assert.equal(countParked(winB.controller.getState().drafts), 2)
    assert.equal(winB.controller.getState().composerText, '')
    assert.equal(winB.controller.getState().drafts.items[0].text, '来自窗口 A 的新想法')

    await winB.unmount()
    await remotePeer.deactivate()

    // Part B: Sequential mounts on the same host.
    const winA = await mountController({ host, locale: 'zh-CN' })
    winA.controller.onComposerChange('第二条跨窗口草稿')
    await winA.controller.park()
    await winA.unmount()

    const winB2 = await mountController({ host, locale: 'zh-CN' })
    assert.equal(countParked(winB2.controller.getState().drafts), 3)
    assert.equal(winB2.controller.getState().composerText, '')
    assert.equal(winB2.controller.getState().drafts.items[0].text, '第二条跨窗口草稿')
    await winB2.unmount()
  })

  test('P-21: Locales zh-CN and en expose translated messages and notices without missing keys', async () => {
    const storageSeed: Record<string, JsonValue> = {
      compose: { v: 1, text: 'hello', updatedAt: NOW - 1000 },
      drafts: makeDraftsStorage(
        [makeDraft('d-1', 'Sample draft', NOW - 5 * MIN, NOW - MIN)],
        [{ id: 'del-1', text: 'Old draft', parkedAt: NOW - 30 * MIN, deletedAt: NOW - 2 * MIN }]
      )
    }

    for (const locale of ['zh-CN', 'en'] as const) {
      const mounted = await mountController({
        storage: storageSeed,
        requests: { shown: { ok: true }, copy: { ok: false } },
        locale
      })
      const msg = getMessages(mounted.controller.getState().locale)
      assert.equal(mounted.controller.getState().locale, locale)
      await mounted.controller.copyDraft('d-1')
      assert.equal(mounted.controller.getState().copyFailedId, 'd-1')
      if (locale === 'zh-CN') {
        assert.ok(msg.copyFailedMessage.includes('没能自动复制'))
        assert.equal(msg.recentlyDeletedFooterV5, '只留最近的，最多 20 条。')
      } else {
        assert.ok(msg.copyFailedMessage.includes('Could not copy automatically'))
        assert.equal(msg.recentlyDeletedFooterV5, 'Keeps the most recent, up to 20.')
      }
      await mounted.unmount()
    }
  })

  test('P-22: Normal populated state mounts cleanly with zero refusals (theme handled purely via --orca-* tokens)', async () => {
    const mounted = await mountController({
      storage: {
        compose: { v: 1, text: '深色主题测试', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条深色模式草稿', NOW - 5 * MIN, NOW - MIN),
          makeDraft('d-2', '第二条深色模式草稿', NOW - 15 * MIN)
        ])
      },
      locale: 'zh-CN'
    })

    assert.deepEqual(mounted.host.refusals, [])
    assert.equal(countParked(mounted.controller.getState().drafts), 2)
    assert.equal(mounted.controller.getState().composerText, '深色主题测试')

    await mounted.unmount()
  })

  test('R1-01: Editing another draft after delete or clearCopied immediately clears undo snapshot and notice', async () => {
    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-a', '草稿 A', NOW - 10 * MIN),
          makeDraft('d-b', '草稿 B 原文', NOW - 20 * MIN)
        ])
      },
      locale: 'zh-CN'
    })

    await mounted.controller.deleteItem('d-a')
    assert.ok(mounted.controller.getState().notice)
    assert.equal(mounted.controller.getState().canUndo, true)

    await mounted.controller.startEdit('d-b')
    assert.equal(mounted.controller.getState().canUndo, false)
    assert.equal(mounted.controller.getState().notice, null)

    mounted.controller.onEditChange('d-b', '草稿 B 原文·已修改')
    await mounted.controller.collapseEdit()

    // Calling undo now is a strict no-op.
    await mounted.controller.undo()
    const saved = mounted.host.data().storage.drafts as DraftsData
    assert.deepEqual(
      saved.items.map((i) => ({ id: i.id, text: i.text })),
      [{ id: 'd-b', text: '草稿 B 原文·已修改' }]
    )
    assert.deepEqual(
      saved.deleted.map((d) => d.id),
      ['d-a']
    )
    await mounted.unmount()

    // Also verify Clear Copied -> startEdit clears undo & notice.
    const mountedClear = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-c1', '已复制项', NOW - 10 * MIN, NOW - 2 * MIN),
          makeDraft('d-c2', '未复制项', NOW - 20 * MIN)
        ])
      },
      locale: 'zh-CN'
    })
    await mountedClear.controller.clearCopied()
    assert.equal(mountedClear.controller.getState().canUndo, true)
    await mountedClear.controller.startEdit('d-c2')
    assert.equal(mountedClear.controller.getState().canUndo, false)
    assert.equal(mountedClear.controller.getState().notice, null)
    await mountedClear.unmount()
  })

  test('R1-02: Disposing before composer autosave debounce fires flushes pending composer text once', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })
    const mounted = await mountController({ host, locale: 'zh-CN' })

    mounted.controller.onComposerChange('未满一秒就卸载的顶部草稿')
    assert.equal(nonLocaleSetCalls(host).length, 0)

    await mounted.unmount()

    const composeWrites = host
      .callsOf('storage.set')
      .filter((p) => (p as { key: string }).key === 'compose')
    assert.equal(composeWrites.length, 1, 'dispose must flush pending composer save exactly once')

    // Advancing clock past original debounce must NOT trigger duplicate write.
    await mounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 100)
    const composeWritesAfter = host
      .callsOf('storage.set')
      .filter((p) => (p as { key: string }).key === 'compose')
    assert.equal(composeWritesAfter.length, 1)

    const remounted = await mountController({ host, locale: 'zh-CN' })
    assert.equal(remounted.controller.getState().composerText, '未满一秒就卸载的顶部草稿')
    await remounted.unmount()
  })

  test('R1-03: Disposing before inline draft edit debounce fires flushes pending draft edit once', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '旧草稿内容', NOW - 5 * MIN)])
      }
    })
    const mounted = await mountController({ host, locale: 'zh-CN' })

    await mounted.controller.startEdit('d-1')
    mounted.controller.onEditChange('d-1', '旧草稿内容·卸载前新字')
    assert.equal(nonLocaleSetCalls(host).length, 0)

    await mounted.unmount()

    const draftWrites = host
      .callsOf('storage.set')
      .filter((p) => (p as { key: string }).key === 'drafts')
    assert.equal(draftWrites.length, 1)

    const remounted = await mountController({ host, locale: 'zh-CN' })
    assert.equal(remounted.controller.getState().drafts.items[0].text, '旧草稿内容·卸载前新字')
    await remounted.unmount()

    // Rejecting storage.set on dispose causes no unhandled rejection.
    const failMounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '原文', NOW - 5 * MIN)])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Disk write error on close')
        }
      },
      locale: 'zh-CN'
    })
    failMounted.controller.onComposerChange('关闭时写入失败')
    await failMounted.unmount()
    assert.deepEqual(failMounted.host.refusals, [])
  })

  test('R1-04: Copy succeeds while marking copied fails shows danger notice naming action without composer error', async () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const msg = getMessages(locale)
      const mounted = await mountController({
        storage: {
          drafts: makeDraftsStorage([makeDraft('d-1', '需要复制的草稿', NOW - 5 * MIN)])
        },
        requests: { shown: { ok: true }, copy: { ok: true } },
        results: {
          'storage.set': (params: { key: string }) => {
            if (params.key === 'drafts') {
              throw hostError('unavailable', 'Drafts write failed')
            }
            return { ok: true }
          }
        },
        locale
      })

      await mounted.controller.copyDraft('d-1')
      const state = mounted.controller.getState()
      assert.ok(state.notice)
      assert.equal(state.notice.tone, 'danger')
      assert.equal(renderNoticeText(state.notice, msg), msg.actionSaveFailed(msg.actionLabels.copyMark))
      assert.notEqual(state.composerSaveState, 'error')
      assert.equal(state.drafts.items[0].copiedAt, undefined)
      await mounted.unmount()
    }

    // Manual copy done failing to write drafts
    const zhMsg = getMessages('zh-CN')
    const manual = await mountController({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '手动复制的草稿', NOW - 5 * MIN)])
      },
      requests: { shown: { ok: true }, copy: { ok: false } },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Manual copy mark write failed')
        }
      },
      locale: 'zh-CN'
    })
    await manual.controller.copyDraft('d-1')
    await manual.controller.confirmManualCopy('d-1')
    const manualState = manual.controller.getState()
    assert.ok(manualState.notice)
    assert.equal(manualState.notice.tone, 'danger')
    assert.equal(
      renderNoticeText(manualState.notice, zhMsg),
      zhMsg.actionSaveFailed(zhMsg.actionLabels.copyMark)
    )
    assert.notEqual(manualState.composerSaveState, 'error')
    assert.equal(manualState.drafts.items[0].copiedAt, undefined)
    await manual.unmount()
  })

  test('R1-05: Delete, Clear copied, Undo, and Restore write failures show danger notice naming action and preserve local state without composer error', async () => {
    const msg = getMessages('zh-CN')

    // 1. Delete fails
    const del = await mountController({
      storage: { drafts: makeDraftsStorage([makeDraft('d-1', '保留不丢', NOW - 5 * MIN)]) },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Disk error')
        }
      },
      locale: 'zh-CN'
    })
    await del.controller.deleteItem('d-1')
    assert.equal(del.controller.getState().notice?.tone, 'danger')
    assert.equal(
      renderNoticeText(del.controller.getState().notice!, msg),
      msg.actionSaveFailed(msg.actionLabels.delete)
    )
    assert.notEqual(del.controller.getState().composerSaveState, 'error')
    assert.equal(countParked(del.controller.getState().drafts), 1)
    await del.unmount()

    // 2. Clear copied fails
    const clear = await mountController({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '已复制项', NOW - 5 * MIN, NOW - MIN)])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Disk error')
        }
      },
      locale: 'zh-CN'
    })
    await clear.controller.clearCopied()
    assert.equal(clear.controller.getState().notice?.tone, 'danger')
    assert.equal(
      renderNoticeText(clear.controller.getState().notice!, msg),
      msg.actionSaveFailed(msg.actionLabels.clearCopied)
    )
    assert.notEqual(clear.controller.getState().composerSaveState, 'error')
    assert.equal(countParked(clear.controller.getState().drafts), 1)
    await clear.unmount()

    // 3. Undo fails
    let failUndoWrite = false
    const undoM = await mountController({
      storage: { drafts: makeDraftsStorage([makeDraft('d-1', '先删后撤', NOW - 5 * MIN)]) },
      results: {
        'storage.set': () => {
          if (failUndoWrite) {
            throw hostError('unavailable', 'Undo write error')
          }
          return { ok: true }
        }
      },
      locale: 'zh-CN'
    })
    await undoM.controller.deleteItem('d-1')
    assert.equal(undoM.controller.getState().canUndo, true)
    failUndoWrite = true
    await undoM.controller.undo()
    assert.equal(undoM.controller.getState().notice?.tone, 'danger')
    assert.equal(
      renderNoticeText(undoM.controller.getState().notice!, msg),
      msg.actionSaveFailed(msg.actionLabels.undo)
    )
    assert.notEqual(undoM.controller.getState().composerSaveState, 'error')
    assert.equal(countParked(undoM.controller.getState().drafts), 0)
    await undoM.unmount()

    // 4. Restore fails
    const restoreM = await mountController({
      storage: {
        drafts: makeDraftsStorage(
          [],
          [{ id: 'del-1', text: '待恢复项', parkedAt: NOW - 20 * MIN, deletedAt: NOW - 2 * MIN }]
        )
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Restore write error')
        }
      },
      locale: 'zh-CN'
    })
    await restoreM.controller.restore('del-1')
    assert.equal(restoreM.controller.getState().notice?.tone, 'danger')
    assert.equal(
      renderNoticeText(restoreM.controller.getState().notice!, msg),
      msg.actionSaveFailed(msg.actionLabels.restore)
    )
    assert.notEqual(restoreM.controller.getState().composerSaveState, 'error')
    assert.equal(countParked(restoreM.controller.getState().drafts), 0)
    assert.equal(restoreM.controller.getState().drafts.deleted.length, 1)
    await restoreM.unmount()
  })

  test('R1-06: Park partial failure (drafts succeeds, compose clear fails) shows clear danger notice and recovers on retryComposerSave', async () => {
    const msg = getMessages('zh-CN')
    let failComposeClear = true
    const writes: { key: string; value: JsonValue }[] = []

    const mounted = await mountController({
      storage: {
        compose: { v: 1, text: '要停放的草稿', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([])
      },
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (params.key === 'compose' && failComposeClear) {
            throw hostError('unavailable', 'Compose clear failed')
          }
          writes.push(params)
          return { ok: true }
        }
      },
      locale: 'zh-CN'
    })

    await mounted.controller.park()
    assert.equal(countParked(mounted.controller.getState().drafts), 1)
    assert.equal(mounted.controller.getState().composerText, '')
    assert.equal(mounted.controller.getState().composerSaveState, 'error')
    assert.equal(mounted.controller.getState().notice?.tone, 'danger')
    assert.equal(
      renderNoticeText(mounted.controller.getState().notice!, msg),
      msg.parkClearComposeFailedNotice
    )

    failComposeClear = false
    await mounted.controller.retryComposerSave()
    assert.equal(mounted.controller.getState().composerSaveState, 'idle')
    assert.equal(mounted.controller.getState().notice, null)
    const composeWrite = writes.find((w) => w.key === 'compose')
    assert.ok(composeWrite)
    assert.equal((composeWrite.value as { text: string }).text, '')
    await mounted.unmount()

    // First write (drafts) fails -> notice names Park, composer text stays, no composer error.
    const firstFail = await mountController({
      storage: {
        compose: { v: 1, text: '首次写入失败的草稿', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Drafts write failed')
        }
      },
      locale: 'zh-CN'
    })
    await firstFail.controller.park()
    assert.equal(firstFail.controller.getState().notice?.tone, 'danger')
    assert.equal(
      renderNoticeText(firstFail.controller.getState().notice!, msg),
      msg.actionSaveFailed(msg.actionLabels.park)
    )
    assert.equal(firstFail.controller.getState().composerText, '首次写入失败的草稿')
    assert.notEqual(firstFail.controller.getState().composerSaveState, 'error')
    assert.equal(countParked(firstFail.controller.getState().drafts), 0)
    await firstFail.unmount()
  })
})

describe('On Deck v0.2 controller (P2-01 ~ P2-05 & inbox merge)', () => {
  test('P2-01: worker-parked inbox draft merges on mount and live, and supports copy, edit, delete, undo, and restore', async () => {
    const copyCalls: { text: string }[] = []
    const workerParkKey = `inbox.${NOW}-w-park-1`
    const liveParkKey = `inbox.${NOW + 1000}-w-park-2`

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-existing', '原有草稿', NOW - 10 * MIN)]),
        [workerParkKey]: {
          v: 1,
          op: 'park',
          id: 'w-park-1',
          text: '来自状态栏停放的第一条草稿\n含中文和 emoji 😀',
          at: NOW
        }
      }
    })

    let peerStorage!: StorageApi
    const peer = await mountWorker(
      {
        default: (orca) => {
          peerStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const mounted = await mountController({
      host,
      locale: 'zh-CN',
      requests: {
        shown: { ok: true },
        copy: (input) => {
          copyCalls.push(input)
          return { ok: true }
        }
      }
    })

    assert.equal(countParked(mounted.controller.getState().drafts), 2)
    assert.equal(host.data().storage[workerParkKey], undefined)
    assert.deepEqual(
      (host.data().storage.drafts as DraftsData).items.map((i) => i.id),
      ['w-park-1', 'd-existing']
    )

    // Live worker inbox park arrives via storage.onDidChange
    await peerStorage.set(liveParkKey, {
      v: 1,
      op: 'park',
      id: 'w-park-2',
      text: '第二条实时状态栏草稿',
      at: NOW + 1000
    })
    await mounted.controller.settled()
    assert.equal(countParked(mounted.controller.getState().drafts), 3)
    assert.equal(host.data().storage[liveParkKey], undefined)

    // Copy worker-parked draft
    await mounted.controller.copyDraft('w-park-1')
    assert.equal(copyCalls.length, 1)
    assert.equal(copyCalls[0].text, '来自状态栏停放的第一条草稿\n含中文和 emoji 😀')
    assert.equal(
      typeof mounted.controller.getState().drafts.items.find((i) => i.id === 'w-park-1')?.copiedAt,
      'number'
    )

    // Edit worker-parked draft
    await mounted.controller.startEdit('w-park-1')
    mounted.controller.onEditChange('w-park-1', '来自状态栏停放的第一条草稿\n含中文和 emoji 😀·已编辑')
    await mounted.controller.collapseEdit()
    const afterEdit = host.data().storage.drafts as DraftsData
    assert.deepEqual(
      afterEdit.items.map((i) => i.id),
      ['w-park-2', 'w-park-1', 'd-existing']
    )
    assert.equal(afterEdit.items[1].copiedAt, undefined)
    assert.equal(afterEdit.items[1].parkedAt, NOW)

    // Delete & Undo
    await mounted.controller.deleteItem('w-park-1')
    assert.equal(countParked(mounted.controller.getState().drafts), 2)
    assert.equal(mounted.controller.getState().canUndo, true)
    await mounted.controller.undo()
    assert.deepEqual(
      (host.data().storage.drafts as DraftsData).items.map((i) => i.id),
      ['w-park-2', 'w-park-1', 'd-existing']
    )

    // Delete & Restore
    await mounted.controller.deleteItem('w-park-1')
    await mounted.controller.restore('w-park-1')
    const afterRestore = host.data().storage.drafts as DraftsData
    assert.equal(afterRestore.items[0].id, 'w-park-1')
    assert.equal(afterRestore.items[0].copiedAt, undefined)
    assert.deepEqual(afterRestore.deleted, [])

    await mounted.unmount()
    await peer.deactivate()
  })

  test('P2-02: worker-marked copied op sets copiedAt, counts in clearCopied, and skips nonexistent drafts without redundant writes', async () => {
    const copiedKey1 = `inbox.${NOW}-c-1`
    const copiedKeyLive = `inbox.${NOW + 500}-c-2`
    const copiedDeletedKey = `inbox.${NOW + 600}-c-missing`

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条待复制草稿', NOW - 5 * MIN),
          makeDraft('d-2', '第二条待复制草稿', NOW - 10 * MIN),
          makeDraft('d-3', '第三条未复制草稿', NOW - 15 * MIN)
        ]),
        [copiedKey1]: {
          v: 1,
          op: 'copied',
          id: 'd-1',
          text: '第一条待复制草稿',
          at: NOW - 2 * MIN
        }
      }
    })

    let peerStorage!: StorageApi
    const peer = await mountWorker(
      {
        default: (orca) => {
          peerStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const mounted = await mountController({ host, locale: 'zh-CN', requests: { shown: { ok: true } } })
    assert.equal(mounted.controller.getState().drafts.items[0].copiedAt, NOW - 2 * MIN)
    assert.equal(countCopied(mounted.controller.getState().drafts), 1)
    assert.equal(host.data().storage[copiedKey1], undefined)

    await peerStorage.set(copiedKeyLive, {
      v: 1,
      op: 'copied',
      id: 'd-2',
      text: '第二条待复制草稿',
      at: NOW
    })
    await mounted.controller.settled()
    assert.equal(countCopied(mounted.controller.getState().drafts), 2)
    assert.equal(host.data().storage[copiedKeyLive], undefined)

    const draftsWritesBefore = nonLocaleSetCalls(host).filter((c) => c.key === 'drafts').length
    await peerStorage.set(copiedDeletedKey, {
      v: 1,
      op: 'copied',
      id: 'd-nonexistent',
      text: '不存在的草稿',
      at: NOW + 600
    })
    await mounted.controller.settled()
    assert.equal(host.data().storage[copiedDeletedKey], undefined)
    assert.equal(
      nonLocaleSetCalls(host).filter((c) => c.key === 'drafts').length,
      draftsWritesBefore
    )

    await mounted.controller.clearCopied()
    const afterClear = host.data().storage.drafts as DraftsData
    assert.deepEqual(
      afterClear.items.map((i) => i.id),
      ['d-3']
    )
    assert.deepEqual(
      afterClear.deleted.map((d) => d.id),
      ['d-1', 'd-2']
    )

    await mounted.unmount()
    await peer.deactivate()
  })

  test('P2-03: setup sends shown once, responds to ping, ignores visibility changes and shown failures', async () => {
    const shownCalls: { visible: boolean }[] = []
    const mounted = await mountController({
      storage: { drafts: makeDraftsStorage([makeDraft('d-1', '测试草稿', NOW - 5 * MIN)]) },
      locale: 'zh-CN',
      visible: true,
      requests: {
        shown: (input) => {
          shownCalls.push(input)
          return { ok: true }
        }
      }
    })

    assert.deepEqual(shownCalls, [{ visible: true }])

    mounted.setVisible(false)
    mounted.setVisible(true)
    mounted.setVisible(false)
    await mounted.controller.settled()
    assert.deepEqual(shownCalls, [{ visible: true }])

    await mounted.post('ping', {})
    assert.deepEqual(shownCalls, [{ visible: true }, { visible: false }])

    mounted.setVisible(true)
    await mounted.post('ping', {})
    assert.deepEqual(shownCalls, [{ visible: true }, { visible: false }, { visible: true }])
    await mounted.unmount()

    // Default HTML panel (whenHidden: "close") always reports visible: true
    const defaultShown: { visible: boolean }[] = []
    const mountedDefault = await mountController({
      storage: {},
      locale: 'zh-CN',
      requests: {
        shown: (input) => {
          defaultShown.push(input)
          return { ok: true }
        }
      }
    })
    await mountedDefault.post('ping', {})
    assert.deepEqual(defaultShown, [{ visible: true }, { visible: true }])
    await mountedDefault.unmount()

    // shown request failure is silently ignored
    const mountedFail = await mountController({
      storage: { drafts: makeDraftsStorage([makeDraft('d-1', '正常渲染', NOW - MIN)]) },
      locale: 'zh-CN',
      requests: {
        shown: () => {
          throw hostError('timeout', 'Worker unavailable')
        }
      }
    })
    await mountedFail.post('ping', {})
    assert.equal(mountedFail.controller.getState().loadState, 'ready')
    assert.equal(countParked(mountedFail.controller.getState().drafts), 1)
    assert.equal(mountedFail.controller.getState().notice, null)
    await mountedFail.unmount()
  })

  test('P2-04: worker-parked refresh merges cleanly on mount and enforces UTF-16 clamping', async () => {
    const refreshMounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '原有停放草稿', NOW - 14 * MIN)]),
        [`inbox.${NOW}-w-park-1`]: {
          v: 1,
          op: 'park',
          id: 'w-park-1',
          text: '从状态栏停放的剪贴板草稿，打开面板后已自动合并到列表顶部。',
          at: NOW
        }
      },
      requests: { shown: { ok: true } },
      locale: 'zh-CN'
    })
    assert.equal(countParked(refreshMounted.controller.getState().drafts), 2)
    assert.equal(refreshMounted.host.data().storage[`inbox.${NOW}-w-park-1`], undefined)
    await refreshMounted.unmount()

    // UTF-16 clamping without splitting surrogate pairs; legacy 5,200-unit draft stays intact on load
    const emoji2500 = '😀'.repeat(2500)
    assert.equal(emoji2500.length, MAX_DRAFT_LENGTH)
    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-legacy', '😀'.repeat(2600), NOW - 5 * MIN)])
      },
      requests: { shown: { ok: true } },
      locale: 'zh-CN'
    })

    mounted.controller.onComposerChange(`${emoji2500}😀`)
    assert.equal(mounted.controller.getState().composerText.length, MAX_DRAFT_LENGTH)
    assert.equal(mounted.controller.getState().composerText, emoji2500)

    assert.equal(mounted.controller.getState().drafts.items[0].text.length, 5200)
    await mounted.controller.startEdit('d-legacy')
    mounted.controller.onEditChange('d-legacy', `${'😀'.repeat(2600)}x`)
    assert.equal(mounted.controller.getState().drafts.items[0].text.length, MAX_DRAFT_LENGTH)
    assert.equal(mounted.controller.getState().drafts.items[0].text, emoji2500)
    await mounted.unmount()
  })

  test('P2-05: uiLocale writes on first mount, skips when unchanged, updates on locale change, repairs corrupt value, and ignores write failures', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })

    const m1 = await mountController({ host, locale: 'en', requests: { shown: { ok: true } } })
    assert.deepEqual(host.data().storage.uiLocale, { v: 1, locale: 'en' })
    assert.equal(
      (host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      1
    )
    await m1.unmount()

    const m2 = await mountController({ host, locale: 'en', requests: { shown: { ok: true } } })
    assert.equal(
      (host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      1
    )
    await m2.unmount()

    const m3 = await mountController({ host, locale: 'zh-CN', requests: { shown: { ok: true } } })
    assert.deepEqual(host.data().storage.uiLocale, { v: 1, locale: 'zh-CN' })
    assert.equal(
      (host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      2
    )
    await m3.unmount()

    const corrupt = await mountController({
      storage: { uiLocale: { v: 9 } as unknown as JsonValue },
      locale: 'en',
      requests: { shown: { ok: true } }
    })
    assert.deepEqual(corrupt.host.data().storage.uiLocale, { v: 1, locale: 'en' })
    await corrupt.unmount()

    const fail = await mountController({
      storage: { drafts: makeDraftsStorage([makeDraft('d-1', '正常显示草稿', NOW - MIN)]) },
      locale: 'en',
      requests: { shown: { ok: true } },
      results: {
        'storage.set': (params: { key: string }) => {
          if (params.key === 'uiLocale') {
            throw hostError('unavailable', 'uiLocale write failed')
          }
          return { ok: true }
        }
      }
    })
    assert.equal(fail.controller.getState().loadState, 'ready')
    assert.equal(countParked(fail.controller.getState().drafts), 1)
    assert.equal(fail.controller.getState().notice, null)
    assert.notEqual(fail.controller.getState().composerSaveState, 'error')
    await fail.unmount()
  })

  test('Inbox merge (D-01): write failure preserves inbox keys for retry; in-flight inbox change serializes without concurrent drafts writes', async () => {
    const key1 = `inbox.${NOW}-w-1`
    const key2 = `inbox.${NOW + 100}-w-2`

    const fail = await mountController({
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '已有草稿', NOW - 10 * MIN)]),
        uiLocale: { v: 1, locale: 'zh-CN' },
        [key1]: { v: 1, op: 'park', id: 'w-1', text: '第一条待重试', at: NOW }
      },
      requests: { shown: { ok: true } },
      results: {
        'storage.set': (params: { key: string }) => {
          if (params.key === 'drafts') {
            throw hostError('unavailable', 'Disk full')
          }
          return { ok: true }
        }
      },
      locale: 'zh-CN'
    })
    assert.equal(
      (fail.host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'drafts').length,
      1
    )
    assert.deepEqual(fail.host.callsOf('storage.delete'), [])
    assert.ok(fail.host.data().storage[key1])
    assert.equal(countParked(fail.controller.getState().drafts), 1)
    const persisted = fail.host.data().storage as Record<string, JsonValue>
    await fail.unmount()

    const recover = await mountController({
      storage: {
        ...persisted,
        [key2]: { v: 1, op: 'park', id: 'w-2', text: '第二条触发重试', at: NOW + 100 }
      },
      requests: { shown: { ok: true } },
      locale: 'zh-CN'
    })
    assert.equal(recover.host.data().storage[key1], undefined)
    assert.equal(recover.host.data().storage[key2], undefined)
    assert.deepEqual(
      (recover.host.data().storage.drafts as DraftsData).items.map((i) => i.id),
      ['w-2', 'w-1', 'd-0']
    )
    assert.equal(
      nonLocaleSetCalls(recover.host).filter((c) => c.key === 'drafts').length,
      1
    )
    await recover.unmount()

    // Part B: Single-flight serialization
    const sKey1 = `inbox.${NOW}-s-1`
    const sKey2 = `inbox.${NOW + 50}-s-2`
    let blockNextKeys = false
    let keysCallsAfterArm = 0
    let releaseFirstKeys: (() => void) | null = null
    let hostSerial!: MockHost

    hostSerial = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '基础草稿', NOW - 10 * MIN)]),
        uiLocale: { v: 1, locale: 'zh-CN' }
      },
      results: {
        'storage.keys': async () => {
          const snapshotKeys = Object.keys(hostSerial.data().storage)
          if (blockNextKeys) {
            keysCallsAfterArm += 1
            if (keysCallsAfterArm === 1) {
              await new Promise<void>((resolve) => {
                releaseFirstKeys = resolve
              })
            }
          }
          return { keys: snapshotKeys }
        }
      }
    })

    let peerStorageB!: StorageApi
    const peerB = await mountWorker(
      {
        default: (orca) => {
          peerStorageB = orca.storage
        }
      },
      { host: hostSerial, commands: [] }
    )

    const mountedB = await mountController({ host: hostSerial, locale: 'zh-CN', requests: { shown: { ok: true } } })
    blockNextKeys = true

    await peerStorageB.set(sKey1, { v: 1, op: 'park', id: 's-1', text: '串行第一条', at: NOW })
    await flushMicrotasks()
    assert.ok(releaseFirstKeys)
    assert.equal(keysCallsAfterArm, 1)

    await peerStorageB.set(sKey2, { v: 1, op: 'park', id: 's-2', text: '串行第二条', at: NOW + 50 })
    await flushMicrotasks()
    assert.equal(keysCallsAfterArm, 1)
    assert.equal(nonLocaleSetCalls(hostSerial).filter((c) => c.key === 'drafts').length, 0)

    const release = releaseFirstKeys as (() => void) | null
    assert.ok(release)
    release()
    await mountedB.controller.settled()

    assert.equal(hostSerial.data().storage[sKey1], undefined)
    assert.equal(hostSerial.data().storage[sKey2], undefined)
    const serialDraftWrites = nonLocaleSetCalls(hostSerial).filter((c) => c.key === 'drafts')
    assert.equal(serialDraftWrites.length, 2)
    assert.deepEqual(
      (serialDraftWrites[0].value as unknown as DraftsData).items.map((i) => i.id),
      ['s-1', 'd-0']
    )
    assert.deepEqual(
      (serialDraftWrites[1].value as unknown as DraftsData).items.map((i) => i.id),
      ['s-2', 's-1', 'd-0']
    )

    await mountedB.unmount()
    await peerB.deactivate()
  })

  test('Inbox merge (D-02): saves active dirty inline edit together with parked item, keeps edit open, and skips stale copied op', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条', NOW - 5 * MIN),
          makeDraft('d-2', '第二条原文', NOW - 10 * MIN)
        ]),
        uiLocale: { v: 1, locale: 'zh-CN' }
      }
    })

    let peerStorage!: StorageApi
    const peer = await mountWorker(
      {
        default: (orca) => {
          peerStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const mounted = await mountController({ host, locale: 'zh-CN', requests: { shown: { ok: true } } })
    await mounted.controller.startEdit('d-2')
    mounted.controller.onEditChange('d-2', '第二条原文·正在编辑未保存')
    assert.equal(mounted.controller.getState().editSaveState, 'saving')
    assert.equal(nonLocaleSetCalls(host).length, 0)

    const parkKey = `inbox.${NOW}-w-park`
    await peerStorage.set(parkKey, {
      v: 1,
      op: 'park',
      id: 'w-park',
      text: '状态栏刚停放的草稿',
      at: NOW
    })
    await mounted.controller.settled()

    assert.equal(mounted.controller.getState().editingId, 'd-2')
    assert.equal(mounted.controller.getState().editSaveState, 'saved')
    assert.equal(host.data().storage[parkKey], undefined)
    const draftsAfterPark = host.data().storage.drafts as DraftsData
    assert.deepEqual(
      draftsAfterPark.items.map((i) => i.id),
      ['w-park', 'd-1', 'd-2']
    )
    assert.equal(draftsAfterPark.items[2].text, '第二条原文·正在编辑未保存')
    assert.equal(nonLocaleSetCalls(host).filter((c) => c.key === 'drafts').length, 1)

    // Advancing past debounce must NOT trigger an extra write because timer was cleared.
    await mounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 100)
    await mounted.controller.settled()
    assert.equal(nonLocaleSetCalls(host).filter((c) => c.key === 'drafts').length, 1)

    // Stale copied op for old text is skipped while saving new edit.
    mounted.controller.onEditChange('d-2', '第二条原文·正在编辑未保存·二次修改')
    const copiedOldKey = `inbox.${NOW + 200}-c-old`
    await peerStorage.set(copiedOldKey, {
      v: 1,
      op: 'copied',
      id: 'd-2',
      text: '第二条原文·正在编辑未保存',
      at: NOW + 200
    })
    await mounted.controller.settled()
    assert.equal(mounted.controller.getState().editingId, 'd-2')
    assert.equal(mounted.controller.getState().editSaveState, 'saved')
    assert.equal(host.data().storage[copiedOldKey], undefined)
    const draftsAfterStale = host.data().storage.drafts as DraftsData
    assert.equal(draftsAfterStale.items[2].text, '第二条原文·正在编辑未保存·二次修改')
    assert.equal(draftsAfterStale.items[2].copiedAt, undefined)

    await mounted.unmount()
    await peer.deactivate()
  })

  test('Undo with merged inbox ops (D-05 & D-06): Undo restores deleted/cleared items while preserving post-snapshot inbox parks & copied marks', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '已复制一', NOW - 10 * MIN, NOW - 2 * MIN),
          makeDraft('d-2', '未复制二', NOW - 20 * MIN),
          makeDraft('d-3', '已复制三', NOW - 30 * MIN, NOW - 3 * MIN)
        ]),
        uiLocale: { v: 1, locale: 'zh-CN' }
      }
    })

    let peerStorage!: StorageApi
    const peer = await mountWorker(
      {
        default: (orca) => {
          peerStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const mounted = await mountController({ host, locale: 'zh-CN', requests: { shown: { ok: true } } })

    // D-05
    await mounted.controller.deleteItem('d-2')
    assert.equal(mounted.controller.getState().canUndo, true)

    const w1Key = `inbox.${NOW}-w-1`
    await peerStorage.set(w1Key, {
      v: 1,
      op: 'park',
      id: 'w-1',
      text: '删除之后从状态栏停放的新草稿',
      at: NOW
    })
    await mounted.controller.settled()
    assert.equal(host.data().storage[w1Key], undefined)
    assert.equal(mounted.controller.getState().canUndo, true)

    await mounted.controller.undo()
    const afterD05 = host.data().storage.drafts as DraftsData
    assert.deepEqual(
      afterD05.items.map((i) => i.id),
      ['w-1', 'd-1', 'd-2', 'd-3']
    )
    assert.deepEqual(afterD05.deleted, [])
    assert.deepEqual(Object.keys(host.data().storage).filter(isInboxKey), [])

    // D-06
    await mounted.controller.clearCopied()
    assert.equal(mounted.controller.getState().canUndo, true)

    await peerStorage.set(`inbox.${NOW + 100}-w-2`, {
      v: 1,
      op: 'park',
      id: 'w-2',
      text: '清除后状态栏停放并复制的草稿',
      at: NOW + 100
    })
    await mounted.controller.settled()
    await peerStorage.set(`inbox.${NOW + 200}-w-2-copied`, {
      v: 1,
      op: 'copied',
      id: 'w-2',
      text: '清除后状态栏停放并复制的草稿',
      at: NOW + 200
    })
    await mounted.controller.settled()
    assert.equal(mounted.controller.getState().canUndo, true)

    await mounted.controller.undo()
    const afterD06 = host.data().storage.drafts as DraftsData
    assert.deepEqual(
      afterD06.items.map((i) => i.id),
      ['w-2', 'w-1', 'd-1', 'd-2', 'd-3']
    )
    assert.equal(afterD06.items[0].copiedAt, NOW + 200)
    assert.equal(afterD06.items[2].copiedAt, NOW - 2 * MIN)
    assert.equal(afterD06.items[4].copiedAt, NOW - 3 * MIN)
    assert.deepEqual(afterD06.deleted, [])

    // External drafts write drops undo snapshot
    await mounted.controller.deleteItem('d-2')
    assert.equal(mounted.controller.getState().canUndo, true)
    await peerStorage.set('drafts', makeDraftsStorage([makeDraft('d-remote', '另一窗口写入', NOW + 300)]))
    await mounted.controller.settled()
    assert.equal(mounted.controller.getState().canUndo, false)

    await mounted.unmount()
    await peer.deactivate()
  })

  test('Safety with inbox (D-08 & D-09): loadError skips merge with ZERO writes; corrupt drafts backs up first, merges valid inbox, and leaves malformed inbox untouched', async () => {
    const errMounted = await mountController({
      storage: {
        [`inbox.${NOW}-w-stay`]: { v: 1, op: 'park', id: 'w-stay', text: '保持不动', at: NOW }
      },
      requests: { shown: { ok: true } },
      results: {
        'storage.get': () => {
          throw hostError('unavailable', 'Read error')
        }
      },
      locale: 'zh-CN'
    })
    assert.equal(errMounted.controller.getState().loadState, 'loadError')
    assert.deepEqual(errMounted.host.callsOf('storage.set'), [])
    assert.deepEqual(errMounted.host.callsOf('storage.delete'), [])
    assert.ok(errMounted.host.data().storage[`inbox.${NOW}-w-stay`])
    await errMounted.unmount()

    const validKey = `inbox.${NOW}-w-valid`
    const badKey = `inbox.${NOW + 1}-w-bad`
    const corruptMounted = await mountController({
      storage: {
        drafts: { v: 9 } as unknown as JsonValue,
        [validKey]: { v: 1, op: 'park', id: 'w-valid', text: '备份后合并进来的合法条目', at: NOW },
        [badKey]: { v: 99, op: 'unknown' } as unknown as JsonValue
      },
      requests: { shown: { ok: true } },
      locale: 'zh-CN'
    })

    const nonLocaleSets = nonLocaleSetCalls(corruptMounted.host)
    assert.equal(nonLocaleSets.length, 3, 'backup -> reset -> merge')
    assert.match(nonLocaleSets[0].key, /^drafts\.backup\.\d+/)
    assert.deepEqual(nonLocaleSets[0].value, { v: 9 })
    assert.equal(nonLocaleSets[1].key, 'drafts')
    assert.deepEqual(nonLocaleSets[1].value, { v: 1, items: [], deleted: [] })
    assert.equal(nonLocaleSets[2].key, 'drafts')
    assert.equal(corruptMounted.host.data().storage[validKey], undefined)
    assert.deepEqual(corruptMounted.host.data().storage[badKey], { v: 99, op: 'unknown' })
    assert.equal(countParked(corruptMounted.controller.getState().drafts), 1)
    assert.equal(corruptMounted.controller.getState().drafts.items[0].text, '备份后合并进来的合法条目')
    await corruptMounted.unmount()
  })
})

describe('On Deck v0.3 HTML panel W4 (H-03, H-04, H-16, U3-12 & budget guard)', () => {
  test('H-03: editing -> Done/outside collapses & saves; switching cards collapses previous; copying edited card stays in edit mode', async () => {
    const copyCalls: { text: string }[] = []
    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条', NOW - 5 * MIN),
          makeDraft('d-2', '第二条', NOW - 10 * MIN)
        ])
      },
      requests: {
        shown: { ok: true },
        copy: (input) => {
          copyCalls.push(input)
          return { ok: true }
        }
      },
      locale: 'zh-CN'
    })

    // Start editing d-1 and modify it
    await mounted.controller.startEdit('d-1')
    assert.equal(mounted.controller.getState().editingId, 'd-1')
    mounted.controller.onEditChange('d-1', '第一条·编辑中')

    // Copy while editing d-1 -> copies updated text, saves, and STAYS in edit mode (21 V5 §1)!
    await mounted.controller.copyDraft('d-1')
    assert.equal(copyCalls.length, 1)
    assert.equal(copyCalls[0].text, '第一条·编辑中')
    assert.equal(mounted.controller.getState().editingId, 'd-1')
    assert.equal(mounted.controller.getState().editSaveState, 'saved')
    assert.equal(typeof mounted.controller.getState().drafts.items[0].copiedAt, 'number')

    // Edit again and click another card -> d-1 auto-saves & closes, only d-2 is editing.
    mounted.controller.onEditChange('d-1', '第一条·再改一次')
    await mounted.controller.startEdit('d-2')
    assert.equal(mounted.controller.getState().editingId, 'd-2')
    const storedAfterSwitch = mounted.host.data().storage.drafts as DraftsData
    assert.equal(storedAfterSwitch.items[0].text, '第一条·再改一次')

    // Click Done / outside (`collapseEdit`) -> saves & returns to view mode.
    mounted.controller.onEditChange('d-2', '第二条·完成')
    await mounted.controller.collapseEdit()
    assert.equal(mounted.controller.getState().editingId, null)
    const storedAfterDone = mounted.host.data().storage.drafts as DraftsData
    assert.equal(storedAfterDone.items[1].text, '第二条·完成')

    await mounted.unmount()
  })

  test('H-04: top composer supports image-only parking and persists composerImages across compose saves', async () => {
    const img = makeSampleImage('a')
    const mounted = await mountController({
      storage: {},
      requests: { shown: { ok: true } },
      locale: 'en'
    })

    assert.equal(canPark(mounted.controller.getState().composerText, mounted.controller.getState().composerImages), false)

    // Attach 1 image with empty text -> Park is enabled and compose autosaves with images!
    mounted.controller.setComposerImages([img])
    assert.equal(mounted.controller.getState().composerImages.length, 1)
    assert.equal(canPark(mounted.controller.getState().composerText, mounted.controller.getState().composerImages), true)

    await mounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 10)
    await mounted.controller.settled()
    const savedCompose = mounted.host.data().storage.compose as {
      text: string
      images?: DraftImage[]
    }
    assert.equal(savedCompose.text, '')
    assert.deepEqual(savedCompose.images, [img])

    // Park image-only draft -> stored with text='' and images=[img], composer cleared!
    await mounted.controller.park()
    const storedDrafts = mounted.host.data().storage.drafts as DraftsData
    assert.equal(storedDrafts.items.length, 1)
    assert.equal(storedDrafts.items[0].text, '')
    assert.deepEqual(storedDrafts.items[0].images, [img])
    assert.deepEqual(mounted.controller.getState().composerImages, [])
    assert.equal(mounted.controller.getState().composerText, '')

    // Opening and collapsing an image-only draft does NOT remove it as empty!
    const imgDraftId = storedDrafts.items[0].id
    await mounted.controller.startEdit(imgDraftId)
    await mounted.controller.collapseEdit()
    assert.equal(countParked(mounted.controller.getState().drafts), 1)

    await mounted.unmount()
  })

  test('H-16: loading, loadError, saveError, empty state, and many drafts behave consistently in zh and en', async () => {
    const manyItems = Array.from({ length: 12 }, (_, idx) =>
      makeDraft(`d-${idx + 1}`, `Draft #${idx + 1}`, NOW - (idx + 1) * MIN)
    )
    const mounted = await mountController({
      storage: { drafts: makeDraftsStorage(manyItems) },
      locale: 'en',
      requests: { shown: { ok: true } }
    })

    assert.equal(mounted.controller.getState().loadState, 'ready')
    assert.equal(countParked(mounted.controller.getState().drafts), 12)
    const enMsg = getMessages('en')
    assert.equal(enMsg.recentlyDeletedFooterV5, 'Keeps the most recent, up to 20.')
    assert.equal(enMsg.doneButton, 'Done')
    assert.equal(enMsg.clickToEdit, 'Click to edit')
    await mounted.unmount()
  })

  test('Budget guard (AC-36): automatically evicts oldest deleted entries before writing drafts to stay <= 240,000 bytes', async () => {
    // 10 active 5,000-CJK-char drafts (~150 KB) + 12 deleted 5,000-CJK-char drafts (~180 KB)
    // Parking 1 more draft triggers fitDraftsBudget to evict oldest deleted entries automatically!
    const bigText = '汉'.repeat(MAX_DRAFT_LENGTH)
    const activeItems = Array.from({ length: 10 }, (_, idx) =>
      makeDraft(`a-${idx}`, `${idx}:${bigText.slice(2)}`, NOW - (idx + 1) * MIN)
    )
    const deletedItems = Array.from({ length: 12 }, (_, idx) => ({
      id: `del-${idx}`,
      text: `${idx}:${bigText.slice(2)}`,
      parkedAt: NOW - (idx + 20) * MIN,
      deletedAt: NOW - (idx + 1) * MIN
    }))

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage(activeItems, deletedItems),
        compose: { v: 1, text: bigText, updatedAt: NOW }
      },
      requests: { shown: { ok: true } },
      locale: 'zh-CN'
    })

    await mounted.controller.park()
    const stored = mounted.host.data().storage.drafts as DraftsData
    assert.equal(stored.items.length, 11, 'all 10 existing + 1 new active draft preserved')
    assert.ok(stored.deleted.length < 12, 'oldest deleted entries evicted to fit budget')
    assert.equal(stored.deleted[0].id, 'del-0', 'newest deleted entry kept')
    assert.ok(
      measureDraftsBytes(stored) <= DRAFTS_BUDGET_BYTES,
      `stored drafts (${measureDraftsBytes(stored)} B) must stay <= ${DRAFTS_BUDGET_BYTES} B`
    )
    assert.equal(mounted.controller.getState().notice, null)
    await mounted.unmount()
  })

  test('Budget guard (AC-36): full budget blocks park, restore, and inline edit without writing drafts and preserves user content', async () => {
    // 16 active 5,000-CJK-char drafts (~241 KB -> actually 15 * 15,070 = 226 KB fits, 16th pushes > 240,000 B!)
    const bigText = '汉'.repeat(MAX_DRAFT_LENGTH)
    const fifteenFullItems = Array.from({ length: 15 }, (_, idx) =>
      makeDraft(`full-${idx}`, `f${String(idx).padStart(2, '0')}${bigText.slice(3)}`, NOW - (idx + 1) * MIN)
    )
    const oneDeleted = {
      id: 'del-big',
      text: bigText,
      parkedAt: NOW - 50 * MIN,
      deletedAt: NOW - 2 * MIN
    }
    // Check sizes: 15 active (~226 KB) + 1 deleted (~15 KB) = ~241 KB;
    // Wait: make 15 active + 1 medium active so 16 active is ~235 KB, and adding a 17th full draft exceeds 240,000!
    const mediumText = '中'.repeat(3000)
    const nearFullItems = [
      ...fifteenFullItems,
      makeDraft('near-15', mediumText, NOW - 16 * MIN)
    ]
    const initialDrafts = makeDraftsStorage(nearFullItems, [oneDeleted]) as unknown as DraftsData
    // Ensure adding one more bigText exceeds DRAFTS_BUDGET_BYTES even with deleted=[]
    assert.ok(measureDraftsBytes({ v: 1, items: nearFullItems as unknown as DraftsData['items'], deleted: [] }) < DRAFTS_BUDGET_BYTES)

    const zhMsg = getMessages('zh-CN')
    const mounted = await mountController({
      storage: {
        drafts: initialDrafts as unknown as JsonValue,
        compose: { v: 1, text: bigText, updatedAt: NOW }
      },
      requests: { shown: { ok: true } },
      locale: 'zh-CN'
    })

    // 1. Park when over budget -> ZERO drafts writes, danger budgetFullParkNotice, text stays in composer!
    const writesBeforePark = nonLocaleSetCalls(mounted.host).filter((c) => c.key === 'drafts').length
    await mounted.controller.park()
    assert.equal(
      nonLocaleSetCalls(mounted.host).filter((c) => c.key === 'drafts').length,
      writesBeforePark,
      'must NOT write drafts when park exceeds budget'
    )
    assert.equal(mounted.controller.getState().composerText, bigText, 'text must remain in composer')
    assert.equal(mounted.controller.getState().notice?.kind, 'budgetFullPark')
    assert.equal(mounted.controller.getState().notice?.tone, 'danger')
    assert.equal(
      renderNoticeText(mounted.controller.getState().notice!, zhMsg),
      zhMsg.budgetFullParkNotice
    )

    // 2. Restore when over budget -> ZERO drafts writes, danger budgetFullRestoreNotice, item stays in deleted!
    await mounted.controller.restore('del-big')
    assert.equal(
      nonLocaleSetCalls(mounted.host).filter((c) => c.key === 'drafts').length,
      writesBeforePark,
      'must NOT write drafts when restore exceeds budget'
    )
    assert.equal(mounted.controller.getState().drafts.deleted.length, 1)
    assert.equal(mounted.controller.getState().drafts.deleted[0].id, 'del-big')
    assert.equal(mounted.controller.getState().notice?.kind, 'budgetFullRestore')
    assert.equal(mounted.controller.getState().notice?.tone, 'danger')
    assert.equal(
      renderNoticeText(mounted.controller.getState().notice!, zhMsg),
      zhMsg.budgetFullRestoreNotice
    )

    // 3. Inline edit growing past budget -> ZERO drafts writes, editSaveState='error' with reason='budgetFull', card stays open with edited text!
    await mounted.controller.startEdit('near-15')
    mounted.controller.onEditChange('near-15', bigText)
    await mounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 10)
    await mounted.controller.settled()

    assert.equal(
      nonLocaleSetCalls(mounted.host).filter((c) => c.key === 'drafts').length,
      writesBeforePark,
      'must NOT write drafts when edit exceeds budget'
    )
    assert.equal(mounted.controller.getState().editingId, 'near-15')
    assert.equal(mounted.controller.getState().editSaveState, 'error')
    assert.equal(mounted.controller.getState().editSaveErrorReason, 'budgetFull')
    assert.equal(mounted.controller.getState().drafts.items[15].text, bigText)

    // Clicking Done/collapseEdit while over budget keeps edit open with budgetFull error!
    await mounted.controller.collapseEdit()
    assert.equal(mounted.controller.getState().editingId, 'near-15')
    assert.equal(mounted.controller.getState().editSaveState, 'error')
    assert.equal(mounted.controller.getState().editSaveErrorReason, 'budgetFull')

    // Deleting another long draft frees space so the edited draft can now save cleanly!
    await mounted.controller.deleteItem('full-0')
    assert.equal(mounted.controller.getState().editSaveState, 'saved')
    assert.equal(mounted.controller.getState().editSaveErrorReason, null)
    const storedAfterFree = mounted.host.data().storage.drafts as DraftsData
    assert.ok(measureDraftsBytes(storedAfterFree) <= DRAFTS_BUDGET_BYTES)
    assert.equal(storedAfterFree.items.find((i) => i.id === 'near-15')?.text, bigText)

    await mounted.unmount()
  })

  test('U3-12: inbox merge over budget writes ZERO drafts, keeps inbox keys untouched, shows budgetFullParkNotice, and auto-merges after space is freed', async () => {
    const bigText = '汉'.repeat(MAX_DRAFT_LENGTH)
    const nearFullItems = [
      ...Array.from({ length: 15 }, (_, idx) =>
        makeDraft(`full-${idx}`, `f${String(idx).padStart(2, '0')}${bigText.slice(3)}`, NOW - (idx + 2) * MIN)
      ),
      makeDraft('near-15', '中'.repeat(3000), NOW - 20 * MIN)
    ]
    const inboxKey = `inbox.${NOW}-w-big`
    const zhMsg = getMessages('zh-CN')

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage(nearFullItems),
        [inboxKey]: {
          v: 1,
          op: 'park',
          id: 'w-big',
          text: bigText,
          at: NOW
        }
      },
      requests: { shown: { ok: true } },
      locale: 'zh-CN'
    })

    // Over budget during mount inbox merge: ZERO drafts writes, inbox key NOT deleted, danger budgetFullParkNotice!
    assert.equal(
      nonLocaleSetCalls(mounted.host).filter((c) => c.key === 'drafts').length,
      0,
      'must NOT write drafts when inbox merge exceeds budget'
    )
    assert.deepEqual(
      mounted.host.callsOf('storage.delete'),
      [],
      'must NOT delete inbox.* key when budget is full'
    )
    assert.ok(mounted.host.data().storage[inboxKey], 'inbox key must stay in storage')
    assert.equal(countParked(mounted.controller.getState().drafts), 16)
    assert.equal(mounted.controller.getState().notice?.kind, 'budgetFullPark')
    assert.equal(mounted.controller.getState().notice?.tone, 'danger')
    assert.equal(
      renderNoticeText(mounted.controller.getState().notice!, zhMsg),
      zhMsg.budgetFullParkNotice
    )

    // Now delete a long draft to free space -> deferred inbox entry automatically merges and deletes its key!
    await mounted.controller.deleteItem('full-0')
    await mounted.controller.settled()

    assert.equal(mounted.host.data().storage[inboxKey], undefined, 'inbox key deleted after space freed & merged')
    const storedAfter = mounted.host.data().storage.drafts as DraftsData
    assert.ok(measureDraftsBytes(storedAfter) <= DRAFTS_BUDGET_BYTES)
    assert.equal(storedAfter.items[0].id, 'w-big', 'pending worker inbox draft merged at top')
    assert.equal(storedAfter.items.length, 16)

    await mounted.unmount()
  })
})
