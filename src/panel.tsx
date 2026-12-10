import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Collapsible,
  IconButton,
  List,
  ListItem,
  Row,
  Separator,
  Skeleton,
  Stack,
  Text,
  Textarea,
  atom,
  env,
  plugin,
  read,
  set,
  storage
} from 'orca'
import type { JsonValue, PanelContext } from 'orca'
import './protocol'
import { formatRelativeTime, getMessages } from './i18n'
import type { DraftActionKey, Messages } from './i18n'
import {
  COPY_PREVIEW_CHARS,
  MAX_DRAFT_LENGTH,
  STORAGE_KEY_COMPOSE,
  STORAGE_KEY_DRAFTS,
  STORAGE_KEY_UI_LOCALE,
  applyInbox,
  canPark,
  clampText,
  clearCopiedDrafts,
  countCopied,
  countParked,
  createCompose,
  createEmptyCompose,
  createEmptyDrafts,
  deleteDraft,
  editDraft,
  finishEditDraft,
  getCardPreview,
  getCopyText,
  getFirstLinePreview,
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
  undoDrafts
} from './model'
import type { ComposeData, DraftsData, InboxEntry } from './model'

export const AUTO_SAVE_DEBOUNCE_MS = 900

type LoadState = 'loading' | 'ready' | 'loadError'
type SaveState = 'idle' | 'saving' | 'saved' | 'error'

type NoticeState =
  | { kind: 'copied'; preview: string; canUndo: false; tone?: 'neutral' }
  | { kind: 'deleted'; preview: string; canUndo: true; tone?: 'neutral' }
  | { kind: 'cleared'; count: number; canUndo: true; tone?: 'neutral' }
  | { kind: 'actionError'; action: DraftActionKey; canUndo: false; tone: 'danger' }
  | { kind: 'parkClearFailed'; canUndo: false; tone: 'danger' }

/**
 * Optional check-only seed passed via `persisted.plugin.__checkPreview` in `src/panel.check.ts`
 * so static `orca plugin check` scenarios can render transient interaction states (loading,
 * copy-failed, editing, save-failed, notices, expanded recently-deleted). Never written by the panel.
 */
export interface CheckPreviewSeed {
  forceLoading?: boolean
  editingId?: string
  copyFailedId?: string
  composerSaveError?: boolean
  editSaveError?: boolean
  recentlyDeletedOpen?: boolean
  notice?: NoticeState
  hasUndo?: boolean
  now?: number
}

const loadStateAtom = atom<LoadState>('loading')
const draftsAtom = atom<DraftsData>(createEmptyDrafts())
const composerTextAtom = atom<string>('')
const composerSaveStateAtom = atom<SaveState>('idle')
const editingIdAtom = atom<string | null>(null)
const editSaveStateAtom = atom<SaveState>('idle')
const copyFailedIdAtom = atom<string | null>(null)
const noticeAtom = atom<NoticeState | null>(null)
const undoSnapshotAtom = atom<DraftsData | null>(null)
const recentlyDeletedOpenAtom = atom<boolean>(false)
const nowAtom = atom<number>(Date.now())
// Read-only seed for `orca plugin check` scenarios (`src/panel.check.ts`); never written at runtime.
const checkPreviewAtom = atom<CheckPreviewSeed | null>('__checkPreview', null, {
  persist: 'plugin'
})

interface PanelController {
  retryLoad(): void
  onComposerChange(value: string): void
  retryComposerSave(): void
  park(): void
  startEdit(id: string): void
  onEditChange(id: string, value: string): void
  collapseEdit(): void
  retryEditSave(): void
  copyDraft(id: string): void
  confirmManualCopy(id: string): void
  cancelManualCopy(): void
  deleteItem(id: string): void
  clearCopied(): void
  undo(): void
  restore(id: string): void
  setRecentlyDeletedOpen(open: boolean): void
}

const controllerAtom = atom<PanelController | null>(null)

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

function renderNoticeText(notice: NoticeState, msg: Messages): string {
  switch (notice.kind) {
    case 'copied':
      return msg.copiedNotice(notice.preview)
    case 'deleted':
      return msg.deletedNotice(notice.preview)
    case 'cleared':
      return msg.clearedNotice(notice.count)
    case 'actionError':
      return msg.actionSaveFailed(msg.actionLabels[notice.action])
    case 'parkClearFailed':
      return msg.parkClearComposeFailedNotice
  }
}

function createController(ctx: PanelContext): { controller: PanelController; dispose: () => void } {
  let disposed = false
  let loadGeneration = 0
  let composerTimer: ReturnType<typeof setTimeout> | null = null
  let editTimer: ReturnType<typeof setTimeout> | null = null
  let composerDirty = false
  let editDirty = false
  let editSeq = 0
  let lastWrittenComposeJson: string | null = null
  let lastWrittenDraftsJson: string | null = null
  let fixedNow: number | null = null
  let mergedSinceUndo: InboxEntry[] = []
  let mergingInbox = false
  let mergeInboxPending = false
  const deletingInboxKeys = new Set<string>()
  let draftsLockChain: Promise<void> = Promise.resolve()

  const withDraftsLock = <T,>(fn: () => Promise<T>): Promise<T> => {
    const next = draftsLockChain.then(fn, fn)
    draftsLockChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  const clearUndoSnapshot = (): void => {
    mergedSinceUndo = []
    set(undoSnapshotAtom, null)
  }

  const setUndoSnapshot = (snapshot: DraftsData): void => {
    mergedSinceUndo = []
    set(undoSnapshotAtom, snapshot)
  }

  const clearUndoAndNotice = (): void => {
    clearUndoSnapshot()
    set(noticeAtom, null)
  }

  const reportShown = (): void => {
    if (disposed) return
    void plugin.request('shown', { visible: Boolean(read(ctx.visible)) }).catch(() => {})
  }

  const syncUiLocale = async (): Promise<void> => {
    if (disposed || read(loadStateAtom) !== 'ready') return
    const currentLocale = typeof env.locale === 'string' ? env.locale : ''
    if (currentLocale.trim().length === 0) return

    let rawLocale: JsonValue | null
    try {
      rawLocale = await storage.get(STORAGE_KEY_UI_LOCALE)
    } catch {
      return
    }
    if (disposed || read(loadStateAtom) !== 'ready') return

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

  const getNow = (): number => {
    const ts = fixedNow ?? Date.now()
    if (!disposed) {
      set(nowAtom, ts)
    }
    return ts
  }

  const clearComposerTimer = (): void => {
    if (composerTimer !== null) {
      clearTimeout(composerTimer)
      composerTimer = null
    }
  }

  const clearEditTimer = (): void => {
    if (editTimer !== null) {
      clearTimeout(editTimer)
      editTimer = null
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

  const writeDrafts = async (data: DraftsData): Promise<boolean> => {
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
      // Security & safety invariant: ALWAYS write verbatim backup FIRST.
      await storage.set(backupKey, toJsonValue(raw))
    } catch {
      // Backup write failed: leave original key untouched!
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

  const loadAll = async (seed: CheckPreviewSeed | null): Promise<void> => {
    const gen = ++loadGeneration
    if (seed?.now !== undefined) {
      fixedNow = seed.now
      set(nowAtom, seed.now)
    }

    if (seed?.forceLoading) {
      set(loadStateAtom, 'loading')
      return
    }

    set(loadStateAtom, 'loading')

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
      // Security & safety invariant: on read error, ZERO storage writes.
      if (!disposed && gen === loadGeneration) {
        set(loadStateAtom, 'loadError')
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
        set(loadStateAtom, 'loadError')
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
        set(loadStateAtom, 'loadError')
        return
      }
      finalDrafts = parsedDrafts.fallback
    } else {
      finalDrafts = parsedDrafts.data
    }

    set(draftsAtom, finalDrafts)
    set(composerTextAtom, clampText(finalCompose.text, MAX_DRAFT_LENGTH))
    set(composerSaveStateAtom, finalCompose.text.length > 0 ? 'saved' : 'idle')
    set(editingIdAtom, null)
    set(editSaveStateAtom, 'idle')
    set(copyFailedIdAtom, null)
    set(noticeAtom, null)
    clearUndoSnapshot()
    set(recentlyDeletedOpenAtom, false)
    composerDirty = false
    editDirty = false

    if (seed) {
      if (seed.editingId && finalDrafts.items.some((item) => item.id === seed.editingId)) {
        set(editingIdAtom, seed.editingId)
        set(editSaveStateAtom, seed.editSaveError ? 'error' : 'saved')
      }
      if (seed.copyFailedId && finalDrafts.items.some((item) => item.id === seed.copyFailedId)) {
        set(copyFailedIdAtom, seed.copyFailedId)
      }
      if (seed.composerSaveError) {
        set(composerSaveStateAtom, 'error')
      }
      if (seed.recentlyDeletedOpen) {
        set(recentlyDeletedOpenAtom, true)
      }
      if (seed.notice) {
        set(noticeAtom, seed.notice)
        if (seed.hasUndo) {
          setUndoSnapshot(finalDrafts)
        }
      }
    }

    set(loadStateAtom, 'ready')
    await syncUiLocale()
    if (disposed || gen !== loadGeneration) return
    await scheduleMergeInbox()
  }

  const runSingleInboxMergePass = async (): Promise<void> => {
    if (disposed || read(loadStateAtom) !== 'ready') return

    await withDraftsLock(async () => {
      if (disposed || read(loadStateAtom) !== 'ready') return

      let keys: string[]
      try {
        keys = await storage.keys()
      } catch {
        return
      }
      if (disposed || read(loadStateAtom) !== 'ready') return

      const inboxKeys = keys.filter(isInboxKey)
      if (inboxKeys.length === 0) return

      const validEntries: InboxEntry[] = []
      for (const key of inboxKeys) {
        let raw: JsonValue | null
        try {
          raw = await storage.get(key)
        } catch {
          // Skip unreadable inbox key without deleting or surfacing an error.
          continue
        }
        if (disposed || read(loadStateAtom) !== 'ready') return
        const op = parseInboxOp(raw)
        if (op === null) {
          // Skip malformed inbox key without deleting or surfacing an error.
          continue
        }
        validEntries.push({ key, op })
      }

      if (validEntries.length === 0) return

      const currentDrafts = read(draftsAtom)
      const wasEditDirty = editDirty
      const editSeqAtStart = editSeq
      const merged = applyInbox(currentDrafts, validEntries)

      const currentSerialized = stableJson(toJsonValue(currentDrafts))
      const mergedSerialized = stableJson(toJsonValue(merged))
      const draftsChanged = mergedSerialized !== currentSerialized
      const needsWrite = draftsChanged || wasEditDirty

      if (needsWrite) {
        const saved = await writeDrafts(merged)
        if (disposed) return
        if (!saved) {
          // Write failed: keep inbox keys intact so the next merge retries.
          return
        }

        if (editSeq === editSeqAtStart) {
          set(draftsAtom, merged)
          if (wasEditDirty) {
            clearEditTimer()
            editDirty = false
            if (read(editingIdAtom) !== null) {
              set(editSaveStateAtom, 'saved')
            }
          }
        } else {
          const latestEdited = applyInbox(read(draftsAtom), validEntries)
          set(draftsAtom, latestEdited)
        }
      }

      if (read(undoSnapshotAtom) !== null) {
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

  const scheduleMergeInbox = async (): Promise<void> => {
    if (disposed || read(loadStateAtom) !== 'ready') return
    if (mergingInbox) {
      mergeInboxPending = true
      return
    }
    mergingInbox = true
    try {
      do {
        mergeInboxPending = false
        await runSingleInboxMergePass()
      } while (mergeInboxPending && !disposed && read(loadStateAtom) === 'ready')
    } finally {
      mergingInbox = false
    }
  }

  const refreshKeyFromExternalChange = async (key: string): Promise<void> => {
    if (disposed || read(loadStateAtom) !== 'ready') return
    if (key !== STORAGE_KEY_COMPOSE && key !== STORAGE_KEY_DRAFTS) return

    if (key === STORAGE_KEY_COMPOSE) {
      let keys: string[]
      let rawValue: JsonValue | null
      try {
        ;[keys, rawValue] = await Promise.all([storage.keys(), storage.get(key)])
      } catch {
        return
      }
      if (disposed || read(loadStateAtom) !== 'ready') return

      const existingKeys = new Set(keys)
      const serialized = stableJson(rawValue)
      if (lastWrittenComposeJson !== null && serialized === lastWrittenComposeJson) {
        return
      }
      const input = rawValue === null && !existingKeys.has(STORAGE_KEY_COMPOSE) ? undefined : rawValue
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
        set(composerTextAtom, '')
        set(composerSaveStateAtom, 'idle')
        return
      }
      clearComposerTimer()
      composerDirty = false
      const clamped = clampText(parsed.data.text, MAX_DRAFT_LENGTH)
      set(composerTextAtom, clamped)
      set(composerSaveStateAtom, clamped.length > 0 ? 'saved' : 'idle')
      return
    }

    if (key === STORAGE_KEY_DRAFTS) {
      await withDraftsLock(async () => {
        if (disposed || read(loadStateAtom) !== 'ready') return

        let keys: string[]
        let rawValue: JsonValue | null
        try {
          ;[keys, rawValue] = await Promise.all([storage.keys(), storage.get(key)])
        } catch {
          return
        }
        if (disposed || read(loadStateAtom) !== 'ready') return

        const existingKeys = new Set(keys)
        const serialized = stableJson(rawValue)
        if (lastWrittenDraftsJson !== null && serialized === lastWrittenDraftsJson) {
          return
        }
        const input = rawValue === null && !existingKeys.has(STORAGE_KEY_DRAFTS) ? undefined : rawValue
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
          set(draftsAtom, parsed.fallback)
          set(editingIdAtom, null)
          set(copyFailedIdAtom, null)
          clearUndoSnapshot()
          if (read(noticeAtom)?.canUndo) {
            set(noticeAtom, null)
          }
          return
        }
        clearEditTimer()
        editDirty = false
        const nextDrafts = parsed.data
        set(draftsAtom, nextDrafts)
        clearUndoSnapshot()
        if (read(noticeAtom)?.canUndo) {
          set(noticeAtom, null)
        }
        const currentEditing = read(editingIdAtom)
        if (currentEditing !== null && !nextDrafts.items.some((item) => item.id === currentEditing)) {
          set(editingIdAtom, null)
          set(editSaveStateAtom, 'idle')
        }
        const currentCopyFailed = read(copyFailedIdAtom)
        if (
          currentCopyFailed !== null &&
          !nextDrafts.items.some((item) => item.id === currentCopyFailed)
        ) {
          set(copyFailedIdAtom, null)
        }
      })
    }
  }

  const persistComposer = async (): Promise<void> => {
    if (disposed || read(loadStateAtom) !== 'ready') return
    const text = read(composerTextAtom)
    const now = getNow()
    set(composerSaveStateAtom, 'saving')
    const ok = await writeCompose(createCompose(text, now))
    if (disposed) return
    if (!ok) {
      set(composerSaveStateAtom, 'error')
      return
    }
    // Only mark saved if the text hasn't changed while in flight.
    if (read(composerTextAtom) === text) {
      composerDirty = false
      set(composerSaveStateAtom, text.length > 0 ? 'saved' : 'idle')
      if (read(noticeAtom)?.kind === 'parkClearFailed') {
        set(noticeAtom, null)
      }
    }
  }

  const persistActiveEdit = async (): Promise<void> => {
    if (disposed || read(loadStateAtom) !== 'ready') return
    await withDraftsLock(async () => {
      if (disposed || read(loadStateAtom) !== 'ready') return
      if (!editDirty && read(editSaveStateAtom) !== 'error') return
      const seqAtStart = editSeq
      const currentDrafts = read(draftsAtom)
      set(editSaveStateAtom, 'saving')
      const ok = await writeDrafts(currentDrafts)
      if (disposed) return
      if (!ok) {
        set(editSaveStateAtom, 'error')
        return
      }
      if (editSeq === seqAtStart) {
        editDirty = false
        set(editSaveStateAtom, 'saved')
      }
    })
  }

  /**
   * Flushes any active card edit (collapsing it). If the edited text is empty or whitespace-only,
   * removes the card directly from `items` without adding to `deleted` and without a delete notice.
   */
  const flushAndCloseEdit = async (
    skipPersistIfRemoved = false,
    keepOpenOnError = false
  ): Promise<DraftsData> => {
    clearEditTimer()
    const currentId = read(editingIdAtom)
    const prevDrafts = read(draftsAtom)
    if (currentId === null) {
      return prevDrafts
    }

    const finished = finishEditDraft(prevDrafts, currentId)
    const needsWrite = finished.removedEmpty || editDirty
    const nextDrafts = finished.drafts

    if (needsWrite && !skipPersistIfRemoved) {
      if (keepOpenOnError) {
        set(editSaveStateAtom, 'saving')
        const ok = await writeDrafts(nextDrafts)
        if (disposed) return prevDrafts
        if (!ok) {
          set(editSaveStateAtom, 'error')
          return prevDrafts
        }
      } else {
        set(editingIdAtom, null)
        set(editSaveStateAtom, 'idle')
        editDirty = false
        if (finished.removedEmpty) {
          set(draftsAtom, nextDrafts)
        }
        await writeDrafts(nextDrafts)
        return nextDrafts
      }
    }

    set(editingIdAtom, null)
    set(editSaveStateAtom, 'idle')
    editDirty = false

    if (finished.removedEmpty) {
      set(draftsAtom, nextDrafts)
    }

    return nextDrafts
  }

  const controller: PanelController = {
    retryLoad() {
      void loadAll(null)
    },

    onComposerChange(value: string) {
      if (disposed || read(loadStateAtom) !== 'ready') return
      const clamped = clampText(value, MAX_DRAFT_LENGTH)
      set(composerTextAtom, clamped)
      composerDirty = true
      set(composerSaveStateAtom, 'saving')
      clearComposerTimer()
      composerTimer = setTimeout(() => {
        composerTimer = null
        void persistComposer()
      }, AUTO_SAVE_DEBOUNCE_MS)
    },

    retryComposerSave() {
      clearComposerTimer()
      void persistComposer()
    },

    park() {
      if (disposed || read(loadStateAtom) !== 'ready') return
      const rawText = read(composerTextAtom)
      if (!canPark(rawText)) return

      clearComposerTimer()
      clearUndoAndNotice()
      void withDraftsLock(async () => {
        if (disposed || read(loadStateAtom) !== 'ready') return
        const baseDrafts = await flushAndCloseEdit()
        if (disposed) return
        const now = getNow()
        const result = parkDraft(baseDrafts, rawText, now)
        if (!result.parked) return

        const draftsOk = await writeDrafts(result.drafts)
        if (disposed) return
        if (!draftsOk) {
          clearUndoSnapshot()
          set(noticeAtom, { kind: 'actionError', action: 'park', tone: 'danger', canUndo: false })
          if (composerDirty && composerTimer === null) {
            composerTimer = setTimeout(() => {
              composerTimer = null
              void persistComposer()
            }, AUTO_SAVE_DEBOUNCE_MS)
          }
          return
        }

        set(draftsAtom, result.drafts)
        set(composerTextAtom, '')
        set(composerSaveStateAtom, 'idle')
        composerDirty = false
        set(copyFailedIdAtom, null)
        set(noticeAtom, null)
        clearUndoSnapshot()

        const composeOk = await writeCompose(createEmptyCompose(now))
        if (disposed) return
        if (!composeOk) {
          set(composerSaveStateAtom, 'error')
          set(noticeAtom, { kind: 'parkClearFailed', tone: 'danger', canUndo: false })
        }
      })
    },

    startEdit(id: string) {
      if (disposed || read(loadStateAtom) !== 'ready') return
      if (read(editingIdAtom) === id) return

      clearUndoAndNotice()
      void withDraftsLock(async () => {
        if (disposed || read(loadStateAtom) !== 'ready') return
        const latestDrafts = await flushAndCloseEdit()
        if (disposed) return
        if (!latestDrafts.items.some((item) => item.id === id)) return
        set(copyFailedIdAtom, null)
        set(editingIdAtom, id)
        set(editSaveStateAtom, 'idle')
        editDirty = false
      })
    },

    onEditChange(id: string, value: string) {
      if (disposed || read(loadStateAtom) !== 'ready') return
      if (read(editingIdAtom) !== id) return

      clearUndoAndNotice()
      const clamped = clampText(value, MAX_DRAFT_LENGTH)
      const now = getNow()
      const nextDrafts = editDraft(read(draftsAtom), id, clamped, now)
      set(draftsAtom, nextDrafts)
      editDirty = true
      editSeq += 1
      set(editSaveStateAtom, 'saving')
      clearEditTimer()
      editTimer = setTimeout(() => {
        editTimer = null
        void persistActiveEdit()
      }, AUTO_SAVE_DEBOUNCE_MS)
    },

    collapseEdit() {
      if (disposed || read(loadStateAtom) !== 'ready') return
      if (read(editingIdAtom) !== null) {
        clearUndoAndNotice()
      }
      void withDraftsLock(async () => {
        if (disposed || read(loadStateAtom) !== 'ready') return
        await flushAndCloseEdit(false, true)
      })
    },

    retryEditSave() {
      if (disposed || read(loadStateAtom) !== 'ready') return
      clearEditTimer()
      void persistActiveEdit()
    },

    copyDraft(id: string) {
      if (disposed || read(loadStateAtom) !== 'ready') return
      clearUndoAndNotice()
      void (async () => {
        const target = await withDraftsLock(async () => {
          if (disposed || read(loadStateAtom) !== 'ready') return null
          const latestDrafts = await flushAndCloseEdit()
          if (disposed) return null
          return latestDrafts.items.find((item) => item.id === id) ?? null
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
          set(editingIdAtom, null)
          set(copyFailedIdAtom, target.id)
          return
        }

        await withDraftsLock(async () => {
          if (disposed || read(loadStateAtom) !== 'ready') return
          const now = getNow()
          const current = read(draftsAtom)
          const nextDrafts = markCopied(current, target.id, now)
          const saved = await writeDrafts(nextDrafts)
          if (disposed) return
          if (!saved) {
            clearUndoSnapshot()
            set(noticeAtom, {
              kind: 'actionError',
              action: 'copyMark',
              tone: 'danger',
              canUndo: false
            })
            return
          }
          set(draftsAtom, nextDrafts)
          set(copyFailedIdAtom, null)
          clearUndoSnapshot()
          set(noticeAtom, {
            kind: 'copied',
            preview: truncatePreview(target.text, COPY_PREVIEW_CHARS),
            canUndo: false
          })
        })
      })()
    },

    confirmManualCopy(id: string) {
      if (disposed || read(loadStateAtom) !== 'ready') return
      clearUndoAndNotice()
      void withDraftsLock(async () => {
        if (disposed || read(loadStateAtom) !== 'ready') return
        const current = read(draftsAtom)
        const target = current.items.find((item) => item.id === id)
        if (!target) {
          set(copyFailedIdAtom, null)
          return
        }
        const now = getNow()
        const nextDrafts = markCopied(current, id, now)
        const saved = await writeDrafts(nextDrafts)
        if (disposed) return
        if (!saved) {
          clearUndoSnapshot()
          set(noticeAtom, {
            kind: 'actionError',
            action: 'copyMark',
            tone: 'danger',
            canUndo: false
          })
          return
        }
        set(draftsAtom, nextDrafts)
        set(copyFailedIdAtom, null)
        clearUndoSnapshot()
        set(noticeAtom, {
          kind: 'copied',
          preview: truncatePreview(target.text, COPY_PREVIEW_CHARS),
          canUndo: false
        })
      })
    },

    cancelManualCopy() {
      if (disposed) return
      set(copyFailedIdAtom, null)
    },

    deleteItem(id: string) {
      if (disposed || read(loadStateAtom) !== 'ready') return
      void withDraftsLock(async () => {
        if (disposed || read(loadStateAtom) !== 'ready') return
        const currentEditing = read(editingIdAtom)
        let baseDrafts: DraftsData
        if (currentEditing === id) {
          // Deleting the card currently being edited: avoid separate write so delete is 1 write.
          clearEditTimer()
          baseDrafts = read(draftsAtom)
        } else {
          baseDrafts = await flushAndCloseEdit()
        }
        if (disposed) return

        const now = getNow()
        const result = deleteDraft(baseDrafts, id, now)
        if (!result.removed) return

        const saved = await writeDrafts(result.drafts)
        if (disposed) return
        if (!saved) {
          clearUndoSnapshot()
          set(noticeAtom, { kind: 'actionError', action: 'delete', tone: 'danger', canUndo: false })
          return
        }

        if (currentEditing === id) {
          editDirty = false
          set(editingIdAtom, null)
          set(editSaveStateAtom, 'idle')
        }
        set(draftsAtom, result.drafts)
        if (read(copyFailedIdAtom) === id) {
          set(copyFailedIdAtom, null)
        }
        setUndoSnapshot(result.snapshot)
        set(noticeAtom, {
          kind: 'deleted',
          preview: truncatePreview(result.removed.text, COPY_PREVIEW_CHARS),
          canUndo: true
        })
      })
    },

    clearCopied() {
      if (disposed || read(loadStateAtom) !== 'ready') return
      void withDraftsLock(async () => {
        if (disposed || read(loadStateAtom) !== 'ready') return
        const baseDrafts = await flushAndCloseEdit()
        if (disposed) return

        const now = getNow()
        const result = clearCopiedDrafts(baseDrafts, now)
        if (result.clearedCount === 0) return

        const saved = await writeDrafts(result.drafts)
        if (disposed) return
        if (!saved) {
          clearUndoSnapshot()
          set(noticeAtom, {
            kind: 'actionError',
            action: 'clearCopied',
            tone: 'danger',
            canUndo: false
          })
          return
        }

        set(draftsAtom, result.drafts)
        const currentCopyFailed = read(copyFailedIdAtom)
        if (
          currentCopyFailed !== null &&
          !result.drafts.items.some((item) => item.id === currentCopyFailed)
        ) {
          set(copyFailedIdAtom, null)
        }
        setUndoSnapshot(result.snapshot)
        set(noticeAtom, {
          kind: 'cleared',
          count: result.clearedCount,
          canUndo: true
        })
      })
    },

    undo() {
      if (disposed || read(loadStateAtom) !== 'ready') return
      if (read(undoSnapshotAtom) === null) return

      void withDraftsLock(async () => {
        if (disposed || read(loadStateAtom) !== 'ready') return
        const snapshot = read(undoSnapshotAtom)
        if (snapshot === null) return

        const baseRestored = undoDrafts(snapshot)
        const restored =
          mergedSinceUndo.length > 0 ? applyInbox(baseRestored, mergedSinceUndo) : baseRestored
        const saved = await writeDrafts(restored)
        if (disposed) return
        if (!saved) {
          clearUndoSnapshot()
          set(noticeAtom, { kind: 'actionError', action: 'undo', tone: 'danger', canUndo: false })
          return
        }
        clearEditTimer()
        editDirty = false
        set(editingIdAtom, null)
        set(editSaveStateAtom, 'idle')
        set(copyFailedIdAtom, null)
        set(draftsAtom, restored)
        clearUndoSnapshot()
        set(noticeAtom, null)
      })
    },

    restore(id: string) {
      if (disposed || read(loadStateAtom) !== 'ready') return
      clearUndoAndNotice()
      void withDraftsLock(async () => {
        if (disposed || read(loadStateAtom) !== 'ready') return
        const baseDrafts = await flushAndCloseEdit()
        if (disposed) return

        const now = getNow()
        const result = restoreDeleted(baseDrafts, id, now)
        if (!result.restored) return

        const saved = await writeDrafts(result.drafts)
        if (disposed) return
        if (!saved) {
          clearUndoSnapshot()
          set(noticeAtom, {
            kind: 'actionError',
            action: 'restore',
            tone: 'danger',
            canUndo: false
          })
          return
        }

        set(draftsAtom, result.drafts)
        clearUndoSnapshot()
        set(noticeAtom, null)
      })
    },

    setRecentlyDeletedOpen(open: boolean) {
      if (disposed) return
      set(recentlyDeletedOpenAtom, open)
    }
  }

  const changeSub = storage.onDidChange((change) => {
    if (isInboxKey(change.key)) {
      if (!deletingInboxKeys.has(change.key)) {
        void scheduleMergeInbox()
      }
      return
    }
    void refreshKeyFromExternalChange(change.key)
  })
  ctx.subscriptions.push(changeSub)

  const pingSub = plugin.on('ping', () => {
    reportShown()
  })
  ctx.subscriptions.push(pingSub)

  reportShown()

  const seed = read(checkPreviewAtom)
  void loadAll(seed)

  const dispose = (): void => {
    const hasPendingComposer = composerTimer !== null
    const hasPendingEdit = editTimer !== null
    clearComposerTimer()
    clearEditTimer()

    const isReady = read(loadStateAtom) === 'ready'
    const pendingComposeText =
      hasPendingComposer && isReady && composerDirty ? read(composerTextAtom) : null
    const pendingDrafts = hasPendingEdit && isReady && editDirty ? read(draftsAtom) : null
    const flushNow = fixedNow ?? Date.now()

    disposed = true
    composerDirty = false
    editDirty = false

    if (pendingComposeText !== null) {
      void storage
        .set(STORAGE_KEY_COMPOSE, toJsonValue(createCompose(pendingComposeText, flushNow)))
        .catch(() => {})
    }
    if (pendingDrafts !== null) {
      void storage.set(STORAGE_KEY_DRAFTS, toJsonValue(pendingDrafts)).catch(() => {})
    }
  }

  return { controller, dispose }
}

export function setup(ctx: PanelContext): () => void {
  const { controller, dispose } = createController(ctx)
  set(controllerAtom, controller)
  return dispose
}

const NOOP_CONTROLLER: PanelController = {
  retryLoad() {},
  onComposerChange() {},
  retryComposerSave() {},
  park() {},
  startEdit() {},
  onEditChange() {},
  collapseEdit() {},
  retryEditSave() {},
  copyDraft() {},
  confirmManualCopy() {},
  cancelManualCopy() {},
  deleteItem() {},
  clearCopied() {},
  undo() {},
  restore() {},
  setRecentlyDeletedOpen() {}
}

export default function Panel() {
  // Subscribe to theme changes cleanly so light/dark switches re-render with no side effects.
  void env.theme
  const locale = env.locale
  const msg = getMessages(locale)

  const ctrl = read(controllerAtom) ?? NOOP_CONTROLLER
  const loadState = read(loadStateAtom)
  const drafts = read(draftsAtom)
  const composerText = read(composerTextAtom)
  const composerSaveState = read(composerSaveStateAtom)
  const editingId = read(editingIdAtom)
  const editSaveState = read(editSaveStateAtom)
  const copyFailedId = read(copyFailedIdAtom)
  const notice = read(noticeAtom)
  const undoSnapshot = read(undoSnapshotAtom)
  const recentlyDeletedOpen = read(recentlyDeletedOpenAtom)
  const now = read(nowAtom)

  const composerDisabled = loadState !== 'ready'
  const parkedCount = countParked(drafts)
  const copiedCount = countCopied(drafts)

  let composerStatusText: string
  if (composerSaveState === 'error') {
    composerStatusText = msg.unsaved
  } else if (composerText.length === 0) {
    composerStatusText = msg.composerHintEmpty
  } else if (composerSaveState === 'saving') {
    composerStatusText = msg.saving
  } else {
    composerStatusText = msg.saved
  }

  let editStatusText = ''
  if (editSaveState === 'saving') {
    editStatusText = msg.saving
  } else if (editSaveState === 'saved') {
    editStatusText = msg.saved
  } else if (editSaveState === 'error') {
    editStatusText = msg.unsaved
  }

  return (
    <Stack gap="md">
      <Box key="composer-box" border radius="md" padding="sm" background="card" gap="sm">
        <Textarea
          key="composer"
          label={msg.composerLabel}
          labelHidden
          placeholder={msg.composerPlaceholder}
          rows={3}
          maxLength={MAX_DRAFT_LENGTH}
          value={composerText}
          disabled={composerDisabled}
          invalid={composerSaveState === 'error'}
          onChange={(value) => ctrl.onComposerChange(value)}
        />
        <Row justify="between" align="center" gap="sm">
          <Text
            key="composer-status"
            muted={composerSaveState !== 'error'}
            tone={composerSaveState === 'error' ? 'danger' : 'neutral'}
            size="xs"
          >
            {composerStatusText}
          </Text>
          <Button
            key="park-button"
            variant="solid"
            tone="accent"
            size="sm"
            icon="download"
            disabled={composerDisabled || !canPark(composerText)}
            onPress={() => ctrl.park()}
          >
            {msg.parkButton}
          </Button>
        </Row>
        {composerSaveState === 'error' ? (
          <Callout key="composer-save-error" tone="danger" icon="error">
            <Row justify="between" align="center" gap="sm" wrap>
              <Text size="sm">{msg.saveFailedText}</Text>
              <Button
                key="retry-composer-save"
                size="xs"
                variant="outline"
                onPress={() => ctrl.retryComposerSave()}
              >
                {msg.retrySaveButton}
              </Button>
            </Row>
          </Callout>
        ) : null}
      </Box>

      {loadState === 'loading' ? (
        <Stack key="loading-state" gap="sm">
          <Skeleton key="skeleton-1" shape="block" label={msg.loadingText} />
          <Skeleton key="skeleton-2" shape="text" lines={2} label={msg.loadingText} />
          <Text key="loading-text" muted size="sm">
            {msg.loadingText}
          </Text>
        </Stack>
      ) : null}

      {loadState === 'loadError' ? (
        <Callout key="load-error" tone="danger" icon="error">
          <Stack gap="sm">
            <Text size="sm">{msg.loadFailedText}</Text>
            <Row>
              <Button
                key="retry-load"
                size="sm"
                variant="outline"
                onPress={() => ctrl.retryLoad()}
              >
                {msg.retryButton}
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {loadState === 'ready' ? (
        <Stack gap="md">
          {notice !== null ? (
            <Callout
              key="top-notice"
              tone={notice.tone ?? 'neutral'}
              {...(notice.tone === 'danger' ? { icon: 'error' as const } : {})}
            >
              <Row justify="between" align="center" gap="sm" wrap>
                <Text size="sm">{renderNoticeText(notice, msg)}</Text>
                {notice.canUndo && undoSnapshot !== null ? (
                  <Button
                    key="undo-button"
                    size="xs"
                    variant="outline"
                    onPress={() => ctrl.undo()}
                  >
                    {msg.undoButton}
                  </Button>
                ) : null}
              </Row>
            </Callout>
          ) : null}

          <Row key="parked-header" justify="between" align="center" gap="sm">
            <Row gap="xs" align="center">
              <Text muted size="sm" weight="medium">
                {msg.parkedHeading}
              </Text>
              <Badge key="parked-count">{String(parkedCount)}</Badge>
            </Row>
            {copiedCount >= 1 ? (
              <Button
                key="clear-copied-button"
                variant="ghost"
                size="xs"
                tooltip={msg.clearCopiedTooltip}
                onPress={() => ctrl.clearCopied()}
              >
                {msg.clearCopied(copiedCount)}
              </Button>
            ) : null}
          </Row>

          {drafts.items.length === 0 ? (
            <Box key="empty-state" border radius="md" padding="md" background="muted">
              <Text muted size="sm">
                {msg.emptyState}
              </Text>
            </Box>
          ) : (
            <Stack key="parked-list" gap="sm">
              {drafts.items.map((item) => {
                if (copyFailedId === item.id) {
                  return (
                    <Card key={`draft-card-${item.id}`}>
                      <Stack gap="sm">
                        <Textarea
                          key={`copy-fallback-textarea-${item.id}`}
                          label={msg.draftContentLabel}
                          labelHidden
                          rows={4}
                          maxLength={MAX_DRAFT_LENGTH}
                          value={item.text}
                        />
                        <Callout
                          key={`copy-failed-callout-${item.id}`}
                          tone="warning"
                          icon="warning"
                        >
                          <Stack gap="sm">
                            <Text size="sm">{msg.copyFailedMessage}</Text>
                            <Row gap="sm" wrap>
                              <Button
                                key={`manual-copy-done-${item.id}`}
                                size="sm"
                                variant="solid"
                                onPress={() => ctrl.confirmManualCopy(item.id)}
                              >
                                {msg.manualCopyDone}
                              </Button>
                              <Button
                                key={`cancel-manual-copy-${item.id}`}
                                size="sm"
                                variant="ghost"
                                onPress={() => ctrl.cancelManualCopy()}
                              >
                                {msg.cancelButton}
                              </Button>
                            </Row>
                          </Stack>
                        </Callout>
                      </Stack>
                    </Card>
                  )
                }

                if (editingId === item.id) {
                  return (
                    <Card key={`draft-card-${item.id}`}>
                      <Stack gap="sm">
                        <Textarea
                          key={`edit-textarea-${item.id}`}
                          label={msg.draftContentLabel}
                          labelHidden
                          rows={4}
                          maxLength={MAX_DRAFT_LENGTH}
                          value={item.text}
                          invalid={editSaveState === 'error'}
                          onChange={(value) => ctrl.onEditChange(item.id, value)}
                        />
                        <Row justify="between" align="center" gap="sm" wrap>
                          <Row gap="xs" align="center" wrap>
                            <Text muted size="xs">
                              {formatRelativeTime(item.parkedAt, now, locale)}
                            </Text>
                            {editStatusText ? (
                              <Text
                                key={`edit-status-${item.id}`}
                                muted={editSaveState !== 'error'}
                                tone={editSaveState === 'error' ? 'danger' : 'neutral'}
                                size="xs"
                              >
                                {editStatusText}
                              </Text>
                            ) : null}
                          </Row>
                          <Button
                            key={`collapse-button-${item.id}`}
                            variant="ghost"
                            size="xs"
                            onPress={() => ctrl.collapseEdit()}
                          >
                            {msg.collapseButton}
                          </Button>
                        </Row>
                        {editSaveState === 'error' ? (
                          <Callout
                            key={`edit-save-error-${item.id}`}
                            tone="danger"
                            icon="error"
                          >
                            <Row justify="between" align="center" gap="sm" wrap>
                              <Text size="sm">{msg.saveFailedText}</Text>
                              <Button
                                key={`retry-edit-save-${item.id}`}
                                size="xs"
                                variant="outline"
                                onPress={() => ctrl.retryEditSave()}
                              >
                                {msg.retrySaveButton}
                              </Button>
                            </Row>
                          </Callout>
                        ) : null}
                        <Row justify="between" align="center" gap="sm">
                          <Button
                            key={`copy-button-${item.id}`}
                            variant="outline"
                            size="sm"
                            icon="copy"
                            onPress={() => ctrl.copyDraft(item.id)}
                          >
                            {msg.copyButton}
                          </Button>
                          <IconButton
                            key={`delete-button-${item.id}`}
                            icon="delete"
                            label={msg.deleteLabel}
                            variant="ghost"
                            size="sm"
                            onPress={() => ctrl.deleteItem(item.id)}
                          />
                        </Row>
                      </Stack>
                    </Card>
                  )
                }

                const cardPreview = getCardPreview(item.text)
                return (
                  <Card key={`draft-card-${item.id}`}>
                    <Stack gap="sm">
                      <List label={msg.draftContentLabel}>
                        <ListItem
                          key={`draft-body-${item.id}`}
                          title={cardPreview.preview}
                          onPress={() => ctrl.startEdit(item.id)}
                        />
                      </List>
                      <Row justify="between" align="center" gap="sm" wrap>
                        <Row gap="xs" align="center" wrap>
                          <Text muted size="xs">
                            {formatRelativeTime(item.parkedAt, now, locale)}
                          </Text>
                          {item.copiedAt !== undefined ? (
                            <Badge key={`copied-badge-${item.id}`} tone="success">
                              {msg.copiedBadge(formatRelativeTime(item.copiedAt, now, locale))}
                            </Badge>
                          ) : null}
                        </Row>
                        {cardPreview.isTruncated ? (
                          <Button
                            key={`expand-button-${item.id}`}
                            variant="ghost"
                            size="xs"
                            onPress={() => ctrl.startEdit(item.id)}
                          >
                            {msg.expandButton}
                          </Button>
                        ) : null}
                      </Row>
                      <Row justify="between" align="center" gap="sm">
                        <Button
                          key={`copy-button-${item.id}`}
                          variant="outline"
                          size="sm"
                          icon="copy"
                          onPress={() => ctrl.copyDraft(item.id)}
                        >
                          {msg.copyButton}
                        </Button>
                        <IconButton
                          key={`delete-button-${item.id}`}
                          icon="delete"
                          label={msg.deleteLabel}
                          variant="ghost"
                          size="sm"
                          onPress={() => ctrl.deleteItem(item.id)}
                        />
                      </Row>
                    </Stack>
                  </Card>
                )
              })}
            </Stack>
          )}

          <Separator />

          <Collapsible
            key="recently-deleted"
            title={`${msg.recentlyDeletedTitle} (${drafts.deleted.length})`}
            open={recentlyDeletedOpen}
            onChange={(nextOpen) => ctrl.setRecentlyDeletedOpen(nextOpen)}
          >
            <Stack gap="sm">
              {drafts.deleted.length === 0 ? (
                <Text key="recently-deleted-empty" muted size="sm">
                  {msg.recentlyDeletedEmpty}
                </Text>
              ) : (
                <List key="recently-deleted-list" label={msg.recentlyDeletedTitle}>
                  {drafts.deleted.map((del) => (
                    <ListItem
                      key={`deleted-item-${del.id}`}
                      title={getFirstLinePreview(del.text)}
                      description={msg.deletedAt(formatRelativeTime(del.deletedAt, now, locale))}
                    >
                      <Button
                        key={`restore-button-${del.id}`}
                        size="xs"
                        variant="outline"
                        onPress={() => ctrl.restore(del.id)}
                      >
                        {msg.restoreButton}
                      </Button>
                    </ListItem>
                  ))}
                </List>
              )}
              <Text key="recently-deleted-footer" muted size="xs">
                {msg.recentlyDeletedFooter}
              </Text>
            </Stack>
          </Collapsible>
        </Stack>
      ) : null}
    </Stack>
  )
}
