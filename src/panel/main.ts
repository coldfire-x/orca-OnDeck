import type { OrcaFrameApi } from 'orca/frame'
import { MAX_THUMB_BYTES, type ImageMime } from '../model'
import { createPanelController } from './controller'
import { createPanelView } from './view'

declare const orca: OrcaFrameApi

const THUMB_MAX_SIDE_PX = 240
const THUMB_QUALITIES = [0.78, 0.6, 0.4] as const
const JPEG_DATA_PREFIX = 'data:image/jpeg;base64,'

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
      const scale = Math.min(1, THUMB_MAX_SIDE_PX / longest)
      const w = Math.max(1, Math.round(bitmap.width * scale))
      const h = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(bitmap, 0, 0, w, h)

      for (const quality of THUMB_QUALITIES) {
        const dataUrl = canvas.toDataURL('image/jpeg', quality)
        if (!dataUrl.startsWith(JPEG_DATA_PREFIX)) {
          return null
        }
        const b64 = dataUrl.slice(JPEG_DATA_PREFIX.length)
        const estimatedBytes = Math.floor((b64.length * 3) / 4)
        if (estimatedBytes <= MAX_THUMB_BYTES) {
          return b64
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

function bootstrap(): void {
  const root = document.getElementById('app')
  if (!root) return

  const filesApi = orca.files
  const controller = createPanelController({
    storage: orca.storage,
    plugin: orca.plugin,
    locale: orca.locale,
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

bootstrap()
