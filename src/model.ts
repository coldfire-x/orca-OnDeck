export const STORAGE_KEY_COMPOSE = 'compose' as const
export const STORAGE_KEY_DRAFTS = 'drafts' as const
export const STORAGE_KEY_UI_LOCALE = 'uiLocale' as const
export const INBOX_KEY_PREFIX = 'inbox.' as const
export const SCHEMA_VERSION = 1 as const
export const UI_LOCALE_VERSION = 2 as const
export const PANEL_HELLO_TIMEOUT_MS = 3000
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
export const MAX_IMAGES_PER_DRAFT = 4
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_IMAGES_TOTAL_BYTES = 300 * 1024 * 1024
export const MAX_THUMB_BYTES = 44 * 1024
export const IMAGE_WRITE_CHUNK_BYTES = 45 * 1024
export const IMAGE_READ_CHUNK_BYTES = 512 * 1024
export const IMAGE_UPLOAD_TIMEOUT_MS = 60_000
export const IMAGE_GC_DEBOUNCE_MS = 5_000
export const IMAGE_GC_GRACE_MS = 10 * 60 * 1000
export const DRAFTS_BUDGET_BYTES = 60_000
export const STATUS_BAR_TOOLTIP_MAX_LENGTH = 256
export const STATUS_BAR_TEXT_MAX_LENGTH = 64
export const STATUS_BAR_TOOLTIP_SEPARATOR = ' · ' as const
export const STATUS_BAR_VALID_ICONS = [
  'activity',
  'bar-chart-3',
  'bell',
  'blocks',
  'book',
  'bot',
  'bug',
  'calendar',
  'cloud',
  'code',
  'database',
  'file-text',
  'flag',
  'folder',
  'gauge',
  'globe',
  'hammer',
  'layers',
  'lightbulb',
  'package',
  'plug',
  'puzzle',
  'rocket',
  'star',
  'terminal',
  'wrench',
  'zap',
  'add',
  'remove',
  'delete',
  'edit',
  'refresh',
  'search',
  'settings',
  'check',
  'close',
  'info',
  'warning',
  'error',
  'open-external',
  'copy',
  'download',
  'upload',
  'play',
  'pause',
  'stop',
  'more',
  'expand',
  'collapse',
  'next',
  'filter',
  'branch',
  'file',
  'agent',
  'link'
] as const
export type StatusBarPanelIcon = (typeof STATUS_BAR_VALID_ICONS)[number]
export const STATUS_BAR_VALID_ICON_SET: ReadonlySet<string> = new Set(STATUS_BAR_VALID_ICONS)

export const STATUS_BAR_VALID_TONES = [
  'neutral',
  'accent',
  'success',
  'warning',
  'danger'
] as const
export type StatusBarTone = (typeof STATUS_BAR_VALID_TONES)[number]
export const STATUS_BAR_VALID_TONE_SET: ReadonlySet<string> = new Set(STATUS_BAR_VALID_TONES)

export type StatusBarTooltipPriority = 1 | 2 | 3 | 4

export interface StatusBarTooltipSegment {
  readonly text: string
  readonly priority: StatusBarTooltipPriority
}

export interface StatusBarUpdateInput<
  Id extends string = string,
  Icon extends StatusBarPanelIcon = StatusBarPanelIcon
> {
  readonly id: Id
  readonly icon: Icon
  readonly text: string
  readonly tone: StatusBarTone
  readonly tooltipSegments: readonly StatusBarTooltipSegment[]
}

export interface FittedStatusBarUpdate<
  Id extends string = string,
  Icon extends StatusBarPanelIcon = StatusBarPanelIcon
> {
  readonly id: Id
  readonly icon: Icon
  readonly text: string
  readonly tone: StatusBarTone
  readonly tooltip: string
}
export const ALLOWED_IMAGE_MIMES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp'
] as const
export const IMAGE_ID_REGEX = /^[0-9a-f]{32}$/
export const SHA256_REGEX = /^[0-9a-f]{64}$/

export type ImageMime = (typeof ALLOWED_IMAGE_MIMES)[number]

export interface DraftImage {
  id: string
  mime: ImageMime
  bytes: number
  w: number
  h: number
  sha256: string
}

export interface ComposeData {
  v: 1
  text: string
  updatedAt: number
  images?: DraftImage[]
}

export interface DraftItem {
  id: string
  text: string
  parkedAt: number
  updatedAt: number
  copiedAt?: number
  images?: DraftImage[]
}

export interface DeletedDraftItem {
  id: string
  text: string
  parkedAt: number
  deletedAt: number
  images?: DraftImage[]
}

export interface DraftsData {
  v: 1
  items: DraftItem[]
  deleted: DeletedDraftItem[]
}

export type UiLocaleCode = 'zh-CN' | 'en'

export interface UiLocaleData {
  v: 2
  locale: UiLocaleCode
}

export function normalizeUiLocale(locale?: string | null): UiLocaleCode {
  if (typeof locale === 'string' && locale.trim().toLowerCase().startsWith('zh')) {
    return 'zh-CN'
  }
  return 'en'
}

export interface InboxParkOp {
  v: 1
  op: 'park'
  id: string
  text: string
  at: number
  images?: DraftImage[]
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

export type ParkImagesDecision =
  | { kind: 'duplicate'; existing: DraftItem }
  | { kind: 'park'; images: DraftImage[] }

export interface ImageAddLimitInput {
  existingCount: number
  incomingCount?: number
  bytes: number
  currentTotalBytes: number
}

export type ImageAddLimitResult =
  | { ok: true }
  | { ok: false; reason: 'too_big'; bytes: number; maxBytes: number }
  | {
      ok: false
      reason: 'too_many'
      existingCount: number
      incomingCount: number
      maxImages: number
      extraCount: number
    }
  | {
      ok: false
      reason: 'full'
      currentTotalBytes: number
      bytes: number
      maxTotalBytes: number
    }

export type FitDraftsBudgetResult =
  | { ok: true; drafts: DraftsData; evictedDeleted: DeletedDraftItem[]; bytes: number }
  | { ok: false; bytes: number }

export interface ReferencedImagesInput {
  drafts?: DraftsData | null
  compose?: ComposeData | null
  inboxOps?: readonly (InboxOp | InboxEntry)[] | null
}

export type CopyStep =
  | { kind: 'text'; step: number; total: number }
  | { kind: 'image'; imageIndex: number; image: DraftImage; step: number; total: number }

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
  evictedDeleted: DeletedDraftItem[]
}

export interface ClearCopiedResult {
  drafts: DraftsData
  clearedCount: number
  snapshot: DraftsData
  evictedDeleted: DeletedDraftItem[]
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

export function isValidImageId(id: unknown): id is string {
  return typeof id === 'string' && IMAGE_ID_REGEX.test(id)
}

export function isValidImageMime(mime: unknown): mime is ImageMime {
  return typeof mime === 'string' && (ALLOWED_IMAGE_MIMES as readonly string[]).includes(mime)
}

export function isValidSha256(sha256: unknown): sha256 is string {
  return typeof sha256 === 'string' && SHA256_REGEX.test(sha256)
}

export function isValidDraftImage(raw: unknown): raw is DraftImage {
  if (!isPlainRecord(raw)) return false
  if (!isValidImageId(raw.id)) return false
  if (!isValidImageMime(raw.mime)) return false
  if (typeof raw.bytes !== 'number' || !Number.isInteger(raw.bytes) || raw.bytes <= 0) return false
  if (!isFiniteNumber(raw.w) || raw.w <= 0) return false
  if (!isFiniteNumber(raw.h) || raw.h <= 0) return false
  if (!isValidSha256(raw.sha256)) return false
  return true
}

function cloneDraftImage(image: DraftImage): DraftImage {
  return {
    id: image.id,
    mime: image.mime,
    bytes: image.bytes,
    w: image.w,
    h: image.h,
    sha256: image.sha256
  }
}

function parseImagesField(
  rawImages: unknown
): { valid: true; images?: DraftImage[] } | { valid: false } {
  if (rawImages === undefined) {
    return { valid: true }
  }
  if (!Array.isArray(rawImages) || rawImages.length > MAX_IMAGES_PER_DRAFT) {
    return { valid: false }
  }
  const parsed: DraftImage[] = []
  for (const entry of rawImages) {
    if (!isValidDraftImage(entry)) {
      return { valid: false }
    }
    parsed.push(cloneDraftImage(entry))
  }
  return parsed.length > 0 ? { valid: true, images: parsed } : { valid: true }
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
  if (item.images !== undefined && item.images.length > 0) {
    cloned.images = item.images.map(cloneDraftImage)
  }
  return cloned
}

function cloneDeletedItem(item: DeletedDraftItem): DeletedDraftItem {
  const cloned: DeletedDraftItem = {
    id: item.id,
    text: item.text,
    parkedAt: item.parkedAt,
    deletedAt: item.deletedAt
  }
  if (item.images !== undefined && item.images.length > 0) {
    cloned.images = item.images.map(cloneDraftImage)
  }
  return cloned
}

export function createEmptyCompose(updatedAt = 0): ComposeData {
  return {
    v: SCHEMA_VERSION,
    text: '',
    updatedAt
  }
}

export function createCompose(
  text: string,
  now: number,
  images?: readonly DraftImage[]
): ComposeData {
  const compose: ComposeData = {
    v: SCHEMA_VERSION,
    text: clampText(text, MAX_DRAFT_LENGTH),
    updatedAt: now
  }
  if (images !== undefined && images.length > 0) {
    compose.images = images.slice(0, MAX_IMAGES_PER_DRAFT).map(cloneDraftImage)
  }
  return compose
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

  const imagesResult = parseImagesField(raw.images)
  if (!imagesResult.valid) return null

  const item: DraftItem = {
    id: raw.id,
    text: raw.text,
    parkedAt: raw.parkedAt,
    updatedAt: raw.updatedAt
  }
  if (raw.copiedAt !== undefined) {
    item.copiedAt = raw.copiedAt
  }
  if (imagesResult.images !== undefined) {
    item.images = imagesResult.images
  }
  return item
}

function parseDeletedDraftItem(raw: unknown): DeletedDraftItem | null {
  if (!isPlainRecord(raw)) return null
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null
  if (typeof raw.text !== 'string') return null
  if (!isFiniteNumber(raw.parkedAt)) return null
  if (!isFiniteNumber(raw.deletedAt)) return null

  const imagesResult = parseImagesField(raw.images)
  if (!imagesResult.valid) return null

  const item: DeletedDraftItem = {
    id: raw.id,
    text: raw.text,
    parkedAt: raw.parkedAt,
    deletedAt: raw.deletedAt
  }
  if (imagesResult.images !== undefined) {
    item.images = imagesResult.images
  }
  return item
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
    const imagesResult = parseImagesField(raw.images)
    if (imagesResult.valid) {
      const data: ComposeData = {
        v: SCHEMA_VERSION,
        text: raw.text,
        updatedAt: raw.updatedAt
      }
      if (imagesResult.images !== undefined) {
        data.images = imagesResult.images
      }
      return {
        status: 'ok',
        data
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
 * Validates raw storage data for `uiLocale` (schema v2).
 * - `undefined`, `null`, or legacy `{ v: 1, ... }` => `{ status: 'empty', data: { v: 2, locale: 'en' } }`
 *   (v0.3.0/v0.3.1 v1 entries are treated as absent without error or backup).
 * - `{ v: 2, locale: 'zh-CN' | 'en' }` => `{ status: 'ok', data }`.
 * - Any other value => `{ status: 'corrupt', raw, fallback }`.
 */
export function parseUiLocale(raw: unknown): ParseResult<UiLocaleData> {
  if (raw === undefined || raw === null) {
    return { status: 'empty', data: { v: UI_LOCALE_VERSION, locale: 'en' } }
  }
  if (isPlainRecord(raw) && raw.v === 1) {
    return { status: 'empty', data: { v: UI_LOCALE_VERSION, locale: 'en' } }
  }
  if (
    isPlainRecord(raw) &&
    raw.v === UI_LOCALE_VERSION &&
    (raw.locale === 'zh-CN' || raw.locale === 'en')
  ) {
    return {
      status: 'ok',
      data: {
        v: UI_LOCALE_VERSION,
        locale: raw.locale
      }
    }
  }
  return {
    status: 'corrupt',
    raw,
    fallback: { v: UI_LOCALE_VERSION, locale: 'en' }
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
    const imagesResult = parseImagesField(raw.images)
    if (!imagesResult.valid) return null
    if (!canPark(raw.text, imagesResult.images)) return null
    const op: InboxParkOp = {
      v: SCHEMA_VERSION,
      op: 'park',
      id: raw.id,
      text: raw.text,
      at: raw.at
    }
    if (imagesResult.images !== undefined) {
      op.images = imagesResult.images
    }
    return op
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

export function canPark(text: string, images?: readonly DraftImage[]): boolean {
  const imageCount = images?.length ?? 0
  if (imageCount > MAX_IMAGES_PER_DRAFT) {
    return false
  }
  return stripTrailingWhitespace(text).length > 0 || imageCount > 0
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
  id?: string,
  images?: readonly DraftImage[]
): ParkDraftResult {
  if (images !== undefined && images.length > MAX_IMAGES_PER_DRAFT) {
    return { parked: false, drafts }
  }
  if (!canPark(rawText, images)) {
    return { parked: false, drafts }
  }

  const text = normalizeParkText(rawText)
  const hasImages = images !== undefined && images.length > 0
  if (text.length === 0 && !hasImages) {
    return { parked: false, drafts }
  }

  const itemId = id !== undefined && id.length > 0 ? id : generateDraftId(drafts, now)
  const item: DraftItem = {
    id: itemId,
    text,
    parkedAt: now,
    updatedAt: now
  }
  if (hasImages) {
    item.images = images.map(cloneDraftImage)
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
    // Preserves parkedAt, position, and images; ALWAYS clears copiedAt.
    const updated: DraftItem = {
      id: item.id,
      text: clamped,
      parkedAt: item.parkedAt,
      updatedAt: now
    }
    if (item.images !== undefined && item.images.length > 0) {
      updated.images = item.images.map(cloneDraftImage)
    }
    return updated
  })

  return {
    v: SCHEMA_VERSION,
    items: nextItems,
    deleted: drafts.deleted.map(cloneDeletedItem)
  }
}

export function editDraftImages(
  drafts: DraftsData,
  id: string,
  images: readonly DraftImage[],
  now: number
): DraftsData {
  if (images.length > MAX_IMAGES_PER_DRAFT) {
    return drafts
  }
  const index = drafts.items.findIndex((item) => item.id === id)
  if (index === -1) {
    return drafts
  }

  const nextItems = drafts.items.map((item, idx) => {
    if (idx !== index) {
      return cloneDraftItem(item)
    }
    // Preserves parkedAt and position; updates images (omitting when empty); ALWAYS clears copiedAt.
    const updated: DraftItem = {
      id: item.id,
      text: item.text,
      parkedAt: item.parkedAt,
      updatedAt: now
    }
    if (images.length > 0) {
      updated.images = images.map(cloneDraftImage)
    }
    return updated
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

  const hasText = stripTrailingWhitespace(target.text).length > 0
  const hasImages = (target.images?.length ?? 0) > 0
  if (!hasText && !hasImages) {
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
    return { drafts: cloneDrafts(drafts), snapshot, evictedDeleted: [] }
  }

  const target = drafts.items[index]
  const deletedEntry: DeletedDraftItem = {
    id: target.id,
    text: target.text,
    parkedAt: target.parkedAt,
    deletedAt: now
  }
  if (target.images !== undefined && target.images.length > 0) {
    deletedEntry.images = target.images.map(cloneDraftImage)
  }

  const nextItems = drafts.items
    .filter((_, idx) => idx !== index)
    .map(cloneDraftItem)
  const allDeleted = [deletedEntry, ...drafts.deleted.map(cloneDeletedItem)]
  const nextDeleted = allDeleted.slice(0, MAX_DELETED_ITEMS)
  const evictedDeleted = allDeleted.slice(MAX_DELETED_ITEMS)

  return {
    drafts: {
      v: SCHEMA_VERSION,
      items: nextItems,
      deleted: nextDeleted
    },
    removed: cloneDraftItem(target),
    snapshot,
    evictedDeleted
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
      snapshot,
      evictedDeleted: []
    }
  }

  const newlyDeleted: DeletedDraftItem[] = copied.map((item) => {
    const entry: DeletedDraftItem = {
      id: item.id,
      text: item.text,
      parkedAt: item.parkedAt,
      deletedAt: now
    }
    if (item.images !== undefined && item.images.length > 0) {
      entry.images = item.images.map(cloneDraftImage)
    }
    return entry
  })

  const allDeleted = [...newlyDeleted, ...drafts.deleted.map(cloneDeletedItem)]
  const nextDeleted = allDeleted.slice(0, MAX_DELETED_ITEMS)
  const evictedDeleted = allDeleted.slice(MAX_DELETED_ITEMS)

  return {
    drafts: {
      v: SCHEMA_VERSION,
      items: remaining,
      deleted: nextDeleted
    },
    clearedCount: copied.length,
    snapshot,
    evictedDeleted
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
  if (target.images !== undefined && target.images.length > 0) {
    restored.images = target.images.map(cloneDraftImage)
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
      if (op.images !== undefined && op.images.length > 0) {
        newItem.images = op.images.map(cloneDraftImage)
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

/**
 * Checks per-image byte limit (10 MB), per-draft image count limit (4),
 * and total image folder byte limit (300 MB).
 */
export function checkImageAddLimits(input: ImageAddLimitInput): ImageAddLimitResult {
  const incomingCount = input.incomingCount ?? 1
  if (input.bytes > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      reason: 'too_big',
      bytes: input.bytes,
      maxBytes: MAX_IMAGE_BYTES
    }
  }
  if (input.existingCount + incomingCount > MAX_IMAGES_PER_DRAFT) {
    return {
      ok: false,
      reason: 'too_many',
      existingCount: input.existingCount,
      incomingCount,
      maxImages: MAX_IMAGES_PER_DRAFT,
      extraCount: input.existingCount + incomingCount - MAX_IMAGES_PER_DRAFT
    }
  }
  if (input.currentTotalBytes + input.bytes > MAX_IMAGES_TOTAL_BYTES) {
    return {
      ok: false,
      reason: 'full',
      currentTotalBytes: input.currentTotalBytes,
      bytes: input.bytes,
      maxTotalBytes: MAX_IMAGES_TOTAL_BYTES
    }
  }
  return { ok: true }
}

export function hasDuplicateImageHash(
  images: readonly DraftImage[] | undefined,
  sha256: string
): boolean {
  if (!images || images.length === 0) return false
  return images.some((img) => img.sha256 === sha256)
}

function sameImageHashMultiset(a: readonly DraftImage[], b: readonly DraftImage[]): boolean {
  if (a.length !== b.length || a.length === 0) return false
  const sortedA = a.map((img) => img.sha256).sort()
  const sortedB = b.map((img) => img.sha256).sort()
  for (let i = 0; i < sortedA.length; i += 1) {
    if (sortedA[i] !== sortedB[i]) return false
  }
  return true
}

/**
 * Evaluates image-only status-bar parking against `view.items` ONLY (never `view.deleted`).
 * Matches an existing image-only item (`item.text === ''`) whose image `sha256` multiset
 * equals the incoming images' `sha256` multiset.
 */
export function decideParkImages(
  view: DraftsData,
  images: readonly DraftImage[]
): ParkImagesDecision {
  if (images.length > 0) {
    const existing = view.items.find(
      (item) =>
        item.text === '' &&
        item.images !== undefined &&
        sameImageHashMultiset(item.images, images)
    )
    if (existing) {
      return { kind: 'duplicate', existing: cloneDraftItem(existing) }
    }
  }
  return { kind: 'park', images: images.map(cloneDraftImage) }
}

const utf8Encoder = new TextEncoder()

/**
 * Measures the serialized UTF-8 byte length of a `DraftsData` payload.
 */
export function measureDraftsBytes(drafts: DraftsData): number {
  return utf8Encoder.encode(JSON.stringify(drafts)).byteLength
}

/**
 * Fits `drafts` within `budgetBytes` (default `DRAFTS_BUDGET_BYTES = 60_000`) by
 * evicting oldest entries from the end of `deleted` without mutating the input.
 * Returns `{ ok: false, bytes }` if `items` alone already exceeds the budget.
 */
export function fitDraftsBudget(
  drafts: DraftsData,
  budgetBytes: number = DRAFTS_BUDGET_BYTES
): FitDraftsBudgetResult {
  const candidate = cloneDrafts(drafts)
  let bytes = measureDraftsBytes(candidate)
  if (bytes <= budgetBytes) {
    return { ok: true, drafts: candidate, evictedDeleted: [], bytes }
  }

  const evictedDeleted: DeletedDraftItem[] = []
  while (bytes > budgetBytes && candidate.deleted.length > 0) {
    const oldest = candidate.deleted.pop()
    if (oldest) {
      evictedDeleted.push(oldest)
    }
    bytes = measureDraftsBytes(candidate)
  }

  if (bytes <= budgetBytes) {
    return { ok: true, drafts: candidate, evictedDeleted, bytes }
  }

  return { ok: false, bytes }
}

/**
 * Collects every valid `image.id` referenced by `drafts.items`, `drafts.deleted`,
 * `compose.images`, and unmerged `inboxOps` (`op === 'park'`).
 */
export function collectReferencedImageIds(input: ReferencedImagesInput): Set<string> {
  const ids = new Set<string>()
  const addImages = (images?: readonly DraftImage[]) => {
    if (!images) return
    for (const img of images) {
      if (isValidImageId(img.id)) {
        ids.add(img.id)
      }
    }
  }

  if (input.drafts) {
    for (const item of input.drafts.items) {
      addImages(item.images)
    }
    for (const item of input.drafts.deleted) {
      addImages(item.images)
    }
  }
  if (input.compose) {
    addImages(input.compose.images)
  }
  if (input.inboxOps) {
    for (const entry of input.inboxOps) {
      const op: InboxOp = typeof entry.op === 'string' ? entry : entry.op
      if (op.op === 'park') {
        addImages(op.images)
      }
    }
  }

  return ids
}

/**
 * Returns deduplicated image IDs from evicted items that are no longer referenced
 * anywhere in remaining `drafts` (`items` or `deleted`).
 */
export function collectOrphanedImageIds(
  removedItems: readonly Pick<DeletedDraftItem, 'images'>[],
  drafts: DraftsData
): string[] {
  const referenced = collectReferencedImageIds({ drafts })
  const orphaned: string[] = []
  const seen = new Set<string>()
  for (const item of removedItems) {
    if (!item.images) continue
    for (const img of item.images) {
      if (isValidImageId(img.id) && !referenced.has(img.id) && !seen.has(img.id)) {
        seen.add(img.id)
        orphaned.push(img.id)
      }
    }
  }
  return orphaned
}

/**
 * Builds the sequential copy plan for a draft: text first (if non-empty),
 * followed by each attached image in order, with 1-based `step` and `total`.
 */
export function getCopySequence(item: Pick<DraftItem, 'text' | 'images'>): CopyStep[] {
  const images = item.images ?? []
  const hasText = item.text.length > 0
  const total = (hasText ? 1 : 0) + images.length
  if (total === 0) return []

  const steps: CopyStep[] = []
  let step = 1
  if (hasText) {
    steps.push({ kind: 'text', step, total })
    step += 1
  }
  for (let i = 0; i < images.length; i += 1) {
    steps.push({
      kind: 'image',
      imageIndex: i,
      image: cloneDraftImage(images[i]),
      step,
      total
    })
    step += 1
  }
  return steps
}

/**
 * Clamps a 0-based sequential copy index into range, resetting to `0` when out of bounds.
 */
export function clampCopyStepIndex(
  item: Pick<DraftItem, 'text' | 'images'>,
  currentIndex: number
): number {
  const seq = getCopySequence(item)
  if (seq.length === 0 || !Number.isInteger(currentIndex) || currentIndex < 0 || currentIndex >= seq.length) {
    return 0
  }
  return currentIndex
}

/**
 * Advances a 0-based sequential copy index, wrapping around to `0` after the last step.
 */
export function nextCopyStepIndex(
  item: Pick<DraftItem, 'text' | 'images'>,
  currentIndex: number
): number {
  const seq = getCopySequence(item)
  if (seq.length === 0 || !Number.isInteger(currentIndex) || currentIndex < 0 || currentIndex >= seq.length) {
    return 0
  }
  return (currentIndex + 1) % seq.length
}

/**
 * Formats a byte size cleanly for UI tooltips and notices.
 */
export function formatImageSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`
  }
  return `${Math.round(bytes)} B`
}

/**
 * Formats a draft preview label with an optional localized image-count suffix.
 * - Text only: truncated text preview
 * - Text + images: `<preview> ［图片 N 张］` / `<preview> [N image(s)]`
 * - Image-only (1): `［图片］` / `[Image]`
 * - Image-only (N > 1): `［图片 N 张］` / `[N images]`
 */
export function getDraftPreviewLabel(
  item: Pick<DraftItem, 'text' | 'images'>,
  locale?: string | null,
  maxGraphemes: number = TOOLTIP_PREVIEW_CHARS
): string {
  const isZh = typeof locale === 'string' && locale.trim().toLowerCase().startsWith('zh')
  const textPreview = truncatePreview(item.text, maxGraphemes)
  const imageCount = item.images?.length ?? 0

  if (imageCount === 0) {
    return textPreview
  }

  if (textPreview.length === 0) {
    if (imageCount === 1) {
      return isZh ? '［图片］' : '[Image]'
    }
    return isZh ? `［图片 ${imageCount} 张］` : `[${imageCount} images]`
  }

  const suffix = isZh
    ? `［图片 ${imageCount} 张］`
    : `[${imageCount} ${imageCount === 1 ? 'image' : 'images'}]`
  return `${textPreview} ${suffix}`
}

/**
 * Truncates `text` to at most `maxLength` UTF-16 code units at a grapheme
 * cluster boundary and appends `'…'` only when truncation occurs.
 */
export function clampTextWithEllipsis(text: string, maxLength: number): string {
  if (maxLength <= 0 || text.length === 0) return ''
  if (text.length <= maxLength) return text
  if (maxLength === 1) return '…'
  return `${clampText(text, maxLength - 1)}…`
}

function normalizeTooltipSegment(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').trim()
}

/**
 * Normalizes and joins non-empty prioritized tooltip segments into a single line
 * separated by `' · '` (no `\n` or `\r`), fitting raw UTF-16 `.length` within
 * `maxLength` (default `STATUS_BAR_TOOLTIP_MAX_LENGTH = 256`).
 *
 * Priority order (1 = highest, 4 = lowest):
 * - 1: title (kept last)
 * - 2: "Last …" result segment
 * - 3: draft preview
 * - 4: short hint (including group-room hint; dropped first)
 *
 * Drops whole segments from lowest priority (4 -> 3 -> 2, last segment first within
 * the same priority) while preserving display order of surviving segments. Only
 * truncates at a grapheme boundary with `'…'` if Priority 1 alone exceeds `maxLength`.
 */
export function fitStatusBarTooltip(
  segments: readonly StatusBarTooltipSegment[],
  maxLength: number = STATUS_BAR_TOOLTIP_MAX_LENGTH
): string {
  if (maxLength <= 0) return ''
  const active: Array<{ text: string; priority: StatusBarTooltipPriority }> = []
  for (const segment of segments) {
    const normalized = normalizeTooltipSegment(segment.text)
    if (normalized.length > 0) {
      active.push({ text: normalized, priority: segment.priority })
    }
  }
  if (active.length === 0) return ''

  let joined = active.map((seg) => seg.text).join(STATUS_BAR_TOOLTIP_SEPARATOR)
  if (joined.length <= maxLength) {
    return joined
  }

  for (const priority of [4, 3, 2] as const) {
    while (joined.length > maxLength) {
      let dropIndex = -1
      for (let i = active.length - 1; i >= 0; i -= 1) {
        if (active[i].priority === priority) {
          dropIndex = i
          break
        }
      }
      if (dropIndex === -1) {
        break
      }
      active.splice(dropIndex, 1)
      joined = active.map((seg) => seg.text).join(STATUS_BAR_TOOLTIP_SEPARATOR)
    }
    if (joined.length <= maxLength) {
      return joined
    }
  }

  return clampTextWithEllipsis(joined, maxLength)
}

/**
 * Builds a single-line, title-only fitted tooltip (first non-empty Priority 1
 * segment, falling back to first non-empty segment) for the self-healing
 * `invalid_params` retry.
 */
export function fitStatusBarTooltipTitleOnly(
  segments: readonly StatusBarTooltipSegment[],
  maxLength: number = STATUS_BAR_TOOLTIP_MAX_LENGTH
): string {
  if (maxLength <= 0) return ''
  let fallbackText = ''
  for (const segment of segments) {
    const normalized = normalizeTooltipSegment(segment.text)
    if (normalized.length === 0) continue
    if (segment.priority === 1) {
      return clampTextWithEllipsis(normalized, maxLength)
    }
    if (fallbackText.length === 0) {
      fallbackText = normalized
    }
  }
  return fallbackText.length > 0 ? clampTextWithEllipsis(fallbackText, maxLength) : ''
}

/**
 * Fits all status bar update fields to Orca's raw UTF-16 length limits
 * (`text <= 64`, `tooltip <= 256`, single-line `' · '` segments without `\n`/`\r`)
 * without splitting grapheme clusters.
 */
export function fitStatusBarUpdate<
  Id extends string = string,
  Icon extends StatusBarPanelIcon = StatusBarPanelIcon
>(input: StatusBarUpdateInput<Id, Icon>): FittedStatusBarUpdate<Id, Icon> {
  return {
    id: input.id,
    icon: input.icon,
    text: clampTextWithEllipsis(input.text.replace(/[\r\n]+/g, ' '), STATUS_BAR_TEXT_MAX_LENGTH),
    tone: input.tone,
    tooltip: fitStatusBarTooltip(input.tooltipSegments, STATUS_BAR_TOOLTIP_MAX_LENGTH)
  }
}

/**
 * Builds the 1x self-healing retry payload keeping `id`, `icon`, `text`, and `tone`
 * identical to `fitStatusBarUpdate()` while reducing `tooltip` to the fitted title segment only.
 */
export function fitStatusBarTitleOnlyUpdate<
  Id extends string = string,
  Icon extends StatusBarPanelIcon = StatusBarPanelIcon
>(input: StatusBarUpdateInput<Id, Icon>): FittedStatusBarUpdate<Id, Icon> {
  return {
    id: input.id,
    icon: input.icon,
    text: clampTextWithEllipsis(input.text.replace(/[\r\n]+/g, ' '), STATUS_BAR_TEXT_MAX_LENGTH),
    tone: input.tone,
    tooltip: fitStatusBarTooltipTitleOnly(input.tooltipSegments, STATUS_BAR_TOOLTIP_MAX_LENGTH)
  }
}
