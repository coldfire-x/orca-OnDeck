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
  DUPLICATE_IMAGE_NOTICE_MS,
  IMAGE_REMOVED_NOTICE_MS,
  IMAGE_WARN_NOTICE_MS,
  RATE_LIMIT_DEFAULT_RETRY_MS,
  RATE_LIMIT_MAX_RETRIES,
  RATE_LIMIT_MAX_RETRY_MS,
  RATE_LIMIT_MIN_RETRY_MS,
  STEP_COPY_NEXT_NOTICE_MS,
  UPLOAD_RATE_LIMIT_MAX,
  UPLOAD_RATE_LIMIT_WINDOW_MS,
  base64ToBytes,
  bytesToBase64,
  computeThumbLayout,
  createPanelController,
  getCopyButtonStateForItem,
  renderCardNoticeText,
  renderNoticeText,
  type GenerateThumbFn,
  type IncomingImageFile,
  type PanelController,
  type PanelState,
  type SaveAsFn
} from './controller'
import { getMessages } from '../i18n'
import {
  DRAFTS_BUDGET_BYTES,
  IMAGE_READ_CHUNK_BYTES,
  IMAGE_WRITE_CHUNK_BYTES,
  MAX_DRAFT_LENGTH,
  MAX_IMAGE_BYTES,
  MAX_THUMB_BYTES,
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
import {
  ORCA_PANEL_MESSAGE_MAX_BYTES,
  ORCA_PANEL_RATE_LIMIT_MAX,
  ORCA_PANEL_RATE_LIMIT_WINDOW_MS,
  ORCA_PANEL_RESULT_MAX_BYTES,
  createStrictPanelBridge,
  makePanelBridgeError,
  type StrictPanelBridge
} from '../test-support/strict-panel-bridge'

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

  pendingCount(): number {
    return this.timers.size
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
  bridge: StrictPanelBridge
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
  localeFromHello?: boolean
  visible?: boolean
  initialTime?: number
  waitReady?: boolean
  saveAs?: SaveAsFn
  generateThumb?: GenerateThumbFn
  omitRetryAfterMs?: boolean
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

  const bridge = createStrictPanelBridge({
    storage: bridgedStorage,
    plugin,
    now: clock.now,
    omitRetryAfterMs: options?.omitRetryAfterMs
  })

  const controller = createPanelController({
    storage: bridge.storage,
    plugin: bridge.plugin,
    locale: options?.locale ?? 'zh-CN',
    localeFromHello: options?.localeFromHello,
    saveAs: options?.saveAs,
    generateThumb: options?.generateThumb,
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
    bridge,
    clock,
    pluginRequests,
    stateHistory,
    storage: bridge.storage,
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
    assert.deepEqual(mounted.host.data().storage.uiLocale, { v: 2, locale: 'zh-CN' })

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

  test('P2-05: uiLocale v2 writes on first mount, skips when unchanged, updates on locale change, upgrades v1, repairs corrupt value, skips when localeFromHello=false, and ignores write failures', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })

    const m1 = await mountController({ host, locale: 'en', localeFromHello: true, requests: { shown: { ok: true } } })
    assert.deepEqual(host.data().storage.uiLocale, { v: 2, locale: 'en' })
    assert.equal(
      (host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      1
    )
    await m1.unmount()

    const m2 = await mountController({ host, locale: 'en', localeFromHello: true, requests: { shown: { ok: true } } })
    assert.equal(
      (host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      1
    )
    await m2.unmount()

    const m3 = await mountController({ host, locale: 'zh-CN', localeFromHello: true, requests: { shown: { ok: true } } })
    assert.deepEqual(host.data().storage.uiLocale, { v: 2, locale: 'zh-CN' })
    assert.equal(
      (host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      2
    )
    await m3.unmount()

    // Upgrades legacy v1 { v: 1, locale: 'zh-CN' } -> { v: 2, locale: 'en' } when hello reports en
    const legacy = await mountController({
      storage: { uiLocale: { v: 1, locale: 'zh-CN' } as unknown as JsonValue },
      locale: 'en',
      localeFromHello: true,
      requests: { shown: { ok: true } }
    })
    assert.deepEqual(legacy.host.data().storage.uiLocale, { v: 2, locale: 'en' })
    await legacy.unmount()

    // Also upgrades legacy v1 { v: 1, locale: 'en' } -> { v: 2, locale: 'en' }
    const legacySame = await mountController({
      storage: { uiLocale: { v: 1, locale: 'en' } as unknown as JsonValue },
      locale: 'en',
      localeFromHello: true,
      requests: { shown: { ok: true } }
    })
    assert.deepEqual(legacySame.host.data().storage.uiLocale, { v: 2, locale: 'en' })
    await legacySame.unmount()

    // When localeFromHello is false (hello timed out), NEVER write uiLocale
    const noHello = await mountController({
      storage: {},
      locale: 'en',
      localeFromHello: false,
      requests: { shown: { ok: true } }
    })
    assert.equal(noHello.host.data().storage.uiLocale, undefined)
    assert.equal(
      (noHello.host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      0
    )
    await noHello.unmount()

    const corrupt = await mountController({
      storage: { uiLocale: { v: 9 } as unknown as JsonValue },
      locale: 'en',
      localeFromHello: true,
      requests: { shown: { ok: true } }
    })
    assert.deepEqual(corrupt.host.data().storage.uiLocale, { v: 2, locale: 'en' })
    await corrupt.unmount()

    const fail = await mountController({
      storage: { drafts: makeDraftsStorage([makeDraft('d-1', '正常显示草稿', NOW - MIN)]) },
      locale: 'en',
      localeFromHello: true,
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
        uiLocale: { v: 2, locale: 'zh-CN' },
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
        uiLocale: { v: 2, locale: 'zh-CN' }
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
        uiLocale: { v: 2, locale: 'zh-CN' }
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
        uiLocale: { v: 2, locale: 'zh-CN' }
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

  test('Budget guard (AC-36): automatically evicts oldest deleted entries before writing drafts to stay <= 60,000 bytes (and <= 65,536 B bridge cap)', async () => {
    // 2 active 5,000-CJK-char drafts (~30 KB) + 5 deleted 5,000-CJK-char drafts (~75 KB)
    // Parking 1 more draft triggers fitDraftsBudget to evict oldest deleted entries automatically!
    const bigText = '汉'.repeat(MAX_DRAFT_LENGTH)
    const activeItems = Array.from({ length: 2 }, (_, idx) =>
      makeDraft(`a-${idx}`, `${idx}:${bigText.slice(2)}`, NOW - (idx + 1) * MIN)
    )
    const deletedItems = Array.from({ length: 5 }, (_, idx) => ({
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
    assert.equal(stored.items.length, 3, 'all 2 existing + 1 new active draft preserved')
    assert.ok(stored.deleted.length < 5, 'oldest deleted entries evicted to fit budget')
    assert.ok(
      measureDraftsBytes(stored) <= DRAFTS_BUDGET_BYTES,
      `stored drafts (${measureDraftsBytes(stored)} B) must stay <= ${DRAFTS_BUDGET_BYTES} B`
    )
    assert.ok(
      mounted.bridge.stats.maxMessageBytesFor({ action: 'storage.set', key: 'drafts' }) <=
        ORCA_PANEL_MESSAGE_MAX_BYTES
    )
    assert.equal(mounted.bridge.stats.tooLargeHits, 0)
    assert.equal(mounted.controller.getState().notice, null)
    await mounted.unmount()
  })

  test('Budget guard (AC-36): full budget blocks park, restore, and inline edit without writing drafts and preserves user content', async () => {
    // 3 full 5,000-CJK-char drafts (~45 KB) + 1 medium (~9 KB) = ~54 KB < 60,000 B;
    // adding 1 more full draft (~15 KB) or expanding near-3 to 5,000 CJK chars exceeds 60,000 B!
    const bigText = '汉'.repeat(MAX_DRAFT_LENGTH)
    const threeFullItems = Array.from({ length: 3 }, (_, idx) =>
      makeDraft(`full-${idx}`, `f${String(idx).padStart(2, '0')}${bigText.slice(3)}`, NOW - (idx + 1) * MIN)
    )
    const oneDeleted = {
      id: 'del-big',
      text: bigText,
      parkedAt: NOW - 50 * MIN,
      deletedAt: NOW - 2 * MIN
    }
    const mediumText = '中'.repeat(3000)
    const nearFullItems = [
      ...threeFullItems,
      makeDraft('near-3', mediumText, NOW - 4 * MIN)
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
    await mounted.controller.startEdit('near-3')
    mounted.controller.onEditChange('near-3', bigText)
    await mounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 10)
    await mounted.controller.settled()

    assert.equal(
      nonLocaleSetCalls(mounted.host).filter((c) => c.key === 'drafts').length,
      writesBeforePark,
      'must NOT write drafts when edit exceeds budget'
    )
    assert.equal(mounted.controller.getState().editingId, 'near-3')
    assert.equal(mounted.controller.getState().editSaveState, 'error')
    assert.equal(mounted.controller.getState().editSaveErrorReason, 'budgetFull')
    assert.equal(mounted.controller.getState().drafts.items[3].text, bigText)

    // Clicking Done/collapseEdit while over budget keeps edit open with budgetFull error!
    await mounted.controller.collapseEdit()
    assert.equal(mounted.controller.getState().editingId, 'near-3')
    assert.equal(mounted.controller.getState().editSaveState, 'error')
    assert.equal(mounted.controller.getState().editSaveErrorReason, 'budgetFull')

    // Deleting another long draft frees space so the edited draft can now save cleanly!
    await mounted.controller.deleteItem('full-0')
    assert.equal(mounted.controller.getState().editSaveState, 'saved')
    assert.equal(mounted.controller.getState().editSaveErrorReason, null)
    const storedAfterFree = mounted.host.data().storage.drafts as DraftsData
    assert.ok(measureDraftsBytes(storedAfterFree) <= DRAFTS_BUDGET_BYTES)
    assert.equal(storedAfterFree.items.find((i) => i.id === 'near-3')?.text, bigText)
    assert.equal(mounted.bridge.stats.tooLargeHits, 0)

    await mounted.unmount()
  })

  test('U3-12: inbox merge over budget writes ZERO drafts, keeps inbox keys untouched, shows budgetFullParkNotice, and auto-merges after space is freed', async () => {
    const bigText = '汉'.repeat(MAX_DRAFT_LENGTH)
    const nearFullItems = [
      ...Array.from({ length: 3 }, (_, idx) =>
        makeDraft(`full-${idx}`, `f${String(idx).padStart(2, '0')}${bigText.slice(3)}`, NOW - (idx + 2) * MIN)
      ),
      makeDraft('near-3', '中'.repeat(3000), NOW - 20 * MIN)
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
    assert.equal(countParked(mounted.controller.getState().drafts), 4)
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
    assert.equal(storedAfter.items.length, 4)
    assert.equal(mounted.bridge.stats.tooLargeHits, 0)

    await mounted.unmount()
  })
})

function makePngBytes(size: number, seedByte = 0x42): Uint8Array {
  const buf = new Uint8Array(Math.max(16, size))
  // PNG magic header
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  for (let i = 8; i < buf.byteLength; i += 1) {
    buf[i] = (seedByte + i) & 0xff
  }
  return buf
}

function makeIncomingPng(size: number, seedByte = 0x42, w = 800, h = 480): IncomingImageFile {
  return {
    bytes: makePngBytes(size, seedByte),
    mime: 'image/png',
    w,
    h
  }
}

describe('On Deck v0.3 HTML panel W5 images & sequential copy (H-04 ~ H-13, U3-11)', () => {
  test('H-04, H-05 & H-06: chunked imageWrite (2.5 x 45 KiB -> 3 chunks), upload placeholder, thumbWrite, compose persistence, and duplicate detection (U3-11)', async () => {
    const zhMsg = getMessages('zh-CN')
    const receivedChunks: {
      uploadId: string
      seq: number
      last: boolean
      byteLength: number
      data: Uint8Array
      mime?: string
      w?: number
      h?: number
    }[] = []
    const thumbWrites: { id: string; dataB64: string }[] = []

    let releaseFirstChunk: (() => void) | null = null
    let uploadCounter = 0

    const pendingBytes = new Map<string, Uint8Array[]>()
    const imgBySeed = [makeSampleImage('1'), makeSampleImage('2')]

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '带图草稿测试', NOW - 5 * MIN, NOW - 2 * MIN)
        ])
      },
      locale: 'zh-CN',
      generateThumb: async () => bytesToBase64(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])),
      requests: {
        shown: { ok: true },
        imageWrite: async (input: {
          uploadId: string
          seq: number
          dataB64: string
          last: boolean
          mime?: string
          w?: number
          h?: number
        }) => {
          const decoded = base64ToBytes(input.dataB64)
          receivedChunks.push({
            uploadId: input.uploadId,
            seq: input.seq,
            last: input.last,
            byteLength: decoded.byteLength,
            data: decoded,
            mime: input.mime,
            w: input.w,
            h: input.h
          })
          if (input.seq === 0 && receivedChunks.length === 1) {
            await new Promise<void>((resolve) => {
              releaseFirstChunk = resolve
            })
          }
          const arr = pendingBytes.get(input.uploadId) ?? []
          arr.push(decoded)
          pendingBytes.set(input.uploadId, arr)
          if (!input.last) {
            return { ok: true }
          }
          pendingBytes.delete(input.uploadId)
          const idx = uploadCounter++
          const base = imgBySeed[Math.min(idx, imgBySeed.length - 1)]
          const totalBytes = arr.reduce((sum, c) => sum + c.byteLength, 0)
          return {
            ok: true,
            image: {
              ...base,
              bytes: totalBytes,
              w: input.w ?? base.w,
              h: input.h ?? base.h
            }
          }
        },
        thumbWrite: (input: { id: string; dataB64: string }) => {
          thumbWrites.push(input)
          // Simulate thumbWrite failure on 2nd upload to verify failures are ignored safely
          if (thumbWrites.length === 2) {
            throw hostError('unavailable', 'thumb disk error')
          }
          return { ok: true }
        }
      }
    })

    // 1. Add a 2.5 x 45 KiB image to composer -> verify upload placeholder while in-flight & 3 chunks (45 KiB, 45 KiB, 22.5 KiB)
    const bigSize = Math.floor(2.5 * IMAGE_WRITE_CHUNK_BYTES)
    const bigIncoming = makeIncomingPng(bigSize, 0x11, 1280, 720)
    const uploadPromise = mounted.controller.addImagesToComposer([bigIncoming])
    await flushMicrotasks()

    assert.equal(mounted.controller.getState().composerUploadingCount, 1, 'placeholder shown while uploading')
    assert.ok(releaseFirstChunk, 'first chunk should be in flight')
    ;(releaseFirstChunk as () => void)()

    await uploadPromise
    await mounted.controller.settled()

    assert.equal(mounted.controller.getState().composerUploadingCount, 0)
    assert.equal(receivedChunks.length, 3, '2.5 x 45 KiB split into exactly 3 chunks')
    assert.deepEqual(
      receivedChunks.map((c) => [c.seq, c.last, c.byteLength]),
      [
        [0, false, IMAGE_WRITE_CHUNK_BYTES],
        [1, false, IMAGE_WRITE_CHUNK_BYTES],
        [2, true, bigSize - 2 * IMAGE_WRITE_CHUNK_BYTES]
      ]
    )
    assert.ok(
      mounted.bridge.stats.maxMessageBytesFor({ action: 'plugin.request', name: 'imageWrite' }) <=
        ORCA_PANEL_MESSAGE_MAX_BYTES
    )
    assert.equal(mounted.bridge.stats.tooLargeHits, 0)
    assert.equal(mounted.controller.getState().composerImages.length, 1)
    assert.equal(mounted.controller.getState().composerImages[0].id, imgBySeed[0].id)
    assert.equal(thumbWrites.length, 1)
    assert.equal(thumbWrites[0].id, imgBySeed[0].id)

    // Composer persisted compose.images immediately (survives reload)
    const savedCompose = mounted.host.data().storage.compose as {
      text: string
      images?: DraftImage[]
    }
    assert.equal(savedCompose.images?.length, 1)
    assert.equal(savedCompose.images?.[0].id, imgBySeed[0].id)

    // U3-11: pasting the same image (same sha256) into composer is rejected with neutral duplicateImageNotice (4s)
    uploadCounter = 0 // return same sha256 as imgBySeed[0]
    await mounted.controller.addImagesToComposer([makeIncomingPng(256, 0x11)])
    await mounted.controller.settled()
    assert.equal(mounted.controller.getState().composerImages.length, 1, 'duplicate not added again')
    assert.equal(mounted.controller.getState().composerNotice?.kind, 'duplicateImage')
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().composerNotice!, zhMsg),
      zhMsg.duplicateImageNotice
    )
    await mounted.clock.advance(DUPLICATE_IMAGE_NOTICE_MS + 10)
    assert.equal(mounted.controller.getState().composerNotice, null, 'duplicate notice auto-dismisses at 4s')

    // Remove composer image -> persisted cleanly
    await mounted.controller.removeComposerImage(imgBySeed[0].id)
    assert.equal(mounted.controller.getState().composerImages.length, 0)

    // 2. Add image to an existing draft (drop/paste in edit mode): clears copiedAt, resets copy step, ignores thumbWrite failure
    uploadCounter = 1
    await mounted.controller.startEdit('d-1')
    await mounted.controller.addImagesToDraft('d-1', [makeIncomingPng(1024, 0x22, 640, 480)])
    await mounted.controller.settled()

    const draftAfter = mounted.controller.getState().drafts.items[0]
    assert.equal(draftAfter.images?.length, 1)
    assert.equal(draftAfter.images?.[0].id, imgBySeed[1].id)
    assert.equal(draftAfter.copiedAt, undefined, 'adding image clears copiedAt')
    assert.equal(mounted.controller.getState().copyStepByDraftId['d-1'], undefined)
    assert.equal(thumbWrites.length, 2, 'thumbWrite was attempted and failure safely ignored')
    assert.equal(mounted.controller.getState().editSaveState, 'saved')

    // U3-11: duplicate sha256 on draft -> not added, neutral duplicateImageNotice on card
    uploadCounter = 1
    await mounted.controller.addImagesToDraft('d-1', [makeIncomingPng(1024, 0x22, 640, 480)])
    await mounted.controller.settled()
    assert.equal(mounted.controller.getState().drafts.items[0].images?.length, 1)
    assert.equal(mounted.controller.getState().cardNotices['d-1']?.kind, 'duplicateImage')

    await mounted.unmount()
  })

  test('H-07: enforces 10 MB per-image, 4 images per-draft (partial batch + warning), 300 MB full, bad_image, and write_failed notices', async () => {
    const zhMsg = getMessages('zh-CN')
    let writeMode: 'ok' | 'full' | 'bad_image' | 'write_failed' | 'throw' = 'ok'
    let nextSeed = 0
    const seeds = ['a', 'b', 'c', 'd', 'e', 'f']
    let imageWriteCalls = 0

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '上限测试', NOW - 5 * MIN, undefined, [
            makeSampleImage('0'),
            makeSampleImage('1')
          ])
        ])
      },
      locale: 'zh-CN',
      requests: {
        shown: { ok: true },
        imageWrite: () => {
          imageWriteCalls += 1
          if (writeMode === 'full') return { ok: false, reason: 'full' }
          if (writeMode === 'bad_image') return { ok: false, reason: 'bad_image' }
          if (writeMode === 'write_failed') return { ok: false, reason: 'write_failed' }
          if (writeMode === 'throw') throw hostError('unavailable', 'IPC failed')
          const seed = seeds[nextSeed++ % seeds.length]
          return { ok: true, image: makeSampleImage(seed) }
        }
      }
    })

    // 1. > 10 MB rejected BEFORE imageWrite, warning notice with exact 22 V5 wording (8s)
    const over10Mb = makeIncomingPng(MAX_IMAGE_BYTES + 2 * 1024 * 1024, 0x99)
    await mounted.controller.addImagesToComposer([over10Mb])
    assert.equal(imageWriteCalls, 0, 'over-10MB image rejected before imageWrite')
    assert.equal(mounted.controller.getState().composerNotice?.kind, 'imageTooBig')
    assert.equal(mounted.controller.getState().composerNotice?.tone, 'warning')
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().composerNotice!, zhMsg),
      zhMsg.imageTooBigNotice('12.0 MB')
    )
    await mounted.clock.advance(IMAGE_WARN_NOTICE_MS + 10)
    assert.equal(mounted.controller.getState().composerNotice, null)

    // 2. Draft has 2 images; drop 4 valid files -> adds 2 (up to 4) AND warns about extra 2 (8s)!
    await mounted.controller.addImagesToDraft('d-1', [
      makeIncomingPng(128, 1),
      makeIncomingPng(128, 2),
      makeIncomingPng(128, 3),
      makeIncomingPng(128, 4)
    ])
    await mounted.controller.settled()
    assert.equal(mounted.controller.getState().drafts.items[0].images?.length, 4)
    assert.equal(imageWriteCalls, 2, 'only uploaded up to the 4-image cap')
    assert.equal(mounted.controller.getState().cardNotices['d-1']?.kind, 'tooManyImages')
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().cardNotices['d-1']!, zhMsg),
      zhMsg.tooManyImagesNotice(2)
    )

    // 5th image on already-full 4-image draft -> ZERO imageWrite calls, warns extraCount=1
    await mounted.controller.addImagesToDraft('d-1', [makeIncomingPng(128, 5)])
    assert.equal(imageWriteCalls, 2)
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().cardNotices['d-1']!, zhMsg),
      zhMsg.tooManyImagesNotice(1)
    )
    await mounted.clock.advance(IMAGE_WARN_NOTICE_MS + 10)
    assert.equal(mounted.controller.getState().cardNotices['d-1'], undefined)

    // 3. 300 MB full -> warning imagesFullNotice (8s)
    writeMode = 'full'
    await mounted.controller.addImagesToComposer([makeIncomingPng(128, 6)])
    assert.equal(mounted.controller.getState().composerNotice?.kind, 'imagesFull')
    assert.equal(mounted.controller.getState().composerNotice?.tone, 'warning')
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().composerNotice!, zhMsg),
      zhMsg.imagesFullNotice
    )
    await mounted.clock.advance(IMAGE_WARN_NOTICE_MS + 10)
    assert.equal(mounted.controller.getState().composerNotice, null)

    // 4. bad_image -> danger imageReadFailedNotice (8s)
    writeMode = 'bad_image'
    await mounted.controller.addImagesToComposer([makeIncomingPng(128, 7)])
    assert.equal(mounted.controller.getState().composerNotice?.kind, 'imageReadFailed')
    assert.equal(mounted.controller.getState().composerNotice?.tone, 'danger')
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().composerNotice!, zhMsg),
      zhMsg.imageReadFailedNotice
    )
    await mounted.clock.advance(IMAGE_WARN_NOTICE_MS + 10)
    assert.equal(mounted.controller.getState().composerNotice, null)

    // 5. write_failed / throw -> danger imageSaveFailedNotice, does NOT auto-dismiss
    writeMode = 'throw'
    await mounted.controller.addImagesToComposer([makeIncomingPng(128, 8)])
    assert.equal(mounted.controller.getState().composerNotice?.kind, 'imageSaveFailed')
    assert.equal(mounted.controller.getState().composerNotice?.tone, 'danger')
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().composerNotice!, zhMsg),
      zhMsg.imageSaveFailedNotice
    )
    await mounted.clock.advance(60_000)
    assert.equal(
      mounted.controller.getState().composerNotice?.kind,
      'imageSaveFailed',
      'save failed notice must NOT auto-dismiss'
    )

    await mounted.unmount()
  })

  test('H-08: thumbnail layout slicing (solo vs 3 + +N vs edit all 4) and loadThumb fallback to full image + thumbWrite', async () => {
    const imgs = [
      makeSampleImage('a'),
      makeSampleImage('b'),
      makeSampleImage('c'),
      makeSampleImage('d'),
      makeSampleImage('e')
    ]

    // Layout checks (H-08)
    const solo = computeThumbLayout({ text: '', images: [imgs[0]] }, 'view')
    assert.equal(solo.layout, 'solo')
    assert.equal(solo.visible.length, 1)
    assert.equal(solo.overflowCount, 0)

    const soloEdit = computeThumbLayout({ text: '', images: [imgs[0]] }, 'edit')
    assert.equal(soloEdit.layout, 'grid')
    assert.equal(soloEdit.visible.length, 1)
    assert.equal(soloEdit.overflowCount, 0)

    const textPlusOne = computeThumbLayout({ text: 'hello', images: [imgs[0]] }, 'view')
    assert.equal(textPlusOne.layout, 'grid')
    assert.equal(textPlusOne.visible.length, 1)
    assert.equal(textPlusOne.overflowCount, 0)

    const threeView = computeThumbLayout({ text: 'hello', images: imgs.slice(0, 3) }, 'view')
    assert.equal(threeView.layout, 'grid')
    assert.equal(threeView.visible.length, 3)
    assert.equal(threeView.overflowCount, 0)

    const fourView = computeThumbLayout({ text: 'hello', images: imgs.slice(0, 4) }, 'view')
    assert.equal(fourView.layout, 'grid')
    assert.equal(fourView.visible.length, 3)
    assert.equal(fourView.overflowCount, 1)

    const fiveView = computeThumbLayout({ text: 'hello', images: imgs }, 'view')
    assert.equal(fiveView.layout, 'grid')
    assert.equal(fiveView.visible.length, 3)
    assert.equal(fiveView.overflowCount, 2)

    const fourEdit = computeThumbLayout({ text: 'hello', images: imgs.slice(0, 4) }, 'edit')
    assert.equal(fourEdit.layout, 'grid')
    assert.equal(fourEdit.visible.length, 4)
    assert.equal(fourEdit.overflowCount, 0)

    // loadThumb: direct thumb hit vs status-bar image missing thumb -> falls back to full + thumbWrite (31 §23)
    const fullBytes = makePngBytes(64, 0x33)
    const genThumbB64 = bytesToBase64(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))
    const thumbWrites: { id: string; dataB64: string }[] = []

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '', NOW - MIN, undefined, [imgs[0], imgs[1]])
        ])
      },
      generateThumb: async () => genThumbB64,
      requests: {
        shown: { ok: true },
        imageRead: (input: { id: string; kind: 'thumb' | 'full'; offset: number }) => {
          if (input.id === imgs[0].id && input.kind === 'thumb') {
            return { ok: true, dataB64: genThumbB64, done: true, mime: 'image/jpeg' }
          }
          if (input.id === imgs[1].id && input.kind === 'thumb') {
            return { ok: false, reason: 'missing' }
          }
          if (input.id === imgs[1].id && input.kind === 'full') {
            const half = Math.floor(fullBytes.byteLength / 2)
            if (input.offset === 0) {
              return {
                ok: true,
                dataB64: bytesToBase64(fullBytes.subarray(0, half)),
                done: false,
                mime: 'image/png'
              }
            }
            return {
              ok: true,
              dataB64: bytesToBase64(fullBytes.subarray(half)),
              done: true,
              mime: 'image/png'
            }
          }
          return { ok: false, reason: 'missing' }
        },
        thumbWrite: (input: { id: string; dataB64: string }) => {
          thumbWrites.push(input)
          return { ok: true }
        }
      }
    })

    await mounted.controller.loadThumb(imgs[0].id)
    assert.equal(mounted.controller.getState().imageAssets[imgs[0].id]?.status, 'ready')
    assert.equal(
      mounted.controller.getState().imageAssets[imgs[0].id]?.thumbUrl,
      `data:image/jpeg;base64,${genThumbB64}`
    )

    await mounted.controller.loadThumb(imgs[1].id)
    await mounted.controller.settled()
    assert.equal(mounted.controller.getState().imageAssets[imgs[1].id]?.status, 'ready')
    assert.equal(
      mounted.controller.getState().imageAssets[imgs[1].id]?.thumbUrl,
      `data:image/jpeg;base64,${genThumbB64}`
    )
    assert.deepEqual(thumbWrites, [{ id: imgs[1].id, dataB64: genThumbB64 }])

    await mounted.unmount()
  })

  test('H-09: lightbox viewer open/prev/next/close and copyViewerImage marks copiedAt WITHOUT advancing card sequential copy step', async () => {
    const zhMsg = getMessages('zh-CN')
    const img1 = makeSampleImage('a')
    const img2 = makeSampleImage('b')
    const png1 = makePngBytes(48, 0x01)
    const png2 = makePngBytes(64, 0x02)
    const imageCopyCalls: string[] = []
    let imageCopyOk = true
    let saveAsSyncCalls = 0

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '文字加两张图', NOW - 5 * MIN, undefined, [img1, img2])
        ])
      },
      locale: 'zh-CN',
      saveAs: async () => {
        saveAsSyncCalls += 1
        return { status: 'saved' }
      },
      requests: {
        shown: { ok: true },
        copy: { ok: true },
        imageRead: (input: { id: string; kind: 'thumb' | 'full'; offset: number }) => {
          if (input.id === img1.id && input.kind === 'full') {
            return { ok: true, dataB64: bytesToBase64(png1), done: true, mime: 'image/png' }
          }
          if (input.id === img2.id && input.kind === 'full') {
            return { ok: true, dataB64: bytesToBase64(png2), done: true, mime: 'image/png' }
          }
          return { ok: false, reason: 'missing' }
        },
        imageCopy: (input: { id: string }) => {
          imageCopyCalls.push(input.id)
          return imageCopyOk ? { ok: true } : { ok: false, reason: 'copy_failed' }
        }
      }
    })

    // Advance card sequential copy to step 1 (image 1)
    await mounted.controller.copyNextStep('d-1')
    assert.equal(mounted.controller.getState().copyStepByDraftId['d-1'], 1)

    // Open viewer at index 0
    await mounted.controller.openViewer('d-1', 0)
    let viewer = mounted.controller.getState().viewer!
    assert.ok(viewer)
    assert.equal(viewer.target, 'd-1')
    assert.equal(viewer.imageIndex, 0)
    assert.equal(viewer.loading, false)
    assert.equal(viewer.missing, false)
    assert.ok(viewer.fullUrl && (viewer.fullUrl.startsWith('blob:') || viewer.fullUrl.startsWith('data:')))

    // Next -> 1, Next wraps -> 0, Prev wraps -> 1
    await mounted.controller.viewerNext()
    assert.equal(mounted.controller.getState().viewer?.imageIndex, 1)
    await mounted.controller.viewerNext()
    assert.equal(mounted.controller.getState().viewer?.imageIndex, 0)
    await mounted.controller.viewerPrev()
    assert.equal(mounted.controller.getState().viewer?.imageIndex, 1)

    // Copy image 2 inside viewer -> marks copiedAt, shows copiedImageDoneNotice(2) (4s), DOES NOT advance card step!
    await mounted.controller.copyViewerImage()
    assert.deepEqual(imageCopyCalls, [img2.id])
    assert.equal(
      mounted.controller.getState().copyStepByDraftId['d-1'],
      1,
      'viewer copy MUST NOT advance card sequential copy step (11 V5 S14.5)'
    )
    assert.equal(mounted.controller.getState().viewer?.notice?.kind, 'copiedImageDone')
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().viewer!.notice!, zhMsg),
      zhMsg.copiedImageDoneNotice(2)
    )
    await mounted.clock.advance(COPIED_NOTICE_MS + 10)
    assert.equal(mounted.controller.getState().viewer?.notice, null)

    // Copy failure inside viewer -> red notice + synchronous saveViewerImage
    imageCopyOk = false
    await mounted.controller.copyViewerImage()
    assert.equal(mounted.controller.getState().viewer?.notice?.kind, 'copyImageFailed')
    assert.equal(mounted.controller.getState().viewer?.notice?.tone, 'danger')

    const beforeSaveCalls = saveAsSyncCalls
    const savePromise = mounted.controller.saveViewerImage()
    assert.equal(saveAsSyncCalls, beforeSaveCalls + 1, 'saveViewerImage invokes saveAs synchronously')
    await savePromise

    // Close viewer
    mounted.controller.closeViewer()
    assert.equal(mounted.controller.getState().viewer, null)

    await mounted.unmount()
  })

  test('H-10: removing image in edit mode + Undo restores exact original index, and removing last image from image-only draft deletes cleanly on Done', async () => {
    const zhMsg = getMessages('zh-CN')
    const img0 = makeSampleImage('a')
    const img1 = makeSampleImage('b')
    const img2 = makeSampleImage('c')
    const soloImg = makeSampleImage('d')

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '三张图草稿', NOW - 5 * MIN, undefined, [img0, img1, img2]),
          makeDraft('d-solo', '', NOW - 10 * MIN, undefined, [soloImg])
        ])
      },
      locale: 'zh-CN',
      requests: { shown: { ok: true }, copy: { ok: true } }
    })

    // Advance copy step on d-1 to verify removeDraftImage resets it
    await mounted.controller.copyNextStep('d-1')
    assert.equal(mounted.controller.getState().copyStepByDraftId['d-1'], 1)

    await mounted.controller.startEdit('d-1')
    await mounted.controller.removeDraftImage('d-1', img1.id)

    assert.equal(mounted.controller.getState().editingId, 'd-1', 'remains in edit mode')
    assert.deepEqual(
      mounted.controller.getState().drafts.items[0].images?.map((i) => i.id),
      [img0.id, img2.id]
    )
    assert.equal(mounted.controller.getState().copyStepByDraftId['d-1'], undefined)
    assert.equal(mounted.controller.getState().canUndo, true)
    assert.equal(mounted.controller.getState().notice?.kind, 'imageRemoved')
    assert.equal(renderNoticeText(mounted.controller.getState().notice!, zhMsg), zhMsg.imageRemovedNotice)

    // Undo restores img1 to EXACT index 1 while keeping edit mode open!
    await mounted.controller.undo()
    assert.equal(mounted.controller.getState().editingId, 'd-1')
    assert.deepEqual(
      mounted.controller.getState().drafts.items[0].images?.map((i) => i.id),
      [img0.id, img1.id, img2.id]
    )
    assert.equal(mounted.controller.getState().canUndo, false)
    assert.equal(mounted.controller.getState().notice, null)

    // Remove again and let 5s auto-dismiss expire undo
    await mounted.controller.removeDraftImage('d-1', img2.id)
    assert.equal(mounted.controller.getState().canUndo, true)
    await mounted.clock.advance(IMAGE_REMOVED_NOTICE_MS + 10)
    assert.equal(mounted.controller.getState().notice, null)
    assert.equal(mounted.controller.getState().canUndo, false)

    // Remove last image from image-only draft -> clicking Done removes empty draft WITHOUT entering deleted
    await mounted.controller.startEdit('d-solo')
    await mounted.controller.removeDraftImage('d-solo', soloImg.id)
    assert.equal(mounted.controller.getState().drafts.items.find((d) => d.id === 'd-solo')?.images, undefined)
    await mounted.controller.collapseEdit()
    assert.equal(mounted.controller.getState().drafts.items.some((d) => d.id === 'd-solo'), false)
    assert.equal(mounted.controller.getState().drafts.deleted.length, 0, 'empty draft must NOT enter deleted')

    await mounted.unmount()
  })

  test('H-11: missing image marks status="missing" in thumb and viewer, and can be removed without affecting text', async () => {
    const missingImg = makeSampleImage('f')
    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '保留这段文字', NOW - 5 * MIN, undefined, [missingImg])
        ])
      },
      locale: 'zh-CN',
      requests: {
        shown: { ok: true },
        imageRead: () => ({ ok: false, reason: 'missing' })
      }
    })

    await mounted.controller.loadThumb(missingImg.id)
    assert.equal(mounted.controller.getState().imageAssets[missingImg.id]?.status, 'missing')

    await mounted.controller.openViewer('d-1', 0)
    assert.equal(mounted.controller.getState().viewer?.missing, true)
    assert.equal(mounted.controller.getState().viewer?.fullUrl, null)
    mounted.controller.closeViewer()

    await mounted.controller.startEdit('d-1')
    await mounted.controller.removeDraftImage('d-1', missingImg.id)
    await mounted.controller.collapseEdit()

    const draft = mounted.controller.getState().drafts.items[0]
    assert.equal(draft.text, '保留这段文字')
    assert.equal(draft.images, undefined)

    await mounted.unmount()
  })

  test('H-12: sequential copy cycles text -> img1 -> img2 -> text in 4 clicks, handles image-only labels, and resets on edit/add/remove/reload', async () => {
    const zhMsg = getMessages('zh-CN')
    const enMsg = getMessages('en')
    const img1 = makeSampleImage('a')
    const img2 = makeSampleImage('b')
    const img3 = makeSampleImage('c')
    const actions: string[] = []

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-multi', '正文内容', NOW - 5 * MIN, undefined, [img1, img2]),
          makeDraft('d-solo-img', '', NOW - 6 * MIN, undefined, [img1]),
          makeDraft('d-two-imgs', '', NOW - 7 * MIN, undefined, [img1, img2])
        ])
      },
      locale: 'zh-CN',
      requests: {
        shown: { ok: true },
        copy: (input: { text: string }) => {
          actions.push(`text:${input.text}`)
          return { ok: true }
        },
        imageCopy: (input: { id: string }) => {
          actions.push(`img:${input.id}`)
          return { ok: true }
        },
        imageWrite: () => ({ ok: true, image: img3 })
      }
    })

    // Labels for single image-only & multi image-only
    assert.equal(mounted.controller.getCopyButtonState('d-solo-img').label, zhMsg.copyImageOnly)
    assert.equal(
      getCopyButtonStateForItem({ text: '', images: [img1] }, 0, enMsg).label,
      enMsg.copyImageOnly
    )
    assert.equal(
      mounted.controller.getCopyButtonState('d-two-imgs').label,
      zhMsg.copyImageStep(1, 1, 2)
    )
    await mounted.controller.copyNextStep('d-two-imgs')
    assert.equal(
      mounted.controller.getCopyButtonState('d-two-imgs').label,
      zhMsg.copyImageStep(2, 2, 2)
    )
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().cardNotices['d-two-imgs']!, zhMsg),
      zhMsg.copiedImageNextImageNotice(1, 2)
    )
    await mounted.controller.copyNextStep('d-two-imgs')
    assert.equal(
      mounted.controller.getCopyButtonState('d-two-imgs').label,
      zhMsg.copyImageStep(1, 1, 2)
    )
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().cardNotices['d-two-imgs']!, zhMsg),
      zhMsg.copiedImageDoneNotice(2)
    )

    actions.length = 0

    // 4 clicks on text + 2 images: text (1/3) -> img1 (2/3) -> img2 (3/3) -> text (1/3)
    assert.equal(mounted.controller.getCopyButtonState('d-multi').label, zhMsg.copyTextStep(1, 3))
    assert.equal(mounted.controller.getCopyButtonState('d-multi').shortLabel, '1/3')

    // Click 1: text
    await mounted.controller.copyNextStep('d-multi')
    assert.equal(mounted.controller.getCopyButtonState('d-multi').label, zhMsg.copyImageStep(1, 2, 3))
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().cardNotices['d-multi']!, zhMsg),
      zhMsg.copiedTextNextImageNotice
    )
    await mounted.clock.advance(STEP_COPY_NEXT_NOTICE_MS + 10)
    assert.equal(mounted.controller.getState().cardNotices['d-multi'], undefined)

    // Click 2: image 1
    await mounted.controller.copyNextStep('d-multi')
    assert.equal(mounted.controller.getCopyButtonState('d-multi').label, zhMsg.copyImageStep(2, 3, 3))
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().cardNotices['d-multi']!, zhMsg),
      zhMsg.copiedImageNextImageNotice(1, 2)
    )

    // Click 3: image 2 -> wraps to text (1/3)
    await mounted.controller.copyNextStep('d-multi')
    assert.equal(mounted.controller.getCopyButtonState('d-multi').label, zhMsg.copyTextStep(1, 3))
    assert.equal(
      renderCardNoticeText(mounted.controller.getState().cardNotices['d-multi']!, zhMsg),
      zhMsg.copiedImageDoneNotice(2)
    )

    // Click 4: text again
    await mounted.controller.copyNextStep('d-multi')
    assert.deepEqual(actions, ['text:正文内容', `img:${img1.id}`, `img:${img2.id}`, 'text:正文内容'])
    assert.equal(mounted.controller.getCopyButtonState('d-multi').stepIndex, 1)

    // Reset on edit text (Q15)
    await mounted.controller.startEdit('d-multi')
    mounted.controller.onEditChange('d-multi', '正文内容·修改')
    assert.equal(mounted.controller.getCopyButtonState('d-multi').stepIndex, 0)

    // Advance then reset on addImagesToDraft
    await mounted.controller.copyNextStep('d-multi')
    assert.equal(mounted.controller.getCopyButtonState('d-multi').stepIndex, 1)
    await mounted.controller.addImagesToDraft('d-multi', [makeIncomingPng(128, 0x55)])
    assert.equal(mounted.controller.getCopyButtonState('d-multi').stepIndex, 0)

    // Advance then reset on removeDraftImage
    await mounted.controller.copyNextStep('d-multi')
    assert.equal(mounted.controller.getCopyButtonState('d-multi').stepIndex, 1)
    await mounted.controller.removeDraftImage('d-multi', img3.id)
    assert.equal(mounted.controller.getCopyButtonState('d-multi').stepIndex, 0)

    // Advance then reset on reload (retryLoad)
    await mounted.controller.copyNextStep('d-multi')
    assert.equal(mounted.controller.getCopyButtonState('d-multi').stepIndex, 1)
    await mounted.controller.retryLoad()
    assert.equal(mounted.controller.getCopyButtonState('d-multi').stepIndex, 0)

    await mounted.unmount()
  })

  test('H-13: copy image failure keeps step index, shows non-dismissing danger notice, and saveAsImage invokes deps.saveAs SYNCHRONOUSLY without waiting for imageRead', async () => {
    const zhMsg = getMessages('zh-CN')
    const img1 = makeSampleImage('a')
    const img2 = makeSampleImage('b')
    const fullPng = makePngBytes(120, 0x77)
    let imageReadCalls = 0
    let saveAsCalledSync = false
    let capturedSaveAsOptions: {
      suggestedName?: string
      mimeType?: string
      data: Uint8Array | ArrayBuffer | string
    } | null = null

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '测试失败退路', NOW - 5 * MIN, undefined, [img1, img2])
        ])
      },
      locale: 'zh-CN',
      saveAs: (options) => {
        saveAsCalledSync = true
        capturedSaveAsOptions = options
        return Promise.resolve({ status: 'saved' })
      },
      requests: {
        shown: { ok: true },
        copy: { ok: true },
        imageCopy: () => ({ ok: false, reason: 'copy_failed' }),
        imageRead: (input: { id: string; kind: 'thumb' | 'full'; offset: number }) => {
          imageReadCalls += 1
          assert.equal(input.id, img1.id)
          assert.equal(input.kind, 'full')
          const mid = 60
          if (input.offset === 0) {
            return {
              ok: true,
              dataB64: bytesToBase64(fullPng.subarray(0, mid)),
              done: false,
              mime: 'image/png'
            }
          }
          return {
            ok: true,
            dataB64: bytesToBase64(fullPng.subarray(mid)),
            done: true,
            mime: 'image/png'
          }
        }
      }
    })

    // Step 0 -> text copy succeeds -> now at step 1 (image 1)
    await mounted.controller.copyNextStep('d-1')
    assert.equal(mounted.controller.getState().copyStepByDraftId['d-1'], 1)
    assert.equal(mounted.controller.getCopyButtonState('d-1').label, zhMsg.copyImageStep(1, 2, 3))

    // Step 1 -> imageCopy fails!
    await mounted.controller.copyNextStep('d-1')
    assert.equal(
      mounted.controller.getState().copyStepByDraftId['d-1'],
      1,
      'step index MUST NOT advance on image copy failure'
    )
    assert.equal(mounted.controller.getCopyButtonState('d-1').label, zhMsg.copyImageStep(1, 2, 3))

    const failNotice = mounted.controller.getState().cardNotices['d-1']
    assert.ok(failNotice)
    assert.equal(failNotice.kind, 'copyImageFailed')
    assert.equal(failNotice.tone, 'danger')
    assert.equal(renderCardNoticeText(failNotice, zhMsg), zhMsg.copyImageFailedNotice)

    // Must NOT auto-dismiss
    await mounted.clock.advance(60_000)
    assert.equal(mounted.controller.getState().cardNotices['d-1']?.kind, 'copyImageFailed')

    // Full bytes were preloaded BEFORE showing Save As -> ZERO additional imageRead calls on click,
    // and deps.saveAs is invoked SYNCHRONOUSLY before awaiting anything!
    const readsBeforeClick = imageReadCalls
    assert.equal(readsBeforeClick, 2, 'full image was preloaded in 2 chunks on failure')
    assert.equal(saveAsCalledSync, false)

    const savePromise = mounted.controller.saveAsImage(img1.id)
    assert.equal(
      saveAsCalledSync,
      true,
      'deps.saveAs MUST be invoked synchronously inside the click callback without awaiting imageRead'
    )
    assert.equal(imageReadCalls, readsBeforeClick, 'no extra imageRead during synchronous saveAs')
    const saveResult = await savePromise
    assert.deepEqual(saveResult, { status: 'saved' })
    assert.ok(capturedSaveAsOptions)
    assert.equal((capturedSaveAsOptions as { mimeType?: string }).mimeType, 'image/png')
    assert.deepEqual(
      Array.from((capturedSaveAsOptions as { data: Uint8Array }).data),
      Array.from(fullPng)
    )

    await mounted.unmount()
  })
})

describe('On Deck v0.3.1 HTML panel message limits, throttle, backoff & logging (X2)', () => {
  test('X2-01: strict panel bridge enforces 65,536 B outbound cap, 1,048,576 B result cap, and 120/10s sliding-window rate limit', async () => {
    const mounted = await mountController({
      requests: {
        shown: { ok: true },
        pingSmall: () => ({ ok: true }),
        bigReply: () => ({ ok: true, dataB64: 'A'.repeat(ORCA_PANEL_RESULT_MAX_BYTES + 1) })
      }
    })

    // 1) Outbound message > 65,536 B -> too_large
    let outboundErr: unknown = null
    try {
      await mounted.bridge.storage.set('oversized', 'x'.repeat(ORCA_PANEL_MESSAGE_MAX_BYTES))
    } catch (err) {
      outboundErr = err
    }
    assert.equal((outboundErr as { code?: string })?.code, 'too_large')

    // 2) Worker result > 1,048,576 B -> too_large
    let resultErr: unknown = null
    try {
      await (mounted.bridge.plugin.request as (n: string, p?: JsonValue) => Promise<unknown>)(
        'bigReply',
        {}
      )
    } catch (err) {
      resultErr = err
    }
    assert.equal((resultErr as { code?: string })?.code, 'too_large')

    // 3) 120 messages / 10,000 ms sliding window -> 121st rejects with rate_limited (with and without retryAfterMs)
    await mounted.clock.advance(ORCA_PANEL_RATE_LIMIT_WINDOW_MS + 10)
    for (let i = 0; i < ORCA_PANEL_RATE_LIMIT_MAX; i += 1) {
      await (mounted.bridge.plugin.request as (n: string, p?: JsonValue) => Promise<unknown>)(
        'pingSmall',
        { i }
      )
    }
    let rlErr: unknown = null
    try {
      await (mounted.bridge.plugin.request as (n: string, p?: JsonValue) => Promise<unknown>)(
        'pingSmall',
        { i: 999 }
      )
    } catch (err) {
      rlErr = err
    }
    assert.equal((rlErr as { code?: string })?.code, 'rate_limited')
    assert.ok(typeof (rlErr as { retryAfterMs?: number })?.retryAfterMs === 'number')

    // Omitting retryAfterMs (matching Orca main's admitPluginPanelCall)
    mounted.bridge.setOmitRetryAfterMs(true)
    let rlNoRetryErr: unknown = null
    try {
      await (mounted.bridge.plugin.request as (n: string, p?: JsonValue) => Promise<unknown>)(
        'pingSmall',
        { i: 1000 }
      )
    } catch (err) {
      rlNoRetryErr = err
    }
    assert.equal((rlNoRetryErr as { code?: string })?.code, 'rate_limited')
    assert.equal((rlNoRetryErr as { retryAfterMs?: number })?.retryAfterMs, undefined)

    await mounted.unmount()
  })

  test('X2-02: 200 KiB & 10 MiB upload + readback through strict bridge stay <= 65,536 B / <= 1,048,576 B and match byte-for-byte without starving autosave', async () => {
    const storedImages = new Map<string, Uint8Array>()
    const pendingUploads = new Map<string, Uint8Array[]>()
    let idSeq = 0

    const mounted = await mountController({
      locale: 'en',
      generateThumb: async () => bytesToBase64(new Uint8Array(MAX_THUMB_BYTES).fill(0xab)),
      requests: {
        shown: { ok: true },
        imageWrite: (input: {
          uploadId: string
          seq: number
          dataB64: string
          last: boolean
          w?: number
          h?: number
        }) => {
          const decoded = base64ToBytes(input.dataB64)
          const arr = pendingUploads.get(input.uploadId) ?? []
          arr.push(decoded)
          pendingUploads.set(input.uploadId, arr)
          if (!input.last) {
            return { ok: true }
          }
          pendingUploads.delete(input.uploadId)
          const total = arr.reduce((sum, c) => sum + c.byteLength, 0)
          const merged = new Uint8Array(total)
          let offset = 0
          for (const c of arr) {
            merged.set(c, offset)
            offset += c.byteLength
          }
          idSeq += 1
          const id = String(idSeq).padStart(32, 'a')
          storedImages.set(id, merged)
          return {
            ok: true,
            image: {
              id,
              mime: 'image/png',
              bytes: total,
              w: input.w ?? 1920,
              h: input.h ?? 1080,
              sha256: String(idSeq).padStart(64, 'b')
            }
          }
        },
        imageRead: (input: { id: string; kind: 'thumb' | 'full'; offset: number }) => {
          const data = storedImages.get(input.id)
          if (!data) return { ok: false, reason: 'missing' }
          if (input.kind === 'thumb') return { ok: false, reason: 'missing' }
          const end = Math.min(input.offset + IMAGE_READ_CHUNK_BYTES, data.byteLength)
          const slice = data.subarray(input.offset, end)
          return {
            ok: true,
            dataB64: bytesToBase64(slice),
            done: end >= data.byteLength,
            mime: 'image/png'
          }
        },
        thumbWrite: (input: { id: string; dataB64: string }) => {
          const raw = base64ToBytes(input.dataB64)
          if (raw.byteLength > MAX_THUMB_BYTES) {
            return { ok: false, reason: 'too_big' }
          }
          return { ok: true }
        }
      }
    })

    // 1) 200 KiB upload + thumbWrite (44 KiB) + readback in single window
    const img200k = makeIncomingPng(200 * 1024, 0x31, 800, 600)
    await mounted.controller.addImagesToComposer([img200k])
    await mounted.controller.settled()

    assert.equal(mounted.controller.getState().composerImages.length, 1)
    const id200k = mounted.controller.getState().composerImages[0].id
    assert.deepEqual(storedImages.get(id200k), img200k.bytes)

    // Clear composer images and advance past first window before 10 MiB test
    await mounted.controller.removeComposerImage(id200k)
    await mounted.clock.advance(UPLOAD_RATE_LIMIT_WINDOW_MS + 100)

    // 2) Full 10 MiB (10,485,760 B -> 228 chunks of 45 KiB) upload while autosaving composer concurrently!
    const img10m = makeIncomingPng(MAX_IMAGE_BYTES, 0x55, 3840, 2160)
    const expectedChunks = Math.ceil(MAX_IMAGE_BYTES / IMAGE_WRITE_CHUNK_BYTES)
    assert.equal(expectedChunks, 228)

    let upload10mDone = false
    const upload10mPromise = mounted.controller
      .addImagesToComposer([img10m])
      .finally(() => {
        upload10mDone = true
      })
    // Drain enough microtasks for the first 100 chunks to hit the throttle timer
    await flushMicrotasks(600)

    // While upload is throttled after first 100 chunks, type in composer and trigger autosave!
    assert.equal(mounted.controller.getState().composerUploadingCount, 1)
    assert.equal(upload10mDone, false, '10 MiB upload should be throttled across windows')
    mounted.controller.onComposerChange('Draft typed during 10 MiB upload')
    await mounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 50)
    assert.equal(
      mounted.controller.getState().composerSaveState,
      'saved',
      'autosave must succeed immediately during large upload without hitting rate_limited'
    )
    assert.equal(mounted.bridge.stats.rateLimitHits, 0)

    // Advance virtual clock across remaining throttle windows until 10 MiB upload completes
    for (let step = 0; step < 10 && !upload10mDone; step += 1) {
      await flushMicrotasks(600)
      if (upload10mDone) break
      await mounted.clock.advance(UPLOAD_RATE_LIMIT_WINDOW_MS + 10)
      await flushMicrotasks(600)
    }
    await upload10mPromise
    await mounted.controller.settled()

    assert.equal(mounted.controller.getState().composerImages.length, 1)
    const id10m = mounted.controller.getState().composerImages[0].id
    const stored10m = storedImages.get(id10m)!
    assert.equal(stored10m.byteLength, MAX_IMAGE_BYTES)
    assert.equal(stored10m[0], img10m.bytes[0])
    assert.equal(stored10m[MAX_IMAGE_BYTES - 1], img10m.bytes[MAX_IMAGE_BYTES - 1])
    assert.equal(stored10m[5_000_000], img10m.bytes[5_000_000])

    // Readback 10 MiB via loadFullImage (using 512 KiB worker chunks -> 20 chunks, all <= 1 MiB)
    await mounted.clock.advance(UPLOAD_RATE_LIMIT_WINDOW_MS + 10)
    // Open viewer or call loadFullImage on a fresh controller so cache is cold
    const coldMounted = await mountController({
      locale: 'en',
      requests: {
        shown: { ok: true },
        imageRead: (input: { id: string; kind: 'thumb' | 'full'; offset: number }) => {
          const data = storedImages.get(input.id)
          if (!data) return { ok: false, reason: 'missing' }
          const end = Math.min(input.offset + IMAGE_READ_CHUNK_BYTES, data.byteLength)
          return {
            ok: true,
            dataB64: bytesToBase64(data.subarray(input.offset, end)),
            done: end >= data.byteLength,
            mime: 'image/png'
          }
        }
      }
    })
    const loaded10m = await coldMounted.controller.loadFullImage(id10m)
    assert.ok(loaded10m)
    assert.equal(loaded10m.bytes.byteLength, MAX_IMAGE_BYTES)
    for (let i = 0; i < MAX_IMAGE_BYTES; i += 4093) {
      assert.equal(loaded10m.bytes[i], img10m.bytes[i], `byte mismatch at ${i}`)
    }
    assert.equal(loaded10m.bytes[MAX_IMAGE_BYTES - 1], img10m.bytes[MAX_IMAGE_BYTES - 1])

    // Assert every single outbound message <= 65,536 B, every reply <= 1,048,576 B, zero rateLimitHits, upload <= 100/10s!
    assert.ok(mounted.bridge.stats.maxMessageBytes <= ORCA_PANEL_MESSAGE_MAX_BYTES)
    assert.ok(
      mounted.bridge.stats.maxMessageBytesFor({ action: 'plugin.request', name: 'imageWrite' }) <=
        ORCA_PANEL_MESSAGE_MAX_BYTES
    )
    assert.ok(
      mounted.bridge.stats.maxMessageBytesFor({ action: 'plugin.request', name: 'thumbWrite' }) <=
        ORCA_PANEL_MESSAGE_MAX_BYTES
    )
    assert.ok(coldMounted.bridge.stats.maxResultBytes <= ORCA_PANEL_RESULT_MAX_BYTES)
    assert.ok(
      coldMounted.bridge.stats.maxResultBytesFor('imageRead') <= ORCA_PANEL_RESULT_MAX_BYTES
    )
    assert.equal(mounted.bridge.stats.tooLargeHits, 0)
    assert.equal(mounted.bridge.stats.rateLimitHits, 0)
    assert.equal(coldMounted.bridge.stats.tooLargeResultHits, 0)

    // Verify imageWrite messages never exceed UPLOAD_RATE_LIMIT_MAX (100) in any 10s window
    const writeTimes = mounted.bridge.stats.messages
      .filter((m) => m.action === 'plugin.request' && m.name === 'imageWrite')
      .map((m) => m.at)
    let peakWrites = 0
    for (let r = 0, l = 0; r < writeTimes.length; r += 1) {
      while (writeTimes[r] - writeTimes[l] >= UPLOAD_RATE_LIMIT_WINDOW_MS) l += 1
      if (r - l + 1 > peakWrites) peakWrites = r - l + 1
    }
    assert.ok(peakWrites <= UPLOAD_RATE_LIMIT_MAX, `peak writes ${peakWrites} exceeded ${UPLOAD_RATE_LIMIT_MAX}`)

    await coldMounted.unmount()
    await mounted.unmount()
  })

  test('X2-03: bounded rate_limited backoff retries with retryAfterMs, missing-retryAfterMs 1000ms fallback, clamping, max-retry cap, and clean dispose abort', async () => {
    // 1) imageWrite + imageRead + thumbWrite succeed after rate_limited WITH & WITHOUT retryAfterMs
    let writeCalls = 0
    let readCalls = 0
    let thumbCalls = 0
    const writeTimes: number[] = []
    const readTimes: number[] = []
    const sampleImg = makeSampleImage('c')
    const samplePng = makePngBytes(128, 0x77)

    const mounted = await mountController({
      locale: 'en',
      generateThumb: async () => bytesToBase64(new Uint8Array(64).fill(0x22)),
      requests: {
        shown: { ok: true },
        imageWrite: () => {
          writeCalls += 1
          writeTimes.push(mounted.clock.now())
          if (writeCalls === 1) {
            // Explicit retryAfterMs = 2500
            throw makePanelBridgeError('rate_limited', 'rate limit exceeded', 2500)
          }
          if (writeCalls === 2) {
            // Missing retryAfterMs (like Orca main) -> fallback 1000 ms
            throw makePanelBridgeError('rate_limited', 'rate limit exceeded')
          }
          if (writeCalls === 3) {
            // Clamped low (10 -> 100 ms)
            throw makePanelBridgeError('rate_limited', 'rate limit exceeded', 10)
          }
          return { ok: true, image: sampleImg }
        },
        imageRead: () => {
          readCalls += 1
          readTimes.push(mounted.clock.now())
          if (readCalls === 1) {
            // Clamped high (99999 -> 11000 ms)
            throw makePanelBridgeError('rate_limited', 'rate limit exceeded', 99_999)
          }
          return {
            ok: true,
            dataB64: bytesToBase64(samplePng),
            done: true,
            mime: 'image/png'
          }
        },
        thumbWrite: () => {
          thumbCalls += 1
          if (thumbCalls === 1) {
            throw makePanelBridgeError('rate_limited', 'rate limit exceeded')
          }
          return { ok: true }
        }
      }
    })

    const upPromise = mounted.controller.addImagesToComposer([makeIncomingPng(128, 0x77)])
    await flushMicrotasks()
    assert.equal(writeCalls, 1)

    // First retry waits 2500 ms
    await mounted.clock.advance(2499)
    assert.equal(writeCalls, 1)
    await mounted.clock.advance(1)
    assert.equal(writeCalls, 2)

    // Second retry (no retryAfterMs) waits default 1000 ms
    await mounted.clock.advance(RATE_LIMIT_DEFAULT_RETRY_MS - 1)
    assert.equal(writeCalls, 2)
    await mounted.clock.advance(1)
    assert.equal(writeCalls, 3)

    // Third retry (10 ms clamped to 100 ms) waits 100 ms -> succeeds!
    await mounted.clock.advance(RATE_LIMIT_MIN_RETRY_MS - 1)
    assert.equal(writeCalls, 3)
    await mounted.clock.advance(1)
    await upPromise

    // Advance 1000 ms so thumbWrite's fallback retry also succeeds
    await mounted.clock.advance(RATE_LIMIT_DEFAULT_RETRY_MS)
    await mounted.controller.settled()

    assert.equal(writeCalls, 4)
    assert.equal(thumbCalls, 2)
    assert.equal(mounted.controller.getState().composerImages.length, 1)

    // imageRead clamped high (99,999 -> 11,000 ms)
    const readPromise = mounted.controller.loadFullImage('d'.repeat(32))
    await flushMicrotasks()
    assert.equal(readCalls, 1)
    await mounted.clock.advance(RATE_LIMIT_MAX_RETRY_MS - 1)
    assert.equal(readCalls, 1)
    await mounted.clock.advance(1)
    const loaded = await readPromise
    assert.ok(loaded)
    assert.equal(readCalls, 2)
    assert.deepEqual(Array.from(loaded.bytes), Array.from(samplePng))

    await mounted.unmount()

    // 2) Exhausting RATE_LIMIT_MAX_RETRIES (5 retries -> 6 attempts total) stops cleanly & sets imageSaveFailed
    let exhaustAttempts = 0
    const mountedExhaust = await mountController({
      locale: 'en',
      requests: {
        shown: { ok: true },
        imageWrite: () => {
          exhaustAttempts += 1
          throw makePanelBridgeError('rate_limited', 'always rate limited', 200)
        }
      }
    })
    const exhaustPromise = mountedExhaust.controller.addImagesToComposer([makeIncomingPng(64, 0x11)])
    for (let i = 0; i < RATE_LIMIT_MAX_RETRIES + 2; i += 1) {
      await mountedExhaust.clock.advance(250)
    }
    await exhaustPromise
    assert.equal(exhaustAttempts, RATE_LIMIT_MAX_RETRIES + 1)
    assert.equal(mountedExhaust.controller.getState().composerNotice?.kind, 'imageSaveFailed')
    await mountedExhaust.unmount()

    // 3) dispose() while sleeping in rate_limited backoff aborts immediately with zero leaked timers
    let disposeAttempts = 0
    const mountedDispose = await mountController({
      locale: 'en',
      requests: {
        shown: { ok: true },
        imageWrite: () => {
          disposeAttempts += 1
          throw makePanelBridgeError('rate_limited', 'wait long', 5000)
        }
      }
    })
    const disposeUpload = mountedDispose.controller.addImagesToComposer([makeIncomingPng(64, 0x11)])
    await flushMicrotasks()
    assert.equal(disposeAttempts, 1)
    await mountedDispose.unmount()
    await disposeUpload
    assert.equal(disposeAttempts, 1)
    assert.equal(mountedDispose.clock.pendingCount(), 0)
  })

  test('X2-04: diagnostic console.warn logs error codes/reasons only with ZERO draft text, base64, or paths', async () => {
    const warnings: string[] = []
    const origWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '))
    }

    const secretDraft = 'TOP_SECRET_DRAFT_CONTENT_X2'
    const secretBytes = makePngBytes(96, 0x4a)
    const secretB64 = bytesToBase64(secretBytes)
    const secretPath = '/Users/secret/Library/Application Support/On Deck/images/abc.png'
    let failStorageSet = false

    try {
      const mounted = await mountController({
        locale: 'en',
        generateThumb: async () => secretB64,
        results: {
          'storage.set': () => {
            if (failStorageSet) {
              throw makePanelBridgeError('too_large', `too_large at ${secretPath} ${secretDraft}`)
            }
            return undefined
          }
        },
        requests: {
          shown: { ok: true },
          imageWrite: (input: { seq: number }) => {
            if (input.seq === 0 && warnings.length === 0) {
              throw makePanelBridgeError('too_large', `payload too large ${secretPath} ${secretB64}`)
            }
            if (warnings.length === 1) {
              return { ok: false, reason: 'bad_image' }
            }
            return { ok: true, image: makeSampleImage('e') }
          },
          imageRead: () => ({ ok: false, reason: 'missing' }),
          thumbWrite: () => ({ ok: false, reason: 'too_big' })
        }
      })

      // 1) imageWrite throws too_large
      await mounted.controller.addImagesToComposer([{ bytes: secretBytes, mime: 'image/png', w: 32, h: 32 }])
      // 2) imageWrite returns { ok: false, reason: 'bad_image' }
      await mounted.controller.addImagesToComposer([{ bytes: secretBytes, mime: 'image/png', w: 32, h: 32 }])
      // 3) imageWrite succeeds -> thumbWrite returns { ok: false, reason: 'too_big' }
      await mounted.controller.addImagesToComposer([{ bytes: secretBytes, mime: 'image/png', w: 32, h: 32 }])
      await mounted.controller.settled()
      // 4) imageRead returns { ok: false, reason: 'missing' }
      await mounted.controller.loadFullImage('f'.repeat(32))
      // 5) storage.set fails on compose & drafts
      failStorageSet = true
      mounted.controller.onComposerChange(secretDraft)
      await mounted.clock.advance(AUTO_SAVE_DEBOUNCE_MS + 10)
      await mounted.controller.settled()
      await mounted.controller.park()

      const joined = warnings.join('\n')
      assert.match(joined, /on-deck imageWrite request failed: code=too_large seq=0 rawBytes=96/)
      assert.match(joined, /on-deck imageWrite rejected: reason=bad_image seq=0/)
      assert.match(joined, /on-deck thumbWrite failed: reason=too_big/)
      assert.match(joined, /on-deck imageRead failed: reason=missing kind=full offset=0/)
      assert.match(joined, /on-deck storage\.set failed: key=compose code=too_large/)
      assert.match(joined, /on-deck storage\.set failed: key=drafts code=too_large/)

      // Zero sensitive leaks!
      assert.equal(joined.includes(secretDraft), false)
      assert.equal(joined.includes(secretB64), false)
      assert.equal(joined.includes(secretPath), false)

      await mounted.unmount()
    } finally {
      console.warn = origWarn
    }
  })
})

describe('On Deck v0.3.3 early thumb read race (Z-04)', () => {
  test('Z-04: pasting into composer & editing draft with view-like subscriber issues ZERO imageRead(thumb), runs generateThumb & thumbWrite once each, and transitions loading -> ready', async () => {
    const imgComposer = makeSampleImage('c')
    const imgDraft = makeSampleImage('d')
    const uploadedOrder = [imgComposer, imgDraft]
    let uploadIdx = 0

    const thumbReads: Array<{ id: string; kind: string; offset: number }> = []
    const thumbWrites: Array<{ id: string; dataB64: string }> = []
    const generateCalls: Array<{ bytesLen: number; mime: string }> = []
    const pendingThumbs: Array<(val: string | null) => void> = []

    const mounted = await mountController({
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', 'Z-04 草稿', NOW - 3 * MIN, NOW - 2 * MIN)
        ])
      },
      locale: 'zh-CN',
      generateThumb: (bytes, mime) => {
        generateCalls.push({ bytesLen: bytes.byteLength, mime })
        return new Promise<string | null>((resolve) => {
          pendingThumbs.push(resolve)
        })
      },
      requests: {
        shown: { ok: true },
        imageWrite: (input: { last: boolean }) => {
          if (!input.last) return { ok: true }
          const image = uploadedOrder[uploadIdx++]
          return { ok: true, image }
        },
        imageRead: (input: { id: string; kind: string; offset: number }) => {
          if (input.kind === 'thumb') {
            thumbReads.push(input)
          }
          return { ok: false, reason: 'missing' }
        },
        thumbWrite: (input: { id: string; dataB64: string }) => {
          thumbWrites.push(input)
          return { ok: true }
        }
      }
    })

    const observedStatuses: Record<string, Array<string | undefined>> = {
      [imgComposer.id]: [],
      [imgDraft.id]: []
    }

    // Mimic view.ts: synchronously call loadThumb(img.id) whenever imageAssets[img.id] is undefined
    const unsub = mounted.controller.subscribe((next) => {
      for (const img of next.composerImages) {
        if (next.imageAssets[img.id] === undefined) {
          void mounted.controller.loadThumb(img.id)
        }
        observedStatuses[img.id]?.push(next.imageAssets[img.id]?.status)
      }
      for (const item of next.drafts.items) {
        for (const img of item.images ?? []) {
          if (next.imageAssets[img.id] === undefined) {
            void mounted.controller.loadThumb(img.id)
          }
          observedStatuses[img.id]?.push(next.imageAssets[img.id]?.status)
        }
      }
    })

    try {
      // 1) Paste image into composer
      const composerAddPromise = mounted.controller.addImagesToComposer([
        makeIncomingPng(512, 0x31, 640, 480)
      ])
      await composerAddPromise
      await flushMicrotasks()

      assert.equal(mounted.controller.getState().composerImages.length, 1)
      assert.equal(mounted.controller.getState().imageAssets[imgComposer.id]?.status, 'loading')
      assert.equal(thumbReads.length, 0, 'composer paste must not trigger early imageRead(thumb)')
      assert.equal(generateCalls.length, 1)
      assert.equal(pendingThumbs.length, 1)

      // Even an explicit loadThumb call while generation is in-flight must reuse loadingThumbs, not call imageRead
      const inFlightLoad = mounted.controller.loadThumb(imgComposer.id)
      await flushMicrotasks()
      assert.equal(thumbReads.length, 0)

      const composerThumbB64 = bytesToBase64(new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0x01]))
      pendingThumbs[0](composerThumbB64)
      await inFlightLoad
      await mounted.controller.settled()

      assert.equal(mounted.controller.getState().imageAssets[imgComposer.id]?.status, 'ready')
      assert.equal(
        mounted.controller.getState().imageAssets[imgComposer.id]?.thumbUrl,
        `data:image/jpeg;base64,${composerThumbB64}`
      )
      assert.equal(thumbReads.length, 0)
      assert.equal(generateCalls.length, 1)
      assert.deepEqual(thumbWrites, [{ id: imgComposer.id, dataB64: composerThumbB64 }])
      assert.equal(observedStatuses[imgComposer.id].includes(undefined), false)
      assert.equal(observedStatuses[imgComposer.id][0], 'loading')
      assert.equal(observedStatuses[imgComposer.id].at(-1), 'ready')

      // 2) Paste image into editing draft
      await mounted.controller.startEdit('d-1')
      const draftAddPromise = mounted.controller.addImagesToDraft('d-1', [
        makeIncomingPng(768, 0x32, 800, 600)
      ])
      await draftAddPromise
      await flushMicrotasks()

      assert.equal(mounted.controller.getState().drafts.items[0].images?.length, 1)
      assert.equal(mounted.controller.getState().imageAssets[imgDraft.id]?.status, 'loading')
      assert.equal(thumbReads.length, 0, 'draft paste must not trigger early imageRead(thumb)')
      assert.equal(generateCalls.length, 2)
      assert.equal(pendingThumbs.length, 2)

      // Explicit loadThumb while in-flight also reuses loadingThumbs
      const draftInFlightLoad = mounted.controller.loadThumb(imgDraft.id)
      await flushMicrotasks()
      assert.equal(thumbReads.length, 0)

      const draftThumbB64 = bytesToBase64(new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0x02]))
      pendingThumbs[1](draftThumbB64)
      await draftInFlightLoad
      await mounted.controller.settled()

      assert.equal(mounted.controller.getState().imageAssets[imgDraft.id]?.status, 'ready')
      assert.equal(
        mounted.controller.getState().imageAssets[imgDraft.id]?.thumbUrl,
        `data:image/jpeg;base64,${draftThumbB64}`
      )
      assert.equal(thumbReads.length, 0)
      assert.equal(generateCalls.length, 2)
      assert.deepEqual(thumbWrites, [
        { id: imgComposer.id, dataB64: composerThumbB64 },
        { id: imgDraft.id, dataB64: draftThumbB64 }
      ])
      assert.equal(observedStatuses[imgDraft.id].includes(undefined), false)
      assert.equal(observedStatuses[imgDraft.id][0], 'loading')
      assert.equal(observedStatuses[imgDraft.id].at(-1), 'ready')
    } finally {
      unsub()
      await mounted.unmount()
    }
  })

  test('Z-04: generateThumb returning null or throwing (sync/async) falls back cleanly to blob/data URL and never leaves tile stuck in loading', async () => {
    const warnings: string[] = []
    const origWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '))
    }

    const imgNull = makeSampleImage('1')
    const imgAsyncThrow = makeSampleImage('2')
    const imgSyncThrow = makeSampleImage('3')
    const uploadQueue = [imgNull, imgAsyncThrow, imgSyncThrow]
    let uploadIdx = 0
    let genMode: 'null' | 'asyncThrow' | 'syncThrow' = 'null'
    let thumbReadCalls = 0
    let thumbWriteCalls = 0

    try {
      const mounted = await mountController({
        storage: {
          drafts: makeDraftsStorage([
            makeDraft('d-1', 'fallback test', NOW - 3 * MIN, NOW - 2 * MIN)
          ])
        },
        locale: 'en',
        generateThumb: () => {
          if (genMode === 'syncThrow') {
            throw new Error('sync_canvas_boom')
          }
          if (genMode === 'asyncThrow') {
            return Promise.reject(new Error('async_canvas_boom'))
          }
          return Promise.resolve(null)
        },
        requests: {
          shown: { ok: true },
          imageWrite: (input: { last: boolean }) => {
            if (!input.last) return { ok: true }
            return { ok: true, image: uploadQueue[uploadIdx++] }
          },
          imageRead: (input: { kind: string }) => {
            if (input.kind === 'thumb') thumbReadCalls += 1
            return { ok: false, reason: 'missing' }
          },
          thumbWrite: () => {
            thumbWriteCalls += 1
            return { ok: true }
          }
        }
      })

      const unsub = mounted.controller.subscribe((next) => {
        for (const img of next.composerImages) {
          if (next.imageAssets[img.id] === undefined) {
            void mounted.controller.loadThumb(img.id)
          }
        }
        for (const item of next.drafts.items) {
          for (const img of item.images ?? []) {
            if (next.imageAssets[img.id] === undefined) {
              void mounted.controller.loadThumb(img.id)
            }
          }
        }
      })

      try {
        // 1) generateThumb returns null -> falls back to blob/data URL
        genMode = 'null'
        await mounted.controller.addImagesToComposer([makeIncomingPng(256, 0x41)])
        await mounted.controller.settled()
        const asset1 = mounted.controller.getState().imageAssets[imgNull.id]
        assert.equal(asset1?.status, 'ready')
        assert.ok(
          asset1?.thumbUrl && (asset1.thumbUrl.startsWith('blob:') || asset1.thumbUrl.startsWith('data:')),
          `expected blob/data fallback url, got ${String(asset1?.thumbUrl)}`
        )

        // 2) generateThumb rejects asynchronously (on draft) -> falls back to blob/data URL
        genMode = 'asyncThrow'
        await mounted.controller.startEdit('d-1')
        await mounted.controller.addImagesToDraft('d-1', [makeIncomingPng(256, 0x42)])
        await mounted.controller.settled()
        const asset2 = mounted.controller.getState().imageAssets[imgAsyncThrow.id]
        assert.equal(asset2?.status, 'ready')
        assert.ok(
          asset2?.thumbUrl && (asset2.thumbUrl.startsWith('blob:') || asset2.thumbUrl.startsWith('data:')),
          `expected blob/data fallback url, got ${String(asset2?.thumbUrl)}`
        )

        // 3) generateThumb throws synchronously (on composer) -> falls back to blob/data URL
        genMode = 'syncThrow'
        await mounted.controller.addImagesToComposer([makeIncomingPng(256, 0x43)])
        await mounted.controller.settled()
        const asset3 = mounted.controller.getState().imageAssets[imgSyncThrow.id]
        assert.equal(asset3?.status, 'ready')
        assert.ok(
          asset3?.thumbUrl && (asset3.thumbUrl.startsWith('blob:') || asset3.thumbUrl.startsWith('data:')),
          `expected blob/data fallback url, got ${String(asset3?.thumbUrl)}`
        )

        assert.equal(thumbReadCalls, 0)
        assert.equal(thumbWriteCalls, 0)
      } finally {
        unsub()
        await mounted.unmount()
      }
    } finally {
      console.warn = origWarn
    }
  })
})
