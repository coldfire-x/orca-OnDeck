// The panel <-> worker contract, declared once: panel and worker both read it.
import type { DraftImage, ImageMime } from './model'

export type ImageWriteErrorReason =
  | 'too_big'
  | 'too_many'
  | 'full'
  | 'bad_image'
  | 'invalid_upload'
  | 'write_failed'

export type ImageReadErrorReason = 'missing' | 'invalid_id'

export type ThumbWriteErrorReason = 'invalid_id' | 'too_big' | 'missing' | 'write_failed'

export type ImageCopyErrorReason = 'invalid_id' | 'missing' | 'copy_failed'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** Copies draft text to the system clipboard via the worker. */
    copy: { input: { text: string }; output: { ok: boolean } }
    /** Reports whether the On Deck panel is currently visible (mounted or responding to ping). */
    shown: { input: { visible: boolean }; output: { ok: boolean } }
    /** Streams chunked image bytes (45 KiB pre-base64) to worker image storage. */
    imageWrite: {
      input: {
        uploadId: string
        seq: number
        dataB64: string
        last: boolean
        mime?: string
        w?: number
        h?: number
      }
      output:
        | { ok: true; image?: DraftImage }
        | { ok: false; reason: ImageWriteErrorReason; bytes?: number }
    }
    /** Reads a stored thumbnail or chunked full image from worker image storage. */
    imageRead: {
      input: { id: string; kind: 'thumb' | 'full'; offset: number }
      output:
        | { ok: true; dataB64: string; done: boolean; mime: ImageMime }
        | { ok: false; reason: ImageReadErrorReason }
    }
    /** Writes a panel-generated thumbnail (<= 44 KiB) for a stored image. */
    thumbWrite: {
      input: { id: string; dataB64: string }
      output: { ok: boolean; reason?: ThumbWriteErrorReason }
    }
    /** Copies a stored image to the system clipboard via worker osascript helper. */
    imageCopy: {
      input: { id: string }
      output: { ok: boolean; reason?: ImageCopyErrorReason }
    }
  }

  interface PluginPanelEvents {
    /** Posted by worker on `ondeck.open` (before toggling and after CLI open) so open panels report `shown`. */
    ping: Record<string, never>
  }
}
