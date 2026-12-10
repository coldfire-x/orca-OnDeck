import type { Disposable, JsonValue, PluginBridgeApi, StorageApi } from 'orca/host'
import '../protocol'
import type { DraftActionKey, Messages } from '../i18n'
import {
  COPY_PREVIEW_CHARS,
  MAX_DRAFT_LENGTH,
  MAX_IMAGES_PER_DRAFT,
  STORAGE_KEY_COMPOSE,
  STORAGE_KEY_DRAFTS,
  STORAGE_KEY_UI_LOCALE,
  applyInbox,
  canPark,
  clampText,
  clearCopiedDrafts,
  createCompose,
  createEmptyCompose,
  createEmptyDrafts,
  deleteDraft,
  editDraft,
  finishEditDraft,
  fitDraftsBudget,
  getCopyText,
  isInboxKey,
  markCopied,
  nextUniqueBackupKey,
  parkDraft,
  parseCompose,
  parseDrafts,
  parseInboxOp,
  parseUiLocale,
  restoreDeleted,
  truncatePreview,
  undoDrafts,
  type ComposeData,
  type DraftImage,
  type DraftsData,
  type InboxEntry
} from '../model'

export const AUTO_SAVE_DEBOUNCE_MS = 900
export const COPIED_NOTICE_MS = 4000

export type TimerHandle = unknown

export type LoadState = 'loading' | 'ready' | 'loadError'
export type SaveState = 'idle' | 'saving' | 'saved' | 'error'
export type EditSaveErrorReason = 'storage' | 'budgetFull'

export type NoticeState =
  | { kind: 'copied'; preview: string; draftId?: string; canUndo: false; tone?: 'neutral' }
  | { kind: 'deleted'; preview: string; canUndo: true; tone?: 'neutral' }
  | { kind: 'cleared'; count: number; canUndo: true; tone?: 'neutral' }
  | { kind: 'actionError'; action: DraftActionKey; canUndo: false; tone: 'danger' }
  | { kind: 'parkClearFailed'; canUndo: false; tone: 'danger' }
  | { kind: 'budgetFullPark'; canUndo: false; tone: 'danger' }
  | { kind: 'budgetFullRestore'; canUndo: false; tone: 'danger' }

export interface SaveAsApi {
  saveAs(options: {
    suggestedName?: string
    mimeType?: string
    data: string | ArrayBuffer | ArrayBufferView
  }): Promise<{ status: 'saved' | 'cancelled' }>
}

export interface PanelState {
  readonly locale: string
  readonly loadState: LoadState
  readonly drafts: DraftsData
  readonly composerText: string
  readonly composerImages: readonly DraftImage[]
  readonly composerSaveState: SaveState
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
  files?: SaveAsApi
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
  retryComposerSave(): Promise<void>
  park(): Promise<void>
  startEdit(id: string): Promise<void>
  onEditChange(id: string, value: string): void
  collapseEdit(): Promise<void>
  retryEditSave(): Promise<void>
  copyDraft(id: string): Promise<void>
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

function cloneImageList(images?: readonly DraftImage[]): DraftImage[] {
  if (!images || images.length === 0) return []
  return images.slice(0, MAX_IMAGES_PER_DRAFT).map((img) => ({
    id: img.id,
    mime: img.mime,
    bytes: img.bytes,
    w: img.w,
    h: img.h,
    sha256: img.sha256
  }))
}

export function createPanelController(deps: PanelControllerDeps): PanelController {
  const { storage, plugin } = deps
  const isVisible = deps.isVisible ?? (() => true)
  const clockNow = deps.now ?? (() => Date.now())
  const scheduleTimer = deps.setTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms))
  const cancelTimer =
    deps.clearTimeout ?? ((handle: TimerHandle) => globalThis.clearTimeout(handle as number))

  const listeners = new Set<(state: PanelState) => void>()
  if (deps.onChange) {
    listeners.add(deps.onChange)
  }

  let disposed = false
  let loadGeneration = 0
  let composerTimer: TimerHandle | null = null
  let editTimer: TimerHandle | null = null
  let noticeTimer: TimerHandle | null = null
  let composerDirty = false
  let editDirty = false
  let editSeq = 0
  let lastWrittenComposeJson: string | null = null
  let lastWrittenDraftsJson: string | null = null
  let undoSnapshot: DraftsData | null = null
  let mergedSinceUndo: InboxEntry[] = []
  let mergingInbox = false
  let mergeInboxPending = false
  let inboxDeferredByBudget = false
  const deletingInboxKeys = new Set<string>()
  let draftsLockChain: Promise<void> = Promise.resolve()
  const pendingOps = new Set<Promise<unknown>>()
  const subscriptions: Disposable[] = []

  let state: PanelState = {
    locale: deps.locale,
    loadState: 'loading',
    drafts: createEmptyDrafts(),
    composerText: '',
    composerImages: [],
    composerSaveState: 'idle',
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

  const setNotice = (notice: NoticeState | null, autoDismissMs?: number): void => {
    clearNoticeTimer()
    patchState({ notice })
    if (notice !== null && autoDismissMs !== undefined && autoDismissMs > 0 && !disposed) {
      noticeTimer = scheduleTimer(() => {
        noticeTimer = null
        if (!disposed && state.notice === notice) {
          patchState({ notice: null })
        }
      }, autoDismissMs)
    }
  }

  const clearUndoSnapshot = (): void => {
    mergedSinceUndo = []
    undoSnapshot = null
    if (state.canUndo) {
      patchState({ canUndo: false })
    }
  }

  const setUndoSnapshot = (snapshot: DraftsData): void => {
    mergedSinceUndo = []
    undoSnapshot = snapshot
    patchState({ canUndo: true })
  }

  const clearUndoAndNotice = (): void => {
    clearNoticeTimer()
    mergedSinceUndo = []
    undoSnapshot = null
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

  const reportShown = (): void => {
    if (disposed) return
    trackOp(
      Promise.resolve(plugin.request('shown', { visible: Boolean(isVisible()) })).catch(() => {})
    )
  }

  const syncUiLocale = async (): Promise<void> => {
    if (disposed || state.loadState !== 'ready') return
    const currentLocale = typeof state.locale === 'string' ? state.locale : ''
    if (currentLocale.trim().length === 0) return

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
      await storage.set(STORAGE_KEY_UI_LOCALE, { v: 1, locale: currentLocale })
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
    } catch {
      lastWrittenComposeJson = null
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
    } catch {
      lastWrittenDraftsJson = null
      return false
    }
  }

  type BudgetWriteResult =
    | { status: 'ok'; drafts: DraftsData }
    | { status: 'budgetFull' }
    | { status: 'writeError' }

  /**
   * Enforces the 240,000-byte `DRAFTS_BUDGET_BYTES` cap before EVERY `drafts` write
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
      mergedSinceUndo = []
      inboxDeferredByBudget = false

      patchState({
        loadState: 'ready',
        drafts: finalDrafts,
        composerText: clampedComposerText,
        composerImages,
        composerSaveState: hasComposerContent ? 'saved' : 'idle',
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
        mergedSinceUndo = []
        const clearNotice = state.notice?.canUndo ? null : state.notice
        if (clearNotice === null) clearNoticeTimer()
        patchState({
          drafts: parsed.fallback,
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
      mergedSinceUndo = []
      const nextDrafts = parsed.data
      const patch: StatePatch = {
        drafts: nextDrafts,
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
        drafts: writeResult.drafts
      })
      maybeRetryDeferredInbox()
      return { drafts: writeResult.drafts, closed: true }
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
        mergedSinceUndo = []
        patchState({
          drafts: writeResult.drafts,
          composerText: '',
          composerImages: [],
          composerSaveState: 'idle',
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
      if (disposed || state.loadState !== 'ready') return Promise.resolve()
      clearUndoAndNotice()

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

        let ok = false
        try {
          const response = await plugin.request('copy', { text: getCopyText(target) })
          ok = Boolean(response && response.ok === true)
        } catch {
          ok = false
        }
        if (disposed) return

        if (!ok) {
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

          undoSnapshot = null
          mergedSinceUndo = []
          patchState({
            drafts: writeResult.drafts,
            copyFailedId: null,
            canUndo: false,
            ...(stayedEditingSameCard
              ? { editSaveState: 'saved' as SaveState, editSaveErrorReason: null }
              : {})
          })
          setNotice(
            {
              kind: 'copied',
              preview: truncatePreview(target.text, COPY_PREVIEW_CHARS),
              draftId: target.id,
              canUndo: false
            },
            COPIED_NOTICE_MS
          )
        })
      })()

      return trackOp(run)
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
        undoSnapshot = null
        mergedSinceUndo = []
        patchState({
          drafts: writeResult.drafts,
          copyFailedId: null,
          canUndo: false
        })
        setNotice(
          {
            kind: 'copied',
            preview: truncatePreview(target.text, COPY_PREVIEW_CHARS),
            draftId: target.id,
            canUndo: false
          },
          COPIED_NOTICE_MS
        )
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

        const patch: StatePatch = {
          drafts: writeResult.drafts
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
        setNotice({
          kind: 'deleted',
          preview: truncatePreview(result.removed.text, COPY_PREVIEW_CHARS),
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

        const patch: StatePatch = {
          drafts: writeResult.drafts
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
        mergedSinceUndo = []
        patchState({
          editingId: null,
          editSaveState: 'idle',
          editSaveErrorReason: null,
          copyFailedId: null,
          drafts: writeResult.drafts,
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

      const isReady = state.loadState === 'ready'
      const pendingComposeText =
        hasPendingComposer && isReady && composerDirty ? state.composerText : null
      const pendingComposeImages =
        hasPendingComposer && isReady && composerDirty ? state.composerImages : []
      const pendingDrafts = hasPendingEdit && isReady && editDirty ? state.drafts : null
      const flushNow = clockNow()

      disposed = true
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
