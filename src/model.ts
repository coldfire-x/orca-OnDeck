export const STORAGE_KEY_COMPOSE = 'compose' as const
export const STORAGE_KEY_DRAFTS = 'drafts' as const
export const STORAGE_KEY_UI_LOCALE = 'uiLocale' as const
export const INBOX_KEY_PREFIX = 'inbox.' as const
export const SCHEMA_VERSION = 1 as const
export const MAX_DRAFT_LENGTH = 5000
export const MAX_CLIPBOARD_BYTES = 1048576
export const MAX_DELETED_ITEMS = 20
export const COPY_PREVIEW_CHARS = 14
export const TOOLTIP_PREVIEW_CHARS = 24
export const PREVIEW_MAX_LINES = 3
export const PREVIEW_MAX_CHARS = 80
export const FIRST_LINE_PREVIEW_CHARS = 40
export const RESULT_MS_OK = 3000
export const RESULT_MS_WARN = 6000
export const OPEN_MISS_MS = 5000
export const PANEL_SHOWN_WAIT_MS = 1500

export interface ComposeData {
  v: 1
  text: string
  updatedAt: number
}

export interface DraftItem {
  id: string
  text: string
  parkedAt: number
  updatedAt: number
  copiedAt?: number
}

export interface DeletedDraftItem {
  id: string
  text: string
  parkedAt: number
  deletedAt: number
}

export interface DraftsData {
  v: 1
  items: DraftItem[]
  deleted: DeletedDraftItem[]
}

export interface UiLocaleData {
  v: 1
  locale: string
}

export interface InboxParkOp {
  v: 1
  op: 'park'
  id: string
  text: string
  at: number
}

export interface InboxCopiedOp {
  v: 1
  op: 'copied'
  id: string
  text: string
  at: number
}

export type InboxOp = InboxParkOp | InboxCopiedOp

export interface InboxEntry {
  key: string
  op: InboxOp
}

export type ParkDecision =
  | { kind: 'no_text' }
  | { kind: 'too_long'; length: number; max: number }
  | { kind: 'duplicate'; existing: DraftItem }
  | { kind: 'park'; text: string }

export type ParseResult<T> =
  | { status: 'empty'; data: T }
  | { status: 'ok'; data: T }
  | { status: 'corrupt'; raw: unknown; fallback: T }

export interface ParkDraftResult {
  parked: boolean
  item?: DraftItem
  drafts: DraftsData
}

export interface FinishEditResult {
  drafts: DraftsData
  removedEmpty: boolean
}

export interface DeleteDraftResult {
  drafts: DraftsData
  removed?: DraftItem
  snapshot: DraftsData
}

export interface ClearCopiedResult {
  drafts: DraftsData
  clearedCount: number
  snapshot: DraftsData
}

export interface RestoreDeletedResult {
  drafts: DraftsData
  restored?: DraftItem
}

export interface CardPreview {
  preview: string
  isTruncated: boolean
}

let cachedSegmenter: Intl.Segmenter | null | undefined

function getGraphemeSegmenter(): Intl.Segmenter | null {
  if (cachedSegmenter !== undefined) {
    return cachedSegmenter
  }
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    cachedSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  } else {
    cachedSegmenter = null
  }
  return cachedSegmenter
}

function splitGraphemes(text: string): string[] {
  if (text.length === 0) return []
  const segmenter = getGraphemeSegmenter()
  if (segmenter) {
    const clusters: string[] = []
    for (const part of segmenter.segment(text)) {
      clusters.push(part.segment)
    }
    return clusters
  }
  return Array.from(text)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function cloneDraftItem(item: DraftItem): DraftItem {
  const cloned: DraftItem = {
    id: item.id,
    text: item.text,
    parkedAt: item.parkedAt,
    updatedAt: item.updatedAt
  }
  if (item.copiedAt !== undefined) {
    cloned.copiedAt = item.copiedAt
  }
  return cloned
}

function cloneDeletedItem(item: DeletedDraftItem): DeletedDraftItem {
  return {
    id: item.id,
    text: item.text,
    parkedAt: item.parkedAt,
    deletedAt: item.deletedAt
  }
}

export function createEmptyCompose(updatedAt = 0): ComposeData {
  return {
    v: SCHEMA_VERSION,
    text: '',
    updatedAt
  }
}

export function createCompose(text: string, now: number): ComposeData {
  return {
    v: SCHEMA_VERSION,
    text: clampText(text, MAX_DRAFT_LENGTH),
    updatedAt: now
  }
}

export function createEmptyDrafts(): DraftsData {
  return {
    v: SCHEMA_VERSION,
    items: [],
    deleted: []
  }
}

export function cloneDrafts(drafts: DraftsData): DraftsData {
  return {
    v: SCHEMA_VERSION,
    items: drafts.items.map(cloneDraftItem),
    deleted: drafts.deleted.map(cloneDeletedItem)
  }
}

function parseDraftItem(raw: unknown): DraftItem | null {
  if (!isPlainRecord(raw)) return null
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null
  if (typeof raw.text !== 'string') return null
  if (!isFiniteNumber(raw.parkedAt)) return null
  if (!isFiniteNumber(raw.updatedAt)) return null
  if (raw.copiedAt !== undefined && !isFiniteNumber(raw.copiedAt)) return null

  const item: DraftItem = {
    id: raw.id,
    text: raw.text,
    parkedAt: raw.parkedAt,
    updatedAt: raw.updatedAt
  }
  if (raw.copiedAt !== undefined) {
    item.copiedAt = raw.copiedAt
  }
  return item
}

function parseDeletedDraftItem(raw: unknown): DeletedDraftItem | null {
  if (!isPlainRecord(raw)) return null
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null
  if (typeof raw.text !== 'string') return null
  if (!isFiniteNumber(raw.parkedAt)) return null
  if (!isFiniteNumber(raw.deletedAt)) return null

  return {
    id: raw.id,
    text: raw.text,
    parkedAt: raw.parkedAt,
    deletedAt: raw.deletedAt
  }
}

/**
 * Validates raw storage data for `compose`.
 * - `undefined` (key missing on fresh install) => `{ status: 'empty', data }` (do NOT backup).
 * - Valid v1 payload => `{ status: 'ok', data }`.
 * - Any other value => `{ status: 'corrupt', raw, fallback }` (MUST backup before overwriting).
 */
export function parseCompose(raw: unknown): ParseResult<ComposeData> {
  if (raw === undefined) {
    return { status: 'empty', data: createEmptyCompose() }
  }
  if (
    isPlainRecord(raw) &&
    raw.v === SCHEMA_VERSION &&
    typeof raw.text === 'string' &&
    isFiniteNumber(raw.updatedAt)
  ) {
    return {
      status: 'ok',
      data: {
        v: SCHEMA_VERSION,
        text: raw.text,
        updatedAt: raw.updatedAt
      }
    }
  }
  return {
    status: 'corrupt',
    raw,
    fallback: createEmptyCompose()
  }
}

/**
 * Validates raw storage data for `drafts`.
 * Per technical spec §4, `drafts` requires `{ v: 1, items: DraftItem[], deleted: DeletedDraftItem[] }`.
 * - `undefined` (key missing on fresh install) => `{ status: 'empty', data }` (do NOT backup).
 * - Missing `deleted` (e.g. `{ v: 1, items: [] }`), unknown `v`, or malformed items => `'corrupt'` so raw value is backed up safely.
 */
export function parseDrafts(raw: unknown): ParseResult<DraftsData> {
  if (raw === undefined) {
    return { status: 'empty', data: createEmptyDrafts() }
  }
  if (
    !isPlainRecord(raw) ||
    raw.v !== SCHEMA_VERSION ||
    !Array.isArray(raw.items) ||
    !Array.isArray(raw.deleted)
  ) {
    return {
      status: 'corrupt',
      raw,
      fallback: createEmptyDrafts()
    }
  }

  const items: DraftItem[] = []
  for (const entry of raw.items) {
    const parsed = parseDraftItem(entry)
    if (!parsed) {
      return {
        status: 'corrupt',
        raw,
        fallback: createEmptyDrafts()
      }
    }
    items.push(parsed)
  }

  const deleted: DeletedDraftItem[] = []
  for (const entry of raw.deleted) {
    const parsed = parseDeletedDraftItem(entry)
    if (!parsed) {
      return {
        status: 'corrupt',
        raw,
        fallback: createEmptyDrafts()
      }
    }
    deleted.push(parsed)
  }

  return {
    status: 'ok',
    data: {
      v: SCHEMA_VERSION,
      items,
      deleted
    }
  }
}

/**
 * Validates raw storage data for `uiLocale`.
 * - `undefined` => `{ status: 'empty', data: { v: 1, locale: '' } }`.
 * - `{ v: 1, locale }` with non-empty string `locale` => `{ status: 'ok', data }`.
 * - Any other value => `{ status: 'corrupt', raw, fallback }`.
 */
export function parseUiLocale(raw: unknown): ParseResult<UiLocaleData> {
  if (raw === undefined) {
    return { status: 'empty', data: { v: SCHEMA_VERSION, locale: '' } }
  }
  if (
    isPlainRecord(raw) &&
    raw.v === SCHEMA_VERSION &&
    typeof raw.locale === 'string' &&
    raw.locale.trim().length > 0
  ) {
    return {
      status: 'ok',
      data: {
        v: SCHEMA_VERSION,
        locale: raw.locale
      }
    }
  }
  return {
    status: 'corrupt',
    raw,
    fallback: { v: SCHEMA_VERSION, locale: '' }
  }
}

export function isInboxKey(key: string): boolean {
  return key.startsWith(INBOX_KEY_PREFIX)
}

export function makeInboxKey(at: number, id: string): string {
  return `${INBOX_KEY_PREFIX}${Math.trunc(at)}-${id}`
}

/**
 * Strictly validates an `inbox.*` operation record without throwing.
 * Returns `null` for any malformed or unsupported value.
 */
export function parseInboxOp(raw: unknown): InboxOp | null {
  if (!isPlainRecord(raw)) return null
  if (raw.v !== SCHEMA_VERSION) return null
  if (raw.op !== 'park' && raw.op !== 'copied') return null
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null
  if (typeof raw.text !== 'string') return null
  if (!isFiniteNumber(raw.at)) return null

  if (raw.op === 'park') {
    if (!canPark(raw.text)) return null
    return {
      v: SCHEMA_VERSION,
      op: 'park',
      id: raw.id,
      text: raw.text,
      at: raw.at
    }
  }

  return {
    v: SCHEMA_VERSION,
    op: 'copied',
    id: raw.id,
    text: raw.text,
    at: raw.at
  }
}

/**
 * Builds a deterministic backup storage key:
 * `<baseKey>.backup.<timestamp>` (or `<baseKey>.backup.<timestamp>.<seq>` when `seq > 0`).
 */
export function makeBackupKey(
  baseKey: typeof STORAGE_KEY_DRAFTS | typeof STORAGE_KEY_COMPOSE,
  now: number,
  seq?: number
): string {
  const ts = Math.trunc(now)
  if (seq !== undefined && seq > 0) {
    return `${baseKey}.backup.${ts}.${Math.trunc(seq)}`
  }
  return `${baseKey}.backup.${ts}`
}

/**
 * Picks the first backup key for `(baseKey, now)` that does not collide with `existingKeys`.
 */
export function nextUniqueBackupKey(
  baseKey: typeof STORAGE_KEY_DRAFTS | typeof STORAGE_KEY_COMPOSE,
  now: number,
  existingKeys: Iterable<string>
): string {
  const existing = existingKeys instanceof Set ? existingKeys : new Set(existingKeys)
  let seq = 0
  while (true) {
    const candidate = makeBackupKey(baseKey, now, seq)
    if (!existing.has(candidate)) {
      return candidate
    }
    seq += 1
  }
}

function stripTrailingWhitespace(text: string): string {
  return text.replace(/\s+$/, '')
}

export function canPark(text: string): boolean {
  return text.trim().length > 0
}

/**
 * Counts draft length in UTF-16 code units (`text.length`), matching HTML
 * Textarea `maxLength` and v0.2 spec §15.
 */
export function countChars(text: string): number {
  return text.length
}

/**
 * Clamps text to at most `max` UTF-16 code units while stepping back to the
 * nearest grapheme cluster boundary so surrogate pairs, ZWJ emoji sequences,
 * and combining marks are never split.
 */
export function clampText(text: string, max: number = MAX_DRAFT_LENGTH): string {
  if (max <= 0 || text.length === 0) return ''
  if (text.length <= max) return text

  const segmenter = getGraphemeSegmenter()
  if (segmenter) {
    let endIndex = 0
    for (const part of segmenter.segment(text)) {
      const nextEnd = part.index + part.segment.length
      if (nextEnd > max) {
        return text.slice(0, endIndex)
      }
      endIndex = nextEnd
    }
    return text
  }

  let endIndex = 0
  for (const cp of text) {
    const nextEnd = endIndex + cp.length
    if (nextEnd > max) {
      return text.slice(0, endIndex)
    }
    endIndex = nextEnd
  }
  return text
}

/**
 * Strips ONLY trailing whitespace, preserving leading whitespace and internal newlines,
 * and clamps to `MAX_DRAFT_LENGTH` UTF-16 code units.
 */
export function normalizeParkText(text: string): string {
  return clampText(stripTrailingWhitespace(text), MAX_DRAFT_LENGTH)
}

function generateDraftId(drafts: DraftsData, now: number): string {
  const existingIds = new Set<string>()
  for (const item of drafts.items) {
    existingIds.add(item.id)
  }
  for (const item of drafts.deleted) {
    existingIds.add(item.id)
  }

  const ts = Math.trunc(now)
  let seq = 1
  while (true) {
    const candidate = `d-${ts}-${seq}`
    if (!existingIds.has(candidate)) {
      return candidate
    }
    seq += 1
  }
}

export function parkDraft(
  drafts: DraftsData,
  rawText: string,
  now: number,
  id?: string
): ParkDraftResult {
  if (!canPark(rawText)) {
    return { parked: false, drafts }
  }

  const text = normalizeParkText(rawText)
  if (text.length === 0) {
    return { parked: false, drafts }
  }

  const itemId = id !== undefined && id.length > 0 ? id : generateDraftId(drafts, now)
  const item: DraftItem = {
    id: itemId,
    text,
    parkedAt: now,
    updatedAt: now
  }

  const nextDrafts: DraftsData = {
    v: SCHEMA_VERSION,
    items: [item, ...drafts.items.map(cloneDraftItem)],
    deleted: drafts.deleted.map(cloneDeletedItem)
  }

  return {
    parked: true,
    item: cloneDraftItem(item),
    drafts: nextDrafts
  }
}

export function editDraft(
  drafts: DraftsData,
  id: string,
  newText: string,
  now: number
): DraftsData {
  const index = drafts.items.findIndex((item) => item.id === id)
  if (index === -1) {
    return drafts
  }

  const clamped = clampText(newText, MAX_DRAFT_LENGTH)
  const nextItems = drafts.items.map((item, idx) => {
    if (idx !== index) {
      return cloneDraftItem(item)
    }
    // Preserves parkedAt & position; ALWAYS clears copiedAt.
    return {
      id: item.id,
      text: clamped,
      parkedAt: item.parkedAt,
      updatedAt: now
    }
  })

  return {
    v: SCHEMA_VERSION,
    items: nextItems,
    deleted: drafts.deleted.map(cloneDeletedItem)
  }
}

export function finishEditDraft(drafts: DraftsData, id: string): FinishEditResult {
  const target = drafts.items.find((item) => item.id === id)
  if (!target) {
    return { drafts, removedEmpty: false }
  }

  if (!canPark(target.text)) {
    return {
      drafts: {
        v: SCHEMA_VERSION,
        items: drafts.items.filter((item) => item.id !== id).map(cloneDraftItem),
        deleted: drafts.deleted.map(cloneDeletedItem)
      },
      removedEmpty: true
    }
  }

  return { drafts, removedEmpty: false }
}

export function markCopied(drafts: DraftsData, id: string, now: number): DraftsData {
  const index = drafts.items.findIndex((item) => item.id === id)
  if (index === -1) {
    return drafts
  }

  const nextItems = drafts.items.map((item, idx) => {
    const copy = cloneDraftItem(item)
    if (idx === index) {
      copy.copiedAt = now
    }
    return copy
  })

  return {
    v: SCHEMA_VERSION,
    items: nextItems,
    deleted: drafts.deleted.map(cloneDeletedItem)
  }
}

export function deleteDraft(
  drafts: DraftsData,
  id: string,
  now: number
): DeleteDraftResult {
  const snapshot = cloneDrafts(drafts)
  const index = drafts.items.findIndex((item) => item.id === id)
  if (index === -1) {
    return { drafts: cloneDrafts(drafts), snapshot }
  }

  const target = drafts.items[index]
  const deletedEntry: DeletedDraftItem = {
    id: target.id,
    text: target.text,
    parkedAt: target.parkedAt,
    deletedAt: now
  }

  const nextItems = drafts.items
    .filter((_, idx) => idx !== index)
    .map(cloneDraftItem)
  const nextDeleted = [deletedEntry, ...drafts.deleted.map(cloneDeletedItem)].slice(
    0,
    MAX_DELETED_ITEMS
  )

  return {
    drafts: {
      v: SCHEMA_VERSION,
      items: nextItems,
      deleted: nextDeleted
    },
    removed: cloneDraftItem(target),
    snapshot
  }
}

export function clearCopiedDrafts(drafts: DraftsData, now: number): ClearCopiedResult {
  const snapshot = cloneDrafts(drafts)
  const copied: DraftItem[] = []
  const remaining: DraftItem[] = []

  for (const item of drafts.items) {
    if (item.copiedAt !== undefined) {
      copied.push(item)
    } else {
      remaining.push(cloneDraftItem(item))
    }
  }

  if (copied.length === 0) {
    return {
      drafts: cloneDrafts(drafts),
      clearedCount: 0,
      snapshot
    }
  }

  const newlyDeleted: DeletedDraftItem[] = copied.map((item) => ({
    id: item.id,
    text: item.text,
    parkedAt: item.parkedAt,
    deletedAt: now
  }))

  const nextDeleted = [...newlyDeleted, ...drafts.deleted.map(cloneDeletedItem)].slice(
    0,
    MAX_DELETED_ITEMS
  )

  return {
    drafts: {
      v: SCHEMA_VERSION,
      items: remaining,
      deleted: nextDeleted
    },
    clearedCount: copied.length,
    snapshot
  }
}

export function restoreDeleted(
  drafts: DraftsData,
  id: string,
  now: number
): RestoreDeletedResult {
  const index = drafts.deleted.findIndex((item) => item.id === id)
  if (index === -1) {
    return { drafts }
  }

  const target = drafts.deleted[index]
  const hasIdCollision = drafts.items.some((item) => item.id === target.id)
  const restoredId = hasIdCollision ? generateDraftId(drafts, now) : target.id

  const restored: DraftItem = {
    id: restoredId,
    text: target.text,
    parkedAt: now,
    updatedAt: now
  }

  const nextDeleted = drafts.deleted
    .filter((_, idx) => idx !== index)
    .map(cloneDeletedItem)

  return {
    drafts: {
      v: SCHEMA_VERSION,
      items: [restored, ...drafts.items.map(cloneDraftItem)],
      deleted: nextDeleted
    },
    restored: cloneDraftItem(restored)
  }
}

export function undoDrafts(snapshot: DraftsData): DraftsData {
  return cloneDrafts(snapshot)
}

export function countParked(drafts: DraftsData): number {
  return drafts.items.length
}

export function countCopied(drafts: DraftsData): number {
  let count = 0
  for (const item of drafts.items) {
    if (item.copiedAt !== undefined) {
      count += 1
    }
  }
  return count
}

export function getLatestDraft(drafts: DraftsData): DraftItem | undefined {
  if (drafts.items.length === 0) return undefined

  let latest = drafts.items[0]
  for (let i = 1; i < drafts.items.length; i += 1) {
    if (drafts.items[i].parkedAt > latest.parkedAt) {
      latest = drafts.items[i]
    }
  }
  return latest
}

/**
 * Picks the latest parked draft by highest `parkedAt` (NOT `updatedAt`).
 * Returns `null` when `view.items` is empty, even if `view.deleted` is non-empty.
 */
export function pickLatest(view: DraftsData): DraftItem | null {
  const latest = getLatestDraft(view)
  return latest ? cloneDraftItem(latest) : null
}

/**
 * Pure, idempotent merge of worker `inbox.*` operations onto `drafts`.
 * Sorts entries by `op.at` ascending, tie-breaking by `key` ascending.
 * - `park`: skips if `id` already exists in `items` or `deleted`; otherwise inserts
 *   into `items` maintaining descending `parkedAt` order.
 * - `copied`: updates `copiedAt = max(existing, op.at)` only when an item in `items`
 *   matches both `id` and exact `text`; otherwise skips silently.
 */
export function applyInbox(drafts: DraftsData, entries: readonly InboxEntry[]): DraftsData {
  const items = drafts.items.map(cloneDraftItem)
  const deleted = drafts.deleted.map(cloneDeletedItem)

  if (entries.length === 0) {
    return { v: SCHEMA_VERSION, items, deleted }
  }

  const knownIds = new Set<string>()
  for (const item of items) {
    knownIds.add(item.id)
  }
  for (const item of deleted) {
    knownIds.add(item.id)
  }

  const sorted = [...entries].sort((a, b) => {
    if (a.op.at !== b.op.at) {
      return a.op.at - b.op.at
    }
    if (a.key < b.key) return -1
    if (a.key > b.key) return 1
    return 0
  })

  for (const entry of sorted) {
    const { op } = entry
    if (op.op === 'park') {
      if (knownIds.has(op.id)) {
        continue
      }
      const newItem: DraftItem = {
        id: op.id,
        text: op.text,
        parkedAt: op.at,
        updatedAt: op.at
      }
      let insertIndex = items.findIndex((existing) => existing.parkedAt <= newItem.parkedAt)
      if (insertIndex === -1) {
        insertIndex = items.length
      }
      items.splice(insertIndex, 0, newItem)
      knownIds.add(op.id)
    } else if (op.op === 'copied') {
      const target = items.find((item) => item.id === op.id && item.text === op.text)
      if (target) {
        target.copiedAt =
          target.copiedAt !== undefined ? Math.max(target.copiedAt, op.at) : op.at
      }
    }
  }

  return {
    v: SCHEMA_VERSION,
    items,
    deleted
  }
}

/**
 * Evaluates clipboard text for status-bar parking against the current merged view.
 * Strips ONLY trailing whitespace (same rule as panel), checks UTF-16 length without
 * truncating, and checks for exact duplicates in `view.items` (ignoring `view.deleted`).
 */
export function decidePark(view: DraftsData, clipboardText: string): ParkDecision {
  const trimmed = stripTrailingWhitespace(clipboardText)
  if (trimmed.length === 0) {
    return { kind: 'no_text' }
  }

  const length = countChars(trimmed)
  if (length > MAX_DRAFT_LENGTH) {
    return { kind: 'too_long', length, max: MAX_DRAFT_LENGTH }
  }

  const existing = view.items.find((item) => item.text === trimmed)
  if (existing) {
    return { kind: 'duplicate', existing: cloneDraftItem(existing) }
  }

  return { kind: 'park', text: trimmed }
}

/**
 * Formats an integer/number with comma thousands separators independent of system locale
 * (e.g. `12000` -> `'12,000'`, `5000` -> `'5,000'`).
 */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n)
  const sign = n < 0 ? '-' : ''
  const [intPart, fracPart] = Math.abs(n).toString().split('.')
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return fracPart !== undefined ? `${sign}${withCommas}.${fracPart}` : `${sign}${withCommas}`
}

export function getCopyText(item: DraftItem): string {
  return item.text
}

/**
 * Collapses newlines and whitespace runs into a single space, trims ends,
 * and slices by grapheme clusters. Appends `'…'` ONLY when truncated.
 */
export function truncatePreview(text: string, maxGraphemes: number): string {
  if (maxGraphemes <= 0) return ''
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length === 0) return ''

  const clusters = splitGraphemes(normalized)
  if (clusters.length <= maxGraphemes) {
    return normalized
  }
  return `${clusters.slice(0, maxGraphemes).join('')}…`
}

/**
 * Builds the non-editing card preview (at most `PREVIEW_MAX_LINES` lines and
 * at most `PREVIEW_MAX_CHARS` graphemes). Sets `isTruncated: true` when the
 * draft has more than 3 lines (split on `\n`) or exceeds 80 graphemes.
 */
export function getCardPreview(text: string): CardPreview {
  const lines = text.split('\n')
  const exceedsLines = lines.length > PREVIEW_MAX_LINES
  const clusters = splitGraphemes(text)
  const exceedsChars = clusters.length > PREVIEW_MAX_CHARS

  if (!exceedsLines && !exceedsChars) {
    return {
      preview: text,
      isTruncated: false
    }
  }

  const candidate = exceedsLines ? lines.slice(0, PREVIEW_MAX_LINES).join('\n') : text
  const clamped = splitGraphemes(candidate)
    .slice(0, PREVIEW_MAX_CHARS)
    .join('')
    .replace(/\s+$/, '')
  return {
    preview: `${clamped}…`,
    isTruncated: true
  }
}

/**
 * Builds a single-line preview for Recently Deleted list items using the first
 * non-empty line (or falling back to full text if all lines are blank).
 */
export function getFirstLinePreview(
  text: string,
  maxGraphemes: number = FIRST_LINE_PREVIEW_CHARS
): string {
  const lines = text.split('\n')
  const firstNonEmpty = lines.find((line) => line.trim().length > 0)
  return truncatePreview(firstNonEmpty ?? text, maxGraphemes)
}
