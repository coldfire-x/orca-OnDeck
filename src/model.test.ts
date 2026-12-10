import { assert, describe, test } from 'orca/testing'
import { getMessages } from './i18n'
import {
  ALLOWED_IMAGE_MIMES,
  COPY_PREVIEW_CHARS,
  DRAFTS_BUDGET_BYTES,
  IMAGE_GC_DEBOUNCE_MS,
  IMAGE_GC_GRACE_MS,
  IMAGE_ID_REGEX,
  IMAGE_READ_CHUNK_BYTES,
  IMAGE_UPLOAD_TIMEOUT_MS,
  IMAGE_WRITE_CHUNK_BYTES,
  INBOX_KEY_PREFIX,
  MAX_CLIPBOARD_BYTES,
  MAX_DELETED_ITEMS,
  MAX_DRAFT_LENGTH,
  MAX_IMAGES_PER_DRAFT,
  MAX_IMAGES_TOTAL_BYTES,
  MAX_IMAGE_BYTES,
  MAX_THUMB_BYTES,
  OPEN_MISS_MS,
  PANEL_HELLO_TIMEOUT_MS,
  PANEL_SHOWN_WAIT_MS,
  PREVIEW_MAX_CHARS,
  PREVIEW_MAX_LINES,
  RESULT_MS_OK,
  RESULT_MS_WARN,
  SCHEMA_VERSION,
  SHA256_REGEX,
  STATUS_BAR_TEXT_MAX_LENGTH,
  STATUS_BAR_TOOLTIP_MAX_LENGTH,
  STATUS_BAR_TOOLTIP_SEPARATOR,
  STATUS_BAR_VALID_ICONS,
  STATUS_BAR_VALID_ICON_SET,
  STATUS_BAR_VALID_TONES,
  STATUS_BAR_VALID_TONE_SET,
  STORAGE_KEY_COMPOSE,
  STORAGE_KEY_DRAFTS,
  STORAGE_KEY_UI_LOCALE,
  TOOLTIP_PREVIEW_CHARS,
  UI_LOCALE_VERSION,
  applyInbox,
  canPark,
  checkImageAddLimits,
  clampCopyStepIndex,
  clampText,
  clampTextWithEllipsis,
  clearCopiedDrafts,
  cloneDrafts,
  collectOrphanedImageIds,
  collectReferencedImageIds,
  countChars,
  countCopied,
  countParked,
  createCompose,
  createEmptyCompose,
  createEmptyDrafts,
  decidePark,
  decideParkImages,
  deleteDraft,
  editDraft,
  editDraftImages,
  finishEditDraft,
  fitDraftsBudget,
  fitStatusBarTitleOnlyUpdate,
  fitStatusBarTooltip,
  fitStatusBarTooltipTitleOnly,
  fitStatusBarUpdate,
  formatImageSize,
  formatNumber,
  getCardPreview,
  getCopySequence,
  getCopyText,
  getDraftPreviewLabel,
  getFirstLinePreview,
  getLatestDraft,
  hasDuplicateImageHash,
  isInboxKey,
  isValidDraftImage,
  isValidImageId,
  makeBackupKey,
  makeInboxKey,
  markCopied,
  measureDraftsBytes,
  nextCopyStepIndex,
  nextUniqueBackupKey,
  normalizeParkText,
  normalizeUiLocale,
  parkDraft,
  parseCompose,
  parseDrafts,
  parseInboxOp,
  parseUiLocale,
  pickLatest,
  restoreDeleted,
  truncatePreview,
  undoDrafts,
  type DraftImage,
  type DraftItem,
  type DraftsData,
  type ImageMime,
  type InboxEntry,
  type InboxOp
} from './model'

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return true
      }
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

describe('On Deck data model (U-01 ~ U-24)', () => {
  test('constants match technical spec', () => {
    assert.equal(STORAGE_KEY_COMPOSE, 'compose')
    assert.equal(STORAGE_KEY_DRAFTS, 'drafts')
    assert.equal(SCHEMA_VERSION, 1)
    assert.equal(MAX_DRAFT_LENGTH, 5000)
    assert.equal(MAX_DELETED_ITEMS, 20)
    assert.equal(COPY_PREVIEW_CHARS, 14)
    assert.equal(TOOLTIP_PREVIEW_CHARS, 24)
    assert.equal(PREVIEW_MAX_LINES, 3)
    assert.equal(PREVIEW_MAX_CHARS, 80)
  })

  test('U-01: park trims trailing whitespace and sets parkedAt/updatedAt without copiedAt', () => {
    const now = 1_700_000_001_000
    const initial = createEmptyDrafts()
    const result = parkDraft(initial, 'abc  \n\t ', now)

    assert.equal(result.parked, true)
    assert.ok(result.item)
    assert.equal(result.item.text, 'abc')
    assert.equal(result.item.parkedAt, now)
    assert.equal(result.item.updatedAt, now)
    assert.equal(result.item.copiedAt, undefined)
    assert.equal('copiedAt' in result.item, false)
    assert.equal(result.drafts.items.length, 1)
    assert.deepEqual(result.drafts.items[0], result.item)
    // Immutability check
    assert.equal(initial.items.length, 0)
  })

  test('U-02: park preserves leading spaces and internal newlines, trimming only trailing whitespace', () => {
    const now = 1_700_000_002_000
    assert.equal(normalizeParkText('  a\n\nb  '), '  a\n\nb')
    const result = parkDraft(createEmptyDrafts(), '  a\n\nb  ', now)

    assert.equal(result.parked, true)
    assert.equal(result.drafts.items[0].text, '  a\n\nb')
  })

  test('U-03: park rejects empty and whitespace-only strings; canPark returns false', () => {
    const initial = createEmptyDrafts()
    const cases = ['', '   ', '\n\t\n', '\r\n  \t ']

    for (const raw of cases) {
      assert.equal(canPark(raw), false)
      const result = parkDraft(initial, raw, 1_700_000_003_000)
      assert.equal(result.parked, false)
      assert.equal(result.item, undefined)
      assert.deepEqual(result.drafts, initial)
    }

    assert.equal(canPark('  a  '), true)
  })

  test('U-04: sequential parks sort newest-first with unique IDs and stable same-ms order', () => {
    let state = createEmptyDrafts()
    const r1 = parkDraft(state, 'first', 1000)
    state = r1.drafts
    const r2 = parkDraft(state, 'second', 2000)
    state = r2.drafts
    const r3 = parkDraft(state, 'third', 3000)
    state = r3.drafts

    assert.deepEqual(
      state.items.map((item) => item.text),
      ['third', 'second', 'first']
    )
    assert.deepEqual(
      state.items.map((item) => item.parkedAt),
      [3000, 2000, 1000]
    )
    assert.equal(new Set(state.items.map((item) => item.id)).size, 3)

    // Same millisecond stability & unique IDs
    let sameMs = createEmptyDrafts()
    const s1 = parkDraft(sameMs, 'same-1', 5000)
    sameMs = s1.drafts
    const s2 = parkDraft(sameMs, 'same-2', 5000)
    sameMs = s2.drafts
    const s3 = parkDraft(sameMs, 'same-3', 5000)
    sameMs = s3.drafts

    assert.deepEqual(
      sameMs.items.map((item) => item.text),
      ['same-3', 'same-2', 'same-1']
    )
    assert.equal(new Set(sameMs.items.map((item) => item.id)).size, 3)
  })

  test('U-05: editing middle draft updates only text and updatedAt, keeping parkedAt and position', () => {
    let state = createEmptyDrafts()
    state = parkDraft(state, 'one', 1000, 'id-1').drafts
    state = parkDraft(state, 'two', 2000, 'id-2').drafts
    state = parkDraft(state, 'three', 3000, 'id-3').drafts

    const edited = editDraft(state, 'id-2', 'two updated', 9000)
    assert.deepEqual(
      edited.items.map((item) => item.id),
      ['id-3', 'id-2', 'id-1']
    )
    assert.equal(edited.items[1].text, 'two updated')
    assert.equal(edited.items[1].parkedAt, 2000)
    assert.equal(edited.items[1].updatedAt, 9000)
    // Original state untouched
    assert.equal(state.items[1].text, 'two')
  })

  test('U-06: editing a copied draft removes copiedAt', () => {
    let state = parkDraft(createEmptyDrafts(), 'draft', 1000, 'id-1').drafts
    state = markCopied(state, 'id-1', 1500)
    assert.equal(state.items[0].copiedAt, 1500)

    const edited = editDraft(state, 'id-1', 'draft modified', 2000)
    assert.equal(edited.items[0].copiedAt, undefined)
    assert.equal('copiedAt' in edited.items[0], false)
    assert.equal(edited.items[0].text, 'draft modified')
    assert.equal(edited.items[0].parkedAt, 1000)
    assert.equal(edited.items[0].updatedAt, 2000)
  })

  test('U-07: finishing edit on empty or whitespace-only text removes item without adding to deleted', () => {
    let state = createEmptyDrafts()
    state = parkDraft(state, 'keep', 1000, 'id-1').drafts
    state = parkDraft(state, 'erase-empty', 2000, 'id-2').drafts
    state = parkDraft(state, 'erase-ws', 3000, 'id-3').drafts

    // Empty text
    const editedEmpty = editDraft(state, 'id-2', '', 4000)
    const finishedEmpty = finishEditDraft(editedEmpty, 'id-2')
    assert.equal(finishedEmpty.removedEmpty, true)
    assert.deepEqual(
      finishedEmpty.drafts.items.map((item) => item.id),
      ['id-3', 'id-1']
    )
    assert.equal(finishedEmpty.drafts.deleted.length, 0)

    // Whitespace-only text
    const editedWs = editDraft(finishedEmpty.drafts, 'id-3', '  \n\t  ', 5000)
    const finishedWs = finishEditDraft(editedWs, 'id-3')
    assert.equal(finishedWs.removedEmpty, true)
    assert.deepEqual(
      finishedWs.drafts.items.map((item) => item.id),
      ['id-1']
    )
    assert.equal(finishedWs.drafts.deleted.length, 0)

    // Non-empty stays intact
    const finishedNonEmpty = finishEditDraft(finishedWs.drafts, 'id-1')
    assert.equal(finishedNonEmpty.removedEmpty, false)
    assert.deepEqual(
      finishedNonEmpty.drafts.items.map((item) => item.id),
      ['id-1']
    )
  })

  test('U-08: markCopied updates copiedAt on repeated copies without changing text, parkedAt, or position', () => {
    let state = createEmptyDrafts()
    state = parkDraft(state, 'first', 1000, 'id-1').drafts
    state = parkDraft(state, 'second', 2000, 'id-2').drafts

    const afterFirstCopy = markCopied(state, 'id-1', 3000)
    assert.equal(afterFirstCopy.items[1].copiedAt, 3000)
    assert.equal(afterFirstCopy.items[1].text, 'first')
    assert.equal(afterFirstCopy.items[1].parkedAt, 1000)
    assert.equal(afterFirstCopy.items[1].updatedAt, 1000)

    const afterSecondCopy = markCopied(afterFirstCopy, 'id-1', 4500)
    assert.equal(afterSecondCopy.items[1].copiedAt, 4500)
    assert.equal(afterSecondCopy.items[1].text, 'first')
    assert.equal(afterSecondCopy.items[1].parkedAt, 1000)
    assert.equal(afterSecondCopy.items[1].updatedAt, 1000)
    assert.deepEqual(
      afterSecondCopy.items.map((item) => item.id),
      ['id-2', 'id-1']
    )
  })

  test('U-09: delete index 1 moves item to deleted[0] atomically; undo restores exact pre-delete state', () => {
    let state = createEmptyDrafts()
    state = parkDraft(state, 'first', 1000, 'id-1').drafts
    state = parkDraft(state, 'second', 2000, 'id-2').drafts
    state = parkDraft(state, 'third', 3000, 'id-3').drafts
    state = markCopied(state, 'id-2', 2500)

    const beforeDelete = cloneDrafts(state)
    const { drafts: afterDelete, removed, snapshot } = deleteDraft(state, 'id-2', 5000)

    assert.equal(removed?.id, 'id-2')
    assert.deepEqual(
      afterDelete.items.map((item) => item.id),
      ['id-3', 'id-1']
    )
    assert.equal(afterDelete.deleted.length, 1)
    assert.deepEqual(afterDelete.deleted[0], {
      id: 'id-2',
      text: 'second',
      parkedAt: 2000,
      deletedAt: 5000
    })

    const afterUndo = undoDrafts(snapshot)
    assert.deepEqual(afterUndo, beforeDelete)
    assert.equal(afterUndo.items[1].id, 'id-2')
    assert.equal(afterUndo.items[1].copiedAt, 2500)
    assert.equal(afterUndo.deleted.length, 0)
  })

  test('U-10: clearCopiedDrafts moves copied indices 0, 2, 4 atomically and undo restores exact order and copiedAt', () => {
    let state = createEmptyDrafts()
    // Insert oldest to newest so final order is [id-0, id-1, id-2, id-3, id-4]
    state = parkDraft(state, 'item 4', 1000, 'id-4').drafts
    state = parkDraft(state, 'item 3', 2000, 'id-3').drafts
    state = parkDraft(state, 'item 2', 3000, 'id-2').drafts
    state = parkDraft(state, 'item 1', 4000, 'id-1').drafts
    state = parkDraft(state, 'item 0', 5000, 'id-0').drafts

    state = markCopied(state, 'id-0', 6000)
    state = markCopied(state, 'id-2', 6100)
    state = markCopied(state, 'id-4', 6200)

    const beforeClear = cloneDrafts(state)
    const { drafts: afterClear, clearedCount, snapshot } = clearCopiedDrafts(state, 7000)

    assert.equal(clearedCount, 3)
    assert.deepEqual(
      afterClear.items.map((item) => item.id),
      ['id-1', 'id-3']
    )
    assert.deepEqual(
      afterClear.deleted.map((item) => item.id),
      ['id-0', 'id-2', 'id-4']
    )
    assert.ok(afterClear.deleted.every((item) => item.deletedAt === 7000))

    const afterUndo = undoDrafts(snapshot)
    assert.deepEqual(afterUndo, beforeClear)
    assert.deepEqual(
      afterUndo.items.map((item) => item.id),
      ['id-0', 'id-1', 'id-2', 'id-3', 'id-4']
    )
    assert.equal(afterUndo.items[0].copiedAt, 6000)
    assert.equal(afterUndo.items[2].copiedAt, 6100)
    assert.equal(afterUndo.items[4].copiedAt, 6200)
    assert.equal(afterUndo.deleted.length, 0)
  })

  test('U-11: undo applies only to latest delete/clear; subsequent action drops snapshot', () => {
    let state = createEmptyDrafts()
    state = parkDraft(state, 'A', 1000, 'id-A').drafts
    state = parkDraft(state, 'B', 2000, 'id-B').drafts

    // Delete A, then delete B -> latest undo snapshot is for B only
    let undoSnapshot: DraftsData | null = null
    const delA = deleteDraft(state, 'id-A', 3000)
    state = delA.drafts
    undoSnapshot = delA.snapshot

    const delB = deleteDraft(state, 'id-B', 4000)
    state = delB.drafts
    undoSnapshot = delB.snapshot

    const afterUndoB = undoDrafts(undoSnapshot)
    assert.deepEqual(
      afterUndoB.items.map((item) => item.id),
      ['id-B']
    )
    assert.deepEqual(
      afterUndoB.deleted.map((item) => item.id),
      ['id-A']
    )

    // Delete A, then park C -> next action clears undo slot; A remains recoverable via restoreDeleted
    let s2 = parkDraft(createEmptyDrafts(), 'A', 1000, 'id-A').drafts
    const delA2 = deleteDraft(s2, 'id-A', 2000)
    s2 = delA2.drafts
    let activeUndo: DraftsData | null = delA2.snapshot
    assert.ok(activeUndo !== null)

    const parkedC = parkDraft(s2, 'C', 3000, 'id-C')
    s2 = parkedC.drafts
    activeUndo = null // next panel action discards undo snapshot
    assert.equal(activeUndo, null)
    assert.deepEqual(
      s2.deleted.map((item) => item.id),
      ['id-A']
    )
  })

  test('U-12: deleting when deleted already has 20 items keeps 20 and evicts oldest', () => {
    let state = createEmptyDrafts()
    for (let i = 1; i <= 21; i += 1) {
      state = parkDraft(state, `draft-${i}`, i * 100, `id-${i}`).drafts
    }

    for (let i = 1; i <= 20; i += 1) {
      state = deleteDraft(state, `id-${i}`, 10_000 + i).drafts
    }
    assert.equal(state.deleted.length, MAX_DELETED_ITEMS)
    assert.equal(state.deleted[0].id, 'id-20')
    assert.equal(state.deleted[19].id, 'id-1')

    // Delete 21st item -> id-1 (oldest) evicted, id-21 at index 0
    const res = deleteDraft(state, 'id-21', 20_000)
    assert.equal(res.drafts.deleted.length, MAX_DELETED_ITEMS)
    assert.equal(res.drafts.deleted[0].id, 'id-21')
    assert.equal(res.drafts.deleted[19].id, 'id-2')
    assert.equal(
      res.drafts.deleted.some((item) => item.id === 'id-1'),
      false
    )
  })

  test('U-13: clearing 25 copied items with 10 existing deleted keeps 20 stably; undo restores all 25 and 10 evicted deleted', () => {
    let state = createEmptyDrafts()

    // Seed 10 deleted items
    for (let i = 1; i <= 10; i += 1) {
      state = parkDraft(state, `old-del-${i}`, i * 10, `old-${i}`).drafts
      state = deleteDraft(state, `old-${i}`, 1000 + i).drafts
    }
    assert.equal(state.deleted.length, 10)

    // Seed 25 copied items + 2 uncopied items
    for (let i = 25; i >= 1; i -= 1) {
      state = parkDraft(state, `copied-${i}`, 2000 + (26 - i), `c-${i}`).drafts
      state = markCopied(state, `c-${i}`, 3000 + i)
    }
    state = parkDraft(state, 'uncopied-top', 5000, 'u-top').drafts

    const beforeClear = cloneDrafts(state)
    const { drafts: afterClear, clearedCount, snapshot } = clearCopiedDrafts(state, 9000)

    assert.equal(clearedCount, 25)
    assert.deepEqual(
      afterClear.items.map((item) => item.id),
      ['u-top']
    )
    assert.equal(afterClear.deleted.length, MAX_DELETED_ITEMS)
    // First 20 copied items in stable order (c-1 .. c-20)
    assert.deepEqual(
      afterClear.deleted.map((item) => item.id),
      Array.from({ length: 20 }, (_, idx) => `c-${idx + 1}`)
    )

    // Undo restores entire pre-clear state including all 25 copied items and 10 old deleted items
    const afterUndo = undoDrafts(snapshot)
    assert.deepEqual(afterUndo, beforeClear)
    assert.equal(countCopied(afterUndo), 25)
    assert.equal(afterUndo.deleted.length, 10)
    assert.equal(afterUndo.deleted[0].id, 'old-10')
    assert.equal(afterUndo.deleted[9].id, 'old-1')
  })

  test('U-14: restoreDeleted puts item at top of items with restore time and no copiedAt', () => {
    let state = createEmptyDrafts()
    state = parkDraft(state, 'older', 1000, 'id-1').drafts
    state = parkDraft(state, 'was-copied', 2000, 'id-2').drafts
    state = markCopied(state, 'id-2', 2500)
    state = deleteDraft(state, 'id-2', 3000).drafts

    const restoreTime = 9999
    const { drafts: afterRestore, restored } = restoreDeleted(state, 'id-2', restoreTime)

    assert.ok(restored)
    assert.equal(restored.id, 'id-2')
    assert.equal(restored.text, 'was-copied')
    assert.equal(restored.parkedAt, restoreTime)
    assert.equal(restored.updatedAt, restoreTime)
    assert.equal(restored.copiedAt, undefined)
    assert.equal('copiedAt' in restored, false)

    assert.deepEqual(
      afterRestore.items.map((item) => item.id),
      ['id-2', 'id-1']
    )
    assert.equal(afterRestore.deleted.length, 0)
  })

  test('U-15: countParked includes copied items and excludes compose and deleted', () => {
    const empty = createEmptyDrafts()
    assert.equal(countParked(empty), 0)
    assert.equal(countCopied(empty), 0)

    let state = empty
    state = parkDraft(state, 'a', 1000, 'id-1').drafts
    state = parkDraft(state, 'b', 2000, 'id-2').drafts
    state = parkDraft(state, 'c', 3000, 'id-3').drafts
    state = parkDraft(state, 'd', 4000, 'id-4').drafts
    state = markCopied(state, 'id-1', 4100)
    state = markCopied(state, 'id-2', 4200)
    state = deleteDraft(state, 'id-4', 4300).drafts

    const compose = createCompose('unparked composer text', 4400)
    assert.equal(compose.text, 'unparked composer text')
    assert.equal(countParked(state), 3)
    assert.equal(countCopied(state), 2)
    assert.equal(state.deleted.length, 1)
  })

  test('U-16: getLatestDraft picks highest parkedAt, not highest updatedAt', () => {
    assert.equal(getLatestDraft(createEmptyDrafts()), undefined)

    let state = createEmptyDrafts()
    state = parkDraft(state, 'old parked, newly edited', 1000, 'id-old').drafts
    state = parkDraft(state, 'new parked, unedited', 5000, 'id-new').drafts
    state = editDraft(state, 'id-old', 'edited much later', 99_000)

    const latest = getLatestDraft(state)
    assert.ok(latest)
    assert.equal(latest.id, 'id-new')
    assert.equal(latest.parkedAt, 5000)

    // Tie-break: earliest index in items
    let tied = createEmptyDrafts()
    tied = parkDraft(tied, 'first-same-ms', 7000, 't-1').drafts
    tied = parkDraft(tied, 'second-same-ms', 7000, 't-2').drafts
    assert.equal(getLatestDraft(tied)?.id, 't-2')
  })

  test('U-17: truncatePreview handles 14/24 chars, CJK, emoji pairs, ZWJ, combining marks, newlines', () => {
    // Newlines collapsed to single space; no ellipsis when within limit
    assert.equal(truncatePreview('hello\nworld\t!', COPY_PREVIEW_CHARS), 'hello world !')
    assert.equal(truncatePreview('一二三四五六七八九十十一十二', COPY_PREVIEW_CHARS), '一二三四五六七八九十十一十二')

    // Chinese > 14 chars
    const zhLong = '这是一段超过十四个字的中文草稿内容用来测试截断效果哈哈哈哈'
    const zh14 = truncatePreview(zhLong, COPY_PREVIEW_CHARS)
    assert.equal(zh14, '这是一段超过十四个字的中文草…')
    assert.equal(hasLoneSurrogate(zh14), false)

    // Chinese > 24 chars
    const zh24 = truncatePreview(zhLong, TOOLTIP_PREVIEW_CHARS)
    assert.equal(zh24, '这是一段超过十四个字的中文草稿内容用来测试截断效…')
    assert.equal(hasLoneSurrogate(zh24), false)

    // Surrogate pair emoji 😀: 14 exact -> no ellipsis; 15 -> 14 + ellipsis, no lone surrogate
    assert.equal(truncatePreview('😀'.repeat(14), COPY_PREVIEW_CHARS), '😀'.repeat(14))
    const emoji15 = truncatePreview('😀'.repeat(15), COPY_PREVIEW_CHARS)
    assert.equal(emoji15, `${'😀'.repeat(14)}…`)
    assert.equal(hasLoneSurrogate(emoji15), false)

    // ZWJ emoji 👩‍💻: never split mid-sequence
    assert.equal(truncatePreview('👩‍💻'.repeat(24), TOOLTIP_PREVIEW_CHARS), '👩‍💻'.repeat(24))
    const zwj25 = truncatePreview('👩‍💻'.repeat(25), TOOLTIP_PREVIEW_CHARS)
    assert.equal(zwj25, `${'👩‍💻'.repeat(24)}…`)
    assert.equal(hasLoneSurrogate(zwj25), false)

    // Combining marks e + U+0301: kept intact as single grapheme
    const combining = 'e\u0301'.repeat(15)
    const comb14 = truncatePreview(combining, COPY_PREVIEW_CHARS)
    assert.equal(comb14, `${'e\u0301'.repeat(14)}…`)
  })

  test('U-18: 5,000 UTF-16 unit limit keeps 5,000 intact and clamps 5,001 at grapheme boundary without splitting surrogate pairs or ZWJ', () => {
    const exact5000 = '中'.repeat(MAX_DRAFT_LENGTH)
    const over5001 = '中'.repeat(MAX_DRAFT_LENGTH + 1)

    assert.equal(countChars(exact5000), MAX_DRAFT_LENGTH)
    assert.equal(clampText(exact5000).length, MAX_DRAFT_LENGTH)
    assert.equal(clampText(over5001).length, MAX_DRAFT_LENGTH)
    assert.equal(createCompose(exact5000, 1000).text, exact5000)
    assert.equal(createCompose(over5001, 1000).text.length, MAX_DRAFT_LENGTH)

    const parked = parkDraft(createEmptyDrafts(), over5001, 1000, 'id-long')
    assert.equal(parked.parked, true)
    assert.equal(parked.drafts.items[0].text.length, MAX_DRAFT_LENGTH)

    const edited = editDraft(parked.drafts, 'id-long', over5001, 2000)
    assert.equal(edited.items[0].text.length, MAX_DRAFT_LENGTH)

    // Surrogate pair at UTF-16 boundary: 4999 'a' + '😀' (2 UTF-16 units) = 5001 > 5000 -> steps back to 4999 'a'
    const emojiOverflow = `${'a'.repeat(MAX_DRAFT_LENGTH - 1)}😀x`
    const clampedEmojiOverflow = clampText(emojiOverflow)
    assert.equal(clampedEmojiOverflow, 'a'.repeat(MAX_DRAFT_LENGTH - 1))
    assert.ok(clampedEmojiOverflow.length <= MAX_DRAFT_LENGTH)
    assert.equal(hasLoneSurrogate(clampedEmojiOverflow), false)

    // Surrogate pair fitting exactly at 5000 UTF-16 units: 4998 'a' + '😀' = 5000 -> kept intact
    const emojiExact = `${'a'.repeat(MAX_DRAFT_LENGTH - 2)}😀x`
    const clampedEmojiExact = clampText(emojiExact)
    assert.equal(clampedEmojiExact, `${'a'.repeat(MAX_DRAFT_LENGTH - 2)}😀`)
    assert.equal(clampedEmojiExact.length, MAX_DRAFT_LENGTH)
    assert.equal(hasLoneSurrogate(clampedEmojiExact), false)

    // ZWJ emoji ('👩‍💻' = 5 UTF-16 units) straddling boundary -> steps back to grapheme boundary
    const zwjOverflow = `${'a'.repeat(MAX_DRAFT_LENGTH - 2)}👩‍💻x`
    const clampedZwjOverflow = clampText(zwjOverflow)
    assert.equal(clampedZwjOverflow, 'a'.repeat(MAX_DRAFT_LENGTH - 2))
    assert.ok(clampedZwjOverflow.length <= MAX_DRAFT_LENGTH)
    assert.equal(hasLoneSurrogate(clampedZwjOverflow), false)

    // ZWJ emoji fitting exactly at 5000 UTF-16 units: 4995 'a' + '👩‍💻' (5) = 5000 -> kept intact
    const zwjExact = `${'a'.repeat(MAX_DRAFT_LENGTH - 5)}👩‍💻x`
    const clampedZwjExact = clampText(zwjExact)
    assert.equal(clampedZwjExact, `${'a'.repeat(MAX_DRAFT_LENGTH - 5)}👩‍💻`)
    assert.equal(clampedZwjExact.length, MAX_DRAFT_LENGTH)
    assert.equal(hasLoneSurrogate(clampedZwjExact), false)
  })

  test('U-19: parseDrafts classifies all invalid shapes as corrupt without throwing', () => {
    const invalidInputs: unknown[] = [
      null,
      'x',
      42,
      true,
      [],
      { v: 2, items: [], deleted: [] },
      { v: 1 },
      { v: 1, items: 'x', deleted: [] },
      { v: 1, items: [], deleted: 'x' },
      { v: 1, items: [{ text: 'no id', parkedAt: 1, updatedAt: 1 }], deleted: [] },
      { v: 1, items: [{ id: '', text: 'empty id', parkedAt: 1, updatedAt: 1 }], deleted: [] },
      { v: 1, items: [{ id: '1', parkedAt: 1, updatedAt: 1 }], deleted: [] },
      { v: 1, items: [{ id: '1', text: 'no parkedAt', updatedAt: 1 }], deleted: [] },
      { v: 1, items: [{ id: '1', text: 'no updatedAt', parkedAt: 1 }], deleted: [] },
      { v: 1, items: [{ id: '1', text: 'bad copiedAt', parkedAt: 1, updatedAt: 1, copiedAt: 'nope' }], deleted: [] },
      { v: 1, items: [{ id: '1', text: 'NaN time', parkedAt: Number.NaN, updatedAt: 1 }], deleted: [] },
      { v: 1, items: [], deleted: [{ id: 'd1', text: 'missing deletedAt', parkedAt: 1 }] },
      { v: 1, items: [null], deleted: [] }
    ]

    for (const raw of invalidInputs) {
      const result = parseDrafts(raw)
      assert.equal(result.status, 'corrupt', `expected corrupt for ${JSON.stringify(raw)}`)
      assert.equal(result.raw, raw)
      assert.deepEqual(result.fallback, createEmptyDrafts())
    }
  })

  test('U-20: parseCompose classifies all invalid shapes as corrupt without throwing', () => {
    const invalidInputs: unknown[] = [
      null,
      'x',
      123,
      false,
      [],
      { v: 2, text: '', updatedAt: 0 },
      { v: 1 },
      { v: 1, text: 123, updatedAt: 0 },
      { v: 1, text: 'ok' },
      { v: 1, text: 'ok', updatedAt: '1000' },
      { v: 1, text: 'ok', updatedAt: Number.NaN },
      { v: 1, text: 'ok', updatedAt: Number.POSITIVE_INFINITY }
    ]

    for (const raw of invalidInputs) {
      const result = parseCompose(raw)
      assert.equal(result.status, 'corrupt', `expected corrupt for ${JSON.stringify(raw)}`)
      assert.equal(result.raw, raw)
      assert.deepEqual(result.fallback, createEmptyCompose())
    }
  })

  test('U-21: parseDrafts & parseCompose handle valid values, missing key (empty, no backup), and missing deleted', () => {
    // Missing key (fresh install) => empty, NOT corrupt
    const emptyDrafts = parseDrafts(undefined)
    assert.equal(emptyDrafts.status, 'empty')
    assert.deepEqual(emptyDrafts.data, createEmptyDrafts())

    const emptyCompose = parseCompose(undefined)
    assert.equal(emptyCompose.status, 'empty')
    assert.deepEqual(emptyCompose.data, createEmptyCompose())

    // Valid compose
    const validComposeRaw = { v: 1, text: 'hello\nworld', updatedAt: 1234 }
    const parsedCompose = parseCompose(validComposeRaw)
    assert.equal(parsedCompose.status, 'ok')
    assert.deepEqual(parsedCompose.data, validComposeRaw)

    // Valid drafts
    const validDraftsRaw: DraftsData = {
      v: 1,
      items: [
        { id: 'id-1', text: 'hello', parkedAt: 1000, updatedAt: 1000, copiedAt: 1500 },
        { id: 'id-2', text: 'world', parkedAt: 900, updatedAt: 950 }
      ],
      deleted: [{ id: 'id-3', text: 'old', parkedAt: 500, deletedAt: 800 }]
    }
    const parsedDrafts = parseDrafts(validDraftsRaw)
    assert.equal(parsedDrafts.status, 'ok')
    assert.deepEqual(parsedDrafts.data, validDraftsRaw)

    // Strict per 31 §4: `{ v: 1, items: [] }` missing required `deleted` array => corrupt (triggers backup)
    const missingDeleted = { v: 1, items: [] }
    const parsedMissingDeleted = parseDrafts(missingDeleted)
    assert.equal(parsedMissingDeleted.status, 'corrupt')
    assert.equal(parsedMissingDeleted.raw, missingDeleted)
    assert.deepEqual(parsedMissingDeleted.fallback, createEmptyDrafts())
  })

  test('U-22: backup keys follow <key>.backup.<ts> and avoid same-millisecond collisions', () => {
    const ts = 1_700_000_000_123
    assert.equal(makeBackupKey(STORAGE_KEY_DRAFTS, ts), `drafts.backup.${ts}`)
    assert.equal(makeBackupKey(STORAGE_KEY_COMPOSE, ts), `compose.backup.${ts}`)
    assert.equal(makeBackupKey(STORAGE_KEY_DRAFTS, ts, 0), `drafts.backup.${ts}`)
    assert.equal(makeBackupKey(STORAGE_KEY_DRAFTS, ts, 1), `drafts.backup.${ts}.1`)
    assert.equal(makeBackupKey(STORAGE_KEY_DRAFTS, ts, 2), `drafts.backup.${ts}.2`)

    // Collision-free helper in the same ms
    const used = new Set<string>()
    const k1 = nextUniqueBackupKey(STORAGE_KEY_DRAFTS, ts, used)
    used.add(k1)
    const k2 = nextUniqueBackupKey(STORAGE_KEY_DRAFTS, ts, used)
    used.add(k2)
    const k3 = nextUniqueBackupKey(STORAGE_KEY_DRAFTS, ts, used)

    assert.equal(k1, `drafts.backup.${ts}`)
    assert.equal(k2, `drafts.backup.${ts}.1`)
    assert.equal(k3, `drafts.backup.${ts}.2`)
    assert.equal(new Set([k1, k2, k3]).size, 3)
  })

  test('U-23: getCopyText returns verbatim text with newlines, tabs, leading spaces, and shell chars', () => {
    const text = '  line1\n\tline2\n$(touch /tmp/x) 😀'
    const item: DraftItem = {
      id: 'id-1',
      text,
      parkedAt: 1000,
      updatedAt: 1000
    }
    assert.equal(getCopyText(item), text)
  })

  test('U-24: getCardPreview truncates when > 3 lines or > 80 graphemes and never renders full 5,000-char text', () => {
    // 3 short lines => not truncated
    const threeLines = 'line 1\nline 2\nline 3'
    const p3 = getCardPreview(threeLines)
    assert.equal(p3.isTruncated, false)
    assert.equal(p3.preview, threeLines)

    // Exactly 80 graphemes on 1 line => not truncated
    const exact80 = 'a'.repeat(PREVIEW_MAX_CHARS)
    const p80 = getCardPreview(exact80)
    assert.equal(p80.isTruncated, false)
    assert.equal(p80.preview, exact80)

    // 4 lines => truncated to <= 3 lines
    const fourLines = 'line 1\nline 2\nline 3\nline 4'
    const p4 = getCardPreview(fourLines)
    assert.equal(p4.isTruncated, true)
    assert.ok(p4.preview.split('\n').length <= PREVIEW_MAX_LINES)
    assert.equal(p4.preview.includes('line 4'), false)
    assert.equal(p4.preview.endsWith('…'), true)

    // 81 graphemes on 1 line => truncated
    const over81 = 'b'.repeat(PREVIEW_MAX_CHARS + 1)
    const p81 = getCardPreview(over81)
    assert.equal(p81.isTruncated, true)
    assert.equal(p81.preview, `${'b'.repeat(PREVIEW_MAX_CHARS)}…`)

    // 30 lines, 5,000 chars => truncated, preview does NOT contain full text
    const huge = Array.from({ length: 30 }, (_, i) => `L${i + 1}-${'中'.repeat(160)}`).join('\n')
    const pHuge = getCardPreview(huge)
    assert.equal(pHuge.isTruncated, true)
    assert.ok(pHuge.preview.length < 200)
    assert.equal(pHuge.preview.includes('L4-'), false)
    assert.equal(hasLoneSurrogate(pHuge.preview), false)

    // Emoji boundary at 80 graphemes => no lone surrogate
    const emojiOver = `${'a'.repeat(PREVIEW_MAX_CHARS - 1)}😀extra`
    const pEmoji = getCardPreview(emojiOver)
    assert.equal(pEmoji.isTruncated, true)
    assert.equal(pEmoji.preview, `${'a'.repeat(PREVIEW_MAX_CHARS - 1)}😀…`)
    assert.equal(hasLoneSurrogate(pEmoji.preview), false)

    // Recently deleted first-line preview
    assert.equal(getFirstLinePreview('\n\n  第一行内容  \n第二行'), '第一行内容')
    assert.equal(getFirstLinePreview('x'.repeat(50), 10), `${'x'.repeat(10)}…`)
  })
})

describe('On Deck v0.2 data model (U2-01 ~ U2-11)', () => {
  test('v0.2 constants, key helpers, parseUiLocale, and parseInboxOp match technical spec', () => {
    assert.equal(STORAGE_KEY_UI_LOCALE, 'uiLocale')
    assert.equal(INBOX_KEY_PREFIX, 'inbox.')
    assert.equal(MAX_CLIPBOARD_BYTES, 1_048_576)
    assert.equal(RESULT_MS_OK, 3000)
    assert.equal(RESULT_MS_WARN, 6000)
    assert.equal(OPEN_MISS_MS, 5000)
    assert.equal(PANEL_SHOWN_WAIT_MS, 1500)
    assert.equal(PANEL_HELLO_TIMEOUT_MS, 3000)
    assert.equal(UI_LOCALE_VERSION, 2)

    assert.equal(isInboxKey('inbox.1000-d1'), true)
    assert.equal(isInboxKey('inbox.'), true)
    assert.equal(isInboxKey('drafts'), false)
    assert.equal(isInboxKey('my.inbox.1'), false)
    assert.equal(makeInboxKey(1700000000123.9, 'p-1'), 'inbox.1700000000123-p-1')

    // normalizeUiLocale
    assert.equal(normalizeUiLocale('zh'), 'zh-CN')
    assert.equal(normalizeUiLocale('zh-CN'), 'zh-CN')
    assert.equal(normalizeUiLocale('ZH-Hant-TW'), 'zh-CN')
    assert.equal(normalizeUiLocale(' zh_CN '), 'zh-CN')
    assert.equal(normalizeUiLocale('en'), 'en')
    assert.equal(normalizeUiLocale('en-US'), 'en')
    assert.equal(normalizeUiLocale('ja-JP'), 'en')
    assert.equal(normalizeUiLocale(''), 'en')
    assert.equal(normalizeUiLocale(undefined), 'en')
    assert.equal(normalizeUiLocale(null), 'en')

    // parseUiLocale (v2 only; v1 treated as absent/empty, never corrupt)
    assert.deepEqual(parseUiLocale(undefined), { status: 'empty', data: { v: 2, locale: 'en' } })
    assert.deepEqual(parseUiLocale(null), { status: 'empty', data: { v: 2, locale: 'en' } })
    assert.deepEqual(parseUiLocale({ v: 1, locale: 'zh-CN' }), {
      status: 'empty',
      data: { v: 2, locale: 'en' }
    })
    assert.deepEqual(parseUiLocale({ v: 1, locale: 'en' }), {
      status: 'empty',
      data: { v: 2, locale: 'en' }
    })
    assert.deepEqual(parseUiLocale({ v: 2, locale: 'zh-CN' }), {
      status: 'ok',
      data: { v: 2, locale: 'zh-CN' }
    })
    assert.deepEqual(parseUiLocale({ v: 2, locale: 'en' }), {
      status: 'ok',
      data: { v: 2, locale: 'en' }
    })
    for (const bad of [
      'x',
      42,
      [],
      { v: 9, locale: 'en' },
      { v: 3, locale: 'en' },
      { v: 2 },
      { v: 2, locale: '' },
      { v: 2, locale: '  ' },
      { v: 2, locale: 'en-US' }
    ]) {
      const res = parseUiLocale(bad)
      assert.equal(res.status, 'corrupt', `expected corrupt uiLocale for ${JSON.stringify(bad)}`)
    }

    // parseInboxOp valid
    assert.deepEqual(
      parseInboxOp({ v: 1, op: 'park', id: 'd-1', text: 'hello', at: 1000, extra: 'ignored' }),
      { v: 1, op: 'park', id: 'd-1', text: 'hello', at: 1000 }
    )
    assert.deepEqual(
      parseInboxOp({ v: 1, op: 'copied', id: 'd-1', text: 'hello', at: 2000 }),
      { v: 1, op: 'copied', id: 'd-1', text: 'hello', at: 2000 }
    )

    // parseInboxOp invalid (never throws)
    const invalidOps: unknown[] = [
      undefined,
      null,
      'park',
      123,
      [],
      { v: 2, op: 'park', id: 'd-1', text: 'hello', at: 1000 },
      { v: 1, op: 'delete', id: 'd-1', text: 'hello', at: 1000 },
      { v: 1, op: 'park', id: '', text: 'hello', at: 1000 },
      { v: 1, op: 'park', id: 'd-1', text: '', at: 1000 },
      { v: 1, op: 'park', id: 'd-1', text: '   \n', at: 1000 },
      { v: 1, op: 'park', id: 'd-1', text: 42, at: 1000 },
      { v: 1, op: 'park', id: 'd-1', text: 'hello', at: Number.NaN },
      { v: 1, op: 'copied', id: 'd-1', text: 'hello', at: Number.POSITIVE_INFINITY },
      { v: 1, op: 'copied', id: 'd-1', text: 'hello' }
    ]
    for (const raw of invalidOps) {
      assert.equal(parseInboxOp(raw), null, `expected null for ${JSON.stringify(raw)}`)
    }
  })

  test('U2-01: decidePark trims trailing whitespace and applyInbox parks idempotently, skipping existing/deleted ids', () => {
    let drafts = createEmptyDrafts()
    drafts = parkDraft(drafts, 'older', 1000, 'd-1').drafts
    drafts = parkDraft(drafts, 'newer', 2000, 'd-2').drafts
    drafts = deleteDraft(
      parkDraft(drafts, 'removed', 1500, 'd-del').drafts,
      'd-del',
      2500
    ).drafts

    const decision = decidePark(drafts, 'abc  \n')
    assert.deepEqual(decision, { kind: 'park', text: 'abc' })

    const at = 3000
    const entry: InboxEntry = {
      key: makeInboxKey(at, 'd-3'),
      op: { v: 1, op: 'park', id: 'd-3', text: decision.kind === 'park' ? decision.text : '', at }
    }

    const beforeSnapshot = cloneDrafts(drafts)
    const once = applyInbox(drafts, [entry])
    // Original drafts is not mutated
    assert.deepEqual(drafts, beforeSnapshot)

    // New item at index 0 with exact same shape as panel parkDraft (no copiedAt)
    assert.equal(once.items.length, 3)
    assert.deepEqual(once.items[0], {
      id: 'd-3',
      text: 'abc',
      parkedAt: at,
      updatedAt: at
    })
    assert.equal('copiedAt' in once.items[0], false)
    assert.deepEqual(
      once.items.map((item) => item.id),
      ['d-3', 'd-2', 'd-1']
    )

    // Idempotent: applying the same entries twice yields deep-equal state
    const twice = applyInbox(once, [entry])
    assert.deepEqual(twice, once)

    // Park with id already in items OR deleted is skipped
    const skipped = applyInbox(once, [
      { key: makeInboxKey(4000, 'd-2'), op: { v: 1, op: 'park', id: 'd-2', text: 'dup-id', at: 4000 } },
      { key: makeInboxKey(4001, 'd-del'), op: { v: 1, op: 'park', id: 'd-del', text: 'deleted-id', at: 4001 } }
    ])
    assert.deepEqual(skipped, once)

    // Middle-timestamp park inserts in parkedAt descending order; same-ms tie-breaks deterministically by key
    const ordered = applyInbox(once, [
      { key: 'inbox.1500-b', op: { v: 1, op: 'park', id: 'mid-b', text: 'mid b', at: 1500 } },
      { key: 'inbox.1500-a', op: { v: 1, op: 'park', id: 'mid-a', text: 'mid a', at: 1500 } }
    ])
    assert.deepEqual(
      ordered.items.map((item) => item.id),
      ['d-3', 'd-2', 'mid-b', 'mid-a', 'd-1']
    )
  })

  test('U2-02: decidePark returns no_text for empty or whitespace-only clipboard without changing drafts', () => {
    const drafts = parkDraft(createEmptyDrafts(), 'existing', 1000, 'd-1').drafts
    const snapshot = cloneDrafts(drafts)

    for (const raw of ['', '   ', '\n\t', ' \r\n\t ']) {
      assert.deepEqual(decidePark(drafts, raw), { kind: 'no_text' })
    }
    assert.deepEqual(drafts, snapshot)
  })

  test('U2-03: decidePark checks UTF-16 length AFTER stripping trailing whitespace without truncating', () => {
    const empty = createEmptyDrafts()
    const exact5000 = 'a'.repeat(MAX_DRAFT_LENGTH)
    const over5001 = 'a'.repeat(MAX_DRAFT_LENGTH + 1)
    const exactWithTrailing = `${exact5000}${' '.repeat(100)}\n\t`

    assert.deepEqual(decidePark(empty, exact5000), { kind: 'park', text: exact5000 })
    assert.deepEqual(decidePark(empty, over5001), {
      kind: 'too_long',
      length: MAX_DRAFT_LENGTH + 1,
      max: MAX_DRAFT_LENGTH
    })
    assert.deepEqual(decidePark(empty, exactWithTrailing), { kind: 'park', text: exact5000 })
  })

  test('U2-04: UTF-16 counting for emoji, grapheme-safe clampText on surrogate/ZWJ/combining, and no read-truncation of v0.1.0 items', () => {
    const empty = createEmptyDrafts()
    const emoji2600 = '😀'.repeat(2600) // 5200 UTF-16 units
    const emoji2500 = '😀'.repeat(2500) // 5000 UTF-16 units

    assert.equal(countChars(emoji2600), 5200)
    assert.equal(countChars(emoji2500), 5000)

    assert.deepEqual(decidePark(empty, emoji2600), {
      kind: 'too_long',
      length: 5200,
      max: MAX_DRAFT_LENGTH
    })
    assert.deepEqual(decidePark(empty, emoji2500), {
      kind: 'park',
      text: emoji2500
    })

    // clampText on 4999 'a' + '😀' + 'x' -> 4999 'a' (no lone surrogate)
    const surr = clampText(`${'a'.repeat(4999)}😀x`)
    assert.equal(surr, 'a'.repeat(4999))
    assert.equal(hasLoneSurrogate(surr), false)

    // clampText mid-ZWJ ('👩‍💻' is 5 UTF-16 units) -> steps back before entire ZWJ sequence
    for (let pad = 4996; pad <= 4999; pad += 1) {
      const res = clampText(`${'a'.repeat(pad)}👩‍💻x`)
      assert.equal(res, 'a'.repeat(pad))
      assert.ok(res.length <= MAX_DRAFT_LENGTH)
      assert.equal(hasLoneSurrogate(res), false)
    }

    // clampText mid-combining character ('e\u0301' is 2 UTF-16 units) -> never leaves bare 'e'
    const comb = clampText(`${'a'.repeat(4999)}e\u0301x`)
    assert.equal(comb, 'a'.repeat(4999))

    // Existing v0.1.0 entry with 2,600 '😀' (5,200 UTF-16 units) is NOT truncated by parseDrafts
    const legacyRaw = {
      v: 1,
      items: [{ id: 'legacy-1', text: emoji2600, parkedAt: 1000, updatedAt: 1000 }],
      deleted: []
    }
    const parsed = parseDrafts(legacyRaw)
    assert.equal(parsed.status, 'ok')
    assert.equal(parsed.data.items[0].text, emoji2600)
    assert.equal(parsed.data.items[0].text.length, 5200)

    // Editing that entry clamps it to <= 5,000 UTF-16 units (2,500 '😀')
    const edited = editDraft(parsed.data, 'legacy-1', emoji2600, 2000)
    assert.equal(edited.items[0].text, emoji2500)
    assert.equal(edited.items[0].text.length, 5000)
    assert.equal(hasLoneSurrogate(edited.items[0].text), false)
  })

  test('U2-05: decidePark detects duplicates in items (ignoring trailing whitespace) but not leading whitespace or deleted', () => {
    let drafts = createEmptyDrafts()
    drafts = parkDraft(drafts, 'target draft', 1000, 'id-target').drafts
    drafts = markCopied(drafts, 'id-target', 1500)
    drafts = parkDraft(drafts, 'middle', 2000, 'id-mid').drafts
    drafts = parkDraft(drafts, 'top', 3000, 'id-top').drafts
    drafts = parkDraft(drafts, 'deleted text', 3500, 'id-del').drafts
    drafts = deleteDraft(drafts, 'id-del', 4000).drafts

    const before = cloneDrafts(drafts)

    // Exact match with items[2] (which has copiedAt)
    const exactDup = decidePark(drafts, 'target draft')
    assert.equal(exactDup.kind, 'duplicate')
    assert.equal(exactDup.existing.id, 'id-target')
    assert.equal(exactDup.existing.copiedAt, 1500)

    // Differs only in trailing whitespace -> still duplicate
    const trailingDup = decidePark(drafts, 'target draft   \n\t ')
    assert.equal(trailingDup.kind, 'duplicate')
    assert.equal(trailingDup.existing.id, 'id-target')

    // Original drafts completely unchanged (order and copiedAt preserved)
    assert.deepEqual(drafts, before)
    assert.equal(drafts.items[2].id, 'id-target')
    assert.equal(drafts.items[2].copiedAt, 1500)

    // Differs in leading whitespace -> NOT duplicate, parks normally
    assert.deepEqual(decidePark(drafts, '  target draft'), { kind: 'park', text: '  target draft' })

    // Matches deleted[0] -> NOT duplicate, parks normally
    assert.deepEqual(decidePark(drafts, 'deleted text'), { kind: 'park', text: 'deleted text' })
  })

  test('U2-06: formatNumber adds comma thousands separators independent of locale', () => {
    assert.equal(formatNumber(0), '0')
    assert.equal(formatNumber(42), '42')
    assert.equal(formatNumber(999), '999')
    assert.equal(formatNumber(1000), '1,000')
    assert.equal(formatNumber(5000), '5,000')
    assert.equal(formatNumber(12000), '12,000')
    assert.equal(formatNumber(1234567), '1,234,567')
  })

  test('U2-07: pickLatest selects highest parkedAt (including restored), never highest updatedAt', () => {
    let drafts = createEmptyDrafts()
    drafts = parkDraft(drafts, 'oldest', 1000, 'id-1').drafts
    drafts = parkDraft(drafts, 'middle', 2000, 'id-2').drafts
    drafts = parkDraft(drafts, 'newest', 3000, 'id-3').drafts
    // Edit oldest so it has the highest updatedAt
    drafts = editDraft(drafts, 'id-1', 'oldest edited later', 90_000)

    assert.equal(pickLatest(drafts)?.id, 'id-3')

    // Delete id-1 then restore it at t=5000 -> restored item gets parkedAt=5000 and becomes latest
    drafts = deleteDraft(drafts, 'id-1', 4000).drafts
    drafts = restoreDeleted(drafts, 'id-1', 5000).drafts
    const latestAfterRestore = pickLatest(drafts)
    assert.ok(latestAfterRestore)
    assert.equal(latestAfterRestore.id, 'id-1')
    assert.equal(latestAfterRestore.parkedAt, 5000)
  })

  test('U2-08: applyInbox copied takes max(copiedAt) even out of order and skips deleted or edited drafts', () => {
    let drafts = createEmptyDrafts()
    drafts = parkDraft(drafts, 'alpha', 1000, 'id-1').drafts
    drafts = parkDraft(drafts, 'beta', 2000, 'id-2').drafts
    drafts = deleteDraft(parkDraft(drafts, 'gone', 1500, 'id-del').drafts, 'id-del', 2500).drafts

    const opT1: InboxEntry = {
      key: makeInboxKey(3000, 'id-1-c1'),
      op: { v: 1, op: 'copied', id: 'id-1', text: 'alpha', at: 3000 }
    }
    const opT2: InboxEntry = {
      key: makeInboxKey(5000, 'id-1-c2'),
      op: { v: 1, op: 'copied', id: 'id-1', text: 'alpha', at: 5000 }
    }

    // In-order [t1, t2] and out-of-order [t2, t1] produce identical result with copiedAt = t2
    const inOrder = applyInbox(drafts, [opT1, opT2])
    const outOfOrder = applyInbox(drafts, [opT2, opT1])
    assert.deepEqual(outOfOrder, inOrder)
    assert.equal(inOrder.items[1].id, 'id-1')
    assert.equal(inOrder.items[1].copiedAt, 5000)
    assert.equal(inOrder.items[1].text, 'alpha')
    assert.equal(inOrder.items[1].parkedAt, 1000)
    assert.deepEqual(
      inOrder.items.map((item) => item.id),
      ['id-2', 'id-1']
    )

    // Applying an older copied op after copiedAt is already 5000 keeps 5000
    const afterOlder = applyInbox(inOrder, [opT1])
    assert.equal(afterOlder.items[1].copiedAt, 5000)

    // Deleted item and edited item (text mismatch) are skipped silently
    const editedDrafts = editDraft(drafts, 'id-2', 'beta edited', 6000)
    const afterSkipped = applyInbox(editedDrafts, [
      { key: makeInboxKey(7000, 'del-c'), op: { v: 1, op: 'copied', id: 'id-del', text: 'gone', at: 7000 } },
      { key: makeInboxKey(7001, 'edit-c'), op: { v: 1, op: 'copied', id: 'id-2', text: 'beta', at: 7001 } }
    ])
    assert.deepEqual(afterSkipped, editedDrafts)
    assert.equal(afterSkipped.items[0].copiedAt, undefined)

    // Park + copied in the same batch applies both cleanly
    const combined = applyInbox(createEmptyDrafts(), [
      { key: makeInboxKey(8001, 'p1-c'), op: { v: 1, op: 'copied', id: 'p1', text: 'fresh', at: 8001 } },
      { key: makeInboxKey(8000, 'p1'), op: { v: 1, op: 'park', id: 'p1', text: 'fresh', at: 8000 } }
    ])
    assert.equal(combined.items.length, 1)
    assert.equal(combined.items[0].id, 'p1')
    assert.equal(combined.items[0].copiedAt, 8001)
  })

  test('U2-09: pickLatest returns null when items is empty even if deleted is non-empty', () => {
    let drafts = parkDraft(createEmptyDrafts(), 'was here', 1000, 'id-1').drafts
    drafts = deleteDraft(drafts, 'id-1', 2000).drafts

    assert.equal(drafts.items.length, 0)
    assert.equal(drafts.deleted.length, 1)
    assert.equal(pickLatest(drafts), null)
    assert.equal(pickLatest(createEmptyDrafts()), null)
  })

  test('U2-11: truncatePreview for 14-char last-line and 24-char copy-tooltip preserves graphemes and collapses newlines', () => {
    const raw = '第一行\n第二行😀👩‍💻e\u0301很长很长的一段草稿内容用于验证状态栏截取'
    const p14 = truncatePreview(raw, COPY_PREVIEW_CHARS)
    const p24 = truncatePreview(raw, TOOLTIP_PREVIEW_CHARS)

    assert.equal(p14.includes('\n'), false)
    assert.equal(p24.includes('\n'), false)
    assert.equal(p14.endsWith('…'), true)
    assert.equal(p24.endsWith('…'), true)
    assert.equal(hasLoneSurrogate(p14), false)
    assert.equal(hasLoneSurrogate(p24), false)
    assert.equal(p14, '第一行 第二行😀👩‍💻e\u0301很长很长…')
  })
})

function makeImage(
  seed: string,
  overrides: Partial<DraftImage> = {}
): DraftImage {
  const hexChar = seed.slice(-1).toLowerCase()
  const hex = /^[0-9a-f]$/.test(hexChar) ? hexChar : 'a'
  return {
    id: overrides.id ?? hex.repeat(32),
    mime: overrides.mime ?? 'image/png',
    bytes: overrides.bytes ?? 102400,
    w: overrides.w ?? 1280,
    h: overrides.h ?? 720,
    sha256: overrides.sha256 ?? hex.repeat(64)
  }
}

describe('On Deck v0.3 data model (U3-01 ~ U3-12)', () => {
  test('v0.3.1 constants match technical spec §22-§26 & X2', () => {
    assert.equal(MAX_IMAGES_PER_DRAFT, 4)
    assert.equal(MAX_IMAGE_BYTES, 10 * 1024 * 1024)
    assert.equal(MAX_IMAGES_TOTAL_BYTES, 300 * 1024 * 1024)
    assert.equal(MAX_THUMB_BYTES, 44 * 1024)
    assert.equal(IMAGE_WRITE_CHUNK_BYTES, 45 * 1024)
    assert.equal(IMAGE_READ_CHUNK_BYTES, 512 * 1024)
    assert.equal(IMAGE_UPLOAD_TIMEOUT_MS, 60_000)
    assert.equal(IMAGE_GC_DEBOUNCE_MS, 5_000)
    assert.equal(IMAGE_GC_GRACE_MS, 10 * 60 * 1000)
    assert.equal(DRAFTS_BUDGET_BYTES, 60_000)
    assert.deepEqual(ALLOWED_IMAGE_MIMES, [
      'image/png',
      'image/jpeg',
      'image/gif',
      'image/webp'
    ])
    assert.equal(IMAGE_ID_REGEX.test('0123456789abcdef0123456789abcdef'), true)
    assert.equal(SHA256_REGEX.test('0123456789abcdef'.repeat(4)), true)
  })

  test('U3-01: strict validation of image ids, DraftImage, parseDrafts, parseCompose, and parseInboxOp', () => {
    const validId = '0123456789abcdef0123456789abcdef'
    assert.equal(isValidImageId(validId), true)

    // Reject path traversal, uppercase, wrong lengths, non-hex, non-strings
    const badIds: unknown[] = [
      '',
      'a'.repeat(31),
      'a'.repeat(33),
      'A'.repeat(32),
      '../' + 'a'.repeat(29),
      'a/b' + 'c'.repeat(29),
      '..' + 'a'.repeat(30),
      'g'.repeat(32),
      '0123456789abcdef 123456789abcdef',
      null,
      undefined,
      123
    ]
    for (const badId of badIds) {
      assert.equal(isValidImageId(badId), false, `expected invalid image id for ${String(badId)}`)
    }

    // Valid images for all 4 allowed MIMEs
    const validMimes: ImageMime[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
    for (const mime of validMimes) {
      assert.equal(isValidDraftImage(makeImage('1', { mime })), true)
    }

    // Invalid DraftImage shapes
    const imgBase = makeImage('1')
    const invalidImages: unknown[] = [
      null,
      'img',
      [],
      { ...imgBase, id: '../' + 'a'.repeat(29) },
      { ...imgBase, id: 'A'.repeat(32) },
      { ...imgBase, id: 'a'.repeat(31) },
      { ...imgBase, mime: 'image/svg+xml' },
      { ...imgBase, mime: 'application/pdf' },
      { ...imgBase, bytes: '1024' },
      { ...imgBase, bytes: 0 },
      { ...imgBase, bytes: -5 },
      { ...imgBase, bytes: 12.5 },
      { ...imgBase, bytes: Number.NaN },
      { ...imgBase, w: 0 },
      { ...imgBase, w: -10 },
      { ...imgBase, w: Number.POSITIVE_INFINITY },
      { ...imgBase, h: 0 },
      { ...imgBase, h: '720' },
      { ...imgBase, sha256: 'a'.repeat(63) },
      { ...imgBase, sha256: 'A'.repeat(64) },
      { id: imgBase.id, mime: imgBase.mime, bytes: imgBase.bytes, w: imgBase.w, h: imgBase.h }
    ]
    for (const bad of invalidImages) {
      assert.equal(isValidDraftImage(bad), false, `expected invalid DraftImage for ${JSON.stringify(bad)}`)
    }

    // Valid image-only draft (text: "") and draft with 4 images
    const fourImages = [makeImage('1'), makeImage('2'), makeImage('3'), makeImage('4')]
    const fiveImages = [...fourImages, makeImage('5')]

    const validDrafts = {
      v: 1,
      items: [
        { id: 'img-only', text: '', parkedAt: 2000, updatedAt: 2000, images: [makeImage('a')] },
        { id: 'four-imgs', text: 'hello', parkedAt: 1000, updatedAt: 1000, images: fourImages }
      ],
      deleted: [
        { id: 'del-img', text: '', parkedAt: 500, deletedAt: 900, images: [makeImage('b')] }
      ]
    }
    const parsedDrafts = parseDrafts(validDrafts)
    assert.equal(parsedDrafts.status, 'ok')
    assert.deepEqual(parsedDrafts.data, validDrafts)

    // Corrupt drafts: >4 images, bad image id, non-array images, bad deleted image
    const corruptDraftsCases: unknown[] = [
      { v: 1, items: [{ id: '1', text: 'ok', parkedAt: 1, updatedAt: 1, images: fiveImages }], deleted: [] },
      { v: 1, items: [{ id: '1', text: 'ok', parkedAt: 1, updatedAt: 1, images: 'nope' }], deleted: [] },
      { v: 1, items: [{ id: '1', text: 'ok', parkedAt: 1, updatedAt: 1, images: [{ ...imgBase, id: '../evil' }] }], deleted: [] },
      { v: 1, items: [], deleted: [{ id: 'd1', text: 'ok', parkedAt: 1, deletedAt: 2, images: fiveImages }] },
      { v: 1, items: [], deleted: [{ id: 'd1', text: 'ok', parkedAt: 1, deletedAt: 2, images: [{ ...imgBase, bytes: 'NaN' }] }] }
    ]
    for (const bad of corruptDraftsCases) {
      const res = parseDrafts(bad)
      assert.equal(res.status, 'corrupt', `expected corrupt drafts for ${JSON.stringify(bad)}`)
    }

    // parseCompose with valid images (including empty text) & invalid images
    const validCompose = { v: 1, text: '', updatedAt: 1000, images: [makeImage('1')] }
    const parsedCompose = parseCompose(validCompose)
    assert.equal(parsedCompose.status, 'ok')
    assert.deepEqual(parsedCompose.data, validCompose)

    for (const bad of [
      { v: 1, text: '', updatedAt: 1000, images: fiveImages },
      { v: 1, text: 'hi', updatedAt: 1000, images: [{ ...imgBase, id: 'UPPER'.padEnd(32, '0') }] },
      { v: 1, text: 'hi', updatedAt: 1000, images: 123 }
    ]) {
      assert.equal(parseCompose(bad).status, 'corrupt')
    }

    // parseInboxOp with valid image-only park op & invalid park ops
    const validParkImgOp = {
      v: 1,
      op: 'park',
      id: 'p-img-1',
      text: '',
      at: 3000,
      images: [makeImage('c')]
    }
    assert.deepEqual(parseInboxOp(validParkImgOp), validParkImgOp)

    for (const badOp of [
      { v: 1, op: 'park', id: 'p-1', text: '', at: 3000, images: [] },
      { v: 1, op: 'park', id: 'p-1', text: 'ok', at: 3000, images: fiveImages },
      { v: 1, op: 'park', id: 'p-1', text: '', at: 3000, images: [{ ...imgBase, id: '../a'.repeat(8) }] },
      { v: 1, op: 'park', id: 'p-1', text: '', at: 3000, images: 'bad' }
    ]) {
      assert.equal(parseInboxOp(badOp), null)
    }
  })

  test('U3-02: checkImageAddLimits enforces 10 MB per image, 4 per draft, and 300 MB total', () => {
    // 10 MB exact -> allowed
    assert.deepEqual(
      checkImageAddLimits({
        existingCount: 0,
        incomingCount: 1,
        bytes: MAX_IMAGE_BYTES,
        currentTotalBytes: 0
      }),
      { ok: true }
    )

    // 10 MB + 1 byte -> too_big with actual bytes
    const tooBig = checkImageAddLimits({
      existingCount: 0,
      incomingCount: 1,
      bytes: MAX_IMAGE_BYTES + 1,
      currentTotalBytes: 0
    })
    assert.equal(tooBig.ok, false)
    if (!tooBig.ok) {
      assert.equal(tooBig.reason, 'too_big')
      if (tooBig.reason === 'too_big') {
        assert.equal(tooBig.bytes, MAX_IMAGE_BYTES + 1)
        assert.equal(tooBig.maxBytes, MAX_IMAGE_BYTES)
      }
    }

    // 4th image -> allowed; 5th image -> too_many
    assert.deepEqual(
      checkImageAddLimits({
        existingCount: 3,
        incomingCount: 1,
        bytes: 1024,
        currentTotalBytes: 0
      }),
      { ok: true }
    )
    const tooMany = checkImageAddLimits({
      existingCount: 4,
      incomingCount: 1,
      bytes: 1024,
      currentTotalBytes: 0
    })
    assert.equal(tooMany.ok, false)
    if (!tooMany.ok) {
      assert.equal(tooMany.reason, 'too_many')
      if (tooMany.reason === 'too_many') {
        assert.equal(tooMany.extraCount, 1)
      }
    }

    // Batch overflow: existing 2 + incoming 4 -> extraCount 2
    const batchTooMany = checkImageAddLimits({
      existingCount: 2,
      incomingCount: 4,
      bytes: 1024,
      currentTotalBytes: 0
    })
    assert.equal(batchTooMany.ok, false)
    if (!batchTooMany.ok && batchTooMany.reason === 'too_many') {
      assert.equal(batchTooMany.extraCount, 2)
    }

    // 299 MB + 1 MB -> allowed; 299 MB + 2 MB -> full
    const mb = 1024 * 1024
    assert.deepEqual(
      checkImageAddLimits({
        existingCount: 0,
        incomingCount: 1,
        bytes: 1 * mb,
        currentTotalBytes: 299 * mb
      }),
      { ok: true }
    )
    const full = checkImageAddLimits({
      existingCount: 0,
      incomingCount: 1,
      bytes: 2 * mb,
      currentTotalBytes: 299 * mb
    })
    assert.equal(full.ok, false)
    if (!full.ok) {
      assert.equal(full.reason, 'full')
      if (full.reason === 'full') {
        assert.equal(full.maxTotalBytes, MAX_IMAGES_TOTAL_BYTES)
      }
    }
  })

  test('U3-03: image-only & whitespace+image drafts can park; >4 images rejected; edit/finishEdit respect images', () => {
    const img1 = makeImage('1')
    const img2 = makeImage('2')
    const fiveImages = [makeImage('1'), makeImage('2'), makeImage('3'), makeImage('4'), makeImage('5')]

    assert.equal(canPark('', [img1]), true)
    assert.equal(canPark('   \n\t ', [img1]), true)
    assert.equal(canPark('', []), false)
    assert.equal(canPark('hello', fiveImages), false)
    assert.equal(canPark('', fiveImages), false)

    // Park image-only
    const r1 = parkDraft(createEmptyDrafts(), '', 1000, 'img-only', [img1])
    assert.equal(r1.parked, true)
    assert.equal(r1.item?.text, '')
    assert.deepEqual(r1.item?.images, [img1])

    // Park whitespace-only text + image -> text stored as ""
    const r2 = parkDraft(r1.drafts, '  \n\t  ', 2000, 'ws-img', [img1, img2])
    assert.equal(r2.parked, true)
    assert.equal(r2.item?.text, '')
    assert.deepEqual(r2.item?.images, [img1, img2])

    // Reject > 4 images
    const rTooMany = parkDraft(r2.drafts, 'too many', 3000, 'bad', fiveImages)
    assert.equal(rTooMany.parked, false)
    assert.deepEqual(rTooMany.drafts, r2.drafts)

    // editDraft preserves images and clears copiedAt
    let state = markCopied(r2.drafts, 'ws-img', 2500)
    state = editDraft(state, 'ws-img', 'added caption', 3000)
    assert.equal(state.items[0].text, 'added caption')
    assert.deepEqual(state.items[0].images, [img1, img2])
    assert.equal(state.items[0].copiedAt, undefined)
    assert.equal(state.items[0].parkedAt, 2000)

    // finishEditDraft keeps draft when text cleared to whitespace but images remain
    const clearedText = editDraft(state, 'ws-img', '   ', 3500)
    const finishedWithImages = finishEditDraft(clearedText, 'ws-img')
    assert.equal(finishedWithImages.removedEmpty, false)
    assert.equal(finishedWithImages.drafts.items.length, 2)

    // editDraftImages clears copiedAt, removes empty array, and then finishEditDraft removes empty draft
    let withCopied = markCopied(finishedWithImages.drafts, 'ws-img', 3600)
    const removedImgs = editDraftImages(withCopied, 'ws-img', [], 3700)
    assert.equal(removedImgs.items[0].images, undefined)
    assert.equal('images' in removedImgs.items[0], false)
    assert.equal(removedImgs.items[0].copiedAt, undefined)
    assert.equal(removedImgs.items[0].parkedAt, 2000)
    assert.equal(removedImgs.items[0].updatedAt, 3700)

    const finishedNowEmpty = finishEditDraft(removedImgs, 'ws-img')
    assert.equal(finishedNowEmpty.removedEmpty, true)
    assert.deepEqual(
      finishedNowEmpty.drafts.items.map((item) => item.id),
      ['img-only']
    )

    // createCompose with images
    const compose = createCompose('', 4000, [img1])
    assert.equal(compose.text, '')
    assert.deepEqual(compose.images, [img1])
  })

  test('U3-04: sequential copy order for text-only, text+2 images, 2 images-only, and wrap-around with V5 labels', () => {
    const img1 = makeImage('1')
    const img2 = makeImage('2')
    const zh = getMessages('zh-CN')

    // Text only
    const textOnly = { text: 'hello' }
    const seqText = getCopySequence(textOnly)
    assert.deepEqual(seqText, [{ kind: 'text', step: 1, total: 1 }])
    assert.equal(nextCopyStepIndex(textOnly, 0), 0)

    // Text + 2 images -> text (1/3) -> img1 (2/3) -> img2 (3/3) -> text (1/3)
    const mixed = { text: 'hello', images: [img1, img2] }
    const seqMixed = getCopySequence(mixed)
    assert.deepEqual(seqMixed, [
      { kind: 'text', step: 1, total: 3 },
      { kind: 'image', imageIndex: 0, image: img1, step: 2, total: 3 },
      { kind: 'image', imageIndex: 1, image: img2, step: 3, total: 3 }
    ])
    assert.equal(nextCopyStepIndex(mixed, 0), 1)
    assert.equal(nextCopyStepIndex(mixed, 1), 2)
    assert.equal(nextCopyStepIndex(mixed, 2), 0)

    // Exact V5 labels
    assert.equal(zh.copyTextStep(seqMixed[0].step, seqMixed[0].total), '复制文字（1/3）')
    assert.equal(zh.copyImageStep(1, seqMixed[1].step, seqMixed[1].total), '复制图片 1（2/3）')
    assert.equal(zh.copyImageStep(2, seqMixed[2].step, seqMixed[2].total), '复制图片 2（3/3）')

    // 2 images only -> img1 (1/2) -> img2 (2/2) -> img1 (1/2)
    const twoImgs = { text: '', images: [img1, img2] }
    const seqImgs = getCopySequence(twoImgs)
    assert.deepEqual(seqImgs, [
      { kind: 'image', imageIndex: 0, image: img1, step: 1, total: 2 },
      { kind: 'image', imageIndex: 1, image: img2, step: 2, total: 2 }
    ])
    assert.equal(nextCopyStepIndex(twoImgs, 0), 1)
    assert.equal(nextCopyStepIndex(twoImgs, 1), 0)

    // Empty item
    assert.deepEqual(getCopySequence({ text: '' }), [])
    assert.equal(nextCopyStepIndex({ text: '' }, 0), 0)
  })

  test('U3-05: clampCopyStepIndex resets out-of-bounds indices to 0 while keeping valid index on failure', () => {
    const img1 = makeImage('1')
    const img2 = makeImage('2')
    const mixed = { text: 'hello', images: [img1, img2] }

    // Valid step index 1 stays 1 (e.g., on copy failure, step does NOT advance)
    assert.equal(clampCopyStepIndex(mixed, 1), 1)
    assert.equal(clampCopyStepIndex(mixed, 2), 2)

    // Out of bounds / negative / non-integer -> reset to 0
    assert.equal(clampCopyStepIndex(mixed, -1), 0)
    assert.equal(clampCopyStepIndex(mixed, 3), 0)
    assert.equal(clampCopyStepIndex(mixed, 99), 0)
    assert.equal(clampCopyStepIndex(mixed, Number.NaN), 0)
    assert.equal(clampCopyStepIndex(mixed, 1.5), 0)

    // If image removed so sequence shrinks from 3 to 1, previous index 2 clamps to 0
    const shrunk = { text: 'hello' }
    assert.equal(clampCopyStepIndex(shrunk, 2), 0)
    assert.equal(nextCopyStepIndex(shrunk, 2), 0)
  })

  test('U3-06: delete, restore, and clearCopied preserve images and report orphaned image IDs on eviction', () => {
    const imgA = makeImage('a')
    const imgB = makeImage('b')
    const imgShared = makeImage('c')

    // Delete & restore preserve images
    let state = parkDraft(createEmptyDrafts(), 'with imgs', 1000, 'd-1', [imgA, imgB]).drafts
    const delRes = deleteDraft(state, 'd-1', 2000)
    assert.deepEqual(delRes.drafts.deleted[0].images, [imgA, imgB])
    assert.equal(delRes.evictedDeleted.length, 0)

    const restoredRes = restoreDeleted(delRes.drafts, 'd-1', 3000)
    assert.deepEqual(restoredRes.restored?.images, [imgA, imgB])
    assert.deepEqual(restoredRes.drafts.items[0].images, [imgA, imgB])
    assert.equal(restoredRes.drafts.items[0].copiedAt, undefined)

    // Eviction when deleting 21st draft -> collectOrphanedImageIds returns evicted IDs not referenced elsewhere
    let fullDel = createEmptyDrafts()
    // Oldest deleted item has imgA (unique) and imgShared (also kept in an active item)
    fullDel = parkDraft(fullDel, 'oldest', 100, 'old-1', [imgA, imgShared]).drafts
    fullDel = deleteDraft(fullDel, 'old-1', 500).drafts
    fullDel = parkDraft(fullDel, 'active-shared', 150, 'active-1', [imgShared]).drafts
    for (let i = 2; i <= 20; i += 1) {
      fullDel = parkDraft(fullDel, `d-${i}`, 200 + i, `old-${i}`).drafts
      fullDel = deleteDraft(fullDel, `old-${i}`, 500 + i).drafts
    }
    assert.equal(fullDel.deleted.length, MAX_DELETED_ITEMS)

    fullDel = parkDraft(fullDel, 'new-del', 900, 'new-1', [imgB]).drafts
    const evictRes = deleteDraft(fullDel, 'new-1', 1000)
    assert.equal(evictRes.evictedDeleted.length, 1)
    assert.equal(evictRes.evictedDeleted[0].id, 'old-1')
    assert.deepEqual(
      collectOrphanedImageIds(evictRes.evictedDeleted, evictRes.drafts),
      [imgA.id]
    )

    // Eviction via clearCopiedDrafts (parkDraft prepends, so c-1 is oldest and evicted with pd-1, while c-21 stays at deleted[0])
    let clearState = createEmptyDrafts()
    clearState = parkDraft(clearState, 'prev-del', 100, 'pd-1', [imgA]).drafts
    clearState = deleteDraft(clearState, 'pd-1', 200).drafts
    for (let i = 1; i <= 21; i += 1) {
      const imgs = i === 1 ? [imgB] : i === 21 ? [imgShared] : undefined
      clearState = parkDraft(clearState, `copied-${i}`, 300 + i, `c-${i}`, imgs).drafts
      clearState = markCopied(clearState, `c-${i}`, 400 + i)
    }
    const cleared = clearCopiedDrafts(clearState, 5000)
    assert.equal(cleared.clearedCount, 21)
    assert.equal(cleared.drafts.deleted.length, MAX_DELETED_ITEMS)
    assert.deepEqual(cleared.drafts.deleted[0].images, [imgShared])
    assert.equal(cleared.evictedDeleted.length, 2)
    const orphaned = collectOrphanedImageIds(cleared.evictedDeleted, cleared.drafts)
    assert.deepEqual(orphaned.sort(), [imgA.id, imgB.id].sort())
  })

  test('U3-07: collectReferencedImageIds gathers IDs across items, deleted, compose, and unmerged inbox park ops', () => {
    const imgItem = makeImage('1')
    const imgDeleted = makeImage('2')
    const imgCompose = makeImage('3')
    const imgInboxOp = makeImage('4')
    const imgInboxEntry = makeImage('5')
    const imgUnreferenced = makeImage('6')

    let drafts = parkDraft(createEmptyDrafts(), 'active', 1000, 'd-1', [imgItem]).drafts
    drafts = parkDraft(drafts, 'to-del', 2000, 'd-2', [imgDeleted]).drafts
    drafts = deleteDraft(drafts, 'd-2', 3000).drafts

    const compose = createCompose('typing', 4000, [imgCompose])
    const parkOp: InboxOp = {
      v: 1,
      op: 'park',
      id: 'in-1',
      text: '',
      at: 5000,
      images: [imgInboxOp]
    }
    const parkEntry: InboxEntry = {
      key: makeInboxKey(5100, 'in-2'),
      op: {
        v: 1,
        op: 'park',
        id: 'in-2',
        text: 'from bar',
        at: 5100,
        images: [imgInboxEntry]
      }
    }
    const copiedOp: InboxOp = {
      v: 1,
      op: 'copied',
      id: 'd-1',
      text: 'active',
      at: 5200
    }

    const referenced = collectReferencedImageIds({
      drafts,
      compose,
      inboxOps: [parkOp, parkEntry, copiedOp]
    })

    assert.equal(referenced.has(imgItem.id), true)
    assert.equal(referenced.has(imgDeleted.id), true)
    assert.equal(referenced.has(imgCompose.id), true)
    assert.equal(referenced.has(imgInboxOp.id), true)
    assert.equal(referenced.has(imgInboxEntry.id), true)
    assert.equal(referenced.has(imgUnreferenced.id), false)
    assert.equal(referenced.size, 5)
  })

  test('U3-08: fitDraftsBudget evicts oldest deleted first to <= 60,000 bytes and rejects when items alone exceed budget', () => {
    const longZh = '中'.repeat(MAX_DRAFT_LENGTH) // 15,000 UTF-8 bytes each

    // 2 items (~30 KB) + 10 deleted (~150 KB) -> evicts oldest deleted until <= 60,000 bytes; items untouched
    let state = createEmptyDrafts()
    for (let i = 1; i <= 10; i += 1) {
      state = parkDraft(state, longZh, i * 100, `del-${i}`).drafts
      state = deleteDraft(state, `del-${i}`, 10_000 + i).drafts
    }
    for (let i = 1; i <= 2; i += 1) {
      state = parkDraft(state, longZh, 20_000 + i, `item-${i}`).drafts
    }
    const beforeSnapshot = cloneDrafts(state)
    assert.ok(measureDraftsBytes(state) > DRAFTS_BUDGET_BYTES)

    const fitted = fitDraftsBudget(state)
    assert.equal(fitted.ok, true)
    if (fitted.ok) {
      assert.ok(fitted.bytes <= DRAFTS_BUDGET_BYTES)
      assert.equal(measureDraftsBytes(fitted.drafts), fitted.bytes)
      // Parked items are completely untouched
      assert.deepEqual(fitted.drafts.items, beforeSnapshot.items)
      // Evicted from oldest end of deleted (del-1, del-2, ...)
      assert.ok(fitted.evictedDeleted.length > 0)
      assert.equal(fitted.evictedDeleted[0].id, 'del-1')
      assert.equal(fitted.drafts.deleted[0].id, 'del-10')
      assert.equal(fitted.drafts.deleted.length + fitted.evictedDeleted.length, 10)
    }
    // Original state is NOT mutated
    assert.deepEqual(state, beforeSnapshot)

    // 5 items of 5,000 Chinese chars (~75 KB > 60,000) with 0 deleted -> ok: false, unmutated
    let overItems = createEmptyDrafts()
    for (let i = 1; i <= 5; i += 1) {
      overItems = parkDraft(overItems, longZh, i * 100, `big-${i}`).drafts
    }
    const overBefore = cloneDrafts(overItems)
    const rejected = fitDraftsBudget(overItems)
    assert.equal(rejected.ok, false)
    assert.ok(rejected.bytes > DRAFTS_BUDGET_BYTES)
    assert.deepEqual(overItems, overBefore)

    // Small drafts -> ok immediately with 0 evicted
    const small = parkDraft(createEmptyDrafts(), 'short', 1000, 's-1').drafts
    const smallRes = fitDraftsBudget(small)
    assert.equal(smallRes.ok, true)
    if (smallRes.ok) {
      assert.equal(smallRes.evictedDeleted.length, 0)
      assert.deepEqual(smallRes.drafts, small)
    }
  })

  test('U3-09: getDraftPreviewLabel and formatImageSize format text+image, image-only, and deleted previews in zh/en', () => {
    const img1 = makeImage('1')
    const img2 = makeImage('2')

    // Text + 2 images
    assert.equal(
      getDraftPreviewLabel({ text: '检查测试计划', images: [img1, img2] }, 'zh-CN'),
      '检查测试计划 ［图片 2 张］'
    )
    assert.equal(
      getDraftPreviewLabel({ text: 'check test plan', images: [img1, img2] }, 'en-US'),
      'check test plan [2 images]'
    )
    assert.equal(
      getDraftPreviewLabel({ text: 'check test plan', images: [img1] }, 'en-US'),
      'check test plan [1 image]'
    )

    // Image-only (1 image vs 2 images)
    assert.equal(getDraftPreviewLabel({ text: '', images: [img1] }, 'zh-CN'), '［图片］')
    assert.equal(getDraftPreviewLabel({ text: '', images: [img1] }, 'en-US'), '[Image]')
    assert.equal(getDraftPreviewLabel({ text: '', images: [img1, img2] }, 'zh-CN'), '［图片 2 张］')
    assert.equal(getDraftPreviewLabel({ text: '', images: [img1, img2] }, 'en-US'), '[2 images]')

    // Text-only unchanged
    assert.equal(getDraftPreviewLabel({ text: '纯文字草稿' }, 'zh-CN'), '纯文字草稿')
    assert.equal(getDraftPreviewLabel({ text: '' }, 'zh-CN'), '')

    // Deleted item preview with images
    const delItem = deleteDraft(
      parkDraft(createEmptyDrafts(), '旧草稿内容', 1000, 'd-1', [img1, img2]).drafts,
      'd-1',
      2000
    ).drafts.deleted[0]
    assert.equal(getDraftPreviewLabel(delItem, 'zh-CN'), '旧草稿内容 ［图片 2 张］')

    // formatImageSize
    assert.equal(formatImageSize(0), '0 B')
    assert.equal(formatImageSize(512), '512 B')
    assert.equal(formatImageSize(1024), '1 KB')
    assert.equal(formatImageSize(65536), '64 KB')
    assert.equal(formatImageSize(1024 * 1024), '1.0 MB')
    assert.equal(formatImageSize(Math.round(12.1 * 1024 * 1024)), '12.1 MB')
  })

  test('U3-11: image duplicate detection (decideParkImages, hasDuplicateImageHash) and applyInbox with images (W3-09)', () => {
    const imgA = makeImage('a')
    const imgACloneDifferentId = makeImage('b', { sha256: imgA.sha256 })
    const imgB = makeImage('c')
    const imgDeletedOnly = makeImage('d')

    let drafts = createEmptyDrafts()
    // Active image-only draft with [imgA]
    drafts = parkDraft(drafts, '', 1000, 'img-only-a', [imgA]).drafts
    // Active text+image draft with [imgB]
    drafts = parkDraft(drafts, 'has text', 2000, 'text-and-b', [imgB]).drafts
    // Deleted image-only draft with [imgDeletedOnly]
    drafts = parkDraft(drafts, '', 1500, 'del-img', [imgDeletedOnly]).drafts
    drafts = deleteDraft(drafts, 'del-img', 2500).drafts

    // Same sha256 on image-only item in items -> duplicate
    const dup = decideParkImages(drafts, [imgACloneDifferentId])
    assert.equal(dup.kind, 'duplicate')
    if (dup.kind === 'duplicate') {
      assert.equal(dup.existing.id, 'img-only-a')
    }

    // Different set (extra image) -> park
    const diffSet = decideParkImages(drafts, [imgA, imgB])
    assert.equal(diffSet.kind, 'park')

    // Multi-image order-independent hash match
    const withPair = parkDraft(drafts, '', 3000, 'pair', [imgA, imgB]).drafts
    const pairDup = decideParkImages(withPair, [imgB, imgACloneDifferentId])
    assert.equal(pairDup.kind, 'duplicate')
    if (pairDup.kind === 'duplicate') {
      assert.equal(pairDup.existing.id, 'pair')
    }

    // Matches deleted image-only item ONLY -> NOT duplicate, parks normally
    const delMatch = decideParkImages(drafts, [imgDeletedOnly])
    assert.equal(delMatch.kind, 'park')

    // Matches text+image item -> NOT duplicate (only compares image-only items)
    const textMatch = decideParkImages(drafts, [imgB])
    assert.equal(textMatch.kind, 'park')

    // hasDuplicateImageHash within a single draft
    assert.equal(hasDuplicateImageHash([imgA], imgA.sha256), true)
    assert.equal(hasDuplicateImageHash([imgA], imgB.sha256), false)
    assert.equal(hasDuplicateImageHash(undefined, imgA.sha256), false)
    assert.equal(hasDuplicateImageHash([], imgA.sha256), false)

    // W3-09: applyInbox preserves images on park (idempotent) and marks copied on image-only draft
    const inboxEntries: InboxEntry[] = [
      {
        key: makeInboxKey(4000, 'in-img'),
        op: { v: 1, op: 'park', id: 'in-img', text: '', at: 4000, images: [imgB] }
      },
      {
        key: makeInboxKey(4100, 'in-img-c'),
        op: { v: 1, op: 'copied', id: 'in-img', text: '', at: 4100 }
      }
    ]
    const mergedOnce = applyInbox(drafts, inboxEntries)
    assert.equal(mergedOnce.items[0].id, 'in-img')
    assert.equal(mergedOnce.items[0].text, '')
    assert.deepEqual(mergedOnce.items[0].images, [imgB])
    assert.equal(mergedOnce.items[0].copiedAt, 4100)
    assert.deepEqual(applyInbox(mergedOnce, inboxEntries), mergedOnce)
  })

  test('U3-12: concurrent write budget check rejects over-budget inbox merge until space is freed', () => {
    const longZh = '中'.repeat(MAX_DRAFT_LENGTH) // 15,000 UTF-8 bytes each

    // Build drafts right under budget: 3 items (~45 KB <= 60,000)
    let drafts = createEmptyDrafts()
    for (let i = 1; i <= 3; i += 1) {
      drafts = parkDraft(drafts, longZh, i * 100, `item-${i}`).drafts
    }
    const baseFit = fitDraftsBudget(drafts)
    assert.equal(baseFit.ok, true)

    // Pending inbox has 2 large park ops (~30 KB -> total ~75 KB > 60,000)
    const pendingInbox: InboxEntry[] = [
      { key: makeInboxKey(9001, 'in-1'), op: { v: 1, op: 'park', id: 'in-1', text: longZh, at: 9001 } },
      { key: makeInboxKey(9002, 'in-2'), op: { v: 1, op: 'park', id: 'in-2', text: longZh, at: 9002 } }
    ]

    // Merge attempt exceeds budget -> ok: false (caller leaves inbox intact and does not write drafts)
    const attempted = fitDraftsBudget(applyInbox(drafts, pendingInbox))
    assert.equal(attempted.ok, false)
    assert.ok(attempted.bytes > DRAFTS_BUDGET_BYTES)

    // Free space by removing 2 items (and emptying deleted), then retry merge -> succeeds!
    const freed: DraftsData = {
      v: 1,
      items: drafts.items.slice(0, 1),
      deleted: []
    }
    const retried = fitDraftsBudget(applyInbox(freed, pendingInbox))
    assert.equal(retried.ok, true)
    if (retried.ok) {
      assert.ok(retried.bytes <= DRAFTS_BUDGET_BYTES)
      assert.equal(retried.drafts.items[0].id, 'in-2')
      assert.equal(retried.drafts.items[1].id, 'in-1')
      assert.equal(retried.drafts.items.length, 3)
    }
  })
})

describe('On Deck v0.3.1 status bar fitting (X1)', () => {
  test('exports exact Orca status bar limits, separator, icons, and tones', () => {
    assert.equal(STATUS_BAR_TOOLTIP_MAX_LENGTH, 256)
    assert.equal(STATUS_BAR_TEXT_MAX_LENGTH, 64)
    assert.equal(STATUS_BAR_TOOLTIP_SEPARATOR, ' · ')
    assert.deepEqual(STATUS_BAR_VALID_TONES, ['neutral', 'accent', 'success', 'warning', 'danger'])
    assert.equal(STATUS_BAR_VALID_TONE_SET.size, 5)
    for (const icon of ['download', 'copy', 'edit', 'check', 'info', 'warning']) {
      assert.equal(STATUS_BAR_VALID_ICON_SET.has(icon), true)
    }
    assert.equal(STATUS_BAR_VALID_ICONS.length, STATUS_BAR_VALID_ICON_SET.size)
    assert.equal(STATUS_BAR_VALID_ICON_SET.has('nonexistent-icon'), false)
  })

  test('fitStatusBarTooltip joins segments with " · ", strips newlines, and drops strictly in priority order (4 -> 3 -> 2 -> 1)', () => {
    // Strips \n and \r inside segments and omits empty segments
    const singleLine = fitStatusBarTooltip([
      { text: 'Title\nline', priority: 1 },
      { text: '   ', priority: 3 },
      { text: 'Preview\r\ncontent', priority: 3 },
      { text: 'Short hint', priority: 4 }
    ])
    assert.equal(singleLine, 'Title line · Preview content · Short hint')
    assert.equal(/[\r\n]/.test(singleLine), false)

    // Exact drop order: short hint (4) -> preview (3) -> Last (2) -> title (1), preserving display order
    const title = 'T'.repeat(80)
    const preview = 'P'.repeat(90)
    const hint = 'H'.repeat(80)
    const last = 'L'.repeat(90)

    // All 4 combined = 80 + 3 + 90 + 3 + 80 + 3 + 90 = 349 > 256
    // Drop priority 4 (hint): 80 + 3 + 90 + 3 + 90 = 266 > 256
    // Drop priority 3 (preview): 80 + 3 + 90 = 173 <= 256 -> keeps title · last in display order!
    const dropped4And3 = fitStatusBarTooltip([
      { text: title, priority: 1 },
      { text: preview, priority: 3 },
      { text: hint, priority: 4 },
      { text: last, priority: 2 }
    ])
    assert.equal(dropped4And3, `${title} · ${last}`)
    assert.equal(dropped4And3.length, 173)

    // Only priority 4 needs dropping: 80 + 3 + 70 + 3 + 70 = 226 <= 256 (with hint = 309 > 256)
    const preview70 = 'P'.repeat(70)
    const last70 = 'L'.repeat(70)
    const dropped4Only = fitStatusBarTooltip([
      { text: title, priority: 1 },
      { text: preview70, priority: 3 },
      { text: hint, priority: 4 },
      { text: last70, priority: 2 }
    ])
    assert.equal(dropped4Only, `${title} · ${preview70} · ${last70}`)
    assert.equal(dropped4Only.length, 226)

    // Within same priority, drops from the last segment first
    const samePrio = fitStatusBarTooltip([
      { text: 'Title', priority: 1 },
      { text: 'A'.repeat(120), priority: 4 },
      { text: 'B'.repeat(140), priority: 4 }
    ])
    // Title (5) + ' · ' (3) + A*120 (120) = 128 <= 256 after dropping second P4 segment
    assert.equal(samePrio, `Title · ${'A'.repeat(120)}`)

    // Drop priority 2 (Last) when title + Last still > 256, keeping title intact
    const longTitle = 'T'.repeat(150)
    const longLast = 'L'.repeat(120)
    const droppedLast = fitStatusBarTooltip([
      { text: longTitle, priority: 1 },
      { text: 'P'.repeat(40), priority: 3 },
      { text: 'H'.repeat(40), priority: 4 },
      { text: longLast, priority: 2 }
    ])
    assert.equal(droppedLast, longTitle)
    assert.equal(droppedLast.length, 150)
  })

  test('fitStatusBarUpdate enforces exact boundaries (256 / 64) and grapheme-safe truncation with "…" without lone surrogates', () => {
    // Exact boundaries: 64-char text and 256-char tooltip pass through untouched
    const exactText = 'x'.repeat(STATUS_BAR_TEXT_MAX_LENGTH)
    const exactTooltip = 'y'.repeat(STATUS_BAR_TOOLTIP_MAX_LENGTH)
    const exactRes = fitStatusBarUpdate({
      id: 'count',
      icon: 'edit',
      text: exactText,
      tone: 'neutral',
      tooltipSegments: [{ text: exactTooltip, priority: 1 }]
    })
    assert.equal(exactRes.text, exactText)
    assert.equal(exactRes.text.length, 64)
    assert.equal(exactRes.tooltip, exactTooltip)
    assert.equal(exactRes.tooltip.length, 256)

    // Over-boundary ASCII: 65-char text -> 63 + '…' (64); 257-char title -> 255 + '…' (256)
    const overRes = fitStatusBarUpdate({
      id: 'park',
      icon: 'download',
      text: 'x'.repeat(65),
      tone: 'warning',
      tooltipSegments: [{ text: 'y'.repeat(257), priority: 1 }]
    })
    assert.equal(overRes.text, `${'x'.repeat(63)}…`)
    assert.equal(overRes.text.length, 64)
    assert.equal(overRes.tooltip, `${'y'.repeat(255)}…`)
    assert.equal(overRes.tooltip.length, 256)

    // 4-byte emoji ('😀' = 2 UTF-16 units) and ZWJ ('👩‍💻' = 5 UTF-16 units) & combining ('e\u0301' = 2 UTF-16 units)
    const emojiText = `${'a'.repeat(62)}😀x` // length 65 -> max 63 before '…' -> must step back to 62 + '…' (63)
    const emojiTitle = `${'😀'.repeat(130)}` // length 260 -> max 255 before '…' -> 127 * 2 = 254 + '…' (255)
    const emojiRes = fitStatusBarUpdate({
      id: 'copy',
      icon: 'copy',
      text: emojiText,
      tone: 'success',
      tooltipSegments: [{ text: emojiTitle, priority: 1 }]
    })
    assert.equal(emojiRes.text, `${'a'.repeat(62)}…`)
    assert.ok(emojiRes.text.length <= STATUS_BAR_TEXT_MAX_LENGTH)
    assert.equal(hasLoneSurrogate(emojiRes.text), false)
    assert.equal(emojiRes.tooltip, `${'😀'.repeat(127)}…`)
    assert.ok(emojiRes.tooltip.length <= STATUS_BAR_TOOLTIP_MAX_LENGTH)
    assert.equal(hasLoneSurrogate(emojiRes.tooltip), false)

    // ZWJ cluster at boundary never split
    for (let pad = 60; pad <= 63; pad += 1) {
      const clamped = clampTextWithEllipsis(`${'a'.repeat(pad)}👩‍💻z`, STATUS_BAR_TEXT_MAX_LENGTH)
      assert.ok(clamped.length <= STATUS_BAR_TEXT_MAX_LENGTH)
      assert.equal(clamped.endsWith('…'), true)
      assert.equal(hasLoneSurrogate(clamped), false)
      assert.equal(clamped.includes('👩'), false)
    }

    // Combining accent at 256 boundary never split into bare 'e'
    const combTitle = `${'a'.repeat(254)}e\u0301z`
    const combTooltip = fitStatusBarTooltip([{ text: combTitle, priority: 1 }])
    assert.equal(combTooltip, `${'a'.repeat(254)}…`)
    assert.equal(combTooltip.length, 255)
    assert.equal(hasLoneSurrogate(combTooltip), false)
  })

  test('fitStatusBarTooltipTitleOnly & fitStatusBarTitleOnlyUpdate return fitted title-only payload for 1x retry', () => {
    const input = {
      id: 'count' as const,
      icon: 'info' as const,
      text: "Can't open",
      tone: 'warning' as const,
      tooltipSegments: [
        { text: '3 drafts parked', priority: 1 as const },
        { text: 'Latest: hello world', priority: 3 as const },
        { text: 'Last 14:10: Panel did not open.', priority: 2 as const }
      ]
    }
    const titleOnly = fitStatusBarTitleOnlyUpdate(input)
    assert.deepEqual(titleOnly, {
      id: 'count',
      icon: 'info',
      text: "Can't open",
      tone: 'warning',
      tooltip: '3 drafts parked'
    })

    // Oversized title still truncates grapheme-safely <= 256 and strips newlines
    const longTitleOnly = fitStatusBarTooltipTitleOnly([
      { text: `Line1\n${'😀'.repeat(130)}`, priority: 1 },
      { text: 'Last 14:10: ignored', priority: 2 }
    ])
    assert.ok(longTitleOnly.length <= STATUS_BAR_TOOLTIP_MAX_LENGTH)
    assert.equal(/[\r\n]/.test(longTitleOnly), false)
    assert.equal(hasLoneSurrogate(longTitleOnly), false)
    assert.equal(longTitleOnly.endsWith('…'), true)
  })
})
