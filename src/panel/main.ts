import type { OrcaFrameApi } from 'orca/frame'
import { MAX_THUMB_BYTES, type ImageMime } from '../model'
import { createPanelController } from './controller'
import { waitForPanelLocale, type EarlyHelloCapture } from './hello-locale'
import { createPanelView } from './view'

declare const orca: OrcaFrameApi

const THUMB_MAX_SIDES_PX = [240, 180, 120, 80] as const
const THUMB_QUALITIES = [0.78, 0.6, 0.4, 0.25] as const
const JPEG_DATA_PREFIX = 'data:image/jpeg;base64,'

function estimateBase64Bytes(b64: string): number {
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding)
}

async function generateThumb(bytes: Uint8Array, mime: ImageMime): Promise<string | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return null
  }
  try {
    const copy = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(copy).set(bytes)
    const blob = new Blob([copy], { type: mime })
    const bitmap = await createImageBitmap(blob)
    try {
      const longest = Math.max(bitmap.width, bitmap.height, 1)
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      if (!ctx) return null

      for (const maxSide of THUMB_MAX_SIDES_PX) {
        const scale = Math.min(1, maxSide / longest)
        const w = Math.max(1, Math.round(bitmap.width * scale))
        const h = Math.max(1, Math.round(bitmap.height * scale))
        canvas.width = w
        canvas.height = h
        ctx.clearRect(0, 0, w, h)
        ctx.drawImage(bitmap, 0, 0, w, h)

        for (const quality of THUMB_QUALITIES) {
          const dataUrl = canvas.toDataURL('image/jpeg', quality)
          if (!dataUrl.startsWith(JPEG_DATA_PREFIX)) {
            return null
          }
          const b64 = dataUrl.slice(JPEG_DATA_PREFIX.length)
          if (estimateBase64Bytes(b64) <= MAX_THUMB_BYTES) {
            return b64
          }
        }
      }
      return null
    } finally {
      bitmap.close()
    }
  } catch {
    return null
  }
}

type EarlyHelloWindow = Window & {
  __ondeckHelloThemeSeen?: boolean
  __ondeckHelloThemeSub?: { dispose(): void }
}

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app')
  if (!root) return

  const abortController = typeof AbortController === 'function' ? new AbortController() : null
  let unloaded = false
  const onEarlyUnload = (): void => {
    unloaded = true
    abortController?.abort()
  }
  window.addEventListener('pagehide', onEarlyUnload)
  window.addEventListener('beforeunload', onEarlyUnload)

  const earlyWindow = window as EarlyHelloWindow
  const earlyCapture: EarlyHelloCapture = {
    get themeSeen() {
      return earlyWindow.__ondeckHelloThemeSeen === true
    },
    dispose() {
      const sub = earlyWindow.__ondeckHelloThemeSub
      earlyWindow.__ondeckHelloThemeSub = undefined
      try {
        sub?.dispose()
      } catch {
        // Ignore disposal errors
      }
    }
  }

  const { locale, fromHello } = await waitForPanelLocale({
    frame: orca,
    earlyCapture,
    navigatorLanguage: typeof navigator !== 'undefined' ? navigator.language : undefined,
    signal: abortController?.signal
  })

  window.removeEventListener('pagehide', onEarlyUnload)
  window.removeEventListener('beforeunload', onEarlyUnload)
  if (unloaded) return

  const filesApi = orca.files
  const controller = createPanelController({
    storage: orca.storage,
    plugin: orca.plugin,
    locale,
    localeFromHello: fromHello,
    files: filesApi,
    saveAs: filesApi ? (options) => filesApi.saveAs(options) : undefined,
    generateThumb
  })

  const view = createPanelView(root, controller)
  const unsubState = controller.subscribe((state) => {
    view.update(state)
  })

  // Orca already updates --orca-* tokens and html.light/html.dark before firing 'theme'.
  const themeSub = orca.on('theme', () => {
    // No-op: CSS variables & light/dark class react immediately without storage/request side effects.
  })

  let cleanedUp = false
  const cleanup = (): void => {
    if (cleanedUp) return
    cleanedUp = true
    unsubState()
    try {
      themeSub.dispose()
    } catch {
      // Ignore disposal errors on unload
    }
    view.dispose()
    controller.dispose()
  }

  window.addEventListener('pagehide', cleanup)
  window.addEventListener('beforeunload', cleanup)
}

void bootstrap()
