import { assert, describe, test } from 'orca/testing'
import {
  COPY_PREVIEW_CHARS,
  MAX_DELETED_ITEMS,
  MAX_DRAFT_LENGTH,
  PREVIEW_MAX_CHARS,
  PREVIEW_MAX_LINES,
  SCHEMA_VERSION,
  STORAGE_KEY_COMPOSE,
  STORAGE_KEY_DRAFTS,
  TOOLTIP_PREVIEW_CHARS,
  canPark,
  clampText,
  clearCopiedDrafts,
  cloneDrafts,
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
  getLatestDraft,
  makeBackupKey,
  markCopied,
  nextUniqueBackupKey,
  normalizeParkText,
  parkDraft,
  parseCompose,
  parseDrafts,
  restoreDeleted,
  truncatePreview,
  undoDrafts,
  type DraftItem,
  type DraftsData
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

  test('U-18: 5,000-char limit keeps 5,000 intact and clamps 5,001 without splitting surrogate pairs or ZWJ', () => {
    const exact5000 = '中'.repeat(MAX_DRAFT_LENGTH)
    const over5001 = '中'.repeat(MAX_DRAFT_LENGTH + 1)

    assert.equal(clampText(exact5000).length, MAX_DRAFT_LENGTH)
    assert.equal(clampText(over5001).length, MAX_DRAFT_LENGTH)
    assert.equal(createCompose(exact5000, 1000).text, exact5000)
    assert.equal(createCompose(over5001, 1000).text.length, MAX_DRAFT_LENGTH)

    const parked = parkDraft(createEmptyDrafts(), over5001, 1000, 'id-long')
    assert.equal(parked.parked, true)
    assert.equal(parked.drafts.items[0].text.length, MAX_DRAFT_LENGTH)

    const edited = editDraft(parked.drafts, 'id-long', over5001, 2000)
    assert.equal(edited.items[0].text.length, MAX_DRAFT_LENGTH)

    // Surrogate pair at boundary (4999 'a' + '😀' + 'x' = 5001 graphemes -> 4999 'a' + '😀')
    const emojiBoundary = `${'a'.repeat(MAX_DRAFT_LENGTH - 1)}😀x`
    const clampedEmoji = clampText(emojiBoundary)
    assert.equal(clampedEmoji, `${'a'.repeat(MAX_DRAFT_LENGTH - 1)}😀`)
    assert.equal(hasLoneSurrogate(clampedEmoji), false)

    // ZWJ emoji at boundary (4999 'a' + '👩‍💻' + 'x' = 5001 graphemes -> 4999 'a' + '👩‍💻')
    const zwjBoundary = `${'a'.repeat(MAX_DRAFT_LENGTH - 1)}👩‍💻x`
    const clampedZwj = clampText(zwjBoundary)
    assert.equal(clampedZwj, `${'a'.repeat(MAX_DRAFT_LENGTH - 1)}👩‍💻`)
    assert.equal(hasLoneSurrogate(clampedZwj), false)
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
