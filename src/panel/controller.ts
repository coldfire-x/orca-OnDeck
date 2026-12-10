import type { Disposable, JsonValue, PluginBridgeApi, StorageApi } from 'orca/host'
import '../protocol'
import { getMessages, type DraftActionKey, type Messages } from '../i18n'
import {
  COPY_PREVIEW_CHARS,
  IMAGE_WRITE_CHUNK_BYTES,
  MAX_DRAFT_LENGTH,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_DRAFT,
  STORAGE_KEY_COMPOSE,
  STORAGE_KEY_DRAFTS,
  STORAGE_KEY_UI_LOCALE,
  UI_LOCALE_VERSION,
  applyInbox,
  canPark,
  clampCopyStepIndex,
  clampText,
  clearCopiedDrafts,
  createCompose,
  createEmptyCompose,
  createEmptyDrafts,
  deleteDraft,
  editDraft,
  editDraftImages,
  finishEditDraft,
  fitDraftsBudget,
  formatImageSize,
  getCopySequence,
  getCopyText,
  getDraftPreviewLabel,
  hasDuplicateImageHash,
  isInboxKey,
  markCopied,
  nextCopyStepIndex,
  nextUniqueBackupKey,
  normalizeUiLocale,
  parkDraft,
  parseCompose,
  parseDrafts,
  parseInboxOp,
  parseUiLocale,
  restoreDeleted,
  truncatePreview,
  undoDrafts,
  type ComposeData,
  type CopyStep,
  type DraftImage,
  type DraftItem,
  type DraftsData,
  type ImageMime,
  type InboxEntry
} from '../model'

export const AUTO_SAVE_DEBOUNCE_MS = 900
export const COPIED_NOTICE_MS = 4000
export const STEP_COPY_NEXT_NOTICE_MS = 6000
export const IMAGE_WARN_NOTICE_MS = 8000
export const DUPLICATE_IMAGE_NOTICE_MS = 4000
export const IMAGE_REMOVED_NOTICE_MS = 5000
export const UPLOAD_RATE_LIMIT_MAX = 100
export const UPLOAD_RATE_LIMIT_WINDOW_MS = 10_000
export const RATE_LIMIT_MAX_RETRIES = 5
export const RATE_LIMIT_DEFAULT_RETRY_MS = 1000
export const RATE_LIMIT_MIN_RETRY_MS = 100
export const RATE_LIMIT_MAX_RETRY_MS = 11_000

export type TimerHandle = unknown

export type LoadState = 'loading' | 'ready' | 'loadError'
export type SaveState = 'idle' | 'saving' | 'saved' | 'error'
export type EditSaveErrorReason = 'storage' | 'budgetFull'

export type NoticeState =
  | { kind: 'copied'; preview: string; draftId?: string; canUndo: false; tone?: 'neutral' }
  | { kind: 'deleted'; preview: string; canUndo: true; tone?: 'neutral' }
  | { kind: 'cleared'; count: number; canUndo: true; tone?: 'neutral' }
  | { kind: 'imageRemoved'; draftId: string; canUndo: true; tone?: 'neutral' }
  | { kind: 'actionError'; action: DraftActionKey; canUndo: false; tone: 'danger' }
  | { kind: 'parkClearFailed'; canUndo: false; tone: 'danger' }
  | { kind: 'budgetFullPark'; canUndo: false; tone: 'danger' }
  | { kind: 'budgetFullRestore'; canUndo: false; tone: 'danger' }

export type CardNoticeState =
  | { kind: 'copiedTextOnly'; tone: 'neutral' }
  | { kind: 'copiedTextNextImage'; tone: 'neutral' }
  | {
      kind: 'copiedImageNextImage'
      imageNumber: number
      nextImageNumber: number
      tone: 'neutral'
    }
  | { kind: 'copiedImageDone'; imageNumber: number; tone: 'neutral' }
  | { kind: 'copyImageFailed'; imageId: string; tone: 'danger' }
  | { kind: 'imageTooBig'; bytes: number; tone: 'warning' }
  | { kind: 'tooManyImages'; extraCount: number; tone: 'warning' }
  | { kind: 'imagesFull'; tone: 'warning' }
  | { kind: 'imageReadFailed'; tone: 'danger' }
  | { kind: 'imageSaveFailed'; tone: 'danger' }
  | { kind: 'duplicateImage'; tone: 'neutral' }

export interface IncomingImageFile {
  bytes: Uint8Array
  mime: string
  w: number
  h: number
}

export interface ImageAssetState {
  readonly status: 'loading' | 'ready' | 'missing'
  readonly thumbUrl?: string
}

export interface LoadedFullImage {
  readonly bytes: Uint8Array
  readonly mime: ImageMime
}

export interface ViewerState {
  readonly target: 'composer' | string
  readonly imageIndex: number
  readonly loading: boolean
  readonly missing: boolean
  readonly fullUrl: string | null
  readonly notice: CardNoticeState | null
}

export interface CopyButtonState {
  readonly step: CopyStep | null
  readonly label: string
  readonly shortLabel: string
  readonly stepIndex: number
  readonly total: number
}

export interface ThumbLayout {
  readonly layout: 'solo' | 'grid'
  readonly visible: readonly DraftImage[]
  readonly overflowCount: number
}

export interface SaveAsApi {
  saveAs(options: {
    suggestedName?: string
    mimeType?: string
    data: string | ArrayBuffer | ArrayBufferView
  }): Promise<{ status: 'saved' | 'cancelled' }>
}

export type SaveAsFn = (options: {
  suggestedName?: string
  mimeType?: string
  data: Uint8Array | ArrayBuffer | string
}) => Promise<{ status: 'saved' | 'cancelled' }>

export type GenerateThumbFn = (bytes: Uint8Array, mime: ImageMime) => Promise<string | null>

export interface PanelState {
  readonly locale: string
  readonly loadState: LoadState
  readonly drafts: DraftsData
  readonly composerText: string
  readonly composerImages: readonly DraftImage[]
  readonly composerSaveState: SaveState
  readonly composerUploadingCount: number
  readonly composerNotice: CardNoticeState | null
  readonly draftUploadingCount: Readonly<Record<string, number>>
  readonly cardNotices: Readonly<Record<string, CardNoticeState>>
  readonly copyStepByDraftId: Readonly<Record<string, number>>
  readonly imageAssets: Readonly<Record<string, ImageAssetState>>
  readonly viewer: ViewerState | null
  readonly editingId: string | null
  readonly editSaveState: SaveState
  readonly editSaveErrorReason: EditSaveErrorReason | null
  readonly copyFailedId: string | null
  readonly notice: NoticeState | null
  readonly canUndo: boolean
  readonly recentlyDeletedOpen: boolean
  readonly now: number
}

type StatePatch = { -readonly [K in keyof PanelState]?: PanelState[K] }

export interface PanelControllerDeps {
  storage: StorageApi
  plugin: PluginBridgeApi
  locale: string
  /**
   * Whether `locale` came from Orca's `hello` handshake. Defaults to `true` when
   * omitted so tests passing an explicit locale exercise `uiLocale` persistence;
   * `main.ts` passes `fromHello` from `waitForPanelLocale(...)`. When `false`,
   * `uiLocale` is never written to storage.
   */
  localeFromHello?: boolean
  files?: SaveAsApi
  saveAs?: SaveAsFn
  generateThumb?: GenerateThumbFn
  /** Defaults to `() => true` because `whenHidden: "close"` means mounted = visible. */
  isVisible?: () => boolean
  now?: () => number
  setTimeout?: (fn: () => void, ms: number) => TimerHandle
  clearTimeout?: (handle: TimerHandle) => void
  onChange?: (state: PanelState) => void
}

export interface PanelController {
  readonly ready: Promise<void>
  getState(): PanelState
  subscribe(listener: (state: PanelState) => void): () => void
  settled(): Promise<void>
  retryLoad(): Promise<void>
  onComposerChange(value: string): void
  setComposerImages(images: readonly DraftImage[]): void
  addImagesToComposer(files: readonly IncomingImageFile[]): Promise<void>
  addImagesToDraft(draftId: string, files: readonly IncomingImageFile[]): Promise<void>
  reportImageFileReadError(target: 'composer' | string): void
  removeComposerImage(imageId: string): Promise<void>
  removeDraftImage(draftId: string, imageId: string): Promise<void>
  loadThumb(id: string): Promise<void>
  loadFullImage(id: string): Promise<LoadedFullImage | null>
  openViewer(target: string, imageIndex: number): Promise<void>
  viewerPrev(): Promise<void>
  viewerNext(): Promise<void>
  closeViewer(): void
  copyViewerImage(): Promise<void>
  saveViewerImage(): Promise<{ status: 'saved' | 'cancelled' } | null>
  saveAsImage(imageId: string): Promise<{ status: 'saved' | 'cancelled' } | null>
  retryComposerSave(): Promise<void>
  park(): Promise<void>
  startEdit(id: string): Promise<void>
  onEditChange(id: string, value: string): void
  collapseEdit(): Promise<void>
  retryEditSave(): Promise<void>
  copyDraft(id: string): Promise<void>
  copyNextStep(id: string): Promise<void>
  getCopyButtonState(id: string): CopyButtonState
  confirmManualCopy(id: string): Promise<void>
  cancelManualCopy(): void
  deleteItem(id: string): Promise<void>
  clearCopied(): Promise<void>
  undo(): Promise<void>
  restore(id: string): Promise<void>
  setRecentlyDeletedOpen(open: boolean): void
  mergeInbox(): Promise<void>
  dispose(): void
}

export function renderNoticeText(notice: NoticeState, msg: Messages): string {
  switch (notice.kind) {
    case 'copied':
      return notice.preview.length > 0 ? msg.copiedNotice(notice.preview) : msg.copiedTextOnlyNotice
    case 'deleted':
      return msg.deletedNotice(notice.preview)
    case 'cleared':
      return msg.clearedNotice(notice.count)
    case 'imageRemoved':
      return msg.imageRemovedNotice
    case 'actionError':
      return msg.actionSaveFailed(msg.actionLabels[notice.action])
    case 'parkClearFailed':
      return msg.parkClearComposeFailedNotice
    case 'budgetFullPark':
      return msg.budgetFullParkNotice
    case 'budgetFullRestore':
      return msg.budgetFullRestoreNotice
  }
}

export function renderCardNoticeText(notice: CardNoticeState, msg: Messages): string {
  switch (notice.kind) {
    case 'copiedTextOnly':
      return msg.copiedTextOnlyNotice
    case 'copiedTextNextImage':
      return msg.copiedTextNextImageNotice
    case 'copiedImageNextImage':
      return msg.copiedImageNextImageNotice(notice.imageNumber, notice.nextImageNumber)
    case 'copiedImageDone':
      return msg.copiedImageDoneNotice(notice.imageNumber)
    case 'copyImageFailed':
      return msg.copyImageFailedNotice
    case 'imageTooBig':
      return msg.imageTooBigNotice(formatImageSize(notice.bytes))
    case 'tooManyImages':
      return msg.tooManyImagesNotice(notice.extraCount)
    case 'imagesFull':
      return msg.imagesFullNotice
    case 'imageReadFailed':
      return msg.imageReadFailedNotice
    case 'imageSaveFailed':
      return msg.imageSaveFailedNotice
    case 'duplicateImage':
      return msg.duplicateImageNotice
  }
}

export function getCopyButtonStateForItem(
  item: Pick<DraftItem, 'text' | 'images'>,
  stepIndex: number,
  msg: Messages
): CopyButtonState {
  const seq = getCopySequence(item)
  if (seq.length === 0) {
    return {
      step: null,
      label: msg.copyButton,
      shortLabel: '',
      stepIndex: 0,
      total: 0
    }
  }

  const clamped = clampCopyStepIndex(item, stepIndex)
  const step = seq[clamped]

  if (seq.length === 1) {
    return {
      step,
      label: step.kind === 'text' ? msg.copyButton : msg.copyImageOnly,
      shortLabel: '',
      stepIndex: clamped,
      total: 1
    }
  }

  const label =
    step.kind === 'text'
      ? msg.copyTextStep(step.step, step.total)
      : msg.copyImageStep(step.imageIndex + 1, step.step, step.total)

  return {
    step,
    label,
    shortLabel: `${step.step}/${step.total}`,
    stepIndex: clamped,
    total: seq.length
  }
}

export function computeThumbLayout(
  item: { text: string; images?: readonly DraftImage[] },
  mode: 'view' | 'edit'
): ThumbLayout {
  const images = item.images ?? []
  if (mode === 'view' && item.text.trim().length === 0 && images.length === 1) {
    return {
      layout: 'solo',
      visible: [images[0]],
      overflowCount: 0
    }
  }
  if (mode === 'edit') {
    return {
      layout: 'grid',
      visible: images.slice(),
      overflowCount: 0
    }
  }
  const visible = images.slice(0, 3)
  return {
    layout: 'grid',
    visible,
    overflowCount: Math.max(0, images.length - visible.length)
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return ''
  const sliceSize = 0x8000
  const parts: string[] = []
  for (let i = 0; i < bytes.byteLength; i += sliceSize) {
    const chunk = bytes.subarray(i, Math.min(i + sliceSize, bytes.byteLength))
    parts.push(String.fromCharCode(...chunk))
  }
  return btoa(parts.join(''))
}

export function base64ToBytes(b64: string): Uint8Array {
  if (b64.length === 0) return new Uint8Array(0)
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function mimeToExt(mime: ImageMime): string {
  switch (mime) {
    case 'image/jpeg':
      return 'jpg'
    case 'image/gif':
      return 'gif'
    case 'image/webp':
      return 'webp'
    case 'image/png':
    default:
      return 'png'
  }
}

function makeSuggestedImageName(mime: ImageMime, locale: string): string {
  const ext = mimeToExt(mime)
  const isZh = locale.trim().toLowerCase().startsWith('zh')
  return isZh ? `On Deck 图片.${ext}` : `on-deck-image.${ext}`
}

function createBlobUrlSafe(bytes: Uint8Array, mime: ImageMime): { url: string; isBlob: boolean } {
  if (
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    try {
      const copy = new ArrayBuffer(bytes.byteLength)
      new Uint8Array(copy).set(bytes)
      const blob = new Blob([copy], { type: mime })
      return { url: URL.createObjectURL(blob), isBlob: true }
    } catch {
      // Fallback below
    }
  }
  return { url: `data:${mime};base64,${bytesToBase64(bytes)}`, isBlob: false }
}

function revokeBlobUrlSafe(url: string | null | undefined): void {
  if (!url || !url.startsWith('blob:')) return
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(url)
    } catch {
      // Ignore revocation failures
    }
  }
}

function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((entry) => toJsonValue(entry))
  }
  if (typeof value === 'object') {
    const out: Record<string, JsonValue> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = toJsonValue(v)
      }
    }
    return out
  }
  return null
}

function stableJson(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

function cloneImage(img: DraftImage): DraftImage {
  return {
    id: img.id,
    mime: img.mime,
    bytes: img.bytes,
    w: img.w,
    h: img.h,
    sha256: img.sha256
  }
}

function cloneImageList(images?: readonly DraftImage[]): DraftImage[] {
  if (!images || images.length === 0) return []
  return images.slice(0, MAX_IMAGES_PER_DRAFT).map(cloneImage)
}

const SAFE_ERROR_CODE_REGEX = /^[A-Za-z0-9_.-]{1,64}$/

function sanitizeErrorCode(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const str = String(value)
  return SAFE_ERROR_CODE_REGEX.test(str) ? str : null
}

function extractPanelErrorCode(err: unknown, fallback = 'unknown_error'): string {
  if (typeof err === 'object' && err !== null) {
    const rec = err as {
      code?: unknown
      message?: unknown
      error?: { code?: unknown; message?: unknown }
      cause?: { code?: unknown; message?: unknown }
    }
    const direct =
      sanitizeErrorCode(rec.code) ??
      sanitizeErrorCode(rec.error?.code) ??
      sanitizeErrorCode(rec.cause?.code)
    if (direct) return direct

    const msg =
      typeof rec.message === 'string'
        ? rec.message
        : typeof rec.error?.message === 'string'
          ? rec.error.message
          : typeof rec.cause?.message === 'string'
            ? rec.cause.message
            : ''
    if (/\brate_limited\b/i.test(msg)) return 'rate_limited'
    if (/\btoo_large\b/i.test(msg)) return 'too_large'
    if (/\binvalid_params\b/i.test(msg)) return 'invalid_params'
    if (/\bunknown_method\b/i.test(msg)) return 'unknown_method'
    if (/\bunavailable\b/i.test(msg)) return 'unavailable'
  } else if (typeof err === 'string') {
    if (/\brate_limited\b/i.test(err)) return 'rate_limited'
    if (/\btoo_large\b/i.test(err)) return 'too_large'
  }
  return fallback
}

function getRateLimitRetryMs(err: unknown): number | null {
  if (extractPanelErrorCode(err, '') !== 'rate_limited') {
    return null
  }
  let candidate: unknown
  if (typeof err === 'object' && err !== null) {
    const rec = err as {
      retryAfterMs?: unknown
      error?: { retryAfterMs?: unknown }
      cause?: { retryAfterMs?: unknown }
      details?: { retryAfterMs?: unknown }
    }
    candidate =
      rec.retryAfterMs ??
      rec.error?.retryAfterMs ??
      rec.cause?.retryAfterMs ??
      rec.details?.retryAfterMs
  }
  const raw = Number(candidate)
  const base = Number.isFinite(raw) && raw > 0 ? raw : RATE_LIMIT_DEFAULT_RETRY_MS
  return Math.min(Math.max(base, RATE_LIMIT_MIN_RETRY_MS), RATE_LIMIT_MAX_RETRY_MS)
}

function warnLog(message: string): void {
  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn(message)
  }
}

interface ImageRemoveUndo {
  draftId: string
  image: DraftImage
  index: number
}

export function createPanelController(deps: PanelControllerDeps): PanelController {
  const { storage, plugin } = deps
  const isVisible = deps.isVisible ?? (() => true)
  const clockNow = deps.now ?? (() => Date.now())
  const scheduleTimer =
    deps.setTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms))
  const cancelTimer =
    deps.clearTimeout ?? ((handle: TimerHandle) => globalThis.clearTimeout(handle as number))

  const getSaveAsFn = (): SaveAsFn | null => {
    if (deps.saveAs) return deps.saveAs
    if (deps.files) {
      const filesApi = deps.files
      return (options) => filesApi.saveAs(options)
    }
    return null
  }

  const listeners = new Set<(state: PanelState) => void>()
  if (deps.onChange) {
    listeners.add(deps.onChange)
  }

  let disposed = false
  let loadGeneration = 0
  let uploadSeq = 0
  let viewerLoadGen = 0
  let composerTimer: TimerHandle | null = null
  let editTimer: TimerHandle | null = null
  let noticeTimer: TimerHandle | null = null
  let composerNoticeTimer: TimerHandle | null = null
  let viewerNoticeTimer: TimerHandle | null = null
  const cardNoticeTimers = new Map<string, TimerHandle>()
  let composerDirty = false
  let editDirty = false
  let editSeq = 0
  let lastWrittenComposeJson: string | null = null
  let lastWrittenDraftsJson: string | null = null
  let undoSnapshot: DraftsData | null = null
  let imageRemoveUndo: ImageRemoveUndo | null = null
  let mergedSinceUndo: InboxEntry[] = []
  let mergingInbox = false
  let mergeInboxPending = false
  let inboxDeferredByBudget = false
  const deletingInboxKeys = new Set<string>()
  let draftsLockChain: Promise<void> = Promise.resolve()
  const pendingOps = new Set<Promise<unknown>>()
  const subscriptions: Disposable[] = []
  const activeSleeps = new Set<{ handle: TimerHandle; resolve: (ok: boolean) => void }>()
  const uploadTimestamps: number[] = []
  let uploadSlotChain: Promise<void> = Promise.resolve()

  const fullImageCache = new Map<string, LoadedFullImage>()
  const loadingFullImages = new Map<string, Promise<LoadedFullImage | null>>()
  const loadingThumbs = new Map<string, Promise<void>>()
  const ownedThumbBlobUrls = new Map<string, string>()
  let viewerBlobUrl: string | null = null

  let state: PanelState = {
    locale: deps.locale,
    loadState: 'loading',
    drafts: createEmptyDrafts(),
    composerText: '',
    composerImages: [],
    composerSaveState: 'idle',
    composerUploadingCount: 0,
    composerNotice: null,
    draftUploadingCount: {},
    cardNotices: {},
    copyStepByDraftId: {},
    imageAssets: {},
    viewer: null,
    editingId: null,
    editSaveState: 'idle',
    editSaveErrorReason: null,
    copyFailedId: null,
    notice: null,
    canUndo: false,
    recentlyDeletedOpen: false,
    now: clockNow()
  }

  const emitChange = (): void => {
    if (disposed) return
    const snapshot = state
    for (const listener of listeners) {
      listener(snapshot)
    }
  }

  const patchState = (partial: StatePatch): void => {
    if (disposed) return
    state = { ...state, ...partial }
    emitChange()
  }

  const trackOp = <T,>(promise: Promise<T>): Promise<T> => {
    pendingOps.add(promise)
    const cleanup = () => {
      pendingOps.delete(promise)
    }
    promise.then(cleanup, cleanup)
    return promise
  }

  const withDraftsLock = <T,>(fn: () => Promise<T>): Promise<T> => {
    const next = draftsLockChain.then(fn, fn)
    draftsLockChain = next.then(
      () => undefined,
      () => undefined
    )
    return trackOp(next)
  }

  const clearNoticeTimer = (): void => {
    if (noticeTimer !== null) {
      cancelTimer(noticeTimer)
      noticeTimer = null
    }
  }

  const clearComposerNoticeTimer = (): void => {
    if (composerNoticeTimer !== null) {
      cancelTimer(composerNoticeTimer)
      composerNoticeTimer = null
    }
  }

  const clearViewerNoticeTimer = (): void => {
    if (viewerNoticeTimer !== null) {
      cancelTimer(viewerNoticeTimer)
      viewerNoticeTimer = null
    }
  }

  const clearCardNoticeTimer = (draftId: string): void => {
    const handle = cardNoticeTimers.get(draftId)
    if (handle !== undefined) {
      cancelTimer(handle)
      cardNoticeTimers.delete(draftId)
    }
  }

  const clearAllCardNoticeTimers = (): void => {
    for (const handle of cardNoticeTimers.values()) {
      cancelTimer(handle)
    }
    cardNoticeTimers.clear()
  }

  const sleepMs = (ms: number): Promise<boolean> => {
    if (disposed) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      const entry: { handle: TimerHandle; resolve: (ok: boolean) => void } = {
        handle: null,
        resolve
      }
      entry.handle = scheduleTimer(() => {
        activeSleeps.delete(entry)
        resolve(!disposed)
      }, Math.max(0, ms))
      activeSleeps.add(entry)
    })
  }

  const cancelAllSleeps = (): void => {
    const entries = [...activeSleeps]
    activeSleeps.clear()
    for (const entry of entries) {
      cancelTimer(entry.handle)
      entry.resolve(false)
    }
  }

  const acquireUploadSlot = (): Promise<boolean> => {
    const task = async (): Promise<boolean> => {
      while (!disposed) {
        const nowTs = clockNow()
        const cutoff = nowTs - UPLOAD_RATE_LIMIT_WINDOW_MS
        while (uploadTimestamps.length > 0 && uploadTimestamps[0] <= cutoff) {
          uploadTimestamps.shift()
        }
        if (uploadTimestamps.length < UPLOAD_RATE_LIMIT_MAX) {
          uploadTimestamps.push(nowTs)
          return true
        }
        const waitMs = Math.max(
          1,
          uploadTimestamps[0] + UPLOAD_RATE_LIMIT_WINDOW_MS - nowTs + 1
        )
        const slept = await sleepMs(waitMs)
        if (!slept || disposed) {
          return false
        }
      }
      return false
    }
    const next = uploadSlotChain.then(task, task)
    uploadSlotChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  const setNotice = (notice: NoticeState | null, autoDismissMs?: number): void => {
    clearNoticeTimer()
    patchState({ notice })
    if (notice !== null && autoDismissMs !== undefined && autoDismissMs > 0 && !disposed) {
      noticeTimer = scheduleTimer(() => {
        noticeTimer = null
        if (!disposed && state.notice === notice) {
          if (notice.kind === 'imageRemoved') {
            imageRemoveUndo = null
            patchState({ notice: null, canUndo: undoSnapshot !== null })
          } else {
            patchState({ notice: null })
          }
        }
      }, autoDismissMs)
    }
  }

  const setComposerNotice = (notice: CardNoticeState | null, autoDismissMs?: number): void => {
    clearComposerNoticeTimer()
    patchState({ composerNotice: notice })
    if (notice !== null && autoDismissMs !== undefined && autoDismissMs > 0 && !disposed) {
      composerNoticeTimer = scheduleTimer(() => {
        composerNoticeTimer = null
        if (!disposed && state.composerNotice === notice) {
          patchState({ composerNotice: null })
        }
      }, autoDismissMs)
    }
  }

  const setCardNotice = (
    draftId: string,
    notice: CardNoticeState | null,
    autoDismissMs?: number
  ): void => {
    clearCardNoticeTimer(draftId)
    const next = { ...state.cardNotices }
    if (notice === null) {
      delete next[draftId]
    } else {
      next[draftId] = notice
    }
    patchState({ cardNotices: next })
    if (notice !== null && autoDismissMs !== undefined && autoDismissMs > 0 && !disposed) {
      const handle = scheduleTimer(() => {
        cardNoticeTimers.delete(draftId)
        if (!disposed && state.cardNotices[draftId] === notice) {
          const cleared = { ...state.cardNotices }
          delete cleared[draftId]
          patchState({ cardNotices: cleared })
        }
      }, autoDismissMs)
      cardNoticeTimers.set(draftId, handle)
    }
  }

  const setViewerNotice = (notice: CardNoticeState | null, autoDismissMs?: number): void => {
    clearViewerNoticeTimer()
    if (!state.viewer) return
    patchState({ viewer: { ...state.viewer, notice } })
    if (notice !== null && autoDismissMs !== undefined && autoDismissMs > 0 && !disposed) {
      viewerNoticeTimer = scheduleTimer(() => {
        viewerNoticeTimer = null
        if (!disposed && state.viewer && state.viewer.notice === notice) {
          patchState({ viewer: { ...state.viewer, notice: null } })
        }
      }, autoDismissMs)
    }
  }

  const resetCopyStepForDraft = (draftId: string): Readonly<Record<string, number>> => {
    if (state.copyStepByDraftId[draftId] === undefined) {
      return state.copyStepByDraftId
    }
    const next = { ...state.copyStepByDraftId }
    delete next[draftId]
    return next
  }

  const setCopyStepForDraft = (
    draftId: string,
    nextIndex: number
  ): Readonly<Record<string, number>> => {
    const next = { ...state.copyStepByDraftId }
    if (nextIndex <= 0) {
      delete next[draftId]
    } else {
      next[draftId] = nextIndex
    }
    return next
  }

  const clearUndoSnapshot = (): void => {
    mergedSinceUndo = []
    undoSnapshot = null
    imageRemoveUndo = null
    if (state.canUndo) {
      patchState({ canUndo: false })
    }
  }

  const setUndoSnapshot = (snapshot: DraftsData): void => {
    mergedSinceUndo = []
    imageRemoveUndo = null
    undoSnapshot = snapshot
    patchState({ canUndo: true })
  }

  const clearUndoAndNotice = (): void => {
    clearNoticeTimer()
    mergedSinceUndo = []
    undoSnapshot = null
    imageRemoveUndo = null
    if (state.canUndo || state.notice !== null) {
      patchState({ canUndo: false, notice: null })
    }
  }

  const getNow = (): number => {
    const ts = clockNow()
    if (!disposed && state.now !== ts) {
      state = { ...state, now: ts }
    }
    return ts
  }

  const clearComposerTimer = (): void => {
    if (composerTimer !== null) {
      cancelTimer(composerTimer)
      composerTimer = null
    }
  }

  const clearEditTimer = (): void => {
    if (editTimer !== null) {
      cancelTimer(editTimer)
      editTimer = null
    }
  }

  const revokeViewerBlob = (): void => {
    if (viewerBlobUrl !== null) {
      revokeBlobUrlSafe(viewerBlobUrl)
      viewerBlobUrl = null
    }
  }

  const setImageAsset = (id: string, asset: ImageAssetState): void => {
    if (disposed) return
    const prevBlob = ownedThumbBlobUrls.get(id)
    if (prevBlob && asset.thumbUrl !== prevBlob) {
      revokeBlobUrlSafe(prevBlob)
      ownedThumbBlobUrls.delete(id)
    }
    patchState({
      imageAssets: {
        ...state.imageAssets,
        [id]: asset
      }
    })
  }

  const closeViewerInternal = (): void => {
    viewerLoadGen += 1
    clearViewerNoticeTimer()
    revokeViewerBlob()
    if (state.viewer !== null) {
      patchState({ viewer: null })
    }
  }

  const getTargetImages = (target: string): readonly DraftImage[] => {
    if (target === 'composer') {
      return state.composerImages
    }
    const item = state.drafts.items.find((d) => d.id === target)
    return item?.images ?? []
  }

  const reportShown = (): void => {
    if (disposed) return
    trackOp(
      Promise.resolve(plugin.request('shown', { visible: Boolean(isVisible()) })).catch(() => {})
    )
  }

  const localeFromHello = deps.localeFromHello !== false

  const syncUiLocale = async (): Promise<void> => {
    if (disposed || state.loadState !== 'ready') return
    if (!localeFromHello) return
    if (typeof state.locale !== 'string' || state.locale.trim().length === 0) return
    const currentLocale = normalizeUiLocale(state.locale)

    let rawLocale: JsonValue | null
    try {
      rawLocale = await storage.get(STORAGE_KEY_UI_LOCALE)
    } catch {
      return
    }
    if (disposed || state.loadState !== 'ready') return

    const parsed = parseUiLocale(rawLocale)
    if (parsed.status === 'ok' && parsed.data.locale === currentLocale) {
      return
    }

    try {
      await storage.set(STORAGE_KEY_UI_LOCALE, { v: UI_LOCALE_VERSION, locale: currentLocale })
    } catch {
      // Silently ignore write error so panel renders normally without errors.
    }
  }

  const writeCompose = async (data: ComposeData): Promise<boolean> => {
    const payload = toJsonValue(data)
    const serialized = stableJson(payload)
    lastWrittenComposeJson = serialized
    try {
      await storage.set(STORAGE_KEY_COMPOSE, payload)
      return true
    } catch (err) {
      lastWrittenComposeJson = null
      warnLog(
        `on-deck storage.set failed: key=${STORAGE_KEY_COMPOSE} code=${extractPanelErrorCode(err, 'write_error')}`
      )
      return false
    }
  }

  const writeDraftsRaw = async (data: DraftsData): Promise<boolean> => {
    const payload = toJsonValue(data)
    const serialized = stableJson(payload)
    lastWrittenDraftsJson = serialized
    try {
      await storage.set(STORAGE_KEY_DRAFTS, payload)
      return true
    } catch (err) {
      lastWrittenDraftsJson = null
      warnLog(
        `on-deck storage.set failed: key=${STORAGE_KEY_DRAFTS} code=${extractPanelErrorCode(err, 'write_error')}`
      )
      return false
    }
  }

  type BudgetWriteResult =
    | { status: 'ok'; drafts: DraftsData }
    | { status: 'budgetFull' }
    | { status: 'writeError' }

  /**
   * Enforces the 60,000-byte `DRAFTS_BUDGET_BYTES` cap before EVERY `drafts` write
   * by evicting oldest `deleted` entries when needed. Never writes an over-budget payload.
   */
  const writeDraftsWithBudget = async (data: DraftsData): Promise<BudgetWriteResult> => {
    const budget = fitDraftsBudget(data)
    if (!budget.ok) {
      return { status: 'budgetFull' }
    }
    const ok = await writeDraftsRaw(budget.drafts)
    if (!ok) {
      return { status: 'writeError' }
    }
    return { status: 'ok', drafts: budget.drafts }
  }

  const backupAndReset = async (
    baseKey: typeof STORAGE_KEY_DRAFTS | typeof STORAGE_KEY_COMPOSE,
    raw: unknown,
    fallback: DraftsData | ComposeData,
    existingKeys: Set<string>,
    now: number
  ): Promise<boolean> => {
    const backupKey = nextUniqueBackupKey(baseKey, now, existingKeys)
    existingKeys.add(backupKey)
    try {
      // Safety invariant: ALWAYS write verbatim backup FIRST.
      await storage.set(backupKey, toJsonValue(raw))
    } catch {
      // Backup write failed: leave original key untouched.
      return false
    }

    const resetPayload = toJsonValue(fallback)
    if (baseKey === STORAGE_KEY_DRAFTS) {
      lastWrittenDraftsJson = stableJson(resetPayload)
    } else {
      lastWrittenComposeJson = stableJson(resetPayload)
    }
    try {
      await storage.set(baseKey, resetPayload)
      return true
    } catch {
      if (baseKey === STORAGE_KEY_DRAFTS) {
        lastWrittenDraftsJson = null
      } else {
        lastWrittenComposeJson = null
      }
      return false
    }
  }

  const loadFullImageInternal = (id: string): Promise<LoadedFullImage | null> => {
    const cached = fullImageCache.get(id)
    if (cached) {
      return Promise.resolve(cached)
    }
    const existing = loadingFullImages.get(id)
    if (existing) {
      return existing
    }

    const promise = (async (): Promise<LoadedFullImage | null> => {
      let offset = 0
      const chunks: Uint8Array[] = []
      let totalLength = 0
      let mime: ImageMime = 'image/png'

      while (true) {
        if (disposed) return null
        let res:
          | { ok: true; dataB64: string; done: boolean; mime: ImageMime }
          | { ok: false; reason: string }
          | undefined
        let succeeded = false
        for (let attempt = 0; attempt <= RATE_LIMIT_MAX_RETRIES; attempt += 1) {
          if (disposed) return null
          try {
            res = await plugin.request('imageRead', { id, kind: 'full', offset })
            succeeded = true
            break
          } catch (err) {
            const retryMs = getRateLimitRetryMs(err)
            if (retryMs !== null && attempt < RATE_LIMIT_MAX_RETRIES) {
              const slept = await sleepMs(retryMs)
              if (!slept || disposed) return null
              continue
            }
            const code = extractPanelErrorCode(err, 'request_error')
            warnLog(`on-deck imageRead failed: code=${code} kind=full offset=${offset}`)
            return null
          }
        }
        if (!succeeded || disposed) return null
        if (!res || res.ok !== true) {
          const reason =
            res && 'reason' in res ? sanitizeErrorCode(res.reason) ?? 'read_failed' : 'read_failed'
          warnLog(`on-deck imageRead failed: reason=${reason} kind=full offset=${offset}`)
          return null
        }
        mime = res.mime
        let chunk: Uint8Array
        try {
          chunk = base64ToBytes(res.dataB64)
        } catch (err) {
          const code = extractPanelErrorCode(err, 'decode_error')
          warnLog(`on-deck imageRead failed: code=${code} kind=full offset=${offset}`)
          return null
        }
        if (chunk.byteLength > 0) {
          chunks.push(chunk)
          totalLength += chunk.byteLength
          offset += chunk.byteLength
        }
        if (res.done || chunk.byteLength === 0) {
          break
        }
      }

      const merged = new Uint8Array(totalLength)
      let cursor = 0
      for (const chunk of chunks) {
        merged.set(chunk, cursor)
        cursor += chunk.byteLength
      }
      const entry: LoadedFullImage = { bytes: merged, mime }
      fullImageCache.set(id, entry)
      return entry
    })()

    loadingFullImages.set(id, promise)
    const cleanup = () => {
      loadingFullImages.delete(id)
    }
    promise.then(cleanup, cleanup)
    return trackOp(promise)
  }

  const uploadThumbWithRetry = async (id: string, dataB64: string): Promise<void> => {
    for (let attempt = 0; attempt <= RATE_LIMIT_MAX_RETRIES; attempt += 1) {
      if (disposed) return
      try {
        const res = await plugin.request('thumbWrite', { id, dataB64 })
        if (disposed) return
        if (!res || res.ok !== true) {
          const reason =
            res && 'reason' in res ? sanitizeErrorCode(res.reason) ?? 'write_failed' : 'write_failed'
          warnLog(`on-deck thumbWrite failed: reason=${reason}`)
        }
        return
      } catch (err) {
        const retryMs = getRateLimitRetryMs(err)
        if (retryMs !== null && attempt < RATE_LIMIT_MAX_RETRIES) {
          const slept = await sleepMs(retryMs)
          if (!slept || disposed) return
          continue
        }
        const code = extractPanelErrorCode(err, 'request_error')
        warnLog(`on-deck thumbWrite failed: code=${code}`)
        return
      }
    }
  }

  const fallbackThumbToBlob = (id: string, bytes: Uint8Array, mime: ImageMime): void => {
    if (disposed) return
    const created = createBlobUrlSafe(bytes, mime)
    if (created.isBlob) {
      const prevBlob = ownedThumbBlobUrls.get(id)
      if (prevBlob && prevBlob !== created.url) {
        revokeBlobUrlSafe(prevBlob)
      }
      ownedThumbBlobUrls.set(id, created.url)
    }
    setImageAsset(id, { status: 'ready', thumbUrl: created.url })
  }

  const prepareUploadedImageThumb = (
    id: string,
    bytes: Uint8Array,
    mime: ImageMime
  ): ImageAssetState | null => {
    if (disposed) return null
    const current = state.imageAssets[id]
    if (current && current.status === 'ready') return null

    const generateThumb = deps.generateThumb
    if (!generateThumb) {
      const created = createBlobUrlSafe(bytes, mime)
      const prevBlob = ownedThumbBlobUrls.get(id)
      if (created.isBlob) {
        if (prevBlob && prevBlob !== created.url) {
          revokeBlobUrlSafe(prevBlob)
        }
        ownedThumbBlobUrls.set(id, created.url)
      } else if (prevBlob) {
        revokeBlobUrlSafe(prevBlob)
        ownedThumbBlobUrls.delete(id)
      }
      return { status: 'ready', thumbUrl: created.url }
    }

    if (loadingThumbs.has(id)) {
      return current ? null : { status: 'loading' }
    }

    let releaseStart!: () => void
    const started = new Promise<void>((resolve) => {
      releaseStart = resolve
    })

    const run = (async () => {
      await started
      if (disposed) return
      try {
        const thumbB64 = await generateThumb(bytes, mime)
        if (disposed) return
        if (!thumbB64) {
          fallbackThumbToBlob(id, bytes, mime)
          return
        }
        setImageAsset(id, {
          status: 'ready',
          thumbUrl: `data:image/jpeg;base64,${thumbB64}`
        })
        await uploadThumbWithRetry(id, thumbB64)
      } catch (err) {
        const code = extractPanelErrorCode(err, 'thumb_generate_error')
        warnLog(`on-deck thumbWrite failed: code=${code}`)
        if (state.imageAssets[id]?.status !== 'ready') {
          fallbackThumbToBlob(id, bytes, mime)
        }
      }
    })()

    loadingThumbs.set(id, run)
    const cleanup = () => {
      if (loadingThumbs.get(id) === run) {
        loadingThumbs.delete(id)
      }
    }
    run.then(cleanup, cleanup)
    trackOp(run)
    releaseStart()
    return { status: 'loading' }
  }

  const loadThumbInternal = (id: string): Promise<void> => {
    if (disposed) return Promise.resolve()
    const current = state.imageAssets[id]
    if (current && (current.status === 'ready' || current.status === 'missing')) {
      return Promise.resolve()
    }
    const inFlight = loadingThumbs.get(id)
    if (inFlight) {
      return inFlight
    }

    setImageAsset(id, { status: 'loading' })

    const promise = (async () => {
      for (let attempt = 0; attempt <= RATE_LIMIT_MAX_RETRIES; attempt += 1) {
        if (disposed) return
        try {
          const thumbRes = await plugin.request('imageRead', { id, kind: 'thumb', offset: 0 })
          if (disposed) return
          if (thumbRes && thumbRes.ok === true && thumbRes.dataB64.length > 0) {
            setImageAsset(id, {
              status: 'ready',
              thumbUrl: `data:${thumbRes.mime};base64,${thumbRes.dataB64}`
            })
            return
          }
          break
        } catch (err) {
          const retryMs = getRateLimitRetryMs(err)
          if (retryMs !== null && attempt < RATE_LIMIT_MAX_RETRIES) {
            const slept = await sleepMs(retryMs)
            if (!slept || disposed) return
            continue
          }
          const code = extractPanelErrorCode(err, 'request_error')
          warnLog(`on-deck imageRead failed: code=${code} kind=thumb offset=0`)
          break
        }
      }

      if (disposed) return
      const full = await loadFullImageInternal(id)
      if (disposed) return
      if (!full) {
        setImageAsset(id, { status: 'missing' })
        return
      }

      let thumbB64: string | null = null
      if (deps.generateThumb) {
        try {
          thumbB64 = await deps.generateThumb(full.bytes, full.mime)
        } catch {
          thumbB64 = null
        }
      }
      if (disposed) return

      if (thumbB64) {
        setImageAsset(id, {
          status: 'ready',
          thumbUrl: `data:image/jpeg;base64,${thumbB64}`
        })
        trackOp(uploadThumbWithRetry(id, thumbB64))
        return
      }

      const created = createBlobUrlSafe(full.bytes, full.mime)
      if (created.isBlob) {
        ownedThumbBlobUrls.set(id, created.url)
      }
      setImageAsset(id, {
        status: 'ready',
        thumbUrl: created.url
      })
    })()

    loadingThumbs.set(id, promise)
    const cleanup = () => {
      loadingThumbs.delete(id)
    }
    promise.then(cleanup, cleanup)
    return trackOp(promise)
  }

  const uploadSingleImage = async (
    file: IncomingImageFile
  ): Promise<
    | { ok: true; image: DraftImage }
    | { ok: false; notice: CardNoticeState; autoDismissMs?: number }
  > => {
    const uploadId = `u-${getNow()}-${++uploadSeq}`
    const totalBytes = file.bytes.byteLength
    const chunkCount = Math.max(1, Math.ceil(totalBytes / IMAGE_WRITE_CHUNK_BYTES))

    for (let seq = 0; seq < chunkCount; seq += 1) {
      if (disposed) {
        return { ok: false, notice: { kind: 'imageSaveFailed', tone: 'danger' } }
      }
      const start = seq * IMAGE_WRITE_CHUNK_BYTES
      const end = Math.min(start + IMAGE_WRITE_CHUNK_BYTES, totalBytes)
      const slice = file.bytes.subarray(start, end)
      const last = seq === chunkCount - 1
      const dataB64 = bytesToBase64(slice)

      let res:
        | { ok: true; image?: DraftImage }
        | { ok: false; reason: string; bytes?: number }
        | undefined
      let sent = false

      for (let attempt = 0; attempt <= RATE_LIMIT_MAX_RETRIES; attempt += 1) {
        const slotOk = await acquireUploadSlot()
        if (!slotOk || disposed) {
          return { ok: false, notice: { kind: 'imageSaveFailed', tone: 'danger' } }
        }
        try {
          res = await plugin.request('imageWrite', {
            uploadId,
            seq,
            dataB64,
            last,
            mime: file.mime,
            w: file.w,
            h: file.h
          })
          sent = true
          break
        } catch (err) {
          const retryMs = getRateLimitRetryMs(err)
          if (retryMs !== null && attempt < RATE_LIMIT_MAX_RETRIES) {
            const slept = await sleepMs(retryMs)
            if (!slept || disposed) {
              return { ok: false, notice: { kind: 'imageSaveFailed', tone: 'danger' } }
            }
            continue
          }
          const code = extractPanelErrorCode(err, 'request_error')
          warnLog(
            `on-deck imageWrite request failed: code=${code} seq=${seq} rawBytes=${slice.byteLength}`
          )
          return {
            ok: false,
            notice: { kind: 'imageSaveFailed', tone: 'danger' }
          }
        }
      }

      if (!sent || disposed) {
        return { ok: false, notice: { kind: 'imageSaveFailed', tone: 'danger' } }
      }

      if (!res || res.ok !== true) {
        const reason =
          res && 'reason' in res ? sanitizeErrorCode(res.reason) ?? 'write_failed' : 'write_failed'
        warnLog(`on-deck imageWrite rejected: reason=${reason} seq=${seq}`)
        if (reason === 'too_big') {
          return {
            ok: false,
            notice: {
              kind: 'imageTooBig',
              bytes: (res && 'bytes' in res && typeof res.bytes === 'number'
                ? res.bytes
                : totalBytes),
              tone: 'warning'
            },
            autoDismissMs: IMAGE_WARN_NOTICE_MS
          }
        }
        if (reason === 'too_many') {
          return {
            ok: false,
            notice: { kind: 'tooManyImages', extraCount: 1, tone: 'warning' },
            autoDismissMs: IMAGE_WARN_NOTICE_MS
          }
        }
        if (reason === 'full') {
          return {
            ok: false,
            notice: { kind: 'imagesFull', tone: 'warning' },
            autoDismissMs: IMAGE_WARN_NOTICE_MS
          }
        }
        if (reason === 'bad_image') {
          return {
            ok: false,
            notice: { kind: 'imageReadFailed', tone: 'danger' },
            autoDismissMs: IMAGE_WARN_NOTICE_MS
          }
        }
        return {
          ok: false,
          notice: { kind: 'imageSaveFailed', tone: 'danger' }
        }
      }

      if (last) {
        if (!res.image) {
          return {
            ok: false,
            notice: { kind: 'imageSaveFailed', tone: 'danger' }
          }
        }
        return { ok: true, image: res.image }
      }
    }

    return { ok: false, notice: { kind: 'imageSaveFailed', tone: 'danger' } }
  }

  const runSingleInboxMergePass = async (): Promise<void> => {
    if (disposed || state.loadState !== 'ready') return

    await withDraftsLock(async () => {
      if (disposed || state.loadState !== 'ready') return

      let keys: string[]
      try {
        keys = await storage.keys()
      } catch {
        return
      }
      if (disposed || state.loadState !== 'ready') return

      const inboxKeys = keys.filter(isInboxKey)
      if (inboxKeys.length === 0) {
        inboxDeferredByBudget = false
        return
      }

      const validEntries: InboxEntry[] = []
      for (const key of inboxKeys) {
        let raw: JsonValue | null
        try {
          raw = await storage.get(key)
        } catch {
          // Skip unreadable inbox key without deleting or surfacing an error.
          continue
        }
        if (disposed || state.loadState !== 'ready') return
        const op = parseInboxOp(raw)
        if (op === null) {
          // Skip malformed inbox key without deleting or surfacing an error.
          continue
        }
        validEntries.push({ key, op })
      }

      if (validEntries.length === 0) {
        inboxDeferredByBudget = false
        return
      }

      const currentDrafts = state.drafts
      const wasEditDirty = editDirty
      const editSeqAtStart = editSeq
      const merged = applyInbox(currentDrafts, validEntries)

      const currentSerialized = stableJson(toJsonValue(currentDrafts))
      const mergedSerialized = stableJson(toJsonValue(merged))
      const draftsChanged = mergedSerialized !== currentSerialized
      const needsWrite = draftsChanged || wasEditDirty

      if (needsWrite) {
        const writeResult = await writeDraftsWithBudget(merged)
        if (disposed) return
        if (writeResult.status === 'budgetFull') {
          // U3-12: do NOT write drafts, do NOT delete inbox.* keys; surface danger notice.
          inboxDeferredByBudget = true
          setNotice({ kind: 'budgetFullPark', canUndo: false, tone: 'danger' })
          return
        }
        if (writeResult.status === 'writeError') {
          // Write failed: keep inbox keys intact so the next merge retries.
          return
        }

        inboxDeferredByBudget = false

        if (editSeq === editSeqAtStart) {
          const patch: StatePatch = { drafts: writeResult.drafts }
          if (wasEditDirty) {
            clearEditTimer()
            editDirty = false
            if (state.editingId !== null) {
              patch.editSaveState = 'saved'
              patch.editSaveErrorReason = null
            }
          }
          if (state.notice?.kind === 'budgetFullPark') {
            clearNoticeTimer()
            patch.notice = null
          }
          patchState(patch)
        } else {
          const latestEdited = applyInbox(state.drafts, validEntries)
          const fittedLatest = fitDraftsBudget(latestEdited)
          const patch: StatePatch = {
            drafts: fittedLatest.ok ? fittedLatest.drafts : latestEdited
          }
          if (state.notice?.kind === 'budgetFullPark') {
            clearNoticeTimer()
            patch.notice = null
          }
          patchState(patch)
        }
      } else {
        inboxDeferredByBudget = false
      }

      if (undoSnapshot !== null) {
        mergedSinceUndo.push(...validEntries)
      }

      for (const entry of validEntries) {
        deletingInboxKeys.add(entry.key)
        try {
          await storage.delete(entry.key)
        } catch {
          // Ignore delete errors (e.g., already deleted by another window).
        } finally {
          deletingInboxKeys.delete(entry.key)
        }
        if (disposed) return
      }
    })
  }

  const scheduleMergeInbox = (): Promise<void> => {
    if (disposed || state.loadState !== 'ready') return Promise.resolve()
    if (mergingInbox) {
      mergeInboxPending = true
      return Promise.resolve()
    }
    mergingInbox = true
    const run = (async () => {
      try {
        do {
          mergeInboxPending = false
          await runSingleInboxMergePass()
        } while (mergeInboxPending && !disposed && state.loadState === 'ready')
      } finally {
        mergingInbox = false
      }
    })()
    return trackOp(run)
  }

  const maybeRetryDeferredInbox = (): void => {
    if (inboxDeferredByBudget && !disposed && state.loadState === 'ready') {
      void scheduleMergeInbox()
    }
  }

  const loadAll = (): Promise<void> => {
    const gen = ++loadGeneration
    clearComposerTimer()
    clearEditTimer()
    clearNoticeTimer()
    clearComposerNoticeTimer()
    clearViewerNoticeTimer()
    clearAllCardNoticeTimers()
    revokeViewerBlob()
    patchState({ loadState: 'loading' })

    const run = (async () => {
      let keys: string[]
      let rawCompose: JsonValue | null
      let rawDrafts: JsonValue | null
      try {
        ;[keys, rawCompose, rawDrafts] = await Promise.all([
          storage.keys(),
          storage.get(STORAGE_KEY_COMPOSE),
          storage.get(STORAGE_KEY_DRAFTS)
        ])
      } catch {
        // Safety invariant: on read error, ZERO storage writes.
        if (!disposed && gen === loadGeneration) {
          patchState({ loadState: 'loadError' })
        }
        return
      }

      if (disposed || gen !== loadGeneration) return

      const existingKeys = new Set(keys)
      const composeInput =
        rawCompose === null && !existingKeys.has(STORAGE_KEY_COMPOSE) ? undefined : rawCompose
      const draftsInput =
        rawDrafts === null && !existingKeys.has(STORAGE_KEY_DRAFTS) ? undefined : rawDrafts

      const parsedCompose = parseCompose(composeInput)
      const parsedDrafts = parseDrafts(draftsInput)

      const now = getNow()

      let finalCompose: ComposeData
      if (parsedCompose.status === 'corrupt') {
        const ok = await backupAndReset(
          STORAGE_KEY_COMPOSE,
          parsedCompose.raw,
          parsedCompose.fallback,
          existingKeys,
          now
        )
        if (disposed || gen !== loadGeneration) return
        if (!ok) {
          patchState({ loadState: 'loadError' })
          return
        }
        finalCompose = parsedCompose.fallback
      } else {
        finalCompose = parsedCompose.data
      }

      let finalDrafts: DraftsData
      if (parsedDrafts.status === 'corrupt') {
        const ok = await backupAndReset(
          STORAGE_KEY_DRAFTS,
          parsedDrafts.raw,
          parsedDrafts.fallback,
          existingKeys,
          now
        )
        if (disposed || gen !== loadGeneration) return
        if (!ok) {
          patchState({ loadState: 'loadError' })
          return
        }
        finalDrafts = parsedDrafts.fallback
      } else {
        finalDrafts = parsedDrafts.data
      }

      const clampedComposerText = clampText(finalCompose.text, MAX_DRAFT_LENGTH)
      const composerImages = cloneImageList(finalCompose.images)
      const hasComposerContent = clampedComposerText.length > 0 || composerImages.length > 0

      composerDirty = false
      editDirty = false
      undoSnapshot = null
      imageRemoveUndo = null
      mergedSinceUndo = []
      inboxDeferredByBudget = false

      patchState({
        loadState: 'ready',
        drafts: finalDrafts,
        composerText: clampedComposerText,
        composerImages,
        composerSaveState: hasComposerContent ? 'saved' : 'idle',
        composerUploadingCount: 0,
        composerNotice: null,
        draftUploadingCount: {},
        cardNotices: {},
        copyStepByDraftId: {},
        viewer: null,
        editingId: null,
        editSaveState: 'idle',
        editSaveErrorReason: null,
        copyFailedId: null,
        notice: null,
        canUndo: false,
        recentlyDeletedOpen: false,
        now
      })

      await syncUiLocale()
      if (disposed || gen !== loadGeneration) return
      await scheduleMergeInbox()
    })()

    return trackOp(run)
  }

  const refreshKeyFromExternalChange = (key: string): Promise<void> => {
    if (disposed || state.loadState !== 'ready') return Promise.resolve()
    if (key !== STORAGE_KEY_COMPOSE && key !== STORAGE_KEY_DRAFTS) return Promise.resolve()

    if (key === STORAGE_KEY_COMPOSE) {
      const run = (async () => {
        let keys: string[]
        let rawValue: JsonValue | null
        try {
          ;[keys, rawValue] = await Promise.all([storage.keys(), storage.get(key)])
        } catch {
          return
        }
        if (disposed || state.loadState !== 'ready') return

        const existingKeys = new Set(keys)
        const serialized = stableJson(rawValue)
        if (lastWrittenComposeJson !== null && serialized === lastWrittenComposeJson) {
          return
        }
        const input =
          rawValue === null && !existingKeys.has(STORAGE_KEY_COMPOSE) ? undefined : rawValue
        const parsed = parseCompose(input)
        if (parsed.status === 'corrupt') {
          const ok = await backupAndReset(
            STORAGE_KEY_COMPOSE,
            parsed.raw,
            parsed.fallback,
            existingKeys,
            getNow()
          )
          if (!ok || disposed) return
          clearComposerTimer()
          composerDirty = false
          if (state.viewer?.target === 'composer') {
            closeViewerInternal()
          }
          patchState({
            composerText: '',
            composerImages: [],
            composerSaveState: 'idle'
          })
          return
        }
        clearComposerTimer()
        composerDirty = false
        const clamped = clampText(parsed.data.text, MAX_DRAFT_LENGTH)
        const images = cloneImageList(parsed.data.images)
        if (state.viewer?.target === 'composer' && images.length === 0) {
          closeViewerInternal()
        }
        patchState({
          composerText: clamped,
          composerImages: images,
          composerSaveState: clamped.length > 0 || images.length > 0 ? 'saved' : 'idle'
        })
      })()
      return trackOp(run)
    }

    return withDraftsLock(async () => {
      if (disposed || state.loadState !== 'ready') return

      let keys: string[]
      let rawValue: JsonValue | null
      try {
        ;[keys, rawValue] = await Promise.all([storage.keys(), storage.get(key)])
      } catch {
        return
      }
      if (disposed || state.loadState !== 'ready') return

      const existingKeys = new Set(keys)
      const serialized = stableJson(rawValue)
      if (lastWrittenDraftsJson !== null && serialized === lastWrittenDraftsJson) {
        return
      }
      const input =
        rawValue === null && !existingKeys.has(STORAGE_KEY_DRAFTS) ? undefined : rawValue
      const parsed = parseDrafts(input)
      if (parsed.status === 'corrupt') {
        const ok = await backupAndReset(
          STORAGE_KEY_DRAFTS,
          parsed.raw,
          parsed.fallback,
          existingKeys,
          getNow()
        )
        if (!ok || disposed) return
        clearEditTimer()
        editDirty = false
        undoSnapshot = null
        imageRemoveUndo = null
        mergedSinceUndo = []
        closeViewerInternal()
        const clearNotice = state.notice?.canUndo ? null : state.notice
        if (clearNotice === null) clearNoticeTimer()
        patchState({
          drafts: parsed.fallback,
          copyStepByDraftId: {},
          editingId: null,
          editSaveState: 'idle',
          editSaveErrorReason: null,
          copyFailedId: null,
          canUndo: false,
          notice: clearNotice
        })
        return
      }

      clearEditTimer()
      editDirty = false
      undoSnapshot = null
      imageRemoveUndo = null
      mergedSinceUndo = []
      const nextDrafts = parsed.data
      const nextCopySteps: Record<string, number> = {}
      for (const [draftId, stepIdx] of Object.entries(state.copyStepByDraftId)) {
        const found = nextDrafts.items.find((item) => item.id === draftId)
        if (found) {
          const clamped = clampCopyStepIndex(found, stepIdx)
          if (clamped > 0) {
            nextCopySteps[draftId] = clamped
          }
        }
      }
      if (
        state.viewer !== null &&
        state.viewer.target !== 'composer' &&
        !nextDrafts.items.some(
          (item) => item.id === state.viewer!.target && (item.images?.length ?? 0) > 0
        )
      ) {
        closeViewerInternal()
      }
      const patch: StatePatch = {
        drafts: nextDrafts,
        copyStepByDraftId: nextCopySteps,
        canUndo: false
      }
      if (state.notice?.canUndo) {
        clearNoticeTimer()
        patch.notice = null
      }
      if (
        state.editingId !== null &&
        !nextDrafts.items.some((item) => item.id === state.editingId)
      ) {
        patch.editingId = null
        patch.editSaveState = 'idle'
        patch.editSaveErrorReason = null
      }
      if (
        state.copyFailedId !== null &&
        !nextDrafts.items.some((item) => item.id === state.copyFailedId)
      ) {
        patch.copyFailedId = null
      }
      patchState(patch)
      maybeRetryDeferredInbox()
    })
  }

  const persistComposer = (): Promise<void> => {
    if (disposed || state.loadState !== 'ready') return Promise.resolve()
    const run = (async () => {
      const text = state.composerText
      const images = state.composerImages
      const now = getNow()
      patchState({ composerSaveState: 'saving' })
      const ok = await writeCompose(createCompose(text, now, images))
      if (disposed) return
      if (!ok) {
        patchState({ composerSaveState: 'error' })
        return
      }
      // Only mark saved if composer content hasn't changed while write was in flight.
      if (state.composerText === text && state.composerImages === images) {
        composerDirty = false
        const hasContent = text.length > 0 || images.length > 0
        const patch: StatePatch = {
          composerSaveState: hasContent ? 'saved' : 'idle'
        }
        if (state.notice?.kind === 'parkClearFailed') {
          clearNoticeTimer()
          patch.notice = null
        }
        patchState(patch)
      }
    })()
    return trackOp(run)
  }

  const persistActiveEdit = (): Promise<void> => {
    if (disposed || state.loadState !== 'ready') return Promise.resolve()
    return withDraftsLock(async () => {
      if (disposed || state.loadState !== 'ready') return
      if (!editDirty && state.editSaveState !== 'error') return
      const seqAtStart = editSeq
      const currentDrafts = state.drafts
      patchState({ editSaveState: 'saving', editSaveErrorReason: null })
      const writeResult = await writeDraftsWithBudget(currentDrafts)
      if (disposed) return
      if (writeResult.status === 'budgetFull') {
        patchState({ editSaveState: 'error', editSaveErrorReason: 'budgetFull' })
        return
      }
      if (writeResult.status === 'writeError') {
        patchState({ editSaveState: 'error', editSaveErrorReason: 'storage' })
        return
      }
      if (editSeq === seqAtStart) {
        editDirty = false
        patchState({
          drafts: writeResult.drafts,
          editSaveState: 'saved',
          editSaveErrorReason: null
        })
      }
      maybeRetryDeferredInbox()
    })
  }

  /**
   * Flushes any active card edit (collapsing it). If the edited draft has neither
   * non-whitespace text nor images, removes the card directly from `items` without
   * adding to `deleted` and without a delete notice.
   */
  const flushAndCloseEdit = async (
    skipPersistIfRemoved = false,
    keepOpenOnError = false
  ): Promise<{ drafts: DraftsData; closed: boolean }> => {
    clearEditTimer()
    const currentId = state.editingId
    const prevDrafts = state.drafts
    if (currentId === null) {
      return { drafts: prevDrafts, closed: true }
    }

    const finished = finishEditDraft(prevDrafts, currentId)
    const needsWrite = finished.removedEmpty || editDirty || state.editSaveState === 'error'
    const nextDrafts = finished.drafts

    if (needsWrite && !skipPersistIfRemoved) {
      patchState({ editSaveState: 'saving', editSaveErrorReason: null })
      const writeResult = await writeDraftsWithBudget(nextDrafts)
      if (disposed) return { drafts: prevDrafts, closed: false }

      if (writeResult.status === 'budgetFull') {
        // Never write over-budget drafts; keep card open with budgetFull error so user edits stay safe.
        patchState({ editSaveState: 'error', editSaveErrorReason: 'budgetFull' })
        return { drafts: prevDrafts, closed: false }
      }

      if (writeResult.status === 'writeError') {
        if (keepOpenOnError) {
          patchState({ editSaveState: 'error', editSaveErrorReason: 'storage' })
          return { drafts: prevDrafts, closed: false }
        }
        editDirty = false
        patchState({
          editingId: null,
          editSaveState: 'idle',
          editSaveErrorReason: null,
          ...(finished.removedEmpty ? { drafts: nextDrafts } : {})
        })
        return { drafts: nextDrafts, closed: true }
      }

      editDirty = false
      patchState({
        editingId: null,
        editSaveState: 'idle',
        editSaveErrorReason: null,
        drafts: writeResult.drafts,
        ...(finished.removedEmpty
          ? { copyStepByDraftId: resetCopyStepForDraft(currentId) }
          : {})
      })
      maybeRetryDeferredInbox()
      return { drafts: writeResult.drafts, closed: true }
    }

    editDirty = false
    patchState({
      editingId: null,
      editSaveState: 'idle',
      editSaveErrorReason: null,
      ...(finished.removedEmpty
        ? {
            drafts: nextDrafts,
            copyStepByDraftId: resetCopyStepForDraft(currentId)
          }
        : {})
    })
    return { drafts: nextDrafts, closed: true }
  }

  const scheduleComposerSave = (): void => {
    clearComposerTimer()
    composerTimer = scheduleTimer(() => {
      composerTimer = null
      void persistComposer()
    }, AUTO_SAVE_DEBOUNCE_MS)
  }

  const scheduleEditSave = (): void => {
    clearEditTimer()
    editTimer = scheduleTimer(() => {
      editTimer = null
      void persistActiveEdit()
    }, AUTO_SAVE_DEBOUNCE_MS)
  }

  const adjustDraftUploadingCount = (draftId: string, delta: number): void => {
    if (disposed) return
    const next = { ...state.draftUploadingCount }
    const value = Math.max(0, (next[draftId] ?? 0) + delta)
    if (value === 0) {
      delete next[draftId]
    } else {
      next[draftId] = value
    }
    patchState({ draftUploadingCount: next })
  }

  const openViewerInternal = (target: string, imageIndex: number): Promise<void> => {
    if (disposed || state.loadState !== 'ready') return Promise.resolve()
    const images = getTargetImages(target)
    if (images.length === 0) return Promise.resolve()

    const clampedIndex = Math.max(0, Math.min(imageIndex, images.length - 1))
    const image = images[clampedIndex]
    const gen = ++viewerLoadGen
    clearViewerNoticeTimer()
    revokeViewerBlob()

    patchState({
      viewer: {
        target,
        imageIndex: clampedIndex,
        loading: true,
        missing: false,
        fullUrl: null,
        notice: null
      }
    })

    const run = (async () => {
      const loaded = await loadFullImageInternal(image.id)
      if (disposed || gen !== viewerLoadGen || !state.viewer) return
      if (!loaded) {
        setImageAsset(image.id, { status: 'missing' })
        patchState({
          viewer: {
            ...state.viewer,
            loading: false,
            missing: true,
            fullUrl: null
          }
        })
        return
      }
      const created = createBlobUrlSafe(loaded.bytes, loaded.mime)
      if (created.isBlob) {
        viewerBlobUrl = created.url
      }
      patchState({
        viewer: {
          ...state.viewer,
          loading: false,
          missing: false,
          fullUrl: created.url
        }
      })
    })()

    return trackOp(run)
  }

  const saveAsImageSync = (
    imageId: string
  ): Promise<{ status: 'saved' | 'cancelled' } | null> => {
    if (disposed) return Promise.resolve(null)
    const saveAsFn = getSaveAsFn()
    if (!saveAsFn) return Promise.resolve(null)

    const cached = fullImageCache.get(imageId)
    if (cached) {
      // SYNCHRONOUS invocation inside the click callback (31 §25, H-13)!
      const resultPromise = Promise.resolve(
        saveAsFn({
          suggestedName: makeSuggestedImageName(cached.mime, state.locale),
          mimeType: cached.mime,
          data: cached.bytes
        })
      ).catch(() => null)
      return trackOp(resultPromise)
    }

    // Fallback when image wasn't preloaded yet.
    const fallback = (async () => {
      const loaded = await loadFullImageInternal(imageId)
      if (!loaded || disposed) return null
      try {
        return await saveAsFn({
          suggestedName: makeSuggestedImageName(loaded.mime, state.locale),
          mimeType: loaded.mime,
          data: loaded.bytes
        })
      } catch {
        return null
      }
    })()
    return trackOp(fallback)
  }

  const copyNextStepInternal = (id: string): Promise<void> => {
    if (disposed || state.loadState !== 'ready') return Promise.resolve()
    clearUndoAndNotice()
    setCardNotice(id, null)

    const run = (async () => {
      const target = await withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return null
        // Per 21 V5 §1: copying while editing THIS card stays in edit mode;
        // copying a different card flushes & closes the currently edited card first.
        if (state.editingId !== null && state.editingId !== id) {
          const flushed = await flushAndCloseEdit()
          if (disposed || !flushed.closed) return null
          return flushed.drafts.items.find((item) => item.id === id) ?? null
        }
        return state.drafts.items.find((item) => item.id === id) ?? null
      })
      if (disposed || !target) return

      const seq = getCopySequence(target)
      if (seq.length === 0) return

      const currentIdx = clampCopyStepIndex(target, state.copyStepByDraftId[target.id] ?? 0)
      const step = seq[currentIdx]
      const imageCount = target.images?.length ?? 0

      if (step.kind === 'text') {
        let ok = false
        try {
          const response = await plugin.request('copy', { text: getCopyText(target) })
          ok = Boolean(response && response.ok === true)
        } catch {
          ok = false
        }
        if (disposed) return

        if (!ok) {
          // Step index does NOT advance on failure.
          patchState({
            editingId: null,
            copyFailedId: target.id
          })
          return
        }

        await withDraftsLock(async () => {
          if (disposed || state.loadState !== 'ready') return
          const now = getNow()
          const current = state.drafts
          const nextDrafts = markCopied(current, target.id, now)
          const writeResult = await writeDraftsWithBudget(nextDrafts)
          if (disposed) return
          if (writeResult.status !== 'ok') {
            clearUndoSnapshot()
            setNotice({
              kind: 'actionError',
              action: 'copyMark',
              tone: 'danger',
              canUndo: false
            })
            return
          }

          const stayedEditingSameCard = state.editingId === target.id
          if (stayedEditingSameCard && editDirty) {
            clearEditTimer()
            editDirty = false
          }

          const nextIdx = nextCopyStepIndex(target, currentIdx)
          undoSnapshot = null
          imageRemoveUndo = null
          mergedSinceUndo = []
          patchState({
            drafts: writeResult.drafts,
            copyFailedId: null,
            copyStepByDraftId: setCopyStepForDraft(target.id, nextIdx),
            canUndo: false,
            ...(stayedEditingSameCard
              ? { editSaveState: 'saved' as SaveState, editSaveErrorReason: null }
              : {})
          })

          if (imageCount === 0) {
            setNotice(
              {
                kind: 'copied',
                preview: truncatePreview(target.text, COPY_PREVIEW_CHARS),
                draftId: target.id,
                canUndo: false
              },
              COPIED_NOTICE_MS
            )
            setCardNotice(target.id, { kind: 'copiedTextOnly', tone: 'neutral' }, COPIED_NOTICE_MS)
          } else {
            setCardNotice(
              target.id,
              { kind: 'copiedTextNextImage', tone: 'neutral' },
              STEP_COPY_NEXT_NOTICE_MS
            )
          }
        })
        return
      }

      // Image copy step
      const imageId = step.image.id
      let ok = false
      try {
        const response = await plugin.request('imageCopy', { id: imageId })
        ok = Boolean(response && response.ok === true)
      } catch {
        ok = false
      }
      if (disposed) return

      if (!ok) {
        // Preload full image bytes BEFORE exposing Save As so clicking Save As is synchronous (H-13)!
        await loadFullImageInternal(imageId)
        if (disposed) return
        // Step index does NOT advance on failure!
        setCardNotice(target.id, {
          kind: 'copyImageFailed',
          imageId,
          tone: 'danger'
        })
        return
      }

      await withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return
        const now = getNow()
        const current = state.drafts
        const nextDrafts = markCopied(current, target.id, now)
        const writeResult = await writeDraftsWithBudget(nextDrafts)
        if (disposed) return
        if (writeResult.status !== 'ok') {
          clearUndoSnapshot()
          setNotice({
            kind: 'actionError',
            action: 'copyMark',
            tone: 'danger',
            canUndo: false
          })
          return
        }

        const stayedEditingSameCard = state.editingId === target.id
        if (stayedEditingSameCard && editDirty) {
          clearEditTimer()
          editDirty = false
        }

        const nextIdx = nextCopyStepIndex(target, currentIdx)
        undoSnapshot = null
        imageRemoveUndo = null
        mergedSinceUndo = []
        patchState({
          drafts: writeResult.drafts,
          copyFailedId: null,
          copyStepByDraftId: setCopyStepForDraft(target.id, nextIdx),
          canUndo: false,
          ...(stayedEditingSameCard
            ? { editSaveState: 'saved' as SaveState, editSaveErrorReason: null }
            : {})
        })

        const imgNum = step.imageIndex + 1
        const hasMoreImages = step.imageIndex + 1 < imageCount
        if (hasMoreImages) {
          setCardNotice(
            target.id,
            {
              kind: 'copiedImageNextImage',
              imageNumber: imgNum,
              nextImageNumber: imgNum + 1,
              tone: 'neutral'
            },
            STEP_COPY_NEXT_NOTICE_MS
          )
        } else {
          setCardNotice(
            target.id,
            {
              kind: 'copiedImageDone',
              imageNumber: imgNum,
              tone: 'neutral'
            },
            COPIED_NOTICE_MS
          )
        }
      })
    })()

    return trackOp(run)
  }

  const controller: PanelController = {
    ready: Promise.resolve(),

    getState(): PanelState {
      return state
    },

    subscribe(listener: (nextState: PanelState) => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async settled(): Promise<void> {
      // Drain all tracked async operations and microtasks until completely quiescent.
      while (true) {
        if (pendingOps.size === 0) {
          await Promise.resolve()
          if (pendingOps.size === 0) {
            return
          }
        }
        await Promise.all([...pendingOps])
        await Promise.resolve()
      }
    },

    retryLoad(): Promise<void> {
      return loadAll()
    },

    onComposerChange(value: string): void {
      if (disposed || state.loadState !== 'ready') return
      const clamped = clampText(value, MAX_DRAFT_LENGTH)
      composerDirty = true
      patchState({
        composerText: clamped,
        composerSaveState: 'saving'
      })
      scheduleComposerSave()
    },

    setComposerImages(images: readonly DraftImage[]): void {
      if (disposed || state.loadState !== 'ready') return
      const nextImages = cloneImageList(images)
      composerDirty = true
      patchState({
        composerImages: nextImages,
        composerSaveState: 'saving'
      })
      scheduleComposerSave()
    },

    addImagesToComposer(files: readonly IncomingImageFile[]): Promise<void> {
      if (disposed || state.loadState !== 'ready' || files.length === 0) {
        return Promise.resolve()
      }

      const tooBig = files.filter((f) => f.bytes.byteLength > MAX_IMAGE_BYTES)
      const sizeOk = files.filter((f) => f.bytes.byteLength <= MAX_IMAGE_BYTES)
      const room = Math.max(
        0,
        MAX_IMAGES_PER_DRAFT - (state.composerImages.length + state.composerUploadingCount)
      )
      const toUpload = sizeOk.slice(0, room)
      const extraCount = sizeOk.length - toUpload.length

      if (tooBig.length > 0) {
        setComposerNotice(
          { kind: 'imageTooBig', bytes: tooBig[0].bytes.byteLength, tone: 'warning' },
          IMAGE_WARN_NOTICE_MS
        )
      } else if (extraCount > 0) {
        setComposerNotice(
          { kind: 'tooManyImages', extraCount, tone: 'warning' },
          IMAGE_WARN_NOTICE_MS
        )
      } else {
        setComposerNotice(null)
      }

      if (toUpload.length === 0) {
        return Promise.resolve()
      }

      patchState({ composerUploadingCount: state.composerUploadingCount + toUpload.length })

      const run = (async () => {
        let addedAny = false
        for (const file of toUpload) {
          const uploaded = await uploadSingleImage(file)
          if (disposed) return
          patchState({
            composerUploadingCount: Math.max(0, state.composerUploadingCount - 1)
          })

          if (!uploaded.ok) {
            setComposerNotice(uploaded.notice, uploaded.autoDismissMs)
            continue
          }

          const image = uploaded.image
          if (hasDuplicateImageHash(state.composerImages, image.sha256)) {
            setComposerNotice(
              { kind: 'duplicateImage', tone: 'neutral' },
              DUPLICATE_IMAGE_NOTICE_MS
            )
            continue
          }
          if (state.composerImages.length >= MAX_IMAGES_PER_DRAFT) {
            setComposerNotice(
              { kind: 'tooManyImages', extraCount: 1, tone: 'warning' },
              IMAGE_WARN_NOTICE_MS
            )
            continue
          }

          fullImageCache.set(image.id, { bytes: file.bytes, mime: image.mime })
          const seededAsset = prepareUploadedImageThumb(image.id, file.bytes, image.mime)
          const nextImages = [...state.composerImages, cloneImage(image)]
          composerDirty = true
          patchState({
            composerImages: nextImages,
            composerSaveState: 'saving',
            ...(seededAsset
              ? {
                  imageAssets: {
                    ...state.imageAssets,
                    [image.id]: seededAsset
                  }
                }
              : {})
          })
          addedAny = true
        }

        if (addedAny && !disposed) {
          clearComposerTimer()
          await persistComposer()
        }
      })()

      return trackOp(run)
    },

    addImagesToDraft(draftId: string, files: readonly IncomingImageFile[]): Promise<void> {
      if (disposed || state.loadState !== 'ready' || files.length === 0) {
        return Promise.resolve()
      }

      const targetDraft = state.drafts.items.find((item) => item.id === draftId)
      if (!targetDraft) {
        return Promise.resolve()
      }

      const existingCount =
        (targetDraft.images?.length ?? 0) + (state.draftUploadingCount[draftId] ?? 0)
      const tooBig = files.filter((f) => f.bytes.byteLength > MAX_IMAGE_BYTES)
      const sizeOk = files.filter((f) => f.bytes.byteLength <= MAX_IMAGE_BYTES)
      const room = Math.max(0, MAX_IMAGES_PER_DRAFT - existingCount)
      const toUpload = sizeOk.slice(0, room)
      const extraCount = sizeOk.length - toUpload.length

      if (tooBig.length > 0) {
        setCardNotice(
          draftId,
          { kind: 'imageTooBig', bytes: tooBig[0].bytes.byteLength, tone: 'warning' },
          IMAGE_WARN_NOTICE_MS
        )
      } else if (extraCount > 0) {
        setCardNotice(
          draftId,
          { kind: 'tooManyImages', extraCount, tone: 'warning' },
          IMAGE_WARN_NOTICE_MS
        )
      } else {
        setCardNotice(draftId, null)
      }

      if (toUpload.length === 0) {
        return Promise.resolve()
      }

      adjustDraftUploadingCount(draftId, toUpload.length)

      const run = (async () => {
        for (const file of toUpload) {
          const uploaded = await uploadSingleImage(file)
          if (disposed) return
          adjustDraftUploadingCount(draftId, -1)

          if (!uploaded.ok) {
            setCardNotice(draftId, uploaded.notice, uploaded.autoDismissMs)
            continue
          }

          const image = uploaded.image
          await withDraftsLock(async () => {
            if (disposed || state.loadState !== 'ready') return
            const latestDraft = state.drafts.items.find((item) => item.id === draftId)
            if (!latestDraft) return

            const currentImages = latestDraft.images ?? []
            if (hasDuplicateImageHash(currentImages, image.sha256)) {
              setCardNotice(
                draftId,
                { kind: 'duplicateImage', tone: 'neutral' },
                DUPLICATE_IMAGE_NOTICE_MS
              )
              return
            }
            if (currentImages.length >= MAX_IMAGES_PER_DRAFT) {
              setCardNotice(
                draftId,
                { kind: 'tooManyImages', extraCount: 1, tone: 'warning' },
                IMAGE_WARN_NOTICE_MS
              )
              return
            }

            const now = getNow()
            const nextDrafts = editDraftImages(
              state.drafts,
              draftId,
              [...currentImages, image],
              now
            )
            const writeResult = await writeDraftsWithBudget(nextDrafts)
            if (disposed) return

            if (writeResult.status === 'budgetFull') {
              if (state.editingId === draftId) {
                patchState({ editSaveState: 'error', editSaveErrorReason: 'budgetFull' })
              } else {
                setNotice({ kind: 'budgetFullPark', canUndo: false, tone: 'danger' })
              }
              return
            }

            if (writeResult.status === 'writeError') {
              setCardNotice(draftId, { kind: 'imageSaveFailed', tone: 'danger' })
              return
            }

            const stayedEditingSameCard = state.editingId === draftId
            if (stayedEditingSameCard) {
              clearEditTimer()
              editDirty = false
            }

            fullImageCache.set(image.id, { bytes: file.bytes, mime: image.mime })
            clearUndoAndNotice()
            const seededAsset = prepareUploadedImageThumb(image.id, file.bytes, image.mime)
            patchState({
              drafts: writeResult.drafts,
              copyStepByDraftId: resetCopyStepForDraft(draftId),
              ...(seededAsset
                ? {
                    imageAssets: {
                      ...state.imageAssets,
                      [image.id]: seededAsset
                    }
                  }
                : {}),
              ...(stayedEditingSameCard
                ? { editSaveState: 'saved' as SaveState, editSaveErrorReason: null }
                : {})
            })
            maybeRetryDeferredInbox()
          })
        }
      })()

      return trackOp(run)
    },

    reportImageFileReadError(target: 'composer' | string): void {
      if (disposed || state.loadState !== 'ready') return
      if (target === 'composer') {
        setComposerNotice({ kind: 'imageSaveFailed', tone: 'danger' })
      } else {
        setCardNotice(target, { kind: 'imageSaveFailed', tone: 'danger' })
      }
    },

    removeComposerImage(imageId: string): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      const idx = state.composerImages.findIndex((img) => img.id === imageId)
      if (idx === -1) return Promise.resolve()

      const nextImages = state.composerImages.filter((img) => img.id !== imageId)
      if (state.viewer?.target === 'composer') {
        if (nextImages.length === 0) {
          closeViewerInternal()
        } else {
          const nextViewerIdx = Math.min(state.viewer.imageIndex, nextImages.length - 1)
          void openViewerInternal('composer', nextViewerIdx)
        }
      }

      composerDirty = true
      patchState({
        composerImages: nextImages,
        composerSaveState: 'saving'
      })
      clearComposerTimer()
      return persistComposer()
    },

    removeDraftImage(draftId: string, imageId: string): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()

      return withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return
        const target = state.drafts.items.find((item) => item.id === draftId)
        if (!target || !target.images) return
        const removedIndex = target.images.findIndex((img) => img.id === imageId)
        if (removedIndex === -1) return

        const removedImage = cloneImage(target.images[removedIndex])
        const nextImages = target.images.filter((_, i) => i !== removedIndex)
        const now = getNow()
        const nextDrafts = editDraftImages(state.drafts, draftId, nextImages, now)

        const writeResult = await writeDraftsWithBudget(nextDrafts)
        if (disposed) return
        if (writeResult.status !== 'ok') {
          setNotice({ kind: 'actionError', action: 'delete', tone: 'danger', canUndo: false })
          return
        }

        const stayedEditingSameCard = state.editingId === draftId
        if (stayedEditingSameCard) {
          clearEditTimer()
          editDirty = false
        }

        if (state.viewer?.target === draftId) {
          if (nextImages.length === 0) {
            closeViewerInternal()
          } else {
            const nextViewerIdx = Math.min(state.viewer.imageIndex, nextImages.length - 1)
            void openViewerInternal(draftId, nextViewerIdx)
          }
        }

        undoSnapshot = null
        mergedSinceUndo = []
        imageRemoveUndo = {
          draftId,
          image: removedImage,
          index: removedIndex
        }

        patchState({
          drafts: writeResult.drafts,
          copyStepByDraftId: resetCopyStepForDraft(draftId),
          canUndo: true,
          ...(stayedEditingSameCard
            ? { editSaveState: 'saved' as SaveState, editSaveErrorReason: null }
            : {})
        })

        setNotice(
          {
            kind: 'imageRemoved',
            draftId,
            canUndo: true,
            tone: 'neutral'
          },
          IMAGE_REMOVED_NOTICE_MS
        )
        maybeRetryDeferredInbox()
      })
    },

    loadThumb(id: string): Promise<void> {
      return loadThumbInternal(id)
    },

    loadFullImage(id: string): Promise<LoadedFullImage | null> {
      return loadFullImageInternal(id)
    },

    openViewer(target: string, imageIndex: number): Promise<void> {
      return openViewerInternal(target, imageIndex)
    },

    viewerPrev(): Promise<void> {
      if (!state.viewer) return Promise.resolve()
      const images = getTargetImages(state.viewer.target)
      if (images.length <= 1) return Promise.resolve()
      const nextIndex = (state.viewer.imageIndex + images.length - 1) % images.length
      return openViewerInternal(state.viewer.target, nextIndex)
    },

    viewerNext(): Promise<void> {
      if (!state.viewer) return Promise.resolve()
      const images = getTargetImages(state.viewer.target)
      if (images.length <= 1) return Promise.resolve()
      const nextIndex = (state.viewer.imageIndex + 1) % images.length
      return openViewerInternal(state.viewer.target, nextIndex)
    },

    closeViewer(): void {
      closeViewerInternal()
    },

    copyViewerImage(): Promise<void> {
      if (disposed || state.loadState !== 'ready' || !state.viewer) {
        return Promise.resolve()
      }
      const { target, imageIndex } = state.viewer
      const images = getTargetImages(target)
      const image = images[imageIndex]
      if (!image) return Promise.resolve()

      const run = (async () => {
        let ok = false
        try {
          const response = await plugin.request('imageCopy', { id: image.id })
          ok = Boolean(response && response.ok === true)
        } catch {
          ok = false
        }
        if (disposed || !state.viewer) return

        if (!ok) {
          await loadFullImageInternal(image.id)
          if (disposed || !state.viewer) return
          setViewerNotice({
            kind: 'copyImageFailed',
            imageId: image.id,
            tone: 'danger'
          })
          return
        }

        // Per 11 V5 S14.5: copying inside lightbox marks copiedAt on draft
        // and does NOT advance the card's sequential copy button step index!
        if (target !== 'composer') {
          await withDraftsLock(async () => {
            if (disposed || state.loadState !== 'ready') return
            const now = getNow()
            const nextDrafts = markCopied(state.drafts, target, now)
            const writeResult = await writeDraftsWithBudget(nextDrafts)
            if (disposed || writeResult.status !== 'ok') return
            const stayedEditingSameCard = state.editingId === target
            if (stayedEditingSameCard && editDirty) {
              clearEditTimer()
              editDirty = false
            }
            patchState({
              drafts: writeResult.drafts,
              ...(stayedEditingSameCard
                ? { editSaveState: 'saved' as SaveState, editSaveErrorReason: null }
                : {})
            })
          })
        }

        if (disposed || !state.viewer) return
        setViewerNotice(
          {
            kind: 'copiedImageDone',
            imageNumber: imageIndex + 1,
            tone: 'neutral'
          },
          COPIED_NOTICE_MS
        )
      })()

      return trackOp(run)
    },

    saveViewerImage(): Promise<{ status: 'saved' | 'cancelled' } | null> {
      if (disposed || !state.viewer) return Promise.resolve(null)
      const images = getTargetImages(state.viewer.target)
      const image = images[state.viewer.imageIndex]
      if (!image) return Promise.resolve(null)
      return saveAsImageSync(image.id)
    },

    saveAsImage(imageId: string): Promise<{ status: 'saved' | 'cancelled' } | null> {
      return saveAsImageSync(imageId)
    },

    retryComposerSave(): Promise<void> {
      clearComposerTimer()
      return persistComposer()
    },

    park(): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      const rawText = state.composerText
      const images = state.composerImages
      if (!canPark(rawText, images)) return Promise.resolve()

      clearComposerTimer()
      clearComposerNoticeTimer()
      clearUndoAndNotice()
      return withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return
        const flushed = await flushAndCloseEdit()
        if (disposed || !flushed.closed) return

        const now = getNow()
        const result = parkDraft(flushed.drafts, rawText, now, undefined, images)
        if (!result.parked) return

        const writeResult = await writeDraftsWithBudget(result.drafts)
        if (disposed) return

        if (writeResult.status === 'budgetFull') {
          clearUndoSnapshot()
          setNotice({ kind: 'budgetFullPark', canUndo: false, tone: 'danger' })
          if (composerDirty && composerTimer === null) {
            scheduleComposerSave()
          }
          return
        }

        if (writeResult.status === 'writeError') {
          clearUndoSnapshot()
          setNotice({ kind: 'actionError', action: 'park', tone: 'danger', canUndo: false })
          if (composerDirty && composerTimer === null) {
            scheduleComposerSave()
          }
          return
        }

        composerDirty = false
        clearNoticeTimer()
        undoSnapshot = null
        imageRemoveUndo = null
        mergedSinceUndo = []
        if (state.viewer?.target === 'composer') {
          closeViewerInternal()
        }
        patchState({
          drafts: writeResult.drafts,
          composerText: '',
          composerImages: [],
          composerSaveState: 'idle',
          composerNotice: null,
          copyFailedId: null,
          notice: null,
          canUndo: false
        })

        const composeOk = await writeCompose(createEmptyCompose(now))
        if (disposed) return
        if (!composeOk) {
          patchState({ composerSaveState: 'error' })
          setNotice({ kind: 'parkClearFailed', tone: 'danger', canUndo: false })
        }
      })
    },

    startEdit(id: string): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      if (state.editingId === id) return Promise.resolve()

      clearUndoAndNotice()
      setCardNotice(id, null)
      return withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return
        const flushed = await flushAndCloseEdit()
        if (disposed || !flushed.closed) return
        if (!flushed.drafts.items.some((item) => item.id === id)) return
        editDirty = false
        patchState({
          copyFailedId: null,
          editingId: id,
          editSaveState: 'idle',
          editSaveErrorReason: null
        })
      })
    },

    onEditChange(id: string, value: string): void {
      if (disposed || state.loadState !== 'ready') return
      if (state.editingId !== id) return

      clearUndoAndNotice()
      const clamped = clampText(value, MAX_DRAFT_LENGTH)
      const now = getNow()
      const nextDrafts = editDraft(state.drafts, id, clamped, now)
      editDirty = true
      editSeq += 1
      patchState({
        drafts: nextDrafts,
        copyStepByDraftId: resetCopyStepForDraft(id),
        editSaveState: 'saving',
        editSaveErrorReason: null
      })
      scheduleEditSave()
    },

    collapseEdit(): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      if (state.editingId !== null) {
        clearUndoAndNotice()
      }
      return withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return
        await flushAndCloseEdit(false, true)
      })
    },

    retryEditSave(): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      clearEditTimer()
      return persistActiveEdit()
    },

    copyDraft(id: string): Promise<void> {
      return copyNextStepInternal(id)
    },

    copyNextStep(id: string): Promise<void> {
      return copyNextStepInternal(id)
    },

    getCopyButtonState(id: string): CopyButtonState {
      const msg = getMessages(state.locale)
      const item = state.drafts.items.find((d) => d.id === id)
      if (!item) {
        return {
          step: null,
          label: msg.copyButton,
          shortLabel: '',
          stepIndex: 0,
          total: 0
        }
      }
      return getCopyButtonStateForItem(item, state.copyStepByDraftId[id] ?? 0, msg)
    },

    confirmManualCopy(id: string): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      clearUndoAndNotice()
      return withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return
        const current = state.drafts
        const target = current.items.find((item) => item.id === id)
        if (!target) {
          patchState({ copyFailedId: null })
          return
        }
        const now = getNow()
        const nextDrafts = markCopied(current, id, now)
        const writeResult = await writeDraftsWithBudget(nextDrafts)
        if (disposed) return
        if (writeResult.status !== 'ok') {
          clearUndoSnapshot()
          setNotice({
            kind: 'actionError',
            action: 'copyMark',
            tone: 'danger',
            canUndo: false
          })
          return
        }
        const currentIdx = clampCopyStepIndex(target, state.copyStepByDraftId[id] ?? 0)
        const nextIdx = nextCopyStepIndex(target, currentIdx)
        undoSnapshot = null
        imageRemoveUndo = null
        mergedSinceUndo = []
        patchState({
          drafts: writeResult.drafts,
          copyFailedId: null,
          copyStepByDraftId: setCopyStepForDraft(id, nextIdx),
          canUndo: false
        })
        if ((target.images?.length ?? 0) === 0) {
          setNotice(
            {
              kind: 'copied',
              preview: truncatePreview(target.text, COPY_PREVIEW_CHARS),
              draftId: target.id,
              canUndo: false
            },
            COPIED_NOTICE_MS
          )
        } else {
          setCardNotice(
            target.id,
            { kind: 'copiedTextNextImage', tone: 'neutral' },
            STEP_COPY_NEXT_NOTICE_MS
          )
        }
      })
    },

    cancelManualCopy(): void {
      if (disposed) return
      patchState({ copyFailedId: null })
    },

    deleteItem(id: string): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      return withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return
        const currentEditing = state.editingId
        const keepBudgetBlockedEdit =
          currentEditing !== null &&
          currentEditing !== id &&
          state.editSaveState === 'error' &&
          state.editSaveErrorReason === 'budgetFull'

        let baseDrafts: DraftsData
        if (currentEditing === id) {
          // Deleting the card currently being edited: avoid separate write so delete is 1 write.
          clearEditTimer()
          baseDrafts = state.drafts
        } else if (keepBudgetBlockedEdit) {
          // Allow deleting another draft to free budget while an edit is blocked by budgetFull!
          baseDrafts = state.drafts
        } else {
          const flushed = await flushAndCloseEdit()
          if (disposed || !flushed.closed) return
          baseDrafts = flushed.drafts
        }
        if (disposed) return

        const now = getNow()
        const result = deleteDraft(baseDrafts, id, now)
        if (!result.removed) return

        const writeResult = await writeDraftsWithBudget(result.drafts)
        if (disposed) return
        if (writeResult.status !== 'ok') {
          clearUndoSnapshot()
          setNotice({ kind: 'actionError', action: 'delete', tone: 'danger', canUndo: false })
          return
        }

        clearCardNoticeTimer(id)
        const nextCardNotices = { ...state.cardNotices }
        delete nextCardNotices[id]

        if (state.viewer?.target === id) {
          closeViewerInternal()
        }

        const patch: StatePatch = {
          drafts: writeResult.drafts,
          cardNotices: nextCardNotices,
          copyStepByDraftId: resetCopyStepForDraft(id)
        }
        if (currentEditing === id) {
          editDirty = false
          patch.editingId = null
          patch.editSaveState = 'idle'
          patch.editSaveErrorReason = null
        } else if (keepBudgetBlockedEdit) {
          // Deleting the other draft freed enough budget to persist the edited card too.
          clearEditTimer()
          editDirty = false
          patch.editSaveState = 'saved'
          patch.editSaveErrorReason = null
        }
        if (state.copyFailedId === id) {
          patch.copyFailedId = null
        }
        patchState(patch)
        setUndoSnapshot(result.snapshot)
        const removedPreview =
          result.removed.text.trim().length > 0
            ? truncatePreview(result.removed.text, COPY_PREVIEW_CHARS)
            : getDraftPreviewLabel(result.removed, state.locale, COPY_PREVIEW_CHARS)
        setNotice({
          kind: 'deleted',
          preview: removedPreview,
          canUndo: true
        })
        maybeRetryDeferredInbox()
      })
    },

    clearCopied(): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      return withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return
        const keepBudgetBlockedEdit =
          state.editingId !== null &&
          state.editSaveState === 'error' &&
          state.editSaveErrorReason === 'budgetFull'

        let baseDrafts: DraftsData
        if (keepBudgetBlockedEdit) {
          baseDrafts = state.drafts
        } else {
          const flushed = await flushAndCloseEdit()
          if (disposed || !flushed.closed) return
          baseDrafts = flushed.drafts
        }
        if (disposed) return

        const now = getNow()
        const result = clearCopiedDrafts(baseDrafts, now)
        if (result.clearedCount === 0) return

        const writeResult = await writeDraftsWithBudget(result.drafts)
        if (disposed) return
        if (writeResult.status !== 'ok') {
          clearUndoSnapshot()
          setNotice({
            kind: 'actionError',
            action: 'clearCopied',
            tone: 'danger',
            canUndo: false
          })
          return
        }

        const remainingIds = new Set(writeResult.drafts.items.map((item) => item.id))
        const nextCardNotices: Record<string, CardNoticeState> = {}
        for (const [k, v] of Object.entries(state.cardNotices)) {
          if (remainingIds.has(k)) {
            nextCardNotices[k] = v
          } else {
            clearCardNoticeTimer(k)
          }
        }
        const nextCopySteps: Record<string, number> = {}
        for (const [k, v] of Object.entries(state.copyStepByDraftId)) {
          if (remainingIds.has(k)) {
            nextCopySteps[k] = v
          }
        }
        if (
          state.viewer !== null &&
          state.viewer.target !== 'composer' &&
          !remainingIds.has(state.viewer.target)
        ) {
          closeViewerInternal()
        }

        const patch: StatePatch = {
          drafts: writeResult.drafts,
          cardNotices: nextCardNotices,
          copyStepByDraftId: nextCopySteps
        }
        if (
          state.copyFailedId !== null &&
          !writeResult.drafts.items.some((item) => item.id === state.copyFailedId)
        ) {
          patch.copyFailedId = null
        }
        if (keepBudgetBlockedEdit) {
          clearEditTimer()
          editDirty = false
          if (
            state.editingId !== null &&
            !writeResult.drafts.items.some((item) => item.id === state.editingId)
          ) {
            patch.editingId = null
            patch.editSaveState = 'idle'
            patch.editSaveErrorReason = null
          } else {
            patch.editSaveState = 'saved'
            patch.editSaveErrorReason = null
          }
        }
        patchState(patch)
        setUndoSnapshot(result.snapshot)
        setNotice({
          kind: 'cleared',
          count: result.clearedCount,
          canUndo: true
        })
        maybeRetryDeferredInbox()
      })
    },

    undo(): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      if (imageRemoveUndo !== null) {
        return withDraftsLock(async () => {
          if (disposed || state.loadState !== 'ready') return
          const undoInfo = imageRemoveUndo
          if (undoInfo === null) return

          const target = state.drafts.items.find((item) => item.id === undoInfo.draftId)
          if (!target) {
            clearUndoAndNotice()
            return
          }

          const currentImages = [...(target.images ?? [])]
          if (currentImages.length >= MAX_IMAGES_PER_DRAFT) {
            clearUndoAndNotice()
            return
          }
          const insertAt = Math.max(0, Math.min(undoInfo.index, currentImages.length))
          currentImages.splice(insertAt, 0, cloneImage(undoInfo.image))

          const nextDrafts = editDraftImages(state.drafts, undoInfo.draftId, currentImages, getNow())
          const writeResult = await writeDraftsWithBudget(nextDrafts)
          if (disposed) return
          if (writeResult.status === 'budgetFull') {
            clearUndoSnapshot()
            setNotice({ kind: 'budgetFullRestore', tone: 'danger', canUndo: false })
            return
          }
          if (writeResult.status === 'writeError') {
            clearUndoSnapshot()
            setNotice({ kind: 'actionError', action: 'undo', tone: 'danger', canUndo: false })
            return
          }

          clearNoticeTimer()
          imageRemoveUndo = null
          const stayedEditingSameCard = state.editingId === undoInfo.draftId
          if (stayedEditingSameCard) {
            clearEditTimer()
            editDirty = false
          }
          patchState({
            drafts: writeResult.drafts,
            copyStepByDraftId: resetCopyStepForDraft(undoInfo.draftId),
            canUndo: false,
            notice: null,
            ...(stayedEditingSameCard
              ? { editSaveState: 'saved' as SaveState, editSaveErrorReason: null }
              : {})
          })
        })
      }

      if (undoSnapshot === null) return Promise.resolve()

      return withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return
        const snapshot = undoSnapshot
        if (snapshot === null) return

        const baseRestored = undoDrafts(snapshot)
        const restored =
          mergedSinceUndo.length > 0 ? applyInbox(baseRestored, mergedSinceUndo) : baseRestored
        const writeResult = await writeDraftsWithBudget(restored)
        if (disposed) return
        if (writeResult.status === 'budgetFull') {
          clearUndoSnapshot()
          setNotice({ kind: 'budgetFullRestore', tone: 'danger', canUndo: false })
          return
        }
        if (writeResult.status === 'writeError') {
          clearUndoSnapshot()
          setNotice({ kind: 'actionError', action: 'undo', tone: 'danger', canUndo: false })
          return
        }
        clearEditTimer()
        clearNoticeTimer()
        editDirty = false
        undoSnapshot = null
        imageRemoveUndo = null
        mergedSinceUndo = []
        patchState({
          editingId: null,
          editSaveState: 'idle',
          editSaveErrorReason: null,
          copyFailedId: null,
          drafts: writeResult.drafts,
          copyStepByDraftId: {},
          canUndo: false,
          notice: null
        })
      })
    },

    restore(id: string): Promise<void> {
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      clearUndoAndNotice()
      return withDraftsLock(async () => {
        if (disposed || state.loadState !== 'ready') return
        const flushed = await flushAndCloseEdit()
        if (disposed || !flushed.closed) return

        const now = getNow()
        const result = restoreDeleted(flushed.drafts, id, now)
        if (!result.restored) return

        const writeResult = await writeDraftsWithBudget(result.drafts)
        if (disposed) return
        if (writeResult.status === 'budgetFull') {
          clearUndoSnapshot()
          setNotice({ kind: 'budgetFullRestore', tone: 'danger', canUndo: false })
          return
        }
        if (writeResult.status === 'writeError') {
          clearUndoSnapshot()
          setNotice({
            kind: 'actionError',
            action: 'restore',
            tone: 'danger',
            canUndo: false
          })
          return
        }

        clearNoticeTimer()
        undoSnapshot = null
        imageRemoveUndo = null
        mergedSinceUndo = []
        patchState({
          drafts: writeResult.drafts,
          canUndo: false,
          notice: null
        })
      })
    },

    setRecentlyDeletedOpen(open: boolean): void {
      if (disposed) return
      patchState({ recentlyDeletedOpen: open })
    },

    mergeInbox(): Promise<void> {
      return scheduleMergeInbox()
    },

    dispose(): void {
      if (disposed) return

      const hasPendingComposer = composerTimer !== null
      const hasPendingEdit = editTimer !== null
      clearComposerTimer()
      clearEditTimer()
      clearNoticeTimer()
      clearComposerNoticeTimer()
      clearViewerNoticeTimer()
      clearAllCardNoticeTimers()
      revokeViewerBlob()
      for (const blobUrl of ownedThumbBlobUrls.values()) {
        revokeBlobUrlSafe(blobUrl)
      }
      ownedThumbBlobUrls.clear()
      fullImageCache.clear()

      const isReady = state.loadState === 'ready'
      const pendingComposeText =
        hasPendingComposer && isReady && composerDirty ? state.composerText : null
      const pendingComposeImages =
        hasPendingComposer && isReady && composerDirty ? state.composerImages : []
      const pendingDrafts = hasPendingEdit && isReady && editDirty ? state.drafts : null
      const flushNow = clockNow()

      disposed = true
      cancelAllSleeps()
      composerDirty = false
      editDirty = false
      listeners.clear()

      for (const sub of subscriptions) {
        try {
          sub.dispose()
        } catch {
          // Ignore disposal errors
        }
      }
      subscriptions.length = 0

      if (pendingComposeText !== null) {
        void Promise.resolve(
          storage.set(
            STORAGE_KEY_COMPOSE,
            toJsonValue(createCompose(pendingComposeText, flushNow, pendingComposeImages))
          )
        ).catch(() => {})
      }
      if (pendingDrafts !== null) {
        const fitted = fitDraftsBudget(pendingDrafts)
        if (fitted.ok) {
          void Promise.resolve(
            storage.set(STORAGE_KEY_DRAFTS, toJsonValue(fitted.drafts))
          ).catch(() => {})
        }
      }
    }
  }

  subscriptions.push(
    storage.onDidChange((change) => {
      if (disposed) return
      if (isInboxKey(change.key)) {
        if (!deletingInboxKeys.has(change.key)) {
          void scheduleMergeInbox()
        }
        return
      }
      void refreshKeyFromExternalChange(change.key)
    })
  )

  subscriptions.push(
    plugin.on('ping', () => {
      reportShown()
    })
  )

  reportShown()
  ;(controller as { ready: Promise<void> }).ready = loadAll()

  return controller
}
