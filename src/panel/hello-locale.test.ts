// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { readFileSync } from 'node:fs'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { resolve } from 'node:path'
import type { PluginBridgeApi, StorageApi } from 'orca/host'
import { assert, describe, mockHost, mountWorker, test, type MockHost } from 'orca/testing'
import { getMessages } from '../i18n'
import { PANEL_HELLO_TIMEOUT_MS, UI_LOCALE_VERSION } from '../model'
import { createPanelController } from './controller'
import {
  waitForPanelLocale,
  type EarlyHelloCapture,
  type HelloLocaleFrameApi,
  type HelloTimerHandle
} from './hello-locale'

class FakeTimerScheduler {
  nowMs = 0
  private nextId = 1
  private timers = new Map<number, { due: number; fn: () => void }>()

  readonly setTimeout = (fn: () => void, ms: number): HelloTimerHandle => {
    const id = this.nextId++
    this.timers.set(id, { due: this.nowMs + Math.max(0, ms), fn })
    return id
  }

  readonly clearTimeout = (handle: HelloTimerHandle): void => {
    this.timers.delete(handle as number)
  }

  get activeCount(): number {
    return this.timers.size
  }

  advance(ms: number): void {
    const target = this.nowMs + ms
    while (true) {
      let earliestId: number | null = null
      let earliestDue = Infinity
      for (const [id, entry] of this.timers.entries()) {
        if (entry.due <= target && entry.due < earliestDue) {
          earliestDue = entry.due
          earliestId = id
        }
      }
      if (earliestId === null) break
      const entry = this.timers.get(earliestId)!
      this.timers.delete(earliestId)
      this.nowMs = entry.due
      entry.fn()
    }
    this.nowMs = target
  }
}

function createFakeFrame(initialLocale: string) {
  let currentLocale = initialLocale
  const themeHandlers = new Set<(payload: { colorScheme: 'light' | 'dark' }) => unknown>()
  let onCallCount = 0

  const frame: HelloLocaleFrameApi & {
    readonly host: { has(method: string): boolean }
  } = {
    get locale() {
      return currentLocale
    },
    host: {
      // Mirrors Orca plugin-panel-shell.ts: C.methods is pre-filled BEFORE hello arrives!
      has: (method: string) => method === 'storage.get' || method === 'storage.set'
    },
    on(event, handler) {
      assert.equal(event, 'theme')
      onCallCount += 1
      themeHandlers.add(handler)
      return {
        dispose() {
          themeHandlers.delete(handler)
        }
      }
    }
  }

  return {
    frame,
    get listenerCount() {
      return themeHandlers.size
    },
    get onCallCount() {
      return onCallCount
    },
    setLocale(next: string) {
      currentLocale = next
    },
    deliverHello(nextLocale: string, colorScheme: 'light' | 'dark' = 'dark') {
      // Exact plugin-panel-shell.ts lines 173-174 ordering: locale is set BEFORE emit('theme').
      currentLocale = nextLocale
      for (const handler of [...themeHandlers]) {
        handler({ colorScheme })
      }
    }
  }
}

async function makeHostStorageAndPlugin(host: MockHost): Promise<{
  storage: StorageApi
  plugin: PluginBridgeApi
  dispose(): Promise<void>
}> {
  let bridgedStorage!: StorageApi
  const bridge = await mountWorker(
    {
      default: (orca) => {
        bridgedStorage = orca.storage
      }
    },
    { host, commands: [] }
  )

  const plugin: PluginBridgeApi = {
    request: async () => ({ ok: true }),
    on: () => ({ dispose() {} })
  }

  return {
    storage: bridgedStorage,
    plugin,
    dispose: async () => {
      await bridge.deactivate()
    }
  }
}

describe('On Deck v0.3.2 Y1: waitForPanelLocale & hello handshake (AC-44, Y-02 ~ Y-04)', () => {
  test('path 1: early theme captured by inline script before main.ts resolves immediately with fromHello=true', async () => {
    const fake = createFakeFrame('en')
    const timers = new FakeTimerScheduler()
    let earlyDisposed = 0
    const earlyCapture: EarlyHelloCapture = {
      themeSeen: true,
      dispose() {
        earlyDisposed += 1
      }
    }

    const result = await waitForPanelLocale({
      frame: fake.frame,
      earlyCapture,
      navigatorLanguage: 'zh-CN',
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    })

    assert.deepEqual(result, { locale: 'en', fromHello: true })
    assert.equal(earlyDisposed, 1)
    assert.equal(fake.onCallCount, 0)
    assert.equal(timers.activeCount, 0)

    // Also verifies zh* normalization when early theme captured zh-Hans
    const fakeZh = createFakeFrame('zh-Hans')
    const zhResult = await waitForPanelLocale({
      frame: fakeZh.frame,
      earlyCapture: { themeSeen: true },
      navigatorLanguage: 'zh-CN',
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    })
    assert.deepEqual(zhResult, { locale: 'zh-CN', fromHello: true })
  })

  test('path 2: waits for theme event even when host.has("storage.get") is already true, then reads hello locale', async () => {
    const fake = createFakeFrame('zh-CN')
    const timers = new FakeTimerScheduler()
    let earlyDisposed = 0

    // Pre-hello state matching real Orca on zh-CN macOS:
    // host.has('storage.get') is ALREADY true, and frame.locale returns navigator.language ('zh-CN').
    assert.equal(fake.frame.host.has('storage.get'), true)
    assert.equal(fake.frame.locale, 'zh-CN')

    let settled = false
    const promise = waitForPanelLocale({
      frame: fake.frame,
      earlyCapture: {
        themeSeen: false,
        dispose() {
          earlyDisposed += 1
        }
      },
      navigatorLanguage: 'zh-CN',
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    }).then((res) => {
      settled = true
      return res
    })

    await Promise.resolve()
    assert.equal(settled, false, 'must NOT short-circuit when host.has("storage.get") starts true')
    assert.equal(fake.listenerCount, 1)
    assert.equal(timers.activeCount, 1)

    // 1 second later, Orca hello arrives with 'en' and emits 'theme'
    timers.advance(1000)
    assert.equal(settled, false)
    fake.deliverHello('en', 'dark')

    const result = await promise
    assert.deepEqual(result, { locale: 'en', fromHello: true })
    assert.equal(fake.listenerCount, 0, 'theme listener must be disposed on resolve')
    assert.equal(timers.activeCount, 0, 'timeout timer must be cleared on resolve')
    assert.equal(earlyDisposed, 1, 'early capture must be disposed on resolve')
  })

  test('path 3 (safety net): no theme captured, but frame.locale is non-empty and differs from navigator.language -> resolves immediately with fromHello=true', async () => {
    const fake = createFakeFrame('en-US')
    const timers = new FakeTimerScheduler()
    let earlyDisposed = 0

    const result = await waitForPanelLocale({
      frame: fake.frame,
      earlyCapture: {
        themeSeen: false,
        dispose() {
          earlyDisposed += 1
        }
      },
      navigatorLanguage: 'zh-CN',
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    })

    assert.deepEqual(result, { locale: 'en', fromHello: true })
    assert.equal(earlyDisposed, 1)
    assert.equal(fake.onCallCount, 0)
    assert.equal(timers.activeCount, 0)

    // Safety net does NOT fire when frame.locale is empty or equals navigator.language or navigatorLanguage is omitted
    const fakeEmpty = createFakeFrame('')
    let emptySettled = false
    const pEmpty = waitForPanelLocale({
      frame: fakeEmpty.frame,
      navigatorLanguage: 'zh-CN',
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    }).then((r) => {
      emptySettled = true
      return r
    })
    await Promise.resolve()
    assert.equal(emptySettled, false)
    timers.advance(PANEL_HELLO_TIMEOUT_MS)
    assert.deepEqual(await pEmpty, { locale: 'en', fromHello: false })

    const fakeNoNav = createFakeFrame('zh-CN')
    let noNavSettled = false
    const pNoNav = waitForPanelLocale({
      frame: fakeNoNav.frame,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    }).then((r) => {
      noNavSettled = true
      return r
    })
    await Promise.resolve()
    assert.equal(noNavSettled, false)
    fakeNoNav.deliverHello('zh-CN')
    assert.deepEqual(await pNoNav, { locale: 'zh-CN', fromHello: true })
  })

  test('path 4: 3,000 ms timeout with frame.locale === navigator.language ("zh-CN") and no theme -> resolves en with fromHello=false', async () => {
    const fake = createFakeFrame('zh-CN')
    const timers = new FakeTimerScheduler()
    let earlyDisposed = 0

    let settled = false
    const promise = waitForPanelLocale({
      frame: fake.frame,
      earlyCapture: {
        themeSeen: false,
        dispose() {
          earlyDisposed += 1
        }
      },
      navigatorLanguage: 'zh-CN',
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    }).then((res) => {
      settled = true
      return res
    })

    timers.advance(PANEL_HELLO_TIMEOUT_MS - 1)
    await Promise.resolve()
    assert.equal(settled, false)

    timers.advance(1)
    const result = await promise
    assert.deepEqual(result, { locale: 'en', fromHello: false })
    assert.equal(fake.listenerCount, 0)
    assert.equal(timers.activeCount, 0)
    assert.equal(earlyDisposed, 1)
  })

  test('AbortSignal cancels waiting cleanly with fromHello=false and disposes listeners/timers', async () => {
    const fake = createFakeFrame('zh-CN')
    const timers = new FakeTimerScheduler()
    const abortController = new AbortController()

    const promise = waitForPanelLocale({
      frame: fake.frame,
      navigatorLanguage: 'zh-CN',
      signal: abortController.signal,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    })

    assert.equal(fake.listenerCount, 1)
    assert.equal(timers.activeCount, 1)
    abortController.abort()

    const result = await promise
    assert.deepEqual(result, { locale: 'en', fromHello: false })
    assert.equal(fake.listenerCount, 0)
    assert.equal(timers.activeCount, 0)
  })

  test('Y-02: hello arrives after 1s with en while navigator.language is zh-CN -> panel renders en and writes { v: 2, locale: "en" }', async () => {
    const fake = createFakeFrame('zh-CN')
    const timers = new FakeTimerScheduler()
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: { v: 1, locale: 'zh-CN' } }
    })
    const { storage, plugin, dispose } = await makeHostStorageAndPlugin(host)

    let controllerCreated = false
    const bootPromise = (async () => {
      const { locale, fromHello } = await waitForPanelLocale({
        frame: fake.frame,
        navigatorLanguage: 'zh-CN',
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout
      })
      controllerCreated = true
      const controller = createPanelController({
        storage,
        plugin,
        locale,
        localeFromHello: fromHello
      })
      await controller.ready
      await controller.settled()
      return controller
    })()

    // Before hello: panel has not rendered and has NOT written uiLocale
    timers.advance(500)
    await Promise.resolve()
    assert.equal(controllerCreated, false)
    assert.equal(host.callsOf('storage.set').length, 0)

    // At 1s, hello arrives with en
    timers.advance(500)
    fake.deliverHello('en', 'dark')

    const controller = await bootPromise
    assert.equal(controller.getState().locale, 'en')
    const msg = getMessages(controller.getState().locale)
    assert.equal(msg.locale, 'en')
    assert.equal(msg.parkButton, 'Park')
    assert.deepEqual(host.data().storage.uiLocale, { v: UI_LOCALE_VERSION, locale: 'en' })
    controller.dispose()
    await dispose()
  })

  test('Y-03: hello never arrives (3s timeout) while navigator.language is zh-CN -> panel renders en and writes NOTHING to uiLocale', async () => {
    const fake = createFakeFrame('zh-CN')
    const timers = new FakeTimerScheduler()
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {}
    })
    const { storage, plugin, dispose } = await makeHostStorageAndPlugin(host)

    const bootPromise = (async () => {
      const { locale, fromHello } = await waitForPanelLocale({
        frame: fake.frame,
        navigatorLanguage: 'zh-CN',
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout
      })
      const controller = createPanelController({
        storage,
        plugin,
        locale,
        localeFromHello: fromHello
      })
      await controller.ready
      await controller.settled()
      return controller
    })()

    timers.advance(PANEL_HELLO_TIMEOUT_MS)
    const controller = await bootPromise
    assert.equal(controller.getState().locale, 'en')
    assert.equal(getMessages(controller.getState().locale).parkButton, 'Park')
    assert.equal(host.data().storage.uiLocale, undefined)
    assert.equal(
      (host.callsOf('storage.set') as { key: string }[]).filter((c) => c.key === 'uiLocale').length,
      0
    )
    controller.dispose()
    await dispose()
  })

  test('manifest & index.html Y1/Z1 checks: ondeck.open title is "On Deck: Open/Close" and inline early-theme capture precedes main.ts', () => {
    const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd()
    const manifestRaw = readFileSync(resolve(cwd, 'orca-plugin.json'), 'utf8')
    const manifest = JSON.parse(manifestRaw) as {
      contributes: { commands: Array<{ id: string; title: string }> }
    }
    const openCmd = manifest.contributes.commands.find((c) => c.id === 'ondeck.open')
    assert.ok(openCmd, 'ondeck.open command must exist in manifest')
    assert.equal(openCmd.title, 'On Deck: Open/Close')

    const indexHtml = readFileSync(resolve(cwd, 'src/panel/index.html'), 'utf8')
    const inlineIdx = indexHtml.indexOf('__ondeckHelloThemeSeen')
    const moduleIdx = indexHtml.indexOf('<script type="module" src="./main.ts"></script>')
    assert.ok(inlineIdx > 0, 'index.html must include early inline theme capture script')
    assert.ok(moduleIdx > inlineIdx, 'early inline script must precede module main.ts')
    assert.equal(indexHtml.includes('orca.on(\'theme\''), true)
  })
})
