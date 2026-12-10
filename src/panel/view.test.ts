import type { Disposable, JsonValue, PluginBridgeApi, StorageApi } from 'orca/host'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { getMessages } from '../i18n'
import type { DraftImage } from '../model'
import {
  bytesToBase64,
  createPanelController,
  type PanelController,
  type SaveAsFn
} from './controller'
import { createPanelView } from './view'

const NOW = 1_760_000_000_000
const MIN = 60_000

class FakeClassList {
  private set = new Set<string>()
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.set.add(token)
      return true
    }
    if (force === false) {
      this.set.delete(token)
      return false
    }
    if (this.set.has(token)) {
      this.set.delete(token)
      return false
    }
    this.set.add(token)
    return true
  }
  contains(token: string): boolean {
    return this.set.has(token)
  }
  toString(): string {
    return [...this.set].join(' ')
  }
  setFromString(raw: string): void {
    this.set.clear()
    for (const part of raw.split(/\s+/)) {
      if (part) this.set.add(part)
    }
  }
}

class FakeElement {
  tagName: string
  parentNode: FakeElement | null = null
  childNodes: FakeElement[] = []
  attributes = new Map<string, string>()
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  classList = new FakeClassList()
  hidden = false
  disabled = false
  readOnly = false
  draggable = true
  tabIndex = -1
  rows = 0
  maxLength = 0
  scrollHeight = 40
  title = ''
  type = ''
  value = ''
  placeholder = ''
  src = ''
  alt = ''
  lang = ''
  private _textContent = ''
  private listeners = new Map<string, Set<(event: unknown) => void>>()

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
  }

  get className(): string {
    return this.classList.toString()
  }
  set className(val: string) {
    this.classList.setFromString(val)
  }

  get textContent(): string {
    if (this.childNodes.length === 0) return this._textContent
    return this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(val: string) {
    this.childNodes = []
    this._textContent = val
  }

  get firstChild(): FakeElement | null {
    return this.childNodes[0] ?? null
  }
  get firstElementChild(): FakeElement | null {
    return this.childNodes[0] ?? null
  }
  get childElementCount(): number {
    return this.childNodes.length
  }
  get nextSibling(): FakeElement | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
      ? this.parentNode.childNodes[idx + 1]
      : null
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) {
      child.parentNode.removeChild(child)
    }
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      this.appendChild(node)
    }
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  insertBefore(node: FakeElement, refNode: FakeElement | null): FakeElement {
    if (node.parentNode) {
      node.parentNode.removeChild(node)
    }
    if (refNode === null) {
      return this.appendChild(node)
    }
    const idx = this.childNodes.indexOf(refNode)
    if (idx === -1) {
      return this.appendChild(node)
    }
    node.parentNode = this
    this.childNodes.splice(idx, 0, node)
    return node
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.childNodes) {
      child.parentNode = null
    }
    this.childNodes = []
    this._textContent = ''
    for (const node of nodes) {
      this.appendChild(node)
    }
  }

  addEventListener(type: string, fn: (event: unknown) => void): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(fn)
  }

  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(fn)
  }

  dispatchEvent(event: {
    type: string
    target?: unknown
    key?: string
    defaultPrevented?: boolean
    preventDefault?: () => void
    stopPropagation?: () => void
    clipboardData?: unknown
    dataTransfer?: unknown
  }): boolean {
    const evt = {
      ...event,
      target: event.target ?? this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
        event.defaultPrevented = true
      },
      stopPropagation() {}
    }
    const set = this.listeners.get(event.type)
    if (set) {
      for (const fn of [...set]) {
        fn(evt)
      }
    }
    return !evt.defaultPrevented
  }

  click(): void {
    this.dispatchEvent({ type: 'click' })
  }

  focus(): void {}
  setSelectionRange(_start: number, _end: number): void {}

  contains(other: FakeElement | null): boolean {
    let cur = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this
    while (cur) {
      if (matchesSimpleSelector(cur, selector)) return cur
      cur = cur.parentNode
    }
    return null
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = []
    const walk = (node: FakeElement) => {
      for (const child of node.childNodes) {
        if (matchesSimpleSelector(child, selector)) {
          out.push(child)
        }
        walk(child)
      }
    }
    walk(this)
    return out
  }
}

function matchesSimpleSelector(el: FakeElement, selector: string): boolean {
  if (selector.startsWith('.')) {
    return el.classList.contains(selector.slice(1))
  }
  const attrMatch = /^\[data-([a-z-]+)="([^"]+)"\]$/.exec(selector)
  if (attrMatch) {
    const camel = attrMatch[1].replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
    return el.dataset[camel] === attrMatch[2]
  }
  return el.tagName === selector.toUpperCase()
}

class FakeDocument {
  documentElement = new FakeElement('html')
  private listeners = new Map<string, Set<(event: unknown) => void>>()

  createElement(tag: string): FakeElement {
    return new FakeElement(tag)
  }

  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(tag)
  }

  addEventListener(type: string, fn: (event: unknown) => void): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(fn)
  }

  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(fn)
  }

  dispatchEvent(event: { type: string; key?: string; target?: unknown }): void {
    const evt = {
      ...event,
      preventDefault() {},
      stopPropagation() {}
    }
    const set = this.listeners.get(event.type)
    if (set) {
      for (const fn of [...set]) {
        fn(evt)
      }
    }
  }
}

function makeSampleImage(seed: string): DraftImage {
  return {
    id: seed.repeat(32),
    mime: 'image/png',
    bytes: 12_345,
    w: 640,
    h: 480,
    sha256: seed.repeat(64)
  }
}

function makePngBytes(size: number): Uint8Array {
  const buf = new Uint8Array(size)
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  return buf
}

async function withFakeDom<T>(fn: (doc: FakeDocument, root: FakeElement) => Promise<T>): Promise<T> {
  const prevDoc = (globalThis as { document?: unknown }).document
  const prevCss = (globalThis as { CSS?: unknown }).CSS
  const doc = new FakeDocument()
  const root = doc.createElement('main')
  ;(globalThis as { document?: unknown }).document = doc
  ;(globalThis as { CSS?: unknown }).CSS = { escape: (s: string) => s }
  try {
    return await fn(doc, root)
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: unknown }).document
    } else {
      ;(globalThis as { document?: unknown }).document = prevDoc
    }
    if (prevCss === undefined) {
      delete (globalThis as { CSS?: unknown }).CSS
    } else {
      ;(globalThis as { CSS?: unknown }).CSS = prevCss
    }
  }
}

async function mountViewHarness(options: {
  storage?: Record<string, JsonValue>
  locale?: string
  requests?: Record<string, unknown>
  saveAs?: SaveAsFn
  doc: FakeDocument
  root: FakeElement
}): Promise<{
  controller: PanelController
  cleanup: () => Promise<void>
}> {
  const host = mockHost({
    capabilities: ['storage:own'],
    storage: options.storage ?? {}
  })
  let bridgedStorage!: StorageApi
  const worker = await mountWorker(
    {
      default: (orca) => {
        bridgedStorage = orca.storage
      }
    },
    { host, commands: [] }
  )

  const requests = options.requests ?? {}
  const plugin: PluginBridgeApi = {
    request: (async (name: string, input?: JsonValue) => {
      const handler = requests[name]
      if (typeof handler === 'function') {
        return await (handler as (arg: unknown) => unknown)(input)
      }
      return handler ?? { ok: true }
    }) as PluginBridgeApi['request'],
    on: ((): Disposable => ({ dispose() {} })) as PluginBridgeApi['on']
  }

  const controller = createPanelController({
    storage: bridgedStorage,
    plugin,
    locale: options.locale ?? 'zh-CN',
    saveAs: options.saveAs,
    now: () => NOW
  })

  const view = createPanelView(options.root as unknown as HTMLElement, controller)
  const unsub = controller.subscribe((next) => {
    view.update(next)
  })

  await controller.ready
  await controller.settled()

  return {
    controller,
    async cleanup() {
      unsub()
      view.dispose()
      controller.dispose()
      await worker.deactivate()
    }
  }
}

describe('On Deck v0.3 HTML panel W5 DOM view (H-08, H-09, H-11, H-13, paste/drop, deleted)', () => {
  test('H-08, H-09, H-11 & H-13 DOM: solo preview, 3 + +1 overflow, edit 4 with X, missing tile, lightbox Esc/nav, synchronous Save As button, and Recently Deleted badge without thumbs', async () => {
    await withFakeDom(async (doc, root) => {
      const zhMsg = getMessages('zh-CN')
      const img1 = makeSampleImage('a')
      const img2 = makeSampleImage('b')
      const img3 = makeSampleImage('c')
      const img4 = makeSampleImage('d')
      const missingImg = makeSampleImage('f')
      const pngBytes = makePngBytes(64)
      const thumbB64 = bytesToBase64(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))

      let saveAsCalledSync = false

      const { controller, cleanup } = await mountViewHarness({
        doc,
        root,
        locale: 'zh-CN',
        storage: {
          drafts: {
            v: 1,
            items: [
              { id: 'd-solo', text: '', parkedAt: NOW - MIN, updatedAt: NOW - MIN, images: [img1] },
              {
                id: 'd-four',
                text: '四张图草稿',
                parkedAt: NOW - 2 * MIN,
                updatedAt: NOW - 2 * MIN,
                images: [img1, img2, img3, img4]
              },
              {
                id: 'd-missing',
                text: '图丢了字还在',
                parkedAt: NOW - 3 * MIN,
                updatedAt: NOW - 3 * MIN,
                images: [missingImg]
              }
            ],
            deleted: [
              {
                id: 'del-1',
                text: '删掉的带图草稿',
                parkedAt: NOW - 10 * MIN,
                deletedAt: NOW - 5 * MIN,
                images: [img1, img2]
              }
            ]
          } as unknown as JsonValue
        },
        saveAs: () => {
          saveAsCalledSync = true
          return Promise.resolve({ status: 'saved' })
        },
        requests: {
          shown: { ok: true },
          copy: { ok: true },
          imageCopy: () => ({ ok: false, reason: 'copy_failed' }),
          imageRead: (input: { id: string; kind: 'thumb' | 'full'; offset: number }) => {
            if (input.id === missingImg.id) {
              return { ok: false, reason: 'missing' }
            }
            if (input.kind === 'thumb') {
              return { ok: true, dataB64: thumbB64, done: true, mime: 'image/jpeg' }
            }
            return { ok: true, dataB64: bytesToBase64(pngBytes), done: true, mime: 'image/png' }
          }
        }
      })

      // H-08: solo image-only card uses solo layout and has no fake .card-body
      const soloCard = root.querySelector('[data-testid="draft-card-d-solo"]')!
      assert.ok(soloCard)
      assert.equal(soloCard.querySelector('.card-body'), null)
      const soloThumbs = soloCard.querySelector('[data-testid="thumbs-d-solo"]')!
      assert.equal(soloThumbs.dataset.layout, 'solo')
      assert.equal(soloThumbs.querySelectorAll('.thumb-tile').length, 1)
      const soloImg = soloThumbs.querySelector('img')!
      assert.ok(soloImg.src.startsWith('data:') || soloImg.src.startsWith('blob:'))

      // H-08: 4-image card in view mode shows 3 thumbnails + "+1" tile, no remove X buttons
      const fourCard = root.querySelector('[data-testid="draft-card-d-four"]')!
      const fourThumbs = fourCard.querySelector('[data-testid="thumbs-d-four"]')!
      assert.equal(fourThumbs.dataset.layout, 'grid')
      assert.equal(fourThumbs.querySelectorAll('img').length, 3)
      const moreTile = fourThumbs.querySelector('[data-testid="thumb-more-d-four"]')!
      assert.equal(moreTile.textContent, '+1')
      assert.equal(fourThumbs.querySelectorAll('.thumb-remove').length, 0)

      // H-08 edit mode: shows all 4 thumbnails + 4 remove X buttons
      await controller.startEdit('d-four')
      const fourEditCard = root.querySelector('[data-testid="draft-card-d-four"]')!
      assert.equal(fourEditCard.querySelectorAll('img').length, 4)
      assert.equal(fourEditCard.querySelectorAll('.thumb-remove').length, 4)
      await controller.collapseEdit()

      // H-11: missing image tile shows "图片不见了" and keeps text
      const missingCard = root.querySelector('[data-testid="draft-card-d-missing"]')!
      const missingBadge = missingCard.querySelector(`[data-testid="thumb-missing-${missingImg.id}"]`)!
      assert.equal(missingBadge.textContent, zhMsg.missingImage)
      assert.equal(missingCard.querySelector('.card-body')?.textContent, '图丢了字还在')

      // H-09: clicking thumbnail opens lightbox, Next advances, Esc closes
      const firstThumb = fourCard.querySelector(`[data-testid="thumb-d-four-${img1.id}"]`)!
      firstThumb.click()
      await controller.settled()

      const viewerEl = root.querySelector('[data-testid="image-viewer"]')!
      assert.ok(viewerEl)
      assert.equal(viewerEl.querySelector('[data-testid="viewer-counter"]')?.textContent, '图片 1 / 4')
      assert.equal(viewerEl.querySelector('[data-testid="viewer-meta"]')?.textContent, '640×480 · 12 KB')
      const viewerImg = viewerEl.querySelector('[data-testid="viewer-image"]')!
      assert.ok(viewerImg.src.startsWith('blob:') || viewerImg.src.startsWith('data:'))

      viewerEl.querySelector('[data-testid="viewer-next"]')!.click()
      await controller.settled()
      assert.equal(
        root.querySelector('[data-testid="viewer-counter"]')?.textContent,
        '图片 2 / 4'
      )

      doc.dispatchEvent({ type: 'keydown', key: 'Escape' })
      assert.equal(root.querySelector('[data-testid="image-viewer"]'), null)

      // H-13 DOM: image copy failure renders Save As button that calls deps.saveAs SYNCHRONOUSLY on click
      await controller.copyNextStep('d-solo')
      await controller.settled()
      const saveAsBtn = root.querySelector('[data-testid="card-d-solo-save-as"]')!
      assert.ok(saveAsBtn)
      assert.equal(saveAsCalledSync, false)
      saveAsBtn.click()
      assert.equal(
        saveAsCalledSync,
        true,
        'clicking Save As button in card notice invokes deps.saveAs synchronously'
      )

      // Recently Deleted shows text + image badge with ZERO thumbnails (21 V5 §6)
      controller.setRecentlyDeletedOpen(true)
      const delItem = root.querySelector('[data-testid="deleted-item-del-1"]')!
      assert.ok(delItem.textContent.includes('删掉的带图草稿'))
      assert.ok(delItem.textContent.includes(zhMsg.imageBadge(2)))
      assert.equal(delItem.querySelectorAll('img').length, 0)

      await cleanup()
    })
  })

  test('Paste handler: image paste prevents default and triggers imageWrite; text-only paste does NOT prevent default', async () => {
    await withFakeDom(async (doc, root) => {
      const imgSample = makeSampleImage('9')
      let imageWrites = 0

      const { controller, cleanup } = await mountViewHarness({
        doc,
        root,
        locale: 'en',
        requests: {
          shown: { ok: true },
          imageWrite: () => {
            imageWrites += 1
            return { ok: true, image: imgSample }
          }
        }
      })

      const composerInput = root.querySelector('[data-testid="composer"]')!
      // 1. Text-only paste -> does NOT preventDefault
      const textPasteEvt = {
        type: 'paste',
        defaultPrevented: false,
        clipboardData: { files: [], items: [] }
      }
      composerInput.dispatchEvent(textPasteEvt)
      assert.equal(textPasteEvt.defaultPrevented, false)
      assert.equal(imageWrites, 0)

      // 2. Image paste -> preventsDefault and triggers imageWrite
      const fakeFile = {
        type: 'image/png',
        name: 'shot.png',
        async arrayBuffer() {
          const bytes = makePngBytes(32)
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        }
      }
      const imgPasteEvt = {
        type: 'paste',
        defaultPrevented: false,
        clipboardData: { files: [fakeFile], items: [] }
      }
      composerInput.dispatchEvent(imgPasteEvt)
      assert.equal(imgPasteEvt.defaultPrevented, true)
      await new Promise((r) => setTimeout(r, 10))
      await controller.settled()
      assert.equal(imageWrites, 1)
      assert.equal(controller.getState().composerImages.length, 1)

      // 3. Failing file.arrayBuffer() on paste -> caught cleanly (no unhandled rejection), logs code-only, surfaces imageSaveFailed notice
      const warnings: string[] = []
      const origWarn = console.warn
      console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(' '))
      }
      try {
        const brokenFile = {
          type: 'image/png',
          name: 'SECRET_FILENAME_SHOULD_NOT_LEAK.png',
          async arrayBuffer() {
            const err = new Error('cannot read /Users/secret/file.png') as Error & { code?: string }
            err.code = 'NotReadableError'
            throw err
          }
        }
        const brokenPasteEvt = {
          type: 'paste',
          defaultPrevented: false,
          clipboardData: { files: [brokenFile], items: [] }
        }
        composerInput.dispatchEvent(brokenPasteEvt)
        assert.equal(brokenPasteEvt.defaultPrevented, true)
        await new Promise((r) => setTimeout(r, 15))
        await controller.settled()

        assert.equal(controller.getState().composerNotice?.kind, 'imageSaveFailed')
        assert.equal(controller.getState().composerNotice?.tone, 'danger')
        const joined = warnings.join('\n')
        assert.match(joined, /on-deck incoming image read failed: code=NotReadableError/)
        assert.equal(joined.includes('SECRET_FILENAME_SHOULD_NOT_LEAK'), false)
        assert.equal(joined.includes('/Users/secret/'), false)
      } finally {
        console.warn = origWarn
      }

      await cleanup()
    })
  })
})
